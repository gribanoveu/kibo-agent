//! Built-in handlers take precedence over the TOML catalog. A recognized tool
//! with an unfamiliar output format falls back to its original streams.
mod cargo;
mod eslint;
pub(super) mod files;
mod git;
mod js_tests;
mod jvm;
mod packages;
pub(super) mod search;
mod tauri_build;
mod web;
pub(super) use jvm::{has_diagnostics, launcher};

use super::{FilteredOutput, ANSI};
use regex::Regex;
use std::collections::BTreeMap;
use std::sync::LazyLock;

pub(super) enum Handler {
    CargoTest,
    CargoBuild(&'static str),
    Nextest,
    TauriBuild,
    Bun,
    TypeScript,
    JsTests(js_tests::Runner),
    Web(web::Report),
    Eslint,
    Maven,
    Gradle,
    Javac,
    Checkstyle,
    SpringDiagnostics,
    Status,
    Diff,
    Log,
    GitReport(git::Report),
    Packages(packages::Report),
}

fn js_invocation<'a>(words: &'a [&'a str]) -> Option<(&'a str, &'a [&'a str])> {
    let (tool, args) = match words {
        ["bun" | "npm" | "pnpm" | "yarn", "run", tool, args @ ..]
        | ["npm" | "pnpm" | "yarn", "exec", tool, args @ ..]
        | ["bunx" | "npx" | "bun" | "pnpm" | "yarn", tool, args @ ..] => (*tool, args),
        ["npm", "test", args @ ..] => ("test", args),
        [tool, args @ ..] => (
            tool.strip_prefix("./node_modules/.bin/").unwrap_or(tool),
            args,
        ),
        [] => return None,
    };
    Some((tool, args))
}

impl Handler {
    pub(super) fn select(command: &str) -> Option<Self> {
        let words: Vec<_> = command.split_ascii_whitespace().collect();
        match words.as_slice() {
            ["bun", "run", "tauri", "build", args @ ..]
            | ["cargo", "tauri", "build", args @ ..]
                if !cargo::custom_report(args) =>
            {
                Some(Self::TauriBuild)
            }
            ["cargo", args @ ..] => cargo::select(args),
            ["bun", "test", ..] => Some(Self::Bun),
            ["tsc", ..] | ["bun", "run", "tsc", ..] | ["bunx", "tsc", ..] => Some(Self::TypeScript),
            ["git", cmd, args @ ..] => {
                if args.iter().any(|arg| {
                    matches!(
                        *arg,
                        "-z" | "--binary" | "--word-diff" | "--format" | "--pretty"
                    ) || arg.starts_with("--format=")
                        || arg.starts_with("--pretty=")
                        || arg.starts_with("--word-diff=")
                }) {
                    return None;
                }
                match *cmd {
                    "status" => Some(Self::Status),
                    "diff" => Some(Self::Diff),
                    "log" => Some(Self::Log),
                    _ => git::select(cmd, args).map(Self::GitReport),
                }
            }
            _ if eslint::matches(&words) => Some(Self::Eslint),
            [exe, args @ ..] => packages::select(&words)
                .map(Self::Packages)
                .or_else(|| web::select(&words).map(Self::Web))
                .or_else(|| js_tests::select(&words).map(Self::JsTests))
                .or_else(|| jvm::select(exe, args)),
            [] => None,
        }
    }

    pub(super) fn reporter_flag(&self, command: &str) -> Option<&'static str> {
        let mut words = command.split_ascii_whitespace();
        let tool = words.next()?.trim_start_matches("./node_modules/.bin/");
        let flag = match (self, tool) {
            (Self::JsTests(js_tests::Runner::Vitest), "vitest") if words.next() == Some("run") => {
                "--reporter=dot"
            }
            (Self::Eslint, "eslint") => "--no-color",
            _ => return None,
        };
        words.all(|arg| !arg.starts_with('-')).then_some(flag)
    }

    pub(super) fn accepts_merged(&self) -> bool {
        matches!(
            self,
            Self::Bun
                | Self::CargoTest
                | Self::CargoBuild(_)
                | Self::Nextest
                | Self::JsTests(_)
                | Self::Web(_)
                | Self::Eslint
                | Self::TypeScript
                | Self::Maven
                | Self::Gradle
                | Self::Javac
                | Self::Checkstyle
        )
    }

    pub(super) fn apply(self, stdout: &str, stderr: &str, exit: i32) -> Option<FilteredOutput> {
        let (name, out, err) = match self {
            Self::CargoBuild(name) => {
                let (out, err) = cargo::streams(stdout, stderr, exit, cargo::build);
                (name, out, err)
            }
            Self::TauriBuild => {
                let (out, err) = tauri_build::apply(stdout, stderr, exit)?;
                ("tauri-build", Some(out), err)
            }
            Self::Nextest => {
                let (out, err) = cargo::streams(stdout, stderr, exit, cargo::nextest);
                ("cargo-nextest", out, err)
            }
            Self::CargoTest => {
                let text = ANSI.replace_all(stdout, "");
                if !text.lines().any(is_result) {
                    return None;
                }
                (
                    "cargo-test",
                    cargo_test(&text),
                    without_lines(&ANSI.replace_all(stderr, ""), compiling),
                )
            }
            // Bun normally writes its report to stderr. Some runners merge it.
            Self::Bun => ("bun-test", bun(stdout), bun(stderr)),
            Self::Web(report) => report.apply(stdout, stderr, exit)?,
            Self::Eslint => ("eslint", eslint::compact(stdout, exit), None),
            Self::JsTests(runner) => runner.apply(stdout, stderr, exit)?,
            Self::TypeScript => ("tsc", typescript(stdout), typescript(stderr)),
            Self::Maven => ("maven", jvm::maven(stdout, exit), jvm::maven(stderr, exit)),
            Self::Gradle => {
                let (out, err) = jvm::gradle(stdout, stderr, exit)?;
                ("gradle", out, err)
            }
            Self::Javac => ("javac", jvm::javac(stdout), jvm::javac(stderr)),
            Self::Checkstyle => ("checkstyle", jvm::group(stdout), jvm::group(stderr)),
            Self::SpringDiagnostics => ("spring-boot", jvm::stacks(stdout), jvm::stacks(stderr)),
            Self::Packages(report) if exit == 0 => report.apply(stdout, stderr)?,
            Self::GitReport(report) if exit == 0 => {
                let (name, compact) = report.compact(stdout)?;
                (name, Some(compact), None)
            }
            Self::Status if exit == 0 => ("git-status", git::status(stdout), None),
            Self::Log if exit == 0 => ("git-log", git::log(stdout), None),
            Self::Diff if matches!(exit, 0 | 1) => ("git-diff", git::diff(stdout), None),
            _ => return None,
        };
        // Compare each stream independently. OC-4 also compares the final
        // rendered reply (including the preview, filter name and log path).
        let out = out.filter(|s| s.chars().count() < stdout.chars().count());
        let err = err.filter(|s| s.chars().count() < stderr.chars().count());
        if out.is_none() && err.is_none() {
            return None;
        }
        Some(FilteredOutput {
            filter: name,
            stdout: out.unwrap_or_else(|| stdout.to_owned()),
            stderr: err.unwrap_or_else(|| stderr.to_owned()),
        })
    }
}

fn without_lines(text: &str, mut skip: impl FnMut(&str) -> bool) -> Option<String> {
    let mut changed = false;
    let kept: Vec<_> = text
        .lines()
        .filter(|line| {
            let drop = skip(line);
            changed |= drop;
            !drop
        })
        .collect();
    changed.then(|| kept.join("\n"))
}

fn is_result(line: &str) -> bool {
    line.starts_with("test result: ") && line.contains(" passed;") && line.contains(" failed;")
}

fn compiling(line: &str) -> bool {
    line.starts_with("   Compiling ") && line.contains(" v")
}

fn cargo_test(text: &str) -> Option<String> {
    enum Phase {
        Waiting,
        Tests,
        Failures,
    }
    let mut phase = Phase::Waiting;
    without_lines(text, |line| {
        if is_result(line) {
            phase = Phase::Waiting;
        } else if line == "failures:" {
            phase = Phase::Failures;
        } else if matches!(phase, Phase::Waiting)
            && line.starts_with("running ")
            && (line.ends_with(" tests") || line.ends_with(" test"))
        {
            phase = Phase::Tests;
        }
        // Failure bodies may themselves print what looks like a passing test.
        matches!(phase, Phase::Tests) && line.starts_with("test ") && line.ends_with(" ... ok")
    })
}

fn bun(text: &str) -> Option<String> {
    let text = ANSI.replace_all(text, "");
    if !text
        .lines()
        .any(|line| line.starts_with("Ran ") && line.contains(" across "))
    {
        return None;
    }
    let mut in_error = false;
    let mut kept = Vec::new();
    let mut changed = false;
    let mut passing_file = false;
    for line in text.lines() {
        if line.starts_with("error:") {
            in_error = true;
        } else if line.starts_with("(fail) ") {
            in_error = false;
        }
        if !in_error && line.starts_with("(pass) ") {
            changed = true;
            passing_file = kept
                .last()
                .is_some_and(|last: &&str| last.ends_with(':') && last.contains(".test."));
            continue;
        }
        // A file with just passing tests leaves only its heading behind.
        if passing_file && line.is_empty() {
            passing_file = false;
            kept.pop();
            continue;
        }
        passing_file = false;
        kept.push(line);
    }
    changed.then(|| kept.join("\n"))
}

fn typescript(text: &str) -> Option<String> {
    static ERROR: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^(.+\(\d+,\d+\)): error (TS\d+): (.+)$").expect("constant tsc diagnostic")
    });
    let mut groups = BTreeMap::<(&str, &str), Vec<&str>>::new();
    for line in text.lines() {
        // A continuation can describe a particular location. Do not detach it.
        let captures = ERROR.captures(line)?;
        let (_, [location, code, message]) = captures.extract();
        groups.entry((code, message)).or_default().push(location);
    }
    if !groups.values().any(|locations| locations.len() > 1) {
        return None;
    }
    Some(
        groups
            .into_iter()
            .map(|((code, message), locations)| {
                format!("{code}: {message}\n  {}", locations.join(", "))
            })
            .collect::<Vec<_>>()
            .join("\n"),
    )
}

#[cfg(test)]
mod tests;

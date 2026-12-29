//! Cargo writes human reports to stderr. Keep the stream boundary intact,
//! including when the shell has already merged both streams into stdout.
use super::{Handler, LazyLock, Regex, ANSI};

pub(super) fn custom_report(args: &[&str]) -> bool {
    args.iter().any(|a| {
        matches!(
            *a,
            "--verbose" | "--quiet" | "-q" | "--timings" | "--build-plan"
        ) || a.starts_with("--message-format")
            || a.starts_with("--output-format")
            || a.starts_with("--status-level")
            || a.starts_with("--final-status-level")
            || a.starts_with("--timings=")
            || a.starts_with("-v")
    })
}

pub(super) fn select(args: &[&str]) -> Option<Handler> {
    if custom_report(args) {
        return None;
    }
    match args {
        ["test", ..] => Some(Handler::CargoTest),
        ["build", ..] => Some(Handler::CargoBuild("cargo-build")),
        ["check", ..] => Some(Handler::CargoBuild("cargo-check")),
        ["clippy", ..] => Some(Handler::CargoBuild("cargo-clippy")),
        ["nextest", "run", ..] => Some(Handler::Nextest),
        _ => None,
    }
}

pub(super) fn streams(
    stdout: &str,
    stderr: &str,
    exit: i32,
    compact: fn(&str, i32) -> Option<String>,
) -> (Option<String>, Option<String>) {
    if stderr.is_empty() {
        (compact(stdout, exit), None)
    } else {
        (None, compact(stderr, exit))
    }
}

pub(super) fn build(text: &str, exit: i32) -> Option<String> {
    static PROGRESS: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^(   Compiling|    Checking) ([a-zA-Z0-9_-]+ v[0-9]+\.[0-9]+\.[0-9]+[-+.a-zA-Z0-9]*)$").expect("Cargo registry dependency")
    });
    let text = ANSI.replace_all(text, "");
    let last = text.lines().next_back()?;
    // A newer Cargo can append manifest warnings after the failure summary.
    let finished = |l: &str| {
        l.starts_with("    Finished ") && l.contains(" profile ") && l.contains(" target(s) in ")
    };
    let failed = |l: &str| l.starts_with("error: could not compile ") && l.contains(" due to ");
    match exit {
        0 if finished(last) && !text.lines().any(failed) => {}
        101 if (failed(last)
            || (last.starts_with("warning: ")
                && last.contains(" (manifest) generated ")
                && text.lines().any(failed)))
            && !text.lines().any(finished) => {}
        _ => return None,
    }
    // A path or Git source, a new phase, or any diagnostic ends the group.
    // Keep dependency versions as well as local crate and target information.
    let mut kept = String::new();
    let mut previous = None;
    let mut changed = false;
    for line in text.lines() {
        let progress = PROGRESS.captures(line);
        let phase = progress.as_ref().and_then(|c| c.get(1)).map(|m| m.as_str());
        if let Some(c) = progress.filter(|_| phase == previous) {
            kept.push_str(", ");
            kept.push_str(&c[2]);
            changed = true;
        } else {
            if !kept.is_empty() {
                kept.push('\n');
            }
            kept.push_str(line);
        }
        previous = phase;
    }
    changed.then_some(kept)
}

// Only the numbered, first-attempt PASS rows are expendable. Validate the
// complete run against both counts. A successful retry counts as flaky.
pub(super) fn nextest(text: &str, exit: i32) -> Option<String> {
    static START: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^    Starting (\d+) tests? across \d+ binar(?:y|ies)\b")
            .expect("nextest start")
    });
    static PASS: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^        PASS \[ +[\d.]+s\] \( *(\d+)/(\d+)\) \S+ .+$").expect("nextest pass")
    });
    static SUMMARY: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(concat!(
            r"^     Summary \[ +[\d.]+s\] (\d+) tests? run: (\d+) passed",
            r"(?: \((\d+) flaky\))?(?:, (\d+) failed)?(?:, (\d+) timed out)?, \d+ skipped$"
        ))
        .expect("nextest summary")
    });
    let text = ANSI.replace_all(text, "");
    let lines: Vec<_> = text.lines().collect();
    let start = lines
        .iter()
        .position(|l| l.starts_with(" Nextest run ID "))?;
    let count = START.captures(lines.get(start + 1)?)?[1]
        .parse::<usize>()
        .ok()?;
    let end = lines.iter().position(|l| l.starts_with("     Summary ["))?;
    if end <= start + 1
        || lines[start + 1..]
            .iter()
            .any(|l| l.starts_with(" Nextest run ID "))
    {
        return None;
    }
    let summary = SUMMARY.captures(lines[end])?;
    let number = |i| {
        summary
            .get(i)
            .map_or(Some(0), |m| m.as_str().parse::<usize>().ok())
    };
    let passed = number(2)?;
    let flaky = number(3)?;
    let failed = number(4)?.checked_add(number(5)?)?;
    if count != number(1)?
        || passed.checked_add(failed)? != count
        || exit != if failed == 0 { 0 } else { 100 }
    {
        return None;
    }
    let tail = &lines[end + 1..];
    if (failed > 0 && tail.last() != Some(&"error: test run failed"))
        || tail
            .iter()
            .filter(|l| l.trim_start().starts_with("FLAKY "))
            .count()
            != flaky
        || tail.iter().any(|l| l.starts_with("     Summary ["))
    {
        return None;
    }
    let mut kept = lines[..start + 2].to_vec();
    let mut removed = 0usize;
    let mut last = 0;
    for &line in &lines[start + 2..end] {
        if let Some(c) = PASS.captures(line) {
            let at = c[1].parse::<usize>().ok()?;
            if at <= last || at > count || c[2].parse::<usize>().ok()? != count {
                return None;
            }
            last = at;
            removed += 1;
        } else {
            kept.push(line);
        }
    }
    if removed == 0 || removed != passed.checked_sub(flaky)? {
        return None;
    }
    kept.extend_from_slice(&lines[end..]);
    Some(kept.join("\n"))
}

#[cfg(test)]
mod tests {
    use crate::domain::chat::command_filter::filter;
    const CHECK: &str = include_str!("fixtures/cargo-check.txt");
    const BUILD: &str = include_str!("fixtures/cargo-build.txt");
    const WARM: &str = include_str!("fixtures/cargo-warm.txt");
    const ERROR: &str = include_str!("fixtures/cargo-error.txt");
    const LINT: &str = include_str!("fixtures/cargo-clippy.txt");
    const LINK: &str = include_str!("fixtures/cargo-link.txt");
    const PASS: &str = include_str!("fixtures/nextest-pass.txt");
    const FAIL: &str = include_str!("fixtures/nextest-fail.txt");
    const RETRY: &str = include_str!("fixtures/nextest-retry.txt");

    #[test]
    fn cargo_keeps_dependencies_targets_and_all_diagnostics() {
        for (command, text, exit) in [
            ("cargo check --workspace", CHECK, 0),
            ("cargo build --offline", BUILD, 0),
            ("cargo check", ERROR, 101),
            ("cargo build", LINK, 101),
            ("cargo clippy --all-targets -- -D warnings", LINT, 101),
        ] {
            let r = filter(command, "another stream", text, exit).unwrap();
            assert_eq!(r.stdout, "another stream");
            assert!(r.stderr.len() < text.len());
            for line in text.lines() {
                let preserved = line
                    .strip_prefix("   Compiling ")
                    .or_else(|| line.strip_prefix("    Checking "))
                    .unwrap_or(line);
                assert!(r.stderr.contains(preserved), "{command} {preserved}");
            }
            assert!(r
                .stderr
                .contains("   Compiling invoice v0.1.0 (/workspace/demo)"));
            let merged = filter(&format!("{command} 2>&1"), text, "", exit).unwrap();
            assert_eq!(merged.stdout, r.stderr);
            assert!(filter(command, "", text, if exit == 0 { 101 } else { 0 }).is_none());
        }
        let clippy = filter("cargo clippy", "", LINT, 101).unwrap();
        assert_eq!(
            clippy
                .stderr
                .matches("error: length comparison to zero")
                .count(),
            2
        );
        assert!(
            clippy.stderr.contains("src/main.rs:3:8") && clippy.stderr.contains("src/main.rs:4:8")
        );
    }

    #[test]
    fn leaves_warm_ambiguous_interrupted_and_machine_reports_alone() {
        for command in [
            "cargo check --message-format=json",
            "cargo build --message-format short",
            "cargo check --verbose",
            "cargo clippy -vv",
            "cargo check --timings",
            "cargo test --no-run",
            "cargo check && cargo build",
            "cargo nextest list",
        ] {
            assert!(filter(command, "", CHECK, 0).is_none(), "{command}");
        }
        assert!(filter("cargo build", "", WARM, 0).is_none());
        assert!(filter(
            "cargo check",
            "",
            CHECK.split("    Finished").next().unwrap(),
            0
        )
        .is_none());
        assert!(filter(
            "cargo check",
            "",
            ERROR.split("error: could not compile").next().unwrap(),
            101
        )
        .is_none());
        assert!(filter("cargo check", "", CHECK, 130).is_none());
    }

    #[test]
    fn nextest_preserves_retries_slow_tests_failures_and_timeouts() {
        for (text, exit) in [(PASS, 0), (RETRY, 0), (FAIL, 100)] {
            let r = filter("cargo nextest run --retries 1", "", text, exit).unwrap();
            assert_eq!(r.filter, "cargo-nextest");
            assert_eq!(
                r.stderr,
                text.lines()
                    .filter(|l| !l.starts_with("        PASS ["))
                    .collect::<Vec<_>>()
                    .join("\n")
            );
            assert!(filter(
                "cargo nextest run",
                "",
                text,
                if exit == 0 { 100 } else { 0 }
            )
            .is_none());
        }
        for text in [
            PASS.replace("25 passed", "24 passed"),
            PASS.replace("25 tests run", "26 tests run"),
            PASS.replace("Summary", "Partial"),
            PASS.replacen("( 2/25)", "( 1/25)", 1),
            PASS.repeat(2),
        ] {
            assert!(filter("cargo nextest run", "", &text, 0).is_none());
        }
        assert!(filter(
            "cargo nextest run --message-format libtest-json",
            "",
            PASS,
            0
        )
        .is_none());
        assert!(filter(
            "cargo nextest run",
            "",
            FAIL.trim_end_matches("error: test run failed\n"),
            100
        )
        .is_none());
    }
}

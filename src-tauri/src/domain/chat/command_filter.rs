//! Pure command output filters (docs/86). The caller owns the original streams,
//! the log path and the decision whether this candidate actually saves space.
mod native;
#[cfg(test)]
pub(crate) mod tail;

use regex::Regex;
use serde::Deserialize;
use std::borrow::Cow;
use std::collections::BTreeMap;
use std::sync::LazyLock;

const SOURCE: &str = include_str!(concat!(env!("OUT_DIR"), "/command-filters.toml"));
static CATALOG: LazyLock<Result<Catalog, toml::de::Error>> =
    LazyLock::new(|| toml::from_str(SOURCE));
static ANSI: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\x1b\[[0-9;]*[a-zA-Z]").expect("constant ANSI pattern"));

#[derive(Deserialize)]
struct Catalog {
    filters: BTreeMap<String, Filter>,
}

#[derive(Deserialize)]
#[serde(try_from = "String")]
struct Pattern {
    regex: Regex,
}

impl TryFrom<String> for Pattern {
    type Error = regex::Error;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        Regex::new(&value).map(|regex| Self { regex })
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Replacement {
    pattern: Pattern,
    replacement: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Summary {
    pattern: Pattern,
    unless: Option<Pattern>,
    message: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Filter {
    #[serde(rename = "description")]
    _description: String,
    match_command: Pattern,
    exclude_command: Option<Pattern>,
    #[serde(default)]
    filter_stderr: bool,
    #[serde(default)]
    strip_ansi: bool,
    #[serde(default)]
    replace: Vec<Replacement>,
    #[serde(default)]
    match_output: Vec<Summary>,
    #[serde(default)]
    strip_lines_matching: Vec<Pattern>,
    #[serde(default)]
    keep_lines_matching: Vec<Pattern>,
    truncate_lines_at: Option<usize>,
    tail_lines: Option<usize>,
    max_lines: Option<usize>,
    on_empty: Option<String>,
}

#[derive(Debug, PartialEq)]
pub struct FilteredOutput {
    pub filter: &'static str,
    pub stdout: String,
    pub stderr: String,
}

/// Only a direct, foreground invocation with plain path arguments can gain a
/// flag. In particular a package script can do anything with extra arguments.
pub fn prepare(request: &super::command_exec::CommandRequest, enabled: bool) -> Option<String> {
    let line = &request.command;
    if !enabled
        || request.raw == Some(true)
        || request.background == Some(true)
        || request.original_command.is_some()
        || !line
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b" ./_-".contains(&c))
    {
        return None;
    }
    let flag = native::Handler::select(line)?.reporter_flag(line)?;
    Some(format!("{line} {flag}"))
}

/// Only the search and file-list grammars accept specific quoted arguments.
/// Each checks the whole command before the general shell syntax guard.
pub fn filter(command: &str, stdout: &str, stderr: &str, exit_code: i32) -> Option<FilteredOutput> {
    // Only the matcher sees this spelling. The shell still executes the
    // approved command, and has already merged the two streams itself.
    let command = command.trim_end_matches([' ', '\t']);
    match command.split_ascii_whitespace().next()? {
        "grep" | "rg" => return native::search::filter(command, stdout, stderr, exit_code),
        "find" | "ls" | "tree" | "wc" => {
            return native::files::filter(command, stdout, stderr, exit_code)
        }
        _ => {}
    }
    let merged = command
        .strip_suffix("2>&1")
        .filter(|s| s.ends_with([' ', '\t']));
    let command = merged.unwrap_or(command).trim_end_matches([' ', '\t']);
    if command.contains([
        '\n', '\r', '&', '|', ';', '<', '>', '`', '$', '(', ')', '%', '!', '^', '\'', '"',
    ]) {
        return None;
    }
    let command = native::launcher(command);
    if let Some(handler) = native::Handler::select(&command) {
        if merged.is_some() && !handler.accepts_merged() {
            return None;
        }
        return handler.apply(stdout, stderr, exit_code);
    }
    // A stdout-only catalog rule could discard diagnostics from stderr.
    if merged.is_some() {
        return None;
    }
    let catalog = CATALOG.as_ref().ok()?;
    let (name, rule) = catalog.select(&command)?;
    // The catalog's startup summary has a 30-line cap and discards stack
    // frames. A failure needs the original diagnostics, even if none repeat.
    if name == "spring-boot"
        && (exit_code != 0 || native::has_diagnostics(stdout) || native::has_diagnostics(stderr))
    {
        return native::Handler::SpringDiagnostics.apply(stdout, stderr, exit_code);
    }
    let (input, remaining) = match (rule.filter_stderr, stdout.is_empty(), stderr.is_empty()) {
        (false, _, _) | (_, _, true) => (Cow::Borrowed(stdout), stderr),
        (true, true, _) => (Cow::Borrowed(stderr), ""),
        (true, false, false) => {
            let separator = if stdout.ends_with('\n') { "" } else { "\n" };
            (Cow::Owned(format!("{stdout}{separator}{stderr}")), "")
        }
    };
    let output = rule.apply(&input, exit_code == 0);
    if exit_code != 0 && output.trim().is_empty() && !input.trim().is_empty() {
        return None;
    }
    Some(FilteredOutput {
        filter: name,
        stdout: output,
        stderr: remaining.to_owned(),
    })
}

impl Catalog {
    fn select(&self, command: &str) -> Option<(&str, &Filter)> {
        self.filters.iter().find_map(|(name, rule)| {
            (rule.match_command.regex.is_match(command)
                && !rule
                    .exclude_command
                    .as_ref()
                    .is_some_and(|p| p.regex.is_match(command)))
            .then_some((name.as_str(), rule))
        })
    }
}

impl Filter {
    fn apply(&self, input: &str, success: bool) -> String {
        let mut lines: Vec<Cow<'_, str>> = input
            .lines()
            .map(|line| {
                let mut text = if self.strip_ansi {
                    ANSI.replace_all(line, "")
                } else {
                    Cow::Borrowed(line)
                };
                for rule in &self.replace {
                    if let Cow::Owned(changed) = rule
                        .pattern
                        .regex
                        .replace_all(&text, rule.replacement.as_str())
                    {
                        text = Cow::Owned(changed);
                    }
                }
                text
            })
            .collect();

        // Both whole-output summaries and empty-output messages can say "ok".
        if success && !self.match_output.is_empty() {
            let text = lines.join("\n");
            for rule in &self.match_output {
                if rule.pattern.regex.is_match(&text)
                    && !rule
                        .unless
                        .as_ref()
                        .is_some_and(|p| p.regex.is_match(&text))
                {
                    return rule.message.clone();
                }
            }
        }

        lines.retain(|line| {
            !self
                .strip_lines_matching
                .iter()
                .any(|p| p.regex.is_match(line))
                && (self.keep_lines_matching.is_empty()
                    || self
                        .keep_lines_matching
                        .iter()
                        .any(|p| p.regex.is_match(line)))
        });
        if let Some(limit) = self.truncate_lines_at {
            for line in &mut lines {
                if line.chars().nth(limit).is_some() {
                    let mut short: String = line.chars().take(limit.saturating_sub(3)).collect();
                    short.push_str("...");
                    *line = Cow::Owned(short);
                }
            }
        }
        if let Some(tail) = self.tail_lines.filter(|&n| n < lines.len()) {
            let omitted = lines.len() - tail;
            lines.drain(..omitted);
            lines.insert(0, Cow::Owned(format!("... ({omitted} lines omitted)")));
        }
        if let Some(max) = self.max_lines.filter(|&n| n < lines.len()) {
            let dropped = lines.len() - max;
            lines.truncate(max);
            lines.push(Cow::Owned(format!("... ({dropped} lines truncated)")));
        }
        let output = lines.join("\n");
        if success && output.trim().is_empty() {
            if let Some(message) = &self.on_empty {
                return message.clone();
            }
        }
        output
    }
}

#[cfg(test)]
mod tests;

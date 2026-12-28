//! ESLint's JSON formatter includes file contents. Never request it implicitly.
//! A project's lint script may already emit JSON or one file per line.
use super::{LazyLock, Regex, ANSI};
use serde::Deserialize;

pub(super) fn matches(words: &[&str]) -> bool {
    let args = match words {
        ["eslint" | "./node_modules/.bin/eslint", args @ ..]
        | ["bunx" | "npx" | "bun" | "pnpm" | "yarn", "eslint", args @ ..]
        | ["bun" | "npm" | "pnpm" | "yarn", "run", "lint" | "eslint", args @ ..]
        | ["pnpm" | "yarn", "lint", args @ ..]
        | ["npm" | "pnpm" | "yarn", "exec", "eslint", args @ ..] => args,
        _ => return false,
    };
    args.iter()
        .all(|a| !a.starts_with('-') || *a == "--no-color")
}

pub(super) fn compact(text: &str, exit: i32) -> Option<String> {
    if !matches!(exit, 0 | 1) {
        return None;
    }
    match text.trim_start().chars().next()? {
        '[' | '{' => structured(text, exit),
        _ => stylish(&ANSI.replace_all(text, ""), exit),
    }
}

// Limit grouping to contiguous diagnostics. File headings, multiline
// explanations, plugin warnings and fix hints keep their place.
fn stylish(text: &str, exit: i32) -> Option<String> {
    static MESSAGE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^\s+(\d+:\d+)\s+(error|warning)\s+(.+)$").expect("ESLint message")
    });
    static TOTAL: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^✖ (\d+) problems? \((\d+) errors?, (\d+) warnings?\)$")
            .expect("ESLint totals")
    });
    let mut lines = text.lines().peekable();
    let mut out = Vec::new();
    let (mut errors, mut warnings) = (0usize, 0usize);
    let mut complete = false;
    while let Some(line) = lines.next() {
        if let Some(c) = TOTAL.captures(line) {
            if complete
                || errors + warnings != c[1].parse::<usize>().ok()?
                || errors != c[2].parse::<usize>().ok()?
                || warnings != c[3].parse::<usize>().ok()?
            {
                return None;
            }
            complete = true;
        }
        let Some(c) = MESSAGE.captures(line) else {
            out.push(line.to_owned());
            continue;
        };
        if complete {
            return None;
        }
        let mut positions = c[1].to_owned();
        let mut count = 1;
        while let Some(next) = lines.peek().and_then(|l| MESSAGE.captures(l)) {
            if c[2] != next[2] || c[3] != next[3] {
                break;
            }
            positions.push_str(", ");
            positions.push_str(&next[1]);
            count += 1;
            lines.next();
        }
        if &c[2] == "error" {
            errors += count;
        } else {
            warnings += count;
        }
        out.push(format!("  {positions} {} {}", &c[2], &c[3]));
    }
    (complete && (errors > 0) == (exit == 1)).then(|| out.join("\n"))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Report {
    file_path: String,
    messages: Vec<serde_json::Value>,
    error_count: usize,
    warning_count: usize,
    fatal_error_count: usize,
    fixable_error_count: usize,
    fixable_warning_count: usize,
    #[serde(default)]
    suppressed_messages: Vec<serde_json::Value>,
    #[serde(default)]
    used_deprecated_rules: Vec<serde_json::Value>,
    #[serde(default, rename = "source")]
    _source: Option<serde::de::IgnoredAny>,
}

fn structured(text: &str, exit: i32) -> Option<String> {
    let files: Vec<Report> = if text.trim_start().starts_with('[') {
        serde_json::from_str(text).ok()?
    } else {
        text.lines()
            .map(serde_json::from_str)
            .collect::<Result<_, _>>()
            .ok()?
    };
    let mut out = Vec::new();
    let (mut errors, mut warnings) = (0, 0);
    for f in &files {
        if f.file_path.is_empty()
            || !f.suppressed_messages.is_empty()
            || !f.used_deprecated_rules.is_empty()
        {
            return None;
        }
        let mut counts = [0usize; 5];
        for m in &f.messages {
            let severity = match m.get("severity")?.as_u64()? {
                2 => 0,
                1 => 1,
                _ => return None,
            };
            m.get("message")?.as_str()?;
            counts[severity] += 1;
            if m.get("fatal").and_then(|v| v.as_bool()) == Some(true) {
                counts[2] += 1;
            }
            if m.get("fix").is_some() {
                counts[3 + severity] += 1;
            }
        }
        if counts
            != [
                f.error_count,
                f.warning_count,
                f.fatal_error_count,
                f.fixable_error_count,
                f.fixable_warning_count,
            ]
        {
            return None;
        }
        errors += f.error_count;
        warnings += f.warning_count;
        out.push(f.file_path.clone());
        // Retain every diagnostic field, including fixes and suggestions.
        out.extend(f.messages.iter().map(ToString::to_string));
    }
    if files.is_empty() || (errors > 0) != (exit == 1) {
        return None;
    }
    out.push(format!(
        "ESLint: {} files, {errors} errors, {warnings} warnings",
        files.len()
    ));
    Some(out.join("\n"))
}

#[cfg(test)]
mod tests {
    use crate::domain::chat::command_filter::filter;
    const TEXT: &str = include_str!("fixtures/eslint.txt");
    const JSON: &str = include_str!("fixtures/eslint.json");

    #[test]
    fn stylish_keeps_positions_and_never_joins_files_or_levels() {
        let out = filter("eslint a.js --no-color", TEXT, "plugin warning", 1).unwrap();
        assert!(out
            .stdout
            .contains("1:14, 1:21, 1:28 warning 'foo' is not defined"));
        assert!(out.stdout.contains("no-unused-vars") && out.stdout.contains("no-undef"));
        assert!(out.stdout.contains("✖ 4 problems (1 error, 3 warnings)"));
        assert_eq!(out.stderr, "plugin warning");
        let split = TEXT.replace("  1:21", "\n/workspace/b.js\n  1:21");
        let out = filter("pnpm lint", &split, "", 1).unwrap();
        assert!(out.stdout.contains("/workspace/b.js\n  1:21, 1:28"));
        assert!(filter("eslint .", &TEXT.replace("4 problems", "5 problems"), "", 1).is_none());
        assert!(filter("eslint .", TEXT.split('✖').next().unwrap(), "", 1).is_none());
    }

    #[test]
    fn json_and_ndjson_keep_every_message_including_suggestions() {
        let file = &serde_json::from_str::<serde_json::Value>(JSON).unwrap()[0];
        let ndjson = format!("{file}\n{file}\n");
        for (report, n) in [(JSON, 1), (ndjson.as_str(), 2)] {
            let out = filter("bun run lint", report, "", 1).unwrap();
            assert_eq!(out.stdout.matches("/workspace/a.js").count(), n);
            assert!(!out.stdout.contains("const x"));
            for message in file["messages"].as_array().unwrap() {
                assert_eq!(out.stdout.matches(&message.to_string()).count(), n);
            }
        }
        for malformed in [
            format!("{ndjson}{{"),
            JSON.replace("\"errorCount\":1", "\"errorCount\":2"),
            JSON.replace("\"filePath\"", "\"other\""),
        ] {
            assert!(filter("bun run lint", &malformed, "", 1).is_none());
        }
        assert!(filter("eslint -f json", JSON, "", 1).is_none());
        assert!(filter("eslint .", JSON, "", 0).is_none());
        assert!(filter("eslint .", JSON, "", 2).is_none());
    }
}

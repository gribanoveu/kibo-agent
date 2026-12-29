//! Compact only complete, recognizable groups. A new task, module, explanation
//! or unknown line ends the group, so source snippets stay with their locations.
use regex::Regex;
use std::borrow::Cow;
use std::collections::HashMap;
use std::sync::LazyLock;

pub(in crate::domain::chat::command_filter::native) fn group(text: &str) -> Option<String> {
    static JAVAC: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^(.+\.java:\d+): ((?:error|warning): .+)$").expect("javac header")
    });
    static REPORT: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(concat!(
            r"^((?:\[ant:checkstyle\] )?\[(?:ERROR|WARNING|WARN|INFO)\] )",
            r"(.+\.java):(?:(\d+(?::\d+)?): (.+ \[[\w.]+\])|(\[\d+,\d+\]) (.+))$"
        ))
        .expect("Checkstyle or Maven compiler diagnostic")
    });
    let lines: Vec<_> = text.lines().collect();
    let mut out = Vec::<Cow<'_, str>>::new();
    let mut i = 0;
    let mut changed = false;
    while i < lines.len() {
        let start = i;
        if let Some(first) = JAVAC.captures(lines[i]) {
            // Only join consecutive, complete three-line javac diagnostics
            // with identical severity and message. Keep all source and carets.
            while i + 2 < lines.len()
                && lines[i + 2].trim() == "^"
                && JAVAC.captures(lines[i]).is_some_and(|c| c[2] == first[2])
            {
                i += 3;
            }
            if i - start >= 6 {
                out.push(Cow::Borrowed(first.get(2)?.as_str()));
                for block in lines[start..i].chunks_exact(3) {
                    out.push(Cow::Borrowed(
                        block[0].strip_suffix(&first[2])?.strip_suffix(": ")?,
                    ));
                    out.push(Cow::Borrowed(block[1]));
                    out.push(Cow::Borrowed(block[2]));
                }
                changed = true;
                continue;
            }
        } else if lines[i].starts_with('[') && REPORT.is_match(lines[i]) {
            // Checkstyle often alternates two rules on each line. Keep the
            // first appearance order and every position, including repeats.
            let mut groups = Vec::<String>::new();
            let mut index = HashMap::new();
            while let Some(c) = lines.get(i).and_then(|line| REPORT.captures(line)) {
                let field = |n| c.get(n).map(|m| m.as_str());
                let pos = if c.get(3).is_some() { 3 } else { 5 };
                let key = (field(1)?, field(2)?, field(pos + 1)?);
                let at = *index.entry(key).or_insert_with(|| {
                    groups.push(format!("{}{}: {} @ ", key.0, key.1, key.2));
                    groups.len() - 1
                });
                if !groups[at].ends_with(" @ ") {
                    groups[at].push_str(", ");
                }
                groups[at].push_str(field(pos)?);
                i += 1;
            }
            if groups.len() < i - start {
                out.extend(groups.into_iter().map(Cow::Owned));
                changed = true;
                continue;
            }
        }
        i = i.max(start + 1);
        out.extend(lines[start..i].iter().copied().map(Cow::Borrowed));
    }
    changed.then(|| out.join("\n"))
}

/// Preserve every non-frame line and the first copy of each complete stack.
/// Line numbers refer to the original stream, before any other filtering.
pub(in crate::domain::chat::command_filter::native) fn stacks(text: &str) -> Option<String> {
    fn frame(line: &str) -> bool {
        line.starts_with([' ', '\t'])
            && line
                .trim_start()
                .strip_prefix("at ")
                .is_some_and(|s| s.contains('(') && s.contains(')'))
    }
    let lines: Vec<_> = text.lines().collect();
    let mut seen = HashMap::new();
    let mut result = String::new();
    let mut start = 0;
    let mut i = 0;
    while i < lines.len() {
        if !frame(lines[i]) {
            i += 1;
            continue;
        }
        let first = i;
        while i < lines.len() && frame(lines[i]) {
            i += 1;
        }
        let block = &lines[first..i];
        let original = *seen.entry(block).or_insert(first);
        if original != first {
            for line in &lines[start..first] {
                result.push_str(line);
                result.push('\n');
            }
            result.push_str(&format!(
                "    ... {} frames repeated from line {}\n",
                block.len(),
                original + 1
            ));
            start = i;
        }
    }
    if start == 0 {
        return None;
    }
    result.push_str(&lines[start..].join("\n"));
    Some(result)
}

#[cfg(test)]
mod tests {
    use crate::domain::chat::command_filter::filter;

    #[test]
    fn javac_groups_only_complete_matching_diagnostics_with_their_sources() {
        let msg = "error: incompatible types: int cannot be converted to String";
        let text = format!("src/Цена.java:4: {msg}\nString x = 1;\n           ^\nC:\\api\\Price.java:8: {msg}\nString y = 2;\n           ^\n2 errors");
        let grouped = filter("javac -d out A.java", "", &text, 1).unwrap();
        assert_eq!(grouped.filter, "javac");
        assert_eq!(grouped.stderr, format!("{msg}\nsrc/Цена.java:4\nString x = 1;\n           ^\nC:\\api\\Price.java:8\nString y = 2;\n           ^\n2 errors"));
        for partial in [
            text.replace("2 errors", ""),
            text.replace("2 errors", "unknown errors"),
            text.replacen('^', "~", 1),
            text.replacen("error:", "warning:", 1),
            text.replacen("^", "^\n  symbol: A", 1),
        ] {
            assert!(filter("javac A.java", "", &partial, 1).is_none());
        }
        assert!(filter("javac -verbose A.java", "", &text, 1).is_none());
    }

    #[test]
    fn checkstyle_preserves_severity_message_file_rule_positions_and_module() {
        let line = "[ERROR] src/Order.java:2:7: Missing space [WhitespaceAround]";
        let lines = [
            line.to_string(),
            line.replace("ERROR", "WARN"),
            line.replace("Order", "Item"),
            line.replace("WhitespaceAround", "WhitespaceAfter"),
            line.replace("Missing", "Extra"),
            line.replace("2:7", "30:8"),
            "> Task :billing:checkstyleMain".into(),
            line.into(),
        ];
        let text = lines.join("\n");
        for cmd in [
            "checkstyle -c checks.xml src",
            "java -jar lib/checkstyle-10-all.jar src",
        ] {
            let got = filter(cmd, &text, "audit failed", 1).unwrap();
            assert_eq!(got.filter, "checkstyle");
            assert_eq!(got.stderr, "audit failed");
            assert!(got.stdout.starts_with(
                "[ERROR] src/Order.java: Missing space [WhitespaceAround] @ 2:7, 30:8\n"
            ));
            for value in ["[WARN]", "Item.java", "WhitespaceAfter", "Extra space"] {
                assert!(got.stdout.contains(value));
            }
            assert!(got
                .stdout
                .ends_with(&format!("> Task :billing:checkstyleMain\n{line}")));
        }
        assert!(filter("java -jar unrelated.jar", &text, "", 1).is_none());
    }

    #[test]
    fn spring_preserves_distinct_causes_threads_and_suppressed_errors_beyond_the_catalog_cap() {
        assert!(filter(
            "gradle bootRun",
            "Started App in 1s\nFATAL connection lost",
            "",
            1
        )
        .is_none());
        let frames = "\tat shop.Price.total(Price.java:7)\n\tat shop.Order.submit(Order.java:41)";
        let cause = "Caused by: org.hibernate.exception.JDBCConnectionException";
        let log = format!("ERROR [api] first\n{frames}\n{cause}\nSQLState: 08001\n{}WARN [billing] retry\n{frames}\nCaused by: constraint violation\nSQLState: 23505\n\tSuppressed: close failed\n{}",
            "WARN waiting\n".repeat(32), frames.replace(":7", ":8"));
        for exit in [0, 1] {
            let out = filter("./gradlew bootRun", &log, frames, exit).unwrap();
            assert_eq!(out.stderr, frames);
            assert_eq!(
                out.stdout,
                log.replace(
                    &format!("retry\n{frames}"),
                    "retry\n    ... 2 frames repeated from line 2"
                )
            );
        }
        for detail in [
            "SQLState: 23505",
            "Suppressed: close failed",
            "Caused by: timeout",
            frames,
        ] {
            let once = format!("Started App in 1s\n{detail}");
            assert!(filter("mvn spring-boot:run", &once, "", 0).is_none());
        }
    }

    #[test]
    fn maven_keeps_module_and_runner_for_identically_named_parameterized_tests() {
        let report = "[ERROR] shop.PriceIT.amount(int)[7] expected: <14> but was: <1>";
        let first = "[INFO] --- surefire:3.2.5:test (default-test) @ api ---";
        let second = "[INFO] --- failsafe:3.5.2:integration-test (default) @ billing ---";
        let text = format!("{first}\n{report}\n[INFO]\n{second}\n{report}\n[INFO] BUILD FAILURE");
        let result = filter("./mvnw verify", &text, "", 1).unwrap();
        assert_eq!(result.stdout, text.replace("[INFO]\n", ""));
    }

    #[test]
    fn gradle_checks_both_streams_and_keeps_retries() {
        let retry = "PriceIT > amount(int) > [7] 7";
        let out = format!("> Task :billing:test FAILED\nPriceIT > other PASSED\n{retry} FAILED\n    expected: <14> but was: <1>\n{retry} PASSED\nPriceIT > ignored SKIPPED");
        let err = "13 tests completed, 1 failed\nBUILD FAILED in 3s";
        let result = filter("./gradlew test", &out, err, 1).unwrap();
        assert_eq!(result.stdout, out.replace("PriceIT > other PASSED\n", ""));
        assert_eq!(result.stderr, err);
        assert!(filter("./gradlew test", &out, err, 0).is_none());
        assert!(filter(
            "./gradlew test",
            &format!("{out}\nBUILD SUCCESSFUL in 1s"),
            err,
            1
        )
        .is_none());
    }
}

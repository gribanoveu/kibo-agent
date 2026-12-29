use super::*;

#[derive(Deserialize)]
struct Examples {
    tests: BTreeMap<String, Vec<Example>>,
}

#[derive(Deserialize)]
struct Example {
    name: String,
    input: String,
    expected: String,
}

#[test]
fn all_vendored_examples_match() {
    let rules = &CATALOG.as_ref().unwrap().filters;
    let examples = toml::from_str::<Examples>(SOURCE).unwrap();
    assert_eq!(rules.len(), 62);
    assert!(rules.keys().eq(examples.tests.keys()));
    let mut count = 0;
    for (name, cases) in examples.tests {
        for case in cases {
            let actual = rules[&name].apply(&case.input, true);
            // TOML multiline strings may include a final newline, as in rtk verify.
            assert_eq!(
                actual.trim_end_matches('\n'),
                case.expected.trim_end_matches('\n'),
                "{name}: {}",
                case.name
            );
            count += 1;
        }
    }
    assert_eq!(count, 151);
}

fn rule(fields: &str) -> Filter {
    toml::from_str(&format!(
        "description='test'\nmatch_command='^test'\n{fields}"
    ))
    .unwrap()
}

#[test]
fn ansi_then_chained_replacements_then_whole_output_before_line_filters() {
    let f = rule(
        r#"
strip_ansi = true
replace = [
  {pattern = '^start (\d+)$', replacement = 'number $1'},
  {pattern = '^number', replacement = 'end'}
]
match_output = [
  {pattern = 'end 42\ndone', unless = 'warning', message = 'first'},
  {pattern = 'done', message = 'second'}
]
strip_lines_matching = ['done']
"#,
    );
    let text = "\x1b[1;31mstart 42\x1b[0m\r\ndone\r\n";
    assert_eq!(f.apply(text, true), "first");
    assert_eq!(f.apply(&format!("{text}warning"), true), "second");
    assert_eq!(f.apply(text, false), "end 42");
}

#[test]
fn selection_is_ordered_and_exclusions_fall_through() {
    let rules: Catalog = toml::from_str(
        r#"
[filters.z]
description = "fallback"
match_command = "^test"
[filters.a]
description = "preferred"
match_command = "^test"
exclude_command = "skip"
"#,
    )
    .unwrap();
    assert_eq!(rules.select("test").unwrap().0, "a");
    assert_eq!(rules.select("test skip").unwrap().0, "z");
    assert_eq!(filter("jj log", "x", "", 0).unwrap().filter, "jj");
    assert!(filter("jj log --patch", "x", "", 0).is_none());
    for command in [
        "unknown",
        "rsync && gcc",
        "gcc | head",
        "gcc; echo ok",
        "gcc\nls",
        "gcc $(date)",
        "gcc `date`",
        "gcc > out",
        "gcc %CMD%",
        "gcc 'a;b'",
    ] {
        assert!(filter(command, "x", "", 0).is_none(), "{command}");
    }
}

#[test]
fn keep_then_unicode_truncation_then_tail_then_cap_including_the_marker() {
    let f = rule(
        r#"
keep_lines_matching = ['keep']
truncate_lines_at = 6
tail_lines = 2
max_lines = 2
"#,
    );
    assert_eq!(
        f.apply("keep one\nignore\n🦀ёжkeep\nkeep two\nother", true),
        "... (1 lines omitted)\n🦀ёж...\n... (1 lines truncated)"
    );
    assert_eq!(f.apply("keepёж", true), "keepёж");
    assert_eq!(f.apply("ignore", true), "");
}

#[test]
fn errors_cannot_become_success_or_disappear() {
    assert_eq!(filter("gcc", "", "", 0).unwrap().stdout, "gcc: ok");
    assert_eq!(filter("gcc", "", "error", 1).unwrap().stdout, "");
    assert!(filter("gcc", "In file included from x", "", 1).is_none());
    let text = "total size is 10";
    assert_eq!(filter("rsync", text, "", 1).unwrap().stdout, text);
    let warning = "Build complete!\nwarning: deprecated";
    assert_eq!(
        filter("swift build", warning, "", 0).unwrap().stdout,
        warning
    );
}

#[test]
fn streams_are_separate_unless_the_filter_requests_both() {
    let stderr = "Java Home: /java\nwarning\n";
    let separate = filter("gcc", "ok", stderr, 0).unwrap();
    assert_eq!(
        (separate.stdout.as_str(), separate.stderr.as_str()),
        ("ok", stderr)
    );
    for stdout in ["result", "result\n"] {
        let merged = filter("liquibase status", stdout, stderr, 0).unwrap();
        assert_eq!(merged.stdout, "result\nwarning");
        assert!(merged.stderr.is_empty());
    }
    assert_eq!(filter("liquibase", "", "error", 1).unwrap().stdout, "error");
}

#[test]
fn spring_boot_matches_supported_launchers_and_keeps_failures() {
    let log = "INFO Initializing Spring\nWARN deprecated\nStarted App in 1s";
    for command in [
        "mvn spring-boot:run",
        "gradle bootRun",
        "java -jar build/my-Spring.jar",
        "./gradlew bootRun",
        "./mvnw spring-boot:run",
        r".\gradlew.bat :app:bootRun",
        "mvnw.cmd spring-boot:run",
    ] {
        let result = filter(command, log, "", 0).unwrap();
        assert_eq!(result.filter, "spring-boot");
        assert!(filter(command, "INFO startup\nERROR Application run failed", "", 1).is_none());
        assert_eq!(result.stdout, "WARN deprecated\nStarted App in 1s");
    }
    for command in [
        "./gradlew bootRun | tail",
        "./mvnw spring-boot:run 2>&1",
        "java -jar app.jar",
    ] {
        assert!(filter(command, log, "", 0).is_none());
    }
}

#[test]
fn preparation_is_limited_to_direct_foreground_tools_with_plain_paths() {
    use crate::domain::chat::command_exec::CommandRequest;
    let ask = |cmd: &str| CommandRequest {
        command: cmd.into(),
        ..Default::default()
    };
    for (cmd, flag) in [
        ("vitest run", "--reporter=dot"),
        (
            "./node_modules/.bin/vitest run src/app.test.tsx",
            "--reporter=dot",
        ),
        ("eslint .", "--no-color"),
        ("./node_modules/.bin/eslint src", "--no-color"),
    ] {
        let request = ask(cmd);
        let prepared = prepare(&request, true).unwrap();
        assert_eq!(prepared, format!("{cmd} {flag}"));
        assert!(prepare(&ask(&prepared), true).is_none());
        assert!(prepare(&request, false).is_none());
        assert!(prepare(
            &CommandRequest {
                raw: Some(true),
                ..ask(cmd)
            },
            true
        )
        .is_none());
        assert!(prepare(
            &CommandRequest {
                background: Some(true),
                ..ask(cmd)
            },
            true
        )
        .is_none());
    }
    for cmd in [
        "vitest",
        "vitest run --reporter=json",
        "vitest run --watch",
        "vitest run -u",
        "vitest run && echo x",
        "vitest run\nls",
        "vitest run | head",
        "vitest run 2>&1",
        "vitest run $TEST",
        "vitest run 'abc'",
        "bun run test",
        "npm run lint",
        "pnpm exec eslint .",
        "eslint --format json",
        "eslint -fjson",
        "eslint --fix",
        "eslint **/*.js",
        "eslint . # skip",
        "eslint . >report",
        "other/eslint .",
    ] {
        assert!(prepare(&ask(cmd), true).is_none(), "{cmd}");
    }
}

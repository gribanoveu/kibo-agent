//! Recognize a small grammar, never strip a suffix
//! from arbitrary shell source. Keep the producer's exact spelling.
use super::native;
use crate::domain::chat::{command_exec::CommandRequest, command_parser};
use tree_sitter::Node;

/// Unlike risk assessment, rewriting also requires plain, unquoted spelling.
/// Inspect every child so assignments, redirects and comments cannot vanish.
fn words<'a>(line: &'a str, command: Node) -> Option<Vec<&'a str>> {
    if command.kind() != "command" {
        return None;
    }
    let mut words = Vec::new();
    for child in command.children(&mut command.walk()) {
        let text = &line[child.byte_range()];
        if !matches!(child.kind(), "command_name" | "word" | "number")
            || command_parser::literal(line, child)?.as_str() != text
        {
            return None;
        }
        words.push(text);
    }
    Some(words)
}

#[derive(Debug, PartialEq)]
enum Selection<'a> {
    Tail(&'a str, usize),
    Head,
}

fn parse(line: &str) -> Option<Selection<'_>> {
    if !line.contains('|') {
        return None;
    }
    // The shell and Bash grammar need not agree on invisible separators.
    if !line
        .bytes()
        .all(|c| c.is_ascii_graphic() || matches!(c, b' ' | b'\t'))
    {
        return None;
    }
    let tree = command_parser::parse(line)?;
    let root = tree.root_node();
    if root.has_error() || root.child_count() != 1 {
        return None;
    }
    let pipeline = root.child(0)?;
    if pipeline.kind() != "pipeline"
        || !matches!(pipeline.child_count(), 3 | 5)
        || pipeline.child(1)?.kind() != "|"
    {
        return None;
    }
    let left = pipeline.child(0)?;
    let command = match left.kind() {
        "command" => left,
        "redirected_statement" if left.child_count() == 2 => {
            let redirect = left.child(1)?;
            if redirect.kind() != "file_redirect"
                || &line[redirect.byte_range()] != "2>&1"
                || !line[..redirect.start_byte()].ends_with([' ', '\t'])
            {
                return None;
            }
            left.child(0)?
        }
        _ => return None,
    };
    // Never strip head (early close) or grep (content selection). We only
    // identify these cases to label the status of the unchanged pipeline.
    let grep = pipeline.child_count() == 5;
    if grep {
        let middle = pipeline.child(2)?;
        if pipeline.child(3)?.kind() != "|"
            || middle.kind() != "command"
            || middle.child_count() != 3
            || &line[middle.child(0)?.byte_range()] != "grep"
            || &line[middle.child(1)?.byte_range()] != "-E"
            || command_parser::literal(line, middle.child(2)?).is_none()
        {
            return None;
        }
    }
    let suffix = words(line, pipeline.child(if grep { 4 } else { 2 })?)?;
    let (selector, count) = match suffix.as_slice() {
        [name, "-n", n] => (*name, *n),
        [name, arg] => (
            *name,
            arg.strip_prefix("-n").or_else(|| arg.strip_prefix('-'))?,
        ),
        _ => return None,
    };
    if count.starts_with('0') || !count.bytes().all(|c| c.is_ascii_digit()) {
        return None;
    }
    let count = count.parse::<usize>().ok()?;
    let producer = &line[..left.end_byte()];
    let plain = &line[command.byte_range()];
    let words = words(line, command)?;
    let supported = match words.as_slice() {
        ["cargo", "test" | "build" | "check" | "clippy", args @ ..]
        | ["cargo", "nextest", "run", args @ ..] => args.iter().all(|a| {
            matches!(
                *a,
                "--no-fail-fast"
                    | "--workspace"
                    | "--all-features"
                    | "--lib"
                    | "--release"
                    | "--offline"
                    | "--locked"
            )
        }),
        ["vitest" | "./node_modules/.bin/vitest", "run"]
        | ["bun", "test"]
        | ["vite", "build"]
        | ["tsc", "--noEmit"]
        | ["bun", "run", "tsc", "--noEmit"]
        | ["cargo", "tauri", "build"]
        | ["bun", "run", "tauri", "build"]
        | ["gradle" | "./gradlew", "build" | "test" | "check"] => true,
        ["mvn" | "./mvnw", args @ ..] => {
            let goals: Vec<_> = args
                .iter()
                .copied()
                .filter(|a| {
                    !matches!(
                        *a,
                        "-o" | "-q"
                            | "-B"
                            | "-ntp"
                            | "--offline"
                            | "--batch-mode"
                            | "--no-transfer-progress"
                    )
                })
                .collect();
            matches!(
                goals.as_slice(),
                ["test" | "verify"] | ["clean", "test" | "verify"]
            )
        }
        _ => false,
    };
    if !supported {
        return None;
    }
    let handler = native::Handler::select(&native::launcher(plain))?;
    match selector {
        "tail" if !grep && (left.kind() == "command" || handler.accepts_merged()) => {
            Some(Selection::Tail(producer, count))
        }
        "head" => Some(Selection::Head),
        _ => None,
    }
}

pub(crate) fn ends_in_head(line: &str) -> bool {
    line.contains("head") && parse(line) == Some(Selection::Head)
}

pub(crate) fn prepare(request: &CommandRequest, enabled: bool) -> Option<String> {
    if !enabled
        || request.raw == Some(true)
        || request.background == Some(true)
        || request.original_command.is_some()
    {
        return None;
    }
    match parse(&request.command)? {
        Selection::Tail(producer, _) => Some(producer.to_owned()),
        Selection::Head => None,
    }
}

/// Use the original count only for the exact producer approved for execution.
/// A final LF terminates the last line, it does not add another empty line.
pub(crate) fn fallback<'a>(request: &CommandRequest, stdout: &'a str) -> Option<&'a str> {
    let Selection::Tail(producer, count) = parse(request.original_command.as_deref()?)? else {
        return None;
    };
    if producer != request.command {
        return None;
    }
    let (offset, _) = stdout
        .strip_suffix('\n')
        .unwrap_or(stdout)
        .rmatch_indices('\n')
        .nth(count - 1)?;
    Some(&stdout[offset + 1..])
}

#[test]
fn tail_only_rewrites_known_foreground_checks() {
    for line in [
        "mvn --offline --batch-mode verify | tail -20",
        "cargo clippy --workspace 2>&1 | tail -50",
        "cargo tauri build | tail -40",
        "bun run tauri build | tail -20",
        "tsc --noEmit | tail -20",
        "vite build 2>&1 | tail -20",
        "./gradlew test | tail -20",
        "mvn -o verify -q 2>&1 | tail -60",
        "cargo test | tail -60",
        "  cargo\ttest 2>&1|tail -n 10  ",
        "cargo nextest run --no-fail-fast 2>&1|tail -n 20",
        "vitest run | tail -n40",
        "mvn -o -q verify 2>&1 | tail -60",
        "./mvnw clean test | tail -1",
    ] {
        let request = CommandRequest {
            command: line.into(),
            ..Default::default()
        };
        assert_eq!(
            prepare(&request, true).unwrap(),
            line.split('|').next().unwrap().trim_end()
        );
        assert_eq!(prepare(&request, false), None);
        for bypass in [
            CommandRequest {
                raw: Some(true),
                ..request.clone()
            },
            CommandRequest {
                background: Some(true),
                ..request.clone()
            },
            CommandRequest {
                original_command: Some(line.into()),
                ..request
            },
        ] {
            assert_eq!(prepare(&bypass, true), None);
        }
    }
    for line in [
        "git log | tail -10",
        "cargo test |& tail -10",
        "cargo test && echo ok | tail -10",
        "cargo test | tail -10;",
        "cargo test | tail -10 &",
        "cargo test | tail -10 # ignore",
        "cargo test | tail -10 >file",
        "cargo test 2>&1 2>&1 | tail -10",
        "cargo test | tail -n $N",
        "cargo test | tail -n $(echo 10)",
        "cargo test | tail -n '10'",
        "cargo 'test' | tail -10",
        "FOO=x cargo test | tail -10",
        "(cargo test) | tail -10",
        "cargo test | tail -10 |",
        "cargo test | tail -10 &&",
        "cargo test | tail -10\n",
        "cargo test | tail -10\0",
        "mvn deploy | tail -30",
        "mvn verify deploy -q | tail -50",
        "mvn verify | grep FAIL | head -40",
        "cargo tauri build 2>&1 | tail -20",
        "mvn verify | grep -E \"$pattern\" | head -5",
        "mvn verify | grep -E ERROR | tail -5",
        "vitest run | grep FAIL | tail -10",
        "bun test | tail -f",
        "cargo test | tail -n +2",
        "cargo test | tail -0",
        "cargo test | tail -2 file",
        "cargo test | tail -3 && echo ok",
        "cargo test\n| tail -5",
        "cargo test >file | tail -5",
        "cargo test | tail -2; exit",
        "echo 'cargo test | tail -2'",
        "cargo test -- --ignored | tail -5",
        "cargo test | tail -99999999999999999999999",
    ] {
        assert!(parse(line).is_none(), "{line}");
    }
}

#[test]
fn head_is_recognized_but_never_removed() {
    for command in [
        "cargo test | head -5",
        "mvn -o verify 2>&1 | grep -E 'Tests run|BUILD|ERROR' | head -n 40",
        r#"mvn verify | grep -E "Tests run|BUILD|ERROR" | head -40"#,
    ] {
        assert!(ends_in_head(command), "{command}");
        assert_eq!(
            prepare(
                &CommandRequest {
                    command: command.into(),
                    ..Default::default()
                },
                true
            ),
            None
        );
    }
}

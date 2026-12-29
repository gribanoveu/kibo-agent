//! OC-25.1 experiment. Recognize a small grammar, never strip a suffix
//! from arbitrary shell source. Keep the producer's exact spelling.
use super::native;
use crate::domain::chat::command_exec::CommandRequest;

fn parse(line: &str) -> Option<(&str, usize)> {
    if line.contains(['\n', '\r']) {
        return None;
    }
    let (producer, suffix) = line.split_once('|')?;
    let suffix: Vec<_> = suffix
        .split([' ', '\t'])
        .filter(|s| !s.is_empty())
        .collect();
    let count = match suffix.as_slice() {
        ["tail", "-n", n] => *n,
        ["tail", arg] => arg.strip_prefix("-n").or_else(|| arg.strip_prefix('-'))?,
        _ => return None,
    };
    if count.starts_with('0') || !count.bytes().all(|c| c.is_ascii_digit()) {
        return None;
    }
    let count = count.parse::<usize>().ok()?;
    let producer = producer.trim_end_matches([' ', '\t']);
    let plain = producer
        .strip_suffix("2>&1")
        .filter(|s| s.ends_with([' ', '\t']))
        .unwrap_or(producer);
    if !plain
        .bytes()
        .all(|c| c.is_ascii_alphanumeric() || b" ./_-\t".contains(&c))
    {
        return None;
    }
    let words: Vec<_> = plain.split_ascii_whitespace().collect();
    let supported = match words.as_slice() {
        ["cargo", "test" | "build" | "check", args @ ..]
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
        ["vitest" | "./node_modules/.bin/vitest", "run"] | ["bun", "test"] => true,
        ["mvn" | "./mvnw", args @ ..] => {
            let goals: Vec<_> = args
                .iter()
                .copied()
                .filter(|a| !matches!(*a, "-o" | "-q" | "-B" | "-ntp"))
                .collect();
            matches!(
                goals.as_slice(),
                ["test" | "verify"] | ["clean", "test" | "verify"]
            )
        }
        _ => false,
    };
    if !supported || !native::Handler::select(&native::launcher(plain))?.accepts_merged() {
        return None;
    }
    Some((producer, count))
}

pub(crate) fn prepare(request: &CommandRequest, enabled: bool) -> Option<String> {
    if !enabled
        || request.raw == Some(true)
        || request.background == Some(true)
        || request.original_command.is_some()
    {
        return None;
    }
    Some(parse(&request.command)?.0.to_owned())
}

/// Use the original count only for the exact producer approved for execution.
/// A final LF terminates the last line, it does not add another empty line.
pub(crate) fn fallback<'a>(request: &CommandRequest, stdout: &'a str) -> Option<&'a str> {
    let (producer, count) = parse(request.original_command.as_deref()?)?;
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
        "mvn -o verify -q 2>&1 | tail -60",
        "cargo test | tail -60",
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
        "mvn deploy | tail -30",
        "mvn verify deploy -q | tail -50",
        "mvn verify | grep FAIL | head -40",
        "cargo test | head -5",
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

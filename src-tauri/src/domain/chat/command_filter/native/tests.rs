//! Captured from a small Rust/Bun/TypeScript project with a two-commit Git history.
//! Only temporary paths and trailing whitespace have been normalized.
use super::super::{filter, FilteredOutput};

const CARGO: &str = include_str!("fixtures/cargo.out.txt");
const BUILD: &str = include_str!("fixtures/cargo.err.txt");
const BUN: &str = include_str!("fixtures/bun.err.txt");
const TSC: &str = include_str!("fixtures/tsc.out.txt");
const STATUS: &str = include_str!("fixtures/git-status.out.txt");
const LOG: &str = include_str!("fixtures/git-log.out.txt");
const DIFF: &str = include_str!("fixtures/git-diff.out.txt");

fn shorter(command: &str, stdout: &str, stderr: &str, exit: i32) -> FilteredOutput {
    let candidate = filter(command, stdout, stderr, exit).unwrap_or_else(|| panic!("{command}"));
    let before = (stdout.chars().count(), stderr.chars().count());
    let after = (
        candidate.stdout.chars().count(),
        candidate.stderr.chars().count(),
    );
    assert!(
        after.0 <= before.0 && after.1 <= before.1 && after != before,
        "{command}"
    );
    candidate
}

#[test]
fn cargo_keeps_failure_bodies_and_compiler_diagnostics() {
    let result = shorter("cargo test --lib", CARGO, BUILD, 101);
    assert_eq!(result.filter, "cargo-test");
    assert!(!result.stdout.contains("test green"));
    assert!(result.stdout.contains("test red ... FAILED"));
    assert!(result.stdout.contains("test keep_me ... ok"));
    assert!(result.stdout.contains("left: \"ёж\""));
    assert!(result.stdout.contains("2 passed; 1 failed"));
    assert!(!result.stderr.contains("Compiling"));
    assert!(result.stderr.contains("error: test failed"));
    assert!(filter("cargo test", "", BUILD, 101).is_none());
}

#[test]
fn cargo_resets_between_suites_and_keeps_ignored_tests() {
    let suite = "running 2 tests\ntest green ... ok\ntest skipped ... ignored\ntest result: ok. 1 passed; 0 failed; 1 ignored\n";
    let both = format!("{CARGO}{suite}");
    let out = shorter("cargo test", &both, "", 101).stdout;
    assert!(!out.contains("green"));
    assert!(out.contains("skipped ... ignored"));
    assert_eq!(out.matches("test result:").count(), 2);
    assert!(shorter("cargo test", suite, "", 0)
        .stdout
        .contains("1 passed"));
}

#[test]
fn bun_recognizes_either_stream_and_preserves_a_failure() {
    let report = BUN.replace("Expected: 2", "Expected: 2\n(pass) quoted output");
    let result = shorter("bun test sample.test.ts", "app message", &report, 1);
    assert_eq!(result.filter, "bun-test");
    assert_eq!(result.stdout, "app message");
    assert!(!result.stderr.contains("(pass) ok"));
    for line in [
        "(pass) quoted output",
        "(fail) красный",
        "Expected: 2",
        "Received: 1",
        "2 pass",
        "1 fail",
        "sample.test.ts:",
    ] {
        assert!(result.stderr.contains(line), "{line}");
    }
    let merged = shorter("bun test", &report, "warning", 1);
    assert_eq!(merged.stdout, result.stderr);
    assert_eq!(merged.stderr, "warning");
    assert!(filter("bun test", "", "(pass) partial\nerror: crash", 1).is_none());
}

#[test]
fn bun_drops_empty_passing_file_headings_but_not_warnings() {
    let report = "a.test.ts:\n(pass) first\n\nb.test.ts:\nwarning: value\n(pass) second\n\n 2 pass\n 0 fail\nRan 2 tests across 2 files.";
    let result = shorter("bun test", "", report, 0);
    assert!(!result.stderr.contains("a.test.ts:"));
    assert!(result.stderr.contains("b.test.ts:\nwarning: value"));
    assert!(result.stderr.contains("2 pass"));
}

#[test]
fn tsc_keeps_each_location_and_distinct_messages_for_the_same_code() {
    for command in ["tsc --noEmit", "bun run tsc --noEmit", "bunx tsc"] {
        let result = shorter(command, TSC, "warning", 2);
        assert_eq!(result.filter, "tsc");
        assert_eq!(result.stderr, "warning");
        assert_eq!(result.stdout.matches("TS2322").count(), 2);
        assert!(result.stdout.contains("sample.ts(1,7), sample.ts(3,7)"));
        assert!(result.stdout.contains("sample.ts(2,7)"));
        assert!(result.stdout.contains("type 'boolean'"));
    }
    assert!(filter("tsc", &format!("{TSC}  extra detail"), "", 2).is_none());
}

#[test]
fn git_status_keeps_both_sides_of_the_index_and_untracked_paths() {
    let result = shorter("git status", STATUS, "warning", 0);
    assert_eq!(result.filter, "git-status");
    assert_eq!(result.stderr, "warning");
    assert!(result.stdout.starts_with("Entries: 3\nOn branch main"));
    assert!(!result.stdout.contains("git restore"));
    for part in [
        "Changes to be committed:",
        "Changes not staged",
        "Untracked files:",
        "sample.test.ts",
        "src/lib.rs",
        "Cargo.lock",
    ] {
        assert!(result.stdout.contains(part), "{part}");
    }
}

#[test]
fn git_log_preserves_full_ids_messages_and_parents() {
    let input = LOG.replacen("Author:", "Merge: 0123 4567\nAuthor:", 1);
    let result = shorter("git log -2", &input, "", 0);
    assert!(filter("git log -p", &format!("{LOG}\n{DIFF}"), "", 0).is_none());
    assert_eq!(result.filter, "git-log");
    assert!(result.stdout.starts_with("Commits: 2\n"));
    for line in input.lines().filter(|l| !l.is_empty()) {
        let content = line
            .strip_prefix("commit ")
            .or_else(|| line.strip_prefix("Author: "))
            .or_else(|| line.strip_prefix("Date:"))
            .unwrap_or(line);
        assert!(result.stdout.contains(content.trim()), "{line}");
    }
}

#[test]
fn git_diff_counts_only_changes_and_keeps_unicode_edits() {
    let result = shorter("git diff --exit-code", DIFF, "warning", 1);
    assert_eq!(result.filter, "git-diff");
    assert_eq!(result.stderr, "warning");
    assert!(result.stdout.starts_with("+1 -1 (4 context lines omitted)"));
    assert!(!result.stdout.contains("println!"));
    for line in DIFF.lines().filter(|l| !l.starts_with(' ')) {
        assert!(result.stdout.contains(line), "{line}");
    }
    assert!(shorter("git diff --cached", &DIFF.repeat(2), "", 0)
        .stdout
        .starts_with("+2 -2"));
}

#[test]
fn no_rewrite_for_machine_formats_unrecognized_commands_or_larger_results() {
    for (command, text, code) in [
        ("git status --porcelain", " M app.ts", 0),
        ("git status -z", STATUS, 0),
        ("git log --format=full", LOG, 0),
        ("git log --oneline", "abcd123 message", 0),
        ("git status", STATUS, 128),
        ("git diff --binary", DIFF, 0),
        ("git diff", "diff --git a/x b/x\n@@ -1 +1 @@\n a\n-b\n+c", 0),
        ("git diff", DIFF, 128),
        ("git diff | head", DIFF, 0),
        ("cargo test && git status", CARGO, 0),
        ("cargo tester", CARGO, 0),
        ("bun run test", BUN, 1),
        ("tsc", "a(1,1): error TS123: bad", 1),
    ] {
        assert!(filter(command, text, "", code).is_none(), "{command}");
    }
}

#[test]
fn only_a_final_standalone_stderr_merge_is_accepted_for_build_reports() {
    let plain = shorter("bun test", BUN, "", 1);
    for cmd in ["bun test 2>&1", "bun test\t2>&1  "] {
        assert_eq!(shorter(cmd, BUN, "", 1), plain);
    }
    for cmd in [
        "bun test2>&1",
        "bun test 2>&1 | tail",
        "bun test 2>&1 && echo ok",
        "bun test 2>&1 2>&1",
        "bun test > log 2>&1",
        "bun test 2>&1\n",
        "bun test 2>&1 -u",
        "bun test '2>&1'",
        "bun test 1>&2",
        "bun test 2>&1; pwd",
    ] {
        assert!(filter(cmd, BUN, "", 1).is_none(), "{cmd}");
    }
    assert!(filter("git diff 2>&1", DIFF, "", 0).is_none());
    assert!(filter("gcc 2>&1", "warning", "", 0).is_none());
    assert_eq!(
        shorter("cargo test 2>&1", CARGO, "", 1).filter,
        "cargo-test"
    );
    assert_eq!(shorter("tsc 2>&1", TSC, "", 1).filter, "tsc");
}

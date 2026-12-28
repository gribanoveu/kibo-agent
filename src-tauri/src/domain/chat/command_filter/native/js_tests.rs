//! Default human-readable reports only. Script names are hints, so require a
//! complete summary and account for every passing file before dropping progress.
use super::{LazyLock, Regex, ANSI};

#[derive(Clone, Copy, PartialEq)]
pub(in crate::domain::chat::command_filter) enum Runner {
    Jest,
    Vitest,
    Script,
}

pub(super) fn select(words: &[&str]) -> Option<Runner> {
    let (tool, args) = match words {
        ["bun" | "npm" | "pnpm" | "yarn", "run", tool, args @ ..]
        | ["npm" | "pnpm" | "yarn", "exec", tool, args @ ..]
        | ["bunx" | "npx" | "bun" | "pnpm" | "yarn", tool, args @ ..] => (*tool, args),
        ["npm", "test", args @ ..] => ("test", args),
        [tool, args @ ..] => (*tool, args),
        [] => return None,
    };
    if args.iter().any(|a| {
        a.starts_with("--watch")
            || a.starts_with("--reporter")
            || a.starts_with("--json")
            || a.starts_with("--outputFile")
    }) {
        return None;
    }
    match tool {
        "jest" => Some(Runner::Jest),
        "vitest" | "./node_modules/.bin/vitest" => Some(Runner::Vitest),
        "test" | "build" if words[0] != tool => Some(Runner::Script),
        _ => None,
    }
}

impl Runner {
    pub(super) fn apply(
        self,
        stdout: &str,
        stderr: &str,
        exit: i32,
    ) -> Option<(&'static str, Option<String>, Option<String>)> {
        if !matches!(exit, 0 | 1) {
            return None;
        }
        let out = ANSI.replace_all(stdout, "");
        let err = ANSI.replace_all(stderr, "");
        let mut reports = [(&out, stdout, true), (&err, stderr, false)]
            .into_iter()
            .flat_map(|(plain, original, is_out)| {
                plain.lines().enumerate().filter_map(move |(i, line)| {
                    let runner = if line.starts_with("Test Suites:") {
                        Self::Jest
                    } else if line.trim_start().starts_with("Test Files ") {
                        Self::Vitest
                    } else {
                        return None;
                    };
                    Some((runner, plain, original, is_out, i))
                })
            });
        let (runner, plain, original, is_out, end) = reports.next()?;
        if reports.next().is_some() || (self != Self::Script && self != runner) {
            return None;
        }
        let lines: Vec<_> = plain.lines().collect();
        let (name, progress, passed) = runner.validate(&lines, end, exit)?;
        let mut found = 0;
        let mut kept = Vec::new();
        for (i, line) in original.lines().enumerate() {
            if i < end && progress.is_match(lines[i]) {
                found += 1;
                // A passing suite can introduce console warnings or verbose
                // test names. Leave their file heading attached.
                let next = lines[i + 1];
                if next.is_empty()
                    || progress.is_match(next)
                    || next.starts_with("FAIL ")
                    || next.starts_with(" ❯ ")
                {
                    continue;
                }
            }
            kept.push(line);
        }
        if found != passed || kept.len() == lines.len() {
            return None;
        }
        let result = Some(kept.join("\n"));
        Some(if is_out {
            (name, result, None)
        } else {
            (name, None, result)
        })
    }

    fn validate(
        self,
        lines: &[&str],
        end: usize,
        exit: i32,
    ) -> Option<(&'static str, &'static Regex, usize)> {
        let (name, summary, progress) = match self {
            Self::Jest => {
                static SUMMARY: LazyLock<Regex> = LazyLock::new(|| {
                    Regex::new(r"^Test Suites:\s+(?:(\d+) failed, )?(\d+) passed, (\d+) total$")
                        .expect("Jest summary")
                });
                static PASS: LazyLock<Regex> = LazyLock::new(|| {
                    Regex::new(r"^PASS .+\.[cm]?[jt]sx?(?: \([\d.]+ s\))?$").expect("Jest file")
                });
                let [_, tests, snapshots, time, ran, ..] = &lines[end..] else {
                    return None;
                };
                if !tests.starts_with("Tests:")
                    || !snapshots.starts_with("Snapshots:")
                    || !time.starts_with("Time:")
                    || !ran.starts_with("Ran ")
                    || !ran.ends_with('.')
                {
                    return None;
                }
                ("jest", &*SUMMARY, &*PASS)
            }
            Self::Vitest => {
                static SUMMARY: LazyLock<Regex> = LazyLock::new(|| {
                    Regex::new(r"^\s*Test Files\s+(?:(\d+) failed \| )?(\d+) passed \((\d+)\)$")
                        .expect("Vitest summary")
                });
                static PASS: LazyLock<Regex> = LazyLock::new(|| {
                    Regex::new(r"^ ✓ .+\.[cm]?[jt]sx? \(\d+ tests?\) \d+ms$").expect("Vitest file")
                });
                let [_, tests, start, duration, ..] = &lines[end..] else {
                    return None;
                };
                if !lines[..end]
                    .iter()
                    .any(|l| l.trim_start().starts_with("RUN  v"))
                    || !tests.trim_start().starts_with("Tests ")
                    || !start.trim_start().starts_with("Start at ")
                    || !duration.trim_start().starts_with("Duration ")
                    || !duration.ends_with(')')
                {
                    return None;
                }
                ("vitest", &*SUMMARY, &*PASS)
            }
            Self::Script => return None,
        };
        let counts = summary.captures(lines[end])?;
        let failed = counts
            .get(1)
            .map_or(Some(0), |m| m.as_str().parse::<usize>().ok())?;
        let passed = counts[2].parse::<usize>().ok()?;
        if (failed > 0) != (exit == 1)
            || failed.checked_add(passed)? != counts[3].parse::<usize>().ok()?
        {
            return None;
        }
        Some((name, progress, passed))
    }
}

#[cfg(test)]
mod tests {
    use crate::domain::chat::command_filter::filter;
    const JEST: &str = include_str!("fixtures/jest-fail.txt");
    const VITEST: &str = include_str!("fixtures/vitest-fail.txt");
    const ERR: &str = include_str!("fixtures/vitest-fail-err.txt");

    #[test]
    fn wrappers_require_a_complete_report_and_leave_the_other_stream_alone() {
        for cmd in [
            "vitest run",
            "bunx vitest run",
            "bun run test",
            "npm test",
            "pnpm exec vitest",
            "yarn test",
            "npm run build",
        ] {
            let r = filter(cmd, VITEST, ERR, 1).unwrap();
            assert_eq!(r.filter, "vitest");
            assert_eq!(r.stderr, ERR);
            assert!(!r.stdout.contains(" ✓ "));
            for line in VITEST.lines().filter(|l| !l.starts_with(" ✓ ")) {
                assert!(r.stdout.contains(line));
            }
        }
        for cmd in [
            "jest",
            "npx jest",
            "pnpm test",
            "yarn run jest",
            "bun run jest",
        ] {
            let r = filter(cmd, "setup", JEST, 1).unwrap();
            assert_eq!(r.filter, "jest");
            assert_eq!(r.stdout, "setup");
            assert_eq!(
                r.stderr,
                JEST.lines()
                    .filter(|l| !l.starts_with("PASS "))
                    .collect::<Vec<_>>()
                    .join("\n")
            );
        }
        let merged = filter("vitest run 2>&1", &format!("{VITEST}{ERR}"), "", 1).unwrap();
        assert!(merged.stdout.contains(ERR.trim()));
    }

    #[test]
    fn keep_console_context_snapshot_diff_and_import_errors() {
        let context = "PASS ./Invoice9.test.js\n  ● Console\n    Warning: act(...)";
        let detail = "  ● billing > renders\n    - Snapshot\n    + Received\n    Cannot find module './setup'";
        let report = JEST
            .replace("PASS ./Invoice9.test.js", context)
            .replace("  ● Console\n\n", &format!("{detail}\n\n"));
        let r = filter("jest", "", &report, 1).unwrap();
        assert!(r.stderr.contains(context) && r.stderr.contains(detail));
    }

    #[test]
    fn skip_ambiguous_partial_machine_and_inconsistent_reports() {
        for cmd in [
            "jest",
            "vitest --reporter=json",
            "vitest --watch",
            "npm test | head",
            "echo vitest",
            "test",
        ] {
            assert!(filter(cmd, VITEST, ERR, 1).is_none());
        }
        assert!(filter("npm test", VITEST, JEST, 1).is_none());
        assert!(filter("vitest", VITEST, ERR, 0).is_none());
        assert!(filter("jest", "", JEST.split("Ran all").next().unwrap(), 1).is_none());
        for text in [
            VITEST.replace("Duration", "missing"),
            VITEST.replace("8 passed", "7 passed"),
            VITEST.replacen(" ✓ ", " ? ", 1),
            VITEST.repeat(2),
        ] {
            assert!(filter("vitest", &text, ERR, 1).is_none());
        }
    }

    #[test]
    fn successful_reports_retain_the_totals() {
        for (cmd, report, summary) in [
            (
                "jest",
                include_str!("fixtures/jest-pass.txt"),
                "9 passed, 9 total",
            ),
            (
                "vitest",
                include_str!("fixtures/vitest-pass.txt"),
                "9 passed (9)",
            ),
        ] {
            let out = filter(cmd, report, "", 0).unwrap().stdout;
            assert!(out.contains(summary) && !out.contains("Invoice"));
        }
    }
}

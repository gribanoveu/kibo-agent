//! Human-readable web tool reports. Never change arguments for a package script.
use super::{js_invocation, js_tests, LazyLock, Regex, ANSI};
use std::collections::BTreeMap;

#[derive(Clone, Copy, PartialEq)]
pub(in crate::domain::chat::command_filter) enum Report {
    Prettier,
    Vite,
    Next,
    Playwright,
    BuildScript,
    TestScript,
}

pub(super) fn select(words: &[&str]) -> Option<Report> {
    let (tool, args) = js_invocation(words)?;
    if args.iter().any(|a| {
        a.starts_with("--watch")
            || a.starts_with("--json")
            || a.starts_with("--outputFile")
            || (a.starts_with("--reporter") && *a != "--reporter=list")
    }) {
        return None;
    }
    match (tool, args) {
        ("prettier", _)
            if args.iter().any(|a| matches!(*a, "--check" | "-c"))
                && !args.contains(&"--write") =>
        {
            Some(Report::Prettier)
        }
        ("vite", ["build", ..]) => Some(Report::Vite),
        ("next", ["build", ..]) => Some(Report::Next),
        ("playwright", ["test", ..]) => Some(Report::Playwright),
        ("build", _) if words[0] != tool => Some(Report::BuildScript),
        ("test" | "e2e" | "test:e2e", _) if words[0] != tool => Some(Report::TestScript),
        ("format:check" | "prettier:check", _) if words[0] != tool => Some(Report::Prettier),
        _ => None,
    }
}

impl Report {
    pub(super) fn apply(
        self,
        stdout: &str,
        stderr: &str,
        exit: i32,
    ) -> Option<(&'static str, Option<String>, Option<String>)> {
        let out = ANSI.replace_all(stdout, "");
        let err = ANSI.replace_all(stderr, "");
        if self == Self::Prettier {
            return prettier(&out, &err, exit);
        }
        // A build/test script can run several tools. Never guess which
        // run owns the progress when there are two report boundaries.
        let mut reports = out.lines().chain(err.lines()).filter_map(|line| {
            let line = line.trim_start();
            if line.starts_with("vite v") && line.contains(" building ") {
                Some(Self::Vite)
            } else if line.starts_with("▲ Next.js ") {
                Some(Self::Next)
            } else if line.starts_with("Running ")
                && line.contains(" using ")
                && line.contains(" worker")
            {
                Some(Self::Playwright)
            } else {
                None
            }
        });
        let Some(kind) = reports.next() else {
            if matches!(self, Self::BuildScript | Self::TestScript) {
                return js_tests::Runner::Script.apply(stdout, stderr, exit);
            }
            return None;
        };
        if reports.next().is_some()
            || out
                .lines()
                .chain(err.lines())
                .any(|l| l.starts_with("Test Suites:") || l.trim_start().starts_with("Test Files "))
        {
            return None;
        }
        let (name, compact) = match (self, kind, exit) {
            (Self::Vite | Self::BuildScript, Self::Vite, 0) => ("vite", vite(&out)?),
            (Self::Next | Self::BuildScript, Self::Next, 0) => ("next", next(&out)?),
            (Self::Playwright | Self::TestScript, Self::Playwright, 0 | 1) => {
                ("playwright", playwright(&out, exit)?)
            }
            _ => return None,
        };
        Some((name, Some(compact), None))
    }
}

fn prettier(
    out: &str,
    err: &str,
    exit: i32,
) -> Option<(&'static str, Option<String>, Option<String>)> {
    static END: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^\[warn\] Code style issues found in (\d+) files?\. Run Prettier with --write to fix\.$").expect("Prettier summary")
    });
    if exit != 1
        || out
            .lines()
            .chain(err.lines())
            .filter(|l| *l == "Checking formatting...")
            .count()
            != 1
    {
        return None;
    }
    let in_err = !err.trim().is_empty();
    let mut lines = if in_err { err } else { out }.trim_end().lines().rev();
    let summary = lines.next()?;
    let count = END.captures(summary)?[1].parse::<usize>().ok()?;
    if count == 0 {
        return None;
    }
    let mut paths = Vec::new();
    for _ in 0..count {
        let path = lines.next()?.strip_prefix("[warn] ")?;
        if path.is_empty() {
            return None;
        }
        paths.push(path);
    }
    let mut kept: Vec<_> = lines.rev().collect();
    if kept.iter().any(|l| l.starts_with("[warn] ")) {
        return None;
    }
    kept.push(summary);
    kept.extend(paths.into_iter().rev());
    let compact = Some(kept.join("\n"));
    Some(if in_err {
        ("prettier", None, compact)
    } else {
        ("prettier", compact, None)
    })
}

fn vite(text: &str) -> Option<String> {
    static ROW: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^(.+?) +([\d.,]+) kB +│ gzip: +([\d.,]+) kB$").expect("Vite asset sizes")
    });
    let mut table = false;
    let mut header = false;
    let mut done = false;
    let mut kept = Vec::new();
    for line in text.lines() {
        if line.starts_with("computing gzip size") {
            table = true;
        }
        if table {
            if line.starts_with("✓ built in ") {
                done = true;
                table = false;
            }
            if let Some(c) = ROW.captures(line) {
                if !header {
                    kept.push("Asset | kB | gzip kB".into());
                    header = true;
                }
                kept.push(format!("{} | {} | {}", &c[1], &c[2], &c[3]));
                continue;
            }
        }
        kept.push(line.to_owned());
    }
    (done && header && !table).then(|| kept.join("\n"))
}

fn next(text: &str) -> Option<String> {
    static ROW: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^([┌├└+].+?) +([\d.,]+ [kM]?B) +([\d.,]+ [kM]?B)$").expect("Next route sizes")
    });
    static PROGRESS: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^Generating static pages \(\d+/\d+\)(?: \.\.\.)?$").expect("Next progress")
    });
    let mut table = false;
    let mut complete = false;
    let mut rows = 0;
    let mut kept = Vec::new();
    for line in text.lines() {
        if line.starts_with("Route (") && line.ends_with("First Load JS") {
            table = true;
        }
        if table {
            if let Some(c) = ROW.captures(line) {
                kept.push(format!("{}  {}  {}", &c[1], &c[2], &c[3]));
                rows += 1;
                continue;
            }
            if line.starts_with("+ First Load JS shared by all") {
                complete = true;
                table = false;
            }
        }
        kept.push(line.to_owned());
    }
    let legend = text.lines().any(|line| {
        matches!(line.chars().next(), Some('○' | 'ƒ' | '●' | '◐')) && line.contains('(')
    });
    if !complete || table || rows == 0 || !legend {
        return None;
    }
    if kept
        .iter()
        .any(|l| l.trim().starts_with("✓ Generating static pages ("))
    {
        kept.retain(|l| !PROGRESS.is_match(l.trim()));
    }
    Some(kept.join("\n"))
}

fn playwright(text: &str, exit: i32) -> Option<String> {
    static START: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^Running (\d+) tests? using \d+ workers?$").expect("Playwright header")
    });
    static PASS: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^  ✓ +\d+ (\[[^\]]+\]) › .+:\d+:\d+ › .+ \([\d.]+(?:ms|s|m)\)$")
            .expect("Playwright test")
    });
    static END: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^  (\d+) passed \([\d.]+(?:ms|s|m)\)$").expect("Playwright summary")
    });
    let mut lines = text.trim_end().lines();
    let footer = lines.next_back()?;
    let passed = END.captures(footer)?[1].parse::<usize>().ok()?;
    let mut total = None;
    let mut failed = 0usize;
    let mut flaky = 0usize;
    let mut projects = BTreeMap::new();
    let mut kept = Vec::new();
    for line in lines {
        if let Some(c) = START.captures(line) {
            total = Some(c[1].parse::<usize>().ok()?);
        }
        if total.is_some() {
            if let Some(c) = PASS.captures(line) {
                if !line.contains("(retry #") {
                    *projects.entry(c[1].to_owned()).or_insert(0usize) += 1;
                    continue;
                }
            }
            if let Some(n) = line
                .strip_prefix("  ")
                .and_then(|s| s.strip_suffix(" failed"))
            {
                failed = n.parse().ok()?;
            }
            if let Some(n) = line
                .strip_prefix("  ")
                .and_then(|s| s.strip_suffix(" flaky"))
            {
                flaky = n.parse().ok()?;
            }
        }
        kept.push(line.to_owned());
    }
    if passed == 0
        || projects.values().sum::<usize>() != passed
        || (failed > 0) != (exit == 1)
        || passed.checked_add(failed)?.checked_add(flaky)? != total?
    {
        return None;
    }
    for (project, count) in projects {
        kept.push(format!("{project} {count} passed"));
    }
    kept.push(footer.to_owned());
    Some(kept.join("\n"))
}

#[cfg(test)]
mod tests {
    use crate::domain::chat::command_filter::filter;
    const VITE: &str = include_str!("fixtures/vite-build.txt");
    const NEXT: &str = include_str!("fixtures/next-build.txt");
    const FORMAT: &str = include_str!("fixtures/prettier-check.txt");
    const FAIL: &str = include_str!("fixtures/playwright-fail.txt");
    const FLAKY: &str = include_str!("fixtures/playwright-flaky.txt");
    const PASS: &str = include_str!("fixtures/playwright-pass.txt");

    #[test]
    fn prettier_keeps_all_paths_and_requires_exact_count() {
        let header = "Checking formatting...\n";
        for cmd in [
            "prettier --check src",
            "bunx prettier -c .",
            "npm run format:check",
            "pnpm exec prettier --check .",
            "yarn prettier --check src",
        ] {
            let r = filter(cmd, header, FORMAT, 1).unwrap();
            assert_eq!(r.stdout, header);
            assert_eq!(
                r.stderr.lines().skip(1).collect::<Vec<_>>(),
                FORMAT
                    .lines()
                    .take(19)
                    .map(|p| p.strip_prefix("[warn] ").unwrap())
                    .collect::<Vec<_>>()
            );
        }
        let merged = format!("{header}{FORMAT}");
        assert!(filter("prettier --check . 2>&1", &merged, "", 1)
            .unwrap()
            .stdout
            .contains("invoice.spec.js"));
        assert!(filter("prettier --write .", header, FORMAT, 1).is_none());
        assert!(filter(
            "prettier -c .",
            header,
            &FORMAT.replace("19 files", "18 files"),
            1
        )
        .is_none());
        assert!(filter(
            "prettier -c .",
            header,
            "All matched files use Prettier code style!",
            0
        )
        .is_none());
    }

    #[test]
    fn builds_keep_paths_sizes_and_warnings_and_decline_broken_or_mixed_runs() {
        let warning = "(!) Some chunks are larger than 500 kB after minification.";
        for cmd in [
            "vite build",
            "bun run build",
            "npm run build",
            "pnpm build",
            "yarn build",
        ] {
            let report = filter(cmd, VITE, warning, 0).unwrap();
            assert_eq!(report.filter, "vite");
            assert_eq!(report.stderr, warning);
            for row in VITE.lines().filter(|l| l.contains("gzip:")) {
                let fields = row.split_whitespace().collect::<Vec<_>>();
                assert!(report
                    .stdout
                    .contains(&format!("{} | {} | {}", fields[0], fields[1], fields[5])));
            }
        }
        for cmd in [
            "next build",
            "bun run build",
            "npx next build",
            "yarn next build",
        ] {
            let report = filter(cmd, NEXT, "", 0).unwrap();
            assert_eq!(report.filter, "next");
            assert!(report.stdout.contains("/report1  267 B  107 kB"));
            assert!(report.stdout.contains("✓ Generating static pages (21/21)"));
            assert!(!report.stdout.contains("(5/21)"));
            assert_eq!(report.stdout.matches("/report").count(), 18);
        }
        for text in [
            VITE.split("✓ built").next().unwrap(),
            NEXT.split("○  (Static)").next().unwrap(),
            &format!("{VITE}{NEXT}"),
            &VITE.repeat(2),
        ] {
            assert!(filter("bun run build", text, "", 0).is_none());
        }
        for cmd in ["vite build", "next build"] {
            assert!(filter(
                cmd,
                if cmd.starts_with("vite") { VITE } else { NEXT },
                "Error prerendering page\nImport trace: Billing.tsx",
                1
            )
            .is_none());
        }
    }

    #[test]
    fn playwright_retains_projects_failed_steps_retries_and_flaky_results() {
        for cmd in [
            "playwright test",
            "bunx playwright test --reporter=list",
            "npm run test:e2e",
            "pnpm test",
            "yarn e2e",
        ] {
            for (text, exit) in [(PASS, 0), (FAIL, 1), (FLAKY, 0)] {
                let r = filter(cmd, text, "browser warning", exit).unwrap();
                assert_eq!(r.filter, "playwright");
                assert_eq!(r.stderr, "browser warning");
                assert!(!r.stdout.contains("renders invoice 2 "));
                assert!(r.stdout.contains(if text == PASS {
                    "[chromium] 16 passed"
                } else {
                    "[chromium] 15 passed"
                }));
                for l in text
                    .lines()
                    .filter(|l| !l.contains('✓') || l.contains("(retry #"))
                {
                    assert!(r.stdout.contains(l), "{l}");
                }
            }
        }
        let parallel = PASS.replacen("[chromium]", "[firefox]", 1);
        let out = filter("playwright test", &parallel, "", 0).unwrap().stdout;
        assert!(out.contains("[firefox] 1 passed") && out.contains("[chromium] 15 passed"));
        for bad in [
            PASS.replace("16 passed", "15 passed"),
            PASS.replace("16 tests", "17 tests"),
            PASS.repeat(2),
            PASS.replace("passed", "unfinished"),
        ] {
            assert!(filter("playwright test", &bad, "", 0).is_none());
        }
        assert!(filter("playwright test --reporter=json", PASS, "", 0).is_none());
        assert!(filter("playwright test", FAIL, "", 0).is_none());
    }
}

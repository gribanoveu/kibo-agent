//! Package-manager reports only. Never infer the program behind a package script.
use super::files::{tree_rows, TreeStyle};
use super::{LazyLock, Regex};

pub(in crate::domain::chat::command_filter) enum Report {
    BunList,
    NpmList,
    YarnList,
    BunInstall,
    BunAdd,
    BunRemove,
    PnpmInstall,
    NpmInstall,
}

pub(super) fn select(words: &[&str]) -> Option<Report> {
    match words {
        ["bun", "pm", "ls"] | ["bun", "pm", "ls", "--all"] => Some(Report::BunList),
        ["npm", "ls" | "list"] | ["npm", "ls" | "list", "--all"] => Some(Report::NpmList),
        ["yarn", "list"] => Some(Report::YarnList),
        ["bun", action @ ("add" | "remove"), packages @ ..]
            if !packages.is_empty()
                && packages.iter().all(|arg| {
                    matches!(*arg, "--ignore-scripts" | "--dev" | "-d")
                        || (!arg.starts_with('-')
                            && arg
                                .bytes()
                                .all(|b| b.is_ascii_alphanumeric() || b"@./_-".contains(&b)))
                }) =>
        {
            Some(if *action == "add" {
                Report::BunAdd
            } else {
                Report::BunRemove
            })
        }
        [manager, action, flags @ ..]
            if flags
                .iter()
                .all(|f| matches!(*f, "--ignore-scripts" | "--frozen-lockfile")) =>
        {
            match (*manager, *action) {
                ("bun", "install" | "i") => Some(Report::BunInstall),
                ("pnpm", "install" | "i") => Some(Report::PnpmInstall),
                ("npm", "install" | "i" | "ci") => Some(Report::NpmInstall),
                _ => None,
            }
        }
        _ => None,
    }
}

impl Report {
    pub(super) fn apply(
        self,
        stdout: &str,
        stderr: &str,
    ) -> Option<(&'static str, Option<String>, Option<String>)> {
        if stdout.contains(['\x1b', '\0', '\u{fffd}']) || !stdout.ends_with('\n') {
            return None;
        }
        let (name, text) = match self {
            Self::NpmInstall => {
                return Some(("npm-install", None, Some(deprecations(stdout, stderr)?)))
            }
            Self::PnpmInstall => ("pnpm-install", progress(stdout)?),
            Self::BunAdd => ("bun-add", changes(stdout, Self::BunAdd)?),
            Self::BunRemove => ("bun-remove", changes(stdout, Self::BunRemove)?),
            Self::BunInstall => ("bun-install", installed(stdout)?),
            Self::BunList | Self::YarnList | Self::NpmList => self.list(stdout)?,
        };
        Some((name, Some(text), None))
    }

    fn list(self, text: &str) -> Option<(&'static str, String)> {
        let mut lines = text.trim_end_matches('\n').lines();
        let header = lines.next()?;
        let (name, style, footer) = match self {
            Self::BunList
                if header.ends_with(" node_modules")
                    || (header.contains(" node_modules (") && header.ends_with(" installed)")) =>
            {
                ("bun-pm-ls", TreeStyle::Standard, None)
            }
            Self::NpmList if header.contains('@') && header.contains(' ') => {
                ("npm-ls", TreeStyle::Npm, None)
            }
            Self::YarnList if header.starts_with("yarn list v1.") => {
                let done = lines.next_back()?;
                if !done.starts_with("Done in ") || !done.ends_with("s.") {
                    return None;
                }
                ("yarn-list", TreeStyle::Yarn, Some(done))
            }
            _ => return None,
        };
        let mut out = header.to_owned();
        let rows = tree_rows(lines, style, |depth, entry| {
            let (package, version) = entry.split_ascii_whitespace().next()?.rsplit_once('@')?;
            if package.is_empty() || version.is_empty() {
                return None;
            }
            out.push('\n');
            out.push_str(&"  ".repeat(depth - 1));
            out.push_str(entry);
            Some(())
        })?;
        if rows == 0 {
            return None;
        }
        if let Some(done) = footer {
            out.push('\n');
            out.push_str(done);
        }
        Some((name, out))
    }
}

// Group only plain package rows. Binary lists and script messages are
// different reports, so decline the whole response if one is present.
fn changes(text: &str, action: Report) -> Option<String> {
    static DONE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r"^(?:\[[0-9.]+m?s\] done|([0-9]+) packages? (installed|removed) \[[0-9.]+m?s\])$",
        )
        .expect("Bun change completion")
    });
    let mut lines = text.lines();
    let header = lines.next()?;
    let end = lines.next_back()?;
    let summary = DONE.captures(end)?;
    if lines.next()? != "" {
        return None;
    }
    let (prefix, label, verb) = match action {
        Report::BunAdd if header.starts_with("bun add v") && lines.next_back()? == "" => {
            ("installed ", "Installed", "installed")
        }
        Report::BunRemove if header.starts_with("bun remove v") => ("- ", "Removed", "removed"),
        _ => return None,
    };
    let mut out = format!("{header}\n{label}:");
    let mut count = 0;
    for line in lines {
        let package = line.strip_prefix(prefix)?;
        if package.is_empty() || package.chars().any(char::is_whitespace) {
            return None;
        }
        out.push('\n');
        out.push_str(package);
        count += 1;
    }
    if let Some(total) = summary.get(1) {
        if total.as_str().parse::<usize>().ok()? < count || &summary[2] != verb {
            return None;
        }
    }
    if count == 0 {
        return None;
    }
    out.push('\n');
    out.push_str(end);
    Some(out)
}

// Bun can report a newer version beside each installed package. The total
// includes transitive dependencies, so it need not equal the direct rows.
fn installed(text: &str) -> Option<String> {
    static ROW: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^\+ (\S+@\S+)(?: \((v[0-9][^ ]*) available\))?$")
            .expect("Bun direct dependency")
    });
    static END: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^([0-9]+) packages? installed \[[0-9.]+m?s\]$").expect("Bun install total")
    });
    let mut lines = text.lines();
    let header = lines.next()?;
    let summary = lines.next_back()?;
    let total = END.captures(summary)?[1].parse::<usize>().ok()?;
    if !header.starts_with("bun install v") || lines.next()? != "" || lines.next_back()? != "" {
        return None;
    }
    let mut out = format!("{header}\nAdded (→ available):");
    let mut count = 0;
    for line in lines {
        let row = ROW.captures(line)?;
        out.push('\n');
        out.push_str(&row[1]);
        if let Some(v) = row.get(2) {
            out.push_str(" → ");
            out.push_str(v.as_str());
        }
        count += 1;
    }
    if count == 0 || count > total {
        return None;
    }
    out.push('\n');
    out.push_str(summary);
    Some(out)
}

// Only collapse a contiguous run whose four counters never decrease. Keep
// warnings, postinstall output and the final totals in place.
fn progress(text: &str) -> Option<String> {
    static ROW: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^Progress: resolved ([0-9]+), reused ([0-9]+), downloaded ([0-9]+), added ([0-9]+)(, done)?$").expect("pnpm progress")
    });
    static END: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^Done in [0-9.]+m?s(?: using pnpm v[0-9.]+)?$")
            .expect("pnpm install completion")
    });
    if !END.is_match(text.lines().next_back()?) {
        return None;
    }
    let mut prev = None;
    let mut done = false;
    let mut kept = Vec::new();
    for line in text.lines() {
        if line.starts_with("Progress:") {
            if done {
                return None;
            }
            let row = ROW.captures(line)?;
            let mut counters = [0u64; 4];
            for (i, n) in counters.iter_mut().enumerate() {
                *n = row[i + 1].parse().ok()?;
            }
            if let Some(previous) = prev {
                if counters.iter().zip(previous).any(|(new, old)| *new < old) {
                    return None;
                }
                kept.pop()?;
            }
            prev = Some(counters);
            done = row.get(5).is_some();
        } else {
            prev = None;
        }
        kept.push(line);
    }
    (done && kept.len() < text.lines().count()).then(|| kept.join("\n"))
}

// Preserve every warning and its package, including repeated messages.
fn deprecations(stdout: &str, stderr: &str) -> Option<String> {
    static END: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^(?:(?:added|changed|removed) [0-9]+ packages?|up to date).* in [0-9.]+m?s$")
            .expect("npm installation summary")
    });
    if !stdout.lines().any(|line| END.is_match(line))
        || !stderr.ends_with('\n')
        || stderr.contains(['\0', '\x1b', '\u{fffd}'])
    {
        return None;
    }
    let mut out = String::new();
    let mut previous = None;
    let mut changed = false;
    for line in stderr.lines() {
        let prefix = ["npm warn deprecated ", "npm WARN deprecated "]
            .into_iter()
            .find(|p| line.starts_with(p));
        if let Some(p) = prefix.filter(|_| prefix == previous) {
            out.push_str("  ");
            out.push_str(&line[p.len()..]);
            changed = true;
        } else {
            out.push_str(line);
        }
        out.push('\n');
        previous = prefix;
    }
    changed.then_some(out)
}

#[cfg(test)]
mod tests {
    use crate::domain::chat::command_filter::filter;
    const BUN: &str = concat!(
        "/workspace node_modules\n",
        "├── @babel/core@8.1.3\n",
        "│   └── @babel/code-frame@8.0.6\n",
        "│       ├── @babel/helper-validator-identifier@8.0.6\n",
        "│       └── js-tokens@10.0.0\n",
        "└── js-tokens@4.0.0\n",
    );
    const NPM: &str = concat!(
        "billing@1.2.0 /workspace\n",
        "├─┬ @org/ui@3.0.0\n",
        "│ └── react@19.3.1 deduped\n",
        "└── react@19.3.1\n",
        "\n",
    );
    const YARN: &str = concat!(
        "yarn list v1.22.22\n",
        "├─ @org/ui@3.0.0\n",
        "│  └─ react@19.3.1\n",
        "└─ lodash@4.17.21\n",
        "Done in 0.18s.\n",
    );
    const PNPM: &str = concat!(
        "Progress: resolved 1, reused 0, downloaded 0, added 0\n",
        "Progress: resolved 3, reused 1, downloaded 1, added 0\n",
        "WARN peer mismatch\n",
        "Progress: resolved 4, reused 1, downloaded 2, added 1\n",
        "Progress: resolved 4, reused 1, downloaded 3, added 4, done\n",
        "postinstall: ok\n",
        "Done in 1.4s using pnpm v10.0.0\n",
    );

    #[test]
    fn keeps_ancestry_scopes_repeated_versions_and_deduplication() {
        let reports = [
            (
                "bun pm ls --all",
                BUN,
                concat!(
                    "/workspace node_modules\n",
                    "@babel/core@8.1.3\n",
                    "  @babel/code-frame@8.0.6\n",
                    "    @babel/helper-validator-identifier@8.0.6\n",
                    "    js-tokens@10.0.0\n",
                    "js-tokens@4.0.0",
                ),
            ),
            (
                "npm ls --all",
                NPM,
                concat!(
                    "billing@1.2.0 /workspace\n",
                    "@org/ui@3.0.0\n",
                    "  react@19.3.1 deduped\n",
                    "react@19.3.1",
                ),
            ),
            (
                "yarn list",
                YARN,
                concat!(
                    "yarn list v1.22.22\n",
                    "@org/ui@3.0.0\n",
                    "  react@19.3.1\n",
                    "lodash@4.17.21\n",
                    "Done in 0.18s.",
                ),
            ),
        ];
        for (command, text, expected) in reports {
            let r = filter(command, text, "peer warning", 0).unwrap();
            assert_eq!(r.stdout, expected);
            assert_eq!(r.stderr, "peer warning");
            assert!(filter(command, text, "failed", 1).is_none());
            assert!(filter(command, text.trim_end(), "", 0).is_none());
        }
        assert!(filter(
            "bun pm ls --all",
            &BUN.replace("└── js-tokens@4", "├── js-tokens@4"),
            "",
            0
        )
        .is_none());
        assert!(filter("npm ls", &NPM.replace("├─┬", "├──"), "", 0).is_none());
        assert!(filter("yarn list", &YARN.replace("Done in", "Interrupted"), "", 0).is_none());
    }

    #[test]
    fn install_keeps_versions_warnings_scripts_and_totals() {
        let bun = concat!(
            "bun install v1.4.5 (a7733435c)\n",
            "\n",
            "+ react@19.3.1\n",
            "+ react-dom@19.3.1\n",
            "+ typescript@5.9.3 (v7.1.2 available)\n",
            "+ vite@8.3.8 (v8.4.6 available)\n",
            "\n",
            "19 packages installed [4.37s]\n",
        );
        let r = filter("bun install --ignore-scripts", bun, "Saved lockfile", 0).unwrap();
        assert!(
            r.stdout.contains("typescript@5.9.3 → v7.1.2")
                && r.stdout.ends_with("19 packages installed [4.37s]")
        );
        assert!(filter(
            "bun install",
            &bun.replace("19 packages", "1 package"),
            "",
            0
        )
        .is_none());
        assert!(filter(
            "bun install",
            &bun.replace("+ react@", "postinstall: react@"),
            "",
            0
        )
        .is_none());
        let r = filter("pnpm install", PNPM, "", 0).unwrap();
        assert_eq!(
            r.stdout,
            concat!(
                "Progress: resolved 3, reused 1, downloaded 1, added 0\n",
                "WARN peer mismatch\n",
                "Progress: resolved 4, reused 1, downloaded 3, added 4, done\n",
                "postinstall: ok\n",
                "Done in 1.4s using pnpm v10.0.0",
            )
        );
        for bad in [
            PNPM.replace(", done", ""),
            PNPM.replace("Done in", ""),
            PNPM.replace("added 4", "added 0"),
        ] {
            assert!(filter("pnpm install", &bad, "", 0).is_none());
        }
        let warnings = concat!(
            "npm warn deprecated a@1: upgrade\n",
            "npm warn deprecated b@2: migrate\n",
            "npm warn peer conflict\n",
            "npm warn deprecated c@3: remove\n",
        );
        let summary = concat!(
            "added 17 packages, and audited 18 packages in 2s\n",
            "\n",
            "1 high severity vulnerability\n",
        );
        let r = filter("npm ci", summary, warnings, 0).unwrap();
        assert_eq!(r.stdout, summary);
        assert_eq!(
            r.stderr,
            concat!(
                "npm warn deprecated a@1: upgrade\n",
                "  b@2: migrate\n",
                "npm warn peer conflict\n",
                "npm warn deprecated c@3: remove\n",
            )
        );
        assert!(filter("npm ci", summary, warnings, 1).is_none());
        assert!(filter("npm ci", "partial\n", warnings, 0).is_none());
    }

    #[test]
    fn bun_changes_preserve_scoped_names_and_decline_binaries_or_partial_output() {
        let names = (0..35)
            .map(|i| format!("@org/billing-{i}"))
            .collect::<Vec<_>>();
        for (action, prefix) in [("add", "installed "), ("remove", "- ")] {
            let cmd = format!("bun {action} --ignore-scripts {}", names.join(" "));
            let rows = names
                .iter()
                .map(|n| format!("{prefix}{n}\n"))
                .collect::<String>();
            let (gap, verb) = if action == "add" {
                ("\n", "installed")
            } else {
                ("", "removed")
            };
            let text = format!("bun {action} v1.4.5 (a7733435c)\n\n{rows}{gap}[1.00ms] done\n");
            let summary = format!("35 packages {verb} [6.00ms]");
            let counted = text.replace("[1.00ms] done", &summary);
            assert!(filter(&cmd, &counted, "", 0)
                .unwrap()
                .stdout
                .ends_with(&summary));
            assert!(filter(&cmd, &counted.replace("35 packages", "2 packages"), "", 0).is_none());
            let r = filter(&cmd, &text, "Saved lockfile", 0).unwrap();
            assert!(r.stdout.contains(&names.join("\n")));
            assert_eq!(r.stderr, "Saved lockfile");
            assert!(filter(&cmd, &text.replace("[1.00ms] done", "partial"), "", 0).is_none());
            assert!(filter(
                &cmd,
                &text.replace("billing-0", "billing-0 with binaries:"),
                "",
                0
            )
            .is_none());
        }
    }

    #[test]
    fn never_reinterprets_scripts_custom_reports_or_pipelines() {
        for (cmd, report) in [
            ("bun run install", BUN),
            ("bun pm ls --json", BUN),
            ("bun pm ls 2>&1", BUN),
            ("npm ls --json", NPM),
            ("npm list --parseable", NPM),
            ("yarn list --json", YARN),
            ("pnpm install --reporter=ndjson", PNPM),
            ("pnpm run install", PNPM),
            ("pnpm install | tail", PNPM),
        ] {
            assert!(filter(cmd, report, "", 0).is_none(), "{cmd}");
        }
    }
}

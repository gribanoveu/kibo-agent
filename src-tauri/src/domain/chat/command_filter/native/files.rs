//! Compact only complete, uncoloured listings. A directory heading applies to
//! the following indented rows. Never sort paths or infer missing entries.
use super::{FilteredOutput, LazyLock, Regex};

pub(in crate::domain::chat::command_filter) fn filter(
    command: &str,
    stdout: &str,
    stderr: &str,
    exit: i32,
) -> Option<FilteredOutput> {
    if exit != 0
        || !stdout.ends_with('\n')
        || stdout.contains('\u{fffd}')
        || stdout
            .lines()
            .any(|line| line.chars().any(char::is_control))
        || command
            .chars()
            .any(|c| !c.is_ascii_alphanumeric() && !" \t./_*-'\"".contains(c))
    {
        return None;
    }
    let mut args = command.split_ascii_whitespace();
    let (filter, compact) = match args.next()? {
        "find" => {
            static FIND: LazyLock<Regex> = LazyLock::new(|| {
                Regex::new(concat!(
                    r#"^find[ \t]+[a-zA-Z0-9_./][a-zA-Z0-9_./-]*"#,
                    r#"(?:[ \t]+(?:-type[ \t]+[fd]|-maxdepth[ \t]+[0-9]+|-name[ \t]+(?:'[a-zA-Z0-9_.*-]+'|"[a-zA-Z0-9_.*-]+"|[a-zA-Z0-9_.-]+)))*"#,
                    r"(?:[ \t]+-print)?$"
                )).expect("find with default path output")
            });
            if !FIND.is_match(command.trim_start()) {
                return None;
            }
            let root = args.next()?;
            let prefix = format!("{}/", root.trim_end_matches('/'));
            if stdout
                .lines()
                .any(|line| line != root && !line.starts_with(&prefix))
            {
                return None;
            }
            let listing = if let Some((first, rest)) =
                stdout.split_once('\n').filter(|(first, _)| *first == root)
            {
                format!("{first}\n{}", paths(rest, 0)?)
            } else {
                paths(stdout, 0)?
            };
            ("find", listing)
        }
        "ls" | "wc" | "tree" if command.contains(['\'', '"']) => return None,
        "ls" => {
            let mut long = false;
            for arg in args {
                if let Some(flags) = arg.strip_prefix('-') {
                    if flags.is_empty() || !flags.chars().all(|c| "1alAh".contains(c)) {
                        return None;
                    }
                    long |= flags.contains('l');
                }
            }
            (
                "ls",
                if long {
                    long_listing(stdout)?
                } else {
                    paths(stdout, 0)?
                },
            )
        }
        "wc" => {
            let mut columns = 0;
            for arg in args {
                if let Some(flags) = arg.strip_prefix('-') {
                    if flags.is_empty() || !flags.chars().all(|c| "lwcm".contains(c)) {
                        return None;
                    }
                    columns += flags.len();
                }
            }
            ("wc", paths(stdout, if columns == 0 { 3 } else { columns })?)
        }
        "tree" => {
            while let Some(arg) = args.next() {
                match arg {
                    "-L" => {
                        args.next()?.parse::<u32>().ok()?;
                    }
                    "-a" | "-d" => {}
                    _ if arg.starts_with('-') => return None,
                    _ => {}
                }
            }
            ("tree", tree(stdout)?)
        }
        _ => return None,
    };
    (compact.chars().count() < stdout.chars().count()).then(|| FilteredOutput {
        filter,
        stdout: compact,
        stderr: stderr.to_owned(),
    })
}

// wc prints the same paths preceded by counters. Validate the final total
// against the displayed columns before dropping alignment padding.
fn paths(text: &str, columns: usize) -> Option<String> {
    if columns > 4 {
        return None;
    }
    let mut sums = vec![0u64; columns];
    let mut lines = text.lines();
    let total = if columns > 0 {
        Some(lines.next_back()?)
    } else {
        None
    };
    let mut out = String::new();
    let mut previous = "";
    for line in lines {
        let mut path = line;
        let mut counts = String::new();
        for sum in &mut sums {
            let (field, rest) = path.trim_start_matches(' ').split_once(' ')?;
            *sum = sum.checked_add(field.parse::<u64>().ok()?)?;
            counts.push_str(field);
            counts.push(' ');
            path = rest;
        }
        let (dir, name) = path.rsplit_once('/')?;
        if dir.is_empty()
            || name.is_empty()
            || path.trim() != path
            || name.trim() != name
            || path.contains('\\')
        {
            return None;
        }
        if previous != dir {
            out.push_str(dir);
            out.push_str("/\n");
            previous = dir;
        }
        out.push_str("  ");
        out.push_str(&counts);
        out.push_str(name);
        out.push('\n');
    }
    if let Some(total) = total {
        let mut fields = total.split_ascii_whitespace();
        for sum in sums {
            if fields.next()?.parse::<u64>().ok()? != sum {
                return None;
            }
        }
        if fields.next()? != "total" || fields.next().is_some() {
            return None;
        }
        out.push_str(total);
        out.push('\n');
    }
    Some(out)
}

fn long_listing(text: &str) -> Option<String> {
    static ROW: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r"^([-dl][rwxstST-]{9}[+.]? +[0-9]+ +\S+ +\S+) +([0-9][0-9.,A-Za-z]* +\S+ +\S+ +\S+ +.+)$"
        ).expect("ls mode, link count, owner, group, size, date and name")
    });
    let mut out = String::new();
    let mut previous = "";
    for (i, line) in text.lines().enumerate() {
        if i == 0 && line.starts_with("total ") {
            out.push_str(line);
            out.push('\n');
            continue;
        }
        let row = ROW.captures(line)?;
        let metadata = row.get(1)?.as_str();
        if previous != metadata {
            out.push_str(metadata);
            out.push('\n');
            previous = metadata;
        }
        out.push_str("  ");
        out.push_str(&row[2]);
        out.push('\n');
    }
    Some(out)
}

fn tree(text: &str) -> Option<String> {
    static TOTAL: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^([0-9]+) director(?:y|ies)(?:, ([0-9]+) files?)?$").expect("tree summary")
    });
    let mut lines = text.lines();
    let summary = lines.next_back()?;
    let counts = TOTAL.captures(summary)?;
    let entries = counts[1]
        .parse::<usize>()
        .ok()?
        .checked_add(counts.get(2).map_or(Some(0), |n| n.as_str().parse().ok())?)?;
    if lines.next_back()? != "" {
        return None;
    }
    let mut out = lines.next()?.to_owned();
    let seen = tree_rows(lines, TreeStyle::Standard, |depth, name| {
        out.push('\n');
        out.push_str(&"  ".repeat(depth));
        out.push_str(name);
        Some(())
    })?;
    // tree 2.1 includes the root directory in its summary. Other reports
    // count only descendants. Always retain the original summary verbatim.
    if !(entries == seen || entries == seen + 1) {
        return None;
    }
    out.push_str("\n\n");
    out.push_str(summary);
    out.push('\n');
    Some(out)
}

// Standard tree and Bun share the same connectors. npm marks nodes
// with children explicitly, and Yarn Classic uses a shorter connector.
#[derive(Clone, Copy, PartialEq)]
pub(super) enum TreeStyle {
    Standard,
    Npm,
    Yarn,
}

pub(super) fn tree_rows<'a>(
    lines: impl Iterator<Item = &'a str>,
    style: TreeStyle,
    mut visit: impl FnMut(usize, &'a str) -> Option<()>,
) -> Option<usize> {
    let (blank, vertical) = match style {
        TreeStyle::Npm => ("  ", "│ "),
        TreeStyle::Yarn => ("   ", "│  "),
        TreeStyle::Standard => ("    ", "│   "),
    };
    let mut seen = 0;
    // Each pending branch must eventually have a sibling at that depth.
    let mut pending = Vec::new();
    let mut expects_child = false;
    for line in lines {
        let mut row = line;
        let mut depth = 1;
        while let Some(rest) = row
            .strip_prefix(blank)
            .or_else(|| row.strip_prefix(vertical))
            .or_else(|| match style {
                TreeStyle::Standard => row.strip_prefix("│\u{a0}\u{a0} "),
                _ => None,
            })
        {
            if *pending.get(depth - 1)? != row.starts_with('│') {
                return None;
            }
            row = rest;
            depth += 1;
        }
        if style == TreeStyle::Npm
            && !pending.is_empty()
            && expects_child != (depth > pending.len())
        {
            return None;
        }
        while pending.len() > depth {
            if pending.pop()? {
                return None;
            }
        }
        if pending.len() == depth && !pending.pop()? {
            return None;
        }
        pending.push(row.starts_with('├'));
        let tail = row.strip_prefix(['├', '└'])?;
        expects_child = style == TreeStyle::Npm && tail.starts_with("─┬ ");
        let name = match style {
            TreeStyle::Yarn => tail.strip_prefix("─ ")?,
            TreeStyle::Npm if expects_child => tail.strip_prefix("─┬ ")?,
            _ => tail.strip_prefix("── ")?,
        };
        if name.is_empty() || name.trim() != name {
            return None;
        }
        visit(depth, name)?;
        seen += 1;
    }
    (!expects_child && !pending.contains(&true)).then_some(seen)
}

#[cfg(test)]
mod tests {
    use crate::domain::chat::command_filter::filter;
    const PATHS: &str =
        "project/src/a.rs\nproject/src/b c.rs\nproject/lib/a.rs\nproject/src/a.rs\n";
    const TREE: &str =
        "root\n├── src\n│   ├── test\n│   │   └── a\n│   └── b\n└── c\n\n2 directories, 3 files\n";

    #[test]
    fn keeps_path_order_spaces_and_duplicates() {
        for cmd in [
            "find project -type f -name '*.rs'",
            "find project -maxdepth 3 -print",
            "ls -1 project/src/*.rs",
        ] {
            let r = filter(cmd, PATHS, "warning", 0).unwrap();
            assert_eq!(r.stderr, "warning");
            assert_eq!(
                r.stdout,
                "project/src/\n  a.rs\n  b c.rs\nproject/lib/\n  a.rs\nproject/src/\n  a.rs\n"
            );
        }
        let root = format!("project\n{PATHS}");
        assert!(filter("find project", &root, "", 0)
            .unwrap()
            .stdout
            .starts_with("project\nproject/src/\n"));
    }

    #[test]
    fn verifies_every_wc_total_and_keeps_each_file_count() {
        let text = "  2  4  6 project/src/a\n  3  5  7 project/src/b\n  5  9 13 total\n";
        let r = filter("wc project/src/*", text, "", 0).unwrap();
        assert_eq!(
            r.stdout,
            "project/src/\n  2 4 6 a\n  3 5 7 b\n  5  9 13 total\n"
        );
        for bad in [
            text.replace("13", "14"),
            text.replace("total", "partial"),
            text.replace("  5  9 13 total\n", ""),
            text.replace("  2", "18446744073709551615"),
        ] {
            assert!(filter("wc project/src/*", &bad, "", 0).is_none());
        }
    }

    #[test]
    fn long_listing_never_merges_different_permissions_or_owners() {
        let text="total 15\n-rw-r--r-- 1 dev staff  9 Dec 27 09:00 a\n-rw-r--r-- 1 dev staff 14 Dec 28 10:00 b c\n-rw-r--r-- 1 qa staff 17 Dec 28 10:00 c\nlrwxrwxrwx 1 qa staff  1 Dec 28 10:00 d -> c\n";
        let r = filter("ls -la", text, "", 0).unwrap();
        assert_eq!(r.stdout,"total 15\n-rw-r--r-- 1 dev staff\n  9 Dec 27 09:00 a\n  14 Dec 28 10:00 b c\n-rw-r--r-- 1 qa staff\n  17 Dec 28 10:00 c\nlrwxrwxrwx 1 qa staff\n  1 Dec 28 10:00 d -> c\n");
        assert!(filter("ls -la", &format!("{text}unknown\n"), "", 0).is_none());
    }

    #[test]
    fn tree_keeps_depth_and_requires_complete_branches_and_counts() {
        assert_eq!(
            filter("tree -L 3 root", TREE, "", 0).unwrap().stdout,
            "root\n  src\n    test\n      a\n    b\n  c\n\n2 directories, 3 files\n"
        );
        let with_root = TREE.replace("2 directories", "3 directories");
        assert!(filter("tree", &with_root, "", 0)
            .unwrap()
            .stdout
            .ends_with("3 directories, 3 files\n"));
        for bad in [
            TREE.replace("3 files", "2 files"),
            TREE.replace("└── c", "├── c"),
            TREE.replace("├── src", "└── src"),
            TREE.replace("├── src", "    ├── src"),
            TREE.replace("│   ├── test", "    ├── test"),
            TREE.split("\n\n").next().unwrap().into(),
        ] {
            assert!(filter("tree", &bad, "", 0).is_none());
        }
    }

    #[test]
    fn skips_shell_syntax_custom_output_and_partial_or_failed_listings() {
        for cmd in [
            "find project -printf '%p'",
            "find project -print0",
            "find project -exec ls",
            "find project -delete",
            "find project -name 'a;ls'",
            "find project | head -4",
            "find project 2>&1",
            "ls -1 && pwd",
            "ls -1\npwd",
            "ls --color",
            "wc -L src/*",
            "tree -J",
            "tree -f",
        ] {
            assert!(
                filter(
                    cmd,
                    if cmd.starts_with("tree") { TREE } else { PATHS },
                    "",
                    0
                )
                .is_none(),
                "{cmd}"
            );
        }
        for bad in [
            PATHS.trim_end().to_owned(),
            PATHS.replace("a.rs", "a\0rs"),
            PATHS.replace("a.rs", "\x1b[0ma.rs"),
            format!("{PATHS}unrelated\n"),
        ] {
            assert!(filter("find project", &bad, "", 0).is_none());
        }
        assert!(filter("find project", PATHS, "permission denied", 1).is_none());
    }
}

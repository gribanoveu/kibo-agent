//! Additional read-only Git reports. Keep custom formats, file contents and
//! all commands that change repository state outside this matcher.
use super::super::{LazyLock, Regex};

pub(in crate::domain::chat::command_filter) enum Report {
    Branch,
    Worktree,
    Stash,
    Tree { names: bool },
    Show,
}

pub(in crate::domain::chat::command_filter::native) fn select(
    cmd: &str,
    args: &[&str],
) -> Option<Report> {
    match (cmd, args) {
        ("branch", flags)
            if flags.iter().all(|arg| {
                matches!(
                    *arg,
                    "--list" | "--all" | "--remotes" | "--verbose" | "--no-color"
                ) || arg
                    .strip_prefix('-')
                    .is_some_and(|s| !s.is_empty() && s.chars().all(|c| "arvl".contains(c)))
            }) =>
        {
            Some(Report::Branch)
        }
        ("worktree", ["list"]) => Some(Report::Worktree),
        ("stash", ["list"]) => Some(Report::Stash),
        ("ls-tree", [flags @ .., revision])
            if !revision.starts_with('-')
                && flags
                    .iter()
                    .all(|f| matches!(*f, "-r" | "--name-only" | "--full-tree")) =>
        {
            Some(Report::Tree {
                names: flags.contains(&"--name-only"),
            })
        }
        // Even a hex object ID can refer to a blob containing a literal patch.
        ("show", [] | ["HEAD"]) => Some(Report::Show),
        _ => None,
    }
}

impl Report {
    pub(in crate::domain::chat::command_filter::native) fn compact(
        self,
        text: &str,
    ) -> Option<(&'static str, String)> {
        if !text.ends_with('\n') || text.contains(['\0', '\x1b', '\u{fffd}']) {
            return None;
        }
        Some(match self {
            Self::Branch => ("git-branch", grouped(text, branch)?),
            Self::Worktree => ("git-worktree", grouped(text, worktree)?),
            Self::Tree { names } => ("git-ls-tree", grouped(text, |line| tree(line, names))?),
            Self::Stash => ("git-stash", grouped(text, stash)?),
            Self::Show => ("git-show", show(text)?),
        })
    }
}

// Reset the prefix explicitly when a root entry follows a group. Markers
// remain part of the row and a repeated group never changes the order.
fn grouped(text: &str, row: impl Fn(&str) -> Option<(&str, String)>) -> Option<String> {
    let mut previous = "";
    let mut out = String::new();
    for line in text.lines() {
        let (prefix, entry) = row(line)?;
        if previous != prefix {
            out.push_str(if prefix.is_empty() { "[root]" } else { prefix });
            out.push('\n');
            previous = prefix;
        }
        out.push_str(&entry);
        out.push('\n');
    }
    Some(out)
}

fn split_path(path: &str) -> Option<(&str, &str)> {
    if path.is_empty() || path.trim() != path || path.contains(['"', '\\', '\t']) {
        return None;
    }
    let (parent, name) = path.split_at(path.rfind('/').map_or(0, |i| i + 1));
    (!name.is_empty() && name.trim() == name).then_some((parent, name))
}

fn branch(line: &str) -> Option<(&str, String)> {
    let marker = line.get(..2)?;
    if !matches!(marker, "  " | "* " | "+ ") {
        return None;
    }
    let rest = &line[2..];
    if rest.starts_with('(') {
        return Some(("", line.to_owned()));
    }
    let (path, info) = rest.split_once(' ').unwrap_or((rest, ""));
    let (parent, name) = split_path(path)?;
    let mut entry = format!("{marker}{name}");
    if !info.is_empty() {
        entry.push(' ');
        entry.push_str(info.trim_start_matches(' '));
    }
    Some((parent, entry))
}

fn worktree(line: &str) -> Option<(&str, String)> {
    static ROW: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r"^(.+?) +([0-9a-f]{4,64} +(?:\[.+\]|\(detached HEAD\))(?: (?:locked|prunable))*)$",
        )
        .expect("Git worktree with branch or detached HEAD")
    });
    let row = ROW.captures(line)?;
    let (parent, name) = split_path(row.get(1)?.as_str())?;
    Some((parent, format!("  {name}  {}", &row[2])))
}

fn tree(line: &str, names: bool) -> Option<(&str, String)> {
    let (metadata, path) = if names {
        ("", line)
    } else {
        let (meta, path) = line.split_once('\t')?;
        let mut fields = meta.split(' ');
        if !matches!(
            fields.next()?,
            "100644" | "100755" | "120000" | "160000" | "040000"
        ) || !matches!(fields.next()?, "blob" | "commit" | "tree")
        {
            return None;
        }
        let hash = fields.next()?;
        if !matches!(hash.len(), 40 | 64)
            || !hash.bytes().all(|b| b.is_ascii_hexdigit())
            || fields.next().is_some()
        {
            return None;
        }
        (&line[..=meta.len()], path)
    };
    let (parent, name) = split_path(path)?;
    Some((parent, format!("  {metadata}{name}")))
}

fn stash(line: &str) -> Option<(&str, String)> {
    static ROW: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^(stash@\{[0-9]+\}: )((?:WIP on|On) [^:]+:) (.*)$")
            .expect("Git default stash list")
    });
    let row = ROW.captures(line)?;
    Some((row.get(2)?.as_str(), format!("  {}{}", &row[1], &row[3])))
}

// Remove only redundant path copies for same-path edits. Preserve the
// complete message, index, hunk context and every added or removed line.
fn show(text: &str) -> Option<String> {
    if text.contains('\r') {
        return None;
    }
    let (header, patch) = text.split_at(text.find("\ndiff --git ")? + 1);
    super::log(header)?;
    let mut lines = patch.lines().peekable();
    let mut out = header.to_owned();
    while let Some(line) = lines.next() {
        let (old, new) = line.strip_prefix("diff --git a/")?.split_once(" b/")?;
        if old != new || old.is_empty() {
            return None;
        }
        let index = lines.next()?;
        if !index.starts_with("index ")
            || lines.next()?.strip_prefix("--- a/")? != old
            || lines.next()?.strip_prefix("+++ b/")? != old
        {
            return None;
        }
        out.push_str(&format!("File: {old}\n{index}\n"));
        if !lines.peek()?.starts_with("@@ ") {
            return None;
        }
        while let Some(line) = lines.next_if(|l| l.starts_with("@@ ")) {
            static HUNK: LazyLock<Regex> = LazyLock::new(|| {
                Regex::new(r"^@@ -[0-9]+(?:,([0-9]+))? \+[0-9]+(?:,([0-9]+))? @@")
                    .expect("unified hunk")
            });
            let c = HUNK.captures(line)?;
            let count = |i| c.get(i).map_or(Some(1usize), |m| m.as_str().parse().ok());
            let (mut before, mut after) = (count(1)?, count(2)?);
            out.push_str(line);
            out.push('\n');
            while before != 0 || after != 0 {
                let row = lines.next()?;
                match row.as_bytes().first()? {
                    b' ' => {
                        before = before.checked_sub(1)?;
                        after = after.checked_sub(1)?;
                    }
                    b'-' => before = before.checked_sub(1)?,
                    b'+' => after = after.checked_sub(1)?,
                    _ => return None,
                }
                out.push_str(row);
                out.push('\n');
                if let Some(marker) = lines.next_if(|s| s.starts_with("\\ ")) {
                    out.push_str(marker);
                    out.push('\n');
                }
            }
        }
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use crate::domain::chat::command_filter::filter;
    const BRANCHES:&str="* feature/billing/release/a  abc1234 [origin/main: ahead 2] first\n+ feature/billing/release/b  def5678 (/tmp/other) second\n  main                       def5678 stable\n  remotes/origin/HEAD -> origin/main\n  remotes/origin/main\n";
    const WORKTREES:&str="/workspace/project/repositories/a      0123456 [main] locked\n/workspace/project/repositories/b two  1234567 (detached HEAD)\n/workspace/project/repositories/c      456789a [test] prunable\n";
    const STASH:&str="stash@{0}: On feature/billing/release: message: 1\nstash@{1}: On feature/billing/release: сообщение\nstash@{2}: WIP on main: 123abc original\n";
    const SHOW:&str="commit 0123456789012345678901234567890123456789\nAuthor: Dev <dev@example.org>\nDate:   Fri Dec 25 12:00:00 2026 +0000\n\n    Include taxes\n\ndiff --git a/src/file.rs b/src/file.rs\nindex abc1234..def5678 100644\n--- a/src/file.rs\n+++ b/src/file.rs\n@@ -1,2 +1,2 @@\n context\n-old\n+new\n@@ -20 +20 @@\n-before\n+after\n\\ No newline at end of file\n";

    #[test]
    fn keeps_branch_markers_upstreams_worktree_states_and_stash_ids() {
        let r = filter("git branch -avv", BRANCHES, "hook warning", 0).unwrap();
        assert_eq!(r.stderr, "hook warning");
        assert_eq!(r.stdout,"feature/billing/release/\n* a abc1234 [origin/main: ahead 2] first\n+ b def5678 (/tmp/other) second\n[root]\n  main def5678 stable\nremotes/origin/\n  HEAD -> origin/main\n  main\n");
        let w = filter("git worktree list", WORKTREES, "", 0).unwrap();
        assert_eq!(w.stdout,"/workspace/project/repositories/\n  a  0123456 [main] locked\n  b two  1234567 (detached HEAD)\n  c  456789a [test] prunable\n");
        let stash = filter("git stash list", STASH, "", 0).unwrap();
        assert_eq!(stash.stdout,"On feature/billing/release:\n  stash@{0}: message: 1\n  stash@{1}: сообщение\nWIP on main:\n  stash@{2}: 123abc original\n");
    }

    #[test]
    fn ls_tree_keeps_modes_object_ids_order_and_names() {
        let id = "a".repeat(40);
        let prefix = "enterprise/billing/reconciliation/";
        let rows =
            format!("100644 blob {id}\t{prefix}a b\n160000 commit {id}\t{prefix}submodule\n");
        let r = filter("git ls-tree -r HEAD", &rows, "", 0).unwrap();
        assert_eq!(
            r.stdout,
            format!("{prefix}\n  100644 blob {id}\ta b\n  160000 commit {id}\tsubmodule\n")
        );
        let names = format!("{prefix}a b\n{prefix}submodule\n");
        let r = filter("git ls-tree -r --name-only HEAD", &names, "", 0).unwrap();
        assert_eq!(r.stdout, format!("{prefix}\n  a b\n  submodule\n"));
        assert!(filter("git ls-tree -r HEAD", &rows.replace(&id, "bad"), "", 0).is_none());
        assert!(filter(
            "git ls-tree -r --name-only HEAD",
            &format!("{names}\"a\\nb\"\n"),
            "",
            0
        )
        .is_none());
    }

    #[test]
    fn show_keeps_all_context_and_declines_blobs_partial_hunks_and_renames() {
        let (header, patch) = SHOW.split_once("diff --git").unwrap();
        let hunks = patch.split_once("+++ b/src/file.rs\n").unwrap().1;
        for cmd in ["git show", "git show HEAD"] {
            let r = filter(cmd, SHOW, "", 0).unwrap();
            assert_eq!(
                r.stdout,
                format!("{header}File: src/file.rs\nindex abc1234..def5678 100644\n{hunks}")
            );
        }
        for cmd in [
            "git show HEAD:src/file.rs",
            "git show abc1234",
            "git show --stat",
            "git show HEAD -- file",
            "git show --format=full",
        ] {
            assert!(filter(cmd, SHOW, "", 0).is_none(), "{cmd}");
        }
        for text in [
            SHOW.replace("+after\n", ""),
            SHOW.replace("b/src/file.rs", "b/src/to.rs"),
            SHOW.replace("+++ b/src", "+++ b/other"),
            SHOW.replace(" context", "+++unexpected"),
            format!("{SHOW}conflict\n"),
        ] {
            assert!(filter("git show", &text, "", 0).is_none(), "{text}");
        }
    }

    #[test]
    fn writes_formats_errors_and_merged_streams_are_never_filtered() {
        for (cmd, input) in [
            ("git branch -d old", BRANCHES),
            ("git branch new", BRANCHES),
            ("git checkout main", BRANCHES),
            ("git branch --format=x", BRANCHES),
            ("git branch 2>&1", BRANCHES),
            ("git worktree list --porcelain", WORKTREES),
            ("git stash pop", STASH),
            ("git stash list -p", STASH),
            ("git ls-tree -rz HEAD", BRANCHES),
            ("git branch | head -3", BRANCHES),
        ] {
            assert!(filter(cmd, input, "", 0).is_none(), "{cmd}");
        }
        for (cmd, input) in [
            ("git branch", BRANCHES),
            ("git worktree list", WORKTREES),
            ("git stash list", STASH),
            ("git show", SHOW),
        ] {
            assert!(filter(cmd, input, "CONFLICT", 1).is_none());
            assert!(filter(cmd, input.trim_end(), "", 0).is_none());
            assert!(filter(cmd, &format!("\x1b[0m{input}"), "", 0).is_none());
        }
    }
}

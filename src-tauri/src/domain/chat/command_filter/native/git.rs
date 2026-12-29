//! Compact the human-readable Git formats only. Porcelain, binary records
//! and custom output must remain usable by the model as originally requested.
use super::without_lines;

pub(super) fn status(text: &str) -> Option<String> {
    let report = without_lines(text, |line| {
        line.starts_with("  (use \"git ") && line.ends_with(')')
    })?;
    let files = report.lines().filter(|line| line.starts_with('\t')).count();
    (files > 0).then(|| format!("Entries: {files}\n{report}"))
}

pub(super) fn log(text: &str) -> Option<String> {
    let mut lines = text.lines().peekable();
    let mut output = Vec::new();
    let mut count = 0;
    while let Some(line) = lines.next() {
        count += 1;
        let hash = line.strip_prefix("commit ")?;
        if !matches!(hash.len(), 40 | 64) || !hash.bytes().all(|c| c.is_ascii_hexdigit()) {
            return None;
        }
        let merge = lines.next_if(|l| l.starts_with("Merge: "));
        let author = lines.next()?.strip_prefix("Author: ")?;
        let date = lines.next()?.strip_prefix("Date:")?.trim_start();
        lines.next_if_eq(&"")?;
        output.push(format!("{hash} {author} {date}"));
        if let Some(parents) = merge {
            output.push(parents.to_owned());
        }
        while let Some(body) = lines.next_if(|l| !l.starts_with("commit ")) {
            // A patch or --stat can follow the message. Its spaces are data.
            output.push(if body.is_empty() {
                String::new()
            } else {
                body.strip_prefix("    ")?.to_owned()
            });
        }
    }
    (count > 0).then(|| format!("Commits: {count}\n{}", output.join("\n")))
}

pub(super) fn diff(text: &str) -> Option<String> {
    if !text.starts_with("diff --git ") || text.contains("GIT binary patch") {
        return None;
    }
    let mut output = Vec::new();
    let mut in_hunk = false;
    let (mut added, mut removed, mut context) = (0, 0, 0);
    for line in text.lines() {
        if line.starts_with("diff --git ") {
            in_hunk = false;
        } else if line.starts_with("@@ ") {
            in_hunk = true;
        } else if in_hunk {
            match line.as_bytes().first() {
                Some(b'+') => added += 1,
                Some(b'-') => removed += 1,
                Some(b' ') => {
                    context += 1;
                    continue;
                }
                Some(b'\\') => {} // No newline at end of file.
                _ => return None,
            }
        }
        output.push(line);
    }
    (context > 0).then(|| {
        format!(
            "+{added} -{removed} ({context} context lines omitted)\n{}",
            output.join("\n")
        )
    })
}

mod reports;
pub(super) use reports::{select, Report};

//! Read only the output of a narrow search grammar. The pipe exception lives
//! here so neither a catalog rule nor another handler can inherit it.
use super::{FilteredOutput, LazyLock, Regex};

fn head_limit(command: &str) -> Option<usize> {
    static COMMAND: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(concat!(
            r#"^[ \t]*(grep|rg)((?:[ \t]+-[nrRHFiw]+)+)[ \t]+"#,
            // One pattern, optionally quoted, then explicit search roots.
            r#"(?:[a-zA-Z0-9_./:]+|'[a-zA-Z0-9_./: ][a-zA-Z0-9_./: -]*'|"[a-zA-Z0-9_./: ][a-zA-Z0-9_./: -]*")"#,
            r"(?:[ \t]+[a-zA-Z0-9_./][a-zA-Z0-9_./-]*)+[ \t]*",
            r"(?:\|[ \t]*head[ \t]+-(?:n[ \t]+)?([1-9][0-9]*))?$"
        )).expect("numbered search with optional head")
    });
    let args = COMMAND.captures(command)?;
    let flags = &args[2];
    // Recursion flags belong to grep here. In rg, -r means replacement.
    if !flags.contains('n') || (&args[1] == "rg" && flags.contains(['r', 'R'])) {
        return None;
    }
    args.get(3)
        .map_or(Some(usize::MAX), |m| m.as_str().parse().ok())
}

pub(in crate::domain::chat::command_filter) fn filter(
    command: &str,
    stdout: &str,
    stderr: &str,
    exit: i32,
) -> Option<FilteredOutput> {
    static EXTRA_NUMBER: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?:^|:)[0-9]+:").expect("ambiguous search path or column"));
    let limit = head_limit(command)?;
    if !matches!(exit, 0 | 2)
        || !stdout.ends_with('\n')
        || stdout.contains('\u{fffd}')
        || stderr.contains("binary file")
        || stderr.contains("Binary file")
    {
        return None;
    }
    let mut previous = "";
    let mut grouped = String::new();
    for (index, line) in stdout.lines().enumerate() {
        if index >= limit || line.chars().any(|c| c.is_control() && c != '\t') {
            return None;
        }
        let (path, numbered) = line.split_once(':')?;
        let (number, content) = numbered.split_once(':')?;
        // A bare line number can be a single-file report without a path.
        // Another numeric field can be a column or part of a colon-bearing path.
        if path.trim() != path
            || path.contains('\t')
            || path.bytes().all(|c| c.is_ascii_digit())
            || number.starts_with('0')
            || !number.bytes().all(|c| c.is_ascii_digit())
            || number.is_empty()
            || EXTRA_NUMBER.is_match(content)
        {
            return None;
        }
        if path != previous {
            grouped.push_str(path);
            grouped.push_str(":\n");
            previous = path;
        }
        grouped.push_str(numbered);
        grouped.push('\n');
    }
    (grouped.len() < stdout.len()).then(|| FilteredOutput {
        filter: if command.trim_start().starts_with("rg") {
            "rg"
        } else {
            "grep"
        },
        stdout: grouped,
        stderr: stderr.to_owned(),
    })
}

#[cfg(test)]
mod tests {
    use crate::domain::chat::command_filter::filter;
    const ROWS: &str = "src/file.rs:9:\tname: один\nsrc/file.rs:9:\tname: один\nother.rs:2:name\nsrc/file.rs:1:name\n";

    #[test]
    fn only_adjacent_paths_collapse_and_search_errors_survive() {
        for cmd in [
            "grep -rn 'name' src | head -4",
            "rg -n name src|head -n 10",
            "grep -nH -F name src/file.rs other.rs",
            "rg -in \"name\" .",
        ] {
            for exit in [0, 2] {
                let r = filter(cmd, ROWS, "missing file\n", exit).unwrap();
                assert_eq!(r.stderr, "missing file\n");
                assert_eq!(r.stdout,"src/file.rs:\n9:\tname: один\n9:\tname: один\nother.rs:\n2:name\nsrc/file.rs:\n1:name\n");
            }
        }
    }

    #[test]
    fn pipe_exception_never_extends_to_other_commands_or_formats() {
        for cmd in [
            "grep -rn name src | head -3",
            "rg -n name src | head -n 0",
            "rg -n name src | head -4 extra",
            "rg -n name src | head -4 | cat",
            "rg -n name src | tail -4",
            "rg -n name src 2>&1 | head -4",
            "rg -n name src | head -4 2>&1",
            "rg -n name src; echo ok",
            "rg -n name src\nls",
            "rg -n $(echo name) src",
            "rg -n 'name|x' src",
            "rg -n name src && ls",
            "rg -rn name src",
            "grep -n -C2 name .",
            "grep -r name src",
            "rg --json -n name src",
            "cargo test | head -4",
            "git grep -n name src | head -4",
            "gcc | head -4",
        ] {
            assert!(filter(cmd, ROWS, "", 0).is_none(), "{cmd}");
        }
    }

    #[test]
    fn unknown_or_partial_rows_decline_the_whole_report() {
        for extra in [
            "9:1:name\n",
            "src:x:1:name\n",
            "src:2:1:name\n",
            "src:2:file:1:name\n",
            "src:4:name\x1b[0m\n",
            "src:4:name\0\n",
            "src:0:name\n",
            "src:4:name",
            "--\n",
            "Binary file src matches\n",
            "src:2:�\n",
        ] {
            assert!(
                filter("rg -n name src", &format!("{ROWS}{extra}"), "", 0).is_none(),
                "{extra:?}"
            );
        }
        assert!(filter(
            "grep -rn name src",
            ROWS,
            "grep: src: binary file matches",
            0
        )
        .is_none());
        assert!(filter("grep -rn name src", ROWS, "", 130).is_none());
    }
}

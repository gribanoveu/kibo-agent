//! `readFile` — one file's text, optionally narrowed to a line range.
//!
//! An out-of-range range is clamped rather than rejected: the model is
//! guessing line numbers from an earlier search hit, and a hard error would
//! cost a round trip just to learn the file got shorter.
//!
//! No extension filter. The boundary at the tool layer is containment under
//! the scope root and nothing else — a coding agent has to read source files,
//! build manifests, lockfiles and dotfiles alike.
//!
//! A size limit, though: one read sends at most [`MAX_READ_LINES`] lines and
//! [`MAX_READ_BYTES`], and says where it stopped. Without it a 6000-line CSV
//! read "to have a look" rode along in every later round of the turn — 550k
//! tokens for a task that costs 50k (`agent_bench`, `truncated-output`).
//!
//! A large log or data file read without a range stops much sooner, at
//! [`DATA_HEAD_LINES`]: enough to see its format, and it is grep that finds
//! what is in it. Three 350 KB logs read whole put 145k tokens into one round
//! of `log-forensics`, and the model went on to grep them anyway.

use crate::domain::llm::llm::LlmToolDefinition;
use std::fs;

use crate::domain::workspace::chunk_index::qualified_name;
use crate::domain::workspace::repo_index::{detect_language, extension_of, Language, Symbol};
use crate::domain::chat::tools::{ReadOne, OutlineEntry, ReadFileArgs, ReadFiles, ToolError, ToolResult, ToolScope};
use crate::infra::llm::language_indexers::indexer_for;

use super::super::resolve::{relative_to_root, resolve_existing};

/// The most lines one read returns — about what an editor shows in a dozen
/// screens, and more than almost any source file has.
pub const MAX_READ_LINES: u32 = 2000;

/// The most bytes one read returns: ~25k tokens. Binds before the line limit
/// on long lines — data, generated code, a minified bundle.
pub const MAX_READ_BYTES: usize = 100_000;

/// Up to this many lines an outline request reads the file whole instead.
pub const OUTLINE_MIN_LINES: usize = 150;

/// Do not spend a follow-up round on a short file, or parse an unbounded
/// generated file just to decide how to preview it.
const AUTO_OUTLINE_LINES: usize = 500;
const AUTO_OUTLINE_MAX_BYTES: usize = 512 * 1024;

/// Where a read of a large log or data file without a range stops.
pub const DATA_HEAD_LINES: u32 = 50;

/// Above this a log or data file is large: a small one — a fixture, a sample —
/// is still read whole, and so can still be rewritten.
const DATA_WHOLE_BYTES: usize = 20_000;

/// Log and data files, by extension: read by searching, not start to end.
// ponytail: extensions only; `app.log.1` and extensionless dumps read as text.
const DATA_EXTENSIONS: &[&str] = &[".log", ".csv", ".tsv", ".jsonl", ".ndjson"];

/// The most files one `paths` call reads. Their text shares one
/// [`MAX_READ_BYTES`], so this bounds the list, not the size.
pub const MAX_READ_PATHS: usize = 20;

pub fn read_file(
    scope: &ToolScope,
    args: &ReadFileArgs,
    reads: &mut ReadFiles,
) -> Result<ToolResult, ToolError> {
    if let Some(paths) = &args.paths {
        // One file in `paths` with a range or an outline is that file read
        // with `path`: what was meant is plain, and a refusal costs a round.
        let mut named: Vec<&String> = std::iter::once(&args.path).chain(paths).filter(|p| !p.is_empty()).collect();
        named.dedup();
        let part = args.start_line.is_some() || args.end_line.is_some() || args.outline == Some(true);
        if let ([one], true) = (named.as_slice(), part) {
            return read_file(scope, &ReadFileArgs { path: (*one).clone(), paths: None, ..args.clone() }, reads);
        }
        return read_files(scope, args, paths, reads);
    }
    if args.path.is_empty() {
        return Err(invalid("give `path`, or `paths` for several files"));
    }
    let path = resolve_existing(scope, &args.path)?;
    if !path.is_file() {
        return Err(ToolError::NotAFile(args.path.clone()));
    }
    let content = fs::read_to_string(&path).map_err(ToolError::Io)?;
    // A small file's outline costs the round it was meant to save — and with
    // no parser for its language it is empty — so the file itself comes back.
    let small_outline = args.outline == Some(true) && content.lines().count() <= OUTLINE_MIN_LINES;
    if args.outline == Some(true) && !small_outline {
        return Ok(ToolResult::FileOutline {
            path: args.path.clone(),
            entries: outline_entries(&indexer_for(detect_language(&args.path)).index(&content)),
            total_lines: content.lines().count() as u32,
        });
    }
    let (start_line, end_line) = if small_outline { (None, None) } else { (args.start_line, args.end_line) };

    // Recorded against the whole file even when a slice is returned, and under
    // the canonical spelling rather than whatever the model typed — otherwise
    // `./src/a.rs` and `src/a.rs` would be two different files to the registry.
    // A range that came back as every line, uncut, is a whole read: the model
    // was told "All N lines", and refusing its write after that sent it round
    // in circles. A whole-file read the limit cut short is not: the model has
    // not seen the rest.
    let relative = relative_to_root(scope, &path)?;
    let asked_whole = start_line.is_none() && end_line.is_none();
    if asked_whole && args.outline.is_none() {
        if let Some((entries, _)) = compact_outline(&args.path, &content, MAX_READ_BYTES) {
            return Ok(ToolResult::FileOutline {
                path: args.path.clone(), entries, total_lines: content.lines().count() as u32,
            });
        }
    }
    let data = asked_whole
        && content.len() > DATA_WHOLE_BYTES
        && DATA_EXTENSIONS.contains(&extension_of(&args.path).as_str());
    let max_lines = if data { DATA_HEAD_LINES } else { MAX_READ_LINES };
    let result = slice_lines(&content, start_line, end_line, max_lines, MAX_READ_BYTES);
    let whole = matches!(result, ToolResult::File { start_line, end_line, total_lines, truncated: false, .. }
        if asked_whole || (start_line == 1 && end_line == total_lines));
    reads.record(&relative, &content, whole);
    Ok(result)
}

fn invalid(reason: &str) -> ToolError {
    ToolError::InvalidArguments { tool: "readFile".to_string(), reason: reason.to_string() }
}

/// Each file, in the order asked, `path` first. One that cannot be read
/// says why in its own entry: a for-loop over `cat` would have gone on to the
/// next file too, and failing the call would cost the ones that were fine.
fn read_files(
    scope: &ToolScope,
    args: &ReadFileArgs,
    paths: &[String],
    reads: &mut ReadFiles,
) -> Result<ToolResult, ToolError> {
    if args.start_line.is_some() || args.end_line.is_some() || args.outline == Some(true) {
        return Err(invalid(
            "for a range or an explicit outline, read that one file with `path`",
        ));
    }
    let mut asked: Vec<&str> = Vec::new();
    for path in std::iter::once(args.path.as_str()).chain(paths.iter().map(String::as_str)) {
        if !path.is_empty() && !asked.contains(&path) {
            asked.push(path);
        }
    }
    if asked.len() > MAX_READ_PATHS {
        return Err(invalid(&format!("at most {MAX_READ_PATHS} files in one call — split the list")));
    }
    let mut budget = MAX_READ_BYTES;
    let files = asked.into_iter().map(|path| read_one(scope, path, &mut budget, reads, args.outline.is_none())).collect();
    Ok(ToolResult::Files { files })
}

/// One file of a `paths` call, cut to what is left of the call's budget.
fn read_one(scope: &ToolScope, path: &str, budget: &mut usize, reads: &mut ReadFiles, auto: bool) -> ReadOne {
    let entry = |content: String, end_line, total_lines, truncated, error: Option<ToolError>| ReadOne {
        path: path.to_string(),
        entries: vec![],
        content,
        end_line,
        total_lines,
        truncated,
        error: error.map(|e| e.to_string()),
    };
    let read = resolve_existing(scope, path).and_then(|resolved| {
        if !resolved.is_file() {
            return Err(ToolError::NotAFile(path.to_string()));
        }
        let content = fs::read_to_string(&resolved).map_err(ToolError::Io)?;
        Ok((relative_to_root(scope, &resolved)?, content))
    });
    let (relative, content) = match read {
        Ok(read) => read,
        Err(e) => return entry(String::new(), 0, 0, false, Some(e)),
    };
    let total_lines = content.lines().count() as u32;
    // Spent: not a byte of it was sent, so nothing is recorded either.
    if *budget == 0 && total_lines > 0 {
        return entry(String::new(), 0, total_lines, true, None);
    }
    if auto {
        if let Some((entries, bytes)) = compact_outline(path, &content, *budget) {
            *budget -= bytes;
            return ReadOne { entries, ..entry(String::new(), 0, total_lines, false, None) };
        }
    }
    let data = content.len() > DATA_WHOLE_BYTES && DATA_EXTENSIONS.contains(&extension_of(path).as_str());
    let max_lines = if data { DATA_HEAD_LINES } else { MAX_READ_LINES };
    let ToolResult::File { content: text, end_line, truncated, .. } = slice_lines(&content, None, None, max_lines, *budget)
    else {
        unreachable!("slice_lines returns a file")
    };
    *budget = budget.saturating_sub(text.len());
    reads.record(&relative, &content, !truncated);
    entry(text, end_line, total_lines, truncated, None)
}

/// Not a read: nothing is recorded, so an outline does not unlock a write.
/// The model has seen names and line numbers, not the text it would replace.
fn outline_entries(symbols: &[Symbol]) -> Vec<OutlineEntry> {
    symbols
        .iter()
        .map(|symbol| OutlineEntry {
            name: qualified_name(symbol, symbols),
            start_line: symbol.start_line,
            end_line: symbol.end_line,
        })
        .collect()
}

/// Only substitute a useful map. Dense declarations can cost as much as the
/// source. Charge a conservative allowance for the line numbers and separators.
fn compact_outline(path: &str, content: &str, budget: usize) -> Option<(Vec<OutlineEntry>, usize)> {
    let threshold = AUTO_OUTLINE_LINES;
    let threshold = if crate::domain::chat::conversation_mode::ToolProfile::integrated() && content.len() >= 12_000 {
        220
    } else {
        threshold
    };
    if content.len() > AUTO_OUTLINE_MAX_BYTES || content.lines().nth(threshold).is_none() {
        return None;
    }
    let language = detect_language(path);
    match language {
        Language::PlainText | Language::Json | Language::Yaml | Language::Markdown => return None,
        Language::Rust | Language::TypeScript | Language::Tsx | Language::JavaScript
        | Language::Python | Language::Go | Language::Java => {}
    }
    let symbols = indexer_for(language).index(content);
    // Qualifying each name scans every symbol. Avoid quadratic work on
    // generated code, and do not send maps longer than a useful overview.
    if symbols.is_empty() || symbols.len() > 256 {
        return None;
    }
    let entries = outline_entries(&symbols);
    let bytes = entries.iter().map(|e| e.name.len() + 24).sum::<usize>() + 128 + path.len();
    (bytes <= budget && bytes <= content.len() / 4).then_some((entries, bytes))
}

/// Clamps the requested range into the file rather than erroring, and stops
/// at the read limit: `max_lines`, and `max_bytes`.
///
/// A whole file within the limit is handed back byte-identical to what was
/// read — no split-and-rejoin round trip for the common case, which would
/// also silently rewrite the file's final newline.
///
/// An empty file reports `0`/`0`/`0`. When `end_line` clamps below
/// `start_line` after each is independently clamped into `[1, total_lines]`,
/// `end_line` rises to `start_line` and one line comes back — still an answer,
/// where an error would only have cost a round trip.
fn slice_lines(content: &str, start_line: Option<u32>, end_line: Option<u32>, max_lines: u32, max_bytes: usize) -> ToolResult {
    let total_lines = content.lines().count() as u32;
    let whole = start_line.is_none() && end_line.is_none();
    if whole && total_lines <= max_lines && content.len() <= max_bytes {
        return ToolResult::File {
            content: content.to_string(),
            start_line: if total_lines == 0 { 0 } else { 1 },
            end_line: total_lines,
            total_lines,
            clamped: false,
            truncated: false,
        };
    }

    let lines: Vec<&str> = content.lines().collect();
    if total_lines == 0 {
        return ToolResult::File {
            content: String::new(),
            start_line: 0,
            end_line: 0,
            total_lines: 0,
            clamped: false,
            truncated: false,
        };
    }

    let start = start_line.unwrap_or(1).clamp(1, total_lines);
    let asked_end = end_line.unwrap_or(total_lines).clamp(start, total_lines);
    let clamped = start_line.is_some_and(|s| s != start) || end_line.is_some_and(|e| e != asked_end);

    // Whole lines while both limits hold.
    let mut taken: u32 = 0;
    let mut bytes = 0;
    for line in &lines[(start - 1) as usize..asked_end as usize] {
        if taken == max_lines || bytes + line.len() + 1 > max_bytes {
            break;
        }
        bytes += line.len() + 1;
        taken += 1;
    }
    let mut end = start + taken - 1;

    let line_cut = taken == 0;
    let mut sliced = if line_cut {
        // The first line alone is over the limit: as much of it as fits, cut
        // on a character boundary.
        end = start;
        let line = lines[(start - 1) as usize];
        let mut cut = max_bytes;
        while !line.is_char_boundary(cut) {
            cut -= 1;
        }
        line[..cut].to_string()
    } else {
        lines[(start - 1) as usize..end as usize].join("\n")
    };
    sliced.push('\n');

    ToolResult::File {
        content: sliced,
        start_line: start,
        end_line: end,
        total_lines,
        clamped,
        truncated: line_cut || end < asked_end,
    }
}

/// What the model is told `readFile` is for.
pub(super) fn definition() -> LlmToolDefinition {
    LlmToolDefinition {
        name: "readFile".to_string(),
        description: "Read workspace text. For a known location use path, startLine and endLine (inclusive). Group independent range calls in one response. Use paths for several whole files. Source files over 500 lines may return a compact outline unless you specify a range or outline=false. Paths returned by grep and listFiles are already rooted correctly — pass them back unchanged. A range outside the file is cut to fit. Reading is also what unlocks writing: writeFile and delete refuse a file this conversation has not read in full, and an outline does not count. One call returns at most 2000 lines or 100 KB, shared by all of `paths`; a longer file stops there, and the result says so. A log or data file (.log, .csv, .tsv, .jsonl, .ndjson) over 20 KB read without a range stops after 50 lines — enough to see its format; search the rest with the grep tool. A git-ignored file is read like any other when named; a file that is not UTF-8 text — binary, or another encoding such as cp1251 — is refused: convert it with runCommand (iconv)."
            .to_string(),
        parameters: serde_json::json!({
            "type": "object",
            "properties": {
                "path": {
                    "type": "string",
                    "description": "File path relative to the workspace root. Give this or paths."
                },
                "paths": {
                    "type": [
                        "array",
                        "null"
                    ],
                    "items": {
                        "type": "string"
                    },
                    "maxItems": MAX_READ_PATHS,
                    "description": "Up to 20 files in order. For ranges or outline=true, use separate path calls together."
                },
                "startLine": {
                    "type": [
                        "integer",
                        "null"
                    ],
                    "minimum": 1,
                    "description": "1-indexed first line to return, inclusive. Omit to start at the beginning."
                },
                "endLine": {
                    "type": [
                        "integer",
                        "null"
                    ],
                    "minimum": 1,
                    "description": "1-indexed last line to return, inclusive. Omit to read to the end. Prefer a range over the whole file when only part of it matters — but read the whole file before writing it, since a partial read does not unlock a write."
                },
                "outline": {
                    "type": [
                        "boolean",
                        "null"
                    ],
                    "description": "Set false to force text for path or paths. When true, return the file's declarations and headings with the lines each spans, plus its total line count, instead of its text. Use it on a large file you need only part of: read the outline, then read the one range that matters. Ignores startLine/endLine, and does not unlock a write. A file of at most 150 lines comes back whole instead, as a plain read."
                }
            },
            "required": []
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::chat::tools::{ReadFiles, ToolCall, ToolDeps, WriteBlocked};
    use crate::services::agents::ai_tools::tools::execute_tool;
    use crate::testing::temp_dir;
    use std::path::PathBuf;

    fn fixture(label: &str, body: &str) -> (ToolScope, PathBuf) {
        let dir = temp_dir(label);
        std::fs::write(dir.join("file.txt"), body).expect("file is writable");
        let scope = ToolScope::new(&dir).expect("root resolves");
        let root = scope.root().to_path_buf();
        (scope, root)
    }

    /// Every test reads with a throwaway registry unless it is testing the
    /// registry itself, so a signature change lands here and nowhere else.
    fn read(scope: &ToolScope, args: &ReadFileArgs) -> Result<ToolResult, ToolError> {
        read_file(scope, args, &mut ReadFiles::default())
    }

    fn args(path: &str, start: Option<u32>, end: Option<u32>) -> ReadFileArgs {
        ReadFileArgs {
            path: path.to_string(),
            paths: None,
            start_line: start,
            end_line: end,
            outline: None,
        }
    }

    fn clamped(result: ToolResult) -> bool {
        matches!(result, ToolResult::File { clamped: true, .. })
    }

    fn unwrap_file(result: ToolResult) -> (String, u32, u32, u32) {
        match result {
            ToolResult::File {
                content,
                start_line,
                end_line,
                total_lines,
                ..
            } => (content, start_line, end_line, total_lines),
            other => panic!("expected a file read, got {other:?}"),
        }
    }

    /// A whole-file read hands back exactly what is on disk. Rebuilding it from
    /// `lines()` would append a final newline the file never had, and the model
    /// would then write that difference back on its next edit.
    #[test]
    fn a_whole_file_read_is_byte_identical() {
        for body in ["one\ntwo\nthree\n", "no trailing newline", "", "\n\n"] {
            let (scope, _) = fixture("read-identical", body);
            let (content, ..) = unwrap_file(read(&scope, &args("file.txt", None, None)).unwrap());
            assert_eq!(content, body, "body {body:?} came back changed");
        }
    }

    #[test]
    fn a_whole_file_read_reports_the_full_range() {
        let (scope, _) = fixture("read-range-full", "one\ntwo\nthree\n");
        let (_, start, end, total) =
            unwrap_file(read(&scope, &args("file.txt", None, None)).unwrap());
        assert_eq!((start, end, total), (1, 3, 3));
    }

    #[test]
    fn a_requested_range_returns_only_those_lines() {
        let (scope, _) = fixture("read-range", "one\ntwo\nthree\nfour\n");
        let (content, start, end, total) =
            unwrap_file(read(&scope, &args("file.txt", Some(2), Some(3))).unwrap());
        assert_eq!(content, "two\nthree\n");
        assert_eq!((start, end, total), (2, 3, 4));
    }

    /// The point of clamping: the model guessed line numbers from an older
    /// search hit and the file has since shrunk. Erroring would cost a round
    /// trip to learn something the answer can simply carry.
    #[test]
    fn an_out_of_range_request_is_clamped_not_refused() {
        let (scope, _) = fixture("read-clamp", "one\ntwo\n");
        let (content, start, end, total) =
            unwrap_file(read(&scope, &args("file.txt", Some(1), Some(900))).unwrap());
        assert_eq!(content, "one\ntwo\n");
        assert_eq!((start, end, total), (1, 2, 2));

        let (_, start, end, _) =
            unwrap_file(read(&scope, &args("file.txt", Some(900), None)).unwrap());
        assert_eq!((start, end), (2, 2), "a start past EOF lands on the last line");

        assert!(clamped(read(&scope, &args("file.txt", Some(1), Some(900))).unwrap()));
        assert!(clamped(read(&scope, &args("file.txt", Some(900), None)).unwrap()));
        assert!(clamped(read(&scope, &args("file.txt", Some(0), Some(1))).unwrap()), "no line 0");
        assert!(!clamped(read(&scope, &args("file.txt", Some(1), Some(2))).unwrap()), "the exact range is not cut");
        assert!(!clamped(read(&scope, &args("file.txt", None, Some(1))).unwrap()), "an open start is not cut");
    }

    /// An inverted range still answers with the line the model most likely
    /// meant, rather than spending a round trip on an error.
    #[test]
    fn an_inverted_range_returns_the_start_line() {
        let (scope, _) = fixture("read-inverted", "one\ntwo\nthree\n");
        let (content, start, end, _) =
            unwrap_file(read(&scope, &args("file.txt", Some(3), Some(1))).unwrap());
        assert_eq!(content, "three\n");
        assert_eq!((start, end), (3, 3));
    }

    /// There is no line 1 in an empty file, and claiming one would send the
    /// model looking for content that cannot exist.
    #[test]
    fn an_empty_file_claims_no_lines() {
        let (scope, _) = fixture("read-empty", "");
        let (content, start, end, total) =
            unwrap_file(read(&scope, &args("file.txt", Some(1), Some(5))).unwrap());
        assert_eq!(content, "");
        assert_eq!((start, end, total), (0, 0, 0));
    }

    #[test]
    fn a_directory_is_not_a_file() {
        let (scope, root) = fixture("read-dir", "body");
        std::fs::create_dir(root.join("sub")).expect("dir is creatable");
        assert!(matches!(
            read(&scope, &args("sub", None, None)),
            Err(ToolError::NotAFile(_))
        ));
    }

    #[test]
    fn a_missing_file_reports_not_found() {
        let (scope, _) = fixture("read-404", "body");
        assert!(matches!(
            read(&scope, &args("nope.txt", None, None)),
            Err(ToolError::NotFound(..))
        ));
    }

    /// Containment is not re-implemented here — it is inherited from `resolve`,
    /// and this pins that the tool actually goes through it.
    #[test]
    fn a_path_leaving_the_root_is_refused() {
        let (scope, _) = fixture("read-escape", "body");
        assert!(matches!(
            read(&scope, &args("../file.txt", None, None)),
            Err(ToolError::PathEscape(_))
        ));
    }

    /// The wire contract the model is held to. Pinned as a literal because
    /// renaming a field or losing the adjacent tagging breaks every call
    /// silently — the enum would simply stop matching.
    #[test]
    fn the_call_wire_shape_is_stable() {
        let json = r#"{"tool": "readFile", "args": {"path": "src/main.rs", "startLine": 10}}"#;
        let call: ToolCall = serde_json::from_str(json).expect("parses");
        assert_eq!(
            call,
            ToolCall::ReadFile(args("src/main.rs", Some(10), None))
        );
        assert_eq!(call.name(), crate::domain::chat::tools::ToolName::ReadFile);
        assert!(!call.is_risky(), "reading changes nothing");
    }

    /// End to end: the quoted-scalar call that motivated `flexible_args` has to
    /// survive all the way through the dispatcher, not just through serde.
    #[test]
    fn a_call_with_quoted_line_numbers_executes() {
        let (scope, _) = fixture("read-quoted", "one\ntwo\nthree\n");
        let json = r#"{"tool": "readFile", "args": {"path": "file.txt", "startLine": "2", "endLine": "3"}}"#;
        let call: ToolCall = serde_json::from_str(json).expect("quoted numbers parse");

        let (content, start, end, _) = unwrap_file(execute_tool(&scope, &call, &mut ReadFiles::default(), &mut Vec::new(), &ToolDeps::default()).unwrap());

        assert_eq!(content, "two\nthree\n");
        assert_eq!((start, end), (2, 3));
    }

    // ------------------------------------------------------------ limit

    fn truncated(result: &ToolResult) -> bool {
        matches!(result, ToolResult::File { truncated: true, .. })
    }

    fn numbered(n: u32) -> String {
        (1..=n).map(|i| format!("{i}\n")).collect()
    }

    /// A long file comes back as its first screens, says so, and does not
    /// count as read in full: the model has not seen the rest.
    #[test]
    fn a_whole_file_over_the_line_limit_stops_there_and_does_not_unlock_a_write() {
        let body = numbered(MAX_READ_LINES + 500);
        let (scope, _) = fixture("read-limit-lines", &body);
        let mut reads = ReadFiles::default();

        let result = read_file(&scope, &args("file.txt", None, None), &mut reads).unwrap();
        assert!(truncated(&result));
        let (content, start, end, total) = unwrap_file(result);
        assert_eq!((start, end, total), (1, MAX_READ_LINES, MAX_READ_LINES + 500));
        assert_eq!(content, numbered(MAX_READ_LINES));
        assert!(reads.check("file.txt", &body, true).is_err(), "a cut read is a partial one");
    }

    /// A range that comes back as every line is a whole read — it is said as
    /// "All N lines" — and one that stops short of the end is not.
    #[test]
    fn a_range_covering_the_whole_file_unlocks_a_write() {
        let body = numbered(10);
        let (scope, _) = fixture("read-range-whole", &body);

        let mut part = ReadFiles::default();
        read_file(&scope, &args("file.txt", Some(1), Some(9)), &mut part).unwrap();
        assert_eq!(part.check("file.txt", &body, true), Err(WriteBlocked::ReadInPart));
        let mut tail = ReadFiles::default();
        read_file(&scope, &args("file.txt", Some(2), Some(10)), &mut tail).unwrap();
        assert_eq!(tail.check("file.txt", &body, true), Err(WriteBlocked::ReadInPart));

        let mut whole = ReadFiles::default();
        read_file(&scope, &args("file.txt", Some(1), Some(10)), &mut whole).unwrap();
        assert_eq!(whole.check("file.txt", &body, true), Ok(()));
        let mut past_end = ReadFiles::default();
        read_file(&scope, &args("file.txt", Some(1), Some(5000)), &mut past_end).unwrap();
        assert_eq!(past_end.check("file.txt", &body, true), Ok(()), "a range clamped to the file is still all of it");
    }

    /// A range over the whole of a file too long for one read is cut, and so
    /// is not a whole read.
    #[test]
    fn a_cut_range_over_the_whole_file_does_not_unlock_a_write() {
        let body = numbered(MAX_READ_LINES + 500);
        let (scope, _) = fixture("read-range-cut", &body);
        let mut reads = ReadFiles::default();

        let result = read_file(&scope, &args("file.txt", Some(1), Some(MAX_READ_LINES + 500)), &mut reads).unwrap();
        assert!(truncated(&result));
        assert_eq!(reads.check("file.txt", &body, true), Err(WriteBlocked::ReadInPart));
    }

    /// Exactly at the limit is the whole file — byte for byte, the missing
    /// final newline included — unlocks a write, and says nothing about a limit.
    #[test]
    fn a_file_at_the_line_limit_is_whole() {
        let body = numbered(MAX_READ_LINES).trim_end().to_string();
        let (scope, _) = fixture("read-limit-exact", &body);
        let mut reads = ReadFiles::default();
        let result = read_file(&scope, &args("file.txt", None, None), &mut reads).unwrap();
        assert!(!truncated(&result));
        assert_eq!(unwrap_file(result).0, body);
        assert_eq!(reads.check("file.txt", &body, true), Ok(()));
    }

    /// Long lines hit the byte limit first; only whole lines come back.
    #[test]
    fn long_lines_stop_at_the_byte_limit_on_a_line_boundary() {
        let line = "x".repeat(999);
        let body: String = (0..150).map(|_| format!("{line}\n")).collect();
        let (scope, _) = fixture("read-limit-bytes", &body);
        let result = read(&scope, &args("file.txt", None, None)).unwrap();
        assert!(truncated(&result));
        let (content, _, end, _) = unwrap_file(result);
        let fits = (MAX_READ_BYTES / 1000) as u32;
        assert_eq!(end, fits);
        assert_eq!(content.len(), fits as usize * 1000);

        // A line that fits only without its newline does not fit.
        let body = format!("{}{}\n", format!("{line}\n").repeat(fits as usize - 1), "y".repeat(1000));
        let (scope, _) = fixture("read-limit-bytes-edge", &body);
        let (_, _, end, _) = unwrap_file(read(&scope, &args("file.txt", None, None)).unwrap());
        assert_eq!(end, fits - 1);
    }

    /// Asking for a range does not get round the limit; it stops where a
    /// whole-file read would, counted from the range's start.
    #[test]
    fn a_range_longer_than_the_limit_is_cut_from_its_start() {
        let (scope, _) = fixture("read-limit-range", &numbered(5000));
        let result = read(&scope, &args("file.txt", Some(3000), None)).unwrap();
        assert!(truncated(&result));
        assert!(!clamped(result.clone()), "the range fit the file; the limit is a different cut");
        let (content, start, end, _) = unwrap_file(result);
        assert_eq!((start, end), (3000, 3000 + MAX_READ_LINES - 1));
        assert!(content.starts_with("3000\n"));

        let within = read(&scope, &args("file.txt", Some(4000), Some(4010))).unwrap();
        assert!(!truncated(&within), "a short range is not cut");
    }

    /// One line longer than the limit — a minified bundle — comes back cut
    /// short rather than whole, on a character boundary.
    #[test]
    fn a_single_line_over_the_limit_is_cut_on_a_character_boundary() {
        // Two-byte characters with the limit falling mid-character.
        let body = format!("a{}\n", "é".repeat(MAX_READ_BYTES));
        let (scope, _) = fixture("read-limit-one-line", &body);
        let result = read(&scope, &args("file.txt", None, None)).unwrap();
        assert!(truncated(&result));
        let (content, start, end, total) = unwrap_file(result);
        assert_eq!((start, end, total), (1, 1, 1));
        assert!(content.len() <= MAX_READ_BYTES + 1, "{}", content.len());
        assert!(content.len() >= MAX_READ_BYTES - 1, "{}", content.len());
        assert!(content.starts_with("aé") && content.ends_with("é\n"));
    }

    /// A large log read without a range is its first lines only, and a
    /// partial read. The same text under another extension, a range asked
    /// for, or a small data file are not cut.
    #[test]
    fn a_large_data_file_read_whole_stops_at_its_head() {
        let body: String = (1..=1500).map(|i| format!("{i} request ok\n")).collect();
        assert!(body.len() > DATA_WHOLE_BYTES);
        let (scope, root) = fixture("read-data-head", &body);
        std::fs::write(root.join("app.LOG"), &body).unwrap();
        let small: String = (1..=100).map(|i| format!("{i},2\n")).collect();
        std::fs::write(root.join("small.csv"), &small).unwrap();
        let mut reads = ReadFiles::default();

        let result = read_file(&scope, &args("app.LOG", None, None), &mut reads).unwrap();
        assert!(truncated(&result));
        let (content, start, end, total) = unwrap_file(result);
        assert_eq!((start, end, total), (1, DATA_HEAD_LINES, 1500));
        assert!(content.ends_with("50 request ok\n"), "{content}");
        assert!(reads.check("app.LOG", &body, true).is_err(), "a head is a partial read");

        let text = read(&scope, &args("file.txt", None, None)).unwrap();
        assert_eq!(unwrap_file(text).2, 1500, "not a data file: read whole");

        let range = read(&scope, &args("app.LOG", Some(100), Some(400))).unwrap();
        assert!(!truncated(&range), "a range asked for is not cut to the head");
        assert_eq!(unwrap_file(range).2, 400);

        let result = read_file(&scope, &args("small.csv", None, None), &mut reads).unwrap();
        assert!(!truncated(&result), "a small data file past the head is still read whole");
        assert_eq!(reads.check("small.csv", &small, true), Ok(()));
    }

    // ------------------------------------------------------------ outline

    fn outline_of(scope: &ToolScope, path: &str, reads: &mut ReadFiles) -> (Vec<(String, u32, u32)>, u32) {
        let args = ReadFileArgs { path: path.into(), paths: None, start_line: Some(2), end_line: Some(2), outline: Some(true) };
        match read_file(scope, &args, reads).unwrap() {
            ToolResult::FileOutline { entries, total_lines, .. } => {
                (entries.into_iter().map(|e| (e.name, e.start_line, e.end_line)).collect(), total_lines)
            }
            other => panic!("expected an outline, got {other:?}"),
        }
    }

    /// Names as the index qualifies them, lines as `readFile` takes them —
    /// and the range asked for alongside is ignored.
    #[test]
    fn an_outline_lists_declarations_with_their_lines() {
        let dir = temp_dir("read-outline");
        std::fs::write(
            dir.join("lib.rs"),
            format!("use std::fs;\n\npub struct Store;\n\nimpl Store {{\n    fn open() {{}}\n\n    fn close() {{}}\n}}\n{}", padding()),
        )
        .unwrap();
        let scope = ToolScope::new(&dir).unwrap();

        let (entries, total) = outline_of(&scope, "lib.rs", &mut ReadFiles::default());

        assert_eq!(total, 9 + OUTLINE_MIN_LINES as u32);
        assert!(entries.contains(&("Store.open".to_string(), 6, 6)), "{entries:?}");
        assert!(entries.contains(&("Store.close".to_string(), 8, 8)), "{entries:?}");
        assert!(entries.iter().any(|(name, start, end)| name == "Store" && (*start, *end) == (5, 9)), "{entries:?}");
    }

    /// A file with no parser still answers: nothing declared, and how long a
    /// plain read would be.
    #[test]
    fn a_file_without_a_parser_has_an_empty_outline_and_a_size() {
        let (scope, _) = fixture("read-outline-plain", &format!("one\ntwo\nthree\n{}", padding()));
        assert_eq!(outline_of(&scope, "file.txt", &mut ReadFiles::default()), (vec![], 3 + OUTLINE_MIN_LINES as u32));
    }

    /// Seeing names and line numbers is not seeing the text a write would
    /// replace.
    #[test]
    fn an_outline_does_not_count_as_a_read() {
        let body = format!("fn a() {{}}\n{}", padding());
        let (scope, _) = fixture("read-outline-no-unlock", &body);
        let mut reads = ReadFiles::default();
        outline_of(&scope, "file.txt", &mut reads);
        assert!(reads.check("file.txt", &body, true).is_err());
    }

    /// Enough blank lines that an outline is an outline, not a read.
    fn padding() -> String {
        "\n".repeat(OUTLINE_MIN_LINES)
    }

    #[test]
    fn integrated_outlines_a_byte_heavy_source_but_honors_an_explicit_range() {
        use crate::domain::chat::conversation_mode::{BENCH_TOOLS, ToolProfile};
        let (scope, root) = fixture("read-dense", "short");
        let body = format!("fn target() {{}}\n{}", "// detailed source line with a long explanation for the reader\n".repeat(240));
        std::fs::write(root.join("dense.rs"), &body).unwrap();
        assert!(compact_outline("dense.rs", &body, MAX_READ_BYTES).is_none());
        BENCH_TOOLS.set(ToolProfile::Integrated);
        let map = read(&scope, &args("dense.rs", None, None)).unwrap();
        let part = read(&scope, &args("dense.rs", Some(1), Some(1))).unwrap();
        let full = read(&scope, &ReadFileArgs { outline: Some(false), ..args("dense.rs", None, None) }).unwrap();
        BENCH_TOOLS.set(ToolProfile::Default);
        assert!(matches!(map, ToolResult::FileOutline { .. }));
        assert!(matches!(part, ToolResult::File { content, .. } if content == "fn target() {}\n"));
        assert!(matches!(full, ToolResult::File { content, .. } if content == body));
    }

    #[test]
    fn a_large_source_defaults_to_a_map_but_ranges_and_explicit_text_still_work() {
        let (scope, root) = fixture("read-auto", "short\n");
        let body = format!("fn target() {{}}\n{}", "// implementation\n".repeat(AUTO_OUTLINE_LINES));
        std::fs::write(root.join("lib.rs"), &body).unwrap();
        let mut reads = ReadFiles::default();
        let plain = args("lib.rs", None, None);
        let map = read_file(&scope, &plain, &mut reads).unwrap();
        assert!(matches!(map, ToolResult::FileOutline { .. }));
        let shown = crate::services::agents::ai_tools::model_text::for_model(&map);
        assert!(shown.contains("1-1  target") && shown.contains("outline=false"));
        assert!(!shown.contains("implementation"));
        assert!(reads.check("lib.rs", &body, true).is_err());

        let range = args("lib.rs", Some(1), Some(1));
        let part = read_file(&scope, &range, &mut reads).unwrap();
        assert!(matches!(part, ToolResult::File { content, .. } if content == "fn target() {}\n"));
        assert!(reads.check("lib.rs", &body, true).is_err());
        let full = ReadFileArgs { outline: Some(false), ..plain };
        let text = read_file(&scope, &full, &mut reads).unwrap();
        assert!(matches!(text, ToolResult::File { content, .. } if content == body));
        assert_eq!(reads.check("lib.rs", &body, true), Ok(()));
    }

    #[test]
    fn a_batch_can_mix_outlines_text_and_errors_without_unlocking_a_write() {
        let (scope, root) = fixture("read-auto-many", "short\n");
        let body = format!("export function target() {{}}\n{}", "// details\n".repeat(AUTO_OUTLINE_LINES));
        std::fs::write(root.join("big.ts"), &body).unwrap();
        let mut reads = ReadFiles::default();
        let request = many("", &["big.ts", "missing.rs", "file.txt"]);
        let result = read_file(&scope, &request, &mut reads).unwrap();
        let shown = crate::services::agents::ai_tools::model_text::for_model(&result);
        assert!(shown.contains("target") && !shown.contains("details"));
        assert!(shown.contains("missing.rs") && shown.contains("short\n"));
        assert!(reads.check("big.ts", &body, true).is_err());
        assert_eq!(reads.check("file.txt", "short\n", true), Ok(()));
        let full = ReadFileArgs { outline: Some(false), ..request };
        let files = unwrap_files(read_file(&scope, &full, &mut reads).unwrap());
        assert_eq!(files[0].content, body);
        assert_eq!(reads.check("big.ts", &body, true), Ok(()));
    }

    #[test]
    fn only_a_compact_outline_that_fits_the_remaining_budget_is_used() {
        let body = format!("fn f() {{}}\n{}", "// details\n".repeat(AUTO_OUTLINE_LINES));
        let (_, bytes) = compact_outline("big.rs", &body, MAX_READ_BYTES).unwrap();
        assert!(compact_outline("big.rs", &body, bytes - 1).is_none());
        assert!(compact_outline("big.rs", &body, bytes).is_some());
        assert!(compact_outline("big.txt", &body, MAX_READ_BYTES).is_none());
        assert!(compact_outline("big.rs", &"// details\n".repeat(501), MAX_READ_BYTES).is_none());
        assert!(compact_outline("big.rs", &"fn f() {}\n".repeat(501), MAX_READ_BYTES).is_none());
        let dense = format!("{}{}", "fn f() {}\n".repeat(200), "\n".repeat(301));
        assert!(compact_outline("big.rs", &dense, MAX_READ_BYTES).is_none());
        assert!(compact_outline("big.rs", &body.lines().take(500).collect::<Vec<_>>().join("\n"), MAX_READ_BYTES).is_none());
    }

    /// An outline of a short file is a wasted round, and an empty one for a
    /// language with no parser: the file comes back whole, range and all
    /// ignored, and counts as read.
    #[test]
    fn an_outline_of_a_small_file_is_the_file() {
        let (scope, _) = fixture("read-outline-small", "one\ntwo\nthree\n");
        let mut reads = ReadFiles::default();
        let args = ReadFileArgs { path: "file.txt".into(), paths: None, start_line: Some(2), end_line: Some(2), outline: Some(true) };

        let result = read_file(&scope, &args, &mut reads).unwrap();

        let ToolResult::File { content, .. } = result else { panic!("expected the file, got {result:?}") };
        assert_eq!(content, "one\ntwo\nthree\n");
        assert_eq!(reads.check("file.txt", "one\ntwo\nthree\n", true), Ok(()));
    }

    fn many(path: &str, paths: &[&str]) -> ReadFileArgs {
        ReadFileArgs {
            path: path.to_string(),
            paths: Some(paths.iter().map(|p| p.to_string()).collect()),
            ..ReadFileArgs::default()
        }
    }

    fn unwrap_files(result: ToolResult) -> Vec<crate::domain::chat::tools::ReadOne> {
        match result {
            ToolResult::Files { files } => files,
            other => panic!("expected files, got {other:?}"),
        }
    }

    /// `path` first, then `paths` in their order, a repeat read once; each a
    /// whole read, so each unlocks a write as a one-file read would.
    #[test]
    fn paths_reads_each_file_whole_in_order() {
        let (scope, root) = fixture("read-many", "one\n");
        std::fs::write(root.join("b.txt"), "b1\nb2\n").unwrap();
        std::fs::write(root.join("c.txt"), "c1").unwrap();
        let mut reads = ReadFiles::default();
        let files = unwrap_files(read_file(&scope, &many("c.txt", &["file.txt", "b.txt", "c.txt"]), &mut reads).unwrap());
        let got: Vec<_> = files.iter().map(|f| (f.path.as_str(), f.content.as_str(), f.end_line, f.total_lines, f.truncated)).collect();
        assert_eq!(got, vec![("c.txt", "c1", 1, 1, false), ("file.txt", "one\n", 1, 1, false), ("b.txt", "b1\nb2\n", 2, 2, false)]);
        assert_eq!(reads.check("b.txt", "b1\nb2\n", true), Ok(()));
        assert_eq!(reads.check("c.txt", "c1", true), Ok(()));
    }

    /// One missing file is its own entry's error; the rest are still read.
    #[test]
    fn a_file_that_cannot_be_read_does_not_fail_the_others() {
        let (scope, root) = fixture("read-many-missing", "one\n");
        std::fs::create_dir(root.join("dir")).unwrap();
        let files = unwrap_files(read(&scope, &many("", &["nope.txt", "dir", "file.txt", "../out.txt"])).unwrap());
        assert!(files[0].error.as_deref().is_some_and(|e| e.contains("nope.txt")), "{:?}", files[0]);
        assert!(files[1].error.as_deref().is_some_and(|e| e.contains("not a file")), "{:?}", files[1]);
        assert_eq!((files[2].content.as_str(), files[2].error.as_deref()), ("one\n", None));
        assert!(files[3].error.is_some(), "outside the folder: {:?}", files[3]);
    }

    /// The files share one read limit: the one that crosses it is cut and is a
    /// partial read; the one after it is not read at all, and not recorded.
    #[test]
    fn paths_share_one_read_limit() {
        let line = format!("{}\n", "x".repeat(99));
        let big = line.repeat(MAX_READ_BYTES / 100 - 10);
        let (scope, root) = fixture("read-many-limit", &big);
        std::fs::write(root.join("b.txt"), line.repeat(20)).unwrap();
        std::fs::write(root.join("c.txt"), "c\n").unwrap();
        let mut reads = ReadFiles::default();
        let files = unwrap_files(read_file(&scope, &many("", &["file.txt", "b.txt", "c.txt"]), &mut reads).unwrap());
        assert!(!files[0].truncated);
        assert_eq!((files[1].end_line, files[1].total_lines, files[1].truncated), (10, 20, true));
        assert_eq!((files[2].content.as_str(), files[2].end_line, files[2].total_lines, files[2].truncated), ("", 0, 1, true));
        let sent: usize = files.iter().map(|f| f.content.len()).sum();
        assert!(sent <= MAX_READ_BYTES, "{sent}");
        assert_eq!(reads.check("file.txt", &big, true), Ok(()));
        assert!(reads.check("b.txt", &line.repeat(20), true).is_err(), "a cut read is a partial one");
        assert!(reads.check("c.txt", "c\n", true).is_err(), "an unsent file was not read");
    }

    /// A large log in a list stops at its head, as it does read alone.
    #[test]
    fn a_large_log_in_paths_stops_at_its_head() {
        let (scope, root) = fixture("read-many-log", "one\n");
        std::fs::write(root.join("app.log"), "line of a log\n".repeat(5_000)).unwrap();
        let files = unwrap_files(read(&scope, &many("", &["app.log"])).unwrap());
        assert_eq!((files[0].end_line, files[0].truncated), (DATA_HEAD_LINES, true));
    }

    /// A range or an outline on one file in `paths` is that file read with
    /// `path`, as a model sends it: `paths: ["application.yml"]`, lines 195–280.
    #[test]
    fn one_file_in_paths_takes_a_range_as_path_does() {
        let (scope, _) = fixture("read-many-one", "one\ntwo\nthree\n");
        for args in [
            ReadFileArgs { start_line: Some(2), end_line: Some(3), ..many("", &["file.txt"]) },
            ReadFileArgs { start_line: Some(2), end_line: Some(3), ..many("file.txt", &["file.txt"]) },
        ] {
            assert!(matches!(read(&scope, &args), Ok(ToolResult::File { ref content, .. }) if content == "two\nthree\n"), "{args:?}");
        }
        let outline = ReadFileArgs { outline: Some(true), ..many("", &["file.txt"]) };
        assert!(matches!(read(&scope, &outline), Ok(ToolResult::File { .. })), "a small file's outline is the file");
    }

    #[test]
    fn paths_refuses_what_only_fits_one_file() {
        let (scope, root) = fixture("read-many-refused", "one\n");
        std::fs::write(root.join("b.txt"), "b\n").unwrap();
        let ranged = ReadFileArgs { start_line: Some(1), ..many("", &["file.txt", "b.txt"]) };
        let outline = ReadFileArgs { outline: Some(true), ..many("file.txt", &["b.txt"]) };
        let names: Vec<String> = (0..=MAX_READ_PATHS).map(|n| format!("f{n}.txt")).collect();
        let too_many = many("", &names.iter().map(String::as_str).collect::<Vec<_>>());
        for refused in [ranged, outline, too_many, ReadFileArgs::default()] {
            assert!(
                matches!(read(&scope, &refused), Err(ToolError::InvalidArguments { .. })),
                "{refused:?}"
            );
        }
        let at_limit = many("", &names[..MAX_READ_PATHS].iter().map(String::as_str).collect::<Vec<_>>());
        assert!(read(&scope, &at_limit).is_ok(), "the limit itself is allowed");
    }

    /// As the model sends it: one string for a list of one, no `path`.
    #[test]
    fn paths_parses_without_path() {
        let call = crate::domain::llm::llm::LlmToolCall {
            id: "c".into(),
            name: "readFile".into(),
            arguments: r#"{"paths":"a.rs"}"#.into(),
        };
        let parsed = crate::services::agents::ai_tools::parse::parse_tool_call(&call).unwrap();
        assert_eq!(parsed, ToolCall::ReadFile(many("", &["a.rs"])));
    }
}

//! What the model read, for a turn that did not do the reading.
//!
//! The registry `ReadFiles` lives one turn: it is built as the turn starts and
//! travels through an approval pause, but the turn after it starts empty
//! ([`crate::services::chat::llm_chat::stream`]). A file read two minutes before the
//! turn began was refused on it — "read a.txt before writing to it" — with
//! the text of that read still sitting in the history the model sends back,
//! and the model left guessing at compaction.
//!
//! So a turn starts from the whole reads the history still carries. The
//! history is what settles it: a result cleared to a stub, folded into a
//! summary or dropped by a rewind is not there, and the read it was is not in
//! the registry either. A file changed on disk since it was read trips the
//! same hash as within a turn — the refusal is then "changed on disk", which
//! is what happened.

use crate::domain::llm::llm::LlmMessage;
use crate::domain::chat::tools::{whole_reads, ReadFiles, ToolScope};

use super::resolve::{relative_to_root, resolve_existing};

/// The registry a turn starts with: every file the conversation shows read
/// whole and still holds, under the spelling the tools report. A path that
/// does not resolve now vouches for nothing — a file gone has nothing to
/// protect, and a new file at that path needs no read.
pub fn reads_from_history(scope: &ToolScope, history: &[LlmMessage]) -> ReadFiles {
    let mut reads = ReadFiles::default();
    for read in whole_reads(history) {
        let Ok(path) = resolve_existing(scope, &read.path) else { continue };
        let Ok(relative) = relative_to_root(scope, &path) else { continue };
        reads.record(&relative, &read.content, true);
    }
    reads
}

#[cfg(test)]
mod tests {
    use super::*;

    use crate::domain::llm::llm::LlmRole;
    use crate::domain::chat::tools::{ReadFileArgs, WriteBlocked};
    use crate::services::agents::ai_tools::model_text::for_model;
    use crate::services::agents::ai_tools::tools::read_file::read_file;
    use crate::testing::temp_dir;

    fn fixture(label: &str) -> (ToolScope, std::path::PathBuf) {
        let dir = temp_dir(label);
        let scope = ToolScope::new(&dir).expect("root resolves");
        let root = scope.root().to_path_buf();
        (scope, root)
    }

    /// A conversation that read one file: the call, and the result as the
    /// model was shown it.
    fn read_in_history(scope: &ToolScope, path: &str) -> Vec<LlmMessage> {
        let args = ReadFileArgs { path: path.to_string(), paths: None, start_line: None, end_line: None, outline: None };
        let shown = for_model(&read_file(scope, &args, &mut ReadFiles::default()).expect("read succeeds"));
        vec![
            LlmMessage::user("go"),
            LlmMessage {
                role: LlmRole::Assistant,
                content: None,
                tool_call_id: None,
                tool_calls: vec![crate::domain::llm::llm::LlmToolCall {
                    id: "r1".to_string(),
                    name: "readFile".to_string(),
                    arguments: format!(r#"{{"path":"{path}"}}"#),
                }],
                native_content: None,
                images: Vec::new(),
            },
            LlmMessage::tool_result("r1", shown),
        ]
    }

    #[test]
    fn a_read_in_an_earlier_turn_counts_in_this_one() {
        let (scope, root) = fixture("seed-read");
        std::fs::write(root.join("a.txt"), "one\ntwo\n").expect("writable");
        let history = read_in_history(&scope, "a.txt");

        let reads = reads_from_history(&scope, &history);

        assert_eq!(reads.check("a.txt", "one\ntwo\n", true), Ok(()));
    }

    /// The hash is of the file that was read, so a change since then is
    /// still caught — and named for what it is.
    #[test]
    fn a_change_since_the_read_is_still_refused() {
        let (scope, root) = fixture("seed-stale");
        std::fs::write(root.join("a.txt"), "one\ntwo\n").expect("writable");
        let history = read_in_history(&scope, "a.txt");

        let reads = reads_from_history(&scope, &history);

        assert_eq!(reads.check("a.txt", "one\nTWO\n", true), Err(WriteBlocked::ChangedSinceRead));
    }

    /// A read the history no longer holds — cleared to a stub, folded, or
    /// rewound away — vouches for nothing.
    #[test]
    fn a_cleared_result_vouches_for_nothing() {
        let (scope, root) = fixture("seed-cleared");
        std::fs::write(root.join("a.txt"), "one\ntwo\n").expect("writable");
        let mut history = read_in_history(&scope, "a.txt");
        let stub = "[Result cleared to save context: readFile {\"path\":\"a.txt\"} returned about 900 tokens here, several rounds ago.]";
        *history.last_mut().expect("a result") = LlmMessage::tool_result("r1", stub);

        let reads = reads_from_history(&scope, &history);

        assert_eq!(reads.check("a.txt", "one\ntwo\n", true), Err(WriteBlocked::NeverRead));
    }

    /// A slice of the file says nothing about the rest of it.
    #[test]
    fn a_partial_read_is_not_a_whole_one() {
        let (scope, root) = fixture("seed-partial");
        let body: String = (1..=100).map(|i| format!("line {i}\n")).collect();
        std::fs::write(root.join("a.txt"), &body).expect("writable");
        let args = ReadFileArgs {
            path: "a.txt".to_string(),
            paths: None,
            start_line: Some(1),
            end_line: Some(10),
            outline: None,
        };
        let shown = for_model(&read_file(&scope, &args, &mut ReadFiles::default()).expect("reads"));
        let history = vec![
            LlmMessage {
                role: LlmRole::Assistant,
                content: None,
                tool_call_id: None,
                tool_calls: vec![crate::domain::llm::llm::LlmToolCall {
                    id: "r1".to_string(),
                    name: "readFile".to_string(),
                    arguments: r#"{"path":"a.txt","startLine":1,"endLine":10}"#.to_string(),
                }],
                native_content: None,
                images: Vec::new(),
            },
            LlmMessage::tool_result("r1", shown),
        ];

        let reads = reads_from_history(&scope, &history);

        assert_eq!(reads.check("a.txt", &body, true), Err(WriteBlocked::NeverRead));
    }

    /// The model names a file the way it likes; the registry keys the
    /// canonical root-relative spelling, as `readFile` itself records it.
    #[test]
    fn a_path_is_keyed_as_the_tools_report_it() {
        let (scope, root) = fixture("seed-spelling");
        std::fs::create_dir_all(root.join("src")).expect("writable");
        std::fs::write(root.join("src/a.txt"), "one\n").expect("writable");
        let history = read_in_history(&scope, "./src/a.txt");

        let reads = reads_from_history(&scope, &history);

        assert_eq!(reads.check("src/a.txt", "one\n", true), Ok(()));
    }

    /// An empty file read whole is read whole: it can be replaced or deleted.
    #[test]
    fn an_empty_file_read_counts_too() {
        let (scope, root) = fixture("seed-empty");
        std::fs::write(root.join("a.txt"), "").expect("writable");
        let history = read_in_history(&scope, "a.txt");

        let reads = reads_from_history(&scope, &history);

        assert_eq!(reads.check("a.txt", "", true), Ok(()));
    }
}

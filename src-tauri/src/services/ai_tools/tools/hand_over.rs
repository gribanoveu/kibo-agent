//! `hand_over` — mark a document the user should read (`docs/67-document-handover.md`).
//!
//! A separate act from `writeFile`/`editFile`: the file may have been written
//! earlier, found ready (an ADR, someone else's report), or marked again after
//! a change worth re-reading. The card is a result, not a step — the call's
//! `path`, `title` and `note` are what the transcript shows.

use crate::domain::llm::LlmToolDefinition;
use crate::domain::tools::{HandOverArgs, ToolError, ToolResult, ToolScope};
use crate::services::ai_tools::resolve::{relative_to_root, resolve_existing};

/// A card's name, not a sentence — same ceiling as `present`.
const MAX_TITLE_CHARS: usize = 80;
/// Why the user should read it — shown on the card and in the Overview row.
const MAX_NOTE_CHARS: usize =200;

pub fn hand_over(scope: &ToolScope, args: &HandOverArgs) -> Result<ToolResult, ToolError> {
    let invalid = |reason: String| ToolError::InvalidArguments { tool: "handOver".into(), reason };
    let file = resolve_existing(scope, &args.path)?;
    if !file.is_file() {
        return Err(invalid(format!("{} is not a file — hand over a document, not a folder", args.path)));
    }
    let title = args.title.trim();
    if title.is_empty() {
        return Err(invalid("title is empty — name the document in a few words".into()));
    }
    if title.chars().count() > MAX_TITLE_CHARS {
        return Err(invalid(format!("the title is over {MAX_TITLE_CHARS} characters — a few words name the document")));
    }
    let note = args.note.as_deref().map(|n| n.trim().to_string());
    if let Some(n) = &note {
        if n.chars().count() > MAX_NOTE_CHARS {
            return Err(invalid(format!("the note is over {MAX_NOTE_CHARS} characters — why the user should read it, in a sentence")));
        }
    }
    let path = relative_to_root(scope, &file)?;
    Ok(ToolResult::HandedOver { path, title: title.to_string(), note })
}

pub(super) fn definition() -> LlmToolDefinition {
    LlmToolDefinition {
        name: "handOver".to_string(),
        description: "Mark a document the user should read: a plan in `docs/`, a decision record, a report. \
It appears as a card in the transcript and a row in the chat's Overview. \
Call it after you write the document, and again after a change worth re-reading. \
The document is Markdown, text or AsciiDoc — the viewer says what it cannot show."
            .to_string(),
        parameters: serde_json::json!({
            "type": "object",
            "properties": {
                "path": {
                    "type": "string",
                    "description": "The document, relative to the chat's folder, e.g. docs/67-document-handover.md."
                },
                "title": {
                    "type": "string",
                    "description": "What the document is, in a few words, for its card: \"The handover plan\"."
                },
                "note": {
                    "type": "string",
                    "description": "Why the user should read it, in one short sentence. Optional."
                }
            },
            "required": ["path", "title"]
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    const ID: &str = "3c5e7a9b-1d2f-4a6c-8e0b-2d4f6a8c0a";

    fn chat(label: &str) -> (ToolScope, std::path::PathBuf) {
        let files = crate::testing::temp_dir(label).join("prototypes").join(ID).join("files");
        fs::create_dir_all(&files).unwrap();
        fs::write(files.join("plan.md"), "# plan").unwrap();
        (ToolScope::new(&files).unwrap(), files)
    }

    fn args(path: &str, title: &str, note: Option<&str>) -> HandOverArgs {
        HandOverArgs { path: path.into(), title: title.into(), note: note.map(String::from) }
    }

    #[test]
    fn a_document_is_handed_over_with_a_title_and_an_optional_note() {
        let (scope, _files) = chat("hand-over-ok");
        let handed = hand_over(&scope, &args("plan.md", "The plan", Some("why it changed"))).unwrap();
        assert_eq!(handed, ToolResult::HandedOver { path: "plan.md".into(), title: "The plan".into(), note: Some("why it changed".into()) });
    }

    #[test]
    fn a_title_is_trimmed_and_a_note_is_optional() {
        let (scope, _files) = chat("hand-over-trim");
        let handed = hand_over(&scope, &args("plan.md", "  The plan  ", None)).unwrap();
        assert_eq!(handed, ToolResult::HandedOver { path: "plan.md".into(), title: "The plan".into(), note: None });
    }

    #[test]
    fn what_is_not_a_file_in_the_folder_is_refused() {
        let (scope, files) = chat("hand-over-refused");
        fs::create_dir_all(files.join("docs")).unwrap();
        for (call, said) in [
            (args("missing.md", "Gone", None), "not found"),
            (args("docs", "A folder", None), "not a file"),
            (args("../outside.md", "Out", None), "escapes tool root"),
            (args("plan.md", "  ", None), "title is empty"),
            (args("plan.md", &"x".repeat(MAX_TITLE_CHARS + 1), None), "over 80 characters"),
            (args("plan.md", "Plan", Some(&"y".repeat(MAX_NOTE_CHARS + 1))), "over 200 characters"),
        ] {
            let refused = hand_over(&scope, &call).unwrap_err().to_string();
            assert!(refused.to_lowercase().contains(&said.to_lowercase()), "{call:?}: {refused}");
        }
    }
}
//! A failure the window itself reports: an uncaught error, a promise nobody
//! caught, a render that threw.
//!
//! The window runs in a release build's webview — no inspector, no console
//! anybody can open — and one exception in React's tree unmounts all of it,
//! leaving a transparent window with nothing but its traffic lights. Nothing
//! else records that failure, so the window sends it here, and
//! `infra::frontend_log` keeps it in `~/.kibo/logs/frontend.log`.
//!
//! Nothing the window sends is trusted with size: a message or a stack that
//! arrives absurdly long is cut before it reaches the file.

use serde::{Deserialize, Serialize};
use thiserror::Error;

use super::settings::AppDirError;

/// Which of the three it was: the browser's `error` event, a rejection nobody
/// handled, or the render that threw.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FrontendErrorKind {
    Error,
    Rejection,
    Render,
}

/// How much of a message, and of a stack, is kept. A stack is a few kilobytes
/// at most; a message holding a serialized state is not, and a log the user is
/// asked to send has to stay readable.
pub const MAX_MESSAGE: usize = 2000;
pub const MAX_STACK: usize = 8000;

/// One failure as the window saw it, on its way to the log.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrontendError {
    pub kind: FrontendErrorKind,
    pub message: String,
    /// The JS stack, and for a render the React component stack under it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stack: Option<String>,
    /// The script the browser named — a bundled chunk's file name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub column: Option<u32>,
}

impl FrontendError {
    /// The same failure with its message and stack cut to [`MAX_MESSAGE`] and
    /// [`MAX_STACK`]. The head is what is kept: a stack's first frames are the
    /// ones nearest the throw, and a message reads from its start.
    pub fn capped(self) -> Self {
        Self {
            message: capped(self.message, MAX_MESSAGE),
            stack: self.stack.map(|stack| capped(stack, MAX_STACK)),
            ..self
        }
    }
}

/// Cut to `limit` characters — characters, not bytes: a message in Russian or
/// one with an emoji in it is not cut inside a symbol.
fn capped(text: String, limit: usize) -> String {
    if text.chars().count() <= limit {
        return text;
    }
    let mut cut: String = text.chars().take(limit).collect();
    cut.push('…');
    cut
}

/// Why the line is not in the file. Never the user's: the window does not wait
/// on this and has nothing to offer when it fails.
#[derive(Debug, Error)]
pub enum FrontendLogError {
    #[error(transparent)]
    AppDir(#[from] AppDirError),
    #[error("could not write {path}: {reason}")]
    Write { path: String, reason: String },
}

#[cfg(test)]
mod tests {
    use super::*;

    fn error(message: &str, stack: Option<&str>) -> FrontendError {
        FrontendError {
            kind: FrontendErrorKind::Error,
            message: message.to_string(),
            stack: stack.map(str::to_string),
            source: Some("index-abc.js".to_string()),
            line: Some(12),
            column: Some(34),
        }
    }

    #[test]
    fn a_short_message_and_stack_are_kept_as_they_are() {
        let before = error("boom", Some("at f (index.js:1:2)"));
        assert_eq!(before.clone().capped(), before);
    }

    #[test]
    fn a_long_message_is_cut_to_the_limit_and_marked() {
        let kept = error(&"a".repeat(MAX_MESSAGE + 50), None).capped();
        assert_eq!(kept.message.chars().count(), MAX_MESSAGE + 1);
        assert!(kept.message.ends_with('…'), "{}", kept.message);
    }

    /// A message of exactly the limit is kept whole: the cap cuts what is over
    /// it, not what touches it.
    #[test]
    fn a_message_of_the_limit_itself_is_kept_whole() {
        let exact = "a".repeat(MAX_MESSAGE);
        let kept = error(&exact, None).capped();
        assert_eq!(kept.message, exact);
    }

    #[test]
    fn a_long_stack_is_cut_to_its_own_limit() {
        let stack = "at f (index.js:1:2)\n".repeat(MAX_STACK);
        let kept = error("boom", Some(&stack)).capped();
        assert_eq!(kept.stack.unwrap().chars().count(), MAX_STACK + 1);
        assert_eq!(kept.message, "boom", "the message has its own room");
    }

    /// Cut by characters: a Cyrillic message would be cut inside a letter by a
    /// byte slice, and an emoji would panic it.
    #[test]
    fn cutting_does_not_split_a_character() {
        let kept = error(&"ё".repeat(MAX_MESSAGE + 5), None).capped();
        assert_eq!(kept.message.chars().count(), MAX_MESSAGE + 1);
        assert_eq!(kept.message.chars().rev().nth(1), Some('ё'));
    }

    /// What the window sends is camelCase, and only what it said: an entry
    /// without a stack must not put `stack: null` in the log.
    #[test]
    fn the_wire_shape_is_camel_case_and_omits_what_was_not_sent() {
        let bare = FrontendError {
            kind: FrontendErrorKind::Rejection,
            message: "boom".to_string(),
            stack: None,
            source: None,
            line: None,
            column: None,
        };
        let json = serde_json::to_value(&bare).unwrap();
        assert_eq!(json["kind"], "rejection");
        assert!(json.get("stack").is_none(), "{json}");
        assert!(json.get("source").is_none(), "{json}");
        assert!(json.get("line").is_none(), "{json}");
        assert!(json.get("column").is_none(), "{json}");

        let sent = serde_json::json!({ "kind": "render", "message": "boom" });
        let read = serde_json::from_value::<FrontendError>(sent).unwrap();
        assert_eq!(read, FrontendError { kind: FrontendErrorKind::Render, ..bare });
        let sent = serde_json::json!({ "kind": "error", "message": "boom", "source": "a.js", "line": 3, "column": 4, "stack": "at f" });
        let read = serde_json::from_value::<FrontendError>(sent).unwrap();
        assert_eq!((read.source.as_deref(), read.line, read.column, read.stack.as_deref()), (Some("a.js"), Some(3), Some(4), Some("at f")));
    }
}

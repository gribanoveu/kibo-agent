//! A failure of the backend itself: a panic, or a command whose own plumbing
//! failed instead of the user's work (`UiError::internal`).
//!
//! Both are lost without this. A release build prints a panic to a stderr
//! nobody keeps, and the window says an internal failure once in its own
//! words — then it is gone. `infra::backend_log` keeps them in
//! `<app dir>/logs/backend.log`.

use std::any::Any;
use std::fmt;

use serde::Serialize;
use thiserror::Error;

use super::log_text::capped;
use super::settings::AppDirError;

/// How much of a message is kept. A panic's own message is short; a `format!`
/// of a failed call can carry a whole body, and the log is read, not kept.
pub const MAX_MESSAGE: usize = 4000;

/// Where a panic happened and where an `internal` failure came from are short
/// by nature — this only keeps a hand-built one from filling the file.
pub const MAX_PLACE: usize = 400;

/// What kind of failure it was.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum BackendFailureKind {
    /// A panic — with its place and thread.
    Panic,
    /// A command that failed in its own plumbing, not in the user's work.
    Internal,
}

/// One failure, on its way to the log.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackendFailure {
    pub kind: BackendFailureKind,
    pub message: String,
    /// `file:line:column` of a panic; nothing for an internal failure.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub location: Option<String>,
    /// The thread a panic happened on.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thread: Option<String>,
}

impl BackendFailure {
    /// A command's plumbing failing: the message the window was given, word
    /// for word.
    pub fn internal(message: impl fmt::Display) -> Self {
        Self { kind: BackendFailureKind::Internal, message: message.to_string(), location: None, thread: None }
    }

    /// A panic: what it carried, where it happened, on which thread.
    pub fn panic(payload: &(dyn Any + Send), location: Option<String>, thread: Option<String>) -> Self {
        Self { kind: BackendFailureKind::Panic, message: panic_text(payload), location, thread }
    }

    /// The same failure with what it carries cut to the limits: a message is
    /// read from its start — the head of a panic's own words is the point.
    pub fn capped(self) -> Self {
        Self {
            message: capped(self.message, MAX_MESSAGE),
            location: self.location.map(|place| capped(place, MAX_PLACE)),
            thread: self.thread.map(|name| capped(name, MAX_PLACE)),
            ..self
        }
    }
}

/// What a panic carried. `panic!("…")` gives a `&str` or a `String`; any other
/// payload is said by nothing, so say that instead of leaving it empty.
pub fn panic_text(payload: &(dyn Any + Send)) -> String {
    if let Some(text) = payload.downcast_ref::<&str>() {
        return (*text).to_string();
    }
    if let Some(text) = payload.downcast_ref::<String>() {
        return text.clone();
    }
    "a panic whose payload is not text".to_string()
}

/// Why the line is not in the file. Nobody waits on it: a panic is already on
/// its way out, and an internal failure is being reported to the window.
#[derive(Debug, Error)]
pub enum BackendLogError {
    #[error(transparent)]
    AppDir(#[from] AppDirError),
    #[error("could not write {path}: {reason}")]
    Write { path: String, reason: String },
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_internal_failure_is_its_message_alone() {
        let failure = BackendFailure::internal(format!("the command's thread failed: {}", "boom"));
        assert_eq!(failure.kind, BackendFailureKind::Internal);
        assert_eq!(failure.message, "the command's thread failed: boom");
        assert_eq!((failure.location, failure.thread), (None, None));
    }

    #[test]
    fn a_panic_carries_what_was_thrown_where_and_on_which_thread() {
        let text: &str = "boom";
        let from_str = BackendFailure::panic(&text, Some("src/lib.rs:10:5".into()), Some("main".into()));
        assert_eq!(from_str.kind, BackendFailureKind::Panic);
        assert_eq!(from_str.message, "boom");
        let owned = String::from("owned boom");
        assert_eq!(BackendFailure::panic(&owned, None, None).message, "owned boom");
        assert_eq!(BackendFailure::panic(&42, None, None).message, "a panic whose payload is not text");
    }

    #[test]
    fn a_long_message_and_place_are_cut_to_their_limits() {
        let kept = BackendFailure { location: Some("p".repeat(MAX_PLACE + 9)), thread: Some("t".repeat(MAX_PLACE + 9)), ..BackendFailure::internal("y".repeat(MAX_MESSAGE + 9)) }.capped();
        assert_eq!(kept.message.chars().count(), MAX_MESSAGE + 1);
        assert_eq!(kept.location.unwrap().chars().count(), MAX_PLACE + 1);
        assert_eq!(kept.thread.unwrap().chars().count(), MAX_PLACE + 1);
    }

    /// The shape a line of the log has: `kind` says which, and what the failure
    /// does not have is left out rather than written as null.
    #[test]
    fn the_wire_shape_is_camel_case_and_omits_what_an_internal_failure_has_not() {
        let internal = serde_json::to_value(BackendFailure::internal("boom")).unwrap();
        assert_eq!(internal["kind"], "internal");
        assert!(internal.get("location").is_none(), "{internal}");
        assert!(internal.get("thread").is_none(), "{internal}");

        let text: &str = "boom";
        let panic = serde_json::to_value(BackendFailure::panic(&text, Some("src/a.rs:1:2".into()), Some("main".into()))).unwrap();
        assert_eq!(panic["kind"], "panic");
        assert_eq!(panic["location"], "src/a.rs:1:2");
        assert_eq!(panic["thread"], "main");
    }
}

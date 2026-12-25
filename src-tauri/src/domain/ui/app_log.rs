//! One row for every failure of the whole app — the window's own and the
//! backend's — kept in `<app dir>/logs.db` (`infra::stores::log_store`).
//!
//! Two things the files it replaces could not do. The row is a record, not a
//! line in a text file: SQLite serialises the writers itself, so a panic on
//! one thread and an internal failure on another cannot glue two entries
//! together. And it is shaped for what comes next — `ts_ms` says when, and
//! `sent_at` stays NULL until something uploads the row, so an API export has
//! a table to read without a migration.

use crate::domain::ui::backend_log::{BackendFailure, BackendFailureKind};
use crate::domain::ui::frontend_log::{FrontendError, FrontendErrorKind};

/// Which half of the app failed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LogOrigin {
    Frontend,
    Backend,
}

impl LogOrigin {
    /// What the table's `origin` column holds.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Frontend => "frontend",
            Self::Backend => "backend",
        }
    }
}

/// What kind of failure it was: the window's uncaught error, a rejection
/// nobody handled, a render that threw, a panic, or a command whose own
/// plumbing failed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LogKind {
    Error,
    Rejection,
    Render,
    Panic,
    Internal,
}

impl LogKind {
    /// What the table's `kind` column holds.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Error => "error",
            Self::Rejection => "rejection",
            Self::Render => "render",
            Self::Panic => "panic",
            Self::Internal => "internal",
        }
    }

    /// The half of the app the kind belongs to.
    pub fn origin(self) -> LogOrigin {
        match self {
            Self::Error | Self::Rejection | Self::Render => LogOrigin::Frontend,
            Self::Panic | Self::Internal => LogOrigin::Backend,
        }
    }
}

/// One failure as it goes into the table. `ts_ms` is the store's — when the
/// row lands — and `sent_at` is nothing yet: NULL is "not uploaded".
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LogRow {
    pub origin: LogOrigin,
    pub kind: LogKind,
    pub message: String,
    /// The JS stack, and for a render the React component stack under it.
    pub stack: Option<String>,
    /// `file:line:column` — the script the browser named, or where a panic was.
    pub location: Option<String>,
    /// The thread a panic happened on.
    pub thread: Option<String>,
}

impl LogRow {
    /// The window's failure. Cut to its limits first (`FrontendError::capped`),
    /// so the row never carries more than the log may keep.
    pub fn from_window(error: &FrontendError) -> Self {
        let error = error.clone().capped();
        let kind = match error.kind {
            FrontendErrorKind::Error => LogKind::Error,
            FrontendErrorKind::Rejection => LogKind::Rejection,
            FrontendErrorKind::Render => LogKind::Render,
        };
        Self {
            origin: kind.origin(),
            kind,
            location: window_location(&error),
            message: error.message,
            stack: error.stack,
            thread: None,
        }
    }

    /// The backend's failure, cut to its limits the same way.
    pub fn from_backend(failure: &BackendFailure) -> Self {
        let failure = failure.clone().capped();
        let kind = match failure.kind {
            BackendFailureKind::Panic => LogKind::Panic,
            BackendFailureKind::Internal => LogKind::Internal,
        };
        Self { origin: kind.origin(), kind, message: failure.message, stack: None, location: failure.location, thread: failure.thread }
    }
}

/// Where the browser said the error was: the script's name and, when it named
/// them, the line and column — the same `file:line:column` a panic's place
/// reads as. Nothing when it named neither.
fn window_location(error: &FrontendError) -> Option<String> {
    let script = error.source.as_deref().filter(|name| !name.is_empty())?;
    Some(match (error.line, error.column) {
        (Some(line), Some(column)) => format!("{script}:{line}:{column}"),
        (Some(line), None) => format!("{script}:{line}"),
        _ => script.to_string(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::ui::frontend_log::MAX_MESSAGE as WINDOW_MESSAGE;
    use crate::domain::ui::backend_log::MAX_MESSAGE as BACKEND_MESSAGE;

    fn window_error(kind: FrontendErrorKind) -> FrontendError {
        FrontendError {
            kind,
            message: "boom".to_string(),
            stack: Some("at f (index-abc.js:1:2)".to_string()),
            source: Some("index-abc.js".to_string()),
            line: Some(7),
            column: Some(9),
        }
    }

    #[test]
    fn every_window_kind_becomes_a_frontend_row() {
        for (kind, expected) in [
            (FrontendErrorKind::Error, LogKind::Error),
            (FrontendErrorKind::Rejection, LogKind::Rejection),
            (FrontendErrorKind::Render, LogKind::Render),
        ] {
            let row = LogRow::from_window(&window_error(kind));
            assert_eq!(row.kind, expected);
            assert_eq!(row.origin, LogOrigin::Frontend);
            assert_eq!(row.origin.as_str(), "frontend");
            assert_eq!(row.kind.as_str(), expected.as_str());
            assert_eq!(row.message, "boom");
            assert_eq!(row.stack.as_deref(), Some("at f (index-abc.js:1:2)"));
            assert_eq!(row.thread, None);
        }
    }

    #[test]
    fn every_backend_kind_becomes_a_backend_row() {
        let text: &str = "boom";
        let panic = BackendFailure::panic(&text, Some("src/lib.rs:10:5".into()), Some("main".into()));
        let row = LogRow::from_backend(&panic);
        assert_eq!((row.origin, row.kind), (LogOrigin::Backend, LogKind::Panic));
        assert_eq!((row.location.as_deref(), row.thread.as_deref()), (Some("src/lib.rs:10:5"), Some("main")));
        assert_eq!(row.stack, None);

        let internal = LogRow::from_backend(&BackendFailure::internal("the thread failed"));
        assert_eq!((internal.origin, internal.kind), (LogOrigin::Backend, LogKind::Internal));
        assert_eq!(internal.kind.as_str(), "internal");
        assert_eq!((internal.location, internal.thread), (None, None));
    }

    /// The location is the browser's script with the place attached the way a
    /// panic's reads — and nothing at all when it named no script.
    #[test]
    fn the_window_builds_its_location_from_what_the_browser_named() {
        let mut error = window_error(FrontendErrorKind::Error);
        assert_eq!(LogRow::from_window(&error).location.as_deref(), Some("index-abc.js:7:9"));
        error.column = None;
        assert_eq!(LogRow::from_window(&error).location.as_deref(), Some("index-abc.js:7"));
        error.line = None;
        assert_eq!(LogRow::from_window(&error).location.as_deref(), Some("index-abc.js"));
        error.source = None;
        assert_eq!(LogRow::from_window(&error).location, None, "a script that says nothing has no place to name");
        error.source = Some(String::new());
        assert_eq!(LogRow::from_window(&error).location, None);
    }

    /// A row never carries more than its half of the app may keep.
    #[test]
    fn a_row_is_cut_to_the_limits_of_its_half() {
        let mut error = window_error(FrontendErrorKind::Error);
        error.message = "w".repeat(WINDOW_MESSAGE * 3);
        error.stack = Some("s".repeat(WINDOW_MESSAGE * 10));
        let row = LogRow::from_window(&error);
        assert_eq!(row.message.chars().count(), WINDOW_MESSAGE + 1);
        assert_eq!(row.stack.unwrap().chars().count(), crate::domain::ui::frontend_log::MAX_STACK + 1);

        let row = LogRow::from_backend(&BackendFailure::internal("b".repeat(BACKEND_MESSAGE * 3)));
        assert_eq!(row.message.chars().count(), BACKEND_MESSAGE + 1);
    }
}

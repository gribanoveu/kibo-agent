//! A user-facing failure as the window reads it: a translation code, the
//! values its text takes, and the English text itself for the log
//! (`docs/65-interface-language.md`, LC-5).
//!
//! The catalog (`src/locales/en.json`, `ru.json`) holds the text per code, and
//! the frontend translates it there; `message` is what this build's catalog
//! said, so a log line and an untranslated code still read. No framework:
//! `commands/` is where it crosses the wire.
//!
//! It is also a stored shape: a stand's failure lives in the sealed history
//! and in the file of each request's last response (`docs/73`, HT-2), so
//! renaming a field or a code breaks reading what is already saved. A code's
//! *text* may change as the wording does — the window translates the code
//! afresh, and `message` is only the log's record of what it said.

use std::collections::BTreeMap;
use std::fmt;
use std::sync::OnceLock;

use serde::{Deserialize, Serialize};

use crate::domain::ui::ui_text::UiText;

/// Where an `internal` failure is reported as it is made — the backend's log,
/// handed in as the app starts (`infra::backend_log::record_internal`). A
/// plumbing failure is the one the window says in its own words and keeps
/// nowhere: without this it is gone once the note is closed.
static REPORT_INTERNAL: OnceLock<fn(&str)> = OnceLock::new();

/// Hands in where `internal` failures go: once, from `lib.rs` at startup.
pub fn report_internal_with(report: fn(&str)) {
    let _ = REPORT_INTERNAL.set(report);
}

/// `{ code, params, message }` — the whole of it crosses the IPC boundary as
/// a rejected value, and the frontend's `errorText` renders `code` with
/// `params`, falling back to `message` when the catalog does not know it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct UiError {
    pub code: String,
    pub params: BTreeMap<String, String>,
    /// The English text the code stood for when the failure happened — the
    /// log's, not the screen's: the window translates the code afresh.
    pub message: String,
}

impl UiError {
    /// A failure a domain error names: its code and parameters, its own
    /// `Display` as the message. By borrow, for a failure that is reported and
    /// then kept — an error whose type does not clone.
    pub fn of<E: UiText + fmt::Display + ?Sized>(error: &E) -> Self {
        Self {
            code: error.code().to_string(),
            params: error.params().into_iter().map(|(name, value)| (name.to_string(), value)).collect(),
            message: error.to_string(),
        }
    }

    /// A string a command built itself, with no code behind it — a refusal
    /// written where it was checked. The catalog's `raw` shows it as it is.
    pub fn raw(message: impl fmt::Display) -> Self {
        let message = message.to_string();
        Self {
            code: "raw".to_string(),
            params: BTreeMap::from([("detail".to_string(), message.clone())]),
            message,
        }
    }

    /// A failure that is the app's own plumbing rather than the user's —
    /// a thread that did not finish, say (`docs/65`, decision 6). Every one of
    /// them is reported to the installed sink as it is made.
    pub fn internal(message: impl fmt::Display) -> Self {
        let message = message.to_string();
        if let Some(report) = REPORT_INTERNAL.get() {
            report(&message);
        }
        Self {
            code: "internal".to_string(),
            params: BTreeMap::from([("detail".to_string(), message.clone())]),
            message,
        }
    }
}

/// The code survives `?` in a command: a domain error becomes its own
/// `{area}.{variant}` rather than a string, which is the point of the whole
/// boundary (`docs/65`, decision 6).
impl<E: UiText + fmt::Display> From<E> for UiError {
    fn from(error: E) -> Self {
        Self::of(&error)
    }
}

/// What a command builds out of a failure that carries no code: a string from
/// a service, an OS reason, a `format!` of the two — and the OS's own failures,
/// which are never the app's words.
impl From<std::io::Error> for UiError {
    fn from(error: std::io::Error) -> Self {
        Self::raw(error)
    }
}

impl From<String> for UiError {
    fn from(message: String) -> Self {
        Self::raw(message)
    }
}

impl From<&str> for UiError {
    fn from(message: &str) -> Self {
        Self::raw(message)
    }
}

/// The log's and the tests' reading of it — the window reads the fields.
impl fmt::Display for UiError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for UiError {}

#[cfg(test)]
mod tests {
    use super::*;

    /// What a window receives: one object, camel-free names, parameters as a
    /// map so `t(code, params)` has something to fill `{path}` with.
    #[test]
    fn the_wire_shape_is_code_params_and_message() {
        let error = UiError::raw("nothing to see");
        let json = serde_json::to_value(&error).unwrap();
        assert_eq!(json["code"], "raw");
        assert_eq!(json["params"]["detail"], "nothing to see");
        assert_eq!(json["message"], "nothing to see");
        assert!(json["params"].is_object(), "{json}");
    }

    /// A domain error crosses as its own code: the catalog's text, not
    /// `#[error]`'s, is what the window shows.
    #[test]
    fn a_domain_error_keeps_its_code_and_parameters_through_the_boundary() {
        let error = crate::domain::workspace::workspace::WorkspaceError::CannotOpen { path: "/x".into(), reason: "gone".into() };
        let bound: UiError = error.into();
        assert_eq!(bound.code, "workspace.cannot_open");
        assert_eq!(bound.params.get("path").map(String::as_str), Some("/x"));
        assert_eq!(bound.params.get("reason").map(String::as_str), Some("gone"));
        assert!(json_has(&bound, "workspace.cannot_open", "path", "/x"));
    }

    fn json_has(error: &UiError, code: &str, name: &str, value: &str) -> bool {
        let json = serde_json::to_value(error).unwrap();
        json["code"] == code && json["params"][name] == value
    }

    /// A string a command built travels as `raw`, never as a domain code.
    #[test]
    fn a_built_string_is_a_raw_failure() {
        let bound: UiError = "the folder is closed".to_string().into();
        assert_eq!(bound.code, "raw");
        assert_eq!(bound.params.get("detail").map(String::as_str), Some("the folder is closed"));
        assert_eq!(bound.to_string(), "the folder is closed");
    }

    /// The OS's own failure is the user's world, not the app's plumbing: it
    /// travels as `raw` with the OS's words, never as `internal`.
    #[test]
    fn an_os_failure_is_a_raw_one() {
        let bound: UiError = std::io::Error::new(std::io::ErrorKind::NotFound, "gone").into();
        assert_eq!(bound.code, "raw");
        assert!(bound.message.contains("gone"), "{}", bound.message);
    }

    /// The message is the text the code stood for — what a log keeps when the
    /// window is not there to translate.
    #[test]
    fn display_is_the_message() {
        let bound: UiError = crate::domain::workspace::workspace::WorkspaceError::NoFolderOpen.into();
        assert_eq!(bound.to_string(), "no folder is open");
        assert_eq!(UiError::internal("the turn thread failed: boom").to_string(), "the turn thread failed: boom");
    }

    /// Both codes a command can mint exist in the catalog: without them the
    /// window would show a bare key.
    #[test]
    fn the_codes_a_command_mints_are_in_the_catalog() {
        let catalog: BTreeMap<String, String> =
            serde_json::from_str(include_str!("../../../../src/locales/en.json")).unwrap();
        for error in [UiError::raw("x"), UiError::internal("y")] {
            let text = catalog.get(&error.code).unwrap_or_else(|| panic!("{} is not in en.json", error.code));
            for name in error.params.keys() {
                assert!(text.contains(&format!("{{{name}}}")), "{code}: {text}", code = error.code);
            }
        }
    }

    /// An `internal` failure is reported as it is made: the window shows it
    /// once and keeps nothing, so the sink is the only place it survives.
    ///
    /// The sink is one per process, as it is in the app — other tests' own
    /// `internal` calls land in the same list, so the assertion asks whether
    /// this message is among them, not that it is alone.
    #[test]
    fn an_internal_failure_is_reported_as_it_is_made() {
        static SAID: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());
        fn collect(message: &str) {
            SAID.lock().unwrap().push(message.to_string());
        }
        super::report_internal_with(collect);

        let error = UiError::internal("the command's thread failed: boom");
        assert_eq!(error.code, "internal");
        assert_eq!(error.message, "the command's thread failed: boom", "the call still builds as it did");
        let said = SAID.lock().unwrap();
        assert!(said.iter().any(|line| line == "the command's thread failed: boom"), "{said:?}");
    }
}

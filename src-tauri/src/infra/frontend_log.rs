//! `~/.kibo/logs/frontend.log`: what the window reported of its own failures,
//! one JSON line per entry (`domain::frontend_log`).
//!
//! Always on, unlike the provider's debug log: this is the one failure the
//! user cannot describe. The webview's console is out of reach in a release
//! build, and by the time the window is blank the state that caused it went
//! away with the page.

use std::fs::OpenOptions;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::Serialize;

use crate::domain::frontend_log::{FrontendError, FrontendLogError};
use crate::infra::app_dir;

const FILE: &str = "frontend.log";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LogEntry<'a> {
    ts: u128,
    #[serde(flatten)]
    error: &'a FrontendError,
}

/// Where the entries go. The error screen names this file, so the user can
/// open it.
pub fn path() -> Result<PathBuf, FrontendLogError> {
    Ok(app_dir::dir()?.join("logs").join(FILE))
}

/// One entry, appended. `path` is a parameter so tests write into a throwaway
/// folder.
fn append_to(path: &Path, error: &FrontendError) -> Result<(), FrontendLogError> {
    let error = error.clone().capped();
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| write_failed(path, e))?;
    }
    let mut file = OpenOptions::new().create(true).append(true).open(path).map_err(|e| write_failed(path, e))?;
    let ts = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    let line = serde_json::to_string(&LogEntry { ts, error: &error }).map_err(|e| write_failed(path, e))?;
    writeln!(file, "{line}").map_err(|e| write_failed(path, e))
}

/// The entry point the command calls: the app directory's log file.
pub fn append(error: &FrontendError) -> Result<(), FrontendLogError> {
    append_to(&path()?, error)
}

fn write_failed(path: &Path, reason: impl std::fmt::Display) -> FrontendLogError {
    FrontendLogError::Write { path: path.display().to_string(), reason: reason.to_string() }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::frontend_log::{FrontendErrorKind, MAX_MESSAGE};
    use crate::testing::{temp_dir, with_app_dir};

    fn error(message: &str) -> FrontendError {
        FrontendError {
            kind: FrontendErrorKind::Error,
            message: message.to_string(),
            stack: Some("at f (index.js:1:2)".to_string()),
            source: Some("index-abc.js".to_string()),
            line: Some(7),
            column: Some(9),
        }
    }

    fn lines(path: &Path) -> Vec<serde_json::Value> {
        std::fs::read_to_string(path).unwrap().lines().map(|line| serde_json::from_str(line).unwrap()).collect()
    }

    #[test]
    fn an_entry_lands_as_one_json_line_in_a_created_directory() {
        let path = temp_dir("frontend-log").join("logs").join(FILE);
        append_to(&path, &error("boom")).unwrap();

        let entries = lines(&path);
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0]["kind"], "error");
        assert_eq!(entries[0]["message"], "boom");
        assert_eq!(entries[0]["stack"], "at f (index.js:1:2)");
        assert_eq!(
            (entries[0]["source"].as_str(), entries[0]["line"].as_u64(), entries[0]["column"].as_u64()),
            (Some("index-abc.js"), Some(7), Some(9))
        );
        assert!(entries[0]["ts"].as_u64().unwrap() > 0, "the entry says when: {}", entries[0]);
    }

    #[test]
    fn entries_append_in_order() {
        let path = temp_dir("frontend-log-order").join(FILE);
        append_to(&path, &error("first")).unwrap();
        append_to(&path, &error("second")).unwrap();

        let entries = lines(&path);
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0]["message"], "first");
        assert_eq!(entries[1]["message"], "second");
    }

    /// A message holding a newline is still one line of the file, and one
    /// holding a serialized state does not fill the disk.
    #[test]
    fn a_huge_multiline_message_stays_one_cut_line() {
        let path = temp_dir("frontend-log-long").join(FILE);
        append_to(&path, &error(&format!("boom\n{}", "x".repeat(MAX_MESSAGE * 3)))).unwrap();

        let entries = lines(&path);
        assert_eq!(entries.len(), 1, "one entry is one line");
        let message = entries[0]["message"].as_str().unwrap();
        assert_eq!(message.chars().count(), MAX_MESSAGE + 1);
        assert!(message.starts_with("boom\n"), "the head is what is kept");
    }

    #[test]
    fn a_failure_to_write_names_the_file() {
        let blocked = temp_dir("frontend-log-blocked");
        std::fs::write(blocked.join("logs"), "a file where the folder goes").unwrap();
        let path = blocked.join("logs").join(FILE);

        let error = append_to(&path, &error("boom")).unwrap_err();
        assert!(error.to_string().contains(&path.display().to_string()), "{error}");
    }

    #[test]
    fn the_entry_point_writes_into_the_app_directory() {
        with_app_dir("frontend-log-app-dir", || {
            let file = path().unwrap();
            assert!(
                file.ends_with(Path::new("logs").join(FILE)),
                "the log is {FILE} in the logs folder of the app directory: {}",
                file.display()
            );
            append(&error("boom")).unwrap();

            assert_eq!(lines(&file).len(), 1);
        });
    }
}

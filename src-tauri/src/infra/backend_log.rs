//! `<app dir>/logs/backend.log`: the backend's own failures, one JSON line per
//! entry (`domain::backend_log`).
//!
//! Always on, unlike the provider's debug log: a panic and an internal failure
//! of a command are the two things the app loses without asking. And bounded,
//! unlike it: past [`MAX_BYTES`] the file steps aside to `backend.log.1` and
//! the next entry starts a fresh one — a panic in a loop costs the disk two
//! files and no more.

use std::fs::OpenOptions;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::Serialize;

use crate::domain::backend_log::{BackendFailure, BackendLogError};
use crate::infra::app_dir;

const FILE: &str = "backend.log";

/// The file's ceiling: reached, it becomes `backend.log.1` and the log starts
/// over. Two megabytes at most, however long the app runs and however often
/// it panics.
pub const MAX_BYTES: u64 = 1024 * 1024;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LogEntry<'a> {
    ts: u128,
    #[serde(flatten)]
    failure: &'a BackendFailure,
}

/// Where the entries go.
pub fn path() -> Result<PathBuf, BackendLogError> {
    Ok(app_dir::dir()?.join("logs").join(FILE))
}

/// The entry point: one failure appended to the app directory's log.
pub fn record(failure: &BackendFailure) -> Result<(), BackendLogError> {
    append_to(&path()?, failure, MAX_BYTES)
}

/// What a `UiError::internal` becomes: handed to `domain::ui_error` at startup
/// (`lib.rs`), so every command's plumbing failure lands here as it is made.
pub fn record_internal(message: &str) {
    let _ = record(&BackendFailure::internal(message));
}

/// The older file, beside the newer one.
fn backup_path(path: &Path) -> PathBuf {
    let mut name = path.file_name().unwrap_or_default().to_os_string();
    name.push(".1");
    path.with_file_name(name)
}

/// One entry, appended. `path` and `limit` are parameters so tests write into
/// a throwaway folder and reach the rotation with a few bytes.
fn append_to(path: &Path, failure: &BackendFailure, limit: u64) -> Result<(), BackendLogError> {
    let failure = failure.clone().capped();
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| write_failed(path, e))?;
    }
    rotate(path, limit)?;
    let mut file = OpenOptions::new().create(true).append(true).open(path).map_err(|e| write_failed(path, e))?;
    let ts = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    let line = serde_json::to_string(&LogEntry { ts, failure: &failure }).map_err(|e| write_failed(path, e))?;
    writeln!(file, "{line}").map_err(|e| write_failed(path, e))
}

/// Past the limit the file becomes [`backup_path`], replacing the one that was
/// there; the next entry starts a fresh file.
fn rotate(path: &Path, limit: u64) -> Result<(), BackendLogError> {
    let Ok(size) = std::fs::metadata(path).map(|m| m.len()) else {
        return Ok(());
    };
    if size < limit {
        return Ok(());
    }
    let backup = backup_path(path);
    // Windows refuses a rename onto a file that is there.
    let _ = std::fs::remove_file(&backup);
    std::fs::rename(path, &backup).map_err(|e| write_failed(path, e))
}

/// Records panics into the log — called once, before anything can panic — and
/// leaves the hook that was installed to print as it did: to the terminal in
/// `tauri dev`, nowhere a user can look in a release build.
pub fn install_panic_hook() {
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let failure = BackendFailure::panic(
            info.payload(),
            info.location().map(|at| format!("{}:{}:{}", at.file(), at.line(), at.column())),
            std::thread::current().name().map(str::to_string),
        );
        let _ = record(&failure);
        previous(info);
    }));
}

fn write_failed(path: &Path, reason: impl std::fmt::Display) -> BackendLogError {
    BackendLogError::Write { path: path.display().to_string(), reason: reason.to_string() }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::backend_log::MAX_MESSAGE;
    use crate::testing::{temp_dir, with_app_dir};

    fn failure(message: &str) -> BackendFailure {
        BackendFailure::internal(message)
    }

    fn lines(path: &Path) -> Vec<serde_json::Value> {
        std::fs::read_to_string(path).unwrap().lines().map(|line| serde_json::from_str(line).unwrap()).collect()
    }

    #[test]
    fn an_entry_lands_as_one_json_line_in_a_created_directory() {
        let path = temp_dir("backend-log").join("logs").join(FILE);
        let text: &str = "boom";
        let panic = BackendFailure::panic(&text, Some("src/lib.rs:10:5".into()), Some("main".into()));
        append_to(&path, &panic, MAX_BYTES).unwrap();

        let entries = lines(&path);
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0]["kind"], "panic");
        assert_eq!(entries[0]["message"], "boom");
        assert_eq!(entries[0]["location"], "src/lib.rs:10:5");
        assert_eq!(entries[0]["thread"], "main");
        assert!(entries[0]["ts"].as_u64().unwrap() > 0, "the entry says when: {}", entries[0]);
    }

    #[test]
    fn entries_append_in_order_and_an_internal_one_writes_no_place() {
        let path = temp_dir("backend-log-order").join(FILE);
        append_to(&path, &failure("first"), MAX_BYTES).unwrap();
        append_to(&path, &failure("second"), MAX_BYTES).unwrap();

        let entries = lines(&path);
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0]["message"], "first");
        assert_eq!(entries[1]["message"], "second");
        assert_eq!(entries[1]["kind"], "internal");
        assert!(entries[1].get("location").is_none(), "{}", entries[1]);
    }

    /// A message holding a newline is still one line, and one holding a whole
    /// body is cut to the cap.
    #[test]
    fn a_huge_multiline_message_stays_one_cut_line() {
        let path = temp_dir("backend-log-long").join(FILE);
        append_to(&path, &failure(&format!("boom\n{}", "x".repeat(MAX_MESSAGE * 3))), MAX_BYTES).unwrap();

        let entries = lines(&path);
        assert_eq!(entries.len(), 1, "one entry is one line");
        let message = entries[0]["message"].as_str().unwrap();
        assert_eq!(message.chars().count(), MAX_MESSAGE + 1);
        assert!(message.starts_with("boom\n"), "the head is what is kept");
    }

    /// The ceiling: the file that reached it steps aside to `.1`, the next
    /// entry starts a fresh file, and the one after that replaces the old
    /// backup — two files, never three. One entry is about 120 bytes here, so
    /// one fits under the 200-byte ceiling and two do not.
    #[test]
    fn past_the_limit_the_file_becomes_a_backup_and_a_fresh_one_starts() {
        let dir = temp_dir("backend-log-rotate");
        let path = dir.join(FILE);
        let backup = dir.join("backend.log.1");
        let entry = |message: &str| failure(&format!("{message} {}", "x".repeat(60)));
        let named = |path: &Path| -> Vec<String> {
            lines(path).iter().map(|entry| entry["message"].as_str().unwrap().split(' ').next().unwrap().to_string()).collect()
        };

        append_to(&path, &entry("one"), 200).unwrap();
        append_to(&path, &entry("two"), 200).unwrap();
        assert!(!backup.exists(), "two entries fit under the ceiling: one file so far");
        assert_eq!(named(&path), ["one", "two"]);

        append_to(&path, &entry("three"), 200).unwrap();
        assert_eq!(named(&backup), ["one", "two"], "the full file stepped aside with what was in it");
        assert_eq!(named(&path), ["three"], "and the fresh file holds the entry that did not fit");

        append_to(&path, &entry("four"), 200).unwrap();
        assert_eq!(named(&path), ["three", "four"]);
        append_to(&path, &entry("five"), 200).unwrap();
        assert_eq!(named(&backup), ["three", "four"], "the old backup is replaced, not added to");
        assert_eq!(named(&path), ["five"]);
        assert!(!dir.join("backend.log.2").exists(), "one backup and no more");
        let total: u64 = [&path, &backup].iter().map(|p| std::fs::metadata(p).unwrap().len()).sum();
        assert!(total < 400 + 300, "two files, each under the ceiling plus its last entry: {total} bytes");
    }

    #[test]
    fn a_failure_to_write_names_the_file() {
        let blocked = temp_dir("backend-log-blocked");
        std::fs::write(blocked.join("logs"), "a file where the folder goes").unwrap();
        let path = blocked.join("logs").join(FILE);

        let error = append_to(&path, &failure("boom"), MAX_BYTES).unwrap_err();
        assert!(error.to_string().contains(&path.display().to_string()), "{error}");
    }

    #[test]
    fn the_entry_point_writes_into_the_app_directory() {
        with_app_dir("backend-log-app-dir", || {
            let file = path().unwrap();
            assert!(
                file.ends_with(Path::new("logs").join(FILE)),
                "the log is {FILE} in the logs folder of the app directory: {}",
                file.display()
            );
            record_internal("the command's thread failed: boom");

            let entries = lines(&file);
            assert_eq!(entries.len(), 1);
            assert_eq!(entries[0]["kind"], "internal");
            assert_eq!(entries[0]["message"], "the command's thread failed: boom");
        });
    }

    /// The hook itself: a panic on any thread lands in the log with its place
    /// and thread, and the hook it replaced still runs.
    #[test]
    fn the_panic_hook_records_a_panic_and_keeps_the_hook_it_replaced() {
        use std::sync::atomic::{AtomicBool, Ordering};
        static PREVIOUS_RAN: AtomicBool = AtomicBool::new(false);

        with_app_dir("backend-log-panic", || {
            let original = std::panic::take_hook();
            std::panic::set_hook(Box::new(|_| PREVIOUS_RAN.store(true, Ordering::SeqCst)));
            install_panic_hook();
            let thrown = std::panic::catch_unwind(|| panic!("boom on the test's thread"));
            std::panic::set_hook(original);
            assert!(thrown.is_err(), "the panic was swallowed");

            let entries = lines(&path().unwrap());
            assert_eq!(entries.len(), 1, "{entries:?}");
            assert_eq!(entries[0]["kind"], "panic");
            assert_eq!(entries[0]["message"], "boom on the test's thread");
            let location = entries[0]["location"].as_str().unwrap_or_else(|| panic!("no place: {}", entries[0]));
            let mut parts = location.rsplitn(3, ':');
            let column = parts.next().unwrap_or_default();
            let line = parts.next().unwrap_or_default();
            let file = parts.next().unwrap_or_default();
            assert!(file.ends_with("backend_log.rs"), "the place names the file it happened in: {location}");
            assert!(line.parse::<u32>().is_ok() && column.parse::<u32>().is_ok(), "the place names the line and column: {location}");
            assert!(entries[0]["thread"].is_string(), "the thread is named: {}", entries[0]);
            assert!(PREVIOUS_RAN.load(Ordering::SeqCst), "the hook that was there stopped running");
            assert!(!backup_path(&path().unwrap()).exists(), "one entry rotates nothing");
        });
    }
}

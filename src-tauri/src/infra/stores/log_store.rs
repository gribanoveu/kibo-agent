//! `<app dir>/logs.db`: the failures of the whole app — the window's own and
//! the backend's — one row each (`domain::ui::app_log`).
//!
//! A table rather than the file this started as, for two reasons. Writers are
//! serialised by SQLite itself: a panic on one thread, an internal failure on
//! another and an error from the window all land as whole rows, never glued
//! together. And `sent_at` is NULL on every row until something uploads it, so
//! a table an API export can read is already the shape it will need.
//!
//! Always on, unlike the provider's debug log: a panic and an internal failure
//! of a command are the two things the app loses without asking. Bounded by
//! [`MAX_ROWS`] — the newest stay, older ones go on the next write — so a
//! panic in a loop costs the disk a couple of megabytes and no more.

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use rusqlite::{Connection, params};
use thiserror::Error;

use crate::domain::ui::app_log::LogRow;
use crate::domain::ui::backend_log::BackendFailure;
use crate::infra::app_dir;

const FILE: &str = "logs.db";

/// How many rows the table keeps. Reached, the oldest go on the next write:
/// a loop of panics or of render errors fills it and then runs in place.
pub const MAX_ROWS: i64 = 2000;

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS logs (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  ts_ms    INTEGER NOT NULL,
  origin   TEXT NOT NULL,
  kind     TEXT NOT NULL,
  message  TEXT NOT NULL,
  stack    TEXT,
  location TEXT,
  thread   TEXT,
  sent_at  INTEGER
);
CREATE INDEX IF NOT EXISTS logs_ts ON logs(ts_ms DESC);
CREATE INDEX IF NOT EXISTS logs_sent_at ON logs(sent_at);
";

/// One process's writers queue here. `PRAGMA journal_mode = WAL` is a write to
/// the database header, and SQLite turns a second connection asking for it on a
/// fresh file away with `SQLITE_BUSY` whatever `busy_timeout` says — so the
/// waiting is ours, and the pragma is asked only by the first writer.
static WRITERS: Mutex<()> = Mutex::new(());

/// Why a row is not in the table. Nobody waits on it: a panic is already on
/// its way out, an internal failure is being reported to the window, and the
/// window's own error is one the card already says.
#[derive(Debug, Error)]
pub enum LogStoreError {
    #[error("{0}")]
    AppDir(String),
    #[error("the log table: {0}")]
    Sqlite(#[from] rusqlite::Error),
}

/// Where the rows go: the error screen names this file, so the user can open
/// it.
pub fn path() -> Result<PathBuf, LogStoreError> {
    Ok(app_dir::ensure().map_err(LogStoreError::AppDir)?.join(FILE))
}

fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64)
}

/// One row, appended, and the table trimmed to its ceiling — one transaction,
/// so two writers at once queue on SQLite's own lock instead of racing.
pub fn record(row: &LogRow) -> Result<(), LogStoreError> {
    record_into(&path()?, row, MAX_ROWS)
}

/// What `path` and `cap` are parameters for: a test writes into a throwaway
/// folder and reaches the ceiling with a handful of rows.
fn record_into(path: &Path, row: &LogRow, cap: i64) -> Result<(), LogStoreError> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| LogStoreError::AppDir(format!("{}: {e}", dir.display())))?;
    }
    let _ours = WRITERS.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    match write_row(path, row, cap) {
        // Another process held the file while switching it to WAL, which SQLite
        // does not wait out (`busy_timeout` is not consulted for it): a short
        // pause and one more try is all a second app instance needs.
        Err(LogStoreError::Sqlite(error)) if is_busy(&error) => {
            std::thread::sleep(Duration::from_millis(50));
            write_row(path, row, cap)
        }
        other => other,
    }
}

/// The write itself, on one connection: the database is switched to WAL the
/// first time someone writes to it, the table is made if it is not there, and
/// the row and the trim go in one transaction. `sent_at` is left NULL: the row
/// has not been uploaded anywhere yet.
fn write_row(path: &Path, row: &LogRow, cap: i64) -> Result<(), LogStoreError> {
    let mut conn = Connection::open(path)?;
    conn.busy_timeout(Duration::from_millis(3000))?;
    let mode: String = conn.query_row("PRAGMA journal_mode", [], |row| row.get(0))?;
    if !mode.eq_ignore_ascii_case("wal") {
        let _: String = conn.query_row("PRAGMA journal_mode = WAL", [], |row| row.get(0))?;
    }
    conn.execute_batch(SCHEMA)?;
    let tx = conn.transaction()?;
    tx.execute(
        "INSERT INTO logs (ts_ms, origin, kind, message, stack, location, thread) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![now_ms(), row.origin.as_str(), row.kind.as_str(), row.message, row.stack, row.location, row.thread],
    )?;
    tx.execute("DELETE FROM logs WHERE id <= (SELECT MAX(id) FROM logs) - ?1", params![cap])?;
    tx.commit()?;
    Ok(())
}

fn is_busy(error: &rusqlite::Error) -> bool {
    matches!(error, rusqlite::Error::SqliteFailure(code, _) if code.code == rusqlite::ErrorCode::DatabaseBusy)
}

/// What a `UiError::internal` becomes: handed to `domain::ui::ui_error` at startup
/// (`lib.rs`), so every command's plumbing failure lands here as it is made.
///
/// Off the caller's thread: this runs inside `UiError::internal`, which a tokio
/// worker or the main thread may be building — an SQLite open and an fsync do
/// not belong there (AGENTS.md, IPC conventions). The row lands a moment later.
pub fn record_internal(message: &str) {
    let message = message.to_string();
    let _ = std::thread::Builder::new().name("logs-table".to_string()).spawn(move || {
        let _ = record(&LogRow::from_backend(&BackendFailure::internal(&message)));
    });
}

/// Records panics into the table — called once, before anything can panic —
/// and leaves the hook that was installed to print as it did: to the terminal
/// in `tauri dev`, nowhere a user can look in a release build.
pub fn install_panic_hook() {
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let failure = BackendFailure::panic(
            info.payload(),
            info.location().map(|at| format!("{}:{}:{}", at.file(), at.line(), at.column())),
            std::thread::current().name().map(str::to_string),
        );
        let _ = record(&LogRow::from_backend(&failure));
        previous(info);
    }));
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::ui::app_log::{LogKind, LogOrigin};
    use crate::domain::ui::backend_log::MAX_MESSAGE as BACKEND_MESSAGE;
    use crate::domain::ui::frontend_log::{FrontendError, FrontendErrorKind, MAX_MESSAGE as WINDOW_MESSAGE};
    use crate::testing::{temp_dir, with_app_dir};

    type Row = (i64, String, String, String, Option<String>, Option<String>, Option<String>, Option<i64>);

    /// The rows so far. Nothing when the table itself is not there yet: a test
    /// that waits for the background thread's write asks before it happened.
    fn rows(path: &Path) -> Vec<Row> {
        let conn = Connection::open(path).unwrap();
        let has_table: i64 = conn
            .query_row("SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'logs'", [], |row| row.get(0))
            .unwrap();
        if has_table == 0 {
            return Vec::new();
        }
        let mut stmt = conn
            .prepare("SELECT ts_ms, origin, kind, message, stack, location, thread, sent_at FROM logs ORDER BY id")
            .unwrap();
        stmt.query_map([], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?, row.get(6)?, row.get(7)?))
        })
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap()
    }

    fn window(kind: FrontendErrorKind, message: &str) -> FrontendError {
        FrontendError {
            kind,
            message: message.to_string(),
            stack: Some("at f (index-abc.js:1:2)".to_string()),
            source: Some("index-abc.js".to_string()),
            line: Some(7),
            column: Some(9),
        }
    }

    fn internal(message: &str) -> LogRow {
        LogRow::from_backend(&BackendFailure::internal(message))
    }

    #[test]
    fn a_window_error_lands_as_one_untouched_row() {
        let path = temp_dir("log-store").join(FILE);
        record_into(&path, &LogRow::from_window(&window(FrontendErrorKind::Render, "render boom")), MAX_ROWS).unwrap();

        let entries = rows(&path);
        assert_eq!(entries.len(), 1);
        let (ts, origin, kind, message, stack, location, thread, sent_at) = entries[0].clone();
        assert!(ts > 0, "the row says when");
        assert_eq!((origin.as_str(), kind.as_str()), ("frontend", "render"));
        assert_eq!(message, "render boom");
        assert_eq!(stack.as_deref(), Some("at f (index-abc.js:1:2)"));
        assert_eq!(location.as_deref(), Some("index-abc.js:7:9"));
        assert_eq!(thread, None);
        assert_eq!(sent_at, None, "nothing has uploaded the row yet");
    }

    #[test]
    fn a_panic_lands_with_its_place_and_thread_and_an_internal_one_without() {
        let path = temp_dir("log-store-backend").join(FILE);
        let text: &str = "boom";
        let panic = BackendFailure::panic(&text, Some("src/lib.rs:10:5".into()), Some("main".into()));
        record_into(&path, &LogRow::from_backend(&panic), MAX_ROWS).unwrap();
        record_into(&path, &internal("the command's thread failed"), MAX_ROWS).unwrap();

        let entries = rows(&path);
        assert_eq!(entries.len(), 2);
        assert_eq!((entries[0].1.as_str(), entries[0].2.as_str()), ("backend", "panic"));
        assert_eq!((entries[0].5.as_deref(), entries[0].6.as_deref()), (Some("src/lib.rs:10:5"), Some("main")));
        assert_eq!((entries[1].1.as_str(), entries[1].2.as_str()), ("backend", "internal"));
        assert_eq!((entries[1].5.clone(), entries[1].6.clone()), (None, None));
    }

    /// A message holding a newline and a whole body is one row, cut to the cap.
    #[test]
    fn a_huge_message_is_cut_before_the_row() {
        let path = temp_dir("log-store-long").join(FILE);
        record_into(&path, &internal(&format!("boom\n{}", "x".repeat(BACKEND_MESSAGE * 3))), MAX_ROWS).unwrap();
        let mut huge = window(FrontendErrorKind::Error, &"w".repeat(WINDOW_MESSAGE * 3));
        huge.stack = Some("s".repeat(WINDOW_MESSAGE * 20));
        record_into(&path, &LogRow::from_window(&huge), MAX_ROWS).unwrap();

        let entries = rows(&path);
        let backend = entries[0].3.clone();
        assert!(backend.starts_with("boom\n"), "the head is what is kept");
        assert_eq!(backend.chars().count(), BACKEND_MESSAGE + 1);
        assert_eq!(entries[1].3.chars().count(), WINDOW_MESSAGE + 1);
        assert_eq!(entries[1].4.as_deref().unwrap().chars().count(), crate::domain::ui::frontend_log::MAX_STACK + 1);
    }

    /// The ceiling: past it the newest rows stay and the oldest go on the very
    /// same write, so a loop of failures runs in place.
    #[test]
    fn rows_past_the_ceiling_go_on_the_next_write() {
        let path = temp_dir("log-store-cap").join(FILE);
        for message in ["one", "two", "three", "four", "five"] {
            record_into(&path, &internal(message), 3).unwrap();
        }

        let kept: Vec<String> = rows(&path).into_iter().map(|row| row.3).collect();
        assert_eq!(kept, ["three", "four", "five"], "the newest three stay, the oldest two are gone");
    }

    /// Many threads at once — a panic hook and a command's plumbing failing
    /// together — land as whole rows: SQLite queues the writers, nothing is
    /// lost and nothing is glued to its neighbour.
    #[test]
    fn concurrent_writers_all_land_and_none_is_lost() {
        let path = temp_dir("log-store-concurrent").join(FILE);
        let threads: Vec<_> = (0..4)
            .map(|thread| {
                let path = path.clone();
                std::thread::spawn(move || {
                    for n in 0..25 {
                        record_into(&path, &internal(&format!("thread {thread} row {n}")), 1000).unwrap();
                    }
                })
            })
            .collect();
        for thread in threads {
            thread.join().unwrap();
        }

        let rows = rows(&path);
        assert_eq!(rows.len(), 100, "every row of every thread is there");
        let mut messages: Vec<String> = rows.into_iter().map(|row| row.3).collect();
        messages.sort();
        messages.dedup();
        assert_eq!(messages.len(), 100, "no row was written twice or cut short");
        assert_eq!(messages[0], "thread 0 row 0");
        assert_eq!(messages[99], "thread 3 row 9");
    }

    #[test]
    fn the_entry_point_writes_into_the_app_directory() {
        with_app_dir("log-store-app-dir", || {
            let file = path().unwrap();
            assert!(file.ends_with("logs.db"), "the table is logs.db in the app directory: {}", file.display());
            // Written on a thread of its own, off the thread that built the error.
            record_internal("the command's thread failed: boom");

            until("the internal failure's row", || {
                rows(&file).iter().any(|row| row.3 == "the command's thread failed: boom")
            });
        });
    }

    /// Polls for what another thread is about to do — `record_internal` writes
    /// on a thread of its own, so the row lands after the call returns.
    fn until(what: &str, mut ready: impl FnMut() -> bool) {
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        while !ready() {
            assert!(std::time::Instant::now() < deadline, "timed out waiting for {what}");
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
    }

    /// A store that cannot open says so rather than swallowing it here: the
    /// callers drop the result, the test reads it.
    #[test]
    fn a_failure_to_open_names_the_database() {
        let blocked = temp_dir("log-store-blocked");
        std::fs::create_dir_all(blocked.join(FILE)).unwrap();
        let error = record_into(&blocked.join(FILE), &internal("boom"), MAX_ROWS).unwrap_err();
        assert!(matches!(error, LogStoreError::Sqlite(_)), "{error}");
    }

    /// The hook itself: a panic on any thread lands with its place and thread,
    /// and the hook it replaced still runs.
    #[test]
    fn the_panic_hook_records_a_panic_and_keeps_the_hook_it_replaced() {
        use std::sync::atomic::{AtomicBool, Ordering};
        static PREVIOUS_RAN: AtomicBool = AtomicBool::new(false);

        with_app_dir("log-store-panic", || {
            let original = std::panic::take_hook();
            std::panic::set_hook(Box::new(|_| PREVIOUS_RAN.store(true, Ordering::SeqCst)));
            install_panic_hook();
            let thrown = std::panic::catch_unwind(|| panic!("boom on the test's thread"));
            std::panic::set_hook(original);
            assert!(thrown.is_err(), "the panic was swallowed");

            // Other tests' panics and internal failures may land here while the
            // hook is ours: the assertion is about this panic's row, not a count.
            let mine = rows(&path().unwrap())
                .into_iter()
                .find(|row| row.3 == "boom on the test's thread")
                .unwrap_or_else(|| panic!("the panic is not in the table"));
            assert_eq!((mine.1.as_str(), mine.2.as_str()), ("backend", "panic"));
            let location = mine.5.unwrap_or_default();
            let mut parts = location.rsplitn(3, ':');
            let column = parts.next().unwrap_or_default();
            let line = parts.next().unwrap_or_default();
            let file = parts.next().unwrap_or_default();
            assert!(file.ends_with("log_store.rs"), "the place names the file it happened in: {location}");
            assert!(line.parse::<u32>().is_ok() && column.parse::<u32>().is_ok(), "the place names the line and column: {location}");
            assert!(mine.6.is_some(), "the thread is named");
            assert!(PREVIOUS_RAN.load(Ordering::SeqCst), "the hook that was there stopped running");
        });
    }

    /// `LogRow` is the only thing the table takes: no row can arrive without
    /// its origin and kind, so the query an export answers never has to guess.
    #[test]
    fn every_row_says_which_half_and_which_kind() {
        let path = temp_dir("log-store-origin").join(FILE);
        for kind in [LogKind::Error, LogKind::Rejection, LogKind::Render, LogKind::Panic, LogKind::Internal] {
            let row = LogRow {
                origin: kind.origin(),
                kind,
                message: "boom".to_string(),
                stack: None,
                location: None,
                thread: None,
            };
            record_into(&path, &row, MAX_ROWS).unwrap();
        }
        let entries = rows(&path);
        let pairs: Vec<(&str, &str)> = entries.iter().map(|row| (row.1.as_str(), row.2.as_str())).collect();
        assert_eq!(
            pairs,
            [
                ("frontend", "error"),
                ("frontend", "rejection"),
                ("frontend", "render"),
                ("backend", "panic"),
                ("backend", "internal"),
            ]
        );
        assert!(pairs.iter().all(|(origin, _)| *origin == LogOrigin::Frontend.as_str() || *origin == LogOrigin::Backend.as_str()));
    }
}

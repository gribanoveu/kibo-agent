//! `<app dir>/command-output/`: the whole output of a command whose result
//! was cut or compressed, and of a background process — kept for [`RETENTION_DAYS`].
//!
//! The model sees the head and the tail of a long log; what it needs is often
//! in the middle — the first error of a build that failed five hundred lines
//! later. With the whole of it on disk it greps that instead of running the
//! build again. Best-effort, like the tool call log: a save that fails leaves
//! the result as cut as it was, never fails the command. Trimmed on write, so
//! no background job.

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use crate::infra::app_dir;

const DIR: &str = "command-output";
pub const RETENTION_DAYS: u64 = 7;
const RETENTION: Duration = Duration::from_secs(RETENTION_DAYS * 24 * 60 * 60);

/// Writes both streams to a new file and returns its path, or `None` if it
/// could not be written. A stream is under a heading only when the other one
/// said something too — a lone stdout is just the log.
pub fn save(stdout: &str, stderr: &str) -> Option<PathBuf> {
    save_for(stdout, stderr, |path| Some(path.to_owned()))
}

/// A short result only needs a log if the rendered answer including its actual
/// path is shorter. Return that answer only once the original is safely saved.
pub fn save_for<T>(stdout: &str, stderr: &str, render: impl FnOnce(&Path) -> Option<T>) -> Option<T> {
    static N: AtomicU32 = AtomicU32::new(0);
    let dir = app_dir::ensure().ok()?.join(DIR);
    let millis = SystemTime::now().duration_since(UNIX_EPOCH).ok()?.as_millis();
    let path = dir.join(format!("{millis}-{}-{}.log", std::process::id(), N.fetch_add(1, Ordering::Relaxed)));
    let answer = render(&path)?;
    fs::create_dir_all(&dir).ok()?;
    prune(&dir);

    let combined;
    let text = match (stdout.is_empty(), stderr.is_empty()) {
        (false, false) => {
            combined = format!("--- stdout ---\n{stdout}\n--- stderr ---\n{stderr}");
            combined.as_str()
        }
        (true, _) => stderr,
        (_, true) => stdout,
    };
    app_dir::write_private(&path, text.as_bytes()).ok()?;
    Some(answer)
}

/// A file a background process's output is appended to as it arrives: the
/// whole of it, beyond what the buffer in memory keeps.
pub struct Stream {
    file: fs::File,
    path: PathBuf,
    /// Bytes written so far, for [`MAX_FILE_BYTES`].
    written: u64,
}

/// The most a process's file keeps. A dev server left running for days is the
/// case the buffer's own ceiling guards against, and a file without one fills
/// a disk instead; past this the file stays what it was, and the last of what
/// the process wrote is still the buffer's for `readOutput`.
pub const MAX_FILE_BYTES: u64 = 32 * 1024 * 1024;

/// Opens a new file for a background process's output, or `None` when it
/// could not be — the process then runs as it did, and nothing points at a
/// file that is not there.
pub fn open() -> Option<Stream> {
    static N: AtomicU32 = AtomicU32::new(0);
    let dir = app_dir::ensure().ok()?.join(DIR);
    fs::create_dir_all(&dir).ok()?;
    prune(&dir);

    let millis = SystemTime::now().duration_since(UNIX_EPOCH).ok()?.as_millis();
    // Its own prefix: `create_new` would refuse a name a `save` of the same
    // millisecond took.
    let path = dir.join(format!("process-{millis}-{}-{}.log", std::process::id(), N.fetch_add(1, Ordering::Relaxed)));
    let mut options = fs::OpenOptions::new();
    options.create_new(true).append(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let file = options.open(&path).ok()?;
    Some(Stream { file, path, written: 0 })
}

impl Stream {
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Appends what a process wrote, up to [`MAX_FILE_BYTES`] and never into
    /// the middle of a character. A failure is dropped: the output is in the
    /// buffer as well, and a process never fails for a file.
    pub fn write(&mut self, text: &str) {
        let room = MAX_FILE_BYTES.saturating_sub(self.written) as usize;
        let mut fits = text.len().min(room);
        while !text.is_char_boundary(fits) {
            fits -= 1;
        }
        if fits == 0 {
            return;
        }
        if self.file.write_all(text[..fits].as_bytes()).is_ok() {
            self.written += fits as u64;
        }
    }
}

fn prune(dir: &std::path::Path) {
    let Ok(entries) = fs::read_dir(dir) else { return };
    let now = SystemTime::now();
    for entry in entries.flatten() {
        let old = entry
            .metadata()
            .and_then(|m| m.modified())
            .is_ok_and(|modified| now.duration_since(modified).is_ok_and(|age| age > RETENTION));
        if old {
            let _ = fs::remove_file(entry.path());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::with_app_dir;

    #[test]
    fn both_streams_are_kept_whole_and_labelled() {
        with_app_dir("cmd-out-save", || {
            let path = save("out\n", "err\n").expect("saved");
            assert_eq!(fs::read_to_string(&path).unwrap(), "--- stdout ---\nout\n\n--- stderr ---\nerr\n");
            let lone = save("only\n", "").expect("saved");
            assert_eq!(fs::read_to_string(&lone).unwrap(), "only\n");
            assert_ne!(path, lone, "each save is its own file");
        });
    }

    #[test]
    fn output_filter_answer_is_withheld_if_the_log_cannot_be_written() {
        with_app_dir("cmd-out-write-error", || {
            let answer = save_for("original", "", |path| {
                // A directory at the exact destination makes the final rename fail.
                fs::create_dir_all(path).unwrap();
                Some("shorter")
            });
            assert!(answer.is_none());
        });
    }

    #[test]
    fn files_past_retention_go_on_the_next_save() {
        with_app_dir("cmd-out-retention", || {
            let old = save("old", "").expect("saved");
            let recent = save("recent", "").expect("saved");
            let past = SystemTime::now() - RETENTION - Duration::from_secs(60);
            fs::File::options().write(true).open(&old).unwrap().set_modified(past).unwrap();

            save("new", "").expect("saved");

            assert!(!old.exists(), "past retention");
            assert!(recent.exists(), "within retention");
        });
    }

    #[test]
    fn a_stream_keeps_what_is_written_to_it_as_it_comes() {
        with_app_dir("cmd-out-stream", || {
            let old = save("old", "").expect("saved");
            let past = SystemTime::now() - RETENTION - Duration::from_secs(60);
            fs::File::options().write(true).open(&old).unwrap().set_modified(past).unwrap();

            let mut stream = open().expect("opened");
            stream.write("one\n");
            stream.write("two\n");

            assert_eq!(fs::read_to_string(stream.path()).unwrap(), "one\ntwo\n");
            assert!(!old.exists(), "opening prunes as saving does");
        });
    }

    /// A process writing for days must not fill a disk: the file stops at the
    /// ceiling, on a character boundary, and the last of it stays the
    /// buffer's for `readOutput`.
    #[test]
    fn a_stream_stops_at_the_ceiling() {
        with_app_dir("cmd-out-cap", || {
            let mut stream = open().expect("opened");
            stream.write(&"x".repeat(MAX_FILE_BYTES as usize - 1));
            stream.write("ééé");
            stream.write("past the end\n");

            let kept = fs::read(stream.path()).unwrap();
            assert_eq!(kept.len() as u64, MAX_FILE_BYTES, "cut on a character boundary, at the ceiling");
            assert!(std::str::from_utf8(&kept).is_ok(), "no half a character");
        });
    }
}

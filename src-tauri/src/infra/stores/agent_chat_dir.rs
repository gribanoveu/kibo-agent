//! Working directories of agent chats without an open project folder:
//! `<app_dir>/agent-chats/<chat_id>`. Each folderless chat gets its own
//! directory here on its first turn, used as the root of its `ToolScope` and
//! written into `chats.workspace` like any other checkout's path.
//!
//! Unlike project folders these never join the open-folder registry (`open`):
//! they belong to the app itself, and are removed only when their chat is
//! deleted (or by hand outside the app).

use std::fs;
use std::path::{Path, PathBuf};

use crate::domain::workspace::workspace::WorkspaceError;
use crate::infra::paths::canonicalize_plain;

const DIR_NAME: &str = "agent-chats";

fn cannot_open(path: &Path, reason: impl std::fmt::Display) -> WorkspaceError {
    WorkspaceError::CannotOpen { path: path.display().to_string(), reason: reason.to_string() }
}

/// The rule of `prototype_store::chat_dir`: one plain segment of ASCII
/// letters, digits, `-` and `_`, at most 64 characters. `.` and `..` are out
/// by the alphabet alone, as are separators and Windows' `/` escapes.
fn valid_chat_id(chat_id: &str) -> bool {
    !chat_id.is_empty()
        && chat_id.len() <= 64
        && chat_id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn narrow_permissions(dir: &Path) -> Result<(), WorkspaceError> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(dir, fs::Permissions::from_mode(0o700)).map_err(|e| cannot_open(dir, e))?;
    }
    let _ = dir;
    Ok(())
}

/// `<app_dir>/agent-chats`, created and narrowed to owner-only, canonicalized
/// (`dunce`, so a symlinked `app_dir` compares equal to what `ensure` returns).
pub fn root_dir() -> Result<PathBuf, WorkspaceError> {
    let base = crate::infra::app_dir::ensure().map_err(|reason| WorkspaceError::CannotOpen {
        path: DIR_NAME.to_string(),
        reason,
    })?;
    let dir = base.join(DIR_NAME);
    // A symlinked `agent-chats` would be followed by `create_dir_all` and
    // `set_permissions` (narrowing its target to 0o700), and sessions under the
    // canonical target would stop matching `is_session_path`. Refuse it, as
    // `ensure` refuses a symlinked chat slot.
    if fs::symlink_metadata(&dir).map(|m| m.file_type().is_symlink()).unwrap_or(false) {
        return Err(cannot_open(&dir, "agent-chats does not resolve to itself"));
    }
    fs::create_dir_all(&dir).map_err(|e| cannot_open(&dir, e))?;
    narrow_permissions(&dir)?;
    canonicalize_plain(&dir).map_err(|e| cannot_open(&dir, e))
}

/// `<agent-chats>/<chat_id>` after validating `chat_id`, without creating it
/// on disk — for prompt measurement before a draft's first turn (decision 2:
/// folders appear on the first turn, not on opening a draft).
pub fn path_for(chat_id: &str) -> Result<PathBuf, WorkspaceError> {
    if !valid_chat_id(chat_id) {
        return Err(WorkspaceError::CannotUse {
            path: chat_id.to_string(),
            reason: "not a plain chat id".to_string(),
        });
    }
    Ok(root_dir()?.join(chat_id))
}

/// `<app_dir>/agent-chats/<chat_id>` created (and `0o700` on Unix), returning
/// its canonical path. Reuses an existing one; recreates one wiped from outside.
pub fn ensure(chat_id: &str) -> Result<PathBuf, WorkspaceError> {
    if !valid_chat_id(chat_id) {
        return Err(WorkspaceError::CannotUse {
            path: chat_id.to_string(),
            reason: "not a plain chat id".to_string(),
        });
    }
    let root = root_dir()?;
    let dir = root.join(chat_id);
    // A regular file at `dir` makes `create_dir_all` fail; a symlink placed at
    // `<root>/<chat_id>` resolves to somewhere other than itself — checked
    // before `set_permissions`, which follows links, so another chat's folder
    // or an outside target is never narrowed to 0o700 or handed back as ours.
    fs::create_dir_all(&dir).map_err(|e| cannot_open(&dir, e))?;
    let canonical = canonicalize_plain(&dir).map_err(|e| cannot_open(&dir, e))?;
    if canonical != dir {
        return Err(cannot_open(&dir, "session path does not resolve to itself"));
    }
    narrow_permissions(&dir)?;
    Ok(canonical)
}

/// A lexical check on a path that need not exist yet (nor even have its
/// `agent-chats` parent on disk yet): direct child of the canonical
/// `<app_dir>/agent-chats` under a valid chat id.
pub fn is_session_path(path: &Path) -> bool {
    let Some(base) = crate::infra::app_dir::dir().ok().and_then(|p| canonicalize_plain(&p).ok()) else { return false };
    path.parent() == Some(base.join(DIR_NAME).as_path())
        && path.file_name().and_then(|name| name.to_str()).is_some_and(valid_chat_id)
}

/// True for an existing directory that resolves to an
/// `<app_dir>/agent-chats/<chat_id>` directly. Canonicalization runs first, so
/// a symlink inside `agent-chats` pointing elsewhere is rejected.
pub fn is_session_dir(path: &Path) -> bool {
    match canonicalize_plain(path) {
        Ok(canonical) => canonical.is_dir() && is_session_path(&canonical),
        Err(_) => false,
    }
}

/// Removes `<app_dir>/agent-chats/<chat_id>` and only that: the directory is
/// built from `root_dir` and the validated id, never from a stored `workspace`
/// string. A missing folder is not an error.
pub fn remove(chat_id: &str) -> Result<(), WorkspaceError> {
    if !valid_chat_id(chat_id) {
        return Err(WorkspaceError::CannotUse {
            path: chat_id.to_string(),
            reason: "not a plain chat id".to_string(),
        });
    }
    let dir = root_dir()?.join(chat_id);
    match fs::symlink_metadata(&dir) {
        Ok(meta) if meta.file_type().is_symlink() => {
            fs::remove_file(&dir).map_err(|e| cannot_open(&dir, e))
        }
        Ok(meta) if meta.is_dir() => fs::remove_dir_all(&dir).map_err(|e| cannot_open(&dir, e)),
        Ok(_) => fs::remove_file(&dir).map_err(|e| cannot_open(&dir, e)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(cannot_open(&dir, e)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::{temp_dir, with_app_dir};

    #[test]
    fn ensures_only_direct_owner_only_session_folders() {
        with_app_dir("agent-chat-dir-basic", || {
            let first = ensure("c1").unwrap();
            assert_eq!(first.parent().unwrap(), root_dir().unwrap());
            assert_eq!(first.file_name().and_then(|s| s.to_str()), Some("c1"));
            assert_eq!(ensure("c1").unwrap(), first, "idempotent");
            assert_ne!(ensure("c2").unwrap(), first);
            assert!(is_session_dir(&first));
            assert!(is_session_path(&first));

            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                // Widen by hand — `ensure` narrows both back to 0o700.
                fs::set_permissions(first.parent().unwrap(), fs::Permissions::from_mode(0o755)).unwrap();
                fs::set_permissions(&first, fs::Permissions::from_mode(0o755)).unwrap();
                ensure("c1").unwrap();
                assert_eq!(fs::metadata(first.parent().unwrap()).unwrap().permissions().mode() & 0o777, 0o700);
                assert_eq!(fs::metadata(&first).unwrap().permissions().mode() & 0o777, 0o700);
            }
        });
    }

    #[test]
    fn rejects_unsafe_chat_ids_without_touching_disk() {
        with_app_dir("agent-chat-dir-ids", || {
            for bad in ["", ".", "..", "a/b", "a\\b", "../escape", &"a".repeat(65), "кон"] {
                assert!(ensure(bad).is_err(), "{bad:?} must be refused");
                assert!(remove(bad).is_err(), "remove {bad:?} must be refused");
            }
            assert!(!is_session_path(&root_dir().unwrap().join("..")), "`..` is never a chat id");
            assert!(!root_dir().unwrap().join("../escape").exists());
        });
    }

    #[test]
    fn session_dir_recognition_is_strict_about_place_and_symlinks() {
        with_app_dir("agent-chat-dir-check", || {
            let mine = ensure("c1").unwrap();
            let root = root_dir().unwrap();

            // A sibling named `agent-chats-x` shares the string prefix only.
            let sibling = root.parent().unwrap().join("agent-chats-x").join("c1");
            fs::create_dir_all(&sibling).unwrap();
            assert!(!is_session_dir(&sibling), "agent-chats-x is not agent-chats");

            // A nested folder is not a chat's own folder either.
            let nested = mine.join("sub");
            fs::create_dir_all(&nested).unwrap();
            assert!(!is_session_dir(&nested));

            // A missing folder is not a session dir, but its expected place is.
            let missing = root.join("missing-chat");
            assert!(!is_session_dir(&missing));
            assert!(is_session_path(&missing));

            #[cfg(unix)]
            {
                // A symlink inside `agent-chats` pointing outside it is not admitted.
                let outside = temp_dir("agent-chat-outside");
                let link = root.join("link-out");
                std::os::unix::fs::symlink(&outside, &link).unwrap();
                assert!(!is_session_dir(&link), "symlink out of agent-chats must not pass");
            }
        });
    }

    #[test]
    fn ensure_refuses_symlinks_and_files_at_the_chat_id() {
        with_app_dir("agent-chat-ensure-symlink", || {
            let root = root_dir().unwrap();
            let other = ensure("real-other").unwrap();
            let outside = temp_dir("agent-chat-ensure-outside");

            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(&outside, fs::Permissions::from_mode(0o755)).unwrap();
                std::os::unix::fs::symlink(&other, root.join("link-to-other")).unwrap();
                std::os::unix::fs::symlink(&outside, root.join("link-out")).unwrap();
            }
            let stray_file = root.join("plain-file");
            fs::write(&stray_file, "not a dir").unwrap();

            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                // The symlink fixtures above are unix-only: on Windows the link
                // does not exist, so `ensure` would create a real folder and pass.
                assert!(ensure("link-to-other").is_err(), "a symlink to another chat's folder is refused");
                assert!(ensure("link-out").is_err(), "a symlink out of agent-chats is refused");
                assert!(!is_session_dir(&root.join("link-out")));
                let mode = fs::metadata(&outside).unwrap().permissions().mode() & 0o777;
                assert_eq!(mode, 0o755, "the outside target's permissions were never narrowed");
            }
            assert!(ensure("plain-file").is_err(), "a regular file at the session path is refused");
            assert!(!is_session_dir(&stray_file), "a regular file is not a session dir");
            assert!(ensure("real-other").is_ok(), "the other chat's folder is untouched");
        });
    }

    #[cfg(unix)]
    #[test]
    fn root_dir_refuses_a_symlinked_agent_chats() {
        use std::os::unix::fs::PermissionsExt;
        with_app_dir("agent-chat-root-symlink", || {
            let base = crate::infra::app_dir::ensure().unwrap();
            let outside = temp_dir("agent-chat-root-symlink-target");
            fs::set_permissions(&outside, fs::Permissions::from_mode(0o755)).unwrap();
            std::os::unix::fs::symlink(&outside, base.join(DIR_NAME)).unwrap();

            assert!(root_dir().is_err(), "a symlinked agent-chats is refused");
            assert!(ensure("c1").is_err(), "no session folder under a symlinked root");
            assert_eq!(
                fs::metadata(&outside).unwrap().permissions().mode() & 0o777,
                0o755,
                "the symlink target's permissions were never narrowed"
            );
            assert!(outside.read_dir().unwrap().next().is_none(), "nothing was created in the target");
        });
    }

    #[test]
    fn session_path_survives_removal_of_the_whole_agent_chats_root() {
        with_app_dir("agent-chat-whole-root-wiped", || {
            let session = ensure("c1").unwrap();
            let root = root_dir().unwrap();
            fs::remove_dir_all(&root).unwrap();
            assert!(is_session_path(&session), "lexical place still matches without agent-chats on disk");
            assert!(!is_session_dir(&session));
            assert_eq!(ensure("c1").unwrap(), session, "ensure recreates both root and session folder");
            assert!(session.is_dir());
        });
    }

    #[test]
    fn canonicalizes_a_symlinked_app_dir() {
        use crate::infra::app_dir::test_support;
        let _guard = test_support::lock();
        let previous = crate::infra::app_dir::dir().ok();
        let real = temp_dir("agent-chat-real-app-dir");
        let parent = temp_dir("agent-chat-symlink-parent");
        let link = parent.join("app-dir-link");
        #[cfg(unix)]
        let made = std::os::unix::fs::symlink(&real, &link);
        #[cfg(windows)]
        let made = std::os::windows::fs::symlink_dir(&real, &link);
        #[cfg(not(any(unix, windows)))]
        let made: std::io::Result<()> = Ok(());
        if made.is_err() {
            // Windows CI without symlink privilege cannot make the fixture.
            return;
        }
        test_support::install(link);

        let session = ensure("c1").unwrap();
        assert!(session.starts_with(canonicalize_plain(&real).unwrap().join(DIR_NAME)));
        assert_eq!(session.parent().unwrap(), root_dir().unwrap());
        assert!(is_session_dir(&session));

        if let Some(prev) = previous {
            test_support::install(prev);
        }
    }

    #[test]
    fn remove_deletes_only_the_named_session_folder() {
        with_app_dir("agent-chat-dir-remove", || {
            let a = ensure("chat-a").unwrap();
            let b = ensure("chat-b").unwrap();
            fs::write(a.join("note.txt"), "hi").unwrap();
            fs::create_dir_all(a.join("sub")).unwrap();

            remove("chat-a").unwrap();
            assert!(!a.exists(), "chat-a's folder is gone");
            assert!(b.exists(), "sibling folder stays");
            assert!(is_session_path(&a), "a removed chat's path still names its session slot");
            assert!(!is_session_dir(&a), "but a removed folder is not an existing session dir");
            remove("chat-a").unwrap(); // missing is a no-op

            #[cfg(unix)]
            {
                let outside = temp_dir("agent-chat-remove-outside");
                fs::write(outside.join("keep.txt"), "keep").unwrap();
                let link = root_dir().unwrap().join("chat-link");
                std::os::unix::fs::symlink(&outside, &link).unwrap();
                remove("chat-link").unwrap();
                assert!(!link.exists(), "symlink itself removed");
                assert!(outside.join("keep.txt").exists(), "removing a symlink never deletes its target");
            }
        });
    }
}

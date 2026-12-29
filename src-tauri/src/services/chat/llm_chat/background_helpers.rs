//! Helpers that outlive the call that started them: `explore` with
//! `background`. A run lives on a thread of its own, and the folder it reads
//! stays busy until that thread ends — it is no turn, so nothing else would
//! stop a folder being closed or switched under it.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};

use crate::services::agents::wake::Wake;

/// The folders the background helpers read.
#[derive(Default)]
pub struct BackgroundHelpers {
    roots: Arc<Mutex<Vec<PathBuf>>>,
    /// Told when one of them ends, if the app has a way to wake a chat.
    wake: Option<Arc<Wake>>,
}

impl BackgroundHelpers {
    pub fn new(wake: Option<Arc<Wake>>) -> Self {
        Self { roots: Arc::default(), wake }
    }

    /// The executor a finished helper is reported to.
    pub(super) fn wake(&self) -> Option<&Arc<Wake>> {
        self.wake.as_ref()
    }

    /// Marks `root` as read by a helper until the returned guard is dropped.
    pub(crate) fn hold(&self, root: PathBuf) -> Held {
        Held::new(Arc::clone(&self.roots), root)
    }

    /// Whether a helper still reads `root` — and, with `around`, a folder
    /// inside or around it: those share its files and git index, as they do
    /// for a turn (`commands::agents::agent_state::root_is_idle`).
    pub fn holds(&self, root: &Path, around: bool) -> bool {
        self.roots
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .iter()
            .any(|held| held == root || (around && (held.starts_with(root) || root.starts_with(held))))
    }
}

/// One helper's hold on its folder.
pub(crate) struct Held {
    roots: Arc<Mutex<Vec<PathBuf>>>,
    root: PathBuf,
}

impl Held {
    fn new(roots: Arc<Mutex<Vec<PathBuf>>>, root: PathBuf) -> Self {
        roots.lock().unwrap_or_else(PoisonError::into_inner).push(root.clone());
        Self { roots, root }
    }
}

impl Drop for Held {
    fn drop(&mut self) {
        let mut roots = self.roots.lock().unwrap_or_else(PoisonError::into_inner);
        // One of possibly several helpers in the same folder.
        if let Some(at) = roots.iter().position(|held| *held == self.root) {
            roots.swap_remove(at);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_held_folder_is_busy_until_its_helper_drops_it() {
        let helpers = BackgroundHelpers::new(None);
        assert!(!helpers.holds(Path::new("/repo"), true));
        let one = helpers.hold(PathBuf::from("/repo"));
        let two = helpers.hold(PathBuf::from("/repo"));
        let other = helpers.hold(PathBuf::from("/other"));
        assert!(helpers.holds(Path::new("/repo"), false));
        assert!(helpers.holds(Path::new("/repo/packages/x"), true), "a folder inside it shares its files");
        assert!(helpers.holds(Path::new("/"), true), "and one around it");
        assert!(!helpers.holds(Path::new("/elsewhere"), true), "an unrelated folder is not held");
        assert!(!helpers.holds(Path::new("/repo/packages/x"), false), "closing the folder around it stops nothing");
        drop(one);
        assert!(helpers.holds(Path::new("/repo"), false), "the second helper still reads it");
        drop(two);
        assert!(!helpers.holds(Path::new("/repo"), true));
        assert!(helpers.holds(Path::new("/other"), false), "and each helper releases its own folder");
        drop(other);
        assert!(!helpers.holds(Path::new("/other"), true));
    }
}

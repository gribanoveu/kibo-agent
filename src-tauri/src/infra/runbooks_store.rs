//! The user's runbooks and style guides on disk: `*.md` in
//! `~/.kibo/runbooks/<shelf>` (under the app directory) — a folder per role, so
//! another role's notes never reach this one. A chat has no folder, so there is
//! no project's set. Read whole each turn: a handful of small files, and one
//! just written is there for the next answer.

use std::fs;
use std::path::PathBuf;

use crate::domain::pages::runbooks::{self, Runbook, Shelf};
use crate::infra::app_dir;

/// Past this a file is not a note someone wrote by hand, and all of it would
/// go into the conversation.
const MAX_FILE_BYTES: u64 = 32 * 1024;

pub fn dir(shelf: Shelf) -> Result<PathBuf, String> {
    Ok(app_dir::dir()?.join("runbooks").join(shelf.name()))
}

/// Every note of a shelf in the folder. A missing folder is none; a file that
/// cannot be read, is too large or is badly named is left out rather than
/// failing the rest.
pub fn own(shelf: Shelf) -> Vec<Runbook> {
    let Ok(read) = dir(shelf).and_then(|dir| fs::read_dir(dir).map_err(|e| e.to_string())) else { return Vec::new() };
    read.filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|path| path.extension().is_some_and(|ext| ext == "md"))
        .filter_map(|path| {
            let meta = fs::metadata(&path).ok()?;
            if !meta.is_file() || meta.len() > MAX_FILE_BYTES {
                return None;
            }
            runbooks::parse(shelf, path.file_stem()?.to_str()?, &fs::read_to_string(&path).ok()?, true)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::with_app_dir;

    #[test]
    fn the_users_folder_is_read_and_what_is_not_a_runbook_is_left_out() {
        with_app_dir("runbooks-own", || {
            assert!(own(Shelf::Kubernetes).is_empty(), "no folder is no runbooks");
            assert!(own(Shelf::Prototype).is_empty(), "no folder is no guides");
            let kube = dir(Shelf::Kubernetes).unwrap();
            fs::create_dir_all(kube.join("folder.md")).unwrap();
            // Beside the role's folder, not in it: someone else's.
            fs::write(kube.parent().unwrap().join("stray.md"), "Sign: not this role's").unwrap();
            fs::write(kube.join("quota.md"), "Sign: pods are not created\nAsk the platform team.").unwrap();
            fs::write(kube.join("notes.txt"), "Sign: not a runbook").unwrap();
            fs::write(kube.join("Bad Name.md"), "Sign: badly named").unwrap();
            fs::write(kube.join("huge.md"), "x".repeat(MAX_FILE_BYTES as usize + 1)).unwrap();
            let read = own(Shelf::Kubernetes);
            assert_eq!(read.len(), 1, "{read:?}");
            assert_eq!((read[0].name.as_str(), read[0].own, read[0].text.as_str()), ("quota", true, "Sign: pods are not created\nAsk the platform team."));
            // The other shelf has its own folder and its own cue marker.
            assert!(own(Shelf::Prototype).is_empty(), "the kubernetes folder is not the guide shelf");
            let guides = dir(Shelf::Prototype).unwrap();
            fs::create_dir_all(&guides).unwrap();
            fs::write(guides.join("landing.md"), "# Landing\n\nWhen: our landing page\nDo this.").unwrap();
            let read = own(Shelf::Prototype);
            assert_eq!(read.len(), 1, "{read:?}");
            assert_eq!((read[0].name.as_str(), read[0].when.as_str(), read[0].own), ("landing", "our landing page", true));
        });
    }
}

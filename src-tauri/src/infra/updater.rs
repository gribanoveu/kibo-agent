//! The updater plugin behind the service's ports (`docs/71-auto-update.md`,
//! AU-2). The plugin's check and download are async; here they are run to
//! completion on the blocking thread a command gives them, so the service
//! stays sync like the rest of the app's I/O.
//!
//! How the plugin is reached is the composition root's to say: `infra/` may
//! not name the app handle (`architecture.rs`), so `lib.rs` hands over a
//! factory that builds the updater from the running app.
//!
//! The plugin's own [`Update`] — its URL and the signature to verify against —
//! is what download and install act on. It is kept from the check that found
//! it: the service asks for the release its state is about, and that release
//! is the one this holds, since the check is the only writer.

use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use tauri_plugin_updater::{Update, Updater};

use crate::domain::ui::updates::{AvailableUpdate, UpdateError, UpdateSource};

/// Builds the configured updater, or says why it cannot — a missing `pubkey`
/// is the usual reason, and a build of `main` before the key was added.
pub type UpdaterFactory = Arc<dyn Fn() -> Result<Updater, tauri_plugin_updater::Error> + Send + Sync>;

pub struct Plugin {
    make: UpdaterFactory,
    /// The release the last check found. Taken while a download runs — the
    /// manifest is not fetched per chunk — and put back after it, because the
    /// install needs the same value.
    found: Mutex<Option<Update>>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The plugin's failure as the window shows it. The plugin writes its messages
/// as markdown for its own dialog — a network one is wrapped in backticks
/// (`Error::Network` is "`{0}`") — and the notice bar draws plain text, so the
/// backticks are dropped rather than shown around the words.
fn said(error: tauri_plugin_updater::Error) -> String {
    error.to_string().replace('`', "")
}

/// What the manifest says about a release beyond what the plugin needs: the
/// size the button names before the download, the release page behind
/// "What's new".
fn describe(update: &Update) -> AvailableUpdate {
    described(&update.version, update.body.as_deref(), update.download_url.as_str(), &update.raw_json)
}

/// The manifest's own fields, as `docs/71-auto-update.md` decision 5 and 11
/// put them there: a size per platform, one release page for all of them. The
/// platform is the block the plugin itself chose — found by the URL it will
/// download — because `Update::target` is the bare OS (`darwin`), while the
/// manifest keys are `darwin-aarch64`.
fn described(version: &str, body: Option<&str>, download: &str, raw: &serde_json::Value) -> AvailableUpdate {
    let platform = raw
        .get("platforms")
        .and_then(serde_json::Value::as_object)
        .and_then(|platforms| platforms.values().find(|platform| platform.get("url").and_then(serde_json::Value::as_str) == Some(download)));
    AvailableUpdate {
        version: version.to_string(),
        notes: body.map(str::to_string),
        notes_ru: raw.get("notesRu").and_then(serde_json::Value::as_str).filter(|text| !text.is_empty()).map(str::to_string),
        size: platform.and_then(|platform| platform.get("size")).and_then(serde_json::Value::as_u64),
        link: raw.get("link").and_then(serde_json::Value::as_str).map(str::to_string),
    }
}

impl Plugin {
    pub fn new(make: UpdaterFactory) -> Self {
        Self { make, found: Mutex::new(None) }
    }
}

impl UpdateSource for Plugin {
    fn check(&self) -> Result<Option<AvailableUpdate>, UpdateError> {
        let updater = (self.make)().map_err(|e| UpdateError::Check(said(e)))?;
        let found = tauri::async_runtime::block_on(updater.check()).map_err(|e| UpdateError::Check(said(e)))?;
        match found {
            Some(update) => {
                let available = describe(&update);
                *lock(&self.found) = Some(update);
                Ok(Some(available))
            }
            None => {
                *lock(&self.found) = None;
                Ok(None)
            }
        }
    }

    fn download(&self, _update: &AvailableUpdate, progress: &mut dyn FnMut(u64, Option<u64>)) -> Result<Vec<u8>, UpdateError> {
        let found = lock(&self.found)
            .take()
            .ok_or_else(|| UpdateError::Download("there is no checked release to download".to_string()))?;
        let bytes = tauri::async_runtime::block_on(found.download(
            |chunk, total| progress(chunk as u64, total),
            || {},
        ))
        .map_err(|e| UpdateError::Download(said(e)));
        // Borrowed by the download, so it survives it: the install needs it.
        *lock(&self.found) = Some(found);
        bytes
    }

    fn install(&self, _update: &AvailableUpdate, bytes: Vec<u8>) -> Result<(), UpdateError> {
        let found = lock(&self.found)
            .take()
            .ok_or_else(|| UpdateError::Install("there is no checked release to install".to_string()))?;
        // macOS swaps the bundle in place; Windows runs the installer and the
        // app exits from under this call.
        let installed = found.install(bytes).map_err(|e| UpdateError::Install(said(e)));
        // A failure keeps the release, as a failed download does: the service's
        // state still names it, and "Try again" must have something to ask.
        if installed.is_err() {
            *lock(&self.found) = Some(found);
        }
        installed
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn manifest() -> serde_json::Value {
        serde_json::json!({
            "version": "0.17.0",
            "notes": "- Something new",
            "notesRu": "- Что-то новое",
            "link": "https://github.com/gribanoveu/kibo-agent/releases/tag/v0.17.0",
            "platforms": {
                "darwin-aarch64": { "url": "https://example.test/app.tar.gz", "signature": "sig", "size": 368628668 },
                "windows-x86_64": { "url": "https://example.test/setup.exe", "signature": "sig2" },
            }
        })
    }

    /// The button's size and "What's new" come from the manifest's own places:
    /// the size of the block whose URL is downloaded, one release page for all
    /// of them.
    #[test]
    fn the_size_is_this_platforms_and_the_link_is_the_releases() {
        let described = described("0.17.0", Some("- Something new"), "https://example.test/app.tar.gz", &manifest());
        assert_eq!(described.size, Some(368628668));
        assert_eq!(described.link.as_deref(), Some("https://github.com/gribanoveu/kibo-agent/releases/tag/v0.17.0"));
        assert_eq!(described.notes.as_deref(), Some("- Something new"));
        assert_eq!(described.notes_ru.as_deref(), Some("- Что-то новое"));
    }

    /// A platform with no size, or a URL the manifest does not hold, is a
    /// release that still downloads — the button just names no number.
    #[test]
    fn a_platform_without_a_size_has_none() {
        let windows = described("0.17.0", None, "https://example.test/setup.exe", &manifest());
        assert_eq!(windows.size, None);
        assert_eq!(windows.notes, None);
        let other = described("0.17.0", None, "https://example.test/unknown", &manifest());
        assert_eq!(other.size, None);
        // The release page is not a platform's, so it survives the miss.
        assert!(other.link.is_some());
    }

    /// A release that wrote one announcement only carries no Russian one:
    /// the window falls back to the English text rather than to nothing.
    #[test]
    fn a_release_with_one_announcement_has_no_russian() {
        let mut raw = manifest();
        raw.as_object_mut().unwrap().remove("notesRu");
        let one = described("0.17.0", Some("- Something new"), "https://example.test/app.tar.gz", &raw);
        assert_eq!(one.notes.as_deref(), Some("- Something new"));
        assert_eq!(one.notes_ru, None);
        // An empty one is no announcement either.
        raw["notesRu"] = serde_json::json!("");
        assert_eq!(described("0.17.0", None, "https://example.test/app.tar.gz", &raw).notes_ru, None);
    }

    /// A plugin message reaches the window as plain text: its markdown is its
    /// own dialog's, and the notice bar would show the backticks as words
    /// (`Download request failed with status: 404 Not Found` is how v0.17.0's
    /// missing asset read).
    #[test]
    fn a_plugins_message_is_plain_text() {
        assert_eq!(
            said(tauri_plugin_updater::Error::Network("Download request failed with status: 404 Not Found".to_string())),
            "Download request failed with status: 404 Not Found"
        );
        // Emphasis of its own goes the same way: the words, not the markup.
        assert_eq!(
            said(tauri_plugin_updater::Error::TargetNotFound("darwin-x86_64".to_string())),
            "the platform darwin-x86_64 was not found in the response platforms object"
        );
    }

    /// Download and install act only on what the check found: without it — a
    /// service whose state outlived its check — they refuse rather than fetch
    /// or replace something nobody offered.
    #[test]
    fn nothing_is_downloaded_or_installed_without_a_found_release() {
        let plugin = Plugin::new(Arc::new(|| Err(tauri_plugin_updater::Error::EmptyEndpoints)));
        let update = AvailableUpdate { version: "0.17.0".to_string(), notes: None, notes_ru: None, size: None, link: None };
        let mut progress = |_: u64, _: Option<u64>| {};
        match plugin.download(&update, &mut progress) {
            Err(UpdateError::Download(reason)) => assert!(reason.contains("no checked release"), "{reason}"),
            other => panic!("a download without a found release: {other:?}"),
        }
        match plugin.install(&update, vec![1, 2, 3]) {
            Err(UpdateError::Install(reason)) => assert!(reason.contains("no checked release"), "{reason}"),
            other => panic!("an install without a found release: {other:?}"),
        }
    }
}

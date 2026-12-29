//! Whether a newer release exists, what the manifest says about it, and the
//! one state the window shows (`docs/71-auto-update.md`, AU-1). Pure: the
//! endpoint and the installer are ports ([`UpdateSource`]), so the service's
//! rules are tested without a network or a replaced bundle.

use std::sync::Arc;
use std::time::Duration;

use serde::Serialize;
use thiserror::Error;

use crate::domain::ui::ui_error::UiError;
use crate::domain::ui::ui_text::UiText;

/// How often a running app asks the endpoint: the check is a few hundred
/// bytes, but a start is the moment the app is least welcome to add more.
pub const CHECK_EVERY: Duration = Duration::from_secs(6 * 60 * 60);

/// A release the endpoint offers and the running app does not have.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AvailableUpdate {
    /// The version as the manifest spells it, `0.17.0` or `v0.17.0`.
    pub version: String,
    /// The announcement — the release body, short by `docs/71-auto-update.md`
    /// decision 11. `None` for a manifest that carries none.
    pub notes: Option<String>,
    /// The same announcement in Russian, when the release wrote one: the
    /// window shows it in a Russian interface and falls back to `notes`.
    pub notes_ru: Option<String>,
    /// The artifact's size, when the manifest says — the button names it
    /// before the user agrees to the download.
    pub size: Option<u64>,
    /// The release page, when the manifest links one.
    pub link: Option<String>,
}

/// What the window draws in the strip under the chat head: one state,
/// replaced whole, so a lost event costs nothing.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum UpdateState {
    /// Nothing newer, or nobody has asked yet.
    #[default]
    Idle,
    Checking,
    Available {
        update: AvailableUpdate,
    },
    Downloading {
        update: AvailableUpdate,
        received: u64,
        total: Option<u64>,
    },
    /// Downloaded and verified; the restart is the user's to press.
    Ready {
        update: AvailableUpdate,
    },
    /// Replacing the bundle — a moment the window has nothing to add to.
    Installing,
    /// The failure, with the version it was about when there was one: a failed
    /// download keeps it, so "Try again" downloads the same release again.
    Failed {
        update: Option<AvailableUpdate>,
        error: UiError,
    },
}

impl UpdateState {
    /// The version the state is about, for the line that is left after a
    /// failure and for the tests.
    pub fn version(&self) -> Option<&str> {
        match self {
            Self::Idle | Self::Checking | Self::Installing => None,
            Self::Available { update } | Self::Downloading { update, .. } | Self::Ready { update } => Some(&update.version),
            Self::Failed { update, .. } => update.as_ref().map(|update| update.version.as_str()),
        }
    }

    /// A download or an install is under way: a check now would throw away
    /// what the user asked for.
    pub fn busy(&self) -> bool {
        matches!(self, Self::Downloading { .. } | Self::Ready { .. } | Self::Installing)
    }
}

/// Where the endpoint and the installer are, as the service needs them: the
/// updater plugin in `infra/updater.rs`, a script in the service's tests.
pub trait UpdateSource: Send + Sync {
    /// The release the endpoint offers, when it is newer than the running app.
    fn check(&self) -> Result<Option<AvailableUpdate>, UpdateError>;
    /// Downloads `update`, verifies it against the manifest's signature, and
    /// reports each chunk with the total when the answer said it.
    fn download(&self, update: &AvailableUpdate, progress: &mut dyn FnMut(u64, Option<u64>)) -> Result<Vec<u8>, UpdateError>;
    /// Installs what [`UpdateSource::download`] gave. macOS swaps the bundle,
    /// Windows runs the installer and the app exits; the caller restarts.
    fn install(&self, update: &AvailableUpdate, bytes: Vec<u8>) -> Result<(), UpdateError>;
}

/// What the window hears: the whole state, and nothing else on the channel.
pub type UpdateEventSink = Arc<dyn Fn(UpdateState) + Send + Sync>;

#[derive(Debug, Clone, Error, PartialEq, Eq)]
pub enum UpdateError {
    /// The endpoint did not answer, or answered with something unreadable.
    #[error("could not check for updates: {0}")]
    Check(String),
    #[error("the update did not download: {0}")]
    Download(String),
    #[error("the update did not install: {0}")]
    Install(String),
    /// Install was asked for with nothing downloaded — a race with the
    /// window, a restart of the app's own state, or a failure already said.
    #[error("there is nothing downloaded to install")]
    NothingDownloaded,
}

impl UiText for UpdateError {
    fn code(&self) -> &'static str {
        match self {
            Self::Check(_) => "updates.check",
            Self::Download(_) => "updates.download",
            Self::Install(_) => "updates.install",
            Self::NothingDownloaded => "updates.nothing_downloaded",
        }
    }

    fn params(&self) -> Vec<(&'static str, String)> {
        match self {
            Self::Check(reason) | Self::Download(reason) | Self::Install(reason) => crate::domain::ui::ui_text::reason(reason),
            Self::NothingDownloaded => Vec::new(),
        }
    }
}

impl UpdateError {
    /// One of each, for the catalog test and the completeness test beside it.
    pub fn ui_samples() -> Vec<Self> {
        vec![
            Self::Check("no route to host".to_string()),
            Self::Download("the signature did not verify".to_string()),
            Self::Install("the bundle could not be replaced".to_string()),
            Self::NothingDownloaded,
        ]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// What crosses the IPC is what `src/lib/window/updates.ts` reads: the tag `state`
    /// with camelCase variants, and `notesRu` beside `notes`. Nothing else holds
    /// this pair — the window's tests mock the module, and a lost `rename_all`
    /// would hide the strip and the Russian announcement with every test green.
    #[test]
    fn the_window_reads_the_names_the_domain_writes() {
        let offered = serde_json::to_value(update()).unwrap();
        assert_eq!(offered["version"], "0.17.0");
        assert_eq!(offered["notesRu"], "- Что нового");
        assert_eq!(offered["size"], 1024);
        assert_eq!(offered["link"], "https://example.test/releases/v0.17.0");

        let available = serde_json::to_value(UpdateState::Available { update: update() }).unwrap();
        assert_eq!(available["state"], "available");
        assert_eq!(available["update"]["notesRu"], "- Что нового");

        let downloading =
            serde_json::to_value(UpdateState::Downloading { update: update(), received: 5, total: Some(10) }).unwrap();
        assert_eq!(downloading["state"], "downloading");
        assert_eq!(downloading["received"], 5);
        assert_eq!(downloading["total"], 10);

        assert_eq!(serde_json::to_value(UpdateState::Ready { update: update() }).unwrap()["state"], "ready");
        for state in [UpdateState::Idle, UpdateState::Checking, UpdateState::Installing] {
            let written = serde_json::to_value(&state).unwrap();
            assert!(written.get("state").and_then(|value| value.as_str()).is_some(), "{state:?} → {written}");
        }

        let failed = serde_json::to_value(UpdateState::Failed {
            update: Some(update()),
            error: UiError::of(&UpdateError::NothingDownloaded),
        })
        .unwrap();
        assert_eq!(failed["state"], "failed");
        assert_eq!(failed["error"]["code"], "updates.nothing_downloaded");
        assert_eq!(failed["update"]["version"], "0.17.0");
    }

    fn update() -> AvailableUpdate {
        AvailableUpdate {
            version: "0.17.0".to_string(),
            notes: Some("- What's new".to_string()),
            notes_ru: Some("- Что нового".to_string()),
            size: Some(1024),
            link: Some("https://example.test/releases/v0.17.0".to_string()),
        }
    }

    /// A download or an install is under way: a check must not replace it.
    #[test]
    fn a_busy_state_is_not_idle() {
        let update = update();
        assert!(UpdateState::Downloading { update: update.clone(), received: 0, total: Some(1024) }.busy());
        assert!(UpdateState::Ready { update: update.clone() }.busy());
        assert!(UpdateState::Installing.busy());
        assert!(!UpdateState::Idle.busy());
        assert!(!UpdateState::Checking.busy());
        assert!(!UpdateState::Available { update }.busy());
    }

    /// The version survives a failure that was about one — that is what lets
    /// the strip say which release could not be downloaded.
    #[test]
    fn a_failure_says_which_version_it_was_about() {
        let update = update();
        let failed = UpdateState::Failed {
            update: Some(update),
            error: UiError::of(&UpdateError::Download("timeout".to_string())),
        };
        assert_eq!(failed.version(), Some("0.17.0"));
        let failed = UpdateState::Failed { update: None, error: UiError::of(&UpdateError::Check("no route".to_string())) };
        assert_eq!(failed.version(), None);
    }
}

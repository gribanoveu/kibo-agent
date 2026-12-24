//! What the window reports when its own code fails: an uncaught error, a
//! rejection nobody handled, a render that threw — the file is
//! `~/.kibo/logs/frontend.log`, always on (`domain::frontend_log`).
//!
//! Best effort: the window has already lost its interface when it calls this,
//! so a log that cannot be written is the app's plumbing failing and changes
//! nothing for the user — `UiError::internal`, not a text the screen offers.

use crate::domain::frontend_log::FrontendError;
use crate::domain::ui_error::UiError;
use crate::infra::frontend_log;

use super::blocking;

#[tauri::command]
pub async fn frontend_log_append(error: FrontendError) -> Result<(), UiError> {
    blocking(move || frontend_log::append(&error).map_err(UiError::internal)).await
}

/// The file above, for the error screen to name so the user can open it.
#[tauri::command]
pub async fn frontend_log_path() -> Result<String, UiError> {
    blocking(|| frontend_log::path().map(|path| path.display().to_string()).map_err(UiError::internal)).await
}

//! The failures the app keeps for afterwards: the window reports its own, and
//! the table is a file the error screen can name — `~/.kibo/logs.db`, always
//! on (`domain::ui::app_log`, `infra::stores::log_store`).
//!
//! Best effort: the window has already lost its interface when it calls this,
//! so a row that cannot be written is the app's plumbing failing and changes
//! nothing for the user — `UiError::internal`, not a text the screen offers.
//! (That failure is itself reported to the same table: the sink of
//! `domain::ui::ui_error` is on by then.)

use crate::domain::ui::app_log::LogRow;
use crate::domain::ui::frontend_log::FrontendError;
use crate::domain::ui::ui_error::UiError;
use crate::infra::stores::log_store;

use crate::commands::blocking;

#[tauri::command]
pub async fn frontend_log_append(error: FrontendError) -> Result<(), UiError> {
    blocking(move || log_store::record(&LogRow::from_window(&error)).map_err(UiError::internal)).await
}

/// The table above, for the error screen to name so the user can open it.
#[tauri::command]
pub async fn logs_path() -> Result<String, UiError> {
    blocking(|| log_store::path().map(|path| path.display().to_string()).map_err(UiError::internal)).await
}

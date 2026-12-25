//! The tool-call log window: reading it, emptying it, switching it off.

use crate::domain::chat::tool_call_log::{ToolCallLogFilter, ToolCallLogPage};
use crate::infra::stores::settings_store;
use crate::infra::stores::tool_call_log;
use crate::domain::ui::ui_error::UiError;

use crate::commands::blocking;

#[tauri::command]
pub async fn tool_log_query(filter: ToolCallLogFilter) -> Result<ToolCallLogPage, UiError> {
    blocking(move || tool_call_log::query(&filter)).await
}

#[tauri::command]
pub async fn tool_log_clear() -> Result<usize, UiError> {
    blocking(tool_call_log::clear).await
}

#[tauri::command]
pub fn tool_log_enabled_get() -> Result<bool, UiError> {
    Ok(settings_store::load().map_err(UiError::from)?.tool_log.enabled)
}

/// Refuses on settings it cannot read, rather than saving defaults over them.
#[tauri::command]
pub fn tool_log_enabled_set(enabled: bool) -> Result<(), UiError> {
    settings_store::update(|s| s.tool_log.enabled = enabled).map_err(UiError::from)
}

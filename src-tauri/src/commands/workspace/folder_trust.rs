//! Whether the open folder is trusted with its own skills and `/` commands.

use std::sync::Arc;

use crate::services::workspace::folder_trust::{self, FolderTrustView};
use crate::domain::ui::ui_error::UiError;

/// `None` while `workspace` is `None` (Chat mode); otherwise the view of the
/// folder the window named — canonicalized, accepted only as an open folder
/// (F-8, invariant 1).
#[tauri::command]
pub fn folder_trust_get(
    workspace: Option<String>,
    state: tauri::State<'_, Arc<crate::commands::agents::agent_state::AgentState>>,
) -> Result<Option<FolderTrustView>, UiError> {
    Ok(state.ui_workspace(&workspace)?.map(|ws| folder_trust::view(&ws)))
}

#[tauri::command]
pub fn folder_trust_set(
    workspace: Option<String>,
    trusted: bool,
    state: tauri::State<'_, Arc<crate::commands::agents::agent_state::AgentState>>,
) -> Result<(), UiError> {
    let workspace = state
        .ui_workspace(&workspace)?
        .ok_or_else(|| UiError::from(crate::domain::workspace::workspace::WorkspaceError::NoFolderOpen))?;
    folder_trust::set(&workspace, trusted).map_err(UiError::from)
}

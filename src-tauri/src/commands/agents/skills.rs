//! The skills and rules tabs: what the model is given besides the
//! conversation, and which of it is switched on.

use crate::services::agents::skills::{self, SkillsView};
use crate::domain::ui::ui_error::UiError;

/// The folder's skills and the user's; only the user's while `workspace` is
/// `None` (Chat mode). The path is canonicalized and accepted only as an open
/// folder (F-8, invariant 1).
#[tauri::command]
pub fn skills_list(
    workspace: Option<String>,
    state: tauri::State<'_, std::sync::Arc<crate::commands::agents::agent_state::AgentState>>,
) -> Result<SkillsView, UiError> {
    let workspace = state.ui_workspace(&workspace)?;
    skills::list(workspace.as_deref()).map_err(UiError::raw)
}

/// A skill's own text — the markdown after its frontmatter — for the sheet
/// over the chat. The path is accepted only as a folder the list knows.
#[tauri::command]
pub async fn skill_read(
    path: String,
    workspace: Option<String>,
    state: tauri::State<'_, std::sync::Arc<crate::commands::agents::agent_state::AgentState>>,
) -> Result<String, UiError> {
    let workspace = state.ui_workspace(&workspace)?;
    crate::commands::blocking(move || skills::read_body(workspace.as_deref(), &path).map_err(|e| e.to_string())).await
}

/// A skills folder — `project`, `app`, `agents`, `claude` — read or not, for every repository.
#[tauri::command]
pub fn skills_set_source_enabled(id: String, enabled: bool) -> Result<(), UiError> {
    skills::set_source_enabled(&id, enabled).map_err(UiError::raw)
}

/// By name: a skill switched off is off in every folder and every repository.
#[tauri::command]
pub fn skills_set_enabled(name: String, enabled: bool) -> Result<(), UiError> {
    skills::set_enabled(&name, enabled).map_err(UiError::raw)
}

/// The folder's instruction files; none while `workspace` is `None` (Chat mode).
#[tauri::command]
pub fn rules_list(
    workspace: Option<String>,
    state: tauri::State<'_, std::sync::Arc<crate::commands::agents::agent_state::AgentState>>,
) -> Result<Vec<crate::domain::agents::project_rules::RuleListItem>, UiError> {
    let workspace = state.ui_workspace(&workspace)?;
    Ok(workspace.map(|root| crate::services::agents::project_rules::list(&root)).unwrap_or_default())
}

#[tauri::command]
pub fn rules_set_enabled(path: String, enabled: bool) -> Result<(), UiError> {
    crate::services::agents::project_rules::set_enabled(&path, enabled).map_err(UiError::from)
}

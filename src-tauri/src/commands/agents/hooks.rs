//! The Hooks tab and its configuration editor.

use serde::Serialize;

use crate::domain::agents::hooks::{self, HookItem, HooksConfig};
use crate::infra::process::hooks as hooks_file;
use crate::domain::ui::ui_error::UiError;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HooksView {
    pub path: String,
    pub text: String,
    pub hooks: Vec<HookItem>,
}

fn view(config: &HooksConfig) -> Result<HooksView, UiError> {
    Ok(HooksView {
        path: hooks_file::path().map_err(UiError::raw)?.display().to_string(),
        text: hooks_file::read_text().map_err(UiError::raw)?,
        hooks: hooks::items(config),
    })
}

#[tauri::command]
pub fn hooks_config_get() -> Result<HooksView, UiError> {
    view(&hooks_file::load().map_err(UiError::raw)?)
}

#[tauri::command]
pub fn hooks_config_save(text: String) -> Result<HooksView, UiError> {
    view(&hooks_file::save_text(&text).map_err(UiError::raw)?)
}

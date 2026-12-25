//! The optional system-layout selection after an explicit wrong-layout Fix.

use crate::domain::ui::keyboard_layout::KeyboardLayout;
use crate::infra::keyboard_layout;
use crate::domain::ui::ui_error::UiError;

/// Synchronous on purpose: Windows applies the layout to the calling (main) thread.
#[tauri::command]
pub fn keyboard_layout_set(layout: KeyboardLayout) -> Result<(), UiError> {
    keyboard_layout::set(layout).map_err(UiError::raw)
}

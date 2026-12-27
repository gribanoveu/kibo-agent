//! The window's close once its own handler let it (`docs/93-menu-bar-icon.md`) —
//! the drafts are saved there, and what the allowed close becomes is decided
//! here: hidden in the macOS menu bar, or the window destroyed and the app left.

use tauri::{AppHandle, Manager, Runtime};

use crate::domain::ui::ui_error::UiError;

/// The close the window's handler allowed. `stays` is it keeping the window
/// open over an edit that could not be saved — Quit is called off then too.
/// A close that goes ahead hides the window in the macOS menu bar, unless Quit
/// asked for it; with no menu bar of ours (and on every other platform) the
/// window is destroyed, so the last one takes the app with it.
#[tauri::command]
pub fn window_close<R: Runtime>(app: AppHandle<R>, stays: bool) -> Result<(), UiError> {
    #[cfg(target_os = "macos")]
    match crate::tray::on_close(
        &app.state::<crate::tray::Quitting>(),
        stays,
        app.tray_by_id(crate::tray::ID).is_some(),
    ) {
        crate::tray::Close::Stay => {
            // A close that came from Quit may have found the window hidden:
            // it comes up showing why the edit was not saved.
            crate::open_main(&app);
            return Ok(());
        }
        crate::tray::Close::Hide => {
            if let Some(window) = app.get_webview_window("main") {
                // A full-screen window hidden as it is leaves its Space empty:
                // it leaves full screen first.
                if window.is_fullscreen().unwrap_or(false) {
                    window.set_fullscreen(false).map_err(UiError::internal)?;
                }
                window.hide().map_err(UiError::internal)?;
            }
            return Ok(());
        }
        crate::tray::Close::Destroy => {}
    }
    if stays {
        return Ok(());
    }
    if let Some(window) = app.get_webview_window("main") {
        window.destroy().map_err(UiError::internal)?;
    }
    Ok(())
}

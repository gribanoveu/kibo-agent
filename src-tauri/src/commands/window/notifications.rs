//! What the window asks the OS to show: the agent's turn finished while the
//! window is elsewhere, a card is waiting, or an update is about to restart
//! the app (`src/lib/window/attention.ts`). The macOS release posts through
//! `UNUserNotificationCenter` (`infra::notifications`), so the permission the
//! calendar sheet reads is the one asked here.

use tauri::{AppHandle, Runtime};

use crate::commands::blocking;
use crate::domain::ui::notifications::NotificationError;
use crate::domain::ui::ui_error::UiError;
use crate::infra::notifications;

/// One notification: through the OS's own center where the app has its bundle
/// (macOS release), through the notification plugin everywhere else.
pub(crate) fn post<R: Runtime>(app: &AppHandle<R>, title: &str, body: &str) -> Result<(), NotificationError> {
    if notifications::system_center() {
        return notifications::post(&app.config().identifier, title, body);
    }
    use tauri_plugin_notification::NotificationExt;
    app.notification()
        .builder()
        .title(title)
        .body(body)
        .show()
        .map_err(|e| NotificationError::Failed(e.to_string()))
}

/// Shows one system notification now, asking the OS for permission the first time.
#[tauri::command]
pub async fn system_notify<R: Runtime>(app: AppHandle<R>, title: String, body: String) -> Result<(), UiError> {
    blocking(move || post(&app, &title, &body).map_err(UiError::raw)).await
}

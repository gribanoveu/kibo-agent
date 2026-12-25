//! The update strip's commands and its one event (`docs/71-auto-update.md`,
//! AU-2). Each is a call into `services::pages::app_update`, which holds the rules;
//! the restart after an install is the only thing decided here.

use std::sync::Arc;

use tauri::{AppHandle, Emitter, State};

use crate::domain::ui::ui_error::UiError;
use crate::domain::ui::updates::{UpdateEventSink, UpdateState};
use crate::services::pages::app_update::AppUpdate;

use crate::commands::blocking;

/// The update's state, whole — the strip redraws rather than patching.
pub const UPDATE_EVENT: &str = "updates:changed";

/// The updater plugin itself, for the builder in `lib.rs`: the fence over
/// network code (`data_policy`) names the plugin here and in `infra::updater`
/// only, which keeps it out of the composition root.
pub fn plugin() -> tauri::plugin::TauriPlugin<tauri::Wry, tauri_plugin_updater::Config> {
    tauri_plugin_updater::Builder::new().build()
}

/// What `infra::updater::Plugin` reaches the plugin through: `infra/` may not
/// name the app handle (`architecture.rs`), so the root hands this over.
pub fn updater_factory(app: &AppHandle) -> crate::infra::updater::UpdaterFactory {
    use tauri_plugin_updater::UpdaterExt;
    let app = app.clone();
    Arc::new(move || app.updater())
}

pub fn update_event_sink(app: &AppHandle) -> UpdateEventSink {
    let app = app.clone();
    Arc::new(move |state| {
        let _ = app.emit(UPDATE_EVENT, state);
    })
}

/// What the strip reads when it starts listening: the state, not a delta.
#[tauri::command]
pub fn app_update_status(updates: State<'_, Arc<AppUpdate>>) -> UpdateState {
    updates.state()
}

/// Asks the endpoint — a start and "Check now" alike; `force` skips the
/// interval. The check's own failure is the state's, so this answers the state
/// either way; only a dead thread is an `Err`.
#[tauri::command]
pub async fn app_update_check(updates: State<'_, Arc<AppUpdate>>, force: bool) -> Result<UpdateState, UiError> {
    let updates = Arc::clone(updates.inner());
    blocking(move || Ok::<UpdateState, UiError>(updates.check(force))).await
}

/// The window's "check automatically" preference: the service's own tick is
/// what it switches (`services::pages::app_update::AppUpdate::set_auto`), since the
/// frontend does not poll the backend.
#[tauri::command]
pub fn app_update_auto(updates: State<'_, Arc<AppUpdate>>, on: bool) {
    updates.set_auto(on);
}

/// Downloads the release the strip offers. Nothing is fetched without this.
#[tauri::command]
pub async fn app_update_download(updates: State<'_, Arc<AppUpdate>>) -> Result<UpdateState, UiError> {
    let updates = Arc::clone(updates.inner());
    blocking(move || Ok::<UpdateState, UiError>(updates.download())).await
}

/// Installs what the download left and comes back up in it. On Windows the
/// installer ends this process itself; the restart below is the macOS way.
#[tauri::command]
pub async fn app_update_install(app: AppHandle, updates: State<'_, Arc<AppUpdate>>) -> Result<(), UiError> {
    let updates = Arc::clone(updates.inner());
    blocking(move || updates.install().map_err(|e| UiError::of(&e))).await?;
    app.restart()
}

/// The channel's name, as the window spells it: the architecture test holds
/// the two together.
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_event_is_named_for_what_changed() {
        assert_eq!(UPDATE_EVENT, "updates:changed");
    }
}

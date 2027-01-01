//! The Catalog page's features (`docs/33-features.md`): what there is, and
//! turning one on or off. The window reads the list again on [`FEATURES_EVENT`]
//! — the sidebar shows a feature's page only while it is on.

use std::sync::Arc;

use tauri::{AppHandle, Emitter, Manager, Runtime};

use crate::domain::ui::features::Feature;
use crate::domain::ui::ui_error::UiError;
use crate::infra::kafka::kafka_client::KafkaClients;
use crate::infra::kafka::kafka_waiters::Waits;
use crate::infra::mongo::mongo_client::MongoClients;
use crate::services::chat::dictation::Dictation;
use crate::services::pages::features::{self, FeatureView};
use crate::services::pages::kafka::KafkaLive;
use crate::services::pages::meeting_notes::MeetingNotes;

/// A feature was turned on or off.
pub const FEATURES_EVENT: &str = "features:changed";

#[tauri::command]
pub fn features_list() -> Vec<FeatureView> {
    features::list()
}

/// Takes effect from the next turn: a running one keeps what it started with.
#[tauri::command]
pub async fn features_set<R: Runtime>(app: AppHandle<R>, id: String, on: bool) -> Result<Vec<FeatureView>, UiError> {
    features::set(&id, on).map_err(UiError::raw)?;
    // Off, its clients go: each keeps a pool and a heartbeat to the user's servers. Off the main
    // thread: the lock waits on a client being made, which can be an SRV lookup.
    if !on && id == Feature::Mongodb.manifest().id {
        let mongo = app.state::<Arc<MongoClients>>().inner().clone();
        tauri::async_runtime::spawn_blocking(move || mongo.forget_all());
    }
    // And Kafka's, with its reads: each holds a consumer on a cluster nobody is watching any more.
    if !on && id == Feature::Kafka.manifest().id {
        let kafka = app.state::<Arc<KafkaClients>>().inner().clone();
        let live = app.state::<Arc<KafkaLive>>().inner().clone();
        let waits = app.state::<Arc<Waits>>().inner().clone();
        tauri::async_runtime::spawn_blocking(move || {
            kafka.forget_all();
            live.stop_all();
            waits.stop_all();
        });
    }
    // A kill and a wait for the recognition process: off the main thread.
    let driver = app.state::<Arc<crate::services::pages::calendar::scheduler::Background>>().inner().clone();
    let calendar = app.state::<Arc<crate::services::pages::calendar::Calendar>>().inner().clone();
    let notes = app.state::<Arc<MeetingNotes>>().inner().clone();
    let dictation = app.state::<Arc<Dictation>>().inner().clone();
    #[cfg(target_os = "macos")]
    let tray_app = app.clone();
    let applied = crate::commands::blocking(move || {
        if id == Feature::Mail.manifest().id {
            calendar.set_mail_enabled(on);
        }
        if id == Feature::MeetingNotes.manifest().id {
            let enabled = features::enabled().is_on(Feature::MeetingNotes);
            if !enabled {
                let _ = driver.set(false, crate::domain::pages::recording::Access::Unknown);
            }
            calendar.set_enabled(enabled);
        }
        notes.feature_set(&id, on);
        dictation.feature_set(&id, on);
        // Turning Meeting notes off stops its recording: the menu bar icon
        // leaves the recording dot and Start recording goes; on, Start
        // recording is offered again.
        #[cfg(target_os = "macos")]
        if id == Feature::MeetingNotes.manifest().id {
            if on {
                let _ = crate::tray::rebuild(&tray_app);
            } else {
                crate::tray::recording(&tray_app, false);
            }
        }
        if !on && (id == Feature::Mail.manifest().id || id == Feature::MeetingNotes.manifest().id) {
            calendar.clear_offline_mail()?;
        }
        Ok::<_, UiError>(())
    }).await;
    let _ = app.emit(FEATURES_EVENT, ());
    applied?;
    Ok(features::list())
}

/// Whether the model gets the feature's tools, from the next turn. Its page
/// and clients stay: the window still uses them.
#[tauri::command]
pub fn features_set_tools<R: Runtime>(app: AppHandle<R>, id: String, on: bool) -> Result<Vec<FeatureView>, UiError> {
    features::set_tools(&id, on).map_err(UiError::raw)?;
    let _ = app.emit(FEATURES_EVENT, ());
    Ok(features::list())
}

/// Whether Fix also selects the corrected text's dominant system keyboard layout.
#[tauri::command]
pub fn features_set_layout_switch<R: Runtime>(app: AppHandle<R>, on: bool) -> Result<Vec<FeatureView>, UiError> {
    features::set_layout_switch(on).map_err(UiError::raw)?;
    let _ = app.emit(FEATURES_EVENT, ());
    Ok(features::list())
}

#[tauri::command]
pub fn features_delete_data(
    id: String,
    mongo: tauri::State<'_, Arc<MongoClients>>,
    kafka: tauri::State<'_, Arc<KafkaClients>>,
    live: tauri::State<'_, Arc<KafkaLive>>,
    waits: tauri::State<'_, Arc<Waits>>,
) -> Result<Vec<FeatureView>, UiError> {
    features::delete_data(&id)?;
    // Its clients were made from the connections just deleted; off the main thread, as in `features_set`.
    if id == Feature::Mongodb.manifest().id {
        let mongo = mongo.inner().clone();
        tauri::async_runtime::spawn_blocking(move || mongo.forget_all());
    }
    // Its reads hold a consumer and a password for a cluster whose connections were just deleted.
    if id == Feature::Kafka.manifest().id {
        let kafka = kafka.inner().clone();
        let live = live.inner().clone();
        let waits = waits.inner().clone();
        tauri::async_runtime::spawn_blocking(move || {
            kafka.forget_all();
            live.stop_all();
            waits.stop_all();
        });
    }
    Ok(features::list())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `src/lib/pages/catalog/features.ts` listens on this name.
    #[test]
    fn the_channel_name_is_pinned() {
        assert_eq!(FEATURES_EVENT, "features:changed");
    }
}

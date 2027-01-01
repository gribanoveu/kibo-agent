//! The Meetings page: recordings made into transcripts and notes. Processing
//! reports on [`MEETING_EVENT`], each event naming its meeting.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use tauri::{AppHandle, Builder, Emitter, Manager, Runtime, State};

use crate::domain::pages::meeting::{JobState, Meeting, MeetingEvent, MeetingEventSink, MeetingInfo};
use crate::domain::pages::recording::{Access, CaptureMode, Microphone, RecordingAccess, RecordingInfo, RecordingState, Source};
use crate::domain::chat::voices::VoiceInfo;
use crate::infra::speech::meeting_audio;
use crate::infra::speech::meeting_store;
use crate::infra::speech::microphone;
use crate::infra::speech::recording_access;
use crate::infra::stores::settings_store;
use crate::infra::speech::speech;
use crate::services::pages::meeting_notes::{self, MeetingNotes};
use crate::domain::ui::ui_error::UiError;

use crate::commands::blocking;

/// A meeting's progress, its transcript saved, a piece of its summary.
pub const MEETING_EVENT: &str = "meeting:event";

pub(super) fn meeting_event_sink<R: Runtime>(app: &AppHandle<R>) -> MeetingEventSink {
    let app = app.clone();
    Arc::new(move |event: MeetingEvent| {
        // A recording that ended by itself is no longer one: the menu bar
        // icon stops its recording dot.
        #[cfg(target_os = "macos")]
        if matches!(event, MeetingEvent::RecordingEnded { .. }) {
            crate::tray::recording(&app, app.state::<Arc<MeetingNotes>>().recording().is_some());
        }
        if matches!(event, MeetingEvent::AutoFailed { .. }) {
            let _ = super::schedule_notifications::send(&app, "ui.calendar.autoFailed");
        }
        let _ = app.emit(MEETING_EVENT, event);
    })
}

#[tauri::command]
pub async fn meeting_list() -> Result<Vec<MeetingInfo>, UiError> {
    blocking(meeting_store::list).await
}

#[tauri::command]
pub async fn meeting_get(id: String) -> Result<Meeting, UiError> {
    blocking(move || meeting_store::get(&id)).await
}

/// The meeting after speaker `speaker` (from 0) is called `name`; blank gives back its number.
#[tauri::command]
pub async fn meeting_rename_speaker(id: String, speaker: usize, name: String) -> Result<Meeting, UiError> {
    blocking(move || meeting_notes::rename_speaker(&id, speaker, &name)).await
}

#[tauri::command]
pub async fn meeting_delete(notes: State<'_, Arc<MeetingNotes>>, id: String) -> Result<(), UiError> {
    let notes = notes.inner().clone();
    blocking(move || notes.delete_meeting(&id)).await
}

/// The voices the voice memory knows, by name.
#[tauri::command]
pub async fn meeting_voices() -> Result<Vec<VoiceInfo>, UiError> {
    blocking(meeting_notes::voices).await
}

/// The voice forgotten with every sample of it; the list after.
#[tauri::command]
pub async fn meeting_voice_delete(id: String) -> Result<Vec<VoiceInfo>, UiError> {
    blocking(move || meeting_notes::delete_voice(&id)).await
}

/// The recording at `path` recognized, saved and summarized; resolves with
/// the meeting's id once it is all done.
#[tauri::command]
pub async fn meeting_process<R: Runtime>(app: AppHandle<R>, notes: State<'_, Arc<MeetingNotes>>, path: PathBuf) -> Result<String, UiError> {
    let notes = notes.inner().clone();
    let sink = meeting_event_sink(&app);
    let models = speech::models_dir(app.path().resource_dir().ok().as_deref());
    let exe = std::env::current_exe().map_err(|e| UiError::internal(format!("where this app is: {e}")))?;
    blocking(move || notes.process(&exe, &models, Path::new(&path), &sink)).await
}

#[tauri::command]
pub async fn meeting_summarize<R: Runtime>(app: AppHandle<R>, notes: State<'_, Arc<MeetingNotes>>, id: String) -> Result<(), UiError> {
    let notes = notes.inner().clone();
    let sink = meeting_event_sink(&app);
    blocking(move || notes.summarize(&id, &sink)).await
}

/// A document on `topic` written from meeting `id`; resolves once it is saved.
#[tauri::command]
pub async fn meeting_write_document<R: Runtime>(app: AppHandle<R>, notes: State<'_, Arc<MeetingNotes>>, id: String, topic: String) -> Result<(), UiError> {
    let notes = notes.inner().clone();
    let sink = meeting_event_sink(&app);
    blocking(move || notes.write_document(&id, &topic, &sink)).await
}

/// The meeting after its document on `topic` is gone.
#[tauri::command]
pub async fn meeting_delete_document(id: String, topic: String) -> Result<Meeting, UiError> {
    blocking(move || meeting_notes::delete_document(&id, &topic)).await
}

/// A kill and a wait for the process: off the main thread.
#[tauri::command]
pub async fn meeting_stop(notes: State<'_, Arc<MeetingNotes>>) -> Result<(), UiError> {
    let notes = notes.inner().clone();
    blocking(move || {
        notes.stop();
        Ok::<_, UiError>(())
    })
    .await
}

/// Starts a recording — from the Meetings page or the menu bar item; the
/// recording's id.
pub(crate) async fn record_start<R: Runtime>(app: &AppHandle<R>, notes: Arc<MeetingNotes>, mode: CaptureMode) -> Result<String, UiError> {
    let sink = meeting_event_sink(app);
    let id = blocking(move || notes.record_start(mode, &sink)).await?;
    #[cfg(target_os = "macos")]
    crate::tray::recording(app, true);
    Ok(id)
}

/// Stops the recording under way, its file whole; its id.
pub(crate) async fn record_stop<R: Runtime>(app: &AppHandle<R>, notes: Arc<MeetingNotes>, id: String) -> Result<String, UiError> {
    let driver = app.state::<Arc<crate::services::pages::calendar::scheduler::Background>>().inner().clone();
    let sink = meeting_event_sink(app);
    blocking(move || notes.stop_requested(&driver, id, &sink).map_err(super::calendar::schedule_error)).await
}

#[cfg(target_os = "macos")]
pub(crate) fn microphone_failed<R: Runtime>(app: &AppHandle<R>) {
    let _ = super::schedule_notifications::send(app, "ui.calendar.noticeMic");
}

/// Your microphone written as silence (`muted`) in the recording, or heard
/// again — from the Meetings page or the menu bar item.
pub(crate) async fn record_mute<R: Runtime>(app: &AppHandle<R>, notes: Arc<MeetingNotes>, id: String, muted: bool) -> Result<(), UiError> {
    blocking(move || notes.record_mute(&id, muted)).await?;
    // The menu bar item follows the microphone.
    #[cfg(target_os = "macos")]
    let _ = crate::tray::rebuild(app);
    #[cfg(not(target_os = "macos"))]
    let _ = app;
    Ok(())
}

/// The call recorded from now on in the requested capture mode; the
/// recording's id. Its length and levels report on [`MEETING_EVENT`].
#[tauri::command]
pub async fn meeting_record_start<R: Runtime>(app: AppHandle<R>, notes: State<'_, Arc<MeetingNotes>>, mode: CaptureMode) -> Result<String, UiError> {
    record_start(&app, notes.inner().clone(), mode).await
}

/// Your microphone written as silence in the recording from now on, or heard again.
#[tauri::command]
pub async fn meeting_record_mute<R: Runtime>(app: AppHandle<R>, notes: State<'_, Arc<MeetingNotes>>, id: String, on: bool) -> Result<(), UiError> {
    record_mute(&app, notes.inner().clone(), id, on).await
}

/// The call being recorded now, if one is — for the page opened while it records.
#[tauri::command]
pub fn meeting_recording(notes: State<'_, Arc<MeetingNotes>>) -> Option<RecordingState> {
    notes.recording()
}

/// The calls recorded and not yet transcribed, newest first.
#[tauri::command]
pub async fn meeting_recordings(notes: State<'_, Arc<MeetingNotes>>) -> Result<Vec<RecordingInfo>, UiError> {
    let notes = notes.inner().clone();
    blocking(move || notes.recordings()).await
}

/// The recorded call `id` made into a meeting, as an import is; resolves with
/// the meeting's id once it is all done.
#[tauri::command]
pub async fn meeting_process_recording<R: Runtime>(app: AppHandle<R>, notes: State<'_, Arc<MeetingNotes>>, id: String) -> Result<String, UiError> {
    let notes = notes.inner().clone();
    let sink = meeting_event_sink(&app);
    let models = speech::models_dir(app.path().resource_dir().ok().as_deref());
    let exe = std::env::current_exe().map_err(|e| UiError::internal(format!("where this app is: {e}")))?;
    blocking(move || notes.process_recording(&exe, &models, &id, &sink)).await
}

#[tauri::command]
pub async fn meeting_recording_delete(notes: State<'_, Arc<MeetingNotes>>, id: String) -> Result<(), UiError> {
    let notes = notes.inner().clone();
    blocking(move || notes.delete_recording(&id)).await
}

/// Whether the system lets the app record the microphone and the call's sound.
#[tauri::command]
pub async fn meeting_recording_access() -> Result<RecordingAccess, UiError> {
    blocking(|| Ok::<_, UiError>(recording_access::status())).await
}

/// The system's prompt for `source`, waited for; the access after.
#[tauri::command]
pub async fn meeting_recording_access_request(source: Source) -> Result<Access, UiError> {
    blocking(move || Ok::<_, UiError>(recording_access::request(source))).await
}

/// System Settings opened where `source` is turned on — for one refused, which no prompt asks again.
#[tauri::command]
pub fn meeting_recording_access_settings(source: Source) -> Result<(), UiError> {
    let url = recording_access::settings_url(source).ok_or(crate::domain::pages::meeting::MeetingError::NoSystemSetting)?;
    tauri_plugin_opener::open_url(url, None::<&str>).map_err(UiError::raw)
}

/// Whether a recorded call's microphone is denoised when it is transcribed.
#[tauri::command]
pub fn meeting_denoise_get() -> bool {
    settings_store::load().unwrap_or_default().meeting_denoise()
}

#[tauri::command]
pub fn meeting_denoise_set(on: bool) -> Result<(), UiError> {
    settings_store::update(|s| s.meeting_denoise = Some(on)).map_err(UiError::from)
}

/// The microphones plugged in, to choose one to record from.
#[tauri::command]
pub async fn meeting_microphones() -> Result<Vec<Microphone>, UiError> {
    blocking(|| microphone::microphones().map_err(UiError::from)).await
}

/// The microphone a call is recorded from, by its id; `None` is the system's default.
#[tauri::command]
pub fn meeting_microphone_get() -> Option<String> {
    settings_store::load().unwrap_or_default().meeting_microphone
}

#[tauri::command]
pub fn meeting_microphone_set(id: Option<String>) -> Result<(), UiError> {
    settings_store::update(|s| s.meeting_microphone = id).map_err(UiError::from)
}

/// Whether a recording stopped is transcribed at once.
#[tauri::command]
pub fn meeting_auto_process_get() -> bool {
    settings_store::load().map(|s| s.meeting_auto_process).unwrap_or_default()
}

#[tauri::command]
pub fn meeting_auto_process_set(on: bool) -> Result<(), UiError> {
    settings_store::update(|s| s.meeting_auto_process = on).map_err(UiError::from)
}

/// The recording stopped and its file whole; its id.
#[tauri::command]
pub async fn meeting_record_stop<R: Runtime>(app: AppHandle<R>, notes: State<'_, Arc<MeetingNotes>>, id: String) -> Result<String, UiError> {
    record_stop(&app, notes.inner().clone(), id).await
}

/// The job running now, if one is — for the page opened while it runs.
#[tauri::command]
pub fn meeting_job(notes: State<'_, Arc<MeetingNotes>>) -> Option<JobState> {
    notes.current()
}

/// `meeting://<id>`: the meeting's recording for the page's player.
pub fn register<R: Runtime>(builder: Builder<R>) -> Builder<R> {
    builder.register_asynchronous_uri_scheme_protocol(meeting_audio::SCHEME, |ctx, request, responder| {
        let path = request.uri().path().to_string();
        let notes = ctx.app_handle().state::<Arc<MeetingNotes>>().inner().clone();
        let range = request.headers().get("range").and_then(|v| v.to_str().ok()).map(str::to_string);
        // Off the webview's thread: a range is a read from disk.
        tauri::async_runtime::spawn_blocking(move || {
            let active = notes.recording();
            responder.respond(meeting_audio::respond(&path, range.as_deref(), active.as_ref().map(|r| r.id.as_str())));
        });
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_channel_name_is_the_one_the_frontend_listens_on() {
        assert_eq!(MEETING_EVENT, "meeting:event");
    }
}

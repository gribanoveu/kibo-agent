use super::schedule_notifications;
use crate::commands::blocking;
use crate::domain::pages::{
    calendar::schedule::{ActiveRecording, Signal},
    meeting::{MeetingError, MeetingEvent},
    recording::Access,
};
use crate::domain::{
    pages::calendar::{CalendarDay, Login},
    ui::{features::Feature, ui_error::UiError},
};
use crate::infra::exchange::{ActiveSync, EncryptedCalendar};
use crate::infra::notifications;
use crate::infra::speech::recording_access;
use crate::services::pages::{
    calendar::scheduler::{Background, ScheduleError, Scheduler},
    meeting_notes::MeetingNotes,
};
use crate::services::pages::{calendar::Calendar, features};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager, Runtime, State};

pub const CALENDAR_EVENT: &str = "meeting-calendar:changed";

pub fn install<R: Runtime>(app: &tauri::App<R>) {
    let handle = app.handle().clone();
    let calendar = Calendar::new(
        Arc::new(EncryptedCalendar),
        Arc::new(ActiveSync),
        Arc::new(move || {
            let _ = handle.emit_to("main", CALENDAR_EVENT, ());
        }),
    );
    app.manage(calendar.clone());
    let mail = app.handle().clone();
    calendar.start_inbox(Arc::new(ActiveSync), Arc::new(move |signal| {
        let _ = mail.emit_to("main", crate::commands::pages::mail::MAIL_EVENT, signal);
    }));
    let app_handle = app.handle().clone();
    let event_sink = super::meeting::meeting_event_sink(&app_handle);
    let notes = app.state::<Arc<MeetingNotes>>().inner().clone();
    if let Ok(exe) = std::env::current_exe() {
        let models =
            crate::infra::speech::speech::models_dir(app.path().resource_dir().ok().as_deref());
        notes.launch_queue(exe, models, event_sink.clone());
    }
    let queue_events = event_sink.clone();
    let wake = Arc::downgrade(&calendar);
    let errors = app_handle.clone();
    let scheduler = Scheduler::new(
        calendar.clone(),
        notes.clone(),
        Arc::new(|| chrono::Utc::now().timestamp_millis()),
        Arc::new(move |event| {
            if matches!(&event, MeetingEvent::RecordingEnded { .. }) {
                if let Some(calendar) = wake.upgrade() {
                    calendar.wake_scheduler();
                }
                schedule_notifications::report(&errors, Signal::Failed(None));
            }
            event_sink(event);
        }),
    );
    app.manage(Background::launch(
        scheduler,
        notes.scheduled_events(
            Arc::new(move |signal| {
                schedule_notifications::report(&app_handle, signal);
            }),
            queue_events,
        ),
    ));
    tauri::async_runtime::spawn_blocking(move || {
        let enabled = features::enabled();
        calendar.set_mail_enabled(enabled.is_on(Feature::Mail));
        calendar.set_enabled(enabled.is_on(Feature::MeetingNotes))
    });
}

#[tauri::command]
pub async fn meeting_calendar_connect(
    calendar: State<'_, Arc<Calendar>>,
    login: Login,
    consent: bool,
) -> Result<(), UiError> {
    let calendar = calendar.inner().clone();
    blocking(move || calendar.connect(login, consent)).await
}

#[tauri::command]
pub async fn meeting_calendar_sync(calendar: State<'_, Arc<Calendar>>) -> Result<(), UiError> {
    let calendar = calendar.inner().clone();
    blocking(move || calendar.sync()).await
}

#[tauri::command]
pub async fn meeting_calendar_disconnect(
    driver: State<'_, Arc<Background>>,
) -> Result<(), UiError> {
    let driver = driver.inner().clone();
    blocking(move || driver.disconnect().map_err(schedule_error)).await
}

pub(super) fn schedule_error(error: ScheduleError) -> UiError {
    match error {
        ScheduleError::Calendar(e) => e.into(),
        ScheduleError::Recording(e) => e.into(),
    }
}

#[tauri::command]
pub async fn meeting_schedule_set<R: Runtime>(
    app: AppHandle<R>,
    driver: State<'_, Arc<Background>>,
    on: bool,
) -> Result<(), UiError> {
    let driver = driver.inner().clone();
    let identifier = app.config().identifier.clone();
    blocking(move || {
        let access = if on {
            recording_access::call_status()
        } else {
            Access::Unknown
        };
        driver.set(on, access).map_err(schedule_error)?;
        // Turning it on is when the OS's permission to show notifications is asked —
        // on macOS, where asking is a prompt; Windows has only switches to read.
        if on {
            notifications::request(&identifier);
        }
        Ok::<(), UiError>(())
    })
    .await
}

#[tauri::command]
pub async fn meeting_schedule_active(
    calendar: State<'_, Arc<Calendar>>,
) -> Result<Option<ActiveRecording>, UiError> {
    let calendar = calendar.inner().clone();
    blocking(move || Ok::<_, UiError>(calendar.active_recording())).await
}

#[tauri::command]
pub async fn meeting_schedule_permission<R: Runtime>(app: AppHandle<R>) -> Result<(Access, bool), UiError> {
    let identifier = app.config().identifier.clone();
    blocking(move || {
        Ok::<_, UiError>((
            notifications::status(&identifier),
            notifications::settings_url().is_some(),
        ))
    })
    .await
}

#[tauri::command]
pub async fn meeting_schedule_test<R: Runtime>(app: AppHandle<R>) -> Result<(), UiError> {
    blocking(move || schedule_notifications::send(&app, "ui.calendar.noticeTest")).await
}

#[tauri::command]
pub async fn meeting_schedule_settings() -> Result<(), UiError> {
    blocking(|| {
        let url = notifications::settings_url().ok_or(MeetingError::NoSystemSetting)?;
        tauri_plugin_opener::open_url(url, None::<&str>).map_err(UiError::raw)
    })
    .await
}

#[tauri::command]
pub async fn meeting_calendar_day(
    calendar: State<'_, Arc<Calendar>>,
    date: Option<chrono::NaiveDate>,
    month: Option<chrono::NaiveDate>,
) -> Result<CalendarDay, UiError> {
    let calendar = calendar.inner().clone();
    blocking(move || calendar.day(date, month)).await
}

#[tauri::command]
pub async fn meeting_calendar_resume(
    calendar: State<'_, Arc<Calendar>>,
    online: bool,
) -> Result<(), UiError> {
    let calendar = calendar.inner().clone();
    blocking(move || {
        calendar.resume(online);
        Ok::<(), UiError>(())
    })
    .await
}

#[tauri::command]
pub async fn meeting_calendar_exclude(
    calendar: State<'_, Arc<Calendar>>,
    date: chrono::NaiveDate,
    id: String,
    excluded: bool,
) -> Result<(), UiError> {
    let calendar = calendar.inner().clone();
    blocking(move || calendar.exclude(date, &id, excluded)).await
}

#[tauri::command]
pub async fn meeting_calendar_model_access(
    calendar: State<'_, Arc<Calendar>>,
    on: bool,
) -> Result<(), UiError> {
    let calendar = calendar.inner().clone();
    blocking(move || calendar.set_model_access(on)).await
}

#[tauri::command]
pub async fn meeting_schedule_delay(
    calendar: State<'_, Arc<Calendar>>,
    minutes: i32,
) -> Result<(), UiError> {
    let calendar = calendar.inner().clone();
    blocking(move || calendar.set_delay(minutes)).await
}

#[test]
fn channel_name() {
    assert_eq!(CALENDAR_EVENT, "meeting-calendar:changed");
}

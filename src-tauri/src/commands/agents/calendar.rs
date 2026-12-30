use crate::commands::blocking;
use crate::domain::{
    pages::calendar::{CalendarDay, Login},
    ui::{features::Feature, ui_error::UiError},
};
use crate::infra::exchange::{ActiveSync, EncryptedCalendar};
use crate::services::pages::{calendar::Calendar, features};
use std::sync::Arc;
use tauri::{Emitter, Manager, Runtime, State};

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
    tauri::async_runtime::spawn_blocking(move || {
        calendar.set_enabled(features::enabled().is_on(Feature::MeetingNotes))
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
    calendar: State<'_, Arc<Calendar>>,
) -> Result<(), UiError> {
    let calendar = calendar.inner().clone();
    blocking(move || calendar.disconnect()).await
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

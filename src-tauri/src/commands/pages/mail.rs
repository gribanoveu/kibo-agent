use crate::{
    commands::blocking,
    domain::{
        pages::mail::Inbox,
        ui::{features::Feature, ui_error::UiError},
    },
    infra::exchange::ActiveSync,
    services::pages::{calendar::Calendar, features},
};
use std::sync::Arc;
use tauri::State;

#[tauri::command]
pub fn mail_connected(calendar: State<'_, Arc<Calendar>>) -> bool {
    calendar.mail_connected()
}

#[tauri::command]
pub async fn mail_inbox(calendar: State<'_, Arc<Calendar>>) -> Result<Inbox, UiError> {
    let calendar = calendar.inner().clone();
    blocking(move || calendar.mail_inbox(&ActiveSync, features::enabled().is_on(Feature::Mail)))
        .await
}

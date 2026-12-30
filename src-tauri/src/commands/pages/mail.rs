use crate::{
    commands::blocking,
    domain::{
        pages::mail::{Inbox, MailRequest},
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
pub async fn mail_inbox(
    calendar: State<'_, Arc<Calendar>>,
    request: MailRequest,
) -> Result<Inbox, UiError> {
    let calendar = calendar.inner().clone();
    blocking(move || {
        calendar.mail_inbox(
            &ActiveSync,
            features::enabled().is_on(Feature::Mail),
            request,
        )
    })
    .await
}

#[tauri::command]
pub async fn mail_save_attachment<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    calendar: State<'_, Arc<Calendar>>,
    request: crate::domain::pages::mail::SaveAttachment,
) -> Result<bool, UiError> {
    use crate::{domain::pages::mail::MailError, infra::exchange::attachment};
    use tauri_plugin_dialog::DialogExt;

    let calendar = calendar.inner().clone();
    blocking(move || {
        calendar.save_attachment(
            features::enabled().is_on(Feature::Mail),
            request,
            |name| {
                app.dialog()
                    .file()
                    .set_file_name(name)
                    .blocking_save_file()
                    .map(|file| file.into_path().map_err(|_| MailError::Save))
                    .transpose()
            },
            attachment::download,
            attachment::save,
        )
    })
    .await
}

#[tauri::command]
pub async fn mail_send(
    calendar: State<'_, Arc<Calendar>>,
    request: crate::domain::pages::mail::outgoing::Outgoing,
) -> Result<(), UiError> {
    let calendar = calendar.inner().clone();
    blocking(move || {
        calendar.send_mail(
            features::enabled().is_on(Feature::Mail),
            request,
            crate::infra::exchange::outgoing::submit,
        )
    })
    .await
}

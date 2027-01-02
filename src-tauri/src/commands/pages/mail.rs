use crate::{
    commands::blocking,
    domain::{
        pages::mail::{Inbox, MailRequest, MailSettings},
        ui::{features::Feature, ui_error::UiError},
    },
    infra::exchange::ActiveSync,
    services::pages::{calendar::Calendar, features},
};
use std::sync::Arc;
use tauri::State;

#[tauri::command]
pub async fn mail_settings(calendar: State<'_, Arc<Calendar>>) -> Result<Option<MailSettings>, UiError> {
    let calendar = calendar.inner().clone();
    blocking(move || Ok::<_, UiError>(calendar.mail_settings(features::enabled().is_on(Feature::Mail)))).await
}

#[tauri::command]
pub async fn mail_settings_save(
    calendar: State<'_, Arc<Calendar>>,
    session: String,
    settings: MailSettings,
) -> Result<(), UiError> {
    let calendar = calendar.inner().clone();
    blocking(move || {
        calendar.save_mail_settings(features::enabled().is_on(Feature::Mail), &session, settings)
    }).await
}

#[tauri::command]
pub async fn mail_autosave(
    calendar: State<'_, Arc<Calendar>>,
    session: String,
    draft: Option<crate::domain::pages::mail::recovery::Editor>,
) -> Result<(), UiError> {
    let calendar = calendar.inner().clone();
    blocking(move || calendar.save_recovery(features::enabled().is_on(Feature::Mail), &session, draft)).await
}

#[tauri::command]
pub async fn mail_cached(calendar: State<'_, Arc<Calendar>>) -> Result<Option<Inbox>, UiError> {
    let calendar = calendar.inner().clone();
    blocking(move || calendar.mail_cached(features::enabled().is_on(Feature::Mail))).await
}

#[tauri::command]
pub async fn mail_edit_folder(
    calendar: State<'_, Arc<Calendar>>,
    session: String,
    edit: crate::domain::pages::mail::folders::FolderEdit,
) -> Result<Option<String>, UiError> {
    let calendar = calendar.inner().clone();
    blocking(move || calendar.edit_mail_folder(
        features::enabled().is_on(Feature::Mail),
        &session,
        edit,
        crate::infra::exchange::folders::edit,
    )).await
}

#[tauri::command]
pub async fn mail_assist(
    calendar: State<'_, Arc<Calendar>>,
    session: String,
    request: crate::domain::pages::mail::assistant::Assist,
) -> Result<String, UiError> {
    let calendar = calendar.inner().clone();
    blocking(move || calendar.assist_mail(features::enabled(), &session, request)).await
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
pub async fn mail_preview(body: String) -> Result<String, UiError> {
    blocking(move || crate::domain::pages::mail::format::render(&body).map(|mail| mail.html)).await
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

pub const MAIL_EVENT: &str = "mail:changed";

#[tauri::command]
pub fn mail_unread(calendar: State<'_, Arc<Calendar>>) -> Option<usize> {
    calendar.mail_unread()
}

#[test]
fn mail_event_matches_the_window() {
    assert_eq!(MAIL_EVENT, "mail:changed");
}

#[tauri::command]
pub async fn mail_search(
    calendar: State<'_, Arc<Calendar>>,
    request: crate::domain::pages::mail::search::Search,
) -> Result<crate::domain::pages::mail::search::Hits, UiError> {
    let calendar = calendar.inner().clone();
    blocking(move || {
        calendar.search_mail(
            features::enabled().is_on(Feature::Mail),
            request,
            crate::infra::exchange::search::execute,
        )
    })
    .await
}

#[tauri::command]
pub async fn mail_save_draft(
    calendar: State<'_, Arc<Calendar>>,
    request: crate::domain::pages::mail::outgoing::ServerDraft,
) -> Result<(), UiError> {
    let calendar = calendar.inner().clone();
    blocking(move || {
        calendar.save_mail_draft(
            features::enabled().is_on(Feature::Mail),
            request,
            crate::infra::exchange::drafts::save,
        )
    })
    .await
}

#[tauri::command]
pub async fn mail_respond(
    calendar: State<'_, Arc<Calendar>>,
    request: crate::domain::pages::mail::MeetingReply,
) -> Result<(), UiError> {
    let calendar = calendar.inner().clone();
    blocking(move || {
        calendar.respond_to_invitation(
            features::enabled().is_on(Feature::Mail),
            request,
            crate::infra::exchange::invitations::respond,
        )
    })
    .await
}

#[tauri::command]
pub async fn mail_remove_cancelled(
    calendar: State<'_, Arc<Calendar>>,
    session: String,
    id: String,
) -> Result<crate::domain::pages::mail::meeting::Removal, UiError> {
    let calendar = calendar.inner().clone();
    blocking(move || calendar.remove_cancelled(
        features::enabled().is_on(Feature::Mail),
        &session,
        &id,
        crate::infra::exchange::invitations::remove_cancelled,
    )).await
}

#[tauri::command]
pub async fn mail_create_meeting(
    calendar: State<'_, Arc<Calendar>>,
    request: crate::domain::pages::mail::meeting::Meeting,
) -> Result<crate::domain::pages::mail::meeting::Delivery, UiError> {
    let calendar = calendar.inner().clone();
    blocking(move || {
        calendar.create_meeting(
            features::enabled().is_on(Feature::Mail),
            request,
            crate::infra::exchange::meeting::create,
        )
    })
    .await
}

#[tauri::command]
pub async fn mail_group_members(
    calendar: State<'_, Arc<Calendar>>,
    session: String,
    address: String,
) -> Result<Vec<crate::domain::pages::mail::search::Contact>, UiError> {
    let calendar = calendar.inner().clone();
    blocking(move || {
        let request = crate::domain::pages::mail::search::Search::group(session, address)?;
        calendar.search_mail(
            features::enabled().is_on(Feature::Mail),
            request,
            crate::infra::exchange::groups::expand,
        ).map(|hits| hits.contacts)
    }).await
}

#[tauri::command]
pub async fn meeting_calendar_edit(
    calendar: State<'_, Arc<Calendar>>,
    revision: String,
) -> Result<crate::domain::pages::mail::meeting::Meeting, UiError> {
    let calendar = calendar.inner().clone();
    blocking(move || calendar.edit_meeting(
        features::enabled().is_on(Feature::Mail),
        &revision,
        crate::infra::exchange::meeting::read,
    )).await
}

#[tauri::command]
pub async fn meeting_calendar_revise(
    calendar: State<'_, Arc<Calendar>>,
    request: crate::domain::pages::mail::meeting::Meeting,
    cancel: bool,
) -> Result<crate::domain::pages::mail::meeting::Delivery, UiError> {
    let calendar = calendar.inner().clone();
    blocking(move || calendar.revise_meeting(
        features::enabled().is_on(Feature::Mail),
        request,
        cancel,
        crate::infra::exchange::meeting::read,
        crate::infra::exchange::meeting::revise,
    )).await
}

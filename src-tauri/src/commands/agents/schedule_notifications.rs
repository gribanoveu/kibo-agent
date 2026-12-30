//! Notification bodies come only from the interface catalog. No subject,
//! account, server response or device error goes to the lock screen.
use std::collections::BTreeMap;

use crate::domain::{
    pages::{
        calendar::schedule::{Phase, Reason, Signal},
        meeting::MeetingEvent,
    },
    ui::settings::UiLanguage,
    ui::ui_error::UiError,
};
#[cfg(target_os = "macos")]
use crate::services::pages::meeting_notes::MeetingNotes;
#[cfg(target_os = "macos")]
use std::sync::Arc;
#[cfg(target_os = "macos")]
use tauri::Manager;
use tauri::{AppHandle, Emitter, Runtime};

use super::super::window::notifications::post;
use crate::domain::ui::notifications::NotificationError;

fn text_in(language: UiLanguage, key: &str) -> String {
    let catalog = if language == UiLanguage::Russian {
        include_str!("../../../../src/locales/ru.json")
    } else {
        include_str!("../../../../src/locales/en.json")
    };
    serde_json::from_str::<serde_json::Value>(catalog)
        .ok()
        .and_then(|map| map.get(key)?.as_str().map(str::to_owned))
        .unwrap_or_else(|| key.to_owned())
}

fn text(key: &str) -> String {
    let language = crate::infra::stores::settings_store::load()
        .unwrap_or_default()
        .ui_language
        .resolve(sys_locale::get_locale().as_deref());
    text_in(language, key)
}

/// The banner beside a signal; a refusal to show it is the window's to read.
pub(super) fn send<R: Runtime>(app: &AppHandle<R>, key: &str) -> Result<(), UiError> {
    post(app, &app.package_info().name, &text(key)).map_err(|e| match e {
        NotificationError::NotAllowed => UiError {
            code: "ui.calendar.blocked".to_string(),
            params: BTreeMap::new(),
            message: e.to_string(),
        },
        e => UiError::raw(e),
    })
}

pub(super) fn report<R: Runtime>(app: &AppHandle<R>, signal: Signal) {
    let key = match &signal {
        Signal::Started(run) if run.late => "ui.calendar.noticeLate",
        Signal::Started(_) => "ui.calendar.noticeStart",
        Signal::CalendarEnd(_) => "ui.calendar.noticeEnd",
        Signal::Saved(run) => match run.phase {
            Phase::Saved(Reason::AccessLost) => "ui.calendar.noticeAccess",
            Phase::Saved(Reason::Moved | Reason::Cancelled) => "ui.calendar.noticeChanged",
            Phase::Saved(Reason::NextMeeting) => "ui.calendar.noticeNext",
            _ => "ui.calendar.noticeSaved",
        },
        Signal::Failed(_) => "ui.calendar.noticeError",
    };
    let event = match signal {
        Signal::Saved(run) => Some(MeetingEvent::RecordingEnded {
            id: run.recording,
            error: None,
        }),
        Signal::Failed(Some(id)) => Some(MeetingEvent::RecordingEnded {
            id,
            // The window translates the code; the message is the log's English copy.
            error: Some(UiError {
                code: key.to_string(),
                params: BTreeMap::new(),
                message: text_in(UiLanguage::English, key),
            }),
        }),
        _ => None,
    };
    if let Some(event) = event {
        let _ = app.emit(super::meeting::MEETING_EVENT, event);
    }
    #[cfg(target_os = "macos")]
    crate::tray::recording(app, app.state::<Arc<MeetingNotes>>().recording().is_some());
    if send(app, key).is_err() {
        eprintln!("meeting notification unavailable");
    }
}

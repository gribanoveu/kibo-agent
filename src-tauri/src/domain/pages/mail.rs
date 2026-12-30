//! Only text and display metadata reach the window. No Exchange cursor or credentials.
use super::calendar::{Account, CalendarError};
use crate::domain::ui::ui_text::UiText;
use serde::Serialize;
use std::sync::atomic::AtomicBool;

#[derive(Clone, Copy, Default, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Period {
    #[default]
    Week,
    Month,
    All,
}

#[derive(serde::Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum MailRequest {
    Open {
        folder: Option<String>,
        period: Period,
    },
    More {
        session: String,
    },
    Body {
        session: String,
        id: String,
    },
}

// Only the current folder's cursor and identifiers stay in the backend.
// A window cannot supply a SyncKey or fetch an arbitrary item.
#[derive(Clone, Default)]
pub struct MailCursor {
    pub session: String,
    pub folder: String,
    pub period: Period,
    pub key: String,
    pub ids: std::collections::HashSet<String>,
    pub more: bool,
}

#[derive(Serialize)]
pub struct MailFolder {
    pub id: String,
    pub name: String,
    pub kind: u8,
    pub parent: Option<String>,
}

#[derive(Default, Serialize)]
pub struct Inbox {
    pub session: String,
    pub folder: String,
    pub folders: Vec<MailFolder>,
    pub messages: Vec<Message>,
    pub removed: Vec<String>,
    pub partial: bool,
}

// A Sync Change may contain only a read flag. Omitted fields keep their values.
#[derive(Default, Serialize)]
pub struct Message {
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sender: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recipient: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub subject: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub received: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub read: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub truncated: Option<bool>,
}

pub trait MailSource {
    fn read(
        &self,
        account: &Account,
        cancel: &AtomicBool,
        cursor: &mut MailCursor,
        body: Option<&str>,
    ) -> Result<Inbox, CalendarError>;
}

#[derive(Debug, thiserror::Error)]
pub enum MailError {
    #[error("Enable Exchange Mail in the Catalog.")]
    Disabled,
    #[error("The Exchange connection changed. Reopen Mail.")]
    Detached,
    #[error("Exchange denied access. Check folder permissions and device policy.")]
    Access,
    #[error("Could not reach Exchange. Check the connection and try again.")]
    Network,
    #[error("Could not load mail from Exchange. Try refreshing the folder.")]
    Protocol,
    #[error("Could not open the saved Exchange account.")]
    Store,
}

impl From<CalendarError> for MailError {
    fn from(error: CalendarError) -> Self {
        match error {
            CalendarError::Detached => Self::Detached,
            CalendarError::Network => Self::Network,
            CalendarError::Auth
            | CalendarError::Denied
            | CalendarError::Wipe
            | CalendarError::Policy => Self::Access,
            CalendarError::Store => Self::Store,
            _ => Self::Protocol,
        }
    }
}

impl UiText for MailError {
    fn code(&self) -> &'static str {
        match self {
            Self::Disabled => "mail.disabled",
            Self::Detached => "mail.detached",
            Self::Access => "mail.access",
            Self::Network => "mail.network",
            Self::Protocol => "mail.protocol",
            Self::Store => "mail.store",
        }
    }
}

#[cfg(test)]
impl MailError {
    pub fn ui_samples() -> Vec<Self> {
        vec![
            Self::Disabled,
            Self::Detached,
            Self::Access,
            Self::Network,
            Self::Protocol,
            Self::Store,
        ]
    }
}

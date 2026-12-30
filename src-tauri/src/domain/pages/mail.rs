//! Only text and display metadata reach the window. No Exchange cursor or credentials.
use super::calendar::{Account, CalendarError};
use crate::domain::ui::ui_text::UiText;
use serde::Serialize;
use std::sync::atomic::AtomicBool;

#[derive(Default, Serialize)]
pub struct Inbox {
    pub messages: Vec<Message>,
    pub partial: bool,
}

#[derive(Default, Serialize)]
pub struct Message {
    pub id: String,
    pub sender: String,
    pub subject: String,
    pub received: Option<i64>,
    pub read: bool,
    pub text: String,
    pub truncated: bool,
}

pub trait MailSource {
    fn inbox(&self, account: &Account, cancel: &AtomicBool) -> Result<Inbox, CalendarError>;
}

#[derive(Debug, thiserror::Error)]
pub enum MailError {
    #[error("Enable Exchange Mail in the Catalog.")]
    Disabled,
    #[error("The Exchange connection changed. Reopen Mail.")]
    Detached,
    #[error("Exchange denied access to the inbox. Check your account and device policy.")]
    Access,
    #[error("Could not reach Exchange. Check the connection and try again.")]
    Network,
    #[error("Could not read the inbox from Exchange.")]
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

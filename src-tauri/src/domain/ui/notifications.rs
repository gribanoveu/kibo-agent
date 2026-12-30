//! A system notification the OS would not post. Not a `UiText`: the window
//! only ever sees one through a command that names its own catalog text, or
//! not at all — an alert the user already did not want.
use thiserror::Error;

#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum NotificationError {
    /// The OS was asked and the answer was no, or nobody was allowed to ask.
    #[error("notifications are not allowed")]
    NotAllowed,
    /// The notification itself could not be shown, and the OS said why.
    #[error("the notification could not be shown: {0}")]
    Failed(String),
}

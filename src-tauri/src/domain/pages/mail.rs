//! Only text and display metadata reach the window. No Exchange cursor or credentials.
pub mod assistant;
pub mod meeting;
pub mod folders;
pub mod format;
pub mod outgoing;
pub mod recovery;
pub mod offline;
pub mod search;
use super::calendar::{Account, CalendarError};
use crate::domain::ui::ui_text::UiText;
use serde::Serialize;
use std::sync::atomic::AtomicBool;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Period {
    #[default]
    Week,
    Month,
    All,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ReadMode {
    #[default]
    Manual,
    Immediate,
    Delayed,
}

#[derive(Clone, Default, PartialEq, Eq, Serialize, serde::Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct MailSettings {
    pub model_access: bool,
    pub model_all_folders: bool,
    pub offline: bool,
    pub background: bool,
    pub notifications: bool,
    pub read_mode: ReadMode,
    pub period: Period,
    pub signature: String,
    pub favorites: Vec<search::Favorite>,
}

impl MailSettings {
    pub fn validate(&self) -> Result<(), MailError> {
        let mut seen = std::collections::HashSet::new();
        if self.favorites.len() > 500 || self.favorites.iter().any(|person| {
            !outgoing::valid_address(&person.address)
                || !seen.insert(person.address.to_ascii_lowercase())
                || person.name.chars().count() > 512
                || person.name.chars().any(char::is_control)
        }) {
            return Err(MailError::Favorites);
        }
        if self.signature.encode_utf16().count() > 2000 || self.signature.contains('\0') {
            return Err(MailError::Signature);
        }
        Ok(())
    }
}

#[derive(Clone, Copy, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum MailChange {
    Read(bool),
    Flag(bool),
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
    Addresses {
        session: String,
    },
    Move {
        session: String,
        ids: Vec<String>,
        destination: String,
    },
    SetMany {
        session: String,
        ids: Vec<String>,
        change: MailChange,
    },
    SetFlag {
        session: String,
        id: String,
        flagged: bool,
    },
    SetRead {
        session: String,
        id: String,
        read: bool,
    },
    Html {
        session: String,
        id: String,
    },
    Inline {
        session: String,
        id: String,
        attachment: String,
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
    pub assistant: std::collections::HashMap<String, std::sync::Arc<assistant::Source>>,
    pub hierarchy_key: Option<String>,
    pub folders: std::sync::Arc<[MailFolder]>,
    pub recovered: Option<(String, recovery::Origin)>,
    // Search handles never grant access to Sync, MoveItems or meeting responses.
    pub search_hits: std::sync::Arc<std::collections::HashMap<String, search::SearchSource>>,
    pub inbox: bool,
    pub cancellations: std::collections::HashMap<String, meeting::Cancellation>,
    pub invitations: std::collections::HashMap<String, bool>,
    pub drafts: Option<String>,
    pub draft_version: Option<&'static str>,
    pub editable_drafts: std::collections::HashSet<String>,
    pub metadata_only: bool,
    pub session: String,
    pub folder: String,
    pub period: Period,
    pub key: String,
    pub ids: std::collections::HashSet<String>,
    pub destinations: std::collections::HashSet<String>,
    pub more: bool,
    pub attachments: std::collections::HashMap<String, Vec<Attachment>>,
}

impl MailCursor {
    pub fn inline(&self, message: &str, attachment: &str) -> Option<&Attachment> {
        self.attachments
            .get(message)?
            .iter()
            .find(|f| f.id == attachment && f.content_id.is_some())
    }

    pub fn can_move(&self, ids: &[String], destination: &str) -> bool {
        self.destinations.contains(destination) && self.valid_selection(ids)
    }

    pub fn valid_selection(&self, ids: &[String]) -> bool {
        let mut unique = std::collections::HashSet::new();
        !ids.is_empty()
            && ids.len() <= 50
            && ids
                .iter()
                .all(|id| self.ids.contains(id) && unique.insert(id))
    }
}

#[derive(Clone, Serialize)]
pub struct MailFolder {
    pub id: String,
    pub name: String,
    pub kind: u8,
    pub parent: Option<String>,
}

#[derive(Default, Serialize)]
pub struct Inbox {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recovery: Option<recovery::Editor>,
    #[serde(rename = "recoveryFailed")]
    pub recovery_failed: bool,
    #[serde(rename = "cachedAt", skip_serializing_if = "Option::is_none")]
    pub cached_at: Option<i64>,
    #[serde(rename = "cacheFailed")]
    pub cache_failed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub html: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub image: Option<crate::domain::chat::image::ImagePart>,
    #[serde(skip)]
    pub inline_bytes: Option<Vec<u8>>,
    pub addresses: Vec<String>,
    pub session: String,
    pub folder: String,
    pub folders: Vec<MailFolder>,
    pub messages: Vec<Message>,
    pub removed: Vec<String>,
    pub partial: bool,
}

pub const MAX_ATTACHMENT: usize = 25 * 1024 * 1024;

#[derive(Clone, Serialize, serde::Deserialize)]
pub struct Attachment {
    pub id: String,
    pub name: String,
    pub size: Option<u64>,
    pub oversized: bool,
    #[serde(rename = "contentId", skip_serializing_if = "Option::is_none")]
    pub content_id: Option<String>,
    #[serde(skip)]
    pub reference: String,
}

#[derive(serde::Deserialize)]
pub struct SaveAttachment {
    pub session: String,
    pub message: String,
    pub attachment: String,
}

impl Attachment {
    pub fn new(name: &str, reference: &str, size: Option<u64>) -> Self {
        // The server can suggest only a leaf name, never a path. Remove
        // controls and direction overrides that could disguise the extension.
        let leaf = name.rsplit(['/', '\\']).next().unwrap_or_default();
        let name: String = leaf
            .chars()
            .filter(|c| {
                !c.is_control() && !matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
            })
            .map(|c| if ":*?\"<>|".contains(c) { '_' } else { c })
            .collect();
        let name = name.trim_matches([' ', '.']);
        let name = if name.is_empty() || name.len() > 240 {
            "attachment"
        } else {
            name
        };
        Self {
            id: uuid::Uuid::new_v4().to_string(),
            name: name.into(),
            size,
            oversized: size.is_some_and(|n| n > MAX_ATTACHMENT as u64),
            content_id: None,
            reference: reference.into(),
        }
    }
}

#[derive(Clone, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Invitation {
    #[serde(default)]
    pub cancelled: bool,
    #[serde(default)]
    pub removable: bool,
    #[serde(skip)]
    pub cancellation: Option<meeting::Cancellation>,
    pub start: i64,
    pub end: i64,
    pub organizer: String,
    pub location: String,
    pub series: bool,
    pub all_day: bool,
    pub response_requested: bool,
    pub occurrence: bool,
}

#[derive(Clone, Copy, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Attendance {
    Accept,
    Tentative,
    Decline,
}

#[derive(serde::Deserialize)]
pub struct MeetingReply {
    pub session: String,
    pub id: String,
    pub attendance: Attendance,
    pub notify: bool,
}

// A Sync Change may contain only a read flag. Omitted fields keep their values.
#[derive(Default, Clone, Serialize, serde::Deserialize)]
pub struct Message {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub invitation: Option<Invitation>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bcc: Option<String>,
    #[serde(rename = "editableDraft", skip_serializing_if = "Option::is_none")]
    pub editable_draft: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub conversation: Option<String>,
    /// ActiveSync conversation path, one ten-digit hexadecimal block per level.
    #[serde(rename = "conversationIndex", skip_serializing_if = "Option::is_none")]
    pub conversation_index: Option<String>,
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sender: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recipient: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cc: Option<String>,
    #[serde(rename = "replyTo", skip_serializing_if = "Option::is_none")]
    pub reply_to: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub subject: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub received: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub read: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub flagged: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub truncated: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub attachments: Option<Vec<Attachment>>,
}

/// Results are private to the turn. Only opaque handles are sent to the model.
pub enum ModelMailQuery {
    Inbox,
    Search(String),
    Listed(String),
}

#[derive(Default)]
pub struct ModelInbox {
    pub messages: Vec<ModelMessage>,
    pub partial: bool,
}
pub struct ModelMessage {
    /// Used only to group messages, never included in the tool output.
    pub conversation: Option<String>,
    pub id: String,
    pub sender: String,
    pub subject: String,
    pub received: i64,
    pub read: Option<bool>,
    pub text: String,
    pub truncated: bool,
}
pub type ModelMailReader = std::sync::Arc<
    dyn Fn(ModelMailQuery) -> Result<std::sync::Arc<ModelInbox>, MailError> + Send + Sync,
>;

pub trait MailSource {
    fn execute(
        &self,
        account: &Account,
        cancel: &AtomicBool,
        cursor: &mut MailCursor,
        request: &MailRequest,
    ) -> Result<Inbox, CalendarError>;
}

#[derive(Debug, thiserror::Error)]
pub enum MailError {
    #[error("Check the date, time and email addresses. Choose a future start time and remove duplicate addresses.")]
    MeetingInput,
    #[error("The meeting changed or can no longer be managed here. Refresh the calendar and check Exchange.")]
    MeetingChanged,
    #[error("Check your Exchange email address and remove any of your own addresses from the attendee list.")]
    MeetingOrganizer,
    #[error("Wait for the calendar to sync and try again.")]
    MeetingBusy,
    #[error("Exchange did not confirm the event. Check your calendar before trying again. Invitations were not sent.")]
    MeetingUnconfirmed,
    #[error("Exchange did not confirm removal. Refresh the calendar before trying again.")]
    RemovalUnconfirmed,
    #[error("Enter a different folder name of up to 255 characters.")]
    FolderName,
    #[error("A folder with this name already exists here.")]
    FolderExists,
    #[error("Exchange rejected this folder change. Refresh the folder list and check permissions.")]
    FolderChanged,
    #[error("Exchange did not confirm the change. Refresh the folder list before trying again.")]
    FolderUnconfirmed,
    #[error("Check the Markdown. Only HTTP and HTTPS links are supported. Attach images as files.")]
    Formatting,
    #[error("Exchange could not notify the organizer. Turn off the notification to update only your calendar.")]
    NotifyUnavailable,
    #[error("The invitation is no longer available. Refresh your inbox.")]
    Invitation,
    #[error("Exchange did not confirm your response. Check your calendar and refresh the inbox before trying again.")]
    ReplyUnconfirmed,
    #[error("Saving drafts requires a server with ActiveSync 16.0 or 16.1.")]
    DraftVersion,
    #[error("Exchange did not confirm the save. Check Drafts before trying again.")]
    DraftUnconfirmed,
    #[error("Could not update the draft. Refresh Drafts to check for changes.")]
    DraftConflict,
    #[error("Exchange search is unavailable. Check your query and try again.")]
    Search,
    #[error("Check your signature for unsupported characters and use up to 2,000 characters.")]
    Signature,
    #[error("Check the email address and keep up to 500 favorite contacts.")]
    Favorites,
    #[error("Formatted mail is unavailable. The plain text is still available.")]
    Html,
    #[error("Mail assistant unavailable. Check your model settings and try again.")]
    Assistant,
    #[error("Cannot display this image. Use PNG or JPEG up to 4 MiB.")]
    Image,
    #[error("Exchange did not confirm the flag change. Refresh the folder.")]
    FlagFailed,
    #[error("Exchange did not confirm the move. Refresh the folder.")]
    MoveFailed,
    #[error("Delivery is uncertain. Check Sent Items before retrying.")]
    Unconfirmed,
    #[error("Exchange rejected this message.")]
    SendFailed,
    #[error("Check recipients, subject and attachments.")]
    InvalidDraft,
    #[error("Exchange did not confirm the read status. Refresh the folder.")]
    ReadStatus,
    #[error("Attachments larger than 25 MiB cannot be downloaded.")]
    TooLarge,
    #[error("The attachment could not be saved. Check the destination and try again.")]
    Save,
    #[error("Could not download the attachment. Refresh the folder and try again.")]
    Download,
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
            Self::MeetingChanged => "mail.meetingChanged",
            Self::MeetingInput => "mail.meetingInput",
            Self::MeetingOrganizer => "mail.meetingOrganizer",
            Self::MeetingBusy => "mail.meetingBusy",
            Self::RemovalUnconfirmed => "mail.removalUnconfirmed",
            Self::MeetingUnconfirmed => "mail.meetingUnconfirmed",
            Self::FolderName => "mail.folderName",
            Self::FolderExists => "mail.folderExists",
            Self::FolderChanged => "mail.folderChanged",
            Self::FolderUnconfirmed => "mail.folderUnconfirmed",
            Self::Formatting => "mail.formatting",
            Self::FlagFailed => "mail.flagFailed",
            Self::Image => "mail.image",
            Self::NotifyUnavailable => "mail.notifyUnavailable",
            Self::Invitation => "mail.invitation",
            Self::ReplyUnconfirmed => "mail.replyUnconfirmed",
            Self::DraftVersion => "mail.draftVersion",
            Self::DraftUnconfirmed => "mail.draftUnconfirmed",
            Self::DraftConflict => "mail.draftConflict",
            Self::Search => "mail.search",
            Self::Favorites => "mail.favorites",
            Self::Signature => "mail.signature",
            Self::Html => "mail.html",
            Self::Assistant => "mail.assistant",
            Self::MoveFailed => "mail.moveFailed",
            Self::InvalidDraft => "mail.invalidDraft",
            Self::SendFailed => "mail.sendFailed",
            Self::Unconfirmed => "mail.unconfirmed",
            Self::ReadStatus => "mail.readStatus",
            Self::TooLarge => "mail.tooLarge",
            Self::Save => "mail.save",
            Self::Download => "mail.download",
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
            Self::MeetingChanged,
            Self::MeetingInput,
            Self::MeetingOrganizer,
            Self::MeetingBusy,
            Self::RemovalUnconfirmed,
            Self::MeetingUnconfirmed,
            Self::FolderName,
            Self::FolderExists,
            Self::FolderChanged,
            Self::FolderUnconfirmed,
            Self::Formatting,
            Self::FlagFailed,
            Self::Image,
            Self::NotifyUnavailable,
            Self::Invitation,
            Self::ReplyUnconfirmed,
            Self::DraftVersion,
            Self::DraftUnconfirmed,
            Self::DraftConflict,
            Self::Search,
            Self::Favorites,
            Self::Signature,
            Self::Html,
            Self::Assistant,
            Self::MoveFailed,
            Self::InvalidDraft,
            Self::SendFailed,
            Self::Unconfirmed,
            Self::ReadStatus,
            Self::TooLarge,
            Self::Save,
            Self::Download,
            Self::Disabled,
            Self::Detached,
            Self::Access,
            Self::Network,
            Self::Protocol,
            Self::Store,
        ]
    }
}

#[derive(Clone, Copy, Default, Serialize)]
pub struct MailSignal {
    pub changed: bool,
    pub notify: bool,
}

pub type MailSink = std::sync::Arc<dyn Fn(MailSignal) + Send + Sync>;

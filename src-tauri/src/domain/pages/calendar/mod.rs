//! One read-only work calendar. Only the day view crosses IPC in this direction.
pub mod links;
mod recurrence;
pub mod schedule;
pub mod zone;
use crate::domain::ui::ui_text::UiText;
use chrono::{NaiveDate, NaiveDateTime};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::{atomic::AtomicBool, Arc};
use zeroize::Zeroize;

#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
pub enum CalendarError {
    #[error("Check the server name, domain, user and password.")]
    Input,
    #[error("Exchange rejected the sign-in. Check your credentials before reconnecting.")]
    Auth,
    #[error("Exchange denied access to the primary calendar.")]
    Denied,
    #[error("The device policy is unsupported or has changed. Check with your administrator.")]
    Policy,
    #[error("Exchange requested a remote wipe. Kibo took no action. Contact your administrator.")]
    Wipe,
    #[error("Cannot reach Exchange. Check the network and HTTPS certificate.")]
    Network,
    #[error(
        "ActiveSync returned an invalid or incomplete response. The last saved calendar was kept."
    )]
    Protocol,
    #[error("The calendar needs a fresh sync. Try refreshing.")]
    Cursor,
    #[error(
        "Could not open or save the encrypted calendar. Check access to the master key and disk."
    )]
    Store,
    #[error("The account was disconnected or Meetings was disabled.")]
    Detached,
    #[error("A calendar is already connected or syncing.")]
    Busy,
    #[error("Select a date in the previous, current or next month.")]
    Range,
    #[error("Enter a whole number from 0 to 120 minutes.")]
    Delay,
}

impl UiText for CalendarError {
    fn code(&self) -> &'static str {
        match self {
            Self::Input => "calendar.input",
            Self::Auth => "calendar.auth",
            Self::Denied => "calendar.denied",
            Self::Policy => "calendar.policy",
            Self::Wipe => "calendar.wipe",
            Self::Network => "calendar.network",
            Self::Protocol => "calendar.protocol",
            Self::Cursor => "calendar.cursor",
            Self::Store => "calendar.store",
            Self::Detached => "calendar.detached",
            Self::Busy => "calendar.busy",
            Self::Delay => "calendar.delay",
            Self::Range => "calendar.range",
        }
    }
}

pub type Result<T> = std::result::Result<T, CalendarError>;
pub type CalendarSink = Arc<dyn Fn() + Send + Sync>;

#[derive(Deserialize, Serialize)]
pub struct Login {
    pub server: String,
    pub domain: String,
    pub login: String,
    pub password: String,
}

impl Drop for Login {
    fn drop(&mut self) {
        self.password.zeroize();
    }
}

impl Login {
    pub fn validate(&self) -> Result<()> {
        if self.server.len() > 253
            || self.server.split('.').any(|s| {
                s.is_empty()
                    || s.len() > 63
                    || s.starts_with('-')
                    || s.ends_with('-')
                    || !s.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
            })
            || [&self.domain, &self.login, &self.password]
                .iter()
                .any(|s| s.is_empty() || s.chars().any(char::is_control))
            || [&self.login, &self.domain]
                .iter()
                .any(|s| s.contains([':', '/', '\\', '"']) || s.trim() != s.as_str())
        {
            return Err(CalendarError::Input);
        }
        Ok(())
    }
}

#[derive(Serialize, Deserialize)]
pub struct Account {
    pub credentials: Login,
    pub device: String,
    pub policy_key: String,
    pub cache: Cache,
}
impl Drop for Account {
    fn drop(&mut self) {
        self.policy_key.zeroize();
    }
}

#[derive(Default, Serialize, Deserialize)]
pub struct Cache {
    #[serde(default)]
    pub owned: BTreeMap<String, super::mail::meeting::Owned>,
    #[serde(default)]
    pub mail: super::mail::MailSettings,
    #[serde(default)]
    pub schedule: schedule::Schedule,
    #[serde(default)]
    pub excluded: BTreeSet<String>,
    #[serde(default)]
    pub links_loaded: bool,
    #[serde(default)]
    pub uids_loaded: bool,
    pub folder: String,
    pub cursor: String,
    pub updated: i64,
    pub entries: BTreeMap<String, Entry>,
}

#[derive(Default, Serialize, Deserialize)]
pub struct Participation {
    pub uid: Option<String>,
    pub join_url: Option<String>,
    #[serde(default)]
    pub clear_join_url: bool,
    pub response: Option<u32>,
    pub attendees: Option<bool>,
    pub status: Option<u32>,
    pub all_day: Option<bool>,
}

// Times are UTC. The original slot, not the replacement time, identifies an exception.
#[derive(Serialize, Deserialize)]
pub struct Entry {
    pub start: NaiveDateTime,
    pub end: NaiveDateTime,
    pub subject: String,
    #[serde(flatten)]
    pub participation: Participation,
    pub zone: Option<zone::Zone>,
    pub rule: Option<Rule>,
    pub exceptions: Vec<Exception>,
}
#[derive(Serialize, Deserialize)]
pub struct Exception {
    #[serde(flatten)]
    pub participation: Participation,
    pub original: NaiveDateTime,
    pub removed: bool,
    pub start: Option<NaiveDateTime>,
    pub end: Option<NaiveDateTime>,
    pub subject: Option<String>,
}
#[derive(Serialize, Deserialize)]
pub struct Rule {
    pub kind: u32,
    pub interval: u32,
    pub days: u32,
    pub week_start: u32,
    pub day: u32,
    pub week: u32,
    pub month: u32,
    pub until: Option<NaiveDateTime>,
    pub limit: Option<u32>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Occurrence {
    pub join_url: Option<String>,
    pub id: String,
    pub version: String,
    pub start: i64,
    pub end: i64,
    pub subject: String,
    pub meeting: bool,
    pub eligible: bool,
    pub excluded: bool,
    pub all_day: bool,
    pub recurring: bool,
}
#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CalendarDay {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub create_session: Option<String>,
    pub managed: BTreeMap<String, String>,
    pub model_access: bool,
    pub delay_minutes: u8,
    pub automatic: bool,
    pub active: Option<schedule::ActiveRecording>,
    pub paused: bool,
    pub marked: BTreeSet<NaiveDate>,
    pub connected: bool,
    pub updated: Option<i64>,
    pub events: Vec<Occurrence>,
    pub archive: std::collections::BTreeMap<String, schedule::Archive>,
    pub syncing: bool,
    pub issue: Option<&'static str>,
    pub incomplete: bool,
}

impl Cache {
    // Expand each series once for the visible month, even if a different
    // month is selected. Midnight at the end is exclusive.
    pub fn marked(&self, device: &str, first: NaiveDate) -> BTreeSet<NaiveDate> {
        let last = first + chrono::Months::new(1) - chrono::Days::new(1);
        let mut dates = BTreeSet::new();
        for (id, event) in &self.entries {
            if let Ok(items) = event.range((device, &self.folder, id), first, last) {
                for item in items {
                    let local = |ms| {
                        chrono::DateTime::from_timestamp_millis(ms)
                            .map(|at| at.with_timezone(&chrono::Local).date_naive())
                    };
                    if let (Some(start), Some(end)) =
                        (local(item.start), local(item.start.max(item.end - 1)))
                    {
                        dates.extend(
                            start
                                .max(first)
                                .iter_days()
                                .take_while(|d| *d <= end.min(last)),
                        );
                    }
                }
            }
        }
        dates
    }

    pub fn day(&self, device: &str, date: NaiveDate) -> CalendarDay {
        self.agenda(device, date, date)
    }

    pub fn agenda(&self, device: &str, date: NaiveDate, last: NaiveDate) -> CalendarDay {
        let mut day = CalendarDay {
            model_access: self.schedule.model_access,
            delay_minutes: self.schedule.delay(),
            automatic: self.schedule.enabled_at.is_some(),
            active: self.schedule.recording(),
            connected: true,
            updated: Some(self.updated),
            ..Default::default()
        };
        for (id, event) in &self.entries {
            match event.range((device, &self.folder, id), date, last) {
                Ok(items) => day.events.extend(items),
                Err(_) => day.incomplete = true,
            }
        }
        for event in &mut day.events {
            event.excluded = self.excluded.contains(&event.id);
        }
        day.events
            .sort_by(|a, b| (a.start, &a.subject).cmp(&(b.start, &b.subject)));
        day
    }
}

pub type CalendarReader = Arc<dyn Fn(NaiveDate) -> Result<CalendarDay> + Send + Sync>;

pub trait CalendarStore: Send + Sync {
    fn load_recovery(&self) -> Result<Option<super::mail::recovery::Recovery>>;
    fn write_recovery(&self, draft: Option<&super::mail::recovery::Recovery>) -> Result<()>;
    fn load_mail(&self) -> Result<Option<super::mail::offline::OfflineInbox>>;
    fn save_mail(&self, mail: &super::mail::offline::OfflineInbox) -> Result<()>;
    fn clear_mail(&self) -> Result<()>;
    fn load(&self) -> Result<Option<Account>>;
    fn save(&self, account: &Account) -> Result<()>;
    fn clear(&self) -> Result<()>;
}

pub trait CalendarSource: Send + Sync {
    /// Changes are staged in a private copy. Publish only after the final page.
    fn refresh(&self, account: &mut Account, cancel: &AtomicBool) -> Result<()>;
}

#[cfg(test)]
impl CalendarError {
    pub fn ui_samples() -> Vec<Self> {
        vec![
            Self::Input,
            Self::Auth,
            Self::Denied,
            Self::Policy,
            Self::Wipe,
            Self::Network,
            Self::Protocol,
            Self::Cursor,
            Self::Store,
            Self::Detached,
            Self::Busy,
            Self::Range,
            Self::Delay,
        ]
    }
}

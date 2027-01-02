use super::{outgoing::valid_address, MailError};
use crate::domain::pages::calendar::Entry;
use chrono::{DateTime, Datelike, Utc};
use std::collections::HashSet;

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Meeting {
    pub session: String,
    pub subject: String,
    pub location: String,
    pub body: String,
    pub start: i64,
    pub end: i64,
    pub attendees: Vec<String>,
}

#[derive(serde::Serialize, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
pub enum Delivery {
    Personal,
    Sent,
    Unconfirmed,
}

#[derive(Clone, PartialEq, Eq)]
pub struct Cancellation {
    pub uid: String,
    pub start: i64,
    pub series: bool,
}

#[derive(serde::Serialize, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
pub enum Removal {
    Removed,
    Missing,
    Unmatched,
}

impl Cancellation {
    pub fn target(&self, cache: &crate::domain::pages::calendar::Cache) -> Result<String, Removal> {
        let mut matches = cache.entries.iter().filter(|(_, entry)| {
            entry.participation.uid.as_deref() == Some(self.uid.as_str())
        });
        let (id, entry) = matches.next().ok_or(Removal::Missing)?;
        // MeetingStatus 7 is a cancelled meeting received as an attendee.
        // Never delete an organizer's copy, a live event or a series for one occurrence.
        if matches.next().is_some() || entry.participation.status != Some(7)
            || entry.rule.is_some() != self.series || entry.start.and_utc().timestamp_millis() != self.start
        {
            return Err(Removal::Unmatched);
        }
        Ok(id.clone())
    }
}

pub struct Created {
    pub cursor: String,
    pub id: String,
    pub entry: Entry,
    pub delivery: Delivery,
}

impl Meeting {
    pub fn validate(&self, now: i64) -> Result<(), MailError> {
        let mut seen = HashSet::new();
        if self.subject.trim().is_empty()
            || [&self.subject, &self.location]
                .iter()
                .any(|v| v.chars().count() > 255 || v.chars().any(char::is_control))
            || self.body.len() > 32768
            || self
                .body
                .chars()
                .any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
            || self.start <= now
            || self.end <= self.start
            || self.end - self.start > 86_400_000
            || DateTime::<Utc>::from_timestamp_millis(self.end).is_none_or(|t| t.year() > 9999)
            || self.attendees.len() > 1000
            || self
                .attendees
                .iter()
                .any(|a| !valid_address(a) || !seen.insert(a.to_ascii_lowercase()))
        {
            return Err(MailError::MeetingInput);
        }
        Ok(())
    }

    pub fn organizer<'a>(&self, addresses: &'a [String]) -> Result<&'a str, MailError> {
        addresses
            .first()
            .filter(|a| {
                valid_address(a)
                    && !addresses.iter().any(|own| {
                        self.attendees
                            .iter()
                            .any(|guest| guest.eq_ignore_ascii_case(own))
                    })
            })
            .map(String::as_str)
            .ok_or(MailError::MeetingOrganizer)
    }
}

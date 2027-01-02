use super::{revoked, Account, Arc, AtomicBool, Calendar, Ordering, Utc};
use crate::domain::pages::mail::{
    meeting::{Created, Delivery, Meeting, Removal},
    MailCursor, MailError,
};

impl Calendar {
    pub fn create_meeting(
        &self,
        enabled: bool,
        meeting: Meeting,
        create: impl FnOnce(&Account, &AtomicBool, &Meeting) -> Result<Created, MailError>,
    ) -> Result<Delivery, MailError> {
        if !enabled {
            return Err(MailError::Disabled);
        }
        meeting.validate(Utc::now().timestamp_millis())?;
        self.write_calendar(
            &meeting.session,
            |_| Ok(()),
            |account, token, ()| {
                let created = create(account, token, &meeting)?;
                account.cache.cursor = created.cursor;
                account.cache.entries.insert(created.id, created.entry);
                Ok(created.delivery)
            },
        )
    }

    pub fn remove_cancelled(
        &self,
        enabled: bool,
        session: &str,
        message: &str,
        remove: impl FnOnce(&Account, &AtomicBool, &str) -> Result<String, MailError>,
    ) -> Result<Removal, MailError> {
        if !enabled {
            return Err(MailError::Disabled);
        }
        let authorize = |cursor: &MailCursor| {
            if !cursor.inbox || !cursor.ids.contains(message) {
                return Err(MailError::Invitation);
            }
            cursor
                .cancellations
                .get(message)
                .cloned()
                .ok_or(MailError::Invitation)
        };
        let result = self.write_calendar(session, authorize, |account, token, cancellation| {
            // Reserve the SyncKey across the refresh and delete. The letter
            // alone cannot establish that the current event is cancelled.
            self.source.refresh(account, token)?;
            account.cache.updated = Utc::now().timestamp_millis();
            let id = match cancellation.target(&account.cache) {
                Ok(id) => id,
                Err(outcome) => return Ok(outcome),
            };
            if token.load(Ordering::Acquire) {
                return Err(MailError::Detached);
            }
            account.cache.cursor = remove(account, token, &id)?;
            account.cache.entries.remove(&id);
            Ok(Removal::Removed)
        });
        if matches!(
            result,
            Ok(Removal::Removed) | Err(MailError::RemovalUnconfirmed)
        ) {
            if let Some(cursor) = self
                .lock()
                .mail_cursor
                .as_mut()
                .filter(|c| c.session == session)
            {
                cursor.cancellations.remove(message);
            }
        }
        result
    }

    fn write_calendar<A, T>(
        &self,
        session: &str,
        authorize: impl FnOnce(&MailCursor) -> Result<A, MailError>,
        write: impl FnOnce(&mut Account, &AtomicBool, A) -> Result<T, MailError>,
    ) -> Result<T, MailError> {
        let token = Arc::new(AtomicBool::new(false));
        let (device, grant) = {
            let mut state = self.lock();
            if !state.enabled || revoked(state.issue) {
                return Err(MailError::Access);
            }
            let cursor = state
                .mail_cursor
                .as_ref()
                .filter(|c| c.session == session)
                .ok_or(MailError::Detached)?;
            let grant = authorize(cursor)?;
            if state.active.is_some() || state.mail_request.is_some() || !state.synced {
                return Err(MailError::MeetingBusy);
            }
            let device = state
                .snapshot
                .as_ref()
                .ok_or(MailError::Detached)?
                .0
                .clone();
            // The write consumes the calendar SyncKey. Reserve it until publication.
            state.active = Some(token.clone());
            state.mail_request = Some(token.clone());
            (device, grant)
        };
        let result = (|| {
            let mut account = self.store.load()?.ok_or(MailError::Detached)?;
            if account.device != device || token.load(Ordering::Acquire) {
                return Err(MailError::Detached);
            }
            write(&mut account, &token, grant).map(|output| (account, output))
        })();
        let mut state = self.lock();
        if !state
            .active
            .as_ref()
            .is_some_and(|t| Arc::ptr_eq(t, &token))
        {
            return result.map(|(_, output)| output);
        }
        state.active = None;
        if state
            .mail_request
            .as_ref()
            .is_some_and(|t| Arc::ptr_eq(t, &token))
        {
            state.mail_request = None;
        }
        if std::mem::take(&mut state.refresh_after_sync)
            || matches!(
                result,
                Ok(_) | Err(MailError::MeetingUnconfirmed | MailError::RemovalUnconfirmed)
            )
        {
            state.next = 0;
        }
        let outcome = result.map(|(mut account, output)| {
            if let Some((_, current)) = &state.snapshot {
                account.cache.excluded.clone_from(&current.excluded);
                account.cache.schedule.clone_from(&current.schedule);
                account.cache.mail.clone_from(&current.mail);
            }
            // A failed local save must never prompt a duplicate write.
            if let Err(error) = self.store.save(&account) {
                state.issue = Some(error);
                state.synced = false;
            } else {
                state.snapshot = Some((device, Arc::new(std::mem::take(&mut account.cache))));
            }
            output
        });
        drop(state);
        self.changed();
        outcome
    }
}

#[cfg(test)]
mod tests {
    use super::super::tests::{calendar, login, Memory};
    use super::*;
    use crate::domain::pages::{
        calendar::{CalendarStore, Entry},
        mail::MailCursor,
    };

    #[test]
    fn cancellation_takes_only_a_unique_cancelled_attendee_event_from_the_live_inbox() {
        use crate::domain::pages::mail::meeting::Cancellation;
        let store = Arc::new(Memory::default());
        let start = Utc::now().naive_utc();
        let calendar = calendar(store.clone(), move |account| {
            account.cache.entries.insert(
                "calendar-id".into(),
                Entry {
                    subject: "Planning".into(),
                    start,
                    end: start + chrono::Duration::minutes(30),
                    participation: crate::domain::pages::calendar::Participation {
                        status: Some(7),
                        uid: Some("uid".into()),
                        ..Default::default()
                    },
                    zone: None,
                    rule: None,
                    exceptions: vec![],
                },
            );
            Ok(())
        });
        calendar.connect(login(), true).unwrap();
        let mut cancel = Cancellation {
            uid: "uid".into(),
            start: start.and_utc().timestamp_millis(),
            series: false,
        };
        let mut account = store.load().unwrap().unwrap();
        for status in [3, 5, 1] {
            account
                .cache
                .entries
                .get_mut("calendar-id")
                .unwrap()
                .participation
                .status = Some(status);
            assert_eq!(cancel.target(&account.cache), Err(Removal::Unmatched));
        }
        account
            .cache
            .entries
            .get_mut("calendar-id")
            .unwrap()
            .participation
            .status = Some(7);
        cancel.series = true;
        assert_eq!(cancel.target(&account.cache), Err(Removal::Unmatched));
        cancel.series = false;
        calendar.lock().mail_cursor = Some(MailCursor {
            session: "live".into(),
            inbox: true,
            ids: ["mail-id".into()].into(),
            cancellations: [("mail-id".into(), cancel)].into(),
            ..Default::default()
        });
        for (session, id) in [("stale", "mail-id"), ("live", "calendar-id")] {
            assert!(calendar
                .remove_cancelled(true, session, id, |_, _, _| panic!())
                .is_err());
        }
        let result = calendar.remove_cancelled(true, "live", "mail-id", |_, _, id| {
            assert_eq!(id, "calendar-id");
            Ok("new-key".into())
        });
        assert_eq!(result.unwrap(), Removal::Removed);
        let account = store.load().unwrap().unwrap();
        assert_eq!(account.cache.cursor, "new-key");
        assert!(account.cache.entries.is_empty());
        assert!(calendar
            .remove_cancelled(true, "live", "mail-id", |_, _, _| panic!())
            .is_err());
    }

    #[test]
    fn only_a_live_session_can_advance_the_calendar_cursor() {
        let store = Arc::new(Memory::default());
        let calendar = calendar(store.clone(), |_| Ok(()));
        calendar.connect(login(), true).unwrap();
        calendar.lock().mail_cursor = Some(MailCursor {
            session: "live".into(),
            ..Default::default()
        });
        let now = Utc::now();
        let meeting = |session: &str| Meeting {
            session: session.into(),
            subject: "Test".into(),
            body: String::new(),
            location: String::new(),
            attendees: vec![],
            start: now.timestamp_millis() + 60000,
            end: now.timestamp_millis() + 120000,
        };
        for (enabled, session) in [(false, "live"), (true, "stale")] {
            assert!(calendar
                .create_meeting(enabled, meeting(session), |_, _, _| panic!())
                .is_err());
        }
        let result = calendar.create_meeting(true, meeting("live"), |_, _, draft| {
            assert!(calendar.lock().active.is_some());
            let start = now.naive_utc() + chrono::Duration::minutes(1);
            Ok(Created {
                cursor: "new".into(),
                id: "event".into(),
                delivery: Delivery::Personal,
                entry: Entry {
                    subject: draft.subject.clone(),
                    start,
                    end: start + chrono::Duration::minutes(1),
                    participation: Default::default(),
                    zone: None,
                    rule: None,
                    exceptions: vec![],
                },
            })
        });
        assert_eq!(result.unwrap(), Delivery::Personal);
        let account = store.load().unwrap().unwrap();
        assert_eq!(account.cache.cursor, "new");
        assert_eq!(account.cache.entries["event"].subject, "Test");
    }
}

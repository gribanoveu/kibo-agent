use super::{revoked, Account, Arc, AtomicBool, Calendar, Ordering, Utc};
use crate::domain::pages::mail::{
    meeting::{Created, Delivery, Meeting},
    MailError,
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
        let token = Arc::new(AtomicBool::new(false));
        let device = {
            let mut state = self.lock();
            if !state.enabled || revoked(state.issue) {
                return Err(MailError::Access);
            }
            if state
                .mail_cursor
                .as_ref()
                .is_none_or(|c| c.session != meeting.session)
            {
                return Err(MailError::Detached);
            }
            if state.active.is_some() || state.mail_request.is_some() || !state.synced {
                return Err(MailError::MeetingBusy);
            }
            let device = state
                .snapshot
                .as_ref()
                .ok_or(MailError::Detached)?
                .0
                .clone();
            // The Add consumes the calendar SyncKey. Reserve it until publication.
            state.active = Some(token.clone());
            state.mail_request = Some(token.clone());
            device
        };
        let result = (|| {
            let account = self.store.load()?.ok_or(MailError::Detached)?;
            if account.device != device || token.load(Ordering::Acquire) {
                return Err(MailError::Detached);
            }
            create(&account, &token, &meeting).map(|created| (account, created))
        })();
        let mut state = self.lock();
        if !state
            .active
            .as_ref()
            .is_some_and(|t| Arc::ptr_eq(t, &token))
        {
            return result.map(|(_, created)| created.delivery);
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
            || matches!(result, Ok(_) | Err(MailError::MeetingUnconfirmed))
        {
            state.next = 0;
        }
        let delivery = result.map(|(mut account, created)| {
            if let Some((_, current)) = &state.snapshot {
                account.cache.excluded.clone_from(&current.excluded);
                account.cache.schedule.clone_from(&current.schedule);
                account.cache.mail.clone_from(&current.mail);
            }
            account.cache.cursor = created.cursor;
            account.cache.entries.insert(created.id, created.entry);
            // A local failure after a confirmed write must never prompt a second Add.
            if let Err(error) = self.store.save(&account) {
                state.issue = Some(error);
                state.synced = false;
            } else {
                state.snapshot = Some((device, Arc::new(std::mem::take(&mut account.cache))));
            }
            created.delivery
        });
        drop(state);
        self.changed();
        delivery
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

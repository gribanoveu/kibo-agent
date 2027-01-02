use super::{revoked, Account, Arc, AtomicBool, Cache, Calendar, Ordering, State, Utc};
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
        self.reserve_calendar(
            |state| {
                let from_mail = state
                    .mail_cursor
                    .as_ref()
                    .is_some_and(|c| c.session == meeting.session);
                let from_calendar = state.create_session.as_ref() == Some(&meeting.session);
                if from_mail || from_calendar {
                    Ok(())
                } else {
                    Err(MailError::Detached)
                }
            },
            |account, token, ()| {
                let created = create(account, token, &meeting)?;
                if let Some(uid) = created.entry.participation.uid.clone() {
                    account
                        .cache
                        .owned
                        .insert(created.id.clone(), meeting.ownership(uid, 0)?);
                }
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
        self.reserve_calendar(
            |state| {
                let cursor = state
                    .mail_cursor
                    .as_ref()
                    .filter(|c| c.session == session)
                    .ok_or(MailError::Detached)?;
                authorize(cursor)
            },
            write,
        )
    }

    pub fn edit_meeting(
        &self,
        enabled: bool,
        revision: &str,
        read: impl FnOnce(&Account, &AtomicBool, &str) -> Result<Meeting, MailError>,
    ) -> Result<Meeting, MailError> {
        if !enabled {
            return Err(MailError::Disabled);
        }
        let device = authorized(&self.lock(), revision)?;
        let account = self.store.load()?.ok_or(MailError::Detached)?;
        if account.device != device {
            return Err(MailError::Detached);
        }
        let (id, _) = owned(&account.cache, revision)?;
        let meeting = read(&account, &AtomicBool::new(false), id)?;
        verify(&account.cache, id, &meeting)?;
        if authorized(&self.lock(), revision)? != device {
            return Err(MailError::Detached);
        }
        Ok(meeting)
    }

    pub fn revise_meeting(
        &self,
        enabled: bool,
        draft: Meeting,
        cancel: bool,
        read: impl FnOnce(&Account, &AtomicBool, &str) -> Result<Meeting, MailError>,
        revise: impl FnOnce(&Account, &AtomicBool, &str, &Meeting, bool) -> Result<Created, MailError>,
    ) -> Result<Delivery, MailError> {
        if !enabled {
            return Err(MailError::Disabled);
        }
        draft.validate(Utc::now().timestamp_millis())?;
        self.reserve_calendar(
            |state| authorized(state, &draft.session),
            |account, token, device| {
                if device != account.device {
                    return Err(MailError::Detached);
                }
                self.source.refresh(account, token)?;
                account.cache.updated = Utc::now().timestamp_millis();
                let (id, marker) = owned(&account.cache, &draft.session)?;
                let current = read(account, token, id)?;
                verify(&account.cache, id, &current)?;
                if draft.attendees != current.attendees
                    || draft.repeat != current.repeat
                    || (cancel && draft.digest()? != marker.digest)
                {
                    return Err(MailError::MeetingChanged);
                }
                let sequence = marker
                    .sequence
                    .checked_add(1)
                    .ok_or(MailError::MeetingChanged)?;
                let next = draft.ownership(marker.uid.clone(), sequence)?;
                if token.load(Ordering::Acquire) {
                    return Err(MailError::Detached);
                }
                let changed = revise(account, token, id, &draft, cancel)?;
                let id = id.to_owned();
                account.cache.cursor = changed.cursor;
                if cancel {
                    account.cache.entries.remove(&id);
                    account.cache.owned.remove(&id);
                } else {
                    account.cache.owned.insert(id.clone(), next);
                    account.cache.entries.insert(id, changed.entry);
                }
                Ok(changed.delivery)
            },
        )
    }

    fn reserve_calendar<A, T>(
        &self,
        authorize: impl FnOnce(&State) -> Result<A, MailError>,
        write: impl FnOnce(&mut Account, &AtomicBool, A) -> Result<T, MailError>,
    ) -> Result<T, MailError> {
        let token = Arc::new(AtomicBool::new(false));
        let (device, grant) = {
            let mut state = self.lock();
            if !state.enabled || revoked(state.issue) {
                return Err(MailError::Access);
            }
            let grant = authorize(&state)?;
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

fn authorized(state: &State, revision: &str) -> Result<String, MailError> {
    if !state.enabled || revoked(state.issue) {
        return Err(MailError::Access);
    }
    let (device, cache) = state.snapshot.as_ref().ok_or(MailError::Detached)?;
    owned(cache, revision)?;
    Ok(device.clone())
}

fn owned<'a>(
    cache: &'a Cache,
    revision: &str,
) -> Result<(&'a str, &'a crate::domain::pages::mail::meeting::Owned), MailError> {
    let (id, marker) = cache
        .owned
        .iter()
        .find(|(_, m)| m.revision == revision)
        .ok_or(MailError::MeetingChanged)?;
    let entry = cache.entries.get(id).ok_or(MailError::MeetingChanged)?;
    if entry.participation.uid.as_ref() != Some(&marker.uid)
        || entry.participation.status.unwrap_or(0) > 1
        || !entry.exceptions.is_empty()
        || entry.start <= Utc::now().naive_utc()
    {
        return Err(MailError::MeetingChanged);
    }
    Ok((id, marker))
}

fn verify(cache: &Cache, id: &str, meeting: &Meeting) -> Result<(), MailError> {
    let (target, marker) = owned(cache, &meeting.session)?;
    if target != id || marker.digest != meeting.digest()? {
        return Err(MailError::MeetingChanged);
    }
    meeting.validate(Utc::now().timestamp_millis())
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
    fn calendar_creation_needs_no_inbox_but_cannot_follow_a_reconnect() {
        let calendar = calendar(Arc::new(Memory::default()), |_| Ok(()));
        calendar.connect(login(), true).unwrap();
        let session = calendar.day(None, None).unwrap().create_session.unwrap();
        let start = Utc::now().timestamp_millis() + 60_000;
        let draft = || Meeting {
            session: session.clone(),
            subject: "Plan".into(),
            start,
            end: start + 1_800_000,
            repeat: None,
            body: String::new(),
            location: String::new(),
            attendees: vec![],
        };
        assert!(calendar.lock().mail_cursor.is_none());
        assert!(matches!(
            calendar.create_meeting(true, draft(), |_, _, _| Err(MailError::Network)),
            Err(MailError::Network)
        ));
        calendar.disconnect().unwrap();
        calendar.connect(login(), true).unwrap();
        assert!(matches!(
            calendar.create_meeting(true, draft(), |_, _, _| panic!()),
            Err(MailError::Detached)
        ));
    }

    // A confirmed calendar write wakes the worker for an immediate refresh.
    // Wait until it has published a new deadline before taking the next SyncKey.
    fn wait_for_refresh(calendar: &Calendar) {
        use std::time::{Duration, Instant};
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            let state = calendar.lock();
            if state.next > 0 && state.active.is_none() {
                return;
            }
            drop(state);
            assert!(Instant::now() < deadline, "calendar refresh did not finish");
            std::thread::sleep(Duration::from_millis(2));
        }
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
            repeat: None,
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
                    participation: crate::domain::pages::calendar::Participation {
                        uid: Some("uid".into()),
                        ..Default::default()
                    },
                    zone: None,
                    rule: None,
                    exceptions: vec![],
                },
            })
        });
        assert_eq!(result.unwrap(), Delivery::Personal);
        wait_for_refresh(&calendar);
        let account = store.load().unwrap().unwrap();
        assert_eq!(account.cache.cursor, "new");
        assert_eq!(account.cache.entries["event"].subject, "Test");
        let revision = &account.cache.owned["event"].revision;
        let mut moved = meeting(revision);
        moved.start += 60_000;
        moved.end += 60_000;
        assert!(calendar
            .edit_meeting(true, "stale", |_, _, _| panic!())
            .is_err());
        assert!(calendar
            .revise_meeting(
                true,
                meeting(revision),
                true,
                |_, _, _| Ok(moved),
                |_, _, _, _, _| panic!()
            )
            .is_err());
        let mut edit = meeting(revision);
        edit.subject = "Updated".into();
        calendar
            .revise_meeting(
                true,
                edit,
                false,
                |_, _, _| Ok(meeting(revision)),
                |_, _, id, draft, cancel| {
                    assert!(!cancel);
                    assert_eq!(draft.subject, "Updated");
                    let mut entry: Entry = serde_json::from_value(
                        serde_json::to_value(&account.cache.entries[id]).unwrap(),
                    )
                    .unwrap();
                    entry.subject = draft.subject.clone();
                    Ok(Created {
                        cursor: "changed".into(),
                        id: id.into(),
                        delivery: Delivery::Personal,
                        entry,
                    })
                },
            )
            .unwrap();
        wait_for_refresh(&calendar);
        assert!(calendar
            .edit_meeting(true, revision, |_, _, _| panic!())
            .is_err());
        let updated = store.load().unwrap().unwrap();
        let marker = &updated.cache.owned["event"];
        assert_eq!(marker.sequence, 1);
        let revised = || Meeting {
            subject: "Updated".into(),
            ..meeting(&marker.revision)
        };
        calendar
            .revise_meeting(
                true,
                revised(),
                true,
                |_, _, _| Ok(revised()),
                |_, _, id, _, cancel| {
                    assert!(cancel);
                    let entry = serde_json::from_value(
                        serde_json::to_value(&updated.cache.entries[id]).unwrap(),
                    )
                    .unwrap();
                    Ok(Created {
                        cursor: "cancelled".into(),
                        id: id.into(),
                        delivery: Delivery::Personal,
                        entry,
                    })
                },
            )
            .unwrap();
        assert!(store.load().unwrap().unwrap().cache.owned.is_empty());
        assert!(store.load().unwrap().unwrap().cache.entries.is_empty());
    }
}

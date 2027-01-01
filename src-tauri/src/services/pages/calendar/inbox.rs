//! An opt-in, in-memory index of the last seven days. The worker has no
//! access to the page's session, attachment handles or pagination state.
use super::{revoked, Calendar};
use crate::domain::pages::{
    calendar::CalendarError,
    mail::{Inbox, MailCursor, MailRequest, MailSignal, MailSink, MailSource, Period},
};
use std::collections::{HashMap, HashSet};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    mpsc, Arc,
};
use std::time::{Duration, Instant};

const INTERVAL: Duration = Duration::from_secs(120);

#[derive(Default)]
pub(super) struct Watch {
    token: Option<Arc<AtomicBool>>,
    folder: String,
    unread: Option<HashSet<String>>,
    known: HashSet<String>,
    edits: HashMap<String, bool>,
}

impl Watch {
    pub(super) fn stop(&mut self) {
        if let Some(token) = self.token.take() {
            token.store(true, Ordering::Release);
        }
        *self = Self::default();
    }

    pub(super) fn local_change(&mut self, folder: &str, batch: &Inbox) {
        if self.folder != folder {
            return;
        }
        if let Some(unread) = &mut self.unread {
            for id in &batch.removed {
                unread.remove(id);
                self.edits.insert(id.clone(), false);
            }
            for m in &batch.messages {
                match m.read {
                    Some(true) => {
                        unread.remove(&m.id);
                        self.edits.insert(m.id.clone(), false);
                    }
                    Some(false) => {
                        if self.known.contains(&m.id) {
                            unread.insert(m.id.clone());
                            self.edits.insert(m.id.clone(), true);
                        }
                    }
                    None => (),
                }
            }
        }
    }
}

struct Index {
    token: Arc<AtomicBool>,
    cursor: MailCursor,
    unread: HashSet<String>,
    baseline: bool,
    blocked: bool,
    started: i64,
    next: Instant,
}

impl Index {
    fn new(token: Arc<AtomicBool>) -> Self {
        Self {
            token,
            cursor: MailCursor {
                metadata_only: true,
                ..Default::default()
            },
            unread: HashSet::new(),
            baseline: false,
            blocked: false,
            started: chrono::Utc::now().timestamp_millis(),
            next: Instant::now(),
        }
    }

    fn apply_edits(&mut self, watch: &mut Watch) {
        for (id, unread) in watch.edits.drain() {
            if unread && self.cursor.ids.contains(&id) {
                self.unread.insert(id);
            } else {
                self.unread.remove(&id);
            }
        }
    }

    fn poll(
        &mut self,
        calendar: &Calendar,
        source: &dyn MailSource,
        device: &str,
    ) -> Result<MailSignal, CalendarError> {
        let account = calendar.store.load()?.ok_or(CalendarError::Detached)?;
        if account.device != device || self.token.load(Ordering::Acquire) {
            return Err(CalendarError::Detached);
        }
        let mut cursor = self.cursor.clone();
        let request = if cursor.key.is_empty() {
            MailRequest::Open {
                folder: None,
                period: Period::Week,
            }
        } else {
            MailRequest::More {
                session: String::new(),
            }
        };
        let batch = source.execute(&account, &self.token, &mut cursor, &request)?;
        let mut signal = MailSignal::default();
        for id in batch.removed {
            self.unread.remove(&id);
            signal.changed = self.baseline;
        }
        for m in batch.messages {
            signal.changed = self.baseline;
            let new = !self.cursor.ids.contains(&m.id);
            if m.read == Some(false) {
                if new && self.baseline && m.received.is_none_or(|date| date >= self.started) {
                    signal.notify = true;
                }
                self.unread.insert(m.id);
            } else if m.read == Some(true) {
                self.unread.remove(&m.id);
            }
        }
        self.cursor = cursor;
        self.baseline |= !self.cursor.more;
        Ok(signal)
    }
}

impl Calendar {
    pub fn set_mail_enabled(&self, enabled: bool) {
        self.mail_enabled.store(enabled, Ordering::Release);
        if !enabled {
            self.cancel_mail();
            let mut state = self.lock();
            state.revoke_mail_grant();
            state.watch.stop();
        }
        self.wake_inbox();
    }

    pub fn mail_unread(&self) -> Option<usize> {
        self.lock().watch.unread.as_ref().map(HashSet::len)
    }

    pub(super) fn wake_inbox(&self) {
        if let Some(tx) = self.inbox_wake.get() {
            let _ = tx.try_send(());
        }
    }

    pub fn start_inbox(
        self: &Arc<Self>,
        source: Arc<dyn MailSource + Send + Sync>,
        sink: MailSink,
    ) {
        let (tx, rx) = mpsc::sync_channel(1);
        if self.inbox_wake.set(tx).is_err() {
            return;
        }
        let weak = Arc::downgrade(self);
        std::thread::spawn(move || {
            let mut index = None;
            let mut previous = None;
            loop {
                let Some(calendar) = weak.upgrade() else {
                    break;
                };
                let (delay, signal) = calendar.inbox_step(&mut index, source.as_ref());
                let count = calendar.mail_unread();
                if previous != count || signal.changed {
                    previous = count;
                    sink(signal);
                }
                drop(calendar);
                match delay {
                    Some(d) => {
                        if matches!(
                            rx.recv_timeout(d),
                            Err(mpsc::RecvTimeoutError::Disconnected)
                        ) {
                            break;
                        }
                    }
                    None => {
                        if rx.recv().is_err() {
                            break;
                        }
                    }
                }
            }
        });
    }

    fn inbox_step(
        &self,
        slot: &mut Option<Index>,
        source: &dyn MailSource,
    ) -> (Option<Duration>, MailSignal) {
        let quiet = MailSignal::default();
        let device = {
            let mut state = self.lock();
            let device = state
                .snapshot
                .as_ref()
                .filter(|(_, cache)| {
                    cache.mail.background
                        && self.mail_enabled.load(Ordering::Acquire)
                        && !revoked(state.issue)
                })
                .map(|(device, _)| device.clone());
            let Some(device) = device else {
                state.watch.stop();
                *slot = None;
                return (None, quiet);
            };
            if state.watch.token.is_none() {
                let token = Arc::new(AtomicBool::new(false));
                state.watch.token = Some(token.clone());
                *slot = Some(Index::new(token));
            }
            device
        };
        let Some(index) = slot else {
            return (None, quiet);
        };
        if index.blocked {
            return (None, quiet);
        }
        let wait = index.next.saturating_duration_since(Instant::now());
        if !wait.is_zero() {
            return (Some(wait), quiet);
        }
        // A later server delta supersedes edits confirmed before this request.
        if index.baseline {
            index.apply_edits(&mut self.lock().watch);
        }
        let result = index.poll(self, source, &device);
        let mut state = self.lock();
        if index.token.load(Ordering::Acquire) || revoked(state.issue) {
            return (Some(Duration::ZERO), quiet);
        }
        let mut signal = quiet;
        let mut delay = INTERVAL;
        match result {
            Ok(mut update) => {
                if index.cursor.more {
                    delay = Duration::from_secs(2);
                }
                if index.baseline {
                    // Local confirmations can arrive while a server page is in flight.
                    index.apply_edits(&mut state.watch);
                    state.watch.folder.clone_from(&index.cursor.folder);
                    state.watch.known.clone_from(&index.cursor.ids);
                    state.watch.unread = Some(index.unread.clone());
                    update.notify &= state
                        .snapshot
                        .as_ref()
                        .is_some_and(|(_, c)| c.mail.notifications);
                    signal = update;
                }
            }
            Err(CalendarError::Cursor) => {
                *index = Index::new(index.token.clone());
                delay = Duration::from_secs(10);
            }
            Err(e) if revoked(Some(e)) => {
                index.blocked = true;
                state.watch.unread = None;
                return (None, quiet);
            }
            Err(_) => (),
        }
        index.next = Instant::now() + delay;
        (Some(delay), signal)
    }
}

#[cfg(test)]
mod tests {
    use super::super::tests::{calendar, login, Memory};
    use super::*;
    use crate::domain::pages::{
        calendar::{Account, Result},
        mail::Message,
    };
    use std::cell::Cell;

    struct Feed<F>(F);
    impl<F: Fn(&mut MailCursor, &AtomicBool) -> Result<Inbox>> MailSource for Feed<F> {
        fn execute(
            &self,
            _: &Account,
            cancel: &AtomicBool,
            cursor: &mut MailCursor,
            _: &MailRequest,
        ) -> Result<Inbox> {
            assert!(cursor.metadata_only);
            (self.0)(cursor, cancel)
        }
    }

    fn connected() -> Arc<Calendar> {
        let c = calendar(Arc::new(Memory::default()), |a| {
            a.cache.mail.background = true;
            a.cache.mail.notifications = true;
            Ok(())
        });
        c.connect(login(), true).unwrap();
        c.set_mail_enabled(true);
        c
    }

    fn step(
        c: &Calendar,
        slot: &mut Option<Index>,
        f: impl Fn(&mut MailCursor, &AtomicBool) -> Result<Inbox>,
    ) -> MailSignal {
        if let Some(i) = slot {
            i.next = Instant::now();
        }
        c.inbox_step(slot, &Feed(f)).1
    }

    #[test]
    fn baseline_spans_pages_and_notifies_only_new_unread_messages() {
        let c = connected();
        let mut slot = None;
        for (id, more, read, notify) in [
            ("a", true, false, false),
            ("b", false, false, false),
            ("a", false, true, false),
            ("a", false, false, false),
            ("new", false, false, true),
        ] {
            let signal = step(&c, &mut slot, |cursor, _| {
                cursor.folder = "in".into();
                cursor.key = id.into();
                cursor.more = more;
                cursor.ids.insert(id.into());
                Ok(Inbox {
                    messages: vec![Message {
                        id: id.into(),
                        read: Some(read),
                        ..Default::default()
                    }],
                    ..Default::default()
                })
            });
            assert_eq!(signal.notify, notify);
            if more {
                assert_eq!(c.mail_unread(), None);
            }
        }
        assert_eq!(c.mail_unread(), Some(3));
        assert!(c.lock().mail_cursor.is_none());
        let signal = step(&c, &mut slot, |_, _| {
            c.lock().watch.local_change(
                "in",
                &Inbox {
                    removed: vec!["new".into()],
                    ..Default::default()
                },
            );
            Ok(Inbox::default())
        });
        assert!(!signal.notify);
        assert_eq!(c.mail_unread(), Some(2));
        step(&c, &mut slot, |_, _| Err(CalendarError::Network));
        assert_eq!(c.mail_unread(), Some(2));
        step(&c, &mut slot, |_, _| Err(CalendarError::Cursor));
        assert!(
            !step(&c, &mut slot, |cursor, _| {
                assert!(cursor.key.is_empty());
                Ok(Inbox::default())
            })
            .notify
        );
        assert_eq!(c.mail_unread(), Some(0));
    }

    #[test]
    fn a_later_server_change_supersedes_a_local_read() {
        let c = connected();
        let mut slot = None;
        let batch = |read| Inbox {
            messages: vec![Message {
                id: "a".into(),
                read: Some(read),
                ..Default::default()
            }],
            ..Default::default()
        };
        step(&c, &mut slot, |cursor, _| {
            cursor.folder = "in".into();
            cursor.ids.insert("a".into());
            Ok(batch(false))
        });
        c.lock().watch.local_change("in", &batch(true));
        assert_eq!(c.mail_unread(), Some(0));
        let update = step(&c, &mut slot, |_, _| Ok(batch(false)));
        assert_eq!(c.mail_unread(), Some(1));
        assert!(!update.notify);
    }

    #[test]
    fn background_stops_on_denial_disconnect_or_feature_removal() {
        let c = connected();
        let mut slot = None;
        let calls = Cell::new(0);
        for _ in 0..2 {
            step(&c, &mut slot, |_, _| {
                calls.set(calls.get() + 1);
                Err(CalendarError::Auth)
            });
        }
        assert_eq!(calls.get(), 1);
        c.set_mail_enabled(false);
        step(&c, &mut slot, |_, _| panic!("disabled"));
        c.set_mail_enabled(true);
        step(&c, &mut slot, |_, token| {
            c.disconnect().unwrap();
            assert!(token.load(Ordering::Acquire));
            Ok(Inbox::default())
        });
        assert_eq!(c.mail_unread(), None);
        step(&c, &mut slot, |_, _| panic!("disconnected"));
    }
}

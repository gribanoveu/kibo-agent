//! Own the connection lifetime. Network work stages a private copy without
//! holding the lock that serializes publication, disconnect and feature removal.
mod folders;
mod create;
mod mail;
mod inbox;
mod model_mail;
pub mod scheduler;
use crate::domain::pages::calendar::{
    Account, Cache, CalendarDay, CalendarError as Error, CalendarSink, CalendarSource,
    CalendarStore, Login, Result,
};
use crate::domain::ui::ui_text::UiText;
use chrono::{Datelike, Local, NaiveDate, Utc};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    mpsc::{self, Receiver, RecvTimeoutError, SyncSender},
    Arc, Mutex, MutexGuard,
};
use std::time::Duration;

#[derive(Default)]
struct State {
    enabled: bool,
    synced: bool,
    refresh_after_sync: bool,
    snapshot: Option<(String, Arc<Cache>)>,
    active: Option<Arc<AtomicBool>>,
    mail_grant: Arc<AtomicBool>,
    mail_search: Option<Arc<AtomicBool>>,
    mail_request: Option<Arc<AtomicBool>>,
    watch: inbox::Watch,
    offline_session: Option<String>,
    // Only the interactive calendar receives this grant. A reconnect drops it.
    create_session: Option<String>,
    mail_cursor: Option<crate::domain::pages::mail::MailCursor>,
    issue: Option<Error>,
    next: i64,
}

fn revoked(issue: Option<Error>) -> bool {
    matches!(
        issue,
        Some(Error::Auth | Error::Denied | Error::Policy | Error::Wipe | Error::Detached)
    )
}

impl State {
    fn cancel(&mut self) {
        self.revoke_mail_grant();
        self.watch.stop();
        self.cancel_mail();
        if let Some(token) = self.active.take() {
            token.store(true, Ordering::Release);
        }
    }
    fn automatic(&self) -> bool {
        self.enabled
            && self.snapshot.is_some()
            && self.active.is_none()
            && !revoked(self.issue)
            && self.issue != Some(Error::Store)
    }
}

// A refresh covers the next five minutes. Bring it forward for a calendar
// boundary even if the event falls just after local midnight.
fn next_refresh(cache: &Cache, device: &str, now: i64) -> i64 {
    let Some(at) = chrono::DateTime::from_timestamp(now, 0) else {
        return now + 300;
    };
    let date = at.with_timezone(&Local).date_naive();
    let mut days = vec![date];
    let regular = now + 300;
    if let Some(end) = chrono::DateTime::from_timestamp(regular + 60, 0) {
        let last = end.with_timezone(&Local).date_naive();
        if last != date {
            days.push(last);
        }
    }
    days.into_iter()
        .flat_map(|d| cache.day(device, d).events)
        .map(|e| e.start / 1000 - 60)
        .filter(|&boundary| boundary > now)
        .fold(regular, i64::min)
}

pub struct Calendar {
    state: Mutex<State>,
    store: Arc<dyn CalendarStore>,
    source: Arc<dyn CalendarSource>,
    sink: CalendarSink,
    wake: SyncSender<()>,
    schedule_wake: std::sync::OnceLock<SyncSender<()>>,
    offline_io: Mutex<()>,
    inbox_wake: std::sync::OnceLock<SyncSender<()>>,
    mail_enabled: AtomicBool,
}

impl Calendar {
    pub fn new(
        store: Arc<dyn CalendarStore>,
        source: Arc<dyn CalendarSource>,
        sink: CalendarSink,
    ) -> Arc<Self> {
        let (wake, rx) = mpsc::sync_channel(1);
        let calendar = Arc::new(Self {
            state: Mutex::default(),
            store,
            source,
            sink,
            wake,
            schedule_wake: Default::default(),
            offline_io: Mutex::default(),
            inbox_wake: Default::default(),
            mail_enabled: AtomicBool::new(false),
        });
        Self::worker(&calendar, rx);
        calendar
    }
    fn lock(&self) -> MutexGuard<'_, State> {
        self.state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }
    pub fn wake_scheduler(&self) {
        if let Some(tx) = self.schedule_wake.get() {
            let _ = tx.try_send(());
        }
    }

    fn changed(&self) {
        self.wake_inbox();
        self.wake_scheduler();
        let _ = self.wake.try_send(());
        (self.sink)();
    }
    fn worker(calendar: &Arc<Self>, rx: Receiver<()>) {
        let weak = Arc::downgrade(calendar);
        std::thread::spawn(move || loop {
            let Some(calendar) = weak.upgrade() else {
                break;
            };
            let deadline = {
                let state = calendar.lock();
                state.automatic().then_some(state.next)
            };
            let seconds = deadline.map(|at| at - Utc::now().timestamp());
            if seconds.is_some_and(|s| s <= 0) {
                // The result is published in the day snapshot, including errors.
                let _ = calendar.run(None, true);
                continue;
            }
            drop(calendar);
            match seconds {
                Some(s) => {
                    if let Err(RecvTimeoutError::Disconnected) =
                        rx.recv_timeout(Duration::from_secs(s as u64))
                    {
                        break;
                    }
                }
                None => {
                    if rx.recv().is_err() {
                        break;
                    }
                }
            }
        });
    }

    pub fn set_enabled(&self, on: bool) {
        let mut state = self.lock();
        if state.enabled == on {
            return;
        }
        state.cancel();
        *state = State {
            enabled: on,
            ..Default::default()
        };
        if on {
            match self.store.load() {
                Ok(Some(mut a)) => {
                    state.snapshot =
                        Some((a.device.clone(), Arc::new(std::mem::take(&mut a.cache))))
                }
                Ok(None) => (),
                Err(error) => state.issue = Some(error),
            }
        }
        drop(state);
        self.changed();
    }

    fn checked_date(date: Option<NaiveDate>) -> Result<NaiveDate> {
        let today = Local::now().date_naive();
        let date = date.unwrap_or(today);
        let month = |d: NaiveDate| d.year() * 12 + d.month() as i32;
        if (month(date) - month(today)).abs() > 1 {
            return Err(Error::Range);
        }
        Ok(date)
    }

    pub fn exclude(&self, date: NaiveDate, id: &str, excluded: bool) -> Result<()> {
        let date = Self::checked_date(Some(date))?;
        let mut state = self.lock();
        let (device, cache) = state.snapshot.as_ref().ok_or(Error::Detached)?;
        let now = Utc::now().timestamp_millis();
        if !cache
            .day(device, date)
            .events
            .iter()
            .any(|e| e.id == id && e.eligible && e.start > now)
        {
            return Err(Error::Cursor);
        }
        let mut account = self.store.load()?.ok_or(Error::Detached)?;
        if account.device != *device {
            return Err(Error::Detached);
        }
        if excluded {
            account.cache.excluded.insert(id.to_owned());
        } else {
            account.cache.excluded.remove(id);
        }
        self.store.save(&account)?;
        state.snapshot = Some((
            account.device.clone(),
            Arc::new(std::mem::take(&mut account.cache)),
        ));
        drop(state);
        self.changed();
        Ok(())
    }

    pub fn active_recording(
        &self,
    ) -> Option<crate::domain::pages::calendar::schedule::ActiveRecording> {
        self.lock().snapshot.as_ref()?.1.schedule.recording()
    }

    // Bind this turn to one connection. Recheck permission on each read,
    // under the same lock that selects the snapshot.
    pub fn model_reader(self: &Arc<Self>) -> Option<crate::domain::pages::calendar::CalendarReader> {
        let device = {
            let state = self.lock();
            let (device, cache) = state.snapshot.as_ref()?;
            if !cache.schedule.model_access || revoked(state.issue) {
                return None;
            }
            device.clone()
        };
        let calendar = self.clone();
        Some(Arc::new(move |date| {
            let date = Self::checked_date(Some(date))?;
            let state = calendar.lock();
            let (current, cache) = state.snapshot.as_ref().ok_or(Error::Detached)?;
            if *current != device || !cache.schedule.model_access || revoked(state.issue) {
                return Err(Error::Denied);
            }
            let cache = cache.clone();
            let issue = state.issue;
            drop(state);
            let mut day = cache.day(&device, date);
            day.issue = issue.map(|e| e.code());
            Ok(day)
        }))
    }

    pub fn day(&self, date: Option<NaiveDate>, month: Option<NaiveDate>) -> Result<CalendarDay> {
        let date = Self::checked_date(date)?;
        let first = month
            .map(|m| Self::checked_date(Some(m))?.with_day(1).ok_or(Error::Range))
            .transpose()?;
        let (snapshot, issue, syncing, synced, create_session) = {
            let state = self.lock();
            (
                state.snapshot.clone(),
                state.issue,
                state.active.is_some(),
                state.synced,
                state.create_session.clone(),
            )
        };
        let mut day = match snapshot {
            Some((device, cache)) => {
                let mut day = cache.day(&device, date);
                if synced && !revoked(issue) {
                    day.create_session = create_session;
                }
                for (id, marker) in &cache.owned {
                    let Some(entry) = cache.entries.get(id) else { continue; };
                    if entry.start <= Utc::now().naive_utc() || !entry.exceptions.is_empty()
                        || entry.participation.status.unwrap_or(0) > 1 { continue; }
                    if let Ok(items) = entry.occurrences((&device, &cache.folder, id), date) {
                        for item in items { day.managed.insert(item.id, marker.revision.clone()); }
                    }
                }
                for event in &day.events {
                    if let Some(row) = cache.schedule.archive(&event.id) {
                        day.archive.insert(event.id.clone(), row);
                    }
                }
                if let Some(first) = first {
                    day.marked = cache.marked(&device, first);
                }
                day
            }
            None => CalendarDay::default(),
        };
        day.issue = issue.map(|e| e.code());
        day.syncing = syncing;
        day.paused = day.automatic
            && (!synced
                || day.incomplete
                || matches!(
                    issue,
                    Some(Error::Auth | Error::Denied | Error::Policy | Error::Wipe | Error::Store)
                )
                || day.updated.is_none_or(|t| {
                    !(0..=crate::domain::pages::calendar::schedule::FRESH_MS)
                        .contains(&Utc::now().timestamp_millis().saturating_sub(t))
                }));
        Ok(day)
    }

    pub fn connect(&self, login: Login, consent: bool) -> Result<()> {
        login.validate()?;
        if !consent {
            return Err(Error::Policy);
        }
        self.run(Some(login), false)
    }
    // Called on network recovery and when the main window becomes active.
    // An auth/policy failure must never turn into an automatic sign-in loop.
    pub fn resume(&self, online: bool) {
        self.wake_scheduler();
        let mut state = self.lock();
        if !state.automatic() {
            return;
        }
        let now = Utc::now().timestamp();
        if online || state.next <= now || state.next > now + 300 {
            state.next = now;
            drop(state);
            let _ = self.wake.try_send(());
        }
    }

    pub fn sync(&self) -> Result<()> {
        self.run(None, false)
    }

    fn run(&self, login: Option<Login>, automatic: bool) -> Result<()> {
        let token = Arc::new(AtomicBool::new(false));
        {
            let mut state = self.lock();
            if !state.enabled {
                return Err(Error::Detached);
            }
            if automatic && (!state.automatic() || state.next > Utc::now().timestamp()) {
                return Ok(());
            }
            if state.active.is_some() {
                return if login.is_none() {
                    Ok(())
                } else {
                    Err(Error::Busy)
                };
            }
            if login.is_some() && state.snapshot.is_some() {
                return Err(Error::Busy);
            }
            if login.is_none() && state.snapshot.is_none() {
                return Err(Error::Detached);
            }
            state.active = Some(token.clone());
        }
        self.changed();
        let result = (|| {
            let mut account = match login {
                Some(credentials) => Account {
                    credentials,
                    device: uuid::Uuid::new_v4().simple().to_string(),
                    policy_key: String::new(),
                    cache: Cache::default(),
                },
                None => self.store.load()?.ok_or(Error::Detached)?,
            };
            self.source.refresh(&mut account, &token)?;
            account.cache.updated = Utc::now().timestamp_millis();
            let next = next_refresh(
                &account.cache,
                &account.device,
                account.cache.updated / 1000,
            );
            Ok((account, next))
        })();
        let mut state = self.lock();
        if token.load(Ordering::Acquire) {
            return Err(Error::Detached);
        }
        state.active = None;
        state.next = Utc::now().timestamp() + 300;
        let result = result.and_then(|(mut account, next)| {
            // A local edit may have landed during the network request.
            if let Some((_, current)) = &state.snapshot {
                account.cache.excluded.clone_from(&current.excluded);
                account.cache.schedule.clone_from(&current.schedule);
                account.cache.mail.clone_from(&current.mail);
            }
            self.store.save(&account)?;
            state.synced = true;
            state.create_session.get_or_insert_with(|| uuid::Uuid::new_v4().to_string());
            state.next = next;
            state.snapshot = Some((
                account.device.clone(),
                Arc::new(std::mem::take(&mut account.cache)),
            ));
            Ok(())
        });
        // An RSVP can arrive after this sync already read the calendar.
        if std::mem::take(&mut state.refresh_after_sync) {
            state.next = 0;
        }
        // A failed manual retry (e.g. offline after a rejected login) is
        // not evidence that access returned. Only a committed sync is.
        if revoked(result.err()) || result == Err(Error::Store) {
            state.synced = false;
        }
        if result.is_ok() || !revoked(state.issue) || revoked(result.err()) {
            state.issue = result.err();
        }
        drop(state);
        self.changed();
        result
    }

    pub fn disconnect(&self) -> Result<()> {
        let _io = self.lock_offline();
        let mut state = self.lock();
        self.store.write_recovery(None)?;
        self.store.clear_mail()?;
        self.store.clear()?;
        state.cancel();
        *state = State {
            enabled: state.enabled,
            ..Default::default()
        };
        drop(state);
        self.changed();
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    mod schedule;
    use super::*;
    use std::sync::{atomic::AtomicUsize, Barrier};

    #[derive(Default)]
    pub(super) struct Memory(Mutex<Option<Vec<u8>>>, Mutex<Option<Vec<u8>>>, Mutex<Option<Vec<u8>>>);
    impl CalendarStore for Memory {
        fn load_recovery(&self) -> Result<Option<crate::domain::pages::mail::recovery::Recovery>> {
            Ok(self.2.lock().unwrap().as_ref().map(|b| serde_json::from_slice(b).unwrap()))
        }
        fn write_recovery(&self, draft: Option<&crate::domain::pages::mail::recovery::Recovery>) -> Result<()> {
            *self.2.lock().unwrap() = draft.map(|d| serde_json::to_vec(d).unwrap());
            Ok(())
        }
        fn load_mail(&self) -> Result<Option<crate::domain::pages::mail::offline::OfflineInbox>> {
            Ok(self.1.lock().unwrap().as_ref().map(|b| serde_json::from_slice(b).unwrap()))
        }
        fn save_mail(&self, mail: &crate::domain::pages::mail::offline::OfflineInbox) -> Result<()> {
            *self.1.lock().unwrap() = Some(serde_json::to_vec(mail).unwrap());
            Ok(())
        }
        fn clear_mail(&self) -> Result<()> {
            *self.1.lock().unwrap() = None;
            Ok(())
        }
        fn load(&self) -> Result<Option<Account>> {
            Ok(self
                .0
                .lock()
                .unwrap()
                .as_ref()
                .map(|b| serde_json::from_slice(b).unwrap()))
        }
        fn save(&self, a: &Account) -> Result<()> {
            *self.0.lock().unwrap() = Some(serde_json::to_vec(a).unwrap());
            Ok(())
        }
        fn clear(&self) -> Result<()> {
            *self.0.lock().unwrap() = None;
            Ok(())
        }
    }

    struct Fake<F>(F);
    impl<F: Fn(&mut Account) -> Result<()> + Send + Sync> CalendarSource for Fake<F> {
        fn refresh(&self, a: &mut Account, _: &AtomicBool) -> Result<()> {
            (self.0)(a)
        }
    }
    pub(super) fn login() -> Login {
        Login {
            server: "owa.example".into(),
            domain: "corp".into(),
            login: "test".into(),
            password: "test".into(),
        }
    }
    pub(super) fn calendar(
        store: Arc<Memory>,
        refresh: impl Fn(&mut Account) -> Result<()> + Send + Sync + 'static,
    ) -> Arc<Calendar> {
        let c = Calendar::new(store, Arc::new(Fake(refresh)), Arc::new(|| {}));
        c.set_enabled(true);
        c
    }
    use crate::domain::pages::mail::{Inbox, MailCursor, MailRequest, MailSource};
    #[test]
    fn offline_mail_is_bound_to_the_account_and_cleared_on_opt_out_and_disconnect() {
        use crate::domain::pages::mail::{offline::OfflineInbox, Message, MailSettings, MailError};
        let store = Arc::new(Memory::default());
        let c = calendar(store.clone(), |a| { a.cache.mail.offline = true; Ok(()) });
        c.connect(login(), true).unwrap();
        let now = Utc::now().timestamp_millis();
        let mut copy = OfflineInbox {
            device: "other".into(), saved: now, folder: "in".into(),
            messages: vec![Message { received: Some(now), ..Default::default() }],
        };
        store.save_mail(&copy).unwrap();
        assert!(c.mail_cached(true).unwrap().is_none());
        assert!(store.load_mail().unwrap().is_none());
        copy.device = store.load().unwrap().unwrap().device.clone();
        store.save_mail(&copy).unwrap();
        assert!(matches!(c.mail_cached(false), Err(MailError::Disabled)));
        let cached = c.mail_cached(true).unwrap().unwrap();
        assert_eq!(cached.cached_at, Some(now));
        assert!(c.lock().mail_cursor.is_none());
        c.save_mail_settings(true, &cached.session, MailSettings::default()).unwrap();
        assert!(store.load_mail().unwrap().is_none());
        store.save_mail(&copy).unwrap();
        assert!(c.mail_cached(true).unwrap().is_none());
        c.disconnect().unwrap();
        assert!(store.load_mail().unwrap().is_none());
    }

    #[test]
    fn only_a_live_inbox_populates_the_preview_and_denial_clears_it() {
        use crate::domain::pages::mail::{MailFolder, Message, MailError};
        struct Live(bool);
        impl MailSource for Live {
            fn execute(&self, _: &Account, _: &AtomicBool, cursor: &mut MailCursor, _: &MailRequest) -> Result<Inbox> {
                if !self.0 { return Err(Error::Auth); }
                if cursor.folder.is_empty() { cursor.folder = "in".into(); }
                Ok(Inbox {
                    folders: vec![MailFolder { id: "in".into(), name: "Inbox".into(), kind: 2, parent: None }],
                    messages: vec![Message {
                        id: cursor.folder.clone(), received: Some(Utc::now().timestamp_millis()), ..Default::default()
                    }],
                    ..Default::default()
                })
            }
        }
        let store = Arc::new(Memory::default());
        let c = calendar(store.clone(), |a| { a.cache.mail.offline = true; Ok(()) });
        c.connect(login(), true).unwrap();
        let open = |folder, allowed| c.mail_inbox(&Live(allowed), true, MailRequest::Open {
            folder, period: Default::default()
        });
        open(None, true).unwrap();
        open(Some("sent".into()), true).unwrap();
        let copy = c.mail_cached(true).unwrap().unwrap();
        assert_eq!(copy.messages[0].id, "in");
        assert!(matches!(open(None, false), Err(MailError::Access)));
        assert!(store.load_mail().unwrap().is_none());
    }

    #[test]
    fn search_requires_the_live_session_and_drops_late_results() {
        use crate::domain::pages::mail::{search::{Hits, Search}, MailError};
        let c = calendar(Arc::new(Memory::default()), |_| Ok(()));
        c.connect(login(), true).unwrap();
        let batch = c.mail_inbox(&MailReader, true, MailRequest::Open {
            folder: None, period: Default::default()
        }).unwrap();
        let q = |query: &str| Search {
            session: batch.session.clone(), query: query.into(), directory: true, offset: 0,
        };
        assert!(matches!(c.search_mail(false, q("abc"), |_,_,_| panic!()), Err(MailError::Disabled)));
        for term in ["ab", "bad\0query", "  "] {
            assert!(matches!(c.search_mail(true, q(term), |_,_,_| panic!()), Err(MailError::Search)));
        }
        let mut stale = q("abc");
        stale.session = "old".into();
        assert!(matches!(c.search_mail(true, stale, |_,_,_| panic!()), Err(MailError::Detached)));
        let result = c.search_mail(true, q("abc"), |_,token,_| {
            c.search_mail(true, q("abcd"), |_,_,_| Ok(Hits::default())).unwrap();
            assert!(token.load(Ordering::Acquire));
            Ok(Hits::default())
        });
        assert!(matches!(result,Err(MailError::Detached)));
        assert!(c.lock().mail_cursor.as_ref().unwrap().ids.contains("known"));
        let result = c.search_mail(true, q("abc"), |_,token,_| {
            c.disconnect().unwrap();
            assert!(token.load(Ordering::Acquire));
            Ok(Hits::default())
        });
        assert!(matches!(result,Err(MailError::Detached)));
    }

    #[test]
    fn drafts_cannot_target_another_folder_or_survive_disconnect() {
        use crate::domain::pages::mail::{outgoing::ServerDraft, MailError};
        let c = calendar(Arc::new(Memory::default()), |_| Ok(()));
        c.connect(login(), true).unwrap();
        let mut cursor = MailCursor {
            folder: "in".into(), drafts: Some("drafts".into()), session: "s".into(), ..Default::default()
        };
        cursor.ids.insert("m".into());
        cursor.editable_drafts.insert("m".into());
        c.lock().mail_cursor = Some(cursor);
        let draft = || ServerDraft {
            id: Some("m".into()), session: "s".into(), subject: "Example".into(),
            client_id: uuid::Uuid::new_v4().to_string(), body: String::new(),
            to: vec![], cc: vec![], bcc: vec![],
        };
        assert!(matches!(c.save_mail_draft(false, draft(), |_,_,_,_| panic!()), Err(MailError::Disabled)));
        assert!(matches!(c.save_mail_draft(true, draft(), |_,_,_,_| panic!()), Err(MailError::DraftConflict)));
        c.lock().mail_cursor.as_mut().unwrap().folder = "drafts".into();
        let result = c.save_mail_draft(true, draft(), |_,token,_,_| {
            c.disconnect().unwrap();
            assert!(token.load(Ordering::Acquire));
            Ok(())
        });
        assert!(matches!(result,Err(MailError::Detached)));
        assert!(c.lock().mail_cursor.is_none());
    }

    #[test]
    fn replies_require_a_live_inbox_invitation_and_never_repeat_an_uncertain_response() {
        use crate::domain::pages::mail::{Attendance, MailError, MeetingReply};
        let c = calendar(Arc::new(Memory::default()), |_| Ok(()));
        c.connect(login(), true).unwrap();
        let mut cursor = MailCursor { folder: "in".into(), session: "s".into(), inbox: true, ..Default::default() };
        cursor.ids.extend(["m".into(), "other".into(), "silent".into()]);
        cursor.invitations.insert("m".into(), true);
        cursor.invitations.insert("silent".into(), false);
        c.lock().mail_cursor = Some(cursor);
        let reply = |id: &str, notify| MeetingReply {
            session: "s".into(), id: id.into(), attendance: Attendance::Accept, notify,
        };
        assert!(c.respond_to_invitation(false, reply("m",true), |_,_,_,_| panic!()).is_err());
        for id in ["other","silent","missing"] {
            assert!(c.respond_to_invitation(true, reply(id,true), |_,_,_,_| panic!()).is_err());
        }
        let r = c.respond_to_invitation(true, reply("m",true), |_,_,_,_| Err(MailError::NotifyUnavailable));
        assert!(matches!(r,Err(MailError::NotifyUnavailable)));
        c.respond_to_invitation(true, reply("m",false), |_,_,folder,answer| {
            assert_eq!(folder,"in");
            assert!(!answer.notify);
            assert!(c.respond_to_invitation(true, reply("m",false), |_,_,_,_| panic!()).is_err());
            Ok(())
        }).unwrap();
        assert!(c.respond_to_invitation(true, reply("m",false), |_,_,_,_| panic!()).is_err());
        let r = c.respond_to_invitation(true, reply("silent",false), |_,_,_,_| Err(MailError::ReplyUnconfirmed));
        assert!(matches!(r,Err(MailError::ReplyUnconfirmed)));
        assert!(c.respond_to_invitation(true, reply("silent",false), |_,_,_,_| panic!()).is_err());
    }

    struct MailReader;
    impl MailSource for MailReader {
        fn execute(&self, _: &Account, _: &AtomicBool, cursor: &mut MailCursor, request: &MailRequest) -> Result<Inbox> {
            if let MailRequest::Body { id, .. } | MailRequest::SetRead { id, .. } = request {
                assert_eq!(id, "known");
            }
            cursor.ids.insert("known".into());
            Ok(Inbox::default())
        }
    }

    #[test]
    fn html_fetch_keeps_sync_download_handles_and_only_adds_inline_files() {
        use crate::domain::pages::mail::{Attachment, Message};
        struct Fetch;
        impl MailSource for Fetch {
            fn execute(&self, _: &Account, _: &AtomicBool, _: &mut MailCursor, _: &MailRequest) -> Result<Inbox> {
                let mut image = Attachment::new("photo.png", "cid-ref", None);
                image.content_id = Some("photo".into());
                Ok(Inbox {
                    html: Some("<p>Test</p>".into()),
                    messages: vec![Message {
                        id: "m".into(),
                        attachments: Some(vec![Attachment::new("other.pdf", "other", None), image]),
                        ..Default::default()
                    }],
                    ..Default::default()
                })
            }
        }
        let c = calendar(Arc::new(Memory::default()), |_| Ok(()));
        c.connect(login(), true).unwrap();
        let mut cursor = MailCursor { session: "s".into(), ..Default::default() };
        cursor.ids.insert("m".into());
        let file = Attachment::new("notes.pdf", "original", None);
        let id = file.id.clone();
        cursor.attachments.insert("m".into(), vec![file]);
        c.lock().mail_cursor = Some(cursor);
        for _ in 0..2 {
            let batch = c.mail_inbox(&Fetch, true, MailRequest::Html { session: "s".into(), id: "m".into() }).unwrap();
            let files = batch.messages[0].attachments.as_ref().unwrap();
            assert_eq!(files.len(), 1);
            let state = c.lock();
            let cursor = state.mail_cursor.as_ref().unwrap();
            assert_eq!(cursor.attachments["m"].len(), 2);
            assert_eq!(cursor.attachments["m"][0].id, id);
            assert!(cursor.inline("m", &files[0].id).is_some());
        }
    }

    #[test]
    fn inline_preview_sanitizes_bytes_before_ipc_and_checks_the_message() {
        use crate::domain::pages::mail::{Attachment, MailError};
        struct Inline(Vec<u8>);
        impl MailSource for Inline {
            fn execute(&self, _: &Account, _: &AtomicBool, _: &mut MailCursor, _: &MailRequest) -> Result<Inbox> {
                Ok(Inbox { inline_bytes: Some(self.0.clone()), ..Default::default() })
            }
        }
        let c = calendar(Arc::new(Memory::default()), |_| Ok(()));
        c.connect(login(), true).unwrap();
        let mut cursor = MailCursor { session: "s".into(), ..Default::default() };
        cursor.ids.extend(["one".into(),"two".into()]);
        let mut file = Attachment::new("x.png","secret",None);
        file.content_id = Some("cid".into());
        let id = file.id.clone();
        cursor.attachments.insert("one".into(),vec![file]);
        c.lock().mail_cursor = Some(cursor);
        let preview = |message: &str, data: Vec<u8>| c.mail_inbox(&Inline(data),true,MailRequest::Inline {
            session:"s".into(), id:message.into(), attachment:id.clone(),
        });
        let mut png = std::io::Cursor::new(Vec::new());
        image::DynamicImage::new_rgb8(2,2).write_to(&mut png,image::ImageFormat::Png).unwrap();
        let mut data = png.into_inner();
        data.extend(b"private information");
        assert!(preview("two",data.clone()).is_err());
        assert!(matches!(preview("one",b"<svg/>".to_vec()), Err(MailError::Image)));
        let result=preview("one",data).unwrap();
        assert!(result.inline_bytes.is_none());
        let part=result.image.unwrap();
        use base64::Engine;
        let clean=base64::engine::general_purpose::STANDARD.decode(part.data).unwrap();
        assert!(!clean.ends_with(b"private information"));
        assert_eq!((part.width,part.height),(2,2));
    }

    #[test]
    fn moves_are_bound_to_current_folder_and_consume_message_ids() {
        use crate::domain::pages::mail::MailFolder;
        struct Moving;
        impl MailSource for Moving {
            fn execute(&self, _: &Account, _: &AtomicBool, cursor: &mut MailCursor, request: &MailRequest) -> Result<Inbox> {
                match request {
                    MailRequest::Open { .. } => {
                        cursor.folder = "in".into();
                        cursor.ids.insert("m".into());
                        let folders = [("in", 2), ("trash", 4), ("out", 6)].into_iter().map(|(id, kind)|
                            MailFolder { id: id.into(), name: id.into(), parent: None, kind }).collect();
                        Ok(Inbox { folders, ..Default::default() })
                    }
                    MailRequest::Move { ids, destination, .. } => {
                        assert_eq!(destination, "trash");
                        assert_eq!(ids, &["m"]);
                        Ok(Inbox { removed: ids.clone(), ..Default::default() })
                    }
                    _ => panic!("unexpected request"),
                }
            }
        }
        let c = calendar(Arc::new(Memory::default()), |_| Ok(()));
        c.connect(login(), true).unwrap();
        let session = c.mail_inbox(&Moving, true, MailRequest::Open { folder: None, period: Default::default() }).unwrap().session;
        let submit = |session: &str, ids: &[&str], destination: &str| c.mail_inbox(&Moving,true,MailRequest::Move {
            session: session.into(), ids: ids.iter().map(|s| s.to_string()).collect(), destination: destination.into(),
        });
        for dest in ["in","unknown","out"] {
            assert!(submit(&session,&["m"],dest).is_err());
        }
        assert!(submit("stale",&["m"],"trash").is_err());
        assert!(submit(&session,&["m","m"],"trash").is_err());
        assert!(submit(&session,&["m","unknown"],"trash").is_err());
        assert!(submit(&session,&["m"],"trash").is_ok());
        assert!(submit(&session,&["m"],"trash").is_err());
    }

    #[test]
    fn autosaved_reply_keeps_its_original_folder_and_expires_on_disconnect() {
        use crate::domain::pages::mail::{outgoing::Source, recovery::Origin};
        let store = Arc::new(Memory::default());
        let c = calendar(store.clone(), |_| Ok(()));
        c.connect(login(), true).unwrap();
        let open = |folder: &str| c.mail_inbox(&MailReader, true, MailRequest::Open {
            folder: Some(folder.into()), period: Default::default(),
        }).unwrap();
        let session = open("archive").session;
        let draft = |id: &str| serde_json::from_value(serde_json::json!({
            "mode":"replyAll", "source":{"reply":id}, "people":{"to":[],"cc":[],"bcc":[]},
            "input":{"to":"unfinished","cc":"","bcc":""}, "unknownSelf":true,
            "subject":"Re: report","body":"local only","files":[{"name":"a","data":"YQ=="}]
        })).unwrap();
        assert!(c.save_recovery(true, &session, Some(draft("unknown"))).is_err());
        c.save_recovery(true, &session, Some(draft("known"))).unwrap();
        let inbox = open("inbox");
        let Some(Source::Reply(id)) = inbox.recovery.unwrap().source else { panic!() };
        assert_ne!(id, "known");
        let origin = c.lock().mail_cursor.as_ref().unwrap().origin(&id).unwrap();
        assert!(matches!(origin, Origin::Folder { folder, id } if folder == "archive" && id == "known"));
        assert!(c.save_recovery(true, &session, None).is_err());
        c.save_recovery(true, &inbox.session, Some(draft(&id))).unwrap();
        c.disconnect().unwrap();
        assert!(store.load_recovery().unwrap().is_none());
    }

    #[test]
    fn submission_requires_the_current_session_and_a_known_source() {
        let c = calendar(Arc::new(Memory::default()), |_| Ok(()));
        c.connect(login(), true).unwrap();
        let session = c.mail_inbox(&MailReader, true, MailRequest::Open { folder: None, period: Default::default() }).unwrap().session;
        let send = |enabled, session: &str, id: &str| {
            let request = serde_json::from_value(serde_json::json!({
                "session":session, "clientId": uuid::Uuid::new_v4().to_string(), "source":{"reply":id},
                "to":["a@b.ru"],"cc":[],"bcc":[],"subject":"Re","body":"Hi","files":[]
            })).unwrap();
            c.send_mail(enabled, request, |_,_,_,mail| {
                assert!(enabled);
                match id {
                    "known" => assert!(mail.long_id.is_none()),
                    "hit" => assert_eq!(mail.long_id.as_deref(), Some("long-id")),
                    _ => panic!("unknown source"),
                }
                Ok(())
            })
        };
        assert!(send(false,&session,"known").is_err());
        assert!(send(true,"stale","known").is_err());
        assert!(send(true,&session,"unknown").is_err());
        assert!(send(true,&session,"known").is_ok());

        use crate::domain::pages::mail::{search::{Hit, Hits, Search}, Message};
        let query = Search { session: session.clone(), query: "plan".into(), directory: false, offset: 0 };
        c.search_mail(true, query, |_,_,_| Ok(Hits {
            messages: vec![Hit {
                message: Message { id: "hit".into(), ..Default::default() },
                search_folder: Some("archive".into()),
                can_reply: true,
                long_id: Some("long-id".into()),
            }],
            ..Default::default()
        })).unwrap();
        assert!(send(true, &session, "hit").is_ok());
        assert!(send(true, &session, "long-id").is_err());
        assert!(!c.lock().mail_cursor.as_ref().unwrap().ids.contains("hit"));
        let query = Search { session: session.clone(), query: "next".into(), directory: false, offset: 0 };
        c.search_mail(true, query, |_,_,_| Ok(Hits::default())).unwrap();
        assert!(send(true, &session, "hit").is_err());
    }

    #[test]
    fn only_the_current_folder_and_returned_messages_are_fetchable() {
        let c = calendar(Arc::new(Memory::default()), |_| Ok(()));
        c.connect(login(), true).unwrap();
        let open = || c.mail_inbox(&MailReader, true, MailRequest::Open { folder: None, period: Default::default() }).unwrap().session;
        let session = open();
        let fetch = |id: &str| c.mail_inbox(&MailReader, true, MailRequest::Body { session: session.clone(), id: id.into() });
        let mark = |id: &str| c.mail_inbox(&MailReader, true, MailRequest::SetRead { session: session.clone(), id: id.into(), read: true });
        assert!(mark("known").is_ok());
        assert!(mark("unknown").is_err());
        assert!(fetch("known").is_ok());
        assert!(fetch("unknown").is_err());
        assert!(c.mail_inbox(&MailReader, true, MailRequest::More { session: session.clone() }).is_err());
        assert_ne!(open(), session);
        assert!(mark("known").is_err());
        assert!(fetch("known").is_err());
    }

    #[test]
    fn attachment_is_bound_to_the_message_and_cancel_does_not_download() {
        use crate::domain::pages::mail::{Attachment, SaveAttachment};
        let c = calendar(Arc::new(Memory::default()), |_| Ok(()));
        c.connect(login(), true).unwrap();
        let file = Attachment::new("notes.txt", "secret", Some(5));
        let id = file.id.clone();
        let mut cursor = MailCursor { session: "s".into(), ..Default::default() };
        cursor.ids.insert("one".into());
        cursor.attachments.insert("one".into(), vec![file]);
        c.lock().mail_cursor = Some(cursor);
        let request = |message: &str| SaveAttachment { session: "s".into(), message: message.into(), attachment: id.clone() };
        let never = |_: &Account, _: &AtomicBool, _: &Attachment| panic!("unexpected fetch");
        let no_write = |_: &std::path::Path, _: &[u8]| panic!("unexpected write");
        assert!(c.save_attachment(true, request("other"), |_| panic!(), never, no_write).is_err());
        assert!(!c.save_attachment(true, request("one"), |_| Ok(None), never, no_write).unwrap());
        assert!(c.save_attachment(true, request("one"), |name| {
            assert_eq!(name, "notes.txt");
            Ok(Some("chosen".into()))
        }, |_, _, _| {
            c.disconnect().unwrap();
            Ok(b"hello".to_vec())
        }, no_write).is_err());
    }

    #[test]
    fn mail_settings_belong_to_the_connected_account_and_survive_cache_rebuilds() {
        use crate::domain::pages::mail::{MailSettings, Period, ReadMode};
        let store = Arc::new(Memory::default());
        let c = calendar(store.clone(), |account| { account.cache = Cache::default(); Ok(()) });
        c.connect(login(), true).unwrap();
        assert_eq!(c.mail_settings(true).unwrap().read_mode, ReadMode::Manual);
        let session = c.mail_inbox(&MailReader, true, MailRequest::Open { folder: None, period: Default::default() }).unwrap().session;
        let person = crate::domain::pages::mail::search::Favorite {
            name: "Alex".into(), address: "alex@example.org".into(),
        };
        let settings = MailSettings {
            signature: "Regards".into(), period: Period::Month, read_mode: ReadMode::Delayed,
            favorites: vec![person.clone()], ..Default::default()
        };
        let mut duplicate = settings.clone();
        duplicate.favorites.push(person);
        assert!(duplicate.validate().is_err());
        assert!(c.save_mail_settings(false, &session, settings.clone()).is_err());
        assert!(c.save_mail_settings(true, "stale", settings.clone()).is_err());
        assert!(c.save_mail_settings(true, &session, MailSettings { signature: "x".repeat(2001), ..Default::default() }).is_err());
        c.save_mail_settings(true, &session, settings.clone()).unwrap();
        c.sync().unwrap();
        assert!(store.load().unwrap().unwrap().cache.mail == settings);
        assert!(c.mail_settings(true).unwrap() == settings);
        assert!(c.mail_settings(false).is_none());
        c.disconnect().unwrap();
        c.connect(login(),true).unwrap();
        assert!(c.mail_settings(true).unwrap() == MailSettings::default());
    }

    #[test]
    fn mail_requires_its_own_feature_and_drops_a_disconnected_accounts_reply() {
        use crate::domain::pages::mail::MailError;
        let open = || MailRequest::Open { folder: None, period: Default::default() };
        struct Reader(Arc<Calendar>);
        impl MailSource for Reader {
            fn execute(&self, _: &Account, cancel: &AtomicBool, _: &mut MailCursor, _: &MailRequest) -> Result<Inbox> {
                self.0.disconnect()?;
                assert!(cancel.load(Ordering::Acquire));
                Ok(Inbox::default())
            }
        }
        let c = calendar(Arc::new(Memory::default()), |_| Ok(()));
        let reader = Reader(c.clone());
        assert!(matches!(c.mail_inbox(&reader, true, open()), Err(MailError::Detached)));
        c.connect(login(), true).unwrap();
        assert!(matches!(c.mail_inbox(&reader, false, open()), Err(MailError::Disabled)));
        assert!(c.mail_settings(true).is_some());
        assert!(matches!(c.mail_inbox(&reader, true, open()), Err(MailError::Detached)));
        assert!(c.mail_settings(true).is_none());
    }

    #[test]
    fn model_access_is_local_to_one_connection_and_checked_on_every_read() {
        let store = Arc::new(Memory::default());
        let c = calendar(store.clone(), |_| Ok(()));
        assert!(c.model_reader().is_none());
        assert_eq!(c.set_model_access(true), Err(Error::Detached));
        c.connect(login(), true).unwrap();
        assert!(c.model_reader().is_none());
        c.set_model_access(true).unwrap();
        c.sync().unwrap();
        assert!(store.load().unwrap().unwrap().cache.schedule.model_access);
        let read = c.model_reader().unwrap();
        let today = Local::now().date_naive();
        assert!(read(today).unwrap().events.is_empty());
        assert!(matches!(read(NaiveDate::MIN), Err(Error::Range)));
        c.set_model_access(false).unwrap();
        assert!(read(today).is_err());
        c.disconnect().unwrap();
        assert!(read(today).is_err());
        c.connect(login(), true).unwrap();
        assert!(c.model_reader().is_none());
        c.set_model_access(true).unwrap();
        assert!(read(today).is_err());
    }

    #[test]
    fn incomplete_update_keeps_the_last_snapshot_and_cursor() {
        let store = Arc::new(Memory::default());
        let c = calendar(store.clone(), |account| {
            if account.cache.cursor.is_empty() {
                account.cache.cursor = "first".into();
                Ok(())
            } else {
                account.cache.cursor = "partial".into();
                Err(Error::Network)
            }
        });
        assert_eq!(c.connect(login(), false), Err(Error::Policy));
        assert!(store.load().unwrap().is_none());
        c.connect(login(), true).unwrap();
        let before = c.day(None, None).unwrap();
        assert_eq!(c.sync(), Err(Error::Network));
        let after = c.day(None, None).unwrap();
        assert_eq!(after.updated, before.updated);
        assert!(after.connected);
        assert_eq!(after.issue, Some("calendar.network"));
        assert_eq!(store.load().unwrap().unwrap().cache.cursor, "first");
    }

    #[test]
    fn concurrent_sync_coalesces_and_disconnect_discards_late_result() {
        let store = Arc::new(Memory::default());
        let block = Arc::new(Barrier::new(2));
        let gate = block.clone();
        let count = Arc::new(AtomicUsize::new(0));
        let calls = count.clone();
        let c = calendar(store.clone(), move |_| {
            if calls.fetch_add(1, Ordering::SeqCst) == 1 {
                gate.wait();
                gate.wait();
            }
            Ok(())
        });
        c.connect(login(), true).unwrap();
        let worker = c.clone();
        let task = std::thread::spawn(move || worker.sync());
        block.wait();
        assert!(c.day(None, None).unwrap().syncing);
        c.sync().unwrap();
        c.disconnect().unwrap();
        block.wait();
        assert_eq!(task.join().unwrap(), Err(Error::Detached));
        assert_eq!(count.load(Ordering::SeqCst), 2);
        assert!(!c.day(None, None).unwrap().connected);
        assert!(store.load().unwrap().is_none());
    }

    #[test]
    fn disabled_profile_cannot_connect_and_invalid_input_never_reaches_source() {
        let c = calendar(Arc::new(Memory::default()), |_| {
            panic!("unexpected connection")
        });
        for host in ["https://example.org", "a@b", "a/b", "a:443", "a..b", ""] {
            let mut form = login();
            form.server = host.into();
            assert_eq!(c.connect(form, true), Err(Error::Input));
        }
        c.set_enabled(false);
        assert_eq!(c.connect(login(), true), Err(Error::Detached));
    }

    #[test]
    fn refreshes_a_minute_before_an_upcoming_event_without_a_busy_loop() {
        use crate::domain::pages::calendar::Entry;
        let mut cache = Cache::default();
        let start = chrono::DateTime::from_timestamp(1767225600, 0).unwrap();
        let at = start.timestamp();
        cache.entries.insert(
            "one".into(),
            Entry {
                start: start.naive_utc(),
                end: start.naive_utc() + chrono::Duration::minutes(30),
                participation: Default::default(),
                subject: "Meeting".into(),
                zone: None,
                exceptions: vec![],

                rule: None,
            },
        );
        assert_eq!(next_refresh(&cache, "account", at - 180), at - 60);
        assert_eq!(next_refresh(&cache, "account", at - 60), at + 240);
        assert_eq!(next_refresh(&cache, "account", at - 720), at - 420);
    }

    #[test]
    fn local_exclusion_survives_rebuild_and_reload_and_rejects_unknown_ids() {
        let store = Arc::new(Memory::default());
        let start = Utc::now() + chrono::Duration::hours(2);
        let date = start.with_timezone(&Local).date_naive();
        let c = calendar(store.clone(), move |a| {
            a.cache = Cache::default();
            a.cache.entries.insert("id".into(), serde_json::from_value(serde_json::json!({
                "start":start.naive_utc(), "end":(start+chrono::Duration::minutes(30)).naive_utc(),
                "status":1,"response":1,"attendees":true,
                "subject":"Team", "exceptions":[]
            })).unwrap());
            Ok(())
        });
        c.connect(login(), true).unwrap();
        let read = || c.day(Some(date), Some(date)).unwrap();
        assert!(read().marked.contains(&date));
        let id = read().events[0].id.clone();
        assert_eq!(c.exclude(date, "missing", true), Err(Error::Cursor));
        c.exclude(date, &id, true).unwrap();
        c.sync().unwrap();
        assert!(read().events[0].excluded);
        assert!(store.load().unwrap().unwrap().cache.excluded.contains(&id));
        c.exclude(date, &id, false).unwrap();
        assert!(!read().events[0].excluded);
    }

    #[test]
    fn auth_failure_pauses_automatic_retries_but_keeps_saved_day() {
        let store = Arc::new(Memory::default());
        let c = calendar(store, |a| {
            if !a.cache.cursor.is_empty() {
                return Err(Error::Auth);
            }
            a.cache.cursor = "first".into();
            Ok(())
        });
        c.connect(login(), true).unwrap();
        assert_eq!(c.sync(), Err(Error::Auth));
        c.resume(true);
        assert!(!c.lock().automatic());
        assert_eq!(c.day(None, None).unwrap().issue, Some("calendar.auth"));
        assert!(c.day(None, None).unwrap().connected);
    }
}

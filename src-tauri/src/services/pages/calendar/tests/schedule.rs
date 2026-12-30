use super::super::scheduler::{ScheduledRecorder, Scheduler, Signal};
use super::*;
use crate::domain::pages::calendar::schedule::{Phase, Reason, SkipReason};
use crate::domain::pages::meeting::{MeetingError, MeetingEventSink};
use std::sync::atomic::AtomicI64;

#[derive(Default)]
struct Audio {
    current: Mutex<Option<String>>,
    starts: AtomicUsize,
    fail: AtomicBool,
    fail_close: AtomicBool,
}

impl ScheduledRecorder for Audio {
    fn current_id(&self) -> Option<String> {
        self.current.lock().unwrap().clone()
    }
    fn start_system(
        &self,
        id: &str,
        _: &str,
        _: &MeetingEventSink,
    ) -> std::result::Result<(), MeetingError> {
        self.starts.fetch_add(1, Ordering::Relaxed);
        if self.fail.load(Ordering::Relaxed) {
            return Err(MeetingError::CallAccess);
        }
        let mut current = self.current.lock().unwrap();
        assert!(current.is_none());
        *current = Some(id.into());
        Ok(())
    }
    fn stop_owned(&self, id: &str) -> std::result::Result<(), MeetingError> {
        let mut current = self.current.lock().unwrap();
        assert_eq!(current.as_deref(), Some(id));
        *current = None;
        if self.fail_close.load(Ordering::Relaxed) {
            return Err(MeetingError::Store("disk full".into()));
        }
        Ok(())
    }
    fn fragment_present(&self, _: &str) -> std::result::Result<bool, MeetingError> {
        Ok(true)
    }
}

struct Fixture {
    c: Arc<Calendar>,
    audio: Arc<Audio>,
    store: Arc<Memory>,
    now: Arc<AtomicI64>,
    start: i64,
}

impl Fixture {
    fn new() -> Self {
        Self::with_refresh(|| Ok(()))
    }

    fn with_refresh(refresh: impl Fn() -> Result<()> + Send + Sync + 'static) -> Self {
        let store = Arc::new(Memory::default());
        let start = Utc::now().timestamp_millis() + 60_000;
        let c = calendar(store.clone(), move |account| {
            refresh()?;
            account.cache = Cache::default();
            for (id, offset) in [("a", 0), ("b", 60_000)] {
                let t = chrono::DateTime::from_timestamp_millis(start + offset)
                    .unwrap()
                    .naive_utc();
                account.cache.entries.insert(
                    id.into(),
                    serde_json::from_value(serde_json::json!({
                        "start":t,"end":t+chrono::Duration::minutes(1),"subject":"Meeting",
                        "status":3,"response":3,"exceptions":[]
                    }))
                    .unwrap(),
                );
            }
            Ok(())
        });
        c.connect(login(), true).unwrap();
        Self {
            c,
            store,
            audio: Arc::default(),
            start,
            now: Arc::new(AtomicI64::new(start - 1)),
        }
    }
    fn scheduler(&self) -> Scheduler {
        let now = self.now.clone();
        Scheduler::new(
            self.c.clone(),
            self.audio.clone(),
            Arc::new(move || now.load(Ordering::Relaxed)),
            Arc::new(|_| {}),
        )
    }
    fn at(&self, ms: i64) {
        self.now.store(self.start + ms, Ordering::Relaxed);
    }
    fn journal(&self) -> crate::domain::pages::calendar::schedule::Schedule {
        self.store.load().unwrap().unwrap().cache.schedule.clone()
    }
}

#[test]
fn reservation_survives_sync_and_handoff_before_manual_stop() {
    let f = Fixture::new();
    let mut scheduler = f.scheduler();
    assert_eq!(scheduler.advance(|_| panic!()).unwrap(), None);
    scheduler.enable().unwrap();
    assert_eq!(scheduler.advance(|_| panic!()).unwrap(), Some(f.start));
    f.at(0);
    let mut signals = vec![];
    scheduler.advance(|s| signals.push(s)).unwrap();
    let first = f.audio.current_id().unwrap();
    f.c.sync().unwrap();
    scheduler.advance(|_| panic!("duplicate")).unwrap();
    assert_eq!(f.journal().active().unwrap().recording, first);
    f.at(60_000);
    scheduler.advance(|s| signals.push(s)).unwrap();
    assert!(matches!(
        signals.as_slice(),
        [Signal::Started(_), Signal::Saved(_), Signal::Started(_)]
    ));
    let second = f.audio.current_id().unwrap();
    assert_ne!(first, second);
    assert!(scheduler.manual_stop(&first).unwrap().is_none());
    scheduler.manual_stop(&second).unwrap();
    *f.audio.current.lock().unwrap() = Some("manual".into());
    let mut restarted = f.scheduler();
    restarted.recover().unwrap();
    restarted.advance(|_| panic!()).unwrap();
    f.at(2_000_000);
    restarted.advance(|_| panic!()).unwrap();
    assert_eq!(f.audio.current_id().as_deref(), Some("manual"));
    assert_eq!(f.journal().runs[1].phase, Phase::Saved(Reason::Manual));
}

#[test]
fn delay_is_validated_and_kept_when_the_server_rebuilds_the_cache() {
    let f = Fixture::new();
    assert_eq!(f.journal().delay(), 15);
    for value in [0, 5, 120] {
        f.c.set_delay(value).unwrap();
        f.c.sync().unwrap();
        assert_eq!(f.journal().delay(), value as u8);
    }
    for value in [-1, 121] {
        assert_eq!(f.c.set_delay(value), Err(Error::Delay));
    }
    assert_eq!(f.c.day(None, None).unwrap().delay_minutes, 120);
    assert!(f.journal().enabled_at.is_none());
}

#[test]
fn manual_ownership_and_failed_start_are_terminal() {
    let f = Fixture::new();
    let mut s = f.scheduler();
    s.enable().unwrap();
    f.at(0);
    *f.audio.current.lock().unwrap() = Some("manual".into());
    s.advance(|_| panic!()).unwrap();
    assert_eq!(
        f.journal().skipped.values().next().unwrap().reason,
        SkipReason::ManualRecording
    );
    *f.audio.current.lock().unwrap() = None;
    s.advance(|_| panic!()).unwrap();
    f.at(60_000);
    f.audio.fail.store(true, Ordering::Relaxed);
    assert!(s.advance(|_| panic!()).is_err());
    s.advance(|_| panic!()).unwrap();
    assert_eq!(f.audio.starts.load(Ordering::Relaxed), 1);
    assert_eq!(f.journal().runs[0].phase, Phase::Failed);
}

#[test]
fn restart_uses_a_new_file_and_disconnect_stops_only_its_owner() {
    let f = Fixture::new();
    let mut s = f.scheduler();
    s.enable().unwrap();
    f.at(0);
    s.advance(|_| {}).unwrap();
    let first = f.audio.current.lock().unwrap().take().unwrap();
    let mut restarted = f.scheduler();
    restarted.recover().unwrap();
    f.at(20_000);
    restarted.advance(|_| {}).unwrap();
    assert_eq!(f.journal().runs[0].phase, Phase::Interrupted);
    assert_ne!(f.audio.current_id().unwrap(), first);
    f.c.disconnect().unwrap();
    assert!(restarted.advance(|_| panic!()).is_err());
    assert!(f.audio.current_id().is_none());
}

#[test]
fn background_records_without_a_page_and_the_tray_can_stop_the_session() {
    use super::super::scheduler::Background;
    use crate::domain::pages::recording::Access;
    let f = Fixture::new();
    let (tx, rx) = std::sync::mpsc::channel();
    let driver = Background::launch(
        f.scheduler(),
        Arc::new(move |s| {
            let _ = tx.send(s);
        }),
    );
    assert!(driver.set(true, Access::Denied).is_err());
    assert!(driver.set(true, Access::NotAsked).is_err());
    assert!(!f.c.day(None, None).unwrap().automatic);
    driver.set(true, Access::Granted).unwrap();
    f.at(0);
    f.c.wake_scheduler();
    let Signal::Started(run) = rx.recv_timeout(Duration::from_secs(5)).unwrap() else {
        panic!("expected a start")
    };
    assert_eq!(f.c.active_recording().unwrap().id, run.recording);
    assert!(!driver.stop("old").unwrap());
    assert!(driver.stop(&run.recording).unwrap());
    assert!(
        matches!(rx.recv_timeout(Duration::from_secs(5)).unwrap(),Signal::Saved(r) if r.phase==Phase::Saved(Reason::Manual))
    );
    assert!(f.c.active_recording().is_none());
    let date = chrono::DateTime::from_timestamp_millis(f.start)
        .unwrap()
        .with_timezone(&chrono::Local)
        .date_naive();
    assert_eq!(
        f.c.day(Some(date), None).unwrap().archive[&run.occurrence].fragments,
        [run.recording.clone()]
    );
    driver.set(false, Access::Unknown).unwrap();
    assert_eq!(f.audio.starts.load(Ordering::Relaxed), 1);
    driver.shutdown();
}

#[test]
fn switching_off_preserves_manual_audio_and_disconnect_closes_scheduled_audio() {
    use super::super::scheduler::Background;
    use crate::domain::pages::recording::Access;
    let f = Fixture::new();
    let (tx, rx) = std::sync::mpsc::channel();
    let driver = Background::launch(
        f.scheduler(),
        Arc::new(move |s| {
            let _ = tx.send(s);
        }),
    );
    *f.audio.current.lock().unwrap() = Some("manual".into());
    driver.set(true, Access::Granted).unwrap();
    driver.set(false, Access::Unknown).unwrap();
    assert_eq!(f.audio.current_id().as_deref(), Some("manual"));
    *f.audio.current.lock().unwrap() = None;
    driver.set(true, Access::Granted).unwrap();
    f.at(0);
    f.c.wake_scheduler();
    assert!(matches!(
        rx.recv_timeout(Duration::from_secs(5)).unwrap(),
        Signal::Started(_)
    ));
    driver.disconnect().unwrap();
    assert!(
        matches!(rx.recv_timeout(Duration::from_secs(5)).unwrap(),Signal::Saved(r) if r.phase==Phase::Saved(Reason::Disabled))
    );
    assert!(f.audio.current_id().is_none());
    assert!(f.store.load().unwrap().is_none());
    driver.shutdown();
}

#[test]
fn background_closes_the_file_at_the_deadline_without_a_page() {
    use super::super::scheduler::Background;
    use crate::domain::pages::recording::Access;
    let f = Fixture::new();
    f.c.set_delay(0).unwrap();
    let (tx, rx) = std::sync::mpsc::channel();
    let driver = Background::launch(
        f.scheduler(),
        Arc::new(move |s| {
            let _ = tx.send(s);
        }),
    );
    driver.set(true, Access::Granted).unwrap();
    f.at(0);
    f.c.wake_scheduler();
    let Signal::Started(run) = rx.recv_timeout(Duration::from_secs(5)).unwrap() else {
        panic!("expected a start")
    };
    f.at(60_000);
    f.c.wake_scheduler();
    let next = || rx.recv_timeout(Duration::from_secs(5)).unwrap();
    let mut signal = next();
    if matches!(signal, Signal::CalendarEnd(_)) {
        signal = next();
    }
    assert!(matches!(signal, Signal::Saved(r) if r.recording == run.recording));
    driver.shutdown();
}

#[test]
fn legacy_cache_never_enables_recording_even_after_a_fresh_sync() {
    let f = Fixture::new();
    let mut account = f.store.load().unwrap().unwrap();
    let mut cache = serde_json::to_value(&account.cache).unwrap();
    for field in ["schedule", "excluded", "participation_loaded"] {
        cache.as_object_mut().unwrap().remove(field);
    }
    account.cache = serde_json::from_value(cache).unwrap();
    f.store.save(&account).unwrap();
    f.c.set_enabled(false);
    f.c.set_enabled(true);
    let mut scheduler = f.scheduler();
    scheduler.recover().unwrap();
    f.at(0);
    scheduler
        .advance(|_| panic!("legacy profile started"))
        .unwrap();
    f.c.sync().unwrap();
    scheduler
        .advance(|_| panic!("sync enabled recording"))
        .unwrap();
    assert_eq!(f.audio.starts.load(Ordering::Relaxed), 0);
    assert_eq!(f.journal().enabled_at, None);
    assert_eq!(f.journal().delay(), 15);
}

#[test]
fn failed_save_never_announces_success_or_restarts_the_same_occurrence() {
    let f = Fixture::new();
    let mut scheduler = f.scheduler();
    scheduler.enable().unwrap();
    f.at(0);
    scheduler.advance(|_| {}).unwrap();
    let id = f.audio.current_id().unwrap();
    f.audio.fail_close.store(true, Ordering::Relaxed);
    assert!(matches!(
        scheduler.manual_stop(&id),
        Err(super::super::scheduler::ScheduleError::Recording(
            MeetingError::Store(_)
        ))
    ));
    assert_eq!(f.journal().runs[0].phase, Phase::Failed);
    assert!(f.audio.current_id().is_none());
    f.c.sync().unwrap();
    let mut restarted = f.scheduler();
    restarted.recover().unwrap();
    restarted
        .advance(|_| panic!("duplicate after failure"))
        .unwrap();
    assert_eq!(f.audio.starts.load(Ordering::Relaxed), 1);
}

#[test]
fn failed_retry_cannot_restore_revoked_access_to_fresh_events() {
    let calls = AtomicUsize::new(0);
    let f = Fixture::with_refresh(move || match calls.fetch_add(1, Ordering::Relaxed) {
        1 => Err(Error::Auth),
        2 => Err(Error::Network),
        _ => Ok(()),
    });
    let mut scheduled = f.scheduler();
    scheduled.enable().unwrap();
    assert_eq!(f.c.sync(), Err(Error::Auth));
    assert_eq!(f.c.sync(), Err(Error::Network));
    assert!(!f.c.lock().automatic());
    assert!(f.c.day(None, None).unwrap().paused);
    f.at(0);
    scheduled
        .advance(|_| panic!("revoked account started"))
        .unwrap();
    f.c.sync().unwrap();
    scheduled.advance(|_| {}).unwrap();
    assert_eq!(f.audio.starts.load(Ordering::Relaxed), 1);
}

#[test]
fn always_available_meetings_does_not_connect_a_new_profile() {
    let c = calendar(Arc::new(Memory::default()), |_| {
        panic!("unexpected Exchange request")
    });
    c.resume(true);
    assert!(!c.lock().automatic());
    assert_eq!(c.sync(), Err(Error::Detached));
    let day = c.day(None, None).unwrap();
    assert!(!day.connected && !day.automatic && day.active.is_none());
}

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
}

impl ScheduledRecorder for Audio {
    fn current_id(&self) -> Option<String> {
        self.current.lock().unwrap().clone()
    }
    fn start_system(
        &self,
        id: &str,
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
        let store = Arc::new(Memory::default());
        let start = Utc::now().timestamp_millis() + 60_000;
        let c = calendar(store.clone(), move |account| {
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

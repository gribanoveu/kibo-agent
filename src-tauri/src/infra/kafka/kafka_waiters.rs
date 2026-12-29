//! Background waits on Kafka topics (`docs/83-kafka.md`, K-10): an
//! `assign`-consumer in a thread of its own, waiting for a record with a key
//! (or any) until its time runs out. The end goes to the sink once; the slot
//! keeps it for `op: waited`.
//!
//! A wait leaves nothing in the cluster — `assign`, never `subscribe` — and
//! outlives the turn that started it: the thread is the app's, not the turn's.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};

use crate::domain::pages::kafka::{Connection, KafkaError, KafkaWaiters, Message, WaitEnded, WaitEvent, WaitEventSink, WaitOutcome, WaitRead, WaitSeen, WaitSpec, WaitStarted};
use crate::domain::pages::kube_view::redact_text;
use crate::infra::kafka::kafka_client::{self, KafkaClients};
use crate::infra::kafka::kafka_store;
use crate::sync::lock;

/// How many ended waits are kept for `op: waited`: the old ones go so a long
/// session of waits does not grow forever.
const KEPT: usize = 50;

/// Runs one wait to its end: the record that arrived, or `None` when the time
/// ran out or the stop flag was set. A seam, so the bookkeeping here is tested
/// without a broker.
type Runner = dyn Fn(&KafkaClients, &Connection, &WaitSpec, &[(i32, i64)], u32, Arc<AtomicBool>) -> Result<Option<Message>, KafkaError> + Send + Sync;

/// Where a wait begins: the partitions it follows and where each ends now. A
/// seam too: the real one asks the broker.
type Starting = dyn Fn(&KafkaClients, &Connection, &str, &[i32]) -> Result<(Vec<i32>, Vec<(i32, i64)>), KafkaError> + Send + Sync;

struct Slot {
    chat: String,
    start: WaitStarted,
    outcome: Option<WaitOutcome>,
    stop: Arc<AtomicBool>,
    /// The wait is over (or stopped): no thread writes here any more.
    done: bool,
}

/// The waits this app has started, by id, oldest first.
pub struct Waits {
    clients: Arc<KafkaClients>,
    sink: WaitEventSink,
    run: Arc<Runner>,
    starting: Arc<Starting>,
    slots: Arc<Mutex<Vec<(String, Slot)>>>,
}

impl Waits {
    pub fn new(clients: Arc<KafkaClients>, sink: WaitEventSink) -> Self {
        Self::with(clients, sink, Arc::new(kafka_client::wait), Arc::new(kafka_client::starting_offsets))
    }

    pub(crate) fn with(clients: Arc<KafkaClients>, sink: WaitEventSink, run: Arc<Runner>, starting: Arc<Starting>) -> Self {
        Self { clients, sink, run, starting, slots: Arc::new(Mutex::new(Vec::new())) }
    }

    fn slots(&self) -> MutexGuard<'_, Vec<(String, Slot)>> {
        lock(&self.slots)
    }

    /// Starts waiting on a saved connection's id and answers at once: the id,
    /// the partitions followed and where each one stands now.
    pub fn start(&self, chat: &str, connection: &str, spec: WaitSpec, seconds: u32) -> Result<WaitStarted, KafkaError> {
        let saved = kafka_store::get(connection)?;
        let (partitions, starting) = (self.starting)(&self.clients, &saved, &spec.topic, &spec.partitions)?;
        let started = WaitStarted {
            id: uuid::Uuid::new_v4().to_string(),
            topic: spec.topic.clone(),
            key: spec.key.clone(),
            partitions,
            starting,
            seconds,
        };
        self.watch(chat, saved, spec, started.clone());
        Ok(started)
    }

    /// Puts the wait in the map and runs it on a thread of its own. The slot
    /// is there before the thread starts, so a quick end is never missed.
    pub(crate) fn watch(&self, chat: &str, connection: Connection, spec: WaitSpec, started: WaitStarted) {
        let stop = Arc::new(AtomicBool::new(false));
        let mine = started.id.clone();
        {
            let mut slots = self.slots();
            // Old ends go first: what a model did not read is not read later.
            let ended = slots.iter().filter(|(_, slot)| slot.done).count();
            if ended >= KEPT {
                let mut drop_left = ended - KEPT + 1;
                slots.retain(|(_, slot)| {
                    if slot.done && drop_left > 0 {
                        drop_left -= 1;
                        false
                    } else {
                        true
                    }
                });
            }
            slots.push((
                mine.clone(),
                Slot { chat: chat.to_string(), start: started.clone(), outcome: None, stop: Arc::clone(&stop), done: false },
            ));
        }
        let shared = Arc::clone(&self.slots);
        let clients = Arc::clone(&self.clients);
        let sink = Arc::clone(&self.sink);
        let run = Arc::clone(&self.run);
        let chat = chat.to_string();
        let starting = started.starting.clone();
        let seconds = started.seconds;
        let flag = Arc::clone(&stop);
        tauri::async_runtime::spawn_blocking(move || {
            let result = run(&clients, &connection, &spec, &starting, seconds, Arc::clone(&flag));
            // Stopped by the app (`stop_all`): the wait is over, whatever the
            // thread was in the middle of, and nobody is to be told — a turned
            // off feature or a deleted connection is not news for the chat.
            let stopped = flag.load(Ordering::Relaxed);
            let outcome = match result {
                _ if stopped => None,
                Ok(Some(message)) => Some(WaitOutcome::Arrived {
                    partition: message.partition,
                    offset: message.offset,
                    // As `op: read` redacts a key it shows, a key here is read
                    // the same way: this text reaches the model and the record.
                    key: message.key.as_deref().map(|key| redact_text(&String::from_utf8_lossy(key))),
                }),
                Ok(None) => Some(WaitOutcome::TimedOut),
                Err(failure) => Some(WaitOutcome::Failed { reason: failure.to_string() }),
            };
            let ended = {
                let mut slots = lock(&shared);
                let Some((_, slot)) = slots.iter_mut().find(|(id, _)| *id == mine) else {
                    return;
                };
                slot.done = true;
                let Some(outcome) = outcome else {
                    // Not told, but not "still waiting" either: `op: waited`
                    // must not sit out its seconds for a wake that will never come.
                    slot.outcome = Some(WaitOutcome::Failed { reason: "the wait was stopped — its connection changed or the Kafka feature was turned off".to_string() });
                    return;
                };
                slot.outcome = Some(outcome.clone());
                WaitEnded {
                    chat,
                    id: mine,
                    topic: slot.start.topic.clone(),
                    key: slot.start.key.clone(),
                    seconds: slot.start.seconds,
                    starting: slot.start.starting.clone(),
                    outcome,
                }
            };
            sink(WaitEvent::Ended(ended));
        });
    }

    /// Everything goes quiet: the connections changed, or the feature went.
    pub fn stop_all(&self) {
        for (_, slot) in self.slots().iter() {
            slot.stop.store(true, Ordering::Relaxed);
        }
    }

    #[cfg(test)]
    fn flag(&self, id: &str) -> Option<Arc<AtomicBool>> {
        self.slots().iter().find(|(key, _)| key == id).map(|(_, slot)| Arc::clone(&slot.stop))
    }
}

impl KafkaWaiters for Waits {
    fn start(&self, chat: &str, connection: &str, spec: WaitSpec, seconds: u32) -> Result<WaitStarted, KafkaError> {
        Waits::start(self, chat, connection, spec, seconds)
    }

    fn waited(&self, chat: &str, id: &str) -> Result<WaitSeen, KafkaError> {
        let slots = self.slots();
        // Another chat's wait is not this chat's: it is the same as not there.
        let (_, slot) = slots
            .iter()
            .find(|(key, slot)| key == id && slot.chat == chat)
            .ok_or_else(|| KafkaError::WaitUnknown(id.to_string()))?;
        Ok(WaitSeen { start: slot.start.clone(), outcome: slot.outcome.clone() })
    }

    fn list(&self, chat: &str) -> Vec<WaitSeen> {
        self.slots()
            .iter()
            .filter(|(_, slot)| slot.chat == chat)
            .map(|(_, slot)| WaitSeen { start: slot.start.clone(), outcome: slot.outcome.clone() })
            .collect()
    }

    fn read(&self, chat: &str, id: &str) {
        (self.sink)(WaitEvent::Read(WaitRead { chat: chat.to_string(), id: id.to_string() }));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::pages::kafka::WaitOutcome;
    use std::time::{Duration, Instant};

    /// What the sink was told, in order.
    #[derive(Default)]
    struct Heard {
        events: Mutex<Vec<WaitEvent>>,
    }

    impl Heard {
        fn sink(self: &Arc<Self>) -> WaitEventSink {
            let heard = Arc::clone(self);
            Arc::new(move |event| heard.events.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).push(event))
        }
        fn ended(&self) -> Vec<WaitEnded> {
            self.events.lock().unwrap().iter().filter_map(|e| if let WaitEvent::Ended(ended) = e { Some(ended.clone()) } else { None }).collect()
        }
        fn reads(&self) -> usize {
            self.events.lock().unwrap().iter().filter(|e| matches!(e, WaitEvent::Read(_))).count()
        }
    }

    fn connection() -> Connection {
        Connection { id: "c1".into(), name: "prod".into(), brokers: "127.0.0.1:1".into(), tls: false, ca_file: None, sasl: None, read_only: true, agent: true, favorites: Default::default() }
    }

    fn spec() -> WaitSpec {
        WaitSpec { topic: "orders".into(), partitions: vec![], key: Some("user-1".into()) }
    }

    fn started(id: &str) -> WaitStarted {
        WaitStarted { id: id.into(), topic: "orders".into(), key: Some("user-1".into()), partitions: vec![0, 1], starting: vec![(0, 10), (1, 20)], seconds: 30 }
    }

    fn message(partition: i32, offset: i64, key: &str) -> Message {
        Message { partition, offset, timestamp: 0, key: Some(key.as_bytes().to_vec()), value: Some(b"{}".to_vec()), headers: vec![] }
    }

    fn quiet_starting() -> Arc<Starting> {
        Arc::new(|_, _, _, _| Ok((vec![0, 1], vec![(0, 10), (1, 20)])))
    }

    fn until(what: impl Fn() -> bool) -> bool {
        let deadline = Instant::now() + Duration::from_secs(5);
        while !what() {
            if Instant::now() >= deadline {
                return false;
            }
            std::thread::sleep(Duration::from_millis(2));
        }
        true
    }

    #[test]
    fn a_started_wait_answers_at_once_and_its_end_is_told_once() {
        let heard = Arc::new(Heard::default());
        let run: Arc<Runner> = Arc::new(|_, _, _, from, _, _| {
            assert_eq!(from, &[(0, 10), (1, 20)], "the wait starts where `starting` said");
            std::thread::sleep(Duration::from_millis(20));
            Ok(Some(message(3, 812, "user-1")))
        });
        let waits = Waits::with(Arc::new(KafkaClients::default()), heard.sink(), run, quiet_starting());
        waits.watch("c1", connection(), spec(), started("w-1"));

        // Answered at once: the slot is there before the thread has finished.
        let seen = waits.waited("c1", "w-1").expect("the slot is there");
        assert_eq!(seen.start.starting, vec![(0, 10), (1, 20)]);
        assert_eq!(seen.outcome, None, "the wait has not ended yet");

        assert!(until(|| !heard.ended().is_empty()), "the end is told");
        std::thread::sleep(Duration::from_millis(40));
        let ended = heard.ended();
        assert_eq!(ended.len(), 1, "once: {ended:?}");
        assert_eq!(ended[0].id, "w-1");
        assert_eq!(ended[0].chat, "c1");
        assert_eq!(ended[0].outcome, WaitOutcome::Arrived { partition: 3, offset: 812, key: Some("user-1".into()) });
        assert_eq!(waits.waited("c1", "w-1").unwrap().outcome, Some(ended[0].outcome.clone()), "the slot keeps it for op: waited");
        assert!(matches!(waits.waited("c2", "w-1"), Err(KafkaError::WaitUnknown(_))), "another chat's wait is not this chat's");
        assert!(waits.list("c2").is_empty() && waits.list("c1").len() == 1);
    }

    #[test]
    fn a_wait_whose_time_ran_out_ends_timed_out() {
        let heard = Arc::new(Heard::default());
        let run: Arc<Runner> = Arc::new(|_, _, _, _, _, _| Ok(None));
        let waits = Waits::with(Arc::new(KafkaClients::default()), heard.sink(), run, quiet_starting());
        waits.watch("c1", connection(), spec(), started("w-1"));
        assert!(until(|| heard.ended().len() == 1), "the timeout is told");
        assert_eq!(heard.ended()[0].outcome, WaitOutcome::TimedOut);
    }

    #[test]
    fn a_broken_wait_ends_with_why() {
        let heard = Arc::new(Heard::default());
        let run: Arc<Runner> = Arc::new(|_, _, _, _, _, _| Err(KafkaError::Broker("connection refused".into())));
        let waits = Waits::with(Arc::new(KafkaClients::default()), heard.sink(), run, quiet_starting());
        waits.watch("c1", connection(), spec(), started("w-1"));
        assert!(until(|| heard.ended().len() == 1), "the failure is told");
        assert_eq!(heard.ended()[0].outcome, WaitOutcome::Failed { reason: "connection refused".into() });
    }

    #[test]
    fn a_stopped_wait_tells_nothing_and_its_flag_ends_the_thread() {
        let heard = Arc::new(Heard::default());
        let run: Arc<Runner> = Arc::new(|_, _, _, _, _, stop| {
            // Waits on the flag, as the real loop does between polls.
            let deadline = Instant::now() + Duration::from_secs(5);
            while !stop.load(Ordering::Relaxed) && Instant::now() < deadline {
                std::thread::sleep(Duration::from_millis(2));
            }
            Ok(None)
        });
        let waits = Waits::with(Arc::new(KafkaClients::default()), heard.sink(), run, quiet_starting());
        waits.watch("c1", connection(), spec(), started("w-1"));
        let flag = waits.flag("w-1").expect("the slot");
        waits.stop_all();
        assert!(flag.load(Ordering::Relaxed), "stop_all sets the flag");
        assert!(until(|| waits.slots().iter().all(|(_, slot)| slot.done)));
        std::thread::sleep(Duration::from_millis(40));
        assert!(heard.ended().is_empty(), "a wait the app stopped is not news");
        // And `op: waited` is not left waiting for a wake that will not come.
        let seen = waits.waited("c1", "w-1").expect("the slot is there");
        assert!(matches!(seen.outcome, Some(WaitOutcome::Failed { .. })), "a stopped wait says so: {:?}", seen.outcome);
    }

    #[test]
    fn an_unknown_id_is_refused_and_list_holds_what_ran() {
        let heard = Arc::new(Heard::default());
        let run: Arc<Runner> = Arc::new(|_, _, _, _, _, _| Ok(None));
        let waits = Waits::with(Arc::new(KafkaClients::default()), heard.sink(), run, quiet_starting());
        assert!(matches!(waits.waited("c1", "nope"), Err(KafkaError::WaitUnknown(id)) if id == "nope"));
        assert!(waits.list("c1").is_empty());
        waits.watch("c1", connection(), spec(), started("w-1"));
        assert_eq!(waits.list("c1").len(), 1);
        assert_eq!(waits.list("c1")[0].start.id, "w-1");
    }

    #[test]
    fn reading_an_end_tells_the_wake_it_was_read() {
        let heard = Arc::new(Heard::default());
        let run: Arc<Runner> = Arc::new(|_, _, _, _, _, _| Ok(Some(message(0, 5, "k"))));
        let waits = Waits::with(Arc::new(KafkaClients::default()), heard.sink(), run, quiet_starting());
        waits.watch("c1", connection(), spec(), started("w-1"));
        assert!(until(|| heard.ended().len() == 1));
        KafkaWaiters::read(&waits, "c1", "w-1");
        assert_eq!(heard.reads(), 1);
    }

    /// The key of the record that arrived is read as `op: read` reads one: a
    /// secret written into a key is not said aloud to the model or the record.
    #[test]
    fn a_key_that_carries_a_secret_is_redacted_in_the_outcome() {
        let heard = Arc::new(Heard::default());
        let run: Arc<Runner> = Arc::new(|_, _, _, _, _, _| Ok(Some(message(0, 5, "user password=hunter2"))));
        let waits = Waits::with(Arc::new(KafkaClients::default()), heard.sink(), run, quiet_starting());
        waits.watch("c1", connection(), spec(), started("w-1"));
        assert!(until(|| heard.ended().len() == 1));
        let WaitOutcome::Arrived { key, .. } = &heard.ended()[0].outcome else {
            panic!("a record arrived");
        };
        let key = key.clone().unwrap_or_default();
        assert!(!key.contains("hunter2"), "the secret is redacted: {key}");
        assert_eq!(key, crate::domain::pages::kube_view::redact_text("user password=hunter2"));
    }

    /// A stop that lands while the thread is failing still wakes nobody.
    #[test]
    fn an_error_after_the_app_stopped_the_wait_wakes_nobody() {
        let heard = Arc::new(Heard::default());
        let run: Arc<Runner> = Arc::new(|_, _, _, _, _, stop| {
            stop.store(true, Ordering::Relaxed);
            Err(KafkaError::Broker("connection went away".into()))
        });
        let waits = Waits::with(Arc::new(KafkaClients::default()), heard.sink(), run, quiet_starting());
        waits.watch("c1", connection(), spec(), started("w-1"));
        assert!(until(|| waits.slots().iter().all(|(_, slot)| slot.done)));
        std::thread::sleep(Duration::from_millis(40));
        assert!(heard.ended().is_empty(), "stopped: not news");
    }
}

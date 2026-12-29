//! Waking an agent: what each chat is waiting to be told, and the thread
//! that tells it. The rules are `domain::agents::wake`'s; this only carries them out.

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, PoisonError};
use std::time::{Duration, Instant};

use crate::domain::pages::background::ProcessEnded;
use crate::domain::pages::kafka::WaitEnded;
use crate::domain::agents::wake::{self, Finished, Moved, Notice, WakeError, WakePort, Woken, MAX_WOKEN_TURNS, OFFER_TIMEOUT};

/// How often a chat that is busy or unsettled is looked at again. A chat's
/// freedom is only observable by asking — nothing signals it.
const TICK: Duration = Duration::from_millis(100);
/// How long a chat's unfolded journal is waited for before the turn starts
/// anyway: a window that is not there will never fold it.
const SETTLE_TIMEOUT: Duration = Duration::from_secs(3);

#[derive(Default)]
struct State {
    /// What ended and whose chat has not been told yet.
    pending: HashMap<String, Vec<Woken>>,
    /// Turns each chat has started on its own since the user last wrote.
    woken: HashMap<String, u32>,
    /// Since when a chat's journal has been waiting to be folded.
    settling: HashMap<String, Instant>,
    /// Ends the model read itself before they were told. `watch` waits for a
    /// finished process's pipes, so its read of the end can come first; the
    /// end that comes after it would tell the model what it just read. A
    /// process's number is never used twice, so a mark whose end is never
    /// told costs nothing.
    read: HashSet<(String, u32)>,
    /// Waits whose end the model read itself before they were told: as `read`
    /// is for a process, a wait's id is never used twice.
    read_waits: HashSet<(String, String)>,
}

struct Shared {
    port: Arc<dyn WakePort>,
    state: Mutex<State>,
    signal: Condvar,
    stop: AtomicBool,
}

impl Shared {
    /// A start that came back refused: it is not counted as a turn started,
    /// and what it was to tell waits again when the refusal was busyness.
    /// The chat cannot run a turn at all — the wake is dropped, as a message
    /// sent to it would be.
    fn refused(&self, chat: String, taken: Vec<Woken>, error: WakeError) {
        {
            let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
            if let Some(woken) = state.woken.get_mut(&chat) {
                *woken = woken.saturating_sub(1);
            }
            if error == WakeError::Busy {
                state.pending.entry(chat).or_default().extend(taken);
            }
        }
        self.signal.notify_all();
    }

    /// What waited behind a move goes back into `pending` once the move's
    /// turn is on its way — in front of what came later.
    fn behind(&self, chat: String, rest: Vec<Woken>) {
        if rest.is_empty() {
            return;
        }
        let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        state.pending.entry(chat).or_default().splice(0..0, rest);
        drop(state);
        self.signal.notify_all();
    }
}

/// The executor: one thread, every chat's pending wakes.
pub struct Wake {
    shared: Arc<Shared>,
}

impl Wake {
    pub fn new(port: Arc<dyn WakePort>) -> Result<Self, std::io::Error> {
        Self::paced(port, TICK, SETTLE_TIMEOUT, OFFER_TIMEOUT)
    }

    /// With the executor's own pace, for a test that must not wait seconds.
    pub(crate) fn paced(port: Arc<dyn WakePort>, tick: Duration, settle: Duration, offer: Duration) -> Result<Self, std::io::Error> {
        let shared = Arc::new(Shared {
            port,
            state: Mutex::new(State::default()),
            signal: Condvar::new(),
            stop: AtomicBool::new(false),
        });
        let worker = Arc::clone(&shared);
        std::thread::Builder::new().name("wake".to_string()).spawn(move || work(&worker, tick, settle, offer))?;
        Ok(Self { shared })
    }

    /// A helper of a chat ended.
    pub fn finished(&self, finished: Finished) {
        let mut state = self.shared.state.lock().unwrap_or_else(PoisonError::into_inner);
        state.pending.entry(finished.chat.clone()).or_default().push(Woken::Helper(finished));
        drop(state);
        self.shared.signal.notify_all();
    }

    /// A background process of a chat ended.
    pub fn process(&self, ended: ProcessEnded) {
        let mut state = self.shared.state.lock().unwrap_or_else(PoisonError::into_inner);
        // The model read this end itself, before it was told: there is
        // nothing left to say about it.
        if state.read.remove(&(ended.chat.clone(), ended.info.id)) {
            return;
        }
        state.pending.entry(ended.chat.clone()).or_default().push(Woken::Process(ended));
        drop(state);
        self.shared.signal.notify_all();
    }

    /// A Kafka wait of a chat ended: a record arrived, the time ran out, or
    /// the broker refused — one note, once.
    pub fn wait(&self, ended: WaitEnded) {
        let mut state = self.shared.state.lock().unwrap_or_else(PoisonError::into_inner);
        if state.read_waits.remove(&(ended.chat.clone(), ended.id.clone())) {
            return;
        }
        state.pending.entry(ended.chat.clone()).or_default().push(Woken::Wait(ended));
        drop(state);
        self.shared.signal.notify_all();
    }

    /// The model read the end of wait `id` itself (`op: waited`): nothing is
    /// to wake the chat about it.
    pub fn forget_wait(&self, chat: &str, id: &str) {
        {
            let mut state = self.shared.state.lock().unwrap_or_else(PoisonError::into_inner);
            let mut told = false;
            if let Some(pending) = state.pending.get_mut(chat) {
                let waiting = pending.len();
                pending.retain(|woken| !matches!(woken, Woken::Wait(ended) if ended.id == id));
                told = pending.len() != waiting;
                if pending.is_empty() {
                    state.pending.remove(chat);
                }
            }
            if !told {
                state.read_waits.insert((chat.to_string(), id.to_string()));
            }
        }
        self.shared.signal.notify_all();
    }

    /// The model read the end of process `id` itself: nothing is to wake the
    /// chat about it. A turn already started for that end is not taken back
    /// — it is running, and its own read is part of it.
    pub fn forget(&self, chat: &str, id: u32) {
        {
            let mut state = self.shared.state.lock().unwrap_or_else(PoisonError::into_inner);
            let mut told = false;
            if let Some(pending) = state.pending.get_mut(chat) {
                let waiting = pending.len();
                pending.retain(|woken| !matches!(woken, Woken::Process(ended) if ended.info.id == id));
                told = pending.len() != waiting;
                if pending.is_empty() {
                    state.pending.remove(chat);
                }
            }
            // The end has not been told yet — `watch` waits for the pipes
            // before it tells — and one told after this read would tell the
            // model what it read itself.
            if !told {
                state.read.insert((chat.to_string(), id));
            }
        }
        self.shared.signal.notify_all();
    }

    /// A chat moved to a worktree and goes on there: its next turn opens
    /// with the note saying where it is. The press was the user's, so the
    /// turns the chat started on its own count from zero again, and what
    /// the cap held goes out.
    pub fn moved(&self, moved: Moved) {
        let mut state = self.shared.state.lock().unwrap_or_else(PoisonError::into_inner);
        state.woken.remove(&moved.chat);
        // A press twice over one move is one move: the chat goes on the
        // same way, and the note is not told twice.
        let pending = state.pending.entry(moved.chat.clone()).or_default();
        pending.retain(|woken| !matches!(woken, Woken::Moved(_)));
        pending.push(Woken::Moved(moved));
        drop(state);
        self.shared.signal.notify_all();
    }

    /// The user wrote to `chat`: turns it starts on its own count from zero
    /// again, and what the cap held goes out.
    pub fn user_turn(&self, chat: &str) {
        self.shared.state.lock().unwrap_or_else(PoisonError::into_inner).woken.remove(chat);
        self.shared.signal.notify_all();
    }
}

impl Drop for Wake {
    fn drop(&mut self) {
        self.shared.stop.store(true, Ordering::SeqCst);
        self.shared.signal.notify_all();
    }
}

fn work(shared: &Arc<Shared>, tick: Duration, settle: Duration, offer: Duration) {
    loop {
        let chats: Vec<String> = {
            let state = shared.state.lock().unwrap_or_else(PoisonError::into_inner);
            if shared.stop.load(Ordering::SeqCst) {
                return;
            }
            state.pending.keys().cloned().collect()
        };
        let mut delivered = false;
        for chat in &chats {
            delivered |= deliver(shared, chat, tick, settle, offer);
        }
        // Nothing went out: a chat is busy, unsettled, held by the cap — or
        // there is nothing pending at all. Either way, wait to be told or
        // for the next look.
        if !delivered {
            let state = shared.state.lock().unwrap_or_else(PoisonError::into_inner);
            if shared.stop.load(Ordering::SeqCst) {
                return;
            }
            let _ = shared.signal.wait_timeout(state, tick).unwrap_or_else(PoisonError::into_inner);
        }
    }
}

/// Offers `chat`'s turn to a window, waits for one to take it over, and
/// starts it without a window when none does; says whether a turn started.
fn deliver(shared: &Arc<Shared>, chat: &str, tick: Duration, settle: Duration, offer: Duration) -> bool {
    let (taken, rest, note, notice) = {
        let mut state = shared.state.lock().unwrap_or_else(PoisonError::into_inner);
        if !state.pending.contains_key(chat) {
            return false;
        }
        if state.woken.get(chat).copied().unwrap_or(0) >= MAX_WOKEN_TURNS {
            return false;
        }
        // A running turn is not interrupted: the wake waits for it to end.
        if shared.port.busy(chat) {
            state.settling.remove(chat);
            return false;
        }
        // The window has not saved the previous turn yet. Its journal must be
        // folded into the record before this turn takes the chat, or those
        // rows are replayed over the record this turn saves.
        if shared.port.unsettled(chat) {
            let since = *state.settling.entry(chat.to_string()).or_insert_with(Instant::now);
            if since.elapsed() < settle {
                return false;
            }
        }
        state.settling.remove(chat);
        let mut taken = state.pending.remove(chat).unwrap_or_default();
        // A move is told in a turn of its own: it is news about the chat, not
        // one of the things that finished, and the merged line about those
        // would be said about it too. The rest waits for the turn after — it
        // goes back into `pending` only once this turn is on its way (the
        // window running it, or `start` taken), so a refused offer takes it
        // along and the next look of the executor does not race the move.
        let rest = if taken.iter().any(|woken| matches!(woken, Woken::Moved(_))) {
            let (mut moves, rest): (Vec<Woken>, Vec<Woken>) = taken.into_iter().partition(|woken| matches!(woken, Woken::Moved(_)));
            // The last move is where the chat is now: an earlier one still in
            // the queue — a refused offer put it back, or a press came while
            // this one was on its way — is not told.
            taken = moves.pop().into_iter().collect();
            rest
        } else {
            Vec::new()
        };
        // Only helpers stopped from the tab: nothing to tell, and nothing is kept.
        let notes: Vec<String> = taken.iter().filter_map(Woken::note).collect();
        if notes.is_empty() {
            return false;
        }
        // Counted as started before the turn runs: one that ends later must
        // not leave the cap behind for this chat's next wake.
        *state.woken.entry(chat.to_string()).or_default() += 1;
        let notice = Notice::of(&taken);
        (taken, rest, wake::merged(&notes), notice)
    };
    // A window is offered the turn first: it draws the turn and saves it as
    // it saves its own.
    let turn_id = match shared.port.offer(chat, &note, notice.clone()) {
        Ok(turn_id) => turn_id,
        Err(error) => {
            let mut all = rest;
            all.extend(taken);
            shared.refused(chat.to_string(), all, error);
            return false;
        }
    };
    // The executor waits for one to take it: not longer than `offer`, and
    // not while the chat is busy with something else.
    let poll = tick.min(Duration::from_millis(20));
    let deadline = Instant::now() + offer;
    let mut adopted = false;
    while Instant::now() < deadline {
        if shared.port.busy(chat) {
            break;
        }
        if shared.port.taken(&turn_id) {
            adopted = true;
            break;
        }
        std::thread::sleep(poll);
    }
    // Taken since the last look: the offer is taken back in one question, so
    // that a window cannot run it after the executor has decided it will.
    if !adopted && !shared.port.withdraw(&turn_id) {
        adopted = true;
    }
    if adopted {
        // The window runs it, and answers for it; its admission has taken
        // the chat. What waited behind the move goes on waiting.
        shared.behind(chat.to_string(), rest);
        return true;
    }
    // Nobody took it, and a turn of the user's came in the meantime: the
    // wake waits for the next gap.
    if shared.port.busy(chat) {
        let mut all = rest;
        all.extend(taken);
        shared.refused(chat.to_string(), all, WakeError::Busy);
        return false;
    }
    // The turn runs on a thread of its own: it lasts minutes, and another
    // chat's wake must not wait for it.
    let port = Arc::clone(&shared.port);
    let reporter = Arc::clone(shared);
    let for_chat = chat.to_string();
    let kept = taken.clone();
    let kept_rest = rest.clone();
    let spawned = std::thread::Builder::new().name(format!("wake-{chat}")).spawn(move || match port.start(&for_chat, &note, notice) {
        // The turn is done and the chat is free again: what waited behind
        // the move goes on waiting, in front of what came later.
        Ok(()) => reporter.behind(for_chat, rest),
        Err(error) => {
            let mut all = rest;
            all.extend(taken);
            reporter.refused(for_chat, all, error);
        }
    });
    if spawned.is_err() {
        // No thread to run it on: the wake is dropped rather than asked for
        // again and again.
        let mut all = kept_rest;
        all.extend(kept);
        shared.refused(chat.to_string(), all, WakeError::Refused("no thread for the turn".to_string()));
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::pages::background::{Ended, ProcessInfo, ProcessState};
    use crate::domain::agents::wake::{Moved, Outcome, Subject};
    use std::sync::atomic::AtomicUsize;

    /// A port whose answers the test sets.
    #[derive(Default)]
    struct Fake {
        busy: AtomicBool,
        unsettled: AtomicBool,
        refuse: AtomicBool,
        /// Answer `Busy` to a start, though nothing said the chat was busy.
        start_busy: AtomicBool,
        /// Hold `start` inside the turn, so a test can look while it runs.
        hold_start: AtomicBool,
        /// A window takes every offer at once.
        takes: AtomicBool,
        /// The next offer is followed by a turn of the user's coming in.
        arms_busy: AtomicBool,
        /// Answer `Busy` to an offer, though nothing said the chat was busy.
        offer_busy: AtomicBool,
        /// How many times a start was asked for, whatever came of it.
        asked: AtomicUsize,
        /// How many times the chat's journal was asked about — the executor is
        /// seen to have looked, so a test need not sleep for it.
        looked: AtomicUsize,
        started: Mutex<Vec<(String, String)>>,
        offered: Mutex<Vec<(String, String)>>,
        /// What the transcript was to say about each turn offered or started.
        noticed: Mutex<Vec<Notice>>,
        /// How many offers the executor took back.
        withdrawn: AtomicUsize,
    }

    impl WakePort for Fake {
        fn busy(&self, _: &str) -> bool {
            self.busy.load(Ordering::SeqCst)
        }
        fn unsettled(&self, _: &str) -> bool {
            self.looked.fetch_add(1, Ordering::SeqCst);
            self.unsettled.load(Ordering::SeqCst)
        }
        fn offer(&self, chat: &str, note: &str, notice: Notice) -> Result<String, WakeError> {
            if self.offer_busy.load(Ordering::SeqCst) {
                return Err(WakeError::Busy);
            }
            self.noticed.lock().unwrap().push(notice);
            let mut offered = self.offered.lock().unwrap();
            offered.push((chat.to_string(), note.to_string()));
            let turn_id = format!("{chat}/wake-{}", offered.len());
            drop(offered);
            if self.arms_busy.swap(false, Ordering::SeqCst) {
                self.busy.store(true, Ordering::SeqCst);
            }
            Ok(turn_id)
        }
        fn taken(&self, _: &str) -> bool {
            self.takes.load(Ordering::SeqCst)
        }
        fn withdraw(&self, _: &str) -> bool {
            self.withdrawn.fetch_add(1, Ordering::SeqCst);
            !self.takes.load(Ordering::SeqCst)
        }
        fn start(&self, chat: &str, note: &str, notice: Notice) -> Result<(), WakeError> {
            self.asked.fetch_add(1, Ordering::SeqCst);
            while self.hold_start.load(Ordering::SeqCst) {
                std::thread::sleep(Duration::from_millis(2));
            }
            if self.busy.load(Ordering::SeqCst) || self.start_busy.load(Ordering::SeqCst) {
                return Err(WakeError::Busy);
            }
            if self.refuse.load(Ordering::SeqCst) {
                return Err(WakeError::Refused("the folder is closed".into()));
            }
            self.noticed.lock().unwrap().push(notice);
            self.started.lock().unwrap().push((chat.to_string(), note.to_string()));
            Ok(())
        }
    }

    fn helper(agent: u32, outcome: Outcome) -> Finished {
        Finished { chat: "c1".into(), agent, task: "where is X".into(), outcome }
    }

    fn answered(agent: u32) -> Finished {
        helper(agent, Outcome::Answered(format!("answer {agent}")))
    }

    /// A process as the notice carries it.
    fn ended_info(id: u32) -> ProcessInfo {
        ProcessInfo { id, command: "npm run build".into(), description: None, cwd: ".".into(), state: ProcessState::Exited { code: Some(1) } }
    }

    fn process(ended: Ended) -> ProcessEnded {
        ProcessEnded {
            chat: "c1".into(),
            info: ProcessInfo { id: 3, command: "npm run build".into(), description: None, cwd: ".".into(), state: ProcessState::Exited { code: Some(1) } },
            ended,
            tail: "line 1\nline 2\n".to_string(),
            output_file: None,
        }
    }

    fn executor(fake: &Arc<Fake>) -> Wake {
        Wake::paced(Arc::clone(fake) as Arc<dyn WakePort>, Duration::from_millis(5), Duration::from_millis(150), Duration::from_millis(5))
            .expect("the thread starts")
    }

    fn started(fake: &Fake) -> Vec<(String, String)> {
        fake.started.lock().unwrap().clone()
    }

    /// Until `what` holds, or the wait ran out.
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

    /// A few looks of the executor, for what must not happen.
    fn pause() {
        std::thread::sleep(Duration::from_millis(80));
    }

    fn moved() -> Moved {
        Moved { chat: "c1".into(), worktree: "/w/main-1215-1328".into(), base: "main".into() }
    }

    /// A moved chat goes on in its new worktree: one turn opens with the
    /// note saying where it is, and the transcript says the chat moved.
    #[test]
    fn a_move_starts_one_turn_with_the_note_of_where_the_chat_is() {
        let fake = Arc::new(Fake::default());
        let wake = executor(&fake);
        wake.moved(moved());
        assert!(until(|| started(&fake).len() == 1), "{:?}", started(&fake));
        pause();
        assert_eq!(started(&fake).len(), 1, "once: {:?}", started(&fake));
        let (chat, note) = started(&fake).remove(0);
        assert_eq!(chat, "c1");
        assert!(note.contains("/w/main-1215-1328") && note.contains("started from main"), "{note}");
        assert_eq!(fake.noticed.lock().unwrap().last(), Some(&Notice { subject: Subject::Moved, count: 1, processes: Vec::new(), waits: Vec::new() }));
    }

    /// The press that moved the chat was the user's: the move is told even
    /// after the turns the chat started on its own used up the cap.
    #[test]
    fn a_move_goes_out_with_the_cap_spent() {
        let fake = Arc::new(Fake::default());
        let wake = executor(&fake);
        for n in 0..MAX_WOKEN_TURNS {
            wake.finished(answered(n));
            // One turn each: three at once would be merged into one.
            assert!(until(|| started(&fake).len() == n as usize + 1), "{:?}", started(&fake));
        }
        pause();
        wake.finished(answered(99));
        pause();
        assert_eq!(started(&fake).len(), MAX_WOKEN_TURNS as usize, "the cap held the next one");
        wake.moved(moved());
        assert!(
            until(|| started(&fake).len() >= MAX_WOKEN_TURNS as usize + 1),
            "{:?}",
            started(&fake)
        );
        // The helper the cap held starts right after the move: the move's
        // turn is its own slot, not whatever is last.
        assert!(started(&fake)[MAX_WOKEN_TURNS as usize].1.contains("moved to a clean worktree"), "{:?}", started(&fake));
    }

    /// A move is told in a turn of its own: a helper that ended while the
    /// chat was busy waits for the turn after it, not merged into the move.
    #[test]
    fn a_move_and_an_ended_helper_are_told_in_separate_turns() {
        let fake = Arc::new(Fake::default());
        fake.busy.store(true, Ordering::SeqCst);
        let wake = executor(&fake);
        wake.finished(answered(1));
        wake.moved(moved());
        pause();
        assert_eq!(started(&fake).len(), 0, "busy: nothing went out");
        fake.busy.store(false, Ordering::SeqCst);
        assert!(until(|| started(&fake).len() == 2), "{:?}", started(&fake));
        pause();
        let notes: Vec<String> = started(&fake).into_iter().map(|(_, note)| note).collect();
        assert_eq!(notes.len(), 2, "{notes:?}");
        assert_eq!(notes.iter().filter(|n| n.contains("moved to a clean worktree")).count(), 1, "{notes:?}");
        assert_eq!(notes.iter().filter(|n| n.contains("Helper #1")).count(), 1, "{notes:?}");
        assert!(notes.iter().all(|n| n.contains("moved to a clean worktree") != n.contains("Helper #1")), "one note each: {notes:?}");
    }

    /// One move pressed twice over is one move: the turn goes out once, with
    /// the note of where the chat ended up.
    #[test]
    fn a_move_asked_twice_is_told_once() {
        let fake = Arc::new(Fake::default());
        fake.busy.store(true, Ordering::SeqCst);
        let wake = executor(&fake);
        wake.moved(Moved { chat: "c1".into(), worktree: "/w/first".into(), base: "main".into() });
        wake.moved(moved());
        pause();
        assert!(started(&fake).is_empty(), "a busy chat is not woken");
        fake.busy.store(false, Ordering::SeqCst);
        assert!(until(|| started(&fake).len() == 1), "{:?}", started(&fake));
        pause();
        let turns = started(&fake);
        assert_eq!(turns.len(), 1, "{turns:?}");
        assert!(turns[0].1.contains("/w/main-1215-1328") && !turns[0].1.contains("/w/first"), "{:?}", turns[0].1);
        assert_eq!(fake.noticed.lock().unwrap().last(), Some(&Notice { subject: Subject::Moved, count: 1, processes: Vec::new(), waits: Vec::new() }));
    }

    /// The move's turn is one of the chat's three: after it two more wakes go
    /// out and the next is held, as for any turn the chat started itself.
    #[test]
    fn a_moves_turn_counts_toward_the_cap() {
        let fake = Arc::new(Fake::default());
        let wake = executor(&fake);
        wake.moved(moved());
        assert!(until(|| started(&fake).len() == 1), "{:?}", started(&fake));
        for agent in [1u32, 2] {
            wake.finished(answered(agent));
            assert!(until(|| started(&fake).len() == agent as usize + 1), "{:?}", started(&fake));
        }
        wake.finished(answered(3));
        pause();
        assert_eq!(started(&fake).len(), MAX_WOKEN_TURNS as usize, "the next one is held: {:?}", started(&fake));
    }

    /// What ended while the chat was busy waits for the turn after the move —
    /// and is not offered before the move's own turn has started: without a
    /// window the executor only knows it asked for it.
    #[test]
    fn what_waits_behind_a_move_is_offered_only_once_the_moves_turn_is_on_its_way() {
        let fake = Arc::new(Fake::default());
        fake.busy.store(true, Ordering::SeqCst);
        let wake = executor(&fake);
        wake.finished(answered(1));
        wake.moved(moved());
        pause();
        fake.hold_start.store(true, Ordering::SeqCst);
        fake.busy.store(false, Ordering::SeqCst);
        assert!(until(|| fake.asked.load(Ordering::SeqCst) == 1), "the move's turn is starting");
        pause();
        assert_eq!(
            fake.offered.lock().unwrap().len(),
            1,
            "nothing behind the move is offered while its turn is only starting: {:?}",
            fake.offered.lock().unwrap()
        );
        assert!(started(&fake).is_empty(), "the move's turn has not begun");
        fake.hold_start.store(false, Ordering::SeqCst);
        assert!(until(|| started(&fake).len() == 2), "{:?}", started(&fake));
        pause();
        let notes: Vec<String> = started(&fake).into_iter().map(|(_, note)| note).collect();
        assert_eq!(notes.len(), 2, "{notes:?}");
        assert!(notes[0].contains("moved to a clean worktree"), "{notes:?}");
        assert!(notes[1].contains("Helper #1"), "{notes:?}");
    }

    /// Two moves in the queue — an older one a refused offer put back, and a
    /// newer press — are told as one: the latest, where the chat is now.
    #[test]
    fn of_two_moves_in_the_queue_the_latest_is_the_one_told() {
        let fake = Arc::new(Fake::default());
        let shared = Arc::new(Shared {
            port: fake.clone(),
            state: Mutex::new(State::default()),
            signal: Condvar::new(),
            stop: AtomicBool::new(false),
        });
        {
            let mut state = shared.state.lock().unwrap();
            state.pending.insert(
                "c1".into(),
                vec![
                    Woken::Moved(Moved { chat: "c1".into(), worktree: "/w/first".into(), base: "main".into() }),
                    Woken::Moved(moved()),
                ],
            );
        }
        assert!(deliver(&shared, "c1", Duration::from_millis(1), Duration::from_millis(1), Duration::from_millis(5)));
        assert!(until(|| started(&fake).len() == 1), "{:?}", started(&fake));
        pause();
        let turns = started(&fake);
        assert_eq!(turns.len(), 1, "one turn, {turns:?}");
        assert!(turns[0].1.contains("/w/main-1215-1328") && !turns[0].1.contains("/w/first"), "the latest move: {:?}", turns[0].1);
        assert_eq!(fake.noticed.lock().unwrap().last(), Some(&Notice { subject: Subject::Moved, count: 1, processes: Vec::new(), waits: Vec::new() }));
        assert!(!shared.state.lock().unwrap().pending.contains_key("c1"), "the earlier move is gone, not told later");
    }

    /// An offer refused while the chat is busy keeps both the move and what
    /// ended: the move goes out, the helper after it, each once.
    #[test]
    fn a_move_and_an_ended_helper_survive_an_offer_refused_as_busy() {
        let fake = Arc::new(Fake::default());
        fake.offer_busy.store(true, Ordering::SeqCst);
        let wake = executor(&fake);
        wake.finished(answered(1));
        wake.moved(moved());
        pause();
        assert!(fake.offered.lock().unwrap().is_empty(), "nothing offered while it is refused");
        fake.offer_busy.store(false, Ordering::SeqCst);
        assert!(until(|| started(&fake).len() == 2), "{:?}", started(&fake));
        pause();
        let notes: Vec<String> = started(&fake).into_iter().map(|(_, note)| note).collect();
        assert_eq!(notes.len(), 2, "{notes:?}");
        assert_eq!(notes.iter().filter(|n| n.contains("moved to a clean worktree")).count(), 1, "{notes:?}");
        assert_eq!(notes.iter().filter(|n| n.contains("Helper #1")).count(), 1, "{notes:?}");
        assert!(notes.iter().all(|n| n.contains("moved to a clean worktree") != n.contains("Helper #1")), "one note each: {notes:?}");
    }

    /// A window that takes a move's turn is given the rest after it, in a
    /// turn of its own: the move is not merged with what ended beside it.
    #[test]
    fn a_window_that_takes_a_move_is_offered_the_rest_in_a_turn_after_it() {
        let fake = Arc::new(Fake::default());
        fake.takes.store(true, Ordering::SeqCst);
        // Both are queued while the chat is busy, so neither is delivered on
        // its own before the other is in: the executor wakes on the first
        // call, and a loaded runner can schedule it between the two.
        fake.busy.store(true, Ordering::SeqCst);
        let wake = executor(&fake);
        wake.finished(answered(1));
        wake.moved(moved());
        pause();
        assert!(fake.offered.lock().unwrap().is_empty(), "busy: nothing is offered");
        fake.busy.store(false, Ordering::SeqCst);
        assert!(until(|| fake.offered.lock().unwrap().len() == 2), "{:?}", fake.offered.lock().unwrap());
        pause();
        let notes: Vec<String> = fake.offered.lock().unwrap().iter().map(|(_, note)| note.clone()).collect();
        assert_eq!(notes.len(), 2, "{notes:?}");
        assert!(notes[0].contains("moved to a clean worktree"), "{notes:?}");
        assert!(notes[1].contains("Helper #1"), "{notes:?}");
        assert!(started(&fake).is_empty(), "the window runs them: {:?}", started(&fake));
    }

    /// A turn of the user's coming in between the offer and the look sends
    /// both the move and what waited behind it back to the queue.
    #[test]
    fn a_chat_gone_busy_over_a_move_keeps_the_rest_as_well() {
        let fake = Arc::new(Fake::default());
        fake.arms_busy.store(true, Ordering::SeqCst);
        let shared = Arc::new(Shared {
            port: fake.clone(),
            state: Mutex::new(State::default()),
            signal: Condvar::new(),
            stop: AtomicBool::new(false),
        });
        {
            let mut state = shared.state.lock().unwrap();
            state.pending.insert("c1".into(), vec![Woken::Helper(answered(1)), Woken::Moved(moved())]);
        }
        assert!(!deliver(&shared, "c1", Duration::from_millis(1), Duration::from_millis(1), Duration::from_millis(5)));
        let waiting: Vec<String> = {
            let state = shared.state.lock().unwrap();
            state.pending.get("c1").cloned().unwrap_or_default().iter().filter_map(Woken::note).collect()
        };
        assert_eq!(waiting.len(), 2, "the move and what waited behind it: {waiting:?}");
        assert!(waiting.iter().any(|n| n.contains("moved to a clean worktree")), "{waiting:?}");
        assert!(waiting.iter().any(|n| n.contains("Helper #1")), "{waiting:?}");
        assert_eq!(shared.state.lock().unwrap().woken.get("c1").copied().unwrap_or(0), 0, "not counted as a turn started");
        assert!(started(&fake).is_empty(), "{:?}", started(&fake));
    }

    /// What waited behind a move goes back in front of what came after it.
    #[test]
    fn the_rest_of_a_move_goes_ahead_of_what_came_later() {
        let fake = Arc::new(Fake::default());
        fake.hold_start.store(true, Ordering::SeqCst);
        let shared = Arc::new(Shared {
            port: fake.clone(),
            state: Mutex::new(State::default()),
            signal: Condvar::new(),
            stop: AtomicBool::new(false),
        });
        {
            let mut state = shared.state.lock().unwrap();
            state.pending.insert("c1".into(), vec![Woken::Helper(answered(1)), Woken::Moved(moved())]);
        }
        assert!(deliver(&shared, "c1", Duration::from_millis(1), Duration::from_millis(1), Duration::from_millis(5)));
        assert!(until(|| fake.asked.load(Ordering::SeqCst) == 1), "the move's turn is starting");
        // What ended while the move's turn was starting waits there.
        shared.state.lock().unwrap().pending.insert("c1".into(), vec![Woken::Helper(answered(2))]);
        fake.hold_start.store(false, Ordering::SeqCst);
        assert!(until(|| started(&fake).len() == 1), "{:?}", started(&fake));
        assert!(until(|| shared.state.lock().unwrap().pending.get("c1").map(|waiting| waiting.len()) == Some(2)));
        let waiting: Vec<String> = {
            let state = shared.state.lock().unwrap();
            state.pending.get("c1").unwrap().iter().filter_map(Woken::note).collect()
        };
        assert!(waiting[0].contains("Helper #1") && waiting[1].contains("Helper #2"), "the earlier one first: {waiting:?}");
    }

    #[test]
    fn an_answered_helper_starts_one_turn_with_its_answer() {
        let fake = Arc::new(Fake::default());
        let wake = executor(&fake);
        wake.finished(answered(1));
        assert!(until(|| started(&fake).len() == 1), "{:?}", started(&fake));
        pause();
        assert_eq!(started(&fake).len(), 1, "once: {:?}", started(&fake));
        let (chat, note) = started(&fake).remove(0);
        assert_eq!(chat, "c1");
        assert!(note.contains("answer 1") && note.contains("Helper #1"), "{note}");
    }

    #[test]
    fn a_process_that_ends_starts_one_turn_with_what_it_left() {
        let fake = Arc::new(Fake::default());
        let wake = executor(&fake);
        wake.process(process(Ended::Exited(Some(1))));
        assert!(until(|| started(&fake).len() == 1), "{:?}", started(&fake));
        pause();
        assert_eq!(started(&fake).len(), 1, "once: {:?}", started(&fake));
        let (chat, note) = started(&fake).remove(0);
        assert_eq!(chat, "c1");
        assert!(note.contains("Process #3") && note.contains("exited with code 1") && note.contains("line 2"), "{note}");
        assert_eq!(fake.noticed.lock().unwrap().last(), Some(&Notice { subject: Subject::Processes, count: 1, processes: vec![ended_info(3)], waits: Vec::new() }));
    }

    fn wait_ended(outcome: crate::domain::pages::kafka::WaitOutcome) -> WaitEnded {
        WaitEnded { chat: "c1".into(), id: "w-1".into(), topic: "orders".into(), key: Some("user-1".into()), seconds: 30, starting: vec![(0, 10)], outcome }
    }

    #[test]
    fn a_wait_that_ends_starts_one_turn_with_where_to_read_and_once() {
        let fake = Arc::new(Fake::default());
        let wake = executor(&fake);
        wake.wait(wait_ended(crate::domain::pages::kafka::WaitOutcome::Arrived { partition: 3, offset: 812, key: Some("user-1".into()) }));
        assert!(until(|| started(&fake).len() == 1), "{:?}", started(&fake));
        pause();
        assert_eq!(started(&fake).len(), 1, "once: {:?}", started(&fake));
        let (chat, note) = started(&fake).remove(0);
        assert_eq!(chat, "c1");
        assert!(note.contains("partition 3, offset 812") && note.contains("from 812"), "{note}");
        let noticed = fake.noticed.lock().unwrap().last().cloned();
        assert_eq!(noticed.map(|n| (n.subject, n.count, n.waits.len())), Some((Subject::Waits, 1, 1)));
    }

    #[test]
    fn a_wait_timeout_is_a_note_and_not_an_error() {
        let fake = Arc::new(Fake::default());
        let wake = executor(&fake);
        wake.wait(wait_ended(crate::domain::pages::kafka::WaitOutcome::TimedOut));
        assert!(until(|| started(&fake).len() == 1), "{:?}", started(&fake));
        let (_, note) = started(&fake).remove(0);
        assert!(note.contains("nothing arrived in 30 s") && note.contains("not an error"), "{note}");
    }

    /// The model asked `op: waited` with a wait and saw the end itself: the
    /// chat is not woken to be told what it already knows.
    #[test]
    fn a_wait_end_the_model_read_itself_does_not_wake_the_chat() {
        let fake = Arc::new(Fake::default());
        fake.busy.store(true, Ordering::SeqCst);
        let wake = executor(&fake);
        wake.wait(wait_ended(crate::domain::pages::kafka::WaitOutcome::TimedOut));
        pause();
        wake.forget_wait("c1", "w-1");
        fake.busy.store(false, Ordering::SeqCst);
        pause();
        assert!(started(&fake).is_empty() && fake.offered.lock().unwrap().is_empty(), "the model read it in its own turn");

        // A second wait ends untold: the chat is woken as before.
        let mut next = wait_ended(crate::domain::pages::kafka::WaitOutcome::TimedOut);
        next.id = "w-2".into();
        wake.wait(next);
        assert!(until(|| started(&fake).len() == 1), "{:?}", started(&fake));
    }

    /// `op: waited` read the end before the wake was told (the wait's thread
    /// and the tool race): the end that comes after wakes nobody.
    #[test]
    fn a_wait_end_read_before_it_was_told_does_not_wake_the_chat() {
        let fake = Arc::new(Fake::default());
        let wake = executor(&fake);
        wake.forget_wait("c1", "w-1");
        wake.wait(wait_ended(crate::domain::pages::kafka::WaitOutcome::TimedOut));
        pause();
        assert!(started(&fake).is_empty() && fake.offered.lock().unwrap().is_empty(), "the model read it before it was told");

        // Another wait, another id: the mark is that one's own.
        let mut next = wait_ended(crate::domain::pages::kafka::WaitOutcome::TimedOut);
        next.id = "w-2".into();
        wake.wait(next);
        assert!(until(|| started(&fake).len() == 1), "{:?}", started(&fake));
    }

    #[test]
    fn a_wait_and_a_process_that_end_together_are_one_turn() {
        let fake = Arc::new(Fake::default());
        fake.busy.store(true, Ordering::SeqCst);
        let wake = executor(&fake);
        wake.process(process(Ended::Exited(Some(0))));
        wake.wait(wait_ended(crate::domain::pages::kafka::WaitOutcome::TimedOut));
        pause();
        fake.busy.store(false, Ordering::SeqCst);
        assert!(until(|| started(&fake).len() == 1), "{:?}", started(&fake));
        let (_, note) = started(&fake).remove(0);
        assert!(note.contains("2 things you left running") && note.contains("nothing arrived"), "{note}");
        let noticed = fake.noticed.lock().unwrap().last().cloned().expect("a notice");
        assert_eq!((noticed.subject, noticed.count, noticed.waits.len()), (Subject::Both, 2, 1));
    }

    #[test]
    fn a_helper_and_a_process_that_end_while_the_chat_is_busy_are_told_in_one_turn() {
        let fake = Arc::new(Fake::default());
        fake.busy.store(true, Ordering::SeqCst);
        let wake = executor(&fake);
        wake.finished(answered(1));
        wake.process(process(Ended::StoppedByUser));
        pause();
        assert!(started(&fake).is_empty(), "a running turn is not interrupted");

        fake.busy.store(false, Ordering::SeqCst);
        assert!(until(|| started(&fake).len() == 1), "{:?}", started(&fake));
        pause();
        let (_, note) = started(&fake).remove(0);
        assert!(note.contains("2 things you left running") && note.contains("answer 1") && note.contains("The user stopped it."), "{note}");
        assert_eq!(fake.noticed.lock().unwrap().last(), Some(&Notice { subject: Subject::Both, count: 2, processes: vec![ended_info(3)], waits: Vec::new() }));
    }

    /// The turn that ends a process may read that end itself (`readOutput`,
    /// `waitSeconds`): the chat is not woken to be told what it already
    /// knows.
    #[test]
    fn an_end_the_model_read_itself_does_not_wake_the_chat() {
        let fake = Arc::new(Fake::default());
        // Still its own turn: the wake waits, as it does for a busy chat.
        fake.busy.store(true, Ordering::SeqCst);
        let wake = executor(&fake);
        wake.process(process(Ended::Exited(Some(1))));
        pause();
        wake.forget("c1", 3);
        fake.busy.store(false, Ordering::SeqCst);
        pause();
        assert!(started(&fake).is_empty() && fake.offered.lock().unwrap().is_empty(), "the model read it in its own turn");

        // Another end, nothing read: the chat is woken as before.
        wake.process(process(Ended::Exited(Some(1))));
        assert!(until(|| started(&fake).len() == 1), "{:?}", started(&fake));
    }

    /// A finished process's pipes are waited for before its end is told
    /// (`DRAIN_GRACE`), so the turn's own `readOutput` can see the end first.
    /// The end that arrives after that read is not news, and wakes nobody.
    #[test]
    fn an_end_read_before_it_was_told_does_not_wake_the_chat() {
        let fake = Arc::new(Fake::default());
        let wake = executor(&fake);
        wake.forget("c1", 3);
        wake.process(process(Ended::Exited(Some(1))));
        pause();
        assert!(started(&fake).is_empty() && fake.offered.lock().unwrap().is_empty(), "the model read it before it was told");

        // Another process, another number: the mark is that one's own.
        let mut next = process(Ended::Exited(Some(0)));
        next.info.id = 4;
        wake.process(next);
        assert!(until(|| started(&fake).len() == 1), "{:?}", started(&fake));
    }

    #[test]
    fn a_failed_helper_wakes_the_agent_with_the_reason_and_a_stopped_one_does_not() {
        let fake = Arc::new(Fake::default());
        let wake = executor(&fake);
        wake.finished(helper(1, Outcome::Failed("the provider refused".into())));
        assert!(until(|| started(&fake).len() == 1), "{:?}", started(&fake));
        assert!(started(&fake)[0].1.contains("the provider refused"));
        pause();
        assert_eq!(started(&fake).len(), 1, "once");

        wake.finished(helper(2, Outcome::Stopped));
        pause();
        assert_eq!(started(&fake).len(), 1, "a helper the user stopped says nothing");
    }

    #[test]
    fn helpers_that_end_while_the_chat_is_busy_are_told_in_one_turn() {
        let fake = Arc::new(Fake::default());
        fake.busy.store(true, Ordering::SeqCst);
        let wake = executor(&fake);
        wake.finished(answered(1));
        wake.finished(helper(2, Outcome::Failed("no answer".into())));
        pause();
        assert!(started(&fake).is_empty() && fake.asked.load(Ordering::SeqCst) == 0, "a running turn is not interrupted, or even asked");

        fake.busy.store(false, Ordering::SeqCst);
        assert!(until(|| started(&fake).len() == 1), "{:?}", started(&fake));
        pause();
        let (_, note) = started(&fake).remove(0);
        assert!(note.contains("2 things you left running") && note.contains("answer 1") && note.contains("no answer"), "{note}");
    }

    #[test]
    fn the_cap_holds_a_wake_until_the_user_writes() {
        let fake = Arc::new(Fake::default());
        let wake = executor(&fake);
        for agent in 1..=MAX_WOKEN_TURNS {
            wake.finished(answered(agent));
            assert!(until(|| started(&fake).len() == agent as usize), "turn {agent}: {:?}", started(&fake));
        }
        wake.finished(answered(4));
        pause();
        assert_eq!(started(&fake).len(), MAX_WOKEN_TURNS as usize, "the cap holds the fourth");

        wake.user_turn("c1");
        assert!(until(|| started(&fake).len() == MAX_WOKEN_TURNS as usize + 1), "{:?}", started(&fake));
        assert!(started(&fake).last().unwrap().1.contains("answer 4"), "and the user's message lets it out");
    }

    #[test]
    fn a_wake_refused_as_busy_at_the_start_is_kept() {
        let fake = Arc::new(Fake::default());
        // Nothing says the chat is busy — the refusal comes from the start
        // itself, between the question and the admission.
        fake.start_busy.store(true, Ordering::SeqCst);
        let wake = executor(&fake);
        wake.finished(answered(1));
        assert!(until(|| fake.asked.load(Ordering::SeqCst) >= 1), "the start was asked for");
        assert!(started(&fake).is_empty());

        fake.start_busy.store(false, Ordering::SeqCst);
        assert!(until(|| started(&fake).len() == 1), "the wake waited: {:?}", started(&fake));
    }

    /// A start is counted as a turn before it runs; one refused as busy never
    /// ran, and must not use up the cap.
    #[test]
    fn a_start_refused_as_busy_does_not_spend_the_cap() {
        let fake = Arc::new(Fake::default());
        let wake = executor(&fake);
        wake.finished(answered(1));
        assert!(until(|| started(&fake).len() == 1), "{:?}", started(&fake));
        wake.finished(answered(2));
        assert!(until(|| started(&fake).len() == 2), "{:?}", started(&fake));

        // The third is counted as started, and then refused: the chat went busy.
        fake.start_busy.store(true, Ordering::SeqCst);
        wake.finished(answered(3));
        assert!(until(|| fake.asked.load(Ordering::SeqCst) >= 3), "the third start was asked for");
        fake.start_busy.store(false, Ordering::SeqCst);
        assert!(until(|| started(&fake).len() == 3), "the refused one still waits, and the cap has room: {:?}", started(&fake));

        // The cap is three turns, not two.
        wake.finished(answered(4));
        pause();
        assert_eq!(started(&fake).len(), 3, "the cap holds the fourth: {:?}", started(&fake));
        wake.user_turn("c1");
        assert!(until(|| started(&fake).len() == 4), "{:?}", started(&fake));
    }

    /// The wait for the journal to be folded begins when the chat is free,
    /// not while its turn runs.
    #[test]
    fn a_busy_chat_does_not_spend_its_wait_for_the_journal() {
        let fake = Arc::new(Fake::default());
        fake.unsettled.store(true, Ordering::SeqCst);
        // Observe the worker's timer directly. Even if the test thread is
        // descheduled, the journal cannot time out between two observations.
        let tick = Duration::from_millis(5);
        let wake = Wake::paced(fake.clone(), tick, Duration::MAX, tick).expect("the thread starts");
        let waiting = || wake.shared.state.lock().unwrap().settling.contains_key("c1");
        wake.finished(answered(1));
        assert!(until(waiting), "the first wait for the journal begins");

        fake.busy.store(true, Ordering::SeqCst);
        assert!(until(|| !waiting()), "a user's turn clears the first wait");
        assert!(fake.offered.lock().unwrap().is_empty(), "a running turn is not interrupted");

        fake.busy.store(false, Ordering::SeqCst);
        assert!(until(waiting), "the free chat starts a fresh wait");
        assert!(fake.offered.lock().unwrap().is_empty(), "the journal is still to be folded");
        assert_eq!(fake.asked.load(Ordering::SeqCst), 0);

        fake.unsettled.store(false, Ordering::SeqCst);
        assert!(until(|| started(&fake).len() == 1), "{:?}", started(&fake));
    }

    /// One chat's turn runs for minutes; another chat's wake must not wait for it.
    #[test]
    fn a_turn_of_one_chat_does_not_hold_up_another_chats_wake() {
        /// A port whose turn for "a" lasts until the test opens the gate.
        struct Slow {
            gate: Mutex<bool>,
            opened: Condvar,
            started: Mutex<Vec<String>>,
        }
        impl WakePort for Slow {
            fn busy(&self, _: &str) -> bool {
                false
            }
            fn unsettled(&self, _: &str) -> bool {
                false
            }
            fn offer(&self, chat: &str, _: &str, _: Notice) -> Result<String, WakeError> {
                Ok(format!("{chat}/wake-1"))
            }
            fn taken(&self, _: &str) -> bool {
                false
            }
            fn withdraw(&self, _: &str) -> bool {
                true
            }
            fn start(&self, chat: &str, _: &str, _: Notice) -> Result<(), WakeError> {
                self.started.lock().unwrap().push(chat.to_string());
                if chat == "a" {
                    let mut open = self.gate.lock().unwrap();
                    while !*open {
                        open = self.opened.wait(open).unwrap();
                    }
                }
                Ok(())
            }
        }
        let fake = Arc::new(Slow { gate: Mutex::new(false), opened: Condvar::new(), started: Mutex::new(Vec::new()) });
        let wake =
            Wake::paced(Arc::clone(&fake) as Arc<dyn WakePort>, Duration::from_millis(5), Duration::from_millis(150), Duration::from_millis(5)).expect("the thread starts");
        let helper = |chat: &str| Finished { chat: chat.into(), agent: 1, task: "where is X".into(), outcome: Outcome::Answered("X is nowhere".into()) };

        wake.finished(helper("a"));
        assert!(until(|| fake.started.lock().unwrap().len() == 1), "a's turn starts");
        wake.finished(helper("b"));
        assert!(until(|| fake.started.lock().unwrap().len() == 2), "b's wake waits for a's turn: {:?}", fake.started.lock().unwrap());

        *fake.gate.lock().unwrap() = true;
        fake.opened.notify_all();
    }

    #[test]
    fn a_refusal_that_is_not_busyness_drops_the_wake() {
        let fake = Arc::new(Fake::default());
        fake.refuse.store(true, Ordering::SeqCst);
        let wake = executor(&fake);
        wake.finished(answered(1));
        pause();
        fake.refuse.store(false, Ordering::SeqCst);
        pause();
        assert!(started(&fake).is_empty(), "a chat that cannot run a turn is not asked again");
    }

    /// An unfolded journal is waited for: the executor asks about it, and starts
    /// nothing while the answer holds. The wait in this test never runs out, so
    /// the assert is about what the executor does with the answer, not about
    /// this machine's clock — a loaded runner descheduled the test thread past a
    /// short wait and the turn had already started (the macOS shard, 2026-12-10).
    #[test]
    fn an_unsettled_chat_is_waited_for() {
        let fake = Arc::new(Fake::default());
        fake.unsettled.store(true, Ordering::SeqCst);
        let wake = Wake::paced(
            Arc::clone(&fake) as Arc<dyn WakePort>,
            Duration::from_millis(5),
            Duration::from_secs(3600),
            Duration::from_millis(5),
        )
        .expect("the thread starts");
        wake.finished(answered(1));
        assert!(until(|| fake.looked.load(Ordering::SeqCst) > 0), "the chat's journal is asked about");
        // Asked, answered "unsettled": some more looks change nothing.
        pause();
        assert!(started(&fake).is_empty(), "the turn waits for the journal to be folded");
        drop(wake);
    }

    /// Nobody folds it — as with no window at all: the turn starts anyway, once
    /// the wait has run out. Only the start is asserted here, and `until` waits
    /// for it, so how fast this machine is changes nothing.
    #[test]
    fn an_unsettled_chat_that_nobody_folds_is_started_anyway() {
        let fake = Arc::new(Fake::default());
        fake.unsettled.store(true, Ordering::SeqCst);
        let wake = Wake::paced(
            Arc::clone(&fake) as Arc<dyn WakePort>,
            Duration::from_millis(5),
            Duration::from_millis(30),
            Duration::from_millis(5),
        )
        .expect("the thread starts");
        wake.finished(answered(1));
        assert!(until(|| started(&fake).len() == 1), "{:?}", started(&fake));
        drop(wake);
    }

    /// And a journal that is folded at once is not waited for.
    #[test]
    fn a_settled_chat_is_started_at_once() {
        let fake = Arc::new(Fake::default());
        let wake = executor(&fake);
        wake.finished(answered(1));
        assert!(until(|| started(&fake).len() == 1));
        drop(wake);
    }

    /// A window that takes the offer runs the turn: the executor starts none
    /// of its own, and the turn counts as one the chat started by itself.
    #[test]
    fn a_turn_a_window_takes_is_not_started_again() {
        let fake = Arc::new(Fake::default());
        fake.takes.store(true, Ordering::SeqCst);
        let wake =
            Wake::paced(Arc::clone(&fake) as Arc<dyn WakePort>, Duration::from_millis(5), Duration::from_millis(150), Duration::from_millis(300)).expect("the thread starts");
        wake.finished(answered(1));
        assert!(until(|| fake.offered.lock().unwrap().len() == 1), "the turn is offered");
        // Well past the executor's wait: it never asks to take back an offer a window has taken.
        std::thread::sleep(Duration::from_millis(350));
        assert_eq!(fake.withdrawn.load(Ordering::SeqCst), 0, "the executor does not wait out its timeout for a window that has taken the turn");
        pause();
        assert!(started(&fake).is_empty() && fake.asked.load(Ordering::SeqCst) == 0, "the window runs it: {:?}", started(&fake));

        // And it counts: the cap holds what comes next.
        for agent in 2..=MAX_WOKEN_TURNS {
            wake.finished(answered(agent));
            assert!(until(|| fake.offered.lock().unwrap().len() == agent as usize), "turn {agent}");
        }
        wake.finished(answered(4));
        pause();
        assert_eq!(fake.offered.lock().unwrap().len(), MAX_WOKEN_TURNS as usize, "the cap holds the fourth");
    }

    /// A window that takes the offer after the executor's last look has it
    /// all the same: the offer is taken back in one question.
    #[test]
    fn an_offer_taken_after_the_last_look_is_not_started_again() {
        let fake = Arc::new(Fake::default());
        // No time to look at all: the executor goes straight to taking the offer back.
        let wake =
            Wake::paced(Arc::clone(&fake) as Arc<dyn WakePort>, Duration::from_millis(5), Duration::from_millis(150), Duration::ZERO).expect("the thread starts");
        fake.takes.store(true, Ordering::SeqCst);
        wake.finished(answered(1));
        assert!(until(|| fake.offered.lock().unwrap().len() == 1), "the turn is offered");
        pause();
        assert_eq!(fake.withdrawn.load(Ordering::SeqCst), 1, "it asked once, and was answered");
        assert!(started(&fake).is_empty() && fake.asked.load(Ordering::SeqCst) == 0, "the window got there first: {:?}", started(&fake));
    }

    /// A turn of the user's that starts while the turn is on offer sends the
    /// wake back to wait; when the chat is free again, the turn starts.
    #[test]
    fn a_chat_that_goes_busy_while_the_turn_is_on_offer_keeps_the_wake() {
        let fake = Arc::new(Fake::default());
        let wake =
            Wake::paced(Arc::clone(&fake) as Arc<dyn WakePort>, Duration::from_millis(5), Duration::from_millis(150), Duration::from_millis(300)).expect("the thread starts");
        wake.finished(answered(1));
        assert!(until(|| fake.offered.lock().unwrap().len() == 1), "the turn is offered");
        fake.busy.store(true, Ordering::SeqCst);
        std::thread::sleep(Duration::from_millis(30));
        assert_eq!(fake.withdrawn.load(Ordering::SeqCst), 1, "the offer is taken back at once: the wake waits for the next gap");
        assert!(started(&fake).is_empty(), "a running turn is not interrupted, or started beside: {:?}", started(&fake));
        fake.busy.store(false, Ordering::SeqCst);
        assert!(until(|| started(&fake).len() == 1), "the wake waited: {:?}", started(&fake));
    }

    /// An offer refused for busyness — a chat taken between the question and
    /// the offer — is not a turn started: the wake waits for the next gap.
    #[test]
    fn a_turn_no_window_takes_is_kept_when_the_offer_is_refused_as_busy() {
        let fake = Arc::new(Fake::default());
        fake.offer_busy.store(true, Ordering::SeqCst);
        let wake = executor(&fake);
        wake.finished(answered(1));
        pause();
        assert!(started(&fake).is_empty() && fake.offered.lock().unwrap().is_empty(), "nothing was offered, nothing started");

        fake.offer_busy.store(false, Ordering::SeqCst);
        assert!(until(|| started(&fake).len() == 1), "the wake waited: {:?}", started(&fake));
    }
}

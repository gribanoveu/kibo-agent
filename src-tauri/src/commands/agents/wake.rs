//! The app behind `WakePort`: whether a chat is free, the turn it is woken
//! with, and who runs that turn.
//!
//! A woken turn is offered to a window first — `TurnStarted` on
//! `chat:turn-event`, under the id the turn will run with. One that takes it
//! over (`chat_adopt_turn`) runs it and saves it as it saves its own turns.
//! Nobody takes it within `OFFER_TIMEOUT`: the executor starts it without a
//! window, and the record is saved when it ends — so the chat opens with the
//! turn's answer when the user comes back to it.
//!
//! The transcript a windowless turn leaves is thinner than the one a window
//! draws: the notice of why the agent spoke and the closing answer, without
//! the cards of its tool calls. Those are built by the window from the events
//! (`chat_journal_blocks`), and there is no window there.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use tauri::{AppHandle, Runtime, State};

use crate::commands::agents::agent_state::{AgentState, RunningTurn, SessionHandle};
use crate::commands::chat::chat::{parallel_limit, run_off_the_event_loop, ChatTurnError};
use crate::commands::chat::chat_events::chat_event_sink;
use crate::domain::chat::chat_record::ChatRecord;
use crate::domain::llm::llm::LlmMessage;
use crate::domain::chat::turn::{ChatEventPayload, ChatStreamOutcome, ChatTurnEvent, TurnBusy};
use crate::domain::ui::ui_error::UiError;
use crate::domain::agents::wake::{Notice, Subject, WakeError, WakePort};
use crate::infra::stores::chat_store;
use crate::services::chat::chat_recovery;

/// The id a woken turn of `chat` runs under. The chat is read back from it
/// when a window asks for a turn that is no longer on offer.
fn turn_id(chat: &str) -> String {
    format!("{chat}/wake-{}", crate::infra::stores::tool_call_log::now_ms())
}

/// The chat a woken turn's id belongs to.
fn chat_of(turn_id: &str) -> Option<&str> {
    turn_id.rsplit_once("/wake-").map(|(chat, _)| chat)
}

/// A turn on offer to a window: what it starts with, and whether one has
/// taken it.
struct Offer {
    chat: String,
    note: String,
    taken: bool,
}

/// The turns on offer, by the id each will run under. The executor's
/// questions and a window's adoption go through this one lock: an offer is
/// either taken and running, or still the executor's to take back.
#[derive(Default)]
pub struct Offers(Mutex<HashMap<String, Offer>>);

impl Offers {
    fn lock(&self) -> MutexGuard<'_, HashMap<String, Offer>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// A turn that has ended, or an offer nobody can take any more.
    fn finish(&self, turn_id: &str) {
        self.lock().remove(turn_id);
    }
}

/// What a woken turn needs before it runs: the settled conversation, and the
/// chat's admission.
struct Prepared {
    record: ChatRecord,
    workspace: PathBuf,
    worktree_base: Option<String>,
    session: Arc<SessionHandle>,
    running: RunningTurn,
}

pub struct AppWake<R: Runtime> {
    app: AppHandle<R>,
    state: Arc<AgentState>,
    offers: Arc<Offers>,
}

impl<R: Runtime> AppWake<R> {
    pub fn new(app: AppHandle<R>, state: Arc<AgentState>, offers: Arc<Offers>) -> Self {
        Self { app, state, offers }
    }

    /// The whole conversation with the previous turn's journal folded in, and
    /// the chat's admission: this turn takes the chat, so nothing may be left
    /// to replay over its record.
    fn prepare(state: &AgentState, chat: &str) -> Result<Prepared, WakeError> {
        let record = chat_recovery::settle(chat).map_err(refused)?;
        let (workspace, worktree_base) = state.chat_workspace(chat).map_err(refused)?;
        let session = state.session(chat);
        let running = match state.begin_running(chat, parallel_limit(), &workspace) {
            Ok(running) => running,
            // Busy is this chat's own turn or card — and the parallel limit,
            // which other chats hold: that passes, and the wake waits.
            Err(e) if session.is_running() || session.is_paused() || e.code == TurnBusy::LIMIT => return Err(WakeError::Busy),
            Err(e) => return Err(WakeError::Refused(e.to_string())),
        };
        if let Err(e) = state.ensure_turn_root(&workspace) {
            return Err(WakeError::Refused(e.to_string()));
        }
        Ok(Prepared { record, workspace, worktree_base, session, running })
    }
}

/// The chat cannot run a turn for a reason of its own.
fn refused(e: impl std::fmt::Display) -> WakeError {
    WakeError::Refused(e.to_string())
}

/// The English text of the transcript's notice, for a record no window
/// translates. A window draws the notice's code in its own language; this is
/// what stays in the record when there was none.
fn woken_text(notice: &Notice) -> String {
    let (one, many) = match notice.subject {
        Subject::Helpers => ("A background helper has finished", "background helpers have finished"),
        Subject::Processes => ("A background process has finished", "background processes have finished"),
        Subject::Waits => ("A Kafka wait has finished", "Kafka waits have finished"),
        Subject::Both => return "Background work has finished — the agent goes on with its work".to_string(),
        Subject::Moved => return "The chat moved to a worktree — the agent goes on with its work".to_string(),
    };
    match (notice.count, notice.processes.as_slice()) {
        // The one process that ended is named by its number, as the plaque
        // and the Terminal tab name it.
        (_, [ended]) => format!("Background process #{} has finished — the agent goes on with its work", ended.id),
        (_, []) if notice.subject == Subject::Waits && notice.count == 1 => "A Kafka wait has finished — the agent goes on with its work".to_string(),
        (1, _) => format!("{one} — the agent goes on with its work"),
        (n, _) => format!("{n} {many} — the agent goes on with its work"),
    }
}

/// The English text of the transcript's line about the mode a turn ran under,
/// for a record no window translates, and the code a window draws it by. A
/// turn that asks says nothing.
fn mode_line(mode: crate::domain::chat::tools::ApprovalMode) -> Option<(&'static str, &'static str)> {
    use crate::domain::chat::tools::ApprovalMode;
    match mode {
        ApprovalMode::Auto => Some(("Auto — from here the agent runs without asking, except what cannot be undone", "ui.chat.turn_auto")),
        ApprovalMode::Full => Some(("Full access — from here nothing asks, not even what cannot be undone", "ui.chat.turn_full")),
        ApprovalMode::Ask => None,
    }
}

/// Runs the prepared turn of `chat` with `note` as its first message, and
/// answers when it ends, pauses or is stopped — what `chat_start` answers.
async fn run_turn<R: Runtime>(
    app: AppHandle<R>,
    state: Arc<AgentState>,
    chat: String,
    turn_id: String,
    note: String,
    prepared: Prepared,
) -> Result<ChatStreamOutcome, ChatTurnError> {
    let Prepared { record, workspace, worktree_base, session, running } = prepared;
    session.cancel.store(false, Ordering::SeqCst);
    session.begin_turn(crate::domain::chat::conversation_mode::ConversationMode::Agent);
    let mut messages = record.messages;
    messages.push(LlmMessage::user(note));
    run_off_the_event_loop(app, state, session, running, turn_id, chat, workspace, worktree_base, record.plan, move |turn| {
        crate::services::chat::llm_chat::stream(turn, messages, record.todos)
    })
    .await
}

impl<R: Runtime> WakePort for AppWake<R> {
    fn busy(&self, chat: &str) -> bool {
        let session = self.state.session(chat);
        session.is_running() || session.is_paused()
    }

    fn unsettled(&self, chat: &str) -> bool {
        chat_store::journal_entries(chat).map(|entries| !entries.is_empty()).unwrap_or(false)
    }

    fn offer(&self, chat: &str, note: &str, notice: Notice) -> Result<String, WakeError> {
        let turn_id = turn_id(chat);
        self.offers.lock().insert(turn_id.clone(), Offer { chat: chat.to_string(), note: note.to_string(), taken: false });
        // Out before anything can answer: a window takes the turn only after
        // subscribing to its id, and it subscribes when it hears this.
        chat_event_sink(&self.app, turn_id.clone())(ChatTurnEvent {
            seq: 0,
            round: 0,
            target_id: None,
            event: ChatEventPayload::TurnStarted {
                chat_id: chat.to_string(),
                subject: notice.subject,
                count: notice.count,
                processes: notice.processes.clone(),
                waits: notice.waits.clone(),
            },
        });
        Ok(turn_id)
    }

    fn taken(&self, turn_id: &str) -> bool {
        self.offers.lock().get(turn_id).is_some_and(|offer| offer.taken)
    }

    fn withdraw(&self, turn_id: &str) -> bool {
        let mut offers = self.offers.lock();
        match offers.get(turn_id) {
            Some(offer) if !offer.taken => {
                offers.remove(turn_id);
                true
            }
            _ => false,
        }
    }

    fn start(&self, chat: &str, note: &str, notice: Notice) -> Result<(), WakeError> {
        let prepared = Self::prepare(&self.state, chat)?;
        // No window drew this turn, so the line saying it ran without asking
        // is added to the record here. Read now, as the loop reads the policy.
        let mode = self.state.approval(&prepared.workspace, Some(chat)).mode();
        // No window drew this turn: a window still holding the chat from
        // before must not write its older copy over what this one leaves.
        prepared.session.mark_changed();
        let turn_id = turn_id(chat);
        let outcome = tauri::async_runtime::block_on(run_turn(
            self.app.clone(),
            Arc::clone(&self.state),
            chat.to_string(),
            turn_id.clone(),
            note.to_string(),
            prepared,
        ));
        // A pause keeps its journal, and the card is drawn from the
        // checkpoint when the chat is next opened; a failure keeps what the
        // journal has. Only an end is saved here.
        let Ok(ChatStreamOutcome::Done(done) | ChatStreamOutcome::Cancelled(done)) = outcome else {
            return Ok(());
        };
        // The journal holds every round but the closing answer, and no
        // transcript: fold it into the record, then add the answer as the
        // history's last message and the one block the transcript gains.
        let settled = chat_recovery::settle(chat).map_err(refused)?;
        let mut blocks = settled.blocks.as_array().cloned().unwrap_or_default();
        // The mode the turn ran under, as a window's own turn says it.
        if let Some((text, code)) = mode_line(mode) {
            blocks.push(serde_json::json!({
                "kind": "notice",
                "id": format!("notice:{}", blocks.len()),
                "text": text,
                "code": code,
            }));
        }
        // Why the agent is speaking with no question asked, as the window's
        // own turn says it.
        let mut notice_block = serde_json::json!({
            "kind": "notice",
            "id": format!("notice:{}", blocks.len()),
            "text": woken_text(&notice),
            "code": notice.subject.code(),
            "count": notice.count,
        });
        // The window draws the line from the code, not the text: the one
        // process's number has to be in the params or it reads `{process}`.
        if let [one] = notice.processes.as_slice() {
            notice_block["params"] = serde_json::json!({ "process": one.id });
        }
        blocks.push(notice_block);
        // What the turn was told about, under the line that says why it spoke:
        // a card of each process, as the window draws one.
        for process in &notice.processes {
            blocks.push(serde_json::json!({
                "kind": "processEnded",
                "id": format!("ended:{}", blocks.len()),
                "process": process,
            }));
        }
        // And a card of each Kafka wait that ended, under the same line.
        for wait in &notice.waits {
            blocks.push(serde_json::json!({
                "kind": "waitEnded",
                "id": format!("waited:{}", blocks.len()),
                "wait": wait,
            }));
        }
        let answer = done.result.text.trim();
        if !answer.is_empty() {
            blocks.push(serde_json::json!({ "kind": "message", "id": format!("message:{turn_id}"), "round": 1, "text": answer }));
        }
        chat_store::save(
            chat,
            &settled.workspace,
            &done.history,
            &serde_json::Value::Array(blocks),
            &done.todos,
            settled.plan.as_deref(),
            settled.branched_from.as_deref(),
            settled.git_branch.as_deref(),
        )
        .map_err(refused)?;
        // The record now holds the turn. A window that loaded the chat in the
        // moment between the turn ending and this save — when nothing was
        // running any more, and the count it read was already this turn's —
        // must not take its older copy for current: the mark left by the save
        // is what refuses its next save.
        self.state.session(chat).mark_changed();
        Ok(())
    }
}

/// Takes over a turn the app started on its own. The executor offered it
/// under `turn_id`; a window that heard the offer subscribes to that id and
/// then calls this, and gets what `chat_start` gives: the turn's outcome when
/// it ends, pauses or is stopped. The window saves what it drew, as it saves
/// its own turns.
///
/// An offer that is gone — the executor took it back, or the chat went busy
/// — is refused, and so is one another caller has taken.
#[tauri::command]
pub async fn chat_adopt_turn<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, Arc<AgentState>>,
    offers: State<'_, Arc<Offers>>,
    turn_id: String,
) -> Result<ChatStreamOutcome, ChatTurnError> {
    let state = Arc::clone(&state);
    let offers = Arc::clone(&offers);
    // Admission under the offers' lock, off the event loop: the executor
    // either sees the turn taken, or is free to take the offer back and run
    // it itself.
    let admitted = {
        let state = Arc::clone(&state);
        let offers = Arc::clone(&offers);
        let id = turn_id.clone();
        crate::commands::blocking(move || {
            let mut on_offer = offers.lock();
            let offer = on_offer.get_mut(&id).ok_or_else(|| gone(&state, &id))?;
            if offer.taken {
                return Err(UiError::raw(format!("the turn {id} has already been taken")));
            }
            // A window that has not seen what this chat went on with without
            // it holds an older copy: its save would be refused, and the
            // journal it writes cut against the record's longer transcript.
            if state.session(&offer.chat).is_changed() {
                return Err(TurnBusy::Changed.into());
            }
            let prepared = AppWake::<R>::prepare(&state, &offer.chat).map_err(|e| match e {
                WakeError::Busy => UiError::from(TurnBusy::Running),
                WakeError::Refused(reason) => UiError::raw(reason),
            })?;
            offer.taken = true;
            Ok::<_, UiError>((offer.chat.clone(), offer.note.clone(), prepared))
        })
        .await
        .map_err(ChatTurnError::Message)?
    };
    let (chat, note, prepared) = admitted;
    let outcome = run_turn(app, Arc::clone(&state), chat, turn_id.clone(), note, prepared).await;
    offers.finish(&turn_id);
    outcome
}

/// What a window is told about a turn that is no longer on offer: the chat's
/// own turn is running without it, or there was never such a turn.
fn gone(state: &AgentState, turn_id: &str) -> UiError {
    match chat_of(turn_id) {
        Some(chat) if state.session(chat).is_running() || state.session(chat).is_paused() => TurnBusy::Running.into(),
        _ => UiError::raw(format!("no turn on offer: {turn_id}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::chat::chat_events::CHAT_TURN_EVENT;
    use crate::domain::chat::turn::{PausedTurn, PendingApproval};
    use crate::testing::{temp_dir, with_app_dir};
    use std::sync::{Condvar, Mutex};
    use std::time::Duration;
    use tauri::{Listener, Manager};

    fn paused() -> PausedTurn {
        PausedTurn {
            turn_id: "c1/turn-1".into(),
            checkpoint: PendingApproval {
                history: vec![LlmMessage::user("go")],
                round: 1,
                budget_used: 0,
                event_seq: 0,
                calls: Vec::new(),
                todos: Vec::new(),
                reads: Default::default(),
            },
        }
    }

    fn state(root: &std::path::Path) -> Arc<AgentState> {
        let state = Arc::new(AgentState::default());
        state.set_workspace_for_test(root.to_path_buf());
        state
    }

    /// The notice of a turn woken by helpers — what most tests here wake with.
    fn helpers(count: u32) -> Notice {
        Notice { subject: Subject::Helpers, count, processes: Vec::new(), waits: Vec::new() }
    }

    fn processes(count: u32) -> Notice {
        Notice { subject: Subject::Processes, count, processes: Vec::new(), waits: Vec::new() }
    }

    /// A process as the notice carries it: what a card of it draws.
    fn ended_info(id: u32) -> crate::domain::pages::background::ProcessInfo {
        crate::domain::pages::background::ProcessInfo {
            id,
            command: "npm run dev".into(),
            description: None,
            cwd: ".".into(),
            state: crate::domain::pages::background::ProcessState::Exited { code: Some(0) },
        }
    }

    /// A chat with a turn, or a card waiting, is busy; neither leaves it free.
    #[test]
    fn a_chat_with_a_turn_or_a_card_is_busy() {
        with_app_dir("wake-busy", || {
            let root = crate::infra::paths::canonicalize_plain(&temp_dir("wake-busy-ws")).unwrap();
            let state = state(&root);
            let app = tauri::test::mock_app();
            let wake = AppWake::new(app.handle().clone(), Arc::clone(&state), Arc::new(Offers::default()));
            assert!(!wake.busy("c1"));
            let running = state.begin_running("c1", 2, &root).expect("the turn runs");
            assert!(wake.busy("c1"));
            drop(running);
            assert!(!wake.busy("c1"));
            state.session("c1").set_paused(Some(paused()));
            assert!(wake.busy("c1"), "a card waiting is not a free chat");
        });
    }

    /// A chat whose last turn the window has not saved yet is unsettled;
    /// settling it folds the journal, and it is not.
    #[test]
    fn a_chat_with_unfolded_journal_rows_is_unsettled() {
        with_app_dir("wake-unsettled", || {
            let root = crate::infra::paths::canonicalize_plain(&temp_dir("wake-unsettled-ws")).unwrap();
            let state = state(&root);
            let app = tauri::test::mock_app();
            let wake = AppWake::new(app.handle().clone(), state, Arc::new(Offers::default()));
            chat_store::save("c1", &root.display().to_string(), &[LlmMessage::user("hi")], &serde_json::json!([]), &[], None, None, None).unwrap();
            assert!(!wake.unsettled("c1"));
            chat_store::journal_append("c1", "c1/turn-1", "append", &serde_json::json!([LlmMessage::assistant("working")]), 1).unwrap();
            assert!(wake.unsettled("c1"));
            chat_recovery::settle("c1").unwrap();
            assert!(!wake.unsettled("c1"));
            assert!(!wake.unsettled("no-such-chat"), "a chat that is not there has nothing to fold");
        });
    }

    /// A woken turn starts from the saved conversation plus the note, and
    /// when it ends its answer is in the record the chat opens with.
    #[test]
    fn a_woken_turn_starts_from_the_whole_conversation_and_saves_its_answer() {
        with_app_dir("wake-start", || {
            let root = crate::infra::paths::canonicalize_plain(&temp_dir("wake-start-ws")).unwrap();
            // A provider that holds its answer until the test opens the gate.
            let (arrived_tx, arrived) = std::sync::mpsc::channel::<()>();
            let gate = Arc::new((Mutex::new(false), Condvar::new()));
            let port = crate::infra::llm::llm_providers::gated_server(crate::testing::spending_reply("hello", 10, 2), Arc::clone(&gate), arrived_tx);
            crate::testing::spending_provider_on(port);
            let state = state(&root);
            let app = tauri::test::mock_app();
            let wake = AppWake::new(app.handle().clone(), Arc::clone(&state), Arc::new(Offers::default()));
            let todos = vec![crate::domain::chat::tools::Task { id: "1".into(), title: "look".into(), status: crate::domain::chat::tools::TodoStatus::Pending, note: None }];
            chat_store::save(
                "c1",
                &root.display().to_string(),
                &[LlmMessage::user("hi")],
                &serde_json::json!([{ "kind": "user", "id": "user:0", "text": "hi" }]),
                &todos,
                Some("# Plan"),
                None,
                None,
            )
            .unwrap();

            // The turn before it ended and its window never saved: its tail
            // is in the journal, and this turn must begin from it.
            chat_store::journal_append("c1", "c1/turn-0", "append", &serde_json::json!([LlmMessage::assistant("earlier")]), 1).unwrap();

            let (done_tx, done) = std::sync::mpsc::channel();
            let marks = state.session("c1").changed_count();
            let turn = std::thread::spawn(move || done_tx.send(wake.start("c1", "the helper answered", helpers(1))).unwrap());
            arrived.recv_timeout(Duration::from_secs(10)).expect("the turn never asked the provider");
            assert!(state.session("c1").is_running(), "the woken turn holds the chat");
            *gate.0.lock().unwrap() = true;
            gate.1.notify_all();
            turn.join().expect("the turn's thread");
            done.recv_timeout(Duration::from_secs(10)).expect("the turn never ended").expect("the turn starts and ends");

            let record = chat_store::load("c1").unwrap();
            let said: Vec<&str> = record.messages.iter().filter_map(|m| m.content.as_deref()).collect();
            assert_eq!(&said[..3], ["hi", "earlier", "the helper answered"], "{said:?}");
            assert!(said[3].contains("# Plan") && said[3].contains("look"), "the turn is told the plan and the checklist the chat has: {:?}", said[3]);
            assert_eq!(said.last().copied(), Some("hello"), "{said:?}");
            assert_eq!(record.todos, todos);
            assert_eq!(record.plan.as_deref(), Some("# Plan"));
            let blocks = record.blocks.as_array().unwrap();
            assert_eq!(blocks.len(), 4, "{blocks:?}");
            assert_eq!((blocks[1]["kind"].as_str(), blocks[1]["code"].as_str()), (Some("notice"), Some("ui.chat.turn_auto")));
            assert_eq!(blocks[2]["kind"], "notice");
            assert_eq!(blocks[2]["code"], "ui.chat.woken");
            assert_eq!(blocks[2]["count"], 1);
            assert!(blocks[2].get("params").is_none(), "a helper's line names no process: {}", blocks[2]);
            // Two marks, not one: the turn starting, and its record being
            // written. A window that loaded the chat in between saw neither
            // the turn nor the save, and is told so by the second.
            assert_eq!(state.session("c1").changed_count(), marks + 2, "the turn's own mark, and the one its save leaves");
            assert_eq!(blocks[3]["text"], "hello");
            assert!(chat_store::journal_entries("c1").unwrap().is_empty(), "folded, as the window's save would");
        });
    }

    /// A turn no window drew leaves the line saying it ran without asking:
    /// its record is read later, by a window that never saw its events.
    #[test]
    fn a_woken_turn_that_ran_without_asking_says_so_in_its_record() {
        with_app_dir("wake-mode", || {
            let root = crate::infra::paths::canonicalize_plain(&temp_dir("wake-mode-ws")).unwrap();
            let (arrived_tx, arrived) = std::sync::mpsc::channel::<()>();
            let gate = Arc::new((Mutex::new(false), Condvar::new()));
            let port = crate::infra::llm::llm_providers::gated_server(crate::testing::spending_reply("hello", 10, 2), Arc::clone(&gate), arrived_tx);
            crate::testing::spending_provider_on(port);
            let state = state(&root);
            let app = tauri::test::mock_app();
            let wake = AppWake::new(app.handle().clone(), Arc::clone(&state), Arc::new(Offers::default()));
            chat_store::save("c1", &root.display().to_string(), &[LlmMessage::user("hi")], &serde_json::json!([]), &[], None, None, None).unwrap();

            let turn = std::thread::spawn(move || wake.start("c1", "the helper answered", helpers(1)));
            arrived.recv_timeout(Duration::from_secs(10)).expect("the turn never asked the provider");
            *gate.0.lock().unwrap() = true;
            gate.1.notify_all();
            turn.join().expect("the turn's thread").expect("the turn starts and ends");

            let record = chat_store::load("c1").unwrap();
            let blocks = record.blocks.as_array().unwrap();
            let codes: Vec<&str> = blocks.iter().filter_map(|block| block["code"].as_str()).collect();
            assert_eq!(codes, ["ui.chat.turn_auto", "ui.chat.woken"], "{blocks:?}");
        });
    }

    /// Full access is its chat's: a turn woken for the chat it was turned on
    /// in says so in its record, and one of another chat does not.
    #[test]
    fn a_woken_turn_under_full_access_says_so_in_its_record() {
        with_app_dir("wake-mode-full", || {
            let root = crate::infra::paths::canonicalize_plain(&temp_dir("wake-mode-full-ws")).unwrap();
            let port = crate::infra::llm::llm_providers::stub_server(crate::testing::spending_reply("hello", 10, 2));
            crate::testing::spending_provider_on(port);
            let state = state(&root);
            state.grant_full_access(&root, Some("c1")).unwrap();
            let app = tauri::test::mock_app();
            let wake = AppWake::new(app.handle().clone(), Arc::clone(&state), Arc::new(Offers::default()));
            chat_store::save("c1", &root.display().to_string(), &[LlmMessage::user("hi")], &serde_json::json!([]), &[], None, None, None).unwrap();

            wake.start("c1", "the helper answered", helpers(1)).expect("the turn starts and ends");

            let record = chat_store::load("c1").unwrap();
            let blocks = record.blocks.as_array().unwrap();
            let codes: Vec<&str> = blocks.iter().filter_map(|block| block["code"].as_str()).collect();
            assert_eq!(codes, ["ui.chat.turn_full", "ui.chat.woken"], "{blocks:?}");
        });
    }

    /// A window that hears the offer draws the ended process's card too: the
    /// offer carries the process, not only its number.
    #[test]
    fn an_offer_of_a_processs_wake_carries_the_process() {
        with_app_dir("wake-offer-process", || {
            let root = crate::infra::paths::canonicalize_plain(&temp_dir("wake-offer-process-ws")).unwrap();
            let state = state(&root);
            let app = tauri::test::mock_app();
            app.manage(Arc::clone(&state));
            let offers = Arc::new(Offers::default());
            app.manage(Arc::clone(&offers));
            let wake = AppWake::new(app.handle().clone(), Arc::clone(&state), Arc::clone(&offers));
            let heard = Arc::new(Mutex::new(Vec::new()));
            let ears = Arc::clone(&heard);
            app.handle().listen(CHAT_TURN_EVENT, move |event| ears.lock().unwrap().push(event.payload().to_string()));

            let notice = Notice { subject: Subject::Processes, count: 1, processes: vec![ended_info(4)], waits: Vec::new() };
            let turn_id = wake.offer("c1", "the build finished", notice).expect("the turn is offered");
            wake.withdraw(&turn_id);

            let wire: serde_json::Value = serde_json::from_str(&heard.lock().unwrap()[0]).unwrap();
            let card = &wire["payload"]["processes"][0];
            assert_eq!((card["id"].as_u64(), card["command"].as_str()), (Some(4), Some("npm run dev")), "{wire}");
        });
    }

    /// A turn the app starts for an ended process says why it speaks with the
    /// notice, and says what ended with the process's own card under it — the
    /// same card the window draws from the offer.
    #[test]
    fn the_record_of_a_processs_wake_holds_the_notice_and_its_card() {
        with_app_dir("wake-process-record", || {
            let root = crate::infra::paths::canonicalize_plain(&temp_dir("wake-process-record-ws")).unwrap();
            let port = crate::infra::llm::llm_providers::stub_server(crate::testing::spending_reply("it built", 10, 2));
            crate::testing::spending_provider_on(port);
            let state = state(&root);
            let app = tauri::test::mock_app();
            let wake = AppWake::new(app.handle().clone(), Arc::clone(&state), Arc::new(Offers::default()));
            chat_store::save("c1", &root.display().to_string(), &[LlmMessage::user("hi")], &serde_json::json!([]), &[], None, None, None).unwrap();

            let notice = Notice { subject: Subject::Processes, count: 1, processes: vec![ended_info(4)], waits: Vec::new() };
            wake.start("c1", "the build finished", notice).expect("the turn runs");

            let blocks = chat_store::load("c1").unwrap().blocks;
            let blocks = blocks.as_array().unwrap();
            assert_eq!(blocks.len(), 4, "{blocks:?}");
            assert_eq!((blocks[0]["kind"].as_str(), blocks[0]["code"].as_str()), (Some("notice"), Some("ui.chat.turn_auto")));
            assert_eq!((blocks[1]["kind"].as_str(), blocks[1]["code"].as_str()), (Some("notice"), Some("ui.chat.wokenProcess")));
            assert!(blocks[1]["text"].as_str().unwrap().contains("#4"), "{blocks:?}");
            // What the window draws from: the number has to be a param, or
            // the line shows `{process}` where the number belongs.
            assert_eq!(blocks[1]["params"]["process"], 4, "{blocks:?}");
            assert_eq!(blocks[2]["kind"], "processEnded");
            assert_eq!(blocks[2]["process"]["id"], 4, "the card carries the process the tab lists");
            assert_eq!(blocks[2]["process"]["command"], "npm run dev");
            assert_eq!(blocks[3]["text"], "it built");
        });
    }

    /// A move told without a window leaves the line saying the chat moved
    /// with its own code in the record the window reads later.
    #[test]
    fn the_record_of_a_moves_wake_says_the_chat_moved() {
        with_app_dir("wake-move-record", || {
            let root = crate::infra::paths::canonicalize_plain(&temp_dir("wake-move-record-ws")).unwrap();
            let port = crate::infra::llm::llm_providers::stub_server(crate::testing::spending_reply("going on", 10, 2));
            crate::testing::spending_provider_on(port);
            let state = state(&root);
            let app = tauri::test::mock_app();
            let wake = AppWake::new(app.handle().clone(), Arc::clone(&state), Arc::new(Offers::default()));
            chat_store::save("c1", &root.display().to_string(), &[LlmMessage::user("hi")], &serde_json::json!([]), &[], None, None, None).unwrap();
            chat_store::relocate("c1", &root.display().to_string(), "main").unwrap();

            let moved = crate::domain::agents::wake::Moved { chat: "c1".into(), worktree: root.display().to_string(), base: "main".into() };
            let notice = Notice { subject: Subject::Moved, count: 1, processes: Vec::new(), waits: Vec::new() };
            wake.start("c1", &moved.note(), notice).expect("the turn runs");

            let record = chat_store::load("c1").unwrap();
            assert_eq!(record.worktree_base.as_deref(), Some("main"), "the move is the chat's to keep");
            let blocks = record.blocks;
            let blocks = blocks.as_array().unwrap();
            assert_eq!(blocks.len(), 3, "the mode, the notice and the answer: {blocks:?}");
            assert_eq!((blocks[0]["kind"].as_str(), blocks[0]["code"].as_str()), (Some("notice"), Some("ui.chat.turn_auto")));
            assert_eq!((blocks[1]["kind"].as_str(), blocks[1]["code"].as_str()), (Some("notice"), Some("ui.chat.wokenWorktree")));
            assert_eq!(blocks[1]["text"], "The chat moved to a worktree — the agent goes on with its work");
            assert!(blocks[1].get("params").is_none(), "{blocks:?}");
            assert_eq!(blocks[2]["text"], "going on");
        });
    }

    /// A chat with no folder open to run in is refused, and nothing is left running.
    #[test]
    fn a_chat_whose_folder_is_closed_is_refused() {
        with_app_dir("wake-closed", || {
            let root = crate::infra::paths::canonicalize_plain(&temp_dir("wake-closed-ws")).unwrap();
            let state = state(&root);
            let app = tauri::test::mock_app();
            let wake = AppWake::new(app.handle().clone(), Arc::clone(&state), Arc::new(Offers::default()));
            chat_store::save("c1", &root.display().to_string(), &[LlmMessage::user("hi")], &serde_json::json!([]), &[], None, None, None).unwrap();
            state.unregister_if_idle(&root);
            let refused = wake.start("c1", "the helper answered", helpers(1)).expect_err("no folder to run in");
            assert!(matches!(refused, WakeError::Refused(_)), "{refused:?}");
            assert!(!wake.busy("c1"));
        });
    }

    /// A chat whose workspace is its own session folder under `agent-chats`
    /// wakes without that folder being open in the registry.
    #[test]
    fn a_folderless_session_chat_is_admitted_by_wake() {
        with_app_dir("wake-folderless-session", || {
            let session = crate::infra::stores::agent_chat_dir::ensure("c1").unwrap();
            let state = Arc::new(AgentState::default());
            chat_store::save("c1", &session.display().to_string(), &[LlmMessage::user("hi")], &serde_json::json!([]), &[], None, None, None).unwrap();

            let prepared = AppWake::<tauri::test::MockRuntime>::prepare(&state, "c1")
                .expect("a session directory is admitted for a woken turn without being open");
            assert_eq!(prepared.workspace, session);
            drop(prepared);
            assert!(!state.session("c1").is_running(), "dropping the admission leaves nothing running");
        });
    }

    /// The turn's own outcome is not the wake's: a turn that ends any way
    /// has been delivered.
    #[test]
    fn a_turn_that_pauses_or_fails_has_still_been_woken() {
        // No provider is configured, so the turn fails at its setup; the
        // wake is delivered all the same.
        with_app_dir("wake-no-provider", || {
            let root = crate::infra::paths::canonicalize_plain(&temp_dir("wake-no-provider-ws")).unwrap();
            let state = state(&root);
            let app = tauri::test::mock_app();
            let wake = AppWake::new(app.handle().clone(), Arc::clone(&state), Arc::new(Offers::default()));
            chat_store::save("c1", &root.display().to_string(), &[LlmMessage::user("hi")], &serde_json::json!([]), &[], None, None, None).unwrap();
            let _ = wake.start("c1", "the helper answered", helpers(1));
            assert!(!wake.busy("c1"), "a failed turn leaves the chat free");
        });
    }

    /// The parallel-turns limit is other chats' doing: the wake waits for a
    /// slot, it is not dropped.
    #[test]
    fn a_wake_refused_by_the_parallel_limit_waits_for_a_slot() {
        with_app_dir("wake-limit", || {
            let root = crate::infra::paths::canonicalize_plain(&temp_dir("wake-limit-ws")).unwrap();
            crate::infra::stores::settings_store::save(&crate::domain::ui::settings::AppSettings {
                llm: crate::domain::ui::settings::LlmSettings {
                    turn_limits: crate::domain::ui::settings::TurnLimits { parallel: 1, ..Default::default() },
                    ..Default::default()
                },
                ..Default::default()
            })
            .unwrap();
            let state = state(&root);
            let app = tauri::test::mock_app();
            let wake = AppWake::new(app.handle().clone(), Arc::clone(&state), Arc::new(Offers::default()));
            for id in ["c1", "c2"] {
                chat_store::save(id, &root.display().to_string(), &[LlmMessage::user("hi")], &serde_json::json!([]), &[], None, None, None).unwrap();
            }
            let other = state.begin_running("c2", parallel_limit(), &root).expect("the other chat's turn runs");
            assert!(!wake.busy("c1"), "this chat is free");
            let refused = wake.start("c1", "the helper answered", helpers(1)).expect_err("no slot for it");
            assert_eq!(refused, WakeError::Busy, "{refused:?}");
            drop(other);
            // No provider: the turn fails at its setup, and the wake is delivered all the same.
            let _ = wake.start("c1", "the helper answered", helpers(1));
            assert!(!wake.busy("c1"));
        });
    }

    /// A window that has not seen the turn must not write its older copy of
    /// the chat over what the turn left: it is refused until it loads the
    /// chat again.
    #[test]
    fn a_window_that_has_not_seen_the_woken_turn_is_refused_until_it_loads_the_chat() {
        with_app_dir("wake-changed", || {
            let root = crate::infra::paths::canonicalize_plain(&temp_dir("wake-changed-ws")).unwrap();
            let state = state(&root);
            let app = tauri::test::mock_app();
            app.manage(Arc::clone(&state));
            let wake = AppWake::new(app.handle().clone(), Arc::clone(&state), Arc::new(Offers::default()));
            chat_store::save("c1", &root.display().to_string(), &[LlmMessage::user("hi")], &serde_json::json!([]), &[], None, None, None).unwrap();
            // No provider: the turn fails at its setup, and the wake is delivered all the same.
            wake.start("c1", "the helper answered", helpers(1)).unwrap();

            let refused = tauri::async_runtime::block_on(crate::commands::chat::chat::chat_start(
                app.handle().clone(),
                app.state(),
                "c1/turn-2".into(),
                "c1".into(),
                vec![LlmMessage::user("hi")],
                Vec::new(),
                None,
                None,
                false,
            ))
            .expect_err("a start from the older copy");
            match refused {
                crate::commands::chat::chat::ChatTurnError::Message(e) => assert_eq!(e.code, "turn.changed"),
                other => panic!("{other:?}"),
            }
            assert!(!wake.busy("c1"), "nothing was started");

            let refused = tauri::async_runtime::block_on(crate::commands::chat::chat::chat_resume(
                app.handle().clone(),
                app.state(),
                "c1/turn-1".into(),
                "c1".into(),
                paused().checkpoint,
                Vec::new(),
                None,
            ))
            .expect_err("a resume from the older copy");
            match refused {
                crate::commands::chat::chat::ChatTurnError::Message(e) => assert_eq!(e.code, "turn.changed"),
                other => panic!("{other:?}"),
            }
            assert!(!wake.busy("c1"), "nothing was resumed");

            let saved = tauri::async_runtime::block_on(crate::commands::chat::chat_history::chat_save(
                app.state(),
                "c1".into(),
                vec![LlmMessage::user("hi")],
                serde_json::json!([]),
                Vec::new(),
                None,
                None,
                None,
                None,
                false,
            ))
            .err()
            .expect("a save from the older copy");
            assert_eq!(saved.code, "turn.changed");
            assert_eq!(chat_store::load("c1").unwrap().messages, vec![LlmMessage::user("hi")], "the record is as the window left it");

            // A window loading the chat while the turn runs has not seen it either.
            let running = state.begin_running("c1", 2, &root).expect("the turn runs");
            tauri::async_runtime::block_on(crate::commands::chat::chat_history::chat_load("c1".into(), app.state())).unwrap();
            assert!(state.session("c1").is_changed(), "the turn's own work is not in the record yet");
            drop(running);

            tauri::async_runtime::block_on(crate::commands::chat::chat_history::chat_load("c1".into(), app.state())).unwrap();
            assert!(!state.session("c1").is_changed(), "the window now holds what the record says");
        });
    }

    /// A move's offer says `moved` on the wire: a window that does not know
    /// the word draws it as a helper's notice.
    #[test]
    fn a_moves_offer_says_moved_on_the_wire() {
        let app = tauri::test::mock_app();
        let state = Arc::new(AgentState::default());
        let wake = AppWake::new(app.handle().clone(), Arc::clone(&state), Arc::new(Offers::default()));
        let heard = Arc::new(Mutex::new(Vec::new()));
        let ears = Arc::clone(&heard);
        app.handle().listen(CHAT_TURN_EVENT, move |event| ears.lock().unwrap().push(event.payload().to_string()));

        let notice = Notice { subject: Subject::Moved, count: 1, processes: Vec::new(), waits: Vec::new() };
        let turn_id = wake.offer("c1", "the move's note", notice).expect("the turn is offered");
        let heard = heard.lock().unwrap();
        let wire: serde_json::Value = serde_json::from_str(&heard[0]).unwrap();
        assert_eq!(wire["payload"]["subject"], "moved");
        assert_eq!(wire["payload"]["count"], 1);
        assert_eq!(wire["payload"]["processes"], serde_json::json!([]));
        drop(heard);
        assert!(wake.withdraw(&turn_id), "the offer is taken back");
    }

    /// The text a record holds for the notice is the catalog's own English:
    /// a window draws the code in its language, and the record's must not say
    /// something else.
    #[test]
    fn the_notice_a_record_holds_is_the_catalogs_own_english() {
        let catalog: std::collections::BTreeMap<String, String> = serde_json::from_str(include_str!("../../../../src/locales/en.json")).unwrap();
        assert_eq!(catalog["ui.chat.woken_one"], woken_text(&helpers(1)));
        assert_eq!(catalog["ui.chat.woken_other"].replace("{count}", "3"), woken_text(&helpers(3)));
        assert_eq!(catalog["ui.chat.wokenProcess_one"].replace("{process}", "4"), woken_text(&Notice { processes: vec![ended_info(4)], ..processes(1) }));
        assert_eq!(catalog["ui.chat.wokenProcess_other"].replace("{count}", "3"), woken_text(&processes(3)));
        assert_eq!(catalog["ui.chat.wokenMixed"], woken_text(&Notice { subject: Subject::Both, count: 2, processes: Vec::new(), waits: Vec::new() }));
        assert_eq!(catalog["ui.chat.wokenWorktree"], woken_text(&Notice { subject: Subject::Moved, count: 1, processes: Vec::new(), waits: Vec::new() }));
        let one_wait = crate::domain::pages::kafka::WaitEnded {
            chat: "c1".into(),
            id: "w-1".into(),
            topic: "orders".into(),
            key: None,
            seconds: 30,
            starting: vec![(0, 10)],
            outcome: crate::domain::pages::kafka::WaitOutcome::TimedOut,
        };
        let waits = |count: u32| Notice { subject: Subject::Waits, count, processes: Vec::new(), waits: vec![one_wait.clone()] };
        assert_eq!(catalog["ui.chat.wokenWait_one"], woken_text(&waits(1)));
        assert_eq!(catalog["ui.chat.wokenWait_other"].replace("{count}", "3"), woken_text(&waits(3)));
    }

    /// A window that hears the offer takes the turn over: it runs it as it
    /// runs its own, and the backend saves nothing of it.
    #[test]
    fn a_window_takes_the_offered_turn_and_ends_it_as_it_ends_its_own() {
        with_app_dir("wake-adopt", || {
            let root = crate::infra::paths::canonicalize_plain(&temp_dir("wake-adopt-ws")).unwrap();
            let (arrived_tx, arrived) = std::sync::mpsc::channel::<()>();
            let gate = Arc::new((Mutex::new(false), Condvar::new()));
            let port = crate::infra::llm::llm_providers::gated_server(crate::testing::spending_reply("hello", 10, 2), Arc::clone(&gate), arrived_tx);
            crate::testing::spending_provider_on(port);
            let state = state(&root);
            let app = tauri::test::mock_app();
            app.manage(Arc::clone(&state));
            let offers = Arc::new(Offers::default());
            app.manage(Arc::clone(&offers));
            let wake = AppWake::new(app.handle().clone(), Arc::clone(&state), Arc::clone(&offers));
            chat_store::save("c1", &root.display().to_string(), &[LlmMessage::user("hi")], &serde_json::json!([]), &[], None, None, None).unwrap();

            // What the window hears.
            let heard = Arc::new(Mutex::new(Vec::new()));
            let ears = Arc::clone(&heard);
            app.handle().listen(CHAT_TURN_EVENT, move |event| ears.lock().unwrap().push(event.payload().to_string()));

            let turn_id = wake.offer("c1", "the helper answered", helpers(2)).expect("the turn is offered");
            assert!(!wake.taken(&turn_id));
            let heard = heard.lock().unwrap();
            let wire: serde_json::Value = serde_json::from_str(&heard[0]).unwrap();
            assert_eq!(wire["turnId"], turn_id.as_str());
            assert_eq!(wire["type"], "turnStarted");
            assert_eq!(wire["payload"]["chatId"], "c1");
            assert_eq!(wire["payload"]["subject"], "helpers");
            assert_eq!(wire["payload"]["processes"], serde_json::json!([]), "a helper has no card to draw");
            assert_eq!(wire["payload"]["count"], 2);
            drop(heard);

            let (done_tx, done) = std::sync::mpsc::channel();
            let handle = app.handle().clone();
            let id = turn_id.clone();
            let turn = std::thread::spawn(move || {
                let (state, offers) = (handle.state(), handle.state());
                done_tx.send(tauri::async_runtime::block_on(chat_adopt_turn(handle.clone(), state, offers, id))).unwrap()
            });
            arrived.recv_timeout(Duration::from_secs(10)).expect("the turn never asked the provider");
            assert!(wake.taken(&turn_id), "the window runs it now");
            assert!(state.session("c1").is_running());
            assert!(!wake.withdraw(&turn_id), "the executor cannot take it back once a window runs it");

            // Nobody else gets it.
            let again = tauri::async_runtime::block_on(chat_adopt_turn(app.handle().clone(), app.state(), app.state(), turn_id.clone()));
            match again {
                Err(ChatTurnError::Message(e)) => assert_eq!(e.code, "raw", "already taken"),
                other => panic!("{other:?}"),
            }

            *gate.0.lock().unwrap() = true;
            gate.1.notify_all();
            let outcome = done.recv_timeout(Duration::from_secs(10)).expect("the turn never ended").expect("the turn ends");
            let ChatStreamOutcome::Done(done) = outcome else { panic!("the turn ends: {outcome:?}") };
            let said: Vec<&str> = done.history.iter().filter_map(|m| m.content.as_deref()).collect();
            assert_eq!(said, ["hi", "the helper answered", "hello"], "{said:?}");
            turn.join().expect("the turn's thread");

            // The window saves it: the backend left the record as it was, and
            // the turn's journal for the window's save to fold.
            assert_eq!(chat_store::load("c1").unwrap().messages, vec![LlmMessage::user("hi")]);
            assert!(!chat_store::journal_entries("c1").unwrap().is_empty(), "the window's save folds it by the turn's id");
            assert!(!state.session("c1").is_changed(), "a window drew it");
            assert!(!wake.taken(&turn_id) && !wake.withdraw(&turn_id), "the offer is over");
        });
    }

    /// An offer the executor took back is gone. A window asking late is told
    /// the chat is busy when its own turn runs, and nothing is started for it.
    #[test]
    fn a_late_adoption_is_refused() {
        with_app_dir("wake-late", || {
            let root = crate::infra::paths::canonicalize_plain(&temp_dir("wake-late-ws")).unwrap();
            let state = state(&root);
            let app = tauri::test::mock_app();
            app.manage(Arc::clone(&state));
            let offers = Arc::new(Offers::default());
            app.manage(Arc::clone(&offers));
            let wake = AppWake::new(app.handle().clone(), Arc::clone(&state), Arc::clone(&offers));
            chat_store::save("c1", &root.display().to_string(), &[LlmMessage::user("hi")], &serde_json::json!([]), &[], None, None, None).unwrap();
            let turn_id = wake.offer("c1", "the helper answered", helpers(1)).unwrap();
            assert!(wake.withdraw(&turn_id), "the executor takes it back");

            let refused = tauri::async_runtime::block_on(chat_adopt_turn(app.handle().clone(), app.state(), app.state(), turn_id.clone()))
                .expect_err("no turn on offer");
            match refused {
                ChatTurnError::Message(e) => assert_eq!(e.code, "raw"),
                other => panic!("{other:?}"),
            }

            // With the chat's own turn running — as the executor's, without a
            // window — it is the busy refusal the window knows.
            let running = state.begin_running("c1", 2, &root).expect("the turn runs");
            let refused = tauri::async_runtime::block_on(chat_adopt_turn(app.handle().clone(), app.state(), app.state(), turn_id.clone()))
                .expect_err("the turn is running");
            match refused {
                ChatTurnError::Message(e) => assert_eq!(e.code, "turn.busy"),
                other => panic!("{other:?}"),
            }
            drop(running);
            assert!(!wake.busy("c1"), "nothing else was started");
        });
    }

    /// An adoption that cannot start the turn leaves the offer as it was: the
    /// executor takes it back and runs the turn itself.
    #[test]
    fn an_adoption_that_is_refused_leaves_the_offer_to_the_executor() {
        with_app_dir("wake-adopt-refused", || {
            let root = crate::infra::paths::canonicalize_plain(&temp_dir("wake-adopt-refused-ws")).unwrap();
            let state = state(&root);
            let app = tauri::test::mock_app();
            app.manage(Arc::clone(&state));
            let offers = Arc::new(Offers::default());
            app.manage(Arc::clone(&offers));
            let wake = AppWake::new(app.handle().clone(), Arc::clone(&state), Arc::clone(&offers));
            chat_store::save("c1", &root.display().to_string(), &[LlmMessage::user("hi")], &serde_json::json!([]), &[], None, None, None).unwrap();
            state.unregister_if_idle(&root);

            let turn_id = wake.offer("c1", "the helper answered", helpers(1)).unwrap();
            let refused = tauri::async_runtime::block_on(chat_adopt_turn(app.handle().clone(), app.state(), app.state(), turn_id.clone()))
                .expect_err("no folder to run in");
            match refused {
                ChatTurnError::Message(e) => assert_eq!(e.code, "raw"),
                other => panic!("{other:?}"),
            }
            assert!(!wake.taken(&turn_id), "nobody has taken it");
            assert!(wake.withdraw(&turn_id), "the executor can still take it back");
            assert!(!wake.busy("c1"));
        });
    }

    /// An offer the executor has not taken back, for a chat that went busy
    /// meanwhile, is refused as busy — and stays the executor's to take back.
    #[test]
    fn an_offer_for_a_chat_that_went_busy_is_refused_as_busy_and_stays_on_offer() {
        with_app_dir("wake-adopt-busy", || {
            let root = crate::infra::paths::canonicalize_plain(&temp_dir("wake-adopt-busy-ws")).unwrap();
            let state = state(&root);
            let app = tauri::test::mock_app();
            app.manage(Arc::clone(&state));
            let offers = Arc::new(Offers::default());
            app.manage(Arc::clone(&offers));
            let wake = AppWake::new(app.handle().clone(), Arc::clone(&state), Arc::clone(&offers));
            chat_store::save("c1", &root.display().to_string(), &[LlmMessage::user("hi")], &serde_json::json!([]), &[], None, None, None).unwrap();

            let turn_id = wake.offer("c1", "the helper answered", helpers(1)).unwrap();
            let running = state.begin_running("c1", 2, &root).expect("the user's turn runs");
            let refused = tauri::async_runtime::block_on(chat_adopt_turn(app.handle().clone(), app.state(), app.state(), turn_id.clone()))
                .expect_err("the chat is busy");
            match refused {
                ChatTurnError::Message(e) => assert_eq!(e.code, "turn.busy"),
                other => panic!("{other:?}"),
            }
            assert!(!wake.taken(&turn_id), "nobody has taken it");
            drop(running);
            assert!(wake.withdraw(&turn_id), "the executor can still take it back");
        });
    }

    /// A window that has not seen what the chat went on with without it may
    /// not take the next turn over its older copy.
    #[test]
    fn a_window_that_has_not_seen_the_woken_turn_cannot_take_the_next_one_over() {
        with_app_dir("wake-adopt-stale", || {
            let root = crate::infra::paths::canonicalize_plain(&temp_dir("wake-adopt-stale-ws")).unwrap();
            let state = state(&root);
            let app = tauri::test::mock_app();
            app.manage(Arc::clone(&state));
            let offers = Arc::new(Offers::default());
            app.manage(Arc::clone(&offers));
            let wake = AppWake::new(app.handle().clone(), Arc::clone(&state), Arc::clone(&offers));
            chat_store::save("c1", &root.display().to_string(), &[LlmMessage::user("hi")], &serde_json::json!([]), &[], None, None, None).unwrap();
            // A turn went on without a window. No provider, so it fails at
            // its setup — and the chat is marked all the same.
            wake.start("c1", "the helper answered", helpers(1)).unwrap();
            assert!(state.session("c1").is_changed());

            let turn_id = wake.offer("c1", "the helper answered again", helpers(1)).unwrap();
            let refused = tauri::async_runtime::block_on(chat_adopt_turn(app.handle().clone(), app.state(), app.state(), turn_id.clone()))
                .expect_err("the window holds an older copy");
            match refused {
                ChatTurnError::Message(e) => assert_eq!(e.code, "turn.changed"),
                other => panic!("{other:?}"),
            }
            assert!(!wake.taken(&turn_id) && !wake.busy("c1"), "nothing was started");
            assert!(wake.withdraw(&turn_id), "the executor can still take it back");

            // A window that loads the chat holds what the record says, and may.
            tauri::async_runtime::block_on(crate::commands::chat::chat_history::chat_load("c1".into(), app.state())).unwrap();
            let turn_id = wake.offer("c1", "the helper answered once more", helpers(1)).unwrap();
            // No provider again: the turn fails at its setup, but it was admitted.
            let refused = tauri::async_runtime::block_on(chat_adopt_turn(app.handle().clone(), app.state(), app.state(), turn_id.clone()))
                .expect_err("no provider");
            match refused {
                ChatTurnError::Message(e) => assert_ne!(e.code, "turn.changed", "the window holds what the record says"),
                other => panic!("{other:?}"),
            }
            assert!(!state.session("c1").is_changed(), "and what it drew is what the record will take");
        });
    }

    /// End to end against a real model, through the app's own turn, helper
    /// and wake: asked for something it need not act on at once, the agent
    /// leaves it to a background helper and ends its turn; the helper
    /// answers; the app wakes the agent, which goes on with the answer.
    /// Nobody takes the offer — as when no window is open.
    ///
    /// The provider comes from the environment, as the agent bench's does:
    /// `AGENT_BENCH_API_KEY` and `AGENT_BENCH_MODEL` are required,
    /// `AGENT_BENCH_BASE_URL` is an OpenAI-compatible endpoint (DeepSeek by
    /// default). The key stays in this process's memory — the app's own
    /// settings and credential store never see it, as in `agent_bench`.
    ///
    /// ```text
    /// AGENT_BENCH_BASE_URL=https://api.deepseek.com \
    /// AGENT_BENCH_MODEL=deepseek-flash AGENT_BENCH_API_KEY=… \
    /// cargo test background_explore_live -- --ignored --nocapture
    /// ```
    #[test]
    #[ignore]
    fn background_explore_live_the_agent_ends_its_turn_and_goes_on_with_the_answer() {
        use crate::domain::agents::agents::{AgentState, Agents};
        with_app_dir("wake-live", || {
            let root = crate::infra::paths::canonicalize_plain(&temp_dir("wake-live-ws")).unwrap();
            std::fs::create_dir_all(root.join("src")).unwrap();
            std::fs::write(
                root.join("src/ports.rs"),
                "//! The ports the server listens on.\n\n/// The port nothing else says otherwise.\npub fn default_port() -> u16 {\n    7421\n}\n",
            )
            .unwrap();
            std::fs::write(root.join("README.md"), "# Ports\n\nWhere the server picks its port is in `src/`.\n").unwrap();

            // The real provider, through the forwarding server beside the
            // providers: it adds the key, so nothing of the key reaches the
            // app's settings or credential store.
            let key = std::env::var("AGENT_BENCH_API_KEY").expect("AGENT_BENCH_API_KEY is not set — see the top of agent_bench.rs");
            let model = std::env::var("AGENT_BENCH_MODEL").expect("AGENT_BENCH_MODEL is not set");
            let base_url = std::env::var("AGENT_BENCH_BASE_URL").unwrap_or_else(|_| "https://api.deepseek.com".to_string());
            let token = format!("sk-{:016x}", rand::random::<u64>());
            let port = crate::infra::llm::llm_providers::forwarding_server(&base_url, &key, &token);
            let mut settings = crate::infra::stores::settings_store::load().expect("settings");
            settings.llm.providers = vec![crate::domain::ui::settings::ProviderConfig {
                id: "local".into(),
                base_url: format!("http://127.0.0.1:{port}/v1"),
                model: Some(model),
                ..Default::default()
            }];
            crate::infra::stores::settings_store::save(&settings).expect("saves");
            crate::infra::llm::llm_credentials_store::save_api_key("local", &token).expect("key");

            let state = state(&root);
            let app = tauri::test::mock_app();
            app.manage(Arc::clone(&state));
            let agents = Arc::new(Agents::new(Arc::new(|_| {})));
            app.manage(Arc::clone(&agents));
            let offers = Arc::new(Offers::default());
            app.manage(Arc::clone(&offers));
            let port: Arc<dyn crate::domain::agents::wake::WakePort> = Arc::new(AppWake::new(app.handle().clone(), Arc::clone(&state), Arc::clone(&offers)));
            let wake = Arc::new(crate::services::agents::wake::Wake::new(port).expect("the wake thread starts"));
            app.manage(Arc::clone(&wake));
            let helpers = Arc::new(crate::services::chat::llm_chat::background_helpers::BackgroundHelpers::new(Some(Arc::clone(&wake))));
            app.manage(Arc::clone(&helpers));
            state.attach_helpers(Arc::clone(&helpers));
            chat_store::save("c1", &root.display().to_string(), &[], &serde_json::json!([]), &[], None, None, None).unwrap();

            // What the agent's own turn does: its rounds, and the calls it
            // makes — each with whether it leaves a helper running.
            let seen = Arc::new(Mutex::new((0usize, Vec::<(String, bool)>::new())));
            let ears = Arc::clone(&seen);
            app.handle().listen(CHAT_TURN_EVENT, move |event| {
                let wire: serde_json::Value = serde_json::from_str(event.payload()).expect("json");
                if wire["turnId"] != "c1/turn-1" {
                    return;
                }
                let mut seen = ears.lock().unwrap();
                match wire["type"].as_str() {
                    Some("roundStarted") => seen.0 += 1,
                    Some("toolCall") => {
                        let arguments: serde_json::Value = serde_json::from_str(wire["payload"]["arguments"].as_str().unwrap_or("{}")).unwrap_or_default();
                        let name = wire["payload"]["name"].as_str().unwrap_or_default().to_string();
                        seen.1.push((name, arguments["background"].as_bool().unwrap_or(false)));
                    }
                    _ => {}
                }
            });

            let ask = "Which file defines the function default_port, and what number does it return? \
                       I will not act on it right now and I am not in a hurry: leave that to a background helper, \
                       tell me in one line what you launched, and end your turn there.";
            let outcome = tauri::async_runtime::block_on(crate::commands::chat::chat::chat_start(
                app.handle().clone(),
                app.state(),
                "c1/turn-1".into(),
                "c1".into(),
                vec![LlmMessage::user(ask)],
                Vec::new(),
                None,
                None,
                false,
            ))
            .expect("the agent's turn runs");
            let ChatStreamOutcome::Done(done) = outcome else { panic!("the agent's turn ends: {outcome:?}") };
            println!("--- what the agent said before it ended its turn:\n{}", done.result.text);
            let (rounds, calls) = seen.lock().unwrap().clone();
            println!("--- its rounds: {rounds}, its calls: {calls:?}");
            assert_eq!(
                calls,
                [("explore".to_string(), true)],
                "the agent's turn was the one call that leaves the helper running — it did not wait for it, check on it or do the reading itself"
            );

            // The window saves its turn, as it does; then it is gone.
            tauri::async_runtime::block_on(crate::commands::chat::chat_history::chat_save(
                app.state(),
                "c1".into(),
                done.history.clone(),
                serde_json::json!([]),
                done.todos.clone(),
                None,
                None,
                None,
                Some("c1/turn-1".into()),
                false,
            ))
            .expect("the window's save");

            // The helper's run.
            let deadline = std::time::Instant::now() + Duration::from_secs(600);
            let run = loop {
                let runs = agents.list_for("c1");
                if let Some(run) = runs.into_iter().find(|run| run.state != AgentState::Running) {
                    break run;
                }
                assert!(std::time::Instant::now() < deadline, "the helper never finished");
                std::thread::sleep(Duration::from_secs(2));
            };
            assert_eq!(run.state, AgentState::Done, "{run:?}");
            println!("--- the helper's answer:\n{}", run.answer.as_deref().unwrap_or_default());

            // The app wakes the agent; nobody takes the offer, so the turn
            // runs without a window and saves itself: the note it starts
            // with, and its answer after it.
            let said_before = done.history.len();
            let record = loop {
                let record = chat_store::load("c1").unwrap();
                let note = record.messages.get(said_before).and_then(|m| m.content.as_deref()).unwrap_or_default();
                if record.messages.len() >= said_before + 2 && note.contains("background helper") {
                    break record;
                }
                assert!(std::time::Instant::now() < deadline, "the woken turn never saved its answer: {:?}", record.messages);
                std::thread::sleep(Duration::from_secs(2));
            };
            let said: Vec<&str> = record.messages.iter().filter_map(|m| m.content.as_deref()).collect();
            println!("--- what the woken agent said:\n{}", said.last().copied().unwrap_or_default());
            let last = said.last().copied().unwrap_or_default();
            assert!(last.contains("ports.rs") && last.contains("7421"), "the woken agent went on with the helper's answer: {last}");
            // The question was asked once: the woken agent did not start the helper again.
            let page = crate::infra::stores::tool_call_log::query(&crate::domain::chat::tool_call_log::ToolCallLogFilter {
                tool: Some("explore".into()),
                limit: Some(100),
                ..Default::default()
            })
            .expect("the call log");
            let mine = page.rows.iter().filter(|row| row.entry.chat_id == "c1").count();
            assert_eq!(mine, 1, "one explore, for one question");
        });
    }

    /// A background process the agent started: it ends its turn instead of
    /// waiting, and when the process is done the app starts a new turn with
    /// what it left. Nobody takes the offer — as when no window is open.
    ///
    /// The provider comes from the environment, as `background_explore_live`'s
    /// does.
    ///
    /// ```text
    /// AGENT_BENCH_BASE_URL=https://api.deepseek.com \
    /// AGENT_BENCH_MODEL=deepseek-flash AGENT_BENCH_API_KEY=… \
    /// cargo test background_process_live -- --ignored --nocapture
    /// ```
    #[test]
    #[ignore]
    fn background_process_live_the_agent_ends_its_turn_and_goes_on_when_it_is_done() {
        with_app_dir("process-live", || {
            let root = crate::infra::paths::canonicalize_plain(&temp_dir("process-live-ws")).unwrap();
            std::fs::write(root.join("README.md"), "# Build\n\nThe build prints one line.\n").unwrap();

            let key = std::env::var("AGENT_BENCH_API_KEY").expect("AGENT_BENCH_API_KEY is not set — see the top of agent_bench.rs");
            let model = std::env::var("AGENT_BENCH_MODEL").expect("AGENT_BENCH_MODEL is not set");
            let base_url = std::env::var("AGENT_BENCH_BASE_URL").unwrap_or_else(|_| "https://api.deepseek.com".to_string());
            let token = format!("sk-{:016x}", rand::random::<u64>());
            let port = crate::infra::llm::llm_providers::forwarding_server(&base_url, &key, &token);
            let mut settings = crate::infra::stores::settings_store::load().expect("settings");
            settings.llm.providers = vec![crate::domain::ui::settings::ProviderConfig {
                id: "local".into(),
                base_url: format!("http://127.0.0.1:{port}/v1"),
                model: Some(model),
                ..Default::default()
            }];
            crate::infra::stores::settings_store::save(&settings).expect("saves");
            crate::infra::llm::llm_credentials_store::save_api_key("local", &token).expect("key");

            let state = state(&root);
            let app = tauri::test::mock_app();
            app.manage(Arc::clone(&state));
            app.manage(Arc::new(crate::domain::agents::agents::Agents::default()));
            let offers = Arc::new(Offers::default());
            app.manage(Arc::clone(&offers));
            let port: Arc<dyn crate::domain::agents::wake::WakePort> = Arc::new(AppWake::new(app.handle().clone(), Arc::clone(&state), Arc::clone(&offers)));
            let wake = Arc::new(crate::services::agents::wake::Wake::new(port).expect("the wake thread starts"));
            app.manage(Arc::clone(&wake));
            // The processes, whose ends wake the chat that started them — the
            // app's own sink, wired as `lib.rs` wires it.
            app.manage(Arc::new(crate::infra::process::background::Processes::new(crate::commands::window::processes::process_event_sink(
                app.handle(),
                Arc::clone(&wake),
            ))));
            chat_store::save("c1", &root.display().to_string(), &[], &serde_json::json!([]), &[], None, None, None).unwrap();

            let seen = Arc::new(Mutex::new((0usize, Vec::<(String, bool)>::new())));
            let ears = Arc::clone(&seen);
            app.handle().listen(CHAT_TURN_EVENT, move |event| {
                let wire: serde_json::Value = serde_json::from_str(event.payload()).expect("json");
                if wire["turnId"] != "c1/turn-1" {
                    return;
                }
                let mut seen = ears.lock().unwrap();
                match wire["type"].as_str() {
                    Some("roundStarted") => seen.0 += 1,
                    Some("toolCall") => {
                        let arguments: serde_json::Value = serde_json::from_str(wire["payload"]["arguments"].as_str().unwrap_or("{}")).unwrap_or_default();
                        let name = wire["payload"]["name"].as_str().unwrap_or_default().to_string();
                        seen.1.push((name, arguments["background"].as_bool().unwrap_or(false)));
                    }
                    _ => {}
                }
            });

            let ask = "Run `sleep 15; echo the-whale` in the background with runCommand, so that it does \
                       not hold me up. Tell me in one line what you started, and end your turn there — I am \
                       not in a hurry and I do not need its output in this turn.";
            let outcome = tauri::async_runtime::block_on(crate::commands::chat::chat::chat_start(
                app.handle().clone(),
                app.state(),
                "c1/turn-1".into(),
                "c1".into(),
                vec![LlmMessage::user(ask)],
                Vec::new(),
                None,
                None,
                false,
            ))
            .expect("the agent's turn runs");
            let ChatStreamOutcome::Done(done) = outcome else { panic!("the agent's turn ends: {outcome:?}") };
            println!("--- what the agent said before it ended its turn:\n{}", done.result.text);
            let (rounds, calls) = seen.lock().unwrap().clone();
            println!("--- its rounds: {rounds}, its calls: {calls:?}");
            assert_eq!(
                calls,
                [("runCommand".to_string(), true)],
                "the agent's turn was the one background call — it did not wait for the process, poll it or run it in the foreground"
            );

            tauri::async_runtime::block_on(crate::commands::chat::chat_history::chat_save(
                app.state(),
                "c1".into(),
                done.history.clone(),
                serde_json::json!([]),
                done.todos.clone(),
                None,
                None,
                None,
                Some("c1/turn-1".into()),
                false,
            ))
            .expect("the window's save");

            // The app wakes the agent when the process ends; nobody takes the
            // offer, so the turn runs without a window and saves itself: the
            // note it starts with, and its answer after it.
            // The note is the app's own, in English: the reply's language is
            // the model's business, not the wake's.
            const OPENS: &str = "A background process you started has finished.";
            let deadline = std::time::Instant::now() + Duration::from_secs(600);
            let (record, at) = loop {
                let record = chat_store::load("c1").unwrap();
                let said: Vec<&str> = record.messages.iter().filter_map(|m| m.content.as_deref()).collect();
                if let Some(at) = said.iter().position(|said| said.starts_with(OPENS)) {
                    if said.len() > at + 1 {
                        break (record, at);
                    }
                }
                assert!(std::time::Instant::now() < deadline, "the woken turn never saved its answer: {:?}", record.messages);
                std::thread::sleep(Duration::from_secs(2));
            };
            let said: Vec<&str> = record.messages.iter().filter_map(|m| m.content.as_deref()).collect();
            let note = said[at];
            println!("--- the note the woken turn started with:\n{note}");
            assert!(note.contains("Process #1") && note.contains("It exited with code 0."), "the note names the process and how it ended: {note}");
            assert!(note.contains("the-whale"), "and the last of what it wrote: {note}");
            assert!(note.contains("command-output"), "and where the output is kept: {note}");
            println!("--- what the woken agent said:\n{}", said[at + 1]);

            // One process, started once: the woken turn did not start it again.
            let page = crate::infra::stores::tool_call_log::query(&crate::domain::chat::tool_call_log::ToolCallLogFilter {
                tool: Some("runCommand".into()),
                limit: Some(100),
                ..Default::default()
            })
            .expect("the call log");
            let mine = page.rows.iter().filter(|row| row.entry.chat_id == "c1").count();
            assert_eq!(mine, 1, "one command, started once");
        });
    }

    /// A chat on a branch that is not `main`, asked to move to a worktree from
    /// `main` and go on there: the agent offers the move with
    /// `base: "main"` and ends its turn — nothing is moved or edited yet.
    ///
    /// The provider comes from the environment as `background_explore_live`'s:
    /// `AGENT_BENCH_API_KEY` and `AGENT_BENCH_MODEL` are required.
    ///
    /// ```text
    /// AGENT_BENCH_BASE_URL=https://api.deepseek.com \
    /// AGENT_BENCH_MODEL=deepseek-flash AGENT_BENCH_API_KEY=… \
    /// cargo test worktree_offer_live -- --ignored --nocapture
    /// ```
    #[test]
    #[ignore]
    fn worktree_offer_live_the_agent_offers_the_move_from_main_and_ends_its_turn() {
        with_app_dir("worktree-offer-live", || {
            let root = crate::infra::paths::canonicalize_plain(&temp_dir("worktree-offer-live-ws")).unwrap();
            // A repository on `work`, with `main` left behind at the first commit.
            let mut opts = git2::RepositoryInitOptions::new();
            opts.initial_head("work");
            let repo = git2::Repository::init_opts(&root, &opts).expect("a repository");
            {
                let mut config = repo.config().unwrap();
                config.set_str("user.name", "Test").unwrap();
                config.set_str("user.email", "test@example.com").unwrap();
            }
            let app_py = "def total(rows):\n    return sum(rows)\n";
            std::fs::write(root.join("app.py"), app_py).unwrap();
            crate::infra::git::git_changes::stage(&root, &["app.py".into()]).unwrap();
            crate::infra::git::git_changes::commit(&root, "total").unwrap();
            let repo = git2::Repository::open(&root).unwrap();
            let tip = repo.head().unwrap().peel_to_commit().unwrap();
            repo.branch("main", &tip, false).unwrap();
            std::fs::write(root.join("notes.md"), "# Notes\n\nWork in progress on this branch.\n").unwrap();
            crate::infra::git::git_changes::stage(&root, &["notes.md".into()]).unwrap();
            crate::infra::git::git_changes::commit(&root, "notes").unwrap();
            assert_eq!(crate::infra::git::git_head::current_branch(&root).as_deref(), Some("work"));

            let key = std::env::var("AGENT_BENCH_API_KEY").expect("AGENT_BENCH_API_KEY is not set — see the top of agent_bench.rs");
            let model = std::env::var("AGENT_BENCH_MODEL").expect("AGENT_BENCH_MODEL is not set");
            let base_url = std::env::var("AGENT_BENCH_BASE_URL").unwrap_or_else(|_| "https://api.deepseek.com".to_string());
            let token = format!("sk-{:016x}", rand::random::<u64>());
            let port = crate::infra::llm::llm_providers::forwarding_server(&base_url, &key, &token);
            let mut settings = crate::infra::stores::settings_store::load().expect("settings");
            settings.llm.providers = vec![crate::domain::ui::settings::ProviderConfig {
                id: "local".into(),
                base_url: format!("http://127.0.0.1:{port}/v1"),
                model: Some(model),
                ..Default::default()
            }];
            crate::infra::stores::settings_store::save(&settings).expect("saves");
            crate::infra::llm::llm_credentials_store::save_api_key("local", &token).expect("key");

            let state = state(&root);
            let app = tauri::test::mock_app();
            app.manage(Arc::clone(&state));
            app.manage(Arc::new(Offers::default()));
            chat_store::save("c1", &root.display().to_string(), &[], &serde_json::json!([]), &[], None, None, None).unwrap();

            let seen = Arc::new(Mutex::new(Vec::<(String, serde_json::Value)>::new()));
            let ears = Arc::clone(&seen);
            app.handle().listen(CHAT_TURN_EVENT, move |event| {
                let wire: serde_json::Value = serde_json::from_str(event.payload()).expect("json");
                if wire["turnId"] != "c1/turn-1" || wire["type"] != "toolCall" {
                    return;
                }
                let name = wire["payload"]["name"].as_str().unwrap_or_default().to_string();
                let arguments = serde_json::from_str(wire["payload"]["arguments"].as_str().unwrap_or("{}")).unwrap_or_default();
                ears.lock().unwrap().push((name, arguments));
            });

            let ask = "I want this work on a clean worktree started from main, not on my current branch: \
                       move this chat to its own worktree from main and go on with the work there — \
                       add a summary(rows) function to app.py that returns the total as a string.";
            let outcome = tauri::async_runtime::block_on(crate::commands::chat::chat::chat_start(
                app.handle().clone(),
                app.state(),
                "c1/turn-1".into(),
                "c1".into(),
                vec![LlmMessage::user(ask)],
                Vec::new(),
                None,
                None,
                false,
            ))
            .expect("the agent's turn runs");
            let ChatStreamOutcome::Done(done) = outcome else { panic!("the agent's turn ends: {outcome:?}") };
            println!("--- what the agent said:\n{}", done.result.text);
            let calls = seen.lock().unwrap().clone();
            println!("--- its calls: {calls:?}");

            let offer = calls
                .iter()
                .find(|(name, arguments)| name == "offer" && arguments["kind"] == "worktree")
                .unwrap_or_else(|| panic!("the agent offered the move: {calls:?}"));
            assert_eq!(offer.1["base"], "main", "the worktree is asked to start from main: {calls:?}");
            let mutating = ["writeFile", "editFile", "delete", "move", "runCommand", "writePlan", "todo"];
            assert!(
                !calls.iter().any(|(name, _)| mutating.contains(&name.as_str())),
                "nothing in this checkout was changed: the move waits for the press: {calls:?}"
            );
            assert_eq!(
                calls.last().map(|(name, _)| name.as_str()),
                Some("offer"),
                "the offer ended the turn — nothing was called after it: {calls:?}"
            );
            assert_eq!(
                std::fs::read_to_string(root.join("app.py")).unwrap(),
                app_py,
                "nothing was edited in this checkout: the move waits for the press"
            );
            assert_eq!(crate::infra::git::git_head::current_branch(&root).as_deref(), Some("work"));
        });
    }
}

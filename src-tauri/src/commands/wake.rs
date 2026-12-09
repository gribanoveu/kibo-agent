//! The app behind `WakePort`: whether a chat is free, and the turn it is
//! woken with.
//!
//! A turn started here has no window. Its events still go out on
//! `chat:turn-event` under an id of its own, its work goes to the journal as
//! it goes, and the record is saved when it ends — so the chat opens with
//! the turn's answer when the user comes back to it.
//!
//! The transcript such a turn leaves is thinner than the one a window draws:
//! the notice of why the agent spoke and the closing answer, without the
//! cards of its tool calls. Those are built by the window from the events
//! (`chat_journal_blocks`), and there is no window here.

use std::sync::Arc;
use std::sync::atomic::Ordering;

use tauri::{AppHandle, Runtime};

use super::agent_state::AgentState;
use super::chat::{parallel_limit, run_off_the_event_loop};
use crate::domain::llm::LlmMessage;
use crate::domain::turn::{ChatStreamOutcome, TurnBusy};
use crate::domain::wake::{WakeError, WakePort};
use crate::infra::chat_store;
use crate::services::chat_recovery;

pub struct AppWake<R: Runtime> {
    app: AppHandle<R>,
    state: Arc<AgentState>,
}

impl<R: Runtime> AppWake<R> {
    pub fn new(app: AppHandle<R>, state: Arc<AgentState>) -> Self {
        Self { app, state }
    }
}

/// The chat cannot run a turn for a reason of its own.
fn refused(e: impl std::fmt::Display) -> WakeError {
    WakeError::Refused(e.to_string())
}

/// The English text of the transcript's notice, for a record no window
/// translates. A window draws `ui.chat.woken` in its own language; this is
/// what stays in the record when there was none.
fn woken_text(count: u32) -> String {
    match count {
        1 => "A background helper has finished — the agent goes on with its work".to_string(),
        n => format!("{n} background helpers have finished — the agent goes on with its work"),
    }
}

impl<R: Runtime> WakePort for AppWake<R> {
    fn busy(&self, chat: &str) -> bool {
        let session = self.state.session(chat);
        session.is_running() || session.is_paused()
    }

    fn unsettled(&self, chat: &str) -> bool {
        chat_store::journal_entries(chat).map(|entries| !entries.is_empty()).unwrap_or(false)
    }

    fn start(&self, chat: &str, note: &str, count: u32) -> Result<(), WakeError> {
        // The whole conversation, the previous turn's journal folded in: this
        // turn takes the chat, so nothing may be left to replay over its record.
        let record = chat_recovery::settle(chat).map_err(refused)?;
        let (workspace, worktree_base) = self.state.chat_workspace(chat).map_err(refused)?;
        let running = match self.state.begin_running(chat, parallel_limit(), &workspace) {
            Ok(running) => running,
            // Busy is this chat's own turn or card — and the parallel limit,
            // which other chats hold: that passes, and the wake waits.
            Err(e) if self.busy(chat) || e.code == TurnBusy::LIMIT => return Err(WakeError::Busy),
            Err(e) => return Err(WakeError::Refused(e.to_string())),
        };
        if let Err(e) = self.state.still_open(&workspace) {
            return Err(WakeError::Refused(e.to_string()));
        }
        let session = self.state.session(chat);
        // No window drew this turn: a window still holding the chat from
        // before must not write its older copy over what this one leaves.
        session.mark_changed();
        session.cancel.store(false, Ordering::SeqCst);
        session.begin_turn(self.state.mode());
        let turn_id = format!("{chat}/wake-{}", crate::infra::tool_call_log::now_ms());
        let mut messages = record.messages;
        messages.push(LlmMessage::user(note));
        let outcome = tauri::async_runtime::block_on(run_off_the_event_loop(
            self.app.clone(),
            Arc::clone(&self.state),
            Arc::clone(&session),
            running,
            turn_id.clone(),
            chat.to_string(),
            workspace,
            worktree_base,
            record.plan,
            move |turn| crate::services::llm_chat::stream(turn, messages, record.todos),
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
        // Why the agent is speaking with no question asked, as the window's
        // own turn says it.
        blocks.push(serde_json::json!({
            "kind": "notice",
            "id": format!("notice:{}", blocks.len()),
            "text": woken_text(count),
            "code": "ui.chat.woken",
            "count": count,
        }));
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
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::turn::{PausedTurn, PendingApproval};
    use crate::testing::{temp_dir, with_app_dir};
    use std::sync::{Condvar, Mutex};
    use std::time::Duration;
    use tauri::Manager;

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

    /// A chat with a turn, or a card waiting, is busy; neither leaves it free.
    #[test]
    fn a_chat_with_a_turn_or_a_card_is_busy() {
        with_app_dir("wake-busy", || {
            let root = crate::infra::paths::canonicalize_plain(&temp_dir("wake-busy-ws")).unwrap();
            let state = state(&root);
            let app = tauri::test::mock_app();
            let wake = AppWake::new(app.handle().clone(), Arc::clone(&state));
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
            let wake = AppWake::new(app.handle().clone(), state);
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
            let port = crate::infra::llm_providers::gated_server(crate::testing::spending_reply("hello", 10, 2), Arc::clone(&gate), arrived_tx);
            crate::testing::spending_provider_on(port);
            let state = state(&root);
            let app = tauri::test::mock_app();
            let wake = AppWake::new(app.handle().clone(), Arc::clone(&state));
            let todos = vec![crate::domain::tools::Task { id: "1".into(), title: "look".into(), status: crate::domain::tools::TodoStatus::Pending, note: None }];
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
            let turn = std::thread::spawn(move || done_tx.send(wake.start("c1", "the helper answered", 1)).unwrap());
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
            assert_eq!(blocks.len(), 3, "{blocks:?}");
            assert_eq!(blocks[1]["kind"], "notice");
            assert_eq!(blocks[1]["code"], "ui.chat.woken");
            assert_eq!(blocks[1]["count"], 1);
            assert_eq!(blocks[2]["text"], "hello");
            assert!(chat_store::journal_entries("c1").unwrap().is_empty(), "folded, as the window's save would");
        });
    }

    /// A chat with no folder open to run in is refused, and nothing is left running.
    #[test]
    fn a_chat_whose_folder_is_closed_is_refused() {
        with_app_dir("wake-closed", || {
            let root = crate::infra::paths::canonicalize_plain(&temp_dir("wake-closed-ws")).unwrap();
            let state = state(&root);
            let app = tauri::test::mock_app();
            let wake = AppWake::new(app.handle().clone(), Arc::clone(&state));
            chat_store::save("c1", &root.display().to_string(), &[LlmMessage::user("hi")], &serde_json::json!([]), &[], None, None, None).unwrap();
            state.unregister_if_idle(&root);
            let refused = wake.start("c1", "the helper answered", 1).expect_err("no folder to run in");
            assert!(matches!(refused, WakeError::Refused(_)), "{refused:?}");
            assert!(!wake.busy("c1"));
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
            let wake = AppWake::new(app.handle().clone(), Arc::clone(&state));
            chat_store::save("c1", &root.display().to_string(), &[LlmMessage::user("hi")], &serde_json::json!([]), &[], None, None, None).unwrap();
            let _ = wake.start("c1", "the helper answered", 1);
            assert!(!wake.busy("c1"), "a failed turn leaves the chat free");
        });
    }

    /// The parallel-turns limit is other chats' doing: the wake waits for a
    /// slot, it is not dropped.
    #[test]
    fn a_wake_refused_by_the_parallel_limit_waits_for_a_slot() {
        with_app_dir("wake-limit", || {
            let root = crate::infra::paths::canonicalize_plain(&temp_dir("wake-limit-ws")).unwrap();
            crate::infra::settings_store::save(&crate::domain::settings::AppSettings {
                llm: crate::domain::settings::LlmSettings {
                    turn_limits: crate::domain::settings::TurnLimits { parallel: 1, ..Default::default() },
                    ..Default::default()
                },
                ..Default::default()
            })
            .unwrap();
            let state = state(&root);
            let app = tauri::test::mock_app();
            let wake = AppWake::new(app.handle().clone(), Arc::clone(&state));
            for id in ["c1", "c2"] {
                chat_store::save(id, &root.display().to_string(), &[LlmMessage::user("hi")], &serde_json::json!([]), &[], None, None, None).unwrap();
            }
            let other = state.begin_running("c2", parallel_limit(), &root).expect("the other chat's turn runs");
            assert!(!wake.busy("c1"), "this chat is free");
            let refused = wake.start("c1", "the helper answered", 1).expect_err("no slot for it");
            assert_eq!(refused, WakeError::Busy, "{refused:?}");
            drop(other);
            // No provider: the turn fails at its setup, and the wake is delivered all the same.
            let _ = wake.start("c1", "the helper answered", 1);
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
            let wake = AppWake::new(app.handle().clone(), Arc::clone(&state));
            chat_store::save("c1", &root.display().to_string(), &[LlmMessage::user("hi")], &serde_json::json!([]), &[], None, None, None).unwrap();
            // No provider: the turn fails at its setup, and the wake is delivered all the same.
            wake.start("c1", "the helper answered", 1).unwrap();

            let refused = tauri::async_runtime::block_on(crate::commands::chat::chat_start(
                app.handle().clone(),
                app.state(),
                "c1/turn-2".into(),
                "c1".into(),
                vec![LlmMessage::user("hi")],
                Vec::new(),
                None,
                None,
            ))
            .expect_err("a start from the older copy");
            match refused {
                crate::commands::chat::ChatTurnError::Message(e) => assert_eq!(e.code, "turn.changed"),
                other => panic!("{other:?}"),
            }
            assert!(!wake.busy("c1"), "nothing was started");

            let refused = tauri::async_runtime::block_on(crate::commands::chat::chat_resume(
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
                crate::commands::chat::ChatTurnError::Message(e) => assert_eq!(e.code, "turn.changed"),
                other => panic!("{other:?}"),
            }
            assert!(!wake.busy("c1"), "nothing was resumed");

            let saved = tauri::async_runtime::block_on(crate::commands::chat_history::chat_save(
                app.state(),
                "c1".into(),
                vec![LlmMessage::user("hi")],
                serde_json::json!([]),
                Vec::new(),
                None,
                None,
                None,
                None,
            ))
            .err()
            .expect("a save from the older copy");
            assert_eq!(saved.code, "turn.changed");
            assert_eq!(chat_store::load("c1").unwrap().messages, vec![LlmMessage::user("hi")], "the record is as the window left it");

            // A window loading the chat while the turn runs has not seen it either.
            let running = state.begin_running("c1", 2, &root).expect("the turn runs");
            tauri::async_runtime::block_on(crate::commands::chat_history::chat_load("c1".into(), app.state())).unwrap();
            assert!(state.session("c1").is_changed(), "the turn's own work is not in the record yet");
            drop(running);

            tauri::async_runtime::block_on(crate::commands::chat_history::chat_load("c1".into(), app.state())).unwrap();
            assert!(!state.session("c1").is_changed(), "the window now holds what the record says");
        });
    }

    /// The text a record holds for the notice is the catalog's own English:
    /// a window draws the code in its language, and the record's must not say
    /// something else.
    #[test]
    fn the_notice_a_record_holds_is_the_catalogs_own_english() {
        let catalog: std::collections::BTreeMap<String, String> = serde_json::from_str(include_str!("../../../src/locales/en.json")).unwrap();
        assert_eq!(catalog["ui.chat.woken_one"], woken_text(1));
        assert_eq!(catalog["ui.chat.woken_other"].replace("{count}", "3"), woken_text(3));
    }
}

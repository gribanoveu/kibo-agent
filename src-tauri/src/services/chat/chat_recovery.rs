//! A turn that died with the app: its journal, replayed over the saved
//! record when the chat is next opened (`docs/57-turn-journal.md`, TJ-4).
//!
//! The recovery is a load, not a resume: the turn may have stopped on a
//! command with a side effect, and repeating that without a human is not
//! ours to decide. What the turn did is kept — the history to send on and
//! the transcript to show — and the record is saved at once, the journal
//! folded into it and deleted in the same transaction.
//!
//! A turn waiting for its card replays the same way, but its journal stays:
//! the resume counts its tail from it, and folding it here would journal the
//! history twice. Its window draws the card again from the checkpoint the
//! process kept (`domain::chat::turn::PausedTurn`).

use crate::domain::chat::chat_record::{ChatError, ChatRecord};
use crate::domain::chat::turn_journal;
use crate::infra::stores::chat_store;
use crate::infra::stores::settings_store;

/// How the loading window finds the chat's turn, and so what its journal is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    /// A turn of this process is running: the journal is that turn's own, and
    /// what the chat opens as is its last save.
    Running,
    /// A turn waits for its card. Its journal is replayed so the paused turn
    /// is drawn again — the history to continue, the transcript, where its
    /// blocks begin — but neither folded nor saved: the resume writes on in
    /// that journal, and folding it here would journal the history twice.
    Paused,
    /// No turn at all: a crash's leavings, replayed and folded into the
    /// record at once.
    Crashed,
}

/// A chat as it should open, and where the turn's own blocks begin in it
/// when a journal was replayed — counted in the blocks the window draws, a
/// card a saved record holds aside (`domain::chat::turn_journal::is_card`). `None`
/// for a running turn, whose journal is not this load's to read.
pub struct Loaded {
    pub record: ChatRecord,
    pub turn_start: Option<usize>,
}

/// The chat as it should open: its saved record, or — when a journal is
/// there and no turn of this chat is running — the record with the journal
/// replayed over it, saved back at once unless the turn only waits for its
/// card. `mode` is the window's own answer about its turn; a live turn's
/// journal is its own, not a crash's leavings.
pub fn load(id: &str, mode: Mode) -> Result<Loaded, ChatError> {
    let mut record = chat_store::load(id)?;
    let mut turn_start = None;
    if mode != Mode::Running {
        let entries = chat_store::journal_entries(id)?;
        let replay = if mode == Mode::Paused { turn_journal::Replay::Paused } else { turn_journal::Replay::Crashed };
        if let Some(recovered) = turn_journal::recover(&record.messages, &record.blocks, &record.todos, record.plan.as_deref(), &entries, replay) {
            if mode == Mode::Crashed {
                chat_store::save(
                    id,
                    &record.workspace,
                    &recovered.messages,
                    &recovered.blocks,
                    &recovered.todos,
                    recovered.plan.as_deref(),
                    record.branched_from.as_deref(),
                    record.git_branch.as_deref(),
                )?;
            }
            turn_start = Some(recovered.turn_start);
            record = ChatRecord {
                messages: recovered.messages,
                blocks: recovered.blocks,
                todos: recovered.todos,
                plan: recovered.plan,
                ..record
            };
        }
    }
    // The pin the chat opens with is the one its turns resolve: a removed
    // provider is substituted here too, once and written, so the chip and
    // the turn say the same thing. Settings that cannot be read leave the
    // stored pin — the turn reports the settings error itself.
    if let Ok(settings) = settings_store::load() {
        record.model = crate::services::chat::chat_model::pin(id, &settings.llm)?;
    }
    Ok(Loaded { record, turn_start })
}

/// The chat as the next turn must see it: the saved record with the journal
/// replayed over it, saved back and the journal folded — so a turn starting
/// now begins from the whole conversation, and nothing of the previous turn
/// is left to replay over the record it saves.
///
/// Replayed as a pause is: nothing was interrupted, so no call is marked
/// failed and no notice is added.
pub fn settle(id: &str) -> Result<ChatRecord, ChatError> {
    let Loaded { record, turn_start } = load(id, Mode::Paused)?;
    if turn_start.is_some() {
        chat_store::save(
            id,
            &record.workspace,
            &record.messages,
            &record.blocks,
            &record.todos,
            record.plan.as_deref(),
            record.branched_from.as_deref(),
            record.git_branch.as_deref(),
        )?;
    }
    Ok(record)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::llm::llm::LlmMessage;
    use crate::testing::with_app_dir;
    use serde_json::json;

    fn saved(id: &str) {
        chat_store::save(id, "/repo", &[LlmMessage::user("go")], &json!([{ "kind": "user", "id": "user:0", "text": "go" }]), &[], None, None, None).unwrap();
    }

    /// One live provider, so a pin naming it stands on opening.
    fn configured(id: &str, model: &str) {
        crate::infra::stores::settings_store::save(&crate::domain::ui::settings::AppSettings {
            llm: crate::domain::ui::settings::LlmSettings {
                providers: vec![crate::domain::ui::settings::ProviderConfig {
                    id: id.into(),
                    base_url: format!("https://{id}.example/v1"),
                    model: Some(model.into()),
                    ..Default::default()
                }],
                ..Default::default()
            },
            ..Default::default()
        })
        .unwrap();
    }

    /// The crash's leavings: a round's history and the window's transcript.
    /// The load replays them, marks the running call interrupted, saves the
    /// record and deletes the journal — the next load is an ordinary one.
    #[test]
    fn a_journal_with_no_turn_running_is_replayed_and_folded() {
        with_app_dir("recovery-fold", || {
            saved("c1");
            let added = vec![
                LlmMessage::assistant("reading"),
                LlmMessage { role: crate::domain::llm::llm::LlmRole::Tool, content: Some("the file".into()), tool_call_id: Some("r1".into()), tool_calls: vec![], native_content: None, images: Vec::new() },
            ];
            chat_store::journal_append("c1", "c1/turn-1", "snapshot", &json!([LlmMessage::user("go")]), 1).unwrap();
            chat_store::journal_append("c1", "c1/turn-1", "append", &serde_json::to_value(&added).unwrap(), 2).unwrap();
            chat_store::journal_append("c1", "c1/turn-1", "blocks", &json!({
                "blocks": [
                    { "kind": "user", "id": "user:0", "text": "go" },
                    { "kind": "tool", "id": "r1", "round": 1, "name": "readFile", "arguments": "{}", "status": "running", "output": "" }
                ],
                "todos": [], "plan": "# Plan"
            }), 0).unwrap();

            let record = load("c1", Mode::Crashed).unwrap().record;
            assert_eq!(record.messages.len(), 3);
            assert_eq!(record.plan.as_deref(), Some("# Plan"));
            let blocks = record.blocks.as_array().unwrap();
            assert_eq!(blocks[1]["status"], "failed");
            assert_eq!(blocks.last().unwrap()["text"], "The turn was interrupted — 1 rounds kept");
            assert_eq!(blocks.last().unwrap()["code"], "ui.chat.recovered");
            // Saved at once, journal gone: the next load is the record itself.
            assert!(chat_store::journal_entries("c1").unwrap().is_empty());
            let again = load("c1", Mode::Crashed).unwrap().record;
            assert_eq!(again.messages, record.messages);
            assert_eq!(again.blocks, record.blocks);
        });
    }

    /// A chat with earlier turns: the journal carried only the crashed
    /// turn's slice of the transcript, and the recovery splices it onto the
    /// record's blocks — the earlier turns are not lost.
    #[test]
    fn earlier_turns_survive_the_recovery() {
        with_app_dir("recovery-splice", || {
            let saved_blocks = json!([
                { "kind": "user", "id": "user:0", "text": "first" },
                { "kind": "message", "id": "message:1:1", "round": 1, "text": "answered" }
            ]);
            chat_store::save("c1", "/repo", &[LlmMessage::user("first"), LlmMessage::assistant("answered")], &saved_blocks, &[], None, None, None).unwrap();
            chat_store::journal_append("c1", "c1/turn-2", "snapshot", &json!([LlmMessage::user("first"), LlmMessage::assistant("answered"), LlmMessage::user("second")]), 3).unwrap();
            chat_store::journal_append("c1", "c1/turn-2", "append", &json!([LlmMessage::assistant("working")]), 1).unwrap();
            chat_store::journal_append("c1", "c1/turn-2", "blocks", &json!({
                "blocks": [{ "kind": "user", "id": "user:2", "text": "second" }],
                "todos": [], "plan": null, "from": 2
            }), 0).unwrap();

            let record = load("c1", Mode::Crashed).unwrap().record;
            let blocks = record.blocks.as_array().unwrap();
            assert_eq!(blocks.len(), 4, "two saved, one of the turn, one notice");
            assert_eq!(blocks[0]["text"], "first");
            assert_eq!(blocks[1]["text"], "answered");
            assert_eq!(blocks[2]["text"], "second");
            assert_eq!(blocks[3]["kind"], "notice");
            assert_eq!(record.messages.len(), 4);
        });
    }

    /// A live turn's journal is its own: the load leaves it alone, and the
    /// record opens as saved.
    #[test]
    fn a_running_turns_journal_is_not_recovered() {
        with_app_dir("recovery-busy", || {
            saved("c1");
            chat_store::journal_append("c1", "c1/turn-1", "append", &json!([LlmMessage::assistant("working")]), 1).unwrap();

            let record = load("c1", Mode::Running).unwrap().record;
            assert_eq!(record.messages, vec![LlmMessage::user("go")]);
            assert_eq!(chat_store::journal_entries("c1").unwrap().len(), 1, "the journal stays");
        });
    }

    /// CM-1: the pin is the row's — a recovery saves the conversation whole,
    /// and the chat still speaks with its own provider afterwards, in the
    /// record the window is told and in the store.
    #[test]
    fn a_recovered_chat_keeps_its_model() {
        with_app_dir("recovery-model", || {
            saved("c1");
            configured("p", "m");
            let pin = crate::domain::chat::chat_record::ChatModel { provider: "p".into(), model: Some("m".into()) };
            chat_store::set_model("c1", &pin).unwrap();
            chat_store::journal_append("c1", "c1/turn-1", "append", &json!([LlmMessage::assistant("working")]), 1).unwrap();

            let record = load("c1", Mode::Crashed).unwrap().record;

            assert_eq!(record.messages.len(), 2, "the journal was replayed");
            assert_eq!(record.model, Some(pin.clone()));
            assert_eq!(chat_store::model("c1").unwrap(), Some(pin));
        });
    }

    /// CM-2: opening a chat whose provider was removed substitutes the active
    /// one — written into the chat, so the chip and the next turn agree.
    #[test]
    fn opening_a_chat_substitutes_a_removed_provider() {
        with_app_dir("recovery-model-substitute", || {
            saved("c1");
            configured("local", "qwen");
            chat_store::set_model("c1", &crate::domain::chat::chat_record::ChatModel { provider: "gone".into(), model: Some("m".into()) }).unwrap();

            let record = load("c1", Mode::Crashed).unwrap().record;

            let expected = crate::domain::chat::chat_record::ChatModel { provider: "local".into(), model: Some("qwen".into()) };
            assert_eq!(record.model, Some(expected.clone()));
            assert_eq!(chat_store::model("c1").unwrap(), Some(expected), "written, not computed each open");
        });
    }

    /// A turn waiting for its card: the journal is replayed so the paused turn
    /// is drawn again — the history to continue, the transcript, where its own
    /// slice begins — and left alone. The resume writes on in it; folding it
    /// here would journal the history twice. And a pause is not a crash: no
    /// call is marked interrupted, and no notice is added under the card.
    #[test]
    fn a_paused_turns_journal_is_replayed_but_kept() {
        with_app_dir("recovery-paused", || {
            let saved_blocks = json!([{ "kind": "user", "id": "user:0", "text": "go" }]);
            chat_store::save("c1", "/repo", &[LlmMessage::user("go")], &saved_blocks, &[], None, None, None).unwrap();
            chat_store::journal_append("c1", "c1/turn-1", "snapshot", &json!([LlmMessage::user("go"), LlmMessage::user("and now?")]), 2).unwrap();
            chat_store::journal_append("c1", "c1/turn-1", "blocks", &json!({
                "blocks": [
                    { "kind": "user", "id": "user:1", "text": "and now?" },
                    { "kind": "message", "id": "message:1:1", "round": 1, "text": "writing" }
                ],
                "todos": [], "plan": null, "from": 1
            }), 0).unwrap();

            let loaded = load("c1", Mode::Paused).unwrap();

            assert_eq!(loaded.record.messages.len(), 2, "the paused turn is in the history to continue");
            let blocks = loaded.record.blocks.as_array().unwrap();
            assert_eq!(blocks.len(), 3, "the saved turn, then the paused one");
            assert_eq!(blocks[1]["text"], "and now?");
            assert_eq!(blocks[2]["kind"], "message", "no interruption notice under the card");
            assert_eq!(loaded.turn_start, Some(1), "where the turn's own slice begins");
            // Neither folded nor saved: the resume writes on in this journal,
            // and the record on disk is still the previous turn's.
            assert_eq!(chat_store::load("c1").unwrap().messages, vec![LlmMessage::user("go")]);
            assert_eq!(chat_store::journal_entries("c1").unwrap().len(), 2);
        });
    }

    /// A turn that ended but whose window has not saved yet: settling folds
    /// its journal into the record, and says nothing was interrupted.
    #[test]
    fn settling_folds_a_finished_turns_journal_without_an_interruption_notice() {
        with_app_dir("recovery-settle", || {
            saved("c1");
            chat_store::journal_append("c1", "c1/turn-1", "snapshot", &json!([LlmMessage::user("go")]), 1).unwrap();
            chat_store::journal_append("c1", "c1/turn-1", "append", &json!([LlmMessage::assistant("done")]), 1).unwrap();
            chat_store::journal_append("c1", "c1/turn-1", "blocks", &json!({
                "blocks": [
                    { "kind": "user", "id": "user:0", "text": "go" },
                    { "kind": "tool", "id": "r1", "round": 1, "name": "readFile", "arguments": "{}", "status": "running", "output": "" },
                    { "kind": "message", "id": "message:1:1", "round": 1, "text": "done" }
                ],
                "todos": [], "plan": "# Plan"
            }), 0).unwrap();

            let record = settle("c1").unwrap();

            assert_eq!(record.messages, vec![LlmMessage::user("go"), LlmMessage::assistant("done")]);
            assert_eq!(record.plan.as_deref(), Some("# Plan"));
            let blocks = record.blocks.as_array().unwrap();
            assert_eq!(blocks.len(), 3, "no notice under the turn's own blocks");
            assert_eq!(blocks[1]["status"], "running", "and no call marked failed");
            // Folded: the next turn starts from this record, and a load finds nothing to replay.
            assert!(chat_store::journal_entries("c1").unwrap().is_empty());
            assert_eq!(chat_store::load("c1").unwrap().messages, record.messages);
            // Nothing to settle: the record stands, untouched.
            assert_eq!(settle("c1").unwrap().messages, record.messages);
        });
    }

    /// No journal: the record stands, untouched.
    #[test]
    fn a_chat_without_a_journal_opens_as_saved() {
        with_app_dir("recovery-none", || {
            saved("c1");
            let record = load("c1", Mode::Crashed).unwrap().record;
            assert_eq!(record.messages, vec![LlmMessage::user("go")]);
        });
    }
}

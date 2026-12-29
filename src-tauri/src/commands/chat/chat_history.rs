//! The list of conversations, and one conversation restored.
//!
//! The window owns the transcript while a turn runs (see `commands::chat::chat`);
//! this is where it puts it afterwards so a restart is not a fresh start.

use std::sync::Arc;

use serde_json::Value;
use tauri::State;

use crate::domain::chat::chat_record::{ChatGroup, ChatModel, ChatRecord, ChatSummary, GroupList};
use crate::domain::llm::llm::LlmMessage;
use crate::domain::chat::tools::Task;
use crate::domain::chat::turn::{PendingApproval, TurnBusy};
use crate::domain::chat::turn_journal::is_card;
use crate::infra::stores::chat_store;
use crate::services::chat::chat_recovery::{self, Mode};
use crate::services::chat::chat_title;
use crate::services::chat::llm_session;
use crate::domain::ui::ui_error::UiError;

use crate::commands::blocking;
use crate::commands::agents::agent_state::AgentState;

/// Chats of the folder `workspace` names, newest first. `None` (Chat mode)
/// and no folder are an empty list: there is nothing to be wrong about yet,
/// and the sidebar already says so. The path is canonicalized and accepted
/// only as an open folder (F-8, invariant 1).
#[tauri::command]
pub async fn chat_list(
    workspace: Option<String>,
    state: State<'_, Arc<AgentState>>,
) -> Result<Vec<ChatSummary>, UiError> {
    let Some(workspace) = state.ui_workspace(&workspace)? else {
        return Ok(Vec::new());
    };
    blocking(move || chat_store::list(&workspace.display().to_string())).await
}

/// Folderless chats (direct children of `<app_dir>/agent-chats`) in the
/// sidebar's order. Takes no folder from the window: the store's own root
/// decides what belongs here.
#[tauri::command]
pub async fn chat_list_folderless() -> Result<Vec<ChatSummary>, UiError> {
    blocking(|| {
        let root = crate::infra::stores::agent_chat_dir::root_dir().map_err(UiError::from)?;
        chat_store::list_folderless(&root).map_err(UiError::from)
    })
    .await
}

/// One conversation, restored. A turn that died with the app left its
/// journal: with no turn of this chat running, the journal is replayed over
/// the record and saved back at once (`services::chat::chat_recovery`). A turn that
/// waits for its card is replayed the same way but keeps its journal, and the
/// card comes back with it — a window that went away does not leave the chat
/// refusing every start with the question gone.
#[tauri::command]
pub async fn chat_load(id: String, state: State<'_, Arc<AgentState>>) -> Result<LoadedChat, UiError> {
    let state = Arc::clone(&state);
    blocking(move || {
        // Read here, beside the replay, not before the queue: a turn that
        // starts while this load waits must not be taken for a crash.
        let session = state.session(&id);
        // How many turns without a window there had been when the load began:
        // one that starts after this is not in the record the window is given.
        let as_of = session.changed_count();
        // The run is read first and the pause after, once: `set_paused` comes
        // before the turn stops counting as running, so the two are true
        // together for a moment, and the pause read then is this load's to
        // draw — with its transcript replayed, which a card drawn beside
        // `Mode::Running` would not get. The other order would let a turn that
        // ended between the reads be taken for a crash, and its journal folded
        // under the card.
        let running = session.is_running();
        let paused = session.paused_turn();
        let mode = if paused.is_some() {
            Mode::Paused
        } else if running {
            Mode::Running
        } else {
            Mode::Crashed
        };
        let loaded = chat_recovery::load(&id, mode)?;
        // The window now holds what the record says — unless a turn the agent
        // started on its own was running, or has started since: that one's work
        // is not in the record, and the mark stays until it has ended and the
        // chat is loaded again.
        session.see_changed(as_of, running);
        let card = paused.map(|paused| PausedCard {
            turn_id: paused.turn_id,
            // A turn whose transcript the window never journaled has no slice
            // of its own: everything the window draws of the record is before
            // it — a card a saved record holds is not drawn.
            from: loaded.turn_start.unwrap_or_else(|| {
                loaded.record.blocks.as_array().map_or(0, |blocks| blocks.iter().filter(|block| !is_card(block)).count())
            }),
            checkpoint: paused.checkpoint,
        });
        Ok::<_, UiError>(LoadedChat { record: loaded.record, paused: card })
    })
    .await
}

/// A chat as the window opens it: its record, and — when a turn of this
/// process waits for its card — what it takes to draw the question again.
#[derive(serde::Serialize)]
pub struct LoadedChat {
    pub record: ChatRecord,
    /// `None` for a chat with no question open — and for Chat mode's, whose
    /// pauses live in `PlainChatState`, which this load does not read.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub paused: Option<PausedCard>,
}

/// A waiting turn as a fresh window finds it: the checkpoint to draw the card
/// again, the journal id the resume must go on writing — a fresh id would
/// start its journal from nothing and journal the history twice — and how
/// many blocks of the record came before the turn, where its own slice joins
/// the transcript.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PausedCard {
    pub turn_id: String,
    pub from: usize,
    pub checkpoint: PendingApproval,
}

/// The turn's transcript so far, written by the window at each round's
/// end: the blocks it draws, the checklist and plan as they stand. The
/// loop journals the history; this is the half only the window knows.
/// Best-effort — a failed write costs crash protection, never the turn.
#[tauri::command]
pub async fn chat_journal_blocks(
    id: String,
    turn_id: String,
    blocks: Value,
    todos: Vec<Task>,
    plan: Option<String>,
    from: usize,
) -> Result<(), UiError> {
    blocking(move || {
        let body = serde_json::json!({ "blocks": blocks, "todos": todos, "plan": plan, "from": from });
        chat_store::journal_append(&id, &turn_id, "blocks", &body, 0)
    })
    .await
}

/// Writes the conversation as it now stands. Called once a turn has ended —
/// saving mid-turn would store a transcript whose last tool call has no
/// result yet — and as a new chat's first turn starts, with its message only.
/// A save that ends the turn folds its journal away; one that lands while
/// the turn runs or pauses (the first save, a plan edited at the card)
/// leaves the journal for the turn to keep writing.
#[tauri::command]
pub async fn chat_save(
    state: State<'_, Arc<AgentState>>,
    id: String,
    messages: Vec<LlmMessage>,
    blocks: Value,
    todos: Vec<Task>,
    plan: Option<String>,
    branched_from: Option<String>,
    workspace: Option<String>,
    turn_id: Option<String>,
    folderless: bool,
) -> Result<ChatSummary, UiError> {
    // A background chat still saves under its own checkout, even if another
    // chat has since opened a different folder in the window; a new one under
    // the folder it was typed in (`workspace`), or — for `folderless` — in its
    // own session directory.
    let (workspace, _) = state.chat_workspace_in(&id, workspace.as_deref(), folderless)?;
    let session = state.session(&id);
    blocking(move || {
        // Read here, beside the write, not before the queue: the next turn
        // may start while this save waits, and its journal must survive.
        let mid_turn = session.is_running() || session.is_paused();
        if session.is_changed() {
            // A save from a window that has not seen the turn the agent ran
            // on its own would write the old conversation over the new one.
            return Err(TurnBusy::Changed.into());
        }
        let branch = crate::infra::git::git_head::current_branch(&workspace);
        let saved = if mid_turn {
            chat_store::save_keep_journal(
                &id,
                &workspace.display().to_string(),
                &messages,
                &blocks,
                &todos,
                plan.as_deref(),
                branched_from.as_deref(),
                // Read here, at the save, rather than sent: the window's copy of
                // HEAD lags a switch the agent made in the turn just ended.
                branch.as_deref(),
            )
        } else {
            // Fold only the turn this save ends: the next turn's base
            // snapshot, already written, is not this turn's to delete.
            chat_store::save_turn(
                &id,
                &workspace.display().to_string(),
                &messages,
                &blocks,
                &todos,
                plan.as_deref(),
                branched_from.as_deref(),
                branch.as_deref(),
                turn_id.as_deref(),
            )
        };
        let summary = saved.map_err(UiError::from)?;
        // The chat speaks through the provider it was begun on: the first
        // save stamps it, later ones are a no-op. Best effort — the chat is
        // saved; an unpinned chat speaks through the active provider, as
        // every chat did before pins.
        let _ = crate::services::chat::chat_model::stamp_if_absent(&id);
        Ok::<_, UiError>(summary)
    })
    .await
}

/// Moves one saved agent chat to a clean worktree from its current branch,
/// or from `base` when given. The source checkout and every other chat are
/// left exactly where they are.
#[tauri::command]
pub async fn chat_move_to_worktree(id: String, base: Option<String>, state: State<'_, Arc<AgentState>>) -> Result<String, UiError> {
    let state = Arc::clone(&state);
    blocking(move || crate::services::chat::chat_move::move_to_worktree(&id, base.as_deref(), &|chat| state.ensure_chat_movable(chat))).await
}

/// Asks the app to go on with the work in the chat's new worktree. The press
/// that moved it was the user's, so the next turn starts at once, opening
/// with the note saying where the chat is now; a window takes it over as it
/// takes any woken turn, and the executor runs it without one when nobody
/// does.
#[tauri::command]
pub async fn chat_continue_in_worktree<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    id: String,
    state: State<'_, Arc<AgentState>>,
) -> Result<(), UiError> {
    use tauri::Manager;
    let Some(wake) = app.try_state::<Arc<crate::services::agents::wake::Wake>>() else {
        return Err(UiError::internal("the wake executor is not running"));
    };
    let wake = Arc::clone(&wake);
    let state = Arc::clone(&state);
    // Off the loop: the record is a store file, and says whether a turn
    // already holds the chat.
    blocking(move || crate::services::chat::chat_move::continue_in_worktree(&id, &wake, &|chat| state.ensure_chat_movable(chat))).await
}

/// Names a new chat with the active provider's model, from its first message.
/// Called once that message is saved, beside the turn; the window re-reads the
/// list when it returns. A failure is only reported: the chat keeps the name it
/// was saved with.
#[tauri::command]
pub async fn chat_generate_title(id: String) -> Result<(), UiError> {
    // A request to the provider, which would freeze the IPC loop for its duration.
    blocking(move || {
        let session = llm_session::resolve_for(None, Some(&id)).map_err(UiError::from)?;
        chat_title::name(&session, &id).map(|_| ()).map_err(UiError::from)
    })
    .await
}

/// Writes one saved chat to a file the user picked, as Markdown. The path is
/// theirs — it comes back from the system save dialog — so nothing here
/// second-guesses where it points.
#[tauri::command]
pub async fn chat_export(id: String, path: String) -> Result<(), UiError> {
    blocking(move || chat_store::export(&id, std::path::Path::new(&path))).await
}

#[tauri::command]
pub async fn chat_set_archived(id: String, archived: bool) -> Result<(), UiError> {
    blocking(move || chat_store::set_archived(&id, archived)).await
}

/// The provider and model this chat speaks with — a pick made in its chip.
/// `model: None` is "auto": the provider's own pin decides. Like pinning a
/// chat to the sidebar, this is not conversation: `updated_at` stands.
#[tauri::command]
pub async fn chat_model_set(id: String, provider: String, model: Option<String>) -> Result<(), UiError> {
    blocking(move || chat_store::set_model(&id, &ChatModel { provider, model })).await
}

#[tauri::command]
pub async fn chat_set_pinned(id: String, pinned: bool) -> Result<(), UiError> {
    blocking(move || chat_store::set_pinned(&id, pinned)).await
}

/// The chat folders of a set — Chat mode's, or the one every project shares —
/// in the user's order.
#[tauri::command]
pub async fn chat_group_list(list: GroupList) -> Result<Vec<ChatGroup>, UiError> {
    blocking(move || chat_store::groups(list)).await
}

#[tauri::command]
pub async fn chat_group_create(list: GroupList, name: String) -> Result<ChatGroup, UiError> {
    blocking(move || chat_store::create_group(list, &name)).await
}

#[tauri::command]
pub async fn chat_group_rename(list: GroupList, id: String, name: String) -> Result<(), UiError> {
    blocking(move || chat_store::rename_group(list, &id, &name)).await
}

/// Removing the folder files its chats under no folder — the chats stay.
#[tauri::command]
pub async fn chat_group_delete(list: GroupList, id: String) -> Result<(), UiError> {
    blocking(move || chat_store::delete_group(list, &id)).await
}

/// Moves a chat into a folder, or out to no folder with `None`.
#[tauri::command]
pub async fn chat_set_group(id: String, group: Option<String>) -> Result<(), UiError> {
    blocking(move || chat_store::set_group(&id, group.as_deref())).await
}

#[tauri::command]
pub async fn chat_delete(
    app: tauri::AppHandle,
    id: String,
    state: State<'_, Arc<AgentState>>,
    processes: State<'_, Arc<crate::infra::process::background::Processes>>,
) -> Result<(), UiError> {
    let state = Arc::clone(&state);
    let processes = Arc::clone(&processes);
    blocking(move || delete_chat_with_state(&state, &processes, &id)).await?;
    // Its HTTP drafts went with it: the page reads them again.
    crate::commands::pages::http::http_event_sink(&app)(crate::domain::pages::http_client::HttpChanged);
    Ok(())
}

/// The body of `chat_delete` with a state a test builds without an `AppHandle`.
pub(crate) fn delete_chat_with_state(
    state: &AgentState,
    processes: &crate::infra::process::background::Processes,
    id: &str,
) -> Result<(), UiError> {
    cleanup_worktree(id, state)?;
    crate::services::chat::plain_chat::delete_chat(id, processes).map_err(UiError::from)?;
    // Forget "Always allow" answers of this chat's own session directory
    // (built from root_dir and id, never the deleted row's workspace).
    if let Ok(root) = crate::infra::stores::agent_chat_dir::root_dir() {
        state.forget_session_dir(&root.join(id));
    }
    Ok(())
}

/// The session folder of a folderless chat to show in the system's file
/// manager: resolved through `chat_workspace` like the turn's own tools, and
/// checked to be under `agent-chats` rather than an open project folder.
fn folderless_folder_to_reveal(state: &AgentState, chat_id: &str) -> Result<std::path::PathBuf, UiError> {
    let (root, _) = state.chat_workspace(chat_id)?;
    if !crate::infra::stores::agent_chat_dir::is_session_dir(&root) {
        return Err(crate::domain::workspace::workspace::WorkspaceError::CannotUse {
            path: root.display().to_string(),
            reason: "only a chat without a folder has a session folder to open".to_string(),
        }
        .into());
    }
    Ok(root)
}

/// Opens a folderless chat's own working folder in Finder or Explorer — the
/// folder itself, its contents shown, not selected in its parent.
/// Takes only the chat id — a path from the window is never opened here.
#[tauri::command]
pub async fn chat_reveal_folder(chat_id: String, state: State<'_, Arc<AgentState>>) -> Result<(), UiError> {
    let state = Arc::clone(&state);
    blocking(move || {
        let folder = folderless_folder_to_reveal(&state, &chat_id)?;
        tauri_plugin_opener::open_path(folder, None::<&str>).map_err(UiError::raw)
    })
    .await
}

/// A clean, unshared worktree no folder of the window is open in (F-8) can
/// go with its chat. Anything else stays on disk: deleting a transcript
/// never deletes work.
fn cleanup_worktree(id: &str, state: &AgentState) -> Result<(), UiError> {
    let record = chat_store::load(id).map_err(UiError::from)?;
    if record.role.is_none() {
        // A chat paused on a card is held as a running one is: its journal
        // belongs to the folder it is leaving.
        state.ensure_chat_movable(id)?;
    }
    if record.worktree_base.is_none() {
        return Ok(());
    }
    let Ok(root) = crate::infra::paths::canonicalize_plain(std::path::Path::new(&record.workspace)) else { return Ok(()) };
    // One plain spelling for every check: the registry, the turn's running
    // root and the chat store's keys all come from `chat_workspace`, which
    // canonicalizes plain (no `\\?\` on Windows).
    if state.is_open(&root) {
        return Ok(());
    }
    if !state.root_is_idle(&root) {
        return Ok(());
    }
    if chat_store::list(&root.display().to_string()).map_err(UiError::from)?.len() != 1 {
        return Ok(());
    }
    // A dirty or locked worktree is deliberately left whole. Its transcript
    // can still be deleted without risking the files.
    let _ = crate::infra::git::git_branches::remove_worktree(&root);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::chat::turn::PausedTurn;
    use crate::testing::temp_dir;
    use std::path::{Path, PathBuf};

    #[test]
    fn chat_list_folderless_reads_the_session_root_without_a_window_folder() {
        crate::testing::with_app_dir("cmd-chat-list-folderless", || {
            let root = crate::infra::stores::agent_chat_dir::root_dir().unwrap();
            let direct = root.join("s-one");
            let nested = root.join("nest").join("s-deep");
            for (id, ws) in [
                ("s-one", direct.display().to_string()),
                ("s-deep", nested.display().to_string()),
                ("p-proj", "/repo".to_string()),
            ] {
                chat_store::save(id, &ws, &[LlmMessage::user("hi")], &serde_json::json!([{ "kind": "user", "id": "u0", "text": "hi" }]), &[], None, None, None).unwrap();
            }

            let listed = tauri::async_runtime::block_on(chat_list_folderless()).unwrap();
            assert_eq!(listed.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(), ["s-one"]);
        });
    }

    /// A card waiting for its answer: the checkpoint a pause leaves in the
    /// chat's handle, with the turn its resume goes on writing.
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

    fn save_agent(id: &str, workspace: &Path) {
        let shown = crate::infra::paths::canonicalize_plain(workspace).unwrap();
        chat_store::save(id, &shown.display().to_string(), &[LlmMessage::user("hi")], &serde_json::json!([]), &[], None, None, None).unwrap();
    }

    /// The move as the command runs it: the service with this state's idle
    /// check.
    fn move_to_worktree(id: &str, base: Option<&str>, state: &AgentState) -> Result<String, UiError> {
        crate::services::chat::chat_move::move_to_worktree(id, base, &|chat| state.ensure_chat_movable(chat))
    }

    fn git_repo(label: &str) -> (PathBuf, String) {
        let root = temp_dir(label);
        let repo = git2::Repository::init(&root).unwrap();
        let mut config = repo.config().unwrap();
        config.set_bool("core.autocrlf", false).unwrap();
        config.set_str("user.name", "Test").unwrap();
        config.set_str("user.email", "test@example.com").unwrap();
        std::fs::write(root.join("a.rs"), "one\n").unwrap();
        crate::infra::git::git_changes::stage(&root, &["a.rs".into()]).unwrap();
        crate::infra::git::git_changes::commit(&root, "first").unwrap();
        let base = crate::infra::git::git_head::current_branch(&root).unwrap();
        (root, base)
    }

    fn moved(id: &str, root: &Path, state: &AgentState) -> PathBuf {
        save_agent(id, root);
        PathBuf::from(move_to_worktree(id, None, state).unwrap())
    }

    /// `chat_delete` forgets the deleted chat's session "Always allow" answers
    /// (keyed from `root_dir` + id) and removes the folder through `delete_chat`.
    #[test]
    fn chat_delete_forgets_session_allow_always_and_removes_session_folder() {
        crate::testing::with_app_dir("chat-delete-cmd-session", || {
            let state = crate::commands::agents::agent_state::AgentState::default();
            let processes = crate::infra::process::background::Processes::default();
            let session = crate::infra::stores::agent_chat_dir::ensure("fl-del-cmd").unwrap();
            std::fs::write(session.join("a.txt"), "bye").unwrap();
            chat_store::save("fl-del-cmd", &session.display().to_string(), &[], &serde_json::json!([]), &[], None, None, None).unwrap();
            state.allow_always(&session, "writeFile").unwrap();
            assert_eq!(state.approval(&session, Some("fl-del-cmd")).always_allowed.len(), 1);

            delete_chat_with_state(&state, &processes, "fl-del-cmd").unwrap();

            assert!(!session.exists(), "session folder removed on chat_delete");
            assert!(chat_store::load("fl-del-cmd").is_err(), "chat row deleted");
            assert!(state.approval(&session, Some("fl-del-cmd")).always_allowed.is_empty(), "chat_delete forgot allow_always of session dir");
        });
    }

    /// `chat_reveal_folder` resolves only a session folder: saved folderless,
    /// unsaved folderless after its home is pinned, and refuses project chats.
    #[test]
    fn reveal_folder_target_is_only_the_chats_session_folder() {
        crate::testing::with_app_dir("chat-reveal-target", || {
            let state = crate::commands::agents::agent_state::AgentState::default();
            let proj = crate::infra::paths::canonicalize_plain(&crate::testing::temp_dir("reveal-proj")).unwrap();
            state.set_workspace_for_test(proj.clone());
            state.register_open(proj.clone());

            let session = crate::infra::stores::agent_chat_dir::ensure("fl-rev-saved").unwrap();
            chat_store::save("fl-rev-saved", &session.display().to_string(), &[], &serde_json::json!([]), &[], None, None, None).unwrap();
            assert_eq!(folderless_folder_to_reveal(&state, "fl-rev-saved").unwrap(), session);

            // Unsaved folderless chat with its home pinned by the first turn.
            let (pinned, _) = state.chat_workspace_in("fl-rev-unsaved", None, true).unwrap();
            state.session("fl-rev-unsaved").home.lock().unwrap_or_else(std::sync::PoisonError::into_inner).get_or_insert_with(|| pinned.clone());
            assert_eq!(folderless_folder_to_reveal(&state, "fl-rev-unsaved").unwrap(), pinned);

            // A project chat is refused: never reveal an open project through this command.
            chat_store::save("proj-rev-chat", &proj.display().to_string(), &[], &serde_json::json!([]), &[], None, None, None).unwrap();
            assert!(folderless_folder_to_reveal(&state, "proj-rev-chat").is_err());
        });
    }

    #[test]
    fn a_chat_moves_once_without_carrying_the_sources_dirty_files() {
        crate::testing::with_app_dir("chat-move-worktree", || {
            let (root, base) = git_repo("chat-move-repo");
            std::fs::write(root.join("a.rs"), "dirty source\n").unwrap();
            let state = AgentState::default();

            let path = moved("move-me", &root, &state);
            let record = chat_store::load("move-me").unwrap();
            assert_eq!(record.workspace, path.display().to_string());
            assert_eq!(record.worktree_base.as_deref(), Some(base.as_str()));
            assert_eq!(std::fs::read_to_string(root.join("a.rs")).unwrap(), "dirty source\n");
            assert_eq!(std::fs::read_to_string(path.join("a.rs")).unwrap(), "one\n");
            assert!(move_to_worktree("move-me", None, &state).unwrap_err().message.contains("already"));
        });
    }

    /// The base names the branch the worktree starts from — not whatever the
    /// chat's folder happens to be on — and is what the chat's record keeps
    /// for the PR and the base sync that come later.
    #[test]
    fn a_chat_moves_to_a_worktree_started_from_the_named_base() {
        crate::testing::with_app_dir("chat-move-base", || {
            let (root, branch) = git_repo("chat-move-base-repo");
            let first = crate::infra::git::git_head::current_commit(&root).unwrap();
            let repo = git2::Repository::open(&root).unwrap();
            repo.branch("base-branch", &repo.find_commit(first.parse().unwrap()).unwrap(), false).unwrap();
            std::fs::write(root.join("b.rs"), "two\n").unwrap();
            crate::infra::git::git_changes::stage(&root, &["b.rs".into()]).unwrap();
            crate::infra::git::git_changes::commit(&root, "second").unwrap();
            assert_ne!(crate::infra::git::git_head::current_commit(&root).unwrap(), first, "the chat's branch went on: {branch}");

            let state = AgentState::default();
            save_agent("from-base", &root);
            let path = PathBuf::from(move_to_worktree("from-base", Some("base-branch"), &state).unwrap());
            let record = chat_store::load("from-base").unwrap();
            assert_eq!(record.worktree_base.as_deref(), Some("base-branch"));
            assert_eq!(crate::infra::git::git_head::current_commit(&path).unwrap(), first, "the base's commit, not the branch's");
            assert!(!path.join("b.rs").exists());
        });
    }

    /// The base is recorded under the local branch it names: `origin/trunk`
    /// starts from, and is recorded as, a local `trunk` made on the remote's
    /// commit — one the PR target and the base sync resolve later.
    #[test]
    fn a_remote_base_is_recorded_as_the_local_branch_it_starts() {
        crate::testing::with_app_dir("chat-move-base-name", || {
            let (root, _) = git_repo("chat-move-base-name-repo");
            let first = crate::infra::git::git_head::current_commit(&root).unwrap();
            let repo = git2::Repository::open(&root).unwrap();
            repo.remote("origin", "https://example.invalid/r.git").unwrap();
            repo.reference("refs/remotes/origin/trunk", first.parse().unwrap(), false, "").unwrap();
            assert!(repo.find_branch("trunk", git2::BranchType::Local).is_err(), "only the remote has it yet");
            let state = AgentState::default();

            save_agent("remote-base", &root);
            let path = PathBuf::from(move_to_worktree("remote-base", Some("origin/trunk"), &state).unwrap());
            assert_eq!(chat_store::load("remote-base").unwrap().worktree_base.as_deref(), Some("trunk"));
            assert_eq!(crate::infra::git::git_head::current_commit(&path).unwrap(), first);
            let made = repo.find_branch("trunk", git2::BranchType::Local).unwrap();
            assert_eq!(made.upstream().unwrap().name().unwrap(), Some("origin/trunk"));

            // A local `trunk` now exists: a second chat naming it either way
            // starts from that branch and is recorded under its own name.
            for named in ["trunk", "origin/trunk"] {
                let id = format!("again-{}", named.replace('/', "-"));
                save_agent(&id, &root);
                move_to_worktree(&id, Some(named), &state).unwrap();
                assert_eq!(chat_store::load(&id).unwrap().worktree_base.as_deref(), Some("trunk"), "{named}");
            }
        });
    }

    #[test]
    fn an_unknown_base_refuses_the_move_and_leaves_the_chat_where_it_was() {
        crate::testing::with_app_dir("chat-move-unknown-base", || {
            let (root, _) = git_repo("chat-move-unknown-base-repo");
            let state = AgentState::default();
            save_agent("stay", &root);
            let refused = move_to_worktree("stay", Some("no-such-branch"), &state).unwrap_err();
            assert!(refused.message.contains("no branch named no-such-branch"), "{}", refused.message);
            let record = chat_store::load("stay").unwrap();
            assert_eq!(record.worktree_base, None);
            assert_eq!(crate::infra::paths::canonicalize_plain(Path::new(&record.workspace)).unwrap(), crate::infra::paths::canonicalize_plain(&root).unwrap());

            // A blank base is no base: the chat starts from the branch it is on.
            let (root2, branch) = git_repo("chat-move-blank-base-repo");
            save_agent("blank", &root2);
            move_to_worktree("blank", Some("  "), &state).unwrap();
            assert_eq!(chat_store::load("blank").unwrap().worktree_base.as_deref(), Some(branch.as_str()));
        });
    }

    /// A chat already in a worktree — its own record, or a worktree opened
    /// as a folder, whose chats recorded no base — is not moved into another.
    #[test]
    fn a_chat_in_a_worktree_is_not_moved_again() {
        crate::testing::with_app_dir("chat-move-again", || {
            let (root, _) = git_repo("chat-move-again-repo");
            let state = AgentState::default();
            save_agent("again", &root);
            let path = PathBuf::from(move_to_worktree("again", None, &state).unwrap());
            let refused = move_to_worktree("again", None, &state).unwrap_err();
            assert!(refused.message.contains("already in its own worktree"), "{}", refused.message);

            // A chat of the worktree itself, moved by no record of its own.
            save_agent("inside", &path);
            let refused = move_to_worktree("inside", None, &state).unwrap_err();
            assert!(refused.message.contains("already in its own worktree"), "{}", refused.message);
            assert_eq!(chat_store::load("inside").unwrap().worktree_base, None);

            // A record that says the chat is in a worktree though its folder is
            // no longer one: refused by the record, before the folder is read.
            let (plain_root, _) = git_repo("chat-move-again-plain-repo");
            save_agent("stale-base", &plain_root);
            let shown = crate::infra::paths::canonicalize_plain(&plain_root).unwrap().display().to_string();
            chat_store::relocate("stale-base", &shown, "main").unwrap();
            let refused = move_to_worktree("stale-base", None, &state).unwrap_err();
            assert!(refused.message.contains("already in its own worktree"), "{}", refused.message);
            assert_eq!(chat_store::load("stale-base").unwrap().workspace, shown, "left where it was");
        });
    }

    /// A chat paused on a permission card is not moved: the journal of its
    /// turn was written in the folder it would be leaving.
    #[test]
    fn a_chat_paused_on_a_card_is_not_moved() {
        crate::testing::with_app_dir("chat-move-paused", || {
            let (root, _) = git_repo("chat-move-paused-repo");
            let state = AgentState::default();
            save_agent("paused", &root);
            state.session("paused").set_paused(Some(paused()));
            let refused = move_to_worktree("paused", None, &state).unwrap_err();
            assert!(refused.message.contains("running or waiting for an answer"), "{}", refused.message);
            let refused = cleanup_worktree("paused", &state).unwrap_err();
            assert!(refused.message.contains("running or waiting for an answer"), "{}", refused.message);
            let record = chat_store::load("paused").unwrap();
            assert_eq!(record.worktree_base, None);
            assert_eq!(crate::infra::paths::canonicalize_plain(Path::new(&record.workspace)).unwrap(), crate::infra::paths::canonicalize_plain(&root).unwrap());
        });
    }

    /// A chat with a turn of its own running is not moved either.
    #[test]
    fn a_chat_with_a_running_turn_is_not_moved() {
        crate::testing::with_app_dir("chat-move-running", || {
            let (root, _) = git_repo("chat-move-running-repo");
            let state = AgentState::default();
            save_agent("busy", &root);
            let turn = state.begin_running("busy", 4, &root).expect("the chat takes its turn");
            let refused = move_to_worktree("busy", None, &state).unwrap_err();
            assert!(refused.message.contains("running or waiting for an answer"), "{}", refused.message);
            drop(turn);
            assert!(move_to_worktree("busy", None, &state).is_ok(), "free again, it moves");
        });
    }

    /// The command refuses a chat that a card holds, as the service does.
    #[test]
    fn the_move_command_refuses_a_chat_paused_on_a_card() {
        crate::testing::with_app_dir("chat-move-command-paused", || {
            let (root, _) = git_repo("chat-move-command-paused-repo");
            save_agent("paused", &root);
            let state = Arc::new(AgentState::default());
            state.session("paused").set_paused(Some(paused()));
            let app = tauri::test::mock_builder()
                .manage(Arc::clone(&state))
                .build(tauri::test::mock_context(tauri::test::noop_assets()))
                .unwrap();
            use tauri::Manager;
            let refused = tauri::async_runtime::block_on(chat_move_to_worktree("paused".into(), None, app.state())).unwrap_err();
            assert!(refused.message.contains("running or waiting for an answer"), "{}", refused.message);
            assert_eq!(chat_store::load("paused").unwrap().worktree_base, None);
        });
    }

    /// A chat taken by a wake while its worktree is being made is not moved:
    /// the record stays in the folder the running turn reads it from.
    #[test]
    fn a_chat_taken_while_its_worktree_is_made_is_not_moved() {
        crate::testing::with_app_dir("chat-move-taken-midway", || {
            let (root, _) = git_repo("chat-move-taken-midway-repo");
            save_agent("taken", &root);
            let shown = crate::infra::paths::canonicalize_plain(&root).unwrap().display().to_string();
            let asked = std::cell::Cell::new(0u32);
            let refused = crate::services::chat::chat_move::move_to_worktree("taken", None, &|_| {
                asked.set(asked.get() + 1);
                if asked.get() == 1 {
                    Ok(())
                } else {
                    Err(crate::domain::chat::chat_record::ChatError::TurnRunning.into())
                }
            })
            .unwrap_err();
            assert!(refused.message.contains("running or waiting for an answer"), "{}", refused.message);
            assert_eq!(asked.get(), 2, "asked again before the record moved");
            let record = chat_store::load("taken").unwrap();
            assert_eq!(record.worktree_base, None);
            assert_eq!(record.workspace, shown, "the record stays in the checkout");
        });
    }

    /// A detached HEAD keeps no branch name to start from or to record: the
    /// move needs a named base, and takes it.
    #[test]
    fn a_chat_in_a_detached_checkout_moves_only_from_a_named_base() {
        crate::testing::with_app_dir("chat-move-detached", || {
            let (root, branch) = git_repo("chat-move-detached-repo");
            let repo = git2::Repository::open(&root).unwrap();
            let head = repo.head().unwrap().target().unwrap().to_string();
            repo.set_head_detached(head.parse().unwrap()).unwrap();
            let state = AgentState::default();
            save_agent("detached", &root);
            let refused = move_to_worktree("detached", None, &state).unwrap_err();
            assert!(refused.message.contains("not on a git branch"), "{}", refused.message);
            assert_eq!(chat_store::load("detached").unwrap().worktree_base, None);

            let moved = move_to_worktree("detached", Some(&branch), &state).unwrap();
            assert!(Path::new(&moved).is_dir(), "{moved}");
            assert_eq!(chat_store::load("detached").unwrap().worktree_base.as_deref(), Some(branch.as_str()));
        });
    }

    /// The command takes the base the window sends with the press, and
    /// starts the chat's branch where it was when none is sent.
    #[test]
    fn the_move_command_starts_from_the_base_the_window_sends() {
        crate::testing::with_app_dir("chat-move-command-base", || {
            let (root, branch) = git_repo("chat-move-command-base-repo");
            let first = crate::infra::git::git_head::current_commit(&root).unwrap();
            let repo = git2::Repository::open(&root).unwrap();
            repo.branch("base-branch", &repo.find_commit(first.parse().unwrap()).unwrap(), false).unwrap();
            std::fs::write(root.join("b.rs"), "two\n").unwrap();
            crate::infra::git::git_changes::stage(&root, &["b.rs".into()]).unwrap();
            crate::infra::git::git_changes::commit(&root, "second").unwrap();
            save_agent("cmd-base", &root);
            save_agent("cmd-branch", &root);

            let app = tauri::test::mock_builder()
                .manage(Arc::new(AgentState::default()))
                .build(tauri::test::mock_context(tauri::test::noop_assets()))
                .unwrap();
            use tauri::Manager;
            tauri::async_runtime::block_on(chat_move_to_worktree("cmd-base".into(), Some("base-branch".into()), app.state()))
                .expect("the move command answered");
            let named = chat_store::load("cmd-base").unwrap();
            assert_eq!(named.worktree_base.as_deref(), Some("base-branch"));
            assert_eq!(crate::infra::git::git_head::current_commit(Path::new(&named.workspace)).unwrap(), first, "the base's commit, not {branch}'s");

            tauri::async_runtime::block_on(chat_move_to_worktree("cmd-branch".into(), None, app.state())).unwrap();
            assert_eq!(chat_store::load("cmd-branch").unwrap().worktree_base.as_deref(), Some(branch.as_str()));
        });
    }

    /// A port that records what the executor is asked to offer and takes
    /// every offer at once, so no turn is ever started by it.
    #[derive(Default)]
    struct RecordingPort {
        offered: std::sync::Mutex<Vec<(String, String, crate::domain::agents::wake::Notice)>>,
    }

    impl crate::domain::agents::wake::WakePort for RecordingPort {
        fn busy(&self, _: &str) -> bool {
            false
        }
        fn unsettled(&self, _: &str) -> bool {
            false
        }
        fn offer(&self, chat: &str, note: &str, notice: crate::domain::agents::wake::Notice) -> Result<String, crate::domain::agents::wake::WakeError> {
            self.offered.lock().unwrap().push((chat.to_string(), note.to_string(), notice));
            Ok(format!("{chat}/wake-1"))
        }
        fn taken(&self, _: &str) -> bool {
            true
        }
        fn withdraw(&self, _: &str) -> bool {
            false
        }
        fn start(&self, _: &str, _: &str, _: crate::domain::agents::wake::Notice) -> Result<(), crate::domain::agents::wake::WakeError> {
            Ok(())
        }
    }

    /// The continue command wakes the chat that moved: the note names the
    /// worktree and its base, and the notice is the move's own. A chat that
    /// did not move, or is not there, is refused and wakes nothing.
    #[test]
    fn the_continue_command_wakes_only_the_chat_that_moved() {
        use tauri::Manager;
        crate::testing::with_app_dir("chat-continue-cmd", || {
            let (root, _) = git_repo("chat-continue-cmd-repo");
            save_agent("stayed", &root);
            let port = Arc::new(RecordingPort::default());
            let wake = Arc::new(
                crate::services::agents::wake::Wake::new(Arc::clone(&port) as Arc<dyn crate::domain::agents::wake::WakePort>).expect("the executor starts"),
            );
            let app = tauri::test::mock_builder()
                .manage(Arc::clone(&wake))
                .manage(Arc::new(AgentState::default()))
                .build(tauri::test::mock_context(tauri::test::noop_assets()))
                .unwrap();

            let refused = tauri::async_runtime::block_on(chat_continue_in_worktree(app.handle().clone(), "stayed".into(), app.state())).unwrap_err();
            assert_eq!(refused.code, "worktree.not_in_one", "{}", refused.message);
            assert!(tauri::async_runtime::block_on(chat_continue_in_worktree(app.handle().clone(), "no-such-chat".into(), app.state())).is_err());
            assert!(port.offered.lock().unwrap().is_empty(), "a refused chat wakes nothing");

            save_agent("moved", &root);
            chat_store::relocate("moved", &root.display().to_string(), "main").unwrap();
            tauri::async_runtime::block_on(chat_continue_in_worktree(app.handle().clone(), "moved".into(), app.state())).unwrap();
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
            while port.offered.lock().unwrap().is_empty() && std::time::Instant::now() < deadline {
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
            let offered = port.offered.lock().unwrap().clone();
            assert_eq!(offered.len(), 1, "one wake for the moved chat");
            let (chat, note, notice) = &offered[0];
            assert_eq!(chat, "moved");
            assert!(note.contains(&root.display().to_string()) && note.contains("started from main"), "{note}");
            assert_eq!((notice.subject, notice.count), (crate::domain::agents::wake::Subject::Moved, 1));
            assert!(notice.processes.is_empty());

            // A chat a card holds, or with a turn of its own, is not woken:
            // its wake would come after whatever the chat is doing there.
            for held in ["card", "busy"] {
                save_agent(held, &root);
                chat_store::relocate(held, &root.display().to_string(), "main").unwrap();
            }
            let state = app.state::<Arc<AgentState>>();
            state.session("card").set_paused(Some(paused()));
            let turn = state.begin_running("busy", 4, &root).expect("the chat takes its turn");
            for held in ["card", "busy"] {
                let refused = tauri::async_runtime::block_on(chat_continue_in_worktree(app.handle().clone(), held.into(), app.state())).unwrap_err();
                assert!(refused.message.contains("running or waiting for an answer"), "{held}: {}", refused.message);
            }
            assert_eq!(port.offered.lock().unwrap().len(), 1, "neither held chat wakes anything");
            drop(turn);
        });
    }

    #[test]
    fn deleting_a_transcript_keeps_every_worktree_that_could_still_be_needed() {
        crate::testing::with_app_dir("chat-delete-worktrees", || {
            let (root, _) = git_repo("chat-delete-repo");
            let state = AgentState::default();
            let dirty = moved("dirty", &root, &state);
            let shared = moved("shared", &root, &state);
            let open = moved("open", &root, &state);
            let running = moved("running", &root, &state);
            let clean = moved("clean", &root, &state);
            std::fs::write(dirty.join("a.rs"), "do not delete\n").unwrap();
            save_agent("shared-too", &shared);
            state.set_workspace_for_test(crate::infra::paths::canonicalize_plain(&open).unwrap());
            let guard = state.begin_running("running", 3, &crate::infra::paths::canonicalize_plain(&running).unwrap()).unwrap();

            cleanup_worktree("dirty", &state).unwrap();
            cleanup_worktree("shared", &state).unwrap();
            cleanup_worktree("open", &state).unwrap();
            assert!(cleanup_worktree("running", &state).unwrap_err().message.contains("running"));
            for path in [&dirty, &shared, &open, &running] {
                assert!(path.exists(), "{} must stay", path.display());
            }

            drop(guard);
            state.set_workspace_for_test(temp_dir("chat-delete-elsewhere"));
            // Still open beside the active one: the registry holds it, not the active mark.
            cleanup_worktree("open", &state).unwrap();
            assert!(open.exists(), "a folder still open stays even when another is active");
            cleanup_worktree("clean", &state).unwrap();
            assert!(!clean.exists());
            assert_eq!(std::fs::read_to_string(dirty.join("a.rs")).unwrap(), "do not delete\n");
        });
    }

    /// TJ-4: the window's blocks land in the journal under the chat and turn.
    #[test]
    fn the_windows_blocks_land_in_the_journal() {
        use tauri::Manager;
        crate::testing::with_app_dir("cmd-journal-blocks", || {
            let app = tauri::test::mock_app();
            app.manage(Arc::new(AgentState::default()));
            tauri::async_runtime::block_on(chat_journal_blocks(
                "c1".into(),
                "c1/turn-1".into(),
                serde_json::json!([{ "kind": "user", "id": "user:0", "text": "go" }]),
                vec![],
                None,
                0,
            ))
            .unwrap();
            let entries = chat_store::journal_entries("c1").unwrap();
            assert_eq!(entries.len(), 1);
            assert!(matches!(entries[0], crate::domain::chat::turn_journal::JournalEntry::Blocks { .. }));
        });
    }

    /// A running turn's journal is its own: the load leaves it for the turn,
    /// and the record opens as saved.
    #[test]
    fn a_running_chats_journal_is_left_for_its_turn() {
        use tauri::Manager;
        crate::testing::with_app_dir("cmd-journal-busy", || {
            let app = tauri::test::mock_app();
            let state = Arc::new(AgentState::default());
            app.manage(Arc::clone(&state));
            let root = crate::infra::paths::canonicalize_plain(&temp_dir("cmd-journal-busy-root")).unwrap();
            state.register_open(root.clone());
            chat_store::save("c1", &root.display().to_string(), &[LlmMessage::user("go")], &serde_json::json!([]), &[], None, None, None).unwrap();
            chat_store::journal_append("c1", "c1/turn-1", "append", &serde_json::to_value(vec![LlmMessage::assistant("working")]).unwrap(), 1).unwrap();
            let _running = state.begin_running("c1", 3, &root).unwrap();

            let record = tauri::async_runtime::block_on(chat_load("c1".into(), app.state())).unwrap();
            assert_eq!(record.record.messages, vec![LlmMessage::user("go")]);
            assert!(record.paused.is_none(), "a running turn has no card to hand back");
            assert_eq!(chat_store::journal_entries("c1").unwrap().len(), 1, "the journal stays");
        });
    }

    /// TJ-4: a save while the turn pauses for approval (a plan edited at
    /// the card) keeps the journal — the resume counts its tail from it,
    /// and folding it here would duplicate the history on a later crash.
    #[test]
    fn a_save_during_a_pause_keeps_the_journal() {
        use tauri::Manager;
        crate::testing::with_app_dir("cmd-journal-pause-save", || {
            let app = tauri::test::mock_app();
            let state = Arc::new(AgentState::default());
            app.manage(Arc::clone(&state));
            let root = crate::infra::paths::canonicalize_plain(&temp_dir("cmd-journal-pause-save-root")).unwrap();
            state.register_open(root.clone());
            state.set_workspace_for_test(root.clone());
            chat_store::save("c1", &root.display().to_string(), &[LlmMessage::user("go")], &serde_json::json!([]), &[], None, None, None).unwrap();
            chat_store::journal_append("c1", "c1/turn-1", "snapshot", &serde_json::to_value(vec![LlmMessage::user("go")]).unwrap(), 1).unwrap();
            state.session("c1").set_paused(Some(paused()));

            tauri::async_runtime::block_on(chat_save(
                app.state(),
                "c1".into(),
                vec![LlmMessage::user("go")],
                serde_json::json!([]),
                vec![],
                Some("# Edited at the card".into()),
                None,
                None,
                None,
                false,
            ))
            .unwrap();
            assert_eq!(chat_store::journal_entries("c1").unwrap().len(), 1, "the pause's journal stays");
            assert_eq!(chat_store::load("c1").unwrap().plan.as_deref(), Some("# Edited at the card"));

            // The turn ends: the next save folds it.
            state.session("c1").set_paused(None);
            tauri::async_runtime::block_on(chat_save(
                app.state(),
                "c1".into(),
                vec![LlmMessage::user("go")],
                serde_json::json!([]),
                vec![],
                None,
                None,
                None,
                Some("c1/turn-1".into()),
                false,
            ))
            .unwrap();
            assert!(chat_store::journal_entries("c1").unwrap().is_empty());
        });
    }

    /// The race the whole-feature review found: the queue sends the next
    /// turn without waiting for the previous turn's save, so the next
    /// turn's base snapshot may already be on disk when that save's delete
    /// runs. The save folds only the turn it ends — the live one's journal
    /// survives it.
    #[test]
    fn a_save_does_not_fold_the_next_turns_journal() {
        use tauri::Manager;
        crate::testing::with_app_dir("cmd-journal-next-turn", || {
            let app = tauri::test::mock_app();
            let state = Arc::new(AgentState::default());
            app.manage(Arc::clone(&state));
            let root = crate::infra::paths::canonicalize_plain(&temp_dir("cmd-journal-next-turn-root")).unwrap();
            state.register_open(root.clone());
            state.set_workspace_for_test(root.clone());
            chat_store::save("c1", &root.display().to_string(), &[LlmMessage::user("go")], &serde_json::json!([]), &[], None, None, None).unwrap();
            let msg = serde_json::to_value(vec![LlmMessage::user("go")]).unwrap();
            chat_store::journal_append("c1", "c1/turn-1", "snapshot", &msg, 1).unwrap();
            // The next turn has already started and written its base.
            chat_store::journal_append("c1", "c1/turn-2", "snapshot", &msg, 1).unwrap();

            tauri::async_runtime::block_on(chat_save(
                app.state(),
                "c1".into(),
                vec![LlmMessage::user("go")],
                serde_json::json!([]),
                vec![],
                None,
                None,
                None,
                Some("c1/turn-1".into()),
                false,
            ))
            .unwrap();
            assert_eq!(chat_store::journal_message_count("c1", "c1/turn-1").unwrap(), 0, "the ended turn folded");
            assert_eq!(chat_store::journal_message_count("c1", "c1/turn-2").unwrap(), 1, "the live turn's base survives");
        });
    }

    /// CM-2: the first save pins the chat to the provider the conversation
    /// started on; a later save under another active provider does not move
    /// it, and a pick made in the chat stands through saves too.
    #[test]
    fn the_first_save_pins_the_chat_to_the_active_provider() {
        use tauri::Manager;
        use crate::domain::ui::settings::{AppSettings, LlmSettings, ProviderConfig};
        crate::testing::with_app_dir("cmd-chat-model-stamp", || {
            let app = tauri::test::mock_app();
            let state = Arc::new(AgentState::default());
            app.manage(Arc::clone(&state));
            let root = crate::infra::paths::canonicalize_plain(&temp_dir("cmd-chat-model-stamp-root")).unwrap();
            state.register_open(root.clone());
            state.set_workspace_for_test(root.clone());
            let settings = |active: &str| AppSettings {
                llm: LlmSettings {
                    active_provider_id: Some(active.into()),
                    providers: ["a", "b"].iter().map(|id| ProviderConfig {
                        id: id.to_string(),
                        base_url: format!("https://{id}.example/v1"),
                        model: Some(format!("m{id}")),
                        ..Default::default()
                    }).collect(),
                    ..Default::default()
                },
                ..Default::default()
            };
            crate::infra::stores::settings_store::save(&settings("a")).unwrap();
            let save = || tauri::async_runtime::block_on(chat_save(
                app.state(), "c1".into(), vec![LlmMessage::user("go")], serde_json::json!([]), vec![], None, None, None, None, false,
            )).unwrap();

            save();
            assert_eq!(chat_store::model("c1").unwrap(), Some(ChatModel { provider: "a".into(), model: Some("ma".into()) }));

            crate::infra::stores::settings_store::save(&settings("b")).unwrap();
            save();
            assert_eq!(chat_store::model("c1").unwrap().unwrap().provider, "a", "a later save does not move the pin");

            chat_store::set_model("c1", &ChatModel { provider: "b".into(), model: None }).unwrap();
            save();
            assert_eq!(chat_store::model("c1").unwrap(), Some(ChatModel { provider: "b".into(), model: None }), "a pick stands");
        });
    }

    /// The bug this keeps fixed: a window that went away during a card left the
    /// chat refused at every start ("waiting for approval") with no question
    /// left to answer, and nothing short of quitting the app helped. The pause
    /// is kept in the process now, and the next window opens the chat with the
    /// card again — over the paused turn's own transcript — and answers it.
    #[test]
    fn a_window_that_went_away_finds_its_card_again() {
        use tauri::Manager;
        crate::testing::with_app_dir("cmd-pause-reopened", || {
            let call = serde_json::json!({"choices":[{"delta":{"tool_calls":[{"index":0,"id":"w1","function":{"name":"writeFile","arguments":"{\"path\":\"new.txt\",\"content\":\"x\\n\"}"}}]}}]});
            let usage = serde_json::json!({"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":2,"total_tokens":12}});
            crate::testing::spending_provider_on(crate::infra::llm::llm_providers::stub_server(format!("data: {call}\n\ndata: {usage}\n\ndata: [DONE]\n\n")));
            let root = crate::infra::paths::canonicalize_plain(&temp_dir("cmd-pause-reopened-root")).unwrap();
            chat_store::save("c1", &root.display().to_string(), &[LlmMessage::user("hi")], &serde_json::json!([{ "kind": "user", "id": "user:0", "text": "hi" }]), &[], None, None, None).unwrap();
            // Left in Ask, so the write asks for a card.
            crate::infra::stores::settings_store::update(|s| s.approval.ask_chats = vec!["c1".into()]).unwrap();
            let state = Arc::new(AgentState::default());
            state.register_open(root.clone());
            state.set_workspace_for_test(root.clone());
            let app = tauri::test::mock_app();
            app.manage(Arc::clone(&state));

            let paused = tauri::async_runtime::block_on(crate::commands::chat::chat::chat_start(
                app.handle().clone(),
                app.state(),
                "c1/turn-1".into(),
                "c1".into(),
                vec![LlmMessage::user("hi")],
                Vec::new(),
                None,
                None,
                false,
            ));
            let Ok(crate::domain::chat::turn::ChatStreamOutcome::PendingApproval(_)) = paused else {
                panic!("expected a pause: {paused:?}")
            };
            // The window journals its half of the turn before the card shows.
            tauri::async_runtime::block_on(chat_journal_blocks(
                "c1".into(),
                "c1/turn-1".into(),
                serde_json::json!([
                    { "kind": "user", "id": "user:0", "text": "hi" },
                    { "kind": "message", "id": "message:1:1", "round": 1, "text": "writing" }
                ]),
                Vec::new(),
                None,
                1,
            ))
            .unwrap();

            // That window is gone; a new one opens the chat.
            let loaded = tauri::async_runtime::block_on(chat_load("c1".into(), app.state())).unwrap();
            let card = loaded.paused.expect("the question is handed back");
            assert_eq!(card.turn_id, "c1/turn-1", "the resume goes on writing that turn");
            assert_eq!(card.from, 1, "its own slice begins after the saved turn");
            assert_eq!(card.checkpoint.calls[0].id, "w1");
            let blocks = loaded.record.blocks.as_array().unwrap();
            assert_eq!(blocks[1]["text"], "hi", "the paused turn is drawn again");
            assert_eq!(blocks[2]["text"], "writing");
            assert_eq!(chat_store::journal_entries("c1").unwrap().len(), 2, "and its journal waits for the resume");

            // Answering the card runs the call it asked about.
            let resumed = tauri::async_runtime::block_on(crate::commands::chat::chat::chat_resume(
                app.handle().clone(),
                app.state(),
                card.turn_id.clone(),
                "c1".into(),
                card.checkpoint,
                vec![crate::domain::chat::turn::ToolCallDecision { id: "w1".into(), approved: true, reason: None }],
                None,
            ));
            assert!(resumed.is_ok(), "{resumed:?}");
            assert_eq!(std::fs::read_to_string(root.join("new.txt")).unwrap(), "x\n");
            // Counted from where the pause left it: base and the resumed
            // round, no second base of the whole history, and nothing under a
            // turn of the new window's own.
            assert_eq!(chat_store::journal_message_count("c1", "c1/turn-1").unwrap(), 3);
            assert_eq!(chat_store::journal_message_count("c1", "c1/turn-0").unwrap(), 0);
        });
    }

    /// The instant `run_off_the_event_loop` leaves open: `set_paused` comes
    /// before the turn stops counting as running, so a load can find both. The
    /// pause decides, and its journal is replayed — read the run first and the
    /// card would come back over the bare record, without the turn's own
    /// transcript under it.
    #[test]
    fn a_pause_read_beside_a_turn_still_counted_as_running_replays_its_journal() {
        use tauri::Manager;
        crate::testing::with_app_dir("cmd-pause-while-running", || {
            let root = crate::infra::paths::canonicalize_plain(&temp_dir("cmd-pause-while-running-root")).unwrap();
            let saved_blocks = serde_json::json!([{ "kind": "user", "id": "user:0", "text": "hi" }]);
            chat_store::save("c1", &root.display().to_string(), &[LlmMessage::user("hi")], &saved_blocks, &[], None, None, None).unwrap();
            chat_store::journal_append("c1", "c1/turn-1", "blocks", &serde_json::json!({
                "blocks": [
                    { "kind": "user", "id": "user:1", "text": "and now?" },
                    { "kind": "message", "id": "message:1:1", "round": 1, "text": "writing" }
                ],
                "todos": [], "plan": null, "from": 1
            }), 0)
            .unwrap();
            let state = Arc::new(AgentState::default());
            state.set_workspace_for_test(root.clone());
            let app = tauri::test::mock_app();
            app.manage(Arc::clone(&state));

            let _running = state.begin_running("c1", 3, &root).unwrap();
            state.session("c1").set_paused(Some(paused()));

            let loaded = tauri::async_runtime::block_on(chat_load("c1".into(), app.state())).unwrap();
            let card = loaded.paused.expect("the question is handed back");
            assert_eq!(card.from, 1, "its slice joins the saved block");
            assert_eq!(loaded.record.blocks.as_array().unwrap().len(), 3, "the paused turn's transcript is drawn");
            assert_eq!(chat_store::journal_entries("c1").unwrap().len(), 1, "and its journal waits for the resume");
        });
    }

    /// A pause whose journal is empty — its writes are best-effort — still says
    /// where its slice begins: after the record's turns, a card in it aside.
    #[test]
    fn a_pause_with_no_journal_starts_after_the_transcript_without_its_card() {
        use tauri::Manager;
        crate::testing::with_app_dir("cmd-pause-empty-journal", || {
            let root = crate::infra::paths::canonicalize_plain(&temp_dir("cmd-pause-empty-journal-root")).unwrap();
            let blocks = serde_json::json!([
                { "kind": "user", "id": "user:0", "text": "hi" },
                { "kind": "approval", "id": "approval:1", "round": 1, "calls": [] }
            ]);
            chat_store::save("c1", &root.display().to_string(), &[LlmMessage::user("hi")], &blocks, &[], None, None, None).unwrap();
            let state = Arc::new(AgentState::default());
            state.set_workspace_for_test(root.clone());
            let app = tauri::test::mock_app();
            app.manage(Arc::clone(&state));
            state.session("c1").set_paused(Some(paused()));

            let loaded = tauri::async_runtime::block_on(chat_load("c1".into(), app.state())).unwrap();
            assert_eq!(loaded.paused.expect("the question is handed back").from, 1, "the block the window draws, not the card");
        });
    }

    /// A pause whose transcript the window never journaled — it went away
    /// before writing it — still comes back as a card, over the record's own
    /// turns, and the resumed turn's slice begins after them.
    #[test]
    fn a_pause_without_a_journalled_transcript_starts_after_the_saved_blocks() {
        use tauri::Manager;
        crate::testing::with_app_dir("cmd-pause-no-blocks", || {
            let call = serde_json::json!({"choices":[{"delta":{"tool_calls":[{"index":0,"id":"w1","function":{"name":"writeFile","arguments":"{\"path\":\"new.txt\",\"content\":\"x\"}"}}]}}]});
            let usage = serde_json::json!({"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":2,"total_tokens":12}});
            crate::testing::spending_provider_on(crate::infra::llm::llm_providers::stub_server(format!("data: {call}\n\ndata: {usage}\n\ndata: [DONE]\n\n")));
            let root = crate::infra::paths::canonicalize_plain(&temp_dir("cmd-pause-no-blocks-root")).unwrap();
            let blocks = serde_json::json!([
                { "kind": "user", "id": "user:0", "text": "first" },
                { "kind": "message", "id": "message:1:1", "round": 1, "text": "answered" }
            ]);
            chat_store::save("c2", &root.display().to_string(), &[LlmMessage::user("first"), LlmMessage::assistant("answered"), LlmMessage::user("go")], &blocks, &[], None, None, None).unwrap();
            // Left in Ask, so the write asks for a card.
            crate::infra::stores::settings_store::update(|s| s.approval.ask_chats = vec!["c2".into()]).unwrap();
            let state = Arc::new(AgentState::default());
            state.register_open(root.clone());
            state.set_workspace_for_test(root.clone());
            let app = tauri::test::mock_app();
            app.manage(Arc::clone(&state));

            let paused = tauri::async_runtime::block_on(crate::commands::chat::chat::chat_start(
                app.handle().clone(),
                app.state(),
                "c2/turn-1".into(),
                "c2".into(),
                vec![LlmMessage::user("first"), LlmMessage::assistant("answered"), LlmMessage::user("go")],
                Vec::new(),
                None,
                None,
                false,
            ));
            assert!(matches!(paused, Ok(crate::domain::chat::turn::ChatStreamOutcome::PendingApproval(_))), "{paused:?}");

            let loaded = tauri::async_runtime::block_on(chat_load("c2".into(), app.state())).unwrap();
            let card = loaded.paused.expect("the question is handed back");
            assert_eq!(card.from, 2, "the resumed turn's slice begins after the two saved blocks");
            assert_eq!(loaded.record.blocks.as_array().unwrap().len(), 2, "and the transcript is the record's own");
        });
    }

    /// CM-2: the chip's pick reaches the chat's row, auto included.
    #[test]
    fn a_pick_in_the_chip_reaches_the_chats_row() {
        crate::testing::with_app_dir("cmd-chat-model-set", || {
            chat_store::save("c1", "/repo", &[LlmMessage::user("go")], &serde_json::json!([]), &[], None, None, None).unwrap();

            tauri::async_runtime::block_on(chat_model_set("c1".into(), "local".into(), Some("llama".into()))).unwrap();
            assert_eq!(chat_store::model("c1").unwrap(), Some(ChatModel { provider: "local".into(), model: Some("llama".into()) }));

            tauri::async_runtime::block_on(chat_model_set("c1".into(), "local".into(), None)).unwrap();
            assert_eq!(chat_store::model("c1").unwrap(), Some(ChatModel { provider: "local".into(), model: None }), "auto is a pin");

            assert!(tauri::async_runtime::block_on(chat_model_set("nope".into(), "local".into(), None)).is_err());
        });
    }

    /// Naming a chat is one of its model calls, counted under it.
    #[test]
    fn a_chats_title_counts_under_it() {
        crate::testing::with_app_dir("chat-title-spent", || {
            crate::testing::spending_provider("Fix the parser", 20, 3);
            let blocks = serde_json::json!([{ "kind": "user", "id": "user:0", "text": "fix the parser" }]);
            chat_store::save("t1", "/repo", &[LlmMessage::user("fix the parser")], &blocks, &[], None, None, None).unwrap();
            tauri::async_runtime::block_on(chat_generate_title("t1".into())).unwrap();
            assert_eq!(crate::testing::chat_tokens("t1"), 23);
        });
    }
}

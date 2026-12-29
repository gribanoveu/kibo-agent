//! What the window's turns are reached through: each chat's `SessionHandle`,
//! the open folder, the approval policy and the mode — and who may start a turn.

use crate::domain::chat::turn::TurnBusy;
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError};


use crate::domain::chat::conversation_mode::{ConversationMode, PickedMode};
use crate::domain::workspace::workspace::WorkspaceError;
use crate::domain::chat::tools::ApprovalPolicy;
use crate::domain::chat::next_prompt::{FinishedTurn, TurnFeatures};
use crate::domain::chat::turn::{ChatEventPayload, ChatStreamOutcome, PausedTurn};
use crate::services::chat::llm_chat::SteeringQueue;
use crate::domain::ui::ui_error::UiError;

/// What a running turn of one chat is reached through while it runs: its stop
/// flag, the notes typed at it, and its side of the next-prompt journal. One
/// per chat, so a chat's turn never shares any of this with another chat's.
#[derive(Default)]
pub(crate) struct SessionHandle {
    /// One in-flight turn per chat, so one flag needs no turn id to
    /// disambiguate. Reset by `chat_start` and deliberately *not* by
    /// `chat_resume` — a stop pressed while an approval card was showing has
    /// to survive until the resumed turn reads it.
    pub(crate) cancel: AtomicBool,
    pub(crate) steering: SteeringQueue,
    /// The running turn's signals for the next-prompt journal. Resident
    /// because a turn outlives one command: what came before a pause for
    /// approval still counts after the resume.
    pub(crate) next_prompt: Mutex<TurnFeatures>,
    /// The last turn that ended, by id, until the window journals it. Apart
    /// from the running one, so a queued message that starts the next turn
    /// before that call arrives does not wipe it.
    pub(crate) finished_turn: Mutex<Option<(String, FinishedTurn)>>,
    /// Its own checkout while the turn runs: the mark and the root cannot
    /// disagree because one lock holds both. Only turns in the same checkout
    /// share files and a git index.
    pub(crate) running_root: Mutex<Option<PathBuf>>,
    /// The turn waiting for its card — the checkpoint, and the journal id its
    /// resume writes on — until it is answered or stopped. Kept here and not
    /// only in the window: the window can be replaced (closed and opened
    /// again, reloaded, restarted after its webview died), and the question
    /// has to be findable by the next one (`chat_load`).
    pub(crate) paused: Mutex<Option<PausedTurn>>,
    /// How many turns of this chat ran without a window, and how many of them
    /// a window has loaded. What a window holds is current while the two are
    /// equal; a turn that starts after the load is counted by neither.
    pub(crate) changed: AtomicU64,
    pub(crate) seen: AtomicU64,
    /// The folder an unsaved chat's first turn started in (F-8.7): until its
    /// record names it, the chat belongs there, not to whichever folder the
    /// window has made active since — its first save, its "always allow",
    /// its context are that folder's. Set once; a saved record wins.
    pub(crate) home: Mutex<Option<PathBuf>>,
    /// The chat's last request fingerprint, for the next one to compare
    /// with (`domain::llm::request_marker`). Outlives a turn on purpose: the
    /// next turn's first request is the previous turn's continuation, and
    /// a miss between turns is the one most worth explaining. Gone with the
    /// process — after a restart there is nothing to compare with, and the
    /// idle cause is the true one anyway.
    pub(crate) last_request: Mutex<Option<crate::domain::llm::request_marker::RequestFingerprint>>,
    /// The last request that reported its cost, as the meter's anchor
    /// (docs/60). Beside the fingerprint and with the same lifetime: across
    /// turns, gone with the process — a reopen reads it from the marker row.
    pub(crate) last_anchor: Mutex<Option<crate::domain::llm::request_marker::Anchor>>,
}

/// Counted while a chat's turn runs; clears itself on drop, however the turn
/// ended — finished, paused, stopped, refused or lost to a panicked thread.
pub(crate) struct RunningTurn(Arc<SessionHandle>);

impl std::fmt::Debug for RunningTurn {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("RunningTurn")
    }
}

impl Drop for RunningTurn {
    fn drop(&mut self) {
        *self.0.running_root.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = None;
    }
}

impl SessionHandle {
    pub(crate) fn is_running(&self) -> bool {
        self.running_root.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).is_some()
    }

    pub(crate) fn is_paused(&self) -> bool {
        self.paused.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).is_some()
    }

    /// The waiting turn whole: its checkpoint and the journal id its resume
    /// goes on writing.
    pub(crate) fn paused_turn(&self) -> Option<PausedTurn> {
        self.paused.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).clone()
    }

    /// Sets or clears the wait — a pause that ends, a resume, a fresh start, a
    /// stop: the four ways a card goes.
    pub(crate) fn set_paused(&self, turn: Option<PausedTurn>) {
        *self.paused.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = turn;
    }

    /// A turn of this chat ran with no window to draw it.
    pub(crate) fn mark_changed(&self) {
        self.changed.fetch_add(1, Ordering::SeqCst);
    }

    /// How many such turns there have been, for a load to compare against.
    pub(crate) fn changed_count(&self) -> u64 {
        self.changed.load(Ordering::SeqCst)
    }

    /// Whether a turn ran without a window since this chat was last loaded.
    pub(crate) fn is_changed(&self) -> bool {
        self.changed.load(Ordering::SeqCst) != self.seen.load(Ordering::SeqCst)
    }

    /// A window has loaded the chat. What it holds is current when no turn
    /// without a window was running; one that has started since `as_of` was
    /// read is counted by neither, and stays a difference.
    pub(crate) fn see_changed(&self, as_of: u64, running: bool) {
        if !running {
            self.seen.store(as_of, Ordering::SeqCst);
        }
    }

    // The next-prompt journal's side of a turn. A poisoned lock costs the
    // journal one row, never the turn.

    /// A fresh turn, in the mode it starts in. A resume is not one.
    pub(crate) fn begin_turn(&self, mode: ConversationMode) {
        if let Ok(mut features) = self.next_prompt.lock() {
            *features = TurnFeatures::new(mode);
        }
    }

    pub(crate) fn observe(&self, event: &ChatEventPayload) {
        if let Ok(mut features) = self.next_prompt.lock() {
            features.observe(event);
        }
    }

    pub(crate) fn end_turn(&self, turn_id: String, outcome: &ChatStreamOutcome) {
        let finished = self.next_prompt.lock().ok().and_then(|features| features.finish(outcome));
        if let (Some(finished), Ok(mut slot)) = (finished, self.finished_turn.lock()) {
            *slot = Some((turn_id, finished));
        }
    }

    /// The finished turn if it is `turn_id`, once; another turn's stays put.
    pub(crate) fn take_finished(&self, turn_id: &str) -> Option<FinishedTurn> {
        let mut slot = self.finished_turn.lock().ok()?;
        if slot.as_ref().is_some_and(|(id, _)| id == turn_id) {
            slot.take().map(|(_, finished)| finished)
        } else {
            None
        }
    }
}

#[derive(Default)]
pub struct AgentState {
    /// Each chat's handle, made on first ask. The workspace, the approval
    /// policy and the mode stay shared: the folder is the window's, and the
    /// policy and the chip are decisions about the conversation in it, not
    /// about one chat's turn.
    /// ponytail: handles are never pruned — the map grows by one entry per
    /// chat touched in a window's run. An LRU is the way past that if a long
    /// run ever shows it.
    pub(crate) sessions: Mutex<HashMap<String, Arc<SessionHandle>>>,
    /// The folders open in the window (F-8): canonical paths, the last added
    /// first. `workspace` is always one of them — registering a folder makes
    /// it the active one, closing it moves the active mark.
    pub(crate) open: Mutex<Vec<PathBuf>>,
    /// The folders the window closed this run: no longer open, and maybe off
    /// the recent list too (the user dropped one, or the list of the last
    /// eight let it fall off) — a worktree among them is still the app's to
    /// remove.
    pub(crate) closed: Mutex<HashSet<PathBuf>>,
    pub(crate) workspace: Mutex<Option<PathBuf>>,
    /// Held for the whole of adding or closing a folder: the registry, the
    /// active mark and the folder's index change together. Without it React's
    /// StrictMode double launch opened one folder's index twice, two first
    /// syncs writing one store, and a close racing an add left an index open
    /// for a folder no longer in the registry, or the reverse. Async: held
    /// across the index's open, which reads the store.
    pub(crate) folder_change: tokio::sync::Mutex<()>,
    /// "Always allow" answers, by the folder of the turn whose card was
    /// answered (F-8.5): a permission given in one's own project does not
    /// carry over to a stranger's repository open beside it. Only the two
    /// sets are read. Not persisted — a saved "never ask me" is a brake
    /// released a month ago and forgotten — and dropped with the folder
    /// (invariant 4). Locked after `open`, never before.
    pub(crate) allowed: Mutex<HashMap<PathBuf, ApprovalPolicy>>,
    /// Full access, per folder and chat: the chat it was turned on in keeps
    /// it, and no other chat's turns get it. It belongs to that chat and not
    /// to the app, and another chat's restore leaves it where it was turned
    /// on — switching tabs takes nothing away. Dropped when the folder closes
    /// and when that chat picks another mode. Not persisted — a saved "never
    /// ask me" is a brake released a month ago and forgotten.
    pub(crate) full_access: Mutex<HashSet<(PathBuf, Option<String>)>>,
    /// What the composer's panel says right now. Resident rather than sent
    /// with each turn for the same reason as the approval policy: a paused
    /// turn is resumed from a checkpoint that predates the choice, and a mode
    /// threaded through both entry points would have to be re-sent correctly
    /// by the caller at the one moment it is easiest to forget. Kept in the
    /// settings as well: this is the copy turns read, that is the one that
    /// outlives the app.
    pub(crate) mode: Mutex<PickedMode>,
    /// The helpers left running after their turn ended, which read their
    /// folders still. Set once the app is built, as a helper is started
    /// through the app's state.
    pub(crate) helpers: std::sync::OnceLock<Arc<crate::services::chat::llm_chat::background_helpers::BackgroundHelpers>>,
}

impl AgentState {
    /// The state a window starts with: the mode picked last, read here so a
    /// turn does not depend on the window having asked. Settings that cannot
    /// be read leave the default, which still asks before it writes.
    pub fn restored() -> Self {
        let mode = crate::infra::stores::settings_store::load().map(|s| s.conversation_mode).unwrap_or_default();
        Self { mode: Mutex::new(mode), ..Self::default() }
    }

    /// The handle `chat_id`'s turns are reached through, made on first ask.
    pub(crate) fn session(&self, chat_id: &str) -> Arc<SessionHandle> {
        let mut sessions = self.sessions.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        Arc::clone(sessions.entry(chat_id.to_string()).or_default())
    }

    /// Marks `chat_id`'s turn as running and hands back the guard that clears
    /// it. Refused when that chat's turn already runs or waits on its card —
    /// one chat, one owned history — and when `limit` turns run already.
    pub(crate) fn begin_running(&self, chat_id: &str, limit: u32, workspace: &std::path::Path) -> Result<RunningTurn, UiError> {
        self.begin_running_inner(chat_id, limit, workspace, false)
    }

    pub(crate) fn begin_resume(&self, chat_id: &str, limit: u32, workspace: &std::path::Path) -> Result<RunningTurn, UiError> {
        self.begin_running_inner(chat_id, limit, workspace, true)
    }

    pub(crate) fn begin_running_inner(&self, chat_id: &str, limit: u32, workspace: &std::path::Path, resume: bool) -> Result<RunningTurn, UiError> {
        // A hand-edited zero would refuse every turn; one always runs.
        let limit = limit.max(1);
        let _tree = crate::domain::chat::command_risk::git_tree_lock();
        let mut sessions = self.sessions.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let handle = Arc::clone(sessions.entry(chat_id.to_string()).or_default());
        if handle.is_running() {
            return Err(TurnBusy::Running.into());
        }
        if !resume && handle.is_paused() {
            return Err(TurnBusy::Waiting.into());
        }
        let running = sessions.values().filter(|s| s.is_running()).count() as u32;
        if running >= limit {
            return Err(TurnBusy::LimitReached { running }.into());
        }
        *handle.running_root.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(workspace.to_path_buf());
        handle.set_paused(None);
        Ok(RunningTurn(handle))
    }

    /// Titles of the other chats running in this checkout, live for the prompt's
    /// standing note and the command guard. A linked worktree is another checkout.
    pub(crate) fn parallel_chats(&self, chat_id: &str, workspace: &std::path::Path) -> Vec<String> {
        let sessions = self.sessions.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let running: Vec<String> = sessions
            .iter()
            .filter(|(id, session)| {
                id.as_str() != chat_id
                    && session.is_running()
                    && session.running_root.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).as_deref() == Some(workspace)
            })
            .map(|(id, _)| id.clone())
            .collect();
        drop(sessions);
        running.into_iter().map(|id| crate::infra::stores::chat_store::title(&id).ok().flatten().unwrap_or(id)).collect()
    }

    /// A chat is moved only when no turn of its own holds it — running, or
    /// paused on a card: a paused turn's journal was written in the folder
    /// the chat is leaving.
    pub(crate) fn ensure_chat_movable(&self, chat_id: &str) -> Result<(), UiError> {
        let session = self.session(chat_id);
        if session.is_running() || session.is_paused() {
            Err(crate::domain::chat::chat_record::ChatError::TurnRunning.into())
        } else {
            Ok(())
        }
    }

    /// The helpers left running after their turn ended, told once at startup.
    pub(crate) fn attach_helpers(&self, helpers: Arc<crate::services::chat::llm_chat::background_helpers::BackgroundHelpers>) {
        let _ = self.helpers.set(helpers);
    }

    /// A helper left running reads its folder as a turn does, so it holds it
    /// the same way; `around` is what the nested rule is for there.
    fn a_helper_holds(&self, root: &std::path::Path, around: bool) -> bool {
        self.helpers.get().is_some_and(|helpers| helpers.holds(root, around))
    }

    /// Automatic cleanup never removes a checkout another turn is still using.
    /// A turn holds its folder, the folders around it and the ones inside it:
    /// `/repo` and `/repo/packages/x` open together share files and one git
    /// index, and a checkout in one changes the tree under the other's turn.
    /// So does a helper left running.
    pub(crate) fn root_is_idle(&self, workspace: &std::path::Path) -> bool {
        !self.any_running(|running| running.starts_with(workspace) || workspace.starts_with(running)) && !self.a_helper_holds(workspace, true)
    }

    fn any_running(&self, holds: impl Fn(&std::path::Path) -> bool) -> bool {
        let sessions = self.sessions.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        sessions.values().any(|session| {
            session.running_root.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).as_deref().is_some_and(&holds)
        })
    }

    /// The folder's tree may change only when no turn runs in it, or in a
    /// folder around or inside it (F-8) — those share its files and git
    /// index. A turn in an unrelated folder does not hold this one.
    pub(crate) fn ensure_folder_idle(&self, root: &std::path::Path) -> Result<(), UiError> {
        if self.root_is_idle(root) {
            Ok(())
        } else {
            Err(WorkspaceError::FolderBusy.into())
        }
    }

    pub(crate) fn workspace(&self) -> Result<PathBuf, UiError> {
        self.workspace
            .lock()
            .map_err(|_| UiError::from(WorkspaceError::LockPoisoned { what: "workspace".into() }))?
            .clone()
            .ok_or_else(|| UiError::from(WorkspaceError::NoFolderOpen))
    }

    /// The open folders (F-8), the last added first.
    pub(crate) fn open_folders(&self) -> Vec<PathBuf> {
        self.open.lock().unwrap_or_else(PoisonError::into_inner).clone()
    }

    pub(crate) fn is_open(&self, root: &std::path::Path) -> bool {
        self.open.lock().unwrap_or_else(PoisonError::into_inner).iter().any(|open| open == root)
    }

    /// Makes `root` an open folder: first in recency, exactly once. Does not
    /// touch the active mark — that is `activate` in `commands::workspace::workspace`.
    pub(crate) fn register_open(&self, root: PathBuf) {
        let mut open = self.open.lock().unwrap_or_else(PoisonError::into_inner);
        open.retain(|known| *known != root);
        open.insert(0, root);
    }

    /// Keeps `root` known after it was closed: the recent list may not name
    /// it any more, and a worktree closed by hand is removed from there.
    pub(crate) fn remember_closed(&self, root: &std::path::Path) {
        self.closed.lock().unwrap_or_else(PoisonError::into_inner).insert(root.to_path_buf());
    }

    /// The folders closed this run, in no order.
    pub(crate) fn closed_folders(&self) -> Vec<PathBuf> {
        self.closed.lock().unwrap_or_else(PoisonError::into_inner).iter().cloned().collect()
    }

    /// Drops `root` from the open set unless a turn runs in it — checked and
    /// dropped under the registry's lock. A turn starting meanwhile marks
    /// itself running first and asks `is_open` after (`chat_start`), so one
    /// of the two sees the other: either this refuses, or the turn does —
    /// never a turn running in a folder already closed, its processes
    /// unstoppable. `false` when a turn holds it.
    pub(crate) fn unregister_if_idle(&self, root: &std::path::Path) -> bool {
        let mut open = self.open.lock().unwrap_or_else(PoisonError::into_inner);
        // Exactly this folder: closing stops only what is keyed by it, so a
        // turn in a folder inside or around it loses nothing.
        if self.any_running(|running| running == root) || self.a_helper_holds(root, false) {
            return false;
        }
        open.retain(|known| known != root);
        self.allowed.lock().unwrap_or_else(PoisonError::into_inner).remove(root);
        let mut full = self.full_access.lock().unwrap_or_else(PoisonError::into_inner);
        full.retain(|(folder, _)| folder != root);
        true
    }

    /// "Always allow `tool`" from a card of a turn in `root` — refused for a
    /// folder no longer open, which would otherwise get the answer back when
    /// opened again. Checked and written under the registry's lock, as a
    /// close removes the folder and its answers under it.
    pub(crate) fn allow_always(&self, root: &std::path::Path, tool: &str) -> Result<(), UiError> {
        let open = self.open.lock().unwrap_or_else(PoisonError::into_inner);
        if !open.iter().any(|known| known == root) && !crate::infra::stores::agent_chat_dir::is_session_dir(root) {
            return Err(WorkspaceError::NotOpen { path: root.display().to_string() }.into());
        }
        let mut allowed = self.allowed.lock().unwrap_or_else(PoisonError::into_inner);
        allowed.entry(root.to_path_buf()).or_default().allow_always(tool).map_err(UiError::from)
    }

    /// Drops what `allow_always` and full access remembered for a deleted
    /// chat's session directory, without touching the open-folder registry.
    pub(crate) fn forget_session_dir(&self, root: &std::path::Path) {
        self.allowed.lock().unwrap_or_else(PoisonError::into_inner).remove(root);
        self.full_access.lock().unwrap_or_else(PoisonError::into_inner).retain(|(folder, _)| folder != root);
    }

    /// Full access for turns in `root`, as chosen in `chat`. Refused for a
    /// folder no longer open, as "always allow" is: it would otherwise be
    /// waiting when the folder is opened again.
    pub(crate) fn grant_full_access(&self, root: &std::path::Path, chat: Option<&str>) -> Result<(), UiError> {
        let open = self.open.lock().unwrap_or_else(PoisonError::into_inner);
        if !open.iter().any(|known| known == root) {
            return Err(WorkspaceError::NotOpen { path: root.display().to_string() }.into());
        }
        self.full_access.lock().unwrap_or_else(PoisonError::into_inner).insert((root.to_path_buf(), chat.map(str::to_string)));
        Ok(())
    }

    /// Takes Full access back from `chat` (in `root` when there is one): the
    /// chat chose another mode. Another chat's grant is not this pick's to
    /// drop.
    pub(crate) fn revoke_full_access(&self, root: Option<&std::path::Path>, chat: Option<&str>) {
        let mut full = self.full_access.lock().unwrap_or_else(PoisonError::into_inner);
        full.retain(|(folder, owner)| {
            let same_chat = owner.as_deref() == chat;
            let same_folder = match root {
                Some(root) => folder == root,
                None => true,
            };
            !(same_chat && same_folder)
        });
    }

    /// Whether `chat` has Full access in `root`. Read only: another chat's
    /// restore asks its own question and takes nothing from this one.
    pub(crate) fn full_access_for(&self, root: &std::path::Path, chat: Option<&str>) -> bool {
        self.full_access.lock().unwrap_or_else(PoisonError::into_inner).iter().any(|(folder, owner)| folder == root && owner.as_deref() == chat)
    }

    /// A turn just admitted in `root` may run only while `root` is open:
    /// checked after `begin_running`, see `unregister_if_idle`.
    pub(crate) fn still_open(&self, root: &std::path::Path) -> Result<(), UiError> {
        match self.is_open(root) {
            true => Ok(()),
            false => Err(WorkspaceError::NotOpenForChat { path: root.display().to_string() }.into()),
        }
    }

    /// Admits a turn's working root: an open folder, or the app's own session
    /// directory for a folderless chat. Unlike `still_open` this never asks for
    /// the session directory to be in `open` — and `still_open`/`require_open`
    /// stay strict for everything that comes from the window.
    pub(crate) fn ensure_turn_root(&self, root: &std::path::Path) -> Result<(), UiError> {
        if self.is_open(root) || crate::infra::stores::agent_chat_dir::is_session_dir(root) {
            Ok(())
        } else {
            Err(WorkspaceError::NotOpenForChat { path: root.display().to_string() }.into())
        }
    }

    /// The one door a folder path from the window goes through before the
    /// backend acts on it (F-8, invariant 1): canonicalized — `..` and
    /// symlinks resolve to what they really point at — and accepted only as
    /// one of the open folders.
    pub(crate) fn require_open(&self, path: &str) -> Result<PathBuf, UiError> {
        let asked = crate::infra::paths::canonicalize_plain(std::path::Path::new(path))
            .map_err(|e| UiError::from(WorkspaceError::CannotUse { path: path.to_string(), reason: e.to_string() }))?;
        if self.is_open(&asked) {
            Ok(asked)
        } else {
            Err(WorkspaceError::NotOpen { path: path.to_string() }.into())
        }
    }

    /// The folder a window-scoped command acts on (F-8): `Some(path)` is
    /// canonicalized and accepted only as an open folder (invariant 1);
    /// `None` is Chat mode's "no folder".
    pub(crate) fn ui_workspace(&self, workspace: &Option<String>) -> Result<Option<PathBuf>, UiError> {
        workspace.as_ref().map(|path| self.require_open(path)).transpose()
    }

    #[cfg(test)]
    pub(crate) fn set_workspace_for_test(&self, workspace: PathBuf) {
        // The active folder is always one of the open ones (F-8).
        self.register_open(workspace.clone());
        *self.workspace.lock().unwrap() = Some(workspace);
    }

    /// The checkout this chat belongs to, not whichever folder is open now.
    /// An unsaved chat has no record yet: it is in the folder its first turn
    /// started in, and before that in the active one.
    pub(crate) fn chat_workspace(&self, chat_id: &str) -> Result<(PathBuf, Option<String>), UiError> {
        self.chat_workspace_in(chat_id, None, false)
    }

    /// As `chat_workspace`, with the folder the window shows the chat in
    /// (`typed_in`), for a chat with neither a record nor a started turn:
    /// the window's active folder may already be another one, which the
    /// backend made active while the message was on its way. A folder closed
    /// meanwhile is refused, like any folder from the window (invariant 1).
    /// With `folderless` a chat without a record works in its own session
    /// directory under `agent-chats` — `typed_in` must then be `None`, and the
    /// active project folder is never read. A saved chat always keeps the
    /// `workspace` of its record regardless of `folderless`.
    pub(crate) fn chat_workspace_in(&self, chat_id: &str, typed_in: Option<&str>, folderless: bool) -> Result<(PathBuf, Option<String>), UiError> {
        let record = match crate::infra::stores::chat_store::load(chat_id) {
            Ok(record) => Some(record),
            Err(crate::domain::chat::chat_record::ChatError::NotFound(_)) => None,
            Err(e) => return Err(e.into()),
        };
        let Some(record) = record else {
            if folderless {
                if let Some(typed) = typed_in {
                    return Err(WorkspaceError::CannotUse {
                        path: typed.to_string(),
                        reason: "a chat without a folder takes no folder path from the window".to_string(),
                    }
                    .into());
                }
                // A chat that already started in a project folder has pinned
                // `home` to it: switching it to a session directory would
                // disagree with `session.home` and `chat_workspace`.
                if let Some(home) = self.pinned_home(chat_id) {
                    if !crate::infra::stores::agent_chat_dir::is_session_path(&home) {
                        return Err(WorkspaceError::CannotUse {
                            path: home.display().to_string(),
                            reason: "a chat started in a folder cannot move into a session directory".to_string(),
                        }
                        .into());
                    }
                }
                let root = crate::infra::stores::agent_chat_dir::ensure(chat_id)?;
                return Ok((root, None));
            }
            // A started chat's home wins (its own session directory does not
            // live in `open` and is recreated if wiped); a project folder
            // closed since leaves the chat going on in the active folder —
            // the folder it was typed in is that closed one.
            let root = match (self.pinned_home(chat_id), typed_in) {
                (Some(home), _) if crate::infra::stores::agent_chat_dir::is_session_path(&home) => {
                    crate::infra::stores::agent_chat_dir::ensure(chat_id)?
                }
                (Some(home), _) if self.is_open(&home) => home,
                (Some(_), _) | (None, None) => self.workspace()?,
                (None, Some(folder)) => self.require_open(folder)?,
            };
            return Ok((root, None));
        };
        let path = std::path::Path::new(&record.workspace);
        if crate::infra::stores::agent_chat_dir::is_session_path(path) {
            if path.file_name() != Some(std::ffi::OsStr::new(chat_id)) {
                return Err(WorkspaceError::CannotUse {
                    path: record.workspace.clone(),
                    reason: "folder segment must equal the chat id".to_string(),
                }
                .into());
            }
            // A session slot resolves only to its own folder, never by following
            // a symlink put at `<agent-chats>/<chat_id>` into another chat's
            // directory or a project folder (`ensure` checks `canonical == dir`).
            let root = crate::infra::stores::agent_chat_dir::ensure(chat_id).map_err(|re| WorkspaceError::CannotOpen {
                path: record.workspace.clone(),
                reason: re.to_string(),
            })?;
            return Ok((root, record.worktree_base));
        }
        let root = match crate::infra::paths::canonicalize_plain(path) {
            Ok(root) => root,
            Err(e) => {
                return Err(crate::domain::workspace::workspace::WorkspaceError::CannotOpen {
                    path: record.workspace.clone(),
                    reason: e.to_string(),
                }
                .into());
            }
        };
        if !root.is_dir() {
            return Err(crate::domain::workspace::workspace::WorkspaceError::NotAFolder { path: record.workspace.clone() }.into());
        }
        Ok((root, record.worktree_base))
    }

    /// Where an unsaved chat's first turn started, open or not.
    fn pinned_home(&self, chat_id: &str) -> Option<PathBuf> {
        let sessions = self.sessions.lock().unwrap_or_else(PoisonError::into_inner);
        let handle = sessions.get(chat_id)?;
        let home = handle.home.lock().unwrap_or_else(PoisonError::into_inner).clone();
        home
    }

    /// Prompt measuring also works before any folder is open, as it did for
    /// an unsaved chat; a saved chat still reads only its own checkout.
    pub(crate) fn chat_prompt_workspace(&self, chat_id: &str, folderless: bool) -> Result<Option<PathBuf>, UiError> {
        match crate::infra::stores::chat_store::load(chat_id) {
            Ok(_) => self.chat_workspace(chat_id).map(|(root, _)| Some(root)),
            Err(crate::domain::chat::chat_record::ChatError::NotFound(_)) if folderless => {
                if let Some(home) = self.pinned_home(chat_id) {
                    if !crate::infra::stores::agent_chat_dir::is_session_path(&home) {
                        return Err(WorkspaceError::CannotUse {
                            path: home.display().to_string(),
                            reason: "a chat started in a folder cannot measure a session directory".to_string(),
                        }
                        .into());
                    }
                }
                Ok(Some(crate::infra::stores::agent_chat_dir::path_for(chat_id)?))
            }
            Err(crate::domain::chat::chat_record::ChatError::NotFound(_)) => {
                if let Some(home) = self.pinned_home(chat_id) {
                    if crate::infra::stores::agent_chat_dir::is_session_path(&home) {
                        // A session home that cannot be recreated (e.g. a symlink
                        // in its slot) is an error, never the active project.
                        return crate::infra::stores::agent_chat_dir::ensure(chat_id)
                            .map(Some)
                            .map_err(|e| UiError::from(e));
                    }
                    if self.is_open(&home) {
                        return Ok(Some(home));
                    }
                }
                Ok(self.workspace().ok())
            },
            Err(e) => Err(e.into()),
        }
    }

    pub(crate) fn picked(&self) -> PickedMode {
        // A poisoned lock loses the choice, not the turn.
        self.mode.lock().map_or(PickedMode::default(), |mode| *mode)
    }

    pub(crate) fn mode(&self) -> ConversationMode {
        self.picked().into()
    }

    /// The policy a turn of `chat` in `root` runs under: Ask or Auto as that
    /// chat's own memory says (`ApprovalMemory` — Ask is the exception
    /// written down, Auto what is not), "always allow" as given in that
    /// folder, and Full access as turned on in that chat. Never the chip of
    /// the tab that happens to be open: a running turn keeps its chat's mode
    /// while another chat is looked at. Full access is Auto and more, so the
    /// turn runs unattended under it. Settings that cannot be read leave the
    /// turn asking, which is the safe side.
    pub(crate) fn approval(&self, root: &std::path::Path, chat: Option<&str>) -> ApprovalPolicy {
        let (always_allowed, always_allowed_mcp) = {
            let allowed = self.allowed.lock().unwrap_or_else(PoisonError::into_inner);
            allowed.get(root).map(|here| (here.always_allowed.clone(), here.always_allowed_mcp.clone())).unwrap_or_default()
        };
        let auto = crate::infra::stores::settings_store::load()
            .map(|settings| settings.approval.is_auto(chat, &root.display().to_string()))
            .unwrap_or(false);
        let full = self.full_access_for(root, chat);
        ApprovalPolicy { always_allowed, always_allowed_mcp, skip_all: auto || full, full_access: full, ..ApprovalPolicy::default() }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::chat::turn::SteeringNote;
    use std::sync::atomic::Ordering;
    
    use crate::testing::temp_dir;
    use std::path::Path;

    /// "Always allow" works in a session directory without registering it as
    /// open, is kept per session folder in memory, and `forget_session_dir`
    /// drops its `allowed` and `full_access` without touching neighbours.
    #[test]
    fn allow_always_and_forget_session_dir_work_for_session_folder_only() {
        crate::testing::with_app_dir("agent-state-session-always", || {
            let state = state();
            let one = crate::infra::stores::agent_chat_dir::ensure("always-s-one").unwrap();
            let two = crate::infra::stores::agent_chat_dir::ensure("always-s-two").unwrap();
            let outside = crate::testing::temp_dir("always-outside-folder");

            state.allow_always(&one, "writeFile").unwrap();
            state.allow_always(&two, "editFile").unwrap();
            state.full_access.lock().unwrap_or_else(std::sync::PoisonError::into_inner).insert((one.clone(), Some("s-one".into())));
            assert_eq!(state.approval(&one, Some("s-one")).always_allowed.len(), 1);
            assert!(state.full_access_for(&one, Some("s-one")));

            // A non-open folder that is not a session directory is still refused.
            assert!(state.allow_always(&outside, "writeFile").is_err());
            // Full access for a session folder is still refused by grant_full_access.
            assert!(state.grant_full_access(&one, Some("s-one")).is_err());

            state.forget_session_dir(&one);
            assert!(state.approval(&one, Some("s-one")).always_allowed.is_empty(), "allowed for deleted session forgotten");
            assert!(!state.full_access_for(&one, Some("s-one")), "full_access for deleted session forgotten");
            assert_eq!(state.approval(&two, Some("s-two")).always_allowed.len(), 1, "sibling session's answers kept");
            assert!(!state.is_open(&one), "forget_session_dir touched no open-folder registry");
        });
    }

    /// Before the first turn an unsaved folderless draft's prompt workspace is
    /// its session folder (not the open project), while an ordinary draft's is
    /// the active project as before.
    #[test]
    fn chat_prompt_workspace_of_a_folderless_draft_is_its_session_dir() {
        crate::testing::with_app_dir("agent-state-prompt-ws-fl", || {
            let state = state();
            let proj = crate::infra::paths::canonicalize_plain(&crate::testing::temp_dir("prompt-ws-proj")).unwrap();
            state.set_workspace_for_test(proj.clone());
            state.register_open(proj.clone());

            let fl = state.chat_prompt_workspace("fl-ctx-draft", true).unwrap().unwrap();
            assert_eq!(fl.parent(), crate::infra::stores::agent_chat_dir::root_dir().ok().as_deref());
            assert_eq!(fl.file_name().and_then(|s| s.to_str()), Some("fl-ctx-draft"));
            assert_ne!(fl, proj);
            assert!(!fl.exists(), "prompt lookup did not create the session folder before first turn");
            assert_eq!(state.chat_prompt_workspace("proj-draft", false).unwrap(), Some(proj));

            // A draft already pinned in project P is not re-measured in a session folder.
            let (pinned, _) = state.chat_workspace_in("pinned-in-proj", None, false).unwrap();
            state.session("pinned-in-proj").home.lock().unwrap_or_else(std::sync::PoisonError::into_inner).get_or_insert_with(|| pinned.clone());
            assert!(state.chat_prompt_workspace("pinned-in-proj", true).is_err());
        });
    }

    #[test]
    fn a_saved_session_path_adopts_only_its_own_folder_never_a_sibling_or_symlink_target() {
        crate::testing::with_app_dir("agent-state-sym-record", || {
            let state = state();
            // Stored workspace names another session slot: the chat keeps its own.
            let other = crate::infra::stores::agent_chat_dir::ensure("c-other-slot").unwrap();
            crate::infra::stores::chat_store::save("c-own-slot", &other.display().to_string(), &[], &serde_json::json!([]), &[], None, None, None).unwrap();
            // A workspace naming another chat's segment is refused by the invariant.
            assert!(state.chat_workspace_in("c-own-slot", None, false).is_err(), "adopted a sibling's slot");

            #[cfg(unix)]
            {
                let proj = crate::infra::paths::canonicalize_plain(&crate::testing::temp_dir("c-sym-proj")).unwrap();
                state.register_open(proj.clone());
                let slot = crate::infra::stores::agent_chat_dir::ensure("c-sym-slot").unwrap();
                crate::infra::stores::chat_store::save("c-sym-slot", &slot.display().to_string(), &[], &serde_json::json!([]), &[], None, None, None).unwrap();
                std::fs::remove_dir(&slot).unwrap();
                std::os::unix::fs::symlink(&proj, &slot).unwrap();
                assert!(state.chat_workspace_in("c-sym-slot", None, false).is_err(), "symlink into a project was followed");
            }
        });
    }

    #[cfg(unix)]
    #[test]
    fn a_broken_session_home_of_an_unsaved_chat_is_an_error_not_the_active_project() {
        crate::testing::with_app_dir("agent-state-broken-home", || {
            let state = state();
            let proj = crate::infra::paths::canonicalize_plain(&crate::testing::temp_dir("broken-home-proj")).unwrap();
            state.set_workspace_for_test(proj.clone());
            state.register_open(proj.clone());

            let home = crate::infra::stores::agent_chat_dir::ensure("c-broken-home").unwrap();
            state.session("c-broken-home").home.lock().unwrap_or_else(std::sync::PoisonError::into_inner).get_or_insert_with(|| home.clone());
            assert_eq!(state.chat_prompt_workspace("c-broken-home", false).unwrap(), Some(home.clone()));

            let outside = crate::infra::paths::canonicalize_plain(&crate::testing::temp_dir("broken-home-outside")).unwrap();
            std::fs::remove_dir(&home).unwrap();
            std::os::unix::fs::symlink(&outside, &home).unwrap();
            assert!(state.chat_prompt_workspace("c-broken-home", false).is_err(), "symlink failure fell back to the project folder");
        });
    }

    /// The state is reachable without a running app, which is what keeps these
    /// checks about behaviour rather than about Tauri.
    fn state() -> Arc<AgentState> {
        Arc::new(AgentState::default())
    }

    fn next_prompt_turn(session: &SessionHandle, id: &str, events: &[ChatEventPayload]) {
        events.iter().for_each(|event| session.observe(event));
        let done = crate::domain::chat::turn::ChatDone { result: Default::default(), todos: Vec::new(), history: Vec::new(), limit_reached: None };
        session.end_turn(id.to_string(), &ChatStreamOutcome::Done(done));
    }

    fn said(text: &str) -> ChatEventPayload {
        ChatEventPayload::RoundCompleted { text: text.into(), reasoning: String::new(), truncated: false }
    }

    /// What a window holds of a chat is current only if no turn without a
    /// window was running when it loaded the chat, and none has started since.
    #[test]
    fn a_chat_loaded_as_a_turn_without_a_window_starts_is_stale() {
        let session = SessionHandle::default();
        assert!(!session.is_changed());

        let as_of = session.changed_count();
        session.see_changed(as_of, false);
        assert!(!session.is_changed(), "nothing of the sort has run");

        // A turn starts between the read and the load: the window was given
        // the record as it was before that turn.
        session.mark_changed();
        session.see_changed(as_of, false);
        assert!(session.is_changed(), "the window holds the chat as it was before that turn");

        // The turn is running while the chat is loaded: its work is not in the record yet.
        let as_of = session.changed_count();
        session.see_changed(as_of, true);
        assert!(session.is_changed());

        // Loaded again once it has ended.
        let as_of = session.changed_count();
        session.see_changed(as_of, false);
        assert!(!session.is_changed());
    }

    /// The turn ended, a window loaded the chat while its record was still to
    /// be written there — nothing running, the count already its own — and
    /// then the record took the turn. The mark the write leaves is what keeps
    /// that window's copy from being taken as current.
    #[test]
    fn a_load_that_missed_the_turns_write_is_not_current() {
        let session = SessionHandle::default();
        session.mark_changed();
        // The load, in that moment: it saw no turn running and its own count.
        session.see_changed(session.changed_count(), false);
        assert!(!session.is_changed());

        // The record now holds the turn.
        session.mark_changed();
        assert!(session.is_changed(), "the window's copy is older than the record it was given");
    }

    /// A late call for an older turn must not take the newer one's place in
    /// the journal, and a turn is journaled once.
    #[test]
    fn the_next_prompt_journal_takes_a_finished_turn_once_and_only_by_its_id() {
        let state = state();
        let session = state.session("c1");
        session.begin_turn(state.mode());
        next_prompt_turn(&session, "turn-2", &[said("ok")]);

        assert!(session.take_finished("turn-1").is_none());
        assert!(session.take_finished("turn-2").is_some(), "another turn's is left where it was");
        assert!(session.take_finished("turn-2").is_none());
    }

    /// A new turn starts from nothing, in the mode it starts in — and does
    /// not wipe the last one before the window has journaled it.
    #[test]
    fn a_new_turn_starts_the_next_prompt_signals_afresh() {
        let state = state();
        let session = state.session("c1");
        session.begin_turn(state.mode());
        next_prompt_turn(&session, "turn-1", &[said("first")]);
        *state.mode.lock().unwrap() = PickedMode::Analyst;
        session.begin_turn(state.mode());
        next_prompt_turn(&session, "turn-2", &[said("second")]);

        let input = session.take_finished("turn-2").expect("journaled").model_input("u", "");
        assert!(input.starts_with("<mode>ask"), "{input}");
        assert!(input.ends_with("<agent>second"), "{input}");
    }

    /// Each chat is reached through its own handle: one chat's stop says
    /// nothing to another's turn, a note waits in the queue it was typed at,
    /// and each chat journals its own finished turn.
    #[test]
    fn one_chats_turn_is_reached_without_touching_anothers() {
        let state = state();
        let one = state.session("c1");
        let other = state.session("c2");

        one.cancel.store(true, Ordering::SeqCst);
        assert!(one.cancel.load(Ordering::SeqCst));
        assert!(!other.cancel.load(Ordering::SeqCst), "the other chat's turn runs on");

        one.steering.push(SteeringNote::user("use the helper"));
        assert!(other.steering.take().is_empty(), "not the other chat's note");
        assert_eq!(one.steering.take().len(), 1);

        other.begin_turn(state.mode());
        next_prompt_turn(&other, "turn-1", &[said("done")]);
        assert!(one.take_finished("turn-1").is_none(), "not the one chat's turn to journal");
        assert!(other.take_finished("turn-1").is_some());
    }

    /// One chat, one turn; the limit counts across chats; a guard's drop
    /// frees its slot.
    #[test]
    fn a_chat_runs_one_turn_and_the_limit_counts_across_chats() {
        let state = state();
        let root = Path::new("/repo");
        let one = state.begin_running("c1", 3, root).expect("the first turn runs");
        let refused = state.begin_running("c1", 3, root).expect_err("the same chat refuses");
        assert!(refused.message.contains("already running"), "{refused}");

        let two = state.begin_running("c2", 2, root).expect("another chat's turn runs beside it");
        let over = state.begin_running("c3", 2, root).expect_err("the limit binds across chats");
        assert!(over.message.contains("limit"), "{over}");

        drop(one);
        state.begin_running("c3", 2, root).expect("a finished turn frees its slot");
        drop(two);

        // A hand-edited zero in the settings still lets one turn run.
        state.begin_running("c4", 0, root).expect("a zero limit still runs one");
    }

    #[test]
    fn turn_admission_waits_for_a_tree_mutation() {
        let state = state();
        let tree = crate::domain::chat::command_risk::git_tree_lock();
        let (admitted, wait) = std::sync::mpsc::channel();
        std::thread::scope(|threads| {
            threads.spawn(|| {
                let guard = state.begin_running("c1", 3, Path::new("/repo")).expect("turn runs after the mutation");
                admitted.send(()).unwrap();
                drop(guard);
            });
            assert!(wait.recv_timeout(std::time::Duration::from_millis(50)).is_err(), "admission crossed the tree lock");
            drop(tree);
            wait.recv_timeout(std::time::Duration::from_secs(1)).expect("admission resumes with the lock");
        });
    }

    #[test]
    fn parallel_chats_are_scoped_to_their_checkout() {
        let state = state();
        let root = Path::new("/repo");
        let linked = Path::new("/repo-worktree");
        let one = state.begin_running("c1", 3, root).expect("the first turn runs");
        let two = state.begin_running("c2", 3, root).expect("the second turn runs");
        let three = state.begin_running("c3", 3, linked).expect("a worktree turn runs");
        assert_eq!(state.parallel_chats("c1", root), vec!["c2"]);
        assert_eq!(state.parallel_chats("c3", linked), Vec::<String>::new());
        drop(two);
        assert_eq!(state.parallel_chats("c1", root), Vec::<String>::new());
        drop(one);
        drop(three);
    }

    #[test]
    fn a_folder_waits_only_for_its_own_turns() {
        let state = state();
        let here = Path::new("/repo");
        let there = Path::new("/other");
        state.ensure_folder_idle(here).expect("an idle folder can be switched");
        let running = state.begin_running("c1", 2, here).expect("the turn runs");
        let refused = state.ensure_folder_idle(here).expect_err("a running turn holds its folder");
        assert!(refused.message.contains("worktree"), "{refused}");
        state.ensure_folder_idle(there).expect("another folder is not held");
        drop(running);
        state.ensure_folder_idle(here).expect("the finished turn releases the folder");
    }

    /// A folder open inside another shares its files and git index: a turn
    /// in either holds both, and a sibling holds neither.
    #[test]
    fn a_turn_holds_the_folders_around_and_inside_it() {
        let state = state();
        let running = state.begin_running("c1", 2, Path::new("/repo/packages/x")).expect("the turn runs");
        state.ensure_folder_idle(Path::new("/repo")).expect_err("a checkout around the turn's folder waits");
        state.ensure_folder_idle(Path::new("/repo/packages/x/src")).expect_err("one inside it too");
        state.ensure_folder_idle(Path::new("/repo/packages/y")).expect("a sibling is not held");
        state.ensure_folder_idle(Path::new("/repo/packages/xy")).expect("a name that only starts the same is not inside");
        state.register_open(PathBuf::from("/repo"));
        assert!(state.unregister_if_idle(Path::new("/repo")), "closing the folder around it stops nothing of the turn's");
        drop(running);
    }

    /// A helper left running reads its folder after the turn that started it
    /// has ended: the folder cannot be switched or closed under it.
    #[test]
    fn a_folder_a_background_helper_reads_is_busy() {
        use crate::services::chat::llm_chat::background_helpers::BackgroundHelpers;
        let state = state();
        let helpers = std::sync::Arc::new(BackgroundHelpers::new(None));
        state.attach_helpers(std::sync::Arc::clone(&helpers));
        let held = helpers.hold(PathBuf::from("/repo"));
        state.ensure_folder_idle(Path::new("/repo")).expect_err("a helper reading it holds the folder");
        state.ensure_folder_idle(Path::new("/repo/packages/x")).expect_err("a folder inside it too");
        state.ensure_folder_idle(Path::new("/other")).expect("another folder is not held");
        state.register_open(PathBuf::from("/repo"));
        assert!(!state.unregister_if_idle(Path::new("/repo")), "nor can it be closed");
        drop(held);
        state.ensure_folder_idle(Path::new("/repo")).expect("and the finished helper releases it");
        assert!(state.unregister_if_idle(Path::new("/repo")));

        // Closing the folder around the helper's stops nothing of its own,
        // as with a turn.
        let inner = helpers.hold(PathBuf::from("/repo/packages/x"));
        state.register_open(PathBuf::from("/repo"));
        assert!(state.unregister_if_idle(Path::new("/repo")), "the folder around it closes");
        drop(inner);
    }

    /// The turn's thread dying with the guard frees the mark all the same —
    /// the Drop, not the happy path, is what the next start relies on.
    #[test]
    fn a_panicked_turn_frees_its_slot() {
        let state = state();
        let root = Path::new("/repo");
        let guard = state.begin_running("c1", 3, root).expect("the turn runs");
        std::thread::spawn(move || {
            let _guard = guard;
            panic!("the turn's thread died");
        })
        .join()
        .expect_err("the thread panicked");
        state.begin_running("c1", 3, root).expect("a panicked turn frees its slot");
    }

    #[test]
    fn a_turn_needs_a_folder_before_it_can_start() {
        let err = state().workspace().expect_err("nothing is open");
        assert!(err.message.contains("no folder"), "{err}");
    }

    #[test]
    fn opening_a_folder_canonicalizes_it_once() {
        let state = state();
        let root = temp_dir("cmd-workspace");
        std::fs::create_dir(root.join("inner")).unwrap();

        let spelled = format!("{}/inner/..", root.display());
        *state.workspace.lock().unwrap() = Some(
            PathBuf::from(&spelled)
                .canonicalize()
                .expect("canonicalizes"),
        );

        let opened = state.workspace().unwrap();
        assert!(!opened.to_string_lossy().contains(".."), "{opened:?}");
        assert!(opened.is_dir());
    }

    #[test]
    fn a_note_can_be_withdrawn_until_a_round_takes_it() {
        let state = state();
        let session = state.session("c1");
        let note = SteeringNote::user("actually, use the helper");
        let id = note.id.clone();
        session.steering.push(note);

        assert!(session.steering.cancel(&id));
        assert!(session.steering.take().is_empty());
        assert!(!session.steering.cancel(&id), "already gone");
    }

    /// A stop is remembered until a fresh turn clears it — that is what makes
    /// "stop while the approval card is showing" work, since the resumed turn
    /// reads the flag rather than being told again.
    #[test]
    fn a_stop_survives_until_the_next_fresh_turn() {
        let state = state();
        let session = state.session("c1");
        session.cancel.store(true, Ordering::SeqCst);
        assert!(session.cancel.load(Ordering::SeqCst));

        session.cancel.store(false, Ordering::SeqCst);
        assert!(!session.cancel.load(Ordering::SeqCst));
    }

    /// The registry holds each folder once, the last added first; closing
    /// removes only the named folder.
    #[test]
    fn open_folders_register_once_most_recent_first() {
        let state = state();
        let a = PathBuf::from("/a");
        let b = PathBuf::from("/b");
        state.register_open(a.clone());
        state.register_open(b.clone());
        state.register_open(a.clone());
        assert_eq!(state.open_folders(), vec![a.clone(), b.clone()]);

        assert!(state.unregister_if_idle(&b));
        assert!(state.unregister_if_idle(&b), "a folder that is not open is not an error");
        assert_eq!(state.open_folders(), vec![a]);
    }

    /// Invariant 1: a path from the window is canonicalized — over-qualified
    /// spellings, `..` and symlinks resolve to what they really point at —
    /// and accepted only as one of the open folders.
    #[test]
    fn require_open_resolves_spellings_and_rejects_what_is_not_open() {
        let state = state();
        let root = crate::infra::paths::canonicalize_plain(&temp_dir("require-open")).unwrap();
        state.register_open(root.clone());
        let shown = root.display().to_string();

        // Over-qualified spellings of the same folder: the same folder.
        assert_eq!(state.require_open(&format!("{shown}/.")).unwrap(), root);
        std::fs::create_dir(root.join("inner")).unwrap();
        assert_eq!(state.require_open(&format!("{shown}/inner/..")).unwrap(), root);

        // A symlink at the window's spelling resolves to the folder itself.
        #[cfg(unix)]
        {
            let links = temp_dir("require-open-links");
            std::os::unix::fs::symlink(&root, links.join("link")).unwrap();
            let spelled = links.join("link").display().to_string();
            assert_eq!(state.require_open(&spelled).unwrap(), root);
        }

        // What resolves outside the open set — a parent, another existing
        // folder, a path that does not exist — is refused, not acted on.
        let parent = root.parent().unwrap().to_path_buf();
        assert!(state.require_open(&parent.display().to_string()).is_err(), "the parent is not open");
        let other = crate::infra::paths::canonicalize_plain(&temp_dir("require-open-other")).unwrap();
        assert!(state.require_open(&other.display().to_string()).is_err(), "another existing folder is not open");
        assert!(state.require_open(&root.join("gone").display().to_string()).is_err(), "a missing path resolves nowhere");
    }

    /// `ui_workspace` is `require_open` for a window that may be in Chat
    /// mode: `Some` answers the folder or an error, `None` answers no folder.
    #[test]
    fn ui_workspace_accepts_only_open_folders_and_passes_none_through() {
        let state = state();
        assert_eq!(state.ui_workspace(&None), Ok(None));

        let root = crate::infra::paths::canonicalize_plain(&temp_dir("ui-workspace")).unwrap();
        state.register_open(root.clone());
        assert_eq!(state.ui_workspace(&Some(root.display().to_string())).unwrap(), Some(root.clone()));
        assert!(state.ui_workspace(&Some(root.join("elsewhere").display().to_string())).is_err());
    }

    /// A folderless chat's directory is admitted for turns, never into `open`,
    /// and never accepted from a window path by `require_open`/`ui_workspace`.
    #[test]
    fn folderless_session_dirs_are_admitted_for_turns_only() {
        crate::testing::with_app_dir("agent-state-folderless-root", || {
            let state = state();
            let project = crate::infra::paths::canonicalize_plain(&temp_dir("agent-state-folderless-proj")).unwrap();
            state.set_workspace_for_test(project.clone());
            let session = crate::infra::stores::agent_chat_dir::ensure("fl-turn").unwrap();

            assert!(state.ensure_turn_root(&project).is_ok(), "an open project is admitted");
            assert!(state.ensure_turn_root(&session).is_ok(), "a session dir is admitted");
            assert!(state.still_open(&session).is_err(), "still_open stays strict for non-open dirs");
            assert!(!state.is_open(&session));
            assert_eq!(state.open_folders(), vec![project.clone()], "the session dir is never registered in open");

            let shown = session.display().to_string();
            assert!(state.require_open(&shown).is_err(), "require_open refuses a session path from the window");
            assert!(state.ui_workspace(&Some(shown)).is_err(), "ui_workspace refuses a session path too");

            let closed = crate::infra::paths::canonicalize_plain(&temp_dir("agent-state-closed-proj")).unwrap();
            assert!(state.ensure_turn_root(&closed).is_err(), "a closed project dir is still refused");

            // Closing the project folder while a folderless turn runs touches neither its turn nor its root.
            let running = state.begin_running("fl-turn", 3, &session).unwrap();
            state.session("fl-turn").home.lock().unwrap().get_or_insert_with(|| session.clone());
            assert!(state.unregister_if_idle(&project), "the idle project closes");
            assert!(state.session("fl-turn").is_running(), "the folderless turn keeps running");
            assert!(state.ensure_turn_root(&session).is_ok());
            drop(running);
        });
    }

    /// `folderless` only applies to a chat without a record: it never drags an
    /// existing chat out of its recorded folder, and only session directories
    /// wiped from outside are recreated.
    #[test]
    fn folderless_never_moves_a_chat_and_recreates_only_session_dirs() {
        crate::testing::with_app_dir("agent-state-folderless-saved", || {
            let state = state();
            let project_a = crate::infra::paths::canonicalize_plain(&temp_dir("agent-state-proj-a")).unwrap();
            let project_b = crate::infra::paths::canonicalize_plain(&temp_dir("agent-state-proj-b")).unwrap();
            state.set_workspace_for_test(project_b.clone());

            // An unsaved folderless chat ignores the active project folder.
            let session = state.chat_workspace_in("fl-unsaved", None, true).unwrap().0;
            assert_eq!(session, crate::infra::stores::agent_chat_dir::ensure("fl-unsaved").unwrap());
            assert!(!session.starts_with(&project_b));

            // A folderless flag together with a window path is contradictory and refused.
            let shown_b = project_b.display().to_string();
            assert!(state.chat_workspace_in("fresh-fl", Some(&shown_b), true).is_err());

            // A saved project chat stays in its recorded folder even if `folderless: true` is sent.
            let project_record = project_a.display().to_string();
            crate::infra::stores::chat_store::save(
                "proj-chat", &project_record, &[crate::domain::llm::llm::LlmMessage::user("hi")], &serde_json::json!([]), &[], None, None, None,
            ).unwrap();
            assert_eq!(state.chat_workspace_in("proj-chat", None, true).unwrap().0, project_a);

            // A wiped project folder is not recreated behind the user's back.
            let wiped_project = temp_dir("agent-state-wiped-proj");
            let wiped_project = crate::infra::paths::canonicalize_plain(&wiped_project).unwrap();
            crate::infra::stores::chat_store::save(
                "wiped-proj-chat", &wiped_project.display().to_string(), &[crate::domain::llm::llm::LlmMessage::user("hi")], &serde_json::json!([]), &[], None, None, None,
            ).unwrap();
            std::fs::remove_dir_all(&wiped_project).unwrap();
            assert!(state.chat_workspace_in("wiped-proj-chat", None, false).is_err());
            assert!(!wiped_project.exists(), "a project folder is never auto-recreated");

            // A saved record pointing into agent-chats under another chat's id
            // does not silently swap onto this chat's own folder.
            let other_slot = crate::infra::stores::agent_chat_dir::ensure("other-slot").unwrap();
            crate::infra::stores::chat_store::save(
                "mismatched-id", &other_slot.display().to_string(), &[crate::domain::llm::llm::LlmMessage::user("hi")], &serde_json::json!([]), &[], None, None, None,
            ).unwrap();
            std::fs::remove_dir_all(&other_slot).unwrap();
            assert!(state.chat_workspace("mismatched-id").is_err(), "folder segment must equal the chat id");
            assert!(!other_slot.exists(), "another chat's slot is not recreated");

            // A wiped session folder of a saved folderless chat is recreated.
            let session_str = session.display().to_string();
            crate::infra::stores::chat_store::save(
                "fl-unsaved", &session_str, &[crate::domain::llm::llm::LlmMessage::user("hi")], &serde_json::json!([]), &[], None, None, None,
            ).unwrap();
            std::fs::remove_dir_all(&session).unwrap();
            assert_eq!(state.chat_workspace("fl-unsaved").unwrap().0, session);
            assert!(session.is_dir(), "the session folder was recreated");
        });
    }
}

//! The Changes tab: the open folder's staged and unstaged files, staging, and
//! committing. Off the IPC loop — a status of a large repository takes a while.
//!
//! The tab is told when to read again rather than asking on a timer. An edit
//! to the tree already arrives as the index's `syncStarted`; what that watcher
//! leaves out is `.git`, so a `git add` or a commit made in a terminal is
//! reported here, on [`GIT_EVENT`].

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Runtime, State};

use crate::commands::agents::agent_state::AgentState;
use crate::domain::workspace::git_branches::{BranchRef, CheckoutOutcome, WorktreeState};
use crate::domain::workspace::git_changes::{ChangeTotals, FileSide, FileView, GitChangesError, GitHistory, WorkingChanges};
use crate::infra::git::file_watcher::FileWatcher;
use crate::infra::stores::chat_store;
use crate::infra::git::git_branches;
use crate::infra::git::git_changes;
use crate::services::workspace::commit_message;
use crate::services::chat::llm_session;
use crate::domain::ui::ui_error::UiError;

/// The open folder's repository changed its index, HEAD or refs.
pub const GIT_EVENT: &str = "workspace-git:changed";

/// The folder it is about, the string `workspace_add` returned: an event from
/// the folder just left must not refresh the one opened after it.
#[derive(Clone, Serialize)]
struct GitChanged {
    root: String,
}

/// The watch on the open folder's `.git`. Replaced when another folder opens.
#[derive(Default)]
pub struct GitWatch(Mutex<Option<FileWatcher>>);

impl GitWatch {
    /// Watches nothing: the last open folder closed.
    pub fn stop(&self) {
        *self.0.lock().unwrap_or_else(PoisonError::into_inner) = None;
    }

    #[cfg(test)]
    pub fn is_watching(&self) -> bool {
        self.0.lock().unwrap_or_else(PoisonError::into_inner).is_some()
    }
}

/// Watches the repository `root` is in, in place of the previous folder's.
/// Outside a repository, or where it cannot be watched, nothing is reported —
/// the tab still reads again after its own actions and on tree edits.
pub fn watch_git<R: Runtime>(app: &AppHandle<R>, watch: &GitWatch, root: &Path, shown: String) {
    let mut current = watch.0.lock().unwrap_or_else(PoisonError::into_inner);
    *current = None;
    let Some(git_dir) = git_changes::git_dir(root) else { return };
    let app = app.clone();
    let started = FileWatcher::start(&git_dir, move || {
        let _ = app.emit(GIT_EVENT, GitChanged { root: shown.clone() });
    });
    match started {
        Ok(watcher) => *current = Some(watcher),
        Err(e) => eprintln!("{} is not watched, so git changes made elsewhere are not shown: {e}", git_dir.display()),
    }
}

async fn in_repo<T: Send + 'static, E: Into<UiError> + Send + 'static>(
    state: &AgentState,
    workspace: &Option<String>,
    op: impl FnOnce(PathBuf) -> Result<T, E> + Send + 'static,
) -> Result<T, UiError> {
    let root = state.ui_workspace(workspace)?.ok_or_else(|| UiError::from(crate::domain::workspace::workspace::WorkspaceError::NoFolderOpen))?;
    crate::commands::blocking(move || op(root)).await
}

#[tauri::command]
pub async fn git_changes(workspace: Option<String>, state: State<'_, Arc<AgentState>>) -> Result<WorkingChanges, UiError> {
    in_repo(&state, &workspace, |root| git_changes::changes(&root)).await
}

/// `None` outside a repository: an ordinary folder has nothing to count, and
/// the header shows nothing rather than an error.
#[tauri::command]
pub async fn git_totals(workspace: Option<String>, state: State<'_, Arc<AgentState>>) -> Result<Option<ChangeTotals>, UiError> {
    in_repo(&state, &workspace, |root| match git_changes::totals(&root) {
        Err(GitChangesError::NotARepository) => Ok(None),
        other => other.map(Some),
    })
    .await
}

#[tauri::command]
pub async fn git_stage(paths: Vec<String>, workspace: Option<String>, state: State<'_, Arc<AgentState>>) -> Result<(), UiError> {
    in_repo(&state, &workspace, move |root| git_changes::stage(&root, &paths)).await
}

#[tauri::command]
pub async fn git_unstage(paths: Vec<String>, workspace: Option<String>, state: State<'_, Arc<AgentState>>) -> Result<(), UiError> {
    in_repo(&state, &workspace, move |root| git_changes::unstage(&root, &paths)).await
}

/// The new commit's short id.
#[tauri::command]
pub async fn git_commit(message: String, workspace: Option<String>, state: State<'_, Arc<AgentState>>) -> Result<String, UiError> {
    in_repo(&state, &workspace, move |root| git_changes::commit(&root, &message)).await
}

/// A commit message for what is staged, written by the active provider's
/// model; `draft` is what the box already holds.
#[tauri::command]
pub async fn git_commit_message(draft: String, workspace: Option<String>, state: State<'_, Arc<AgentState>>) -> Result<String, UiError> {
    let root = state.ui_workspace(&workspace)?.ok_or_else(|| UiError::from(crate::domain::workspace::workspace::WorkspaceError::NoFolderOpen))?;
    // A request to the provider, which would freeze the IPC loop for its duration.
    tauri::async_runtime::spawn_blocking(move || {
        let session = llm_session::resolve(None).map_err(UiError::from)?;
        commit_message::generate(&session, &root, &draft).map_err(UiError::raw)
    })
    .await
    .map_err(UiError::raw)?
}

/// Where HEAD is and the newest `limit` commits, for the History tab.
#[tauri::command]
pub async fn git_history(limit: usize, workspace: Option<String>, state: State<'_, Arc<AgentState>>) -> Result<GitHistory, UiError> {
    in_repo(&state, &workspace, move |root| git_changes::history(&root, limit)).await
}

/// The two versions of a file the viewer diffs; see [`FileSide`] for which
/// and what `path` is relative to.
#[tauri::command]
pub async fn file_view(path: String, side: FileSide, workspace: Option<String>, state: State<'_, Arc<AgentState>>) -> Result<FileView, UiError> {
    in_repo(&state, &workspace, move |root| git_changes::file_view(&root, &path, side)).await
}

/// The branches a new chat can start on: local ones, then remote ones with
/// no local branch of that name.
#[tauri::command]
pub async fn git_branches(workspace: Option<String>, state: State<'_, Arc<AgentState>>) -> Result<Vec<BranchRef>, UiError> {
    in_repo(&state, &workspace, |root| git_branches::list(&root)).await
}

/// Switches the folder `workspace` names to `branch`, or says which files
/// stand in the way — it never overwrites them. A turn in that folder, or in
/// one around or inside it, holds it (F-8); one in an unrelated folder does not.
#[tauri::command]
pub async fn git_checkout(branch: String, workspace: Option<String>, state: State<'_, Arc<AgentState>>) -> Result<CheckoutOutcome, UiError> {
    let root = state.ui_workspace(&workspace)?.ok_or_else(|| UiError::from(crate::domain::workspace::workspace::WorkspaceError::NoFolderOpen))?;
    state.ensure_folder_idle(&root)?;
    crate::commands::blocking(move || git_branches::checkout(&root, &branch)).await
}

/// Starts a worktree on a new branch from `base`, in the app's directory, and
/// returns its folder for the window to open. The open folder is left as it is.
#[tauri::command]
pub async fn git_worktree_add(base: String, workspace: Option<String>, state: State<'_, Arc<AgentState>>) -> Result<String, UiError> {
    let worktrees = crate::infra::app_dir::ensure()?.join("worktrees");
    let stamp = chrono::Local::now().format("%m%d-%H%M").to_string();
    let path = in_repo(&state, &workspace, move |root| git_branches::add_worktree(&root, &base, &stamp, &worktrees)).await?;
    Ok(path.display().to_string())
}

/// A worktree as removing it would find it, and how many chats would go with
/// it — what the confirmation says before anything is done. Read while it may
/// still be open: the dialog comes before the close that lets its tabs go.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeCheck {
    #[serde(flatten)]
    state: WorktreeState,
    chats: usize,
}

/// `path` canonicalized as a folder the window knows: one it has open, one
/// it closed this run, or one on the recent list.
fn listed(path: &str, open: &[PathBuf], closed: &[PathBuf], recent: &[String]) -> Result<PathBuf, UiError> {
    // Plain (no `\\?\` on Windows): the target's chats are found and deleted
    // by the spelling they were saved under.
    let plain = crate::infra::paths::canonicalize_plain;
    let target = plain(Path::new(path)).map_err(|e| crate::domain::workspace::workspace::WorkspaceError::CannotOpen {
        path: path.to_string(),
        reason: e.to_string(),
    })?;
    let same = |folder: &Path| plain(folder).is_ok_and(|folder| folder == target);
    if open.iter().any(|folder| same(folder)) || closed.iter().any(|folder| same(folder)) || recent.iter().any(|folder| same(Path::new(folder))) {
        return Ok(target);
    }
    Err(crate::domain::workspace::git_branches::WorktreeError::NotOpened { path: path.to_string() }.into())
}

/// `path` as a worktree the window may remove: one it knows, and not open
/// (F-8) — its processes, terminals and watchers run in it until it is closed.
fn removable(path: &str, open: &[PathBuf], closed: &[PathBuf], recent: &[String]) -> Result<PathBuf, UiError> {
    let target = listed(path, open, closed, recent)?;
    let plain = crate::infra::paths::canonicalize_plain;
    if open.iter().any(|folder| plain(folder).is_ok_and(|folder| folder == target)) {
        return Err(crate::domain::workspace::git_branches::WorktreeError::StillOpen.into());
    }
    Ok(target)
}

fn removable_now(path: &str, state: &AgentState) -> Result<PathBuf, UiError> {
    removable(path, &state.open_folders(), &state.closed_folders(), &crate::infra::stores::recent_workspaces::load())
}

#[tauri::command]
pub async fn git_worktree_check(path: String, state: State<'_, Arc<AgentState>>) -> Result<WorktreeCheck, UiError> {
    let recent = crate::infra::stores::recent_workspaces::load();
    let target = listed(&path, &state.open_folders(), &state.closed_folders(), &recent)?;
    tauri::async_runtime::spawn_blocking(move || {
        let worktree = git_branches::worktree_state(&target).map_err(UiError::from)?;
        let chats = chat_store::list(&target.display().to_string()).map_err(UiError::from)?.len();
        Ok(WorktreeCheck { state: worktree, chats })
    })
    .await
    .map_err(UiError::raw)?
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeRemoved {
    /// The branch left behind for the commits only it has.
    branch_kept: Option<String>,
    chats_removed: usize,
}

/// Removes the worktree at `path` — one from the folder list, not the open
/// folder — and its chats.
#[tauri::command]
pub async fn git_worktree_remove(app: AppHandle, path: String, state: State<'_, Arc<AgentState>>) -> Result<WorktreeRemoved, UiError> {
    let target = removable_now(&path, &state)?;
    let removed = tauri::async_runtime::spawn_blocking(move || remove_with_chats(&target))
        .await
        .map_err(UiError::raw)??;
    crate::commands::pages::http::http_event_sink(&app)(crate::domain::pages::http_client::HttpChanged);
    Ok(removed)
}

/// The folder first: chats deleted for a worktree that then stayed would be
/// lost for nothing. Keyed by the same canonical spelling `workspace_add`
/// saved them under — `target` is already canonical.
fn remove_with_chats(target: &Path) -> Result<WorktreeRemoved, UiError> {
    let saved_under = target.display().to_string();
    let branch_kept = git_branches::remove_worktree(target).map_err(UiError::from)?;
    let chats = chat_store::delete_in(&saved_under)
        .map_err(|e| UiError::internal(format!("the worktree is removed, but its chats are not: {e}")))?;
    if let Err(e) = crate::services::pages::http_client::forget_drafts_of(&chats) {
        eprintln!("http: the drafts of deleted chats are kept: {e}");
    }
    Ok(WorktreeRemoved { branch_kept, chats_removed: chats.len() })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::temp_dir;
    use std::sync::mpsc;
    use std::time::Duration;
    use tauri::{Listener, Manager};

    #[test]
    fn staging_outside_the_tab_is_reported_with_the_folder() {
        let dir = temp_dir("git-watch");
        git2::Repository::init(&dir).unwrap();
        std::fs::write(dir.join("a.txt"), "a\n").unwrap();

        let app = tauri::test::mock_app();
        let (tx, rx) = mpsc::channel();
        app.handle().listen(GIT_EVENT, move |event| {
            let _ = tx.send(event.payload().to_string());
        });
        let watch = GitWatch::default();
        watch_git(app.handle(), &watch, &dir, "shown".into());

        git_changes::stage(&dir, &["a.txt".into()]).unwrap();
        assert_eq!(rx.recv_timeout(Duration::from_secs(5)).unwrap(), r#"{"root":"shown"}"#);
    }

    #[test]
    fn opening_a_folder_outside_a_repository_stops_the_previous_watch() {
        let app = tauri::test::mock_app();
        let watch = GitWatch::default();
        let repo = temp_dir("git-watch-repo");
        git2::Repository::init(&repo).unwrap();
        watch_git(app.handle(), &watch, &repo, "repo".into());
        assert!(watch.0.lock().unwrap().is_some());

        watch_git(app.handle(), &watch, &temp_dir("git-watch-plain"), "plain".into());
        assert!(watch.0.lock().unwrap().is_none());
    }

    #[test]
    fn a_removed_worktree_takes_its_chats_and_only_its_own() {
        crate::testing::with_app_dir("cmd-worktree-remove", || {
            let main = temp_dir("cmd-worktree-remove-main");
            let repo = git2::Repository::init(&main).unwrap();
            let tree = repo.find_tree(repo.index().unwrap().write_tree().unwrap()).unwrap();
            let sig = git2::Signature::now("T", "t@example.com").unwrap();
            repo.commit(Some("HEAD"), &sig, &sig, "c", &tree, &[]).unwrap();
            let head = repo.head().unwrap().shorthand().unwrap().to_string();
            let path = git_branches::add_worktree(&main, &head, "t", &temp_dir("cmd-worktree-remove-home")).unwrap();
            let shown = |dir: &Path| dir.canonicalize().unwrap().display().to_string();
            let save = |id: &str, folder: &str| {
                chat_store::save(id, folder, &[], &serde_json::json!([]), &[], None, None, None).unwrap();
            };
            save("in-worktree", &shown(&path));
            save("in-main", &shown(&main));
            use crate::domain::pages::http_draft::ScriptDraft;
            use crate::infra::http::http_collections::{drafts, save_draft};
            save_draft(ScriptDraft::of_chat("in-worktree")).unwrap();
            save_draft(ScriptDraft::of_chat("in-main")).unwrap();

            // Dirty: refused, and the chats stay with it.
            std::fs::write(path.join("new.txt"), "x").unwrap();
            assert!(remove_with_chats(&path.canonicalize().unwrap()).is_err());
            assert_eq!(chat_store::list(&shown(&path)).unwrap().len(), 1);

            std::fs::remove_file(path.join("new.txt")).unwrap();
            let saved_under = shown(&path);
            let removed = remove_with_chats(&path.canonicalize().unwrap()).unwrap();
            assert_eq!(removed, WorktreeRemoved { branch_kept: None, chats_removed: 1 });
            assert!(!path.exists());
            assert!(chat_store::list(&saved_under).unwrap().is_empty());
            assert_eq!(chat_store::list(&shown(&main)).unwrap().len(), 1);
            assert_eq!(drafts().unwrap(), [ScriptDraft::of_chat("in-main")], "the HTTP drafts of its chats go too");
        });
    }

    /// Reading a worktree is allowed while it is open — the dialog comes
    /// before the close — while removing it waits for that close.
    #[test]
    fn an_open_worktree_is_read_and_not_yet_removable() {
        let folder = temp_dir("cmd-listed-open");
        let open = vec![folder.clone()];
        let spelled = folder.join(".").display().to_string();
        let target = crate::infra::paths::canonicalize_plain(&folder).unwrap();

        assert_eq!(listed(&spelled, &open, &[], &[]).unwrap(), target);
        assert!(removable(&spelled, &open, &[], &[]).unwrap_err().message.contains("close it"));
        // Closed by the window just now, off the recent list: still its own to remove.
        assert_eq!(listed(&spelled, &[], &open, &[]).unwrap(), target);
        assert_eq!(removable(&spelled, &[], &open, &[]).unwrap(), target);
        let elsewhere = temp_dir("cmd-listed-open-elsewhere");
        assert!(listed(&elsewhere.display().to_string(), &open, &[], &[]).unwrap_err().message.contains("not a folder Kibo has opened"));
    }

    /// The path is the window's: only a folder from the list, and never one
    /// still open — active or not (F-8) — whatever spelling it arrives in.
    #[test]
    fn a_worktree_is_removable_only_from_the_list_and_not_while_open() {
        let listed = temp_dir("cmd-removable-listed");
        let recent = vec![listed.display().to_string()];
        let spelled = listed.join(".").display().to_string();

        assert_eq!(removable(&spelled, &[], &[], &recent).unwrap(), crate::infra::paths::canonicalize_plain(&listed).unwrap());
        assert!(removable(&spelled, &[listed.clone()], &[], &recent).unwrap_err().message.contains("close it"));
        // Open beside another folder, not the active one: still not removable.
        let other = temp_dir("cmd-removable-other");
        assert!(removable(&spelled, &[other, listed.clone()], &[], &recent).unwrap_err().message.contains("close it"));
        let elsewhere = temp_dir("cmd-removable-elsewhere");
        assert!(removable(&elsewhere.display().to_string(), &[], &[], &recent).unwrap_err().message.contains("not a folder Kibo has opened"));
        assert!(removable("/no/such/folder", &[], &[], &recent).is_err());
    }

    /// `src/lib/chat/chat.ts` listens on this name.
    #[test]
    fn the_channel_name_is_pinned() {
        assert_eq!(GIT_EVENT, "workspace-git:changed");
    }

    /// The folder a git command names goes through the registry (F-8,
    /// invariant 1): only an open folder — not whichever is active — and no
    /// folder is an error, not a silent fallback.
    #[test]
    fn a_git_command_acts_only_on_an_open_folder() {
        let state = AgentState::default();
        let root = crate::infra::paths::canonicalize_plain(&temp_dir("git-in-repo")).unwrap();
        state.register_open(root.clone());
        // Active is another folder: the answer must be the one named, not it.
        state.set_workspace_for_test(temp_dir("git-in-repo-active"));

        let seen = tauri::async_runtime::block_on(in_repo(&state, &Some(root.display().to_string()), |p| Ok::<_, UiError>(p))).unwrap();
        assert_eq!(seen, root);
        let elsewhere = temp_dir("git-in-repo-elsewhere");
        let err = tauri::async_runtime::block_on(in_repo(&state, &Some(elsewhere.display().to_string()), |p| Ok::<_, UiError>(p))).unwrap_err();
        assert!(err.message.contains("not an open folder"), "{err}");
        let err = tauri::async_runtime::block_on(in_repo(&state, &None, |p| Ok::<_, UiError>(p))).unwrap_err();
        assert!(err.message.contains("no folder is open"), "{err}");
    }

    /// A checkout is held only by a turn in its own folder (F-8), and a
    /// folder not open is refused before anything else.
    #[test]
    fn a_checkout_is_held_only_by_a_turn_in_its_folder() {
        let app = tauri::test::mock_app();
        let state = Arc::new(AgentState::default());
        let root = crate::infra::paths::canonicalize_plain(&temp_dir("git-checkout-root")).unwrap();
        state.register_open(root.clone());
        app.manage(Arc::clone(&state));
        let asked = Some(root.display().to_string());

        let other = crate::infra::paths::canonicalize_plain(&temp_dir("git-checkout-other")).unwrap();
        let guard = state.begin_running("c1", 3, &other).unwrap();
        // Reaches git (and fails there — not a repository), not the idle guard.
        let err = tauri::async_runtime::block_on(git_checkout("main".into(), asked.clone(), app.state())).unwrap_err();
        assert!(!err.message.contains("turn is running"), "{err}");
        drop(guard);

        let guard = state.begin_running("c2", 3, &root).unwrap();
        let err = tauri::async_runtime::block_on(git_checkout("main".into(), asked, app.state())).unwrap_err();
        assert!(err.message.contains("worktree"), "{err}");
        drop(guard);

        let err = tauri::async_runtime::block_on(git_checkout("main".into(), Some(other.display().to_string()), app.state())).unwrap_err();
        assert!(err.message.contains("not an open folder"), "{err}");
    }
}

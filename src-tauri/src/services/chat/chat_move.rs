//! Moving a chat to a worktree of its own, and going on with the work there.
//!
//! The window's press on the worktree offer comes here through two commands:
//! one makes the worktree and moves the chat's record into it, the other asks
//! the wake executor for the turn that goes on in the new place.

use crate::domain::workspace::git_branches::WorktreeError;
use crate::domain::ui::ui_error::UiError;
use crate::domain::agents::wake::Moved;
use crate::infra::app_dir;
use crate::infra::stores::chat_store;
use crate::infra::git::git_branches;
use crate::infra::git::git_head;
use crate::infra::paths;
use crate::services::agents::wake::Wake;

/// Moves one saved agent chat to a clean worktree from its current branch,
/// or from `base` when given. The source checkout and every other chat are
/// left exactly where they are. `chat_idle` says whether the chat has no turn
/// of its own that holds it — the session lives a layer outside.
pub fn move_to_worktree(id: &str, base: Option<&str>, chat_idle: &dyn Fn(&str) -> Result<(), UiError>) -> Result<String, UiError> {
    let record = chat_store::load(id).map_err(UiError::from)?;
    if record.role.is_some() {
        return Err(WorktreeError::NeedsAgent.into());
    }
    if record.worktree_base.is_some() {
        return Err(WorktreeError::AlreadyInOne.into());
    }
    // A folderless chat lives in its own session directory under agent-chats:
    // moving it to a worktree would take it out of that directory (and
    // relocate its record), even if the user ran `git init` inside it.
    if crate::infra::stores::agent_chat_dir::is_session_dir(std::path::Path::new(&record.workspace)) {
        return Err(crate::domain::workspace::workspace::WorkspaceError::CannotUse {
            path: record.workspace.clone(),
            reason: "a chat without a project folder cannot move to a worktree".to_string(),
        }
        .into());
    }
    chat_idle(id)?;
    let root = std::path::Path::new(&record.workspace).canonicalize().map_err(UiError::from)?;
    // By the folder too: a worktree opened as a folder (from the branch
    // menu) holds chats whose record never recorded a base.
    if git_branches::in_worktree(&root).map_err(UiError::from)? {
        return Err(WorktreeError::AlreadyInOne.into());
    }
    // The base the chat's record keeps: the local branch, made from the
    // remote one when only the remote has it — the name the worktree offer
    // checked before the button was shown, and the one the PR target and
    // the base sync resolve later.
    let base = match base.map(str::trim).filter(|base| !base.is_empty()) {
        Some(named) => git_branches::base_branch(&root, named).map_err(UiError::from)?,
        // Only a branch: a detached HEAD has no base to start from or to keep.
        None => git_head::checked_out_branch(&root).ok_or(WorktreeError::NoBranch)?,
    };
    let worktrees = app_dir::ensure()?.join("worktrees");
    let path = git_branches::add_agent_worktree(&root, &base, id, &worktrees).map_err(UiError::from)?;
    // A wake of the chat may have taken it while the worktree was being made:
    // the record must not move under a turn that started in the checkout.
    chat_idle(id)?;
    // Store the plain spelling `chat_workspace`, cleanup and later turns
    // read it back under (no `\\?\` on Windows).
    let shown = paths::canonicalize_plain(&path).map_err(UiError::from)?.display().to_string();
    chat_store::relocate(id, &shown, &base).map_err(UiError::from)?;
    Ok(shown)
}

/// Asks the app to go on with the work in the chat's new worktree. The press
/// that moved it was the user's, so the next turn starts at once, opening
/// with the note saying where the chat is now; a window takes it over as it
/// takes any woken turn, and the executor runs it without one when nobody
/// does. A chat that is not in a worktree has nothing to go on with, and
/// `chat_idle` refuses one a turn of its own already holds — its wake waits
/// in the queue instead.
pub fn continue_in_worktree(id: &str, wake: &Wake, chat_idle: &dyn Fn(&str) -> Result<(), UiError>) -> Result<(), UiError> {
    let record = chat_store::load(id).map_err(UiError::from)?;
    let Some(base) = record.worktree_base else {
        return Err(WorktreeError::NotInWorktree.into());
    };
    chat_idle(id)?;
    wake.moved(Moved { chat: id.to_string(), worktree: record.workspace, base });
    Ok(())
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_folderless_chat_cannot_move_to_a_worktree_even_after_git_init() {
        crate::testing::with_app_dir("chat-move-folderless-refused", || {
            let session = crate::infra::stores::agent_chat_dir::ensure("fl-worktree-ban").unwrap();
            git2::Repository::init(&session).unwrap();
            crate::infra::stores::chat_store::save(
                "fl-worktree-ban",
                &session.display().to_string(),
                &[crate::domain::llm::llm::LlmMessage::user("hi")],
                &serde_json::json!([]),
                &[],
                None,
                None,
                None,
            )
            .unwrap();

            // Refused before checking whether the chat is idle, before git calls.
            let idle = |_: &str| -> Result<(), crate::domain::ui::ui_error::UiError> {
                panic!("session folder refusal happened after chat_idle")
            };
            assert!(super::move_to_worktree("fl-worktree-ban", None, &idle).is_err());

            let record = crate::infra::stores::chat_store::load("fl-worktree-ban").unwrap();
            assert_eq!(record.workspace, session.display().to_string(), "workspace stayed in agent-chats");
            assert!(record.worktree_base.is_none());
            assert!(session.join(".git").exists());
        });
    }
}

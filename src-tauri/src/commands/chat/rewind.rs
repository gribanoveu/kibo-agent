//! Rewinding a chat's files to before a message — the window sends the
//! changes its blocks recorded; see `services::chat::rewind`. The agent's chat
//! rewinds the open folder; a Prototype chat its own folder, named by its id.

use std::path::PathBuf;
use std::sync::Arc;

use tauri::State;

use crate::domain::pages::prototype::PrototypeError;
use crate::domain::chat::rewind::{FileChange, FileRewind};
use crate::domain::chat::tools::ToolScope;
use crate::infra::prototype::prototype_store;
use crate::services::chat::rewind;
use crate::domain::ui::ui_error::UiError;

use crate::commands::blocking;
use crate::commands::agents::agent_state::AgentState;

/// The folder a rewind works in: the Prototype chat's when `chat_id` names
/// one, else the agent's open folder — asked only then, as a chat has none.
fn root(chat_id: Option<&str>, workspace: impl FnOnce() -> Result<PathBuf, UiError>) -> Result<PathBuf, UiError> {
    match chat_id {
        Some(id) => prototype_store::files_dir(id).map_err(UiError::from),
        None => workspace(),
    }
}

fn scope(state: &AgentState, chat_id: Option<&str>, agent_chat_id: Option<&str>, agent_folderless: bool) -> Result<ToolScope, UiError> {
    let workspace = || match agent_chat_id {
        Some(id) => state.chat_workspace_in(id, None, agent_folderless).map(|(root, _)| root),
        None => state.workspace(),
    };
    ToolScope::new(&root(chat_id, workspace)?).map_err(UiError::raw)
}

/// What a rewind would do, file by file. Touches nothing.
/// `agent_folderless` says an unsaved agent chat's own root is its session
/// directory (e.g. a branch before its first turn), not the window's folder.
#[tauri::command]
pub async fn rewind_preview(
    changes: Vec<FileChange>,
    chat_id: Option<String>,
    agent_chat_id: Option<String>,
    agent_folderless: Option<bool>,
    state: State<'_, Arc<AgentState>>,
) -> Result<Vec<FileRewind>, UiError> {
    let scope = scope(&state, chat_id.as_deref(), agent_chat_id.as_deref(), agent_folderless.unwrap_or(false))?;
    blocking(move || Ok::<_, UiError>(rewind::preview(&scope, &changes))).await
}

/// Does it, and says how each file went.
#[tauri::command]
pub async fn rewind_apply(
    changes: Vec<FileChange>,
    chat_id: Option<String>,
    agent_chat_id: Option<String>,
    agent_folderless: Option<bool>,
    state: State<'_, Arc<AgentState>>,
) -> Result<Vec<FileRewind>, UiError> {
    let scope = scope(&state, chat_id.as_deref(), agent_chat_id.as_deref(), agent_folderless.unwrap_or(false))?;
    blocking(move || apply(chat_id.as_deref(), &scope, &changes)).await
}

/// The rewind itself; a chat's folder is held against its turns and restores meanwhile.
fn apply(chat_id: Option<&str>, scope: &ToolScope, changes: &[FileChange]) -> Result<Vec<FileRewind>, PrototypeError> {
    let _claim = chat_id.map(crate::services::pages::prototype_versions::claim).transpose()?;
    Ok(rewind::apply(scope, changes))
}

#[cfg(test)]
mod prototype_tests {
    use super::*;

    /// A Prototype chat rewinds its own folder, and never asks for the agent's.
    #[test]
    fn a_chat_named_rewinds_its_own_folder_and_the_agent_its_open_one() {
        crate::testing::with_app_dir("rewind-root", || {
            let id = "1f3e5d7c-9b2a-4c6e-8d0f-2a4c6e8a0c2e";
            let asked = std::cell::Cell::new(false);
            let chat = root(Some(id), || {
                asked.set(true);
                Ok(PathBuf::from("/open/folder"))
            })
            .unwrap();
            assert!(chat.ends_with(std::path::Path::new("prototypes").join(id).join("files")), "{chat:?}");
            assert!(!asked.get());
            assert_eq!(root(None, || Ok(PathBuf::from("/open/folder"))).unwrap(), PathBuf::from("/open/folder"));
            assert!(root(Some("../x"), || Ok(PathBuf::new())).is_err());
        });
    }

    #[test]
    fn an_agent_chat_rewinds_its_saved_checkout_not_the_newly_open_one() {
        crate::testing::with_app_dir("rewind-agent-root", || {
            let own = crate::testing::temp_dir("rewind-agent-own");
            let other = crate::testing::temp_dir("rewind-agent-other");
            crate::infra::stores::chat_store::save("c1", &own.display().to_string(), &[crate::domain::llm::llm::LlmMessage::user("hi")], &serde_json::json!([]), &[], None, None, None).unwrap();
            let state = crate::commands::agents::agent_state::AgentState::default();
            state.set_workspace_for_test(other);

            let scope = scope(&state, None, Some("c1"), false).unwrap();
            assert_eq!(scope.root(), crate::infra::paths::canonicalize_plain(&own).unwrap());
        });
    }

    /// Rewind `preview`/`apply` of a folderless agent chat (no Prototype chat id,
    /// `agent_chat_id` = folderless chat) works in its session folder and never
    /// touches the same-named file in the open project folder.
    #[test]
    fn a_folderless_agent_chat_rewinds_its_session_folder_not_the_project() {
        use tauri::Manager;
        crate::testing::with_app_dir("rewind-folderless-session", || {
            let project = crate::infra::paths::canonicalize_plain(&crate::testing::temp_dir("rewind-fl-project")).unwrap();
            std::fs::write(project.join("shared.txt"), "project original").unwrap();
            let session = crate::infra::stores::agent_chat_dir::ensure("fl-rw-c1").unwrap();
            std::fs::write(session.join("shared.txt"), "session after").unwrap();
            crate::infra::stores::chat_store::save("fl-rw-c1", &session.display().to_string(), &[], &serde_json::json!([]), &[], None, None, None).unwrap();

            let state = Arc::new(AgentState::default());
            state.set_workspace_for_test(project.clone());
            state.register_open(project.clone());
            let app = tauri::test::mock_app();
            app.manage(Arc::clone(&state));

            let store = |text: &str| crate::domain::chat::rewind::FileState::Stored { hash: crate::infra::stores::file_history::keep(text.as_bytes()).unwrap() };
            let changes = vec![FileChange { path: "shared.txt".into(), before: store("session before"), after: store("session after") }];

            let preview = tauri::async_runtime::block_on(rewind_preview(changes.clone(), None, Some("fl-rw-c1".into()), Some(true), app.state())).unwrap();
            assert!(preview.iter().all(|f| f.skip.is_none()), "{preview:?}");
            assert_eq!(std::fs::read_to_string(session.join("shared.txt")).unwrap(), "session after", "preview touches nothing");

            let done = tauri::async_runtime::block_on(rewind_apply(changes, None, Some("fl-rw-c1".into()), Some(true), app.state())).unwrap();
            assert!(done.iter().all(|f| f.skip.is_none()), "{done:?}");
            assert_eq!(std::fs::read_to_string(session.join("shared.txt")).unwrap(), "session before");
            assert_eq!(std::fs::read_to_string(project.join("shared.txt")).unwrap(), "project original", "project folder untouched");
            assert!(!state.is_open(&session));
            assert!(state.is_open(&project));
        });
    }

    /// An unsaved branch of a folderless chat has neither a record in `chats`
    /// nor a pinned `home` yet: `agent_folderless` keeps its rewind in its
    /// session folder, never the window's open project.
    #[test]
    fn an_unsaved_folderless_branch_rewinds_its_session_dir_not_the_open_project() {
        use tauri::Manager;
        crate::testing::with_app_dir("rewind-fl-branch", || {
            let project = crate::infra::paths::canonicalize_plain(&crate::testing::temp_dir("rewind-fl-br-proj")).unwrap();
            std::fs::write(project.join("file.txt"), "project original").unwrap();
            let key = "fl-branch-key";
            let session = crate::infra::stores::agent_chat_dir::ensure(key).unwrap();
            std::fs::write(session.join("file.txt"), "session after").unwrap();
            // Neither a chat record nor pinned home for `key`.
            crate::infra::stores::chat_store::load(key).unwrap_err();

            let state = Arc::new(AgentState::default());
            state.set_workspace_for_test(project.clone());
            state.register_open(project.clone());
            let app = tauri::test::mock_app();
            app.manage(Arc::clone(&state));

            let store = |text: &str| crate::domain::chat::rewind::FileState::Stored { hash: crate::infra::stores::file_history::keep(text.as_bytes()).unwrap() };
            let changes = vec![FileChange { path: "file.txt".into(), before: store("session before"), after: store("session after") }];

            let preview = tauri::async_runtime::block_on(rewind_preview(changes.clone(), None, Some(key.into()), Some(true), app.state())).unwrap();
            assert!(preview.iter().all(|f| f.skip.is_none()), "{preview:?}");
            let done = tauri::async_runtime::block_on(rewind_apply(changes, None, Some(key.into()), Some(true), app.state())).unwrap();
            assert!(done.iter().all(|f| f.skip.is_none()), "{done:?}");
            assert_eq!(std::fs::read_to_string(session.join("file.txt")).unwrap(), "session before");
            assert_eq!(std::fs::read_to_string(project.join("file.txt")).unwrap(), "project original", "open project untouched");
        });
    }

    /// A chat's rewind waits for no turn: while one holds the folder it is
    /// refused, the files as they are; the agent's needs no hold.
    #[test]
    fn a_chats_rewind_is_refused_while_its_folder_is_held() {
        crate::testing::with_app_dir("rewind-held", || {
            let id = "8c0e2a4c-6e8a-4c0e-b2d4-6f8a0c2e4a6c";
            let files = prototype_store::files_dir(id).unwrap();
            let scope = ToolScope::new(&files).unwrap();
            let change = FileChange {
                path: "index.html".into(),
                before: crate::domain::chat::rewind::FileState::Absent,
                after: crate::domain::chat::rewind::FileState::Absent,
            };
            let turn = crate::services::pages::prototype_versions::claim(id).unwrap();
            assert!(matches!(apply(Some(id), &scope, &[change.clone()]), Err(PrototypeError::Busy)));
            assert!(apply(None, &scope, &[change.clone()]).is_ok());
            drop(turn);
            assert!(apply(Some(id), &scope, &[change]).is_ok());
        });
    }
}

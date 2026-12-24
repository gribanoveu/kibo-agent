//! The IPC boundary: thin `#[tauri::command]` functions, and the adapters that
//! turn the core's reports into Tauri events.
//!
//! Nothing here decides anything. A command validates what came across the
//! wire, calls one service, and hands the error over as `UiError` — a code and
//! its parameters, which the window translates (`docs/65`, LC-5).

use crate::domain::ui_error::UiError;

pub mod chat;
pub mod agent_state;
pub mod approval;
pub mod workspace;
pub mod chat_events;
pub mod plain_chat;
pub mod prototype;
pub mod artifacts;
pub mod settings;
pub mod chat_history;
pub mod workspace_events;
pub mod skills;
pub mod catalog;
pub mod folder_trust;
pub mod slash_commands;
pub mod tool_log;
pub mod metrics;
pub mod mcp;
pub mod hooks;
pub mod processes;
pub mod agents;
pub mod board;
pub mod dictation;
pub mod meeting;
pub mod kafka;
pub mod mongo;
pub mod kube_page;
pub mod pull_requests;
pub mod features;
pub mod keyboard_layout;
pub mod terminal;
pub mod git;
pub mod files;
pub mod http;
pub mod images;
pub mod rewind;
pub mod viewer;
pub mod wake;
pub mod updates;
pub mod frontend_log;

/// Runs `work` off the main thread, where a synchronous command runs: for one
/// that touches SQLite, git, the keychain, the user's files or the network
/// (AGENTS.md, IPC conventions).
pub(crate) async fn blocking<T, E>(work: impl FnOnce() -> Result<T, E> + Send + 'static) -> Result<T, UiError>
where
    T: Send + 'static,
    E: Into<UiError> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| UiError::internal(format!("the command's thread failed: {e}")))?
        .map_err(|e| e.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A command's thread dying is the app's own failure, not the user's text:
    /// it travels as `internal`, which the window says in its own words.
    #[test]
    fn a_thread_that_dies_is_an_internal_failure() {
        let refused = tauri::async_runtime::block_on(blocking::<(), UiError>(|| panic!("the thread dies")));
        let error = refused.expect_err("a dead thread is a failure");
        assert_eq!(error.code, "internal");
        assert!(error.message.contains("the command's thread failed"), "{}", error.message);
    }
}

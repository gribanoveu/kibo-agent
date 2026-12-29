//! The IPC boundary: thin `#[tauri::command]` functions, and the adapters that
//! turn the core's reports into Tauri events.
//!
//! Nothing here decides anything. A command validates what came across the
//! wire, calls one service, and hands the error over as `UiError` — a code and
//! its parameters, which the window translates (`docs/65`, LC-5).

use crate::domain::ui::ui_error::UiError;

pub mod chat;
pub mod workspace;
pub mod agents;
pub mod pages;
pub mod window;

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

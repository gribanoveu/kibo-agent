//! What a turn may do without asking: the approval policy, Ask / Auto / Full
//! access and its memory, and the conversation mode.

use std::sync::Arc;

use tauri::State;

use crate::domain::chat::conversation_mode::PickedMode;
use crate::domain::ui::settings::RememberScope;
use crate::domain::chat::tools::ApprovalMode;
use crate::domain::ui::ui_error::UiError;
use crate::domain::workspace::workspace::WorkspaceError;

use crate::commands::agents::agent_state::AgentState;

/// "Always allow this tool", from an approval card of a turn in `chat_id`.
/// Holds in that chat's folder only (F-8.5) — found the way the resume finds
/// it, so the answer and the turn it lets through agree — and lasts while the
/// folder stays open and the app runs, no longer. Async: the chat's folder
/// is read from its saved record.
#[tauri::command]
pub async fn approval_always_allow(tool: String, chat_id: String, state: State<'_, Arc<AgentState>>) -> Result<(), UiError> {
    let state = Arc::clone(&state);
    crate::commands::blocking(move || {
        let (root, _) = state.chat_workspace(&chat_id)?;
        state.allow_always(&root, &tool)
    })
    .await
}

/// What the conversation is for: everything, or answering only. Takes effect
/// from the next turn, and never retroactively — a turn already paused on an
/// approval card runs the calls the user decided on.
#[tauri::command]
pub fn chat_set_mode(
    mode: PickedMode,
    state: State<'_, Arc<AgentState>>,
) -> Result<(), UiError> {
    set_mode(&state, mode)
}

/// Written first: a choice that cannot be kept is refused whole, and the chip,
/// which moves when this says yes, never shows what the backend is not doing.
fn set_mode(state: &AgentState, mode: PickedMode) -> Result<(), UiError> {
    crate::infra::stores::settings_store::update(|s| s.conversation_mode = mode).map_err(UiError::from)?;
    *state.mode.lock().map_err(|_| "mode lock poisoned".to_string())? = mode;
    Ok(())
}

/// The mode turns run in now, for the composer's panel when the window opens.
#[tauri::command]
pub fn chat_mode(state: State<'_, Arc<AgentState>>) -> PickedMode {
    state.picked()
}

/// The composer's chip: which of Ask, Auto and Full access the turns run in.
/// Takes effect at once — the running turn reads the policy again at its
/// next decision (`llm_chat::Turn::policy`). Async: a chat's folder is read
/// from the chat store.
#[tauri::command]
pub async fn approval_set_mode(
    mode: ApprovalMode,
    chat_id: Option<String>,
    folderless: bool,
    state: State<'_, Arc<AgentState>>,
) -> Result<(), UiError> {
    let state = Arc::clone(&state);
    crate::commands::blocking(move || set_approval_mode(&state, mode, chat_id.as_deref(), folderless)).await
}

/// Full access belongs to a chat in a folder — there is something there to
/// lose — is kept by that chat across a switch to another one, and is
/// remembered nowhere; Ask and Auto are remembered as before.
pub(crate) fn set_approval_mode(state: &AgentState, mode: ApprovalMode, chat_id: Option<&str>, folderless: bool) -> Result<(), UiError> {
    let folder = auto_folder(state, chat_id, folderless)?;
    if mode == ApprovalMode::Full {
        let root = folder.ok_or(WorkspaceError::NoFolderOpen)?;
        return state.grant_full_access(&root, chat_id);
    }
    // A mode picked here takes Full access back from this chat and from no
    // other: the chip on another tab is that chat's.
    state.revoke_full_access(folder.as_deref(), chat_id);
    // Remembered at once: a settings file that cannot be read costs the
    // memory, not the choice made for this turn. No folder, nothing to
    // remember it for.
    let Some(folder) = folder else { return Ok(()) };
    crate::infra::stores::settings_store::update(|s| s.approval.set_auto(chat_id, &folder.display().to_string(), mode == ApprovalMode::Auto))
        .map_err(UiError::from)?;
    Ok(())
}

/// Auto is keyed by (chat, folder), and the folder is the chat's own: a chat
/// never leaves its checkout (F-8), so the choice must not follow whichever
/// folder the window happens to show. A folder-scope choice (`None` chat)
/// keys on the open folder (or on nothing when `folderless` is true); with
/// `folderless` true a contradiction of the chat's pinned home is an error.
fn auto_folder(state: &AgentState, chat_id: Option<&str>, folderless: bool) -> Result<Option<std::path::PathBuf>, UiError> {
    match chat_id {
        // folderless=true contradicting a chat's pinned project home must fail,
        // never look like a choice made for no folder. `chat_prompt_workspace`
        // answers without creating the folder on disk: merely opening and
        // abandoning a draft leaves no empty orphan folder behind.
        Some(id) if folderless => state.chat_prompt_workspace(id, true),
        Some(id) => Ok(state.chat_workspace_in(id, None, false).ok().map(|(root, _)| root)),
        None if folderless => Ok(None),
        None => Ok(state.workspace().ok()),
    }
}

/// Puts back what was chosen for this chat, or for the open folder, and says
/// what it is. Auto when nothing was — a new chat starts there — and Ask only
/// where it was left in Ask or no folder is open. Full access is never put
/// back from memory: it lives in the chat it was turned on in, until that
/// chat picks another mode, the folder closes or the app ends. Asking about
/// another chat leaves it there.
#[tauri::command]
pub async fn approval_restore(
    chat_id: Option<String>,
    folderless: bool,
    state: State<'_, Arc<AgentState>>,
) -> Result<ApprovalMode, UiError> {
    let state = Arc::clone(&state);
    crate::commands::blocking(move || restore_approval_mode(&state, chat_id.as_deref(), folderless)).await
}

fn restore_approval_mode(state: &AgentState, chat_id: Option<&str>, folderless: bool) -> Result<ApprovalMode, UiError> {
    let settings = crate::infra::stores::settings_store::load().map_err(UiError::from)?;
    let folder = auto_folder(state, chat_id, folderless)?;
    let auto = folder.as_ref().is_some_and(|folder| settings.approval.is_auto(chat_id, &folder.display().to_string()));
    // Full access belongs to its chat and keeps Auto on for that chat's turns
    // for as long as it is on: a mode comes as a whole.
    let full = folder.as_deref().is_some_and(|folder| state.full_access_for(folder, chat_id));
    Ok(if full {
        ApprovalMode::Full
    } else if auto {
        ApprovalMode::Auto
    } else {
        ApprovalMode::Ask
    })
}

#[tauri::command]
pub fn approval_remember_get() -> Result<RememberScope, UiError> {
    Ok(crate::infra::stores::settings_store::load().map_err(UiError::from)?.approval.remember)
}

/// Refuses on settings it cannot read, rather than saving defaults over them.
#[tauri::command]
pub fn approval_remember_set(remember: RememberScope) -> Result<(), UiError> {
    crate::infra::stores::settings_store::update(|s| s.approval.remember = remember).map_err(UiError::from)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::chat::conversation_mode::ConversationMode;
    use crate::domain::chat::tools::ToolName;
    use crate::testing::temp_dir;
    

    /// The state is reachable without a running app, which is what keeps these
    /// checks about behaviour rather than about Tauri.
    fn state() -> Arc<AgentState> {
        Arc::new(AgentState::default())
    }

    /// An analyst opens the app as they left it; the next window is the next
    /// `restored`.
    #[test]
    fn the_mode_picked_outlives_the_window() {
        crate::testing::with_app_dir("chat-mode-kept", || {
            assert_eq!(AgentState::restored().picked(), PickedMode::Agent, "nothing picked yet");
            std::fs::write(crate::infra::stores::settings_store::path().unwrap(), "{}").unwrap();
            assert_eq!(AgentState::restored().picked(), PickedMode::Agent, "a file from before the choice");
            let state = state();
            set_mode(&state, PickedMode::Analyst).unwrap();
            assert_eq!(state.mode(), ConversationMode::Analyst);
            assert_eq!(AgentState::restored().mode(), ConversationMode::Analyst);
        });
    }

    /// Settings that cannot be read back to change refuse the choice: the
    /// backend stays where the chip stays. So at the start, a window opens in Agent.
    #[test]
    fn a_choice_that_cannot_be_kept_is_not_made() {
        crate::testing::with_app_dir("chat-mode-unwritable", || {
            let state = state();
            set_mode(&state, PickedMode::Analyst).unwrap();
            std::fs::write(crate::infra::stores::settings_store::path().unwrap(), "not json").unwrap();
            assert!(set_mode(&state, PickedMode::Agent).is_err());
            assert_eq!(state.picked(), PickedMode::Analyst);
            assert_eq!(AgentState::restored().picked(), PickedMode::Agent);
        });
    }

    /// Auto is what a chat runs in unless it was left in Ask; that choice is
    /// remembered for the chat or for the folder, and put back from there; the
    /// turns of that chat read it there, never the chip of another tab. A chat
    /// carries its id from the first pick, before its first save.
    #[test]
    fn ask_or_auto_is_remembered_and_put_back() {
        crate::testing::with_app_dir("cmd-approval-memory", || {
            let state = state();
            // No folder: there is nothing to remember the choice for.
            set_approval_mode(&state, ApprovalMode::Ask, Some("c0"), false).unwrap();
            assert_eq!(restore_approval_mode(&state, Some("c0"), false).unwrap(), ApprovalMode::Ask, "no folder asks");

            let folder = temp_dir("cmd-approval-folder").canonicalize().unwrap();
            *state.workspace.lock().unwrap() = Some(folder.clone());
            let skip_all = |chat: &str| state.approval(&folder, Some(chat)).skip_all;
            assert_eq!(restore_approval_mode(&state, Some("c1"), false).unwrap(), ApprovalMode::Auto, "a chat with nothing chosen runs in Auto");
            assert!(skip_all("c1"));
            set_approval_mode(&state, ApprovalMode::Ask, Some("c1"), false).unwrap();
            assert_eq!(restore_approval_mode(&state, Some("c1"), false).unwrap(), ApprovalMode::Ask);
            assert!(!skip_all("c1"), "the chat left in Ask asks, and its turns read that");
            assert_eq!(restore_approval_mode(&state, Some("c2"), false).unwrap(), ApprovalMode::Auto, "another chat runs in Auto");
            assert!(skip_all("c2"), "and its turns do not ask because c1 was left there");

            // A new chat has its id before its first save, and is remembered
            // under it.
            set_approval_mode(&state, ApprovalMode::Ask, Some("c3"), false).unwrap();
            assert_eq!(restore_approval_mode(&state, Some("c3"), false).unwrap(), ApprovalMode::Ask, "an unsaved chat keeps Ask under its own id");
            assert!(!skip_all("c3"));
            set_approval_mode(&state, ApprovalMode::Auto, Some("c3"), false).unwrap();
            assert_eq!(restore_approval_mode(&state, Some("c3"), false).unwrap(), ApprovalMode::Auto, "and Auto leaves no trace");
            assert!(skip_all("c3"));

            // Per repository, one choice for every chat, a new one included.
            let mut settings = crate::infra::stores::settings_store::load().unwrap();
            settings.approval.remember = RememberScope::Repository;
            crate::infra::stores::settings_store::save(&settings).unwrap();
            assert_eq!(restore_approval_mode(&state, Some("c1"), false).unwrap(), ApprovalMode::Auto, "the chat's choice is not the folder's");
            assert!(skip_all("c1"));
            set_approval_mode(&state, ApprovalMode::Ask, Some("c1"), false).unwrap();
            assert_eq!(restore_approval_mode(&state, None, false).unwrap(), ApprovalMode::Ask);
            assert_eq!(restore_approval_mode(&state, Some("c5"), false).unwrap(), ApprovalMode::Ask, "every chat of the folder asks, saved or not");
            assert!(!skip_all("c5"), "and a turn of a chat never saved reads the folder's Ask");

            // Settings that cannot be read ask, which is the safe side.
            std::fs::write(crate::infra::stores::settings_store::path().unwrap(), "not json").unwrap();
            assert!(!skip_all("c2"), "unreadable settings ask");
        });
    }

    /// Full access belongs to the chat it was turned on in and to that chat's
    /// folder, is remembered nowhere, and is kept when you look at another
    /// chat and come back. It goes when that chat picks another mode or the
    /// folder closes.
    #[test]
    fn full_access_belongs_to_one_chat_and_survives_a_tab_switch() {
        crate::testing::with_app_dir("cmd-approval-full", || {
            let state = state();
            let plain = |label| crate::infra::paths::canonicalize_plain(&temp_dir(label)).unwrap();
            let (a, b) = (plain("cmd-approval-full-a"), plain("cmd-approval-full-b"));
            let saved = |id: &str, root: &std::path::Path| {
                crate::infra::stores::chat_store::save(id, &root.display().to_string(), &[], &serde_json::json!([]), &[], None, None, None).unwrap()
            };
            let mode = |root: &std::path::Path, chat: &str| {
                let policy = state.approval(root, Some(chat));
                (policy.full_access, policy.skip_all)
            };
            let remembered = || crate::infra::stores::settings_store::load().unwrap().approval;

            // No folder to lose: refused whole, and nothing changes.
            assert_eq!(set_approval_mode(&state, ApprovalMode::Full, None, false).unwrap_err().code, "workspace.no_folder_open");
            assert!(!state.approval(&a, Some("in-a")).full_access);

            state.set_workspace_for_test(a.clone());
            state.register_open(b.clone());
            saved("in-a", &a);
            saved("in-a2", &a);
            saved("in-b", &b);
            set_approval_mode(&state, ApprovalMode::Auto, Some("in-a"), false).unwrap();
            let before = remembered();

            set_approval_mode(&state, ApprovalMode::Full, Some("in-a"), false).unwrap();
            assert_eq!(mode(&a, "in-a"), (true, true));
            assert_eq!(mode(&a, "in-a2"), (false, true), "another chat of the same folder still asks about what cannot be undone");
            assert_eq!(mode(&b, "in-b"), (false, true), "and so does the other folder's");
            assert_eq!(remembered(), before, "Full access is remembered nowhere");

            // Its own chat comes back to it; another chat does not get it,
            // and asking about that chat takes nothing away.
            assert_eq!(restore_approval_mode(&state, Some("in-a"), false).unwrap(), ApprovalMode::Full, "its own chat keeps it");
            assert_eq!(restore_approval_mode(&state, Some("in-a2"), false).unwrap(), ApprovalMode::Auto, "another chat of the same folder runs in Auto");
            assert_eq!(mode(&a, "in-a2"), (false, true), "and its turns are not under Full");
            assert_eq!(mode(&a, "in-a"), (true, true), "which is the first chat's still: looking at another tab does not take it away");
            assert_eq!(restore_approval_mode(&state, Some("in-b"), false).unwrap(), ApprovalMode::Auto, "a chat of another folder runs in Auto too");
            assert_eq!(mode(&a, "in-a"), (true, true), "and leaves it where it was turned on");

            // Another chat left in Ask asks on its own turns; Full access
            // keeps its own chat's turns unattended all the same.
            set_approval_mode(&state, ApprovalMode::Ask, Some("in-a2"), false).unwrap();
            assert_eq!(restore_approval_mode(&state, Some("in-a2"), false).unwrap(), ApprovalMode::Ask);
            assert_eq!(mode(&a, "in-a"), (true, true), "its own chat runs on without asking");
            assert_eq!(mode(&a, "in-a2"), (false, false), "the chat left in Ask asks");
            // Full access over a chat left in Ask: Full is Auto and more, so
            // the chat stops asking all the same.
            set_approval_mode(&state, ApprovalMode::Full, Some("in-a2"), false).unwrap();
            assert_eq!(mode(&a, "in-a2"), (true, true), "Full over Ask runs unattended, though the memory still says Ask");
            set_approval_mode(&state, ApprovalMode::Auto, Some("in-a2"), false).unwrap();

            // A mode picked in its own chat takes it away.
            set_approval_mode(&state, ApprovalMode::Auto, Some("in-a"), false).unwrap();
            assert_eq!(mode(&a, "in-a"), (false, true));
            assert_eq!(restore_approval_mode(&state, Some("in-a"), false).unwrap(), ApprovalMode::Auto, "Auto is remembered as it always was");

            // A grant made with no chat named is no chat's.
            set_approval_mode(&state, ApprovalMode::Full, None, false).unwrap();
            assert_eq!(mode(&a, "in-a"), (false, true), "a turn with a chat of the folder is not under it");
            assert!(!state.approval(&b, None).full_access, "nor is the other folder's");
            assert_eq!(restore_approval_mode(&state, Some("in-a"), false).unwrap(), ApprovalMode::Auto);
            set_approval_mode(&state, ApprovalMode::Auto, None, false).unwrap();

            // Closing the folder forgets it, and a closed folder takes none.
            set_approval_mode(&state, ApprovalMode::Full, Some("in-a"), false).unwrap();
            assert!(state.unregister_if_idle(&a));
            assert_eq!(mode(&a, "in-a"), (false, true), "closing the folder forgot it");
            assert!(set_approval_mode(&state, ApprovalMode::Full, Some("in-a"), false).is_err());
            state.register_open(a.clone());
        });
    }

    /// The chip's mode arrives as the word the menu shows.
    #[test]
    fn the_command_takes_the_mode_as_the_chip_spells_it() {
        use tauri::Manager;
        assert_eq!(serde_json::from_str::<ApprovalMode>("\"ask\"").unwrap(), ApprovalMode::Ask);
        assert_eq!(serde_json::from_str::<ApprovalMode>("\"auto\"").unwrap(), ApprovalMode::Auto);
        assert_eq!(serde_json::from_str::<ApprovalMode>("\"full\"").unwrap(), ApprovalMode::Full);
        crate::testing::with_app_dir("approval-mode-cmd", || {
            let state = state();
            let root = crate::infra::paths::canonicalize_plain(&temp_dir("approval-mode-cmd-folder")).unwrap();
            state.set_workspace_for_test(root.clone());
            let app = tauri::test::mock_app();
            app.manage(Arc::clone(&state));

            tauri::async_runtime::block_on(approval_set_mode(ApprovalMode::Full, None, false, app.state())).unwrap();

            assert!(state.approval(&root, None).full_access);
        });
    }

    /// A saved chat's Ask is kept under the chat's own folder, not the one
    /// the window has active (F-8): per repository, it is that repository's.
    #[test]
    fn a_saved_chats_ask_is_kept_under_its_own_folder() {
        crate::testing::with_app_dir("cmd-approval-chat-folder", || {
            let state = state();
            let plain = |label| crate::infra::paths::canonicalize_plain(&temp_dir(label)).unwrap();
            let (home, active) = (plain("cmd-approval-home"), plain("cmd-approval-active"));
            crate::infra::stores::chat_store::save("saved", &home.display().to_string(), &[], &serde_json::json!([]), &[], None, None, None)
                .unwrap();
            state.set_workspace_for_test(active.clone());
            crate::infra::stores::settings_store::update(|s| s.approval.remember = RememberScope::Repository).unwrap();

            set_approval_mode(&state, ApprovalMode::Ask, Some("saved"), false).unwrap();

            let approval = crate::infra::stores::settings_store::load().unwrap().approval;
            assert!(!approval.is_auto(None, &home.display().to_string()), "kept under the chat's folder");
            assert!(approval.is_auto(None, &active.display().to_string()), "not under the active one");
            assert_eq!(restore_approval_mode(&state, None, false).unwrap(), ApprovalMode::Auto, "the active folder runs in Auto");
            assert_eq!(restore_approval_mode(&state, Some("saved"), false).unwrap(), ApprovalMode::Ask);
        });
    }

    /// Ask/Auto chosen before a folderless chat's first turn keys on its
    /// session directory (never the open project `P`): project `P`'s folder
    /// memory is untouched and `restore` reads the choice back. Full refused.
    #[test]
    fn folderless_auto_before_first_turn_is_keyed_by_session_dir_not_open_project() {
        crate::testing::with_app_dir("folderless-auto-pick", || {
            let state = state();
            let proj = crate::infra::paths::canonicalize_plain(&temp_dir("folderless-auto-proj")).unwrap();
            state.set_workspace_for_test(proj.clone());
            state.register_open(proj.clone());

            // Repository scope keys memory by the folder path; project P is left in Ask.
            crate::infra::stores::settings_store::update(|s| s.approval.remember = RememberScope::Repository).unwrap();
            set_approval_mode(&state, ApprovalMode::Ask, Some("proj-chat"), false).unwrap();
            assert_eq!(restore_approval_mode(&state, Some("proj-chat"), false).unwrap(), ApprovalMode::Ask);

            // New folderless chat picks Ask before any turn: recorded under session root, not P.
            set_approval_mode(&state, ApprovalMode::Ask, Some("fl-auto-new"), true).unwrap();
            let session = crate::infra::stores::agent_chat_dir::ensure("fl-auto-new").unwrap();
            let approval = crate::infra::stores::settings_store::load().unwrap().approval;
            assert!(!approval.is_auto(Some("fl-auto-new"), &session.display().to_string()), "Ask stored under session root");
            assert_eq!(restore_approval_mode(&state, Some("fl-auto-new"), true).unwrap(), ApprovalMode::Ask);
            assert_eq!(restore_approval_mode(&state, Some("proj-chat"), false).unwrap(), ApprovalMode::Ask, "project P still Ask");

            // Switching that folderless chat to Auto clears session root from ask_folders
            // and leaves project P's Ask entry in place.
            set_approval_mode(&state, ApprovalMode::Auto, Some("fl-auto-new"), true).unwrap();
            let approval = crate::infra::stores::settings_store::load().unwrap().approval;
            assert!(approval.is_auto(Some("fl-auto-new"), &session.display().to_string()), "Auto for session root");
            assert!(approval.ask_folders.contains(&proj.display().to_string()), "project P's ask_folders entry was kept");
            assert_eq!(restore_approval_mode(&state, Some("fl-auto-new"), true).unwrap(), ApprovalMode::Auto);
            assert_eq!(restore_approval_mode(&state, Some("proj-chat"), false).unwrap(), ApprovalMode::Ask, "project P's Ask untouched by folderless Auto");

            // Full is refused for a session folder; picking a mode made no chat row or open folder.
            assert!(set_approval_mode(&state, ApprovalMode::Full, Some("fl-auto-new"), true).is_err());
            assert!(!state.full_access_for(&session, Some("fl-auto-new")));
            assert!(crate::infra::stores::chat_store::load("fl-auto-new").is_err(), "picking Auto created no chat row");
            assert!(!state.is_open(&session), "session root did not enter the open-folder registry");

            // A chat already started (home pinned) in project P given folderless: true
            // fails honestly and changes neither its mode nor its Full access.
            let (pinned_p, _) = state.chat_workspace_in("proj-pinned", None, false).unwrap();
            state.session("proj-pinned").home.lock().unwrap_or_else(std::sync::PoisonError::into_inner).get_or_insert_with(|| pinned_p.clone());
            state.grant_full_access(&proj, Some("proj-pinned")).unwrap();
            assert!(set_approval_mode(&state, ApprovalMode::Ask, Some("proj-pinned"), true).is_err());
            assert!(state.full_access_for(&proj, Some("proj-pinned")), "rejected pick did not revoke project Full access");
            assert!(restore_approval_mode(&state, Some("proj-pinned"), true).is_err());
            assert_eq!(restore_approval_mode(&state, Some("proj-pinned"), false).unwrap(), ApprovalMode::Full);

            // folderless: true with chat_id: None never touches the open project.
            let before = crate::infra::stores::settings_store::load().unwrap().approval.ask_folders;
            set_approval_mode(&state, ApprovalMode::Ask, None, true).unwrap();
            assert_eq!(crate::infra::stores::settings_store::load().unwrap().approval.ask_folders, before);
            assert!(set_approval_mode(&state, ApprovalMode::Full, None, true).is_err());
        });
    }

    /// Merely opening a folderless draft restores its mode without putting an
    /// empty session folder on disk; choosing Auto before the first turn keys
    /// memory on the session path the first turn will use.
    #[test]
    fn restoring_or_picking_mode_of_an_unstarted_folderless_draft_creates_no_folder() {
        crate::testing::with_app_dir("folderless-approval-no-dir", || {
            let state = state();
            let proj = crate::infra::paths::canonicalize_plain(&temp_dir("folderless-approval-proj")).unwrap();
            state.set_workspace_for_test(proj.clone());
            state.register_open(proj.clone());

            let expected = crate::infra::stores::agent_chat_dir::path_for("fl-lazy-draft").unwrap();
            assert!(!expected.exists());
            set_approval_mode(&state, ApprovalMode::Ask, Some("fl-lazy-draft"), true).unwrap();
            assert!(!expected.exists(), "picking Ask for a draft created its session folder");
            assert_eq!(restore_approval_mode(&state, Some("fl-lazy-draft"), true).unwrap(), ApprovalMode::Ask);
            assert!(!expected.exists(), "restore of a draft created its session folder");

            set_approval_mode(&state, ApprovalMode::Auto, Some("fl-lazy-draft"), true).unwrap();
            assert!(!expected.exists(), "picking Auto for a draft created its session folder");
            assert_eq!(restore_approval_mode(&state, Some("fl-lazy-draft"), true).unwrap(), ApprovalMode::Auto);

            // When the first turn creates the folder, its path and key are the same.
            let real = crate::infra::stores::agent_chat_dir::ensure("fl-lazy-draft").unwrap();
            assert_eq!(real, expected);
            assert_eq!(restore_approval_mode(&state, Some("fl-lazy-draft"), true).unwrap(), ApprovalMode::Auto);
        });
    }

    /// The card's third button. It lasts for the session and is not written
    /// anywhere — a saved "never ask me" is a brake nobody remembers releasing.
    #[test]
    fn always_allow_widens_the_policy_for_that_tool_only() {
        crate::testing::with_app_dir("always-allow-one", || {
            let state = state();
            let root = crate::infra::paths::canonicalize_plain(&temp_dir("always-allow-one")).unwrap();
            state.register_open(root.clone());
            state.allow_always(&root, "writeFile").unwrap();
            // The folder asks: under Auto every call would pass anyway and
            // the sets would say nothing.
            crate::infra::stores::settings_store::update(|s| {
                s.approval.remember = RememberScope::Repository;
                s.approval.ask_folders = vec![root.display().to_string()];
            })
            .unwrap();

            let policy = state.approval(&root, None);
            assert!(!policy.requires_approval(ToolName::WriteFile, true));
            assert!(policy.requires_approval(ToolName::Delete, true));
        });
    }

    /// F-8.5: "always allow" given in A does not take B's card away; closing
    /// A forgets A's answers, and a card answered for a folder no longer open
    /// gives nothing to it when it comes back.
    #[test]
    fn always_allow_holds_in_its_folder_only_and_closes_with_it() {
        crate::testing::with_app_dir("always-allow-two-folders", || {
            let state = state();
            let (a, b) = (
                crate::infra::paths::canonicalize_plain(&temp_dir("always-allow-a")).unwrap(),
                crate::infra::paths::canonicalize_plain(&temp_dir("always-allow-b")).unwrap(),
            );
            state.register_open(a.clone());
            state.register_open(b.clone());
            state.allow_always(&a, "writeFile").unwrap();
            state.allow_always(&a, "mcp__github__create_issue").unwrap();
            // Both folders ask, so what "always allow" widens shows.
            crate::infra::stores::settings_store::update(|s| {
                s.approval.remember = RememberScope::Repository;
                s.approval.ask_folders = vec![a.display().to_string(), b.display().to_string()];
            })
            .unwrap();

            let (in_a, in_b) = (state.approval(&a, None), state.approval(&b, None));
            assert!(!in_a.requires_approval(ToolName::WriteFile, true));
            assert!(in_a.always_allowed_mcp.contains("mcp__github__create_issue"));
            assert!(in_b.requires_approval(ToolName::WriteFile, true), "B's card still shows");
            assert!(in_b.always_allowed_mcp.is_empty());

            assert!(state.unregister_if_idle(&a));
            state.register_open(a.clone());
            assert!(state.approval(&a, None).requires_approval(ToolName::WriteFile, true), "closing A forgot it");

            assert!(state.unregister_if_idle(&a));
            assert!(state.allow_always(&a, "writeFile").is_err(), "a closed folder takes no answer");
            state.register_open(a.clone());
            assert!(state.approval(&a, None).always_allowed.is_empty());
        });
    }

    /// The command finds the folder by the chat, as the resume does: an
    /// unsaved chat's card answers for the folder it runs in.
    #[test]
    fn the_command_allows_in_the_chats_folder() {
        use tauri::Manager;
        crate::testing::with_app_dir("always-allow-cmd", || {
            let state = state();
            let plain = |label| crate::infra::paths::canonicalize_plain(&temp_dir(label)).unwrap();
            let (a, b) = (plain("always-allow-cmd-a"), plain("always-allow-cmd-b"));
            state.register_open(b.clone());
            state.set_workspace_for_test(a.clone());
            // Both ask, so "always allow" is what decides the cards.
            crate::infra::stores::settings_store::update(|s| {
                s.approval.remember = RememberScope::Repository;
                s.approval.ask_folders = vec![a.display().to_string(), b.display().to_string()];
            })
            .unwrap();
            let app = tauri::test::mock_app();
            app.manage(Arc::clone(&state));

            tauri::async_runtime::block_on(approval_always_allow("writeFile".into(), "unsaved".into(), app.state())).unwrap();

            assert!(!state.approval(&a, None).requires_approval(ToolName::WriteFile, true));
            assert!(state.approval(&b, None).requires_approval(ToolName::WriteFile, true));

            // A saved chat of B, answered while A is the active folder.
            crate::infra::stores::chat_store::save("in-b", &b.display().to_string(), &[], &serde_json::json!([]), &[], None, None, None).unwrap();
            tauri::async_runtime::block_on(approval_always_allow("delete".into(), "in-b".into(), app.state())).unwrap();
            assert!(!state.approval(&b, None).requires_approval(ToolName::Delete, true), "B's chat answers for B");
            assert!(state.approval(&a, None).requires_approval(ToolName::Delete, true), "not for the active folder");
        });
    }
}

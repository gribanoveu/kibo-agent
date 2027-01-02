#[cfg(test)]
mod architecture;
#[cfg(test)]
mod rtk_catalog;
pub mod commands;
pub mod domain;
pub mod infra;
pub mod meeting_sidecar;
pub mod dictation_sidecar;
#[cfg(test)]
mod data_policy;
#[cfg(test)]
mod testing;
pub mod services;
#[cfg(debug_assertions)]
mod prototype_probe;
mod sync;
#[cfg(target_os = "macos")]
mod menu;
#[cfg(target_os = "macos")]
mod tray;
#[cfg(target_os = "macos")]
mod window_frame;

/// What of the window comes back. Not the frame: that is the config's
/// (tauri.macos.conf.json swaps it), and a restored one would outlive every
/// change to it. On macOS not the size and position either: the plugin keeps
/// them in pixels, which a second display at another scale halves or doubles
/// — `window_frame` keeps them there instead.
#[cfg(desktop)]
fn window_state() -> tauri_plugin_window_state::StateFlags {
    use tauri_plugin_window_state::StateFlags;
    let flags = StateFlags::all() & !StateFlags::DECORATIONS;
    #[cfg(target_os = "macos")]
    let flags = flags & !(StateFlags::SIZE | StateFlags::POSITION);
    flags
}

/// Brings the main window up — making it, from the config's entry
/// (`"create": false` there), when Markdown files opened without it.
pub(crate) fn open_main<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    use tauri::Manager;
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        return;
    }
    let Some(config) = app.config().app.windows.iter().find(|w| w.label == "main") else {
        eprintln!("the config has no main window");
        return;
    };
    match tauri::WebviewWindowBuilder::from_config(app, config).and_then(|b| b.build()) {
        #[cfg(target_os = "macos")]
        Ok(window) => window_frame::restore(&window),
        #[cfg(not(target_os = "macos"))]
        Ok(_) => {}
        Err(e) => eprintln!("the main window did not open: {e}"),
    }
}

/// A launch's Markdown files open each in a viewer; a launch without any
/// brings the main window up.
fn open_launch(app: &tauri::AppHandle, files: Vec<std::path::PathBuf>) {
    if files.is_empty() {
        open_main(app);
    } else {
        commands::window::viewer::open(app, files);
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // The backend's own failures, before anything can make one: a panic goes
    // to a stderr a release build does not keep, and an `internal` failure of
    // a command is shown once and forgotten.
    infra::stores::log_store::install_panic_hook();
    domain::ui::ui_error::report_internal_with(infra::stores::log_store::record_internal);
    // `{{$randomEmail}}` and the rest of Postman's dynamic variables, by Postman's own code.
    domain::pages::http_client::make_dynamic_with(infra::http::postman_dynamic::make);
    let builder = commands::agents::meeting::register(commands::agents::prototype::register(tauri::Builder::default()));
    // First, as the plugin requires: plugins start in the order they were
    // added, and a second launch must be turned away before anything else
    // comes up — the index, the MCP servers.
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
        let files = commands::window::viewer::markdown_args(argv.into_iter().map(Into::into), std::path::Path::new(&cwd));
        open_launch(app, files);
    }));
    // Applied when the window is created — so the window opens where it was,
    // not at the config's size and then jumping. The main window only: a
    // Markdown viewer's label is new each time.
    #[cfg(desktop)]
    let builder = builder.plugin(
        tauri_plugin_window_state::Builder::default()
            .with_state_flags(window_state())
            .with_filter(|label| label == "main")
            .build(),
    );
    // The plugin writes the file only on a clean exit. `tauri dev` restarting
    // after a rebuild, a Ctrl+C, a crash: none is one, and the window came back
    // at whatever size the last clean exit saw. Leaving the window — for the
    // editor or the terminal that is about to restart it — and closing it
    // write it too.
    // True while Quit is closing the app: the close button hides the window
    // in the menu bar instead (docs/93).
    #[cfg(target_os = "macos")]
    let builder = builder.manage(tray::Quitting::default());
    #[cfg(desktop)]
    let builder = builder.on_window_event(|window, event| {
        use tauri::Manager;
        use tauri_plugin_window_state::AppHandleExt;
        if window.label() != "main" {
            return;
        }
        // Its message box is gone, and a viewer can keep the app alive: the
        // microphone would stay open with nobody to tell and no Stop to press,
        // and the Kubernetes page's watch would keep asking the cluster with
        // no page to show it in.
        if matches!(event, tauri::WindowEvent::Destroyed) {
            window.state::<std::sync::Arc<services::chat::dictation::Dictation>>().cancel();
            window.state::<commands::pages::kube_page::LogStreams>().stop();
            window.state::<std::sync::Arc<services::pages::kube_page::Following>>().stop();
        }
        if matches!(event, tauri::WindowEvent::Focused(false) | tauri::WindowEvent::CloseRequested { .. }) {
            if let Err(e) = window.app_handle().save_window_state(window_state()) {
                eprintln!("window size and position not saved: {e}");
            }
            #[cfg(target_os = "macos")]
            if let Err(e) = window_frame::save(window) {
                eprintln!("window size and position not saved: {e}");
            }
        }
    });
    #[cfg(target_os = "macos")]
    let builder = builder.menu(menu::build).on_menu_event(|app, event| {
        use tauri::Manager;
        if event.id() == tray::OPEN {
            open_main(app);
            return;
        }
        if tray::menu_clicked(app, event.id().as_ref()) {
            return;
        }
        if event.id() == menu::QUIT {
            // This close is the app's own: the close button would only hide
            // the window in the menu bar.
            app.state::<tray::Quitting>().begin();
            // Viewers first: left open, they would keep the app running
            // after the main window closed.
            for (label, window) in app.webview_windows() {
                if label.starts_with(commands::window::viewer::LABEL) {
                    let _ = window.destroy();
                }
            }
            match app.get_webview_window("main") {
                Some(window) => {
                    if let Err(e) = window.close() {
                        eprintln!("the window did not close: {e}");
                        app.exit(0);
                    }
                }
                None => app.exit(0),
            }
        }
    });
    builder
        .plugin(tauri_plugin_opener::init())
        // The folder picker. A file chooser is the platform's dialog, not one
        // this app should draw.
        .plugin(tauri_plugin_dialog::init())
        // "Done" and "waiting for you" when the window is in the background.
        .plugin(tauri_plugin_notification::init())
        // The update's endpoint and installer: the strip's button downloads
        // through it, and nothing else reaches it.
        .plugin(commands::window::updates::plugin())
        // One resident piece of state, shared by every command that has to
        // reach a turn while it runs. `Arc` because a turn runs on a blocking
        // thread that outlives the command call that started it.
        .manage(std::sync::Arc::new(commands::agents::agent_state::AgentState::restored()))
        // The questions MCP servers are waiting on the user for.
        .manage(std::sync::Arc::new(services::agents::mcp_questions::McpQuestions::default()))
        .manage(std::sync::Arc::new(commands::chat::plain_chat::PlainChatState::default()))
        .manage(commands::pages::kube_page::LogStreams::default())
        .manage(std::sync::Arc::new(infra::kube::kube_client::Clusters::default()))
        .manage(commands::workspace::git::GitWatch::default())
        .manage(std::sync::Arc::new(commands::window::viewer::Viewers::default()))
        .manage(std::sync::Arc::new(services::pages::meeting_notes::MeetingNotes::default()))
        .manage(std::sync::Arc::new(services::chat::dictation::Dictation::default()))
        // The MongoDB page's clients, one per connection string, kept.
        .manage(std::sync::Arc::new(infra::mongo::mongo_client::MongoClients::default()))
        // The Kafka page's pools, one per saved connection, kept.
        .manage(std::sync::Arc::new(infra::kafka::kafka_client::KafkaClients::default()))
        .manage(std::sync::Arc::new(services::pages::kafka::KafkaLive::default()))
        // The index of the open folder, and the one embedding model every
        // folder shares. Built in `setup` because the model's location is
        // Tauri's to know: the resource directory of the installed app.
        .setup(|app| {
            use tauri::Manager;
            commands::agents::calendar::install(app);
            // A chat's processes and helper runs are kept in `chats.db` as well,
            // so a chat reopened after a restart still lists them.
            let runs: std::sync::Arc<dyn domain::chat::runs::RunLog> = std::sync::Arc::new(infra::stores::run_store::RunStore);
            // The MCP servers, kept running between turns. Here because their
            // starts and ends go out through the app.
            app.manage(std::sync::Arc::new(services::agents::mcp_servers::McpServers::new(
                std::sync::Arc::new(|config, cwd, cancelled| {
                    Ok(match config.url {
                        Some(_) => std::sync::Arc::new(infra::mcp::mcp_http::start(config, cancelled)?)
                            as std::sync::Arc<dyn domain::agents::mcp::McpClient>,
                        None => std::sync::Arc::new(infra::mcp::mcp_stdio::start(config, cwd, cancelled)?),
                    })
                }),
                commands::agents::mcp::mcp_event_sink(app.handle()),
            )));
            // The pull request strip's server reads and its watcher. Here
            // because what changes goes out through the app.
            app.manage(std::sync::Arc::new(services::pages::pull_requests::PullRequests::new(
                std::sync::Arc::new(infra::git::bitbucket_client::Bitbucket),
                commands::workspace::pull_requests::pull_request_event_sink(app.handle()),
            )));
            // The Kubernetes page's watcher: while the page is on screen it
            // polls its target's lists and says so when they would differ —
            // here because that goes out through the app.
            let clusters = app.state::<std::sync::Arc<infra::kube::kube_client::Clusters>>().inner().clone();
            app.manage(std::sync::Arc::new(services::pages::kube_page::Following::new(
                clusters,
                commands::pages::kube_page::kube_page_event_sink(app.handle()),
            )));
            // Every `explore` run, for the Agents tab; the record outlives the run.
            app.manage(std::sync::Arc::new(domain::agents::agents::Agents::with_log(
                commands::agents::agents::agent_event_sink(app.handle()),
                std::sync::Arc::clone(&runs),
            )));
            // Helpers left running after their turn ended, and the thread
            // that wakes a chat when one of them finishes. The app is what
            // the executor starts a turn through; their folders stay busy
            // meanwhile, which the state of turns is told here.
            let offers = std::sync::Arc::new(commands::agents::wake::Offers::default());
            let port: std::sync::Arc<dyn domain::agents::wake::WakePort> = std::sync::Arc::new(commands::agents::wake::AppWake::new(
                app.handle().clone(),
                app.state::<std::sync::Arc<commands::agents::agent_state::AgentState>>().inner().clone(),
                std::sync::Arc::clone(&offers),
            ));
            let wake = std::sync::Arc::new(services::agents::wake::Wake::new(port)?);
            let helpers = std::sync::Arc::new(services::chat::llm_chat::background_helpers::BackgroundHelpers::new(Some(std::sync::Arc::clone(&wake))));
            app.state::<std::sync::Arc<commands::agents::agent_state::AgentState>>().attach_helpers(std::sync::Arc::clone(&helpers));
            app.manage(helpers);
            // Background processes the agent started; they outlive turns.
            // Here because what they report goes out through the app, and
            // because their ends wake the chat that started them.
            app.manage(std::sync::Arc::new(infra::process::background::Processes::with_log(
                commands::window::processes::process_event_sink(app.handle(), std::sync::Arc::clone(&wake)),
                runs,
            )));
            // Kafka waits the agent started (`op: wait`): their end wakes the
            // chat that started them, and stops with the feature or the app.
            let kafka_clients = app.state::<std::sync::Arc<infra::kafka::kafka_client::KafkaClients>>().inner().clone();
            app.manage(std::sync::Arc::new(infra::kafka::kafka_waiters::Waits::new(
                kafka_clients,
                commands::pages::kafka::kafka_wait_sink(std::sync::Arc::clone(&wake)),
            )));
            app.manage(wake);
            app.manage(offers);
            // The Assistant's board, for its `board` tool and the Board page.
            app.manage(std::sync::Arc::new(infra::stores::board_store::Board::in_app_dir(
                commands::pages::board::board_event_sink(app.handle()),
            )));
            // The user's own shells, in the Terminal tab.
            app.manage(std::sync::Arc::new(infra::process::terminal::Terminals::new(
                commands::window::terminal::terminal_event_sink(app.handle()),
            )));
            // The update the strip offers and the plugin behind it. Off in a
            // dev build: its product name is the release's, and it has no
            // version of its own to be newer than.
            app.manage(std::sync::Arc::new(services::pages::app_update::AppUpdate::new(
                std::sync::Arc::new(infra::updater::Plugin::new(commands::window::updates::updater_factory(app.handle()))),
                commands::window::updates::update_event_sink(app.handle()),
                !tauri::is_dev(),
            )));
            // Its six-hour clock, for a window left open all day.
            let updates = app.state::<std::sync::Arc<services::pages::app_update::AppUpdate>>().inner().clone();
            updates.watch();
            let resources = app.path().resource_dir().ok();
            let model = infra::llm::local_embeddings::LocalEmbeddings::new(
                infra::llm::local_embeddings::bundled_model_dir(resources.as_deref()),
                infra::llm::local_embeddings::DEFAULT_IDLE_UNLOAD,
            );
            let index_dir = infra::app_dir::ensure()?.join("index");
            app.manage(std::sync::Arc::new(services::index::workspace_index::WorkspaceIndex::new(
                index_dir,
                std::sync::Arc::new(model),
            )));
            // The main window, or a viewer per Markdown file the launch was
            // for: on the command line, or — macOS — sent before `Ready`.
            let mut files = app.state::<std::sync::Arc<commands::window::viewer::Viewers>>().take_early();
            let cwd = std::env::current_dir().unwrap_or_default();
            files.extend(commands::window::viewer::markdown_args(std::env::args_os(), &cwd));
            open_launch(app.handle(), files);
            // The icon beside the battery and Wi-Fi (docs/93).
            #[cfg(target_os = "macos")]
            if let Err(e) = tray::install(app.handle()) {
                eprintln!("the menu bar icon did not appear: {e}");
            }
            #[cfg(debug_assertions)]
            prototype_probe::start(app);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::window::viewer::viewer_file,
            commands::agents::prototype::prototype_reveal,
            commands::agents::prototype::prototype_restore,
            commands::agents::prototype::prototype_canvas,
            commands::agents::prototype::prototype_layout_save,
            commands::agents::prototype::prototype_export,
            commands::agents::prototype::prototype_assets,
            commands::agents::prototype::prototype_asset_add,
            commands::agents::prototype::prototype_asset_remove,
            commands::pages::http::http_send,
            commands::pages::http::http_response_last,
            commands::pages::http::http_response_save,
            commands::pages::http::http_collection_list,
            commands::pages::http::http_collection_new,
            commands::pages::http::http_collection_delete,
            commands::pages::http::http_request_save,
            commands::pages::http::http_script_save,
            commands::pages::http::http_item_add,
            commands::pages::http::http_item_rename,
            commands::pages::http::http_item_delete,
            commands::pages::http::http_item_move,
            commands::pages::http::http_item_shift,
            commands::pages::http::http_set,
            commands::pages::http::http_set_row_save,
            commands::pages::http::http_set_row_delete,
            commands::pages::http::http_set_key_rename,
            commands::pages::http::http_set_rename,
            commands::pages::http::http_set_delete,
            commands::pages::http::http_import,
            commands::pages::http::http_export_collection,
            commands::pages::http::http_export_environment,
            commands::pages::http::http_environment_list,
            commands::pages::http::http_environment_save,
            commands::pages::http::http_environment_delete,
            commands::pages::http::http_certs,
            commands::pages::http::http_cert_add,
            commands::pages::http::http_cert_delete,
            commands::pages::http::http_cert_export,
            commands::pages::http::http_cert_fetch,
            commands::pages::http::http_environment_secret,
            commands::pages::http::http_history_list,
            commands::pages::http::http_cookies,
            commands::pages::http::http_cookie_delete,
            commands::pages::http::http_cookies_clear,
            commands::pages::http::http_scripts,
            commands::pages::http::http_scripts_set,
            commands::pages::http::http_drafts,
            commands::pages::http::http_draft_apply,
            commands::pages::http::http_draft_reject,
            commands::pages::http::http_parse_curl,
            commands::agents::artifacts::artifact_list,
            commands::agents::artifacts::artifact_free_space,
            commands::agents::artifacts::artifact_files,
            commands::agents::artifacts::artifact_read,
            commands::agents::artifacts::artifact_save_as,
            commands::agents::artifacts::artifact_rename,
            commands::agents::artifacts::artifact_reveal,
            commands::window::viewer::viewer_text_scale_get,
            commands::window::viewer::viewer_text_scale_set,
            commands::window::viewer::viewer_ui_language_get,
            commands::window::updates::app_update_status,
            commands::window::updates::app_update_auto,
            commands::window::updates::app_update_check,
            commands::window::updates::app_update_download,
            commands::window::updates::app_update_install,
            commands::window::notifications::system_notify,
            commands::workspace::workspace::workspaces_restore,
            commands::workspace::workspace::workspace_add,
            commands::workspace::workspace::workspace_close,
            commands::workspace::workspace::workspaces_list,
            commands::workspace::workspace::workspace_current,
            commands::workspace::workspace::workspace_branch,
            commands::workspace::workspace::workspace_worktree_of,
            commands::workspace::git::git_changes,
            commands::workspace::git::git_totals,
            commands::workspace::git::git_stage,
            commands::workspace::git::git_unstage,
            commands::workspace::git::git_commit,
            commands::workspace::git::git_commit_message,
            commands::workspace::git::git_history,
            commands::workspace::git::git_branches,
            commands::workspace::git::git_checkout,
            commands::workspace::git::git_worktree_add,
            commands::workspace::git::git_worktree_check,
            commands::workspace::git::git_worktree_remove,
            commands::workspace::git::file_view,
            commands::workspace::files::workspace_list,
            commands::workspace::files::file_write,
            commands::chat::images::image_prepare,
            commands::chat::images::image_prepare_file,
            commands::workspace::workspace::workspace_recent,
            commands::workspace::workspace::workspace_forget,
            commands::workspace::workspace::workspace_index_status,
            commands::chat::chat::chat_start,
            commands::chat::chat::chat_resume,
            commands::chat::chat::chat_cancel,
            commands::agents::wake::chat_adopt_turn,
            commands::chat::chat::chat_preview,
            commands::chat::rewind::rewind_preview,
            commands::chat::rewind::rewind_apply,
            commands::chat::chat::chat_compact,
            commands::chat::chat::chat_branch_summary,
            commands::chat::chat::chat_steer,
            commands::chat::chat::chat_cancel_steer,
            commands::chat::approval::approval_always_allow,
            commands::chat::approval::approval_set_mode,
            commands::chat::approval::approval_restore,
            commands::chat::approval::approval_remember_get,
            commands::chat::approval::approval_remember_set,
            commands::chat::approval::chat_set_mode,
            commands::chat::approval::chat_mode,
            commands::chat::chat::next_prompt_log,
            commands::chat::chat::next_prompt_sent,
            commands::chat::chat::chat_context_usage,
            commands::chat::plain_chat::plain_chat_roles,
            commands::chat::plain_chat::plain_chat_send,
            commands::chat::plain_chat::plain_chat_resume,
            commands::chat::plain_chat::plain_chat_always_allow,
            commands::chat::plain_chat::plain_chat_preview,
            commands::chat::plain_chat::plain_chat_cancel,
            commands::chat::plain_chat::plain_chat_list,
            commands::chat::plain_chat::plain_chat_save,
            commands::chat::plain_chat::plain_chat_context_usage,
            commands::chat::plain_chat::plain_chat_compact,
            commands::chat::chat_history::chat_list,
            commands::chat::chat_history::chat_list_folderless,
            commands::chat::chat_history::chat_load,
            commands::chat::chat_history::chat_save,
            commands::chat::chat_history::chat_journal_blocks,
            commands::chat::chat_history::chat_move_to_worktree,
            commands::chat::chat_history::chat_continue_in_worktree,
            commands::chat::chat_history::chat_generate_title,
            commands::chat::chat_history::chat_set_archived,
            commands::chat::chat_history::chat_model_set,
            commands::chat::chat_history::chat_set_pinned,
            commands::chat::chat_history::chat_group_list,
            commands::chat::chat_history::chat_group_create,
            commands::chat::chat_history::chat_group_rename,
            commands::chat::chat_history::chat_group_delete,
            commands::chat::chat_history::chat_set_group,
            commands::chat::chat_history::chat_delete,
            commands::chat::chat_history::chat_reveal_folder,
            commands::chat::chat_history::chat_export,
            commands::window::settings::llm_settings_get,
            commands::window::settings::onboarding_set,
            commands::window::settings::llm_provider_save,
            commands::window::settings::llm_provider_remove,
            commands::window::settings::llm_api_key_save,
            commands::window::settings::web_search_backend_get,
            commands::window::settings::web_search_backend_set,
            commands::window::settings::shell_choices_get,
            commands::window::settings::shell_set,
            commands::window::settings::web_search_searxng_url_get,
            commands::window::settings::web_search_searxng_url_set,
            commands::window::settings::web_search_key_status,
            commands::window::settings::web_search_key_save,
            commands::window::settings::web_search_usage,
            commands::window::settings::llm_key_store_set,
            commands::window::settings::llm_active_provider_set,
            commands::window::settings::llm_debug_logging_set,
            commands::window::settings::llm_reply_language_set,
            commands::window::settings::llm_agent_prompt_set,
            commands::window::settings::llm_turn_limits_set,
            commands::window::settings::ui_language_get,
            commands::window::settings::ui_language_set,
            commands::window::settings::kube_settings_get,
            commands::window::settings::kubeconfig_save,
            commands::window::settings::kubeconfig_remove,
            commands::window::settings::kubeconfig_production_set,
            commands::window::settings::kubeconfig_pick,
            commands::window::settings::kube_contexts,
            commands::window::settings::kube_namespaces,
            commands::window::settings::kube_namespace_remember,
            commands::window::settings::kube_changes,
            commands::window::settings::kube_runbooks,
            commands::pages::kube_page::kube_page_pin,
            commands::pages::kube_page::kube_page_pin_set,
            commands::pages::kube_page::kube_page_setup,
            commands::pages::kube_page::kube_page_pods,
            commands::pages::kube_page::kube_page_deployments,
            commands::pages::kube_page::kube_page_pod,
            commands::pages::kube_page::kube_page_logs,
            commands::pages::kube_page::kube_log_live,
            commands::pages::kube_page::kube_log_control,
            commands::pages::kube_page::kube_page_manifest,
            commands::pages::kube_page::kube_page_scale_preview,
            commands::pages::kube_page::kube_page_scale,
            commands::pages::kube_page::kube_page_restart_preview,
            commands::pages::kube_page::kube_page_restart,
            commands::pages::kube_page::kube_page_apply_preview,
            commands::pages::kube_page::kube_page_apply,
            commands::pages::kube_page::kube_page_follow,
            commands::pages::kube_page::kube_page_unfollow,
            commands::window::settings::llm_models_list,
            commands::window::settings::llm_models_probe,
            commands::window::settings::provider_meter,
            commands::agents::skills::skills_list,
            commands::agents::skills::skill_read,
            commands::window::catalog::catalog_list,
            commands::window::catalog::catalog_install,
            commands::window::catalog::catalog_remove,
            commands::window::catalog::catalog_preview,
            commands::window::catalog::catalog_update_preview,
            commands::window::catalog::catalog_update,
            commands::chat::slash_commands::slash_commands_list,
            commands::workspace::folder_trust::folder_trust_get,
            commands::workspace::folder_trust::folder_trust_set,
            commands::agents::mcp::mcp_config_get,
            commands::agents::mcp::mcp_config_save,
            commands::agents::mcp::mcp_server_set_enabled,
            commands::agents::mcp::mcp_tool_set_shown,
            commands::agents::mcp::mcp_server_connect,
            commands::agents::mcp::mcp_prompts,
            commands::agents::mcp::mcp_prompts_start,
            commands::agents::mcp::mcp_prompt_get,
            commands::chat::chat::chat_answer_mcp_question,
            commands::agents::hooks::hooks_config_get,
            commands::agents::hooks::hooks_config_save,
            commands::window::processes::processes_list,
            commands::window::processes::processes_running,
            commands::window::processes::process_stop,
            commands::agents::agents::agents_list,
            commands::pages::mail::mail_cached,
            commands::pages::mail::mail_autosave,
            commands::pages::mail::mail_edit_folder,
            commands::pages::mail::mail_assist,
            commands::pages::mail::mail_inbox,
            commands::pages::mail::mail_search,
            commands::pages::mail::mail_group_members,
            commands::pages::mail::mail_save_attachment,
            commands::pages::mail::mail_unread,
            commands::pages::mail::mail_settings,
            commands::pages::mail::mail_settings_save,
            commands::pages::mail::mail_preview,
            commands::pages::mail::mail_send,
            commands::pages::mail::mail_respond,
            commands::pages::mail::mail_remove_cancelled,
            commands::pages::mail::mail_create_meeting,
            commands::pages::mail::meeting_calendar_edit,
            commands::pages::mail::meeting_calendar_revise,
            commands::pages::mail::mail_save_draft,
            commands::pages::board::board_list,
            commands::pages::board::board_change,
            commands::agents::calendar::meeting_calendar_connect,
            commands::agents::calendar::meeting_calendar_sync,
            commands::agents::calendar::meeting_calendar_resume,
            commands::agents::calendar::meeting_calendar_disconnect,
            commands::agents::calendar::meeting_calendar_day,
            commands::agents::calendar::meeting_calendar_exclude,
            commands::agents::calendar::meeting_calendar_model_access,
            commands::agents::calendar::meeting_schedule_delay,
            commands::agents::calendar::meeting_schedule_set,
            commands::agents::calendar::meeting_schedule_test,
            commands::agents::calendar::meeting_schedule_settings,
            commands::agents::calendar::meeting_schedule_permission,
            commands::agents::calendar::meeting_schedule_active,
            commands::agents::meeting::meeting_list,
            commands::agents::meeting::meeting_get,
            commands::agents::meeting::meeting_delete,
            commands::agents::meeting::meeting_rename_speaker,
            commands::agents::meeting::meeting_voices,
            commands::agents::meeting::meeting_voice_delete,
            commands::agents::meeting::meeting_process,
            commands::agents::meeting::meeting_summarize,
            commands::agents::meeting::meeting_write_document,
            commands::agents::meeting::meeting_delete_document,
            commands::agents::meeting::meeting_stop,
            commands::agents::dictation::dictation_start,
            commands::agents::dictation::dictation_stop,
            commands::agents::dictation::dictation_cancel,
            commands::agents::meeting::meeting_job,
            commands::agents::meeting::meeting_record_start,
            commands::agents::meeting::meeting_record_stop,
            commands::agents::meeting::meeting_record_mute,
            commands::agents::meeting::meeting_recording,
            commands::agents::meeting::meeting_recordings,
            commands::agents::meeting::meeting_process_recording,
            commands::agents::meeting::meeting_recording_delete,
            commands::agents::meeting::meeting_recording_access,
            commands::agents::meeting::meeting_recording_access_request,
            commands::agents::meeting::meeting_recording_access_settings,
            commands::agents::meeting::meeting_denoise_get,
            commands::agents::meeting::meeting_denoise_set,
            commands::agents::meeting::meeting_microphones,
            commands::agents::meeting::meeting_microphone_get,
            commands::agents::meeting::meeting_microphone_set,
            commands::agents::meeting::meeting_auto_process_get,
            commands::agents::meeting::meeting_auto_process_set,
            commands::window::features::features_list,
            commands::window::features::features_set,
            commands::window::features::features_set_tools,
            commands::window::features::features_set_layout_switch,
            commands::window::features::features_delete_data,
            commands::window::keyboard_layout::keyboard_layout_set,
            commands::pages::kafka::kafka_connections,
            commands::pages::kafka::kafka_connection_save,
            commands::pages::kafka::kafka_connection_delete,
            commands::pages::kafka::kafka_connection_check,
            commands::pages::kafka::kafka_topics,
            commands::pages::kafka::kafka_set_favorite,
            commands::pages::kafka::kafka_messages,
            commands::pages::kafka::kafka_produce,
            commands::pages::kafka::kafka_live_start,
            commands::pages::kafka::kafka_live_stop,
            commands::workspace::pull_requests::code_hosts,
            commands::workspace::pull_requests::code_host_save,
            commands::workspace::pull_requests::code_host_delete,
            commands::workspace::pull_requests::code_host_detect,
            commands::workspace::pull_requests::code_host_fetch_cert,
            commands::workspace::pull_requests::pull_request,
            commands::workspace::pull_requests::pull_request_create,
            commands::workspace::pull_requests::pull_request_approve,
            commands::workspace::pull_requests::pull_request_merge,
            commands::workspace::pull_requests::pull_request_set_draft,
            commands::workspace::pull_requests::pull_request_last,
            commands::workspace::pull_requests::pull_request_git_changed,
            commands::workspace::pull_requests::pull_request_watch,
            commands::workspace::pull_requests::pull_request_unwatch,
            commands::pages::mongo::mongo_connections,
            commands::pages::mongo::mongo_connection_save,
            commands::pages::mongo::mongo_connection_delete,
            commands::pages::mongo::mongo_disconnect,
            commands::pages::mongo::mongo_connection_string,
            commands::pages::mongo::mongo_connection_test,
            commands::pages::mongo::mongo_databases,
            commands::pages::mongo::mongo_collections,
            commands::pages::mongo::mongo_find,
            commands::pages::mongo::mongo_find_more,
            commands::pages::mongo::mongo_find_close,
            commands::pages::mongo::mongo_count,
            commands::pages::mongo::mongo_aggregate,
            commands::pages::mongo::mongo_insert,
            commands::pages::mongo::mongo_replace,
            commands::pages::mongo::mongo_set_fields,
            commands::pages::mongo::mongo_filter_add,
            commands::pages::mongo::mongo_delete,
            commands::pages::mongo::mongo_indexes,
            commands::pages::mongo::mongo_index_create,
            commands::pages::mongo::mongo_index_drop,
            commands::pages::mongo::mongo_collection_create,
            commands::pages::mongo::mongo_collection_drop,
            commands::agents::agents::agent_stop,
            commands::window::terminal::terminal_open,
            commands::window::terminal::terminal_list,
            commands::window::terminal::terminal_attach,
            commands::window::terminal::terminal_detach,
            commands::window::terminal::terminal_write,
            commands::window::terminal::terminal_resize,
            commands::window::terminal::terminal_close,
            commands::agents::skills::skills_set_enabled,
            commands::agents::skills::skills_set_source_enabled,
            commands::agents::skills::rules_list,
            commands::agents::skills::rules_set_enabled,
            commands::chat::tool_log::tool_log_query,
            commands::chat::tool_log::tool_log_clear,
            commands::chat::tool_log::tool_log_enabled_get,
            commands::chat::tool_log::tool_log_enabled_set,
            commands::window::metrics::daily_metrics,
            commands::window::logs::frontend_log_append,
            commands::window::logs::logs_path,
            commands::window::close::window_close,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            // A file opened with the app, at launch or while it runs.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Opened { urls } = &event {
                commands::window::viewer::open(app, commands::window::viewer::markdown_urls(urls));
            }
            // The Dock icon: a main window hidden in the menu bar comes back,
            // and a launch that left only viewers open gets its main window;
            // a window already on screen is left alone, as macOS does.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = &event {
                use tauri::Manager;
                match app.get_webview_window("main") {
                    Some(window) if window.is_visible().unwrap_or(false) => {}
                    _ => open_main(app),
                }
            }
            // Servers are in process groups of their own, so the app's exit
            // does not take them along; most would notice their stdin closing
            // and exit, and this does not leave that to them.
            if let tauri::RunEvent::Exit = event {
                use tauri::Manager;
                app.state::<std::sync::Arc<services::pages::calendar::scheduler::Background>>().shutdown();
                app.state::<std::sync::Arc<services::pages::calendar::Calendar>>().set_enabled(false);
                app.state::<std::sync::Arc<services::agents::mcp_servers::McpServers>>().stop_all();
                app.state::<std::sync::Arc<infra::process::background::Processes>>().stop_all();
                app.state::<std::sync::Arc<infra::process::terminal::Terminals>>().close_all();
                // The recognition process would also see its stdin close; a kill is
                // now. A recording gets its sizes put in, or it reads as nothing.
                app.state::<std::sync::Arc<services::pages::meeting_notes::MeetingNotes>>().stop_all();
                app.state::<std::sync::Arc<services::chat::dictation::Dictation>>().close();
            }
        });
}

#[cfg(test)]
mod architecture;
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
fn open_main(app: &tauri::AppHandle) {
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
        commands::viewer::open(app, files);
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // The backend's own failures, before anything can make one: a panic goes
    // to a stderr a release build does not keep, and an `internal` failure of
    // a command is shown once and forgotten.
    infra::backend_log::install_panic_hook();
    domain::ui_error::report_internal_with(infra::backend_log::record_internal);
    // `{{$randomEmail}}` and the rest of Postman's dynamic variables, by Postman's own code.
    domain::http_client::make_dynamic_with(infra::postman_dynamic::make);
    let builder = commands::meeting::register(commands::prototype::register(tauri::Builder::default()));
    // First, as the plugin requires: plugins start in the order they were
    // added, and a second launch must be turned away before anything else
    // comes up — the index, the MCP servers.
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
        let files = commands::viewer::markdown_args(argv.into_iter().map(Into::into), std::path::Path::new(&cwd));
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
            window.state::<std::sync::Arc<services::dictation::Dictation>>().cancel();
            window.state::<commands::kube_page::LogStreams>().stop();
            window.state::<std::sync::Arc<services::kube_page::Following>>().stop();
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
        if event.id() == menu::QUIT {
            // Viewers first: left open, they would keep the app running
            // after the main window closed.
            for (label, window) in app.webview_windows() {
                if label.starts_with(commands::viewer::LABEL) {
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
        .plugin(commands::updates::plugin())
        // One resident piece of state, shared by every command that has to
        // reach a turn while it runs. `Arc` because a turn runs on a blocking
        // thread that outlives the command call that started it.
        .manage(std::sync::Arc::new(commands::agent_state::AgentState::restored()))
        // The questions MCP servers are waiting on the user for.
        .manage(std::sync::Arc::new(services::mcp_questions::McpQuestions::default()))
        .manage(std::sync::Arc::new(commands::plain_chat::PlainChatState::default()))
        .manage(commands::kube_page::LogStreams::default())
        .manage(std::sync::Arc::new(infra::kube_client::Clusters::default()))
        .manage(commands::git::GitWatch::default())
        .manage(std::sync::Arc::new(commands::viewer::Viewers::default()))
        .manage(std::sync::Arc::new(services::meeting_notes::MeetingNotes::default()))
        .manage(std::sync::Arc::new(services::dictation::Dictation::default()))
        // The MongoDB page's clients, one per connection string, kept.
        .manage(std::sync::Arc::new(infra::mongo_client::MongoClients::default()))
        // The Kafka page's pools, one per saved connection, kept.
        .manage(std::sync::Arc::new(infra::kafka_client::KafkaClients::default()))
        .manage(std::sync::Arc::new(services::kafka::KafkaLive::default()))
        // The index of the open folder, and the one embedding model every
        // folder shares. Built in `setup` because the model's location is
        // Tauri's to know: the resource directory of the installed app.
        .setup(|app| {
            use tauri::Manager;
            // A chat's processes and helper runs are kept in `chats.db` as well,
            // so a chat reopened after a restart still lists them.
            let runs: std::sync::Arc<dyn domain::runs::RunLog> = std::sync::Arc::new(infra::run_store::RunStore);
            // The MCP servers, kept running between turns. Here because their
            // starts and ends go out through the app.
            app.manage(std::sync::Arc::new(services::mcp_servers::McpServers::new(
                std::sync::Arc::new(|config, cwd, cancelled| {
                    Ok(match config.url {
                        Some(_) => std::sync::Arc::new(infra::mcp_http::start(config, cancelled)?)
                            as std::sync::Arc<dyn domain::mcp::McpClient>,
                        None => std::sync::Arc::new(infra::mcp_stdio::start(config, cwd, cancelled)?),
                    })
                }),
                commands::mcp::mcp_event_sink(app.handle()),
            )));
            // The pull request strip's server reads and its watcher. Here
            // because what changes goes out through the app.
            app.manage(std::sync::Arc::new(services::pull_requests::PullRequests::new(
                std::sync::Arc::new(infra::bitbucket_client::Bitbucket),
                commands::pull_requests::pull_request_event_sink(app.handle()),
            )));
            // The Kubernetes page's watcher: while the page is on screen it
            // polls its target's lists and says so when they would differ —
            // here because that goes out through the app.
            let clusters = app.state::<std::sync::Arc<infra::kube_client::Clusters>>().inner().clone();
            app.manage(std::sync::Arc::new(services::kube_page::Following::new(
                clusters,
                commands::kube_page::kube_page_event_sink(app.handle()),
            )));
            // Every `explore` run, for the Agents tab; the record outlives the run.
            app.manage(std::sync::Arc::new(domain::agents::Agents::with_log(
                commands::agents::agent_event_sink(app.handle()),
                std::sync::Arc::clone(&runs),
            )));
            // Helpers left running after their turn ended, and the thread
            // that wakes a chat when one of them finishes. The app is what
            // the executor starts a turn through; their folders stay busy
            // meanwhile, which the state of turns is told here.
            let offers = std::sync::Arc::new(commands::wake::Offers::default());
            let port: std::sync::Arc<dyn domain::wake::WakePort> = std::sync::Arc::new(commands::wake::AppWake::new(
                app.handle().clone(),
                app.state::<std::sync::Arc<commands::agent_state::AgentState>>().inner().clone(),
                std::sync::Arc::clone(&offers),
            ));
            let wake = std::sync::Arc::new(services::wake::Wake::new(port)?);
            let helpers = std::sync::Arc::new(services::llm_chat::background_helpers::BackgroundHelpers::new(Some(std::sync::Arc::clone(&wake))));
            app.state::<std::sync::Arc<commands::agent_state::AgentState>>().attach_helpers(std::sync::Arc::clone(&helpers));
            app.manage(helpers);
            // Background processes the agent started; they outlive turns.
            // Here because what they report goes out through the app, and
            // because their ends wake the chat that started them.
            app.manage(std::sync::Arc::new(infra::background::Processes::with_log(
                commands::processes::process_event_sink(app.handle(), std::sync::Arc::clone(&wake)),
                runs,
            )));
            // Kafka waits the agent started (`op: wait`): their end wakes the
            // chat that started them, and stops with the feature or the app.
            let kafka_clients = app.state::<std::sync::Arc<infra::kafka_client::KafkaClients>>().inner().clone();
            app.manage(std::sync::Arc::new(infra::kafka_waiters::Waits::new(
                kafka_clients,
                commands::kafka::kafka_wait_sink(std::sync::Arc::clone(&wake)),
            )));
            app.manage(wake);
            app.manage(offers);
            // The Assistant's board, for its `board` tool and the Board page.
            app.manage(std::sync::Arc::new(infra::board_store::Board::in_app_dir(
                commands::board::board_event_sink(app.handle()),
            )));
            // The user's own shells, in the Terminal tab.
            app.manage(std::sync::Arc::new(infra::terminal::Terminals::new(
                commands::terminal::terminal_event_sink(app.handle()),
            )));
            // The update the strip offers and the plugin behind it. Off in a
            // dev build: its product name is the release's, and it has no
            // version of its own to be newer than.
            app.manage(std::sync::Arc::new(services::app_update::AppUpdate::new(
                std::sync::Arc::new(infra::updater::Plugin::new(commands::updates::updater_factory(app.handle()))),
                commands::updates::update_event_sink(app.handle()),
                !tauri::is_dev(),
            )));
            // Its six-hour clock, for a window left open all day.
            let updates = app.state::<std::sync::Arc<services::app_update::AppUpdate>>().inner().clone();
            updates.watch();
            let resources = app.path().resource_dir().ok();
            let model = infra::local_embeddings::LocalEmbeddings::new(
                infra::local_embeddings::bundled_model_dir(resources.as_deref()),
                infra::local_embeddings::DEFAULT_IDLE_UNLOAD,
            );
            let index_dir = infra::app_dir::ensure()?.join("index");
            app.manage(std::sync::Arc::new(services::workspace_index::WorkspaceIndex::new(
                index_dir,
                std::sync::Arc::new(model),
            )));
            // The main window, or a viewer per Markdown file the launch was
            // for: on the command line, or — macOS — sent before `Ready`.
            let mut files = app.state::<std::sync::Arc<commands::viewer::Viewers>>().take_early();
            let cwd = std::env::current_dir().unwrap_or_default();
            files.extend(commands::viewer::markdown_args(std::env::args_os(), &cwd));
            open_launch(app.handle(), files);
            #[cfg(debug_assertions)]
            prototype_probe::start(app);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::viewer::viewer_file,
            commands::prototype::prototype_reveal,
            commands::prototype::prototype_restore,
            commands::prototype::prototype_canvas,
            commands::prototype::prototype_layout_save,
            commands::prototype::prototype_export,
            commands::prototype::prototype_assets,
            commands::prototype::prototype_asset_add,
            commands::prototype::prototype_asset_remove,
            commands::http::http_send,
            commands::http::http_response_last,
            commands::http::http_response_save,
            commands::http::http_collection_list,
            commands::http::http_collection_new,
            commands::http::http_collection_delete,
            commands::http::http_request_save,
            commands::http::http_script_save,
            commands::http::http_item_add,
            commands::http::http_item_rename,
            commands::http::http_item_delete,
            commands::http::http_item_move,
            commands::http::http_item_shift,
            commands::http::http_set,
            commands::http::http_set_row_save,
            commands::http::http_set_row_delete,
            commands::http::http_set_key_rename,
            commands::http::http_set_rename,
            commands::http::http_set_delete,
            commands::http::http_import,
            commands::http::http_export_collection,
            commands::http::http_export_environment,
            commands::http::http_environment_list,
            commands::http::http_environment_save,
            commands::http::http_environment_delete,
            commands::http::http_certs,
            commands::http::http_cert_add,
            commands::http::http_cert_delete,
            commands::http::http_cert_export,
            commands::http::http_cert_fetch,
            commands::http::http_environment_secret,
            commands::http::http_history_list,
            commands::http::http_cookies,
            commands::http::http_cookie_delete,
            commands::http::http_cookies_clear,
            commands::http::http_scripts,
            commands::http::http_scripts_set,
            commands::http::http_drafts,
            commands::http::http_draft_apply,
            commands::http::http_draft_reject,
            commands::http::http_parse_curl,
            commands::artifacts::artifact_list,
            commands::artifacts::artifact_free_space,
            commands::artifacts::artifact_files,
            commands::artifacts::artifact_read,
            commands::artifacts::artifact_save_as,
            commands::artifacts::artifact_rename,
            commands::artifacts::artifact_reveal,
            commands::viewer::viewer_text_scale_get,
            commands::viewer::viewer_text_scale_set,
            commands::viewer::viewer_ui_language_get,
            commands::updates::app_update_status,
            commands::updates::app_update_auto,
            commands::updates::app_update_check,
            commands::updates::app_update_download,
            commands::updates::app_update_install,
            commands::workspace::workspaces_restore,
            commands::workspace::workspace_add,
            commands::workspace::workspace_close,
            commands::workspace::workspaces_list,
            commands::workspace::workspace_current,
            commands::workspace::workspace_branch,
            commands::workspace::workspace_worktree_of,
            commands::git::git_changes,
            commands::git::git_totals,
            commands::git::git_stage,
            commands::git::git_unstage,
            commands::git::git_commit,
            commands::git::git_commit_message,
            commands::git::git_history,
            commands::git::git_branches,
            commands::git::git_checkout,
            commands::git::git_worktree_add,
            commands::git::git_worktree_check,
            commands::git::git_worktree_remove,
            commands::git::file_view,
            commands::files::workspace_list,
            commands::files::file_write,
            commands::images::image_prepare,
            commands::images::image_prepare_file,
            commands::workspace::workspace_recent,
            commands::workspace::workspace_forget,
            commands::workspace::workspace_index_status,
            commands::chat::chat_start,
            commands::chat::chat_resume,
            commands::chat::chat_cancel,
            commands::wake::chat_adopt_turn,
            commands::chat::chat_preview,
            commands::rewind::rewind_preview,
            commands::rewind::rewind_apply,
            commands::chat::chat_compact,
            commands::chat::chat_branch_summary,
            commands::chat::chat_steer,
            commands::chat::chat_cancel_steer,
            commands::approval::approval_always_allow,
            commands::approval::approval_set_mode,
            commands::approval::approval_restore,
            commands::approval::approval_remember_get,
            commands::approval::approval_remember_set,
            commands::approval::chat_set_mode,
            commands::approval::chat_mode,
            commands::chat::next_prompt_log,
            commands::chat::next_prompt_sent,
            commands::chat::chat_context_usage,
            commands::plain_chat::plain_chat_roles,
            commands::plain_chat::plain_chat_send,
            commands::plain_chat::plain_chat_resume,
            commands::plain_chat::plain_chat_always_allow,
            commands::plain_chat::plain_chat_preview,
            commands::plain_chat::plain_chat_cancel,
            commands::plain_chat::plain_chat_list,
            commands::plain_chat::plain_chat_save,
            commands::plain_chat::plain_chat_context_usage,
            commands::plain_chat::plain_chat_compact,
            commands::chat_history::chat_list,
            commands::chat_history::chat_load,
            commands::chat_history::chat_save,
            commands::chat_history::chat_journal_blocks,
            commands::chat_history::chat_move_to_worktree,
            commands::chat_history::chat_continue_in_worktree,
            commands::chat_history::chat_generate_title,
            commands::chat_history::chat_set_archived,
            commands::chat_history::chat_model_set,
            commands::chat_history::chat_set_pinned,
            commands::chat_history::chat_group_list,
            commands::chat_history::chat_group_create,
            commands::chat_history::chat_group_rename,
            commands::chat_history::chat_group_delete,
            commands::chat_history::chat_set_group,
            commands::chat_history::chat_delete,
            commands::chat_history::chat_export,
            commands::settings::llm_settings_get,
            commands::settings::onboarding_set,
            commands::settings::llm_provider_save,
            commands::settings::llm_provider_remove,
            commands::settings::llm_api_key_save,
            commands::settings::web_search_backend_get,
            commands::settings::web_search_backend_set,
            commands::settings::shell_choices_get,
            commands::settings::shell_set,
            commands::settings::web_search_searxng_url_get,
            commands::settings::web_search_searxng_url_set,
            commands::settings::web_search_key_status,
            commands::settings::web_search_key_save,
            commands::settings::web_search_usage,
            commands::settings::llm_key_store_set,
            commands::settings::llm_active_provider_set,
            commands::settings::llm_debug_logging_set,
            commands::settings::llm_reply_language_set,
            commands::settings::llm_agent_prompt_set,
            commands::settings::llm_turn_limits_set,
            commands::settings::ui_language_get,
            commands::settings::ui_language_set,
            commands::settings::kube_settings_get,
            commands::settings::kubeconfig_save,
            commands::settings::kubeconfig_remove,
            commands::settings::kubeconfig_production_set,
            commands::settings::kubeconfig_pick,
            commands::settings::kube_contexts,
            commands::settings::kube_namespaces,
            commands::settings::kube_namespace_remember,
            commands::settings::kube_changes,
            commands::settings::kube_runbooks,
            commands::kube_page::kube_page_pin,
            commands::kube_page::kube_page_pin_set,
            commands::kube_page::kube_page_setup,
            commands::kube_page::kube_page_pods,
            commands::kube_page::kube_page_deployments,
            commands::kube_page::kube_page_pod,
            commands::kube_page::kube_page_logs,
            commands::kube_page::kube_log_live,
            commands::kube_page::kube_log_control,
            commands::kube_page::kube_page_manifest,
            commands::kube_page::kube_page_scale_preview,
            commands::kube_page::kube_page_scale,
            commands::kube_page::kube_page_restart_preview,
            commands::kube_page::kube_page_restart,
            commands::kube_page::kube_page_apply_preview,
            commands::kube_page::kube_page_apply,
            commands::kube_page::kube_page_follow,
            commands::kube_page::kube_page_unfollow,
            commands::settings::llm_models_list,
            commands::settings::llm_models_probe,
            commands::settings::provider_balance,
            commands::skills::skills_list,
            commands::skills::skill_read,
            commands::catalog::catalog_list,
            commands::catalog::catalog_install,
            commands::catalog::catalog_remove,
            commands::catalog::catalog_preview,
            commands::catalog::catalog_update_preview,
            commands::catalog::catalog_update,
            commands::slash_commands::slash_commands_list,
            commands::folder_trust::folder_trust_get,
            commands::folder_trust::folder_trust_set,
            commands::mcp::mcp_config_get,
            commands::mcp::mcp_config_save,
            commands::mcp::mcp_server_set_enabled,
            commands::mcp::mcp_tool_set_shown,
            commands::mcp::mcp_server_connect,
            commands::mcp::mcp_prompts,
            commands::mcp::mcp_prompts_start,
            commands::mcp::mcp_prompt_get,
            commands::chat::chat_answer_mcp_question,
            commands::hooks::hooks_config_get,
            commands::hooks::hooks_config_save,
            commands::processes::processes_list,
            commands::processes::processes_running,
            commands::processes::process_stop,
            commands::agents::agents_list,
            commands::board::board_list,
            commands::board::board_change,
            commands::meeting::meeting_list,
            commands::meeting::meeting_get,
            commands::meeting::meeting_delete,
            commands::meeting::meeting_rename_speaker,
            commands::meeting::meeting_voices,
            commands::meeting::meeting_voice_delete,
            commands::meeting::meeting_process,
            commands::meeting::meeting_summarize,
            commands::meeting::meeting_write_document,
            commands::meeting::meeting_delete_document,
            commands::meeting::meeting_stop,
            commands::dictation::dictation_start,
            commands::dictation::dictation_stop,
            commands::dictation::dictation_cancel,
            commands::meeting::meeting_job,
            commands::meeting::meeting_record_start,
            commands::meeting::meeting_record_stop,
            commands::meeting::meeting_record_mute,
            commands::meeting::meeting_recording,
            commands::meeting::meeting_recordings,
            commands::meeting::meeting_process_recording,
            commands::meeting::meeting_recording_delete,
            commands::meeting::meeting_recording_access,
            commands::meeting::meeting_recording_access_request,
            commands::meeting::meeting_recording_access_settings,
            commands::meeting::meeting_denoise_get,
            commands::meeting::meeting_denoise_set,
            commands::meeting::meeting_microphones,
            commands::meeting::meeting_microphone_get,
            commands::meeting::meeting_microphone_set,
            commands::meeting::meeting_auto_process_get,
            commands::meeting::meeting_auto_process_set,
            commands::features::features_list,
            commands::features::features_set,
            commands::features::features_set_tools,
            commands::features::features_set_layout_switch,
            commands::features::features_delete_data,
            commands::keyboard_layout::keyboard_layout_set,
            commands::kafka::kafka_connections,
            commands::kafka::kafka_connection_save,
            commands::kafka::kafka_connection_delete,
            commands::kafka::kafka_connection_check,
            commands::kafka::kafka_topics,
            commands::kafka::kafka_set_favorite,
            commands::kafka::kafka_messages,
            commands::kafka::kafka_produce,
            commands::kafka::kafka_live_start,
            commands::kafka::kafka_live_stop,
            commands::pull_requests::code_hosts,
            commands::pull_requests::code_host_save,
            commands::pull_requests::code_host_delete,
            commands::pull_requests::code_host_detect,
            commands::pull_requests::code_host_fetch_cert,
            commands::pull_requests::pull_request,
            commands::pull_requests::pull_request_create,
            commands::pull_requests::pull_request_approve,
            commands::pull_requests::pull_request_merge,
            commands::pull_requests::pull_request_set_draft,
            commands::pull_requests::pull_request_last,
            commands::pull_requests::pull_request_git_changed,
            commands::pull_requests::pull_request_watch,
            commands::pull_requests::pull_request_unwatch,
            commands::mongo::mongo_connections,
            commands::mongo::mongo_connection_save,
            commands::mongo::mongo_connection_delete,
            commands::mongo::mongo_disconnect,
            commands::mongo::mongo_connection_string,
            commands::mongo::mongo_connection_test,
            commands::mongo::mongo_databases,
            commands::mongo::mongo_collections,
            commands::mongo::mongo_find,
            commands::mongo::mongo_find_more,
            commands::mongo::mongo_find_close,
            commands::mongo::mongo_count,
            commands::mongo::mongo_aggregate,
            commands::mongo::mongo_insert,
            commands::mongo::mongo_replace,
            commands::mongo::mongo_set_fields,
            commands::mongo::mongo_filter_add,
            commands::mongo::mongo_delete,
            commands::mongo::mongo_indexes,
            commands::mongo::mongo_index_create,
            commands::mongo::mongo_index_drop,
            commands::mongo::mongo_collection_create,
            commands::mongo::mongo_collection_drop,
            commands::agents::agent_stop,
            commands::terminal::terminal_open,
            commands::terminal::terminal_list,
            commands::terminal::terminal_attach,
            commands::terminal::terminal_detach,
            commands::terminal::terminal_write,
            commands::terminal::terminal_resize,
            commands::terminal::terminal_close,
            commands::skills::skills_set_enabled,
            commands::skills::skills_set_source_enabled,
            commands::skills::rules_list,
            commands::skills::rules_set_enabled,
            commands::tool_log::tool_log_query,
            commands::tool_log::tool_log_clear,
            commands::tool_log::tool_log_enabled_get,
            commands::tool_log::tool_log_enabled_set,
            commands::metrics::daily_metrics,
            commands::frontend_log::frontend_log_append,
            commands::frontend_log::frontend_log_path,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            // A file opened with the app, at launch or while it runs.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Opened { urls } = &event {
                commands::viewer::open(app, commands::viewer::markdown_urls(urls));
            }
            // The Dock icon, clicked with only viewers open.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = &event {
                use tauri::Manager;
                if app.get_webview_window("main").is_none() {
                    open_main(app);
                }
            }
            // Servers are in process groups of their own, so the app's exit
            // does not take them along; most would notice their stdin closing
            // and exit, and this does not leave that to them.
            if let tauri::RunEvent::Exit = event {
                use tauri::Manager;
                app.state::<std::sync::Arc<services::mcp_servers::McpServers>>().stop_all();
                app.state::<std::sync::Arc<infra::background::Processes>>().stop_all();
                app.state::<std::sync::Arc<infra::terminal::Terminals>>().close_all();
                // The recognition process would also see its stdin close; a kill is
                // now. A recording gets its sizes put in, or it reads as nothing.
                app.state::<std::sync::Arc<services::meeting_notes::MeetingNotes>>().stop_all();
                app.state::<std::sync::Arc<services::dictation::Dictation>>().close();
            }
        });
}

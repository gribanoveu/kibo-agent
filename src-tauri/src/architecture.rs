//! Guards for the layering in `AGENTS.md` ("Architecture", "Errors", "IPC
//! conventions"): which layer may name what, and that the window's side of
//! the IPC is in step with this one.
//!
//! Tests over the source tree, as in `data_policy`, because what has to be
//! caught is the *next* change. What breaks a rule today is listed beside it,
//! and the list only shrinks: an entry that no longer matches anything fails
//! too, so fixing an exception means deleting its line, and a new one means
//! arguing for it here.

use std::collections::HashSet;
use std::fs;
use std::path::Path;

use crate::data_policy::{crate_dir, files};

struct Rule {
    /// Under `src/`.
    dir: &'static str,
    needles: &'static [&'static str],
    /// A line holding one of these is a permitted use the needles also match.
    except: &'static [&'static str],
    /// `(file under src/, needle)` pairs that break the rule today.
    known: &'static [(&'static str, &'static str)],
    why: &'static str,
}

const RULES: &[Rule] = &[
    Rule {
        dir: "domain",
        needles: &[
            "crate::infra", "crate::services", "crate::commands", "tauri::", "git2::", "ureq", "rusqlite",
            "dunce::", "std::fs", "std::process",
        ],
        except: &[],
        known: &[
            // The `Child` a timed-out `runCommand` hands to the processes'
            // trait. It crosses as a trait object from services into infra, so
            // an opaque handle would need a downcast that can fail at run time —
            // kept on purpose (docs/34, A-7).
            ("domain/pages/background.rs", "std::process"),
        ],
        why: "domain/ is types and rules — no I/O, no framework types, nothing from the layers around it",
    },
    Rule {
        dir: "services",
        needles: &["crate::commands", "AppHandle", "Emitter", "tauri::"],
        except: &["tauri::async_runtime"],
        known: &[],
        why: "services/ report through a sink; of Tauri they use only its runtime",
    },
    Rule {
        dir: "services",
        needles: &["git2::"],
        except: &[],
        // The tools are I/O adapters (`docs/03-architecture.md` §3.5) — an
        // exception to write down rather than a move (#9).
        known: &[("services/agents/ai_tools/tools/git.rs", "git2::")],
        why: "git2 belongs in infra/",
    },
    Rule {
        dir: "infra",
        needles: &["crate::services", "crate::commands", "AppHandle", "Emitter"],
        except: &[],
        known: &[],
        why: "infra/ implements what domain/ defines and knows nothing above it",
    },
];

/// `Result<…, String>` outside `commands/`: errors as data are `thiserror`
/// enums, flattened to a string only at the IPC boundary. Only goes down —
/// when it does, lower it here (#7).
const STRING_ERRORS: usize = 78;

/// The lines of `path` that are code: no comments, no `#[cfg(test)]` items.
///
/// ponytail: braces are counted without reading string literals; a test
/// module with an unbalanced `"{"` in it would cut the file short. Use `syn`
/// if that ever happens.
fn code_lines(path: &Path) -> Vec<String> {
    let text = fs::read_to_string(path).unwrap();
    let mut lines = Vec::new();
    let mut after_cfg_test = false;
    let mut depth = 0usize;
    for line in text.lines().map(str::trim) {
        if depth > 0 {
            depth = (depth + line.matches('{').count()).saturating_sub(line.matches('}').count());
            continue;
        }
        if line.is_empty() || line.starts_with("//") {
            continue;
        }
        if line == "#[cfg(test)]" {
            after_cfg_test = true;
            continue;
        }
        if after_cfg_test {
            after_cfg_test = false;
            depth = line.matches('{').count().saturating_sub(line.matches('}').count());
            continue;
        }
        lines.push(line.to_string());
    }
    lines
}

/// Every `.rs` file under `src/<dir>`, as its path under `src/` and its code.
/// A `tests.rs` file or a `tests/` folder is a `#[cfg(test)] mod tests;` moved
/// out of its module (`domain/chat/tools/tests.rs`, `services/chat/llm_chat/tests/`),
/// and is left out like the inline one.
fn sources(dir: &str) -> Vec<(String, Vec<String>)> {
    let src = crate_dir().join("src");
    let mut paths = Vec::new();
    files(&src.join(dir), &["rs"], &mut paths);
    paths
        .into_iter()
        .filter(|path| {
            !path.strip_prefix(&src).unwrap().components().any(|c| c.as_os_str() == "tests" || c.as_os_str() == "tests.rs")
        })
        .map(|path| {
            let relative = path.strip_prefix(&src).unwrap().to_string_lossy().replace('\\', "/");
            let code = code_lines(&path);
            (relative, code)
        })
        .collect()
}

#[test]
fn each_layer_names_only_what_it_may() {
    let mut failures = Vec::new();
    for rule in RULES {
        let mut seen = HashSet::new();
        for (file, code) in sources(rule.dir) {
            for line in &code {
                if rule.except.iter().any(|e| line.contains(e)) {
                    continue;
                }
                for &needle in rule.needles.iter().filter(|n| line.contains(**n)) {
                    if rule.known.contains(&(file.as_str(), needle)) {
                        seen.insert((file.clone(), needle));
                    } else {
                        failures.push(format!("{file}: `{needle}` — {}:\n    {line}", rule.why));
                    }
                }
            }
        }
        for &(file, needle) in rule.known {
            if !seen.contains(&(file.to_string(), needle)) {
                failures.push(format!("{file}: `{needle}` no longer appears — delete its line from `known`"));
            }
        }
    }
    assert!(failures.is_empty(), "layering (AGENTS.md, Architecture):\n{}", failures.join("\n"));
}

#[test]
fn string_errors_outside_commands_only_decrease() {
    let count = ["domain", "services", "infra"]
        .iter()
        .flat_map(|dir| sources(dir))
        .flat_map(|(_, code)| code)
        .filter(|line| line.contains("Result<") && line.contains(", String>"))
        .count();
    assert!(
        count <= STRING_ERRORS,
        "{count} `Result<…, String>` outside commands/, was {STRING_ERRORS} — a new one is a thiserror enum in domain/"
    );
    assert!(count == STRING_ERRORS, "down to {count} from {STRING_ERRORS} — lower STRING_ERRORS to {count}");
}

struct Command {
    name: String,
    sync: bool,
    /// From the signature to the closing brace.
    body: Vec<String>,
}

/// The `#[tauri::command]` functions under `commands/`.
fn commands() -> Vec<Command> {
    let mut found = Vec::new();
    for (_, code) in sources("commands") {
        let mut lines = code.iter();
        while let Some(line) = lines.next() {
            if !line.starts_with("#[tauri::command") {
                continue;
            }
            let signature = lines.find(|l| l.contains("fn ")).expect("a command attribute with no fn after it");
            let name = signature.split("fn ").nth(1).unwrap();
            let name = name.chars().take_while(|c| c.is_alphanumeric() || *c == '_').collect();
            let mut body = vec![signature.clone()];
            let mut opened = signature.contains('{');
            let mut depth = signature.matches('{').count() as i64 - signature.matches('}').count() as i64;
            while !opened || depth > 0 {
                let Some(line) = lines.next() else { break };
                opened |= line.contains('{');
                depth += line.matches('{').count() as i64 - line.matches('}').count() as i64;
                body.push(line.clone());
            }
            found.push(Command { name, sync: !signature.contains("async fn "), body });
        }
    }
    assert!(found.len() > 100, "read {} commands: the attribute or the folder moved?", found.len());
    found
}

/// What a command reaches that can take long enough to freeze the window:
/// SQLite, git, the keychain, the provider, the user's files. A service is
/// seen by its type's name only when called as `Service::method(&state, …)`,
/// as `PullRequests::` is: `state.method(…)` would slip past.
const SLOW: &[&str] = &[
    "chat_store::", "chat_model::", "tool_call_log::", "daily_metrics::", "next_prompt_log::", "llm_session::resolve", "list_models",
    "llm_credentials_store::", "has_saved_key", "master_key::", "git_head::", "git2::", "rewind::", "preview::",
    "calendar.connect(", "calendar.sync(", "calendar.disconnect(", "calendar.day(", "calendar.resume(", "driver.set(", "driver.disconnect(", "calendar.active_recording(", "calendar.set_delay(", "calendar.exclude(",
    "meeting_store::", "rename_speaker", "meeting_notes::", "artifacts::", "free_space", "mongo::", "http_client::", "http_collections::", "http_env_store::", "kafka::", "kafka_client::", "kafka_store::", "microphone::", "code_host_store::", "PullRequests::",
    // The update's check and download are a network wait of the updater's own:
    // the service's calls by name, since its methods are reached through an `Arc`.
    "updates.check(", "updates.download(", "updates.install(",
    // The Kubernetes page reads and changes a cluster: every call is a network wait.
    "kube_page::",
    "calendar.create_meeting(",
    "calendar.edit_mail_folder(", "calendar.save_recovery(", "calendar.mail_inbox(", "calendar.save_attachment(", "calendar.send_mail(", "calendar.save_mail_settings(",
    // The board is SQLite: its calls by name, the module being behind `State<Arc<Board>>`.
    "board.cards()", "board.change(",
    // The failures of the window and the backend, in `~/.kibo/logs.db`.
    "log_store::",
];

/// Sync commands that reach one of [`SLOW`] today. Only shrinks.
const SLOW_SYNC_KNOWN: &[&str] = &[];

/// The measurement path's helpers, which wait without naming a [`SLOW`] module
/// at the call site: they probe the shell, read the marker row, gather rules
/// and skills (docs/60, CU-3). An async command reaches them inside its
/// blocking closure, like the IO itself.
const SLOW_HELPERS: &[&str] = &["next_request_frame(", "next_folder_frame(", "chat_anchor(", "request_parts(", "probe_shell(", "chat_prompt_workspace("];

/// Async commands with a slow line in the async body, before the blocking
/// closure: the wait runs on an async worker, not off the loop. Only shrinks.
const SLOW_ASYNC_BODY_KNOWN: &[&str] = &[];

/// An async command's IO waits inside its blocking closure (AGENTS.md, IPC
/// conventions): the async body only captures arguments and builds the sink.
/// Line-based, as the rule above: a slow call before the `blocking(` opener is
/// in the async body; the helpers hide their IO one call down, so they are
/// listed beside the modules.
#[test]
fn an_async_commands_io_waits_inside_its_blocking_closure() {
    let mut slow_body: Vec<String> = Vec::new();
    for command in commands().into_iter().filter(|command| !command.sync) {
        let opener = command.body.iter().position(|line| line.contains("blocking(")).unwrap_or(command.body.len());
        // Skip the signature: a command's own name can contain a slow word
        // (`artifact_free_space`, `meeting_rename_speaker`) without calling it.
        let waits_in_body = command.body[1..opener].iter().any(|line| SLOW.iter().chain(SLOW_HELPERS).any(|s| line.contains(s)));
        if waits_in_body {
            slow_body.push(command.name);
        }
    }
    let new: Vec<&String> = slow_body.iter().filter(|name| !SLOW_ASYNC_BODY_KNOWN.contains(&name.as_str())).collect();
    assert!(new.is_empty(), "async commands waiting on IO in the async body — move it into the blocking closure: {new:?}");
    let fixed: Vec<&&str> = SLOW_ASYNC_BODY_KNOWN.iter().filter(|name| !slow_body.iter().any(|s| s == *name)).collect();
    assert!(fixed.is_empty(), "moved into the closure or no longer slow — delete from SLOW_ASYNC_BODY_KNOWN: {fixed:?}");
}

/// A synchronous command runs on the main thread (AGENTS.md, IPC conventions).
#[test]
fn a_command_that_waits_on_io_is_async() {
    let slow: Vec<String> = commands()
        .into_iter()
        .filter(|command| command.sync && command.body.iter().any(|line| SLOW.iter().any(|s| line.contains(s))))
        .map(|command| command.name)
        .collect();
    let new: Vec<&String> = slow.iter().filter(|name| !SLOW_SYNC_KNOWN.contains(&name.as_str())).collect();
    assert!(new.is_empty(), "synchronous commands that block the window — make them async with commands::blocking: {new:?}");
    let fixed: Vec<&&str> = SLOW_SYNC_KNOWN.iter().filter(|name| !slow.iter().any(|s| s == *name)).collect();
    assert!(fixed.is_empty(), "async now or no longer slow — delete from SLOW_SYNC_KNOWN: {fixed:?}");
}

/// The window's IPC layer: every `.ts` under `src/lib`, as one text.
fn window_lib() -> String {
    let mut paths = Vec::new();
    files(&crate_dir().join("../src/lib"), &["ts"], &mut paths);
    paths.iter().map(|p| fs::read_to_string(p).unwrap()).collect::<Vec<_>>().join("\n")
}

/// A command is reachable only from `generate_handler!`, and called only
/// through its wrapper in `src/lib/` (AGENTS.md, IPC conventions).
#[test]
fn every_command_is_registered_and_wrapped() {
    let lib_rs = fs::read_to_string(crate_dir().join("src/lib.rs")).unwrap();
    let handler = lib_rs.split("generate_handler![").nth(1).and_then(|rest| rest.split(']').next()).unwrap();
    let registered: HashSet<&str> = handler.split(|c: char| !(c.is_alphanumeric() || c == '_')).collect();
    let window = window_lib();
    let failures: Vec<String> = commands()
        .into_iter()
        .flat_map(|Command { name, .. }| {
            let unregistered = (!registered.contains(name.as_str())).then(|| format!("{name}: not in generate_handler!"));
            let unwrapped = (!window.contains(&format!("\"{name}\""))).then(|| format!("{name}: no wrapper in src/lib/"));
            unregistered.into_iter().chain(unwrapped)
        })
        .collect();
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

/// Each event channel's name is a `pub const …EVENT` beside its emitter, and
/// the window's copy in `src/lib/` is a string that has to say the same.
#[test]
fn every_event_name_matches_the_window() {
    let window = window_lib();
    let names: Vec<String> = sources("commands")
        .into_iter()
        .flat_map(|(_, code)| code)
        .filter(|line| line.starts_with("pub const ") && line.contains("EVENT") && line.contains(": &str = \""))
        .filter_map(|line| line.split('"').nth(1).map(str::to_string))
        .collect();
    assert!(names.len() >= 8, "read {} event names: the constants moved?", names.len());
    let missing: Vec<&String> = names.iter().filter(|name| !window.contains(&format!("\"{name}\""))).collect();
    assert!(missing.is_empty(), "events the window does not listen for by this name: {missing:?}");
}

/// The Russian bundle localization carries exactly the two access phrases
/// the base Info.plist asks with, non-empty, and the config places it where
/// macOS reads it — `Resources/ru.lproj`, not `Resources/infoplist/…` — while
/// the models and prototype libs keep the places the app resolves them at
/// (`docs/65-interface-language.md`, LC-4).
#[test]
fn the_russian_access_phrases_are_bundled_where_macos_reads_them() {
    let plist = fs::read_to_string(crate_dir().join("Info.plist")).unwrap();
    let strings = fs::read_to_string(crate_dir().join("infoplist/ru.lproj/InfoPlist.strings")).unwrap();
    for key in ["NSMicrophoneUsageDescription", "NSAudioCaptureUsageDescription"] {
        assert!(plist.contains(&format!("<key>{key}</key>")), "the base Info.plist lost {key}");
        let line = strings.lines().find(|line| line.starts_with(&format!("\"{key}\""))).unwrap_or_else(|| panic!("ru.lproj lacks {key}"));
        let value = line.split_once("\" = \"").unwrap_or_else(|| panic!("{key} is not a strings entry")).1;
        assert!(value.trim_end_matches("\";").len() > 1, "{key} is empty");
    }
    let conf: serde_json::Value = serde_json::from_str(&fs::read_to_string(crate_dir().join("tauri.conf.json")).unwrap()).unwrap();
    let resources = conf["bundle"]["resources"].as_object().expect("resources is a map: source → target");
    let places = [
        ("infoplist/ru.lproj/InfoPlist.strings", "ru.lproj/InfoPlist.strings"),
        ("models/potion-multilingual-128M-int8-ru-en", "models/potion-multilingual-128M-int8-ru-en"),
        ("models/meeting/", "models/meeting/"),
        ("models/tinyasr/", "models/tinyasr/"),
        ("prototype-libs/", "prototype-libs/"),
        ("vendor/rtk-filters/LICENSE", "licenses/rtk/LICENSE"),
        ("vendor/rtk-filters/NOTICE", "licenses/rtk/NOTICE"),
    ];
    for (source, target) in places {
        assert_eq!(resources.get(source).and_then(|v| v.as_str()), Some(target), "{source} is not placed at {target}");
    }
    assert_eq!(resources.len(), places.len(), "a resource the test does not know of");
}

/// Every variant of an error with `UiText` has a sample in its `ui_samples`,
/// so the catalog test (`domain::ui::ui_text`) checks every code: the count of
/// `#[error]` attributes in the type's block is the count of variants, and a
/// new variant without a sample fails here. Completeness of the codes is held
/// by the exhaustive `match` in `UiText::code`, their correctness by the
/// catalog test rendering each code's text back to the error's own `Display`.
#[test]
fn every_ui_text_variant_has_a_sample() {
    let cases: &[(&str, &str, &str, usize)] = &[
        ("domain/ui/settings.rs", "pub enum AppDirError", "AppDirError", crate::domain::ui::settings::AppDirError::ui_samples().len()),
        ("domain/ui/settings.rs", "pub enum CredentialsError", "CredentialsError", crate::domain::ui::settings::CredentialsError::ui_samples().len()),
        ("domain/ui/settings.rs", "pub enum SettingsError", "SettingsError", crate::domain::ui::settings::SettingsError::ui_samples().len()),
        ("domain/ui/settings.rs", "pub struct RecentFoldersError", "RecentFoldersError", crate::domain::ui::settings::RecentFoldersError::ui_samples().len()),
        ("domain/workspace/workspace.rs", "pub enum WorkspaceError", "WorkspaceError", crate::domain::workspace::workspace::WorkspaceError::ui_samples().len()),
        ("domain/llm/llm.rs", "pub enum LlmError", "LlmError", crate::domain::llm::llm::LlmError::ui_samples().len()),
        ("domain/agents/mcp.rs", "pub enum McpConfigError", "McpConfigError", crate::domain::agents::mcp::McpConfigError::ui_samples().len()),
        ("domain/agents/mcp.rs", "pub enum McpError", "McpError", crate::domain::agents::mcp::McpError::ui_samples().len()),
        ("infra/stores/index_store.rs", "pub enum IndexStoreError", "IndexStoreError", crate::infra::stores::index_store::IndexStoreError::ui_samples().len()),
        ("services/index/repo_index.rs", "pub enum RepoSyncError", "RepoSyncError", crate::services::index::repo_index::RepoSyncError::ui_samples().len()),
        ("services/index/workspace_index.rs", "pub enum WorkspaceIndexError", "WorkspaceIndexError", crate::services::index::workspace_index::WorkspaceIndexError::ui_samples().len()),
        ("domain/chat/turn.rs", "pub enum DecisionError", "DecisionError", crate::domain::chat::turn::DecisionError::ui_samples().len()),
        ("services/chat/llm_chat/mod.rs", "pub enum TurnError", "TurnError", crate::services::chat::llm_chat::TurnError::ui_samples().len()),
        ("services/chat/turn_setup.rs", "pub enum TurnSetupError", "TurnSetupError", crate::services::chat::turn_setup::TurnSetupError::ui_samples().len()),
        ("domain/chat/chat_record.rs", "pub enum ChatError", "ChatError", crate::domain::chat::chat_record::ChatError::ui_samples().len()),
        ("domain/workspace/git_branches.rs", "pub enum WorktreeError", "WorktreeError", crate::domain::workspace::git_branches::WorktreeError::ui_samples().len()),
        ("domain/chat/turn.rs", "pub enum TurnBusy", "TurnBusy", crate::domain::chat::turn::TurnBusy::ui_samples().len()),
        ("domain/ui/viewer.rs", "pub enum ViewerError", "ViewerError", crate::domain::ui::viewer::ViewerError::ui_samples().len()),
        ("domain/workspace/git_branches.rs", "pub enum GitBranchError", "GitBranchError", crate::domain::workspace::git_branches::GitBranchError::ui_samples().len()),
        ("domain/workspace/git_changes.rs", "pub enum GitChangesError", "GitChangesError", crate::domain::workspace::git_changes::GitChangesError::ui_samples().len()),
        ("domain/pages/board.rs", "pub enum BoardError", "BoardError", crate::domain::pages::board::BoardError::ui_samples().len()),
        ("domain/ui/catalog.rs", "pub enum CatalogError", "CatalogError", crate::domain::ui::catalog::CatalogError::ui_samples().len()),
        ("domain/pages/mongo.rs", "pub enum MongoError", "MongoError", crate::domain::pages::mongo::MongoError::ui_samples().len()),
        ("domain/pages/kafka.rs", "pub enum KafkaError", "KafkaError", crate::domain::pages::kafka::KafkaError::ui_samples().len()),
        ("domain/pages/mongo.rs", "pub enum ParseKind", "ParseKind", crate::domain::pages::mongo::ParseKind::ui_samples().len()),
        ("domain/pages/mongo.rs", "pub enum Shape", "Shape", crate::domain::pages::mongo::Shape::ui_samples().len()),
        ("domain/pages/prototype.rs", "pub enum PrototypeError", "PrototypeError", crate::domain::pages::prototype::PrototypeError::ui_samples().len()),
        ("domain/pages/mail.rs", "pub enum MailError", "MailError", crate::domain::pages::mail::MailError::ui_samples().len()),
        ("domain/pages/calendar/mod.rs", "pub enum CalendarError", "CalendarError", crate::domain::pages::calendar::CalendarError::ui_samples().len()),
        ("domain/pages/meeting.rs", "pub enum MeetingError", "MeetingError", crate::domain::pages::meeting::MeetingError::ui_samples().len()),
        ("domain/pages/artifacts.rs", "pub enum ArtifactError", "ArtifactError", crate::domain::pages::artifacts::ArtifactError::ui_samples().len()),
        ("domain/chat/dictation.rs", "pub enum DictationError", "DictationError", crate::domain::chat::dictation::DictationError::ui_samples().len()),
        ("domain/workspace/code_host.rs", "pub enum CodeHostError", "CodeHostError", crate::domain::workspace::code_host::CodeHostError::ui_samples().len()),
        ("domain/pages/http_client.rs", "pub enum HttpError", "HttpError", crate::domain::pages::http_client::HttpError::ui_samples().len()),
        ("domain/pages/http_client.rs", "pub enum StandFailure", "StandFailure", crate::domain::pages::http_client::StandFailure::ui_samples().len()),
        ("domain/ui/updates.rs", "pub enum UpdateError", "UpdateError", crate::domain::ui::updates::UpdateError::ui_samples().len()),
        ("infra/stores/daily_metrics.rs", "pub enum DailyMetricsError", "DailyMetricsError", crate::infra::stores::daily_metrics::DailyMetricsError::ui_samples().len()),
        ("infra/stores/tool_call_log.rs", "pub enum ToolCallLogError", "ToolCallLogError", crate::infra::stores::tool_call_log::ToolCallLogError::ui_samples().len()),
        ("domain/pages/kube.rs", "pub enum KubeError", "KubeError", crate::domain::pages::kube::KubeError::ui_samples().len()),
        ("domain/pages/kube_page.rs", "pub enum KubePageError", "KubePageError", crate::domain::pages::kube_page::KubePageError::ui_samples().len()),
        ("domain/pages/web_search.rs", "pub enum WebSearchError", "WebSearchError", crate::domain::pages::web_search::WebSearchError::ui_samples().len()),
        ("domain/agents/skills.rs", "pub enum SkillError", "SkillError", crate::domain::agents::skills::SkillError::ui_samples().len()),
        ("domain/workspace/file_tree.rs", "pub enum FileTreeError", "FileTreeError", crate::domain::workspace::file_tree::FileTreeError::ui_samples().len()),
        ("domain/agents/hooks.rs", "pub enum HooksConfigError", "HooksConfigError", crate::domain::agents::hooks::HooksConfigError::ui_samples().len()),
    ];
    let mut failures = Vec::new();
    for (file, decl, name, samples) in cases {
        let text = fs::read_to_string(crate_dir().join("src").join(file)).unwrap();
        let at = text.find(decl).unwrap_or_else(|| panic!("{decl} not found in {file}"));
        // A tuple struct's `#[error]` sits above its one-line declaration.
        let above = text[..at].lines().rev().take_while(|line| line.trim_start().starts_with("#[")).filter(|line| line.contains("#[error")).count();
        let rest = &text[at..];
        let first = rest.lines().next().unwrap();
        let block = if first.ends_with(';') { first } else { rest.split("\n}").next().unwrap() };
        let variants = block.matches("#[error").count() + above;
        if variants != *samples {
            failures.push(format!("{name}: {variants} variants, {samples} samples"));
        }
    }
    assert!(failures.is_empty(), "ui_samples is out of step with the enums:\n{}", failures.join("\n"));
}

/// Which window may call which command, as the built app resolves it from
/// `capabilities/` and the commands `build.rs` declares: the main window all
/// of them, a Markdown viewer only its own — it shows a file and nothing more,
/// so a page it renders cannot write files or start a turn.
///
/// Two commands beyond its own are the viewer's too: reporting a failure of
/// the window itself and naming the table that takes it. A viewer that loses
/// its render to an exception gets the same card and the same row as the main
/// window, and neither command reads or writes anything else.
#[test]
fn a_viewer_window_may_call_only_its_own_commands() {
    let mut context: tauri::Context<tauri::test::MockRuntime> = tauri::generate_context!(test = true);
    let authority = context.runtime_authority_mut();
    let allowed = |command: &str, window: &str| {
        authority.resolve_access(command, window, window, &tauri::ipc::Origin::Local).is_some()
    };
    let viewer = format!("{}1", crate::commands::window::viewer::LABEL);
    let commands = commands();
    let reports_its_own_failure = ["frontend_log_append", "logs_path"];

    // Undeclared, the ACL knows no app command at all — and the runtime then
    // lets every window call every one (`webview/mod.rs`, `has_app_manifest`).
    assert!(
        commands.iter().any(|command| allowed(&command.name, "main")),
        "the app declares no commands, so every window may call every one — build.rs passes them to AppManifest"
    );
    let mut failures = Vec::new();
    for command in commands {
        let name = command.name.as_str();
        if !allowed(name, "main") {
            failures.push(format!("{name}: refused in the main window"));
        }
        let its_own = name.starts_with("viewer_") || reports_its_own_failure.contains(&name);
        if allowed(name, &viewer) != its_own {
            failures.push(format!("{name}: {} in a viewer", if allowed(name, &viewer) { "allowed" } else { "refused" }));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

/// What a rewind accounts for is decided per tool on the backend
/// (`ToolName::rewind_sees`, a match the compiler holds complete); the window
/// counts the rest from its copy, `ACCOUNTED` in `src/lib/rewind.ts`. Names
/// there that are no tool any more are older chats' and stay.
#[test]
fn every_tools_rewind_flag_matches_the_window() {
    use crate::domain::chat::tools::ToolName;
    let rewind = fs::read_to_string(crate_dir().join("../src/lib/rewind.ts")).unwrap();
    let set = rewind.split("const ACCOUNTED = new Set([").nth(1).and_then(|rest| rest.split("]);").next()).unwrap();
    let window: HashSet<&str> = code_ts(set).flat_map(|line| line.split('"').skip(1).step_by(2)).collect();
    assert!(window.len() > 10, "read {} names from ACCOUNTED: its shape changed?", window.len());
    let failures: Vec<String> = ToolName::ALL
        .iter()
        .filter(|tool| tool.rewind_sees() != window.contains(tool.wire_name()))
        .map(|tool| format!("{}: rewind_sees is {}, ACCOUNTED says {}", tool.wire_name(), tool.rewind_sees(), !tool.rewind_sees()))
        .collect();
    assert!(failures.is_empty(), "src/lib/rewind.ts is out of step with ToolName::rewind_sees:\n{}", failures.join("\n"));
}

/// TypeScript lines that are not `//` comments.
fn code_ts(text: &str) -> impl Iterator<Item = &str> {
    text.lines().map(str::trim).filter(|line| !line.starts_with("//"))
}

/// The version the About box shows and the one a gateway reads in
/// `User-Agent: Kibo-Agent/{version}` come from two files: the first is the
/// bundle's, which the window reads with `getVersion()` (`src/lib/window/window.ts`);
/// the second is `env!("CARGO_PKG_VERSION")`, the crate's. One release commit
/// bumps both (`release: 0.10.0`), and nothing else ties them — a bump that
/// touches only the first leaves an app telling every gateway it is older than
/// its own About box says.
///
/// Not covered: a build from `main`, whose workflow overrides the bundle's
/// version and only that (`.github/workflows/build-release.yml`), so there the
/// two differ on purpose until the header reads its version at run time.
#[test]
fn the_version_in_the_window_is_the_one_the_build_sends() {
    let conf = fs::read_to_string(crate_dir().join("tauri.conf.json")).unwrap();
    let bundle = conf
        .lines()
        .find_map(|line| line.trim().strip_prefix("\"version\": \""))
        .and_then(|rest| rest.split('"').next())
        .unwrap_or_default();
    assert!(!bundle.is_empty(), "no version in tauri.conf.json: its shape changed?");
    assert_eq!(
        bundle,
        env!("CARGO_PKG_VERSION"),
        "src-tauri/tauri.conf.json and src-tauri/Cargo.toml are bumped together"
    );
}

/// The mode picked is read back on both sides, and neither line is under a test
/// of its own: `App` is not rendered in tests, and the builder runs only in the app.
#[test]
fn the_mode_picked_comes_back_when_the_app_starts() {
    let lib_rs = fs::read_to_string(crate_dir().join("src/lib.rs")).unwrap();
    assert!(lib_rs.contains("AgentState::restored()"), "the backend starts without the mode picked last");
    let app = fs::read_to_string(crate_dir().join("../src/App.tsx")).unwrap();
    assert!(app.contains("getConversationMode)"), "the window does not ask which mode turns run in");
}

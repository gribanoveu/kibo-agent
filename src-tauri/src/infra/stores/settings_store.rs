//! `settings.json`, read and written whole.

use std::fs;
use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard, PoisonError};

use crate::domain::ui::settings::{AppSettings, SettingsError};
use crate::infra::app_dir;

const FILE: &str = "settings.json";

/// Held from the read to the write of an [`update`]:
/// a turn pinning its model and Settings saving a toggle each read the file,
/// and without it the second write puts back what the first one changed.
///
/// ponytail: one lock for the whole file, the file being small and written
/// rarely. If writes ever queue behind it, split the file, not the lock.
static WRITING: Mutex<()> = Mutex::new(());

fn writing() -> MutexGuard<'static, ()> {
    // Poisoned means a writer panicked between read and write: the file is
    // still whole (the rename is atomic), so there is nothing to protect.
    WRITING.lock().unwrap_or_else(PoisonError::into_inner)
}

pub fn path() -> Result<PathBuf, SettingsError> {
    Ok(app_dir::dir().map_err(SettingsError::AppDir)?.join(FILE))
}

/// A missing file is the first run, not an error.
pub fn load() -> Result<AppSettings, SettingsError> {
    let path = path()?;
    let text = match fs::read_to_string(&path) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(AppSettings::default()),
        Err(e) => return Err(SettingsError::Read(e)),
    };
    // A file that does not parse is reported, never quietly replaced by the
    // defaults: the next save would then write those defaults over whatever
    // the user actually had, turning one bad character into a lost
    // configuration.
    serde_json::from_str(&text).map_err(SettingsError::Parse)
}

/// Writes the settings whole — for tests that set the scene. The app changes
/// them through [`update`]: `load` then `save` loses whatever another thread
/// wrote in between.
#[cfg(test)]
pub fn save(settings: &AppSettings) -> Result<(), SettingsError> {
    let _writing = writing();
    write(settings)
}

fn write(settings: &AppSettings) -> Result<(), SettingsError> {
    app_dir::ensure().map_err(SettingsError::Write)?;
    let text = serde_json::to_string_pretty(settings).map_err(SettingsError::Serialize)?;
    app_dir::write_private(&path()?, text.as_bytes()).map_err(SettingsError::Write)
}

/// Reads the settings, lets `change` edit them, and writes them back, with no
/// other write in between. Fails on settings it cannot read rather than save
/// the defaults over them. `change` must not save settings itself — the lock
/// is not reentrant.
pub fn update<T>(change: impl FnOnce(&mut AppSettings) -> T) -> Result<T, SettingsError> {
    let _writing = writing();
    let mut settings = load()?;
    let out = change(&mut settings);
    write(&settings)?;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::ui::settings::{LlmSettings, ProviderConfig};
    use crate::testing::with_app_dir;

    fn settings() -> AppSettings {
        AppSettings {
            onboarding: Some(crate::domain::ui::settings::OnboardingStatus::Finished),
            llm: LlmSettings {
                active_provider_id: Some("local".to_string()),
                providers: vec![ProviderConfig {
                    id: "local".to_string(),
                    base_url: "http://127.0.0.1:1234/v1".to_string(),
                    model: Some("qwen".to_string()),
                    ..Default::default()
                }],
                debug_logging: true,
                reply_language: crate::domain::ui::settings::ReplyLanguage::Russian,
                agent_prompt: crate::domain::ui::settings::AgentPrompt::Variant2,
                turn_limits: crate::domain::ui::settings::TurnLimits { rounds: 120, budget: 600, parallel: 4 },
            },
            skills: crate::domain::ui::settings::OptOut { disabled: vec!["release".to_string()] },
            skill_sources: crate::domain::ui::settings::SkillSources(crate::domain::ui::settings::OptOut { disabled: vec!["agents".to_string()] }),
            rules: crate::domain::ui::settings::OptOut { disabled: vec!["/repo/AGENTS.md".to_string()] },
            features: [("board".to_string(), true)].into(),
            feature_tools: crate::domain::ui::settings::OptOut { disabled: vec!["mongodb".to_string()] },
            layout_correction_switch_off: false,
            meeting_auto_process: true,
            meeting_denoise: Some(false),
            meeting_microphone: Some("coreaudio:BuiltInMicrophoneDevice".to_string()),
            http_script_trust: [("c".to_string(), "h".to_string())].into(),
            http_scripts_on: [("c".to_string(), ["s".to_string()].into())].into(),
            folder_trust: {
                let mut trust = crate::domain::ui::settings::FolderTrust::default();
                trust.set(std::path::Path::new("/repo"), true);
                trust
            },
            tool_log: crate::domain::ui::settings::ToolLogSettings { enabled: false },
            approval: crate::domain::ui::settings::ApprovalMemory {
                remember: crate::domain::ui::settings::RememberScope::Repository,
                ask_chats: vec!["c1".to_string()],
                ask_folders: vec!["/repo".to_string()],
            },
            conversation_mode: crate::domain::chat::conversation_mode::PickedMode::Analyst,
            kube: crate::domain::ui::settings::KubeSettings {
                configs: vec![crate::domain::ui::settings::Kubeconfig {
                    name: "prod".to_string(),
                    path: "/home/me/.kube/prod".to_string(),
                    production: true,
                }],
                active: Some("prod".to_string()),
                typed_namespaces: [("prod".to_string(), vec!["payments".to_string()])].into(),
                page: Some(crate::domain::pages::kube::KubePin {
                    kubeconfig: "prod".to_string(),
                    context: Some("eks".to_string()),
                    namespace: Some("orders".to_string()),
                    writes: false,
                }),
            },
            web_search: Some(crate::domain::ui::settings::WebSearchBackend::Searxng),
            searxng_url: Some("http://searx.lan:8888/".to_string()),
            shell: Some(crate::domain::chat::command_exec::ShellKind::GitBash),
            catalog_sources: vec!["https://cat.example/".to_string()],
            web_search_agent: Some(crate::domain::ui::settings::WebSearchBackend::Tavily),
            ui_language: crate::domain::ui::settings::UiLanguage::Russian,
        }
    }

    /// Values saved before the variants settled on `variant-1` and `variant-2`
    /// still read as the variant they meant.
    #[test]
    fn old_agent_prompt_values_keep_the_selected_variant() {
        for (old, current) in [("b", "variant-1"), ("c3", "variant-2"), ("v3", "variant-2")] {
            let llm: LlmSettings = serde_json::from_value(serde_json::json!({ "agentPrompt": old })).unwrap();
            assert_eq!(serde_json::to_value(llm).unwrap()["agentPrompt"], current);
        }
    }

    /// Two threads changing different settings at once — a turn pinning its
    /// model while Settings saves a toggle — both land.
    #[test]
    fn concurrent_updates_keep_every_change() {
        with_app_dir("settings-concurrent", || {
            let writer = |field: fn(&mut AppSettings) -> &mut Vec<String>, tag: &'static str| {
                std::thread::spawn(move || {
                    for i in 0..40 {
                        update(|s| field(s).push(format!("{tag}{i}"))).unwrap();
                    }
                })
            };
            let skills = writer(|s| &mut s.skills.disabled, "s");
            let rules = writer(|s| &mut s.rules.disabled, "r");
            skills.join().unwrap();
            rules.join().unwrap();

            let saved = load().unwrap();
            assert_eq!(saved.skills.disabled.len(), 40, "skills lost an update");
            assert_eq!(saved.rules.disabled.len(), 40, "rules lost an update");
        });
    }

    #[test]
    fn nothing_saved_yet_reads_as_the_defaults() {
        with_app_dir("settings-empty", || {
            assert_eq!(load().unwrap(), AppSettings::default());
        });
    }

    #[test]
    fn settings_round_trip() {
        with_app_dir("settings-round-trip", || {
            save(&settings()).unwrap();
            assert_eq!(load().unwrap(), settings());
        });
    }

    /// Defaulting here would make the next save overwrite the file that
    /// failed to parse — one stray character, and the configuration is gone.
    #[test]
    fn a_damaged_file_is_an_error_not_a_silent_reset() {
        with_app_dir("settings-damaged", || {
            save(&settings()).unwrap();
            fs::write(path().unwrap(), "{ not json").unwrap();

            assert!(matches!(load(), Err(SettingsError::Parse(_))));
        });
    }

    /// Settings written by a newer build, or by hand, keep whatever this
    /// build knows and ignore the rest rather than refusing to start.
    #[test]
    fn unknown_fields_are_ignored() {
        with_app_dir("settings-unknown", || {
            app_dir::ensure().unwrap();
            fs::write(
                path().unwrap(),
                r#"{"llm":{"debugLogging":true},"somethingElse":{"a":1}}"#,
            )
            .unwrap();

            assert!(load().unwrap().llm.debug_logging);
        });
    }
}

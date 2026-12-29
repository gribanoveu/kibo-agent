//! Configuring the provider a turn talks to.
//!
//! The API key travels in one direction only. It goes in through
//! [`llm_api_key_save`], is sealed, and never comes back out: what the window
//! can learn is whether one exists. Everything else about a provider is
//! ordinary, readable configuration.

use std::sync::Arc;

use secrecy::SecretString;
use serde::Serialize;
use tauri::{AppHandle, Emitter, Runtime, State};

use std::path::{Path, PathBuf};

use crate::domain::chat::command_exec::{ShellKind, ShellOption};
use crate::domain::pages::kube::{KubeContexts, KubePin};
use crate::domain::llm::provider_meter::ProviderMeter;
use crate::domain::ui::settings::{OnboardingStatus, SettingsError};
use crate::domain::ui::settings::{AgentPrompt, KubeSettings, Kubeconfig, ProviderConfig, ReplyLanguage, TurnLimits, UiLanguage, WebSearchBackend, WebSearchPlace};
use crate::infra::kube::kube_client::Clusters;
use crate::infra::stores::master_key::{self, KeyStore};
use crate::infra::http::http_agent;
use crate::infra::llm::llm_credentials_store;
use crate::infra::stores::settings_store;
use crate::services::pages::kube_changes;
use crate::services::pages::kubeconfigs;
use crate::services::chat::llm_session;
use crate::services::pages::web_search;
use crate::domain::ui::ui_error::UiError;

/// The interface language was saved: every window re-reads it and rewrites
/// its own texts (`docs/65-interface-language.md`).
pub const UI_LANGUAGE_EVENT: &str = "ui-language:changed";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderView {
    #[serde(flatten)]
    config: ProviderConfig,
    /// Whether a key is stored — never the key itself.
    has_api_key: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmSettingsView {
    onboarding: Option<OnboardingStatus>,
    providers: Vec<ProviderView>,
    active_provider_id: Option<String>,
    debug_logging: bool,
    reply_language: ReplyLanguage,
    agent_prompt: AgentPrompt,
    turn_limits: TurnLimits,
    /// Where the key the API keys are sealed under is kept.
    key_store: KeyStore,
    /// Why the saved API keys cannot be read, when they cannot — every
    /// provider then shows no key, and this says it is not that none was saved.
    key_error: Option<String>,
}

/// Off the main thread: whether each provider has a key is asked of the key
/// store, which may be the system keychain.
#[tauri::command]
pub async fn llm_settings_get() -> Result<LlmSettingsView, UiError> {
    crate::commands::blocking(llm_settings_view).await
}

#[tauri::command]
pub fn onboarding_set(status: OnboardingStatus) -> Result<(), UiError> {
    settings_store::update(|s| s.onboarding = Some(status)).map_err(UiError::from)
}

fn llm_settings_view() -> Result<LlmSettingsView, UiError> {
    let app = settings_store::load().map_err(UiError::from)?;
    let settings = app.llm;
    let mut key_error = None;
    let providers = settings
        .providers
        .into_iter()
        .map(|config| ProviderView {
            has_api_key: llm_credentials_store::has_api_key(&config.id).unwrap_or_else(|e| {
                key_error.get_or_insert(e.to_string());
                false
            }),
            config,
        })
        .collect();
    Ok(LlmSettingsView {
        onboarding: app.onboarding,
        providers,
        key_error,
        active_provider_id: settings.active_provider_id,
        debug_logging: settings.debug_logging,
        reply_language: settings.reply_language,
        agent_prompt: settings.agent_prompt,
        turn_limits: settings.turn_limits,
        key_store: master_key::store(),
    })
}

/// Off the main thread: a rename reaches the key store, which may be the system
/// keychain and may wait on the user.
#[tauri::command]
pub async fn llm_provider_save(provider: ProviderConfig, renamed_from: Option<String>) -> Result<(), UiError> {
    crate::commands::blocking(move || save_provider(provider, renamed_from.as_deref())).await
}

fn save_provider(mut provider: ProviderConfig, renamed_from: Option<&str>) -> Result<(), UiError> {
    if provider.id.trim().is_empty() {
        return Err(SettingsError::ProviderNeedsName.into());
    }
    if provider.base_url.trim().is_empty() {
        return Err(SettingsError::ProviderNeedsUrl.into());
    }
    if provider.temperature.is_some_and(|t| !(0.0..=2.0).contains(&t)) {
        return Err(SettingsError::TemperatureRange.into());
    }
    if provider.top_p.is_some_and(|p| !(0.0..=1.0).contains(&p)) {
        return Err(SettingsError::TopPRange.into());
    }
    // Refused here rather than at the first turn, where a certificate that
    // does not parse would read as a provider that does not answer.
    provider.trusted_cert_pem = provider.trusted_cert_pem.filter(|pem| !pem.trim().is_empty());
    if let Some(pem) = &provider.trusted_cert_pem {
        http_agent::parse_trusted_certs(pem).map_err(|e| SettingsError::Certificate { reason: e.0 })?;
    }
    llm_session::save_provider(provider, renamed_from).map_err(UiError::from)
}

#[tauri::command]
pub fn llm_provider_remove(id: String) -> Result<(), UiError> {
    llm_session::remove_provider(&id).map_err(UiError::from)
}

/// Seals the key under the app master key. There is no command that reads one
/// back, which is the point.
#[tauri::command]
pub async fn llm_api_key_save(id: String, key: String) -> Result<(), UiError> {
    crate::commands::blocking(move || save_api_key(&id, &key)).await
}

fn save_api_key(id: &str, key: &str) -> Result<(), UiError> {
    if key.trim().is_empty() {
        return llm_credentials_store::delete_api_key(id).map_err(UiError::from);
    }
    llm_credentials_store::save_api_key(id, key.trim()).map_err(UiError::from)
}

/// Which search `webSearch` asks in `place` (`services::pages::web_search::backend`).
#[tauri::command]
pub async fn web_search_backend_get(place: WebSearchPlace) -> Result<WebSearchBackend, UiError> {
    // Whether a Tavily key is saved may be asked of the key store.
    crate::commands::blocking(move || web_search::backend(place)).await
}

#[tauri::command]
pub fn web_search_backend_set(place: WebSearchPlace, backend: WebSearchBackend) -> Result<(), UiError> {
    settings_store::update(|s| s.set_web_search(place, backend)).map_err(UiError::from)
}

/// The shells there are to pick from — none off Windows — and the one in use.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellChoices {
    options: Vec<ShellOption>,
    chosen: Option<ShellKind>,
}

#[tauri::command]
pub fn shell_choices_get() -> ShellChoices {
    let options = crate::infra::process::shells::available();
    let chosen = ShellOption::pick(settings_store::load().ok().and_then(|s| s.shell), &options).map(|o| o.kind);
    ShellChoices { options, chosen }
}

/// From the next command and the next terminal tab on.
#[tauri::command]
pub fn shell_set(kind: ShellKind) -> Result<(), UiError> {
    settings_store::update(|s| s.shell = Some(kind)).map_err(UiError::from)
}

/// Where the user's SearXNG answers, as saved or the default.
#[tauri::command]
pub fn web_search_searxng_url_get() -> String {
    web_search::searxng_url()
}

/// Saves the SearXNG address, as the base its `/search` is joined to.
#[tauri::command]
pub fn web_search_searxng_url_set(url: String) -> Result<String, UiError> {
    let base = crate::domain::pages::web_search::searxng_base(&url).map_err(UiError::raw)?;
    settings_store::update(|s| s.searxng_url = Some(base.to_string())).map_err(UiError::from)?;
    Ok(base.to_string())
}

/// Whether a key for the chat's web search is saved — all the window learns
/// of it (`docs/24-web-search.md`).
#[tauri::command]
pub async fn web_search_key_status() -> Result<bool, UiError> {
    crate::commands::blocking(crate::infra::llm::tavily::has_saved_key).await
}

/// Seals the Tavily key beside the providers'; an empty one deletes it.
#[tauri::command]
pub async fn web_search_key_save(key: String) -> Result<(), UiError> {
    crate::commands::blocking(move || save_api_key(crate::infra::llm::tavily::KEY_ID, &key)).await
}

/// What the saved key has spent, asked of Tavily; `None` without a key. A
/// refused key says so here, where the user can fix it.
#[tauri::command]
pub async fn web_search_usage() -> Result<Option<crate::domain::pages::web_search::WebUsage>, UiError> {
    use crate::domain::pages::web_search::WebSearchError;
    let asked = tauri::async_runtime::spawn_blocking(crate::infra::llm::tavily::saved_usage)
        .await
        .map_err(|e| UiError::internal(format!("the usage thread failed: {e}")))?;
    match asked {
        None => Ok(None),
        Some(Ok(usage)) => Ok(Some(usage)),
        Some(Err(WebSearchError::KeyRefused)) => Err(SettingsError::TavilyKeyRefused.into()),
        Some(Err(e)) => Err(SettingsError::TavilyBalance { reason: e.to_string() }.into()),
    }
}

/// Moves the master key between the key file and the OS keychain. Off the
/// main thread: the keychain may put up a prompt and wait for the user.
#[tauri::command]
pub async fn llm_key_store_set(store: KeyStore) -> Result<(), UiError> {
    tauri::async_runtime::spawn_blocking(move || master_key::move_to(store))
        .await
        .map_err(|e| UiError::internal(format!("the key thread failed: {e}")))?
        .map_err(UiError::from)
}

#[tauri::command]
pub fn llm_active_provider_set(id: Option<String>) -> Result<(), UiError> {
    llm_session::set_active_provider(id).map_err(UiError::from)
}

#[tauri::command]
pub fn llm_debug_logging_set(enabled: bool) -> Result<(), UiError> {
    llm_session::set_debug_logging(enabled).map_err(UiError::from)
}

#[tauri::command]
pub fn llm_agent_prompt_set(prompt: AgentPrompt) -> Result<(), UiError> {
    llm_session::set_agent_prompt(prompt).map_err(UiError::from)
}

/// The language replies are asked in, from the next turn on.
#[tauri::command]
pub fn llm_reply_language_set(language: ReplyLanguage) -> Result<(), UiError> {
    llm_session::set_reply_language(language).map_err(UiError::from)
}

/// The interface language, as saved; `auto` is the system's.
#[tauri::command]
pub fn ui_language_get() -> Result<UiLanguage, UiError> {
    Ok(settings_store::load().map_err(UiError::from)?.ui_language)
}

/// The language every window writes its own texts in, from the moment it is
/// saved: the others re-read on [`UI_LANGUAGE_EVENT`].
#[tauri::command]
pub fn ui_language_set<R: Runtime>(app: AppHandle<R>, language: UiLanguage) -> Result<(), UiError> {
    settings_store::update(|s| s.ui_language = language).map_err(UiError::from)?;
    // The menu bar is the app's own text the window cannot draw: rebuild it
    // in the new language. The setting is saved either way; a menu that did
    // not rebuild is logged, not a failed save (docs/65, LC-3). muda makes
    // menu items only on the main thread — a sync command runs there in the
    // app; a test calls it from its own thread, and there the rebuild is
    // skipped (the menu's texts are tested in menu.rs).
    #[cfg(target_os = "macos")]
    if objc2::MainThreadMarker::new().is_some() {
        if let Err(e) = crate::menu::build(&app).and_then(|menu| app.set_menu(menu)) {
            eprintln!("the menu did not rebuild: {e}");
        }
        if let Err(e) = crate::tray::rebuild(&app) {
            eprintln!("the tray menu did not rebuild: {e}");
        }
    }
    let _ = app.emit(UI_LANGUAGE_EVENT, ());
    Ok(())
}

/// How far an agent turn may run, from the next turn on.
#[tauri::command]
pub fn llm_turn_limits_set(limits: TurnLimits) -> Result<(), UiError> {
    // A zero would end every turn before its first round — or refuse it.
    if limits.rounds == 0 || limits.budget == 0 || limits.parallel == 0 {
        return Err(SettingsError::TurnLimit.into());
    }
    llm_session::set_turn_limits(limits).map_err(UiError::from)
}

/// The kubeconfig files Chat mode's Kubernetes role knows of, and the one picked.
#[tauri::command]
pub fn kube_settings_get() -> Result<KubeSettings, UiError> {
    kubeconfigs::list().map_err(UiError::from)
}

/// Adds a kubeconfig, or replaces the one of that name. Refused unless a file is
/// there now: a typo found here beats one found as a command the model wrote fails.
#[tauri::command]
pub fn kubeconfig_save(name: String, path: String) -> Result<(), UiError> {
    let name = name.trim();
    if name.is_empty() {
        return Err(SettingsError::KubeconfigNeedsName.into());
    }
    let path = expand_home(path.trim()).ok_or(SettingsError::AppDir(crate::domain::ui::settings::AppDirError::NoHome))?;
    if !path.is_absolute() {
        return Err(SettingsError::KubeconfigNeedsPath.into());
    }
    if !path.is_file() {
        return Err(SettingsError::KubeconfigMissing { path: path.display().to_string() }.into());
    }
    let config = Kubeconfig { name: name.to_string(), path: path.to_string_lossy().into_owned(), production: false };
    kubeconfigs::save(config).map_err(UiError::from)
}

/// The user's mark that a kubeconfig's clusters are production: changes
/// there always ask.
#[tauri::command]
pub fn kubeconfig_production_set(name: String, production: bool) -> Result<(), UiError> {
    kubeconfigs::set_production(&name, production).map_err(UiError::from)
}

#[tauri::command]
pub fn kubeconfig_remove(name: String) -> Result<(), UiError> {
    kubeconfigs::remove(&name).map_err(UiError::from)
}

/// The one the Kubernetes role works with, from its next reply on.
#[tauri::command]
pub fn kubeconfig_pick(name: Option<String>) -> Result<(), UiError> {
    kubeconfigs::pick(name).map_err(UiError::from)
}

/// A kubeconfig's contexts and its current one, from the file — no cluster is asked.
#[tauri::command]
pub fn kube_contexts(kubeconfig: String) -> Result<KubeContexts, UiError> {
    kubeconfigs::contexts(&kubeconfig).map_err(UiError::from)
}

/// The namespaces a chat's menu offers: the file's, the ones typed before, and
/// the cluster's when this identity may list them. A live call, off the IPC loop.
#[tauri::command]
pub async fn kube_namespaces(pin: KubePin, clusters: State<'_, Arc<Clusters>>) -> Result<kubeconfigs::Namespaces, UiError> {
    let clusters = clusters.inner().clone();
    tauri::async_runtime::spawn_blocking(move || kubeconfigs::namespaces(&pin, &clusters))
        .await
        .map_err(|e| UiError::internal(format!("the request thread failed: {e}")))?
        .map_err(UiError::from)
}

/// A namespace typed in a chat's panel, offered again for that kubeconfig.
#[tauri::command]
pub fn kube_namespace_remember(kubeconfig: String, namespace: String) -> Result<(), UiError> {
    let namespace = namespace.trim();
    if namespace.is_empty() {
        return Err(SettingsError::NamespaceNeedsName.into());
    }
    kubeconfigs::remember_namespace(&kubeconfig, namespace).map_err(UiError::from)
}

/// What the app changed in the user's clusters and can still put back, newest first.
#[tauri::command]
pub fn kube_changes() -> Result<Vec<crate::domain::pages::kube::KubeChange>, UiError> {
    kube_changes::list().map_err(UiError::from)
}

/// The runbooks a Kubernetes chat is told of — the app's and the user's — and
/// the folder the user's are read from.
#[derive(serde::Serialize)]
pub struct Runbooks {
    dir: String,
    runbooks: Vec<crate::domain::pages::runbooks::Runbook>,
}

#[tauri::command]
pub fn kube_runbooks() -> Result<Runbooks, UiError> {
    use crate::domain::pages::runbooks::{merged, Shelf};
    use crate::infra::stores::runbooks_store;
    Ok(Runbooks {
        dir: runbooks_store::dir(Shelf::Kubernetes)?.to_string_lossy().into_owned(),
        runbooks: merged(Shelf::Kubernetes, runbooks_store::own(Shelf::Kubernetes)),
    })
}

/// `~/.kube/config` as the shell would read it; any other path as it is.
fn expand_home(path: &str) -> Option<PathBuf> {
    match path.strip_prefix('~') {
        Some(rest) if rest.is_empty() || rest.starts_with('/') || rest.starts_with('\\') => {
            Some(dirs::home_dir()?.join(rest.trim_start_matches(['/', '\\'])))
        }
        _ => Some(Path::new(path).to_path_buf()),
    }
}

/// Asks the provider what it serves. A live call, so it is also the one thing
/// that proves the base URL and the key are both right.
#[tauri::command]
pub async fn llm_models_list(id: Option<String>) -> Result<Vec<String>, UiError> {
    tauri::async_runtime::spawn_blocking(move || {
        let session = llm_session::resolve(id.as_deref()).map_err(UiError::from)?;
        session
            .provider
            .list_models()
            .map(|models| models.into_iter().map(|m| m.id).collect())
            .map_err(UiError::from)
    })
    .await
    .map_err(|e| UiError::internal(format!("the request thread failed: {e}")))?
}

/// What a provider serves, asked from the settings form before it is saved —
/// so a refresh reflects the URL, key and certificate as typed. `api_key`
/// `None` uses the stored one.
#[tauri::command]
pub async fn llm_models_probe(provider: ProviderConfig, api_key: Option<String>) -> Result<Vec<String>, UiError> {
    tauri::async_runtime::spawn_blocking(move || {
        let api_key = api_key.filter(|k| !k.trim().is_empty()).map(|k| SecretString::from(k.trim().to_string()));
        llm_session::list_models_for(&provider, api_key).map_err(UiError::from)
    })
    .await
    .map_err(|e| UiError::internal(format!("the request thread failed: {e}")))?
}

/// What the provider `id` is says about its limit — DeepSeek's balance, OpenCode
/// Go's allowance windows (`docs/88-go-allowance.md`); `null` while the feature
/// is off or the provider does not say. A live call, read again after each
/// answer.
#[tauri::command]
pub async fn provider_meter(id: String) -> Result<Option<ProviderMeter>, UiError> {
    crate::commands::blocking(move || crate::services::pages::provider_meter::meter(&id)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::with_app_dir;

    #[test]
    fn onboarding_follows_the_data_directory() {
        with_app_dir("onboarding-reset", || {
            assert_eq!(llm_settings_view().unwrap().onboarding, None);
            for status in [OnboardingStatus::Started, OnboardingStatus::Dismissed, OnboardingStatus::Finished] {
                onboarding_set(status).unwrap();
                assert_eq!(llm_settings_view().unwrap().onboarding, Some(status));
            }
            std::fs::remove_file(settings_store::path().unwrap()).unwrap();
            assert_eq!(llm_settings_view().unwrap().onboarding, None);
        });
    }

    /// Every limit is at least one — a zero would end every turn before its
    /// first round, or refuse it.
    #[test]
    fn a_zero_turn_limit_is_refused() {
        with_app_dir("settings-zero-limits", || {
            let limits = TurnLimits { rounds: 100, budget: 500, parallel: 3 };
            for zero in [
                TurnLimits { rounds: 0, ..limits },
                TurnLimits { budget: 0, ..limits },
                TurnLimits { parallel: 0, ..limits },
            ] {
                assert!(llm_turn_limits_set(zero).is_err(), "{zero:?} must be refused");
            }
            llm_turn_limits_set(limits).expect("all ones and up are fine");
        });
    }

    /// `src/lib/settings/settings.ts` listens on this name.
    #[test]
    fn the_ui_language_channel_name_is_pinned() {
        assert_eq!(UI_LANGUAGE_EVENT, "ui-language:changed");
    }

    #[test]
    fn the_interface_language_is_saved_read_back_and_signalled() {
        use tauri::Listener;
        with_app_dir("ui-language", || {
            assert_eq!(ui_language_get().unwrap(), UiLanguage::Auto);
            let app = tauri::test::mock_app();
            let (tx, rx) = std::sync::mpsc::channel();
            app.handle().listen(UI_LANGUAGE_EVENT, move |_| { let _ = tx.send(()); });
            ui_language_set(app.handle().clone(), UiLanguage::Russian).unwrap();
            assert_eq!(ui_language_get().unwrap(), UiLanguage::Russian);
            rx.recv_timeout(std::time::Duration::from_secs(5)).expect("the change is signalled");
        });
    }

    /// A file that does not parse is reported, never overwritten with the
    /// defaults — the same rule `settings_store::update` keeps for every save.
    #[test]
    fn a_damaged_settings_file_refuses_the_language_save() {
        with_app_dir("ui-language-damaged", || {
            crate::infra::app_dir::ensure().unwrap();
            std::fs::write(settings_store::path().unwrap(), "{ not json").unwrap();
            let app = tauri::test::mock_app();
            assert!(ui_language_set(app.handle().clone(), UiLanguage::Russian).is_err());
            assert_eq!(std::fs::read_to_string(settings_store::path().unwrap()).unwrap(), "{ not json");
        });
    }

    /// Saved keys that do not open: a blob sealed under no key of this machine.
    fn break_the_keys() {
        let dir = crate::infra::app_dir::ensure().unwrap();
        crate::infra::app_dir::write_private(&dir.join("llm_credentials.enc"), b"ATLS not sealed by anyone").unwrap();
    }

    /// Every provider shows no key then, and Settings says it is not that none
    /// was saved.
    #[test]
    fn settings_say_why_no_key_shows() {
        with_app_dir("settings-broken-keys", || {
            wait(llm_provider_save(
                ProviderConfig {
                    id: "gateway".into(),
                    base_url: "https://llm.example/v1".into(),
                    ..Default::default()
                },
                None,
            ))
            .unwrap();
            assert_eq!(wait(llm_settings_get()).unwrap().key_error, None);

            break_the_keys();
            let view = wait(llm_settings_get()).unwrap();
            assert!(!view.providers[0].has_api_key);
            assert!(view.key_error.is_some_and(|why| why.contains("does not open")));
        });
    }

    /// A command run to its end, as the window awaits it.
    fn wait<F: std::future::Future>(command: F) -> F::Output {
        tauri::async_runtime::block_on(command)
    }

    #[test]
    fn a_searxng_address_is_saved_as_a_base_and_read_back() {
        with_app_dir("searxng-url", || {
            assert_eq!(web_search_searxng_url_get(), "http://localhost:8080/");
            assert_eq!(web_search_searxng_url_set(" http://searx.lan:8888/searx?q=x#top ".into()).unwrap(), "http://searx.lan:8888/searx/");
            assert_eq!(web_search_searxng_url_get(), "http://searx.lan:8888/searx/");
            assert_eq!(crate::domain::pages::web_search::searxng_base("http://localhost:8080").unwrap().join("search").unwrap().as_str(), "http://localhost:8080/search");
            for bad in ["localhost:8080", "ftp://searx.lan/", "not a url", "file:///etc/"] {
                assert!(web_search_searxng_url_set(bad.into()).is_err(), "{bad}");
            }
            assert_eq!(web_search_searxng_url_get(), "http://searx.lan:8888/searx/", "a refused address leaves the saved one");
        });
    }

    /// The key saved from Settings is the one a chat's turn searches with,
    /// and a provider's key beside it is neither read nor touched.
    #[test]
    fn a_saved_search_key_turns_the_chats_search_on_and_an_empty_one_off() {
        with_app_dir("web-search-key", || {
            wait(llm_api_key_save("openai".into(), "sk-provider".into())).unwrap();
            assert!(!wait(web_search_key_status()).unwrap());
            assert!(crate::infra::llm::tavily::saved().unwrap().is_none());

            wait(web_search_key_save("  tvly-key  ".into())).unwrap();
            assert!(wait(web_search_key_status()).unwrap());
            assert!(crate::infra::llm::tavily::saved().unwrap().is_some());
            let stored = llm_credentials_store::get_api_key(crate::infra::llm::tavily::KEY_ID).unwrap().unwrap();
            assert_eq!(secrecy::ExposeSecret::expose_secret(&stored), "tvly-key");

            wait(web_search_key_save(" ".into())).unwrap();
            assert!(!wait(web_search_key_status()).unwrap());
            assert!(crate::infra::llm::tavily::saved().unwrap().is_none());
            assert!(llm_credentials_store::has_api_key("openai").unwrap());
        });
    }

    fn provider(id: &str) -> ProviderConfig {
        ProviderConfig {
            id: id.to_string(),
            base_url: "https://gateway.example/v1".to_string(),
            ..Default::default()
        }
    }

    /// The whole path the settings window drives, in order: configure a
    /// provider, give it a key, ask what is configured. Each piece is tested
    /// where it lives; what this adds is that the three commands agree —
    /// which is the part a window can be wrong about and a unit test cannot.
    #[test]
    fn a_saved_key_is_reported_as_stored() {
        with_app_dir("cmd-settings-key", || {
            wait(llm_provider_save(provider("gateway"), None)).unwrap();
            wait(llm_api_key_save("gateway".to_string(), "sk-live".to_string())).unwrap();
            llm_active_provider_set(Some("gateway".to_string())).unwrap();

            let view = wait(llm_settings_get()).unwrap();
            assert_eq!(view.active_provider_id.as_deref(), Some("gateway"));
            assert_eq!(view.providers.len(), 1);
            assert!(view.providers[0].has_api_key, "the key did not survive");

            // And it is the key itself that survived, not merely a flag.
            let stored = llm_credentials_store::get_api_key("gateway").unwrap().expect("stored");
            assert_eq!(secrecy::ExposeSecret::expose_secret(&stored), "sk-live");
        });
    }

    /// The window sends the whole provider back, including fields it added
    /// itself. A refusal here would take the key with it: the key is saved
    /// after the provider, in the same click.
    #[test]
    fn the_shape_the_window_sends_is_accepted() {
        with_app_dir("cmd-settings-wire", || {
            let wire = serde_json::json!({
                "id": "gateway",
                "baseUrl": "https://gateway.example/v1",
                "model": null,
                "hasApiKey": true,
            });
            let parsed: ProviderConfig = serde_json::from_value(wire).expect("accepted");

            wait(llm_provider_save(parsed, None)).unwrap();
            assert_eq!(wait(llm_settings_get()).unwrap().providers.len(), 1);
        });
    }

    /// An empty box means "delete the stored key" — and it must not leave the
    /// provider believing it still has one.
    #[test]
    fn an_emptied_key_box_removes_the_key() {
        with_app_dir("cmd-settings-clear", || {
            wait(llm_provider_save(provider("gateway"), None)).unwrap();
            wait(llm_api_key_save("gateway".to_string(), "sk-live".to_string())).unwrap();
            wait(llm_api_key_save("gateway".to_string(), "  ".to_string())).unwrap();

            assert!(!wait(llm_settings_get()).unwrap().providers[0].has_api_key);
        });
    }

    #[test]
    fn sampling_out_of_range_is_refused_and_in_range_kept() {
        with_app_dir("cmd-settings-sampling", || {
            let with = |temperature, top_p| ProviderConfig { temperature, top_p, ..provider("gateway") };
            assert!(wait(llm_provider_save(with(Some(2.5), None), None)).is_err());
            assert!(wait(llm_provider_save(with(Some(-0.1), None), None)).is_err());
            assert!(wait(llm_provider_save(with(None, Some(1.5)), None)).is_err());
            wait(llm_provider_save(with(Some(2.0), Some(0.0)), None)).unwrap();
            let saved = &wait(llm_settings_get()).unwrap().providers[0].config;
            assert_eq!((saved.temperature, saved.top_p), (Some(2.0), Some(0.0)));
        });
    }

    /// A blank box is no certificate; a damaged one is said so at save.
    #[test]
    fn a_certificate_is_checked_at_save_and_a_blank_one_is_none() {
        with_app_dir("cmd-settings-cert", || {
            let with = |pem: &str| ProviderConfig { trusted_cert_pem: Some(pem.to_string()), ..provider("gateway") };
            let err = wait(llm_provider_save(with("not a certificate"), None)).expect_err("refused");
            assert!(err.message.contains("certificate"), "{err}");
            wait(llm_provider_save(with("  \n"), None)).unwrap();
            assert_eq!(wait(llm_settings_get()).unwrap().providers[0].config.trusted_cert_pem, None);
        });
    }

    #[test]
    fn a_provider_without_a_name_or_a_url_is_refused() {
        with_app_dir("cmd-settings-blank", || {
            assert!(wait(llm_provider_save(provider("  "), None)).is_err());
            assert!(wait(llm_provider_save(
                ProviderConfig {
                    id: "gateway".to_string(),
                    base_url: " ".to_string(),
                    ..Default::default()
                },
                None
            ))
            .is_err());
        });
    }

    #[test]
    fn a_kubeconfig_is_saved_only_where_a_file_is() {
        with_app_dir("cmd-kubeconfig", || {
            let file = crate::infra::app_dir::dir().unwrap().join("prod.yaml");
            let path = file.to_string_lossy().into_owned();
            let err = kubeconfig_save("prod".to_string(), path.clone()).unwrap_err();
            assert!(err.message.contains("no file"), "{err}");
            assert!(kubeconfig_save("prod".to_string(), "kube/config".to_string()).unwrap_err().message.contains("whole path"));

            std::fs::write(&file, "apiVersion: v1\n").unwrap();
            assert!(kubeconfig_save("  ".to_string(), path.clone()).unwrap_err().message.contains("name"));
            kubeconfig_save(" prod ".to_string(), path.clone()).unwrap();
            let kube = kube_settings_get().unwrap();
            assert_eq!(kube.configs, vec![Kubeconfig { name: "prod".to_string(), path: path.clone(), production: false }]);
            // The mark is the user's, and saving the file's path again does not take it off.
            kubeconfig_save("staging".to_string(), path.clone()).unwrap();
            kubeconfig_production_set("prod".to_string(), true).unwrap();
            kubeconfig_production_set("absent".to_string(), true).unwrap();
            kubeconfig_save("prod".to_string(), path.clone()).unwrap();
            let marked: Vec<(String, bool)> = kube_settings_get().unwrap().configs.into_iter().map(|c| (c.name, c.production)).collect();
            assert_eq!(marked, [("prod".to_string(), true), ("staging".to_string(), false)]);
        });
    }

    #[test]
    fn a_tilde_is_the_home_folder() {
        let home = dirs::home_dir().unwrap();
        assert_eq!(expand_home("~/.kube/config"), Some(home.join(".kube/config")));
        assert_eq!(expand_home("~"), Some(home));
        assert_eq!(expand_home("~bob/config"), Some(PathBuf::from("~bob/config")), "another user's home is not ours");
        assert_eq!(expand_home("/etc/kube"), Some(PathBuf::from("/etc/kube")));
    }
}

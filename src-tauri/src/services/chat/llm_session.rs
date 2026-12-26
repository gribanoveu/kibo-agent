//! Everything one LLM call needs, resolved in one place: which provider, its
//! key, a client built from both, and the model to send.
//!
//! The sequence is short but has to be identical everywhere — a caller that
//! resolves the provider but forgets the model pin, or reads the key from the
//! wrong id, fails in a way that looks like a provider outage.

use std::sync::Arc;

use secrecy::SecretString;

use crate::domain::llm::llm::{ChatRequest, ChatResponse, ChatStreamResult, LlmError, LlmModelInfo, LlmProvider, StreamEvent};
use crate::domain::ui::settings::{default_context_limit, AgentPrompt, ProviderConfig, ReplyLanguage, SettingsError, TurnLimits};
use crate::infra::stores::daily_metrics;
use crate::infra::llm::llm_credentials_store;
use crate::infra::llm::llm_providers;
use crate::infra::stores::settings_store;

#[derive(Clone)]
pub struct LlmSession {
    pub provider: Arc<dyn LlmProvider>,
    /// Kept for the debug log and, later, rate-limit accounting: both are
    /// keyed by provider, and the client itself no longer knows which id it
    /// was built from.
    pub provider_id: String,
    pub model: String,
    /// Read here rather than at each call site so the turn loop cannot use a
    /// stale copy of the flag mid-turn.
    pub debug_logging: bool,
    /// The model's context window, when it is known. See
    /// `domain::chat::compaction`.
    pub context_limit: Option<u32>,
    /// What the model is told to write in — always a language, `Auto` being
    /// the interface's own, and passed as `Some` everywhere a turn builds a
    /// message. See `domain::ui::settings::ReplyLanguage`.
    pub reply_language: Option<&'static str>,
    /// A snapshot for the whole turn, including subsequent tool rounds.
    pub agent_prompt: AgentPrompt,
    /// What the user picked, `Auto` left as `None`: a meeting's notes read
    /// `None` as "write them in the language the meeting was held in", and a
    /// Russian call recorded on an English window is the case that shows why
    /// a turn's answer and a recording's notes are not the same question.
    pub notes_language: Option<&'static str>,
    /// How far an agent turn on this session may run.
    pub limits: TurnLimits,
}

/// The session for `provider_id`, or for the active provider when `None`.
///
/// Deliberately builds a fresh client per call rather than caching one: a
/// client is an HTTP agent and a handful of strings, a turn resolves once and
/// then reuses it for every round, and a cache keyed on the configuration is
/// the thing that later serves a rotated key from a stale entry.
pub fn resolve(provider_id: Option<&str>) -> Result<LlmSession, LlmError> {
    resolve_for(provider_id, None)
}

/// `resolve`, with what the session spends counted under `chat` as well —
/// the Overview's total for the open chat. A turn's helpers and checks ask
/// through the turn's session, so they count with it.
pub fn resolve_for(provider_id: Option<&str>, chat: Option<&str>) -> Result<LlmSession, LlmError> {
    resolve_in(provider_id, chat, None)
}

/// `resolve_for`, with the folder the caller already knows: a first turn's
/// chat is not saved yet, so the store cannot say where it lives. Without
/// it, the folder is read from the chat's row, as a title's request finds
/// it — a compaction's caller passes the folder it holds, for a partial
/// branch compacted before its first turn. `None` both ways: no folder
/// counter, the rest still counts.
pub fn resolve_in(provider_id: Option<&str>, chat: Option<&str>, folder: Option<&str>) -> Result<LlmSession, LlmError> {
    let all = settings_store::load().map_err(settings_error)?;
    let interface = all.ui_language;
    let settings = all.llm;
    // The chat's own pin speaks for it (docs/64-chat-model.md): a turn, a
    // recovery, a title and a compaction all resolve through here, so they
    // agree without each knowing about pins. An explicit id — the settings
    // form asking about one provider — outranks it.
    let pin = match (provider_id, chat) {
        (None, Some(chat)) => crate::services::chat::chat_model::pin(chat, &settings).map_err(|e| LlmError::Message(e.to_string()))?,
        _ => None,
    };
    let config = match provider_id.or(pin.as_ref().map(|pin| pin.provider.as_str())) {
        Some(id) => settings
            .provider(id)
            .ok_or_else(|| LlmError::Message(format!("no provider is configured with id \"{id}\"")))?,
        None => settings
            .active()
            .ok_or_else(|| LlmError::Message("no LLM provider is configured".to_string()))?,
    };

    let api_key = llm_credentials_store::get_api_key(&config.id).map_err(|e| LlmError::Message(e.to_string()))?;
    // The chat's id goes out on every request as the session header
    // (`infra::llm::llm_providers::SESSION_HEADER`), so the gateway that reads it
    // sees the whole conversation — its title and its compaction too — under
    // one id.
    let provider: Arc<dyn LlmProvider> = Arc::from(llm_providers::provider_for(config, api_key, chat)?);
    let folder = match folder {
        Some(folder) => Some(folder.to_string()),
        None => chat.and_then(|chat| crate::infra::stores::chat_store::workspace(chat).ok().flatten()),
    };
    // An explicit model on the pin is the chat's choice; "auto" and an
    // unpinned chat follow the provider's own pin, discovered once and
    // written back.
    let model = match pin.as_ref().and_then(|pin| pin.model.as_ref()) {
        Some(model) => model.clone(),
        None => effective_model(config, provider.as_ref())?,
    };

    Ok(LlmSession {
        provider: Arc::new(Counted(provider, model.clone(), chat.map(str::to_string), folder)),
        provider_id: config.id.clone(),
        model,
        debug_logging: settings.debug_logging,
        context_limit: Some(config.context_limit.unwrap_or_else(|| default_context_limit(&config.base_url))),
        reply_language: Some(settings.reply_language.name(interface)),
        agent_prompt: settings.agent_prompt,
        notes_language: settings.reply_language.chosen(),
        limits: settings.turn_limits,
    })
}

/// The language the user chose for replies, for a message built before the
/// turn has a session — `/review`'s. Settings that cannot be read say none.
pub fn reply_language() -> Option<&'static str> {
    let settings = settings_store::load().ok()?;
    Some(settings.llm.reply_language.name(settings.ui_language))
}

/// The model to send: the pin when there is one, otherwise whatever the
/// provider lists first — which is then written back as the pin.
///
/// Writing it back is the point. Without a pin, "the first model" is a
/// property of the provider's catalogue on the day, so a project's answers
/// would start coming from a different model without anything having changed
/// on this side.
pub fn effective_model(
    config: &ProviderConfig,
    provider: &dyn LlmProvider,
) -> Result<String, LlmError> {
    if let Some(model) = &config.model {
        return Ok(model.clone());
    }
    let model = provider
        .list_models()?
        .into_iter()
        .next()
        .map(|m| m.id)
        .ok_or_else(|| {
            LlmError::Provider(format!("provider \"{}\" lists no models", config.id))
        })?;
    pin_model(&config.id, &model).map_err(settings_error)?;
    Ok(model)
}

/// What `config` serves, asked before it is saved — the settings form's
/// model list. The key is the one typed into the form, or else the one stored
/// under the provider's name.
pub fn list_models_for(config: &ProviderConfig, api_key: Option<SecretString>) -> Result<Vec<String>, LlmError> {
    let api_key = match api_key {
        Some(typed) => Some(typed),
        None => llm_credentials_store::get_api_key(&config.id).map_err(|e| LlmError::Message(e.to_string()))?,
    };
    let provider = llm_providers::provider_for(config, api_key, None)?;
    Ok(provider.list_models()?.into_iter().map(|m| m.id).collect())
}

/// Adds a provider, or replaces the one with the same id in place.
///
/// In place, rather than remove-and-append: an edit must not move the entry to
/// the end of a list the user arranged, and the first entry is what an
/// unpinned setup uses.
///
/// `renamed_from` is the id the form was opened on: the user typed another
/// name, which is one provider under a new one, not a second provider. Its
/// place in the list, the pin on it and the key sealed under its old name all
/// move with it — and a rename onto another provider's name is refused.
pub fn save_provider(config: ProviderConfig, renamed_from: Option<&str>) -> Result<(), SettingsError> {
    let renamed_from = renamed_from.filter(|from| *from != config.id);
    let id = config.id.clone();
    settings_store::update(|settings| -> Result<(), SettingsError> {
        let Some(from) = renamed_from else {
            return match settings.llm.providers.iter_mut().find(|p| p.id == id) {
                Some(existing) => {
                    *existing = config;
                    Ok(())
                }
                None => {
                    settings.llm.providers.push(config);
                    Ok(())
                }
            };
        };
        // Asked under the lock, not before it: two saves at once must not both
        // find the name free. The name is what a key is sealed under.
        if settings.llm.providers.iter().any(|p| p.id == id) {
            return Err(SettingsError::NameTaken(id.clone()));
        }
        // The key moves with the name, and before the settings are written: a
        // key store that refuses then leaves the rename unapplied, and the form
        // says why — instead of a provider without the key it had, and a live
        // key left under the old name for the next provider of that name.
        llm_credentials_store::rename_api_key(from, &id)?;
        // The pin follows the provider it names: left behind, every turn would
        // have no provider to talk to and say so in no way the user could see.
        if settings.llm.active_provider_id.as_deref() == Some(from) {
            settings.llm.active_provider_id = Some(id.clone());
        }
        // In place: an edit must not move the entry to the end of a list the
        // user arranged.
        match settings.llm.providers.iter().position(|p| p.id == from) {
            Some(at) => settings.llm.providers[at] = config,
            None => settings.llm.providers.push(config),
        }
        Ok(())
    })?
}

/// Removes a provider and the key sealed under its id.
///
/// The key goes with it: an id that is later reused for a different endpoint
/// would otherwise inherit a credential the user thought they had deleted.
pub fn remove_provider(id: &str) -> Result<(), SettingsError> {
    settings_store::update(|settings| {
        settings.llm.providers.retain(|p| p.id != id);
        if settings.llm.active_provider_id.as_deref() == Some(id) {
            settings.llm.active_provider_id = None;
        }
    })?;
    // Best effort: settings are already written, and a key left behind is
    // unreachable rather than dangerous.
    let _ = llm_credentials_store::delete_api_key(id);
    Ok(())
}

/// Pins which provider a turn uses. `None` falls back to the first configured.
pub fn set_active_provider(id: Option<String>) -> Result<(), SettingsError> {
    settings_store::update(|s| s.llm.active_provider_id = id)
}

pub fn set_debug_logging(enabled: bool) -> Result<(), SettingsError> {
    settings_store::update(|s| s.llm.debug_logging = enabled)
}

pub fn set_agent_prompt(prompt: AgentPrompt) -> Result<(), SettingsError> {
    settings_store::update(|s| s.llm.agent_prompt = prompt)
}

pub fn set_reply_language(language: ReplyLanguage) -> Result<(), SettingsError> {
    settings_store::update(|s| s.llm.reply_language = language)
}

pub fn set_turn_limits(limits: TurnLimits) -> Result<(), SettingsError> {
    settings_store::update(|s| s.llm.turn_limits = limits)
}

/// Stores `model` as `provider_id`'s pin, leaving its other fields alone.
pub fn pin_model(provider_id: &str, model: &str) -> Result<(), SettingsError> {
    settings_store::update(|settings| {
        // Nothing to pin it to when the provider is gone: adding an entry here
        // would invent a provider with no endpoint, which every later lookup
        // would then have to special-case.
        if let Some(config) = settings.llm.providers.iter_mut().find(|p| p.id == provider_id) {
            config.model = Some(model.to_string());
        }
    })
}

/// The provider every session in the app talks through, counting what each
/// answer says it spent into today's metrics, under the model it asked and
/// the hour it answered. Here rather than in the turn loop: a chat's title, a
/// commit message and a compaction summary ask the model too, and every one
/// of them comes through a resolved session. The chat, when the session was
/// resolved for one, gets the total too — and its folder, when known.
struct Counted(Arc<dyn LlmProvider>, String, Option<String>, Option<String>);

impl Counted {
    fn count(&self, usage: Option<&crate::domain::llm::llm::ChatUsage>) {
        if let Some(usage) = usage {
            let hour = chrono::Local::now().format("%H").to_string();
            let spent = u64::from(usage.prompt_tokens) + u64::from(usage.completion_tokens);
            // One record, one transaction: a day never holds half of an answer.
            let mut counts = crate::domain::ui::metrics::of_usage(&self.1, &hour, usage).to_vec();
            if let Some(chat) = &self.2 {
                counts.push((crate::domain::ui::metrics::Metric::ChatTokens, chat, spent));
            }
            if let Some(folder) = &self.3 {
                counts.push((crate::domain::ui::metrics::Metric::FolderTokens, folder, spent));
            }
            daily_metrics::record(&counts);
        }
    }
}

impl LlmProvider for Counted {
    fn chat(&self, request: ChatRequest) -> Result<ChatResponse, LlmError> {
        let response = self.0.chat(request)?;
        self.count(response.usage.as_ref());
        Ok(response)
    }

    fn chat_stream(
        &self,
        request: ChatRequest,
        on_event: &dyn Fn(StreamEvent),
        cancelled: &dyn Fn() -> bool,
    ) -> Result<ChatStreamResult, LlmError> {
        let result = self.0.chat_stream(request, on_event, cancelled)?;
        self.count(result.usage.as_ref());
        Ok(result)
    }

    fn list_models(&self) -> Result<Vec<LlmModelInfo>, LlmError> {
        self.0.list_models()
    }
}

fn settings_error(e: SettingsError) -> LlmError {
    LlmError::Message(e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::ui::settings::{ALFAGEN_CONTEXT_LIMIT, DEFAULT_CONTEXT_LIMIT};
    use crate::domain::llm::llm::ChatUsage;
    use crate::domain::ui::metrics::{DailyMetric, Metric};
    use crate::domain::chat::chat_record::ChatModel;
    use crate::domain::ui::settings::{AppSettings, LlmSettings};
    use crate::infra::stores::chat_store;
use crate::infra::llm::llm_credentials_store;
    use crate::testing::with_app_dir;

    /// A provider that answers `list_models` and nothing else — enough for
    /// everything resolution does without a network.
    struct Catalogue(Vec<&'static str>);

    impl LlmProvider for Catalogue {
        fn chat(&self, _: ChatRequest) -> Result<ChatResponse, LlmError> {
            unreachable!("resolution never sends a completion")
        }

        fn chat_stream(
            &self,
            _: ChatRequest,
            _on_event: &dyn Fn(StreamEvent),
            _: &dyn Fn() -> bool,
        ) -> Result<ChatStreamResult, LlmError> {
            unreachable!("resolution never streams")
        }

        fn list_models(&self) -> Result<Vec<LlmModelInfo>, LlmError> {
            Ok(self
                .0
                .iter()
                .map(|id| LlmModelInfo { id: id.to_string() })
                .collect())
        }
    }

    fn configure(providers: Vec<ProviderConfig>, active: Option<&str>) {
        settings_store::save(&AppSettings {
            llm: LlmSettings {
                active_provider_id: active.map(|s| s.to_string()),
                providers,
                ..Default::default()
            },
            ..Default::default()
        })
        .unwrap();
    }

    fn provider(id: &str, model: Option<&str>) -> ProviderConfig {
        ProviderConfig {
            id: id.to_string(),
            base_url: format!("https://{id}.example/v1"),
            model: model.map(|s| s.to_string()),
            ..Default::default()
        }
    }

    #[test]
    fn nothing_configured_says_so_rather_than_failing_obscurely() {
        with_app_dir("session-empty", || {
            let Err(err) = resolve(None) else { panic!("expected an error") };
            assert!(err.to_string().contains("no LLM provider"), "{err}");
        });
    }

    #[test]
    fn an_unknown_id_names_the_id() {
        with_app_dir("session-unknown", || {
            configure(vec![provider("local", Some("qwen"))], None);
            let Err(err) = resolve(Some("openai")) else { panic!("expected an error") };
            assert!(err.to_string().contains("openai"), "{err}");
        });
    }

    #[test]
    fn a_configured_provider_without_a_key_does_not_resolve() {
        with_app_dir("session-keyless", || {
            configure(vec![provider("local", Some("qwen"))], None);
            let Err(err) = resolve(None) else { panic!("expected an error") };
            assert!(err.to_string().contains("API key"), "{err}");
        });
    }

    /// Keys that cannot be read are not "no key": the turn says why rather
    /// than sending a request the provider answers with 401.
    #[test]
    fn unreadable_keys_say_so() {
        with_app_dir("session-broken-keys", || {
            configure(vec![provider("local", Some("qwen"))], None);
            let dir = crate::infra::app_dir::ensure().unwrap();
            crate::infra::app_dir::write_private(&dir.join("llm_credentials.enc"), b"ATLS not sealed by anyone").unwrap();
            let Err(err) = resolve(None) else { panic!("expected an error") };
            assert!(err.to_string().contains("does not open"), "{err}");
        });
    }

    #[test]
    fn resolution_uses_the_pinned_model_and_the_key_of_that_provider() {
        with_app_dir("session-resolve", || {
            configure(
                vec![provider("local", Some("qwen")), provider("openai", Some("gpt"))],
                Some("openai"),
            );
            llm_credentials_store::save_api_key("openai", "sk-openai").unwrap();

            let session = resolve(None).expect("resolves the active provider");
            assert_eq!(session.provider_id, "openai");
            assert_eq!(session.model, "gpt");
        });
    }

    /// AlfaGen's gateway carries a wider window than the app's default: a
    /// provider on its host that never set one resolves to 400k, another host
    /// to 260k, and an explicit window wins over both.
    #[test]
    fn alfagens_provider_defaults_to_a_400k_window() {
        with_app_dir("session-alfagen-window", || {
            let mut alfa = provider("alfagen", Some("gpt-alfa"));
            alfa.base_url = "https://alfagen.moscow.alfaintra.net/evc-api".to_string();
            configure(vec![alfa.clone(), provider("local", Some("qwen"))], Some("alfagen"));
            llm_credentials_store::save_api_key("alfagen", "sk-a").unwrap();
            llm_credentials_store::save_api_key("local", "sk-l").unwrap();
            assert_eq!(resolve(None).unwrap().context_limit, Some(ALFAGEN_CONTEXT_LIMIT));

            let mut set = alfa;
            set.context_limit = Some(128_000);
            configure(vec![set], Some("alfagen"));
            assert_eq!(resolve(None).unwrap().context_limit, Some(128_000), "a set window wins");
            configure(vec![provider("local", Some("qwen"))], Some("local"));
            assert_eq!(resolve(None).unwrap().context_limit, Some(DEFAULT_CONTEXT_LIMIT));
        });
    }

    #[test]
    fn agent_prompt_is_saved_for_the_next_session() {
        with_app_dir("session-agent-prompt", || {
            configure(vec![provider("local", Some("qwen"))], None);
            llm_credentials_store::save_api_key("local", "sk").unwrap();
            let current = resolve(None).unwrap();
            set_agent_prompt(AgentPrompt::Variant2).unwrap();
            assert_eq!(current.agent_prompt, AgentPrompt::Variant1);
            assert_eq!(resolve(None).unwrap().agent_prompt, AgentPrompt::Variant2);
            set_agent_prompt(AgentPrompt::Variant1).unwrap();
            assert_eq!(resolve(None).unwrap().agent_prompt, AgentPrompt::Variant1);
        });
    }

    #[test]
    fn the_debug_flag_comes_from_settings() {
        with_app_dir("session-debug-flag", || {
            configure(vec![provider("local", Some("qwen"))], None);
            let mut settings = settings_store::load().unwrap();
            settings.llm.debug_logging = true;
            settings_store::save(&settings).unwrap();
            llm_credentials_store::save_api_key("local", "sk").unwrap();

            assert!(resolve(None).unwrap().debug_logging);
        });
    }

    /// `Auto` is never silence: the model is told a language on every turn,
    /// the interface's own when the user picked none (`docs/65`, decision 10 —
    /// a reply left to guess answered in Chinese).
    #[test]
    fn the_reply_language_comes_from_settings_and_auto_names_the_interface_one() {
        with_app_dir("session-language", || {
            configure(vec![provider("local", Some("qwen"))], None);
            llm_credentials_store::save_api_key("local", "sk").unwrap();
            let mut settings = settings_store::load().unwrap();
            settings.ui_language = crate::domain::ui::settings::UiLanguage::Russian;
            settings_store::save(&settings).unwrap();
            assert_eq!(resolve(None).unwrap().reply_language, Some("Russian"), "Auto, on a Russian window");
            // A meeting's notes are another question: nothing picked means the
            // recording's own language, and a Russian call on an English window
            // must not come back in English.
            assert_eq!(resolve(None).unwrap().notes_language, None, "Auto leaves the notes to the meeting");

            let mut settings = settings_store::load().unwrap();
            settings.llm.reply_language = ReplyLanguage::English;
            settings_store::save(&settings).unwrap();
            assert_eq!(resolve(None).unwrap().reply_language, Some("English"));
        });
    }

    /// Without the write-back, every turn would take whatever the catalogue
    /// happened to list first that day.
    #[test]
    fn an_unpinned_model_is_discovered_once_and_then_pinned() {
        with_app_dir("session-pin", || {
            configure(vec![provider("local", None)], None);

            let model = effective_model(&provider("local", None), &Catalogue(vec!["a", "b"]))
                .expect("discovers a model");
            assert_eq!(model, "a");

            let stored = settings_store::load().unwrap();
            assert_eq!(stored.llm.provider("local").unwrap().model.as_deref(), Some("a"));
        });
    }

    #[test]
    fn a_pinned_model_is_used_without_asking_the_provider() {
        with_app_dir("session-pinned", || {
            configure(vec![provider("local", Some("qwen"))], None);

            let model =
                effective_model(&provider("local", Some("qwen")), &Catalogue(vec![])).unwrap();
            assert_eq!(model, "qwen");
        });
    }

    #[test]
    fn a_provider_with_an_empty_catalogue_is_an_error_not_an_empty_model() {
        with_app_dir("session-no-models", || {
            configure(vec![provider("local", None)], None);

            let err = effective_model(&provider("local", None), &Catalogue(vec![]))
                .expect_err("no models");
            assert!(err.to_string().contains("no models"), "{err}");
        });
    }

    /// Pinning against an id that is not in settings must not conjure an
    /// entry with no endpoint.
    #[test]
    fn pinning_an_unconfigured_provider_changes_nothing() {
        with_app_dir("session-pin-unknown", || {
            configure(vec![provider("local", Some("qwen"))], None);

            pin_model("gone", "whatever").unwrap();

            let stored = settings_store::load().unwrap();
            assert_eq!(stored.llm.providers.len(), 1);
            assert_eq!(stored.llm.provider("local").unwrap().model.as_deref(), Some("qwen"));
        });
    }

    // ------------------------------------------------- a chat's own pin (CM-2)

    fn saved_chat(id: &str) {
        chat_store::save(id, "/repo", &[], &serde_json::json!([]), &[], None, None, None).unwrap();
    }

    fn two_providers_keyed() {
        configure(vec![provider("local", Some("qwen")), provider("openai", Some("gpt"))], Some("openai"));
        llm_credentials_store::save_api_key("local", "sk-local").unwrap();
        llm_credentials_store::save_api_key("openai", "sk-openai").unwrap();
    }

    /// The turn speaks through the chat's own pair, not the global choice —
    /// and the global choice is untouched, so a new chat starts where it did.
    #[test]
    fn a_pinned_chat_resolves_its_own_provider_and_model() {
        with_app_dir("session-chat-pin", || {
            two_providers_keyed();
            saved_chat("c1");
            chat_store::set_model("c1", &ChatModel { provider: "local".into(), model: Some("llama".into()) }).unwrap();

            let session = resolve_for(None, Some("c1")).unwrap();
            assert_eq!((session.provider_id.as_str(), session.model.as_str()), ("local", "llama"));
            assert_eq!(resolve(None).unwrap().provider_id, "openai", "the global choice stands");
        });
    }

    /// A chat saved before pins existed speaks through the active provider,
    /// and resolving invents no pin for it.
    #[test]
    fn an_unpinned_chat_resolves_the_active_provider() {
        with_app_dir("session-chat-unpinned", || {
            two_providers_keyed();
            saved_chat("c1");

            let session = resolve_for(None, Some("c1")).unwrap();
            assert_eq!((session.provider_id.as_str(), session.model.as_str()), ("openai", "gpt"));
            assert_eq!(chat_store::model("c1").unwrap(), None, "resolving does not stamp");
        });
    }

    /// The chat's id is what its provider sends as `x-opencode-session`: the
    /// turn, the chat's title and its compaction resolve their own sessions,
    /// and a gateway that routes a conversation by that header has to see one
    /// id for all of them. Checked from `resolve_for` down to the wire — a
    /// provider built by hand in the provider's own tests cannot say this line
    /// passes the chat along.
    #[test]
    fn a_chats_request_carries_its_id_as_the_session_header() {
        with_app_dir("session-header", || {
            let (port, captured) =
                crate::infra::llm::llm_providers::capturing_server(crate::testing::spending_reply("hi", 1, 1));
            crate::testing::spending_provider_on(port);

            let session = resolve_for(None, Some("chat-1")).unwrap();
            let request = ChatRequest {
                messages: vec![crate::domain::llm::llm::LlmMessage::user("hi")],
                tools: vec![],
                model: session.model.clone(),
            };
            let _ = session.provider.chat(request);

            let sent = captured
                .recv_timeout(std::time::Duration::from_secs(5))
                .expect("the request reached the provider");
            assert!(sent.to_ascii_lowercase().contains("x-opencode-session: chat-1\r\n"), "{sent}");
        });
    }

    /// An explicit id is the settings form asking about one provider; the
    /// chat's pin must not answer for it.
    #[test]
    fn an_explicit_provider_outranks_the_chats_pin() {
        with_app_dir("session-chat-explicit", || {
            two_providers_keyed();
            saved_chat("c1");
            chat_store::set_model("c1", &ChatModel { provider: "local".into(), model: Some("llama".into()) }).unwrap();

            let session = resolve_for(Some("openai"), Some("c1")).unwrap();
            assert_eq!((session.provider_id.as_str(), session.model.as_str()), ("openai", "gpt"));
        });
    }

    /// "auto" stays "auto": the chat follows its provider's own pin, even
    /// when a pick in another chat moves that pin.
    #[test]
    fn an_auto_pin_follows_its_providers_own_model() {
        with_app_dir("session-chat-auto", || {
            two_providers_keyed();
            saved_chat("c1");
            chat_store::set_model("c1", &ChatModel { provider: "local".into(), model: None }).unwrap();

            assert_eq!(resolve_for(None, Some("c1")).unwrap().model, "qwen");
            pin_model("local", "llama").unwrap();
            assert_eq!(resolve_for(None, Some("c1")).unwrap().model, "llama", "auto follows the provider's pin");
        });
    }

    /// Removal walks no chats: the pin stands until a read substitutes it —
    /// once, written, and the id's return does not pull the chat back.
    #[test]
    fn a_removed_providers_chat_switches_once_to_the_active() {
        with_app_dir("session-chat-removed", || {
            two_providers_keyed();
            saved_chat("c1");
            chat_store::set_model("c1", &ChatModel { provider: "local".into(), model: Some("llama".into()) }).unwrap();

            remove_provider("local").unwrap();
            assert_eq!(chat_store::model("c1").unwrap().unwrap().provider, "local", "removal itself touches no chat");

            let session = resolve_for(None, Some("c1")).unwrap();
            assert_eq!((session.provider_id.as_str(), session.model.as_str()), ("openai", "gpt"));
            assert_eq!(chat_store::model("c1").unwrap(), Some(ChatModel { provider: "openai".into(), model: Some("gpt".into()) }), "written into the chat");

            save_provider(provider("local", Some("qwen")), None).unwrap();
            llm_credentials_store::save_api_key("local", "sk-local").unwrap();
            assert_eq!(resolve_for(None, Some("c1")).unwrap().provider_id, "openai", "the id's return changes nothing");
        });
    }

    /// Chat mode's rows are rows of the same table: the same resolution.
    #[test]
    fn a_chat_mode_chat_resolves_its_own_pin() {
        with_app_dir("session-chat-plain", || {
            two_providers_keyed();
            chat_store::save_plain("p1", crate::domain::chat::chat_role::ChatRole::Assistant, None, &[], &serde_json::json!([])).unwrap();
            chat_store::set_model("p1", &ChatModel { provider: "local".into(), model: Some("llama".into()) }).unwrap();

            let session = resolve_for(None, Some("p1")).unwrap();
            assert_eq!((session.provider_id.as_str(), session.model.as_str()), ("local", "llama"));
        });
    }

    // ------------------------------------------------------ managing providers

    #[test]
    fn a_provider_is_added_once_and_edited_in_place() {
        with_app_dir("providers-upsert", || {
            save_provider(provider("local", None), None).unwrap();
            save_provider(provider("openai", Some("gpt")), None).unwrap();
            save_provider(provider("local", Some("qwen")), None).unwrap();

            let providers = settings_store::load().unwrap().llm.providers;
            assert_eq!(
                providers.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(),
                ["local", "openai"],
                "an edit must not move the entry to the end of a list the user arranged"
            );
            assert_eq!(providers[0].model.as_deref(), Some("qwen"));
        });
    }

    /// The form sends the name it was opened on with every save, not only when
    /// the user changed it: a save under the same name is an edit, and must not
    /// read as a rename onto a taken name — its own.
    #[test]
    fn a_provider_saved_under_its_own_name_is_an_edit() {
        with_app_dir("providers-same-name", || {
            save_provider(provider("local", Some("qwen")), None).unwrap();

            save_provider(provider("local", Some("llama")), Some("local")).unwrap();

            let providers = settings_store::load().unwrap().llm.providers;
            assert_eq!(providers.len(), 1);
            assert_eq!(providers[0].model.as_deref(), Some("llama"));
        });
    }

    /// A rename is one provider under another name, not a second one: found in
    /// Settings as an `alfagen` beside the `alfagen-2` it was renamed from.
    /// Its place in the list, the pin and the key all come with the name.
    #[test]
    fn renaming_a_provider_keeps_one_provider_in_place_with_its_key() {
        with_app_dir("providers-rename", || {
            save_provider(provider("local", Some("qwen")), None).unwrap();
            save_provider(provider("openai", Some("gpt")), None).unwrap();
            llm_credentials_store::save_api_key("local", "sk-secret").unwrap();
            set_active_provider(Some("local".to_string())).unwrap();

            save_provider(provider("llama", Some("qwen")), Some("local")).unwrap();

            let settings = settings_store::load().unwrap().llm;
            assert_eq!(
                settings.providers.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(),
                ["llama", "openai"],
                "one provider, where it was"
            );
            assert_eq!(settings.active_provider_id.as_deref(), Some("llama"), "the pin follows the name");
            assert!(!llm_credentials_store::has_api_key("local").unwrap(), "the old name keeps no key");
            assert!(llm_credentials_store::has_api_key("llama").unwrap(), "and the new one has it");
        });
    }

    /// Two providers of one name is a list nothing can tell apart — and the
    /// name is what a key is sealed under.
    #[test]
    fn renaming_onto_a_taken_name_is_refused() {
        with_app_dir("providers-rename-taken", || {
            save_provider(provider("local", Some("qwen")), None).unwrap();
            save_provider(provider("openai", Some("gpt")), None).unwrap();

            let err = save_provider(provider("openai", Some("qwen")), Some("local")).expect_err("taken");
            assert!(err.to_string().contains("already a provider"), "{err}");
            let providers = settings_store::load().unwrap().llm.providers;
            assert_eq!(providers.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(), ["local", "openai"]);
        });
    }

    /// The pin follows the provider it names and nothing else: renaming one
    /// nobody pinned leaves the pin where the user put it.
    #[test]
    fn renaming_another_provider_leaves_the_pin_where_it_was() {
        with_app_dir("providers-rename-pin", || {
            save_provider(provider("local", Some("qwen")), None).unwrap();
            save_provider(provider("openai", Some("gpt")), None).unwrap();
            set_active_provider(Some("local".to_string())).unwrap();

            save_provider(provider("anthropic", Some("gpt")), Some("openai")).unwrap();

            let settings = settings_store::load().unwrap().llm;
            assert_eq!(settings.active_provider_id.as_deref(), Some("local"), "not the provider renamed");
        });
    }

    /// A save that is not a rename pins nothing: a setup nobody pinned stays
    /// that way, and the first provider in the list goes on answering.
    #[test]
    fn a_save_that_is_not_a_rename_pins_nothing() {
        with_app_dir("providers-no-pin", || {
            save_provider(provider("local", Some("qwen")), None).unwrap();
            save_provider(provider("local", Some("llama")), Some("local")).unwrap();

            assert_eq!(settings_store::load().unwrap().llm.active_provider_id, None);
        });
    }

    /// A rename carries one key, not the whole store: the key saved for
    /// another provider is neither written away nor left without its own.
    #[test]
    fn a_rename_leaves_the_other_providers_key_where_it_was() {
        with_app_dir("providers-rename-others-key", || {
            save_provider(provider("local", Some("qwen")), None).unwrap();
            save_provider(provider("openai", Some("gpt")), None).unwrap();
            llm_credentials_store::save_api_key("local", "sk-local").unwrap();
            llm_credentials_store::save_api_key("openai", "sk-openai").unwrap();

            save_provider(provider("llama", Some("qwen")), Some("local")).unwrap();

            let key = |id: &str| {
                let stored = llm_credentials_store::get_api_key(id).unwrap().expect("a key");
                secrecy::ExposeSecret::expose_secret(&stored).to_string()
            };
            assert_eq!(key("openai"), "sk-openai", "the other provider's key stays");
            assert_eq!(key("llama"), "sk-local", "and the renamed one moves");
        });
    }

    /// A key store that will not open refuses the rename and nothing moves: a
    /// rename that quietly left the key under the old name would hand a live
    /// key to the next provider of that name.
    #[test]
    fn a_rename_the_key_store_cannot_open_changes_nothing() {
        with_app_dir("providers-rename-broken-keys", || {
            save_provider(provider("local", Some("qwen")), None).unwrap();
            llm_credentials_store::save_api_key("local", "sk-secret").unwrap();
            let dir = crate::infra::app_dir::ensure().unwrap();
            crate::infra::app_dir::write_private(&dir.join("llm_credentials.enc"), b"ATLS not sealed by anyone").unwrap();

            let err = save_provider(provider("llama", Some("qwen")), Some("local")).expect_err("refused");
            assert!(err.to_string().contains("llm_credentials.enc"), "{err}");
            let providers = settings_store::load().unwrap().llm.providers;
            assert_eq!(providers.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(), ["local"], "nothing renamed");
        });
    }

    /// An id reused later for a different endpoint would otherwise inherit a
    /// credential the user believed they had deleted.
    #[test]
    fn removing_a_provider_takes_its_key_with_it() {
        with_app_dir("providers-remove", || {
            save_provider(provider("local", Some("qwen")), None).unwrap();
            llm_credentials_store::save_api_key("local", "sk-secret").unwrap();

            remove_provider("local").unwrap();

            assert!(settings_store::load().unwrap().llm.providers.is_empty());
            assert!(!llm_credentials_store::has_api_key("local").unwrap());
        });
    }

    /// Otherwise the pin points at nothing and every turn refuses to start,
    /// with no obvious way for the user to see why.
    #[test]
    fn removing_the_active_provider_clears_the_pin() {
        with_app_dir("providers-remove-active", || {
            save_provider(provider("local", Some("qwen")), None).unwrap();
            save_provider(provider("openai", Some("gpt")), None).unwrap();
            set_active_provider(Some("local".to_string())).unwrap();

            remove_provider("local").unwrap();

            let settings = settings_store::load().unwrap().llm;
            assert_eq!(settings.active_provider_id, None);
            assert_eq!(settings.active().unwrap().id, "openai", "and the other one takes over");
        });
    }

    #[test]
    fn the_active_provider_and_the_debug_flag_are_remembered() {
        with_app_dir("providers-flags", || {
            save_provider(provider("local", Some("qwen")), None).unwrap();
            set_active_provider(Some("local".to_string())).unwrap();
            set_debug_logging(true).unwrap();

            let settings = settings_store::load().unwrap().llm;
            assert_eq!(settings.active_provider_id.as_deref(), Some("local"));
            assert!(settings.debug_logging);
        });
    }

    /// Editing a provider must not silently disarm the log the user turned on,
    /// or arm one they did not.
    #[test]
    fn saving_a_provider_leaves_the_other_settings_alone() {
        with_app_dir("providers-preserve", || {
            set_debug_logging(true).unwrap();
            set_active_provider(Some("local".to_string())).unwrap();

            save_provider(provider("local", Some("qwen")), None).unwrap();

            let settings = settings_store::load().unwrap().llm;
            assert!(settings.debug_logging);
            assert_eq!(settings.active_provider_id.as_deref(), Some("local"));
        });
    }

    /// Answers with a fixed usage, streamed or not.
    struct Spends(ChatUsage);

    impl LlmProvider for Spends {
        fn chat(&self, _: ChatRequest) -> Result<ChatResponse, LlmError> {
            Ok(ChatResponse { content: Some("a title".into()), tool_calls: Vec::new(), usage: Some(self.0) })
        }

        fn chat_stream(
            &self,
            _: ChatRequest,
            _on_event: &dyn Fn(StreamEvent),
            _: &dyn Fn() -> bool,
        ) -> Result<ChatStreamResult, LlmError> {
            Ok(ChatStreamResult { usage: Some(self.0), ..Default::default() })
        }

        fn list_models(&self) -> Result<Vec<LlmModelInfo>, LlmError> {
            Ok(Vec::new())
        }
    }

    #[test]
    fn every_answer_through_a_session_counts_for_today() {
        with_app_dir("session-counted", || {
            let usage = ChatUsage { prompt_tokens: 100, completion_tokens: 7, total_tokens: 107, cached_tokens: 90, reasoning_tokens: 0 };
            let counted = Counted(Arc::new(Spends(usage)), "qwen".into(), Some("c1".into()), Some("/repo".into()));
            let request = || ChatRequest { model: "m".into(), messages: Vec::new(), tools: Vec::new() };

            counted.chat(request()).unwrap();
            counted.chat_stream(request(), &|_| {}, &|| false).unwrap();

            let today = chrono::Local::now().format("%Y-%m-%d").to_string();
            let row = |metric, key: &str, value| DailyMetric { day: today.clone(), metric, key: key.into(), value };
            let read = daily_metrics::read(&[Metric::PromptTokens, Metric::CachedTokens, Metric::CompletionTokens, Metric::ModelTokens]);
            assert_eq!(
                read.unwrap(),
                [
                    row(Metric::CachedTokens, "", 180),
                    row(Metric::CompletionTokens, "", 14),
                    row(Metric::ModelTokens, "qwen", 214),
                    row(Metric::PromptTokens, "", 200),
                ]
            );
            let hours = daily_metrics::read(&[Metric::HourTokens]).unwrap();
            assert_eq!(hours.iter().map(|r| r.value).sum::<u64>(), 214, "{hours:?}");
            assert_eq!(daily_metrics::read(&[Metric::ChatTokens]).unwrap(), [row(Metric::ChatTokens, "c1", 214)]);
            assert_eq!(daily_metrics::read(&[Metric::FolderTokens]).unwrap(), [row(Metric::FolderTokens, "/repo", 214)]);

            // Resolved for no chat, nothing is kept under one.
            Counted(Arc::new(Spends(usage)), "qwen".into(), None, None).chat(request()).unwrap();
            assert_eq!(daily_metrics::read(&[Metric::ChatTokens]).unwrap(), [row(Metric::ChatTokens, "c1", 214)]);
            assert_eq!(daily_metrics::read(&[Metric::FolderTokens]).unwrap(), [row(Metric::FolderTokens, "/repo", 214)]);
        });
    }

    /// A session resolved for a saved chat counts under the chat's folder;
    /// a first turn's chat is not saved yet, so the caller says the folder.
    #[test]
    fn a_session_counts_its_answers_under_the_folder() {
        with_app_dir("session-folder", || {
            crate::testing::spending_provider("ok", 10, 2);
            saved_chat("c1");
            let request = || ChatRequest { model: "m".into(), messages: Vec::new(), tools: Vec::new() };
            let folders = || {
                daily_metrics::read(&[Metric::FolderTokens])
                    .unwrap()
                    .iter()
                    .map(|r| (r.key.clone(), r.value))
                    .collect::<Vec<_>>()
            };

            resolve_for(None, Some("c1")).unwrap().provider.chat(request()).unwrap();
            assert_eq!(folders(), [("/repo".to_string(), 12)]);

            resolve_in(None, Some("c-new"), Some("/first")).unwrap().provider.chat(request()).unwrap();
            assert_eq!(folders(), [("/first".to_string(), 12), ("/repo".to_string(), 12)]);

            // No chat and no folder: nothing is kept under one.
            resolve(None).unwrap().provider.chat(request()).unwrap();
            assert_eq!(folders(), [("/first".to_string(), 12), ("/repo".to_string(), 12)]);
        });
    }
}

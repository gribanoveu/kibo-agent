//! Which web search a place uses, and setting it up for a turn
//! (`docs/24-web-search.md`) — what Settings → Web search chose, read the
//! way the turn and the context meter both need it — and the chain those
//! choices make (`docs/89-web-search-chain.md`): the turn provider's own
//! search, the other provider's, then the chosen one.

use std::sync::Arc;

use crate::domain::embeddings::EmbeddingProvider;
use crate::domain::settings::{CredentialsError, WebSearchBackend, WebSearchPlace, DEFAULT_SEARXNG_URL};
use crate::domain::web_search::{searxng_base, Web, WebSetupError};
use crate::domain::features::{Feature, Features};
use crate::domain::provider_balance::is_deepseek;
use crate::domain::provider_meter::is_opencode_go;
use crate::domain::tools::ToolName;
use crate::domain::web_search::{chain, WebStep};
use crate::infra::{deepseek_web, llm_credentials_store, open_web, opencode_web, settings_store, tavily};

/// Which search `webSearch` asks in `place`: the one chosen, or, never chosen,
/// what `AppSettings::web_search_in` says. An unreadable settings file is the
/// default's to answer, as for every setting read here. The saved keys are
/// asked only when the answer turns on them — a search never chosen, where a
/// Tavily key decides — so keys that cannot be read stop only what needs one.
pub fn backend(place: WebSearchPlace) -> Result<WebSearchBackend, CredentialsError> {
    let settings = settings_store::load().unwrap_or_default();
    let without = settings.web_search_in(place, false);
    if without == settings.web_search_in(place, true) {
        return Ok(without);
    }
    Ok(settings.web_search_in(place, tavily::has_saved_key()?))
}

/// Where the user's SearXNG answers, as saved or the default.
pub fn searxng_url() -> String {
    settings_store::load()
        .ok()
        .and_then(|settings| settings.searxng_url)
        .unwrap_or_else(|| DEFAULT_SEARXNG_URL.to_string())
}

/// Whether `place` is given the web tools: a search chosen there, and
/// Tavily's with a key.
///
/// For the context meter's estimate: keys that cannot be read count as off
/// here, and the turn itself says why ([`web_for`]).
pub fn is_on(place: WebSearchPlace) -> bool {
    let has_key = tavily::has_saved_key().unwrap_or(false);
    backend(place).is_ok_and(|backend| backend.is_on(has_key))
}

/// What `place` reaches the web with; `None` while it is off, or Tavily's has
/// no key. A search that is on but cannot be set up — a SearXNG address that is
/// not one, keys that cannot be read — is an error, and the turn stops with
/// it: quietly without the tools, the model only says it cannot search, and
/// nobody learns why.
pub fn web_for(place: WebSearchPlace, embeddings: &Arc<dyn EmbeddingProvider>) -> Result<Option<Web>, WebSetupError> {
    let client = |e: crate::infra::http_agent::TlsError| WebSetupError::Client(e.to_string());
    let search = match backend(place)? {
        WebSearchBackend::Off => return Ok(None),
        WebSearchBackend::Searxng => {
            let address = searxng_url();
            let base = searxng_base(&address).map_err(|reason| WebSetupError::Address { address, reason })?;
            open_web::searxng(base, Arc::clone(embeddings)).map_err(client)?
        }
        WebSearchBackend::Tavily => match tavily::saved()? {
            Some(search) => search,
            None => return Ok(None),
        },
    };
    open_web::web(search, Arc::clone(embeddings)).map(Some).map_err(client)
}

/// What `deepseekSearch` and `deepseekFetch` reach the web with: DeepSeek's
/// own, with the key of the first provider on DeepSeek's address that has
/// one. `None` while the feature is off, or there is no such provider — the
/// tools then tell the model where the user adds one. Apart from `web_for`:
/// Settings → Web search does not decide it.
pub fn deepseek_for(features: &Features, embeddings: &Arc<dyn EmbeddingProvider>) -> Option<Web> {
    if !features.is_on(Feature::DeepseekApi) {
        return None;
    }
    let settings = settings_store::load().ok()?.llm;
    settings.providers.iter().filter(|p| is_deepseek(&p.base_url)).find_map(|provider| {
        let key = llm_credentials_store::get_api_key(&provider.id).ok().flatten()?;
        deepseek_web::web(key, provider.trusted_cert_pem.as_deref(), Arc::clone(embeddings)).ok()
    })
}

/// Which of the two providers' own searches a base URL is: the gateways the
/// chain knows as one of them. A DeepSeek turn's order happens to match the
/// default below; the branch stays so that the turn's own provider is first
/// whatever that default becomes.
fn own_step(base_url: &str) -> Option<WebStep> {
    if is_opencode_go(base_url) {
        Some(WebStep::Opencode)
    } else if is_deepseek(base_url) {
        Some(WebStep::Deepseek)
    } else {
        None
    }
}

/// OpenCode's own Console search — for a provider on Go's gateway, with the
/// feature on and a key saved. It searches and does not read pages.
fn opencode_step(features: &Features) -> Option<Web> {
    if !features.is_on(Feature::OpencodeGo) {
        return None;
    }
    let settings = settings_store::load().ok()?;
    settings.llm.providers.iter().filter(|p| is_opencode_go(&p.base_url)).find_map(|provider| {
        let key = llm_credentials_store::get_api_key(&provider.id).ok().flatten()?;
        let search = opencode_web::search(key, provider.trusted_cert_pem.as_deref()).ok()?;
        Some(Web { search, fetch: None })
    })
}

/// DeepSeek's own search and page reader — while the feature is on and its
/// tools are not kept from the model; the rest of the lookup is `deepseek_for`.
fn deepseek_step(features: &Features, embeddings: &Arc<dyn EmbeddingProvider>) -> Option<Web> {
    if !features.offers(ToolName::DeepseekSearch) {
        return None;
    }
    deepseek_for(features, embeddings)
}

/// The chain's links for a turn, in the order to try them: the search of the
/// provider this turn goes through (`provider_base_url`), then the other of
/// the two, then what Settings → Web search chose for `place`. A provider
/// that is neither has no own search — the two subscriptions then go in a
/// fixed order, DeepSeek before OpenCode (decided 2026-12-24). A link is
/// skipped while its feature is off or it has no key; only the chosen search
/// stops the turn with a setup error, as it always could.
pub fn steps_for(
    place: WebSearchPlace,
    provider_base_url: Option<&str>,
    features: &Features,
    embeddings: &Arc<dyn EmbeddingProvider>,
) -> Result<Vec<(WebStep, Web)>, WebSetupError> {
    let order: [WebStep; 2] = match provider_base_url.and_then(own_step) {
        Some(WebStep::Opencode) => [WebStep::Opencode, WebStep::Deepseek],
        _ => [WebStep::Deepseek, WebStep::Opencode],
    };
    let mut steps = Vec::new();
    for step in order {
        let web = match step {
            WebStep::Opencode => opencode_step(features),
            WebStep::Deepseek => deepseek_step(features, embeddings),
            WebStep::Settings => continue,
        };
        if let Some(web) = web {
            steps.push((step, web));
        }
    }
    if let Some(web) = web_for(place, embeddings)? {
        steps.push((WebStep::Settings, web));
    }
    Ok(steps)
}

/// The turn's `Web`: the links as one chain, or `None` when not a single one
/// was set up.
pub fn chain_for(
    place: WebSearchPlace,
    provider_base_url: Option<&str>,
    features: &Features,
    embeddings: &Arc<dyn EmbeddingProvider>,
) -> Result<Option<Web>, WebSetupError> {
    let steps = steps_for(place, provider_base_url, features, embeddings)?;
    Ok(if steps.is_empty() { None } else { Some(chain(steps)) })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::with_app_dir;

    struct NoModel;
    impl crate::domain::embeddings::EmbeddingProvider for NoModel {
        fn embed(&self, _: &[&str]) -> Result<Vec<crate::domain::embeddings::Embedding>, crate::domain::embeddings::EmbeddingError> {
            Err(crate::domain::embeddings::EmbeddingError::Invalid("no model in this test".into()))
        }
        fn dimensions(&self) -> usize {
            2
        }
    }


    /// A search turned on that cannot start stops the turn with what to fix,
    /// rather than leaving the model quietly without its tools.
    #[test]
    fn a_search_that_cannot_start_says_why() {
        with_app_dir("web-broken-address", || {
            let model: Arc<dyn EmbeddingProvider> = Arc::new(NoModel);
            let mut settings = settings_store::load().unwrap();
            settings.web_search = Some(WebSearchBackend::Searxng);
            settings.searxng_url = Some("not a url".into());
            settings_store::save(&settings).unwrap();

            let why = web_for(WebSearchPlace::Chat, &model).err().expect("a broken address started").to_string();
            assert!(why.contains("SearXNG") && why.contains("Settings → Web search"), "{why}");
        });
    }

    /// Keys that cannot be read stop what needs one — Tavily, or a search never
    /// chosen, which a Tavily key would turn on — and nothing else.
    #[test]
    fn unreadable_keys_stop_only_the_search_that_needs_one() {
        with_app_dir("web-broken-keys", || {
            let model: Arc<dyn EmbeddingProvider> = Arc::new(NoModel);
            let dir = crate::infra::app_dir::ensure().unwrap();
            crate::infra::app_dir::write_private(&dir.join("llm_credentials.enc"), b"ATLS not sealed by anyone").unwrap();

            assert!(web_for(WebSearchPlace::Agent, &model).unwrap().is_none(), "the agent's search is off by default");
            let why = web_for(WebSearchPlace::Chat, &model).err().expect("never chosen: the key decides").to_string();
            assert!(why.contains("does not open"), "{why}");
            assert!(tavily::has_saved_key().is_err(), "Settings is told, not shown \"no key\"");

            settings_store::update(|s| s.set_web_search(WebSearchPlace::Chat, WebSearchBackend::Searxng)).unwrap();
            assert!(web_for(WebSearchPlace::Chat, &model).unwrap().is_some(), "SearXNG needs no key");
            settings_store::update(|s| s.set_web_search(WebSearchPlace::Chat, WebSearchBackend::Tavily)).unwrap();
            assert!(web_for(WebSearchPlace::Chat, &model).is_err());
        });
    }

    /// Only while the feature is on, and only with a key of a provider on
    /// DeepSeek's own address — not one behind a gateway, whatever its name.
    #[test]
    fn deepseeks_web_needs_the_feature_and_a_deepseek_key() {
        with_app_dir("web-deepseek", || {
            use crate::domain::settings::ProviderConfig;
            let model: Arc<dyn EmbeddingProvider> = Arc::new(NoModel);
            let provider = |id: &str, base_url: &str| ProviderConfig { id: id.into(), base_url: base_url.into(), ..Default::default() };
            settings_store::update(|s| {
                s.llm.providers = vec![
                    provider("deepseek", "https://api.deepseek.com"),
                    provider("gateway", "https://gateway.example/deepseek/v1"),
                ]
            })
            .unwrap();
            llm_credentials_store::save_api_key("gateway", "sk-gateway").unwrap();
            let on = Features::from_settings(&[("deepseek-api".to_string(), true)].into());

            assert!(deepseek_for(&on, &model).is_none(), "the gateway's key is not DeepSeek's");
            llm_credentials_store::save_api_key("deepseek", "sk-ds").unwrap();
            assert!(deepseek_for(&on, &model).is_some());
            assert!(deepseek_for(&Features::default(), &model).is_none(), "off");
        });
    }

    /// Both providers on their own hosts, with a key each.
    fn providers_and_keys() {
        use crate::domain::settings::ProviderConfig;
        let provider = |id: &str, base: &str| ProviderConfig { id: id.into(), base_url: base.into(), ..Default::default() };
        settings_store::update(|s| {
            s.llm.providers = vec![
                provider("go", "https://opencode.ai/inference/go/openai/v1"),
                provider("ds", "https://api.deepseek.com"),
            ]
        })
        .unwrap();
        llm_credentials_store::save_api_key("go", "oc_sk_test").unwrap();
        llm_credentials_store::save_api_key("ds", "sk-ds").unwrap();
    }

    fn labels(steps: Vec<(crate::domain::web_search::WebStep, Web)>) -> Vec<crate::domain::web_search::WebStep> {
        steps.into_iter().map(|(step, _)| step).collect()
    }

    fn both_on() -> Features {
        Features::from_settings(&[("deepseek-api".to_string(), true), ("opencode-go".to_string(), true)].into())
    }

    const GO: &str = "https://opencode.ai/inference/go/openai/v1";
    const DEEPSEEK: &str = "https://api.deepseek.com";

    /// The turn's provider first, the other one next, the chosen search last.
    /// A provider that is neither has no own search: DeepSeek before OpenCode.
    #[test]
    fn the_chain_follows_the_turns_provider_and_ends_with_settings() {
        use crate::domain::web_search::WebStep;
        with_app_dir("web-chain-order", || {
            providers_and_keys();
            settings_store::update(|s| s.set_web_search(WebSearchPlace::Chat, WebSearchBackend::Searxng)).unwrap();
            let model: Arc<dyn EmbeddingProvider> = Arc::new(NoModel);
            let both = both_on();

            let on_go = steps_for(WebSearchPlace::Chat, Some(GO), &both, &model).unwrap();
            assert_eq!(labels(on_go), [WebStep::Opencode, WebStep::Deepseek, WebStep::Settings]);

            let on_deepseek = steps_for(WebSearchPlace::Chat, Some(DEEPSEEK), &both, &model).unwrap();
            assert_eq!(labels(on_deepseek), [WebStep::Deepseek, WebStep::Opencode, WebStep::Settings]);

            let elsewhere = steps_for(WebSearchPlace::Chat, Some("https://api.openai.com/v1"), &both, &model).unwrap();
            assert_eq!(labels(elsewhere), [WebStep::Deepseek, WebStep::Opencode, WebStep::Settings]);

            let unknown = steps_for(WebSearchPlace::Chat, None, &both, &model).unwrap();
            assert_eq!(labels(unknown), [WebStep::Deepseek, WebStep::Opencode, WebStep::Settings]);
        });
    }

    /// A feature off, its tools kept from the model, or no key, drops that
    /// link; the chosen search stays out while Settings has none for the place.
    #[test]
    fn a_feature_off_or_a_key_missing_drops_its_link() {
        use crate::domain::web_search::WebStep;
        with_app_dir("web-chain-gating", || {
            providers_and_keys();
            let model: Arc<dyn EmbeddingProvider> = Arc::new(NoModel);
            let go_only = Features::from_settings(&[("opencode-go".to_string(), true)].into());

            // The agent's search in Settings is off by default; deepseek-api is off unless chosen.
            let steps = steps_for(WebSearchPlace::Agent, Some(GO), &go_only, &model).unwrap();
            assert_eq!(labels(steps), [WebStep::Opencode]);

            llm_credentials_store::delete_api_key("go").unwrap();
            let steps = steps_for(WebSearchPlace::Agent, Some(GO), &both_on(), &model).unwrap();
            assert_eq!(labels(steps), [WebStep::Deepseek], "no key, no OpenCode link");

            // opencode-go is on by default; turning it off drops its link too.
            llm_credentials_store::save_api_key("go", "oc_sk_test").unwrap();
            let without_go = Features::from_settings(&[("deepseek-api".to_string(), true), ("opencode-go".to_string(), false)].into());
            let steps = steps_for(WebSearchPlace::Agent, Some(GO), &without_go, &model).unwrap();
            assert_eq!(labels(steps), [WebStep::Deepseek], "opencode-go off");

            let kept = crate::domain::settings::OptOut { disabled: vec!["deepseek-api".to_string()] };
            let both = both_on().without_tools_of(&kept);
            let steps = steps_for(WebSearchPlace::Agent, Some(DEEPSEEK), &both, &model).unwrap();
            assert_eq!(labels(steps), [WebStep::Opencode], "DeepSeek's tools kept from the model");
        });
    }

    /// A chosen search that cannot start stops the turn even when a provider
    /// link was built — the chain does not quietly lose the Settings link.
    #[test]
    fn a_broken_chosen_search_still_stops_the_turn() {
        with_app_dir("web-chain-broken-settings", || {
            providers_and_keys();
            settings_store::update(|s| {
                s.set_web_search(WebSearchPlace::Chat, WebSearchBackend::Searxng);
                s.searxng_url = Some("not a url".into());
            })
            .unwrap();
            let model: Arc<dyn EmbeddingProvider> = Arc::new(NoModel);
            let go_only = Features::from_settings(&[("opencode-go".to_string(), true)].into());
            let why = chain_for(WebSearchPlace::Chat, Some(GO), &go_only, &model).err().expect("a broken address started").to_string();
            assert!(why.contains("SearXNG") && why.contains("Settings → Web search"), "{why}");
        });
    }

    /// A chat on Go with only the OpenCode link has a search and no reader;
    /// with the chosen search or DeepSeek in the chain it has one; with no
    /// link at all there is no chain.
    #[test]
    fn the_chain_has_a_reader_only_when_a_link_reads_pages() {
        with_app_dir("web-chain-reader", || {
            providers_and_keys();
            let model: Arc<dyn EmbeddingProvider> = Arc::new(NoModel);
            let go_only = Features::from_settings(&[("opencode-go".to_string(), true)].into());

            let web = chain_for(WebSearchPlace::Agent, Some(GO), &go_only, &model).unwrap().expect("OpenCode link");
            assert!(web.fetch.is_none(), "OpenCode only searches");

            settings_store::update(|s| s.set_web_search(WebSearchPlace::Agent, WebSearchBackend::Searxng)).unwrap();
            let web = chain_for(WebSearchPlace::Agent, Some(GO), &go_only, &model).unwrap().expect("OpenCode and Settings");
            assert!(web.fetch.is_some(), "the chosen search reads pages");

            llm_credentials_store::delete_api_key("go").unwrap();
            let web = chain_for(WebSearchPlace::Agent, Some(GO), &go_only, &model).unwrap().expect("Settings alone");
            assert!(web.fetch.is_some());

            settings_store::update(|s| s.set_web_search(WebSearchPlace::Agent, WebSearchBackend::Off)).unwrap();
            assert!(chain_for(WebSearchPlace::Agent, Some(GO), &go_only, &model).unwrap().is_none(), "no link at all");
            llm_credentials_store::save_api_key("go", "oc_sk_test").unwrap();
            let web = chain_for(WebSearchPlace::Agent, Some(GO), &both_on(), &model).unwrap().expect("DeepSeek link");
            assert!(web.fetch.is_some(), "DeepSeek reads pages");
        });
    }
}

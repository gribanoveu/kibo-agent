//! The rows in the model panel (`docs/88-go-allowance.md`): what the
//! provider `provider_id` is says about its limit — DeepSeek's balance while
//! `Feature::DeepseekApi` is on, OpenCode Go's allowance while
//! `Feature::OpencodeGo` is on — and nothing while the feature is off or the
//! provider does not say. Which is asked is the host's to say
//! (`domain::llm::provider_meter`), never the provider's name.

use crate::domain::ui::features::{Feature, Features};
use crate::domain::llm::llm::LlmError;
use crate::domain::llm::provider_balance::balance_url;
use crate::domain::llm::provider_meter::{usage_url, ProviderMeter};
use crate::infra::llm::llm_credentials_store;
use crate::infra::llm::llm_providers;
use crate::infra::stores::settings_store;
use crate::services::pages::features;

/// The one question about `base_url`, while its feature is on.
enum Question {
    Balance(&'static str),
    Allowance(&'static str),
}

fn question(base_url: &str, on: &Features) -> Option<Question> {
    if on.is_on(Feature::DeepseekApi) {
        if let Some(url) = balance_url(base_url) {
            return Some(Question::Balance(url));
        }
    }
    if on.is_on(Feature::OpencodeGo) {
        if let Some(url) = usage_url(base_url) {
            return Some(Question::Allowance(url));
        }
    }
    None
}

pub fn meter(provider_id: &str) -> Result<Option<ProviderMeter>, LlmError> {
    let on = features::enabled();
    let settings = settings_store::load().map_err(|e| LlmError::Message(e.to_string()))?.llm;
    let Some(config) = settings.provider(provider_id) else {
        return Ok(None);
    };
    let Some(question) = question(&config.base_url, &on) else {
        return Ok(None);
    };
    let api_key = llm_credentials_store::get_api_key(&config.id)
        .map_err(|e| LlmError::Message(e.to_string()))?
        .ok_or_else(|| LlmError::Message(format!("no API key is stored for provider \"{}\"", config.id)))?;
    let cert = config.trusted_cert_pem.as_deref();
    match question {
        Question::Balance(url) => llm_providers::balance::deepseek(url, &api_key, cert).map(|b| Some(ProviderMeter::Balance(b))),
        Question::Allowance(url) => llm_providers::go_usage::opencode_go(url, &api_key, cert).map(|a| Some(ProviderMeter::Allowance(a))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::ui::settings::{AppSettings, LlmSettings, ProviderConfig};
    use crate::testing::with_app_dir;

    fn configure(base_url: &str, features: &[(&str, bool)]) {
        let mut settings = AppSettings {
            llm: LlmSettings {
                providers: vec![ProviderConfig { id: "p".into(), base_url: base_url.into(), ..Default::default() }],
                ..Default::default()
            },
            ..Default::default()
        };
        for (id, on) in features {
            settings.features.insert((*id).into(), *on);
        }
        settings_store::save(&settings).unwrap();
    }

    /// Each host is asked its own question — and only its own: a feature of
    /// the app that ships always on asks without any choice made, and a
    /// stored `false` does not stop it.
    #[test]
    fn each_host_is_asked_its_own_question() {
        with_app_dir("meter-gate", || {
            configure("https://opencode.ai/inference/openai/v1", &[]);
            assert_eq!(meter("p").unwrap(), None, "OpenCode without Go");
            assert_eq!(meter("nope").unwrap(), None, "not configured");

            // The keyless hosts below prove the host asked its question before any provider call.
            configure("https://api.deepseek.com", &[]);
            let err = meter("p").unwrap_err();
            assert!(err.to_string().contains("API key"), "{err}");

            configure("https://opencode.ai/inference/go/openai/v1", &[]);
            let err = meter("p").unwrap_err();
            assert!(err.to_string().contains("API key"), "{err}");

            configure("https://api.deepseek.com", &[("deepseek-api", false)]);
            let err = meter("p").unwrap_err();
            assert!(err.to_string().contains("API key"), "{err}: a choice does not turn it off");

            configure("https://opencode.ai/inference/go/openai/v1", &[("opencode-go", false)]);
            let err = meter("p").unwrap_err();
            assert!(err.to_string().contains("API key"), "{err}: a choice does not turn it off");
        });
    }
}

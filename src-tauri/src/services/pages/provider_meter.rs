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

    /// Each `None` is said before the network: the keyless hosts below prove
    /// the same paths otherwise go on to ask.
    #[test]
    fn each_host_is_asked_its_own_question_and_only_while_its_feature_is_on() {
        with_app_dir("meter-gate", || {
            configure("https://api.deepseek.com", &[("deepseek-api", false)]);
            assert_eq!(meter("p").unwrap(), None, "DeepSeek, its feature off");

            configure("https://opencode.ai/inference/go/openai/v1", &[("opencode-go", false)]);
            assert_eq!(meter("p").unwrap(), None, "Go, its feature off");

            configure("https://opencode.ai/inference/go/openai/v1", &[("deepseek-api", true), ("opencode-go", false)]);
            assert_eq!(meter("p").unwrap(), None, "Go, only DeepSeek's feature on");

            configure("https://api.deepseek.com", &[("opencode-go", true)]);
            assert_eq!(meter("p").unwrap(), None, "DeepSeek, only Go's feature on");

            configure("https://opencode.ai/inference/openai/v1", &[("deepseek-api", true), ("opencode-go", true)]);
            assert_eq!(meter("p").unwrap(), None, "OpenCode without Go");
            assert_eq!(meter("nope").unwrap(), None, "not configured");

            configure("https://api.deepseek.com", &[("deepseek-api", true)]);
            let err = meter("p").unwrap_err();
            assert!(err.to_string().contains("API key"), "{err}");

            configure("https://opencode.ai/inference/go/openai/v1", &[("opencode-go", true)]);
            let err = meter("p").unwrap_err();
            assert!(err.to_string().contains("API key"), "{err}");

            // The feature ships on: a Go provider is asked without any choice made.
            configure("https://opencode.ai/inference/go/openai/v1", &[]);
            let err = meter("p").unwrap_err();
            assert!(err.to_string().contains("API key"), "{err}");
        });
    }
}

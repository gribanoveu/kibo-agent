//! OpenCode Go's `GET /inference/go/v1/usage` — how much of its three allowance
//! windows is used, and when each resets (opencode.ai/docs/go, "Usage";
//! `docs/88-go-allowance.md`).

use secrecy::{ExposeSecret, SecretString};
use serde::Deserialize;

use super::openai_compatible::ok_or_status_error;
use crate::domain::llm::llm::LlmError;
use crate::domain::llm::provider_meter::{Allowance, AllowanceWindow};
use crate::infra::http::http_agent;

#[derive(Deserialize)]
struct Wire {
    usage: WireUsage,
}

#[derive(Deserialize)]
struct WireUsage {
    rolling: WireWindow,
    weekly: WireWindow,
    monthly: WireWindow,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WireWindow {
    status: String,
    percent: u8,
    resets_at: String,
}

impl From<WireWindow> for AllowanceWindow {
    fn from(window: WireWindow) -> Self {
        AllowanceWindow::new(&window.status, window.percent, window.resets_at)
    }
}

pub fn opencode_go(url: &str, api_key: &SecretString, trusted_cert_pem: Option<&str>) -> Result<Allowance, LlmError> {
    let agent = http_agent::build_agent(trusted_cert_pem).map_err(|e| LlmError::Tls(e.0))?;
    let response = agent
        .get(url)
        .header("Authorization", format!("Bearer {}", api_key.expose_secret()).as_str())
        .call()
        .map_err(|e| LlmError::Http(e.to_string()))?;
    let wire: Wire = ok_or_status_error(response)?
        .body_mut()
        .read_json()
        .map_err(|e| LlmError::Http(e.to_string()))?;
    Ok(Allowance {
        rolling: wire.usage.rolling.into(),
        weekly: wire.usage.weekly.into(),
        monthly: wire.usage.monthly.into(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::infra::llm::llm_providers::openai_compatible::tests::{serve, serve_capturing};

    #[test]
    fn the_allowance_is_asked_with_the_key_and_read_as_written() {
        let (url, server) = serve_capturing(
            r#"{"usage":{"rolling":{"status":"ok","percent":30,"resetsAt":"2026-11-21T15:00:00.000Z"},"weekly":{"status":"rate-limited","percent":100,"resetsAt":"2026-11-23T00:00:00.000Z"},"monthly":{"status":"ok","percent":12,"resetsAt":"2026-12-01T00:00:00.000Z"}}}"#
                .to_string(),
        );
        let allowance = opencode_go(&format!("{url}/inference/go/v1/usage"), &SecretString::from("sk-go"), None).expect("read");
        let sent = server.join().expect("served");
        assert!(sent.starts_with("GET /inference/go/v1/usage HTTP/1.1"), "{sent}");
        assert!(sent.to_lowercase().contains("authorization: bearer sk-go"), "{sent}");
        // The read is not a turn: the chat's session header has no place in it.
        assert!(!sent.to_lowercase().contains("x-opencode-session"), "{sent}");
        assert_eq!(
            allowance,
            Allowance {
                rolling: AllowanceWindow { percent: 30, resets_at: "2026-11-21T15:00:00.000Z".into(), rate_limited: false },
                weekly: AllowanceWindow { percent: 100, resets_at: "2026-11-23T00:00:00.000Z".into(), rate_limited: true },
                monthly: AllowanceWindow { percent: 12, resets_at: "2026-12-01T00:00:00.000Z".into(), rate_limited: false },
            }
        );
    }

    /// A key Go does not cover is a refusal to read, not an empty allowance:
    /// the rows say why instead of drawing a copy with nothing used.
    #[test]
    fn a_refused_key_is_an_error_not_an_empty_allowance() {
        let (url, server) = serve(
            "403 Forbidden",
            r#"{"type":"error","error":{"type":"EntitlementError","message":"OpenCode Go subscription required."}}"#
                .to_string(),
        );
        let err = opencode_go(&format!("{url}/inference/go/v1/usage"), &SecretString::from("sk-plain"), None).expect_err("refused");
        server.join().expect("served");
        let said = err.to_string();
        assert!(said.contains("403"), "{said}");
        assert!(said.contains("OpenCode Go subscription required"), "the server's own reason is lost: {said}");
    }
}

//! What the provider chosen says about the limits of the account its turns are
//! billed to, for the rows in the model panel: DeepSeek's balance and
//! OpenCode Go's three allowance windows (`docs/88-go-allowance.md`). Which one
//! is asked is decided by the host of `base_url`, not by the provider's name —
//! the name is the user's, and a gateway in front of either has none of its own
//! endpoints. Only these hosts — what is asked of them carries the key.

use serde::Serialize;
use url::Url;

use super::provider_balance::ProviderBalance;

/// OpenCode Go's gateway: the host and the path its base URL starts with.
const GO_HOST: &str = "opencode.ai";
const GO_PATH: &str = "/inference/go";
const GO_USAGE: &str = "https://opencode.ai/inference/go/v1/usage";
/// OpenCode's Console API — the gateway's own host, which serves the web
/// search too (`docs/89-web-search-chain.md`).
pub const OPENCODE_CONSOLE: &str = "https://opencode.ai";

/// The one answer to the one question; `kind` says which it is.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ProviderMeter {
    /// What is left on a DeepSeek account.
    Balance(ProviderBalance),
    /// How much of OpenCode Go's allowance is used.
    Allowance(Allowance),
}

/// Go's three windows over one allowance: the 5-hour one is 20 % of the
/// month's, the week's 50 %, the month's all of it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Allowance {
    /// Five hours, starting with the first use of the allowance.
    pub rolling: AllowanceWindow,
    /// The week, resetting on Monday at 00:00 UTC.
    pub weekly: AllowanceWindow,
    pub monthly: AllowanceWindow,
}

/// One window, as the server counts it: shown, never added up.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AllowanceWindow {
    /// Out of 100, rounded by the server.
    pub percent: u8,
    /// ISO 8601, as the server writes it; the window reads it in the reader's clock.
    pub resets_at: String,
    /// The server's own word that the limit is used up (`rate-limited`); any
    /// other status, known to us or not, is a window still open.
    pub rate_limited: bool,
}

impl AllowanceWindow {
    pub fn new(status: &str, percent: u8, resets_at: impl Into<String>) -> Self {
        Self { percent, resets_at: resets_at.into(), rate_limited: status == "rate-limited" }
    }
}

/// Whether the provider at `base_url` is OpenCode Go: the gateway's host and the
/// path under it. The plain OpenCode gateway is another path and has no Go
/// subscription behind it — asking it would only earn a 403.
pub fn is_opencode_go(base_url: &str) -> bool {
    Url::parse(base_url.trim()).is_ok_and(|url| {
        url.host_str() == Some(GO_HOST)
            && (url.path() == GO_PATH || url.path().starts_with(&format!("{GO_PATH}/")))
    })
}

/// Where the provider at `base_url` tells Go's allowance; `None` for one that
/// does not.
pub fn usage_url(base_url: &str) -> Option<&'static str> {
    is_opencode_go(base_url).then_some(GO_USAGE)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn go_is_known_by_its_gateway_on_either_wire() {
        for base in [
            "https://opencode.ai/inference/go",
            "https://opencode.ai/inference/go/",
            "https://opencode.ai/inference/go/openai/v1",
            "https://opencode.ai/inference/go/anthropic",
            " https://OPENCODE.ai/inference/go/v1 ",
        ] {
            assert_eq!(usage_url(base), Some(GO_USAGE), "{base}");
        }
    }

    #[test]
    fn plain_opencode_and_any_other_host_are_not_asked() {
        for base in [
            "https://opencode.ai/inference/openai/v1",
            "https://opencode.ai/inference/go-slow/v1",
            "https://opencode.ai/zen/go/v1",
            "https://opencode.ai.evil.example/inference/go/v1",
            "https://gateway.example/opencode.ai/inference/go/v1",
            "not a url",
            "",
        ] {
            assert_eq!(usage_url(base), None, "{base}");
        }
    }

    /// Only the server's own word closes a window; a status we have never seen
    /// leaves it open rather than painting the row red.
    #[test]
    fn only_rate_limited_closes_a_window() {
        assert!(AllowanceWindow::new("rate-limited", 100, "2026-11-23T00:00:00.000Z").rate_limited);
        assert!(!AllowanceWindow::new("ok", 30, "2026-11-21T15:00:00.000Z").rate_limited);
        assert!(!AllowanceWindow::new("throttled", 30, "2026-11-21T15:00:00.000Z").rate_limited);
    }

    #[test]
    fn the_window_gets_the_kind_and_the_windows_in_its_own_words() {
        let meter = ProviderMeter::Allowance(Allowance {
            rolling: AllowanceWindow::new("ok", 30, "2026-11-21T15:00:00.000Z"),
            weekly: AllowanceWindow::new("rate-limited", 100, "2026-11-23T00:00:00.000Z"),
            monthly: AllowanceWindow::new("ok", 12, "2026-12-01T00:00:00.000Z"),
        });
        let json = serde_json::to_value(&meter).expect("serialized");
        assert_eq!(json["kind"], "allowance");
        assert_eq!(json["rolling"]["percent"], 30);
        assert_eq!(json["weekly"]["rateLimited"], true);
        assert_eq!(json["weekly"]["resetsAt"], "2026-11-23T00:00:00.000Z");
    }

    /// Both answers carry their kind at the top: the panel branches on it and
    /// would read an allowance out of a balance if this one changed.
    #[test]
    fn a_balance_carries_its_own_kind() {
        let meter = ProviderMeter::Balance(crate::domain::provider_balance::ProviderBalance {
            available: false,
            amounts: vec![crate::domain::provider_balance::BalanceAmount {
                currency: "CNY".into(),
                total: "0.00".into(),
                granted: "0.00".into(),
                topped_up: "0.00".into(),
            }],
        });
        let json = serde_json::to_value(&meter).expect("serialized");
        assert_eq!(json["kind"], "balance");
        assert_eq!(json["available"], false);
        assert_eq!(json["amounts"][0]["toppedUp"], "0.00");
        assert!(json.get("rolling").is_none(), "{json}");
    }
}

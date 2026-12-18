//! Counters the app keeps per local calendar day — what the model spent, by
//! which model and at what hour, the chats started and where, the prompts
//! sent and the tools called — read by the Usage pane.
//!
//! One name per counter rather than a column each, so the store
//! (`infra/daily_metrics.rs`) holds a new one without a migration: a counter
//! is a variant here and a call to `record` where it happens. A counter kept
//! per something — tokens per model, chats per folder — says which in its
//! `key`; the rest leave it empty.

use serde::{Deserialize, Serialize};

use crate::domain::llm::ChatUsage;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Metric {
    /// Everything sent to the model, `CachedTokens` included.
    PromptTokens,
    /// The part of `PromptTokens` the provider read from its cache.
    CachedTokens,
    CompletionTokens,
    /// The part of `CompletionTokens` the model spent thinking, when the
    /// provider breaks it out. A breakdown of the output, never an addition.
    ReasoningTokens,
    /// Prompt and completion together, keyed by the model that spent them.
    ModelTokens,
    /// The part of `ModelTokens` the provider read from its cache, keyed by
    /// the model — which models the prompt cache actually works for.
    ModelCachedTokens,
    /// Prompt and completion together, keyed by the local hour, `00`–`23`.
    HourTokens,
    /// Prompt and completion together, keyed by the folder the chat lives
    /// in — `chat_record::NO_FOLDER` for Chat mode, as `Sessions`.
    FolderTokens,
    /// Chats started, keyed by the folder — `chat_record::NO_FOLDER` for Chat mode.
    Sessions,
    /// Messages the user sent to start a turn.
    Prompts,
    /// Completed model rounds of the user's own turns — helpers' and
    /// reviews' rounds excluded. Over `Prompts`, the price of a turn.
    Rounds,
    /// Tool calls settled, keyed by the tool's name — a helper's included.
    ToolCalls,
    /// The calls that failed, keyed by the tool's name. A refusal at the
    /// approval card is the user's choice, not a failure, and is not here.
    ToolErrors,
    /// Prompt and completion together, keyed by the chat that spent them —
    /// its helpers, checks, title and summaries included. Summed over the
    /// days for the Overview's session total.
    ChatTokens,
    /// The subagents' share of `ChatTokens`: prompt and completion of every
    /// helper round, keyed by the chat whose turn started the helper. The
    /// Overview shows it under the session total, which includes it.
    SubagentTokens,
    /// The app version that answered a prompt, keyed by the version — one
    /// per prompt, so a day's error counts read against its release(s).
    AppVersion,
}

impl Metric {
    pub const ALL: [Metric; 16] = [
        Metric::PromptTokens,
        Metric::CachedTokens,
        Metric::CompletionTokens,
        Metric::ReasoningTokens,
        Metric::ModelTokens,
        Metric::ModelCachedTokens,
        Metric::HourTokens,
        Metric::FolderTokens,
        Metric::Sessions,
        Metric::Prompts,
        Metric::Rounds,
        Metric::ToolCalls,
        Metric::ToolErrors,
        Metric::ChatTokens,
        Metric::SubagentTokens,
        Metric::AppVersion,
    ];

    /// The name stored in the table. Never change one: the rows already
    /// written under it would stop being read.
    pub fn as_str(self) -> &'static str {
        match self {
            Metric::PromptTokens => "promptTokens",
            Metric::CachedTokens => "cachedTokens",
            Metric::CompletionTokens => "completionTokens",
            Metric::ReasoningTokens => "reasoningTokens",
            Metric::ModelTokens => "modelTokens",
            Metric::ModelCachedTokens => "modelCachedTokens",
            Metric::HourTokens => "hourTokens",
            Metric::FolderTokens => "folderTokens",
            Metric::Sessions => "sessions",
            Metric::Prompts => "prompts",
            Metric::Rounds => "rounds",
            Metric::ToolCalls => "toolCalls",
            Metric::ToolErrors => "toolErrors",
            Metric::ChatTokens => "chatTokens",
            Metric::SubagentTokens => "subagentTokens",
            Metric::AppVersion => "appVersion",
        }
    }

    pub fn parse(text: &str) -> Option<Metric> {
        Metric::ALL.into_iter().find(|m| m.as_str() == text)
    }
}

/// One counter on one day.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DailyMetric {
    /// `YYYY-MM-DD`, the user's local date.
    pub day: String,
    pub metric: Metric,
    /// What the counter is kept per — the model, for `ModelTokens`; empty otherwise.
    pub key: String,
    pub value: u64,
}

/// One addition to a counter: which, per what (empty for none), and how much.
pub type Count<'a> = (Metric, &'a str, u64);

/// What one answer from `model`, arriving in local `hour` (`00`–`23`), adds.
pub fn of_usage<'a>(model: &'a str, hour: &'a str, usage: &ChatUsage) -> [Count<'a>; 7] {
    let (prompt, completion) = (u64::from(usage.prompt_tokens), u64::from(usage.completion_tokens));
    let cached = u64::from(usage.cached_tokens);
    [
        (Metric::PromptTokens, "", prompt),
        (Metric::CachedTokens, "", cached),
        (Metric::CompletionTokens, "", completion),
        (Metric::ReasoningTokens, "", u64::from(usage.reasoning_tokens)),
        (Metric::ModelTokens, model, prompt + completion),
        (Metric::ModelCachedTokens, model, cached),
        (Metric::HourTokens, hour, prompt + completion),
    ]
}

/// What one user prompt adds: the prompt itself, and the version that
/// answers it — a day's counters can then be read against its release.
pub fn of_prompt(version: &str) -> [Count<'_>; 2] {
    [(Metric::Prompts, "", 1), (Metric::AppVersion, version, 1)]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_metric_parses_back_from_its_name() {
        for metric in Metric::ALL {
            assert_eq!(Metric::parse(metric.as_str()), Some(metric));
        }
        assert_eq!(Metric::parse("linesWritten"), None);
        // Stored names are forever: a rename here would orphan every row.
        assert_eq!(
            Metric::ALL.map(Metric::as_str),
            ["promptTokens", "cachedTokens", "completionTokens", "reasoningTokens", "modelTokens", "modelCachedTokens", "hourTokens", "folderTokens", "sessions", "prompts", "rounds", "toolCalls", "toolErrors", "chatTokens", "subagentTokens", "appVersion"]
        );
    }

    #[test]
    fn a_prompt_stamps_the_version_that_answers_it() {
        assert_eq!(of_prompt("0.19.0"), [(Metric::Prompts, "", 1), (Metric::AppVersion, "0.19.0", 1)]);
    }

    #[test]
    fn a_round_adds_each_part_of_its_usage_to_its_own_counter() {
        let usage = ChatUsage { prompt_tokens: 1000, completion_tokens: 50, total_tokens: 1050, cached_tokens: 800, reasoning_tokens: 30 };
        assert_eq!(
            of_usage("qwen", "14", &usage),
            [
                (Metric::PromptTokens, "", 1000),
                (Metric::CachedTokens, "", 800),
                (Metric::CompletionTokens, "", 50),
                (Metric::ReasoningTokens, "", 30),
                (Metric::ModelTokens, "qwen", 1050),
                (Metric::ModelCachedTokens, "qwen", 800),
                (Metric::HourTokens, "14", 1050),
            ]
        );
    }
}

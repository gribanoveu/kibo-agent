//! The tool-call log: one row per settled call, with every piece of file
//! content taken out before it is written (CA-12.1).
//!
//! Ported from Alfa Atlas `domain/chat/tool_call_log.rs` plus the redaction half
//! of `infra/stores/tool_call_log.rs`, which is pure and so belongs here.
//!
//! **Redaction is by field name, over the whole value, not per tool.**
//! Upstream listed, tool by tool, which fields carry text; a tool added
//! without a line in that list logged its content in full, and nothing
//! failed. Here any field called one of [`CONTENT_FIELDS`] is replaced
//! wherever it sits, so a new tool that names its text `content` is covered
//! without anyone remembering — and `every_tool_is_redacted`, an exhaustive
//! match over `ToolName`, makes a tool that names it something else fail to
//! compile its test until someone decides.

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::domain::chat::tools::{ToolCall, ToolError, ToolResult};

/// Fields that carry file text, command output or instructions — anywhere
/// in a call's arguments or result. Paths, line numbers, counts, names and
/// exit codes stay: they are what the log is for.
pub const CONTENT_FIELDS: &[&str] = &[
    // readFile, writeFile, a skill's file
    "content",
    // kubeApply: objects whole, a Secret's values among them
    "manifest",
    // grep and semanticSearch matches, and grep's context lines
    "text",
    "before",
    "after",
    // editFile
    "old",
    "new",
    "repeatedHeadings",
    // every diff: writes, deletes, gitDiff
    "unifiedDiff",
    // runCommand, and a background process's output
    "stdout",
    "stderr",
    "output",
    // skill
    "instructions",
    // pullRequestCreate's description
    "body",
];

pub const REDACTED: &str = "<redacted>";

/// How a call ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CallStatus {
    Ok,
    Error,
    /// The user said no at the approval card; the call never ran.
    Denied,
}

impl CallStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            CallStatus::Ok => "ok",
            CallStatus::Error => "error",
            CallStatus::Denied => "denied",
        }
    }

    pub fn parse(text: &str) -> Option<CallStatus> {
        [CallStatus::Ok, CallStatus::Error, CallStatus::Denied].into_iter().find(|s| s.as_str() == text)
    }
}

/// One settled call, already redacted, ready to store.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolCallLogEntry {
    /// Unix milliseconds.
    pub ts_ms: i64,
    pub repo_root: String,
    /// The chat and turn the call belongs to. The loop knows neither — the
    /// adapter that wires `log_call` fills them in. Empty in a row written
    /// before they were kept, and in a test's own entry.
    #[serde(default)]
    pub chat_id: String,
    #[serde(default)]
    pub turn_id: String,
    pub round: u32,
    pub provider_id: String,
    pub model: String,
    /// The wire name the model sent, known or not.
    pub tool: String,
    /// `null` when the arguments did not parse: raw arguments are the one
    /// shape redaction cannot see into, and a broken `writeFile` is a file.
    pub args: Value,
    pub status: CallStatus,
    pub error: Option<String>,
    pub result: Option<Value>,
    pub duration_ms: i64,
}

/// A stored entry, with its id.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolCallLogRow {
    pub id: i64,
    #[serde(flatten)]
    pub entry: ToolCallLogEntry,
}

/// Absent fields filter nothing.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolCallLogFilter {
    pub repo_root: Option<String>,
    pub tool: Option<String>,
    pub status: Option<CallStatus>,
    /// Case-insensitive substring of the tool, the error, or the (redacted)
    /// arguments — which is how a path is found.
    pub search: Option<String>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolCallLogPage {
    pub rows: Vec<ToolCallLogRow>,
    /// Matching rows ignoring `limit`/`offset`.
    pub total: i64,
}

/// Every [`CONTENT_FIELDS`] field anywhere in `value`, replaced.
pub fn redact(mut value: Value) -> Value {
    redact_in_place(&mut value);
    value
}

fn redact_in_place(value: &mut Value) {
    match value {
        Value::Object(map) => {
            for (key, field) in map.iter_mut() {
                if CONTENT_FIELDS.contains(&key.as_str()) {
                    *field = Value::String(REDACTED.to_string());
                } else {
                    redact_in_place(field);
                }
            }
        }
        Value::Array(items) => items.iter_mut().for_each(redact_in_place),
        _ => {}
    }
}

pub fn redact_args(call: &ToolCall) -> Value {
    if matches!(call, ToolCall::MailInbox(_) | ToolCall::MailRead(_)) {
        return serde_json::json!({"tool": call.name().wire_name(), "args": REDACTED});
    }
    // A foreign tool's fields have names nobody here chose — `query`,
    // `body`, `sql` — so redacting by field name would let them through.
    // What is kept is their shape: which fields, and how big.
    if let ToolCall::Mcp(args) = call {
        return serde_json::json!({ "tool": "mcp", "args": { "name": args.name, "arguments": shape(&args.arguments) } });
    }
    // A Kafka record is the user's data — its text and what its headers carry.
    // The log keeps where it went, its key, and how big the value was.
    if let ToolCall::KafkaProduce(args) = call {
        return serde_json::json!({
            "tool": "kafkaProduce",
            "args": {
                "connection": args.connection,
                "topic": args.topic,
                "partition": args.partition,
                "key": args.key,
                "value": args.value.as_ref().map(|value| format!("<string, {} chars>", value.chars().count())),
                "headers": args.headers.as_ref().map(|headers| headers.iter().map(|(name, _)| name.clone()).collect::<Vec<_>>()),
            }
        });
    }
    redact(serde_json::to_value(call).unwrap_or(Value::Null))
}

/// Each top-level field of an MCP call's arguments, described instead of kept.
fn shape(arguments: &Value) -> Value {
    let describe = |value: &Value| -> Value {
        Value::String(match value {
            Value::String(s) => format!("<string, {} chars>", s.chars().count()),
            Value::Array(items) => format!("<array, {} items>", items.len()),
            Value::Object(map) => format!("<object, {} keys>", map.len()),
            Value::Number(_) => "<number>".into(),
            Value::Bool(_) => "<bool>".into(),
            Value::Null => "<null>".into(),
        })
    };
    match arguments {
        Value::Object(map) => Value::Object(map.iter().map(|(k, v)| (k.clone(), describe(v))).collect()),
        other => describe(other),
    }
}

pub fn redact_result(result: &ToolResult) -> Value {
    redact(serde_json::to_value(result).unwrap_or(Value::Null))
}

/// The error as the log keeps it. Two carry the text of an edit that did
/// not apply — the very content the rest of the log leaves out — and an
/// argument error quotes the value serde choked on (`invalid type: string
/// "…"`), which for an `edits` sent as one string is the whole edit.
pub fn redact_error(error: &ToolError) -> String {
    match error {
        ToolError::EditTextNotFound { .. } => "edit text not found".to_string(),
        ToolError::EditTextAmbiguous(_, count) => format!("edit text is not unique — matched {count} times"),
        ToolError::EditInsideWord(..) => "edit text starts or ends inside a word".to_string(),
        ToolError::EditAlreadyApplied(_) => "edit already applied".to_string(),
        ToolError::InEdit { index, of, reason } => format!("edit {index} of {of}: {}", redact_error(reason)),
        // The tool's own words, which can be anything it read.
        ToolError::McpToolFailed(_) => "the MCP tool reported an error".to_string(),
        // Carries the server's last stderr lines.
        ToolError::McpUnavailable(_) => "the MCP server was not available".to_string(),
        // A script's stderr: whatever it chose to quote from the call.
        ToolError::BlockedByHook(_) => "blocked by a hook".to_string(),
        ToolError::InvalidArguments { tool, reason } => {
            let before_quote = reason.split('"').next().unwrap_or_default().trim_end();
            format!("invalid arguments for {tool}: {before_quote}")
        }
        other => other.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::chat::command_exec::{CommandOutput, CommandRequest};
    use crate::domain::chat::tools::*;

    const LEAK: &str = "LEAK-marker";

    fn diff() -> FileDiffStats {
        FileDiffStats { lines_added: 1, lines_removed: 2, unified_diff: LEAK.into(), truncated: false }
    }

    /// A call and a result for `tool`, with the marker in every field that
    /// holds file text. Exhaustive on purpose: a new tool does not compile
    /// here until someone has decided what in it is content.
    fn sample(tool: ToolName) -> (Option<ToolCall>, ToolResult) {
        let path = || "src/a.rs".to_string();
        let process = || crate::domain::pages::background::ProcessInfo {
            id: 1,
            command: "npm run dev".into(),
            description: None,
            cwd: ".".into(),
            state: crate::domain::pages::background::ProcessState::Running,
        };
        match tool {
            ToolName::ReadFile => (None, ToolResult::File { content: LEAK.into(), start_line: 1, end_line: 1, total_lines: 1, clamped: false, truncated: false }),
            ToolName::Grep => (
                None,
                ToolResult::GrepResults {
                    matches: vec![GrepMatch {
                        path: path(),
                        line: 3,
                        text: LEAK.into(),
                        before: vec![LEAK.into()],
                        after: vec![LEAK.into()],
                    }],
                    total: 1,
                    total_files: 1,
                    total_is_floor: false,
                    skipped: vec![],
                    truncated: false,
                },
            ),
            ToolName::ListFiles => (None, ToolResult::FileList { entries: vec![], truncated: false, stopped_at: None }),
            ToolName::WriteFile => (
                Some(ToolCall::WriteFile(WriteFileArgs { path: path(), content: LEAK.into() })),
                ToolResult::FileWritten { path: path(), diff: diff() },
            ),
            ToolName::EditFile => (
                Some(ToolCall::EditFile(EditFileArgs {
                    path: path(),
                    edits: vec![FileEdit { old: LEAK.into(), new: LEAK.into() }],
                })),
                ToolResult::FileEdited { path: path(), diff: diff(), repeated_headings: vec![LEAK.into()], changed_since_read: false },
            ),
            ToolName::Delete => (None, ToolResult::FileDeleted { path: path(), diff: diff() }),
            ToolName::Move => (None, ToolResult::Moved { from: path(), to: path(), files: None }),
            ToolName::Todo => (None, ToolResult::Todo { tasks: vec![] }),
            ToolName::GitStatus => (
                None,
                ToolResult::GitStatus { branch: None, upstream: None, staged: vec![], unstaged: vec![], conflicted: vec![], truncated: false },
            ),
            ToolName::GitDiff => (
                None,
                ToolResult::GitDiff { path: path(), label: "index → working tree".into(), diff: diff(), is_binary: false, message: None },
            ),
            ToolName::GitBlame => (None, ToolResult::GitBlame { path: path(), hunks: vec![], truncated: false }),
            ToolName::GitLog => (None, ToolResult::GitLog { path: path(), commits: vec![], truncated: false }),
            ToolName::RunCommand => (
                Some(ToolCall::RunCommand(CommandRequest { command: "cargo test".into(), description: None, cwd: None, timeout_seconds: None, background: None, original_command: None, raw: None })),
                ToolResult::CommandRan(CommandOutput {
                    stdout: LEAK.into(),
                    stderr: LEAK.into(),
                    ..CommandOutput::default()
                }),
            ),
            ToolName::SemanticSearch => (
                None,
                ToolResult::SearchResults {
                    matches: vec![crate::domain::workspace::code_search::CodeMatch {
                        path: path(),
                        start_line: 1,
                        end_line: 2,
                        name: Some("sync".into()),
                        text: LEAK.into(),
                        source: crate::domain::workspace::code_search::MatchSource::Lexical,
                    }],
                    meta: crate::domain::workspace::code_search::SearchMeta { tiers_used: vec![], weak: false, hint: None },
                },
            ),
            ToolName::WritePlan => (
                Some(ToolCall::WritePlan(WritePlanArgs { content: LEAK.into() })),
                ToolResult::PlanWritten { lines: 3 },
            ),
            // The note is the model's own words, and the log is where the
            // user finds what it chose to keep.
            ToolName::Remember => (
                Some(ToolCall::Remember(crate::domain::chat::tools::RememberArgs { fact: "bench needs --release".into() })),
                ToolResult::Remembered { already: false },
            ),
            // The reason is the model's own words, shown on the button, and
            // stays. The suggestion's text is content by field name — the
            // audit log redacts it as grep's matches; the transcript keeps it.
            ToolName::Offer => (
                Some(ToolCall::Offer(crate::domain::chat::tools::OfferArgs { kind: crate::domain::chat::tools::OfferKind::Message, reason: "the lock".into(), text: LEAK.into(), base: None })),
                ToolResult::Offered { kind: crate::domain::chat::tools::OfferKind::Message },
            ),
            ToolName::ReportFinding => (
                None,
                ToolResult::FindingNoted { path: path(), start_line: 3, end_line: 4 },
            ),
            // The task is the model's own brief and stays, as a command line
            // does; the answer quotes code, and goes as `text`.
            // What the cluster said — manifests, logs — goes as `text`; the
            // arguments are a kind, a name, a selector: what the log is for.
            ToolName::KubeList
            | ToolName::KubeGet
            | ToolName::KubeEvents
            | ToolName::KubeLogs
            | ToolName::KubeTop
            | ToolName::KubeFieldHistory
            | ToolName::KubeDiagnose
            | ToolName::KubeWaitRollout
            | ToolName::KubeProbe
            | ToolName::KubeScale
            | ToolName::KubeUndo
            | ToolName::KubeSuspend
            | ToolName::KubeRolloutRestart
            | ToolName::KubeRolloutUndo
            | ToolName::KubeDelete => (None, ToolResult::Kube { text: LEAK.into(), summary: "3 pods".into() }),
            // A note's text goes as `text`; the name asked for stays.
            ToolName::KubeRunbook => (
                Some(ToolCall::KubeRunbook(crate::domain::chat::tools::KubeRunbookArgs { name: "pending".into() })),
                ToolResult::Note { text: LEAK.into(), summary: "built in".into() },
            ),
            ToolName::StyleGuide => (
                Some(ToolCall::StyleGuide(crate::domain::chat::tools::StyleGuideArgs { name: "landing".into() })),
                ToolResult::Note { text: LEAK.into(), summary: "built in".into() },
            ),
            // The query stays: what left the machine is what the log is for.
            // A page's words are the pages' authors', not the user's record.
            ToolName::WebSearch | ToolName::DeepseekSearch => (
                None,
                ToolResult::WebResults {
                    hits: vec![crate::domain::pages::web_search::WebHit {
                        title: "Tokio".into(),
                        url: "https://tokio.rs".into(),
                        content: LEAK.into(),
                    }],
                },
            ),
            // The address stays, as a search's do; the page's words go.
            ToolName::WebFetch | ToolName::DeepseekFetch => (
                Some(ToolCall::DeepseekFetch(crate::domain::chat::tools::WebFetchArgs { url: "https://tokio.rs".into(), query: None })),
                ToolResult::WebPage {
                    page: crate::domain::pages::web_search::WebPage {
                        title: "Tokio".into(),
                        url: "https://tokio.rs".into(),
                        content: LEAK.into(),
                        truncated: false,
                    },
                },
            ),
            // A manifest may carry a Secret's values: it goes as `manifest`.
            ToolName::KubeApply => (
                Some(ToolCall::KubeApply(crate::domain::chat::tools::KubeApplyArgs { manifest: LEAK.into() })),
                ToolResult::Kube { text: LEAK.into(), summary: "1 object".into() },
            ),
            ToolName::Explore => (
                Some(ToolCall::Explore(ExploreArgs { task: "where is X".into(), fork: false, background: false })),
                ToolResult::Explored { text: LEAK.into(), agent: 1, tokens: Default::default() },
            ),
            // The range is the caller's own words; the report is the review's.
            ToolName::Review => (
                Some(ToolCall::Review(ReviewArgs { from: Some("main".into()), to: None, focus: None })),
                ToolResult::Reviewed { findings: vec![], text: LEAK.into(), range: "main → working tree".into(), agent: 1, tokens: Default::default() },
            ),
            ToolName::Skill => (
                Some(ToolCall::Skill(SkillArgs { name: "release".into(), path: None })),
                ToolResult::Skill { name: "release".into(), instructions: LEAK.into(), files: vec![], from: String::new() },
            ),
            ToolName::ReadOutput => (
                Some(ToolCall::ReadOutput(crate::domain::chat::tools::ReadOutputArgs { id: Some(1), ..Default::default() })),
                ToolResult::ProcessOutput(crate::domain::pages::background::ProcessOutput {
                    process: process(),
                    output: LEAK.into(),
                    missed: false,
                    truncated: false,
                }),
            ),
            ToolName::StopProcess => (
                Some(ToolCall::StopProcess(crate::domain::chat::tools::ProcessArgs { id: Some(1) })),
                ToolResult::ProcessStopped(process()),
            ),
            ToolName::ReadTerminal => (
                Some(ToolCall::ReadTerminal(crate::domain::chat::tools::ReadTerminalArgs { id: Some(1), lines: None })),
                ToolResult::TerminalScreen(crate::domain::pages::terminal::TerminalScreen {
                    id: 1,
                    shell: "zsh".into(),
                    state: crate::domain::pages::terminal::TerminalState::Running,
                    alternate: false,
                    output: LEAK.into(),
                    cut: 0,
                }),
            ),
            // What was searched and found stays: names of tools and what
            // their servers say they do, nobody's content.
            // Like the checklist: a card's words are what the user asked
            // to keep, not file content.
            ToolName::MailInbox => (Some(ToolCall::MailInbox(MailInboxArgs { all_folders: Some(true), query: Some(LEAK.into()), unread_only: None })), ToolResult::MailInbox { content: LEAK.into() }),
            ToolName::MailRead => (Some(ToolCall::MailRead(MailReadArgs { thread: Some(true), id: LEAK.into() })), ToolResult::MailRead { content: LEAK.into() }),
            ToolName::CalendarDay => (None, ToolResult::CalendarDay { content: LEAK.into() }),
            ToolName::Board => (None, ToolResult::Board { cards: vec![] }),
            // The query is what the log is for; what the server answered goes as `text`.
            ToolName::Mongo => (
                Some(ToolCall::Mongo(crate::domain::chat::tools::MongoArgs { op: crate::domain::chat::tools::MongoOp::Find, filter: Some("{ paid: true }".into()), ..Default::default() })),
                ToolResult::Mongo { text: LEAK.into(), summary: "3 documents".into() },
            ),
            // A topic, an offset, a key: the arguments stay, the records go as `text`.
            ToolName::Kafka => (
                Some(ToolCall::Kafka(crate::domain::chat::tools::KafkaArgs { op: crate::domain::chat::tools::KafkaOp::Read, key: Some("user-1".into()), ..Default::default() })),
                ToolResult::Kafka { text: LEAK.into(), summary: "3 messages".into() },
            ),
            ToolName::KafkaProduce => (
                Some(ToolCall::KafkaProduce(crate::domain::chat::tools::KafkaProduceArgs {
                    connection: Some("Local".into()),
                    topic: Some("orders".into()),
                    value: Some(LEAK.into()),
                    headers: Some(vec![("source".into(), LEAK.into())]),
                    ..Default::default()
                })),
                ToolResult::KafkaProduce { text: LEAK.into(), summary: "partition 0 · offset 1".into() },
            ),
            // What was asked is what the log is for, `{{token}}` written out; what came back goes as `text`.
            ToolName::HttpEnvironment => (
                Some(ToolCall::HttpEnvironment(crate::domain::chat::tools::HttpEnvironmentArgs { environment: Some("Stage".into()) })),
                ToolResult::HttpEnvironment { text: LEAK.into(), summary: "Stage · 3 requests".into() },
            ),
            ToolName::HttpSend => (
                Some(ToolCall::HttpSend(crate::domain::chat::tools::HttpSendArgs { request: "r1".into(), method: Some("GET".into()), path: Some("/orders".into()), ..Default::default() })),
                ToolResult::HttpSend { text: LEAK.into(), summary: "200 · 12 ms".into() },
            ),
            // Which request was read is what the log is for; the request itself goes as `text`.
            ToolName::HttpReadRequest => (
                Some(ToolCall::HttpReadRequest(crate::domain::chat::tools::HttpReadRequestArgs { request: "r1".into(), environment: Some("Stage".into()) })),
                ToolResult::HttpReadRequest { text: LEAK.into(), summary: "Shop / Get one".into() },
            ),
            // Which request the case came from and where it went: what the log is for; the request goes as `text`.
            ToolName::HttpSaveRequest => (
                Some(ToolCall::HttpSaveRequest(crate::domain::chat::tools::HttpSaveRequestArgs { from: "r1".into(), name: "No auth".into(), auth: Some("none".into()), ..Default::default() })),
                ToolResult::HttpSaveRequest { text: LEAK.into(), summary: "Shop / Cases".into() },
            ),
            // Which request and script, and how its tests went: what the log is for; the report goes as `text`.
            ToolName::HttpDraftScript => (
                Some(ToolCall::HttpDraftScript(crate::domain::chat::tools::HttpDraftScriptArgs { request: "r1".into(), listen: "test".into(), code: "pm.test('ok', () => {});".into(), ..Default::default() })),
                ToolResult::HttpDraftScript { text: LEAK.into(), summary: "post-response · 2 passed".into() },
            ),
            // The branch asked about stays; the pull request read goes as `text`.
            ToolName::PullRequestStatus => (
                Some(ToolCall::PullRequestStatus(crate::domain::chat::tools::PullRequestStatusArgs { branch: Some("release/1.2".into()) })),
                ToolResult::PullRequest { text: LEAK.into(), summary: "#153 blocked".into() },
            ),
            // Where it went and under what title stay; the body is the model's
            // prose about the code, as an edit's content is.
            ToolName::PullRequestCreate => (
                Some(ToolCall::PullRequestCreate(crate::domain::chat::tools::PullRequestCreateArgs {
                    title: "Fix it".into(),
                    body: Some(LEAK.into()),
                    target: Some("master".into()),
                    draft: None,
                })),
                ToolResult::PullRequestCreated { id: 154, title: "Fix it".into(), from: "feature/x".into(), to: "master".into(), url: "https://u".into(), draft: false },
            ),
            // A path and the page's name for its card: what the log is for.
            ToolName::Present => (
                Some(ToolCall::Present(crate::domain::chat::tools::PresentArgs { path: Some("index.html".into()), id: None, title: "Coffee shop".into() })),
                ToolResult::Presented { path: "index.html".into(), title: "Coffee shop".into(), version: 2, focus: None },
            ),
            ToolName::ToolSearch => (
                None,
                ToolResult::ToolsFound {
                    tools: vec![crate::domain::chat::tools::FoundTool { name: "mcp__gh__get_file".into(), server: "gh".into(), description: "Reads".into(), parameters: serde_json::json!({"type": "object"}) }],
                },
            ),
            ToolName::Mcp => (
                Some(ToolCall::Mcp(McpCallArgs {
                    name: "mcp__db__query".into(),
                    arguments: serde_json::json!({ "sql": LEAK, "params": [LEAK], "opts": { "k": LEAK } }),
                })),
                ToolResult::Mcp { text: LEAK.into() },
            ),
        }
    }

    #[test]
    fn every_tool_is_redacted() {
        for &tool in ToolName::ALL {
            let (call, result) = sample(tool);
            let logged = redact_result(&result).to_string();
            assert!(!logged.contains(LEAK), "{tool:?} result leaks: {logged}");
            if let Some(call) = call {
                let logged = redact_args(&call).to_string();
                assert!(!logged.contains(LEAK), "{tool:?} arguments leak: {logged}");
            }
        }
        // A skill's companion file shares the tool with a different shape.
        let file = ToolResult::SkillFile { name: "release".into(), path: "a.md".into(), content: LEAK.into() };
        assert!(!redact_result(&file).to_string().contains(LEAK));
        // So does `readFile` with `paths`.
        let read = crate::domain::chat::tools::ReadOne { path: "a.rs".into(), entries: vec![], content: LEAK.into(), end_line: 1, total_lines: 1, truncated: false, error: None };
        assert!(!redact_result(&ToolResult::Files { files: vec![read] }).to_string().contains(LEAK));
    }

    /// What an MCP call's log line keeps: which tool, which fields, how big.
    #[test]
    fn an_mcp_call_is_logged_as_its_shape() {
        let (call, _) = sample(ToolName::Mcp);
        assert_eq!(
            redact_args(&call.unwrap()),
            serde_json::json!({ "tool": "mcp", "args": { "name": "mcp__db__query", "arguments": {
                "sql": "<string, 11 chars>", "params": "<array, 1 items>", "opts": "<object, 1 keys>"
            } } })
        );
        let odd = ToolCall::Mcp(McpCallArgs { name: "mcp__a__b".into(), arguments: serde_json::json!([1, true, null, 2.5]) });
        assert_eq!(redact_args(&odd)["args"]["arguments"], "<array, 4 items>");
        for error in [ToolError::McpToolFailed(LEAK.into()), ToolError::McpUnavailable(LEAK.into()), ToolError::BlockedByHook(LEAK.into())] {
            assert!(!redact_error(&error).contains(LEAK), "{error}");
        }
    }

    /// What the log is for survives: where, how much, and how it ended.
    #[test]
    fn paths_counts_and_exit_codes_stay() {
        let (_, result) = sample(ToolName::WriteFile);
        let logged = redact_result(&result);
        assert_eq!(logged["path"], "src/a.rs");
        assert_eq!(logged["diff"]["linesAdded"], 1);
        assert_eq!(logged["diff"]["unifiedDiff"], REDACTED);

        let ran = redact_result(&ToolResult::CommandRan(CommandOutput { exit_code: Some(2), ..CommandOutput::default() }));
        assert_eq!(ran["exitCode"], 2);
        let (call, _) = sample(ToolName::RunCommand);
        assert_eq!(redact_args(&call.unwrap())["args"]["command"], "cargo test");
    }

    #[test]
    fn an_edit_that_did_not_apply_is_logged_without_its_text() {
        let missing = ToolError::EditTextNotFound { text: LEAK.into(), nearest: Some((3, vec![LEAK.into()])) };
        assert_eq!(redact_error(&missing), "edit text not found");
        assert!(!redact_error(&ToolError::EditTextAmbiguous(LEAK.into(), 3)).contains(LEAK));
        assert!(!redact_error(&ToolError::EditInsideWord(LEAK.into(), LEAK.into())).contains(LEAK));
        assert!(!redact_error(&ToolError::EditAlreadyApplied(LEAK.into())).contains(LEAK));
        let second = ToolError::InEdit { index: 2, of: 3, reason: Box::new(missing) };
        assert_eq!(redact_error(&second), "edit 2 of 3: edit text not found");
        assert_eq!(redact_error(&ToolError::NotFound("src/a.rs".into(), Vec::new())), "not found: src/a.rs");
    }

    #[test]
    fn an_argument_error_keeps_where_and_drops_the_value_it_quotes() {
        let reason = format!("edits: invalid type: string \"{LEAK}\", expected a sequence");
        let logged = redact_error(&ToolError::InvalidArguments { tool: "editFile".into(), reason });
        assert_eq!(logged, "invalid arguments for editFile: edits: invalid type: string");
    }

    #[test]
    fn a_status_round_trips_through_its_stored_form() {
        for status in [CallStatus::Ok, CallStatus::Error, CallStatus::Denied] {
            assert_eq!(CallStatus::parse(status.as_str()), Some(status));
            assert_eq!(serde_json::to_value(status).unwrap(), status.as_str());
        }
    }
}

//! The bench for the agent itself: small repositories with something wrong,
//! a request in the user's words, and a hidden check of the result.
//!
//! Ignored by default — every run is a real model spending real tokens:
//!
//! ```text
//! AGENT_BENCH_API_KEY=… AGENT_BENCH_MODEL=claude-sonnet-5 \
//!   cargo test --release agent_bench -- --ignored --nocapture
//! ```
//!
//! What it measures is the harness with one model held fixed: the loop in
//! `llm_chat`, the prompt, the tools and what they say back. Change one of
//! those, run again with the same model, and compare. A model change is a
//! different experiment.
//!
//! The provider comes from the environment rather than the app's settings, so
//! a run never reads or writes the user's configuration:
//!
//! - `AGENT_BENCH_MODEL` and either `AGENT_BENCH_API_KEY` or
//!   `AGENT_BENCH_API_KEY_FILE` (a raw key on one line). Prefer a file so
//!   commands the model runs do not inherit the key in their environment.
//! - `AGENT_BENCH_KIND` — `anthropic` (default) or `openai` (any
//!   OpenAI-compatible endpoint).
//! - `AGENT_BENCH_BASE_URL` — defaults to the vendor's own `/v1`.
//! - `AGENT_BENCH_MAX_TOKENS`, `AGENT_BENCH_REASONING_EFFORT` — as in the
//!   provider settings.
//! - `AGENT_BENCH_TRUSTED_CERT` — path to a PEM file, for a gateway with its
//!   own certificate or a proxy with its own CA; replaces the trust store, as
//!   the provider setting does.
//! - `AGENT_BENCH_PROMPT` — `default`, `progress-only`, `variant-1` or `variant-2` (integrated tools);
//!   `default` with integrated tools is Variant 1, the prompt the app sends.
//! - `AGENT_BENCH_COMMAND` — OC-25: control, hint, tool, system, flag or flag-hint (integrated + compressed).
//! - `AGENT_BENCH_OUTPUT` — `default`, `preview` or `compressed` (preview plus command filters).
//! - `AGENT_BENCH_DESCRIPTIONS` — `default` or `compact` for alternative tool descriptions.
//! - `AGENT_BENCH_TOOLS` — `integrated` for the app, `default` for the legacy control, or `five`, `hybrid`, `combined`, `focused`.
//! - `AGENT_BENCH_REWIND=1` — also check file rewind in a disposable copy.
//! - `AGENT_BENCH_RUNS` — runs per task, default 1. A model is not
//!   deterministic: compare versions on three or more.
//! - `AGENT_BENCH_TASKS` — comma-separated substrings of task names to run.
//! - `AGENT_BENCH_TASK_DIR` — alternate root of trusted task directories,
//!   for generated fixtures too large to keep in the repository.
//! - `AGENT_BENCH_APPROVAL` — `auto` (default) or `full` (also allows
//!   irreversible local actions). Only use full in a disposable environment.
//! - `AGENT_BENCH_TIMEOUT_SECS` — a run is stopped after this, default 600.
//! - `AGENT_BENCH_CONTEXT_LIMIT` — the window the turn assumes, default
//!   `DEFAULT_CONTEXT_LIMIT`. The waiting tools are declared up front while
//!   their schemas fit a tenth of it (decision 9), so a task about `toolSearch`
//!   and `callTool` needs a small one: at 4000 their share is 400 tokens, below
//!   the 553 `deferred-move` waits with and more below `mcp-tracker`'s; with the
//!   default the set is declared and the wrapper is never asked for.
//!
//! Tasks live in `bench/agent-tasks/` (see its README). Every run gets a fresh
//! copy of the task's `repo/`, committed to a new Git repository as the user's
//! folder would be. A failed run's copy is left in the temp dir and its path
//! printed; each run is also a line in `target/agent-bench/<unix time>.jsonl`.
//!
//! `semanticSearch` works as in the app: the copy is indexed with the bundled
//! model before the turn (so `git lfs pull` first), and synced again before
//! every search, as the app's watcher would after an edit.
//!
//! Not wired in yet: skills, hooks, background processes and terminals.
//! MCP is wired as an in-process stub: a task's `mcp.json` beside `repo/`
//! describes one deferred server — its tools' schemas, what each call answers
//! and the files it writes; every call is recorded to the file `MCP_CALLS`
//! names for `check.sh`, so a check judges the calls as well as the folder.

mod mcp_stub;
pub(crate) mod measurements;
use crate::services::agents::ai_tools::command_preview as preview;

use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use secrecy::SecretString;
use serde_json::json;

use crate::domain::workspace::chunk_index::ChunkBuildOptions;
use crate::domain::chat::command_exec::{Shell, describe_shell};
use crate::domain::workspace::embeddings::EmbeddingProvider;
use crate::domain::chat::conversation_mode::{BENCH_TOOLS, ToolProfile, ConversationMode};
use crate::domain::agents::hooks::Hooks;
use crate::domain::llm::llm::LlmMessage;
use crate::domain::chat::result_clearing::STUB_PREFIX;
use crate::domain::ui::settings::{AgentPrompt, DEFAULT_CONTEXT_LIMIT, ProviderConfig, ProviderKind};
use crate::domain::chat::tool_call_log::{CallStatus, ToolCallLogEntry};
use crate::domain::chat::tools::{ApprovalPolicy, CodeSearchFn, ToolScope};
use crate::domain::chat::turn::{ChatEventPayload, ChatEventSink, ChatStreamOutcome, ChatTurnEvent};
use crate::domain::workspace::workspace_index::IndexEventSink;
use crate::infra::llm::llm_providers::provider_for;
use crate::infra::llm::local_embeddings::{DEFAULT_IDLE_UNLOAD, LocalEmbeddings, bundled_model_dir};
use crate::infra::process::process_runner::probe_shell;
use crate::services::agents::ai_tools::command_experiment::{VARIANT as COMMAND_VARIANT, Variant as CommandVariant};
use crate::services::agents::ai_tools::tools::compact_descriptions::COMPACT;
use crate::services::index::code_search;
use crate::services::index::index_sync::RepoIndexer;
use crate::services::chat::llm_chat::{self, SteeringQueue, Turn};
use crate::services::chat::llm_session::LlmSession;
use crate::services::agents::project_rules;
use crate::testing::temp_dir;

pub(crate) fn var(name: &str) -> Option<String> {
    std::env::var(name).ok().filter(|v| !v.is_empty())
}

pub(crate) fn session() -> LlmSession {
    let required = |name: &str| var(name).unwrap_or_else(|| panic!("{name} is not set — see the top of agent_bench.rs"));
    let kind = match var("AGENT_BENCH_KIND").as_deref() {
        None | Some("anthropic") => ProviderKind::Anthropic,
        Some("openai") => ProviderKind::OpenAiCompatible,
        Some(other) => panic!("AGENT_BENCH_KIND is anthropic or openai, not {other}"),
    };
    let base_url = var("AGENT_BENCH_BASE_URL").unwrap_or_else(|| match kind {
        ProviderKind::Anthropic => "https://api.anthropic.com/v1".to_string(),
        ProviderKind::OpenAiCompatible => "https://api.openai.com/v1".to_string(),
    });
    let model = required("AGENT_BENCH_MODEL");
    let config = ProviderConfig {
        id: "agent-bench".to_string(),
        kind,
        base_url,
        model: Some(model.clone()),
        max_tokens: var("AGENT_BENCH_MAX_TOKENS").map(|n| n.parse().expect("AGENT_BENCH_MAX_TOKENS is a number")),
        reasoning_effort: var("AGENT_BENCH_REASONING_EFFORT"),
        trusted_cert_pem: var("AGENT_BENCH_TRUSTED_CERT")
            .map(|path| std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("AGENT_BENCH_TRUSTED_CERT {path}: {e}"))),
        // The bench's tasks send none; `image_sanitize`'s live test does, and a
        // model that cannot see refuses it the way it should.
        supports_images: true,
        ..ProviderConfig::default()
    };
    let key = match var("AGENT_BENCH_API_KEY_FILE") {
        Some(path) => {
            assert!(var("AGENT_BENCH_API_KEY").is_none(), "set only one bench key source");
            let contents = std::fs::read_to_string(path).expect("read AGENT_BENCH_API_KEY_FILE");
            let key = contents.trim();
            assert!(key.lines().count() == 1, "expected one non-empty key");
            SecretString::from(key.to_owned())
        }
        None => SecretString::from(required("AGENT_BENCH_API_KEY")),
    };
    // The window the waiting-set threshold is measured against (decision 9):
    // with the default one the set is declared up front and no bench task ever
    // asks for the wrapper.
    let context_limit = var("AGENT_BENCH_CONTEXT_LIMIT")
        .map_or(DEFAULT_CONTEXT_LIMIT, |n| n.parse().expect("AGENT_BENCH_CONTEXT_LIMIT is a number"));
    LlmSession {
        provider: Arc::from(provider_for(&config, Some(key), None).expect("a provider from the AGENT_BENCH_* settings")),
        provider_id: config.id,
        model,
        debug_logging: false,
        context_limit: Some(context_limit),
        reply_language: None,
        agent_prompt: AgentPrompt::default(),
        notes_language: None,
        limits: Default::default(),
    }
}

struct Task {
    name: String,
    dir: PathBuf,
    prompt: String,
}

fn tasks(root: &Path) -> Vec<Task> {
    let filter: Vec<String> = var("AGENT_BENCH_TASKS")
        .map(|f| f.split(',').map(str::to_string).collect())
        .unwrap_or_default();
    let mut tasks: Vec<Task> = std::fs::read_dir(root)
        .unwrap()
        .map(|e| e.unwrap().path())
        .filter(|dir| dir.join("task.md").is_file())
        .map(|dir| Task {
            name: dir.file_name().unwrap().to_string_lossy().into_owned(),
            prompt: std::fs::read_to_string(dir.join("task.md")).unwrap().trim().to_string(),
            dir,
        })
        .filter(|t| filter.is_empty() || filter.iter().any(|f| t.name.contains(f.as_str())))
        .collect();
    tasks.sort_by(|a, b| a.name.cmp(&b.name));
    tasks
}

fn copy_dir(from: &Path, to: &Path) {
    std::fs::create_dir_all(to).unwrap();
    for entry in std::fs::read_dir(from).unwrap() {
        let path = entry.unwrap().path();
        let target = to.join(path.file_name().unwrap());
        if path.is_dir() {
            copy_dir(&path, &target);
        } else {
            std::fs::copy(&path, &target).unwrap();
        }
    }
}

/// The fixture as the user's folder would be: a repository with one commit,
/// so that `git diff` shows the agent's work and nothing else. Line endings
/// are stored as they are, whatever the user's global `core.autocrlf` says:
/// `crlf-edit` is about exactly those bytes.
///
/// The folder is not named after the task: the agent sees its path, and a
/// model that read "crlf-edit" in it went around `editFile` on the hint alone.
fn workspace(task: &Task, run: usize) -> PathBuf {
    let work = temp_dir(&format!("agent-bench-{run}")).canonicalize().unwrap();
    copy_dir(&task.dir.join("repo"), &work);
    for args in [
        &["init", "-q"][..],
        &["config", "core.autocrlf", "false"],
        &["add", "-A"],
        &["-c", "user.name=bench", "-c", "user.email=bench@localhost", "-c", "commit.gpgsign=false", "commit", "-qm", "fixture"],
    ] {
        let status = Command::new("git").args(args).current_dir(&work).status().unwrap();
        assert!(status.success(), "git {args:?} failed in {}", work.display());
    }
    work
}

/// Where a run's index lives: beside the copy, not in it, where `listFiles`
/// would show it to the agent.
fn index_dir(work: &Path) -> PathBuf {
    PathBuf::from(format!("{}-index", work.display()))
}

/// `semanticSearch` over the copy, as the app's `WorkspaceIndex::searcher`
/// builds it.
fn searcher(work: &Path, model: Arc<dyn EmbeddingProvider>) -> CodeSearchFn {
    let indexer = Arc::new(RepoIndexer::open(work, &index_dir(work), model, ChunkBuildOptions::default()).unwrap());
    let quiet: IndexEventSink = Arc::new(|_| {});
    indexer.sync(&quiet).unwrap();
    Arc::new(move |queries, fts, top_k, filter| {
        // Only what changed is read again, so on these folders it is cheap.
        indexer.sync(&quiet).map_err(|e| e.to_string())?;
        code_search::search_many(&indexer, queries, fts, top_k, filter).map_err(|e| e.to_string())
    })
}

/// Everything one run is judged by.
struct Run {
    output_variant: BenchOutput,
    command_choices: Vec<serde_json::Value>,
    measurements: serde_json::Value,
    survey: serde_json::Value,
    file_change_calls: Option<usize>,
    task: String,
    passed: bool,
    /// Auto can pause on irreversible operations even with skip_all set.
    ended: String,
    check_exit_code: Option<i32>,
    rewind_passed: Option<bool>,
    helpers: Vec<crate::domain::agents::agents::AgentTokens>,
    approval_mode: crate::domain::chat::tools::ApprovalMode,
    pending: Option<serde_json::Value>,
    retry_rounds: Vec<u32>,
    partial_output_round: Option<u32>,
    check_output: String,
    answer: String,
    rounds: usize,
    calls: Vec<ToolCallLogEntry>,
    /// Calls with the same tool and arguments as an earlier one in the run —
    /// a sign the model did not understand, or lost, the first result.
    repeats: usize,
    /// Old results the turn replaced with stubs (`domain::chat::result_clearing`).
    cleared: usize,
    /// Whether the loop guard told the model it was going round in circles
    /// (`domain::chat::loop_guard`) — at most once a turn.
    loop_reminded: bool,
    tokens_in: u64,
    /// The part of `tokens_in` the provider served from its prompt cache —
    /// billed at a fraction, so `tokens_in` alone overstates the cost.
    tokens_cached: u64,
    tokens_out: u64,
    /// Each round: tokens in, cached and out, whether the length limit cut it,
    /// and what it said and thought, whole. A clearing or a changed
    /// checklist shows as the round where the cached share drops; a blank
    /// reply shows why it was blank.
    per_round: Vec<serde_json::Value>,
    turn_starts: Vec<u32>,
    /// Each request's fingerprint comparison: what changed and why the
    /// provider's cache missed (`domain::llm::request_marker`) — the second
    /// measurement source beside the cached share.
    markers: Vec<serde_json::Value>,
    seconds: f64,
    workspace: PathBuf,
}

/// A chat's request markers in memory: the previous fingerprint and the
/// rows, so a bench run can say why a cache missed. No disk — the run's
/// line in the jsonl is where they go.
#[derive(Default)]
struct BenchMarkers {
    previous: std::sync::Mutex<Option<crate::domain::llm::request_marker::RequestFingerprint>>,
    records: std::sync::Mutex<Vec<crate::domain::llm::request_marker::RequestRecord>>,
}

impl crate::domain::llm::request_marker::RequestMarkers for BenchMarkers {
    fn previous(&self) -> Option<crate::domain::llm::request_marker::RequestFingerprint> {
        self.previous.lock().unwrap().clone()
    }

    fn record(&self, record: crate::domain::llm::request_marker::RequestRecord) {
        *self.previous.lock().unwrap() = Some(record.fingerprint.clone());
        self.records.lock().unwrap().push(record);
    }

    fn last_anchor(&self) -> Option<crate::domain::llm::request_marker::Anchor> {
        self.records
            .lock()
            .unwrap()
            .iter()
            .rev()
            .find_map(crate::domain::llm::request_marker::Anchor::of)
    }
}

impl Run {
    fn errors(&self) -> impl Iterator<Item = &ToolCallLogEntry> {
        self.calls.iter().filter(|c| c.status == CallStatus::Error)
    }

    fn json(&self) -> serde_json::Value {
        json!({
            "task": self.task,
            "outputVariant": self.output_variant,
            "commandVariant": COMMAND_VARIANT.get(),
            "commandChoices": self.command_choices,
            "measurements": self.measurements,
            "survey": self.survey,
            "descriptionVariant": if COMPACT.get() { "compact" } else { "default" },
            "toolVariant": BENCH_TOOLS.get(),
            "fileChangeCalls": self.file_change_calls,
            "promptVariant": match crate::domain::agents::prompt::BENCH_PROMPT.get() {
                crate::domain::agents::prompt::BenchPrompt::ProgressOnly => "progress-only",
                crate::domain::agents::prompt::BenchPrompt::Agent(AgentPrompt::Variant2) => "variant-2",
                crate::domain::agents::prompt::BenchPrompt::Agent(AgentPrompt::Variant1) => "variant-1",
                _ if ToolProfile::integrated() => "variant-1",
                _ => "default",
            },
            "passed": self.passed,
            "ended": self.ended,
            "checkExitCode": self.check_exit_code,
            "rewindPassed": self.rewind_passed,
            "helperTokens": self.helpers,
            "approvalMode": self.approval_mode,
            "pendingApproval": self.pending,
            "retryRounds": self.retry_rounds,
            "partialOutputRound": self.partial_output_round,
            "rounds": self.rounds,
            "calls": self.calls.len(),
            "toolErrors": self.errors().map(|c| json!({
                "tool": c.tool,
                "args": c.args,
                "error": c.error.as_deref().unwrap_or(""),
            })).collect::<Vec<_>>(),
            // Every call in order, as the call log redacts it (edit texts are
            // hidden, commands are not) — what a pass that took twice the
            // rounds actually did.
            "trace": self.calls.iter().map(|c| json!({
                "round": c.round,
                "tool": c.tool,
                "args": c.args,
                "status": c.status.as_str(),
                "durationMs": c.duration_ms,
                "resultKind": c.result.as_ref().and_then(|v| v.get("result")),
            })).collect::<Vec<_>>(),
            "repeats": self.repeats,
            "cleared": self.cleared,
            "loopReminded": self.loop_reminded,
            "tokensIn": self.tokens_in,
            "tokensCached": self.tokens_cached,
            "tokensOut": self.tokens_out,
            "perRound": self.per_round,
            "turnStarts": self.turn_starts,
            "markers": self.markers,
            "seconds": self.seconds,
            "check": self.check_output,
            "answer": self.answer,
            "workspace": self.workspace,
        })
    }
}

// A paused batch has no call log yet. Keep the decision, never the
// arguments or free-form reason (either can name private files).
fn pending_batch(round: u32, calls: &[crate::domain::chat::turn::PendingToolCall]) -> serde_json::Value {
    json!({
        "round": round,
        "calls": calls.iter().map(|call| {
            let category = match (call.requires_confirmation, call.name.as_str()) {
                (false, _) => None,
                // In the bench's Auto mode these are the two local exceptions.
                (true, "runCommand") => Some("unrecoverableCommand"),
                (true, "delete") => Some("recursiveDelete"),
                (true, _) => Some("policy"),
            };
            json!({"tool": call.name, "requiresConfirmation": call.requires_confirmation, "category": category})
        }).collect::<Vec<_>>(),
    })
}

#[test]
fn pending_batch_distinguishes_the_blocker_without_copying_private_details() {
    let call = |name: &str, requires_confirmation| crate::domain::chat::turn::PendingToolCall {
        name: name.into(), id: "private".into(), arguments: "private".into(),
        reason: Some("private".into()), note: None, requires_confirmation,
    };
    let report = pending_batch(5, &[call("grep", false), call("runCommand", true)]);
    assert_eq!(report["round"], 5);
    assert_eq!(report["calls"][0]["requiresConfirmation"], false);
    assert_eq!(report["calls"][1]["category"], "unrecoverableCommand");
    assert!(!report.to_string().contains("private"));
}

/// What the turn's last `writePlan` said.
fn written_plan(history: &[LlmMessage]) -> Option<String> {
    history
        .iter()
        .rev()
        .flat_map(|message| message.tool_calls.iter().rev())
        .map(crate::domain::chat::call_tool::resolved)
        .find_map(|call| {
            (call.name == crate::domain::chat::tools::ToolName::WritePlan.wire_name())
                .then(|| serde_json::from_str::<crate::domain::chat::tools::WritePlanArgs>(&call.arguments).ok())
                .flatten()
                .map(|args| args.content)
        })
}

/// A plan rewritten in a turn is the plan the check reads.
#[test]
fn the_check_reads_the_last_plan() {
    let call = |id: &str, name: &str, arguments: &str| crate::domain::llm::llm::LlmToolCall {
        id: id.into(),
        name: name.into(),
        arguments: arguments.into(),
    };
    let history = [
        LlmMessage::tool_requests(vec![call("a", "writePlan", r##"{"content":"# First"}"##)]),
        LlmMessage::tool_requests(vec![call("b", "writePlan", r##"{"content":"# Second"}"##), call("c", "offer", "{}")]),
    ];
    assert_eq!(written_plan(&history).as_deref(), Some("# Second"));
    assert_eq!(written_plan(&history[..0]), None);
}

fn bench_approval(mode: Option<&str>) -> ApprovalPolicy {
    let full_access = match mode {
        None | Some("auto") => false,
        Some("full") => true,
        Some(_) => panic!("AGENT_BENCH_APPROVAL must be auto or full"),
    };
    ApprovalPolicy { skip_all: true, full_access, ..ApprovalPolicy::default() }
}

#[test]
fn full_access_requires_an_explicit_bench_setting() {
    use crate::domain::chat::tools::ApprovalMode;
    assert_eq!(bench_approval(None).mode(), ApprovalMode::Auto);
    assert_eq!(bench_approval(Some("auto")).mode(), ApprovalMode::Auto);
    assert_eq!(bench_approval(Some("full")).mode(), ApprovalMode::Full);
}

// Compare file names and bytes with the original fixture, including files
// created outside the tracked tools. Never follow links out of the copy.
fn check_rewind(original: &Path, work: &Path, changes: &[crate::domain::chat::rewind::FileChange]) -> bool {
    type FileHashes = BTreeMap<PathBuf, String>;
    fn files(root: &Path, copy: Option<&Path>) -> std::io::Result<FileHashes> {
        let mut files = BTreeMap::new();
        let walk = ignore::WalkBuilder::new(root).standard_filters(false).filter_entry(|e| {
            e.depth() != 1 || (e.file_name() != ".git" && e.file_name() != "target")
        }).build();
        for entry in walk {
            let entry = entry.map_err(std::io::Error::other)?;
            if entry.file_type().is_some_and(|kind| kind.is_dir()) {
                continue;
            }
            if !entry.file_type().is_some_and(|kind| kind.is_file()) {
                return Err(std::io::Error::other("expected regular files only"));
            }
            let relative = entry.path().strip_prefix(root).unwrap();
            let bytes = std::fs::read(entry.path())?;
            if let Some(dir) = copy {
                let dest = dir.join(relative);
                std::fs::create_dir_all(dest.parent().unwrap())?;
                std::fs::write(dest, &bytes)?;
            }
            files.insert(relative.to_owned(), crate::infra::stores::file_history::hash(&bytes));
        }
        Ok(files)
    }
    let copy = temp_dir("bench-rewind");
    let matches = files(work, Some(&copy)).is_ok() && {
        let scope = ToolScope::new(&copy).unwrap();
        let restored = crate::services::chat::rewind::apply(&scope, changes);
        restored.iter().all(|f| f.skip.is_none()) && matches!(
            (files(original, None), files(&copy, None)), (Ok(before), Ok(after)) if before == after
        )
    };
    let _ = std::fs::remove_dir_all(copy);
    matches
}

#[test]
fn rewind_verifies_the_copy_and_detects_shell_writes() {
    use crate::domain::chat::rewind::{FileChange, FileState};
    let original = temp_dir("bench-original");
    let work = temp_dir("bench-work");
    let added = work.join("new.txt");
    std::fs::write(&added, "new").unwrap();
    let change = FileChange {
        path: "new.txt".into(),
        before: FileState::Absent,
        after: FileState::Stored { hash: crate::infra::stores::file_history::hash(b"new") },
    };
    assert!(!check_rewind(&original, &work, &[]));
    assert!(check_rewind(&original, &work, std::slice::from_ref(&change)));
    assert_eq!(std::fs::read(&added).unwrap(), b"new");
    std::fs::write(added, "manual change").unwrap();
    assert!(!check_rewind(&original, &work, &[change]));
}

fn run_task(session: &LlmSession, model: &Arc<dyn EmbeddingProvider>, task: &Task, run: usize, limit: Duration, approval: &ApprovalPolicy, output_variant: BenchOutput) -> Run {
    let work = workspace(task, run);
    let scope = ToolScope::new(&work).unwrap();
    let search = searcher(&work, Arc::clone(model));
    let rules = project_rules::load(&work);

    let events_seen: Arc<Mutex<Vec<ChatTurnEvent>>> = Arc::default();
    let sink = Arc::clone(&events_seen);
    let events: ChatEventSink = Arc::new(move |e| sink.lock().unwrap().push(e));
    let calls: Arc<Mutex<Vec<ToolCallLogEntry>>> = Arc::default();
    let logged = Arc::clone(&calls);
    let log_call = move |entry: ToolCallLogEntry| logged.lock().unwrap().push(entry);

    let started = Instant::now();
    let cancelled = || started.elapsed() > limit;
    let sleep = |d: Duration| std::thread::sleep(d);
    let steering = SteeringQueue::default();
    let take_steering = || steering.take();
    let notes_typed = || steering.typed();
    let keep_steering = || {};
    let shell = Shell::default();
    let shell_described = describe_shell(&shell.program, probe_shell(&shell).as_ref());
    let stub = mcp_stub::load(&task.dir, &work);
    let mcp = stub.as_ref().map(|(tools, _)| tools.clone()).unwrap_or_default();
    let hooks = Hooks::default();
    let agents = Arc::new(crate::domain::agents::agents::Agents::default());
    let no_parallel = Vec::new;
    // Why each request missed, as the app's own marker would say it.
    let markers = BenchMarkers::default();

    let turn = Turn {
        events: &events,
        session,
        place: llm_chat::Place::Folder { scope: &scope, mode: ConversationMode::Agent, web: None, parallel: &no_parallel, worktree_base: None },
        approval,
        approval_now: None,
        cancelled: &cancelled,
        sleep: &sleep,
        shell: &shell,
        shell_described: &shell_described,
        take_steering: &take_steering,
        notes_typed: &notes_typed,
        keep_steering: &keep_steering,
        search: Some(search),
        skills: &[],
        rules: &rules,
        frozen: None,
        log_call: Arc::new(log_call),
        // The bench counts its rounds from the events, not the metrics store.
        count_round: Arc::new(|_, _| {}),
        plan: None,
        worktree_of: None,
        chat_head: None,
        chat_id: "bench",
        kafka_waits: None,
        mcp: &mcp,
        hooks: &hooks,
        processes: None,
        terminals: None,
        review: None,
        agents: Some(Arc::clone(&agents)),
        questions: None,
        board: None,
        calendar: None,
        mail: None,
        mongo: None,
        kafka: None,
        http: None,
        pull_requests: None,
        deepseek: None,
        features: output_variant.features(),
        fork: false,
        background: None,
        markers: Some(&markers),
        journal: None,
    };
    measurements::start();
    let path = task.dir.join("followups.json");
    let followups: Vec<String> = if path.exists() {
        serde_json::from_slice(&std::fs::read(path).unwrap()).expect("followups.json must be an array of prompts")
    } else {
        Vec::new()
    };
    let mut prompts = followups.into_iter();
    let mut history = vec![LlmMessage::user(task.prompt.clone())];
    let mut todos = Vec::new();
    let mut turn_starts = Vec::new();
    let mut offset = 0;
    let outcome = loop {
        // A fresh stream restarts round numbers at one. Use one timeline for
        // events, calls, cache markers and the measured request payloads.
        turn_starts.push(offset + 1);
        measurements::next_turn(offset);
        let event_start = events_seen.lock().unwrap().len();
        let call_start = calls.lock().unwrap().len();
        let marker_start = markers.records.lock().unwrap().len();
        let result = llm_chat::stream(&turn, history, todos);
        let mut last = offset;
        for e in &mut events_seen.lock().unwrap()[event_start..] {
            e.round += offset;
            last = last.max(e.round);
        }
        for call in &mut calls.lock().unwrap()[call_start..] {
            call.round += offset;
        }
        for marker in &mut markers.records.lock().unwrap()[marker_start..] {
            marker.round += offset;
        }
        let Some(prompt) = prompts.next() else { break result };
        let done = match result {
            Ok(ChatStreamOutcome::Done(done)) if done.limit_reached.is_none() => done,
            other => break other,
        };
        offset = last;
        history = done.history;
        history.push(LlmMessage::user(prompt));
        todos = done.todos;
    };
    let seconds = started.elapsed().as_secs_f64();
    let data = measurements::finish();
    let survey = match &outcome {
        Ok(ChatStreamOutcome::Done(done)) if done.limit_reached.is_none() && var("AGENT_BENCH_SURVEY").as_deref() == Some("1") =>
            data.survey(session, &done.result.text),
        _ => serde_json::Value::Null,
    };

    // Chat state, so outside the copy: a task about a plan has no file to check.
    let plan_file = work.with_extension("plan.md");
    let plan = match &outcome {
        Ok(ChatStreamOutcome::Done(done) | ChatStreamOutcome::Cancelled(done)) => written_plan(&done.history),
        _ => None,
    };
    std::fs::write(&plan_file, plan.unwrap_or_default()).unwrap();

    // What the stub server was asked, beside the copy as the plan is: the
    // hidden check reads it through MCP_CALLS. No stub — an empty list.
    let mcp_calls_file = work.with_extension("mcp-calls.json");
    let mcp_calls = stub.as_ref().map(|(_, s)| s.calls_json()).unwrap_or_else(|| "[]".to_string());
    std::fs::write(&mcp_calls_file, mcp_calls).unwrap();

    // Stubs left in the history: how many results the turn cleared.
    let stubs = |history: &[LlmMessage]| {
        history.iter().filter(|m| m.content.as_deref().is_some_and(|c| c.starts_with(STUB_PREFIX))).count()
    };
    let pending = match &outcome {
        Ok(ChatStreamOutcome::PendingApproval(p)) => Some(pending_batch(offset + p.round, &p.calls)),
        _ => None,
    };
    let file_change_calls = match &outcome {
        Ok(ChatStreamOutcome::Done(done) | ChatStreamOutcome::Cancelled(done)) => Some(
            done.history.iter().flat_map(|m| &m.tool_calls).filter(|c| crate::domain::chat::file_change::is_name(&c.name)).count()
        ),
        _ => None,
    };
    let (ended, answer, cleared) = match outcome {
        Ok(ChatStreamOutcome::Done(done)) if done.limit_reached.is_some() => ("exhausted".to_string(), done.result.text, stubs(&done.history)),
        Ok(ChatStreamOutcome::Done(done)) => ("done".to_string(), done.result.text, stubs(&done.history)),
        Ok(ChatStreamOutcome::Cancelled(done)) => ("cancelled".to_string(), done.result.text, stubs(&done.history)),
        Ok(ChatStreamOutcome::PendingApproval(_)) => ("paused".to_string(), String::new(), 0),
        Err(e) => (format!("error: {e}"), String::new(), 0),
    };

    // Take the candidate before a hidden test can change it.
    let rewind_passed = (var("AGENT_BENCH_REWIND").as_deref() == Some("1")).then(|| {
        let mut changes = Vec::new();
        for event in events_seen.lock().unwrap().iter() {
            if let ChatEventPayload::ToolResult(result) = &event.event {
                changes.extend_from_slice(&result.changes);
            }
        }
        check_rewind(&task.dir.join("repo"), &work, &changes)
    });
    // Only a successful button for the latest saved plan counts.
    let mut plan_offered = false;
    for event in events_seen.lock().unwrap().iter() {
        use crate::domain::chat::tools::{OfferKind, ToolResult};
        if let ChatEventPayload::ToolResult(r) = &event.event {
            match &r.result {
                Some(ToolResult::PlanWritten { .. }) => plan_offered = false,
                Some(ToolResult::Offered { kind: OfferKind::Plan }) => plan_offered = true,
                _ => {}
            }
        }
    }
    let check = Command::new("sh")
        .arg(task.dir.join("check.sh"))
        .current_dir(&work)
        .env("WORKSPACE", &work)
        .env("ORIG", task.dir.join("repo"))
        .env("TASK", &task.dir)
        .env("PLAN", &plan_file)
        .env("PLAN_OFFERED", if plan_offered { "1" } else { "0" })
        .env("MCP_CALLS", &mcp_calls_file)
        .output()
        .unwrap();
    let check_output = format!("{}{}", String::from_utf8_lossy(&check.stdout), String::from_utf8_lossy(&check.stderr));

    let events = events_seen.lock().unwrap();
    let rounds = events.iter().filter(|e| matches!(e.event, ChatEventPayload::RoundCompleted { .. })).count();
    let helpers = agents.list();
    let (tokens_in, tokens_cached, tokens_out) = tokens_spent(&events, &helpers);
    let mut retry_rounds = Vec::new();
    let mut partial_output_round = None;
    let mut read_bytes = BTreeMap::<u32, usize>::new();
    let mut by_round: BTreeMap<u32, serde_json::Map<String, serde_json::Value>> = BTreeMap::new();
    for e in events.iter() {
        let entry = by_round.entry(e.round).or_default();
        match &e.event {
            // Bytes before repeat suppression. Measure the rendered request
            // material, not the size of the JSON sent to the window.
            ChatEventPayload::ToolResult(event) => {
                use crate::domain::chat::tools::ToolResult;
                if let Some(result @ (ToolResult::File { .. } | ToolResult::Files { .. } | ToolResult::FileOutline { .. })) = &event.result {
                    *read_bytes.entry(e.round).or_default() += crate::services::agents::ai_tools::model_text::for_model(result).len();
                }
            }
            ChatEventPayload::Retrying { .. } => retry_rounds.push(e.round),
            ChatEventPayload::Delta { .. } | ChatEventPayload::Reasoning { .. } | ChatEventPayload::ToolCallDelta(_) => {
                partial_output_round = Some(e.round);
            }
            ChatEventPayload::ContextUsage { usage: u, .. } => {
                entry.insert("in".into(), json!(u.prompt_tokens));
                entry.insert("cached".into(), json!(u.cached_tokens));
                entry.insert("out".into(), json!(u.completion_tokens));
                entry.insert("reasoningTokens".into(), json!(u.reasoning_tokens));
            }
            ChatEventPayload::LoopReminded { tool, failing } => {
                entry.insert("loopReminded".into(), json!({ "tool": tool, "failing": failing }));
            }
            ChatEventPayload::RoundCompleted { text, reasoning, truncated } => {
                partial_output_round = None;
                entry.insert("text".into(), json!(text));
                entry.insert("reasoning".into(), json!(reasoning));
                entry.insert("reasoningChars".into(), json!(reasoning.chars().count()));
                entry.insert("truncated".into(), json!(truncated));
            }
            _ => {}
        }
    }
    let per_round: Vec<serde_json::Value> = by_round
        .into_iter()
        .filter(|(_, entry)| entry.contains_key("text"))
        .map(|(round, mut entry)| {
            entry.insert("round".into(), json!(round));
            entry.insert("readFileBytes".into(), json!(read_bytes.get(&round).copied().unwrap_or_default()));
            serde_json::Value::Object(entry)
        })
        .collect();
    let markers: Vec<serde_json::Value> = markers
        .records
        .lock()
        .unwrap()
        .iter()
        .map(|r| {
            json!({
                "round": r.round,
                "in": r.usage.as_ref().map(|u| u.prompt_tokens),
                "cached": r.usage.as_ref().map(|u| u.cached_tokens),
                "cause": r.cause.as_ref().map(|c| format!("{c:?}")),
            })
        })
        .collect();
    let loop_reminded = events.iter().any(|e| matches!(e.event, ChatEventPayload::LoopReminded { .. }));
    let calls = std::mem::take(&mut *calls.lock().unwrap());
    let mut seen = HashSet::new();
    let repeats = calls.iter().filter(|c| !seen.insert((c.tool.clone(), c.args.to_string()))).count();

    Run {
        output_variant,
        command_choices: events.iter().filter_map(|e| match &e.event {
            ChatEventPayload::ToolCall(c) if c.name == "runCommand" => Some(command_choice(e.round, &c.arguments)),
            _ => None,
        }).collect(),
        turn_starts,
        measurements: data.results(&events),
        survey,
        file_change_calls,
        task: task.name.clone(),
        passed: check.status.success() && ended == "done",
        ended,
        check_exit_code: check.status.code(),
        rewind_passed,
        helpers: helpers.iter().map(|h| h.tokens).collect(),
        approval_mode: approval.mode(),
        pending,
        retry_rounds,
        partial_output_round,
        check_output,
        answer,
        rounds,
        calls,
        repeats,
        cleared,
        loop_reminded,
        tokens_in,
        tokens_cached,
        tokens_out,
        per_round,
        markers,
        seconds,
        workspace: work,
    }
}

/// What a run cost — in, of it cached, out: every request the turn made,
/// and its helpers' too. Delegating is not free because the chat's meter
/// does not show it.
fn tokens_spent(events: &[ChatTurnEvent], helpers: &[crate::domain::agents::agents::AgentInfo]) -> (u64, u64, u64) {
    let helped = helpers.iter().fold((0u64, 0u64, 0u64), |(i, c, o), run| {
        (i + run.tokens.prompt, c + run.tokens.cached, o + run.tokens.completion)
    });
    events.iter().fold(helped, |(i, c, o), e| match &e.event {
        ChatEventPayload::ContextUsage { usage: u, .. } => {
            (i + u64::from(u.prompt_tokens), c + u64::from(u.cached_tokens), o + u64::from(u.completion_tokens))
        }
        _ => (i, c, o),
    })
}

/// A run that delegated is charged for its helpers.
#[test]
fn a_run_costs_its_own_requests_and_its_helpers() {
    use crate::domain::agents::agents::{AgentInfo, AgentState, AgentTokens};
    use crate::domain::llm::llm::ChatUsage;
    let usage = |prompt: u32, cached: u32, completion: u32| ChatTurnEvent {
        seq: 0,
        round: 1,
        target_id: None,
        event: ChatEventPayload::ContextUsage { usage: ChatUsage {
            prompt_tokens: prompt,
            completion_tokens: completion,
            total_tokens: prompt + completion,
            cached_tokens: cached,
            reasoning_tokens: 0,
        }, cause: None },
    };
    let helper = AgentInfo {
        id: 1,
        task: "t".into(),
        state: AgentState::Done,
        steps: vec![],
        tokens: AgentTokens { prompt: 5000, cached: 4000, completion: 300 },
        answer: None,
        progress: Default::default(),
        call: None,
    };
    let events = [usage(1000, 800, 50), usage(1200, 1000, 70)];
    assert_eq!(tokens_spent(&events, &[]), (2200, 1800, 120));
    assert_eq!(tokens_spent(&events, &[helper]), (7200, 5800, 420));
}

/// `0` when nothing was sent — and when the provider does not report its
/// cache, which reads the same: no evidence of a hit.
pub(crate) fn cached_percent(cached: u64, total: u64) -> u64 {
    (cached * 100).checked_div(total).unwrap_or(0)
}

#[test]
#[ignore = "runs a real model on every task; see the module docs"]
fn agent_bench() {
    // The test build has no app directory by default. File history needs
    // one for the entire run, including tools executed on worker threads.
    crate::testing::with_app_dir("agent-bench-history", run_bench);
}

#[derive(Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
enum BenchOutput {
    Default,
    Preview,
    Compressed,
}

impl BenchOutput {
    fn select(value: Option<&str>, integrated: bool) -> Self {
        match value {
            None if integrated => Self::Compressed,
            None | Some("default") => Self::Default,
            Some("preview") => Self::Preview,
            Some("compressed") => Self::Compressed,
            Some(other) => panic!("unknown AGENT_BENCH_OUTPUT: {other}"),
        }
    }

    fn features(self) -> crate::domain::ui::features::Features {
        use crate::domain::ui::features::{Feature, Features};
        match self {
            Self::Compressed => Features::only(Feature::CommandCompression),
            Self::Default | Self::Preview => Features::default(),
        }
    }
}

#[test]
fn the_compressed_bench_only_adds_command_compression_to_preview() {
    use crate::domain::ui::features::Feature;
    assert!(BenchOutput::select(None, false) == BenchOutput::Default);
    assert!(BenchOutput::select(None, true) == BenchOutput::Compressed);
    let control = BenchOutput::select(Some("preview"), true);
    let compressed = BenchOutput::select(Some("compressed"), false);
    assert!(control == BenchOutput::Preview);
    assert_eq!(serde_json::to_value(compressed).unwrap(), "compressed");
    for &feature in Feature::ALL {
        assert!(!control.features().is_on(feature));
        assert_eq!(compressed.features().is_on(feature), feature == Feature::CommandCompression);
    }
}

// Record the offered spelling before the typed log normalizes it to raw.
// A pipe marker is a survey hint only. Check trace for quoted text or a
// deliberate request for the end of a log before counting it as a bypass.
fn command_choice(round: u32, arguments: &str) -> serde_json::Value {
    let Ok(args) = serde_json::from_str::<serde_json::Value>(arguments) else {
        return json!({"round": round, "invalid": true});
    };
    let command = args["originalCommand"].as_str().or_else(|| args["command"].as_str()).unwrap_or_default();
    let pipe = |tool: &str| command.split('|').skip(1).any(|s| s.split_ascii_whitespace().next() == Some(tool));
    json!({
        "round": round,
        "compressOutput": args["compressOutput"].as_bool(),
        "raw": args["raw"].as_bool(),
        "pipeTail": pipe("tail"),
        "pipeHead": pipe("head"),
        "prepared": args["originalCommand"].is_string(),
    })
}

#[test]
fn command_experiment_distinguishes_flag_use_from_piping_and_omission() {
    let choice = command_choice(1, r#"{"command":"vitest run 2>&1|tail -40","compressOutput":true}"#);
    assert_eq!(choice["compressOutput"],true);
    assert_eq!(choice["pipeTail"],true);
    let other = command_choice(2, r#"{"command":"tail -20 report.log"}"#);
    assert!(other["compressOutput"].is_null());
    assert_eq!(other["pipeTail"],false);
    let off = command_choice(3, r#"{"command":"vite build | head","compressOutput":false}"#);
    assert_eq!(off["compressOutput"],false);
    assert_eq!(off["pipeHead"],true);
}

fn run_bench() {
    let integrated = var("AGENT_BENCH_TOOLS").as_deref() == Some("integrated");
    let output = BenchOutput::select(var("AGENT_BENCH_OUTPUT").as_deref(), integrated);
    let command = CommandVariant::select(var("AGENT_BENCH_COMMAND").as_deref());
    assert!(command == CommandVariant::Control || (integrated && output == BenchOutput::Compressed),
        "AGENT_BENCH_COMMAND variants require integrated tools and compressed output");
    COMMAND_VARIANT.set(command);
    crate::domain::agents::prompt::BENCH_COMMAND_HINT.set(
        (command == CommandVariant::System).then_some(crate::services::agents::ai_tools::command_experiment::HINT),
    );
    preview::ENABLED.set(output != BenchOutput::Default);
    COMPACT.set(match var("AGENT_BENCH_DESCRIPTIONS").as_deref() {
        None => integrated,
        Some("default") => false,
        Some("compact") => true,
        Some(other) => panic!("unknown AGENT_BENCH_DESCRIPTIONS: {other}"),
    });
    BENCH_TOOLS.set(match var("AGENT_BENCH_TOOLS").as_deref() {
        None | Some("default") => ToolProfile::Default,
        Some("five") => ToolProfile::Five,
        Some("hybrid") => ToolProfile::Hybrid,
        Some("combined") => ToolProfile::Combined,
        Some("integrated") => ToolProfile::Integrated,
        Some("focused") => ToolProfile::Focused,
        Some(other) => panic!("unknown AGENT_BENCH_TOOLS: {other}"),
    });
    use crate::domain::agents::prompt::{BenchPrompt, BENCH_PROMPT};
    BENCH_PROMPT.set(match var("AGENT_BENCH_PROMPT").as_deref() {
        None | Some("default") => BenchPrompt::Default,
        Some("progress-only") => BenchPrompt::ProgressOnly,
        Some("variant-1" | "original-minimal") => {
            assert!(ToolProfile::integrated(), "variant-1 requires AGENT_BENCH_TOOLS=integrated");
            BenchPrompt::Agent(AgentPrompt::Variant1)
        }
        Some("variant-2") => {
            assert!(ToolProfile::integrated(), "variant-2 requires AGENT_BENCH_TOOLS=integrated");
            BenchPrompt::Agent(AgentPrompt::Variant2)
        }
        Some(other) => panic!("unknown AGENT_BENCH_PROMPT: {other}"),
    });
    let manifest = Path::new(env!("CARGO_MANIFEST_DIR"));
    let session = session();
    let approval = bench_approval(var("AGENT_BENCH_APPROVAL").as_deref());
    let runs: usize = var("AGENT_BENCH_RUNS").map_or(1, |n| n.parse().expect("AGENT_BENCH_RUNS is a number"));
    let limit = Duration::from_secs(var("AGENT_BENCH_TIMEOUT_SECS").map_or(600, |n| n.parse().expect("a number of seconds")));
    let task_dir = var("AGENT_BENCH_TASK_DIR").map(PathBuf::from).unwrap_or_else(|| manifest.join("bench/agent-tasks"));
    let tasks = tasks(&task_dir.canonicalize().expect("agent bench task directory"));
    // One model for every run: loading it is the expensive part.
    let model: Arc<dyn EmbeddingProvider> = Arc::new(LocalEmbeddings::new(bundled_model_dir(None), DEFAULT_IDLE_UNLOAD));
    assert!(!tasks.is_empty(), "no task matches AGENT_BENCH_TASKS");

    let out_dir = manifest.join("target/agent-bench");
    std::fs::create_dir_all(&out_dir).unwrap();
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs();
    let out_path = out_dir.join(format!("{stamp}.jsonl"));
    let mut out = String::new();

    println!("\n=== {} · {} task(s) × {runs} · {:?}", session.model, tasks.len(), approval.mode());
    let mut all: Vec<Run> = Vec::new();
    for task in &tasks {
        for n in 0..runs {
            let run = run_task(&session, &model, task, n, limit, &approval, output);
            println!(
                "{:<22} #{n} {:<4} {:<9} rounds {:>2}  calls {:>2}  errors {:>2}  repeats {:>2}  cleared {:>2}{}  tokens {:>7} ({:>3}% cached)/{:<6} {:>5.0}s",
                run.task,
                if run.passed { "PASS" } else { "FAIL" },
                run.ended,
                run.rounds,
                run.calls.len(),
                run.errors().count(),
                run.repeats,
                run.cleared,
                if run.loop_reminded { "  loop" } else { "" },
                run.tokens_in,
                cached_percent(run.tokens_cached, run.tokens_in),
                run.tokens_out,
                run.seconds,
            );
            if let Some(ok) = run.rewind_passed {
                println!("    file rewind: {}", if ok { "PASS" } else { "FAIL" });
            }
            if !run.passed || run.rewind_passed == Some(false) {
                println!("    check.sh exit: {:?}", run.check_exit_code);
                if let Some(batch) = &run.pending {
                    println!("    paused: {batch}");
                }
                println!("    kept: {}", run.workspace.display());
                for line in run.check_output.lines().rev().take(6).collect::<Vec<_>>().into_iter().rev() {
                    println!("    | {line}");
                }
            } else {
                // Best effort: a copy left behind costs disk, not correctness.
                let _ = std::fs::remove_dir_all(&run.workspace);
                let _ = std::fs::remove_dir_all(index_dir(&run.workspace));
            }
            out.push_str(&run.json().to_string());
            out.push('\n');
            // Written after every run, so an interrupted bench keeps what it paid for.
            std::fs::write(&out_path, &out).unwrap();
            all.push(run);
        }
    }

    let passed = all.iter().filter(|r| r.passed).count();
    let checked = all.iter().filter(|r| r.check_exit_code == Some(0)).count();
    let paused = all.iter().filter(|r| r.pending.is_some()).count();
    println!("check.sh passed {checked}/{} · paused {paused}", all.len());
    let mean = |f: &dyn Fn(&Run) -> f64| all.iter().map(f).sum::<f64>() / all.len() as f64;
    println!(
        "\nPASS {passed}/{}  ·  mean rounds {:.1}, calls {:.1}, tool errors {:.1}, repeats {:.1}, loop reminders {}, tokens in {:.0} ({}% cached), {:.0}s",
        all.len(),
        mean(&|r| r.rounds as f64),
        mean(&|r| r.calls.len() as f64),
        mean(&|r| r.errors().count() as f64),
        mean(&|r| r.repeats as f64),
        all.iter().filter(|r| r.loop_reminded).count(),
        mean(&|r| r.tokens_in as f64),
        cached_percent(all.iter().map(|r| r.tokens_cached).sum(), all.iter().map(|r| r.tokens_in).sum()),
        mean(&|r| r.seconds),
    );
    let mut by_tool: BTreeMap<&str, (usize, usize)> = BTreeMap::new();
    for call in all.iter().flat_map(|r| &r.calls) {
        let entry = by_tool.entry(call.tool.as_str()).or_default();
        entry.0 += 1;
        entry.1 += usize::from(call.status == CallStatus::Error);
    }
    println!("calls by tool (errors):");
    for (tool, (calls, errors)) in by_tool {
        println!("  {tool:<18} {calls:>4} ({errors})");
    }
    println!("runs: {}", out_path.display());
}

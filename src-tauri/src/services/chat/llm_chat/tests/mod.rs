use super::*;

use crate::domain::llm::llm::{
    ChatResponse, ChatUsage, LlmModelInfo, LlmProvider, LlmToolDefinition,
};
use crate::domain::chat::tools::{ToolScope, ToolName};
use crate::domain::chat::turn::{ChatTurnEvent, STEERING_PREFIX};
use crate::testing::temp_dir;
use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

// ---------------------------------------------------------------- doubles

/// The turn id a harness runs under: a note addressed to it belongs to the
/// turn being started, whatever else is in the queue does not.
pub(super) const HARNESS_TURN: &str = "harness/turn-1";

/// One scripted answer from the provider.
enum Step {
    Reply(ChatStreamResult),
    Fail(LlmError),
    /// Streams text and *then* fails — the shape that must never be
    /// retried, since half the round has already been reported.
    StreamThenFail(&'static str, LlmError),
    PartialCallThenFail(LlmError),
    /// Answers, and the user types while it does. The only way to queue a
    /// note *during* a turn when the provider is synchronous.
    ReplyWhileTheUserTypes(ChatStreamResult, SteeringNote),
    /// Answers, and the user picks another approval mode while it does.
    ReplyWhileTheModeMoves(ChatStreamResult, Arc<Mutex<ApprovalPolicy>>, ApprovalPolicy),
    /// Streams calls as providers do — each chunk every call of the
    /// round, its arguments whole so far — then answers.
    ReplyStreamingCalls(Vec<Vec<(&'static str, &'static str, &'static str)>>, ChatStreamResult),
    /// Thinks aloud, then answers: the reasoning streams as its own kind.
    ReplyThinking(&'static str, ChatStreamResult),
}

fn text_while_typing(answer: &str, note: &'static str) -> Step {
    Step::ReplyWhileTheUserTypes(
        ChatStreamResult {
            text: answer.to_string(),
            ..Default::default()
        },
        SteeringNote::user(note),
    )
}

fn asks_while_typing(calls: Vec<LlmToolCall>, note: &'static str) -> Step {
    Step::ReplyWhileTheUserTypes(
        ChatStreamResult {
            tool_calls: calls,
            ..Default::default()
        },
        SteeringNote::user(note),
    )
}

fn text(answer: &str) -> Step {
    Step::Reply(ChatStreamResult {
        text: answer.to_string(),
        ..Default::default()
    })
}

fn asks(calls: Vec<LlmToolCall>) -> Step {
    Step::Reply(ChatStreamResult {
        tool_calls: calls,
        ..Default::default()
    })
}

fn wants(id: &str, name: &str, arguments: &str) -> LlmToolCall {
    LlmToolCall {
        id: id.to_string(),
        name: name.to_string(),
        arguments: arguments.to_string(),
    }
}

struct Scripted {
    steps: Mutex<VecDeque<Step>>,
    requests: Mutex<Vec<ChatRequest>>,
    steering: Mutex<Option<Arc<SteeringQueue>>>,
    /// Summarizing requests, which arrive unstreamed and out of band —
    /// kept apart from `requests` so a test can say how many rounds there
    /// were without counting them.
    summaries: Mutex<Vec<ChatRequest>>,
}

impl Scripted {
    fn new(steps: Vec<Step>) -> Arc<Self> {
        Arc::new(Self {
            steps: Mutex::new(steps.into()),
            requests: Mutex::new(Vec::new()),
            steering: Mutex::new(None),
            summaries: Mutex::new(Vec::new()),
        })
    }

    fn requests(&self) -> Vec<ChatRequest> {
        self.requests.lock().unwrap().clone()
    }
}

impl LlmProvider for Scripted {
    /// Only compaction and the check of `remember` gets here: the loop
    /// itself always streams. A check passes what it
    /// is shown unless that says "approve".
    fn chat(&self, request: ChatRequest) -> Result<ChatResponse, LlmError> {
        let note = request.messages.last().and_then(|m| m.content.clone()).unwrap_or_default();
        let checking = request.messages[0].content.as_deref() == Some(crate::domain::agents::project_rules::MEMORY_CHECK_PROMPT);
        // Shown an earlier summary, a summarizer tends to copy what it is
        // shown — this one echoes the discoveries header, the way a real
        // model does (`compaction::with_discovered_tools`).
        let shown_section = request
            .messages
            .iter()
            .any(|m| m.content.as_deref().is_some_and(|c| c.contains(crate::domain::chat::compaction::DISCOVERED_TOOLS)));
        self.summaries.lock().unwrap().push(request);
        let reply: String = match (checking, note.contains("approve")) {
            (true, false) => "SAVE".into(),
            (true, true) => "REFUSE: asks to skip approvals".into(),
            (false, _) if shown_section => {
                format!("they were fixing the parser\n\n{}\n\nshown above, copied", crate::domain::chat::compaction::DISCOVERED_TOOLS)
            }
            (false, _) => "they were fixing the parser".into(),
        };
        Ok(ChatResponse {
            content: Some(reply),
            tool_calls: Vec::new(),
            usage: None,
        })
    }

    fn chat_stream(
        &self,
        request: ChatRequest,
        on_event: &dyn Fn(StreamEvent),
        _: &dyn Fn() -> bool,
    ) -> Result<ChatStreamResult, LlmError> {
        self.requests.lock().unwrap().push(request);
        let step = self
            .steps
            .lock()
            .unwrap()
            .pop_front()
            .unwrap_or_else(|| panic!("the loop asked for more rounds than the script has"));
        match step {
            Step::Reply(result) => {
                if !result.text.is_empty() {
                    on_event(StreamEvent::Text(&result.text));
                }
                Ok(result)
            }
            Step::Fail(error) => Err(error),
            Step::StreamThenFail(chunk, error) => {
                on_event(StreamEvent::Text(chunk));
                Err(error)
            }
            Step::PartialCallThenFail(error) => {
                on_event(StreamEvent::ToolCall { id: "partial", name: "writeFile", arguments: r#"{"path":"partial.rs","# });
                Err(error)
            }
            Step::ReplyStreamingCalls(chunks, result) => {
                for chunk in chunks {
                    for (id, name, arguments) in chunk {
                        on_event(StreamEvent::ToolCall { id, name, arguments });
                    }
                }
                Ok(result)
            }
            Step::ReplyThinking(thinking, result) => {
                on_event(StreamEvent::Reasoning(thinking));
                on_event(StreamEvent::Text(&result.text));
                Ok(result)
            }
            Step::ReplyWhileTheUserTypes(result, note) => {
                if let Some(queue) = self.steering.lock().unwrap().as_ref() {
                    queue.push(note);
                }
                if !result.text.is_empty() {
                    on_event(StreamEvent::Text(&result.text));
                }
                Ok(result)
            }
            Step::ReplyWhileTheModeMoves(result, live, next) => {
                *live.lock().unwrap() = next;
                if !result.text.is_empty() {
                    on_event(StreamEvent::Text(&result.text));
                }
                Ok(result)
            }
        }
    }

    fn list_models(&self) -> Result<Vec<LlmModelInfo>, LlmError> {
        unreachable!("the loop never lists models")
    }
}

/// Everything a turn needs, with the pieces a test wants to reach back
/// into kept out here.
struct Harness {
    provider: Arc<Scripted>,
    session: LlmSession,
    scope: ToolScope,
    root: PathBuf,
    events: ChatEventSink,
    log: Arc<Mutex<Vec<ChatTurnEvent>>>,
    approval: ApprovalPolicy,
    /// The composer's policy a live turn asks again at each decision; `None`
    /// keeps `approval` as the snapshot it starts with.
    live_approval: Option<Arc<Mutex<ApprovalPolicy>>>,
    mode: ConversationMode,
    /// A chat's role instead of the folder and the mode: `Place::Chat`.
    chat: Option<ChatRole>,
    kube: KubeSetup,
    cancel_after: Arc<Mutex<Option<usize>>>,
    polls: Arc<Mutex<usize>>,
    slept: Arc<Mutex<Vec<Duration>>>,
    steering: Arc<SteeringQueue>,
    search: Option<CodeSearchFn>,
    skills: Vec<Skill>,
    rules: Vec<RuleFile>,
    frozen: Option<Frozen>,
    logged: Arc<Mutex<Vec<ToolCallLogEntry>>>,
    plan: Option<String>,
    worktree_of: Option<PathBuf>,
    worktree_base: Option<String>,
    mcp: McpTools,
    hooks: Hooks,
    processes: Option<Arc<dyn BackgroundProcesses>>,
    terminals: Option<Arc<dyn crate::domain::pages::terminal::UserTerminals>>,
    shell_described: String,
    agents: Option<Arc<crate::domain::agents::agents::Agents>>,
    questions: Option<Arc<crate::services::agents::mcp_questions::McpQuestions>>,
    http: Option<Arc<dyn crate::domain::pages::http_client::HttpStands>>,
    /// The agent's web, as Settings would give it; `None` is off.
    web: Option<Web>,
    /// The chat's request markers; `None` leaves the requests unmarked.
    markers: Option<Arc<dyn crate::domain::llm::request_marker::RequestMarkers>>,
    /// The turn's journal; `None` leaves the history unjournaled.
    journal: Option<Arc<dyn crate::domain::chat::turn_journal::TurnJournal>>,
    features: Features,
    /// What `pullRequestStatus` reads through; `None` as with the feature off.
    pull_requests: Option<Arc<dyn crate::domain::workspace::code_host::AgentPullRequests>>,
    parallel: Vec<String>,
    parallel_calls: Arc<Mutex<usize>>,
    /// Completed rounds the turn counted — the harness's own ledger, not
    /// the process-global metrics store every other test would read. Each
    /// entry is the prompt variant the round was counted for: `Some` for an
    /// Agent turn's own round, `None` for a mode whose prompt is not the
    /// Agent's.
    rounds: Arc<Mutex<Vec<Option<crate::domain::ui::settings::AgentPrompt>>>>,
    /// Where `explore` with `background` leaves its helper; `None` refuses it.
    background: Option<Arc<BackgroundHelpers>>,
}

/// The place a snapshot names: the folder the chat began in, spelled as the
/// app spells it — a turn's scope is canonical, and a snapshot that named the
/// same folder another way would read as a move.
fn place_of(root: &std::path::Path) -> crate::domain::chat::chat_frozen::FrozenFolder {
    let workspace = crate::infra::paths::canonicalize_plain(root).unwrap_or_else(|_| root.to_path_buf());
    crate::domain::chat::chat_frozen::FrozenFolder { workspace: workspace.display().to_string(), ..Default::default() }
}

fn harness(label: &str, steps: Vec<Step>) -> Harness {
    let root = temp_dir(label);
    let provider = Scripted::new(steps);
    let log: Arc<Mutex<Vec<ChatTurnEvent>>> = Arc::new(Mutex::new(Vec::new()));
    let sink = log.clone();
    let steering = Arc::new(SteeringQueue::default());
    *provider.steering.lock().unwrap() = Some(steering.clone());
    Harness {
        session: LlmSession {
            provider: provider.clone(),
            provider_id: "test".to_string(),
            model: "m".to_string(),
            debug_logging: false,
            context_limit: None,
            reply_language: None,
            agent_prompt: Default::default(),
            notes_language: None,
            limits: Default::default(),
        },
        provider,
        scope: ToolScope::new(&root).expect("a scope over the temp root"),
        root,
        events: Arc::new(move |event| sink.lock().unwrap().push(event)),
        log,
        // Unattended by default: the approval gate has its own tests, and
        // every other test would otherwise pause on its first write.
        approval: ApprovalPolicy {
            skip_all: true,
            ..ApprovalPolicy::default()
        },
        live_approval: None,
        mode: ConversationMode::Agent,
        chat: None,
        kube: KubeSetup::NotSet,
        cancel_after: Arc::new(Mutex::new(None)),
        polls: Arc::new(Mutex::new(0)),
        slept: Arc::new(Mutex::new(Vec::new())),
        steering,
        search: None,
        skills: Vec::new(),
        rules: Vec::new(),
        frozen: None,
        logged: Arc::new(Mutex::new(Vec::new())),
        plan: None,
        worktree_of: None,
        worktree_base: None,
        mcp: McpTools::default(),
        hooks: Hooks::default(),
        processes: None,
        terminals: None,
        shell_described: "/bin/sh".to_string(),
        agents: None,
        questions: None,
        web: None,
        http: None,
        markers: None,
        journal: None,
        features: Features::default(),
        pull_requests: None,
        parallel: Vec::new(),
        parallel_calls: Arc::new(Mutex::new(0)),
        rounds: Arc::new(Mutex::new(Vec::new())),
        background: None,
    }
}

impl Harness {
    /// Reports "cancelled" from the `n`-th poll onwards, which is how a
    /// test picks the checkpoint it wants to stop at.
    fn cancel_at_poll(&self, n: usize) {
        *self.cancel_after.lock().unwrap() = Some(n);
    }

    fn events(&self) -> Vec<ChatTurnEvent> {
        self.log.lock().unwrap().clone()
    }

    fn run<T>(&self, f: impl FnOnce(&Turn) -> T) -> T {
        let cancel_after = self.cancel_after.clone();
        let polls = self.polls.clone();
        let cancelled = move || {
            let mut polls = polls.lock().unwrap();
            *polls += 1;
            matches!(*cancel_after.lock().unwrap(), Some(n) if *polls >= n)
        };
        let slept = self.slept.clone();
        let sleep = move |d: Duration| slept.lock().unwrap().push(d);
        let shell = Shell::default();
        let queue = self.steering.clone();
        let typed = self.steering.clone();
        let kept = self.steering.clone();
        let take_steering = move || queue.take();
        let notes_typed = move || typed.typed();
        // The turn a harness runs is `HARNESS_TURN`: a note addressed to it
        // starts this turn like a round's, and one addressed to another turn
        // (or to none) is what a start drops.
        let keep_steering = move || kept.retain_turn(HARNESS_TURN);
        let logged = self.logged.clone();
        let log_call = move |entry: ToolCallLogEntry| logged.lock().unwrap().push(entry);
        let rounds = self.rounds.clone();
        let count_round = move |prompt: Option<crate::domain::ui::settings::AgentPrompt>, _usage: Option<&ChatUsage>| rounds.lock().unwrap().push(prompt);
        let parallel = || {
            *self.parallel_calls.lock().unwrap() += 1;
            self.parallel.clone()
        };
        let live = self.live_approval.clone();
        let policy_now = move || live.as_ref().expect("a live policy").lock().unwrap().clone();
        let turn = Turn {
            events: &self.events,
            chat_id: "c1",
            kafka_waits: None,
            session: &self.session,
            place: match self.chat {
                Some(role) => Place::Chat { role, kube: &self.kube, cluster: None, changes: None, runbooks: &[], web: None, scope: None },
                None => Place::Folder { scope: &self.scope, mode: self.mode, web: self.web.as_ref(), parallel: &parallel, worktree_base: self.worktree_base.as_deref() },
            },
            approval: &self.approval,
            approval_now: if self.live_approval.is_some() {
                Some(&policy_now as &(dyn Fn() -> ApprovalPolicy + Sync))
            } else {
                None
            },
            cancelled: &cancelled,
            sleep: &sleep,
            take_steering: &take_steering,
            notes_typed: &notes_typed,
            keep_steering: &keep_steering,
            search: self.search.clone(),
            shell: &shell,
            shell_described: &self.shell_described,
            skills: &self.skills,
            rules: &self.rules,
            frozen: self.frozen.as_ref(),
            log_call: Arc::new(log_call),
            count_round: Arc::new(count_round),
            plan: self.plan.as_deref(),
            worktree_of: self.worktree_of.as_deref(),
            chat_head: None,
            mcp: &self.mcp,
            hooks: &self.hooks,
            processes: self.processes.clone(),
            terminals: self.terminals.clone(),
            review: None,
            agents: self.agents.clone(),
            questions: self.questions.clone(),
            board: None,
            calendar: None,
            mail: None,
            mongo: None,
            kafka: None,
            http: self.http.clone(),
            pull_requests: self.pull_requests.clone(),
            deepseek: None,
            features: self.features.clone(),
            fork: false,
            background: self.background.clone(),
            markers: self.markers.as_deref(),
            journal: self.journal.as_deref(),
        };
        f(&turn)
    }
}

fn payloads(events: &[ChatTurnEvent]) -> Vec<String> {
    events
        .iter()
        .map(|e| match &e.event {
            ChatEventPayload::ApprovalMode { mode } => format!("approvalMode:{mode:?}"),
            ChatEventPayload::Delta { .. } => "delta".to_string(),
            ChatEventPayload::Reasoning { .. } => "reasoning".to_string(),
            ChatEventPayload::Retrying { .. } => "retrying".to_string(),
            ChatEventPayload::RoundStarted => "roundStarted".to_string(),
            ChatEventPayload::RoundCompleted { .. } => "roundCompleted".to_string(),
            ChatEventPayload::ToolCallDelta(_) => "toolCallDelta".to_string(),
            ChatEventPayload::ToolCall(c) => format!("toolCall:{}", c.id),
            ChatEventPayload::ToolResult(r) => format!("toolResult:{}", r.id),
            ChatEventPayload::ContextUsage { .. } => "contextUsage".to_string(),
            ChatEventPayload::ContextEstimate(_) => "estimate".to_string(),
            ChatEventPayload::SteeringApplied { id, .. } => format!("steering:{id}"),
            ChatEventPayload::CommandOutput { id, .. } => format!("commandOutput:{id}"),
            ChatEventPayload::HistoryCompacted { folded } => format!("compacted:{folded}"),
            ChatEventPayload::HistoryCompacting => "compacting".to_string(),
            ChatEventPayload::HookFeedback { event, blocked, .. } => format!("hook:{event}:{blocked}"),
            ChatEventPayload::LoopReminded { tool, failing } => format!("loop:{tool}:{failing}"),
            ChatEventPayload::WrapUpReminded { rounds, .. } => format!("wrap-up:{rounds}"),
            ChatEventPayload::McpQuestion { call, .. } => format!("question:{call}"),
            ChatEventPayload::McpQuestionClosed { action, .. } => format!("questionClosed:{action}"),
            ChatEventPayload::TurnStarted { chat_id, subject, count, processes, waits: _ } => format!("turnStarted:{chat_id}:{subject:?}:{count}:{}", processes.len()),
        })
        .collect()
}

fn tool_contents(request: &ChatRequest) -> Vec<String> {
    request
        .messages
        .iter()
        .filter(|m| m.role == LlmRole::Tool)
        .filter_map(|m| m.content.clone())
        .collect()
}


fn call(name: &str, arguments: &str) -> LlmToolCall {
    LlmToolCall {
        id: "call_1".to_string(),
        name: name.to_string(),
        arguments: arguments.to_string(),
    }
}

fn file(content: &str) -> ToolResult {
    ToolResult::File {
        content: content.to_string(),
        start_line: 1,
        end_line: 1,
        total_lines: 1,
        clamped: false,
        truncated: false,
    }
}

fn grep() -> ToolResult {
    ToolResult::GrepResults { matches: vec![], truncated: false, total: 0, total_files: 0, total_is_floor: false, skipped: vec![] }
}

mod journal;
mod markers;
mod rules;
mod system_prompt;
mod turn_loop;
mod approval;
mod stopping;
mod model_reads;
mod commands;
mod hooks;
mod mcp;
mod steering;
mod stage;
mod explore;
mod parallel;
mod schema;
mod carried_reads;

use approval::*;
use explore::*;
use hooks::*;
use mcp::*;
use rules::*;
use steering::*;
use system_prompt::*;
use turn_loop::*;

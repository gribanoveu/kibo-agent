//! The agent loop and the small decisions a round makes on its own.
//!
//! Here: the turn, its two entry points and the loop both run. Around it:
//! `round` asks the model, `calls` runs what it asked for, `helpers` starts
//! explore, fork and review agents, `notes` restores what the history is owed,
//! `offer` picks the tools a request carries, `events` reports outward. The
//! rules take no provider, which is what makes them testable without a model
//! at the other end (`tests/`, with the scripted provider in `tests/mod.rs`).

use std::cell::{Cell, RefCell};

use crate::domain::ui::features::Features;
use std::collections::HashMap;
use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use chrono::Local;

use crate::domain::llm::llm::{ChatRequest, ChatStreamResult, ChatUsage, LlmError, LlmMessage, LlmRole, LlmToolCall, LlmToolDefinition, sanitize_tool_call_arguments, StreamEvent};
use crate::domain::llm::llm_retry::{MAX_ATTEMPTS, retry_delay};
use crate::domain::chat::compaction::{self, KEEP_TAIL_PERCENT, RETRY_KEEP_TAIL_PERCENT};
use crate::domain::chat::result_clearing;
use crate::domain::agents::explore_answer;
use crate::domain::pages::web_search::Web;
use crate::domain::chat::loop_guard::{self, Loop, LoopGuard, Settled};
use crate::domain::chat::chat_role::ChatRole;
use crate::domain::pages::kube::{KubeApi, KubeChanges, KubeSetup, PinnedCluster};
use crate::domain::pages::runbooks::Runbook;

use crate::domain::chat::conversation_mode::{self, ConversationMode};
use crate::domain::agents::prompt::{self, CHECKLIST_LEGEND};
use crate::domain::llm::request_marker::{self, MissCause, RequestMarkers, RequestRecord};
use crate::domain::chat::turn_journal::TurnJournal;
use crate::domain::chat::tool_call_log::{self, CallStatus, ToolCallLogEntry};
use crate::domain::agents::project_rules::RuleFile;
use crate::domain::agents::skills::Skill;
use crate::domain::agents::mcp::McpTools;
use crate::domain::agents::hooks::{HookEvent, Hooks, MAX_STOP_BLOCKS};
use crate::domain::pages::background::BackgroundProcesses;
use crate::domain::chat::command_exec::{CommandEvent, CommandSink, Shell};
use crate::domain::chat::tools::{
    ApprovalMode, ApprovalPolicy, CodeSearchFn, ReadFiles, Task, ToolDeps, ToolName, ToolResult, ToolScope,
    AFTER_DENIAL, TOOL_DENIED_PREFIX, TOOL_ERROR_PREFIX, TOOL_NOT_RUN_PREFIX,
};
use crate::domain::chat::turn::{
    ChatDone, ChatEventPayload, ChatEventSink, ChatStreamOutcome, ChatTurnEvent, DecisionError,
    PendingApproval, PendingToolCall, SteeringNote, ToolCallDecision, ToolCallEvent,
    ToolResultEvent,
};
use crate::infra::llm::llm_debug_log;
use crate::services::agents::ai_tools::parse::{parse_tool_call, preflight_chat_call, preflight_paths, preflight_tool_call};
use crate::services::agents::ai_tools::model_text::for_model;
use crate::services::agents::ai_tools::resolve::{relative_to_root, resolve_existing};
use crate::domain::chat::rewind::FileChange;
use crate::services::agents::ai_tools::file_changes;
use crate::services::agents::ai_tools::tools::{dispatch, tool_definitions};
use crate::services::chat::context_compaction;
use crate::services::chat::llm_session::LlmSession;

mod calls;
mod events;
pub(crate) mod background_helpers;
mod helpers;
mod notes;
mod offer;
pub(crate) use offer::focused;
mod round;
#[cfg(test)]
mod tests;

use background_helpers::BackgroundHelpers;
use calls::*;
use events::*;
use helpers::*;
use notes::*;
use offer::*;
use round::*;
pub use round::estimate_request;
pub(crate) use offer::{rendered, tool_definitions_for, tool_definitions_for_role, up_front, waiting_tools};

/// Everything one turn needs that is not the conversation itself.
///
/// Cancellation and waiting arrive as functions rather than as a flag and a
/// `thread::sleep`, for the same reason the events do: the loop then runs in a
/// test at full speed, and neither the retry wait nor the stop button needs a
/// real clock to be exercised.
pub struct Turn<'a> {
    pub events: &'a ChatEventSink,
    pub session: &'a LlmSession,
    /// The open folder and its mode, or a chat's role — what the model is
    /// told and what it may call.
    pub place: Place<'a>,
    /// The policy the turn started under — the policy alone where
    /// `approval_now` is `None`.
    pub approval: &'a ApprovalPolicy,
    /// Asked again at each decision when the turn has one: a mode picked in
    /// the composer reaches the running turn's next gate instead of the next
    /// turn. `None` is the snapshot alone — a helper, a chat-mode turn, a
    /// test.
    pub approval_now: Option<&'a (dyn Fn() -> ApprovalPolicy + Sync)>,
    /// Polled between rounds, after a round streams, between individual calls,
    /// and during a retry wait.
    pub cancelled: &'a (dyn Fn() -> bool + Sync),
    /// Called in one-second slices while waiting to retry, so a stop takes
    /// effect during the wait rather than after it.
    pub sleep: &'a (dyn Fn(Duration) + Sync),
    /// Which shell runs a command line. A setting, not a search of `PATH` —
    /// see `domain::chat::command_exec`.
    pub shell: &'a Shell,
    /// How the prompt names it — `domain::chat::command_exec::describe_shell`.
    pub shell_described: &'a str,
    /// Takes whatever the user has typed since it was last called. Draining
    /// rather than reading is deliberate: a note handed to the model must
    /// leave the queue in the same step, or a round that is retried or
    /// interrupted can deliver it twice.
    pub take_steering: &'a (dyn Fn() -> Vec<SteeringNote> + Sync),
    /// Drops the notes of other turns as this one starts: what it keeps is
    /// what a round of this turn takes ([`SteeringQueue::retain_turn`]).
    pub keep_steering: &'a (dyn Fn() + Sync),
    /// [`SteeringQueue::typed`]: a command waited on steps aside to the
    /// background when it changes, so a note is not left waiting behind it.
    pub notes_typed: &'a (dyn Fn() -> u64 + Sync),
    /// Search of the open folder's index, for `semanticSearch`; `None` when
    /// the folder has none, and the tool says so to the model.
    pub search: Option<CodeSearchFn>,
    /// The open folder's skills and the user's, listed in the prompt for
    /// `skill` to load. Read once per turn, so the prompt does not change
    /// between its rounds.
    pub skills: &'a [Skill],
    /// The open folder's instruction files, read once per turn like the skills.
    pub rules: &'a [RuleFile],
    /// The rules as the chat's first turn read them, which the prompt keeps
    /// saying; what changed since reaches the model through the history
    /// ([`restore_standing`]). `None` says [`Turn::rules`] in the prompt.
    pub frozen: Option<&'a Frozen>,
    /// Where each settled call's redacted record goes — the log on disk in
    /// the app, a list in a test. A port rather than a direct write so that
    /// a turn under test never touches whatever app directory another test
    /// has installed.
    pub log_call: Arc<dyn Fn(ToolCallLogEntry) + Send + Sync>,
    /// One completed round of the user's own turn, for the Usage pane: its
    /// rounds-per-prompt and, where the round is the Agent's (`Some`), what
    /// that turn's system prompt variant spent (see
    /// `infra::stores::daily_metrics::record_round`). A closure like `log_call`: a
    /// helper wires nothing, and the harness counts into its own ledger
    /// rather than the process-global metrics store.
    pub count_round: Arc<dyn Fn(Option<crate::domain::ui::settings::AgentPrompt>, Option<&ChatUsage>) + Send + Sync>,
    /// Where each request's marker goes: the chat's previous fingerprint in
    /// memory and the row on disk. `None` for a helper's turn, a chat-mode
    /// turn and a test without one — their requests are not marked.
    pub markers: Option<&'a dyn RequestMarkers>,
    /// Where the turn's history goes after each completed round, so a crash
    /// does not take the turn's work (`domain::chat::turn_journal`). `None` for a
    /// helper, a chat-mode turn and a test without one.
    pub journal: Option<&'a dyn TurnJournal>,
    /// The chat's plan as the window holds it — the user's edits included.
    /// Read at the start of the turn; it reaches the model through the
    /// history ([`restore_plan`]), never the prompt.
    pub plan: Option<&'a str>,
    /// The main working tree, when the open folder is a worktree of it —
    /// said in the prompt, so the model keeps out of the user's checkout.
    pub worktree_of: Option<&'a std::path::Path>,
    /// The commit `HEAD` pointed at when this chat was first saved; `None`
    /// for a chat without the marker. A review reads it as its base when
    /// the working tree is clean (`domain::chat::review`'s table, rule 3).
    pub chat_head: Option<&'a str>,
    /// The connected MCP servers' tools. Read once per turn, like the
    /// skills: the tools a model was shown must not change between rounds.
    pub mcp: &'a McpTools,
    /// The user's hooks, read once per turn.
    pub hooks: &'a Hooks,
    /// Background processes, which outlive the turn; `None` has none.
    pub processes: Option<Arc<dyn BackgroundProcesses>>,
    /// The user's own terminals; `None` has none.
    pub terminals: Option<Arc<dyn crate::domain::pages::terminal::UserTerminals>>,
    /// A review worker's files and findings; `None` outside a review.
    pub review: Option<Arc<crate::domain::chat::review::ReviewDesk>>,
    /// The Agents tab's record of `explore` runs; `None` keeps a throwaway one.
    pub agents: Option<Arc<crate::domain::agents::agents::Agents>>,
    /// Where an MCP server's question waits for the user's answer; `None`
    /// where there is no window to ask in, and the question is declined.
    pub questions: Option<Arc<crate::services::agents::mcp_questions::McpQuestions>>,
    /// The board `board` keeps cards on; `None` has none.
    pub board: Option<Arc<dyn crate::domain::pages::board::TaskBoard>>,
    pub calendar: Option<crate::domain::pages::calendar::CalendarReader>,
    pub mail: Option<crate::domain::pages::mail::ModelMailReader>,
    /// The MongoDB servers `mongo` reads; `None` while the feature is off.
    pub mongo: Option<Arc<dyn crate::domain::pages::mongo::MongoServers>>,
    /// The Kafka connections `kafka` reads; `None` while the feature is off.
    pub kafka: Option<Arc<dyn crate::domain::pages::kafka::KafkaServers>>,
    /// The Kafka waits a chat started (`op: wait`), and the chat they wake.
    pub kafka_waits: Option<Arc<dyn crate::domain::pages::kafka::KafkaWaiters>>,
    /// The chat's id: the chat a wait started in this turn wakes when it ends.
    pub chat_id: &'a str,
    /// The environments the `http*` tools reach, while that feature is on.
    pub http: Option<std::sync::Arc<dyn crate::domain::pages::http_client::HttpStands>>,
    /// The pull requests `pullRequestStatus` reads and `pullRequestCreate` opens; `None` while the feature is off.
    pub pull_requests: Option<Arc<dyn crate::domain::workspace::code_host::AgentPullRequests>>,
    /// DeepSeek's search and page reader, for `deepseekSearch` and
    /// `deepseekFetch`; `None` while the feature is off or there is no key.
    pub deepseek: Option<Web>,
    /// The features the user has on, read once a turn: a tool of one that is
    /// off is neither offered nor run (`domain::ui::features`).
    pub features: crate::domain::ui::features::Features,
    /// A forked `explore` helper: the calling turn's prompt and tools, so its
    /// start is read from the provider's cache, and of the tools only what
    /// Explore mode offers runs (`preflight`).
    pub fork: bool,
    /// Where `explore` with `background` leaves its helper running; `None`
    /// where there is nowhere to leave one, and the call says so.
    pub background: Option<Arc<BackgroundHelpers>>,
}

impl Turn<'_> {
    /// The approval policy as it stands right now: the live one when the turn
    /// has it, the snapshot the turn started with otherwise.
    pub fn policy(&self) -> ApprovalPolicy {
        self.approval_now.map(|now| now()).unwrap_or_else(|| self.approval.clone())
    }
}

/// What this chat's prompt keeps saying: the files, the warning about the
/// chats beside it, the place it began in and the skills catalog, as its first
/// turn read them (`domain::chat::chat_frozen`). A change since reaches the model as
/// a note in the history ([`notes`]), never as a new prefix.
pub use crate::domain::chat::chat_frozen::Frozen;


/// Where a turn works, which decides what the model is told and what it may
/// call. One enum rather than an optional folder beside a mode: the two go
/// together — Chat mode has no folder *and* no conversation mode, only a role.
#[derive(Clone, Copy)]
pub enum Place<'a> {
    /// The agent in the open folder. The mode is read once per turn: a mode
    /// changed while an approval card was showing does not rewrite decisions
    /// already made.
    Folder {
        scope: &'a ToolScope,
        mode: ConversationMode,
        /// What `webSearch` and `webFetch` reach — the agent's own choice in
        /// Settings → Web search; `None` while it is off, and then neither
        /// is offered.
        web: Option<&'a Web>,
        /// Asked live: another chat may begin after this one. The git guard
        /// reads it per command; the standing note reads it between rounds.
        parallel: &'a (dyn Fn() -> Vec<String> + Sync),
        /// The base this chat's worktree was moved from, if it was.
        worktree_base: Option<&'a str>,
    },
    /// Chat mode (`docs/21-kubernetes-mode.md`, K-1): no folder. The role is
    /// who the model is and all it may call; `kube` is what it is told of the
    /// user's cluster, and `cluster` what its tools read it through — `None`
    /// when no cluster is pinned.
    /// `changes` is where a change to it is recorded first.
    Chat {
        role: ChatRole,
        kube: &'a KubeSetup,
        cluster: Option<&'a dyn KubeApi>,
        changes: Option<&'a dyn KubeChanges>,
        /// The runbooks or style guides the prompt lists and `kubeRunbook` or
        /// `styleGuide` reads — the shelf of the chat's role.
        runbooks: &'a [Runbook],
        /// What `webSearch` and `webFetch` reach; `None` while web search is
        /// off, and then neither is offered.
        web: Option<&'a Web>,
        /// The chat's own folder, for a role that works in one
        /// (`ChatRole::workspace`); `None` for every other.
        scope: Option<&'a ToolScope>,
    },
}

impl<'a> Place<'a> {
    /// The folder, where there is one.
    pub fn scope(&self) -> Option<&'a ToolScope> {
        match self {
            Place::Folder { scope, .. } => Some(scope),
            Place::Chat { scope, .. } => *scope,
        }
    }

    /// The conversation mode, where there is one.
    pub fn mode(&self) -> Option<ConversationMode> {
        match self {
            Place::Folder { mode, .. } => Some(*mode),
            Place::Chat { .. } => None,
        }
    }

    /// The base this chat's worktree was moved from; `None` in Chat mode and
    /// for a chat that never moved.
    pub fn worktree_base(&self) -> Option<&'a str> {
        match self {
            Place::Folder { worktree_base, .. } => *worktree_base,
            Place::Chat { .. } => None,
        }
    }
}

/// Notes typed while a turn is running, waiting for the next round.
///
/// Shared between the turn and whatever accepts the user's typing, so it owns
/// its own lock. A poisoned lock is recovered rather than propagated: losing
/// the queue must not take down a turn that is otherwise fine.
#[derive(Default)]
pub struct SteeringQueue {
    notes: Mutex<Vec<SteeringNote>>,
    typed: AtomicU64,
}

impl SteeringQueue {
    pub fn push(&self, note: SteeringNote) {
        self.notes.lock().unwrap_or_else(|e| e.into_inner()).push(note);
        self.typed.fetch_add(1, Ordering::SeqCst);
    }

    pub fn take(&self) -> Vec<SteeringNote> {
        std::mem::take(&mut *self.notes.lock().unwrap_or_else(|e| e.into_inner()))
    }

    /// Keeps only the notes addressed to `turn_id`: a note of another turn, or
    /// of no turn at all, is dropped. Called as a turn starts — what the user
    /// typed while it was still being set up stays for its first round, and
    /// what an earlier turn left behind (or a window that saw the end late)
    /// does not reach the model twice.
    pub fn retain_turn(&self, turn_id: &str) {
        let mut notes = self.notes.lock().unwrap_or_else(|e| e.into_inner());
        notes.retain(|note| note.turn_id.as_deref() == Some(turn_id));
    }

    /// How many notes were ever pushed — a count that only grows, so a
    /// wait can tell a note typed during it from one already waiting.
    pub fn typed(&self) -> u64 {
        self.typed.load(Ordering::SeqCst)
    }

    /// Removes the note with this id, if it is still queued.
    ///
    /// `false` means it is no longer queued: a round picked it up while the
    /// user was reaching for cancel — or a turn starting dropped a note of
    /// another turn ([`Self::retain_turn`]). What has been said to the model
    /// cannot be unsaid; the window gives a note back before a turn of its own
    /// starts, so for the turn that typed it `false` means a round took it.
    pub fn cancel(&self, id: &str) -> bool {
        let mut notes = self.notes.lock().unwrap_or_else(|e| e.into_inner());
        let before = notes.len();
        notes.retain(|note| note.id != id);
        notes.len() != before
    }
}

#[derive(Debug, thiserror::Error)]
pub enum TurnError {
    #[error("{0}")]
    Provider(#[from] LlmError),
    /// A provider failure after the turn had done work: the error, and the
    /// history, checklist and plan as of the last completed round. Every
    /// call in that history is answered — a round enters it only once its
    /// calls are about to run, and a failure reaches this point only from
    /// `ask_round`, before the failing round's own reply is added — so the
    /// window can save it and send it on (`docs/57-turn-journal.md`, TJ-2).
    #[error("{error}")]
    Failed {
        error: LlmError,
        history: Vec<LlmMessage>,
        todos: Vec<Task>,
        plan: Option<String>,
    },
    #[error("cannot resume: {0}")]
    BadResume(String),
    #[error(transparent)]
    Decision(#[from] DecisionError),
}

impl crate::domain::ui::ui_text::UiText for TurnError {
    fn code(&self) -> &'static str {
        match self {
            Self::Provider(e) => e.code(),
            Self::Failed { error, .. } => error.code(),
            Self::BadResume(_) => "turn.bad_resume",
            Self::Decision(e) => e.code(),
        }
    }

    fn params(&self) -> Vec<(&'static str, String)> {
        match self {
            Self::Provider(e) => e.params(),
            Self::Failed { error, .. } => error.params(),
            Self::BadResume(detail) => crate::domain::ui::ui_text::reason(detail),
            Self::Decision(e) => e.params(),
        }
    }
}

#[cfg(test)]
impl TurnError {
    pub fn ui_samples() -> Vec<Self> {
        vec![
            Self::Provider(LlmError::Message("no model".into())),
            Self::Failed { error: LlmError::Message("no model".into()), history: vec![], todos: vec![], plan: None },
            Self::BadResume("no checkpoint".into()),
            Self::Decision(DecisionError::Missing("call-1".into())),
        ]
    }
}

/// Assigns each event its place in the stream. The cursor is restored from the
/// checkpoint on resume, which is what keeps one turn's numbering monotonic
/// across the gap.
struct Events<'a> {
    sink: &'a ChatEventSink,
    seq: Cell<u64>,
}

impl<'a> Events<'a> {
    fn new(sink: &'a ChatEventSink, seq: u64) -> Self {
        Self {
            sink,
            seq: Cell::new(seq),
        }
    }

    fn emit(&self, round: u32, target_id: Option<String>, event: ChatEventPayload) {
        let seq = self.seq.get().saturating_add(1);
        self.seq.set(seq);
        (self.sink)(ChatTurnEvent {
            seq,
            round,
            target_id,
            event,
        });
    }

    fn last_seq(&self) -> u64 {
        self.seq.get()
    }
}

/// What the loop carries from round to round, and what a pause has to hand
/// back. One struct rather than eight parameters, because the two entry points
/// below would otherwise have to keep the same order twice.
struct State {
    history: Vec<LlmMessage>,
    round: u32,
    budget_used: u32,
    todos: Vec<Task>,
    reads: ReadFiles,
    /// What `writePlan` last wrote in this turn; `None` until it does, and
    /// the window's plan ([`Turn::plan`]) is the current one until then.
    written_plan: Option<String>,
    /// The repair notes a checked call is owed, by call id — read into its
    /// result. A paused round keeps them: the checkpoint carries the note
    /// beside its call (`PendingToolCall::note`), and `resume` restores it.
    repairs: HashMap<String, String>,
}

/// A fresh turn: run from the first round until the model stops asking for
/// tools, a call needs a human, or the turn is cancelled.
pub fn stream(
    turn: &Turn,
    messages: Vec<LlmMessage>,
    todos: Vec<Task>,
) -> Result<ChatStreamOutcome, TurnError> {
    // A note addressed to another turn — or to none — is not part of this
    // one: the user typed it at a conversation that had already finished, and
    // it reaches the model as their next message instead. A note addressed to
    // this turn was typed while the turn was still being set up, and the
    // first round takes it before its request, as any other round would.
    (turn.keep_steering)();
    // A file read in an earlier turn is still in front of the model: the
    // registry starts from those reads, and the history decides which they
    // are — a cleared or folded result is not one of them.
    let reads = match turn.place.scope() {
        Some(scope) => crate::services::agents::ai_tools::seed::reads_from_history(scope, &messages),
        None => ReadFiles::default(),
    };
    let state = State {
        history: messages,
        round: 0,
        budget_used: 0,
        todos,
        reads,
        written_plan: None,
        repairs: HashMap::new(),
    };
    // The journal's base: the history this turn was sent with, whole. The
    // saved record may lag it (an existing chat's new message is not saved
    // until the turn ends), so recovery replays from this, not from disk.
    if let Some(journal) = turn.journal {
        journal.snapshot(&state.history);
    }
    run(turn, state, 0, None)
}

/// Continues a turn that paused for approval.
///
/// Takes the checkpoint whole, exactly as [`ChatStreamOutcome::PendingApproval`]
/// handed it over. Alfa Atlas takes its six fields apart into six parameters and
/// relies on the front end to reassemble them — a forgotten field is then a
/// silently reset round ceiling rather than a compile error.
pub fn resume(
    turn: &Turn,
    checkpoint: PendingApproval,
    decisions: Vec<ToolCallDecision>,
) -> Result<ChatStreamOutcome, TurnError> {
    checkpoint.check_decisions(&decisions)?;

    // A resume keeps its turn's id: the notes typed while it was being set up
    // and during the pause are this turn's; another turn's are dropped, as a
    // start drops them.
    (turn.keep_steering)();

    // The history has to still end with the assistant's tool-call turn: the
    // resumed round appends this round's tool results, and results with no
    // request in front of them are rejected by the provider — long after the
    // point where the mismatch could be explained. Results already after it
    // are that round's too: calls the preflight refused are answered before
    // the pause.
    match checkpoint.history.iter().rev().find(|m| m.role != LlmRole::Tool) {
        Some(last) if last.role == LlmRole::Assistant && !last.tool_calls.is_empty() => {}
        _ => {
            return Err(TurnError::BadResume(
                "the history must end with the assistant's tool-call round".to_string(),
            ));
        }
    }

    let calls: Vec<LlmToolCall> = checkpoint
        .calls
        .iter()
        .map(|call| LlmToolCall {
            id: call.id.clone(),
            name: call.name.clone(),
            arguments: call.arguments.clone(),
        })
        .collect();
    let state = State {
        history: checkpoint.history,
        round: checkpoint.round,
        budget_used: checkpoint.budget_used,
        todos: checkpoint.todos,
        reads: checkpoint.reads,
        // The window follows `writePlan` while the turn runs, so a plan
        // written before the pause is the prompt's from here on.
        written_plan: None,
        // A repair made before the pause is still owed to the model: the
        // checkpoint carried its note beside the repaired call.
        repairs: checkpoint
            .calls
            .iter()
            .filter_map(|call| call.note.clone().map(|note| (call.id.clone(), note)))
            .collect(),
    };
    run(turn, state, checkpoint.event_seq, Some((calls, decisions)))
}

/// How a turn hands back: its last round's result, and the history the next
/// message is sent with.
///
/// A turn stopped with calls requested but not all run would leave requests
/// with no results after them, which the provider refuses on the next
/// message. Each gets a result saying it did not run — which is also what the
/// model should know about it.
///
/// The last round's text closes the history. A round is added to the history
/// only once its calls are about to run, and no exit here is past that point
/// — a turn stopped right after a round keeps what the round said, not the
/// calls it never ran.
fn ended(mut state: State, result: ChatStreamResult) -> ChatDone {
    if let Some(asked) = state.history.iter().rposition(|m| m.role == LlmRole::Assistant && !m.tool_calls.is_empty()) {
        let answered: Vec<&str> = state.history[asked + 1..].iter().filter_map(|m| m.tool_call_id.as_deref()).collect();
        let unrun: Vec<String> = state.history[asked]
            .tool_calls
            .iter()
            .filter(|call| !answered.contains(&call.id.as_str()))
            .map(|call| call.id.clone())
            .collect();
        for id in unrun {
            state.history.push(tool_message(&id, format!("{TOOL_NOT_RUN_PREFIX}the user stopped the turn before this call.")));
        }
    }
    if !result.text.is_empty() {
        state.history.push(LlmMessage::assistant(result.text.clone()));
    }
    ChatDone { result, todos: state.todos, history: state.history, limit_reached: None }
}

/// What one pass of the loop keeps and no more: none of it is in the
/// checkpoint, so a resume starts each anew.
#[derive(Default)]
struct Pass {
    /// `<tool>|<arguments>` → hash of what came back, see `dedupe_repeat_result`.
    /// After a pause the first repeat of a read comes back in full once more,
    /// which costs context and loses nothing.
    seen_results: HashMap<String, u64>,
    /// How often Stop hooks have sent the model back. A resume is the user's
    /// go-ahead, and starts the count over.
    stop_blocks: u32,
    /// Empty replies answered with a note; see `MAX_EMPTY_NUDGES`.
    empty_nudges: u32,
    /// Rounds going in circles; see `domain::chat::loop_guard`.
    guard: LoopGuard,
    /// The calls of the round before, for the guard.
    settled: Vec<Settled>,
    /// Tokens this pass has spent, every request's prompt and reply: said with
    /// a review's wrap-up.
    spent: u64,
}

/// What asking the model for a round came to.
enum Next {
    /// Calls to run now, none needing a decision; `true` when the reply that
    /// asked for them was cut off.
    Run(Vec<LlmToolCall>, bool),
    /// Another round before anything runs: a note or a refusal went into the
    /// history for the model to react to.
    Again,
    /// The model is finished, and nothing keeps the turn going.
    Done(ChatStreamResult),
    Cancelled(ChatStreamResult),
    /// A call needs the user: the whole round waits for the card.
    Paused(Vec<PendingToolCall>),
}

/// The loop both entry points run.
///
/// `resume` carries a round whose calls are already known and already decided;
/// a fresh round asks the model instead ([`ask_round`]). Everything after that
/// point is the same code ([`run_calls`]), which is the reason a paused turn
/// behaves like an ordinary one. How a turn ends is decided here alone.
fn run(
    turn: &Turn,
    mut state: State,
    event_seq: u64,
    mut resume: Option<(Vec<LlmToolCall>, Vec<ToolCallDecision>)>,
) -> Result<ChatStreamOutcome, TurnError> {
    let events = Events::new(turn.events, event_seq);
    let mut pass = Pass::default();
    // The mode last said in the transcript. A pick reaches the running turn
    // at its next round, and a resumed pass says it again because the chip
    // may have moved while the card was up; the window keeps the last one
    // said and draws a line only when it is not the same.
    let mut said: Option<ApprovalMode> = None;

    loop {
        // The mode is said at the start of every round that does not ask.
        let policy = turn.policy();
        let now = if policy.skip_all { Some(policy.mode()) } else { None };
        if now.is_some() && now != said {
            events.emit(state.round, None, ChatEventPayload::ApprovalMode { mode: policy.mode() });
        }
        said = now;
        // Checkpoint one. Before the ceiling check as well, so a turn the user
        // stopped reports as cancelled rather than as having run out of rounds.
        if (turn.cancelled)() {
            return Ok(ChatStreamOutcome::Cancelled(ended(state, ChatStreamResult::default())));
        }
        // The ceilings are the user's (`domain::ui::settings::TurnLimits`).
        let limits = turn.session.limits;
        // Checked at the top of a round, so every call the last round asked
        // for has run and been answered: the history is whole.
        if state.round >= limits.rounds || state.budget_used >= limits.budget {
            let rounds = state.round;
            return Ok(ChatStreamOutcome::Done(ChatDone { limit_reached: Some(rounds), ..ended(state, ChatStreamResult::default()) }));
        }
        state.round += 1;
        let round = state.round;

        let (calls, decisions, round_truncated) = if let Some((calls, decisions)) = resume.take() {
            // Charged again on the resumed pass, exactly as `round` is counted
            // twice: otherwise pausing would be a way to buy budget.
            state.budget_used += round_cost(&calls, turn.mcp);
            // Never cut off: a resumed round has no reply of its own — the
            // round that produced these calls already reported, and whatever
            // note it earned is in the history.
            (calls, decisions, false)
        } else {
            let next = match ask_round(turn, &events, round, &mut state, &mut pass) {
                Ok(next) => next,
                // The turn's work is kept, not lost with the error: the
                // window saves this history as it saves a finished turn.
                Err(TurnError::Provider(error)) => {
                    return Err(TurnError::Failed {
                        error,
                        history: state.history,
                        todos: state.todos,
                        plan: state.written_plan,
                    });
                }
                Err(other) => return Err(other),
            };
            match next {
                Next::Run(calls, truncated) => (calls, Vec::new(), truncated),
                Next::Again => {
                    // A round that ran no calls still said something: its
                    // reply and the notes it answered are history now.
                    journal_tail(turn, &state);
                    continue;
                }
                Next::Done(result) => return Ok(ChatStreamOutcome::Done(ended(state, result))),
                Next::Cancelled(result) => return Ok(ChatStreamOutcome::Cancelled(ended(state, result))),
                Next::Paused(calls) => {
                    return Ok(ChatStreamOutcome::PendingApproval(PendingApproval {
                        history: state.history,
                        round,
                        budget_used: state.budget_used,
                        event_seq: events.last_seq(),
                        calls,
                        todos: state.todos,
                        reads: state.reads,
                    }));
                }
            }
        };
        run_calls(turn, &events, round, &mut state, &mut pass, &calls, &decisions, round_truncated);
        // The round is whole: every call it asked for is answered. What it
        // added goes to the journal before the next round is asked. A stop
        // mid-batch leaves calls unanswered — `ended` stubs those in the
        // history it returns, and the journal keeps the last whole round
        // instead: a dangling request in it would poison the next message.
        if !(turn.cancelled)() {
            journal_tail(turn, &state);
        }
    }
}

/// The history's tail the journal does not have yet. A rewrite that left
/// the journal longer than the history (a fold that missed its snapshot)
/// is healed with a whole one rather than a wrong tail.
fn journal_tail(turn: &Turn, state: &State) {
    let Some(journal) = turn.journal else { return };
    let from = journal.len();
    if from > state.history.len() {
        journal.snapshot(&state.history);
    } else if from < state.history.len() {
        journal.append(&state.history[from..]);
    }
}

/// The chat's cluster as its tools get it; `None` unless one is pinned and
/// its kubeconfig could be read.
pub fn pinned_cluster<'a>(turn: &Turn<'a>) -> Option<PinnedCluster<'a>> {
    match turn.place {
        Place::Chat { kube: KubeSetup::Pinned(target), cluster: Some(api), changes, .. } => Some(PinnedCluster {
            api,
            namespace: &target.namespace,
            kubeconfig: &target.config.name,
            context: &target.context,
            writes: target.writes,
            production: target.config.production,
            changes,
        }),
        _ => None,
    }
}

/// The date the prompt gives, with its weekday: "Tuesday, 13 October 2026" —
/// "remind me on Friday" needs both. The meter asks it too, so what it counts
/// is what is sent.
pub fn today() -> String {
    Local::now().format("%A, %-d %B %Y").to_string()
}

fn tool_message(call_id: &str, content: String) -> LlmMessage {
    LlmMessage {
        role: LlmRole::Tool,
        content: Some(content),
        tool_call_id: Some(call_id.to_string()),
        tool_calls: vec![],
        native_content: None,
        images: Vec::new(),
    }
}

/// A note of the loop's own, into the history as the user's turn — with the
/// reply language said again, see `prompt::with_language_reminder`. Not for
/// what the user typed: that is theirs, in their words.
fn note(turn: &Turn, text: String) -> LlmMessage {
    LlmMessage::user(prompt::with_language_reminder(text, turn.session.reply_language))
}

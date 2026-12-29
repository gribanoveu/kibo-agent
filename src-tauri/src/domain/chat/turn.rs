//! The turn protocol: what a running turn reports, and how a paused one is
//! resumed.
//!
//! Everything a front end knows about a turn in flight arrives as one ordered
//! stream of [`ChatTurnEvent`], and the stream goes out through a sink rather
//! than through any UI type. That is what keeps the loop testable without a
//! window, and what lets the same loop serve a transcript, a log and a test.
//!
//! A turn ends one of three ways, and *pausing is one of them* — not an
//! exception routed around the normal path. A pause produces a complete
//! checkpoint the caller sends back to continue, because nothing here keeps
//! session state of its own between calls.

use std::sync::Arc;

use serde::{Deserialize, Serialize};

use crate::domain::chat::command_exec::OutputStream;
use crate::domain::ui::ui_error::UiError;
use crate::domain::chat::image::ImagePart;
use crate::domain::llm::llm::{ChatStreamResult, ChatUsage, LlmMessage};
use crate::domain::chat::tools::{ReadFiles, Task, ToolResult};

/// How one turn ended.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "status", content = "value", rename_all = "camelCase")]
pub enum ChatStreamOutcome {
    Done(ChatDone),
    /// A round asked for something that needs a human. Nothing in that round
    /// has run.
    PendingApproval(PendingApproval),
    /// Stopped mid-flight by the user. Same shape as `Done` so a transcript
    /// needs no second code path — only a different label.
    Cancelled(ChatDone),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatDone {
    #[serde(flatten)]
    pub result: ChatStreamResult,
    pub todos: Vec<Task>,
    /// The conversation as the turn left it — every call and result, the
    /// answer last — for the window to send with the next message. Without
    /// it the next turn sees only the answers, and anything the model read but
    /// did not repeat in one is gone.
    ///
    /// Always valid to send on: a turn stopped between a round and its calls
    /// keeps what that round said, not the calls it never ran.
    pub history: Vec<LlmMessage>,
    /// The rounds run, when the turn stopped at the user's turn limits rather
    /// than finishing. An end like any other: the history is kept, so
    /// "continue" picks up where the work stopped instead of starting over.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limit_reached: Option<u32>,
}

/// A turn that failed after doing work, as the window receives it: the
/// message to show, and — when the failure came from the provider mid-turn —
/// everything the turn keeps. The window saves these as it saves a finished
/// turn, so the next message is sent with the work the model already did
/// (`docs/57-turn-journal.md`, TJ-2). A failure with nothing to keep (a
/// refused start, a closed folder) arrives as a plain string instead.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnFailure {
    pub message: UiError,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recovery: Option<TurnRecovery>,
}

/// What a failed turn hands back: the history as of the last completed
/// round — every call in it answered, so it is valid to send on — with the
/// checklist and the plan the turn reached.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnRecovery {
    pub history: Vec<LlmMessage>,
    pub todos: Vec<Task>,
    /// What `writePlan` last wrote in the turn; `None` when it wrote none,
    /// and the window's own plan stands.
    pub plan: Option<String>,
}

/// A whole round paused, unexecuted — and the entire state needed to continue.
///
/// Every field is here because leaving it out broke something specific:
///
/// - `history` — the conversation including this round's request. Nothing from
///   the round has run, so this is exactly where to pick up.
/// - `round` and `budget_used` — carried through so a turn cannot pause
///   repeatedly to escape the loop's ceilings. Without them, "ask again" is an
///   unlimited budget.
/// - `event_seq` — the last emitted sequence number. A resume continues from
///   it, so one monotonic stream survives the gap; starting again from zero
///   makes a listener that reconnects mid-turn unable to order anything.
/// - `calls` — every call the round asked for, in order, including the ones
///   needing no decision. They run on resume; dropping them would silently
///   discard half a round.
/// - `todos` — an earlier round of the same turn may already have changed the
///   checklist. This carries the loop's accumulated state, not "unchanged
///   since the turn began".
/// - `reads` — what the agent has read so far this turn. Alfa Atlas has no
///   such registry and so has six fields here; with one, leaving it out makes
///   the pause itself destructive: the approved write lands on a file the
///   resumed turn no longer remembers reading, and is refused for exactly the
///   reason the user just approved it.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingApproval {
    pub history: Vec<LlmMessage>,
    pub round: u32,
    pub budget_used: u32,
    #[serde(default)]
    pub event_seq: u64,
    pub calls: Vec<PendingToolCall>,
    #[serde(default)]
    pub todos: Vec<Task>,
    #[serde(default)]
    pub reads: ReadFiles,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingToolCall {
    pub id: String,
    pub name: String,
    pub arguments: String,
    pub requires_confirmation: bool,
    /// Why it asks even though its tool is always allowed — `rewrites a
    /// remote (git push --force)`. Absent for an ordinary card.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    /// The note the model is owed for a repaired argument, carried through
    /// the card so a resumed round still says what was changed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

/// One answer to one pending call.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolCallDecision {
    pub id: String,
    pub approved: bool,
    /// Why it was refused, in the user's words, passed to the model as the
    /// call's result.
    ///
    /// Not in Alfa Atlas, which reported a bare refusal — and a model told only
    /// "denied" characteristically tries the same call again, then a near
    /// variant of it. "Denied: use the existing helper instead" ends that in
    /// one round. Optional: a refusal with nothing to add stays a bare refusal.
    #[serde(default)]
    pub reason: Option<String>,
}

impl PendingApproval {
    /// The calls a human has to answer. The rest run on resume.
    pub fn awaiting_decision(&self) -> impl Iterator<Item = &PendingToolCall> {
        self.calls.iter().filter(|c| c.requires_confirmation)
    }

    /// Checks the decisions before any of them is acted on.
    ///
    /// Validated here rather than trusted, because the caller is across a
    /// process boundary: a resume that arrives missing one decision must not
    /// quietly fall back to running the call, and an id that matches nothing
    /// means the two sides disagree about what was asked — which is the moment
    /// to stop, not to guess.
    pub fn check_decisions(&self, decisions: &[ToolCallDecision]) -> Result<(), DecisionError> {
        for decision in decisions {
            if !self.calls.iter().any(|c| c.id == decision.id) {
                return Err(DecisionError::Unknown(decision.id.clone()));
            }
        }
        for call in self.awaiting_decision() {
            if !decisions.iter().any(|d| d.id == call.id) {
                return Err(DecisionError::Missing(call.id.clone()));
            }
        }
        Ok(())
    }
}

/// A turn waiting for its card, kept while the process runs.
///
/// The checkpoint used to live only in the window, and the window is
/// replaceable: closed and opened again from the Dock, reloaded, restarted
/// after its webview died. A new window then found a chat that refused every
/// start ("waiting for approval") with the question gone — nothing left to
/// answer, and no way back short of quitting the app. Kept here, `chat_load`
/// hands the card back and the chat goes on.
#[derive(Debug, Clone)]
pub struct PausedTurn {
    /// The turn's journal id, as the window minted it. A resume keeps writing
    /// that turn: a fresh id would start its journal from nothing, and the
    /// history before the pause would be journaled a second time.
    pub turn_id: String,
    pub checkpoint: PendingApproval,
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum DecisionError {
    #[error("no decision for tool call {0}, which needs one")]
    Missing(String),
    #[error("decision for unknown tool call {0}")]
    Unknown(String),
    /// The call the question was asked about has ended: nothing is left to decide.
    #[error("the question is no longer open: its call has ended")]
    Closed,
}

/// Why a chat's turn cannot start, or cannot be decided: what already runs,
/// what waits for an answer, or a question whose call has ended. Each with a
/// code, so the screen says it in the window's language (`docs/65`).
#[derive(Debug, thiserror::Error)]
pub enum TurnBusy {
    #[error("this chat's turn is already running")]
    Running,
    #[error("this chat's turn is waiting for approval — resume or stop it first")]
    Waiting,
    #[error("{running} turns are already running — the parallel-turns limit. Wait for one to finish, or raise the limit in Settings")]
    LimitReached { running: u32 },
    /// The agent went on with this chat on its own, and the window asking has
    /// not seen it: what it holds of the chat is older than the record.
    #[error("the agent went on with this chat on its own — reopen the chat to see what it did")]
    Changed,
}

impl TurnBusy {
    /// The parallel limit's code, for a caller that holds only the `UiError`
    /// a refused admission hands back.
    pub const LIMIT: &'static str = "turn.limit";
}

impl crate::domain::ui::ui_text::UiText for TurnBusy {
    fn code(&self) -> &'static str {
        match self {
            Self::Running => "turn.busy",
            Self::Waiting => "turn.waiting",
            Self::LimitReached { .. } => Self::LIMIT,
            Self::Changed => "turn.changed",
        }
    }

    fn params(&self) -> Vec<(&'static str, String)> {
        match self {
            Self::LimitReached { running } => vec![("running", running.to_string())],
            Self::Running | Self::Waiting | Self::Changed => Vec::new(),
        }
    }
}

#[cfg(test)]
impl TurnBusy {
    pub fn ui_samples() -> Vec<Self> {
        vec![Self::Running, Self::Waiting, Self::LimitReached { running: 2 }, Self::Changed]
    }
}

impl crate::domain::ui::ui_text::UiText for DecisionError {
    fn code(&self) -> &'static str {
        match self {
            Self::Missing(_) => "turn.decision_missing",
            Self::Unknown(_) => "turn.decision_unknown",
            Self::Closed => "turn.decision_closed",
        }
    }

    fn params(&self) -> Vec<(&'static str, String)> {
        match self {
            Self::Missing(call) | Self::Unknown(call) => vec![("call", call.clone())],
            Self::Closed => Vec::new(),
        }
    }
}

#[cfg(test)]
impl DecisionError {
    pub fn ui_samples() -> Vec<Self> {
        vec![Self::Missing("call-1".into()), Self::Unknown("call-1".into()), Self::Closed]
    }
}

/// What the model is told a mid-turn note is: a clarification of the work in
/// progress, not a new task. Without the distinction a note like "use the
/// existing helper" reads as a fresh instruction, and the model starts over.
pub const STEERING_PREFIX: &str =
    "[Clarification from the user, not a new task — take it into account in the work in progress]: ";

/// One note the user typed while the turn was running.
///
/// Alfa Atlas also carries a `source`, because the app queues notes of its own
/// (a nudge when the model promised a diagram and drew none) and those must not
/// be attributed to the user — the model otherwise apologises to them for
/// something they never said. Those backstops are not ported (they belong to a
/// documentation product), so there is one kind of note here. The place a note
/// joins the history is the extension point, not a field nothing sets.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SteeringNote {
    /// The note's own id. Cancelling needs it: two identical clarifications
    /// are indistinguishable by text.
    pub id: String,
    /// What the model is told.
    pub text: String,
    /// What the transcript shows instead, when that differs: `/review a.rs`
    /// for the page of prompt the command stands for.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shown: Option<String>,
    /// The pictures attached to the note: they join the history with it, at
    /// the round it reaches, and the transcript draws them on its bubble.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub images: Vec<ImagePart>,
    /// The turn the note was typed into. A turn starting keeps the notes
    /// addressed to it and drops the rest: what the user typed while the turn
    /// was still being set up reaches its first round, and what an earlier
    /// turn left behind does not. `None` is a note of no turn — tests and the
    /// bench push those — and is dropped by any turn's start.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<String>,
}

impl SteeringNote {
    pub fn user(text: impl Into<String>) -> Self {
        Self {
            id: uuid::Uuid::new_v4().to_string(),
            text: text.into(),
            shown: None,
            images: Vec::new(),
            turn_id: None,
        }
    }

    /// What goes into the history. A note that is only a picture says so — the
    /// prefix alone would end in a colon and nothing. A note with neither is
    /// never sent at all: `apply_steering` skips it.
    pub fn prefixed(&self) -> String {
        let text = if self.text.trim().is_empty() {
            match self.images.len() {
                0 => "",
                1 => "look at the picture attached",
                _ => "look at the pictures attached",
            }
        } else {
            &self.text
        };
        format!("{STEERING_PREFIX}{text}")
    }
}

/// One ordered event in a turn.
///
/// `seq` is monotonic across a pause and resume — the whole point, since those
/// are separate calls. `round` says which loop iteration produced it.
/// `target_id` gives an event that mutates something already shown a stable
/// identity, so applying it is an upsert rather than an append.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatTurnEvent {
    pub seq: u64,
    pub round: u32,
    #[serde(default)]
    pub target_id: Option<String>,
    #[serde(flatten)]
    pub event: ChatEventPayload,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", content = "payload", rename_all = "camelCase")]
pub enum ChatEventPayload {
    /// The mode the turn runs under, when it is not Ask: Auto, or Full access.
    /// Said at the start of a pass — before the first round of a new turn, and
    /// again by a resumed one, whose chip may have moved while the card was up.
    ApprovalMode { mode: crate::domain::chat::tools::ApprovalMode },
    /// One chunk of answer text.
    Delta { delta: String },
    /// One chunk of a reasoning model's thinking, kept apart from the answer.
    Reasoning { delta: String },
    /// The request dropped before a single byte arrived and is being retried.
    /// Emitted before the wait, so the pause has a visible reason rather than
    /// looking like a hang.
    Retrying {
        attempt: u32,
        max_attempts: u32,
        delay_seconds: u64,
    },
    /// The older part of the conversation has been replaced by a summary.
    ///
    /// Said out loud because the alternative is history disappearing on its
    /// own: the model stops remembering something it was told, and nothing in
    /// the window explains why. `folded` is how many messages the summary now
    /// stands for — the transcript keeps showing all of them, since what the
    /// reader sees and what the model reads are different lists.
    HistoryCompacted { folded: usize },
    /// A summary of the older conversation has been asked for — the slow part
    /// of a pass, seconds long. Sent only once there is something to fold, so
    /// it is always followed by [`Self::HistoryCompacted`] or by the pass
    /// giving up; the window shows the pass as under way in between.
    HistoryCompacting,
    /// A note the user typed mid-turn has been added to the conversation.
    /// Carries the id so the front end can retire that queued note by
    /// identity rather than by matching its text. `text` is the note as the
    /// transcript shows it — its `shown`, when it has one — and `images` are
    /// the pictures it carried, for the bubble to draw. They come back with
    /// the event rather than being read from the window's own copy of the
    /// note: a round can take the note before the command's answer reaches the
    /// window, and then this is the only place the pictures are.
    SteeringApplied {
        id: String,
        text: String,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        images: Vec<ImagePart>,
    },
    /// A fresh round is starting.
    ///
    /// Stated outright rather than inferred from whatever came next. Before
    /// this existed, only a tool call could close a text block — so a round
    /// that ended in prose and was followed by another round had its two
    /// answers concatenated mid-sentence, permanently, in the transcript and
    /// in everything replayed from it.
    RoundStarted,
    /// A round finished streaming, with the authoritative text it produced.
    ///
    /// Deltas are what build the prose, and a dropped delta is permanent once
    /// the transcript is saved. Reconciling only at the end of a *turn* leaves
    /// every round that was closed by a tool call unchecked — in the transcript
    /// that prompted this, those ended mid-word for the reader while the full
    /// text sat in the history and went to the model. Fires for every round,
    /// the last included, and before the pause check, so a round that stops for
    /// a confirmation has already reported what it said.
    RoundCompleted {
        text: String,
        #[serde(default, skip_serializing_if = "String::is_empty")]
        reasoning: String,
        /// The provider stopped at the response length limit rather than
        /// because the model was done. Left out when false.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        truncated: bool,
    },
    /// A call's arguments are still arriving: `arguments` is what came since
    /// the last delta for this id, to be appended — never the whole again.
    /// Always followed by `ToolCall` with the same id and the whole arguments
    /// unless the turn is cancelled first, and the JSON may be incomplete
    /// until then.
    ToolCallDelta(ToolCallEvent),
    /// A call is about to run. Always followed by exactly one `ToolResult`
    /// with the same id: listeners pair them by it, so the order is a
    /// contract rather than an accident.
    ToolCall(ToolCallEvent),
    ToolResult(ToolResultEvent),
    /// A line of a running command's output, as it is produced.
    ///
    /// Unlike every other event here this one carries `seq: 0`: it is written
    /// from the command's own reader threads, where the loop's cursor is not
    /// available. Ordering it against the rest of the stream is neither
    /// possible nor needed — it belongs to the call named by `id`, and the
    /// call's result is still the authoritative text.
    CommandOutput {
        id: String,
        stream: OutputStream,
        chunk: String,
    },
    /// A hook refused something or failed. `blocked` tells the two apart: a
    /// refusal changed what happened, a failure only did not run.
    HookFeedback {
        event: String,
        message: String,
        blocked: bool,
    },
    /// The model was told it is going round in circles
    /// (`domain::chat::loop_guard`): the same call and result, or the same failure,
    /// several rounds running. Said to the reader too, since the note is in
    /// the history the model reads. `failing` tells the two apart.
    LoopReminded { tool: String, failing: bool },
    /// A review has gone on long enough and was asked to wrap up
    /// (`domain::chat::review::wrap_up`). `text` is the note the reviewer got; it
    /// also goes to the review card's output, so the reader sees it where
    /// the work is, not as a notice away from it.
    WrapUpReminded { rounds: u32, tokens: u64, text: String },
    /// An MCP server asks the user something in the middle of call `call`.
    /// The call waits until
    /// `chat_answer_mcp_question` answers `id`, or Stop.
    ///
    /// Outside the turn's sequence, like `CommandOutput`: it is sent from
    /// inside the call, where the cursor is not.
    McpQuestion {
        id: String,
        call: String,
        server: String,
        question: crate::domain::agents::mcp::McpQuestion,
    },
    /// Question `id` is closed — answered, or left when the call stopped.
    McpQuestionClosed { id: String, action: String },
    /// Token usage as of the round that just finished. Since every request
    /// resends the whole history, this is the authoritative context size, not
    /// a per-round statistic. `cause` names what changed since the chat's
    /// previous request when a marker was taken — the notice's answer to
    /// "why did the cache miss"; `None` where nothing was compared.
    ContextUsage {
        #[serde(flatten)]
        usage: ChatUsage,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cause: Option<crate::domain::llm::request_marker::MissCause>,
    },
    /// What the request about to be sent will cost, estimated the way the
    /// window's meter estimates it between turns — sent before each round so
    /// the meter fills while the turn works, not only once it ends.
    ContextEstimate(crate::domain::chat::compaction::ContextUsage),
    /// A turn the app is about to start on its own: something it left running
    /// has answered. Outside any turn's sequence, like `CommandOutput` — it
    /// is sent before the turn exists, and `turnId` is the one the turn will
    /// run under. A window that takes the turn over subscribes to that id and
    /// then asks for it; nobody has to. `subject` is what ended, which the
    /// window's transcript names in its own language, and `processes` are the
    /// ended processes themselves — a card of each is drawn under the notice.
    #[serde(rename_all = "camelCase")]
    TurnStarted {
        chat_id: String,
        subject: crate::domain::agents::wake::Subject,
        count: u32,
        processes: Vec<crate::domain::pages::background::ProcessInfo>,
        waits: Vec<crate::domain::pages::kafka::WaitEnded>,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolCallEvent {
    /// The model's own call id, which is what pairs this with its result
    /// however many other calls and rounds happen in between.
    pub id: String,
    pub name: String,
    /// Raw JSON, not pre-parsed — a listener that wants structure parses it.
    pub arguments: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolResultEvent {
    pub id: String,
    /// `Some` on success — the typed result, not a rendered string. Turning it
    /// into something a person reads belongs to whoever is showing it.
    #[serde(default)]
    pub result: Option<ToolResult>,
    /// `Some` on failure — the same text the model receives.
    #[serde(default)]
    pub error: Option<String>,
    /// What the call did to files, for a later rewind to undo. Kept by the
    /// window with the call's block; the backend remembers none of it.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub changes: Vec<crate::domain::chat::rewind::FileChange>,
}

/// Where a turn's events go.
///
/// A port, like `LlmProvider`: services reporting through it never learn what
/// is on the other side, and only the command layer turns these into IPC.
/// `Arc<dyn Fn>` rather than a generic because the sink is moved into the
/// streaming callbacks, which outlive the call that installed them.
pub type ChatEventSink = Arc<dyn Fn(ChatTurnEvent) + Send + Sync>;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::llm::llm::LlmToolCall;

    fn call(id: &str, requires_confirmation: bool) -> PendingToolCall {
        PendingToolCall {
            id: id.into(),
            name: "writeFile".into(),
            arguments: "{}".into(),
            requires_confirmation,
            reason: None,
            note: None,
        }
    }

    fn decision(id: &str, approved: bool) -> ToolCallDecision {
        ToolCallDecision {
            id: id.into(),
            approved,
            reason: None,
        }
    }

    fn pending(calls: Vec<PendingToolCall>) -> PendingApproval {
        let mut reads = ReadFiles::default();
        reads.record("a.rs", "fn main() {}", true);
        PendingApproval {
            history: vec![LlmMessage::user("do it")],
            round: 3,
            budget_used: 7,
            event_seq: 42,
            calls,
            todos: Vec::new(),
            reads,
        }
    }

    /// The checkpoint has to survive the round trip whole. A field lost on the
    /// way out is a ceiling reset, a renumbered event stream, or a round that
    /// silently drops half its calls.
    #[test]
    fn the_checkpoint_round_trips_intact() {
        let before = pending(vec![call("a", true), call("b", false)]);

        let json = serde_json::to_string(&before).expect("serializes");
        let after: PendingApproval = serde_json::from_str(&json).expect("parses back");

        assert_eq!(after.round, 3);
        assert_eq!(after.budget_used, 7);
        assert_eq!(after.event_seq, 42);
        assert_eq!(after.calls, before.calls);
        assert_eq!(after.history.len(), 1);
        // The registry has to come back too, or the write the user just
        // approved is refused for never having read the file.
        assert!(after.reads.check("a.rs", "fn main() {}", true).is_ok());
    }

    /// Every field by name, so a field that stops being part of the checkpoint
    /// — dropped, renamed, or marked skip — fails here rather than in a turn
    /// that silently resets a ceiling.
    #[test]
    fn the_checkpoint_carries_exactly_these_fields() {
        let json = serde_json::to_value(pending(vec![call("a", true)])).expect("serializes");
        let mut fields: Vec<&str> = json.as_object().expect("an object").keys().map(String::as_str).collect();
        fields.sort();
        assert_eq!(
            fields,
            ["budgetUsed", "calls", "eventSeq", "history", "reads", "round", "todos"]
        );
    }

    #[test]
    fn only_risky_calls_await_a_decision() {
        let approval = pending(vec![call("a", true), call("b", false), call("c", true)]);
        let ids: Vec<&str> = approval
            .awaiting_decision()
            .map(|c| c.id.as_str())
            .collect();
        assert_eq!(ids, ["a", "c"]);
    }

    /// A resume missing one decision must not fall back to running the call.
    #[test]
    fn a_missing_decision_is_refused() {
        let approval = pending(vec![call("a", true), call("b", true)]);

        let err = approval
            .check_decisions(&[decision("a", true)])
            .expect_err("b was never answered");

        assert_eq!(err, DecisionError::Missing("b".into()));
    }

    /// An id matching nothing means the two sides disagree about what was
    /// asked — the moment to stop rather than to guess.
    #[test]
    fn a_decision_for_an_unknown_call_is_refused() {
        let approval = pending(vec![call("a", true)]);
        assert_eq!(
            approval.check_decisions(&[decision("a", true), decision("z", true)]),
            Err(DecisionError::Unknown("z".into()))
        );
    }

    #[test]
    fn calls_needing_no_decision_need_none_supplied() {
        let approval = pending(vec![call("a", false), call("b", false)]);
        assert_eq!(approval.check_decisions(&[]), Ok(()));
    }

    /// A refusal is checked the same as an approval — what matters is that an
    /// answer arrived, not which way it went.
    #[test]
    fn a_refusal_counts_as_an_answer() {
        let approval = pending(vec![call("a", true)]);
        assert_eq!(approval.check_decisions(&[decision("a", false)]), Ok(()));
    }

    /// A model told only "denied" tries the same call again, then a near
    /// variant of it. The reason is what ends that in one round.
    #[test]
    fn a_refusal_can_carry_its_reason() {
        let json = r#"{"id": "a", "approved": false, "reason": "use the existing helper"}"#;
        let parsed: ToolCallDecision = serde_json::from_str(json).expect("parses");
        assert_eq!(parsed.reason.as_deref(), Some("use the existing helper"));

        let bare: ToolCallDecision =
            serde_json::from_str(r#"{"id": "a", "approved": false}"#).expect("parses");
        assert_eq!(bare.reason, None, "a reason is optional");
    }

    /// The discriminant and the sequence number are the whole protocol: a
    /// listener orders by `seq` and dispatches on `type`.
    #[test]
    fn an_event_carries_its_type_beside_its_sequence() {
        let event = ChatTurnEvent {
            seq: 9,
            round: 2,
            target_id: Some("block-1".into()),
            event: ChatEventPayload::Delta {
                delta: "hello".into(),
            },
        };

        let json = serde_json::to_value(&event).expect("serializes");
        assert_eq!(json["seq"], 9);
        assert_eq!(json["round"], 2);
        assert_eq!(json["targetId"], "block-1");
        assert_eq!(json["type"], "delta");
        assert_eq!(json["payload"]["delta"], "hello");
    }

    /// A payload-less event still has to say what it is.
    #[test]
    fn a_round_boundary_is_stated_not_inferred() {
        let json = serde_json::to_value(ChatTurnEvent {
            seq: 1,
            round: 1,
            target_id: None,
            event: ChatEventPayload::RoundStarted,
        })
        .expect("serializes");
        assert_eq!(json["type"], "roundStarted");
    }

    #[test]
    fn a_tool_call_and_its_result_share_an_id() {
        let started = ChatEventPayload::ToolCall(ToolCallEvent {
            id: "call_1".into(),
            name: "readFile".into(),
            arguments: r#"{"path":"a"}"#.into(),
        });
        let settled = ChatEventPayload::ToolResult(ToolResultEvent {
            id: "call_1".into(),
            result: None,
            error: Some("not found: a".into()),
            changes: Vec::new(),
        });

        let (a, b) = (
            serde_json::to_value(&started).unwrap(),
            serde_json::to_value(&settled).unwrap(),
        );
        assert_eq!(a["payload"]["id"], b["payload"]["id"]);
        assert_eq!(a["type"], "toolCall");
        assert_eq!(b["type"], "toolResult");
    }

    #[test]
    fn an_outcome_says_which_of_the_three_it_is() {
        let paused = ChatStreamOutcome::PendingApproval(pending(vec![call("a", true)]));
        let json = serde_json::to_value(&paused).expect("serializes");
        assert_eq!(json["status"], "pendingApproval");
        assert_eq!(json["value"]["round"], 3);
    }

    /// A tool call in the history must survive being written down and read
    /// back, or a resumed turn sends the model a request it never made.
    #[test]
    fn history_keeps_the_calls_a_round_requested() {
        let approval = PendingApproval {
            history: vec![LlmMessage::tool_requests(vec![LlmToolCall {
                id: "call_1".into(),
                name: "readFile".into(),
                arguments: r#"{"path":"a"}"#.into(),
            }])],
            ..pending(Vec::new())
        };

        let json = serde_json::to_string(&approval).expect("serializes");
        let after: PendingApproval = serde_json::from_str(&json).expect("parses back");

        assert_eq!(after.history[0].tool_calls.len(), 1);
        assert_eq!(after.history[0].tool_calls[0].id, "call_1");
    }
}

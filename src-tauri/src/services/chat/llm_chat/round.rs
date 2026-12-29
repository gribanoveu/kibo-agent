//! A fresh round: the notes the history is owed, the request, and what the reply asks for.

use super::*;

/// How long text may wait for more of itself before it is sent: a provider
/// hands over a delta per token, and both ends of the wire pay for each one.
const COALESCE_MS: u128 = 50;
/// ...and how much of it is worth sending at once whatever the clock says.
const COALESCE_BYTES: usize = 512;

/// The text the provider sent and the window has not been told yet.
///
/// One buffer for both kinds, not one each: text and thoughts stream one after
/// the other, and a buffer per kind would let a later thought overtake an
/// earlier answer. A kind that changes, a call that follows, the end of the
/// round and the clock all send what is held — `seq` is assigned where it is
/// sent, so the frontend sees the same continuous numbering it always has.
#[derive(Default)]
struct Pending {
    kind: Option<Piece>,
    text: String,
    since: Option<Instant>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Piece {
    Text,
    Reasoning,
}

impl Pending {
    /// Holds a piece of text; returns what to send now, once the kind changes,
    /// the buffer is full, or it has waited long enough.
    // ponytail: the wait is read when the next delta arrives, so a provider that
    // goes quiet holds its text until it speaks again — the round's end and a
    // call flush it. A timer on the sink if a streamed pause ever shows.
    fn push(&mut self, kind: Piece, delta: &str) -> Option<(Piece, String)> {
        self.push_at(kind, delta, Instant::now())
    }

    /// `push` with the clock given: the wait is a rule of its own, and a test
    /// of it cannot spend the seconds it takes.
    fn push_at(&mut self, kind: Piece, delta: &str, now: Instant) -> Option<(Piece, String)> {
        let ready = self
            .kind
            .is_some_and(|held| held != kind || self.text.len() + delta.len() >= COALESCE_BYTES || self.waited(now, COALESCE_MS));
        let out = ready.then(|| (self.kind.unwrap_or(kind), std::mem::take(&mut self.text)));
        // The wait is counted from the last send, not from the burst's start:
        // a stream that keeps arriving would otherwise go out one delta at a
        // time for the rest of the answer, which is what this is for.
        if out.is_some() || self.kind != Some(kind) {
            self.since = Some(now);
        }
        self.kind = Some(kind);
        self.text.push_str(delta);
        out
    }

    /// Everything held, for a call that follows, a retry, or the round's end.
    fn flush(&mut self) -> Option<(Piece, String)> {
        let kind = self.kind.take()?;
        self.since = None;
        Some((kind, std::mem::take(&mut self.text)))
    }

    fn waited(&self, now: Instant, ms: u128) -> bool {
        self.since.is_some_and(|since| now.saturating_duration_since(since).as_millis() >= ms)
    }
}

/// How many times one turn answers an empty reply with a nudge rather than
/// ending. One: a model that says nothing twice running is not going to be
/// talked round by a third note, and each costs a round.
// ponytail: fixed at one; a counter per round if a provider's blank replies
// turn out to come in pairs.
pub(super) const MAX_EMPTY_NUDGES: u32 = 1;

/// Said to a model whose reply had neither text nor a call. Without it the
/// turn ended there, as if finished: in `agent_bench`, four of GLM's six
/// failures were a blank reply after a round of reads — the task abandoned
/// with nothing said and nothing done.
pub(super) const EMPTY_REPLY_NOTE: &str = "[Your last reply was empty — no text and no tool call. If the task is not finished, carry on with it; if it is, say what you did.]";

/// The same, when the reply was empty because the response length limit ran
/// out first — usually on thinking.
pub(super) const EMPTY_TRUNCATED_NOTE: &str = "[Your last reply was cut off by the response length limit before it said anything. Carry on, and think more briefly this time.]";

/// A fresh round: the notes the history is owed, the request, the model's
/// reply — and what the reply asks for. Calls refused before running are
/// answered here; calls that need the user pause the round.
pub(super) fn ask_round(turn: &Turn, events: &Events, round: u32, state: &mut State, pass: &mut Pass) -> Result<Next, TurnError> {
    prepare_round(turn, events, round, state, pass);

    let (result, cause) = match ask_the_model(
        turn,
        &events,
        round,
        &mut state.history,
        Folding { todos: &state.todos, plan: state.written_plan.as_deref().or(turn.plan), tail_percent: RETRY_KEEP_TAIL_PERCENT },
        &mut pass.seen_results,
    )? {
        Some(pair) => pair,
        // Cancelled during a retry wait.
        None => return Ok(Next::Cancelled(ChatStreamResult::default())),
    };
    report_reply(events, round, pass, &result, cause);
    // One completed round of the user's own turn, for the pane's
    // rounds-per-prompt. Helpers and reviews spend rounds too, but the
    // ratio is about the turns the user started; a retry inside
    // `ask_the_model` is the same round, and a round cancelled after its
    // reply still answered.
    let helper = turn.fork || matches!(turn.place.mode(), Some(ConversationMode::Explore | ConversationMode::Review));
    if !helper {
        // What each Agent system prompt spends, by variant: the turn's own
        // rounds, as `Rounds`; a helper's are in `AgentPromptHelperTokens`.
        let prompt = (turn.place.mode() == Some(ConversationMode::Agent)).then_some(turn.session.agent_prompt);
        (turn.count_round)(prompt, result.usage.as_ref());
    }

    // Checkpoint two. Before the pause check and before any call runs,
    // so a stop that landed as the round finished pre-empts the write
    // that round asked for — not merely the model's next sentence.
    if (turn.cancelled)() {
        return Ok(Next::Cancelled(result));
    }

    if result.tool_calls.is_empty() {
        return Ok(without_calls(turn, events, round, state, pass, result));
    }
    Ok(with_calls(turn, events, round, state, pass, &result))
}

/// What the history is owed before the request goes out, in the order the
/// transcript shows it: the loop guard's note, a review's wrap-up, what the
/// user typed, processes that ended, then room made and the standing notes.
fn prepare_round(turn: &Turn, events: &Events, round: u32, state: &mut State, pass: &mut Pass) {
    let limits = turn.session.limits;
    // Before the round is announced, so the notes and the boundary
    // land in the transcript in the order the history has them. A
    // round that ran nothing hands in nothing, which ends the streaks.
    if let Some(found) = pass.guard.observe(&std::mem::take(&mut pass.settled)) {
        state.history.push(note(turn, found.note()));
        events.emit(
            round,
            Some(format!("loop:{round}")),
            ChatEventPayload::LoopReminded {
                tool: found.tool().to_string(),
                failing: matches!(found, Loop::SameError { .. }),
            },
        );
    }
    if turn.place.mode() == Some(ConversationMode::Review) {
        let used = crate::domain::chat::review::Budget { rounds: round - 1, weight: state.budget_used };
        let limit = crate::domain::chat::review::Budget { rounds: limits.rounds, weight: limits.budget };
        if let Some(said) = crate::domain::chat::review::wrap_up(used, limit, &state.history) {
            state.history.push(note(turn, said.clone()));
            events.emit(
                round,
                Some(format!("wrap-up:{round}")),
                ChatEventPayload::WrapUpReminded { rounds: round - 1, tokens: pass.spent, text: said },
            );
        }
    }
    apply_steering(&events, round, &mut state.history, (turn.take_steering)());
    // The window's ladder, cheapest first: old results at 85%, then a
    // summary at 90% if clearing was not enough, then — should the
    // provider still refuse — a harder summary in `ask_the_model`.
    clear_stale_results(turn, state, &mut pass.seen_results);
    let usage = request_usage(turn, &state.history);
    if compaction::should_compact(usage.total, usage.limit) {
        let ahead = Folding { todos: &state.todos, plan: state.written_plan.as_deref().or(turn.plan), tail_percent: KEEP_TAIL_PERCENT };
        match fold(turn, &events, round, &mut state.history, ahead, &mut pass.seen_results) {
            Ok(_) => {}
            // A pass that could not help leaves the history as it was:
            // if the request really does not fit, the provider says
            // so and the pass after a refusal takes over.
            Err(_) => {}
        }
    }
    restore_standing(&mut state.history, turn);
    restore_plan(&mut state.history, state.written_plan.as_deref().or(turn.plan));
    restore_checklist(&mut state.history, &state.todos);
    events.emit(round, Some(format!("round:{round}")), ChatEventPayload::RoundStarted);
    events.emit(round, Some(format!("estimate:{round}")), ChatEventPayload::ContextEstimate(request_usage(turn, &state.history)));
}

/// What the reply cost and what it said. Said outright rather than left to
/// the deltas that streamed it, and said before the round's exits: a round
/// that is about to be cancelled, or to pause on a confirmation, has still
/// reported what it said.
fn report_reply(events: &Events, round: u32, pass: &mut Pass, result: &ChatStreamResult, cause: Option<MissCause>) {
    if let Some(usage) = result.usage {
        pass.spent += u64::from(usage.prompt_tokens) + u64::from(usage.completion_tokens);
        events.emit(
            round,
            Some(format!("round:{round}")),
            ChatEventPayload::ContextUsage { usage, cause },
        );
    }
    events.emit(
        round,
        Some(format!("round:{round}")),
        ChatEventPayload::RoundCompleted {
            text: result.text.clone(),
            reasoning: result.reasoning.clone(),
            truncated: result.truncated,
        },
    );
}

/// A reply that asked for nothing: the model is done — unless the user said
/// something while it was answering, the reply was empty, or a Stop hook
/// sends it back.
fn without_calls(turn: &Turn, events: &Events, round: u32, state: &mut State, pass: &mut Pass, result: ChatStreamResult) -> Next {
    // Ending the turn here would silently drop what the user typed, and
    // they would have no way to tell it was never seen.
    let waiting = (turn.take_steering)();
    // An empty reply is not an ending, and is never kept: an
    // assistant message with neither text nor calls is one
    // providers refuse. What the user typed meanwhile is reason
    // enough to go on; otherwise the model is sent back once. No
    // Stop hook is asked either way — nothing is finishing.
    if result.text.trim().is_empty() && (!waiting.is_empty() || pass.empty_nudges < MAX_EMPTY_NUDGES) {
        if waiting.is_empty() {
            pass.empty_nudges += 1;
            let said = if result.truncated { EMPTY_TRUNCATED_NOTE } else { EMPTY_REPLY_NOTE };
            state.history.push(note(turn, said.to_string()));
        }
        apply_steering(&events, round, &mut state.history, waiting);
        return Next::Again;
    }
    // Only a turn that is really ending asks its Stop hooks; they
    // run every time — one may be a notification — but past the
    // cap a refusal no longer keeps the turn going.
    // A helper's answer — research, a review — is not the turn
    // ending: that is the calling turn's, and its Stop hooks run then.
    let helper = turn.fork || matches!(turn.place.mode(), Some(ConversationMode::Explore | ConversationMode::Review));
    let refused = if waiting.is_empty() && !helper {
        let fields = serde_json::json!({ "stop_hook_active": pass.stop_blocks > 0 });
        match fire_hook(turn, &events, round, HookEvent::Stop, None, fields) {
            Some(_) if pass.stop_blocks >= MAX_STOP_BLOCKS => {
                report_hook(&events, round, HookEvent::Stop, format!(
                    "Stop hooks kept the turn going {MAX_STOP_BLOCKS} times; it ends here anyway"
                ), false);
                None
            }
            refused => refused,
        }
    } else {
        None
    };
    if waiting.is_empty() && refused.is_none() {
        return Next::Done(result);
    }
    state.history.push(LlmMessage {
        role: LlmRole::Assistant,
        content: (!result.text.is_empty()).then(|| result.text.clone()),
        tool_call_id: None,
        tool_calls: vec![],
        native_content: result.native_content.clone(),
        images: Vec::new(),
    });
    if let Some(reason) = refused {
        pass.stop_blocks += 1;
        state.history.push(note(turn, format!(
            "[A Stop hook did not let the turn end yet. It said:]\n{reason}"
        )));
    }
    apply_steering(&events, round, &mut state.history, waiting);
    Next::Again
}

/// A reply that asked for calls: it goes into the history, each call is
/// checked before anything runs, and the ones left either run now or wait
/// for the user.
fn with_calls(turn: &Turn, events: &Events, round: u32, state: &mut State, pass: &mut Pass, result: &ChatStreamResult) -> Next {
    let round_truncated = result.truncated;

    // Each call is checked before anything is told to anyone: the tool's own
    // schema first, which may refuse the call or repair a spelling, then the
    // preflight — containment and the mode, before anyone is asked to
    // approve. The order matters: the preflight parses the arguments with
    // serde, so a structural repair (an array sent as JSON text) only
    // reaches its tool when the check came first (decision 7). A repair goes
    // into the call itself, so the history, the log, the dedupe and the
    // clearing of stale results all agree on what ran.
    let mut checked: Vec<LlmToolCall> = Vec::new();
    let mut runnable: Vec<LlmToolCall> = Vec::new();
    let mut targets: Vec<LlmToolCall> = Vec::new();
    let mut refusals: Vec<(LlmToolCall, crate::domain::chat::tools::ToolError)> = Vec::new();
    for call in &result.tool_calls {
        // A `callTool` is unfolded first: the gates, the schema, the card, the
        // log and the cost below see the inner call, while the history keeps
        // the wrapper the model wrote (decision 4).
        let inner = match crate::domain::chat::call_tool::unfold(call) {
            Ok(inner) => inner,
            Err(e) => {
                // A wrapper that cannot be read is still a call the model
                // spent a round on.
                targets.push(call.clone());
                checked.push(call.clone());
                refusals.push((call.clone(), e));
                continue;
            }
        };
        let target = inner.clone().unwrap_or_else(|| call.clone());
        // A wrapper the request does not carry is refused, once the inner
        // call has passed its own gates — their refusal says better what to
        // do instead. Run, it would put a name into the history the provider
        // was never shown, and counted as a search it would rewrite the tools
        // on the next round (`docs/69-tool-call-wrapper.md`, decisions 2 and
        // 4, and `offer::up_front`).
        let unoffered_wrapper = offer::is_wrapper(&call.name) && !offers_search(turn, &state.history);
        let wrong_file_interface = offer::wrong_file_interface(turn, call, &target);
        // Every call of the round costs it, refused ones included: a model
        // that keeps sending refused calls must not spin for free
        // (`round_cost`).
        targets.push(target.clone());
        match checked_call(turn, &target).and_then(|(requested, note)| {
            let ran = prepare_command(turn, &requested)?;
            preflight(turn, &state.reads, &ran)?;
            Ok((requested, ran, note))
        }) {
            Ok(_) if wrong_file_interface => {
                checked.push(call.clone());
                let reason = if crate::domain::chat::file_change::is_name(&call.name) {
                    "fileEdit is unavailable in this mode."
                } else {
                    "Use fileEdit directly for workspace changes. Set op to edit, write, move or delete."
                };
                refusals.push((call.clone(), crate::domain::chat::tools::ToolError::InvalidArguments {
                    tool: call.name.clone(), reason: reason.into(),
                }));
            }
            Ok(_) if unoffered_wrapper => {
                checked.push(call.clone());
                refusals.push((call.clone(), crate::domain::chat::tools::ToolError::WrapperNotOffered(call.name.clone())));
            }
            Ok((requested, ran, note)) => {
                if let Some(note) = note {
                    state.repairs.insert(ran.id.clone(), note);
                }
                checked.push(match &inner {
                    Some(_) => crate::domain::chat::call_tool::rewrap(call, &requested),
                    None => requested,
                });
                runnable.push(ran);
            }
            Err(e) => {
                checked.push(call.clone());
                refusals.push((target, e));
            }
        }
    }
    state.budget_used += round_cost(&targets, turn.mcp);

    // The assistant's own turn goes back into the history before its
    // results do, so the next request shows the provider its own prior
    // request. `None` content for a tool-only turn is what the wire
    // actually says. Internal preparation stays out of the provider schema. The
    // echo stays sanitized for the wire.
    state.history.push(LlmMessage {
        role: LlmRole::Assistant,
        content: (!result.text.is_empty()).then(|| result.text.clone()),
        tool_call_id: None,
        tool_calls: sanitize_tool_call_arguments(&checked),
        native_content: result.native_content.clone(),
        images: Vec::new(),
    });

    // Refused before running — a path out of the folder, a write without a
    // read, arguments that do not fit — which is exactly what an audit
    // trail is read for.
    for (call, e) in &refusals {
        refuse(turn, &events, round, state, pass, call, e, round_truncated);
    }
    if runnable.is_empty() {
        // Every call in the round was refused before running. Let the
        // model react to the errors on the next round.
        return Next::Again;
    }

    let pending: Vec<PendingToolCall> = runnable
        .iter()
        .map(|call| {
            let (requires_confirmation, reason) = needs_approval(turn, call);
            PendingToolCall {
                requires_confirmation,
                reason,
                id: call.id.clone(),
                name: call.name.clone(),
                arguments: call.arguments.clone(),
                note: state.repairs.get(&call.id).cloned(),
            }
        })
        .collect();
    if pending.iter().any(|call| call.requires_confirmation) {
        // The whole round pauses, including the calls that need no
        // decision: with nothing executed there is no partial round to
        // describe to whoever resumes it.
        return Next::Paused(pending);
    }
    Next::Run(runnable, round_truncated)
}

/// Answers a call refused before it ran — a path out of the folder, a write
/// without a read, arguments that do not fit the tool's schema — as a tool
/// error: the event, the log, the settled set and the history all see it,
/// because an audit trail is read for exactly this.
#[allow(clippy::too_many_arguments)]
fn refuse(
    turn: &Turn,
    events: &Events,
    round: u32,
    state: &mut State,
    pass: &mut Pass,
    call: &LlmToolCall,
    e: &crate::domain::chat::tools::ToolError,
    round_truncated: bool,
) {
    report_call(events, round, call);
    let args = parse_tool_call(call).map_or(serde_json::Value::Null, |p| tool_call_log::redact_args(&p));
    log_call(turn, round, call, args, CallStatus::Error, Some(tool_call_log::redact_error(e)), None, Instant::now());
    let mut message = format!("{TOOL_ERROR_PREFIX}{e}");
    // A name no tool has is what a `callTool` with a wrong name looks like;
    // the way to it is the search (`docs/69-tool-call-wrapper.md`, decision 5).
    if matches!(e, crate::domain::chat::tools::ToolError::UnknownTool(_)) && offers_search(turn, &state.history) {
        message.push_str(" — find it with `toolSearch` first, and call it through `callTool`.");
    }
    pass.settled.push(Settled {
        tool: call.name.clone(),
        arguments: call.arguments.clone(),
        content: message.clone(),
        error: Some(loop_guard::error_kind(e)),
    });
    report_result(events, round, &call.id, None, Some(&message), Vec::new());
    state.history.push(tool_message(&call.id, truncated_round_note(round_truncated, true, message)));
}

/// Whether this turn offers `toolSearch` — the advice an unknown name
/// deserves only where there is a search to make.
fn offers_search(turn: &Turn, history: &[LlmMessage]) -> bool {
    match turn.place {
        Place::Folder { mode, web, .. } => {
            offer::offered_here(mode, web.is_some(), &turn.features, ToolName::ToolSearch)
                // The same question the request answers: a big server has
                // `toolSearch` offered even beside a declared set
                // (`docs/72-tool-count-cap.md`).
                && (!crate::services::chat::llm_chat::up_front(mode, turn.mcp, web.is_some(), &turn.features, history, turn.session.context_limit)
                    || turn.mcp.has_search_only())
        }
        Place::Chat { .. } => false,
    }
}

/// The schema a call is checked against: the server's for an MCP tool, the
/// built-in's definition otherwise. `None` — a name no schema covers — lets
/// the call go as sent, as it did before the check existed.
fn schema_of(turn: &Turn, name: &str) -> Option<serde_json::Value> {
    if name.starts_with(crate::domain::chat::tools::MCP_PREFIX) {
        return turn.mcp.get(name).map(|entry| entry.tool.input_schema.clone());
    }
    let tool = ToolName::from_wire_name(name)?;
    crate::services::agents::ai_tools::tools::definition_of(tool).map(|definition| definition.parameters)
}

/// The call as it will run, and the note the model is owed when the check
/// repaired its arguments. Arguments that are not JSON are left to the
/// preflight, whose wording a severed call already has.
fn checked_call(turn: &Turn, call: &LlmToolCall) -> Result<(LlmToolCall, Option<String>), crate::domain::chat::tools::ToolError> {
    let Some(schema) = schema_of(turn, &call.name) else { return Ok((call.clone(), None)) };
    let Ok(arguments) = serde_json::from_str::<serde_json::Value>(&call.arguments) else {
        return Ok((call.clone(), None));
    };
    match crate::domain::chat::tool_schema::check(&schema, arguments) {
        Ok(checked) if checked.repairs.is_empty() => Ok((call.clone(), None)),
        Ok(checked) => {
            let mut repaired = call.clone();
            repaired.arguments = checked.value.to_string();
            // The model sent one spelling and the schema took another; it
            // reads why at the head of the result.
            let note = format!("[The arguments were repaired against the tool's schema: {}]\n", checked.repairs.join("; "));
            Ok((repaired, Some(note)))
        }
        Err(invalid) => Err(crate::domain::chat::tools::ToolError::InvalidArguments {
            tool: call.name.clone(),
            reason: format!("{invalid}\n\nIts schema:\n{schema}"),
        }),
    }
}

/// Prepare once after schema repair, before even Review's preflight gate.
/// The pending call carries both spellings through approval and resume.
fn prepare_command(turn: &Turn, requested: &LlmToolCall) -> Result<LlmToolCall, crate::domain::chat::tools::ToolError> {
    use crate::domain::chat::{
        command_filter,
        tools::{ToolCall, ToolError},
    };
    if requested.name != ToolName::RunCommand.wire_name() {
        return Ok(requested.clone());
    }
    let ToolCall::RunCommand(request) = parse_tool_call(requested)? else {
        return Ok(requested.clone());
    };
    if request.original_command.is_some() {
        return Err(ToolError::InvalidArguments {
            tool: requested.name.clone(),
            reason: "originalCommand is reserved".into(),
        });
    }
    let enabled = turn
        .features
        .is_on(crate::domain::ui::features::Feature::CommandCompression);
    let prepared = command_filter::prepare(&request, enabled).or_else(|| {
        use crate::services::agents::ai_tools::output_filter;
        if turn.shell.program == "/bin/sh" && output_filter::pipelines_enabled() {
            command_filter::pipeline::prepare(&request, enabled)
        } else {
            None
        }
    });
    let Some(command) = prepared else {
        return Ok(requested.clone());
    };
    // Never rewrite leniently parsed arguments with trailing noise.
    let Ok(mut args) = serde_json::from_str::<serde_json::Value>(&requested.arguments) else {
        return Ok(requested.clone());
    };
    args["originalCommand"] = request.command.into();
    args["command"] = command.into();
    Ok(LlmToolCall {
        arguments: args.to_string(),
        ..requested.clone()
    })
}

/// Replaces old tool results with stubs once the history has grown — the
/// rules, and why they suit a prompt cache, are `domain::chat::result_clearing`'s —
/// and makes the turn forget them as well. A repeat of a cleared call must
/// come back in full rather than as "already above", and a file whose text
/// the model no longer has must be read again before it is replaced whole.
pub(super) fn clear_stale_results(turn: &Turn, state: &mut State, seen_results: &mut HashMap<String, u64>) {
    let scope = turn.place.scope();
    let usage = request_usage(turn, &state.history);
    let kept = |name: &str| turn.mcp.keeps_results(name);
    let plan = result_clearing::plan(&state.history, usage.total, usage.limit, &kept);
    if plan.is_empty() {
        return;
    }
    for cleared in plan {
        state.history[cleared.index].content = Some(cleared.stub);
        seen_results.remove(&format!("{}|{}", cleared.tool, cleared.arguments));
        if ToolName::from_wire_name(&cleared.tool) != Some(ToolName::ReadFile) {
            continue;
        }
        // A path that no longer resolves has nothing left to forget.
        let Some(scope) = scope else { continue };
        let args = serde_json::from_str(&cleared.arguments).unwrap_or_default();
        for path in crate::domain::chat::tools::read_paths(&args) {
            if let Ok(relative) = resolve_existing(scope, &path).and_then(|resolved| relative_to_root(scope, &resolved)) {
                state.reads.forget_whole(&relative);
            }
        }
    }
    // Results were replaced in place: the journal's tail alone would replay
    // the old ones, so it takes the whole history.
    if let Some(journal) = turn.journal {
        journal.snapshot(&state.history);
    }
}

/// Adds queued notes to the conversation and says so, one event per note, so
/// the front end can retire each by id rather than by matching its text.
pub(super) fn apply_steering(
    events: &Events,
    round: u32,
    history: &mut Vec<LlmMessage>,
    notes: Vec<SteeringNote>,
) {
    for note in notes {
        // Neither words nor pictures: `prefixed()` would hand the model the
        // prefix and nothing after its colon, so there is nothing to send.
        if note.text.trim().is_empty() && note.images.is_empty() {
            continue;
        }
        let prefixed = note.prefixed();
        let SteeringNote { id, text, shown, images, .. } = note;
        // The pictures ride with the words: a note made of a screenshot alone
        // is what the model is meant to look at this round.
        history.push(LlmMessage::user_with_images(prefixed, images.clone()));
        events.emit(
            round,
            Some(format!("steer:{id}")),
            ChatEventPayload::SteeringApplied { id, text: shown.unwrap_or(text), images },
        );
    }
}

/// One round against the provider, retried while [`retry_delay`] allows it.
///
/// `Ok(None)` means the turn was cancelled during a wait — the caller turns
/// that into the same cancelled outcome as every other stopping point.
/// One round's request, made once more against a shorter history if the
/// provider says the conversation no longer fits.
///
/// The compaction is reactive on purpose: it happens because a request was
/// actually refused, not because an estimate guessed it would be. Once, and
/// only once — a second refusal after the history has already been summarized
/// is not about the history's length, and summarizing again would spend
/// another request to lose more of the conversation for nothing.
///
/// A pass that cannot help leaves `history` alone and the original refusal is
/// what the turn reports: "this conversation does not fit" is the useful
/// thing to read, and "the summarizer also failed" is not.
pub(super) fn ask_the_model(
    turn: &Turn,
    events: &Events,
    round: u32,
    history: &mut Vec<LlmMessage>,
    folding: Folding,
    seen_results: &mut HashMap<String, u64>,
) -> Result<Option<(ChatStreamResult, Option<MissCause>)>, TurnError> {
    let mut compacted = false;
    loop {
        let request = ChatRequest {
            messages: request_messages(turn, history),
            tools: offered(turn, history),
            model: turn.session.model.clone(),
        };
        #[cfg(test)]
        crate::services::bench::agent_bench::measurements::record(round, &request);
        // The marker, taken before the request goes out: what it carries,
        // and what changed since the chat's previous request. The system
        // part is what `request_messages` puts ahead of the conversation.
        let marker = turn.markers.map(|markers| {
            let split = request.messages.len() - history.len();
            let fingerprint = request_marker::fingerprint(&request.messages[..split], &request.tools, history);
            let cause = markers.previous().map(|previous| request_marker::compare(&previous, &fingerprint));
            (markers, fingerprint, cause)
        });
        let outcome = stream_one_round(turn, events, round, request);
        // The row is written when the attempt ends, with what it cost — a
        // failed request is a request too, and its refusal is worth a line.
        let cause = match marker {
            Some((markers, fingerprint, cause)) => {
                markers.record(RequestRecord {
                    round,
                    provider_id: turn.session.provider_id.clone(),
                    model: turn.session.model.clone(),
                    usage: outcome.as_ref().ok().and_then(|opt| opt.as_ref()).and_then(|r| r.usage),
                    fingerprint,
                    cause,
                });
                cause
            }
            None => None,
        };
        let error = match outcome {
            Ok(result) => return Ok(result.map(|r| (r, cause))),
            Err(TurnError::Provider(error)) if !compacted && too_long(&error) => error,
            Err(other) => return Err(other),
        };
        compacted = true;

        // Harder than a proactive pass would: the window is not nearly full,
        // it is already over.
        match fold(turn, events, round, history, folding, seen_results) {
            Ok(true) => {}
            // Nothing could be folded, or the summarizer itself failed: report
            // what the model actually refused.
            Ok(false) | Err(_) => return Err(TurnError::Provider(error)),
        }
    }
}

/// What a fold needs of the turn besides its history: what to put back
/// after it, and how much to keep word for word.
#[derive(Clone, Copy)]
pub(super) struct Folding<'a> {
    todos: &'a [Task],
    plan: Option<&'a str>,
    tail_percent: u64,
}

/// One pass over the turn's history, keeping `tail_percent` of the window
/// word for word, said on the turn's channel as the window's own pass is.
/// `false` when there was nothing worth folding or the summary came back
/// empty; the history is then as it was.
pub(super) fn fold(
    turn: &Turn,
    events: &Events,
    round: u32,
    history: &mut Vec<LlmMessage>,
    folding: Folding,
    seen_results: &mut HashMap<String, u64>,
) -> Result<bool, LlmError> {
    let started = || events.emit(round, Some(format!("round:{round}")), ChatEventPayload::HistoryCompacting);
    let tail = compaction::share_of_window(turn.session.context_limit, folding.tail_percent);
    let Some(shorter) = context_compaction::compact(turn.session, history, tail, &started)? else {
        return Ok(false);
    };
    *history = shorter.history;
    // What was read before the cut is gone from the history: a repeat of it
    // must come back in full, not as "already above".
    seen_results.clear();
    // The summary may have folded the last list, and the last plan, away.
    restore_standing(history, turn);
    restore_plan(history, folding.plan);
    restore_checklist(history, folding.todos);
    // The history was rewritten, not grown: the journal takes it whole.
    if let Some(journal) = turn.journal {
        journal.snapshot(history);
    }
    events.emit(round, Some(format!("round:{round}")), ChatEventPayload::HistoryCompacted { folded: shorter.folded });
    Ok(true)
}

/// What a request of `turn` with `history` weighs, by the estimate the
/// compaction pass uses — for a caller that shows a cost before the provider
/// reports one.
pub fn estimate_request(turn: &Turn, history: &[LlmMessage]) -> usize {
    compaction::estimate_tokens(&request_messages(turn, history))
        + compaction::estimate_tool_schema_tokens(&offered(turn, history))
}

/// The request's messages: what the model is told, then the conversation.
/// Nothing after it — the checklist lives in the history
/// ([`restore_checklist`]), so each request extends the last.
///
/// The system part is rebuilt every round rather than pushed into `history`
/// once: a folder or a date frozen into the stored conversation would be
/// resent, wrong, for as long as the chat exists. It is the same every round
/// of a turn, so a prompt cache keeps it.
pub(super) fn request_messages(turn: &Turn, history: &[LlmMessage]) -> Vec<LlmMessage> {
    let (scope, mode) = match turn.place {
        Place::Folder { scope, mode, .. } => (scope, mode),
        Place::Chat { role, kube, runbooks, web, .. } => {
            let mut messages = prompt::chat_system_messages(role, kube, runbooks, turn.session.reply_language, web.is_some(), &turn.features, &today());
            messages.extend_from_slice(history);
            return messages;
        }
    };
    let today = today();
    let notes = offer::notes(turn, history);
    let ctx = prompt::TurnContext { mcp_servers: &notes, ..turn_context(turn, scope, mode, &today) };
    let mut messages = prompt::system_messages(&ctx);
    messages.extend_from_slice(history);
    messages
}

/// What a request in the open folder is told before the conversation: the
/// place, the files and the catalog as the chat's snapshot has them, not as
/// the folder is now. A chat moved to a worktree keeps the prefix its provider
/// has cached, and the new place reaches the model as a note in the history
/// ([`super::notes`]); tools resolve against `scope` regardless.
///
/// Without a snapshot — a helper of its own, a bench — the folder as it is.
pub(super) fn turn_context<'a>(turn: &'a Turn, scope: &'a ToolScope, mode: ConversationMode, today: &'a str) -> prompt::TurnContext<'a> {
    let frozen = turn.frozen;
    // A snapshot with no place in it — a row damaged from outside — is no
    // place at all: the prompt names the folder the turn works in, and claims
    // no worktree of a folder it cannot name. The note's guard is the same.
    let folder = frozen.map(|frozen| &frozen.folder).filter(|folder| !folder.workspace.is_empty());
    prompt::TurnContext {
        mode,
        workspace: folder.map_or_else(|| scope.root(), |folder| std::path::Path::new(&folder.workspace)),
        scratch: match folder {
            Some(folder) => folder.scratch,
            None => crate::infra::stores::agent_chat_dir::is_session_dir(scope.root()),
        },
        shell: turn.shell_described,
        today,
        skills: frozen.map_or(turn.skills, |frozen| &frozen.skills),
        rules: frozen.map_or(turn.rules, |frozen| &frozen.rules[..]),
        worktree_of: match folder {
            Some(folder) => folder.worktree_of.as_deref().map(std::path::Path::new),
            None => turn.worktree_of,
        },
        worktree_base: match folder {
            Some(folder) => folder.worktree_base.as_deref(),
            None => turn.place.worktree_base(),
        },
        parallel: frozen.and_then(|frozen| frozen.parallel.as_deref()),
        agent_prompt: turn.session.agent_prompt,
        language: turn.session.reply_language,
        // Both callers fill this with the round's own notes (`offer::notes`):
        // the servers the chat's prompt names, said in this round's mode.
        mcp_servers: &[],
    }
}

/// The next request's cost by part, as `context_compaction::usage` reports it
/// to the meter between turns — the same arithmetic, over the turn's own
/// history.
pub(super) fn request_usage(turn: &Turn, history: &[LlmMessage]) -> crate::domain::chat::compaction::ContextUsage {
    let (frame, current) = match turn.place {
        Place::Folder { scope, mode, web, .. } => {
            let today = today();
            let notes = offer::notes(turn, history);
            let ctx = prompt::TurnContext { mcp_servers: &notes, ..turn_context(turn, scope, mode, &today) };
            let frame = context_compaction::request_parts(&ctx, turn.mcp, web.is_some(), &turn.features, history, turn.session.context_limit, !turn.skills.is_empty()).0;
            // The same fingerprint the round's marker takes, so the anchor
            // compares against exactly what is about to be sent.
            let messages = request_messages(turn, history);
            let split = messages.len() - history.len();
            let current = request_marker::fingerprint(&messages[..split], &offered(turn, history), history);
            (frame, current)
        }
        Place::Chat { role, kube, runbooks, web, .. } => {
            (context_compaction::chat_request_frame(role, kube, runbooks, turn.session.reply_language, web.is_some(), &turn.features), request_marker::RequestFingerprint::empty())
        }
    };
    let anchor = turn.markers.and_then(|markers| markers.last_anchor());
    context_compaction::anchored_usage(turn.session, frame, history, anchor.as_ref(), &current)
}

pub(super) fn too_long(error: &LlmError) -> bool {
    compaction::is_context_length_error(&error.to_string())
}

pub(super) fn stream_one_round(
    turn: &Turn,
    events: &Events,
    round: u32,
    request: ChatRequest,
) -> Result<Option<ChatStreamResult>, TurnError> {
    let mut attempt = 0;
    loop {
        llm_debug_log::log_request(turn.session.debug_logging, &turn.session.provider_id, round, &request);

        // Set by anything the stream reports: once a byte of this attempt has
        // reached us, the round is no longer repeatable.
        let produced_output = Cell::new(false);
        // How much of each call has been reported, and whether its name had.
        // Providers hand over a call's arguments whole on every chunk — and
        // OpenAI's every call of the round with it — so sending them on as
        // they come costs the square of a written file on the way to the
        // window. Only what is new goes, and a call nothing was added to is
        // not repeated.
        let reported: RefCell<HashMap<String, (usize, bool)>> = RefCell::default();
        // Text waits here for the rest of its burst; `send` is how what it let
        // go of reaches the window, and only ever from the thread that reads
        // the stream.
        let pending = RefCell::new(Pending::default());
        let send = |piece: (Piece, String)| match piece {
            (Piece::Text, text) => events.emit(round, Some(format!("round:{round}:text")), ChatEventPayload::Delta { delta: text }),
            (Piece::Reasoning, text) => events.emit(round, Some(format!("round:{round}:reasoning")), ChatEventPayload::Reasoning { delta: text }),
        };
        let on_event = |event: StreamEvent| {
            produced_output.set(true);
            match event {
                StreamEvent::Text(delta) => {
                    if let Some(piece) = pending.borrow_mut().push(Piece::Text, &delta) {
                        send(piece);
                    }
                }
                StreamEvent::Reasoning(delta) => {
                    if let Some(piece) = pending.borrow_mut().push(Piece::Reasoning, &delta) {
                        send(piece);
                    }
                }
                StreamEvent::ToolCall { id, name, arguments } => {
                    // What was said before a call is said before it.
                    if let Some(piece) = pending.borrow_mut().flush() {
                        send(piece);
                    }
                    let mut reported = reported.borrow_mut();
                    let before = reported.get(id).copied();
                    let (sent, named) = before.unwrap_or((0, false));
                    // The arguments only ever grow; `get` rather than slicing keeps a
                    // provider that broke that from panicking the turn.
                    let new = arguments.get(sent..).unwrap_or("");
                    if before.is_some() && new.is_empty() && (named || name.is_empty()) {
                        return;
                    }
                    reported.insert(id.to_string(), (arguments.len().max(sent), named || !name.is_empty()));
                    events.emit(
                        round,
                        Some(format!("round:{round}:tool:{id}")),
                        ChatEventPayload::ToolCallDelta(ToolCallEvent {
                            id: id.to_string(),
                            name: name.to_string(),
                            arguments: new.to_string(),
                        }),
                    );
                }
            }
        };

        let result = turn.session.provider.chat_stream(request.clone(), &on_event, turn.cancelled);
        // The end of the round sends the last of the text, as a retry and an
        // error do: a delta held back is an answer with its last words missing.
        if let Some(piece) = pending.borrow_mut().flush() {
            send(piece);
        }
        llm_debug_log::log_response(turn.session.debug_logging, &turn.session.provider_id, round, &result);

        let error = match result {
            Ok(result) => return Ok(Some(result)),
            Err(error) => error,
        };
        let Some(delay) = retry_delay(&error, attempt, produced_output.get()) else {
            return Err(TurnError::Provider(error));
        };
        attempt += 1;
        events.emit(
            round,
            Some(format!("round:{round}")),
            ChatEventPayload::Retrying {
                attempt,
                max_attempts: MAX_ATTEMPTS,
                delay_seconds: delay.as_secs(),
            },
        );
        if !wait(turn, delay) {
            return Ok(None);
        }
    }
}

/// Sleeps in one-second slices, checking for a stop between them. `false` if
/// the turn was cancelled before the wait was over — a minute-long wait that
/// ignored the stop button would look exactly like a hang.
pub(super) fn wait(turn: &Turn, delay: Duration) -> bool {
    let slice = Duration::from_secs(1);
    let mut left = delay;
    while !left.is_zero() {
        if (turn.cancelled)() {
            return false;
        }
        let step = left.min(slice);
        (turn.sleep)(step);
        left -= step;
    }
    !(turn.cancelled)()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A provider hands over a delta per token; the window is told once.
    #[test]
    fn a_burst_of_deltas_goes_out_as_one() {
        let mut pending = Pending::default();
        assert_eq!(pending.push(Piece::Text, "one "), None);
        assert_eq!(pending.push(Piece::Text, "two"), None);
        assert_eq!(pending.flush(), Some((Piece::Text, "one two".to_string())));
        // Nothing left to say twice.
        assert_eq!(pending.flush(), None);
    }

    /// A thought that follows an answer waits for it: the buffer holds the
    /// order, and `seq` is assigned in the order pieces are sent.
    #[test]
    fn a_kind_that_changes_sends_what_was_held_first() {
        let mut pending = Pending::default();
        assert_eq!(pending.push(Piece::Text, "answer"), None);
        assert_eq!(pending.push(Piece::Reasoning, "thought"), Some((Piece::Text, "answer".to_string())));
        assert_eq!(pending.push(Piece::Reasoning, " more"), None);
        assert_eq!(pending.flush(), Some((Piece::Reasoning, "thought more".to_string())));
    }

    /// The clock starts again with the last send: a stream that keeps arriving
    /// must not fall back to one event per delta after the first half-second.
    #[test]
    fn the_clock_starts_again_after_a_send() {
        let mut pending = Pending::default();
        let start = Instant::now();
        assert_eq!(pending.push_at(Piece::Text, "held ", start), None);
        // Sixty milliseconds on, the wait is over: what was held goes out, and
        // the clock goes with it.
        let sent_at = start + Duration::from_millis(60);
        assert_eq!(pending.push_at(Piece::Text, "sent", sent_at), Some((Piece::Text, "held ".to_string())));
        // Twenty milliseconds after that send a delta arrives: it waits — the
        // wait is counted from the send, not from the burst's start, where
        // eighty milliseconds have now passed.
        assert_eq!(pending.push_at(Piece::Text, "a", sent_at + Duration::from_millis(20)), None);
        // Fifty more and it goes, with what it gathered.
        // What was held goes out; the delta that ended the wait stays for the
        // next send, as the buffer always does.
        assert_eq!(
            pending.push_at(Piece::Text, "b", sent_at + Duration::from_millis(70)),
            Some((Piece::Text, "senta".to_string()))
        );
    }

    /// A long burst goes out without waiting for the clock.
    #[test]
    fn a_full_buffer_goes_out_at_once() {
        let mut pending = Pending::default();
        let half = "x".repeat(COALESCE_BYTES / 2);
        assert_eq!(pending.push(Piece::Text, &half), None);
        // What was held goes out; the delta that filled it stays for the next.
        let sent = pending.push(Piece::Text, &half);
        assert_eq!(sent, Some((Piece::Text, half.clone())));
        assert_eq!(pending.flush(), Some((Piece::Text, half)));
    }
}

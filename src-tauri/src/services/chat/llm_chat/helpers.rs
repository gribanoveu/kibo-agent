//! Helper agents a call starts: explore, a fork, a review.

use super::*;

use std::path::PathBuf;

/// `remember`'s check: `text` alone under `prompt`, to
/// the turn's model with no tools and no history, as a chat's name is asked
/// for (`services::chat::chat_title`). The verdict is SAVE or REFUSE either way.
pub(super) fn check_with(session: &LlmSession, prompt: &str, text: &str) -> Result<(), String> {
    use crate::domain::agents::project_rules::memory_verdict;
    let request = ChatRequest {
        messages: vec![LlmMessage::system(prompt), LlmMessage::user(text)],
        tools: Vec::new(),
        model: session.model.clone(),
    };
    llm_debug_log::log_request(session.debug_logging, &session.provider_id, 0, &request);
    let response = session.provider.chat(request);
    llm_debug_log::log_response(session.debug_logging, &session.provider_id, 0, &response);
    let reply = response.map_err(|e| format!("the check could not run ({e})"))?;
    memory_verdict(&reply.content.unwrap_or_default())
}

/// What a helper takes from the calling turn, owned: a helper that outlives
/// the call cannot borrow a turn that is gone.
pub(super) struct HelperKit {
    session: LlmSession,
    scope: ToolScope,
    /// The calling turn's mode, for a fork.
    caller_mode: Option<ConversationMode>,
    web: Option<Web>,
    mcp: McpTools,
    features: Features,
    frozen: Option<Frozen>,
    agents: Option<Arc<crate::domain::agents::agents::Agents>>,
    shell: Shell,
    shell_described: String,
    search: Option<CodeSearchFn>,
    skills: Vec<Skill>,
    rules: Vec<RuleFile>,
    hooks: Hooks,
    log_call: Arc<dyn Fn(ToolCallLogEntry) + Send + Sync>,
    worktree_of: Option<PathBuf>,
    terminals: Option<Arc<dyn crate::domain::pages::terminal::UserTerminals>>,
    mongo: Option<Arc<dyn crate::domain::pages::mongo::MongoServers>>,
    kafka: Option<Arc<dyn crate::domain::pages::kafka::KafkaServers>>,
    pull_requests: Option<Arc<dyn crate::domain::workspace::code_host::AgentPullRequests>>,
}

impl HelperKit {
    /// The calling turn's, as a helper needs it. `tool` names the refusal
    /// where the turn has no folder.
    pub(super) fn of(turn: &Turn, tool: &str) -> Result<Self, crate::domain::chat::tools::ToolError> {
        let Some(scope) = turn.place.scope() else {
            return Err(crate::domain::chat::tools::ToolError::NoFolder(tool.to_string()));
        };
        Ok(Self {
            session: turn.session.clone(),
            scope: scope.clone(),
            caller_mode: turn.place.mode(),
            web: match turn.place {
                Place::Folder { web, .. } | Place::Chat { web, .. } => web.cloned(),
            },
            mcp: turn.mcp.clone(),
            features: turn.features.clone(),
            frozen: turn.frozen.cloned(),
            agents: turn.agents.clone(),
            shell: turn.shell.clone(),
            shell_described: turn.shell_described.to_string(),
            search: turn.search.clone(),
            skills: turn.skills.to_vec(),
            rules: turn.rules.to_vec(),
            hooks: turn.hooks.clone(),
            log_call: Arc::clone(&turn.log_call),
            worktree_of: turn.worktree_of.map(std::path::Path::to_path_buf),
            terminals: turn.terminals.clone(),
            mongo: turn.mongo.clone(),
            kafka: turn.kafka.clone(),
            pull_requests: turn.pull_requests.clone(),
        })
    }
}

/// What a helper inside a running turn keeps borrowing from it: asked live,
/// so they stay the caller's.
#[derive(Clone, Copy)]
pub(super) struct Live<'a> {
    cancelled: &'a (dyn Fn() -> bool + Sync),
    parallel: &'a (dyn Fn() -> Vec<String> + Sync),
    sleep: &'a (dyn Fn(Duration) + Sync),
}

impl<'a> Live<'a> {
    /// The calling turn's, for a helper in its folder — what `HelperKit::of`
    /// has accepted.
    pub(super) fn of(turn: &'a Turn) -> Option<Self> {
        match turn.place {
            Place::Folder { parallel, .. } => Some(Self { cancelled: turn.cancelled, parallel, sleep: turn.sleep }),
            Place::Chat { .. } => None,
        }
    }
}

/// Opens the run's record — a throwaway one where the app keeps none, so a
/// run is counted the same way either way — and names the call that started
/// it: the calling card finds its own run by that while it is still running.
fn begin(kit: &HelperKit, brief: &str, call: &str) -> (Arc<crate::domain::agents::agents::Agents>, u32) {
    let agents = kit.agents.clone().unwrap_or_default();
    let id = agents.start(brief);
    agents.link_call(id, call);
    (agents, id)
}

/// A helper: `brief` as a turn of its own in `mode`, from an empty history —
/// `explore`'s research, `/review`'s review.
///
/// It shares what [`HelperKit`] took from the calling turn — the model, the
/// folder, the hooks, the log — and nothing of its conversation: no history,
/// no plan, no checklist. Of its events only the calls go out, as lines of
/// the calling card's output (`progress`, where there is a card); its usage
/// and the shape of its stream go to its record, for the live meter: its text
/// is the result, and its tokens are not this chat's context.
///
/// Recorded in the Agents tab from start to end, and stopped from there too;
/// the caller says how it ended ([`settle`]). `live` is the calling turn, for
/// a helper inside one: it stops with the chat's Stop and waits as the turn
/// waits. Without it — a helper left running — only the tab's Stop ends it.
///
/// `fork`: the conversation so far comes before `brief`, and the helper is
/// the calling turn's place, MCP tools and features — what its prompt and
/// tool list are made of — so its requests start as the calling turn's last
/// one did.
#[allow(clippy::too_many_arguments)]
pub(super) fn run_helper(
    kit: &HelperKit,
    live: Option<Live<'_>>,
    progress: Option<&CommandSink>,
    brief: &str,
    fork: Option<&[LlmMessage]>,
    mode: ConversationMode,
    review: Option<Arc<crate::domain::chat::review::ReviewDesk>>,
    approval: &ApprovalPolicy,
    call: &str,
) -> Result<(Arc<crate::domain::agents::agents::Agents>, u32, Result<ChatStreamOutcome, TurnError>), crate::domain::chat::tools::ToolError> {
    let (agents, id) = begin(kit, brief, call);
    let outcome = drive(kit, live, progress, brief, fork, mode, review, approval, &agents, id);
    Ok((agents, id, outcome))
}

/// The helper's turn itself, its record `id` already open.
#[allow(clippy::too_many_arguments)]
fn drive(
    kit: &HelperKit,
    live: Option<Live<'_>>,
    progress: Option<&CommandSink>,
    brief: &str,
    fork: Option<&[LlmMessage]>,
    mode: ConversationMode,
    review: Option<Arc<crate::domain::chat::review::ReviewDesk>>,
    approval: &ApprovalPolicy,
    agents: &Arc<crate::domain::agents::agents::Agents>,
    id: u32,
) -> Result<ChatStreamOutcome, TurnError> {
    // The prompt variant the turn's Agent runs with — a helper inside such a
    // turn is that turn's cost too; `None` when the calling turn is not the Agent's.
    let prompt = (kit.caller_mode == Some(ConversationMode::Agent)).then(|| kit.session.agent_prompt);
    let events: ChatEventSink = {
        let agents = Arc::clone(agents);
        let progress = progress.cloned();
        Arc::new(move |event: ChatTurnEvent| {
            let now = || std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64);
            match event.event {
                ChatEventPayload::ToolCall(call) => {
                    let step = explore_step(&call.name, &call.arguments);
                    if let Some(progress) = &progress {
                        progress(CommandEvent {
                            stream: crate::domain::chat::command_exec::OutputStream::Stdout,
                            chunk: format!("{step}\n"),
                        });
                    }
                    agents.step(id, step);
                }
                // The budget note is the card's own line, not a notice in the
                // chat: it belongs where the review's steps are.
                ChatEventPayload::WrapUpReminded { text, .. } => {
                    if let Some(progress) = &progress {
                        progress(CommandEvent {
                            stream: crate::domain::chat::command_exec::OutputStream::Stdout,
                            chunk: format!("{text}\n"),
                        });
                    }
                }
                ChatEventPayload::ContextUsage { usage, .. } => {
                    agents.spent(id, &usage, now());
                    // The subagents' share of the chat's session total, counted
                    // where the round reports it — the same spend `Counted` keeps
                    // under the chat, so the two agree by construction.
                    // ponytail: a compaction inside the helper asks outside this
                    // event and is not counted here; a counter on the helper's
                    // own provider wrapper if that ever shows.
                    let spent = u64::from(usage.prompt_tokens) + u64::from(usage.completion_tokens);
                    let mut counts: Vec<crate::domain::ui::metrics::Count> = Vec::new();
                    if let Some(chat) = agents.chat() {
                        counts.push((crate::domain::ui::metrics::Metric::SubagentTokens, chat, spent));
                    }
                    // A helper's rounds are billed under the Agent prompt variant
                    // of the turn that started it.
                    if let Some(prompt) = prompt {
                        counts.push((crate::domain::ui::metrics::Metric::AgentPromptHelperTokens, prompt.as_str(), spent));
                    }
                    if !counts.is_empty() {
                        crate::infra::stores::daily_metrics::record(&counts);
                    }
                }
                // The live meter's quantities: characters as they stream, the
                // round's start and end. The text itself stays the result's.
                ChatEventPayload::RoundStarted => agents.round_started(id),
                ChatEventPayload::Delta { delta } | ChatEventPayload::Reasoning { delta } => {
                    agents.streamed(id, delta.chars().count() as u64, now());
                }
                ChatEventPayload::ToolCallDelta(call) => agents.streamed(id, call.arguments.chars().count() as u64, now()),
                _ => {}
            }
        })
    };
    // A helper inside a turn stops with it; one left running stops only from the tab.
    let stopped = || live.is_some_and(|live| (live.cancelled)()) || agents.stop_asked(id);
    let no_steering = Vec::new;
    let no_keep = || {};
    let no_parallel = Vec::new;
    let own_sleep = |d: Duration| std::thread::sleep(d);
    let parallel: &(dyn Fn() -> Vec<String> + Sync) = match live {
        Some(live) => live.parallel,
        None => &no_parallel,
    };
    let sleep: &(dyn Fn(Duration) + Sync) = match live {
        Some(live) => live.sleep,
        None => &own_sleep,
    };
    let own_mcp = McpTools::default();
    let (mode, web, mcp, features, messages) = match fork {
        // A fork does not search the web either: offered for the cache, refused when called.
        Some(history) => {
            let mut messages = history.to_vec();
            messages.push(LlmMessage::user(prompt::explore_fork_brief(brief)));
            (kit.caller_mode.unwrap_or(mode), kit.web.as_ref(), &kit.mcp, kit.features.clone().with_mail_access(false), messages)
        }
        // A helper reads; no feature of the user's is for it. Several run side
        // by side, and each searching the web would multiply the queries — and
        // Tavily's credits.
        None => (mode, None, &own_mcp, Features::default(), vec![LlmMessage::user(brief)]),
    };
    let helper = Turn {
        events: &events,
        session: &kit.session,
        place: Place::Folder { scope: &kit.scope, mode, web, parallel, worktree_base: None },
        approval,
        approval_now: None,
        cancelled: &stopped,
        sleep,
        shell: &kit.shell,
        shell_described: &kit.shell_described,
        take_steering: &no_steering,
        notes_typed: &|| 0,
        keep_steering: &no_keep,
        search: kit.search.clone(),
        skills: &kit.skills,
        rules: &kit.rules,
        // A fork's prompt is the calling turn's, for the cache; a helper's
        // own starts fresh and has nothing to be told changed.
        frozen: kit.frozen.as_ref().filter(|_| fork.is_some()),
        log_call: Arc::clone(&kit.log_call),
        // A helper's rounds are not the user's turn.
        count_round: Arc::new(|_, _| {}),
        plan: None,
        worktree_of: kit.worktree_of.as_deref(),
        // A helper's base is its brief's, not its own: a review's marker is
        // the calling turn's fact.
        chat_head: None,
        mcp,
        hooks: &kit.hooks,
        // The calling turn's to report when they end.
        processes: None,
        terminals: kit.terminals.clone(),
        review,
        agents: None,
        questions: None,
        board: None,
        calendar: None,
        mail: None,
        // A fork reads the databases the calling turn may; a helper has no feature on, and is not offered it.
        mongo: kit.mongo.clone(),
        kafka: kit.kafka.clone(),
        kafka_waits: None,
        chat_id: "",
        // Neither is let call it: `httpSend` is no read of the folder's, and it will write (HC-8).
        http: None,
        // A read, like the databases: a fork asks what the calling turn may.
        pull_requests: kit.pull_requests.clone(),
        deepseek: None,
        features,
        fork: fork.is_some(),
        markers: None,
        journal: None,
        // A helper starts none.
        background: None,
    };
    stream(&helper, messages, Vec::new())
}

/// How a helper's run ended: the state its record takes, and its answer
/// checked against the folder — or why it has none. The record is finished
/// here, whoever started the run.
pub(super) fn settle(
    agents: &crate::domain::agents::agents::Agents,
    id: u32,
    outcome: Result<ChatStreamOutcome, TurnError>,
    stopped_by_caller: bool,
    scope: &ToolScope,
) -> (crate::domain::agents::agents::AgentState, Result<String, crate::domain::chat::tools::ToolError>) {
    use crate::domain::agents::agents::AgentState;
    use crate::domain::chat::tools::ToolError;
    let failed = |reason: String| (AgentState::Failed { reason: reason.clone() }, Err(ToolError::Explore(reason)));
    let (state, answer) = match outcome {
        Ok(ChatStreamOutcome::Done(ChatDone { limit_reached: Some(rounds), .. })) => failed(format!(
            "the helper used up its {rounds} rounds without answering. Give it a narrower task, or look yourself."
        )),
        Ok(ChatStreamOutcome::Done(done)) if !done.result.text.trim().is_empty() => (AgentState::Done, Ok(done.result.text)),
        Ok(ChatStreamOutcome::Done(_)) => failed("the helper finished without an answer".to_string()),
        Ok(ChatStreamOutcome::Cancelled(_)) if stopped_by_caller => {
            (AgentState::Stopped, Err(ToolError::Explore("stopped before it answered".to_string())))
        }
        Ok(ChatStreamOutcome::Cancelled(_)) => (
            AgentState::Stopped,
            Err(ToolError::Explore("the user stopped the helper before it answered. Carry on without it; do not start it again for the same question unless the user asks".to_string())),
        ),
        Ok(ChatStreamOutcome::PendingApproval(_)) => failed("the helper asked for a call that needs approval".to_string()),
        Err(e) => failed(e.to_string()),
    };
    agents.finish(id, state.clone(), answer.as_ref().ok().cloned());
    let read = agents.get(id).map(|run| helper_reads(&run.steps)).unwrap_or_default();
    let lines_of = |path: &str| {
        // Bytes, not text: a file in Latin-1 has its lines all the same.
        let bytes = std::fs::read(resolve_existing(scope, path).ok()?).ok()?;
        Some(bytes.iter().filter(|&&b| b == b'\n').count() + usize::from(!bytes.is_empty() && !bytes.ends_with(b"\n")))
    };
    (state, answer.map(|text| explore_answer::checked(&text, &read, lines_of)))
}

/// What the model is told when a helper is left running: the answer comes
/// in a later turn, so there is nothing to wait for here.
fn started(id: u32) -> String {
    format!(
        "Helper #{id} is running in the background. You will be told its answer in a later turn — do not wait for it, do not check on it and do not start it again for the same question. Continue with other work, or tell the user what you launched and end your turn."
    )
}

/// Ends a run as failed unless its thread got to end it: a helper whose
/// thread panics must not stay `Running` in the tab for ever.
struct FinishOnDrop {
    agents: Arc<crate::domain::agents::agents::Agents>,
    id: u32,
    armed: bool,
}

impl FinishOnDrop {
    fn disarm(&mut self) {
        self.armed = false;
    }
}

impl Drop for FinishOnDrop {
    fn drop(&mut self) {
        if self.armed {
            self.agents.finish(
                self.id,
                crate::domain::agents::agents::AgentState::Failed { reason: "the helper's thread ended without an answer".to_string() },
                None,
            );
        }
    }
}

/// A helper that outlives the call: `kit`'s helper on a thread of its own,
/// its record finished there. Returns the run's id at once, with the folder
/// it reads marked busy in `helpers` until the thread ends.
pub(super) fn start_in_background(
    kit: HelperKit,
    brief: String,
    call: String,
    helpers: &super::background_helpers::BackgroundHelpers,
) -> Result<u32, crate::domain::chat::tools::ToolError> {
    let (agents, id) = begin(&kit, &brief, &call);
    let held = helpers.hold(kit.scope.root().to_path_buf());
    let mut guard = FinishOnDrop { agents: Arc::clone(&agents), id, armed: true };
    // The executor's handle is taken before the thread starts: a reference
    // into this registry cannot be carried across.
    let wake = helpers.wake().cloned();
    let spawned = std::thread::Builder::new().name(format!("explore-{id}")).spawn(move || {
        let _held = held;
        let approval = ApprovalPolicy::default();
        let outcome = drive(&kit, None, None, &brief, None, ConversationMode::Explore, None, &approval, &agents, id);
        let (state, answer) = settle(&agents, id, outcome, false, &kit.scope);
        // The chat that launched it is woken with what became of it.
        if let (Some(wake), Some(chat)) = (wake, agents.chat()) {
            use crate::domain::agents::agents::AgentState;
            use crate::domain::agents::wake::{Finished, Outcome};
            let outcome = match (state, answer) {
                (AgentState::Done, Ok(text)) => Outcome::Answered(text),
                (AgentState::Stopped, _) => Outcome::Stopped,
                (AgentState::Failed { reason }, _) => Outcome::Failed(reason),
                (AgentState::Done, Err(e)) => Outcome::Failed(e.to_string()),
                // `settle` never ends a run `Running`; a record that says so is broken.
                (AgentState::Running, _) => Outcome::Failed("the helper ended while it was still running".to_string()),
            };
            wake.finished(Finished { chat: chat.to_string(), agent: id, task: brief.clone(), outcome });
        }
        guard.disarm();
    });
    match spawned {
        Ok(_) => Ok(id),
        // The closure is dropped with its two guards: the run ends as failed and the folder is released.
        Err(e) => Err(crate::domain::chat::tools::ToolError::Explore(format!("the helper's thread could not start ({e})"))),
    }
}

/// `explore`: `task` as a helper in `ConversationMode::Explore`, returning
/// its closing answer. A helper the user stops is an error the calling turn
/// reads and carries on from.
///
/// Nothing it is offered asks for approval, so it never pauses; if it did,
/// there would be no card to answer, and it ends as an error instead.
///
/// `background` leaves the helper running instead: the call answers with its
/// id at once, and its answer is the app's to deliver later.
///
/// A fork starts from `history` as it was before the reply that called it:
/// what the calling turn's last request sent, so the provider has it cached,
/// and no call of that reply left without its result.
pub(super) fn run_explore(
    turn: &Turn,
    args: &crate::domain::chat::tools::ExploreArgs,
    history: &[LlmMessage],
    progress: &CommandSink,
    call: &str,
) -> Result<ToolResult, crate::domain::chat::tools::ToolError> {
    use crate::domain::chat::tools::ToolError;
    let task = args.task.as_str();
    if args.background {
        if args.fork {
            return Err(ToolError::Explore(
                "a background helper starts from the brief alone: a fork would start from a conversation that is no longer the caller's. Give it a brief instead (no fork)".to_string(),
            ));
        }
        let Some(helpers) = turn.background.as_ref() else {
            return Err(ToolError::Explore("not available here".to_string()));
        };
        let kit = HelperKit::of(turn, "explore")?;
        let id = start_in_background(kit, task.to_string(), call.to_string(), helpers)?;
        return Ok(ToolResult::Explored { text: started(id), agent: id, tokens: Default::default() });
    }
    let before_reply = history.iter().rposition(|m| m.role == LlmRole::Assistant && !m.tool_calls.is_empty()).unwrap_or(history.len());
    let fork = args.fork.then(|| &history[..before_reply]);
    if let Some(start) = fork {
        fork_can_start(turn, start, &history[before_reply..])?;
    }
    let kit = HelperKit::of(turn, "explore")?;
    let (agents, id, outcome) = run_helper(&kit, Live::of(turn), Some(progress), task, fork, ConversationMode::Explore, None, &ApprovalPolicy::default(), call)?;
    let (_, answer) = settle(&agents, id, outcome, (turn.cancelled)(), &kit.scope);
    let tokens = agents.get(id).map(|run| run.tokens).unwrap_or_default();
    answer.map(|text| ToolResult::Explored { text, agent: id, tokens })
}

/// Whether a fork may start from `start`, the conversation before the reply
/// that asked for it; `reply` is that reply and what of it has run.
///
/// Not after a change in the same reply: the fork would read the folder as
/// its conversation last saw it. And not from a conversation already half
/// way to where old results are cleared: the fork's own reads would push its
/// requests past it, and the clearing would cut into the conversation it was
/// started for — and into the cached start that made it cheap.
/// ponytail: half the trigger is a guess; a fork that reads more than the
/// rest still clears into its start. `plan` now takes the shortest run from
/// the tail that pays for its miss, so it reaches back less often; what would
/// settle this is the bench (`docs/71-result-clearing.md`).
pub(super) fn fork_can_start(turn: &Turn, start: &[LlmMessage], reply: &[LlmMessage]) -> Result<(), crate::domain::chat::tools::ToolError> {
    use crate::domain::chat::tools::ToolError;
    let ran = |id: &str| reply.iter().any(|m| m.tool_call_id.as_deref() == Some(id));
    let changed: Vec<String> = reply
        .first()
        .map(|asked| asked.tool_calls.as_slice())
        .unwrap_or_default()
        .iter()
        .map(crate::domain::chat::call_tool::resolved)
        .filter(|call| ran(&call.id) && ToolName::from_wire_name(&call.name).is_some_and(ToolName::is_mutating))
        .map(|call| call.name)
        .collect();
    if !changed.is_empty() {
        return Err(ToolError::Explore(format!(
            "a fork starts from before this reply, and `{}` in it has already run, so it would read the folder as it was. Give the helper a brief instead (no fork), or fork in a reply of its own",
            changed.join("`, `")
        )));
    }
    let usage = request_usage(turn, start);
    let trigger = usage
        .limit
        .map(|limit| u64::from(limit) * result_clearing::TRIGGER_PERCENT / 100)
        .unwrap_or(result_clearing::FALLBACK_TRIGGER_TOKENS as u64);
    if usage.total as u64 * 2 >= trigger {
        return Err(ToolError::Explore(
            "this conversation is too long to fork: the helper's reading would clear what it was forked for. Give it a brief instead (no fork)".to_string(),
        ));
    }
    Ok(())
}

/// The files a helper opened, once each, from its steps (`explore_step`).
pub(super) fn helper_reads(steps: &[String]) -> Vec<String> {
    let mut read: Vec<String> = Vec::new();
    for path in steps.iter().filter_map(|step| step.strip_prefix("readFile ")).flat_map(|paths| paths.split(", ")) {
        if !read.iter().any(|seen| seen == path) {
            read.push(path.to_string());
        }
    }
    read
}

/// The review helper: Review mode over `desk`, under the chat's approval
/// capped at Auto — what would ask is refused (`preflight`), since a helper
/// has no card.
///
/// Whatever becomes of the run, its findings are the result: the round
/// ceiling, a stop, a call that would have asked, a provider failure — each
/// ends with what `reportFinding` had kept, marked with why the review did
/// not finish. Nothing a review found
/// is thrown away with the run.
pub(super) fn run_review(
    turn: &Turn,
    brief: &str,
    desk: Arc<crate::domain::chat::review::ReviewDesk>,
    range: crate::domain::chat::review::ReviewRange,
    progress: &CommandSink,
    call: &str,
) -> Result<ToolResult, crate::domain::chat::tools::ToolError> {
    use crate::domain::agents::agents::AgentState;
    enum Close {
        Clean,
        Rounds,
        Stopped,
        Failed(String),
    }
    let kit = HelperKit::of(turn, "review")?;
    // Review never runs under Full access, whatever the calling turn's chip
    // says: a helper has no card to answer, and what would ask is refused
    // before it runs (`preflight`) — so nothing past undoing may pass as
    // "not asking".
    let approval = turn.policy().without_full_access();
    let (agents, id, outcome) = run_helper(&kit, Live::of(turn), Some(progress), brief, None, ConversationMode::Review, Some(Arc::clone(&desk)), &approval, call)?;
    let (state, answer, close) = match outcome {
        Ok(ChatStreamOutcome::Done(done)) if done.limit_reached.is_some() => (AgentState::Done, Some(done.result.text), Close::Rounds),
        Ok(ChatStreamOutcome::Done(done)) => (AgentState::Done, Some(done.result.text), Close::Clean),
        Ok(ChatStreamOutcome::Cancelled(_)) => (AgentState::Stopped, None, Close::Stopped),
        Ok(ChatStreamOutcome::PendingApproval(_)) => {
            let reason = "it asked for a call that needs approval, and a review runs on its own with nobody to ask".to_string();
            (AgentState::Failed { reason: reason.clone() }, None, Close::Failed(reason))
        }
        Err(e) => (AgentState::Failed { reason: e.to_string() }, None, Close::Failed(e.to_string())),
    };
    agents.finish(id, state, answer.as_deref().map(str::trim).filter(|text| !text.is_empty()).map(str::to_string));
    let tokens = agents.get(id).map(|run| run.tokens).unwrap_or_default();
    // The card's last line says what was read and what came of it, a cut
    // short included — the reader should not have to open the result to know.
    let findings = desk.findings();
    let verdict = match findings.len() {
        0 => "no findings".to_string(),
        1 => "1 finding".to_string(),
        n => format!("{n} findings"),
    };
    let mut line = format!("{} — {verdict}", range.description());
    let note = |what: &str| format!("(The review {what}.)");
    let text = match close {
        Close::Clean => answer.unwrap_or_default().trim().to_string(),
        Close::Rounds => {
            line.push_str(" — ran out of rounds before it finished");
            format!("{}\n\n{}", answer.unwrap_or_default().trim(), note("ran out of rounds before it finished"))
        }
        Close::Stopped => {
            line.push_str(" — stopped before it finished");
            note("was stopped before it finished")
        }
        Close::Failed(reason) => {
            line.push_str(&format!(" — failed: {reason}"));
            note(&format!("failed: {reason}"))
        }
    };
    progress(CommandEvent { stream: crate::domain::chat::command_exec::OutputStream::Stdout, chunk: format!("{line}\n") });
    Ok(ToolResult::Reviewed { findings, text: text.trim().to_string(), range: range.description(), agent: id, tokens })
}

/// `review` (the tool): the range `from`..`to` — planned against this turn's
/// folder and its chat's start marker — read by a helper in Review mode.
/// The helper's findings are the call's result; the calling turn goes on
/// with them in the same round, nothing handed sideways.
pub(super) fn run_review_tool(
    turn: &Turn,
    args: &crate::domain::chat::tools::ReviewArgs,
    progress: &CommandSink,
    call: &str,
) -> Result<ToolResult, crate::domain::chat::tools::ToolError> {
    // The turn's folder, never the app's global one: a chat working in a
    // worktree reviews the worktree.
    let scope = turn.place.scope().ok_or_else(|| crate::domain::chat::tools::ToolError::NoFolder("review".to_string()))?;
    let facts = crate::infra::git::git_changes::review_facts(scope.root(), args.to.as_deref(), turn.chat_head)
        .map_err(|e| crate::domain::chat::tools::ToolError::Git(e.to_string()))?;
    let planned = crate::domain::chat::review::plan(args.from.as_deref(), args.to.as_deref(), &facts)
        .map_err(|e| crate::domain::chat::tools::ToolError::Command(e.to_string()))?;
    let files = crate::infra::git::git_changes::review_diffs(scope.root(), planned.from.as_deref(), planned.to.as_deref())
        .map_err(|e| crate::domain::chat::tools::ToolError::Git(e.to_string()))?;
    let (kept, excluded) = crate::domain::chat::review::select(files);
    if kept.is_empty() {
        // An empty answer to a range the caller named is a different refusal
        // from "the tree is clean": the ends met, and only the caller can
        // widen them.
        let why = if args.from.is_some() || args.to.is_some() {
            crate::domain::chat::review::empty_range()
        } else {
            crate::domain::chat::review::nothing_to_review(excluded.len())
        };
        return Err(crate::domain::chat::tools::ToolError::Command(why));
    }
    let range = crate::domain::chat::review::ReviewRange {
        root: scope.root().display().to_string(),
        from: planned.from.clone().unwrap_or_else(|| "HEAD".to_string()),
        to: planned.to.clone().unwrap_or_else(|| "working tree".to_string()),
        files: kept.len(),
        excluded,
    };
    let brief = crate::domain::chat::review::review_message(&kept, &range, crate::services::chat::llm_session::reply_language(), args.focus.as_deref());
    let desk = Arc::new(crate::domain::chat::review::ReviewDesk::new(kept));
    run_review(turn, &brief, desk, range, progress, call)
}

/// One line of a helper's progress: the tool, and what it was pointed at.
/// A review's helper runs commands too (`cargo test`, `git diff`), and a step
/// with no command named is the one that says the least.
pub(super) fn explore_step(name: &str, arguments: &str) -> String {
    let args: serde_json::Value = serde_json::from_str(arguments).unwrap_or_default();
    let paths = crate::domain::chat::tools::read_paths(&args).join(", ");
    let target = (!paths.is_empty()).then_some(paths.as_str()).or_else(|| {
        ["pattern", "query", "command"].iter().find_map(|key| args.get(key).and_then(|v| v.as_str()))
    });
    match target {
        Some(target) => format!("{name} {target}"),
        None => name.to_string(),
    }
}

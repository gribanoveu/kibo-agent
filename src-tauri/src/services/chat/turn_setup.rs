//! A turn put together, then run: what the app holds (the open folder's index,
//! the MCP servers, the processes, the board…) and what the user left on disk
//! (the provider, skills, rules, hooks, web search, features), read per turn so
//! a change made a minute ago counts. The command layer takes the app's handles
//! out of Tauri's state, hands them over with the window's sink, and does
//! nothing else.

use std::collections::BTreeMap;
use std::path::Path;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use thiserror::Error;

use crate::domain::agents::agents::Agents;
use crate::domain::pages::background::BackgroundProcesses;
use crate::domain::pages::board::TaskBoard;
use crate::domain::workspace::code_host::AgentPullRequests;
use crate::domain::pages::http_client::HttpStands;
use crate::domain::pages::mongo::MongoServers;
use crate::domain::pages::kafka::{KafkaServers, KafkaWaiters};
use crate::domain::chat::chat_frozen::FrozenFolder;
use crate::domain::chat::chat_role::ChatRole;
use crate::domain::chat::conversation_mode::{self, ConversationMode};
use crate::domain::workspace::embeddings::EmbeddingProvider;
use crate::domain::ui::features::Feature;
use crate::domain::agents::hooks::{Hooks, HooksConfigError};
use crate::domain::pages::kube::{KubeApi, KubePin, KubeSetup};
use crate::domain::llm::llm::LlmError;
use crate::domain::agents::mcp::McpTools;
use crate::domain::ui::settings::{SettingsError, WebSearchPlace};
use crate::domain::pages::terminal::UserTerminals;
use crate::domain::chat::tool_call_log::ToolCallLogEntry;
use crate::domain::chat::tools::{ApprovalPolicy, CodeSearchFn, ToolError, ToolScope};
use crate::domain::chat::turn::{ChatEventSink, ChatStreamOutcome, SteeringNote};
use crate::domain::pages::web_search::WebSetupError;
use crate::infra::kube::kube_changes::ChangeStore;
use crate::infra::kube::kube_client::{ClusterApi, Clusters};
use crate::infra::prototype::prototype_store;
use crate::services::chat::llm_chat::{Frozen, Place, Turn, TurnError};
use crate::services::agents::mcp_questions::McpQuestions;
use crate::services::agents::mcp_servers::McpServers;
use crate::services::pages::features;
use crate::services::pages::kubeconfigs;
use crate::services::chat::llm_session;
use crate::services::chat::plain_chat;
use crate::services::agents::project_rules;
use crate::services::pages::prototype_versions;
use crate::services::agents::skills;
use crate::services::pages::web_search;

/// Why a turn did not start, or how it failed. Each reads as it did when the
/// command layer flattened them one by one.
#[derive(Debug, Error)]
pub enum TurnSetupError {
    #[error(transparent)]
    Session(#[from] LlmError),
    #[error(transparent)]
    Folder(#[from] ToolError),
    /// A file that does not parse stops the turn rather than running it
    /// without the hooks: a guard the user wrote, silently off, is worse than
    /// a turn that says why it did not start.
    #[error("{error} — fix or remove {path}")]
    Hooks { error: HooksConfigError, path: String },
    #[error(transparent)]
    Web(#[from] WebSetupError),
    #[error(transparent)]
    Settings(#[from] SettingsError),
    #[error(transparent)]
    Turn(#[from] TurnError),
    /// A Prototype chat's folder could not be made.
    #[error(transparent)]
    ChatFolder(#[from] crate::domain::pages::prototype::PrototypeError),
}

impl crate::domain::ui::ui_text::UiText for TurnSetupError {
    fn code(&self) -> &'static str {
        match self {
            Self::Session(e) => e.code(),
            // Errors of the tool surface, hooks, web search and Prototype are
            // outside LC-2's six areas: their text rides as `reason`.
            Self::Folder(_) => "turn.folder",
            Self::Hooks { .. } => "turn.hooks",
            Self::Web(_) => "turn.web",
            Self::Settings(e) => e.code(),
            Self::Turn(e) => e.code(),
            Self::ChatFolder(_) => "turn.chat_folder",
        }
    }

    fn params(&self) -> Vec<(&'static str, String)> {
        match self {
            Self::Session(e) => e.params(),
            Self::Folder(e) => crate::domain::ui::ui_text::reason(e),
            Self::Hooks { error, path } => vec![("reason", error.to_string()), ("path", path.clone())],
            Self::Web(e) => crate::domain::ui::ui_text::reason(e),
            Self::Settings(e) => e.params(),
            Self::Turn(e) => e.params(),
            Self::ChatFolder(e) => crate::domain::ui::ui_text::reason(e),
        }
    }
}

#[cfg(test)]
impl TurnSetupError {
    pub fn ui_samples() -> Vec<Self> {
        vec![
            Self::Session(LlmError::Message("no model".into())),
            Self::Folder(ToolError::PathEscape("../x".into())),
            Self::Hooks { error: HooksConfigError::Read("locked".into()), path: "/hooks.json".into() },
            Self::Web(WebSetupError::Keys(crate::domain::ui::settings::CredentialsError::Save("disk full".into()))),
            Self::Settings(crate::domain::ui::settings::SettingsError::Write("disk full".into())),
            Self::Turn(TurnError::BadResume("no checkpoint".into())),
            Self::ChatFolder(crate::domain::pages::prototype::PrototypeError::NotAChatId("../x".into())),
        ]
    }
}

/// What a turn in a folder gets from the running app — each `None` where the
/// app has none of it, as under a mock runtime.
#[derive(Default)]
pub struct FolderHandles {
    /// The open folder's search, for `semanticSearch`.
    pub search: Option<CodeSearchFn>,
    /// The index's model, which web search reads pages with.
    pub embeddings: Option<Arc<dyn EmbeddingProvider>>,
    pub mcp_servers: Option<Arc<McpServers>>,
    pub processes: Option<Arc<dyn BackgroundProcesses>>,
    pub agents: Option<Arc<Agents>>,
    pub questions: Option<Arc<McpQuestions>>,
    pub terminals: Option<Arc<dyn UserTerminals>>,
    pub board: Option<Arc<dyn TaskBoard>>,
    pub calendar: Option<crate::domain::pages::calendar::CalendarReader>,
    pub mail: Option<crate::domain::pages::mail::ModelMailReader>,
    pub mongo: Option<Arc<dyn MongoServers>>,
    pub kafka: Option<Arc<dyn KafkaServers>>,
    pub kafka_waits: Option<Arc<dyn KafkaWaiters>>,
    pub http: Option<Arc<dyn HttpStands>>,
    pub pull_requests: Option<Arc<dyn AgentPullRequests>>,
    /// The chat's request markers: its previous fingerprint in memory and
    /// the row on disk. `None` under a mock runtime, as the rest.
    pub markers: Option<Arc<dyn crate::domain::llm::request_marker::RequestMarkers>>,
    /// The turn's journal: history after each completed round, so a crash
    /// does not take the turn's work. `None` under a mock runtime.
    pub journal: Option<Arc<dyn crate::domain::chat::turn_journal::TurnJournal>>,
    /// Where `explore` with `background` leaves its helper running.
    pub background: Option<Arc<crate::services::chat::llm_chat::background_helpers::BackgroundHelpers>>,
}

/// What a turn in a folder is, from the window and the agent's state.
pub struct FolderTurn<'a> {
    /// The chat the turn's tokens are counted under (`llm_session::resolve_for`).
    pub chat_id: &'a str,
    /// The turn's id on the event channel — named in the call log and the
    /// request markers, so a row can be found by the turn that wrote it.
    pub turn_id: &'a str,
    pub workspace: &'a Path,
    pub mode: ConversationMode,
    pub approval: ApprovalPolicy,
    /// The policy as the state holds it now, asked again at each decision so a
    /// mode picked mid-turn reaches the next gate; `None` keeps `approval`.
    pub approval_now: Option<&'a (dyn Fn() -> ApprovalPolicy + Sync)>,
    pub plan: Option<&'a str>,
    pub events: &'a ChatEventSink,
    pub cancelled: &'a (dyn Fn() -> bool + Sync),
    pub take_steering: &'a (dyn Fn() -> Vec<SteeringNote> + Sync),
    pub notes_typed: &'a (dyn Fn() -> u64 + Sync),
    /// Drops the notes of other turns as this one starts —
    /// `services::chat::llm_chat::SteeringQueue::retain_turn`.
    pub keep_steering: &'a (dyn Fn() + Sync),
    /// The other chats running beside this one in the folder, asked live.
    pub parallel: &'a (dyn Fn() -> Vec<String> + Sync),
    /// Recorded when this chat moved to its worktree; the PR offer reads it.
    pub worktree_base: Option<&'a str>,
}

/// Puts a turn in the open folder together and hands it to `run`. Blocking:
/// the caller is already off the event loop.
pub fn run_in_folder(
    folder: FolderTurn,
    app: FolderHandles,
    run: impl FnOnce(&Turn) -> Result<ChatStreamOutcome, TurnError>,
) -> Result<ChatStreamOutcome, TurnSetupError> {
    let workspace = folder.workspace;
    let approval = with_git_aliases(folder.approval, workspace);
    // The live source carries the aliases read for this turn, as the snapshot
    // does: a pick mid-turn must not lose them.
    let aliases = approval.git_aliases.clone();
    let live: Option<Box<dyn Fn() -> ApprovalPolicy + Sync>> = folder
        .approval_now
        .map(|now| Box::new(move || ApprovalPolicy { git_aliases: aliases.clone(), ..now() }) as Box<dyn Fn() -> ApprovalPolicy + Sync>);
    // The folder is known here even for a chat's first turn, before its save.
    let folder_key = workspace.display().to_string();
    let session = llm_session::resolve_in(None, Some(folder.chat_id), Some(&folder_key))?;
    let scope = ToolScope::new(workspace)?;
    let sleep = |d: Duration| std::thread::sleep(d);
    let shell = crate::infra::process::shells::for_commands();
    let shell_described = crate::domain::chat::command_exec::describe_shell(
        &shell.program,
        crate::infra::process::process_runner::probe_shell(&shell).as_ref(),
    );
    // A skills folder that cannot be read costs the turn its skills, not
    // the turn itself: nothing the user asked for depends on it existing.
    let skills = skills::enabled_catalog(Some(workspace)).unwrap_or_default();
    let rules = project_rules::load(workspace);
    // The prompt variant the turn runs with, where the Agent's own prompt is in use.
    let prompt = (folder.mode == ConversationMode::Agent).then_some(session.agent_prompt);
    let record = crate::infra::stores::tool_call_log::recorder(prompt);
    let (chat_id, turn_id) = (folder.chat_id.to_string(), folder.turn_id.to_string());
    let log_call = move |mut entry: ToolCallLogEntry| {
        entry.chat_id = chat_id.clone();
        entry.turn_id = turn_id.clone();
        record(&entry);
    };
    let hooks = crate::infra::process::hooks::load()
        .map(|config| Hooks::new(config, Arc::new(crate::infra::process::hooks::run)))
        .map_err(|error| TurnSetupError::Hooks {
            error,
            path: crate::infra::process::hooks::path().map(|p| p.display().to_string()).unwrap_or_default(),
        })?;
    let mcp = mcp_for_turn(app.mcp_servers.as_deref(), folder.mode, workspace, folder.cancelled);
    let worktree_of = crate::infra::git::git_head::worktree_of(workspace);
    // What this chat's first save saw — a review's base once the tree is
    // clean. One column, and a chat without the marker is a fact, not an
    // error: the review then reads the branch against its upstream.
    let chat_head = crate::infra::stores::chat_store::head_at_start(folder.chat_id).ok().flatten();
    // Read each turn, as the chat's is: a search turned on in Settings is
    // there for the next answer.
    let web = match app.embeddings.as_ref() {
        Some(model) => web_search::web_for(WebSearchPlace::Agent, model)?,
        None => None,
    };
    let features = features::enabled().with_calendar_access(app.calendar.is_some())
        .with_mail_access(app.mail.is_some());
    let board = app.board.filter(|_| features.is_on(Feature::Board));
    let mongo = app.mongo.filter(|_| features.is_on(Feature::Mongodb));
    let kafka = app.kafka.filter(|_| features.is_on(Feature::Kafka));
    let kafka_waits = app.kafka_waits.filter(|_| features.is_on(Feature::Kafka));
    let http = app.http.filter(|_| features.is_on(Feature::HttpClient));
    let pull_requests = app.pull_requests.filter(|_| features.is_on(Feature::PullRequests));
    let deepseek = app.embeddings.as_ref().and_then(|model| web_search::deepseek_for(&features, model));
    let parallel = crate::domain::agents::prompt::parallel_block(&(folder.parallel)(), folder.mode);
    let frozen = frozen_for(
        folder.chat_id,
        Frozen {
            rules: rules.clone(),
            parallel,
            folder: FrozenFolder {
                // As the scope spells it: the note about a move compares this
                // with the live scope's root, and two spellings of one folder
                // would read as a move once.
                workspace: scope.root().display().to_string(),
                worktree_of: worktree_of.as_ref().map(|main| main.display().to_string()),
                worktree_base: folder.worktree_base.map(str::to_string),
                scratch: crate::infra::stores::agent_chat_dir::is_session_dir(scope.root()),
            },
            skills: skills.clone(),
            mcp: Some(mcp.notes().to_vec()),
        },
    );

    let turn = Turn {
        events: folder.events,
        chat_id: folder.chat_id,
        session: &session,
        place: Place::Folder {
            scope: &scope,
            mode: folder.mode,
            web: web.as_ref(),
            parallel: folder.parallel,
            worktree_base: folder.worktree_base,
        },
        approval: &approval,
        approval_now: live.as_deref(),
        cancelled: folder.cancelled,
        sleep: &sleep,
        take_steering: folder.take_steering,
        notes_typed: folder.notes_typed,
        keep_steering: folder.keep_steering,
        shell: &shell,
        shell_described: &shell_described,
        search: app.search,
        skills: &skills,
        rules: &rules,
        frozen: Some(&frozen),
        log_call: Arc::new(log_call),
        count_round: Arc::new(crate::infra::stores::daily_metrics::record_round),
        markers: app.markers.as_deref(),
        journal: app.journal.as_deref(),
        plan: folder.plan,
        worktree_of: worktree_of.as_deref(),
        chat_head: chat_head.as_deref(),
        mcp: &mcp,
        hooks: &hooks,
        processes: app.processes,
        terminals: app.terminals,
        review: None,
        agents: app.agents,
        questions: app.questions,
        board,
        calendar: app.calendar,
        mail: app.mail,
        mongo,
        kafka,
        kafka_waits,
        http,
        pull_requests,
        deepseek,
        features,
        fork: false,
        background: app.background,
    };
    let outcome = run(&turn);
    // What each Agent system prompt is used for, by variant: one per run that
    // reached an end — finished, stopped by the user or failed. A pause at an
    // approval card is not one: the turn resumes through a second run of this
    // function, and the run that ends it is the one counted.
    if let Some(prompt) = prompt {
        if !matches!(outcome, Ok(ChatStreamOutcome::PendingApproval(_))) {
            crate::infra::stores::daily_metrics::record(&[(crate::domain::ui::metrics::Metric::AgentPromptTurns, prompt.as_str(), 1)]);
        }
    }
    Ok(outcome?)
}

/// What the next turn in `workspace` will send in front of the conversation:
/// the prompt parts and tools [`run_in_folder`] gathers, read the same way —
/// but MCP servers only as they run now, since none is started to be
/// measured. The shell is described as a turn describes it (probing it runs
/// it, off the event loop): a measured prompt that differs from the sent one
/// would break the anchor's system hash between turns (docs/60). Without a
/// folder, the prompt a turn there would have.
///
/// With `chat_id`, the parts its snapshot holds — the place, the files, the
/// catalog, the warning — are read from it, as the turn reads them: a chat
/// moved to a worktree is measured by the prompt it will send, not by the
/// folder it now sits in.
pub fn next_folder_frame(
    chat_id: Option<&str>,
    workspace: Option<&Path>,
    mode: ConversationMode,
    servers: Option<&McpServers>,
    history: &[crate::domain::llm::llm::LlmMessage],
    context_limit: Option<u32>,
) -> (crate::domain::chat::compaction::RequestFrame, Vec<crate::domain::llm::llm::LlmMessage>, Vec<crate::domain::llm::llm::LlmToolDefinition>) {
    let frozen = chat_id.and_then(frozen_known);
    // The catalog as the folder has it now: `skill` loads from it, so it is
    // offered only while it has something to load. The prompt lists the
    // snapshot's own.
    let live_skills = skills::enabled_catalog(workspace).unwrap_or_default();
    let skills = match &frozen {
        Some(frozen) => frozen.skills.clone(),
        None => live_skills.clone(),
    };
    let rules = match &frozen {
        Some(frozen) => frozen.rules.clone(),
        None => workspace.map(project_rules::load).unwrap_or_default(),
    };
    let mcp = match (workspace, servers_for(servers, mode)) {
        (Some(root), Some(servers)) => servers.running(&mcp_root_for(root)),
        _ => McpTools::default(),
    };
    let worktree_of = workspace.and_then(crate::infra::git::git_head::worktree_of);
    // No place in the snapshot is no place at all, as in the turn's own prompt.
    let folder = frozen.as_ref().map(|frozen| &frozen.folder).filter(|folder| !folder.workspace.is_empty());
    // And then the turn names its own recorded base, so the frame names it too.
    // Only where the snapshot has no place: reading the record parses the whole
    // transcript, and a measurement must not pay for that on every tick.
    let live_base = match folder {
        Some(_) => None,
        None => chat_id.and_then(|id| crate::infra::stores::chat_store::load(id).ok()).and_then(|record| record.worktree_base),
    };
    let shell = crate::infra::process::shells::for_commands();
    let shell_described = crate::domain::chat::command_exec::describe_shell(&shell.program, crate::infra::process::process_runner::probe_shell(&shell).as_ref());
    let today = crate::services::chat::llm_chat::today();
    let features = features::enabled();
    let settings = crate::infra::stores::settings_store::load().ok();
    // The section the chat's prompt names, with the live pool's counts — the
    // turn reads it the same way (`llm_chat::offer::notes`).
    let named = frozen.as_ref().and_then(|frozen| frozen.mcp.as_deref()).unwrap_or_else(|| mcp.notes());
    let section = crate::domain::agents::mcp::with_live_counts(named, mcp.notes());
    crate::services::chat::context_compaction::request_parts(
        &crate::domain::agents::prompt::TurnContext {
            mode,
            workspace: folder.map_or_else(|| workspace.unwrap_or(Path::new("")), |folder| Path::new(&folder.workspace)),
            scratch: folder.map_or_else(|| workspace.is_some_and(crate::infra::stores::agent_chat_dir::is_session_path), |folder| folder.scratch),
            shell: &shell_described,
            today: &today,
            skills: &skills,
            rules: &rules,
            worktree_of: match folder {
                Some(folder) => folder.worktree_of.as_deref().map(Path::new),
                None => worktree_of.as_deref(),
            },
            // The chat's own base when this frame is a chat's; without a place
            // in the snapshot, the base the turn would name.
            worktree_base: match folder {
                Some(folder) => folder.worktree_base.as_deref(),
                None => live_base.as_deref(),
            },
            parallel: frozen.as_ref().and_then(|frozen| frozen.parallel.as_deref()),
            // Read like the rest of the frame: as the next turn will read it.
            agent_prompt: settings.as_ref().map(|s| s.llm.agent_prompt).unwrap_or_default(),
            language: settings.map(|s| s.llm.reply_language.name(s.ui_language)),
            mcp_servers: &section,
        },
        &mcp,
        web_search::is_on(WebSearchPlace::Agent),
        &features,
        history,
        context_limit,
        !live_skills.is_empty(),
    )
}

/// What each chat's prompt keeps saying ([`Frozen`]), by chat: one snapshot,
/// taken by its first turn and kept when the chat moves to another folder.
/// The column in `chats` is the copy that outlives the process.
// ponytail: the map bridges the turns before the chat's first save — its first
// turn runs with no row to stamp, and without the map its second turn would
// read the files again. An entry is dropped once the row takes the snapshot,
// so a long session does not keep every chat's first-turn files; what is left
// is cleared by a restart, which the column covers.
static FROZEN: Mutex<BTreeMap<String, Frozen>> = Mutex::new(BTreeMap::new());

/// What this process knows of `chat_id`'s snapshot: the row first, then the
/// bridge for a chat whose first turn ran before its first save. Reading only
/// — taking and stamping one is the turn's own ([`frozen_for`]), so a
/// measurement never freezes a chat that has not run a turn.
fn frozen_known(chat_id: &str) -> Option<Frozen> {
    if let Some(stored) = crate::infra::stores::chat_store::frozen(chat_id).ok().flatten() {
        return Some(stored);
    }
    FROZEN.lock().unwrap_or_else(PoisonError::into_inner).get(chat_id).cloned()
}

/// What `chat_id`'s prompt says of the place it began in: what its first turn
/// read, `now` when this is that turn. A move does not retake it — the new
/// place reaches the model as a note in the history.
///
/// The stamp is tried on every turn that found no row to read: the first turn
/// of a chat runs before its first save, and the row appears while the chat
/// goes on. Writing it only where the map was empty would leave that chat's
/// column empty for as long as the process lives.
fn frozen_for(chat_id: &str, now: Frozen) -> Frozen {
    if let Some(stored) = crate::infra::stores::chat_store::frozen(chat_id).ok().flatten() {
        return stored;
    }
    let kept = {
        let mut frozen = FROZEN.lock().unwrap_or_else(PoisonError::into_inner);
        frozen.entry(chat_id.to_string()).or_insert(now).clone()
    };
    // Outside the lock: the stamp opens the store and waits on its writer,
    // and no other chat's turn should wait behind that.
    let _ = crate::infra::stores::chat_store::set_frozen(chat_id, &kept);
    // The row has it: the bridge has nothing left to hold for this chat, and
    // keeping it would hold every chat's first-turn files for the process's
    // life. No row yet — the stamp is tried again on the next turn.
    if crate::infra::stores::chat_store::frozen(chat_id).ok().flatten().is_some() {
        FROZEN.lock().unwrap_or_else(PoisonError::into_inner).remove(chat_id);
    }
    kept
}

/// Drops what this process remembers of the chats' snapshots. For tests: the
/// map is process-global, and a throwaway app directory is another world.
#[cfg(test)]
pub(crate) fn forget_frozen() {
    FROZEN.lock().unwrap_or_else(PoisonError::into_inner).clear();
}

/// How many chats the bridge still holds. For tests: the row is what should
/// hold a snapshot once it exists.
#[cfg(test)]
fn bridged() -> usize {
    FROZEN.lock().unwrap_or_else(PoisonError::into_inner).len()
}

/// What a chat turn is: its role and cluster from the window, the rest from
/// the app.
pub struct ChatTurnInput<'a> {
    /// The chat the turn is of: a role that works in a folder finds its folder by it.
    pub chat_id: String,
    /// The turn's id on the event channel, named in the call log.
    pub turn_id: String,
    pub role: ChatRole,
    pub kube: Option<KubePin>,
    pub clusters: Arc<Clusters>,
    pub board: Arc<dyn TaskBoard>,
    pub calendar: Option<crate::domain::pages::calendar::CalendarReader>,
    pub mail: Option<crate::domain::pages::mail::ModelMailReader>,
    /// The MongoDB servers; `None` where the app has none.
    pub mongo: Option<Arc<dyn MongoServers>>,
    /// The Kafka connections; `None` where the app has none.
    pub kafka: Option<Arc<dyn KafkaServers>>,
    /// The Kafka waits; `None` where the app has none.
    pub kafka_waits: Option<Arc<dyn KafkaWaiters>>,
    pub http: Option<Arc<dyn HttpStands>>,
    pub embeddings: Arc<dyn EmbeddingProvider>,
    pub approval: ApprovalPolicy,
    pub events: &'a ChatEventSink,
    pub cancelled: &'a (dyn Fn() -> bool + Sync),
}

/// Puts a chat's turn together and hands it to `run`. Blocking, as
/// [`run_in_folder`].
pub fn run_in_chat(
    chat: ChatTurnInput,
    run: impl FnOnce(&plain_chat::ChatTurn) -> Result<ChatStreamOutcome, TurnError>,
) -> Result<ChatStreamOutcome, TurnSetupError> {
    // The chat's own folder, for a role that works in one; made on its first turn.
    // Held for the turn, so a restore cannot swap the folder out under a write.
    let (scope, _claim) = match chat.role.workspace() {
        true => {
            let claim = prototype_versions::claim(&chat.chat_id)?;
            (Some(ToolScope::new(&prototype_store::files_dir(&chat.chat_id)?)?), Some(claim))
        }
        false => (None, None),
    };
    // A role with a folder writes in it without a card (`ChatRole::approval`).
    let approval = chat.role.approval(&chat.approval);
    let session = llm_session::resolve_in(None, Some(&chat.chat_id), Some(crate::domain::chat::chat_record::NO_FOLDER))?;
    // Asked every turn: a cluster that stopped answering, or a login that
    // expired, is what the model most needs to know. The client is kept,
    // so it is two quick requests, not a new login.
    let kube = kubeconfigs::setup(chat.kube.as_ref(), &chat.clusters)?;
    // Read through the pin alone: the tools cannot name another cluster.
    let api = match &kube {
        KubeSetup::Pinned(target) => {
            Some(ClusterApi::new(chat.clusters.clone(), Path::new(&target.config.path), &target.context))
        }
        _ => None,
    };
    let record = crate::infra::stores::tool_call_log::recorder(None);
    let (chat_id, turn_id) = (chat.chat_id.clone(), chat.turn_id.clone());
    let log_call = move |mut entry: ToolCallLogEntry| {
        entry.chat_id = chat_id.clone();
        entry.turn_id = turn_id.clone();
        record(&entry);
    };
    // Read each turn: a runbook the user just wrote is there for this answer.
    let runbooks = match crate::domain::pages::runbooks::shelf_for_role(chat.role) {
        Some(shelf) => crate::domain::pages::runbooks::merged(shelf, crate::infra::stores::runbooks_store::own(shelf)),
        None => Vec::new(),
    };
    let web = web_search::web_for(WebSearchPlace::Chat, &chat.embeddings)?;
    let features = features::enabled().with_calendar_access(chat.calendar.is_some())
        .with_mail_access(chat.mail.is_some());
    let board = Some(chat.board).filter(|_| features.is_on(Feature::Board));
    let mongo = chat.mongo.filter(|_| features.is_on(Feature::Mongodb));
    let kafka = chat.kafka.filter(|_| features.is_on(Feature::Kafka));
    let kafka_waits = chat.kafka_waits.filter(|_| features.is_on(Feature::Kafka));
    let http = chat.http.filter(|_| features.is_on(Feature::HttpClient));
    let deepseek = web_search::deepseek_for(&features, &chat.embeddings);
    let turn = plain_chat::ChatTurn {
        chat_id: &chat.chat_id,
        session: &session,
        role: chat.role,
        kube: &kube,
        runbooks: &runbooks,
        web: web.as_ref(),
        scope: scope.as_ref(),
        cluster: api.as_ref().map(|api| api as &dyn KubeApi),
        changes: Some(&ChangeStore),
        approval: &approval,
        events: chat.events,
        cancelled: chat.cancelled,
        log_call: Arc::new(log_call),
        board,
        calendar: chat.calendar,
        mail: chat.mail,
        mongo,
        kafka,
        kafka_waits,
        http,
        deepseek,
        features,
    };
    Ok(run(&turn)?)
}

/// The servers `mode` has any business with: their tools are its to offer. A
/// turn starts them, the context meter counts them, and neither in another mode.
pub(crate) fn servers_for<'a>(servers: Option<&'a McpServers>, mode: ConversationMode) -> Option<&'a McpServers> {
    servers.filter(|_| conversation_mode::offers(mode, crate::domain::chat::tools::ToolName::Mcp))
}

/// The key a turn's MCP pool is filed under: all session directories share
/// one pool (`<app_dir>/agent-chats`), since no folder close ever stops a
/// session directory's pool and one pool per chat would otherwise stay
/// running to the end of the app. An ordinary folder keys its own pool.
pub(crate) fn mcp_root_for(workspace: &Path) -> std::path::PathBuf {
    if crate::infra::stores::agent_chat_dir::is_session_path(workspace) {
        if let Ok(root) = crate::infra::stores::agent_chat_dir::root_dir() {
            return root;
        }
    }
    workspace.to_path_buf()
}

/// Only a turn whose mode offers their tools starts servers: a server's start
/// is already something done on the user's machine.
/// A configuration that does not parse costs the turn its servers, not the
/// turn — the tab says what is wrong with the file.
fn mcp_for_turn(
    servers: Option<&McpServers>,
    mode: ConversationMode,
    workspace: &Path,
    cancelled: &(dyn Fn() -> bool + Sync),
) -> McpTools {
    match servers_for(servers, mode) {
        Some(servers) => servers.for_turn(&crate::infra::mcp::mcp_config::load().unwrap_or_default(), &mcp_root_for(workspace), cancelled),
        None => McpTools::default(),
    }
}

/// The turn's policy with the workspace's git aliases in it. Read per turn:
/// an alias added in a terminal a minute ago counts.
fn with_git_aliases(mut policy: ApprovalPolicy, workspace: &Path) -> ApprovalPolicy {
    policy.git_aliases = crate::infra::git::git_aliases::read(workspace);
    policy
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::chat::tools::ToolName;
    use crate::testing::temp_dir;

    /// A chat's turn is given the board always, MongoDB, Kafka and the HTTP
    /// stands only while their features are on, as the agent's is.
    #[test]
    fn a_chat_turn_gets_the_board_and_the_databases_only_while_they_are_on() {
        crate::testing::with_app_dir("turn-setup-chat", || {
            let mut settings = crate::infra::stores::settings_store::load().unwrap();
            settings.llm.providers = vec![crate::domain::ui::settings::ProviderConfig {
                id: "local".into(),
                base_url: "https://local.example/v1".into(),
                model: Some("qwen".into()),
                ..Default::default()
            }];
            crate::infra::stores::settings_store::save(&settings).unwrap();
            crate::infra::llm::llm_credentials_store::save_api_key("local", "sk").unwrap();

            struct NoModel;
            impl EmbeddingProvider for NoModel {
                fn embed(&self, _: &[&str]) -> Result<Vec<crate::domain::workspace::embeddings::Embedding>, crate::domain::workspace::embeddings::EmbeddingError> {
                    Err(crate::domain::workspace::embeddings::EmbeddingError::Invalid("no model in this test".into()))
                }
                fn dimensions(&self) -> usize {
                    2
                }
            }
            let events: ChatEventSink = Arc::new(|_| {});
            let no = || false;
            let handed = |on: bool| {
                crate::infra::stores::settings_store::update(|s| {
                    s.features.insert("board".into(), on);
                    s.features.insert("mongodb".into(), on);
                    s.features.insert("kafka".into(), on);
                    s.features.insert("http-client".into(), on);
                })
                .unwrap();
                let chat = ChatTurnInput {
                    chat_id: "board-chat".into(),
                    turn_id: "t1".into(),
                    role: ChatRole::Assistant,
                    kube: None,
                    clusters: Arc::new(Clusters::default()),
                    board: Arc::new(crate::infra::stores::board_store::Board::new(None, Arc::new(|_| {}))),
                    calendar: None,
                    mail: None,
                    mongo: Some(Arc::new(crate::services::pages::mongo::Servers(Arc::default()))),
                    kafka: Some(Arc::new(crate::services::pages::kafka::Servers::new(Arc::default(), None))),
                    kafka_waits: None,
                    http: Some(Arc::new(crate::services::pages::http_client::Stands { changed: Arc::new(|_| {}), chat: "board-chat".into() })),
                    embeddings: Arc::new(NoModel),
                    approval: ApprovalPolicy::default(),
                    events: &events,
                    cancelled: &no,
                };
                let mut seen = None;
                run_in_chat(chat, |turn| {
                    seen = Some((turn.board.is_some(), turn.mongo.is_some(), turn.kafka.is_some(), turn.http.is_some()));
                    Ok(ChatStreamOutcome::Done(crate::domain::chat::turn::ChatDone {
                        result: Default::default(),
                        todos: Vec::new(),
                        history: Vec::new(),
                        limit_reached: None,
                    }))
                })
                .unwrap();
                seen.expect("run was called")
            };
            assert_eq!(handed(false), (true, false, false, false), "the board is always on; the databases and HTTP are off until their features are");
            assert_eq!(handed(true), (true, true, true, true));
        });
    }

    /// A Prototype chat's turn is handed its own folder — made on the spot —
    /// and writes there without a card; another role gets no folder and
    /// asks as it did.
    #[test]
    fn a_prototype_chat_turn_gets_its_folder_and_writes_without_a_card() {
        crate::testing::with_app_dir("turn-setup-prototype", || {
            let mut settings = crate::infra::stores::settings_store::load().unwrap();
            settings.llm.providers = vec![crate::domain::ui::settings::ProviderConfig {
                id: "local".into(),
                base_url: "https://local.example/v1".into(),
                model: Some("qwen".into()),
                ..Default::default()
            }];
            crate::infra::stores::settings_store::save(&settings).unwrap();
            crate::infra::llm::llm_credentials_store::save_api_key("local", "sk").unwrap();

            struct NoModel;
            impl EmbeddingProvider for NoModel {
                fn embed(&self, _: &[&str]) -> Result<Vec<crate::domain::workspace::embeddings::Embedding>, crate::domain::workspace::embeddings::EmbeddingError> {
                    Err(crate::domain::workspace::embeddings::EmbeddingError::Invalid("no model in this test".into()))
                }
                fn dimensions(&self) -> usize {
                    2
                }
            }
            let events: ChatEventSink = Arc::new(|_| {});
            let no = || false;
            let id = "7a1c3e5f-2b4d-4f6a-8c0e-9d1b3f5a7c9e";
            let handed = |role: ChatRole| {
                let chat = ChatTurnInput {
                    chat_id: id.into(),
                    turn_id: "t1".into(),
                    role,
                    kube: None,
                    clusters: Arc::new(Clusters::default()),
                    board: Arc::new(crate::infra::stores::board_store::Board::new(None, Arc::new(|_| {}))),
                    calendar: None,
                    mail: None,
                    mongo: None,
                    kafka: None,
                    kafka_waits: None,
                    http: None,
                    embeddings: Arc::new(NoModel),
                    approval: ApprovalPolicy::default(),
                    events: &events,
                    cancelled: &no,
                };
                let mut seen = None;
                run_in_chat(chat, |turn| {
                    let asks = turn.approval.requires_approval(ToolName::WriteFile, true);
                    // The folder is held while the turn runs: a restore now would be refused.
                    let held = prototype_versions::claim(id).is_err();
                    seen = Some((turn.scope.map(|scope| scope.root().to_path_buf()), asks, held));
                    Ok(ChatStreamOutcome::Done(crate::domain::chat::turn::ChatDone {
                        result: Default::default(),
                        todos: Vec::new(),
                        history: Vec::new(),
                        limit_reached: None,
                    }))
                })
                .unwrap();
                seen.expect("run was called")
            };
            let (folder, asks, held) = handed(ChatRole::Prototype);
            let folder = folder.expect("a folder");
            assert!(folder.is_dir() && folder.ends_with(std::path::Path::new("prototypes").join(id).join("files")), "{folder:?}");
            assert!(!asks);
            assert!(held, "the turn holds its folder");
            assert!(prototype_versions::claim(id).is_ok(), "and lets go of it when it ends");
            assert_eq!(handed(ChatRole::Assistant), (None, true, false));
        });
    }

    /// A turn is handed the notes of its role's shelf and no other: the
    /// Prototype chat reads style guides from its own folder, the Kubernetes
    /// chat its runbooks, and a role with neither reads none.
    #[test]
    fn a_chat_turn_is_handed_the_notes_of_its_roles_shelf() {
        crate::testing::with_app_dir("turn-setup-notes", || {
            crate::testing::spending_provider("ok", 10, 2);
            struct NoModel;
            impl EmbeddingProvider for NoModel {
                fn embed(&self, _: &[&str]) -> Result<Vec<crate::domain::workspace::embeddings::Embedding>, crate::domain::workspace::embeddings::EmbeddingError> {
                    Err(crate::domain::workspace::embeddings::EmbeddingError::Invalid("no model in this test".into()))
                }
                fn dimensions(&self) -> usize {
                    2
                }
            }
            let events: ChatEventSink = Arc::new(|_| {});
            let no = || false;
            let guides = crate::infra::stores::runbooks_store::dir(crate::domain::pages::runbooks::Shelf::Prototype).unwrap();
            std::fs::create_dir_all(&guides).unwrap();
            std::fs::write(guides.join("landing.md"), "# Landing\n\nWhen: our landing page\nDo this.").unwrap();
            let kube = crate::infra::stores::runbooks_store::dir(crate::domain::pages::runbooks::Shelf::Kubernetes).unwrap();
            std::fs::create_dir_all(&kube).unwrap();
            std::fs::write(kube.join("quota.md"), "Sign: pods are not created\nAsk the platform team.").unwrap();
            let notes = |role: ChatRole| {
                let chat = ChatTurnInput {
                    chat_id: "7a1c3e5f-2b4d-4f6a-8c0e-9d1b3f5a7c9e".into(),
                    turn_id: "t1".into(),
                    role,
                    kube: None,
                    clusters: Arc::new(Clusters::default()),
                    board: Arc::new(crate::infra::stores::board_store::Board::new(None, Arc::new(|_| {}))),
                    calendar: None,
                    mail: None,
                    mongo: None,
                    kafka: None,
                    kafka_waits: None,
                    http: None,
                    embeddings: Arc::new(NoModel),
                    approval: ApprovalPolicy::default(),
                    events: &events,
                    cancelled: &no,
                };
                let mut seen = None;
                run_in_chat(chat, |turn| {
                    seen = Some(turn.runbooks.iter().map(|note| note.name.clone()).collect::<Vec<_>>());
                    Ok(ChatStreamOutcome::Done(crate::domain::chat::turn::ChatDone {
                        result: Default::default(),
                        todos: Vec::new(),
                        history: Vec::new(),
                        limit_reached: None,
                    }))
                })
                .unwrap();
                seen.expect("run was called")
            };
            let prototype = notes(ChatRole::Prototype);
            assert!(prototype.contains(&"landing".to_string()) && !prototype.contains(&"quota".to_string()), "{prototype:?}");
            let kubernetes = notes(ChatRole::Kubernetes);
            assert!(kubernetes.contains(&"quota".to_string()) && kubernetes.contains(&"crashloop".to_string()) && !kubernetes.contains(&"landing".to_string()), "{kubernetes:?}");
            assert!(notes(ChatRole::Assistant).is_empty());
        });
    }

    /// Two folderless chats share one MCP pool keyed by `<app_dir>/agent-chats`,
    /// `next_folder_frame` reads that same pool, a project folder keys its own
    /// pool, and a session folder's turn freezes `scratch: true`.
    #[test]
    fn folderless_turns_share_one_mcp_pool_and_next_folder_frame_reads_it() {
        use crate::domain::agents::mcp::{McpCallResult, McpClient, McpError, McpTool};
        use std::sync::atomic::{AtomicUsize, Ordering};

        struct Echo;
        impl McpClient for Echo {
            fn list_tools(&self) -> Result<Vec<McpTool>, McpError> {
                Ok(vec![McpTool { name: "echo".into(), input_schema: serde_json::json!({"type": "object"}), ..Default::default() }])
            }
            fn call_tool(&self, _: &str, _: serde_json::Value, _: &dyn Fn() -> bool) -> Result<McpCallResult, McpError> {
                Ok(McpCallResult { text: "ok".into(), is_error: false })
            }
        }

        crate::testing::with_app_dir("folderless-mcp-pool", || {
            crate::testing::spending_provider("ok", 10, 2);
            crate::infra::mcp::mcp_config::save_text(r#"{"mcpServers":{"m":{"command":"fake"}}}"#).unwrap();

            let starts = Arc::new(AtomicUsize::new(0));
            let counted = Arc::clone(&starts);
            let start: crate::services::agents::mcp_servers::Start = Arc::new(move |_, _, cancelled| {
                if cancelled() {
                    return Err(McpError::Cancelled);
                }
                counted.fetch_add(1, Ordering::SeqCst);
                Ok(Arc::new(Echo) as Arc<dyn McpClient>)
            });
            let servers = Arc::new(McpServers::new(start, Arc::new(|_| {})));

            let sa = crate::infra::stores::agent_chat_dir::ensure("mcp-fl-chat-a").unwrap();
            let sb = crate::infra::stores::agent_chat_dir::ensure("mcp-fl-chat-b").unwrap();
            assert_eq!(mcp_root_for(&sa), crate::infra::stores::agent_chat_dir::root_dir().unwrap());
            assert_eq!(mcp_root_for(&sb), mcp_root_for(&sa));

            // Before the first turn creates the folder on disk, measurement still
            // sees the shared pool key and the scratch frame.
            let uncreated = crate::infra::stores::agent_chat_dir::path_for("mcp-fl-chat-z").unwrap();
            assert!(!uncreated.exists());
            assert_eq!(mcp_root_for(&uncreated), crate::infra::stores::agent_chat_dir::root_dir().unwrap());
            let measured_uncreated = next_folder_frame(None, Some(&uncreated), ConversationMode::Agent, Some(servers.as_ref()), &[], None).0;
            let measured_created = next_folder_frame(None, Some(&sa), ConversationMode::Agent, Some(servers.as_ref()), &[], None).0;
            assert_eq!(measured_uncreated, measured_created, "uncreated session path measured with the same scratch frame");

            let events: ChatEventSink = Arc::new(|_| {});
            let (no, none, zero, keep) = (|| false, Vec::new, || 0, || {});
            let parallel = Vec::<String>::new;
            let run_folder = |chat_id: &'static str, dir: &std::path::Path, expect_scratch: bool| {
                let folder = FolderTurn {
                    chat_id,
                    turn_id: "t1",
                    workspace: dir,
                    mode: ConversationMode::Agent,
                    approval: ApprovalPolicy::default(),
                    approval_now: None,
                    plan: None,
                    events: &events,
                    cancelled: &no,
                    take_steering: &none,
                    notes_typed: &zero,
                    keep_steering: &keep,
                    parallel: &parallel,
                    worktree_base: None,
                };
                let handles = FolderHandles { mcp_servers: Some(Arc::clone(&servers)), ..FolderHandles::default() };
                run_in_folder(folder, handles, |turn| {
                    assert!(turn.frozen.unwrap().folder.scratch == expect_scratch, "frozen scratch for {chat_id}");
                    assert!(turn.mcp.get("mcp__m__echo").is_some(), "turn {chat_id} has the MCP tool from the shared pool");
                    Ok(ChatStreamOutcome::Done(crate::domain::chat::turn::ChatDone {
                        result: Default::default(),
                        todos: Vec::new(),
                        history: Vec::new(),
                        limit_reached: None,
                    }))
                })
                .unwrap();
            };

            run_folder("mcp-fl-chat-a", &sa, true);
            run_folder("mcp-fl-chat-b", &sb, true);
            assert_eq!(starts.load(Ordering::SeqCst), 1, "both session folders started the one shared pool");

            // The context meter's frame reads the same pool for session B without starting anything.
            let (_, _, tools) = next_folder_frame(None, Some(&sb), ConversationMode::Agent, Some(servers.as_ref()), &[], None);
            assert!(tools.iter().any(|t| t.name == "mcp__m__echo"), "next_folder_frame sees the shared pool's tools: {:?}", tools.iter().map(|t| &t.name).collect::<Vec<_>>());
            assert_eq!(starts.load(Ordering::SeqCst), 1, "next_folder_frame starts nothing");

            // A project folder keys its own pool and is not scratch.
            let proj = crate::infra::paths::canonicalize_plain(&temp_dir("mcp-proj-own-pool")).unwrap();
            assert_eq!(mcp_root_for(&proj), proj);
            let project_tools = mcp_for_turn(Some(&servers), ConversationMode::Agent, &proj, &|| false);
            assert!(project_tools.get("mcp__m__echo").is_some());
            assert_eq!(starts.load(Ordering::SeqCst), 2, "an ordinary folder has its own pool");
            run_folder("proj-chat-own-pool", &proj, false);
            assert_eq!(starts.load(Ordering::SeqCst), 2, "the project turn reused its own pool, not a session one");

            servers.stop_all();
        });
    }

    /// TJ-3: the call log names the chat and turn — the loop's own entry
    /// carries neither, the wiring here fills them in, and a row can be
    /// found by the turn that wrote it.
    #[test]
    fn the_call_log_names_the_chat_and_turn() {
        crate::testing::with_app_dir("turn-setup-log-ids", || {
            crate::testing::spending_provider("ok", 10, 2);
            let events: ChatEventSink = Arc::new(|_| {});
            let (no, none, zero, keep) = (|| false, Vec::new, || 0, || {});
            let dir = temp_dir("turn-setup-log-ids-root");
            let folder = FolderTurn {
                chat_id: "c9",
                turn_id: "c9/turn-3",
                workspace: &dir,
                mode: ConversationMode::Agent,
                approval: ApprovalPolicy::default(),
                approval_now: None,
                plan: None,
                events: &events,
                cancelled: &no,
                take_steering: &none,
                notes_typed: &zero,
                keep_steering: &keep,
                parallel: &Vec::<String>::new,
                worktree_base: None,
            };
            run_in_folder(folder, FolderHandles::default(), |turn| {
                (turn.log_call)(ToolCallLogEntry {
                    ts_ms: crate::infra::stores::tool_call_log::now_ms(),
                    repo_root: String::new(),
                    chat_id: String::new(),
                    turn_id: String::new(),
                    round: 1,
                    provider_id: "p".into(),
                    model: "m".into(),
                    tool: "readFile".into(),
                    args: serde_json::json!({}),
                    status: crate::domain::chat::tool_call_log::CallStatus::Ok,
                    error: None,
                    result: None,
                    duration_ms: 0,
                });
                Ok(ChatStreamOutcome::Done(crate::domain::chat::turn::ChatDone {
                    result: Default::default(),
                    todos: Vec::new(),
                    history: Vec::new(),
                    limit_reached: None,
                }))
            })
            .unwrap();

            let page = crate::infra::stores::tool_call_log::query(&crate::domain::chat::tool_call_log::ToolCallLogFilter::default()).unwrap();
            assert_eq!(page.total, 1);
            assert_eq!(page.rows[0].entry.chat_id, "c9");
            assert_eq!(page.rows[0].entry.turn_id, "c9/turn-3");
        });
    }

    /// A turn asks through the session it was put together with, so what the
    /// model spends there — the turn's rounds, its helpers', its checks' —
    /// counts under the turn's chat, in a folder and in Chat mode alike.
    /// The folder counts too, known at setup even before the chat's save.
    #[test]
    fn what_a_turns_model_spends_counts_under_its_chat() {
        crate::testing::with_app_dir("turn-setup-spent", || {
            crate::testing::spending_provider("ok", 10, 2);
            let ask = |turn_session: &crate::services::chat::llm_session::LlmSession| {
                let request = crate::domain::llm::llm::ChatRequest { model: "qwen".into(), messages: vec![crate::domain::llm::llm::LlmMessage::user("go")], tools: Vec::new() };
                turn_session.provider.chat(request).expect("the stub answers");
            };
            let done = || {
                Ok(ChatStreamOutcome::Done(crate::domain::chat::turn::ChatDone {
                    result: Default::default(),
                    todos: Vec::new(),
                    history: Vec::new(),
                    limit_reached: None,
                }))
            };
            let events: ChatEventSink = Arc::new(|_| {});
            let (no, none, zero, keep) = (|| false, Vec::new, || 0, || {});
            let dir = temp_dir("turn-setup-spent-root");
            let folder = FolderTurn {
                chat_id: "folder-chat",
                turn_id: "t1",
                workspace: &dir,
                mode: ConversationMode::Analyst,
                approval: ApprovalPolicy::default(),
                approval_now: None,
                plan: None,
                events: &events,
                cancelled: &no,
                take_steering: &none,
                notes_typed: &zero,
                keep_steering: &keep,
                parallel: &Vec::<String>::new,
                worktree_base: None,
            };
            run_in_folder(folder, FolderHandles::default(), |turn| {
                ask(turn.session);
                done()
            })
            .unwrap();

            struct NoModel;
            impl EmbeddingProvider for NoModel {
                fn embed(&self, _: &[&str]) -> Result<Vec<crate::domain::workspace::embeddings::Embedding>, crate::domain::workspace::embeddings::EmbeddingError> {
                    Err(crate::domain::workspace::embeddings::EmbeddingError::Invalid("no model in this test".into()))
                }
                fn dimensions(&self) -> usize {
                    2
                }
            }
            let chat = ChatTurnInput {
                chat_id: "plain-chat".into(),
                turn_id: "t1".into(),
                role: ChatRole::Assistant,
                kube: None,
                clusters: Arc::new(Clusters::default()),
                board: Arc::new(crate::infra::stores::board_store::Board::new(None, Arc::new(|_| {}))),
                calendar: None,
                mail: None,
                mongo: None,
                kafka: None,
                kafka_waits: None,
                http: None,
                embeddings: Arc::new(NoModel),
                approval: ApprovalPolicy::default(),
                events: &events,
                cancelled: &no,
            };
            run_in_chat(chat, |turn| {
                ask(turn.session);
                ask(turn.session);
                done()
            })
            .unwrap();

            assert_eq!(crate::testing::chat_tokens("folder-chat"), 12);
            assert_eq!(crate::testing::chat_tokens("plain-chat"), 24);

            // Neither chat is saved yet: the folder comes from the setup,
            // the folder's own path and Chat mode's none.
            let folders = crate::infra::stores::daily_metrics::read(&[crate::domain::ui::metrics::Metric::FolderTokens]).unwrap();
            let counted: Vec<_> = folders.iter().map(|r| (r.key.as_str(), r.value)).collect();
            assert_eq!(counted, [("", 24), (dir.display().to_string().as_str(), 12)]);

            // An Analyst turn's prompt is not the Agent's: no variant counted.
            let turns = crate::infra::stores::daily_metrics::read(&[crate::domain::ui::metrics::Metric::AgentPromptTurns]).unwrap();
            assert_eq!(turns, []);
        });
    }

    /// An Agent run that reached an end is counted once under the prompt
    /// variant it ran with — finished, stopped or failed alike — and a pause
    /// at an approval card is not an end: the run that resumes it counts.
    #[test]
    fn an_agent_turn_is_counted_under_its_prompt_variant() {
        crate::testing::with_app_dir("turn-setup-prompt-turns", || {
            crate::testing::spending_provider("ok", 10, 2);
            let mut settings = crate::infra::stores::settings_store::load().unwrap();
            settings.llm.agent_prompt = crate::domain::ui::settings::AgentPrompt::Variant2;
            crate::infra::stores::settings_store::save(&settings).unwrap();
            let events: ChatEventSink = Arc::new(|_| {});
            let (no, none, zero, keep) = (|| false, Vec::new, || 0, || {});
            let dir = temp_dir("turn-setup-prompt-turns-root");
            let run = |turn_id: &str, end: fn() -> Result<ChatStreamOutcome, TurnError>| {
                let folder = FolderTurn {
                    chat_id: "variant-chat",
                    turn_id,
                    workspace: &dir,
                    mode: ConversationMode::Agent,
                    approval: ApprovalPolicy::default(),
                    approval_now: None,
                    plan: None,
                    events: &events,
                    cancelled: &no,
                    take_steering: &none,
                    notes_typed: &zero,
                    keep_steering: &keep,
                    parallel: &Vec::<String>::new,
                    worktree_base: None,
                };
                run_in_folder(folder, FolderHandles::default(), |_| end())
            };
            let done = || {
                Ok(ChatStreamOutcome::Done(crate::domain::chat::turn::ChatDone {
                    result: Default::default(),
                    todos: Vec::new(),
                    history: Vec::new(),
                    limit_reached: None,
                }))
            };
            let turns = || {
                let rows = crate::infra::stores::daily_metrics::read(&[crate::domain::ui::metrics::Metric::AgentPromptTurns]).unwrap();
                rows.iter().map(|r| (r.key.clone(), r.value)).collect::<Vec<_>>()
            };

            run("t1", done).unwrap();
            assert_eq!(turns(), [("variant-2".to_string(), 1)], "a finished run counts");

            let paused = run("t2", || {
                Ok(ChatStreamOutcome::PendingApproval(crate::domain::chat::turn::PendingApproval {
                    history: Vec::new(),
                    round: 1,
                    budget_used: 0,
                    event_seq: 0,
                    calls: Vec::new(),
                    todos: Vec::new(),
                    reads: Default::default(),
                }))
            });
            assert!(matches!(paused, Ok(ChatStreamOutcome::PendingApproval(_))));
            assert_eq!(turns(), [("variant-2".to_string(), 1)], "a pause at a card is not the end of the turn");
            // The resumed turn runs through a second call of `run_in_folder`,
            // and that run is the one the turn is counted under.
            run("t2", done).unwrap();
            assert_eq!(turns(), [("variant-2".to_string(), 2)]);

            let failed = run("t3", || Err(TurnError::Provider(crate::domain::llm::llm::LlmError::Provider("boom".into()))));
            assert!(failed.is_err());
            assert_eq!(turns(), [("variant-2".to_string(), 3)], "a failed run counts too — its rounds and calls already did");
        });
    }

    /// A folder turn carries its chat's start marker — the fact a review
    /// diffs from once the tree is clean. A chat saved without one hands the
    /// turn `None`, not an error.
    #[test]
    fn a_turn_learns_the_head_its_chat_started_at() {
        crate::testing::with_app_dir("turn-setup-chat-head", || {
            let mut settings = crate::infra::stores::settings_store::load().unwrap();
            settings.llm.providers = vec![crate::domain::ui::settings::ProviderConfig {
                id: "local".into(),
                base_url: "https://local.example/v1".into(),
                model: Some("qwen".into()),
                ..Default::default()
            }];
            crate::infra::stores::settings_store::save(&settings).unwrap();
            crate::infra::llm::llm_credentials_store::save_api_key("local", "sk").unwrap();

            let dir = temp_dir("turn-setup-chat-head-repo");
            let repo = git2::Repository::init(&dir).unwrap();
            std::fs::write(dir.join("f.txt"), "root").unwrap();
            let mut index = repo.index().unwrap();
            index.add_path(std::path::Path::new("f.txt")).unwrap();
            index.write().unwrap();
            let tree = repo.find_tree(index.write_tree().unwrap()).unwrap();
            let sig = git2::Signature::now("Test", "test@example.com").unwrap();
            let head = repo.commit(Some("HEAD"), &sig, &sig, "init", &tree, &[]).unwrap().to_string();

            let root = dir.display().to_string();
            let blocks = serde_json::json!([]);
            for (chat, workspace) in [("marked", root.as_str()), ("unmarked", "/no/repo/here")] {
                crate::infra::stores::chat_store::save(
                    chat,
                    workspace,
                    &[crate::domain::llm::llm::LlmMessage::user("hi")],
                    &blocks,
                    &[],
                    None,
                    None,
                    None,
                )
                .unwrap();
            }

            let events: ChatEventSink = Arc::new(|_| {});
            let (no, none, zero, keep) = (|| false, Vec::new, || 0, || {});
            let mut seen = Vec::new();
            for chat in ["marked", "unmarked"] {
                let folder = FolderTurn {
                    chat_id: chat,
                    turn_id: "t1",
                    workspace: &dir,
                    mode: ConversationMode::Agent,
                    approval: ApprovalPolicy::default(),
                    approval_now: None,
                    plan: None,
                    events: &events,
                    cancelled: &no,
                    take_steering: &none,
                    notes_typed: &zero,
                    keep_steering: &keep,
                    parallel: &Vec::<String>::new,
                    worktree_base: None,
                };
                run_in_folder(folder, FolderHandles::default(), |turn| {
                    seen.push(turn.chat_head.map(str::to_string));
                    Ok(ChatStreamOutcome::Done(crate::domain::chat::turn::ChatDone {
                        result: Default::default(),
                        todos: Vec::new(),
                        history: Vec::new(),
                        limit_reached: None,
                    }))
                })
                .unwrap();
            }
            assert_eq!(seen, vec![Some(head), None]);
        });
    }

    /// What a folder's turn is handed, seen by `run` before any provider
    /// call: the session the settings name, the folder's git aliases on the
    /// policy, the window's plan and mode, no web without a model — and the
    /// board only while its feature is on. Hooks that do not parse stop it.
    #[test]
    fn a_folder_turn_carries_what_the_folder_and_settings_say() {
        crate::testing::with_app_dir("turn-setup-folder", || {
            let mut settings = crate::infra::stores::settings_store::load().unwrap();
            settings.llm.providers = vec![crate::domain::ui::settings::ProviderConfig {
                id: "local".into(),
                base_url: "https://local.example/v1".into(),
                model: Some("qwen".into()),
                ..Default::default()
            }];
            crate::infra::stores::settings_store::save(&settings).unwrap();
            crate::infra::llm::llm_credentials_store::save_api_key("local", "sk").unwrap();
            let dir = temp_dir("turn-setup-folder-root");
            git2::Repository::init(&dir).unwrap().config().unwrap().set_str("alias.pf", "push --force").unwrap();
            // A catalog with something in it: an empty one would let a snapshot
            // that drops the skills pass for the right one. The user's own
            // folder, which is read by default.
            crate::infra::stores::skills_store::test_support::write_skill("release", "Ship a version.", "");

            let events: ChatEventSink = Arc::new(|_| {});
            let (no, none, zero, keep) = (|| false, Vec::new, || 0, || {});
            let turn = |on: bool| {
                let mut settings = crate::infra::stores::settings_store::load().unwrap();
                settings.features.insert("board".into(), on);
                settings.features.insert("mongodb".into(), on);
                settings.features.insert("http-client".into(), on);
                crate::infra::stores::settings_store::save(&settings).unwrap();
                let live = || ApprovalPolicy::default();
                let folder = FolderTurn {
                    chat_id: "c1",
                    turn_id: "t1",
                    workspace: &dir,
                    mode: ConversationMode::Analyst,
                    approval: ApprovalPolicy::default(),
                    approval_now: Some(&live),
                    plan: Some("the plan"),
                    events: &events,
                    cancelled: &no,
                    take_steering: &none,
                    notes_typed: &zero,
                    keep_steering: &keep,
                    parallel: &Vec::<String>::new,
                    worktree_base: Some("main"),
                };
                let board: Arc<dyn TaskBoard> = Arc::new(crate::infra::stores::board_store::Board::new(None, Arc::new(|_| {})));
                let mut seen = None;
                let http: Arc<dyn crate::domain::pages::http_client::HttpStands> = Arc::new(crate::services::pages::http_client::Stands { changed: Arc::new(|_| {}), chat: "c1".into() });
                struct NoPullRequests;
                impl AgentPullRequests for NoPullRequests {
                    fn status(&self, _: &Path, _: Option<&str>) -> Result<crate::domain::workspace::code_host::PrStrip, crate::domain::workspace::code_host::CodeHostError> {
                        Ok(crate::domain::workspace::code_host::PrStrip::NoRemote)
                    }
                    fn create(&self, _: &Path, _: &str, _: &str, _: Option<&str>, _: bool) -> Result<crate::domain::workspace::code_host::PullRequest, crate::domain::workspace::code_host::CodeHostError> {
                        Err(crate::domain::workspace::code_host::CodeHostError::NoRemote)
                    }
                }
                let handles = FolderHandles {
                    board: Some(board),
                    calendar: None,
                    mail: None,
                    mongo: Some(Arc::new(crate::services::pages::mongo::Servers(Arc::default()))),
                    http: Some(http),
                    pull_requests: Some(Arc::new(NoPullRequests)),
                    ..Default::default()
                };
                run_in_folder(folder, handles, |turn| {
                    assert_eq!(turn.session.provider_id, "local");
                    assert_eq!(turn.approval.git_aliases.get("pf").map(String::as_str), Some("push --force"));
                    assert_eq!(turn.policy().git_aliases.get("pf").map(String::as_str), Some("push --force"), "the live policy carries the aliases too");
                    assert_eq!(turn.plan, Some("the plan"));
                    assert!(turn.frozen.is_some_and(|f| f.rules[..] == *turn.rules), "the folder's turn is frozen");
                    assert_eq!(turn.frozen.map(|f| f.folder.workspace.clone()), Some(crate::infra::paths::canonicalize_plain(&dir).unwrap().display().to_string()), "the snapshot names the place as the scope spells it");
                    assert_eq!(turn.frozen.and_then(|f| f.folder.worktree_base.clone()).as_deref(), Some("main"), "and the base the move recorded");
                    assert_eq!(turn.frozen.map(|f| f.skills.clone()), Some(turn.skills.to_vec()), "the catalog the prompt lists");
                    assert_eq!(turn.frozen.and_then(|f| f.mcp.clone()), Some(turn.mcp.notes().to_vec()), "the servers the prompt names");
                    assert!(matches!(turn.place, Place::Folder { mode: ConversationMode::Analyst, web: None, .. }));
                    seen = Some((turn.board.is_some(), turn.mongo.is_some(), turn.http.is_some(), turn.pull_requests.is_some()));
                    Ok(ChatStreamOutcome::Done(crate::domain::chat::turn::ChatDone {
                        result: Default::default(),
                        todos: Vec::new(),
                        history: Vec::new(),
                        limit_reached: None,
                    }))
                })
                .map(|_| seen.expect("run was called"))
            };
            assert_eq!(turn(false).unwrap(), (true, false, false, true), "the board and pull requests are always on; MongoDB and HTTP are off until their features are");
            assert_eq!(turn(true).unwrap(), (true, true, true, true));

            std::fs::write(crate::infra::process::hooks::path().unwrap(), "{ not json").unwrap();
            let refused = turn(true).expect_err("hooks that do not parse").to_string();
            assert!(refused.contains("fix or remove"), "{refused}");
        });
    }

    #[test]
    fn only_a_mode_with_their_tools_starts_mcp_servers() {
        crate::testing::with_app_dir("cmd-mcp-mode", || {
            crate::infra::mcp::mcp_config::save_text(r#"{"mcpServers":{"a":{"command":"x"}}}"#).unwrap();
            let root = temp_dir("cmd-mcp-mode-root");
            let starts = |mode| {
                let starts = Arc::new(std::sync::atomic::AtomicUsize::new(0));
                let counted = Arc::clone(&starts);
                let servers = McpServers::new(Arc::new(move |_, _, _| {
                    counted.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                    Err(crate::domain::agents::mcp::McpError::NotStarted("test".into()))
                }), Arc::new(|_| {}));
                mcp_for_turn(Some(&servers), mode, &root, &|| false);
                starts.load(std::sync::atomic::Ordering::SeqCst)
            };
            for mode in [ConversationMode::Review, ConversationMode::Explore] {
                assert_eq!(starts(mode), 0, "{mode:?}");
            }
            for mode in [ConversationMode::Agent, ConversationMode::Analyst] {
                assert_eq!(starts(mode), 1, "{mode:?}");
            }
        });
    }

    /// A chat keeps what its first turn read, in another folder too: a move
    /// does not retake the snapshot. Another chat starts from its own files.
    #[test]
    fn a_chat_keeps_the_files_its_first_turn_read() {
        crate::testing::with_app_dir("frozen-keeps", || {
            use crate::domain::agents::project_rules::RuleFile;
            let read = |text: &str| Frozen { rules: vec![RuleFile::new("AGENTS.md", text)], ..Frozen::default() };
            assert_eq!(frozen_for("frozen-chat", read("first")), read("first"));
            assert_eq!(frozen_for("frozen-chat", read("edited")), read("first"), "the chat's own is kept");
            assert_eq!(frozen_for("frozen-other", read("edited")), read("edited"), "another chat is its own");
        });
    }

    /// The place is part of the snapshot: a chat moved to a worktree keeps
    /// saying where it began, and the row keeps that across a restart.
    #[test]
    fn a_moved_chat_keeps_the_place_it_began_in() {
        crate::testing::with_app_dir("frozen-move", || {
            let place = |path: &str| Frozen {
                folder: FrozenFolder { workspace: path.to_string(), ..FrozenFolder::default() },
                ..Frozen::default()
            };
            save_chat("frozen-move-chat", "/repo");
            assert_eq!(frozen_for("frozen-move-chat", place("/repo")), place("/repo"));

            assert_eq!(frozen_for("frozen-move-chat", place("/repo-worktree")), place("/repo"), "the move does not retake it");
            forget_frozen();
            assert_eq!(frozen_for("frozen-move-chat", place("/repo-worktree")), place("/repo"), "the row keeps it across a restart");
        });
    }

    /// A chat whose first turn ran before its first save has no row to stamp:
    /// the map holds the snapshot for its next turn, and the row takes one
    /// once the chat is saved.
    #[test]
    fn a_chat_with_no_row_yet_is_stamped_once_it_is_saved() {
        crate::testing::with_app_dir("frozen-unsaved", || {
            use crate::domain::agents::project_rules::RuleFile;
            let read = |text: &str| Frozen { rules: vec![RuleFile::new("AGENTS.md", text)], ..Frozen::default() };
            assert_eq!(frozen_for("frozen-unsaved-chat", read("first")), read("first"));
            assert_eq!(crate::infra::stores::chat_store::frozen("frozen-unsaved-chat").unwrap(), None, "no row to write to");
            assert_eq!(frozen_for("frozen-unsaved-chat", read("edited")), read("first"), "the map bridges the turns");

            save_chat("frozen-unsaved-chat", "/repo");
            assert_eq!(frozen_for("frozen-unsaved-chat", read("edited")), read("first"), "the turn after the save keeps the first");
            assert_eq!(crate::infra::stores::chat_store::frozen("frozen-unsaved-chat").unwrap(), Some(read("first")), "and stamps it into the row");
            forget_frozen();
            assert_eq!(frozen_for("frozen-unsaved-chat", read("later")), read("first"), "a restart reads the row");
        });
    }

    /// The meter measures the prompt the chat will send: a moved chat's frame
    /// is its snapshot's, not the folder it now sits in — or the anchor's
    /// system hash stops holding (docs/60).
    #[test]
    fn a_moved_chat_is_measured_by_the_prompt_it_will_send() {
        crate::testing::with_app_dir("frozen-meter", || {
            let began = temp_dir("frozen-meter-began");
            let now = temp_dir("frozen-meter-now");
            std::fs::write(now.join("AGENTS.md"), "rules of the new folder").unwrap();
            save_chat("frozen-meter-chat", &now.display().to_string());
            let parallel = crate::domain::agents::prompt::parallel_block(&["a neighbour".to_string()], ConversationMode::Agent);
            crate::infra::stores::skills_store::test_support::write_skill("live-skill", "Of the folder now.", "");
            let catalog = |name: &str| crate::domain::agents::skills::Skill {
                meta: crate::domain::agents::skills::SkillMeta { name: name.to_string(), description: "Of the first folder.".to_string() },
                dir: std::path::PathBuf::from("/skills").join(name),
            };
            crate::infra::stores::chat_store::set_frozen(
                "frozen-meter-chat",
                &Frozen {
                    folder: FrozenFolder {
                        workspace: began.display().to_string(),
                        worktree_of: Some("/main".to_string()),
                        worktree_base: Some("release".to_string()),
                        scratch: false,
                    },
                    parallel,
                    skills: vec![catalog("frozen-skill")],
                    ..Frozen::default()
                },
            )
            .unwrap();

            let says = |messages: &[crate::domain::llm::llm::LlmMessage], text: &str| {
                messages.iter().any(|m| m.content.as_deref().is_some_and(|c| c.contains(text)))
            };
            let (_, measured, _) = next_folder_frame(Some("frozen-meter-chat"), Some(&now), ConversationMode::Agent, None, &[], None);
            assert!(says(&measured, &format!("- Open folder: {}", began.display())), "the place the chat began in");
            assert!(!says(&measured, "rules of the new folder"), "the files as they are now are not the prompt");
            assert!(says(&measured, "git worktree of /main") && says(&measured, "(started from release)"), "the worktree and base of the snapshot");
            assert!(says(&measured, "a neighbour"), "the warning the chat began with");
            assert!(says(&measured, "frozen-skill") && !says(&measured, "live-skill"), "the catalog the chat began with");

            let (_, live, _) = next_folder_frame(None, Some(&now), ConversationMode::Agent, None, &[], None);
            assert!(says(&live, &format!("- Open folder: {}", now.display())), "without a chat, the folder as it is");
            assert!(says(&live, "rules of the new folder"));
        });
    }

    /// The measurement sees the bridge too: a chat whose first turn ran before
    /// its first save is measured by the snapshot that turn took, not by the
    /// folder as it is — the row is stamped only by a turn.
    #[test]
    fn a_chat_not_saved_yet_is_measured_by_the_bridge() {
        crate::testing::with_app_dir("frozen-bridge-meter", || {
            let began = temp_dir("frozen-bridge-began");
            let now = temp_dir("frozen-bridge-now");
            let took = Frozen { folder: FrozenFolder { workspace: began.display().to_string(), ..FrozenFolder::default() }, ..Frozen::default() };
            assert_eq!(frozen_for("frozen-bridge-chat", took.clone()), took, "no row: the bridge holds it");

            let (_, measured, _) = next_folder_frame(Some("frozen-bridge-chat"), Some(&now), ConversationMode::Agent, None, &[], None);
            assert!(
                measured.iter().any(|m| m.content.as_deref().is_some_and(|c| c.contains(&format!("- Open folder: {}", began.display())))),
                "the place the first turn read"
            );
            assert_eq!(crate::infra::stores::chat_store::frozen("frozen-bridge-chat").unwrap(), None, "a measurement stamps nothing");
        });
    }

    /// A snapshot with no place in it — a row damaged from outside — names the
    /// folder the frame is for, rather than no folder at all.
    #[test]
    fn a_snapshot_with_no_place_names_the_live_folder() {
        crate::testing::with_app_dir("frozen-no-place", || {
            let now = temp_dir("frozen-no-place-now");
            save_chat("frozen-no-place-chat", &now.display().to_string());
            let no_place = Frozen {
                folder: FrozenFolder { worktree_of: Some("/old".to_string()), worktree_base: Some("x".to_string()), ..FrozenFolder::default() },
                ..Frozen::default()
            };
            crate::infra::stores::chat_store::set_frozen("frozen-no-place-chat", &no_place).unwrap();

            let (_, measured, _) = next_folder_frame(Some("frozen-no-place-chat"), Some(&now), ConversationMode::Agent, None, &[], None);
            assert!(
                measured.iter().any(|m| m.content.as_deref().is_some_and(|c| c.contains(&format!("- Open folder: {}", now.display())))),
                "the folder the frame is for"
            );
            assert!(!measured.iter().any(|m| m.content.as_deref().is_some_and(|c| c.contains("git worktree of"))), "a place with no path claims no worktree");
        });
    }

    /// `skill` is offered as the folder's catalog has it now, not as the
    /// snapshot's: the tool loads from the live list, and the meter's tools
    /// must be the ones the turn will send — or the anchor stops holding.
    #[test]
    fn the_meter_offers_skill_as_the_live_catalog_has_it() {
        crate::testing::with_app_dir("frozen-skill-tool", || {
            // The profile the app runs with: the one that combines the file
            // tools and offers `skill` only beside a catalog.
            crate::domain::chat::conversation_mode::BENCH_TOOLS.set(crate::domain::chat::conversation_mode::ToolProfile::Focused);
            let catalog = |name: &str| crate::domain::agents::skills::Skill {
                meta: crate::domain::agents::skills::SkillMeta { name: name.to_string(), description: "Of the first folder.".to_string() },
                dir: std::path::PathBuf::from("/skills").join(name),
            };
            let offers = |id: &str, workspace: &std::path::Path, frozen: Vec<crate::domain::agents::skills::Skill>| {
                save_chat(id, &workspace.display().to_string());
                crate::infra::stores::chat_store::set_frozen(id, &Frozen { skills: frozen, ..Frozen::default() }).unwrap();
                let (_, measured, tools) = next_folder_frame(Some(id), Some(workspace), ConversationMode::Agent, None, &[], None);
                (tools.iter().any(|t| t.name == "skill"), measured.iter().any(|m| m.content.as_deref().is_some_and(|c| c.contains("frozen-skill"))))
            };

            // The chat began with a skill; the folder it works in has none.
            let empty = temp_dir("frozen-skill-tool-empty");
            let (offered, listed) = offers("frozen-skill-tool-gone", &empty, vec![catalog("frozen-skill")]);
            assert!(!offered, "a catalog with nothing to load offers no skill");
            assert!(listed, "the prompt still lists the snapshot's catalog");

            // And the other way: the folder has one the snapshot never saw.
            crate::infra::stores::skills_store::test_support::write_skill("live-skill", "Of the folder now.", "");
            let with = temp_dir("frozen-skill-tool-with");
            let (offered, _) = offers("frozen-skill-tool-appeared", &with, Vec::new());
            assert!(offered, "the folder's own skill is the turn's to load");
            crate::domain::chat::conversation_mode::BENCH_TOOLS.set(crate::domain::chat::conversation_mode::ToolProfile::Default);
        });
    }

    /// A snapshot with no place, in a chat that moved to a worktree: the frame
    /// names the base the turn would name, so the meter and the request agree.
    #[test]
    fn a_snapshot_with_no_place_names_the_base_the_turn_would() {
        crate::testing::with_app_dir("frozen-no-place-base", || {
            let root = temp_dir("frozen-no-place-base-repo");
            let repo = git2::Repository::init(&root).unwrap();
            let mut config = repo.config().unwrap();
            config.set_str("user.name", "Test").unwrap();
            config.set_str("user.email", "test@example.com").unwrap();
            std::fs::write(root.join("a.rs"), "one\n").unwrap();
            crate::infra::git::git_changes::stage(&root, &["a.rs".into()]).unwrap();
            crate::infra::git::git_changes::commit(&root, "first").unwrap();
            let base = crate::infra::git::git_head::current_branch(&root).unwrap();
            let moved = crate::infra::git::git_branches::add_agent_worktree(&root, &base, "frozen-no-place-base-chat", &temp_dir("frozen-no-place-base-home")).unwrap();
            let moved = crate::infra::paths::canonicalize_plain(&moved).unwrap();

            let id = "frozen-no-place-base-chat";
            save_chat(id, &moved.display().to_string());
            crate::infra::stores::chat_store::relocate(id, &moved.display().to_string(), "release").unwrap();
            // A snapshot with no place in it, as a row from before the field.
            crate::infra::stores::chat_store::set_frozen(id, &Frozen::default()).unwrap();

            let (_, measured, _) = next_folder_frame(Some(id), Some(&moved), ConversationMode::Agent, None, &[], None);
            assert!(
                measured.iter().any(|m| m.content.as_deref().is_some_and(|c| c.contains("(started from release)"))),
                "the base the turn names: {measured:?}"
            );
        });
    }

    /// The bridge holds a chat only until its row takes the snapshot: a long
    /// session must not keep every chat's first-turn files in memory.
    #[test]
    fn a_row_that_took_the_snapshot_leaves_the_bridge() {
        crate::testing::with_app_dir("frozen-bridge-drop", || {
            let now = temp_dir("frozen-bridge-drop-now");
            let now = now.display().to_string();

            // No row yet: the bridge is all there is.
            let first = frozen_for("frozen-bridge-drop-chat", Frozen::default());
            assert_eq!(bridged(), 1, "the turn before the first save is bridged");

            save_chat("frozen-bridge-drop-chat", &now);
            let second = frozen_for("frozen-bridge-drop-chat", Frozen::default());
            assert_eq!(second, first, "the same snapshot");
            assert_eq!(bridged(), 0, "the row has it now");
            assert_eq!(frozen_known("frozen-bridge-drop-chat"), Some(first), "and reads it back");
        });
    }

    /// The meter says the section the chat's prompt says: the servers its
    /// first turn had, even with no pool running to measure.
    #[test]
    fn the_meter_says_the_chat_s_own_mcp_section() {
        crate::testing::with_app_dir("frozen-mcp-meter", || {
            let now = temp_dir("frozen-mcp-meter-now");
            save_chat("frozen-mcp-chat", &now.display().to_string());
            let note = crate::domain::agents::mcp::ServerNote {
                server: "tracker".to_string(),
                instructions: Some("Find before you purge.".to_string()),
                deferred: 0,
                search_only: 0,
            };
            crate::infra::stores::chat_store::set_frozen(
                "frozen-mcp-chat",
                &Frozen { mcp: Some(vec![note.clone()]), ..Frozen::default() },
            )
            .unwrap();

            let says = |messages: &[crate::domain::llm::llm::LlmMessage], text: &str| {
                messages.iter().any(|m| m.content.as_deref().is_some_and(|c| c.contains(text)))
            };
            let (_, measured, _) = next_folder_frame(Some("frozen-mcp-chat"), Some(&now), ConversationMode::Agent, None, &[], None);
            assert!(says(&measured, "### tracker\n\nFind before you purge."), "the server the chat began with");
            // The very block the turn's own section is written with: the
            // meter and the request must not say two different things.
            let named = crate::domain::agents::mcp::with_live_counts(std::slice::from_ref(&note), &[]);
            let expected = crate::domain::agents::prompt::mcp_block(&crate::services::chat::llm_chat::rendered(&named, true)).expect("a section");
            assert!(measured.iter().any(|m| m.content.as_deref() == Some(expected.as_str())), "measured and sent say the same section");

            let (_, live, _) = next_folder_frame(None, Some(&now), ConversationMode::Agent, None, &[], None);
            assert!(!says(&live, "## MCP servers"), "no chat, no pool: no section");
        });
    }

    /// One saved row, so a stamp has somewhere to go.
    fn save_chat(id: &str, workspace: &str) {
        crate::infra::stores::chat_store::save(
            id,
            workspace,
            &[crate::domain::llm::llm::LlmMessage::user("hi")],
            &serde_json::json!([]),
            &[],
            None,
            None,
            None,
        )
        .unwrap();
    }

    /// Each turn reads the folder's git aliases, keeping what the session
    /// already allowed.
    #[test]
    fn a_turn_s_policy_carries_the_workspace_s_git_aliases() {
        let dir = temp_dir("cmd-git-aliases");
        git2::Repository::init(&dir).unwrap().config().unwrap().set_str("alias.pf", "push --force").unwrap();
        let mut base = ApprovalPolicy::default();
        base.always_allowed.insert(ToolName::RunCommand);

        let policy = with_git_aliases(base, &dir);
        assert_eq!(policy.git_aliases.get("pf").map(String::as_str), Some("push --force"));
        assert!(policy.always_allowed.contains(&ToolName::RunCommand));
    }
}

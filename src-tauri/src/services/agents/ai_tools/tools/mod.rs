//! The tool boundary: one dispatcher, one place a call becomes an effect.
//!
//! Every call routes through [`execute_tool`], which is why permission
//! checking, logging and redaction each have exactly one site rather than one
//! per tool. Adding a tool is a variant in `ToolCall`, a variant in
//! `ToolResult`, a module here, an arm below, and a row in [`DEFINITIONS`] —
//! plus the places outside this module AGENTS.md lists, each held by the
//! compiler or a test.
//!
//! A tool's schema lives in its own module, beside the code that runs it. The
//! pair being one file is the point: a field added to an args struct without a
//! matching schema entry is a bug the model can never report, because it is
//! never told the field exists.
//!
//! `reads` and `todos` are the caller's, not this module's. It lives
//! here rather than inside the executor for the same reason the turn's todo
//! list does: the executor stays stateless, and the state survives an approval
//! pause. Alfa Atlas also threads dependencies through here; those arrive with
//! the tool that needs them.

use crate::domain::llm::llm::LlmToolDefinition;
use crate::domain::chat::tools::{
    ReadFiles, Task, ToolCall, ToolDeps, ToolError, ToolName, ToolResult, ToolScope,
};

pub mod board;
pub mod calendar_day;
mod mail;
pub mod present;
pub mod deepseek;
pub mod delete;
pub mod delete_directory;
pub mod edit_file;
pub mod explore;
pub mod review;
pub mod git;
pub mod grep;
pub mod http_read_request;
pub mod http_environment;
pub mod http_save_request;
pub mod http_draft_script;
pub mod http_send;
pub mod mongo;
pub mod kafka;
pub mod kafka_produce;
pub mod pull_request_create;
pub mod pull_request_status;
pub mod cluster;
pub mod runbook;
pub mod guide;
pub mod list_files;
pub mod move_path;
pub mod remember;
pub mod offer;
pub mod report_finding;
pub mod todo;
pub mod write_file;
pub mod read_file;
pub mod run_command;
pub mod semantic_search;
pub mod skill;
pub mod write_plan;
pub mod mcp;
pub mod process;
pub mod terminal;
pub mod web_fetch;
pub mod web_search;
pub mod tool_search;
pub mod call_tool;

/// The fresh-read check and its write are one operation between the app's own
/// sessions. One process-wide lock avoids a canonical-path lock registry for a
/// short critical section; external processes still need the hash check because
/// they do not share this lock.
fn file_mutation_lock() -> std::sync::MutexGuard<'static, ()> {
    static WRITE: std::sync::Mutex<()> = std::sync::Mutex::new(());
    WRITE.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// One row: a tool and the function that builds its schema.
type ToolDefinitionRow = (ToolName, fn() -> LlmToolDefinition);

/// Every tool the model is told about, in the order it is shown them.
///
/// Paired with [`ToolName`] rather than listed as bare schemas so the coverage
/// test can be exact: a tool that exists but is never advertised is one the
/// model can only reach by guessing its name.
const DEFINITIONS: &[ToolDefinitionRow] = &[
    (ToolName::SemanticSearch, semantic_search::definition),
    (ToolName::ListFiles, list_files::definition),
    (ToolName::ReadFile, read_file::definition),
    (ToolName::Grep, grep::definition),
    (ToolName::GitStatus, git::status_definition),
    (ToolName::GitDiff, git::diff_definition),
    (ToolName::GitBlame, git::blame_definition),
    (ToolName::GitLog, git::log_definition),
    (ToolName::WriteFile, write_file::definition),
    (ToolName::EditFile, edit_file::definition),
    (ToolName::Delete, delete::definition),
    (ToolName::Move, move_path::definition),
    (ToolName::WritePlan, write_plan::definition),
    (ToolName::ReportFinding, report_finding::definition),
    (ToolName::Offer, offer::definition),
    (ToolName::Explore, explore::definition),
    (ToolName::Review, review::definition),
    (ToolName::Remember, remember::definition),
    (ToolName::Todo, todo::definition),
    (ToolName::RunCommand, run_command::definition),
    (ToolName::Skill, skill::definition),
    (ToolName::ReadOutput, process::read_definition),
    (ToolName::StopProcess, process::stop_definition),
    (ToolName::ReadTerminal, terminal::read_definition),
    (ToolName::KubeList, cluster::list_definition),
    (ToolName::KubeGet, cluster::get_definition),
    (ToolName::KubeEvents, cluster::events_definition),
    (ToolName::KubeLogs, cluster::logs_definition),
    (ToolName::KubeTop, cluster::top_definition),
    (ToolName::KubeFieldHistory, cluster::field_history_definition),
    (ToolName::KubeDiagnose, cluster::diagnose_definition),
    (ToolName::KubeWaitRollout, cluster::wait_rollout_definition),
    (ToolName::KubeProbe, cluster::probe_definition),
    (ToolName::KubeRunbook, runbook::definition),
    (ToolName::StyleGuide, guide::definition),
    (ToolName::KubeScale, cluster::scale_definition),
    (ToolName::KubeUndo, cluster::undo_definition),
    (ToolName::KubeSuspend, cluster::suspend_definition),
    (ToolName::KubeRolloutRestart, cluster::rollout_restart_definition),
    (ToolName::KubeRolloutUndo, cluster::rollout_undo_definition),
    (ToolName::KubeApply, cluster::apply_definition),
    (ToolName::KubeDelete, cluster::delete_definition),
    (ToolName::WebSearch, web_search::definition),
    (ToolName::WebFetch, web_fetch::definition),
    (ToolName::DeepseekSearch, deepseek::search_definition),
    (ToolName::DeepseekFetch, deepseek::fetch_definition),
    (ToolName::Board, board::definition),
    (ToolName::CalendarDay, calendar_day::definition),
    (ToolName::MailInbox, mail::inbox_definition),
    (ToolName::MailRead, mail::read_definition),
    (ToolName::Mongo, mongo::definition),
    (ToolName::Kafka, kafka::definition),
    (ToolName::KafkaProduce, kafka_produce::definition),
    (ToolName::HttpEnvironment, http_environment::definition),
    (ToolName::HttpSend, http_send::definition),
    (ToolName::HttpReadRequest, http_read_request::definition),
    (ToolName::HttpSaveRequest, http_save_request::definition),
    (ToolName::HttpDraftScript, http_draft_script::definition),
    (ToolName::PullRequestStatus, pull_request_status::definition),
    (ToolName::PullRequestCreate, pull_request_create::definition),
    (ToolName::Present, present::definition),
    (ToolName::ToolSearch, tool_search::definition),
];

pub(crate) mod compact_descriptions;

/// Every tool the model can be offered. No filtering argument: what a turn
/// actually offers — by mode or role, web search and features — is a filter
/// on this list (`llm_chat::tool_definitions_for`, `tool_definitions_for_role`),
/// not a second list.
pub fn tool_definitions() -> Vec<LlmToolDefinition> {
    DEFINITIONS.iter().map(|(_, build)| closed(build())).collect()
}

/// One tool's definition, built on demand — for the check of a call, which
/// needs only the one being made.
pub fn definition_of(tool: ToolName) -> Option<LlmToolDefinition> {
    DEFINITIONS.iter().find(|(name, _)| *name == tool).map(|(_, build)| closed(build()))
}

/// Every schema is closed — at every level of object, not only the root: a
/// typo inside `editFile.edits[]` is the same silence as one at the top. One
/// place, so a new tool cannot forget it; a definition that names
/// `additionalProperties` itself keeps its own. A definition that does not
/// come from `DEFINITIONS` — a variant of one, as `runCommand` has for a turn
/// without background processes — asks for it itself.
pub(super) fn closed(mut definition: LlmToolDefinition) -> LlmToolDefinition {
    #[cfg(test)]
    if definition.name == "runCommand" {
        super::command_experiment::VARIANT.get().apply(&mut definition);
    }
    close(&mut definition.parameters);
    #[cfg(test)]
    if compact_descriptions::COMPACT.get() && !crate::domain::chat::conversation_mode::ToolProfile::integrated() {
        compact_descriptions::apply(&mut definition);
    }
    definition
}

fn close(schema: &mut serde_json::Value) {
    let Some(object) = schema.as_object_mut() else { return };
    let object_schema = object.get("type").and_then(|t| t.as_str()) == Some("object") || object.contains_key("properties");
    if object_schema {
        object.entry("additionalProperties").or_insert(serde_json::Value::Bool(false));
    }
    for key in ["properties", "$defs", "definitions", "patternProperties"] {
        if let Some(map) = object.get_mut(key).and_then(|v| v.as_object_mut()) {
            for subschema in map.values_mut() {
                close(subschema);
            }
        }
    }
    for key in ["items", "not"] {
        if let Some(subschema) = object.get_mut(key) {
            close(subschema);
        }
    }
    for key in ["anyOf", "oneOf", "allOf", "prefixItems"] {
        if let Some(list) = object.get_mut(key).and_then(|v| v.as_array_mut()) {
            for subschema in list {
                close(subschema);
            }
        }
    }
}

pub fn execute_tool(
    scope: &ToolScope,
    call: &ToolCall,
    reads: &mut ReadFiles,
    todos: &mut Vec<Task>,
    deps: &ToolDeps,
) -> Result<ToolResult, ToolError> {
    dispatch(Some(scope), call, reads, todos, deps)
}

/// The one `match` every tool is a branch of. `scope` is `None` in Chat mode,
/// which has no folder: a tool that needs one says so rather than being handed
/// a folder that does not exist — the chat's preflight has already refused it.
pub fn dispatch(
    scope: Option<&ToolScope>,
    call: &ToolCall,
    reads: &mut ReadFiles,
    todos: &mut Vec<Task>,
    deps: &ToolDeps,
) -> Result<ToolResult, ToolError> {
    let folder = || scope.ok_or_else(|| ToolError::NoFolder(call.name().wire_name().to_string()));
    match call {
        ToolCall::ReadFile(args) => read_file::read_file(folder()?, args, reads),
        ToolCall::Grep(args) => grep::grep(folder()?, args),
        ToolCall::ListFiles(args) => list_files::list_files(folder()?, args),
        ToolCall::WriteFile(args) => write_file::write_file(folder()?, args, reads),
        ToolCall::EditFile(args) => edit_file::edit_file(folder()?, args, reads),
        ToolCall::Delete(args) => delete::delete(folder()?, args, reads),
        ToolCall::Move(args) => move_path::move_path(folder()?, args, reads),
        ToolCall::Todo(args) => todo::todo(todos, args),
        ToolCall::GitStatus => git::git_status(folder()?),
        ToolCall::GitDiff(args) => git::git_diff(folder()?, args),
        ToolCall::GitBlame(args) => git::git_blame(folder()?, args),
        ToolCall::GitLog(args) => git::git_log(folder()?, args),
        ToolCall::RunCommand(request) => run_command::run_command(folder()?, request, deps),
        ToolCall::SemanticSearch(args) => semantic_search::semantic_search(args, deps),
        ToolCall::Skill(args) => skill::skill(args, deps),
        ToolCall::WritePlan(args) => write_plan::write_plan(args),
        ToolCall::ReportFinding(args) => report_finding::report_finding(args, deps),
        ToolCall::Offer(args) => offer::offer(folder()?, args, deps),
        ToolCall::Explore(args) => explore::explore(args, deps),
        ToolCall::Review(args) => review::review(args, deps),
        ToolCall::Remember(args) => remember::remember(folder()?, args, deps),
        ToolCall::ReadOutput(args) => process::read_output(args, deps),
        ToolCall::StopProcess(args) => process::stop_process(args, deps),
        ToolCall::ReadTerminal(args) => terminal::read_terminal(args, deps),
        ToolCall::Mcp(args) => mcp::mcp(args, deps),
        ToolCall::WebSearch(args) => web_search::web_search(args, deps),
        ToolCall::WebFetch(args) => web_fetch::web_fetch(args, deps),
        ToolCall::DeepseekSearch(args) => deepseek::deepseek_search(args, deps),
        ToolCall::DeepseekFetch(args) => deepseek::deepseek_fetch(args, deps),
        ToolCall::MailInbox(args) => mail::inbox(args, deps),
        ToolCall::MailRead(args) => mail::read(args, deps),
        ToolCall::CalendarDay(args) => calendar_day::read(args, deps),
        ToolCall::Board(args) => board::board(args, deps),
        ToolCall::Mongo(args) => mongo::mongo(args, deps),
        ToolCall::Kafka(args) => kafka::kafka(args, deps),
        ToolCall::KafkaProduce(args) => kafka_produce::kafka_produce(args, deps),
        ToolCall::HttpEnvironment(args) => http_environment::http_environment(args, deps),
        ToolCall::HttpSend(args) => http_send::http_send(args, deps),
        ToolCall::HttpReadRequest(args) => http_read_request::http_read_request(args, deps),
        ToolCall::HttpSaveRequest(args) => http_save_request::http_save_request(args, deps),
        ToolCall::HttpDraftScript(args) => http_draft_script::http_draft_script(args, deps),
        ToolCall::PullRequestStatus(args) => pull_request_status::pull_request_status(folder()?, args, deps),
        ToolCall::PullRequestCreate(args) => pull_request_create::pull_request_create(folder()?, args, deps),
        ToolCall::Present(args) => present::present(folder()?, args),
        ToolCall::ToolSearch(args) => tool_search::tool_search(args, deps),
        ToolCall::KubeList(args) => cluster::kube_list(deps.kube, args),
        ToolCall::KubeGet(args) => cluster::kube_get(deps.kube, args),
        ToolCall::KubeEvents(args) => cluster::kube_events(deps.kube, args),
        ToolCall::KubeLogs(args) => cluster::kube_logs(deps.kube, args),
        ToolCall::KubeTop(args) => cluster::kube_top(deps.kube, args),
        ToolCall::KubeFieldHistory(args) => cluster::kube_field_history(deps.kube, args),
        ToolCall::KubeDiagnose(args) => cluster::kube_diagnose(deps.kube, args),
        ToolCall::KubeWaitRollout(args) => cluster::kube_wait_rollout(deps.kube, deps.cancelled, args),
        ToolCall::KubeProbe(args) => cluster::kube_probe(deps.kube, args),
        ToolCall::KubeRunbook(args) => runbook::kube_runbook(args, deps),
        ToolCall::StyleGuide(args) => guide::style_guide(args, deps),
        ToolCall::KubeScale(_)
        | ToolCall::KubeUndo(_)
        | ToolCall::KubeSuspend(_)
        | ToolCall::KubeRolloutRestart(_)
        | ToolCall::KubeRolloutUndo(_)
        | ToolCall::KubeApply(_)
        | ToolCall::KubeDelete(_) => cluster::change(deps.kube, call),
    }
}

#[cfg(test)]
mod definition_tests {
    use super::*;
    use crate::domain::llm::llm::LlmToolCall;
    use crate::domain::chat::tools::WebSearchArgs;
    use crate::domain::chat::tools::{
        DeleteArgs, EditFileArgs, FileEdit, GitBlameArgs, GitDiffArgs, GitLogArgs,
        GrepArgs, ListFilesArgs, MoveArgs, ReadFileArgs, SemanticSearchArgs, SkillArgs, TodoArgs, WritePlanArgs, TodoUpdateStatus,
        WriteFileArgs,
        ProcessArgs, ReadOutputArgs, ReadTerminalArgs,
        KubeDiagnoseArgs, KubeWaitRolloutArgs, KubeProbeArgs, KubeRunbookArgs, StyleGuideArgs, KubeEventsArgs, KubeApplyArgs, KubeDeleteArgs, KubeRolloutRestartArgs, KubeRolloutUndoArgs, KubeScaleArgs, KubeSuspendArgs, KubeUndoArgs, KubeFieldHistoryArgs, KubeGetArgs, KubeListArgs, KubeLogsArgs, KubeTopArgs,
    };
    use crate::services::agents::ai_tools::parse::parse_tool_call;
    use std::collections::BTreeSet;

    /// Every tool with a schema of its own. MCP tools are described by their
    /// servers, at run time — see `domain::agents::mcp::McpTools::definitions`.
    fn built_in() -> impl Iterator<Item = ToolName> {
        ToolName::ALL.iter().copied().filter(|t| *t != ToolName::Mcp)
    }

    fn definition_of(tool: ToolName) -> LlmToolDefinition {
        let (_, build) = DEFINITIONS
            .iter()
            .find(|(name, _)| *name == tool)
            .unwrap_or_else(|| panic!("{tool:?} is not advertised to the model"));
        build()
    }

    fn properties(tool: ToolName) -> BTreeSet<String> {
        definition_of(tool).parameters["properties"]
            .as_object()
            .expect("an object schema")
            .keys()
            .cloned()
            .collect()
    }

    /// The argument names the code actually accepts, read off a fully
    /// populated call rather than restated by hand — a field added to an args
    /// struct shows up here on its own.
    fn accepted_arguments(calls: &[ToolCall]) -> BTreeSet<String> {
        calls
            .iter()
            .flat_map(|call| {
                serde_json::to_value(call).expect("a call serializes")["args"]
                    .as_object()
                    .map(|args| args.keys().cloned().collect::<Vec<_>>())
                    .unwrap_or_default()
            })
            .collect()
    }

    /// One row per tool: the smallest call the model could send, and calls
    /// populating every field the tool takes.
    fn sample_calls(tool: ToolName) -> (&'static str, Vec<ToolCall>) {
        let path = || "a.rs".to_string();
        match tool {
            ToolName::ReadFile => (
                r#"{"path":"a.rs"}"#,
                vec![ToolCall::ReadFile(ReadFileArgs {
                    path: path(),
                    paths: Some(vec!["b.rs".to_string()]),
                    start_line: Some(1),
                    end_line: Some(9),
                    outline: Some(false),
                })],
            ),
            ToolName::Grep => (
                r#"{"pattern":"fn main"}"#,
                vec![ToolCall::Grep(GrepArgs {
                    pattern: "fn main".to_string(),
                    path: Some("src".to_string()),
                    glob: Some("*.rs".to_string()),
                    exclude: Some("src/docs/**".to_string()),
                    case_insensitive: Some(true),
                    max_results: Some(20),
                    context_lines: Some(2),
                    files_only: Some(true),
                    literal: Some(true),
                })],
            ),
            ToolName::ListFiles => (
                "{}",
                vec![ToolCall::ListFiles(ListFilesArgs {
                    path: Some("src".to_string()),
                    depth: Some(2),
                    pattern: Some("*.rs".to_string()),
                })],
            ),
            ToolName::WriteFile => (
                r#"{"path":"a.rs","content":"x"}"#,
                vec![ToolCall::WriteFile(WriteFileArgs {
                    path: path(),
                    content: "x".to_string(),
                })],
            ),
            ToolName::EditFile => (
                r#"{"path":"a.rs","edits":[{"old":"a","new":"b"}]}"#,
                vec![ToolCall::EditFile(EditFileArgs {
                    path: path(),
                    edits: vec![FileEdit {
                        old: "a".to_string(),
                        new: "b".to_string(),
                    }],
                })],
            ),
            ToolName::Delete => (
                r#"{"path":"src","recursive":true}"#,
                vec![ToolCall::Delete(DeleteArgs {
                    path: path(),
                    recursive: Some(true),
                })],
            ),
            ToolName::Move => (
                r#"{"path":"a.rs","newPath":"b.rs"}"#,
                vec![ToolCall::Move(MoveArgs {
                    path: path(),
                    new_path: "b.rs".to_string(),
                })],
            ),
            ToolName::Todo => (
                r#"{"op":"write","tasks":["do the thing"]}"#,
                // Both operations, because the schema describes the union of
                // their fields under one `op`.
                vec![
                    ToolCall::Todo(TodoArgs::Write {
                        tasks: vec!["do the thing".to_string()],
                    }),
                    ToolCall::Todo(TodoArgs::Update {
                        id: Some("t1".to_string()),
                        ids: vec!["t2".to_string()],
                        status: Some(TodoUpdateStatus::Completed),
                        note: Some("done".to_string()),
                    }),
                ],
            ),
            ToolName::GitStatus => ("{}", vec![ToolCall::GitStatus]),
            ToolName::GitDiff => (
                r#"{"path":"a.rs"}"#,
                vec![ToolCall::GitDiff(GitDiffArgs {
                    path: path(),
                    scope: Some("staged".to_string()),
                    commit: Some("HEAD~1".to_string()),
                    stat: None,
                })],
            ),
            ToolName::RunCommand => (
                r#"{"command":"cargo test"}"#,
                vec![ToolCall::RunCommand(crate::domain::chat::command_exec::CommandRequest {
                    command: "cargo test".to_string(),
                    description: Some("run the crate's tests".to_string()),
                    cwd: Some("crate".to_string()),
                    timeout_seconds: Some(30),
                    background: Some(true),
                    original_command: None,
                    raw: Some(true),
                })],
            ),
            ToolName::SemanticSearch => (
                r#"{"query":"where the index is kept current"}"#,
                vec![ToolCall::SemanticSearch(SemanticSearchArgs {
                    query: "where the index is kept current".to_string(),
                    fts: Some(vec!["sync".to_string()]),
                    queries: Some(vec!["how the index stays in step with the files".to_string()]),
                    top_k: Some(5),
                    preview: Some(true),
                    include_docs: Some(true),
                    glob: Some("src/**".to_string()),
                    exclude: Some("**/generated/**".to_string()),
                })],
            ),
            ToolName::WritePlan => (
                r##"{"content":"# Fix"}"##,
                vec![ToolCall::WritePlan(WritePlanArgs { content: "# Fix".to_string() })],
            ),
            ToolName::ReportFinding => (
                r#"{"path":"a.rs","existingCode":"x","title":"t","body":"b","severity":"high","category":"bug"}"#,
                vec![ToolCall::ReportFinding(crate::domain::chat::review::FindingArgs {
                    path: path(),
                    existing_code: "x".to_string(),
                    title: "t".to_string(),
                    body: "b".to_string(),
                    severity: Some(crate::domain::chat::review::Severity::High),
                    category: Some(crate::domain::chat::review::Category::Bug),
                    suggestion: Some("y".to_string()),
                })],
            ),
            ToolName::Offer => (
                r#"{"kind":"commit","reason":"the counter"}"#,
                vec![ToolCall::Offer(crate::domain::chat::tools::OfferArgs {
                    kind: crate::domain::chat::tools::OfferKind::Commit,
                    reason: "the counter".to_string(),
                    text: String::new(),
                    base: None,
                })],
            ),
            ToolName::Explore => (
                r#"{"task":"where is X"}"#,
                vec![ToolCall::Explore(crate::domain::chat::tools::ExploreArgs { task: "where is X".to_string(), fork: false, background: false })],
            ),
            ToolName::Review => (
                r#"{"from":"main","focus":"the loader"}"#,
                vec![ToolCall::Review(crate::domain::chat::tools::ReviewArgs {
                    from: Some("main".to_string()),
                    to: Some("abc1234".to_string()),
                    focus: Some("the loader".to_string()),
                })],
            ),
            ToolName::Remember => (
                r#"{"fact":"bench needs --release"}"#,
                vec![ToolCall::Remember(crate::domain::chat::tools::RememberArgs { fact: "bench needs --release".to_string() })],
            ),
            ToolName::Skill => (
                r#"{"name":"release"}"#,
                vec![ToolCall::Skill(SkillArgs {
                    name: "release".to_string(),
                    path: Some("checklist.md".to_string()),
                })],
            ),
            ToolName::GitBlame => (
                r#"{"path":"a.rs"}"#,
                vec![ToolCall::GitBlame(GitBlameArgs {
                    path: path(),
                    start_line: Some(1),
                    end_line: Some(9),
                })],
            ),
            ToolName::GitLog => (
                r#"{"path":"a.rs","limit":5,"query":"fix"}"#,
                vec![ToolCall::GitLog(GitLogArgs {
                    path: Some(path()),
                    limit: Some(5),
                    query: Some("fix".to_string()),
                })],
            ),
            ToolName::ReadOutput => (r#"{"id":1,"waitSeconds":5}"#, vec![ToolCall::ReadOutput(ReadOutputArgs { id: Some(1), wait_seconds: Some(5) })]),
            ToolName::StopProcess => (r#"{"id":1}"#, vec![ToolCall::StopProcess(ProcessArgs { id: Some(1) })]),
            ToolName::ReadTerminal => (
                r#"{"id":"2","lines":40}"#,
                vec![ToolCall::ReadTerminal(ReadTerminalArgs { id: Some(2), lines: Some(40) })],
            ),
            ToolName::KubeList => (
                r#"{"kind":"pods"}"#,
                vec![ToolCall::KubeList(KubeListArgs {
                    kind: "pods".into(),
                    namespace: Some("orders".into()),
                    label_selector: Some("app=api".into()),
                    field_selector: Some("status.phase=Running".into()),
                    fields: Some(vec!["spec.nodeName".into()]),
                    limit: Some(50),
                    continue_token: Some("token".into()),
                })],
            ),
            ToolName::KubeGet => (
                r#"{"kind":"Deployment","name":"api"}"#,
                vec![ToolCall::KubeGet(KubeGetArgs {
                    kind: "Deployment".into(),
                    name: "api".into(),
                    namespace: Some("orders".into()),
                    sections: Some(vec!["spec".into()]),
                })],
            ),
            ToolName::KubeEvents => (
                "{}",
                vec![ToolCall::KubeEvents(KubeEventsArgs {
                    namespace: Some("orders".into()),
                    kind: Some("Pod".into()),
                    name: Some("api-1".into()),
                    warnings_only: Some(true),
                })],
            ),
            ToolName::KubeLogs => (
                r#"{"pod":"api-1"}"#,
                vec![ToolCall::KubeLogs(KubeLogsArgs {
                    pod: Some("api-1".into()),
                    kind: Some("Deployment".into()),
                    name: Some("api".into()),
                    label_selector: Some("app=api".into()),
                    namespace: Some("orders".into()),
                    container: Some("app".into()),
                    previous: Some(true),
                    tail: Some(100),
                    since: Some("10m".into()),
                    grep: Some("error".into()),
                })],
            ),
            ToolName::KubeTop => (
                r#"{"kind":"pods"}"#,
                vec![ToolCall::KubeTop(KubeTopArgs { kind: "pods".into(), namespace: Some("orders".into()) })],
            ),
            ToolName::KubeFieldHistory => (
                r#"{"kind":"Service","name":"api"}"#,
                vec![ToolCall::KubeFieldHistory(KubeFieldHistoryArgs {
                    kind: "Service".into(),
                    name: "api".into(),
                    namespace: Some("orders".into()),
                    paths: Some(vec!["metadata.annotations".into()]),
                })],
            ),
            ToolName::KubeDiagnose => (
                r#"{"kind":"Deployment","name":"api"}"#,
                vec![ToolCall::KubeDiagnose(KubeDiagnoseArgs {
                    kind: "Deployment".into(),
                    name: "api".into(),
                    namespace: Some("orders".into()),
                })],
            ),
            ToolName::KubeWaitRollout => (
                r#"{"kind":"Deployment","name":"api","timeoutSeconds":60}"#,
                vec![ToolCall::KubeWaitRollout(KubeWaitRolloutArgs { kind: "Deployment".into(), name: "api".into(), timeout_seconds: Some(60) })],
            ),
            ToolName::KubeProbe => (
                r#"{"kind":"Deployment","name":"api","target":"http://orders:8080/health"}"#,
                vec![ToolCall::KubeProbe(KubeProbeArgs { kind: "Deployment".into(), name: "api".into(), container: Some("app".into()), target: "db:5432".into() })],
            ),
            ToolName::KubeRunbook => (r#"{"name":"pending"}"#, vec![ToolCall::KubeRunbook(KubeRunbookArgs { name: "pending".into() })]),
            ToolName::StyleGuide => (r#"{"name":"landing"}"#, vec![ToolCall::StyleGuide(StyleGuideArgs { name: "landing".into() })]),
            ToolName::KubeScale => (
                r#"{"kind":"Deployment","name":"api","replicas":0}"#,
                vec![ToolCall::KubeScale(KubeScaleArgs { kind: "Deployment".into(), name: "api".into(), replicas: Some(0), ..Default::default() })],
            ),
            ToolName::KubeUndo => (
                r#"{"changeId":"kc-1a2b3c4d"}"#,
                vec![ToolCall::KubeUndo(KubeUndoArgs { change_id: "kc-1a2b3c4d".into() })],
            ),
            ToolName::KubeSuspend => (
                r#"{"kind":"CronJob","name":"report","suspend":"true"}"#,
                vec![ToolCall::KubeSuspend(KubeSuspendArgs { kind: "CronJob".into(), name: "report".into(), suspend: Some(true) })],
            ),
            ToolName::KubeRolloutRestart => (
                r#"{"kind":"Deployment","name":"api"}"#,
                vec![ToolCall::KubeRolloutRestart(KubeRolloutRestartArgs { kind: "Deployment".into(), name: "api".into() })],
            ),
            ToolName::KubeRolloutUndo => (
                r#"{"kind":"Deployment","name":"api","toRevision":3}"#,
                vec![ToolCall::KubeRolloutUndo(KubeRolloutUndoArgs { kind: "Deployment".into(), name: "api".into(), to_revision: Some(3) })],
            ),
            ToolName::KubeApply => (
                r#"{"manifest":"kind: ConfigMap"}"#,
                vec![ToolCall::KubeApply(KubeApplyArgs { manifest: "kind: ConfigMap".into() })],
            ),
            ToolName::KubeDelete => (
                r#"{"kind":"ConfigMap","name":"flags"}"#,
                vec![ToolCall::KubeDelete(KubeDeleteArgs { kind: "ConfigMap".into(), name: "flags".into(), ..Default::default() })],
            ),
            ToolName::WebSearch => (
                r#"{"query":"tokio release"}"#,
                vec![ToolCall::WebSearch(WebSearchArgs {
                    query: "tokio release".into(),
                    max_results: Some(3),
                    time_range: Some(crate::domain::pages::web_search::TimeRange::Month),
                })],
            ),
            ToolName::WebFetch => (
                r#"{"url":"https://tokio.rs"}"#,
                vec![ToolCall::WebFetch(crate::domain::chat::tools::WebFetchArgs {
                    url: "https://tokio.rs".into(),
                    query: Some("release".into()),
                })],
            ),
            ToolName::DeepseekSearch => (
                r#"{"query":"v4 site:github.com"}"#,
                vec![ToolCall::DeepseekSearch(crate::domain::chat::tools::DeepseekSearchArgs {
                    query: "v4 site:github.com".into(),
                    max_results: Some(3),
                })],
            ),
            ToolName::DeepseekFetch => (
                r#"{"url":"https://tokio.rs"}"#,
                vec![ToolCall::DeepseekFetch(crate::domain::chat::tools::WebFetchArgs {
                    url: "https://tokio.rs".into(),
                    query: Some("release".into()),
                })],
            ),
            ToolName::MailInbox => ("{}", vec![ToolCall::MailInbox(crate::domain::chat::tools::MailInboxArgs { all_folders: Some(true), query: Some("project".into()), unread_only: Some(true) })]),
            ToolName::MailRead => (r#"{"id":"one"}"#, vec![ToolCall::MailRead(crate::domain::chat::tools::MailReadArgs { thread: Some(true), id: "two".into() })]),
            ToolName::CalendarDay => (
                r#"{"date":"2026-12-30"}"#,
                vec![ToolCall::CalendarDay(crate::domain::chat::tools::CalendarDayArgs {
                    date: chrono::NaiveDate::from_ymd_opt(2026, 12, 30).unwrap(),
                })],
            ),
            ToolName::Board => (
                r#"{"op":"list"}"#,
                vec![ToolCall::Board(crate::domain::chat::tools::BoardArgs {
                    op: crate::domain::chat::tools::BoardOp::Move,
                    title: Some("file the request".into()),
                    note: Some("wlbuh".into()),
                    id: Some("c1".into()),
                    column: Some(crate::domain::pages::board::Column::Done),
                    due: None,
                })],
            ),
            ToolName::HttpEnvironment => (
                r#"{}"#,
                vec![ToolCall::HttpEnvironment(crate::domain::chat::tools::HttpEnvironmentArgs { environment: Some("Stage".into()) })],
            ),
            ToolName::HttpSend => (
                r#"{"request":"r1"}"#,
                vec![ToolCall::HttpSend(crate::domain::chat::tools::HttpSendArgs {
                    request: "r1".into(),
                    environment: Some("Stage".into()),
                    method: Some("GET".into()),
                    path: Some("/orders".into()),
                    query: Some("id=1".into()),
                    headers: Some([("Authorization".to_string(), Some("Bearer {{token}}".to_string()))].into()),
                    body: None,
                    auth: Some("none".into()),
                    variables: Some([("id".to_string(), serde_json::json!("1"))].into()),
                    show_headers: Some(true),
                })],
            ),
            ToolName::HttpReadRequest => (
                r#"{"request":"r1"}"#,
                vec![ToolCall::HttpReadRequest(crate::domain::chat::tools::HttpReadRequestArgs { request: "r1".into(), environment: Some("Stage".into()) })],
            ),
            ToolName::HttpSaveRequest => (
                r#"{"from":"r1","name":"No auth"}"#,
                vec![ToolCall::HttpSaveRequest(crate::domain::chat::tools::HttpSaveRequestArgs {
                    from: "r1".into(),
                    name: "No auth".into(),
                    folder: Some("Cases".into()),
                    environment: Some("Stage".into()),
                    method: Some("POST".into()),
                    path: Some("/orders".into()),
                    query: Some("id=1".into()),
                    headers: Some([("X-Id".to_string(), None)].into()),
                    body: Some("{}".into()),
                    auth: Some("none".into()),
                })],
            ),
            ToolName::HttpDraftScript => (
                r#"{"request":"r1","listen":"test","code":"pm.test('ok', () => {});"}"#,
                vec![ToolCall::HttpDraftScript(crate::domain::chat::tools::HttpDraftScriptArgs {
                    request: "r1".into(),
                    listen: "test".into(),
                    code: "pm.test('ok', () => {});".into(),
                    environment: Some("Stage".into()),
                    exchange: Some("e1".into()),
                    variables: Some([("id".to_string(), serde_json::json!("1"))].into()),
                })],
            ),
            ToolName::Mongo => (
                r#"{"op":"collections"}"#,
                vec![ToolCall::Mongo(crate::domain::chat::tools::MongoArgs {
                    op: crate::domain::chat::tools::MongoOp::Find,
                    connection: Some("Local".into()),
                    database: Some("shop".into()),
                    collection: Some("orders".into()),
                    name: Some("ord".into()),
                    filter: Some("{ paid: true }".into()),
                    projection: Some("{ total: 1 }".into()),
                    sort: Some("{ at: -1 }".into()),
                    pipeline: Some("[{ $limit: 1 }]".into()),
                    limit: Some(5),
                })],
            ),
            ToolName::PullRequestStatus => (
                r#"{"branch":"release/1.2"}"#,
                vec![ToolCall::PullRequestStatus(crate::domain::chat::tools::PullRequestStatusArgs { branch: Some("release/1.2".into()) })],
            ),
            ToolName::PullRequestCreate => (
                r#"{"title":"Fix it"}"#,
                vec![ToolCall::PullRequestCreate(crate::domain::chat::tools::PullRequestCreateArgs {
                    title: "Fix it".into(),
                    body: Some("Why.".into()),
                    target: Some("master".into()),
                    draft: Some(true),
                })],
            ),
            ToolName::Present => (
                r#"{"title":"Coffee shop"}"#,
                vec![
                    ToolCall::Present(crate::domain::chat::tools::PresentArgs {
                        id: Some("home".into()), path: None, title: "Coffee shop".into(),
                    }),
                    ToolCall::Present(crate::domain::chat::tools::PresentArgs {
                        path: Some("index.html".into()), id: None, title: "Coffee shop".into(),
                    }),
                ],
            ),
            ToolName::Kafka => (
                r#"{"op":"topic"}"#,
                vec![ToolCall::Kafka(crate::domain::chat::tools::KafkaArgs {
                    op: crate::domain::chat::tools::KafkaOp::Read,
                    connection: Some("Local".into()),
                    name: Some("ord".into()),
                    topic: Some("orders".into()),
                    partitions: Some(vec![0, 1]),
                    from: Some(812),
                    count: Some(20),
                    key: Some("user-1".into()),
                    seconds: Some(30),
                    id: Some("w-1".into()),
                    wait_seconds: Some(5),
                })],
            ),
            ToolName::KafkaProduce => (
                r#"{"topic":"orders"}"#,
                vec![ToolCall::KafkaProduce(crate::domain::chat::tools::KafkaProduceArgs {
                    connection: Some("Local".into()),
                    topic: Some("orders".into()),
                    partition: Some(1),
                    key: Some("user-1".into()),
                    value: Some("hello".into()),
                    headers: Some(vec![("source".into(), "agent".into())]),
                })],
            ),
            ToolName::ToolSearch => (
                r#"{"query":"create issue"}"#,
                vec![ToolCall::ToolSearch(crate::domain::chat::tools::ToolSearchArgs { query: "create issue".into(), limit: Some(3) })],
            ),
            ToolName::Mcp => unreachable!("an MCP tool's schema is its server's; see built_in()"),
        }
    }

    /// A tool that exists but is never advertised is one the model can only
    /// reach by guessing its name.
    #[test]
    fn every_tool_is_advertised_exactly_once() {
        let advertised: Vec<ToolName> = DEFINITIONS.iter().map(|(tool, _)| *tool).collect();
        for tool in built_in() {
            assert_eq!(
                advertised.iter().filter(|&&t| t == tool).count(),
                1,
                "{tool:?} must appear in DEFINITIONS exactly once"
            );
        }
        assert_eq!(advertised.len(), built_in().count());
    }

    /// A key no schema names is a mistake the model should read, not one
    /// serde ignores: every object in every schema names its
    /// `additionalProperties` — false by default, true where the parser
    /// deliberately ignores extras (a task's `{"title": …, "done": …}`).
    #[test]
    fn every_advertised_schema_is_closed() {
        fn check(schema: &serde_json::Value, tool: &str, path: &str) {
            let Some(object) = schema.as_object() else { return };
            let object_schema = object.get("type").and_then(|t| t.as_str()) == Some("object");
            if object_schema {
                assert!(
                    object.contains_key("additionalProperties"),
                    "{tool}{path} names no additionalProperties"
                );
            }
            for (key, subschema) in object.get("properties").and_then(|p| p.as_object()).into_iter().flatten() {
                check(subschema, tool, &format!("{path}.{key}"));
            }
            for (key, subschema) in object.get("$defs").and_then(|p| p.as_object()).into_iter().flatten() {
                check(subschema, tool, &format!("{path}.${key}"));
            }
            if let Some(items) = object.get("items") {
                check(items, tool, &format!("{path}[]"));
            }
            for key in ["anyOf", "oneOf", "allOf"] {
                for subschema in object.get(key).and_then(|v| v.as_array()).into_iter().flatten() {
                    check(subschema, tool, &format!("{path}.{key}"));
                }
            }
        }
        for definition in tool_definitions() {
            check(&definition.parameters, &definition.name, "");
        }
    }

    /// The name in the schema is the name the model will send, and the
    /// dispatcher matches on the wire name — a mismatch is a tool that can
    /// only ever answer "unknown tool".
    #[test]
    fn a_schema_is_named_by_its_wire_name() {
        for tool in built_in() {
            assert_eq!(definition_of(tool).name, tool.wire_name());
        }
        for definition in tool_definitions() {
            assert!(
                ToolName::from_wire_name(&definition.name).is_some(),
                "{} is advertised but unknown to the dispatcher",
                definition.name
            );
        }
    }

    /// The whole point of keeping the schema beside the implementation: an
    /// argument the code accepts but the schema never mentions is one the
    /// model cannot use, and a described argument the code ignores is a
    /// promise the tool does not keep.
    #[test]
    fn the_schema_and_the_arguments_describe_the_same_fields() {
        for tool in built_in() {
            let (_, samples) = sample_calls(tool);
            assert_eq!(
                properties(tool),
                accepted_arguments(&samples),
                "{tool:?}: the schema and the args struct disagree"
            );
        }
    }

    /// Nested arguments drift the same way, and are easier to forget.
    #[test]
    fn an_edits_entry_is_described_field_by_field() {
        let described: BTreeSet<String> = definition_of(ToolName::EditFile).parameters
            ["properties"]["edits"]["items"]["properties"]
            .as_object()
            .expect("edits items are an object schema")
            .keys()
            .cloned()
            .collect();
        let accepted: BTreeSet<String> = serde_json::to_value(FileEdit {
            old: "a".to_string(),
            new: "b".to_string(),
        })
        .unwrap()
        .as_object()
        .unwrap()
        .keys()
        .cloned()
        .collect();
        assert_eq!(described, accepted);
    }

    /// Everything the schema marks required must be enough on its own — a
    /// model that sends exactly what was asked for must not get a parse error.
    #[test]
    fn the_smallest_described_call_parses() {
        for tool in built_in() {
            let (minimal, _) = sample_calls(tool);
            let call = LlmToolCall {
                id: "call_1".to_string(),
                name: tool.wire_name().to_string(),
                arguments: minimal.to_string(),
            };
            let parsed = parse_tool_call(&call)
                .unwrap_or_else(|e| panic!("{tool:?}: the minimal call was refused: {e}"));
            assert_eq!(parsed.name(), tool);

            for required in definition_of(tool).parameters["required"]
                .as_array()
                .expect("a required list, even if empty")
            {
                let field = required.as_str().expect("a field name");
                let minimal: serde_json::Value = serde_json::from_str(minimal).unwrap();
                assert!(
                    minimal.get(field).is_some(),
                    "{tool:?}: {field} is required but the minimal call omits it"
                );
            }
        }
    }
}

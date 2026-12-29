//! Which tools a request offers, per mode, role and feature.

use super::*;

#[cfg(test)]
use crate::domain::chat::conversation_mode::BENCH_TOOLS;
use crate::domain::chat::conversation_mode::ToolProfile;

/// Agent always keeps the waiting set behind search, with direct MCP
/// tools up front. Other modes use the adaptive policy described below.
///
/// What this mode advertises. Leaving a tool out of the request is the half
/// of the gate the model can see; [`preflight_tool_call`] is the half it
/// cannot, and both are needed — a model that used `writeFile` earlier in a
/// conversation calls it again from memory when the mode narrows.
///
/// `tools`, `toolSearch` and `callTool` follow `docs/69-tool-call-wrapper.md`:
/// a tool that does not `loads_up_front` and a deferred server's tool are
/// declared up front while their schemas together fit
/// [`compaction::UP_FRONT_SHARE_PERCENT`] of the window and the whole list
/// stays within [`compaction::MAX_DECLARED_TOOLS`] — the search round costs
/// more than they save — and otherwise neither is declared: `toolSearch`
/// finds them, the schema comes back in its result, and `callTool` calls them
/// (decisions 2 and 9). A server of more than
/// [`crate::domain::agents::mcp::MAX_TOOLS_PER_SERVER`] tools waits for the search
/// either way, beside a set the rest of which may be declared (`docs/72-tool-count-cap.md`).
/// `history` is the conversation: one that has searched
/// stays in search mode, so the set never flips back under a cached prefix.
/// `web`: whether the agent's web search is on — off, `webSearch` and
/// `webFetch` are left out, as in a chat.
/// `features`: the ones the user has on — a tool of one that is off is left out.
pub(crate) fn tool_definitions_for(
    mode: ConversationMode,
    mcp: &McpTools,
    web: bool,
    features: &Features,
    history: &[LlmMessage],
    context_limit: Option<u32>,
) -> Vec<LlmToolDefinition> {
    let waiting = waiting_tools(mode, web, features);
    let up_front = up_front(mode, mcp, web, features, history, context_limit);
    // A big server's tools wait however the rest of the waiting set is
    // treated (`docs/72-tool-count-cap.md`): a conversation may declare what
    // fits up front and still need the search for that one.
    let searches = !up_front || mcp.has_search_only();
    let mut definitions: Vec<LlmToolDefinition> = tool_definitions()
        .into_iter()
        .filter(|definition| up_front || !waiting.iter().any(|w| w.name == definition.name))
        .chain(if up_front { mcp.definitions_with_deferred() } else { mcp.definitions() })
        .filter(|definition| {
            ToolName::from_wire_name(&definition.name).is_some_and(|tool| {
                offered_here(mode, web, features, tool) && (tool != ToolName::ToolSearch || searches)
            })
        })
        .map(|definition| match ToolName::from_wire_name(&definition.name) {
            // The search names the app's own waiting tools only: a server's
            // are the `SERVERS_CLAUSE`'s business, and its tools are never
            // "this app's own" (`docs/69-tool-call-wrapper.md`, CW-5 review).
            // Declared up front, the app's own wait for nothing and are not
            // named.
            Some(ToolName::ToolSearch) => {
                let named = if up_front { &[][..] } else { &waiting[..] };
                crate::services::agents::ai_tools::tools::tool_search::definition_for(named, mcp.has_deferred())
            }
            _ => definition,
        })
        .collect();
    if searches && offered_here(mode, web, features, ToolName::ToolSearch) {
        definitions.push(crate::services::agents::ai_tools::tools::call_tool::definition());
    }
    definitions
}

/// Whether `name` is one of the two wrappers a request declares beside the
/// waiting set it leaves behind the search (`docs/69-tool-call-wrapper.md`).
pub(crate) fn is_wrapper(name: &str) -> bool {
    name == crate::domain::agents::mcp::TOOL_SEARCH || name == crate::domain::chat::call_tool::CALL_TOOL
}

/// Whether the transcript shows a search: a wrapper call that ran, or a
/// summary that carries the discoveries snapshot. Calls that ran, not the
/// ones the model merely wrote: `with_calls` puts the answer into the history
/// before the gates, so a `callTool` of a name no tool has — refused, denied
/// at the card, or stopped — sits there with an error for a result; nor can a
/// wrapper the request did not declare run at all, since `with_calls` refuses
/// it (so a wrapper in `ran` was one the request offered).
fn searched(history: &[LlmMessage]) -> bool {
    let ran = compaction::calls_that_ran(history);
    history.iter().any(|message| {
        message.tool_calls.iter().any(|call| is_wrapper(&call.name) && ran.contains(call.id.as_str()))
            // A compacted conversation keeps its discoveries in the summary
            // (decision 10): that section is the search's mark as well, and
            // the mode must not flip back under the folded history. Only a
            // summary's own text counts — a result that quotes the header
            // (a file read, a grep hit) is not a search.
            || (message.role == LlmRole::User
                && message
                    .content
                    .as_deref()
                    .and_then(|text| text.strip_prefix(compaction::SUMMARY_PREFIX))
                    .is_some_and(|text| text.contains(compaction::DISCOVERED_TOOLS)))
    })
}

/// Whether this conversation declares its waiting set up front — the app's
/// own waiting tools and every deferred server's (`docs/69-tool-call-wrapper.md`,
/// decision 9): the schemas together fit the window's share, and the
/// conversation has not been in search mode before. All or nothing, and fixed
/// once the conversation has searched where the search was the only way in.
pub(crate) fn up_front(
    mode: ConversationMode,
    mcp: &McpTools,
    web: bool,
    features: &Features,
    history: &[LlmMessage],
    context_limit: Option<u32>,
) -> bool {
    if mode == ConversationMode::Agent && ToolProfile::current().deferred() {
        // Keep Direct MCP entries. Only the waiting set goes behind search.
        return false;
    }
    let mut waiting = waiting_tools(mode, web, features);
    waiting.extend(mcp.deferred_definitions());
    // Beside a server whose tools wait for the search whatever the mode
    // (`docs/72-tool-count-cap.md`, decision 4) the wrappers are declared with
    // the waiting set too, so a search there is ordinary work and says nothing
    // of the mode: counting it would hide the set it was just declared with
    // and rewrite the prompt cache for nothing (decisions 8 and 9). Without
    // such a server a wrapper could only have been offered in search mode — or
    // while a search-only server was still there, and its history keeps the
    // wrappers' names: losing the server leaves the ratchet in force, because
    // the request has to keep declaring what the history calls (decision 4).
    // The transcript cannot tell the two apart, and the provider's side is
    // not the place to find out.
    let searching = !mcp.has_search_only() && searched(history);
    !searching
        && compaction::declares_up_front(
            &waiting,
            declared_otherwise(mode, mcp, web, features),
            context_limit,
        )
}

/// What the request carries when the waiting set stays behind the search: the
/// tools of first need, the servers' direct ones, and the two wrappers a big
/// server brings along even beside a declared set. The count ceiling adds the
/// waiting set to it (`docs/72-tool-count-cap.md`).
fn declared_otherwise(mode: ConversationMode, mcp: &McpTools, web: bool, features: &Features) -> usize {
    let of_first_need = tool_definitions()
        .iter()
        .filter(|definition| {
            ToolName::from_wire_name(&definition.name).is_some_and(|tool| {
                tool != ToolName::ToolSearch && tool.loads_up_front() && offered_here(mode, web, features, tool)
            })
        })
        .count();
    // Without a big server `toolSearch` and `callTool` are declared only in the
    // other mode — the one the ceiling just refused — and counting them here
    // would refuse a set that fits. Beside one they are in the request either
    // way, and the ceiling has to see them.
    let wrappers = usize::from(mcp.has_search_only() && offered_here(mode, web, features, ToolName::ToolSearch)) * 2;
    of_first_need + mcp.direct_count() + wrappers
}

/// The servers the prompt names: when the waiting set is declared up front,
/// none of a server's tools is left for `toolSearch` to find — except a big
/// server's, which wait anyway (`docs/72-tool-count-cap.md`) — and the prompt
/// must not say otherwise (`docs/69-tool-call-wrapper.md`, CW-5 review).
pub(super) fn notes(turn: &Turn, history: &[LlmMessage]) -> Vec<crate::domain::agents::mcp::ServerNote> {
    // The servers the chat's prompt names are the ones its first turn had
    // (`docs/89-mcp-section-frozen.md`): connecting one mid-chat must not
    // rewrite the prefix the provider has cached. What it says about reaching
    // them follows this round's mode — the tools array follows it too.
    let named = match turn.frozen.and_then(|frozen| frozen.mcp.as_deref()) {
        Some(named) => named,
        None => turn.mcp.notes(),
    };
    // The names and the instructions are the chat's; how its tools are
    // reached is the live pool's word, as the tools array is.
    let listed = crate::domain::agents::mcp::with_live_counts(named, turn.mcp.notes());
    rendered(&listed, up_front_for(turn, history))
}

/// The same section over the servers as they are now — what the note about a
/// changed set says. Rendered for this round's mode as the prompt's own is,
/// so a flip of the mode moves both alike and is not news.
pub(super) fn live_notes(turn: &Turn, history: &[LlmMessage]) -> Vec<crate::domain::agents::mcp::ServerNote> {
    rendered(turn.mcp.notes(), up_front_for(turn, history))
}

/// Whether this round declares its waiting set up front — the question both
/// the section and the tools array answer the same way.
fn up_front_for(turn: &Turn, history: &[LlmMessage]) -> bool {
    match turn.place {
        Place::Folder { mode, web, .. } => up_front(mode, turn.mcp, web.is_some(), &turn.features, history, turn.session.context_limit),
        Place::Chat { .. } => false,
    }
}

/// `listed` as this round's mode says it: declared up front, only a big
/// server's tools are left for the search. The one place the rule is written
/// — the meter's frame says it the same way (`context_compaction::request_parts`).
pub(crate) fn rendered(listed: &[crate::domain::agents::mcp::ServerNote], up_front: bool) -> Vec<crate::domain::agents::mcp::ServerNote> {
    if !up_front {
        return listed.to_vec();
    }
    listed.iter().map(|note| crate::domain::agents::mcp::ServerNote { deferred: note.search_only, ..note.clone() }).collect()
}

/// Whether `mode` offers `tool` with the web and the features as they are.
pub(super) fn offered_here(mode: ConversationMode, web: bool, features: &Features, tool: ToolName) -> bool {
    conversation_mode::offers(mode, tool) && (web || !tool.is_web()) && features.offers(tool)
}

/// The app's own tools this turn offers but does not declare until
/// `toolSearch` finds them — none where there is no `toolSearch`.
pub(crate) fn waiting_tools(mode: ConversationMode, web: bool, features: &Features) -> Vec<LlmToolDefinition> {
    if !offered_here(mode, web, features, ToolName::ToolSearch) {
        return Vec::new();
    }
    tool_definitions()
        .into_iter()
        .filter(|definition| {
            ToolName::from_wire_name(&definition.name)
                .is_some_and(|tool| waits(mode, tool) && offered_here(mode, web, features, tool))
        })
        .map(|mut definition| {
            if mode == ConversationMode::Agent && ToolProfile::integrated() {
                crate::services::agents::ai_tools::tools::compact_descriptions::apply(&mut definition);
            }
            definition
        })
        .collect()
}

fn waits(_mode: ConversationMode, tool: ToolName) -> bool {
    if _mode == ConversationMode::Agent && ToolProfile::current().deferred() {
        if ToolProfile::current().focused() && (tool.is_web() || matches!(
            tool, ToolName::SemanticSearch | ToolName::Skill | ToolName::Remember | ToolName::Offer
                | ToolName::DeepseekSearch | ToolName::DeepseekFetch
        )) {
            return false;
        }
        return !matches!(
            tool,
            ToolName::ReadFile | ToolName::Grep | ToolName::ListFiles | ToolName::Explore
                | ToolName::EditFile | ToolName::WriteFile | ToolName::Delete | ToolName::Move
                | ToolName::Todo | ToolName::RunCommand | ToolName::ReadOutput | ToolName::StopProcess | ToolName::ToolSearch
        );
    }
    !tool.loads_up_front()
}

/// What the turn advertises: the mode's tools in a folder, the role's in a chat.
///
/// A turn that owns no background processes — a helper's, a fork's — is
/// offered neither `readOutput` and `stopProcess` nor `runCommand`'s
/// `background`: there they could but fail, after a round spent on the call.
pub(super) fn offered(turn: &Turn, history: &[LlmMessage]) -> Vec<LlmToolDefinition> {
    let mut definitions = match turn.place {
        Place::Folder { mode, web, .. } => tool_definitions_for(mode, turn.mcp, web.is_some(), &turn.features, history, turn.session.context_limit),
        Place::Chat { role, web, .. } => tool_definitions_for_role(role, web.is_some(), &turn.features),
    };
    if turn.processes.is_none() {
        definitions.retain(|definition| {
            !matches!(ToolName::from_wire_name(&definition.name), Some(ToolName::ReadOutput | ToolName::StopProcess))
        });
        for definition in definitions.iter_mut().filter(|definition| definition.name == ToolName::RunCommand.wire_name()) {
            *definition = crate::services::agents::ai_tools::tools::run_command::definition_without_background();
        }
    }
    if let Place::Folder { mode, .. } = turn.place {
        focused(&mut definitions, mode, !turn.skills.is_empty());
    }
    definitions
}

/// The tools a chat in `role` is offered.
/// `web`: whether web search is on. Off, `webSearch` and `webFetch` are left
/// out — offered, they could only fail, and their schemas cost every request.
pub(crate) fn tool_definitions_for_role(role: ChatRole, web: bool, features: &Features) -> Vec<LlmToolDefinition> {
    tool_definitions()
        .into_iter()
        .filter(|definition| {
            ToolName::from_wire_name(&definition.name)
                .is_some_and(|tool| role.tools().contains(&tool) && (web || !tool.is_web()) && features.offers(tool))
        })
        .collect()
}

#[test]
fn five_tool_bench_limits_both_schemas_and_calls() {
    let mode = ConversationMode::Agent;
    let names = || {
        let mut names: Vec<_> = tool_definitions_for(mode, &McpTools::default(), false, &Features::default(), &[], None)
            .into_iter()
            .map(|definition| definition.name)
            .collect();
        names.sort();
        names
    };
    let normal = names();
    BENCH_TOOLS.set(ToolProfile::Five);
    let limited = names();
    for &tool in ToolName::ALL {
        assert_eq!(conversation_mode::offers(mode, tool), limited.iter().any(|name| name == tool.wire_name()));
    }
    BENCH_TOOLS.set(ToolProfile::Default);
    assert_eq!(limited, ["editFile", "grep", "readFile", "runCommand", "writeFile"]);
    assert!(normal.len() > limited.len());
    assert_eq!(names(), normal);
}

#[test]
fn hybrid_keeps_explore_and_rewindable_tools_direct() {
    let mode = ConversationMode::Agent;
    let mcp = McpTools::default();
    let features = Features::default();
    let definitions = || tool_definitions_for(mode, &mcp, false, &features, &[], Some(200_000));
    let normal = definitions();
    BENCH_TOOLS.set(ToolProfile::Hybrid);
    let hybrid = definitions();
    let waiting = waiting_tools(mode, false, &features);
    BENCH_TOOLS.set(ToolProfile::Default);
    let names = |tools: &[LlmToolDefinition]| tools.iter().map(|t| t.name.clone()).collect::<std::collections::BTreeSet<_>>();
    let direct = names(&hybrid);
    for name in ["explore", "listFiles", "move", "delete", "editFile", "writeFile", "readFile", "grep", "runCommand", "toolSearch", "callTool"] {
        assert!(direct.contains(name), "{name}");
    }
    assert!(names(&waiting).contains("gitBlame"));
    assert!(direct.is_disjoint(&names(&waiting)));
    let reachable = names(&hybrid).union(&names(&waiting)).filter(|n| !is_wrapper(n)).cloned().collect();
    assert_eq!(names(&normal), reachable);
}

pub(super) fn wrong_file_interface(turn: &Turn, call: &LlmToolCall, target: &LlmToolCall) -> bool {
    use crate::domain::chat::file_change;
    let focused = matches!(turn.place, Place::Folder { mode: ConversationMode::Agent, .. })
        && ToolProfile::current().combines_files();
    if file_change::is_name(&call.name) {
        !focused
    } else {
        focused && file_change::replaces(&target.name)
    }
}

pub(crate) fn focused(defs: &mut Vec<LlmToolDefinition>, mode: ConversationMode, skills: bool) {
    if mode != ConversationMode::Agent || !ToolProfile::current().combines_files() {
        return;
    }
    crate::domain::chat::file_change::combine(defs);
    #[cfg(test)]
    if BENCH_TOOLS.get() == ToolProfile::Combined {
        // Keep the hybrid wording except for references to the replaced tools.
        for d in defs {
            match d.name.as_str() {
                "runCommand" => d.description = d.description.replace("the available file tools", "fileEdit"),
                "readFile" => {
                    d.description = d.description.replace("writeFile and delete", "fileEdit write and delete");
                    let end = &mut d.parameters["properties"]["endLine"]["description"];
                    if let Some(text) = end.as_str() {
                        *end = serde_json::json!(text.replace("editFile", "fileEdit edit"));
                    }
                }
                _ => {}
            }
        }
        return;
    }
    defs.retain(|d| skills || d.name != "skill");
    for d in defs {
        if ToolProfile::integrated() {
            crate::services::agents::ai_tools::tools::compact_descriptions::apply(d);
            if integrated_description(d) {
                continue;
            }
        }
        d.description = match d.name.as_str() {
            "readFile" => {
                d.parameters["properties"]["endLine"]["description"] = serde_json::json!("Last line inclusive, 1-based. Omit for the rest.");
                "Read workspace text. Use paths to batch files. Sources over 500 lines may return an outline unless given a range or outline=false. Up to 2000 lines or 100 KB shared. A snippet suffices for edits. Read all existing text before a full replacement or deletion."
            }
            "runCommand" => "Build, test or inspect in a fresh noninteractive shell. Use cwd and chain dependent commands with &&. Check exit status. Shell writes bypass chat rewind. Use fileEdit for workspace changes.",
            "semanticSearch" => "Find code by behavior when names are unclear. Returns ranked snippets and ranges for targeted reads, keeping unrelated files out of context. Describe behavior in the code's language and put known identifiers in fts.",
            "skill" => "Load a matching listed skill before starting its task. Follow its instructions and load referenced files as needed.",
            "remember" => {
                d.description = format!("Save one durable project fact or user preference for later chats, especially when asked. Max {} characters. Skip secrets, task progress and facts evident in code. Respect refusals.", crate::domain::agents::project_rules::MAX_FACT_CHARS);
                continue;
            }
            "offer" => r#"Show a next-step button after your answer. Call before the final reply. Nothing runs until clicked. Give a brief reason in the user's language. After a requested plan use {"kind":"plan","reason":"Implement the proposed changes"}. For a Git diff use review after substantial edits or commit after checks if the user wants help committing. For another concrete step use message with the exact request in text (up to 300 characters). Only message takes text. For worktrees use worktree before moving, syncBase if behind, pullRequest after committing, cleanup only when safely finished."#,
            "webSearch" => "Verify current or uncertain facts and APIs before relying on them. Prefer primary sources and cite the relevant URLs.",
            _ => continue,
        }.into();
    }
}

#[test]
fn focused_direct_tools_and_conditional_skills() {
    BENCH_TOOLS.set(ToolProfile::Focused);
    let mode = ConversationMode::Agent;
    let mut defs = tool_definitions_for(mode, &McpTools::default(), true, &Features::default(), &[], None);
    focused(&mut defs, mode, true);
    let names = defs.iter().map(|d| d.name.as_str()).collect::<Vec<_>>();
    for name in ["fileEdit","grep","readFile","listFiles","runCommand","semanticSearch","explore","remember","offer","todo","webSearch","skill","toolSearch","callTool"] {
        assert!(names.contains(&name), "{name} missing from {names:?}");
    }
    assert!(!names.iter().any(|name| crate::domain::chat::file_change::replaces(name)));
    let change = defs.iter().find(|d| d.name == "fileEdit").unwrap();
    for field in ["path","edits","content","newPath","recursive"] {
        assert!(change.parameters["properties"][field].is_object(), "{field}");
    }
    let waiting = waiting_tools(mode, true, &Features::default());
    for name in ["writePlan"] {
        assert!(waiting.iter().any(|d| d.name == name));
        assert!(!names.contains(&name));
    }
    let mut offline = tool_definitions_for(mode, &McpTools::default(), false, &Features::default(), &[], None);
    focused(&mut offline, mode, false);
    assert!(!offline.iter().any(|d| matches!(d.name.as_str(), "skill" | "webSearch" | "webFetch")));
    BENCH_TOOLS.set(ToolProfile::Default);
}

#[test]
fn integrated_declares_todo_directly_and_leaves_write_plan_behind_search() {
    BENCH_TOOLS.set(ToolProfile::Integrated);
    let mode = ConversationMode::Agent;
    let features = Features::default();
    let declared = tool_definitions_for(mode, &McpTools::default(), false, &features, &[], None);
    let waiting = waiting_tools(mode, false, &features);
    BENCH_TOOLS.set(ToolProfile::Default);

    for name in ["todo", "toolSearch", "callTool"] {
        assert!(declared.iter().any(|tool| tool.name == name), "{name} must be declared");
    }
    assert!(!waiting.iter().any(|tool| tool.name == "todo"));
    assert!(!declared.iter().any(|tool| tool.name == "writePlan"));
    assert!(waiting.iter().any(|tool| tool.name == "writePlan"));
}

#[test]
fn combined_only_changes_file_tools_and_their_references() {
    use crate::services::agents::ai_tools::tools::compact_descriptions::COMPACT;
    let mode = ConversationMode::Agent;
    let catalog = |variant| {
        BENCH_TOOLS.set(variant);
        let mut defs = tool_definitions_for(mode, &McpTools::default(), false, &Features::default(), &[], None);
        focused(&mut defs, mode, false);
        defs
    };
    COMPACT.set(true);
    let hybrid = catalog(ToolProfile::Hybrid);
    let combined = catalog(ToolProfile::Combined);
    COMPACT.set(false);
    BENCH_TOOLS.set(ToolProfile::Default);
    assert_eq!(combined.len() + 3, hybrid.len());
    assert!(combined.iter().any(|d| d.name == "fileEdit"));
    for def in &hybrid {
        if crate::domain::chat::file_change::replaces(&def.name) {
            assert!(!combined.iter().any(|d| d.name == def.name));
        } else if matches!(def.name.as_str(), "runCommand" | "readFile") {
            let new = combined.iter().find(|d| d.name == def.name).unwrap();
            assert!(new.description.contains("fileEdit"));
        } else {
            assert!(combined.contains(def), "{}", def.name);
        }
    }
}

fn integrated_description(d: &mut LlmToolDefinition) -> bool {
    d.description = match d.name.as_str() {
        "fileEdit" => r#"Use for workspace changes so chat rewind can undo them. Edit with {"path":"src/app.ts","edits":[{"old":"const port = 80","new":"const port = 8080"}]}. Each old must match once at word boundaries. Use a current snippet from grep or readFile. Edits use the original text, cannot overlap and apply together. Returns a diff. For other operations set op explicitly. write creates or replaces with content. move renames to newPath. delete removes path (recursive for nonempty folders). Before replacing or deleting an existing text file, read it fully with readFile. One operation per call."#,
        "runCommand" => "Build, test or inspect in a fresh noninteractive shell. Use cwd and && for dependent commands. For workspace changes use fileEdit, including for changes you could script. Shell writes bypass chat rewind. Check exit status. Long output shows a preview and a full log path when available.",
        "readFile" => {
            d.parameters["properties"]["endLine"]["description"] = serde_json::json!("Last line inclusive. Omit for the rest.");
            r#"Read workspace text. Prefer narrow ranges after grep, e.g. {"path":"src/a.ts","startLine":20,"endLine":60}. Group independent ranges as separate calls in one response. Use paths for multiple whole files. Large sources can return an outline. Use outline=false to force text. A snippet suffices to edit. Read fully before replacing or deleting. Up to 2000 lines per file and 100 KB per call."#
        }
        "listFiles" => "Explore the workspace tree. Start with depth=2 to see inside top-level folders. Narrow with path or pattern (e.g. src/**/*.ts). Omit depth to search all levels. Git-ignored entries are skipped. Up to 1000 entries.",
        "grep" => "Find code with line numbers. Use literal=true for exact text, glob for paths, contextLines for surrounding code, filesOnly for one hit per file and maxResults to limit output. Broad searches favor distinct files and may reduce surrounding lines. Defaults to line-based Rust regex. Git-ignored files are skipped.",
        "semanticSearch" => "Find code by behavior when names are unclear. Returns ranked snippets and ranges for targeted reads. Use the code's language, fts for identifiers and glob for path filtering.",
        _ => return false,
    }.into();
    #[cfg(test)]
    if d.name == "runCommand" {
        use crate::services::agents::ai_tools::command_experiment::{Variant, HINT, VARIANT};
        if VARIANT.get() == Variant::Tool {
            d.description.push(' ');
            d.description.push_str(HINT);
        }
    }
    true
}

#[test]
fn command_experiment_places_hint_once_after_integrated_description() {
    use crate::services::agents::ai_tools::command_experiment::{Variant, HINT, VARIANT};
    for variant in [Variant::Control, Variant::Hint, Variant::Tool, Variant::System] {
        VARIANT.set(variant);
        let mut d = crate::services::agents::ai_tools::tools::definition_of(ToolName::RunCommand).unwrap();
        assert!(integrated_description(&mut d));
        assert_eq!(d.description.contains(HINT), variant == Variant::Tool);
        assert_eq!(d.parameters.to_string().contains(HINT), variant == Variant::Hint);
    }
    VARIANT.set(Variant::Control);
}

#[test]
fn integrated_catalog_guides_rewindable_changes_and_scoped_reads() {
    let mode = ConversationMode::Agent;
    BENCH_TOOLS.set(ToolProfile::Integrated);
    let mut defs = tool_definitions_for(mode, &McpTools::default(), false, &Features::default(), &[], None);
    focused(&mut defs, mode, false);
    BENCH_TOOLS.set(ToolProfile::Default);
    for (name, hint) in [
        ("fileEdit", "chat rewind"), ("runCommand", "fileEdit"),
        ("readFile", "startLine"), ("listFiles", "pattern"), ("grep", "filesOnly"),
        ("semanticSearch", "glob"), ("offer", "button"), ("remember", "fact"),
    ] {
        assert!(defs.iter().any(|d| d.name == name && d.description.contains(hint)), "{name}");
    }
    assert!(!defs.iter().any(|d| matches!(d.name.as_str(), "skill" | "webSearch" | "fileChange" | "editFile" | "writeFile")));
}

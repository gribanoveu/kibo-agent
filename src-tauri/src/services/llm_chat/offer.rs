//! Which tools a request offers, per mode, role and feature.

use super::*;

/// What this mode advertises. Leaving a tool out of the request is the half
/// of the gate the model can see; [`preflight_tool_call`] is the half it
/// cannot, and both are needed — a model that used `writeFile` earlier in a
/// conversation calls it again from memory when the mode narrows.
///
/// `tools`, `toolSearch` and `callTool` follow `docs/69-tool-call-wrapper.md`:
/// a tool that does not `loads_up_front` and a deferred server's tool are
/// declared up front while their schemas together fit
/// [`compaction::UP_FRONT_SHARE_PERCENT`] of the window — the search round
/// costs more than they save — and otherwise neither is declared: `toolSearch`
/// finds them, the schema comes back in its result, and `callTool` calls them
/// (decisions 2 and 9). `history` is the conversation: one that has searched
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
    let searching = history.iter().any(|message| {
        message.tool_calls.iter().any(|call| call.name == crate::domain::mcp::TOOL_SEARCH || call.name == crate::domain::call_tool::CALL_TOOL)
            // A compacted conversation keeps its discoveries in the summary
            // (decision 10): that section is the search's mark as well, and
            // the mode must not flip back under the folded history.
            || message.content.as_deref().is_some_and(|text| text.contains(compaction::DISCOVERED_TOOLS))
    });
    let mut deferred: Vec<LlmToolDefinition> = waiting;
    deferred.extend(mcp.deferred_definitions());
    let up_front = !searching && compaction::declares_up_front(&deferred, context_limit);
    let mut definitions: Vec<LlmToolDefinition> = tool_definitions()
        .into_iter()
        .filter(|definition| up_front || !deferred.iter().any(|w| w.name == definition.name))
        .chain(if up_front { mcp.definitions_with_deferred() } else { mcp.definitions() })
        .filter(|definition| {
            ToolName::from_wire_name(&definition.name).is_some_and(|tool| {
                offered_here(mode, web, features, tool) && (tool != ToolName::ToolSearch || !up_front)
            })
        })
        .map(|definition| match ToolName::from_wire_name(&definition.name) {
            Some(ToolName::ToolSearch) => crate::services::ai_tools::tools::tool_search::definition_for(&deferred, mcp.has_deferred()),
            _ => definition,
        })
        .collect();
    if !up_front && offered_here(mode, web, features, ToolName::ToolSearch) {
        definitions.push(crate::services::ai_tools::tools::call_tool::definition());
    }
    definitions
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
                .is_some_and(|tool| !tool.loads_up_front() && offered_here(mode, web, features, tool))
        })
        .collect()
}

/// What the turn advertises: the mode's tools in a folder, the role's in a chat.
pub(super) fn offered(turn: &Turn, history: &[LlmMessage]) -> Vec<LlmToolDefinition> {
    match turn.place {
        Place::Folder { mode, web, .. } => tool_definitions_for(mode, turn.mcp, web.is_some(), &turn.features, history, turn.session.context_limit),
        Place::Chat { role, web, .. } => tool_definitions_for_role(role, web.is_some(), &turn.features),
    }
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

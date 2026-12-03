//! Which tools a request offers, per mode, role and feature.

use super::*;

/// What this mode advertises. Leaving a tool out of the request is the half
/// of the gate the model can see; [`preflight_tool_call`] is the half it
/// cannot, and both are needed — a model that used `writeFile` earlier in a
/// conversation calls it again from memory when the mode narrows.
///
/// `toolSearch` is offered only while some tool waits — offered with nothing
/// to find, it costs every request its schema for nothing. What a search
/// finds is never declared: `callTool` calls it
/// (`docs/69-tool-call-wrapper.md`, decision 2). `callTool` is not a
/// `ToolName`: it is unfolded into the inner call before any gate or dispatch
/// sees it (decision 4), so it is appended here and nowhere else.
/// `web`: whether the agent's web search is on — off, `webSearch` and
/// `webFetch` are left out, as in a chat.
/// `features`: the ones the user has on — a tool of one that is off is left out.
/// The app's own tools wait for `toolSearch` as a deferred server's do: one
/// not `loads_up_front` is reachable only through a search.
pub(crate) fn tool_definitions_for(
    mode: ConversationMode,
    mcp: &McpTools,
    web: bool,
    features: &Features,
) -> Vec<LlmToolDefinition> {
    let waiting = waiting_tools(mode, web, features);
    let searched = mcp.has_deferred() || !waiting.is_empty();
    let mut definitions: Vec<LlmToolDefinition> = tool_definitions()
        .into_iter()
        .filter(|definition| !waiting.iter().any(|w| w.name == definition.name))
        .chain(mcp.definitions())
        .filter(|definition| {
            ToolName::from_wire_name(&definition.name).is_some_and(|tool| {
                offered_here(mode, web, features, tool) && (tool != ToolName::ToolSearch || searched)
            })
        })
        .map(|definition| match ToolName::from_wire_name(&definition.name) {
            Some(ToolName::ToolSearch) => crate::services::ai_tools::tools::tool_search::definition_for(&waiting, mcp.has_deferred()),
            _ => definition,
        })
        .collect();
    if searched && offered_here(mode, web, features, ToolName::ToolSearch) {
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
pub(super) fn offered(turn: &Turn) -> Vec<LlmToolDefinition> {
    match turn.place {
        Place::Folder { mode, web, .. } => tool_definitions_for(mode, turn.mcp, web.is_some(), &turn.features),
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

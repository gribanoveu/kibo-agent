//! `callTool` — how a tool `toolSearch` found is called.
//!
//! The wrapper exists for the prompt cache, not for the model's convenience
//! (`docs/69-tool-call-wrapper.md`): the `tools` array of a request never
//! changes once a search finds something, so the prefix a provider caches
//! stays whole. What the search found, schema and all, arrives in its result;
//! the call is unfolded into the inner tool before anything else sees it, so
//! the gates, the card, the log and the result are the inner tool's.

use crate::domain::llm::llm::LlmToolDefinition;

pub fn definition() -> LlmToolDefinition {
    LlmToolDefinition {
        name: "callTool".to_string(),
        description: "Call a tool that is not declared to you — one `toolSearch` found, whose schema came with it. \
Name the tool exactly as the search spelled it and pass its arguments in the shape that schema gives. The tool runs \
as if it were declared: the same refusals, the same approval card; the result is its own. A tool that is declared to \
you already is called directly, not through this."
            .to_string(),
        parameters: serde_json::json!({
            "type": "object",
            "properties": {
                "name": {
                    "type": "string",
                    "description": "The tool's name, exactly as the `toolSearch` result spelled it."
                },
                "arguments": {
                    "type": ["object", "null"],
                    "description": "The tool's arguments, in the shape of the schema the search result gave. Omitted for a tool that takes none."
                }
            },
            "required": ["name"],
            "additionalProperties": false
        }),
    }
}

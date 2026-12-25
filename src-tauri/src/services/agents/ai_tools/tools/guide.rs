//! `styleGuide`: the text of one style guide the turn's prompt listed — a note
//! of the Prototype role's shelf (`domain::pages::runbooks`). It reads no folder.

use crate::domain::llm::llm::LlmToolDefinition;
use crate::domain::chat::tools::{StyleGuideArgs, ToolDeps, ToolError, ToolResult};

use super::runbook::note;

pub fn style_guide(args: &StyleGuideArgs, deps: &ToolDeps) -> Result<ToolResult, ToolError> {
    note(&deps.runbooks, "styleGuide", "style guide", &args.name)
}

pub(super) fn definition() -> LlmToolDefinition {
    LlmToolDefinition {
        name: "styleGuide".to_string(),
        description: "Reads one style guide from the list in your instructions: how this kind of page is built here — \
                      what it is made of, how it is laid out, which type, colour and motion carry it, and what to avoid. \
                      Call it before writing the first file: read one genre guide and one direction guide for the look you \
                      settled on — a direction of your own when none of the eight fits needs no guide — the direction decides \
                      the palette, the type pair and the hero — and no more than those two."
            .to_string(),
        parameters: serde_json::json!({
            "type": "object",
            "properties": { "name": { "type": "string", "description": "A name from the list of style guides." } },
            "required": ["name"]
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::pages::runbooks::{merged, parse, Shelf};

    #[test]
    fn a_guide_is_read_by_name_and_a_wrong_name_is_told_the_right_ones() {
        let deps = ToolDeps {
            runbooks: merged(Shelf::Prototype, vec![parse(Shelf::Prototype, "landing", "# Landing\n\nWhen: our landing\nDo this.", true).unwrap()]),
            ..ToolDeps::default()
        };
        let read = |name: &str| style_guide(&StyleGuideArgs { name: name.into() }, &deps);
        assert_eq!(read("landing").unwrap(), ToolResult::Note { text: "# Landing\n\nWhen: our landing\nDo this.".into(), summary: "the user's".into() });
        let Err(ToolError::InvalidArguments { tool, reason }) = read("pricing") else { panic!() };
        assert_eq!(tool, "styleGuide");
        assert!(reason.starts_with("there is no style guide `pricing` — there are: landing, dashboard, ecommerce"), "{reason}");
        // No list in the prompt, nothing to read: the error says so rather than
        // listing nothing.
        let empty = style_guide(&StyleGuideArgs { name: "landing".into() }, &ToolDeps::default());
        assert!(matches!(empty, Err(ToolError::InvalidArguments { ref tool, ref reason }) if tool == "styleGuide" && reason == "there is no style guide — the list in your instructions is empty"), "{empty:?}");
    }

    /// The tool tells the model to read both guides before the first file:
    /// the genre for what the page does, the direction for how it looks.
    #[test]
    fn the_tool_asks_for_a_genre_and_a_direction() {
        let description = definition().description;
        assert!(description.contains("before writing the first file"), "{description}");
        assert!(description.contains("one genre guide and one direction guide"), "{description}");
        assert!(description.contains("a direction of your own"), "{description}");
    }
}

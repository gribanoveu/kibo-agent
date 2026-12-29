//! OC-25. Test builds only. Vary the spelling and guidance independently,
//! Tail uses the production pipeline behavior. Control replays the old behavior.
use crate::domain::chat::command_exec::CommandRequest;
use crate::domain::llm::llm::LlmToolDefinition;
use serde::{Deserialize, Serialize};
use std::cell::Cell;

pub(crate) const HINT: &str = "For builds and tests, run the command directly. Kibo automatically compresses supported reports. Piping to tail or head just to shorten output disables compression and can hide failures and the exit code.";

#[derive(Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum Variant {
    Control,
    Hint,
    Flag,
    FlagHint,
    Tool,
    System,
    Tail,
}

thread_local! {
    pub(crate) static VARIANT: Cell<Variant> = const { Cell::new(Variant::Tail) };
}

impl Variant {
    pub(crate) fn select(value: Option<&str>) -> Self {
        match value {
            None | Some("control") => Self::Control,
            Some("hint") => Self::Hint,
            Some("flag") => Self::Flag,
            Some("flag-hint") => Self::FlagHint,
            Some("tool") => Self::Tool,
            Some("system") => Self::System,
            Some("tail") => Self::Tail,
            Some(other) => panic!("unknown AGENT_BENCH_COMMAND: {other}"),
        }
    }

    pub(crate) fn uses_flag(self) -> bool {
        matches!(self, Self::Flag | Self::FlagHint)
    }

    pub(crate) fn apply(self, definition: &mut LlmToolDefinition) {
        let properties = definition.parameters["properties"].as_object_mut().unwrap();
        if self.uses_flag() {
            let mut field = properties.remove("raw").unwrap();
            field["description"] = serde_json::json!("Set true to let Kibo compress supported foreground command output (default). Set false to skip reporter flags and compression. Normal output and preview limits still apply.");
            properties.insert("compressOutput".into(), field);
            definition.description = definition.description.replace(
                "Use raw to opt out.",
                "Use compressOutput=false to opt out.",
            );
        }
        if matches!(self, Self::Hint | Self::FlagHint) {
            // The integrated profile replaces the top-level description.
            let field = &mut properties["command"]["description"];
            *field = format!("{} {HINT}", field.as_str().unwrap()).into();
        }
    }
}

#[derive(Deserialize)]
pub(super) struct FlagArgs {
    #[serde(
        default,
        rename = "compressOutput",
        deserialize_with = "crate::domain::chat::flexible_args::opt_bool"
    )]
    compress: Option<bool>,
    #[serde(flatten)]
    request: CommandRequest,
}

impl FlagArgs {
    pub(super) fn into_request(self) -> CommandRequest {
        CommandRequest {
            raw: self.compress.map(|v| !v),
            ..self.request
        }
    }
}

#[test]
fn command_experiment_changes_only_the_requested_schema_dimensions() {
    use super::{parse::parse_tool_call, tools::definition_of};
    use crate::domain::chat::tools::{ToolCall, ToolName};
    use crate::domain::llm::llm::LlmToolCall;
    for variant in [
        Variant::Control,
        Variant::Hint,
        Variant::Flag,
        Variant::FlagHint,
        Variant::Tool,
        Variant::System,
        Variant::Tail,
    ] {
        VARIANT.set(variant);
        let definition = definition_of(ToolName::RunCommand).unwrap();
        let properties = &definition.parameters["properties"];
        assert_eq!(properties.get("raw").is_none(), variant.uses_flag());
        assert_eq!(
            properties.get("compressOutput").is_some(),
            variant.uses_flag()
        );
        assert_eq!(
            properties["command"]["description"]
                .as_str()
                .unwrap()
                .contains("Piping to tail"),
            matches!(variant, Variant::Hint | Variant::FlagHint)
        );
        for value in [None, Some(true), Some(false)] {
            let mut args = serde_json::json!({"command":"vitest run","cwd":"web"});
            if let Some(value) = value {
                if variant.uses_flag() {
                    args["compressOutput"] = value.into();
                } else {
                    args["raw"] = (!value).into();
                }
            }
            crate::domain::chat::tool_schema::check(&definition.parameters, args.clone()).unwrap();
            let call = LlmToolCall {
                id: "test".into(),
                name: "runCommand".into(),
                arguments: args.to_string(),
            };
            let ToolCall::RunCommand(request) = parse_tool_call(&call).unwrap() else {
                panic!("command")
            };
            assert_eq!(request.raw, value.map(|v| !v));
            assert_eq!(request.cwd.as_deref(), Some("web"));
            assert_eq!(
                crate::domain::chat::command_filter::prepare(&request, true).is_some(),
                value != Some(false)
            );
            assert!(crate::domain::chat::command_filter::prepare(&request, false).is_none());
        }
    }
    VARIANT.set(Variant::Tail);
}

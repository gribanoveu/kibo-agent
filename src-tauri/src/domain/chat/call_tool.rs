//! Unfolding `callTool { name, arguments }` into the call it wraps.
//!
//! The history keeps the wrapper as the model wrote it — its `tool_calls`
//! must name only tools the request declared (`docs/69-tool-call-wrapper.md`,
//! decision 4) — and everything that acts on a call reads it through here:
//! the loop before the gates, and the readers of the history after a turn.

use crate::domain::llm::llm::LlmToolCall;
use crate::domain::chat::tools::ToolError;

/// The name of the wrapper, as the model calls it.
pub const CALL_TOOL: &str = "callTool";

fn invalid(reason: impl Into<String>) -> ToolError {
    ToolError::InvalidArguments { tool: CALL_TOOL.to_string(), reason: reason.into() }
}

/// The call `call` wraps, with its id — `None` when `call` is not a wrapper.
///
/// A wrapper around a wrapper is refused: the inner tool is named by a tool,
/// not by the way to call one. So is a wrapper whose `name` is missing.
pub fn unfold(call: &LlmToolCall) -> Result<Option<LlmToolCall>, ToolError> {
    if crate::domain::chat::file_change::is_name(&call.name) && crate::domain::chat::conversation_mode::ToolProfile::current().combines_files() {
        return crate::domain::chat::file_change::unfold(call).map(Some);
    }
    if call.name != CALL_TOOL {
        return Ok(None);
    }
    let Ok(args) = serde_json::from_str::<serde_json::Value>(&call.arguments) else {
        return Err(invalid("arguments are not JSON — send {\"name\": …, \"arguments\": {…}}"));
    };
    let Some(name) = args.get("name").and_then(|n| n.as_str()).map(str::trim).filter(|n| !n.is_empty()) else {
        return Err(invalid("name is missing — the tool's name, exactly as the toolSearch result spelled it"));
    };
    if name == CALL_TOOL {
        return Err(invalid("callTool inside callTool — name the tool itself"));
    }
    let arguments = args.get("arguments").cloned().unwrap_or_else(|| serde_json::Value::Object(Default::default()));
    // A model that quotes every scalar sometimes sends the whole object as a
    // JSON string — the failure `flexible_args` repairs for lists and numbers.
    // A string that parses as JSON is that value; the check below still refuses
    // everything but an object or null, and a string that is not JSON stays
    // itself, for the error to name.
    let arguments = match arguments {
        serde_json::Value::String(text) => serde_json::from_str::<serde_json::Value>(&text).unwrap_or(serde_json::Value::String(text)),
        other => other,
    };
    if !arguments.is_object() && !arguments.is_null() {
        return Err(invalid(format!("arguments must be a JSON object, got {}", arguments)));
    }
    Ok(Some(LlmToolCall {
        id: call.id.clone(),
        name: name.to_string(),
        arguments: serde_json::Value::Object(arguments.as_object().cloned().unwrap_or_default()).to_string(),
    }))
}

/// The call a reader of the history means: the wrapper unfolded when it is
/// one, the call itself otherwise. A wrapper that does not unfold is left as
/// it is — the loop has already refused it, and its result says why.
pub fn resolved(call: &LlmToolCall) -> LlmToolCall {
    unfold(call).ok().flatten().unwrap_or_else(|| call.clone())
}

/// The wrapper written back around an unfolded call — so the history carries
/// what ran (a repaired argument included) inside the wrapper the model
/// wrote, and a later reader resolves to the same call.
pub fn rewrap(call: &LlmToolCall, inner: &LlmToolCall) -> LlmToolCall {
    let arguments = serde_json::from_str::<serde_json::Value>(&inner.arguments).unwrap_or(serde_json::Value::Null);
    if crate::domain::chat::file_change::is_name(&call.name) {
        return crate::domain::chat::file_change::rewrap(call, arguments);
    }
    LlmToolCall {
        id: call.id.clone(),
        name: CALL_TOOL.to_string(),
        arguments: serde_json::json!({ "name": inner.name, "arguments": arguments }).to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn call(name: &str, arguments: &str) -> LlmToolCall {
        LlmToolCall { id: "c1".into(), name: name.into(), arguments: arguments.into() }
    }

    #[test]
    fn a_wrapper_unfolds_into_the_call_it_names_with_the_same_id() {
        let inner = unfold(&call("callTool", r#"{"name":"mcp__gh__get","arguments":{"id":7}}"#)).unwrap().expect("a wrapper");
        assert_eq!((inner.id.as_str(), inner.name.as_str()), ("c1", "mcp__gh__get"));
        assert_eq!(serde_json::from_str::<serde_json::Value>(&inner.arguments).unwrap(), serde_json::json!({"id": 7}));
        // No arguments at all is a call with none.
        let bare = unfold(&call("callTool", r#"{"name":"gitStatus"}"#)).unwrap().expect("a wrapper");
        assert_eq!(bare.arguments, "{}");
    }

    #[test]
    fn a_call_that_is_not_the_wrapper_is_left_alone() {
        assert!(unfold(&call("readFile", r#"{"path":"a.rs"}"#)).unwrap().is_none());
        let read = call("readFile", r#"{"path":"a.rs"}"#);
        assert_eq!(resolved(&read), read);
    }

    #[test]
    fn a_wrapper_that_cannot_unfold_says_why() {
        for (arguments, said) in [
            ("not json", "not JSON"),
            (r#"{}"#, "name is missing"),
            (r#"{"name":"  "}"#, "name is missing"),
            (r#"{"name":"callTool","arguments":{}}"#, "inside callTool"),
            (r#"{"name":"readFile","arguments":"x"}"#, "must be a JSON object"),
        ] {
            let e = unfold(&call("callTool", arguments)).expect_err(arguments);
            assert!(format!("{e}").contains(said), "{arguments}: {e}");
        }
    }

    /// The whole object sent as a JSON string — the quoting failure
    /// `flexible_args` repairs for lists and numbers — is that object.
    #[test]
    fn a_stringified_object_unfolds_into_the_call_it_names() {
        let inner = unfold(&call("callTool", r#"{"name":"writePlan","arguments":"{\"content\":\"the plan\"}"}"#)).unwrap().expect("a wrapper");
        assert_eq!(inner.name, "writePlan");
        assert_eq!(serde_json::from_str::<serde_json::Value>(&inner.arguments).unwrap(), serde_json::json!({"content": "the plan"}));
        // A stringified null is no arguments, as a bare null is.
        let bare = unfold(&call("callTool", r#"{"name":"gitStatus","arguments":"null"}"#)).unwrap().expect("a wrapper");
        assert_eq!(bare.arguments, "{}");
    }

    /// A string that is not an object — not JSON, or JSON of another kind —
    /// is still refused: guessing would call the tool with arguments it never
    /// sent.
    #[test]
    fn a_string_that_is_not_an_object_is_still_refused() {
        for arguments in [
            r#"{"name":"readFile","arguments":"7"}"#,
            r#"{"name":"readFile","arguments":"[1]"}"#,
            r#"{"name":"readFile","arguments":"\"s\""}"#,
            r#"{"name":"readFile","arguments":"{broken"}"#,
            r#"{"name":"readFile","arguments":""}"#,
        ] {
            let e = unfold(&call("callTool", arguments)).expect_err(arguments);
            assert!(format!("{e}").contains("must be a JSON object"), "{arguments}: {e}");
        }
    }

    /// What the history holds for a repaired inner call still resolves to
    /// the call that ran.
    #[test]
    fn a_rewrapped_call_resolves_to_what_ran() {
        let written = call("callTool", r#"{"name":"readFile","arguments":{"startLine":"2","path":"a.rs"}}"#);
        let ran = unfold(&written).unwrap().unwrap();
        let repaired = LlmToolCall { arguments: r#"{"path":"a.rs","startLine":2}"#.into(), ..ran.clone() };
        let back = rewrap(&written, &repaired);
        assert_eq!(back.name, CALL_TOOL);
        assert_eq!(resolved(&back), repaired);
        assert_eq!(back.id, written.id);
    }
}

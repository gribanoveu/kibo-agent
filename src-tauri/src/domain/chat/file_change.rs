//! Agent fileEdit interface. Execution and rewind use the original file tools.
use crate::domain::llm::llm::{LlmToolCall, LlmToolDefinition};
use crate::domain::chat::tools::ToolError;
use serde_json::{json, Value};

pub const NAME: &str = "fileEdit";

/// Older conversations retain the wrapper name originally sent by the model.
pub fn is_name(name: &str) -> bool {
    matches!(name, NAME | "fileChange")
}

const OPS: [(&str, &str, &str); 4] = [
    ("edit", "editFile", "edits"),
    ("write", "writeFile", "content"),
    ("move", "move", "newPath"),
    ("delete", "delete", "recursive"),
];

pub fn replaces(name: &str) -> bool {
    OPS.iter().any(|&(_, tool, _)| tool == name)
}

pub fn combine(defs: &mut Vec<LlmToolDefinition>) {
    let mut properties = json!({
        "path": {"type":"string","description":"Workspace-relative path."},
        "op": {"type":"string","enum": OPS.map(|(op, _, _)| op),"default":"edit"}
    });
    for (_, tool, key) in OPS {
        let Some(def) = defs.iter().find(|d| d.name == tool) else {
            return;
        };
        properties[key] = def.parameters["properties"][key].clone();
    }
    defs.retain(|d| !replaces(&d.name));
    defs.push(LlmToolDefinition {
        name: NAME.into(),
        description: r#"Edit with {"path":"a","edits":[{"old":"before","new":"after"}]}. Each old must match exactly once at word boundaries. Edits use the original text, cannot overlap and apply together. A current snippet suffices. For other operations set op explicitly. write creates or replaces with content. move renames to newPath. delete removes path (recursive only for nonempty folders). Read existing text in full before replacing or deleting. One operation per call."#.into(),
        parameters: json!({"type":"object","properties":properties,"required":["path"],"additionalProperties":false}),
    });
}

fn invalid() -> ToolError {
    ToolError::InvalidArguments {
        tool: NAME.into(),
        reason:
            "Supply path and edits [{old,new}] for default edit, or explicit op write + content, \
                 move + newPath, delete + optional recursive. Omit unrelated fields."
                .into(),
    }
}

pub fn unfold(call: &LlmToolCall) -> Result<LlmToolCall, ToolError> {
    let mut args = serde_json::from_str::<serde_json::Map<String, Value>>(&call.arguments)
        .map_err(|_| invalid())?;
    let op = args.remove("op").unwrap_or_else(|| json!("edit"));
    let &(_, tool, key) = OPS
        .iter()
        .find(|&&(op_name, _, _)| op == op_name)
        .ok_or_else(invalid)?;
    // The existing delete schema accepts null for the optional flag.
    // Never let a malformed path or a string flag turn into a deletion.
    if !args.get("path").is_some_and(Value::is_string)
        || (tool != "delete" && args.get(key).is_none_or(Value::is_null))
        || args.keys().any(|k| k != "path" && k != key)
        || args
            .get("recursive")
            .is_some_and(|v| !v.is_null() && !v.is_boolean())
    {
        return Err(invalid());
    }
    Ok(LlmToolCall {
        id: call.id.clone(),
        name: tool.into(),
        arguments: Value::Object(args).to_string(),
    })
}

pub fn rewrap(call: &LlmToolCall, mut args: Value) -> LlmToolCall {
    let original = serde_json::from_str::<Value>(&call.arguments)
        .expect("only valid file changes are rewrapped");
    if let Some(op) = original.get("op") {
        args["op"] = op.clone();
    }
    // Preserve the model's spelling and key order unless validation repaired a field.
    if args == original {
        return call.clone();
    }
    LlmToolCall {
        arguments: args.to_string(),
        ..call.clone()
    }
}

#[test]
fn focused_rejects_ambiguous_changes() {
    for args in [
        json!({"path":"a","content":"x"}),
        json!({"path":"a","op":null}),
        json!({"path":"a","op":"delete","edits":[]}),
        json!({"path":"a","op":"delete","recursive":"true"}),
        json!({"path":"a","op":"move"}),
        json!({"path":"a","op":"remove"}),
        json!({"path":42,"op":"delete"}),
    ] {
        assert!(unfold(&LlmToolCall {
            name: NAME.into(),
            id: "1".into(),
            arguments: args.to_string()
        })
        .is_err());
    }
}

#[test]
fn focused_history_retains_each_operation_and_id() {
    for (name, args) in [
        (
            "editFile",
            json!({"path":"a","edits":[{"old":"x","new":"y"}]}),
        ),
        (
            "editFile",
            json!({"path":"a","op":"edit","edits":[{"old":"x","new":""}]}),
        ),
        ("writeFile", json!({"path":"a","op":"write","content":""})),
        ("move", json!({"path":"a","op":"move","newPath":"b"})),
        ("delete", json!({"path":"b","op":"delete","recursive":null})),
    ] {
        let call = LlmToolCall {
            name: NAME.into(),
            id: "1".into(),
            arguments: args.to_string(),
        };
        let inner = unfold(&call).unwrap();
        assert_eq!(inner.name, name);
        assert_eq!(inner.id, call.id);
        let params: Value = serde_json::from_str(&inner.arguments).unwrap();
        assert!(params.get("op").is_none());
        assert_eq!(rewrap(&call, params), call);
    }
}

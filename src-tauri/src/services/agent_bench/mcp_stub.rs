//! An in-process MCP server for a bench task (`docs/69-tool-call-wrapper.md`,
//! CW-0): the task's `mcp.json` beside `repo/` says what one deferred server
//! offers — schemas as a live server writes them (`$defs` with `$ref`, `enum`,
//! nullable through a type array) — what each call answers and what it changes
//! in the workspace. Every call is recorded, so the hidden check judges the
//! calls the server received, not only the folder.

use std::collections::BTreeMap;
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Mutex};

use serde::Deserialize;
use serde_json::{json, Value};

use crate::domain::mcp::{
    ConnectedServer, Exposure, McpCallResult, McpClient, McpError, McpServerConfig, McpTool,
    McpToolHints, McpTools,
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Spec {
    server: String,
    #[serde(default)]
    instructions: Option<String>,
    tools: Vec<ToolSpec>,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ToolSpec {
    name: String,
    description: String,
    input_schema: Value,
    /// What a call answers, verbatim.
    result: String,
    /// The tool itself reports failure (`isError`), as a live server's would.
    #[serde(default)]
    is_error: bool,
    /// Files the call writes into the workspace, relative to its root.
    #[serde(default)]
    writes: Vec<Write>,
}

#[derive(Clone, Deserialize)]
struct Write {
    path: String,
    content: String,
}

pub struct Stub {
    tools: Vec<McpTool>,
    specs: BTreeMap<String, ToolSpec>,
    work: PathBuf,
    calls: Mutex<Vec<Value>>,
}

impl Stub {
    /// Every call received, in order, as the hidden check reads it.
    pub fn calls_json(&self) -> String {
        serde_json::to_string_pretty(&*self.calls.lock().unwrap()).expect("calls serialize")
    }
}

impl McpClient for Stub {
    fn list_tools(&self) -> Result<Vec<McpTool>, McpError> {
        Ok(self.tools.clone())
    }

    fn call_tool(&self, name: &str, arguments: Value, _cancelled: &dyn Fn() -> bool) -> Result<McpCallResult, McpError> {
        let spec = self.specs.get(name).ok_or_else(|| McpError::Server {
            code: -32602,
            message: format!("unknown tool: {name}"),
        })?;
        // Recorded before the effects: a call that failed to write was still
        // made, and the check judges what the model asked for.
        self.calls.lock().unwrap().push(json!({ "name": name, "arguments": arguments }));
        for write in &spec.writes {
            let rel = Path::new(&write.path);
            if rel.is_absolute() || rel.components().any(|c| !matches!(c, Component::Normal(_))) {
                return Err(McpError::Server {
                    code: -32602,
                    message: format!("write path leaves the workspace: {}", write.path),
                });
            }
            let path = self.work.join(rel);
            let written = path.parent().map(std::fs::create_dir_all).transpose().and_then(|_| std::fs::write(&path, &write.content));
            if let Err(e) = written {
                return Err(McpError::Server { code: -32603, message: format!("write {}: {e}", write.path) });
            }
        }
        Ok(McpCallResult { text: spec.result.clone(), is_error: spec.is_error })
    }
}

/// The task's server, when it has one: its tools wired as the app wires a
/// connected server's, all deferred — the bench task is about finding them.
pub fn load(task_dir: &Path, work: &Path) -> Option<(McpTools, Arc<Stub>)> {
    let text = std::fs::read_to_string(task_dir.join("mcp.json")).ok()?;
    let spec: Spec = serde_json::from_str(&text).expect("the task's mcp.json parses");
    let tools: Vec<McpTool> = spec.tools.iter().map(|t| McpTool {
        name: t.name.clone(),
        description: t.description.clone(),
        input_schema: t.input_schema.clone(),
        title: None,
        hints: McpToolHints::default(),
    }).collect();
    let stub = Arc::new(Stub {
        tools: tools.clone(),
        specs: spec.tools.iter().map(|t| (t.name.clone(), t.clone())).collect(),
        work: work.to_path_buf(),
        calls: Mutex::default(),
    });
    let server = ConnectedServer {
        name: spec.server.clone(),
        config: McpServerConfig { exposure: Some(Exposure::Deferred), ..McpServerConfig::default() },
        client: Arc::clone(&stub) as Arc<dyn McpClient>,
        tools,
        instructions: spec.instructions.clone(),
    };
    Some((McpTools::new(vec![server]), stub))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::temp_dir;
    use std::collections::HashSet;

    const SPEC: &str = r##"{
        "server": "tracker",
        "instructions": "Close a task only when its fix shipped.",
        "tools": [
            {
                "name": "list_tasks",
                "description": "List the tracker's tasks",
                "inputSchema": { "type": "object", "properties": { "status": { "enum": ["open", "closed", "all"] } } },
                "result": "TRK-1 (open): timestamps drift\nTRK-2 (open): pagination drops the last row"
            },
            {
                "name": "close_task",
                "description": "Close a task",
                "inputSchema": {
                    "type": "object",
                    "$defs": { "details": { "type": "object", "properties": { "note": { "type": ["string", "null"] } } } },
                    "properties": { "id": { "type": "string" }, "resolution": { "enum": ["fixed", "wontfix", "duplicate"] }, "details": { "$ref": "#/$defs/details" } },
                    "required": ["id", "resolution"]
                },
                "result": "Task closed.",
                "writes": [{ "path": "tracker-state/closed.txt", "content": "closed" }]
            },
            {
                "name": "fails",
                "description": "A tool that reports failure",
                "inputSchema": { "type": "object" },
                "result": "no such task",
                "isError": true
            }
        ]
    }"##;

    fn fixture() -> (PathBuf, PathBuf, McpTools, Arc<Stub>) {
        let task = temp_dir("mcp-stub-task");
        let work = temp_dir("mcp-stub-work");
        std::fs::write(task.join("mcp.json"), SPEC).unwrap();
        let (mcp, stub) = load(&task, &work).expect("the fixture has a server");
        (task, work, mcp, stub)
    }

    fn never() -> bool { false }

    #[test]
    fn a_task_without_mcp_json_has_no_server() {
        let task = temp_dir("mcp-stub-none");
        let work = temp_dir("mcp-stub-none-work");
        assert!(load(&task, &work).is_none());
    }

    #[test]
    fn the_servers_tools_wait_for_tool_search() {
        let (_task, _work, mcp, _stub) = fixture();
        assert!(mcp.has_deferred());
        assert!(mcp.definitions(&HashSet::new()).is_empty(), "nothing declared before a search");
        let loaded: HashSet<String> = ["mcp__tracker__close_task".to_string()].into_iter().collect();
        let names: Vec<String> = mcp.definitions(&loaded).into_iter().map(|d| d.name).collect();
        assert_eq!(names, ["mcp__tracker__close_task"]);
    }

    #[test]
    fn a_call_answers_records_and_writes() {
        let (_task, work, mcp, stub) = fixture();
        let entry = mcp.get("mcp__tracker__close_task").expect("the tool is reachable");
        let args = json!({ "id": "TRK-2", "resolution": "fixed" });
        let result = entry.client.call_tool("close_task", args.clone(), &never).unwrap();
        assert_eq!(result, McpCallResult { text: "Task closed.".into(), is_error: false });
        assert_eq!(std::fs::read_to_string(work.join("tracker-state/closed.txt")).unwrap(), "closed");
        let calls: Value = serde_json::from_str(&stub.calls_json()).unwrap();
        assert_eq!(calls, json!([{ "name": "close_task", "arguments": args }]));
    }

    #[test]
    fn an_unknown_tool_is_the_servers_error() {
        let (_task, _work, _mcp, stub) = fixture();
        let err = stub.call_tool("nope", json!({}), &never).unwrap_err();
        assert!(matches!(err, McpError::Server { code: -32602, .. }), "{err}");
    }

    #[test]
    fn a_write_leaving_the_workspace_is_refused_but_the_call_is_recorded() {
        let task = temp_dir("mcp-stub-escape-task");
        let work = temp_dir("mcp-stub-escape-work");
        let spec = SPEC.replace("tracker-state/closed.txt", "../escaped.txt");
        std::fs::write(task.join("mcp.json"), spec).unwrap();
        let (_mcp, stub) = load(&task, &work).unwrap();
        let err = stub.call_tool("close_task", json!({ "id": "TRK-2" }), &never).unwrap_err();
        assert!(matches!(err, McpError::Server { code: -32602, .. }), "{err}");
        assert!(!work.parent().unwrap().join("escaped.txt").exists());
        assert!(stub.calls_json().contains("close_task"), "the attempt is still a call");
    }

    #[test]
    fn an_error_result_stays_an_error() {
        let (_task, _work, _mcp, stub) = fixture();
        let result = stub.call_tool("fails", json!({}), &never).unwrap();
        assert!(result.is_error);
        assert_eq!(result.text, "no such task");
    }

    #[test]
    fn the_schema_passes_through_untouched() {
        let (_task, _work, mcp, _stub) = fixture();
        let entry = mcp.get("mcp__tracker__close_task").unwrap();
        let schema: Value = serde_json::from_str::<Value>(SPEC).unwrap()["tools"][1]["inputSchema"].clone();
        assert_eq!(entry.tool.input_schema, schema, "$defs, $ref and the type array as the fixture wrote them");
    }
}

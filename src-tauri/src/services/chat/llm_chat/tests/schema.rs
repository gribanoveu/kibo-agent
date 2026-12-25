use super::*;

use crate::domain::agents::mcp::{McpCallResult, McpClient, McpError, McpTool, McpToolHints};
use std::sync::atomic::{AtomicUsize, Ordering};

// ------------------------------------------- the schema a call is checked by

/// A server whose tools take an integer id: a call that does not fit the
/// schema must never reach it, and every call that does is counted.
struct Typed {
    calls: Arc<AtomicUsize>,
}

impl McpClient for Typed {
    fn list_tools(&self) -> Result<Vec<McpTool>, McpError> {
        Ok(vec![])
    }
    fn call_tool(&self, name: &str, arguments: serde_json::Value, _: &dyn Fn() -> bool) -> Result<McpCallResult, McpError> {
        self.calls.fetch_add(1, Ordering::SeqCst);
        Ok(McpCallResult { text: format!("{name} got {arguments}"), is_error: false })
    }
}

fn typed_server(label: &str, steps: Vec<Step>) -> (Harness, Arc<AtomicUsize>) {
    let calls = Arc::new(AtomicUsize::new(0));
    let mut h = harness(label, steps);
    let schema = serde_json::json!({
        "type": "object",
        "properties": { "id": { "type": "integer" } },
        "required": ["id"]
    });
    let tool = |name: &str, hints: McpToolHints| McpTool {
        name: name.into(),
        description: "Finds things.".into(),
        input_schema: schema.clone(),
        hints,
        ..Default::default()
    };
    h.mcp = McpTools::new(vec![crate::domain::agents::mcp::ConnectedServer {
        name: "tracker".into(),
        config: Default::default(),
        client: Arc::new(Typed { calls: calls.clone() }),
        tools: vec![
            tool("find", McpToolHints { read_only: true, destructive: false }),
            tool("close", McpToolHints { read_only: false, destructive: true }),
        ],
        instructions: None,
    }]);
    (h, calls)
}

/// The server never sees a call the schema refuses, and the model reads why
/// — with the schema, which its history may no longer carry.
#[test]
fn an_mcp_call_of_the_wrong_type_never_reaches_the_server() {
    let steps = vec![asks(vec![wants("m1", "mcp__tracker__find", r#"{"id":"abc"}"#)]), text("done")];
    let (h, calls) = typed_server("schema-mcp-refused", steps);

    let outcome = h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("turn");

    let ChatStreamOutcome::Done(done) = outcome else { panic!("{outcome:?}") };
    let result = done.history.iter().find(|m| m.tool_call_id.as_deref() == Some("m1")).expect("a result");
    let said = result.content.as_deref().unwrap_or_default();
    assert!(said.contains("id:"), "{said}");
    assert!(said.contains("Its schema"), "{said}");
    assert_eq!(calls.load(Ordering::SeqCst), 0, "the server was asked");
}

/// The card shows the call that will run, not the spelling that was sent.
#[test]
fn the_approval_card_shows_the_repaired_arguments() {
    let steps = vec![asks(vec![wants("m1", "mcp__tracker__close", r#"{"id":"7"}"#)]), text("done")];
    let (mut h, _calls) = typed_server("schema-mcp-card", steps);
    h.approval = asking();

    let outcome = h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("turn");

    let ChatStreamOutcome::PendingApproval(pending) = outcome else { panic!("{outcome:?}") };
    let args: serde_json::Value = serde_json::from_str(&pending.calls[0].arguments).expect("json");
    assert_eq!(args["id"], serde_json::json!(7), "{args}");
}

/// A repaired call runs with the repaired value, is logged as what ran, and
/// the model is told what was changed.
#[test]
fn a_repaired_call_runs_and_says_so() {
    let steps = vec![asks(vec![wants("c1", "readFile", r#"{"path":"a.txt","startLine":"2"}"#)]), text("done")];
    let h = harness("schema-repair", steps);
    std::fs::write(h.root.join("a.txt"), "one\ntwo\n").expect("a file to read");

    let outcome = h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("turn");

    let ChatStreamOutcome::Done(done) = outcome else { panic!("{outcome:?}") };
    let result = done.history.iter().find(|m| m.tool_call_id.as_deref() == Some("c1")).expect("a result");
    let said = result.content.as_deref().unwrap_or_default();
    assert!(said.starts_with("[The arguments were repaired"), "{said}");
    assert!(said.contains("startLine"), "{said}");
    assert!(said.contains("two"), "the range was not the repaired one: {said}");

    let logged = h.logged.lock().unwrap();
    let entry = logged.iter().find(|e| e.tool == "readFile").expect("a log entry");
    assert_eq!(entry.args["args"]["startLine"], serde_json::json!(2), "{:?}", entry.args);
    drop(logged);

    // The history agrees with what ran: the dedupe and the clearing of stale
    // results key on these arguments too.
    let assistant = done
        .history
        .iter()
        .find(|m| m.tool_calls.iter().any(|c| c.id == "c1"))
        .expect("the assistant's own round");
    let sent: serde_json::Value = serde_json::from_str(&assistant.tool_calls[0].arguments).expect("json");
    assert_eq!(sent["startLine"], serde_json::json!(2), "{sent}");
}

/// A repair of the shape, not only of a spelling: an array of objects sent
/// as JSON text is put back before the preflight parses the arguments, which
/// takes the tool's spelling strictly — otherwise the repair is owed and
/// never lands (decision 7).
#[test]
fn a_structural_repair_reaches_a_built_in_tool() {
    let steps = vec![
        asks(vec![wants(
            "e1",
            "editFile",
            r#"{"path":"a.txt","edits":"[{\"old\":\"one\",\"new\":\"ONE\"}]"}"#,
        )]),
        text("done"),
    ];
    let h = harness("schema-structural-repair", steps);
    std::fs::write(h.root.join("a.txt"), "one\ntwo\n").expect("a file to edit");

    let outcome = h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("turn");

    let ChatStreamOutcome::Done(done) = outcome else { panic!("{outcome:?}") };
    let result = done.history.iter().find(|m| m.tool_call_id.as_deref() == Some("e1")).expect("a result");
    let said = result.content.as_deref().unwrap_or_default();
    assert!(said.starts_with("[The arguments were repaired"), "{said}");
    assert_eq!(std::fs::read_to_string(h.root.join("a.txt")).expect("the edited file"), "ONE\ntwo\n");
}

/// A field the schema does not name is a mistake the model reads, not one
/// serde ignores — every built-in's schema is closed.
#[test]
fn an_extra_key_in_a_built_in_call_is_an_error() {
    let steps = vec![asks(vec![wants("c1", "listFiles", r#"{"path":".","recursive":true}"#)]), text("done")];
    let h = harness("schema-extra-key", steps);

    let outcome = h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("turn");

    let ChatStreamOutcome::Done(done) = outcome else { panic!("{outcome:?}") };
    let result = done.history.iter().find(|m| m.tool_call_id.as_deref() == Some("c1")).expect("a result");
    let said = result.content.as_deref().unwrap_or_default();
    assert!(said.contains("unexpected field"), "{said}");
    assert!(said.contains("recursive"), "{said}");
}

/// The schema is no stricter than the parser: a `todo` call without `op`, one
/// whose tasks are objects (extra keys and all), and one with a lone string —
/// the parser reads them all from the fields they carry, and a check that
/// refused them would undo what the parser was made lenient for.
#[test]
fn a_todo_call_the_parser_reads_is_not_refused_by_the_check() {
    let steps = vec![
        asks(vec![wants("t1", "todo", r#"{"tasks":[{"content":"Fix the parser"}]}"#)]),
        asks(vec![wants("t2", "todo", r#"{"status":"completed","note":"done"}"#)]),
        asks(vec![wants("t3", "todo", r#"{"op":"write","tasks":"Fix the parser"}"#)]),
        asks(vec![wants("t4", "todo", r#"{"tasks":[{"title":"Fix the parser","status":"pending"}]}"#)]),
        text("done"),
    ];
    let h = harness("schema-todo-lenient", steps);

    let outcome = h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("turn");

    let ChatStreamOutcome::Done(done) = outcome else { panic!("{outcome:?}") };
    let answer = |id: &str| {
        let result = done.history.iter().find(|m| m.tool_call_id.as_deref() == Some(id)).expect("a result");
        result.content.as_deref().unwrap_or_default().to_string()
    };
    for id in ["t1", "t2", "t3", "t4"] {
        assert!(answer(id).contains("Fix the parser") || id == "t2", "{id}: {}", answer(id));
    }
    // A task object is its title, never its JSON text.
    assert!(!answer("t1").contains("content"), "{}", answer("t1"));
    assert!(!answer("t4").contains("status"), "{}", answer("t4"));
    // Every one of them ran: the check refused none.
    let logged = h.logged.lock().unwrap();
    let calls: Vec<_> = logged.iter().filter(|e| e.tool == "todo").collect();
    assert_eq!(calls.len(), 4, "{logged:?}");
    for entry in calls {
        assert_eq!(entry.status, CallStatus::Ok, "{:?}", entry.error);
    }
}

/// A value the parser takes through an alias is not refused for it: `offer`
/// reads `"implement"` as `plan`, and the schema names it.
#[test]
fn an_alias_the_parser_takes_is_not_refused() {
    let steps = vec![
        asks(vec![wants("o1", "offer", r#"{"kind":"implement","reason":"the plan is ready"}"#)]),
        text("done"),
    ];
    let mut h = harness("schema-offer-alias", steps);
    // `implement` is `plan`, and a plan offer needs a plan behind it.
    h.plan = Some("CW-3: callTool".into());

    let outcome = h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("turn");

    let ChatStreamOutcome::Done(done) = outcome else { panic!("{outcome:?}") };
    assert!(done.history.iter().any(|m| m.tool_call_id.as_deref() == Some("o1")));
    let logged = h.logged.lock().unwrap();
    let entry = logged.iter().find(|e| e.tool == "offer").expect("a log entry");
    assert_eq!(entry.status, CallStatus::Ok, "{:?}", entry.error);
}

/// A `callTool` runs the tool it names; the history keeps the wrapper, so
/// no request ever names a tool it did not declare.
#[test]
fn a_wrapper_runs_the_tool_it_names_and_the_history_keeps_it() {
    let steps = vec![
        asks(vec![wants("c1", "callTool", r#"{"name":"readFile","arguments":{"path":"a.txt"}}"#)]),
        text("done"),
    ];
    let mut h = harness("wrapper-runs", steps);
    // A narrow window keeps `callTool` offered: the wrappers wait behind the
    // search beside a declared set only when a server is search-only.
    h.session.context_limit = Some(1_000);
    std::fs::write(h.root.join("a.txt"), "hello").expect("a file to read");

    let outcome = h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("turn");

    assert!(tool_names(&h.provider.requests()[0]).contains(&"callTool".to_string()), "the wrapper was offered");
    let ChatStreamOutcome::Done(done) = outcome else { panic!("{outcome:?}") };
    let result = done.history.iter().find(|m| m.tool_call_id.as_deref() == Some("c1")).expect("a result");
    assert!(result.content.as_deref().unwrap_or_default().contains("hello"), "{:?}", result.content);

    // The history says what the model wrote: the wrapper, not the inner name.
    let assistant = done.history.iter().find(|m| m.tool_calls.iter().any(|c| c.id == "c1")).expect("the assistant's round");
    assert_eq!(assistant.tool_calls[0].name, "callTool");
    // The log says what ran.
    let logged = h.logged.lock().unwrap();
    assert!(logged.iter().any(|e| e.tool == "readFile"), "{:?}", logged.iter().map(|e| &e.tool).collect::<Vec<_>>());
}

/// The wrapper is no way around the gates: the inner tool passes the same
/// checks as a direct call, and a refusal names it.
#[test]
fn a_wrapper_cannot_reach_a_tool_the_mode_does_not_offer() {
    let steps = vec![
        asks(vec![wants("c1", "callTool", r#"{"name":"writeFile","arguments":{"path":"a.txt","content":"x"}}"#)]),
        text("done"),
    ];
    let mut h = harness("wrapper-gate", steps);
    h.mode = ConversationMode::Review;

    let outcome = h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("turn");

    let ChatStreamOutcome::Done(done) = outcome else { panic!("{outcome:?}") };
    let result = done.history.iter().find(|m| m.tool_call_id.as_deref() == Some("c1")).expect("a result");
    let said = result.content.as_deref().unwrap_or_default();
    assert!(said.contains("writeFile") && said.contains("not available"), "{said}");
    assert!(!h.root.join("a.txt").exists());
}

/// A wrapper the request does not declare is refused, not run: `callTool`
/// wraps a tool that is declared by its own name already, and `toolSearch`
/// has nothing to find — and a call to a name the request never carried
/// would go into the history the provider is sent
/// (`docs/69-tool-call-wrapper.md`, decisions 2 and 4).
#[test]
fn a_wrapper_the_request_does_not_declare_is_refused() {
    let steps = vec![
        asks(vec![wants("c1", "callTool", r#"{"name":"readFile","arguments":{"path":"a.txt"}}"#)]),
        asks(vec![wants("s1", "toolSearch", r#"{"query":"anything"}"#)]),
        text("done"),
    ];
    let mut h = harness("wrapper-unoffered", steps);
    h.session.context_limit = Some(200_000);
    std::fs::write(h.root.join("a.txt"), "hello").expect("a file to read");

    let outcome = h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("turn");

    let ChatStreamOutcome::Done(done) = outcome else { panic!("{outcome:?}") };
    let said = |id: &str| {
        done.history.iter().find(|m| m.tool_call_id.as_deref() == Some(id)).and_then(|m| m.content.clone()).unwrap_or_default()
    };
    assert!(said("c1").contains("`callTool` is not offered") && said("c1").contains("Call the tool directly"), "{}", said("c1"));
    assert!(!said("c1").contains("hello"), "the wrapped read ran anyway: {}", said("c1"));
    assert!(said("s1").contains("`toolSearch` is not offered"), "{}", said("s1"));
    let requests = h.provider.requests();
    let names = tool_names(&requests[0]);
    assert!(names.iter().all(|name| name != "toolSearch" && name != "callTool"), "{names:?}");
    for request in &requests[1..] {
        assert_eq!(tool_names(request), names, "a refused wrapper changed the tools");
    }
}

#[test]
fn a_wrapper_around_a_wrapper_is_refused() {
    let steps = vec![
        asks(vec![wants("c1", "callTool", r#"{"name":"callTool","arguments":{"name":"readFile"}}"#)]),
        text("done"),
    ];
    let h = harness("wrapper-wrapper", steps);

    let outcome = h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("turn");

    let ChatStreamOutcome::Done(done) = outcome else { panic!("{outcome:?}") };
    let result = done.history.iter().find(|m| m.tool_call_id.as_deref() == Some("c1")).expect("a result");
    let said = result.content.as_deref().unwrap_or_default();
    assert!(said.contains("inside callTool"), "{said}");
}

/// \"Always allow\" is the inner tool's, as the card's name is.
#[test]
fn always_allow_is_the_inner_tools_name() {
    let steps = vec![
        asks(vec![wants("r1", "readFile", r#"{"path":"a.txt"}"#)]),
        asks(vec![wants("d1", "callTool", r#"{"name":"delete","arguments":{"path":"a.txt"}}"#)]),
        text("done"),
    ];
    let mut h = harness("wrapper-allow", steps);
    // A narrow window keeps `delete`'s wrapper offered.
    h.session.context_limit = Some(1_000);
    std::fs::write(h.root.join("a.txt"), "bye").expect("a file");
    h.approval = asking();
    h.approval.allow_always("delete").unwrap();

    let outcome = h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("turn");

    assert!(matches!(outcome, ChatStreamOutcome::Done(_)), "a card for a wrapped call: {outcome:?}");
    assert!(!h.root.join("a.txt").exists(), "the allowed delete did not run");
}

/// A search's result is folded like the rest of the history; its schemas ride
/// into the summary, so the found tool stays callable after a compaction, and
/// the mode does not flip back to declaring it (`docs/69-tool-call-wrapper.md`,
/// decision 10).
#[test]
fn a_found_tool_survives_a_compaction() {
    let found = "Found. Call one with `callTool`: …\n\n### `mcp__tracker__find` (tracker)\nFinds things.\narguments schema: {\"type\":\"object\",\"properties\":{\"id\":{\"type\":\"integer\"}},\"required\":[\"id\"]}";
    let mut history = long_conversation();
    history.insert(
        4,
        LlmMessage {
            role: LlmRole::Assistant,
            content: None,
            tool_call_id: None,
            tool_calls: vec![LlmToolCall { id: "s1".into(), name: "toolSearch".into(), arguments: r#"{"query":"find"}"#.into() }],
            native_content: None,
            images: Vec::new(),
        },
    );
    history.insert(5, LlmMessage::tool_result("s1", found));

    let steps = vec![
        asks(vec![wants("c1", "callTool", r#"{"name":"mcp__tracker__find","arguments":{"id":7}}"#)]),
        text("done"),
    ];
    let (mut h, calls) = typed_server("wrapper-compaction", steps);
    // A window the conversation no longer fits: the loop folds it before the
    // first round, and the search goes with it.
    h.session.context_limit = Some(45_000);

    let outcome = h.run(|turn| stream(turn, history, vec![])).expect("turn");

    assert!(matches!(outcome, ChatStreamOutcome::Done(_)), "{outcome:?}");
    let requests = h.provider.requests();
    let kept = requests
        .iter()
        .flat_map(|r| &r.messages)
        .filter_map(|m| m.content.as_deref())
        .any(|c| c.contains(crate::domain::chat::compaction::DISCOVERED_TOOLS) && c.contains("mcp__tracker__find") && c.contains("arguments schema"));
    assert!(kept, "the summary lost the schema");
    assert!(tool_names(&requests[0]).contains(&"callTool".to_string()), "the mode flipped back: {:?}", tool_names(&requests[0]));
    assert_eq!(calls.load(Ordering::SeqCst), 1, "the found tool did not run");
}

/// Shown an earlier summary, the summarizer echoes our header; the sections
/// are added before the file lists, so the echo's cut does not take them
/// (`docs/69-tool-call-wrapper.md`, CW-6 review).
#[test]
fn an_echoed_header_does_not_take_the_files_out_of_a_compaction() {
    let found = "Found. Call one with `callTool`: …\n\n### `mcp__tracker__find` (tracker)\nFinds things.\narguments schema: {\"type\":\"object\"}";
    let search = LlmMessage {
        role: LlmRole::Assistant,
        content: None,
        tool_call_id: None,
        tool_calls: vec![LlmToolCall { id: "s1".into(), name: "toolSearch".into(), arguments: r#"{"query":"find"}"#.into() }],
        native_content: None,
        images: Vec::new(),
    };
    let write = LlmMessage {
        role: LlmRole::Assistant,
        content: None,
        tool_call_id: None,
        tool_calls: vec![LlmToolCall { id: "w1".into(), name: "writeFile".into(), arguments: r#"{"path":"src/a.rs","content":"x"}"#.into() }],
        native_content: None,
        images: Vec::new(),
    };
    let mut history = long_conversation();
    history.insert(2, crate::domain::chat::compaction::summary_message(&crate::domain::chat::compaction::with_discovered_tools("earlier", &[])) .into());
    history.insert(4, search);
    history.insert(5, LlmMessage::tool_result("s1", found));
    history.insert(6, write);
    history.insert(7, LlmMessage::tool_result("w1", "written"));

    let (mut h, _calls) = typed_server("wrapper-echo", vec![text("done")]);
    h.session.context_limit = Some(45_000);

    let outcome = h.run(|turn| stream(turn, history, vec![])).expect("turn");

    let ChatStreamOutcome::Done(done) = outcome else { panic!("{outcome:?}") };
    let summary = done
        .history
        .iter()
        .find(|m| m.content.as_deref().is_some_and(|c| c.starts_with(crate::domain::chat::compaction::SUMMARY_PREFIX)))
        .and_then(|m| m.content.clone())
        .expect("a summary");
    assert!(summary.contains("<modified-files>"), "the files went with the echo: {summary}");
    assert!(summary.contains("src/a.rs"), "{summary}");
    assert!(summary.contains("mcp__tracker__find"), "{summary}");
}

/// A refused call is a call: it costs the round its weight, or a model that
/// keeps sending refusals spins for free (`round_cost`).
#[test]
fn a_refused_call_costs_the_loop_its_budget() {
    let steps = vec![
        asks(vec![wants("c1", "callTool", r#"{"name":"noSuchTool","arguments":{}}"#)]),
        asks(vec![wants("c2", "callTool", r#"{"name":"anotherGhost","arguments":{}}"#)]),
        text("done"),
    ];
    let (mut h, _calls) = typed_server("wrapper-budget", steps);
    // A narrow window keeps `callTool` offered.
    h.session.context_limit = Some(1_000);
    h.session.limits.budget = 2;

    let outcome = h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("turn");

    let ChatStreamOutcome::Done(done) = outcome else { panic!("{outcome:?}") };
    assert!(done.limit_reached.is_some(), "the budget never ran out: {done:?}");
    assert_eq!(h.provider.requests().len(), 2, "a third round was asked for");
}

/// An unknown name under `callTool` says how to find the right one
/// (`docs/69-tool-call-wrapper.md`, decision 5).
#[test]
fn an_unknown_name_says_to_search_first() {
    let steps = vec![
        asks(vec![wants("c1", "callTool", r#"{"name":"noSuchTool","arguments":{}}"#)]),
        text("done"),
    ];
    let (mut h, _calls) = typed_server("wrapper-advice", steps);
    h.session.context_limit = Some(1_000);

    let outcome = h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("turn");

    let ChatStreamOutcome::Done(done) = outcome else { panic!("{outcome:?}") };
    let said = done
        .history
        .iter()
        .find(|m| m.tool_call_id.as_deref() == Some("c1"))
        .and_then(|m| m.content.clone())
        .expect("a refusal");
    assert!(said.contains("unknown tool: noSuchTool"), "{said}");
    assert!(said.contains("`toolSearch` first"), "{said}");
}

/// A repair made before the card is still owed to the model after it: the
/// checkpoint carries the note beside the repaired call.
#[test]
fn a_repaired_call_approved_after_a_pause_still_says_so() {
    use crate::domain::chat::turn::ToolCallDecision;

    let steps = vec![asks(vec![wants("m1", "mcp__tracker__close", r#"{"id":"7"}"#)]), text("done")];
    let (mut h, calls) = typed_server("schema-mcp-resume", steps);
    h.approval = asking();

    let paused = h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("turn");
    let ChatStreamOutcome::PendingApproval(checkpoint) = paused else { panic!("{paused:?}") };
    assert!(checkpoint.calls[0].note.as_deref().unwrap_or_default().contains("id"), "{:?}", checkpoint.calls[0].note);

    let decisions = vec![ToolCallDecision { id: "m1".into(), approved: true, reason: None }];
    let resumed = h.run(|turn| resume(turn, checkpoint, decisions)).expect("resume");

    let ChatStreamOutcome::Done(done) = resumed else { panic!("{resumed:?}") };
    let result = done.history.iter().find(|m| m.tool_call_id.as_deref() == Some("m1")).expect("a result");
    let said = result.content.as_deref().unwrap_or_default();
    assert!(said.starts_with("[The arguments were repaired"), "{said}");
    assert_eq!(calls.load(Ordering::SeqCst), 1);
}

use super::*;
use stage::{done_history, notes_of, system_says};

// ------------------------------------------------------------------ MCP

/// A server that answers every call with its name and arguments.
pub(super) struct Echo;
impl crate::domain::agents::mcp::McpClient for Echo {
    fn list_tools(&self) -> Result<Vec<crate::domain::agents::mcp::McpTool>, crate::domain::agents::mcp::McpError> {
        Ok(vec![])
    }
    fn call_tool(
        &self,
        name: &str,
        arguments: serde_json::Value,
        _: &dyn Fn() -> bool,
    ) -> Result<crate::domain::agents::mcp::McpCallResult, crate::domain::agents::mcp::McpError> {
        Ok(crate::domain::agents::mcp::McpCallResult { text: format!("{name} got {arguments}"), is_error: false })
    }
}

pub(super) fn with_server(mut h: Harness, weight: u32) -> Harness {
    use crate::domain::agents::mcp::{McpTool, McpToolHints};
    let tool = |name: &str, hints: McpToolHints| McpTool {
        name: name.into(),
        description: "Finds issues.".into(),
        input_schema: serde_json::json!({"type": "object"}),
        hints,
        ..Default::default()
    };
    h.mcp = McpTools::new(vec![crate::domain::agents::mcp::ConnectedServer {
        name: "tracker".into(),
        config: crate::domain::agents::mcp::McpServerConfig { weight: Some(weight), ..Default::default() },
        client: Arc::new(Echo),
        tools: vec![
            tool("find", McpToolHints::default()),
            tool("list", McpToolHints { read_only: true, destructive: false }),
            tool("purge", McpToolHints { read_only: false, destructive: true }),
        ],
        instructions: Some("Find before you purge.".into()),
    }]);
    h
}

/// What a server says about using its tools reaches the model, as the
/// server's own words.
#[test]
fn a_servers_instructions_are_in_the_prompt() {
    let h = with_server(harness("mcp-instructions", vec![text("hi")]), 3);
    h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("finishes");
    let sent = &h.provider.requests()[0].messages;
    let said = sent.iter().filter_map(|m| m.content.as_deref()).find(|c| c.contains("## MCP servers")).expect("said");
    assert!(said.contains("### tracker\n\nFind before you purge."), "{said}");
}

/// A server connected while the chat goes on leaves the prompt's section as
/// the chat began it — the provider's cached prefix holds — and its tools are
/// offered anyway: the section is frozen, the calls are not
/// (`docs/89-mcp-section-frozen.md`).
#[test]
fn a_server_connected_mid_chat_leaves_the_section_alone() {
    let server = |name: &str, instructions: &str| crate::domain::agents::mcp::ConnectedServer {
        name: name.into(),
        config: Default::default(),
        client: Arc::new(Echo),
        tools: vec![crate::domain::agents::mcp::McpTool {
            name: "find".into(),
            description: "Finds things.".into(),
            input_schema: serde_json::json!({"type": "object"}),
            ..Default::default()
        }],
        instructions: Some(instructions.into()),
    };
    let mut h = harness("mcp-section-frozen", vec![text("one"), text("two"), text("three")]);
    h.mcp = McpTools::new(vec![server("tracker", "Find before you purge.")]);
    h.frozen = Some(Frozen { mcp: Some(h.mcp.notes().to_vec()), folder: place_of(&h.root), ..Frozen::default() });

    let first = done_history(h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("finishes"));

    h.mcp = McpTools::new(vec![server("tracker", "Find before you purge."), server("wiki", "Read the wiki.")]);
    let mut history = first;
    history.push(LlmMessage::user("again"));
    let second = done_history(h.run(|turn| stream(turn, history, vec![])).expect("finishes"));

    let requests = h.provider.requests();
    let systems = |request: &ChatRequest| request.messages.iter().filter(|m| m.role == LlmRole::System).cloned().collect::<Vec<_>>();
    assert_eq!(
        crate::domain::llm::request_marker::fingerprint(&systems(&requests[0]), &[], &[]).system,
        crate::domain::llm::request_marker::fingerprint(&systems(&requests[1]), &[], &[]).system,
        "connecting a server rewrote the prefix"
    );
    assert!(system_says(&requests[1], "### tracker"), "the server the chat began with");
    assert!(!system_says(&requests[1], "### wiki"), "the new one is not in the prompt");
    assert!(tool_names(&requests[1]).iter().any(|name| name == "mcp__wiki__find"), "its tools are offered anyway");

    // The server's own instructions change while the chat goes on: the
    // section keeps saying what the first turn read.
    h.mcp = McpTools::new(vec![server("tracker", "Purge only after a backup."), server("wiki", "Read the wiki.")]);
    let mut history = second;
    history.push(LlmMessage::user("once more"));
    h.run(|turn| stream(turn, history, vec![])).expect("finishes");

    let requests = h.provider.requests();
    assert_eq!(
        crate::domain::llm::request_marker::fingerprint(&systems(&requests[0]), &[], &[]).system,
        crate::domain::llm::request_marker::fingerprint(&systems(&requests[2]), &[], &[]).system,
        "changed instructions rewrote the prefix"
    );
    assert!(system_says(&requests[2], "Find before you purge.") && !system_says(&requests[2], "Purge only after a backup."));
}

/// A big server the chat began with, switched off since: the section keeps
/// its name and its instructions, but does not send the model to a search the
/// request no longer declares — the counts are the live pool's word.
#[test]
fn a_departed_server_does_not_send_the_model_to_a_search_it_cannot_call() {
    let big = crate::domain::agents::mcp::ConnectedServer {
        name: "big".into(),
        config: Default::default(),
        client: Arc::new(Echo),
        tools: (0..11)
            .map(|i| crate::domain::agents::mcp::McpTool {
                name: format!("t{i}"),
                description: "Does a thing.".into(),
                input_schema: serde_json::json!({"type": "object"}),
                ..Default::default()
            })
            .collect(),
        instructions: Some("Read before you write.".into()),
    };
    let mut h = harness("mcp-section-departed", vec![text("one"), text("two")]);
    h.session.context_limit = Some(200_000);
    h.mcp = McpTools::new(vec![big]);
    h.frozen = Some(Frozen { mcp: Some(h.mcp.notes().to_vec()), folder: place_of(&h.root), ..Frozen::default() });

    let first = done_history(h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("finishes"));
    let requests = h.provider.requests();
    assert!(system_says(&requests[0], "found with toolSearch"), "a big server waits for the search");
    assert!(tool_names(&requests[0]).iter().any(|name| name == "toolSearch"), "and the search is declared");

    h.mcp = McpTools::default();
    let mut history = first;
    history.push(LlmMessage::user("again"));
    h.run(|turn| stream(turn, history, vec![])).expect("finishes");

    let requests = h.provider.requests();
    let last = requests.last().expect("a second request");
    assert!(system_says(last, "### big"), "the name the chat began with stays");
    assert!(system_says(last, "Read before you write."), "its instructions stay");
    assert!(!system_says(last, "found with toolSearch"), "no search it cannot call");
    assert!(!tool_names(last).iter().any(|name| name == "toolSearch"), "the request does not declare it");
}

/// A server that grew past the per-server ceiling between turns: the section
/// says its tools wait for the search, as the request declares them — the
/// counts are the live pool's word, not the first turn's.
#[test]
fn a_server_that_grew_says_its_tools_wait_for_the_search() {
    let server = |count: usize| crate::domain::agents::mcp::ConnectedServer {
        name: "tracker".into(),
        config: Default::default(),
        client: Arc::new(Echo),
        tools: (0..count)
            .map(|i| crate::domain::agents::mcp::McpTool {
                name: format!("t{i}"),
                description: "Does a thing.".into(),
                input_schema: serde_json::json!({"type": "object"}),
                ..Default::default()
            })
            .collect(),
        instructions: Some("Find before you purge.".into()),
    };
    let mut h = harness("mcp-section-grew", vec![text("one"), text("two")]);
    h.session.context_limit = Some(200_000);
    h.mcp = McpTools::new(vec![server(2)]);
    h.frozen = Some(Frozen { mcp: Some(h.mcp.notes().to_vec()), folder: place_of(&h.root), ..Frozen::default() });

    let first = done_history(h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("finishes"));
    assert!(!system_says(&h.provider.requests()[0], "found with toolSearch"), "two tools are declared as they are");

    h.mcp = McpTools::new(vec![server(11)]);
    let mut history = first;
    history.push(LlmMessage::user("again"));
    h.run(|turn| stream(turn, history, vec![])).expect("finishes");

    let requests = h.provider.requests();
    let last = requests.last().expect("a second request");
    assert!(system_says(last, "### tracker — 11 tools found with toolSearch"), "the section says what the pool says now");
    assert!(tool_names(last).iter().any(|name| name == "toolSearch"), "and the search is declared");
}

/// A snapshot taken before the field existed reads the servers live: an old
/// chat must not lose the instructions of the servers it works with.
#[test]
fn a_snapshot_from_before_the_field_reads_the_servers_live() {
    let mut h = with_server(harness("mcp-section-old", vec![text("one")]), 3);
    h.frozen = Some(Frozen { folder: place_of(&h.root), ..Frozen::default() });

    h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("finishes");

    assert!(system_says(&h.provider.requests()[0], "### tracker\n\nFind before you purge."));
}

/// A chat that began with no servers is not given a section later: the
/// snapshot says none, and none is what the prompt says.
#[test]
fn a_chat_that_began_without_servers_is_not_given_a_section() {
    let mut h = with_server(harness("mcp-section-none", vec![text("one")]), 3);
    h.frozen = Some(Frozen { mcp: Some(Vec::new()), folder: place_of(&h.root), ..Frozen::default() });

    h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("finishes");

    let requests = h.provider.requests();
    assert!(!system_says(&requests[0], "## MCP servers"), "no section");
    assert!(tool_names(&requests[0]).iter().any(|name| name.starts_with("mcp__tracker__")), "the tools are offered anyway");
}

/// The frozen list is said in this round's mode: declared up front, the
/// section does not send the model to a search for tools it already has.
#[test]
fn the_frozen_section_follows_this_round_s_mode() {
    let said = |limit: u32| {
        let mut h = with_deferred(harness(&format!("mcp-section-mode-{limit}"), vec![text("one")]));
        h.session.context_limit = Some(limit);
        h.frozen = Some(Frozen { mcp: Some(h.mcp.notes().to_vec()), folder: place_of(&h.root), ..Frozen::default() });
        h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("finishes");
        h.provider.requests()[0].messages.iter().filter_map(|m| m.content.as_deref()).find(|c| c.contains("## MCP servers")).expect("the section").to_string()
    };

    assert!(said(1_000).contains("### tracker — 1 tool found with toolSearch"), "a narrow window waits for the search");
    assert!(said(200_000).contains("### tracker\n"), "a wide window declares them");
    assert!(!said(200_000).contains("found with toolSearch"), "and does not send the model searching");
}

/// The set the prompt does not name is said in a note: once, in the history,
/// while the prompt keeps the prefix the provider has cached.
#[test]
fn a_server_connected_mid_chat_is_said_in_a_note() {
    let server = |name: &str, instructions: &str| crate::domain::agents::mcp::ConnectedServer {
        name: name.into(),
        config: Default::default(),
        client: Arc::new(Echo),
        tools: vec![crate::domain::agents::mcp::McpTool {
            name: "find".into(),
            description: "Finds things.".into(),
            input_schema: serde_json::json!({"type": "object"}),
            ..Default::default()
        }],
        instructions: Some(instructions.into()),
    };
    let mut h = harness("mcp-note-connected", vec![text("one"), text("two"), text("three")]);
    h.mcp = McpTools::new(vec![server("tracker", "Find before you purge.")]);
    h.frozen = Some(Frozen { mcp: Some(h.mcp.notes().to_vec()), folder: place_of(&h.root), ..Frozen::default() });

    let first = done_history(h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("finishes"));
    assert!(notes_of(&first, "MCP servers").is_empty(), "nothing changed yet");

    h.mcp = McpTools::new(vec![server("tracker", "Find before you purge."), server("wiki", "Read the wiki.")]);
    let mut history = first;
    history.push(LlmMessage::user("again"));
    let second = done_history(h.run(|turn| stream(turn, history, vec![])).expect("finishes"));

    let notes = notes_of(&second, "MCP servers");
    assert_eq!(notes.len(), 1, "one note, not one per round: {notes:?}");
    assert!(notes[0].contains("### wiki") && notes[0].contains("Read the wiki."), "{}", notes[0]);
    assert!(second.iter().any(|m| m.role == LlmRole::User && m.content.as_deref() == Some("again")), "the user's message is left as they wrote it");

    let mut history = second;
    history.push(LlmMessage::user("once more"));
    let third = done_history(h.run(|turn| stream(turn, history, vec![])).expect("finishes"));
    assert_eq!(notes_of(&third, "MCP servers").len(), 1, "the same set is not said twice");
}

/// A second change of the set is said again: the latest note, not any, is
/// what the history is compared with.
#[test]
fn a_second_change_of_the_set_is_said_again() {
    let server = |name: &str| crate::domain::agents::mcp::ConnectedServer {
        name: name.into(),
        config: Default::default(),
        client: Arc::new(Echo),
        tools: vec![crate::domain::agents::mcp::McpTool {
            name: "find".into(),
            description: "Finds things.".into(),
            input_schema: serde_json::json!({"type": "object"}),
            ..Default::default()
        }],
        instructions: Some(format!("Use {name} carefully.")),
    };
    let mut h = harness("mcp-note-twice", vec![text("one"), text("two"), text("three")]);
    h.mcp = McpTools::new(vec![server("tracker")]);
    h.frozen = Some(Frozen { mcp: Some(h.mcp.notes().to_vec()), folder: place_of(&h.root), ..Frozen::default() });

    let mut names = vec!["tracker"];
    let mut history = done_history(h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("finishes"));
    for name in ["wiki", "jira"] {
        names.push(name);
        h.mcp = McpTools::new(names.iter().map(|name| server(name)).collect());
        history.push(LlmMessage::user("again"));
        history = done_history(h.run(|turn| stream(turn, history, vec![])).expect("finishes"));
    }

    let notes = notes_of(&history, "MCP servers");
    assert_eq!(notes.len(), 2, "each change is said: {notes:?}");
    assert!(notes[1].contains("### jira"), "the later note says the later set: {}", notes[1]);
}

/// A flip of the mode says the section again, once — as the neighbour
/// paragraph does (`a_mode_change_says_the_neighbour_paragraph_as_the_mode_now_has_it`):
/// the prompt's own section is said in the new mode, so the note that was
/// said in the old one is stale.
#[test]
fn a_mode_flip_says_the_section_again_once() {
    let server = |name: &str| crate::domain::agents::mcp::ConnectedServer {
        name: name.into(),
        config: Default::default(),
        client: Arc::new(Echo),
        tools: vec![crate::domain::agents::mcp::McpTool {
            name: "find".into(),
            description: "Finds things.".into(),
            input_schema: serde_json::json!({"type": "object"}),
            ..Default::default()
        }],
        instructions: Some(format!("Use {name} carefully.")),
    };
    // A server whose tools wait for the search: its heading is the one the
    // mode changes, so a flip is visible in the section's text.
    let waiting = || crate::domain::agents::mcp::ConnectedServer {
        name: "tracker".into(),
        config: crate::domain::agents::mcp::McpServerConfig {
            exposure: Some(crate::domain::agents::mcp::Exposure::Deferred),
            tool_exposure: [("find".to_string(), crate::domain::agents::mcp::Exposure::Direct)].into(),
            ..Default::default()
        },
        client: Arc::new(Echo),
        tools: ["find", "list"]
            .iter()
            .map(|name| crate::domain::agents::mcp::McpTool {
                name: (*name).into(),
                description: "Finds things.".into(),
                input_schema: serde_json::json!({"type": "object"}),
                ..Default::default()
            })
            .collect(),
        instructions: Some("Use tracker carefully.".into()),
    };
    let mut h = harness("mcp-note-flip", vec![text("one"), text("two"), text("three"), text("four")]);
    h.session.context_limit = Some(200_000);
    h.mcp = McpTools::new(vec![waiting()]);
    h.frozen = Some(Frozen { mcp: Some(h.mcp.notes().to_vec()), folder: place_of(&h.root), ..Frozen::default() });

    let mut history = done_history(h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("finishes"));
    h.mcp = McpTools::new(vec![waiting(), server("wiki")]);
    history.push(LlmMessage::user("again"));
    history = done_history(h.run(|turn| stream(turn, history, vec![])).expect("finishes"));
    assert_eq!(notes_of(&history, "MCP servers").len(), 1, "the new server is said");

    // A compacted conversation that keeps a search's mark: the mode flips,
    // the set does not.
    let summary = format!(
        "they were fixing the parser\n\n{}\n\nNo tool is listed here — the search found none.",
        crate::domain::chat::compaction::DISCOVERED_TOOLS
    );
    history.push(crate::domain::chat::compaction::summary_message(&summary));
    history = done_history(h.run(|turn| stream(turn, history, vec![])).expect("finishes"));
    let notes = notes_of(&history, "MCP servers");
    assert_eq!(notes.len(), 2, "the section is said as the mode now has it: {notes:?}");
    assert!(notes[1].contains("found with toolSearch"), "{}", notes[1]);

    history.push(LlmMessage::user("once more"));
    history = done_history(h.run(|turn| stream(turn, history, vec![])).expect("finishes"));
    assert_eq!(notes_of(&history, "MCP servers").len(), 2, "and not again on the next turn");
}

/// A server's own instructions changed: news, though the set is the same.
#[test]
fn a_server_s_new_instructions_are_said_in_a_note() {
    let server = |instructions: &str| crate::domain::agents::mcp::ConnectedServer {
        name: "tracker".into(),
        config: Default::default(),
        client: Arc::new(Echo),
        tools: vec![crate::domain::agents::mcp::McpTool {
            name: "find".into(),
            description: "Finds things.".into(),
            input_schema: serde_json::json!({"type": "object"}),
            ..Default::default()
        }],
        instructions: Some(instructions.into()),
    };
    let mut h = harness("mcp-note-instructions", vec![text("one"), text("two")]);
    h.mcp = McpTools::new(vec![server("Find before you purge.")]);
    h.frozen = Some(Frozen { mcp: Some(h.mcp.notes().to_vec()), folder: place_of(&h.root), ..Frozen::default() });

    let first = done_history(h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("finishes"));
    h.mcp = McpTools::new(vec![server("Purge only after a backup.")]);
    let mut history = first;
    history.push(LlmMessage::user("again"));
    let second = done_history(h.run(|turn| stream(turn, history, vec![])).expect("finishes"));

    let notes = notes_of(&second, "MCP servers");
    assert_eq!(notes.len(), 1, "{notes:?}");
    assert!(notes[0].contains("Purge only after a backup.") && !notes[0].contains("Find before you purge."), "{}", notes[0]);
}

/// A chat whose snapshot predates the field reads the servers live, so there
/// is nothing for a note to say: the prompt already names them.
#[test]
fn a_snapshot_from_before_the_field_gets_no_mcp_note() {
    let server = |name: &str| crate::domain::agents::mcp::ConnectedServer {
        name: name.into(),
        config: Default::default(),
        client: Arc::new(Echo),
        tools: vec![crate::domain::agents::mcp::McpTool {
            name: "find".into(),
            description: "Finds things.".into(),
            input_schema: serde_json::json!({"type": "object"}),
            ..Default::default()
        }],
        instructions: Some(format!("Use {name} carefully.")),
    };
    let mut h = harness("mcp-note-old", vec![text("one"), text("two")]);
    h.mcp = McpTools::new(vec![server("tracker")]);
    h.frozen = Some(Frozen { folder: place_of(&h.root), ..Frozen::default() });

    let first = done_history(h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("finishes"));
    h.mcp = McpTools::new(vec![server("tracker"), server("wiki")]);
    let mut history = first;
    history.push(LlmMessage::user("again"));
    let second = done_history(h.run(|turn| stream(turn, history, vec![])).expect("finishes"));

    assert!(notes_of(&second, "MCP servers").is_empty(), "the prompt names them itself");
    assert!(system_says(h.provider.requests().last().expect("a request"), "### wiki"), "live, as before the field");
}

/// A server switched off since the first turn: the prompt keeps naming it,
/// and the note says the section is gone.
#[test]
fn a_server_that_went_away_is_said_in_a_note() {
    let mut h = with_server(harness("mcp-note-gone", vec![text("one"), text("two")]), 3);
    h.frozen = Some(Frozen { mcp: Some(h.mcp.notes().to_vec()), folder: place_of(&h.root), ..Frozen::default() });

    let first = done_history(h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("finishes"));

    h.mcp = McpTools::default();
    let mut history = first;
    history.push(LlmMessage::user("again"));
    let second = done_history(h.run(|turn| stream(turn, history, vec![])).expect("finishes"));

    let notes = notes_of(&second, "MCP servers");
    assert_eq!(notes.len(), 1, "{notes:?}");
    assert!(notes[0].contains("Gone: the section no longer applies."), "{}", notes[0]);
    assert!(system_says(h.provider.requests().last().expect("a request"), "### tracker"), "the prompt keeps the name");
}

/// A flip of the mode with no earlier note is not news of the set: both
/// sides are said in this round's mode, so only the tools array moves. Once a
/// note has been said, the flip says the section again —
/// `a_mode_flip_says_the_section_again_once`.
#[test]
fn a_flip_of_the_mode_is_not_news_about_the_servers() {
    let mut h = with_deferred(harness("mcp-note-mode", vec![text("one"), text("two")]));
    h.session.context_limit = Some(200_000);
    h.frozen = Some(Frozen { mcp: Some(h.mcp.notes().to_vec()), folder: place_of(&h.root), ..Frozen::default() });

    let first = done_history(h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("finishes"));
    assert!(system_says(&h.provider.requests()[0], "### tracker\n"), "declared up front");
    assert!(notes_of(&first, "MCP servers").is_empty());

    // A compacted conversation that keeps a search's mark: the mode flips,
    // the servers do not.
    let summary = format!(
        "they were fixing the parser\n\n{}\n\nNo tool is listed here — the search found none.",
        crate::domain::chat::compaction::DISCOVERED_TOOLS
    );
    let history = vec![LlmMessage::user("go"), crate::domain::chat::compaction::summary_message(&summary)];
    let second = done_history(h.run(|turn| stream(turn, history, vec![])).expect("finishes"));

    let requests = h.provider.requests();
    assert!(system_says(requests.last().expect("a request"), "found with toolSearch"), "the section follows the mode");
    assert!(notes_of(&second, "MCP servers").is_empty(), "a flip of the mode is not news of the set");
}

/// A tool its server calls destructive asks even under "Always allow",
/// and says why; Auto still means not asking.
#[test]
fn a_tool_its_server_calls_destructive_asks_despite_always_allow() {
    let script = || vec![asks(vec![wants("m1", "mcp__tracker__purge", "{}")]), text("done")];
    let mut h = with_server(harness("mcp-destructive", script()), 3);
    h.approval = asking();
    h.approval.allow_always("mcp__tracker__purge").unwrap();
    let outcome = h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![]));
    let ChatStreamOutcome::PendingApproval(pending) = outcome.expect("pauses") else { panic!("it ran") };
    assert!(pending.calls[0].reason.as_deref().unwrap().contains("destructive"), "{:?}", pending.calls[0].reason);

    let mut auto = with_server(harness("mcp-destructive-auto", script()), 3);
    auto.approval = asking();
    auto.approval.skip_all = true;
    let outcome = auto.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![]));
    assert!(matches!(outcome, Ok(ChatStreamOutcome::Done(_))), "Auto asked");
}

/// "Only reads" is the server's word: it is put on the card and lifts
/// nothing — and a card that is not shown has nothing to say.
#[test]
fn a_tool_its_server_calls_read_only_still_asks_and_the_card_says_whose_word_it_is() {
    let script = || vec![asks(vec![wants("m1", "mcp__tracker__list", "{}")]), text("done")];
    let mut h = with_server(harness("mcp-read-only", script()), 3);
    h.approval = asking();
    let outcome = h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![]));
    let ChatStreamOutcome::PendingApproval(pending) = outcome.expect("pauses") else { panic!("it ran unasked") };
    assert!(pending.calls[0].requires_confirmation);
    assert!(pending.calls[0].reason.as_deref().unwrap().contains("not checked"), "{:?}", pending.calls[0].reason);

    let mut plain = with_server(harness("mcp-no-hint", vec![asks(vec![wants("m1", "mcp__tracker__find", "{}")])]), 3);
    plain.approval = asking();
    let outcome = plain.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![]));
    let ChatStreamOutcome::PendingApproval(pending) = outcome.expect("pauses") else { panic!("it ran unasked") };
    assert_eq!(pending.calls[0].reason, None, "a tool its server said nothing about has no note");
}

/// The same server, deferred but for `find`, and `purge` hidden.
pub(super) fn with_deferred(h: Harness) -> Harness {
    use crate::domain::agents::mcp::Exposure;
    let mut h = h;
    let tool = |name: &str| crate::domain::agents::mcp::McpTool {
        name: name.into(),
        description: format!("{name}s issues."),
        input_schema: serde_json::json!({"type": "object"}),
        ..Default::default()
    };
    h.mcp = McpTools::new(vec![crate::domain::agents::mcp::ConnectedServer {
        name: "tracker".into(),
        config: crate::domain::agents::mcp::McpServerConfig {
            exposure: Some(Exposure::Deferred),
            tool_exposure: [("find".to_string(), Exposure::Direct), ("purge".to_string(), Exposure::Hidden)].into(),
            ..Default::default()
        },
        client: Arc::new(Echo),
        tools: vec![tool("find"), tool("list"), tool("purge")],
        instructions: None,
    }]);
    h
}

/// A deferred tool is not in the request until `toolSearch` has found
/// A deferred tool is found with its schema and never declared: the tool set
/// stays as it was, and the found name is called by it
/// (`docs/69-tool-call-wrapper.md`, decisions 2 and 3).
#[test]
fn a_deferred_tool_is_found_and_never_declared() {
    let script = vec![
        asks(vec![wants("s1", "toolSearch", r#"{"query":"list"}"#)]),
        asks(vec![wants("m1", "mcp__tracker__list", "{}")]),
        text("done"),
    ];
    let mut h = with_deferred(harness("mcp-deferred", script));
    // A narrow window: the tracker's tool waits for the search.
    h.session.context_limit = Some(1_000);
    let history = h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("finishes");
    let requests = h.provider.requests();
    let names = |i: usize| {
        let mut names: Vec<String> = requests[i].tools.iter().map(|t| t.name.clone()).filter(|n| n.contains("tracker") || n == "toolSearch" || n == "callTool").collect();
        names.sort();
        names
    };
    assert_eq!(names(0), ["callTool", "mcp__tracker__find", "toolSearch"]);
    assert_eq!(names(1), names(0), "a search declares nothing");
    // The search's description names the app's own waiting tools, not the
    // server's: those are the SERVERS clause's business (CW-5 review).
    let search = requests[0].tools.iter().find(|t| t.name == "toolSearch").expect("offered");
    assert!(!search.description.contains("[MCP server"), "{}", search.description);
    assert!(search.description.contains("`gitBlame`"), "{}", search.description);
    let ran = requests[2].messages.iter().find(|m| m.tool_call_id.as_deref() == Some("m1")).unwrap();
    assert!(ran.content.as_deref().unwrap().contains("list got"), "{:?}", ran.content);
    let said = requests[0].messages.iter().filter_map(|m| m.content.as_deref()).find(|c| c.contains("## MCP servers")).expect("said");
    assert!(said.contains("### tracker — 1 tool found with toolSearch"), "{said}");
    // The schema of what was found came with the result.
    let found = requests[1].messages.iter().filter_map(|m| m.content.as_deref()).find(|c| c.contains("mcp__tracker__list")).expect("the result");
    assert!(found.contains("arguments schema"), "{found}");

    let ChatStreamOutcome::Done(done) = history else { panic!("paused") };
    let mut next = with_deferred(harness("mcp-deferred-next", vec![text("again")]));
    next.session.context_limit = Some(1_000);
    next.run(|turn| stream(turn, done.history.clone(), vec![])).expect("finishes");
    let carried: Vec<String> = next.provider.requests()[0].tools.iter().map(|t| t.name.clone()).collect();
    assert!(!carried.contains(&"mcp__tracker__list".to_string()), "the next turn keeps it out: {carried:?}");
    assert!(carried.contains(&"callTool".to_string()), "{carried:?}");
}

/// A wrapper call that never ran is no search: `with_calls` writes the
/// model's answer into the history before the gates, so counting a refused
/// `callTool` would hide a set declared up front and rewrite the cache for
/// nothing (`docs/69-tool-call-wrapper.md`, decisions 8 and 9).
#[test]
fn a_refused_wrapper_is_not_a_search() {
    let script = vec![
        asks(vec![wants("c1", "callTool", r#"{"name":"noSuchTool","arguments":{}}"#)]),
        text("done"),
    ];
    let mut h = harness("up-front-refused-wrapper", script);
    h.session.context_limit = Some(200_000);

    h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("finishes");

    let requests = h.provider.requests();
    assert!(requests[0].tools.iter().all(|t| t.name != "toolSearch"), "nothing waited: {:?}", tool_names(&requests[0]));
    assert_eq!(tool_names(&requests[0]), tool_names(&requests[1]), "the tools changed for a call that never ran");
    let refused = requests[1].messages.iter().find(|m| m.tool_call_id.as_deref() == Some("c1")).expect("the refusal");
    assert!(refused.content.as_deref().unwrap_or_default().starts_with(crate::domain::chat::tools::TOOL_ERROR_PREFIX), "{:?}", refused.content);
}

/// A deferred server's tools are declared up front while they fit the
/// window's share (`docs/69-tool-call-wrapper.md`, decision 9) — and a hidden
/// one stays hidden.
#[test]
fn a_deferred_server_is_declared_up_front_while_it_fits() {
    let mut h = with_deferred(harness("mcp-up-front", vec![text("hi")]));
    h.session.context_limit = Some(200_000);

    h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("finishes");

    let tools = tool_names(&h.provider.requests()[0]);
    assert!(tools.contains(&"mcp__tracker__list".to_string()), "{tools:?}");
    assert!(tools.contains(&"mcp__tracker__find".to_string()), "{tools:?}");
    assert!(!tools.contains(&"toolSearch".to_string()), "nothing waits: {tools:?}");
    assert!(!tools.contains(&"mcp__tracker__purge".to_string()), "hidden stays hidden: {tools:?}");
}

/// `count` servers of ten tools each — the per-server ceiling exactly, so
/// that the count of the whole request is what decides.
fn ten_tool_servers(prefix: &str, exposure: crate::domain::agents::mcp::Exposure, count: usize) -> Vec<crate::domain::agents::mcp::ConnectedServer> {
    use crate::domain::agents::mcp::{ConnectedServer, McpServerConfig, McpTool};
    (0..count)
        .map(|s| ConnectedServer {
            name: format!("{prefix}{s}"),
            config: McpServerConfig { exposure: Some(exposure), ..Default::default() },
            client: Arc::new(Echo),
            tools: (0..10)
                .map(|i| McpTool {
                    name: format!("t{i}"),
                    description: "Does a thing.".into(),
                    input_schema: serde_json::json!({"type": "object"}),
                    ..Default::default()
                })
                .collect(),
            instructions: None,
        })
        .collect()
}

/// The count ceiling (`docs/72-tool-count-cap.md`): a waiting set whose
/// schemas fit the window is still left behind the search when declaring it
/// would put more than `MAX_DECLARED_TOOLS` in the request — and a set that
/// fits is declared whole.
#[test]
fn a_waiting_set_that_would_fill_the_request_past_the_cap_waits_for_the_search() {
    use crate::domain::chat::compaction::MAX_DECLARED_TOOLS;
    // A tenth of 200k is far more than these small schemas cost: only the count decides here.
    let declared = |label: &str, servers: usize| {
        let mut h = harness(label, vec![text("hi")]);
        h.mcp = McpTools::new(ten_tool_servers("w", crate::domain::agents::mcp::Exposure::Deferred, servers));
        h.session.context_limit = Some(200_000);
        h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("finishes");
        tool_names(&h.provider.requests()[0])
    };
    let of_first_need = declared("mcp-cap-none", 0).len();
    let fits = (MAX_DECLARED_TOOLS - of_first_need) / 10;

    let at_the_cap = declared("mcp-cap-at", fits);
    assert!(at_the_cap.contains(&"mcp__w0__t0".to_string()), "{}", at_the_cap.len());
    assert!(!at_the_cap.contains(&"toolSearch".to_string()), "nothing waits at the cap");

    let over = declared("mcp-cap-over", fits + 1);
    assert!(over.iter().all(|name| !name.starts_with("mcp__w")), "{over:?}");
    assert!(over.contains(&"toolSearch".to_string()) && over.contains(&"callTool".to_string()), "{over:?}");
}

/// The servers' direct tools are counted with the waiting set — the model
/// sees one list, and what the request carries anyway has to leave room
/// (`docs/72-tool-count-cap.md`, decision 2). The direct servers are as many
/// as the servers' own budget allows, so the waiting set is what the ceiling
/// is put against.
#[test]
fn the_direct_servers_tools_are_counted_with_the_waiting_set() {
    use crate::domain::chat::compaction::MAX_DECLARED_TOOLS;
    use crate::domain::agents::mcp::DECLARED_RESERVE;
    let declared = |label: &str, direct_servers: usize, waiting_servers: usize| {
        let mut h = harness(label, vec![text("hi")]);
        let mut servers = ten_tool_servers("d", crate::domain::agents::mcp::Exposure::Direct, direct_servers);
        servers.extend(ten_tool_servers("w", crate::domain::agents::mcp::Exposure::Deferred, waiting_servers));
        h.mcp = McpTools::new(servers);
        h.session.context_limit = Some(200_000);
        h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("finishes");
        tool_names(&h.provider.requests()[0])
    };
    let of_first_need = declared("mcp-direct-none", 0, 0).len();
    let direct_servers = (MAX_DECLARED_TOOLS - DECLARED_RESERVE) / 10;
    let direct = direct_servers * 10;
    // One server more than the room left counts alone: without the direct ones it fits.
    let waiting_servers = (MAX_DECLARED_TOOLS - of_first_need - direct) / 10 + 1;

    let over = declared("mcp-direct-over", direct_servers, waiting_servers);
    assert!(over.contains(&"mcp__d0__t0".to_string()), "the direct servers stay: {}", over.len());
    assert!(over.iter().all(|name| !name.starts_with("mcp__w")), "{over:?}");
    assert!(over.contains(&"toolSearch".to_string()) && over.contains(&"callTool".to_string()), "{over:?}");
}

/// A big server brings `toolSearch` and `callTool` into a request that declares
/// its waiting set beside it, and the ceiling counts that pair: the largest set
/// still declared fills the ceiling exactly, not two past it
/// (`docs/72-tool-count-cap.md`, decision 2).
#[test]
fn the_wrappers_beside_a_big_server_are_counted_with_the_waiting_set() {
    use crate::domain::chat::compaction::MAX_DECLARED_TOOLS;
    use crate::domain::agents::mcp::{ConnectedServer, Exposure, McpServerConfig, McpTool};
    let server = |name: String, count: usize, exposure: Exposure| ConnectedServer {
        name,
        config: McpServerConfig { exposure: Some(exposure), ..Default::default() },
        client: Arc::new(Echo),
        tools: (0..count)
            .map(|i| McpTool {
                name: format!("t{i}"),
                description: "Does a thing.".into(),
                input_schema: serde_json::json!({"type": "object"}),
                ..Default::default()
            })
            .collect(),
        instructions: None,
    };
    let declared = |waiting: usize| -> Vec<String> {
        let mut h = harness(&format!("mcp-mixed-{waiting}"), vec![text("hi")]);
        // A chat's turn, which owns background processes: a helper's is
        // offered `readOutput` and `stopProcess` fewer.
        h.processes = Some(Arc::new(crate::infra::process::background::Processes::default()));
        // Past the per-server ceiling: the search's, and the search comes with
        // it whatever the rest of the set does.
        let mut servers = vec![server("big".into(), 11, Exposure::Direct)];
        let (mut left, mut at) = (waiting, 0);
        while left > 0 {
            servers.push(server(format!("w{at}"), left.min(10), Exposure::Deferred));
            left -= left.min(10);
            at += 1;
        }
        h.mcp = McpTools::new(servers);
        // A window the schemas fit with room to spare: only the count decides.
        h.session.context_limit = Some(2_600_000);
        h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("finishes");
        tool_names(&h.provider.requests()[0])
    };
    let waits = |waiting: usize| declared(waiting).iter().any(|name| name.starts_with("mcp__w"));

    // The boundary found by asking: the largest waiting set still declared.
    let (mut fits, mut over) = (1usize, MAX_DECLARED_TOOLS + 20);
    assert!(waits(fits) && !waits(over), "a boundary lies between");
    while over - fits > 1 {
        let mid = (fits + over) / 2;
        if waits(mid) {
            fits = mid;
        } else {
            over = mid;
        }
    }

    let at = declared(fits);
    assert_eq!(at.len(), MAX_DECLARED_TOOLS, "the pair is counted: the set fills the ceiling, not two past it");
    assert!(at.contains(&"toolSearch".to_string()) && at.contains(&"callTool".to_string()), "{at:?}");
    assert!(!waits(over), "one tool more and the whole waiting set waits");
}

/// The reserve set aside for the app's own tools covers the widest set that
/// exists — every mode, web on, every feature on — and the two wrappers a
/// conversation in search mode carries besides (`docs/72-tool-count-cap.md`).
#[test]
fn the_reserve_covers_the_widest_set_of_the_apps_own_tools() {
    use crate::domain::chat::conversation_mode::ConversationMode;
    use crate::domain::ui::features::Features;
    use crate::domain::agents::mcp::DECLARED_RESERVE;
    let modes = ConversationMode::ALL.to_vec();
    let widest = modes
        .into_iter()
        .flat_map(|mode| [false, true].map(move |web| (mode, web)))
        .map(|(mode, web)| tool_definitions_for(mode, &McpTools::default(), web, &Features::all(), &[], Some(200_000)).len())
        .max()
        .expect("a mode");
    assert!(widest + 2 <= DECLARED_RESERVE, "{widest} tools of first need and two wrappers against a reserve of {DECLARED_RESERVE}");
}

/// An unknown name in a turn that declares its waiting set still says where
/// the search is: a big server beside a declared set offers `toolSearch`, so
/// the advice holds (`docs/72-tool-count-cap.md`).
#[test]
fn an_unknown_name_is_told_about_the_search_beside_a_declared_set() {
    let script = vec![asks(vec![wants("u1", "noSuchTool", "{}")]), text("done")];
    let mut h = harness("mcp-big-search-advice", script);
    h.mcp = McpTools::new(vec![crate::domain::agents::mcp::ConnectedServer {
        name: "big".into(),
        config: crate::domain::agents::mcp::McpServerConfig { exposure: Some(crate::domain::agents::mcp::Exposure::Direct), ..Default::default() },
        client: Arc::new(Echo),
        tools: (0..11)
            .map(|i| crate::domain::agents::mcp::McpTool { name: format!("t{i}"), description: "Does a thing.".into(), ..Default::default() })
            .collect(),
        instructions: None,
    }]);
    h.session.context_limit = Some(200_000);
    h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("finishes");

    let said = h.provider.requests()[1]
        .messages
        .iter()
        .find(|message| message.tool_call_id.as_deref() == Some("u1"))
        .and_then(|message| message.content.clone())
        .expect("the result");
    assert!(said.contains("find it with `toolSearch` first"), "{said}");
}

/// A small deferred server beside one past the per-server ceiling: the small
/// one's tools are declared up front, the big one's wait for `toolSearch`
/// whatever the mode (`docs/72-tool-count-cap.md`, decision 4).
pub(super) fn big_and_small() -> McpTools {
    use crate::domain::agents::mcp::{ConnectedServer, Exposure, McpServerConfig, McpTool};
    let tools = |prefix: &str, count: usize| -> Vec<McpTool> {
        (0..count)
            .map(|i| McpTool {
                name: format!("{prefix}{i}"),
                description: "Does a thing.".into(),
                input_schema: serde_json::json!({"type": "object"}),
                ..Default::default()
            })
            .collect()
    };
    let server = |name: &str, exposure: Exposure, tools: Vec<McpTool>| ConnectedServer {
        name: name.into(),
        config: McpServerConfig { exposure: Some(exposure), ..Default::default() },
        client: Arc::new(Echo),
        tools,
        instructions: None,
    };
    McpTools::new(vec![
        server("small", Exposure::Deferred, tools("s", 3)),
        server("big", Exposure::Direct, tools("b", 11)),
    ])
}

/// A search beside a declared set changes nothing: a server whose tools wait
/// for the search whatever the mode brings `toolSearch` and `callTool` into
/// the request beside the waiting set, and a search there is ordinary work —
/// the tools stay as they are through the search and the `callTool` after it
/// (`docs/72-tool-count-cap.md`, decision 4; `docs/69-tool-call-wrapper.md`,
/// decisions 8 and 9).
#[test]
fn a_search_beside_a_search_only_server_keeps_the_declared_set() {
    let mut h = harness(
        "mcp-big-server-search",
        vec![
            asks(vec![wants("s1", "toolSearch", r#"{"query":"b0"}"#)]),
            asks(vec![wants("c1", "callTool", r#"{"name":"mcp__big__b0","arguments":{}}"#)]),
            text("done"),
        ],
    );
    h.mcp = big_and_small();
    h.session.context_limit = Some(200_000);

    h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("finishes");

    let requests = h.provider.requests();
    let names = tool_names(&requests[0]);
    assert!(names.contains(&"mcp__small__s0".to_string()), "the small one is declared: {names:?}");
    assert!(names.contains(&"toolSearch".to_string()) && names.contains(&"callTool".to_string()), "{names:?}");
    assert!(names.iter().all(|name| !name.starts_with("mcp__big__")), "{names:?}");
    for request in &requests {
        assert_eq!(tool_names(request), names, "the tools changed after a search beside the declared set");
    }
    let ran = requests[2].messages.iter().find(|m| m.tool_call_id.as_deref() == Some("c1")).expect("the result");
    let said = ran.content.as_deref().unwrap_or_default();
    assert!(said.contains("got") && !said.starts_with(crate::domain::chat::tools::TOOL_ERROR_PREFIX), "{said}");
}

/// A big server does not push the rest of the waiting set out of the
/// declaration: its schemas are not part of what the share and the count
/// are asked about — they are the search's either way
/// (`docs/72-tool-count-cap.md`).
#[test]
fn a_big_server_does_not_send_the_others_to_the_search() {
    use crate::domain::agents::mcp::{ConnectedServer, Exposure, McpServerConfig, McpTool};
    let tool = |name: String, schema: serde_json::Value| McpTool {
        name,
        description: "Does a thing.".into(),
        input_schema: schema,
        ..Default::default()
    };
    let plain = || serde_json::json!({"type": "object"});
    // Schemas the window's share cannot hold, once the big server is counted with them.
    let wide = || {
        serde_json::json!({
            "type": "object",
            "properties": { "x": { "type": "string", "description": "x".repeat(3000) } }
        })
    };
    let server = |name: &str, exposure: Exposure, tools: Vec<McpTool>| ConnectedServer {
        name: name.into(),
        config: McpServerConfig { exposure: Some(exposure), ..Default::default() },
        client: Arc::new(Echo),
        tools,
        instructions: None,
    };
    let mut h = harness("mcp-big-server-share", vec![text("hi")]);
    h.mcp = McpTools::new(vec![
        server("small", Exposure::Deferred, (0..3).map(|i| tool(format!("s{i}"), plain())).collect()),
        server("big", Exposure::Direct, (0..11).map(|i| tool(format!("b{i}"), wide())).collect()),
    ]);
    // A share the tools of first need and the small server fit, and the big one's schemas do not.
    h.session.context_limit = Some(30_000);
    h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("finishes");

    let names = tool_names(&h.provider.requests()[0]);
    assert!(names.contains(&"mcp__small__s0".to_string()), "the small one is still declared: {names:?}");
    assert!(names.iter().all(|name| !name.starts_with("mcp__big__")), "{names:?}");
    assert!(names.contains(&"toolSearch".to_string()) && names.contains(&"callTool".to_string()), "{names:?}");
}

/// A server past the per-server ceiling waits for the search even in a
/// conversation that declares the rest of its waiting set up front
/// (`docs/72-tool-count-cap.md`): the model sees the small server's tools and
/// finds the big one's, and the prompt says where they went.
#[test]
fn a_big_server_waits_for_the_search_while_a_small_one_is_declared() {
    use crate::domain::agents::mcp::{ConnectedServer, Exposure, McpServerConfig, McpTool};
    let tools = |prefix: &str, count: usize| -> Vec<McpTool> {
        (0..count)
            .map(|i| McpTool {
                name: format!("{prefix}{i}"),
                description: "Does a thing.".into(),
                input_schema: serde_json::json!({"type": "object"}),
                ..Default::default()
            })
            .collect()
    };
    let server = |name: &str, exposure: Exposure, tools: Vec<McpTool>| ConnectedServer {
        name: name.into(),
        config: McpServerConfig { exposure: Some(exposure), ..Default::default() },
        client: Arc::new(Echo),
        tools,
        instructions: None,
    };
    let mut h = harness("mcp-big-server", vec![text("hi")]);
    h.mcp = McpTools::new(vec![
        server("small", Exposure::Deferred, tools("s", 3)),
        server("big", Exposure::Direct, tools("b", 11)),
    ]);
    h.session.context_limit = Some(200_000);
    h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("finishes");

    let names = tool_names(&h.provider.requests()[0]);
    assert!(names.contains(&"mcp__small__s0".to_string()), "the small one is declared: {names:?}");
    assert!(names.iter().all(|name| !name.starts_with("mcp__big__")), "{names:?}");
    assert!(names.contains(&"toolSearch".to_string()) && names.contains(&"callTool".to_string()), "{names:?}");

    let said: String = h.provider.requests()[0].messages.iter().filter_map(|m| m.content.clone()).collect::<Vec<_>>().join("\n");
    assert!(said.contains("11 tools found with toolSearch"), "the prompt names the way to them: {said}");
}

/// A deferred server declared up front is named as declared: the prompt must
/// not send the model looking for tools it can already see
/// (`docs/69-tool-call-wrapper.md`, CW-5 review).
#[test]
fn a_deferred_server_declared_up_front_is_not_named_as_found() {
    let mut h = with_deferred(harness("mcp-up-front-prompt", vec![text("hi")]));
    h.session.context_limit = Some(200_000);

    h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("finishes");

    let said: String = h.provider.requests()[0].messages.iter().filter_map(|m| m.content.clone()).collect::<Vec<_>>().join("\n");
    assert!(said.contains("## MCP servers") && said.contains("### tracker"), "{said}");
    assert!(!said.contains("found with toolSearch"), "{said}");
    assert!(!said.contains("not declared to you"), "{said}");
}

#[test]
fn a_hidden_tool_is_nowhere_and_the_search_only_comes_with_something_to_find() {
    let script = vec![
        asks(vec![wants("s1", "toolSearch", r#"{"query":"purge"}"#), wants("m1", "mcp__tracker__purge", "{}")]),
        text("done"),
    ];
    let mut h = with_deferred(harness("mcp-hidden", script));
    h.session.context_limit = Some(1_000);
    h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("finishes");
    let requests = h.provider.requests();
    assert!(requests[0].tools.iter().all(|t| t.name != "mcp__tracker__purge"));
    let result = |id: &str| requests[1].messages.iter().find(|m| m.tool_call_id.as_deref() == Some(id)).unwrap().content.clone().unwrap();
    assert!(result("s1").starts_with("No tool matched"), "{}", result("s1"));
    assert!(result("m1").contains("mcp__tracker__purge") && !result("m1").contains("purge got"), "{}", result("m1"));

    // A server with nothing waiting: the search is the app's own tools', and says nothing of servers.
    let mut plain = with_server(harness("mcp-no-search", vec![text("hi")]), 3);
    plain.session.context_limit = Some(1_000);
    plain.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("finishes");
    let search = plain.provider.requests()[0].tools.iter().find(|t| t.name == "toolSearch").cloned().expect("offered");
    assert!(!search.description.contains("MCP") && search.description.contains("`gitBlame`"), "{}", search.description);
}

/// The app's rarer tools wait for `toolSearch` in Agent mode and Analyst,
/// and one it found is declared from the next step on; where there is no
/// A waiting tool is reachable only through a search: the tools do not
/// change when one is found, in Agent or in Analyst, and a mode without a
/// search has neither `toolSearch` nor `callTool`.
#[test]
fn a_search_never_changes_the_tools() {
    for mode in [ConversationMode::Agent, ConversationMode::Analyst] {
        let mut h = harness(
            "builtin-search",
            vec![asks(vec![wants("s1", "toolSearch", r#"{"query":"blame"}"#)]), text("done")],
        );
        h.mode = mode;
        h.session.context_limit = Some(1_000);
        h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("finishes");
        let requests = h.provider.requests();
        assert!(!tool_names(&requests[0]).contains(&"gitBlame".to_string()), "{mode:?}");
        assert!(!tool_names(&requests[1]).contains(&"gitBlame".to_string()), "{mode:?}: {:?}", tool_names(&requests[1]));
        assert_eq!(tool_names(&requests[0]), tool_names(&requests[1]), "{mode:?}");
        assert!(tool_names(&requests[1]).contains(&"callTool".to_string()), "{mode:?}");
        // Its schema came in the result instead.
        let found = requests[1].messages.iter().filter_map(|m| m.content.as_deref()).find(|c| c.contains("gitBlame")).expect("the result");
        assert!(found.contains("arguments schema"), "{found}");
    }

    let mut review = harness("builtin-review", vec![text("hi")]);
    review.mode = ConversationMode::Review;
    review.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("finishes");
    let tools = tool_names(&review.provider.requests()[0]);
    assert!(tools.contains(&"gitBlame".to_string()) && !tools.contains(&"toolSearch".to_string()), "{tools:?}");
    assert!(!tools.contains(&"callTool".to_string()), "no search, no wrapper: {tools:?}");
}

#[test]
fn the_web_tools_are_offered_to_the_agent_only_when_its_search_is_on() {
    let off = harness("web-off", vec![text("hi")]);
    off.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("finishes");
    assert!(off.provider.requests()[0].tools.iter().all(|t| t.name != "webSearch" && t.name != "webFetch"));

    for mode in [ConversationMode::Agent, ConversationMode::Analyst] {
        let mut on = harness("web-on", vec![asks(vec![wants("w1", "webSearch", r#"{"query":"tokio 2"}"#)]), text("ok")]);
        on.mode = mode;
        let searched = Arc::new(Mutex::new(Vec::new()));
        let seen = searched.clone();
        on.web = Some(Web::search_only(Arc::new(move |q: &crate::domain::pages::web_search::WebQuery| {
            seen.lock().unwrap().push(q.query.to_string());
            Ok(Vec::new())
        })));
        on.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("finishes");
        let names: Vec<String> = on.provider.requests()[0].tools.iter().map(|t| t.name.clone()).collect();
        assert!(names.iter().any(|n| n == "webSearch") && names.iter().any(|n| n == "webFetch"), "{mode:?}: {names:?}");
        assert_eq!(*searched.lock().unwrap(), ["tokio 2"], "{mode:?}");
    }
}

/// Offered in Agent and Analyst beside the built-in tools; not in a review,
/// which has its own job and no user to ask.
#[test]
fn a_servers_tools_are_offered_where_the_mode_has_them() {
    for mode in [ConversationMode::Agent, ConversationMode::Analyst] {
        let mut h = with_server(harness("mcp-offered", vec![text("hi")]), 3);
        h.mode = mode;
        h.session.context_limit = Some(1_000);
        h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("finishes");
        let offered = &h.provider.requests()[0].tools;
        let tracker = offered.iter().find(|t| t.name == "mcp__tracker__find").expect("offered");
        assert_eq!(tracker.description, "[MCP server \"tracker\"] Finds issues.");
    }

    let mut review = with_server(harness("mcp-review", vec![asks(vec![wants("m1", "mcp__tracker__find", "{}")]), text("ok")]), 3);
    review.mode = ConversationMode::Review;
    review.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("finishes");
    let requests = review.provider.requests();
    assert!(requests[0].tools.iter().all(|t| !t.name.starts_with("mcp__")));
    let refused = requests[1].messages.iter().find(|m| m.tool_call_id.as_deref() == Some("m1")).unwrap();
    assert!(refused.content.as_deref().unwrap().contains("not available in this conversation mode"));
}

/// The one thing in Analyst that might change something: it asks, as in Agent.
#[test]
fn an_analysts_call_to_a_server_asks_first() {
    let mut h = with_server(harness("mcp-analyst-asks", vec![asks(vec![wants("m1", "mcp__tracker__find", "{}")])]), 3);
    h.mode = ConversationMode::Analyst;
    h.approval = asking();

    let outcome = h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![]));
    let ChatStreamOutcome::PendingApproval(pending) = outcome.expect("pauses") else {
        panic!("expected a pause");
    };
    assert!(pending.calls[0].requires_confirmation);
}

/// The same gate as a write: it asks, and the round is charged the
/// server's weight, not a built-in tool's.
#[test]
fn a_call_asks_first_and_costs_its_servers_weight() {
    let mut h = with_server(harness("mcp-asks", vec![asks(vec![wants("m1", "mcp__tracker__find", r#"{"q":"crash"}"#)])]), 7);
    h.approval = asking();

    let outcome = h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![]));
    let ChatStreamOutcome::PendingApproval(pending) = outcome.expect("pauses") else {
        panic!("expected a pause");
    };
    assert!(pending.calls[0].requires_confirmation);
    assert_eq!(pending.budget_used, 7);
}

/// "Always allow" for one server tool holds in the loop, not only in the
/// policy's own tests: the loop has to ask the MCP-aware gate.
#[test]
fn a_tool_allowed_always_runs_without_asking() {
    let mut h = with_server(harness("mcp-always", vec![asks(vec![wants("m1", "mcp__tracker__find", "{}")]), text("done")]), 3);
    h.approval = asking();
    h.approval.allow_always("mcp__tracker__find").unwrap();

    let outcome = h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![]));
    assert!(matches!(outcome, Ok(ChatStreamOutcome::Done(_))), "it paused");
}

/// A server that asks the user something mid-call: the window is told —
/// which call, which server, what — the answer it sends back reaches the
/// server, and the window hears the question closed. Nobody to ask is a
/// declined question.
#[test]
fn a_servers_question_goes_to_the_window_and_its_answer_back_to_the_server() {
    use crate::domain::agents::mcp::{McpAnswer, McpQuestion};
    struct Asks;
    impl crate::domain::agents::mcp::McpClient for Asks {
        fn list_tools(&self) -> Result<Vec<crate::domain::agents::mcp::McpTool>, crate::domain::agents::mcp::McpError> {
            Ok(vec![])
        }
        fn call_tool(&self, name: &str, arguments: serde_json::Value, cancelled: &dyn Fn() -> bool) -> Result<crate::domain::agents::mcp::McpCallResult, crate::domain::agents::mcp::McpError> {
            self.call_tool_asking(name, arguments, cancelled, &|_| McpAnswer::Decline)
        }
        fn call_tool_asking(
            &self,
            _: &str,
            _: serde_json::Value,
            _: &dyn Fn() -> bool,
            ask: &dyn Fn(&McpQuestion) -> McpAnswer,
        ) -> Result<crate::domain::agents::mcp::McpCallResult, crate::domain::agents::mcp::McpError> {
            let answer = ask(&McpQuestion::Url { message: "Sign in".into(), url: "https://a.example/in".into() });
            Ok(crate::domain::agents::mcp::McpCallResult { text: format!("answered {}", answer.action()), is_error: false })
        }
    }
    let with_asking = |label: &str| {
        let mut h = harness(label, vec![asks(vec![wants("m1", "mcp__tracker__login", "{}")]), text("done")]);
        h.mcp = McpTools::new(vec![crate::domain::agents::mcp::ConnectedServer {
            name: "tracker".into(),
            config: Default::default(),
            client: Arc::new(Asks),
            tools: vec![crate::domain::agents::mcp::McpTool { name: "login".into(), input_schema: serde_json::json!({}), ..Default::default() }],
            instructions: None,
        }]);
        h
    };

    let mut h = with_asking("mcp-question");
    let desk = Arc::new(crate::services::agents::mcp_questions::McpQuestions::default());
    h.questions = Some(Arc::clone(&desk));
    let log = h.log.clone();
    let window = std::thread::spawn(move || loop {
        let asked = log.lock().unwrap().iter().find_map(|e| match &e.event {
            ChatEventPayload::McpQuestion { id, call, server, question } => Some((id.clone(), call.clone(), server.clone(), question.clone())),
            _ => None,
        });
        if let Some((id, call, server, question)) = asked {
            assert!(desk.answer(&id, McpAnswer::Accept { content: Default::default() }));
            return (call, server, question);
        }
        std::thread::sleep(Duration::from_millis(5));
    });
    h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("finishes");
    let (call, server, question) = window.join().unwrap();
    assert_eq!((call.as_str(), server.as_str()), ("m1", "tracker"));
    assert!(matches!(question, McpQuestion::Url { url, .. } if url == "https://a.example/in"));
    let closed = h.events().into_iter().find_map(|e| match e.event {
        ChatEventPayload::McpQuestionClosed { action, .. } => Some(action),
        _ => None,
    });
    assert_eq!(closed.as_deref(), Some("accept"));
    let sent = &h.provider.requests()[1].messages;
    assert!(sent.iter().any(|m| m.content.as_deref().is_some_and(|c| c.contains("answered accept"))));

    let nobody = with_asking("mcp-question-nobody");
    nobody.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("finishes");
    assert!(nobody.events().iter().all(|e| !matches!(e.event, ChatEventPayload::McpQuestion { .. })));
    let sent = &nobody.provider.requests()[1].messages;
    assert!(sent.iter().any(|m| m.content.as_deref().is_some_and(|c| c.contains("answered decline"))));
}

/// Stop reaches a call that is waiting on a server, not only the loop
/// around it: the server is told and the call ends as cancelled.
#[test]
fn stopping_the_turn_reaches_a_server_call_in_flight() {
    struct WaitsForStop(Arc<Mutex<Option<usize>>>);
    impl crate::domain::agents::mcp::McpClient for WaitsForStop {
        fn list_tools(&self) -> Result<Vec<crate::domain::agents::mcp::McpTool>, crate::domain::agents::mcp::McpError> {
            Ok(vec![])
        }
        fn call_tool(
            &self,
            _: &str,
            _: serde_json::Value,
            cancelled: &dyn Fn() -> bool,
        ) -> Result<crate::domain::agents::mcp::McpCallResult, crate::domain::agents::mcp::McpError> {
            // The user presses Stop while this call is running.
            *self.0.lock().unwrap() = Some(0);
            for _ in 0..200 {
                if cancelled() {
                    return Err(crate::domain::agents::mcp::McpError::Cancelled);
                }
                std::thread::sleep(Duration::from_millis(1));
            }
            Ok(crate::domain::agents::mcp::McpCallResult { text: "never stopped".into(), is_error: false })
        }
    }
    let mut h = harness("mcp-stop", vec![asks(vec![wants("m1", "mcp__slow__wait", "{}")])]);
    h.mcp = McpTools::new(vec![crate::domain::agents::mcp::ConnectedServer {
        name: "slow".into(),
        config: Default::default(),
        client: Arc::new(WaitsForStop(h.cancel_after.clone())),
        tools: vec![crate::domain::agents::mcp::McpTool { name: "wait".into(), input_schema: serde_json::json!({}), ..Default::default() }],
        instructions: None,
    }]);

    let outcome = h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![]));
    assert!(matches!(outcome, Ok(ChatStreamOutcome::Cancelled(_))));
    let logged = h.logged.lock().unwrap();
    assert_eq!(logged[0].status, CallStatus::Error, "the call ran to its end instead: {:?}", logged[0]);
}

/// Run: the server's text reaches the model as it is, and the log line
/// keeps the tool and the shape of what was sent — not the values.
#[test]
fn a_call_runs_through_the_log_and_its_text_reaches_the_model() {
    let h = with_server(
        harness("mcp-runs", vec![asks(vec![wants("m1", "mcp__tracker__find", r#"{"q":"secret words"}"#)]), text("done")]),
        3,
    );
    h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("finishes");

    let second = &h.provider.requests()[1];
    let result = second.messages.iter().find(|m| m.tool_call_id.as_deref() == Some("m1")).unwrap();
    assert_eq!(result.content.as_deref(), Some(r#"find got {"q":"secret words"}"#));

    let logged = h.logged.lock().unwrap();
    assert_eq!(logged[0].tool, "mcp__tracker__find");
    assert_eq!(logged[0].status, CallStatus::Ok);
    let line = serde_json::to_string(&*logged).unwrap();
    assert!(!line.contains("secret words"), "{line}");
    assert!(line.contains("<string, 12 chars>"), "{line}");
}

#[test]
fn hybrid_keeps_direct_mcp_and_explore_while_searching_deferred_tools() {
    use crate::domain::chat::conversation_mode::ToolProfile;
    check_deferred_catalog(ToolProfile::Hybrid);
    check_deferred_catalog(ToolProfile::Integrated);
}

fn check_deferred_catalog(profile: crate::domain::chat::conversation_mode::ToolProfile) {
    use crate::domain::chat::conversation_mode::BENCH_TOOLS;
    let script = vec![
        asks(vec![wants("s1", "toolSearch", r#"{"query":"list"}"#)]),
        asks(vec![wants("m1", "callTool", r#"{"name":"mcp__tracker__list","arguments":{}}"#)]),
        text("done"),
    ];
    let mut h = with_deferred(harness("mcp-hybrid", script));
    h.session.context_limit = Some(200_000);
    BENCH_TOOLS.set(profile);
    let result = h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![]));
    BENCH_TOOLS.set(crate::domain::chat::conversation_mode::ToolProfile::Default);
    result.expect("finishes");
    let requests = h.provider.requests();
    assert_eq!(requests.len(), 3);
    for request in &requests {
        let has = |name: &str| request.tools.iter().any(|t| t.name == name);
        assert!(has("mcp__tracker__find") && has("explore") && has("toolSearch") && has("callTool"));
        assert!(!has("mcp__tracker__list") && !has("mcp__tracker__purge"));
    }
    let output = |id: &str| requests[2].messages.iter().find(|m| m.tool_call_id.as_deref() == Some(id)).unwrap().content.clone().unwrap();
    assert!(output("s1").contains("mcp__tracker__list"));
    assert!(!output("s1").contains("mcp__tracker__purge"));
    assert!(output("m1").contains("list got"));
}

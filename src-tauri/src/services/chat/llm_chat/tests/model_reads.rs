use super::*;

// ------------------------------------------------------- what the model reads

/// A call refused before it runs still has to be reported and answered,
/// or the model is left waiting for a result that never comes.
#[test]
fn a_call_refused_by_the_preflight_is_reported_as_a_tool_error() {
    let h = harness(
        "loop-preflight",
        vec![
            asks(vec![wants(
                "w1",
                "writeFile",
                r#"{"path":"../outside.rs","content":"x"}"#,
            )]),
            text("understood"),
        ],
    );

    h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("finishes");

    let told = tool_contents(h.provider.requests().last().unwrap());
    assert_eq!(told.len(), 1);
    assert!(told[0].starts_with("Error:"), "{}", told[0]);
    let events = payloads(&h.events());
    assert!(events.contains(&"toolCall:w1".to_string()));
    assert!(events.contains(&"toolResult:w1".to_string()));
}

/// The preflight answers a refused call before the round pauses for the
/// rest, so the history then ends with that answer, not the request.
#[test]
fn a_round_with_a_refused_call_still_resumes_after_approval() {
    let mut h = harness(
        "loop-preflight-pause",
        vec![
            asks(vec![
                wants("w0", "writeFile", r#"{"path":"../outside.rs","content":"x"}"#),
                wants("w1", "writeFile", r#"{"path":"a.rs","content":"x"}"#),
            ]),
            text("done"),
        ],
    );
    h.approval = asking();
    let paused = h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![]));
    let ChatStreamOutcome::PendingApproval(pending) = paused.expect("pauses") else {
        panic!("expected a pause");
    };

    let approve = vec![ToolCallDecision { id: "w1".to_string(), approved: true, reason: None }];
    h.run(|turn| resume(turn, pending, approve)).expect("resumes");

    let told = tool_contents(h.provider.requests().last().unwrap());
    assert_eq!(told.len(), 2, "{told:?}");
    assert!(told[0].starts_with("Error:"), "{}", told[0]);
    assert!(h.root.join("a.rs").exists());
}

/// A listing goes to the model as a tree: a flat array of paths makes it
/// rebuild the directory structure from N separate strings.
#[test]
fn a_listing_reaches_the_model_as_a_tree() {
    let h = harness(
        "loop-listing",
        vec![asks(vec![wants("l1", "listFiles", "{}")]), text("seen")],
    );
    std::fs::create_dir(h.root.join("src")).unwrap();
    std::fs::write(h.root.join("src/main.rs"), "fn main() {}").unwrap();

    h.run(|turn| stream(turn, vec![LlmMessage::user("what is here")], vec![]))
        .expect("finishes");

    let told = tool_contents(h.provider.requests().last().unwrap());
    assert!(told[0].contains("main.rs"), "{}", told[0]);
    assert!(!told[0].contains("\"isDir\""), "raw JSON, not a tree: {}", told[0]);
}

/// Token usage is reported once per round, and it is the whole context —
/// every request resends the history.
#[test]
fn usage_is_reported_for_the_round_that_produced_it() {
    let h = harness(
        "loop-usage",
        vec![Step::Reply(ChatStreamResult {
            text: "done".to_string(),
            usage: Some(ChatUsage {
                prompt_tokens: 100,
                completion_tokens: 7,
                total_tokens: 107,
                cached_tokens: 90,
                reasoning_tokens: 0,
            }),
            ..Default::default()
        })],
    );

    h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("finishes");

    assert!(payloads(&h.events()).contains(&"contextUsage".to_string()));
}

/// The pane's rounds-per-prompt counts the user's own turns: one per
/// completed round, a retry inside the round not an extra one.
#[test]
fn a_turn_counts_its_rounds_and_a_retry_is_not_another_round() {
    let h = harness("rounds-counted", vec![asks(vec![wants("l1", "listFiles", "{}")]), text("done")]);
    h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("finishes");
    assert_eq!(h.rounds.lock().unwrap().len(), 2);

    let retried = harness("rounds-retried", vec![Step::Fail(super::stopping::rate_limited(1)), text("second time lucky")]);
    retried.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("finishes");
    assert_eq!(retried.provider.requests().len(), 2, "the same round, twice");
    assert_eq!(retried.rounds.lock().unwrap().len(), 1, "the retry added none");

    // An Explore-mode turn is a helper's even without a fork.
    let mut explore = harness("rounds-explore", vec![text("found")]);
    explore.mode = ConversationMode::Explore;
    explore.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("finishes");
    assert!(explore.rounds.lock().unwrap().is_empty());
}

/// The model is offered the tools this build actually has, every round.
/// "Remind me on Friday" needs the weekday as well as the date.
#[test]
fn today_names_the_weekday_then_the_date() {
    let now = Local::now();
    let day = today();
    assert!(day.starts_with(&now.format("%A, ").to_string()), "{day}");
    assert!(day.ends_with(&now.format(" %B %Y").to_string()) && !day.contains("  "), "{day}");
}

/// The board is offered in a folder too — once the user turns it on.
#[test]
fn the_agent_is_offered_the_board_only_while_the_feature_is_on() {
    let offered = |features: Features| {
        let mut h = harness("loop-board", vec![text("hi")]);
        h.features = features;
        h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("finishes");
        // Waiting for `toolSearch`, which says so.
        let tools = &h.provider.requests()[0].tools;
        tools.iter().any(|t| t.name == "board" || (t.name == "toolSearch" && t.description.contains("`board`")))
    };
    assert!(!offered(Features::default()));
    assert!(offered(Features::all()));
}

/// The pull request's read and create are offered only while their feature
/// is on: off, the model is not told they exist. On, they are declared up
/// front while the schemas fit the window and named by the search when they
/// do not (decision 9) — together, the feature owns both alike.
#[test]
fn the_agent_is_offered_the_pull_request_only_while_the_feature_is_on() {
    let offered = |features: Features, window: u32| {
        let mut h = harness("loop-pr", vec![text("hi")]);
        h.features = features;
        h.session.context_limit = Some(window);
        h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("finishes");
        let tools = &h.provider.requests()[0].tools;
        let named = |tool: &str| {
            tools.iter().any(|t| t.name == tool)
                || tools.iter().any(|t| t.name == "toolSearch" && t.description.contains(&format!("`{tool}`")))
        };
        // Both or neither: the feature owns the read and the create alike.
        assert_eq!(named("pullRequestStatus"), named("pullRequestCreate"));
        // And never two ways at once.
        let declared = tools.iter().any(|t| t.name == "pullRequestStatus");
        let searched = tools.iter().any(|t| t.name == "toolSearch" && t.description.contains("`pullRequestStatus`"));
        assert!(!(declared && searched), "one way or the other");
        named("pullRequestStatus")
    };
    assert!(!offered(Features::default(), 200_000));
    assert!(offered(Features::all(), 200_000));
    assert!(offered(Features::all(), 1_000));
}

/// Found with `toolSearch` and called, the read goes through the turn's own
/// reader: the model gets the server's word for this folder, not "turned off".
#[test]
fn the_pull_request_read_goes_through_the_turn_s_reader() {
    struct NoServer;
    impl crate::domain::workspace::code_host::AgentPullRequests for NoServer {
        fn status(&self, _: &std::path::Path, branch: Option<&str>) -> Result<crate::domain::workspace::code_host::PrStrip, crate::domain::workspace::code_host::CodeHostError> {
            assert_eq!(branch, Some("release/1.2"));
            let remote = crate::domain::workspace::code_host::RemoteRepo::parse("ssh://git@git.corp.example/corp/tax-api.git").unwrap();
            Ok(crate::domain::workspace::code_host::PrStrip::NotConnected { remote })
        }
        fn create(&self, _: &std::path::Path, _: &str, _: &str, _: Option<&str>, _: bool) -> Result<crate::domain::workspace::code_host::PullRequest, crate::domain::workspace::code_host::CodeHostError> {
            Err(crate::domain::workspace::code_host::CodeHostError::NoRemote)
        }
    }
    let mut h = harness(
        "loop-pr-read",
        vec![
            asks(vec![wants("s1", "toolSearch", r#"{"query":"pull request"}"#)]),
            asks(vec![wants("p1", "pullRequestStatus", r#"{"branch":"release/1.2"}"#)]),
            text("done"),
        ],
    );
    h.features = Features::all();
    h.pull_requests = Some(Arc::new(NoServer));
    h.run(|turn| stream(turn, vec![LlmMessage::user("why does it not merge?")], vec![])).expect("finishes");
    let requests = h.provider.requests();
    let answered = tool_contents(&requests[2]).join("\n");
    assert!(answered.contains("no server is configured for git.corp.example"), "{answered}");
}

/// MongoDB's read is offered in a folder only while the user has the feature
/// on — declared up front while the schemas fit the window, behind the search
/// when they do not (`docs/69-tool-call-wrapper.md`, decision 9).
#[test]
fn the_agent_is_offered_mongo_only_while_the_feature_is_on() {
    let offered = |features: Features, window: u32| {
        let mut h = harness("loop-mongo", vec![text("hi")]);
        h.features = features;
        h.session.context_limit = Some(window);
        h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("finishes");
        let tools = &h.provider.requests()[0].tools;
        let declared = tools.iter().any(|t| t.name == "mongo");
        let behind_search = tools.iter().any(|t| t.name == "toolSearch" && t.description.contains("`mongo`"));
        assert!(!(declared && behind_search), "one way or the other");
        (declared, behind_search)
    };
    // A wide window: the waiting set is declared up front, mongo with it.
    assert_eq!(offered(Features::default(), 200_000), (false, false));
    assert_eq!(offered(Features::all(), 200_000), (true, false));
    // A narrow one: nothing waits in the request, and the search names mongo.
    assert_eq!(offered(Features::all(), 1_000), (false, true));
}

/// Kafka's read is offered in a chat and a folder only while the user has the
/// feature on — the same two ways as MongoDB's (`docs/69-tool-call-wrapper.md`,
/// decision 9).
#[test]
fn the_agent_is_offered_kafka_only_while_the_feature_is_on() {
    let offered = |features: Features, window: u32| {
        let mut h = harness("loop-kafka", vec![text("hi")]);
        h.features = features;
        h.session.context_limit = Some(window);
        h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("finishes");
        let tools = &h.provider.requests()[0].tools;
        let declared = tools.iter().any(|t| t.name == "kafka");
        let behind_search = tools.iter().any(|t| t.name == "toolSearch" && t.description.contains("`kafka`"));
        assert!(!(declared && behind_search), "one way or the other");
        (declared, behind_search)
    };
    // A wide window: the waiting set is declared up front, kafka with it.
    assert_eq!(offered(Features::default(), 200_000), (false, false));
    assert_eq!(offered(Features::all(), 200_000), (true, false));
    // A narrow one: nothing waits in the request, and the search names kafka.
    assert_eq!(offered(Features::all(), 1_000), (false, true));
}

/// So does the HTTP client's, as a read: no card asks for it, and nothing is offered with the feature off.
#[test]
fn the_agent_is_offered_http_only_while_the_feature_is_on() {
    let offered = |features: Features, window: u32| {
        let mut h = harness("loop-http", vec![text("hi")]);
        h.features = features;
        h.session.context_limit = Some(window);
        h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("finishes");
        let tools = &h.provider.requests()[0].tools;
        let declared = tools.iter().any(|t| t.name == "httpSend");
        let behind_search = tools.iter().any(|t| t.name == "toolSearch" && t.description.contains("`httpSend`"));
        assert!(!(declared && behind_search), "one way or the other");
        (declared, behind_search)
    };
    // A wide window: the waiting set is declared up front, the HTTP tools with it.
    assert_eq!(offered(Features::default(), 200_000), (false, false));
    assert_eq!(offered(Features::all(), 200_000), (true, false));
    // A narrow one: nothing waits in the request, and the search names them.
    assert_eq!(offered(Features::all(), 1_000), (false, true));
}

/// Found with `toolSearch`, it runs with no card and the stand's answer reaches the model.
#[test]
fn the_agent_reads_a_stand_once_it_has_found_the_tool() {
    let script = vec![
        asks(vec![wants("s1", "toolSearch", r#"{"query":"http"}"#)]),
        asks(vec![wants("h1", "httpSend", r#"{"request":"r1"}"#)]),
        text("done"),
    ];
    let mut h = harness("loop-http-call", script);
    h.features = Features::all();
    h.http = Some(crate::services::agents::ai_tools::tools::http_send::tests::answering());
    h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("finishes");
    let requests = h.provider.requests();
    let ran = requests[2].messages.iter().find(|m| m.tool_call_id.as_deref() == Some("h1")).unwrap();
    assert!(ran.content.as_deref().unwrap().starts_with("GET {{baseUrl}}/orders/1 → 200"), "{:?}", ran.content);
}

/// A write asks by the environment's mode, read when the call comes: Ask for writes
/// even in Auto and says why, Writes as other tools as any change. A read asks in none,
/// and a call to an environment not open asks nothing — the tool refuses it.
#[test]
fn a_write_to_a_stand_asks_by_its_mode() {
    use crate::domain::pages::http_client::AgentAccess;
    use crate::services::agents::ai_tools::tools::http_send::tests::opened_as;
    let run = |access: AgentAccess, approval: ApprovalPolicy, call: &str| {
        let script = vec![
            asks(vec![wants("s1", "toolSearch", r#"{"query":"http"}"#)]),
            asks(vec![wants("h1", "httpSend", call)]),
            text("done"),
        ];
        let mut h = harness("loop-http-write", script);
        h.features = Features::all();
        h.http = Some(opened_as(access));
        h.approval = approval;
        match h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("finishes") {
            ChatStreamOutcome::PendingApproval(pending) => Some(pending.calls[0].reason.clone()),
            _ => None,
        }
    };
    let auto = ApprovalPolicy { skip_all: true, ..ApprovalPolicy::default() };
    let post = r#"{"request":"w1","body":"{}"}"#;
    let get = r#"{"request":"r1"}"#;
    let carded = |what: &str| Some(Some(format!("{what} — \"Stage\" asks for every write")));
    assert_eq!(run(AgentAccess::AskForWrites, auto.clone(), post), carded("POST {{baseUrl}}/orders, from \"Shop / Create\""), "the saved request's method");
    assert_eq!(run(AgentAccess::AskForWrites, asking(), get), None, "a read");
    let made = r#"{"request":"r1","method":"post"}"#;
    assert_eq!(run(AgentAccess::AskForWrites, asking(), made), carded("POST {{baseUrl}}/orders/1, from \"Shop / Get one\""), "the call's");
    let read = r#"{"request":"w1","method":"HEAD"}"#;
    assert_eq!(run(AgentAccess::AskForWrites, asking(), read), None, "a read of a POST's address");
    assert_eq!(run(AgentAccess::WritesAsOtherTools, asking(), post), Some(Some("POST {{baseUrl}}/orders, from \"Shop / Create\"".into())));
    assert_eq!(run(AgentAccess::WritesAsOtherTools, auto.clone(), post), None, "Auto");
    assert_eq!(run(AgentAccess::ReadOnly, asking(), post), None, "refused by the tool, not asked");
    let elsewhere = r#"{"request":"w1","environment":"Prod","method":"DELETE"}"#;
    assert_eq!(run(AgentAccess::AskForWrites, asking(), elsewhere), None, "not open");
    assert_eq!(run(AgentAccess::AskForWrites, asking(), r#"{"request":"nope","method":"DELETE"}"#), None, "no such request: refused by the tool");
    assert_eq!(run(AgentAccess::AskForWrites, asking(), r#"{"request":"w1","auth":"basic"}"#), None, "a call that cannot be read");
    let unread = Some(Some("the HTTP environments could not be read, so a write asks".to_string()));
    assert_eq!(run(AgentAccess::AskForWrites, auto.clone(), r#"{"request":"s1"}"#), unread, "a collection that could not be read: its method is unknown");
    assert_eq!(run(AgentAccess::AskForWrites, auto.clone(), r#"{"request":"s1","method":"GET"}"#), None, "but the call's own read");
    let overridden = r#"{"request":"r1","headers":{"X-HTTP-Method-Override":"DELETE"}}"#;
    assert_eq!(run(AgentAccess::AskForWrites, auto.clone(), overridden), carded("GET {{baseUrl}}/orders/1, from \"Shop / Get one\""), "a GET that deletes");

    // Environments that cannot be read: a write asks, a read does not.
    let unread = |call: &str| {
        let script = vec![asks(vec![wants("s1", "toolSearch", r#"{"query":"http"}"#)]), asks(vec![wants("h1", "httpSend", call)]), text("done")];
        let mut h = harness("loop-http-unread", script);
        h.features = Features::all();
        h.http = Some(crate::services::agents::ai_tools::tools::http_send::tests::unreadable());
        h.approval = auto.clone();
        match h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("finishes") {
            ChatStreamOutcome::PendingApproval(pending) => Some(pending.calls[0].reason.clone()),
            _ => None,
        }
    };
    assert_eq!(unread(post), Some(Some("the HTTP environments could not be read, so a write asks".into())));
    assert_eq!(unread(r#"{"request":"r1"}"#), Some(Some("the HTTP environments could not be read, so a write asks".into())), "its method is the saved request's, unknown");
    assert_eq!(unread(r#"{"request":"r1","method":"GET"}"#), None, "a read by the call's own method");
}

/// A case kept in the user's collections asks every time, in Auto, under Full
/// access and after "Always allow" too, and says what it adds, whatever the
/// environment's mode; with no HTTP stands there is nothing to approve — the
/// tool refuses.
#[test]
fn a_case_saved_always_asks() {
    use crate::domain::pages::http_client::AgentAccess;
    use crate::services::agents::ai_tools::tools::http_send::tests::opened_as;
    let run = |http: bool, approval: ApprovalPolicy| {
        let script = vec![
            asks(vec![wants("s1", "toolSearch", r#"{"query":"http"}"#)]),
            asks(vec![wants("h1", "httpSaveRequest", r#"{"from":"r1","name":" No auth ","auth":"none"}"#)]),
            text("done"),
        ];
        let mut h = harness("loop-http-save", script);
        h.features = Features::all();
        h.http = http.then(|| opened_as(AgentAccess::ReadOnly));
        h.approval = approval;
        match h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("finishes") {
            ChatStreamOutcome::PendingApproval(pending) => Some(pending.calls[0].reason.clone()),
            _ => None,
        }
    };
    let told = Some(Some("it adds \"No auth\" to your HTTP collections — every save asks".to_string()));
    assert_eq!(run(true, ApprovalPolicy { skip_all: true, ..ApprovalPolicy::default() }), told, "Auto; a read-only environment");
    assert_eq!(
        run(true, ApprovalPolicy { skip_all: true, full_access: true, ..ApprovalPolicy::default() }),
        told,
        "Full access: the user's collections are not this machine's"
    );
    let mut allowed = ApprovalPolicy::default();
    allowed.allow_always("httpSaveRequest").unwrap();
    assert_eq!(run(true, allowed), told, "Always allow");
    assert_eq!(run(false, asking()), None, "no stands");
}

/// A write the round let through unasked, while another call's card waited, asks
/// once the mode has changed: it is refused and tells the model to call again.
/// With the mode as it was, it runs.
#[test]
fn an_http_write_let_through_while_a_card_waited_asks_if_the_mode_changed() {
    use crate::domain::pages::http_client::AgentAccess;
    use crate::services::agents::ai_tools::tools::http_send::tests::opened_as;
    let resumed = |now: AgentAccess| {
        let script = vec![
            asks(vec![wants("s1", "toolSearch", r#"{"query":"http"}"#)]),
            asks(vec![
                wants("w1", "writeFile", r#"{"path":"a.rs","content":"new"}"#),
                wants("h1", "httpSend", r#"{"request":"w1"}"#),
            ]),
            text("done"),
        ];
        let mut h = harness("loop-http-resumed", script);
        h.features = Features::all();
        h.http = Some(opened_as(AgentAccess::WritesAsOtherTools));
        h.approval = asking();
        h.approval.allow_always("httpSend").unwrap();
        let paused = h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![]));
        let ChatStreamOutcome::PendingApproval(pending) = paused.expect("pauses") else { panic!("ran unasked") };
        assert_eq!(pending.calls.iter().map(|c| c.requires_confirmation).collect::<Vec<_>>(), [true, false]);
        h.http = Some(opened_as(now));
        let decision = ToolCallDecision { id: "w1".into(), approved: true, reason: None };
        assert!(matches!(h.run(|turn| resume(turn, pending, vec![decision])).expect("finishes"), ChatStreamOutcome::Done(_)));
        let requests = h.provider.requests();
        let last = requests.last().unwrap();
        last.messages.iter().find(|m| m.tool_call_id.as_deref() == Some("h1")).unwrap().content.clone().unwrap()
    };
    let refused = resumed(AgentAccess::AskForWrites);
    assert!(refused.contains("needs the user's approval now"), "{refused}");
    let ran = resumed(AgentAccess::WritesAsOtherTools);
    assert!(ran.starts_with("POST {{baseUrl}}/orders → 200"), "{ran}");
}

#[test]
fn every_request_carries_the_tool_schemas() {
    let mut h = harness("loop-tools", vec![text("hi")]);
    // A chat's turn owns background processes; a helper's does not, and is
    // offered two tools fewer.
    h.processes = Some(Arc::new(crate::infra::process::background::Processes::default()));
    // A narrow window keeps the waiting tools behind the search.
    h.session.context_limit = Some(1_000);

    h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("finishes");

    let requests = h.provider.requests();
    let offered: &[LlmToolDefinition] = &requests[0].tools;
    // Every built-in one but a review's own, the features' — the board, the calendar, two inbox tools,
    // DeepSeek's two, MongoDB's and Kafka's two, HTTP's five, the pull requests' two — the Kubernetes role's and the
    // Prototype role's `present` and `styleGuide`; MCP tools come from servers, and none
    // is connected. Those waiting for `toolSearch` are found with it.
    let waiting = waiting_tools(ConversationMode::Agent, false, &Features::default()).len();
    assert_eq!(waiting, 3, "move, gitBlame, readTerminal");
    // And `toolSearch` and `callTool`, which are there for them.
    assert_eq!(offered.len(), ToolName::ALL.len() - 21 - ChatRole::Kubernetes.tools().len() - waiting + 2);
}

/// A waiting set that fits the window's share is declared from the first
/// request, and there is no search to offer (`docs/69-tool-call-wrapper.md`,
/// decision 9).
#[test]
fn a_small_waiting_set_is_declared_from_the_first_request() {
    let mut h = harness("threshold-up-front", vec![text("hi")]);
    h.session.context_limit = Some(200_000);

    h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("finishes");

    let tools = tool_names(&h.provider.requests()[0]);
    for waiting in ["move", "gitBlame", "readTerminal"] {
        assert!(tools.contains(&waiting.to_string()), "{waiting} waits anyway: {tools:?}");
    }
    assert!(!tools.contains(&"toolSearch".to_string()), "{tools:?}");
    assert!(!tools.contains(&"callTool".to_string()), "{tools:?}");
}

/// A wrapper that ran is the mode's mark whether it was `toolSearch` or the
/// `callTool` after it: the history names the wrapper, and the request has to
/// keep declaring it (`docs/69-tool-call-wrapper.md`, decisions 4 and 9).
#[test]
fn a_call_tool_that_ran_keeps_the_search_mode() {
    let mut first = harness(
        "threshold-ratchet-call",
        vec![
            asks(vec![wants("c1", "callTool", r#"{"name":"readFile","arguments":{"path":"a.txt"}}"#)]),
            text("done"),
        ],
    );
    std::fs::write(first.root.join("a.txt"), "hello").expect("a file to read");
    first.session.context_limit = Some(1_000);
    let outcome = first.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("finishes");
    let ChatStreamOutcome::Done(done) = outcome else { panic!("{outcome:?}") };
    let ran = done.history.iter().find(|m| m.tool_call_id.as_deref() == Some("c1")).and_then(|m| m.content.clone()).unwrap_or_default();
    assert!(ran.contains("hello"), "the wrapped read did not run: {ran}");

    let mut next = harness("threshold-ratchet-call-next", vec![text("again")]);
    next.session.context_limit = Some(200_000);
    next.run(|turn| stream(turn, done.history, vec![])).expect("finishes");

    let tools = tool_names(&next.provider.requests()[0]);
    assert!(tools.contains(&"callTool".to_string()), "the mode flipped back: {tools:?}");
    assert!(!tools.contains(&"gitBlame".to_string()), "{tools:?}");
}

/// A conversation that searched beside a search-only server and lost it —
/// the server went away, or its tools no longer exceed the per-server
/// ceiling — moves to search mode: its history names the wrappers, so the
/// request has to declare them (`docs/69-tool-call-wrapper.md`, decision 4),
/// and that is the one thing the transcript can say about the mode.
#[test]
fn losing_a_search_only_server_keeps_the_wrappers_declared() {
    let history = vec![
        LlmMessage::user("go"),
        LlmMessage {
            role: LlmRole::Assistant,
            content: None,
            tool_call_id: None,
            tool_calls: vec![LlmToolCall { id: "s1".into(), name: "toolSearch".into(), arguments: r#"{"query":"b0"}"#.into() }],
            native_content: None,
            images: Vec::new(),
        },
        LlmMessage::tool_result("s1", "Found. Call one with `callTool`: …"),
    ];
    let mut h = harness("ratchet-server-gone", vec![text("hi")]);
    h.session.context_limit = Some(200_000);

    h.run(|turn| stream(turn, history, vec![])).expect("finishes");

    let tools = tool_names(&h.provider.requests()[0]);
    assert!(tools.contains(&"toolSearch".to_string()) && tools.contains(&"callTool".to_string()), "the history names the wrappers: {tools:?}");
    assert!(!tools.contains(&"gitBlame".to_string()), "the waiting set waits for the search: {tools:?}");
}

/// A summary that marks the search keeps the mode even with no tool listed:
/// the mark is the mode's, not the blocks' (decision 9).
#[test]
fn a_summary_that_marks_the_search_keeps_the_search_mode() {
    let summary = format!(
        "they were fixing the parser\n\n{}\n\nNo tool is listed here — the search found none, or the tools were called by name.",
        crate::domain::chat::compaction::DISCOVERED_TOOLS
    );
    let history = vec![LlmMessage::user("go"), crate::domain::chat::compaction::summary_message(&summary)];
    let mut h = harness("ratchet-mark", vec![text("hi")]);
    h.session.context_limit = Some(200_000);

    h.run(|turn| stream(turn, history, vec![])).expect("finishes");

    let tools = tool_names(&h.provider.requests()[0]);
    assert!(tools.contains(&"toolSearch".to_string()), "the mark was lost: {tools:?}");
    assert!(!tools.contains(&"gitBlame".to_string()), "{tools:?}");
}

/// A result that merely quotes the discoveries header — a file read, a grep
/// hit — is not a search: the mode stays up front (`CW-5` review).
#[test]
fn a_quoted_header_in_a_tool_result_is_not_search_mode() {
    let quoted = format!("line 240: pub const DISCOVERED_TOOLS: &str = \"{}\";", crate::domain::chat::compaction::DISCOVERED_TOOLS);
    let history = vec![
        LlmMessage::user("look at compaction"),
        LlmMessage {
            role: LlmRole::Assistant,
            content: None,
            tool_call_id: None,
            tool_calls: vec![LlmToolCall { id: "r1".into(), name: "readFile".into(), arguments: r#"{"path":"src/compaction.rs"}"#.into() }],
            native_content: None,
            images: Vec::new(),
        },
        LlmMessage::tool_result("r1", quoted),
    ];
    let mut h = harness("ratchet-quote", vec![text("hi")]);
    h.session.context_limit = Some(200_000);

    h.run(|turn| stream(turn, history, vec![])).expect("finishes");

    let tools = tool_names(&h.provider.requests()[0]);
    assert!(tools.contains(&"gitBlame".to_string()), "the mode flipped: {tools:?}");
    assert!(!tools.contains(&"toolSearch".to_string()), "{tools:?}");
}

/// The summary's mark is no search-mode evidence either beside a search-only
/// server: the conversation that declared its waiting set keeps declaring it
/// after compaction, with the wrappers beside it
/// (`docs/72-tool-count-cap.md`, decision 4).
#[test]
fn a_search_mark_beside_a_search_only_server_keeps_the_declared_set() {
    let summary = format!(
        "they were fixing the parser\n\n{}\n\nNo tool is listed here — the search found none, or the tools were called by name.",
        crate::domain::chat::compaction::DISCOVERED_TOOLS
    );
    let history = vec![LlmMessage::user("go"), crate::domain::chat::compaction::summary_message(&summary)];
    let mut h = harness("ratchet-mark-big", vec![text("hi")]);
    h.session.context_limit = Some(200_000);
    h.mcp = super::mcp::big_and_small();

    h.run(|turn| stream(turn, history, vec![])).expect("finishes");

    let tools = tool_names(&h.provider.requests()[0]);
    assert!(tools.contains(&"gitBlame".to_string()), "the waiting set stays declared: {tools:?}");
    assert!(tools.contains(&"toolSearch".to_string()) && tools.contains(&"callTool".to_string()), "{tools:?}");
    assert!(tools.iter().all(|name| !name.starts_with("mcp__big__")), "{tools:?}");
}

/// The mode is fixed for the conversation: once a search is in the history,
/// a wider window does not declare the waiting set any more.
#[test]
fn a_conversation_that_has_searched_stays_in_search_mode() {
    let mut first = harness(
        "threshold-ratchet",
        vec![asks(vec![wants("s1", "toolSearch", r#"{"query":"blame"}"#)]), text("done")],
    );
    first.session.context_limit = Some(1_000);
    let outcome = first.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("finishes");
    let ChatStreamOutcome::Done(done) = outcome else { panic!("{outcome:?}") };

    let mut next = harness("threshold-ratchet-next", vec![text("again")]);
    next.session.context_limit = Some(200_000);
    next.run(|turn| stream(turn, done.history, vec![])).expect("finishes");

    let tools = tool_names(&next.provider.requests()[0]);
    assert!(tools.contains(&"toolSearch".to_string()), "the mode flipped back: {tools:?}");
    assert!(!tools.contains(&"gitBlame".to_string()), "{tools:?}");
}

/// A write in the loop says what it did to the file, for a rewind; a
/// read says nothing.
#[test]
fn a_write_in_the_loop_reports_what_it_changed() {
    crate::testing::with_app_dir("chat-changes", || {
        let h = harness(
            "chat-changes",
            vec![
                asks(vec![wants("r", "readFile", r#"{"path":"a.rs"}"#)]),
                asks(vec![wants("w", "writeFile", r#"{"path":"a.rs","content":"new"}"#)]),
                text("done"),
            ],
        );
        std::fs::write(h.root.join("a.rs"), "old").unwrap();
        h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("turn");

        let log = h.log.lock().unwrap();
        let changes = |id: &str| {
            log.iter()
                .find_map(|e| match &e.event {
                    ChatEventPayload::ToolResult(r) if r.id == id => Some(r.changes.clone()),
                    _ => None,
                })
                .unwrap()
        };
        assert!(changes("r").is_empty());
        let stored = |content: &[u8]| crate::domain::chat::rewind::FileState::Stored { hash: crate::infra::stores::file_history::hash(content) };
        assert_eq!(changes("w"), [FileChange { path: "a.rs".into(), before: stored(b"old"), after: stored(b"new") }]);
    });
}

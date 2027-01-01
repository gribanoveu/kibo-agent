use super::*;

// ------------------------------------------------------------- approval

pub(super) fn asking() -> ApprovalPolicy {
    ApprovalPolicy::default()
}

/// "Always allow runCommand" lets the build through and still stops a
/// force push — which the card then explains. A command that only reads
/// needs nothing at all.
#[test]
fn a_command_past_undoing_asks_with_its_reason_and_a_read_does_not_ask() {
    let mut h = harness(
        "command-reason",
        vec![asks(vec![
            wants("r1", "runCommand", r#"{"command":"git status"}"#),
            wants("r2", "runCommand", r#"{"command":"git pf"}"#),
        ])],
    );
    h.approval = ApprovalPolicy::default();
    h.approval.allow_always("runCommand").unwrap();
    h.approval.git_aliases.insert("pf".into(), "push --force".into());

    let outcome = h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![]));
    let ChatStreamOutcome::PendingApproval(pending) = outcome.expect("pauses") else {
        panic!("expected a pause");
    };
    let asks: Vec<(bool, Option<&str>)> =
        pending.calls.iter().map(|c| (c.requires_confirmation, c.reason.as_deref())).collect();
    assert_eq!(asks, [(false, None), (true, Some("rewrites a remote (git push --force)"))]);
}

/// Nothing in the round runs — not even the calls that needed no decision.
/// A half-executed round is a state nobody could describe to whoever
/// resumes it.
#[test]
fn a_risky_call_pauses_the_whole_round_with_nothing_run() {
    let mut h = harness(
        "loop-pause",
        vec![asks(vec![
            wants("l1", "listFiles", "{}"),
            wants("w1", "writeFile", r#"{"path":"a.rs","content":"x"}"#),
        ])],
    );
    h.approval = asking();

    let outcome = h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![]));

    let ChatStreamOutcome::PendingApproval(pending) = outcome.expect("pauses") else {
        panic!("expected a pause");
    };
    assert_eq!(
        pending.calls.iter().map(|c| c.requires_confirmation).collect::<Vec<_>>(),
        [false, true],
        "both calls are carried, only the write needs an answer"
    );
    assert!(!h.root.join("a.rs").exists());
    assert!(
        !payloads(&h.events()).iter().any(|p| p.starts_with("toolCall:")),
        "the harmless call did not run either — nothing in the round did"
    );
    assert_eq!(pending.round, 1);
    assert!(pending.budget_used > 0, "a paused round is still charged");
    assert!(
        payloads(&h.events()).contains(&"roundCompleted".to_string()),
        "a round that pauses has still reported what it said"
    );
}

/// The registry has to cross the pause. Without it the write the user just
/// approved is refused for never having read the file — the pause itself
/// would be what broke it.
#[test]
fn a_read_from_before_the_pause_still_counts_after_it() {
    std::fs::write(temp_dir("loop-seed").join("ignored"), "").ok();
    let mut h = harness(
        "loop-resume-reads",
        vec![
            asks(vec![wants("r1", "readFile", r#"{"path":"a.rs"}"#)]),
            asks(vec![wants(
                "w1",
                "writeFile",
                r#"{"path":"a.rs","content":"new"}"#,
            )]),
            text("written"),
        ],
    );
    h.approval = asking();
    std::fs::write(h.root.join("a.rs"), "old").unwrap();

    let paused = h.run(|turn| stream(turn, vec![LlmMessage::user("rewrite a.rs")], vec![]));
    let ChatStreamOutcome::PendingApproval(pending) = paused.expect("pauses") else {
        panic!("expected a pause");
    };

    let resumed = h.run(|turn| {
        resume(
            turn,
            pending,
            vec![ToolCallDecision {
                id: "w1".to_string(),
                approved: true,
                reason: None,
            }],
        )
    });

    assert!(matches!(resumed.expect("finishes"), ChatStreamOutcome::Done(_)));
    assert_eq!(std::fs::read_to_string(h.root.join("a.rs")).unwrap(), "new");
}

/// A refusal is not a failure of the turn, and the reason is what stops
/// the model from trying the same call again.
#[test]
fn a_denied_call_hands_the_model_the_reason_and_the_turn_continues() {
    let mut h = harness(
        "loop-denied",
        vec![
            asks(vec![wants("w1", "writeFile", r#"{"path":"a.rs","content":"x"}"#)]),
            text("understood"),
        ],
    );
    h.approval = asking();

    let paused = h.run(|turn| stream(turn, vec![LlmMessage::user("write it")], vec![]));
    let ChatStreamOutcome::PendingApproval(pending) = paused.expect("pauses") else {
        panic!("expected a pause");
    };
    let resumed = h.run(|turn| {
        resume(
            turn,
            pending,
            vec![ToolCallDecision {
                id: "w1".to_string(),
                approved: false,
                reason: Some("use the existing helper".to_string()),
            }],
        )
    });

    assert!(matches!(resumed.expect("finishes"), ChatStreamOutcome::Done(_)));
    assert!(!h.root.join("a.rs").exists(), "a denied call must not run");
    let told = tool_contents(h.provider.requests().last().unwrap());
    assert!(told[0].contains("use the existing helper"), "{}", told[0]);
    assert!(told[0].ends_with(AFTER_DENIAL), "what to do next arrives with the refusal: {}", told[0]);
}

/// Every settled call reaches the log, each with how it ended — and none
/// of the text the calls carried, whichever way they ended.
#[test]
fn every_call_is_logged_without_its_content() {
    const LEAK: &str = "LEAK-marker";
    let h = harness(
        "loop-log",
        vec![
            asks(vec![
                wants("w1", "writeFile", &format!(r#"{{"path":"a.rs","content":"{LEAK}"}}"#)),
                wants("r1", "readFile", r#"{"path":"a.rs"}"#),
                wants("e1", "editFile", &format!(r#"{{"path":"a.rs","edits":[{{"old":"absent {LEAK}","new":"x"}}]}}"#)),
                // A field the schema does not name is refused before it
                // runs; an array in `content` would be repaired into its
                // JSON text now that the check comes before the preflight.
                wants("b1", "writeFile", &format!(r#"{{"path":"b.rs","contents":"{LEAK}"}}"#)),
            ]),
            asks(vec![wants("w2", "writeFile", &format!(r#"{{"path":"c.rs","content":"{LEAK}"}}"#))]),
            text("done"),
        ],
    );
    h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("finishes");

    let logged = h.logged.lock().unwrap().clone();
    let summary: Vec<(&str, CallStatus)> = logged.iter().map(|e| (e.tool.as_str(), e.status)).collect();
    // In the order they settled: the broken one is refused before the
    // rest of its round runs.
    assert_eq!(
        summary,
        [
            ("writeFile", CallStatus::Error),
            ("writeFile", CallStatus::Ok),
            ("readFile", CallStatus::Ok),
            ("editFile", CallStatus::Error),
            ("writeFile", CallStatus::Ok),
        ]
    );
    for entry in &logged {
        let text = serde_json::to_string(entry).unwrap();
        assert!(!text.contains(LEAK), "{text}");
        assert_eq!((entry.provider_id.as_str(), entry.model.as_str()), ("test", "m"));
    }
    assert_eq!(logged[1].args["args"]["path"], "a.rs");
    assert_eq!(logged[0].args, serde_json::Value::Null, "unparsed arguments are not kept");
    assert!(logged[0].error.as_deref().is_some_and(|e| e.starts_with("invalid arguments for writeFile")));
    assert_eq!((logged[1].round, logged[4].round), (1, 2));
    assert_eq!(logged[3].error.as_deref(), Some("edit text not found"));
}

#[test]
fn a_denial_is_logged_as_one_with_the_users_reason() {
    let mut h = harness(
        "loop-log-denied",
        vec![asks(vec![wants("w1", "writeFile", r#"{"path":"a.rs","content":"x"}"#)]), text("ok")],
    );
    h.approval = asking();
    let ChatStreamOutcome::PendingApproval(pending) =
        h.run(|turn| stream(turn, vec![LlmMessage::user("write it")], vec![])).expect("pauses")
    else {
        panic!("expected a pause");
    };
    assert!(h.logged.lock().unwrap().is_empty(), "a paused call has not settled");

    h.run(|turn| {
        resume(turn, pending, vec![ToolCallDecision { id: "w1".into(), approved: false, reason: Some("not now".into()) }])
    })
    .expect("finishes");

    let logged = h.logged.lock().unwrap().clone();
    assert_eq!(logged.len(), 1);
    assert_eq!(logged[0].status, CallStatus::Denied);
    assert_eq!(logged[0].error.as_deref(), Some("Denied by the user: not now"));
    assert!(logged[0].result.is_none());
}

/// Pausing must not be a way to buy more budget: the resumed pass charges
/// the round again, exactly as `round` itself is counted twice.
#[test]
fn a_paused_round_is_charged_on_both_passes() {
    let write = |id: &str| wants(id, "writeFile", r#"{"path":"a.rs","content":"x"}"#);
    let mut h = harness(
        "loop-budget",
        vec![asks(vec![write("w1")]), asks(vec![write("w2")])],
    );
    h.approval = asking();
    let weight = ToolName::WriteFile.loop_weight();

    let ChatStreamOutcome::PendingApproval(first) = h
        .run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![]))
        .expect("pauses")
    else {
        panic!("expected a pause");
    };
    assert_eq!(first.budget_used, weight);

    let approve = |id: &str| ToolCallDecision {
        id: id.to_string(),
        approved: true,
        reason: None,
    };
    let ChatStreamOutcome::PendingApproval(second) = h
        .run(|turn| resume(turn, first, vec![approve("w1")]))
        .expect("pauses again")
    else {
        panic!("expected a second pause");
    };

    assert_eq!(
        second.budget_used,
        weight * 3,
        "the resumed round is charged again, and then the new round"
    );
    assert_eq!(second.round, 3, "and the round counter moves the same way");
}

// ---------------------------------------------------------------- resume

#[test]
fn a_resume_missing_a_decision_is_refused() {
    let h = harness("loop-resume-missing", vec![]);
    let pending = PendingApproval {
        history: vec![LlmMessage {
            role: LlmRole::Assistant,
            content: None,
            tool_call_id: None,
            tool_calls: vec![wants("w1", "writeFile", "{}")],
            native_content: None,
            images: Vec::new(),
        }],
        round: 1,
        budget_used: 2,
        event_seq: 4,
        calls: vec![PendingToolCall {
            id: "w1".to_string(),
            name: "writeFile".to_string(),
            arguments: "{}".to_string(),
            requires_confirmation: true,
            reason: None,
            note: None,
        }],
        todos: vec![],
        reads: ReadFiles::default(),
    };

    let err = h.run(|turn| resume(turn, pending, vec![])).expect_err("refused");
    assert!(matches!(err, TurnError::Decision(_)), "{err}");
}

/// Tool results with no request in front of them are rejected by the
/// provider, far from the point where the mismatch could be explained.
#[test]
fn a_resume_whose_history_lost_the_tool_call_round_is_refused() {
    let h = harness("loop-resume-history", vec![]);
    let pending = PendingApproval {
        history: vec![LlmMessage::user("go")],
        round: 1,
        budget_used: 0,
        event_seq: 0,
        calls: vec![],
        todos: vec![],
        reads: ReadFiles::default(),
    };

    let err = h.run(|turn| resume(turn, pending, vec![])).expect_err("refused");
    assert!(matches!(err, TurnError::BadResume(_)), "{err}");

    // Only results may follow the round: anything else means it is over.
    let round = LlmMessage {
        role: LlmRole::Assistant,
        content: None,
        tool_call_id: None,
        tool_calls: vec![wants("w1", "writeFile", "{}")],
        native_content: None,
        images: Vec::new(),
    };
    let pending = PendingApproval {
        history: vec![round, LlmMessage::user("go")],
        round: 1,
        budget_used: 0,
        event_seq: 0,
        calls: vec![],
        todos: vec![],
        reads: ReadFiles::default(),
    };
    let err = h.run(|turn| resume(turn, pending, vec![])).expect_err("refused");
    assert!(matches!(err, TurnError::BadResume(_)), "{err}");
}

/// TJ-2: a resume whose next request fails keeps the work too. The decided
/// calls ran and are answered in the history the error carries — the window
/// drops the card on it, and deciding the card again would run them twice.
#[test]
fn a_failed_resume_hands_back_the_decided_calls_work() {
    let mut h = harness(
        "loop-resume-fail",
        vec![
            asks(vec![wants("w1", "writeFile", r#"{"path":"a.rs","content":"x"}"#)]),
            Step::Fail(LlmError::Provider("peer closed connection".to_string())),
        ],
    );
    h.approval = asking();

    let paused = h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![]));
    let ChatStreamOutcome::PendingApproval(pending) = paused.expect("pauses") else {
        panic!("expected a pause");
    };

    let err = h
        .run(|turn| resume(turn, pending, vec![ToolCallDecision { id: "w1".to_string(), approved: true, reason: None }]))
        .expect_err("the next round fails");

    let TurnError::Failed { history, .. } = err else {
        panic!("expected Failed: {err}")
    };
    assert!(h.root.join("a.rs").exists(), "the decided call ran");
    // Every call of the round is answered in the history: nothing is left
    // dangling, and nothing is left for the card to re-run.
    let asked = history.iter().rposition(|m| m.role == LlmRole::Assistant && !m.tool_calls.is_empty()).expect("the round");
    let answered: Vec<&str> = history[asked + 1..].iter().filter_map(|m| m.tool_call_id.as_deref()).collect();
    for call in &history[asked].tool_calls {
        assert!(answered.contains(&call.id.as_str()), "{} unanswered", call.id);
    }
}

/// The turn that runs without asking says so in its transcript: first, and
/// never when it asks.
#[test]
fn the_turn_says_the_mode_it_ran_under() {
    let script = || vec![text("ok")];

    let h = harness("loop-mode-auto", script());
    h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("finishes");
    assert_eq!(payloads(&h.events())[0], "approvalMode:Auto");

    let mut h = harness("loop-mode-full", script());
    h.approval.full_access = true;
    h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("finishes");
    assert_eq!(payloads(&h.events())[0], "approvalMode:Full");

    let mut h = harness("loop-mode-ask", script());
    h.approval = asking();
    h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("finishes");
    assert!(payloads(&h.events()).iter().all(|said| !said.starts_with("approvalMode")), "asking says nothing");
}

/// A mode already said is not said again in the next round of the same turn.
#[test]
fn a_said_mode_is_not_said_again_next_round() {
    let h = harness(
        "loop-mode-once",
        vec![asks(vec![wants("l1", "listFiles", "{}")]), text("ok")],
    );

    h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("finishes");

    let said: Vec<String> = payloads(&h.events()).into_iter().filter(|p| p.starts_with("approvalMode")).collect();
    assert_eq!(said, ["approvalMode:Auto"]);
}

/// A resumed pass says the mode it runs under: the chip may have moved while
/// the card was up, and the rest of the turn is what it says now.
#[test]
fn a_resumed_pass_says_the_mode_it_runs_under() {
    let mut h = harness(
        "loop-mode-resume",
        vec![
            asks(vec![wants("x1", "runCommand", r#"{"command":"rm -rf build"}"#)]),
            text("ok"),
        ],
    );
    h.approval = asking();

    let paused = h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![]));
    let ChatStreamOutcome::PendingApproval(pending) = paused.expect("pauses") else {
        panic!("expected a pause");
    };
    assert!(payloads(&h.events()).iter().all(|said| !said.starts_with("approvalMode")), "asking says nothing");

    // Answered under Full access: what is left of the turn runs under it, and says so.
    h.approval.skip_all = true;
    h.approval.full_access = true;
    let decisions = vec![ToolCallDecision { id: "x1".to_string(), approved: false, reason: None }];
    h.run(|turn| resume(turn, pending, decisions)).expect("finishes");

    let said: Vec<String> = payloads(&h.events()).into_iter().filter(|p| p.starts_with("approvalMode")).collect();
    assert_eq!(said, ["approvalMode:Full"]);
}

/// A pick made while the turn runs reaches its next decision: the gate reads
/// the composer's policy again instead of the one the turn started with.
#[test]
fn a_pick_while_the_turn_runs_reaches_its_next_decision() {
    let live = Arc::new(Mutex::new(asking()));
    let mut h = harness(
        "loop-live-auto",
        vec![
            Step::ReplyWhileTheModeMoves(
                ChatStreamResult {
                    tool_calls: vec![wants("w1", "writeFile", r#"{"path":"a.rs","content":"x"}"#)],
                    ..Default::default()
                },
                Arc::clone(&live),
                ApprovalPolicy { skip_all: true, ..ApprovalPolicy::default() },
            ),
            text("written"),
        ],
    );
    h.approval = asking();
    h.live_approval = Some(Arc::clone(&live));

    let outcome = h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![]));

    assert!(matches!(outcome, Ok(ChatStreamOutcome::Done(_))), "Auto picked mid-round lets the write run: {outcome:?}");
    assert_eq!(std::fs::read_to_string(h.root.join("a.rs")).unwrap(), "x");
    let said: Vec<String> = payloads(&h.events()).into_iter().filter(|p| p.starts_with("approvalMode")).collect();
    assert_eq!(said, ["approvalMode:Auto"], "the transcript says Auto from the round after the pick");
}

/// Full access picked mid-turn runs what cannot be undone, in that turn.
#[test]
fn a_pick_to_full_mid_turn_runs_what_cannot_be_undone() {
    let auto = ApprovalPolicy { skip_all: true, ..ApprovalPolicy::default() };
    let live = Arc::new(Mutex::new(auto.clone()));
    let full = ApprovalPolicy { skip_all: true, full_access: true, ..ApprovalPolicy::default() };
    // `del` on Windows — the shell the tests run under there is cmd.
    let remove = if cfg!(windows) { r#"{"command":"del /q victim"}"# } else { r#"{"command":"rm -rf victim"}"# };
    let mut h = harness(
        "loop-live-full",
        vec![
            Step::ReplyWhileTheModeMoves(
                ChatStreamResult {
                    tool_calls: vec![wants("x1", "runCommand", remove)],
                    ..Default::default()
                },
                Arc::clone(&live),
                full,
            ),
            text("removed"),
        ],
    );
    h.approval = auto;
    h.live_approval = Some(Arc::clone(&live));
    std::fs::write(h.root.join("victim"), "keep\n").unwrap();

    let outcome = h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![]));

    assert!(matches!(outcome, Ok(ChatStreamOutcome::Done(_))), "Full access lets it run instead of pausing: {outcome:?}");
    assert!(!h.root.join("victim").exists(), "the command ran");
}

/// A pick back to Ask mid-turn asks at the next gate: the turn stops on a
/// card for a write it would have run under Auto.
#[test]
fn a_pick_to_ask_mid_turn_asks_at_the_next_gate() {
    let auto = ApprovalPolicy { skip_all: true, ..ApprovalPolicy::default() };
    let live = Arc::new(Mutex::new(auto.clone()));
    let mut h = harness(
        "loop-live-ask",
        vec![Step::ReplyWhileTheModeMoves(
            ChatStreamResult {
                tool_calls: vec![wants("w1", "writeFile", r#"{"path":"a.rs","content":"x"}"#)],
                ..Default::default()
            },
            Arc::clone(&live),
            asking(),
        )],
    );
    h.approval = auto;
    h.live_approval = Some(Arc::clone(&live));

    let outcome = h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![]));

    let ChatStreamOutcome::PendingApproval(pending) = outcome.expect("pauses") else {
        panic!("expected a pause");
    };
    assert!(pending.calls.iter().any(|c| c.requires_confirmation), "{pending:?}");
    assert!(!h.root.join("a.rs").exists());
}

/// The transcript says the mode again when a pick moved it mid-turn: Auto
/// at the first round, Full at the next.
#[test]
fn the_transcript_says_a_mode_picked_mid_turn() {
    let auto = ApprovalPolicy { skip_all: true, ..ApprovalPolicy::default() };
    let live = Arc::new(Mutex::new(auto.clone()));
    let mut h = harness(
        "loop-live-said",
        vec![
            Step::ReplyWhileTheModeMoves(
                ChatStreamResult {
                    tool_calls: vec![wants("l1", "listFiles", "{}")],
                    ..Default::default()
                },
                Arc::clone(&live),
                ApprovalPolicy { skip_all: true, full_access: true, ..ApprovalPolicy::default() },
            ),
            text("ok"),
        ],
    );
    h.approval = auto;
    h.live_approval = Some(Arc::clone(&live));

    h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![])).expect("finishes");

    let said: Vec<String> = payloads(&h.events()).into_iter().filter(|p| p.starts_with("approvalMode")).collect();
    assert_eq!(said, ["approvalMode:Auto", "approvalMode:Full"]);
}

/// One turn, one stream of numbers: a listener that reconnects after the
/// pause cannot order anything if resuming starts again from zero.
#[test]
fn the_event_stream_continues_across_a_pause() {
    let mut h = harness(
        "loop-seq",
        vec![
            asks(vec![wants("w1", "writeFile", r#"{"path":"a.rs","content":"x"}"#)]),
            text("ok"),
        ],
    );
    h.approval = asking();

    let paused = h.run(|turn| stream(turn, vec![LlmMessage::user("go")], vec![]));
    let ChatStreamOutcome::PendingApproval(pending) = paused.expect("pauses") else {
        panic!("expected a pause");
    };
    let before = h.events().last().expect("events").seq;
    assert_eq!(pending.event_seq, before);

    let decisions = vec![ToolCallDecision {
        id: "w1".to_string(),
        approved: true,
        reason: None,
    }];
    h.run(|turn| resume(turn, pending, decisions)).expect("finishes");

    let seqs: Vec<u64> = h.events().iter().map(|e| e.seq).collect();
    assert_eq!(seqs, (1..=seqs.len() as u64).collect::<Vec<_>>());
}

/// A pull request is opened only once the user agrees on its card: the round
/// pauses with the call needing an answer, and the server is not asked.
#[test]
fn a_pull_request_waits_for_the_user() {
    use crate::domain::workspace::code_host::{AgentPullRequests, CodeHostError, PrStrip, PullRequest};
    #[derive(Default)]
    struct Counting(Mutex<usize>);
    impl AgentPullRequests for Counting {
        fn status(&self, _: &std::path::Path, _: Option<&str>) -> Result<PrStrip, CodeHostError> {
            Err(CodeHostError::NoRemote)
        }
        fn create(&self, _: &std::path::Path, _: &str, _: &str, _: Option<&str>, _: bool) -> Result<PullRequest, CodeHostError> {
            *self.0.lock().unwrap() += 1;
            Err(CodeHostError::NoRemote)
        }
    }
    let mut h = harness(
        "loop-pr-create",
        vec![
            asks(vec![wants("s1", "toolSearch", r#"{"query":"pull request"}"#)]),
            asks(vec![wants("p1", "pullRequestCreate", r#"{"title":"Fix it"}"#)]),
        ],
    );
    h.approval = asking();
    h.features = crate::domain::ui::features::Features::all();
    // A narrow window keeps `toolSearch` offered: the pull request tool waits
    // behind the search.
    h.session.context_limit = Some(1_000);
    let prs = Arc::new(Counting::default());
    h.pull_requests = Some(prs.clone());

    let outcome = h.run(|turn| stream(turn, vec![LlmMessage::user("open a PR")], vec![]));
    let ChatStreamOutcome::PendingApproval(pending) = outcome.expect("pauses") else {
        panic!("expected a pause");
    };
    assert_eq!(pending.calls.iter().map(|c| (c.name.as_str(), c.requires_confirmation)).collect::<Vec<_>>(), [("pullRequestCreate", true)]);
    assert_eq!(*prs.0.lock().unwrap(), 0, "nothing sent before the answer");
}

#[test]
fn integrated_edit_uses_existing_approval_and_preserves_the_model_call() {
    check_edit_approval("fileEdit");
    check_edit_approval("fileChange");
}

fn check_edit_approval(name: &str) {
    use crate::domain::chat::conversation_mode::{BENCH_TOOLS, ToolProfile};
    let mut h = harness("focused-edit", vec![
        asks(vec![wants("e", name, r#"{"path":"a","edits":[{"old":"old","new":"new"}]}"#)]),
        text("done"),
    ]);
    std::fs::write(h.root.join("a"), "old").unwrap();
    h.approval = asking();
    BENCH_TOOLS.set(ToolProfile::Integrated);
    let outcome = h.run(|turn| stream(turn, vec![LlmMessage::user("edit")], vec![])).unwrap();
    let ChatStreamOutcome::PendingApproval(pending) = outcome else { panic!("expected approval") };
    assert_eq!(pending.calls[0].name, "editFile");
    assert_eq!(std::fs::read_to_string(h.root.join("a")).unwrap(), "old");
    let approve = vec![ToolCallDecision { id: "e".into(), approved: true, reason: None }];
    let outcome = h.run(|turn| resume(turn, pending, approve)).unwrap();
    let ChatStreamOutcome::Done(done) = outcome else { panic!("expected completion") };
    let written = done.history.iter().flat_map(|m| &m.tool_calls).find(|c| c.id == "e").unwrap();
    assert_eq!(written.name, name);
    assert_eq!(crate::domain::chat::call_tool::resolved(written).name, "editFile");
    assert_eq!(std::fs::read_to_string(h.root.join("a")).unwrap(), "new");
    BENCH_TOOLS.set(ToolProfile::Default);
}

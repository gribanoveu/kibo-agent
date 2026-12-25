use super::*;

/// The conversation as a new turn receives it: a turn that read `path` whole,
/// and the text of that read as the model was shown it.
fn after_a_whole_read(path: &str, shown: &str) -> Vec<LlmMessage> {
    vec![
        LlmMessage::user("make the page better"),
        LlmMessage {
            role: LlmRole::Assistant,
            content: None,
            tool_call_id: None,
            tool_calls: vec![wants("r1", "readFile", &format!(r#"{{"path":"{path}"}}"#))],
            native_content: None,
            images: Vec::new(),
        },
        LlmMessage::tool_result("r1", shown),
    ]
}

/// The read is in the history the model sends back, so the turn after it
/// counts it: replacing the file is not refused as one never read.
#[test]
fn a_file_read_in_the_turn_before_can_be_replaced() {
    let h = harness(
        "carried-write",
        vec![
            asks(vec![wants("w1", "writeFile", r#"{"path":"a.txt","content":"new\n"}"#)]),
            text("done"),
        ],
    );
    std::fs::write(h.root.join("a.txt"), "one\ntwo\n").unwrap();

    h.run(|turn| stream(turn, after_a_whole_read("a.txt", "All 2 lines:\none\ntwo\n"), vec![]))
        .expect("finishes");

    let told = tool_contents(h.provider.requests().last().unwrap());
    assert_eq!(told.len(), 2, "the read it was handed and the write: {told:?}");
    assert!(!told[1].starts_with("Error:"), "{}", told[1]);
    assert_eq!(std::fs::read_to_string(h.root.join("a.txt")).unwrap(), "new\n");
}

#[test]
fn a_file_read_in_the_turn_before_can_be_deleted() {
    let h = harness(
        "carried-delete",
        vec![asks(vec![wants("d1", "delete", r#"{"path":"a.txt"}"#)]), text("done")],
    );
    std::fs::write(h.root.join("a.txt"), "one\ntwo\n").unwrap();

    h.run(|turn| stream(turn, after_a_whole_read("a.txt", "All 2 lines:\none\ntwo\n"), vec![]))
        .expect("finishes");

    let told = tool_contents(h.provider.requests().last().unwrap());
    assert!(!told[1].starts_with("Error:"), "{}", told[1]);
    assert!(!h.root.join("a.txt").exists());
}

/// A read the context no longer holds — cleared to a stub, folded into a
/// summary, dropped by a rewind — vouches for nothing: the file has to be
/// read again.
#[test]
fn a_read_no_longer_in_the_history_is_refused() {
    let h = harness(
        "carried-cleared",
        vec![
            asks(vec![wants("w1", "writeFile", r#"{"path":"a.txt","content":"new\n"}"#)]),
            text("done"),
        ],
    );
    std::fs::write(h.root.join("a.txt"), "one\ntwo\n").unwrap();
    let stub = "[Result cleared to save context: readFile {\"path\":\"a.txt\"} returned about 900 tokens here, \
                several rounds ago. Call it again if you need it — and read a file again before editing it.]";

    h.run(|turn| stream(turn, after_a_whole_read("a.txt", stub), vec![])).expect("finishes");

    let told = tool_contents(h.provider.requests().last().unwrap());
    assert!(told[1].starts_with("Error: read a.txt before writing to it"), "{}", told[1]);
    assert_eq!(std::fs::read_to_string(h.root.join("a.txt")).unwrap(), "one\ntwo\n", "left untouched");
}

/// The hash still holds across turns: someone's change between the read and
/// the write is caught, and named for what it is instead of as unread.
#[test]
fn a_change_since_the_read_in_the_turn_before_is_still_refused() {
    let h = harness(
        "carried-stale",
        vec![
            asks(vec![wants("w1", "writeFile", r#"{"path":"a.txt","content":"new\n"}"#)]),
            text("done"),
        ],
    );
    std::fs::write(h.root.join("a.txt"), "edited by a human\n").unwrap();

    h.run(|turn| stream(turn, after_a_whole_read("a.txt", "All 2 lines:\none\ntwo\n"), vec![]))
        .expect("finishes");

    let told = tool_contents(h.provider.requests().last().unwrap());
    assert!(told[1].starts_with("Error: a.txt changed on disk since you read it"), "{}", told[1]);
    assert_eq!(
        std::fs::read_to_string(h.root.join("a.txt")).unwrap(),
        "edited by a human\n",
        "left untouched"
    );
}

/// The agent's own write in the turn before is not a stranger's change: the
/// text it read is from before that write, so it is not carried — and the
/// edit it makes now goes in without being called stale.
#[test]
fn a_file_the_agent_edited_in_the_turn_before_is_not_called_stale() {
    let h = harness(
        "carried-edited",
        vec![
            asks(vec![wants("e1", "editFile", r#"{"path":"a.txt","edits":[{"old":"one","new":"ONE"}]}"#)]),
            text("done"),
        ],
    );
    std::fs::write(h.root.join("a.txt"), "one\nTWO\n").unwrap();
    let mut history = after_a_whole_read("a.txt", "All 2 lines:\none\ntwo\n");
    history.push(LlmMessage {
        role: LlmRole::Assistant,
        content: None,
        tool_call_id: None,
        tool_calls: vec![wants("e0", "editFile", r#"{"path":"a.txt","edits":[{"old":"two","new":"TWO"}]}"#)],
        native_content: None,
        images: Vec::new(),
    });
    history.push(LlmMessage::tool_result("e0", "Edited a.txt (+1 -1 lines)"));

    h.run(|turn| stream(turn, history, vec![])).expect("finishes");

    let told = tool_contents(h.provider.requests().last().unwrap());
    assert!(!told[1].contains("changed on disk"), "{}", told[1]);
    assert_eq!(std::fs::read_to_string(h.root.join("a.txt")).unwrap(), "ONE\nTWO\n");
}

/// A read that was only of part of the file unlocks nothing wholesale, in
/// the turn after as in the one that made it.
#[test]
fn a_partial_read_in_the_turn_before_is_not_enough() {
    let h = harness(
        "carried-partial",
        vec![
            asks(vec![wants("w1", "writeFile", r#"{"path":"a.txt","content":"new\n"}"#)]),
            text("done"),
        ],
    );
    std::fs::write(h.root.join("a.txt"), "one\ntwo\n").unwrap();

    h.run(|turn| stream(turn, after_a_whole_read("a.txt", "Lines 1-1 of 2:\none\n"), vec![]))
        .expect("finishes");

    let told = tool_contents(h.provider.requests().last().unwrap());
    assert!(told[1].starts_with("Error: read a.txt before writing to it"), "{}", told[1]);
    assert_eq!(std::fs::read_to_string(h.root.join("a.txt")).unwrap(), "one\ntwo\n", "left untouched");
}

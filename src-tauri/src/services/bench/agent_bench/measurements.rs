//! Main-thread model traffic only. No raw file contents in measurements.
use super::{ChatEventPayload, ChatTurnEvent, LlmMessage, LlmSession};
use crate::domain::chat::compaction::estimate_text_tokens;
use crate::domain::llm::llm::ChatRequest;
use crate::domain::chat::tools::ToolResult;
use serde_json::{json, Value};
use std::cell::RefCell;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::time::{Duration, Instant};

thread_local! {
    static ACTIVE: RefCell<Option<Data>> = const { RefCell::new(None) };
}

#[derive(Default)]
pub(super) struct Data {
    offset: u32,
    last: Option<ChatRequest>,
    // Logical rounds, excluding transport retries and superseded requests.
    rounds: BTreeMap<u32, HashMap<String, (usize, usize)>>,
}

pub(super) fn start() {
    ACTIVE.set(Some(Data::default()));
}

pub(super) fn next_turn(offset: u32) {
    ACTIVE.with_borrow_mut(|slot| slot.as_mut().unwrap().offset = offset);
}

pub(super) fn finish() -> Data {
    ACTIVE.take().unwrap()
}

pub(crate) fn record(round: u32, request: &ChatRequest) {
    ACTIVE.with_borrow_mut(|slot| {
        if let Some(data) = slot {
            let sizes = request
                .messages
                .iter()
                .filter_map(|m| {
                    let text = m.content.as_deref()?;
                    Some((
                        m.tool_call_id.clone()?,
                        (text.len(), estimate_text_tokens(text)),
                    ))
                })
                .collect();
            data.rounds.insert(data.offset + round, sizes);
            data.last = Some(request.clone());
        }
    });
}

const QUESTION: &str = "The task is over. Give short usability feedback in Russian (up to 120 words). Based only on actions visible in this conversation, name a useful tool and its benefit. Identify one concrete source of friction or unnecessary output, if any, citing a call or file. If you used shell commands for reading or repeated a read, describe the practical need, if visible. Suggest one specific interface change or say none. Separate observations from guesses. Do not continue the task, quote file contents or provide private reasoning.";

impl Data {
    pub(super) fn survey(&self, session: &LlmSession, answer: &str) -> Value {
        let Some(mut req) = self.last.clone() else {
            return Value::Null;
        };
        req.messages.push(LlmMessage::assistant(answer));
        req.messages.push(LlmMessage::user(QUESTION));
        req.tools.clear();
        let start = Instant::now();
        match session
            .provider
            .chat_stream(req, &|_| {}, &|| start.elapsed() > Duration::from_secs(90))
        {
            Ok(reply) => {
                json!({"question":QUESTION,"text":reply.text,"usage":reply.usage,"seconds":start.elapsed().as_secs_f64()})
            }
            Err(_) => json!({"error":"survey request failed"}),
        }
    }

    pub(super) fn results(&self, events: &[ChatTurnEvent]) -> Value {
        let mut calls = HashMap::new();
        let mut reads = Reads::default();
        let mut rows = vec![];
        for e in events {
            match &e.event {
                ChatEventPayload::ToolCall(c) => {
                    calls.insert((e.round, &c.id), c);
                }
                ChatEventPayload::ToolResult(r) => {
                    let Some(c) = calls.get(&(e.round, &r.id)) else {
                        continue;
                    };
                    let mut spans = Vec::new();
                    let raw_bytes = r.result.as_ref().map(|result| {
                        crate::services::agents::ai_tools::model_text::for_model(result).len()
                    });
                    match &r.result {
                        Some(ToolResult::File {
                            content,
                            start_line,
                            ..
                        }) => {
                            if let Some(path) = serde_json::from_str::<Value>(&c.arguments)
                                .ok()
                                .and_then(|v| v["path"].as_str().map(str::to_owned))
                            {
                                spans.push(reads.add(&path, *start_line, content));
                            }
                        }
                        Some(ToolResult::Files { files }) => {
                            for file in files
                                .iter()
                                .filter(|f| f.error.is_none() && f.entries.is_empty())
                            {
                                spans.push(reads.add(&file.path, 1, &file.content));
                            }
                        }
                        _ => {}
                    }
                    let mut sizes = self
                        .rounds
                        .range((e.round + 1)..)
                        .filter_map(|(_, m)| m.get(&r.id).copied());
                    let first = sizes.next();
                    let (mut bytes, mut tokens) = first.unwrap_or_default();
                    for (b, t) in sizes {
                        bytes += b;
                        tokens += t;
                    }
                    rows.push(json!({"round":e.round,"tool":c.name,"reads":spans,
                        "rawBytes":raw_bytes,"firstBytes":first.map(|p|p.0),"firstEst":first.map(|p|p.1),
                        "sentBytes":bytes,"sentEst":tokens}));
                }
                _ => {}
            }
        }
        Value::Array(rows)
    }
}

// Same path, line number and text. A changed line is fresh.
#[derive(Default)]
struct Reads(HashSet<(String, u32, String)>);

impl Reads {
    fn add(&mut self, path: &str, start: u32, content: &str) -> Value {
        let path = path.trim_start_matches("./");
        let mut count = 0;
        let mut repeated = 0;
        for (i, line) in content.lines().enumerate() {
            count += 1;
            if !self.0.insert((path.into(), start + i as u32, line.into())) {
                repeated += 1;
            }
        }
        json!({"path":path,"start":start,"lines":count,"repeated":repeated})
    }
}

#[test]
fn overlapping_ranges_only_count_unchanged_lines() {
    let mut reads = Reads::default();
    assert_eq!(reads.add("a", 1, "a\nb\nc\n")["repeated"], 0);
    assert_eq!(reads.add("./a", 2, "b\nx\nd")["repeated"], 1);
    assert_eq!(reads.add("b", 2, "b\nx\nd")["repeated"], 0);
}

#[test]
fn sizes_follow_the_results_actually_retained_in_each_request() {
    use crate::domain::chat::turn::{ToolCallEvent, ToolResultEvent};
    let event = |seq, event| ChatTurnEvent {
        seq,
        round: 1,
        target_id: None,
        event,
    };
    let events = [
        event(
            1,
            ChatEventPayload::ToolCall(ToolCallEvent {
                id: "c".into(),
                name: "grep".into(),
                arguments: "{}".into(),
            }),
        ),
        event(
            2,
            ChatEventPayload::ToolResult(ToolResultEvent {
                id: "c".into(),
                result: None,
                error: Some("example".into()),
                changes: vec![],
            }),
        ),
    ];
    start();
    for (round, text) in [(2, "obsolete"), (2, "тест"), (3, "stub")] {
        record(
            round,
            &ChatRequest {
                model: "test".into(),
                tools: vec![],
                messages: vec![LlmMessage::tool_result("c", text)],
            },
        );
    }
    let rows = finish().results(&events);
    assert_eq!(rows[0]["firstBytes"], 8);
    assert_eq!(rows[0]["sentBytes"], 12);
    assert_eq!(
        rows[0]["sentEst"],
        estimate_text_tokens("тест") + estimate_text_tokens("stub")
    );
}

/// Replay recorded searches on a frozen fixture, without invoking the model
/// or executing any commands from the trace. Print sizes, never source text.
#[test]
#[ignore = "requires a benchmark trace and a matching workspace"]
fn replay_grep() {
    use crate::domain::chat::tools::{GrepArgs, ToolScope};
    use crate::services::agents::ai_tools::{model_text, tools::grep::grep};
    let root = std::path::PathBuf::from(std::env::var_os("AGENT_BENCH_REPO").unwrap());
    let scope = ToolScope::new(&root).unwrap();
    let input = std::fs::read_to_string(std::env::var_os("AGENT_BENCH_TRACE").unwrap()).unwrap();
    let mut count = 0;
    for line in input.lines() {
        let run: Value = serde_json::from_str(line).unwrap();
        for call in run["trace"].as_array().unwrap() {
            if call["tool"] != "grep" || call["status"] != "ok" {
                continue;
            }
            let args: GrepArgs = serde_json::from_value(call["args"]["args"].clone()).unwrap();
            let result = grep(&scope, &args).unwrap();
            let text = model_text::for_model(&result);
            let ToolResult::GrepResults {
                matches,
                total,
                total_files,
                truncated,
                ..
            } = result
            else {
                panic!()
            };
            count += 1;
            println!(
                "grep {}",
                json!({
                    "round": call["round"], "bytes": text.len(), "shown": matches.len(),
                    "total": total, "files": total_files, "truncated": truncated,
                    "reduced": text.contains("[context reduced"),
                })
            );
        }
    }
    assert!(count > 0, "no successful grep calls to replay");
}

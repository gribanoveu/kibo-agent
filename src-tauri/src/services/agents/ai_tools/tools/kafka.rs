//! `kafka` — the Kafka connections the user opened to the agent, read
//! (`docs/83-kafka.md`, K-9). One tool with an `op`, as `mongo`: where a topic
//! is, and a window of its records.
//!
//! Nothing is written, and no consumer group is created: a read is `assign`,
//! never `subscribe`, so looking at a topic leaves the cluster as it was.
//!
//! The model names a connection by the name the user gave it, never by its
//! brokers, and sees only the ones ticked "Open to the agent". A record comes
//! as the page shows it — JSON, a raw protobuf dump, text, hex — and a JSON
//! value is redacted field by field, as `mongo`'s documents are. A protobuf
//! dump has numbers where names would be, so there is nothing to redact: that
//! is written down in `docs/08-data-policy.md`.

use chrono::DateTime;
use serde_json::{json, Value};

use crate::domain::pages::kube_view::{redact_text, REDACTED};
use crate::domain::pages::kafka::{
    self, ConnectionView, KafkaError, KafkaServers, Message, MessagePage, ReadSpec, ScanPage, ScanSpec, TopicDetail, ValueView, WaitOutcome, WaitSeen, WaitSpec, WaitStarted,
};
use crate::domain::llm::llm::LlmToolDefinition;
use crate::domain::chat::tools::{KafkaArgs, KafkaOp, ToolDeps, ToolError, ToolResult};

/// Most topics one answer lists; the rest are counted.
const LISTED: usize = 200;
/// A read's count when `count` is not given, and the most it may be: a window
/// of a topic, not the topic.
const READ_DEFAULT: u32 = 20;
const MOST: u32 = 50;
/// The longest a value is shown to the model; past it, cut and said.
const VALUE_CHARS: usize = 4000;
/// How often `op: waited` looks at its wait, and at the turn's stop and notes.
const WAITED_POLL: std::time::Duration = std::time::Duration::from_millis(100);

pub fn kafka(args: &KafkaArgs, deps: &ToolDeps) -> Result<ToolResult, ToolError> {
    let servers = deps.kafka.as_deref().ok_or(KafkaError::NoneOpen)?;
    let open: Vec<ConnectionView> = servers.connections()?.into_iter().filter(|c| c.agent).collect();
    if open.is_empty() {
        return Err(KafkaError::NoneOpen.into());
    }
    let (text, summary) = match args.op {
        KafkaOp::Topic => topics(servers, &open, args)?,
        KafkaOp::Read => read(servers, &open, args)?,
        KafkaOp::Wait => wait(&open, args, deps)?,
        KafkaOp::Waited => waited(args, deps)?,
    };
    Ok(ToolResult::Kafka { text, summary })
}

/// A field an op cannot do without: said as the tool's own refusal, before
/// the broker hears of the call.
pub(super) fn missing(who: &str, tool: &str, field: &str) -> ToolError {
    ToolError::InvalidArguments { tool: tool.into(), reason: format!("{who} needs `{field}`") }
}

fn missing_op(op: KafkaOp, field: &str) -> ToolError {
    missing(&format!("op \"{}\"", op_name(op)), "kafka", field)
}

fn op_name(op: KafkaOp) -> &'static str {
    match op {
        KafkaOp::Topic => "topic",
        KafkaOp::Read => "read",
        KafkaOp::Wait => "wait",
        KafkaOp::Waited => "waited",
    }
}

pub(super) fn names(open: &[ConnectionView]) -> String {
    open.iter().map(|c| format!("\"{}\"", c.name)).collect::<Vec<_>>().join(", ")
}

/// The connection by its name, any case; with none named, the only one open.
/// `who` names the asker in the refusal — `op "read"`, or `kafkaProduce`.
pub(super) fn pick_connection<'a>(open: &'a [ConnectionView], name: Option<&str>, tool: &str, who: &str) -> Result<&'a ConnectionView, ToolError> {
    let Some(name) = name.map(str::trim).filter(|n| !n.is_empty()) else {
        return match open {
            [only] => Ok(only),
            _ => Err(ToolError::InvalidArguments {
                tool: tool.into(),
                reason: format!("{who} needs `connection`, one of {}", names(open)),
            }),
        };
    };
    let named: Vec<&ConnectionView> = open.iter().filter(|c| c.name.to_lowercase() == name.to_lowercase()).collect();
    match named[..] {
        [one] => Ok(one),
        [] => Err(KafkaError::NotOpen { name: name.into(), open: names(open) }.into()),
        _ => Err(KafkaError::SameName { name: name.into(), count: named.len() }.into()),
    }
}

fn connection<'a>(open: &'a [ConnectionView], name: Option<&str>, op: KafkaOp) -> Result<&'a ConnectionView, ToolError> {
    pick_connection(open, name, "kafka", &format!("op \"{}\"", op_name(op)))
}

/// Without `name` every topic; with it, those whose name has it in them, any
/// case. One match is the topic asked about, and its card says more than a
/// list of one would.
fn topics(servers: &dyn KafkaServers, open: &[ConnectionView], args: &KafkaArgs) -> Result<(String, String), ToolError> {
    let connection = connection(open, args.connection.as_deref(), args.op)?;
    let needle = args.name.as_deref().map(str::trim).filter(|n| !n.is_empty());
    let mut listed = Vec::new();
    let mut total;
    let mut page = 0usize;
    loop {
        let answer = servers.topics(&connection.id, needle, page)?;
        total = answer.total;
        if answer.topics.is_empty() {
            break;
        }
        listed.extend(answer.topics);
        page += 1;
        // Both ends: a cluster smaller than the ceiling is read in one page,
        // and one larger is not read past what an answer carries.
        if listed.len() >= total.min(LISTED) {
            break;
        }
    }
    listed.truncate(LISTED);
    // The topic named whole is the one asked about, even when longer names
    // have it in them: `orders` beside `orders-dlq` would otherwise never
    // answer with its card.
    let exact = needle.and_then(|needle| listed.iter().find(|topic| topic.name == needle));
    let only = listed.first().filter(|_| total == 1);
    if let Some(topic) = exact.or(only) {
        return Ok(card(&servers.topic(&connection.id, &topic.name)?, connection));
    }

    let asked = match needle {
        Some(needle) => format!("Topics of {} whose name has \"{needle}\"", connection.name),
        None => format!("Topics of {}", connection.name),
    };
    if listed.is_empty() {
        return Ok((format!("{asked}: none found — another connection may have it, or the name is spelled differently."), "0 topics".into()));
    }
    let mut text = format!("{asked} ({}):", if total > listed.len() { format!("{} of {total}", listed.len()) } else { total.to_string() });
    for topic in &listed {
        text.push_str(&format!("\n- {}", topic.describe()));
    }
    if total > listed.len() {
        text.push_str(&format!("\n…and {} more — name part of it to narrow the list.", total - listed.len()));
    }
    text.push_str("\n\nName one for its partitions, replicas, in-sync copies, watermarks and configs; op `read` reads its messages.");
    Ok((text, format!("{} topics", listed.len())))
}

fn card(detail: &TopicDetail, connection: &ConnectionView) -> (String, String) {
    let topic = &detail.topic;
    let mut lines: Vec<String> = vec![format!("{} on {}:", topic.describe(), connection.name)];
    for partition in &topic.partitions {
        let behind = if partition.in_sync.len() < partition.replicas.len() { ", behind" } else { "" };
        lines.push(format!(
            "- partition {}: leader {}, replicas {}, in sync {}{behind} — offsets {}..{}, {} records",
            partition.partition,
            partition.leader.map_or_else(|| "not known".to_string(), |leader| leader.to_string()),
            numbers(&partition.replicas),
            numbers(&partition.in_sync),
            partition.earliest,
            partition.latest,
            partition.stored()
        ));
    }
    lines.push(if detail.configs.is_empty() {
        "No config of a reader's kind is set on it: the broker's defaults apply.".to_string()
    } else {
        format!("Configs: {}.", detail.configs.iter().map(|config| format!("{}={}", config.name, config.value)).collect::<Vec<_>>().join(", "))
    });
    (lines.join("\n"), format!("{} partitions, {} records", topic.partitions.len(), topic.stored()))
}

fn numbers(list: &[i32]) -> String {
    if list.is_empty() {
        return "none".to_string();
    }
    list.iter().map(|n| n.to_string()).collect::<Vec<_>>().join(", ")
}

fn read(servers: &dyn KafkaServers, open: &[ConnectionView], args: &KafkaArgs) -> Result<(String, String), ToolError> {
    let connection = connection(open, args.connection.as_deref(), args.op)?;
    let topic = args.topic.as_deref().map(str::trim).filter(|t| !t.is_empty()).ok_or_else(|| missing_op(args.op, "topic"))?;
    let count = args.count.unwrap_or(READ_DEFAULT).clamp(1, MOST) as usize;
    let partitions = args.partitions.clone().unwrap_or_default();
    match args.key.as_deref().map(str::trim).filter(|key| !key.is_empty()) {
        Some(key) => scanned(servers, connection, topic, args, &partitions, key, count),
        None => window(servers, connection, topic, args, &partitions, count),
    }
}

/// The partitions a read took, and what was left out of the list asked for:
/// a topic of a hundred and twenty partitions is not one answer, and a model
/// that asked for all of them has to be told which twenty it got.
fn partitions_read(read: &[i32], asked: &[i32], in_topic: Option<usize>) -> String {
    if asked.len() > kafka::MAX_READ_PARTITIONS {
        return format!("{}, the first {} of {} asked for", numbers(read), kafka::MAX_READ_PARTITIONS, asked.len());
    }
    match in_topic {
        Some(all) if all > read.len() => format!("{}, the first {} of {} in the topic", numbers(read), read.len(), all),
        _ => numbers(read),
    }
}

/// The partitions a read took, asked of the broker only where the answer cannot
/// tell a topic of twenty partitions from a topic of thirty: nothing named and
/// the ceiling's worth read. A topic card that cannot be read costs the note,
/// not the answer.
fn partitions_taken(servers: &dyn KafkaServers, connection: &ConnectionView, topic: &str, asked: &[i32], read: &[i32]) -> String {
    let in_topic = match asked.is_empty() && read.len() >= kafka::MAX_READ_PARTITIONS {
        true => servers.topic(&connection.id, topic).ok().map(|detail| detail.topic.partitions.len()),
        false => None,
    };
    partitions_read(read, asked, in_topic)
}

/// A window of the topic: the last `count` records, or those from an offset.
fn window(servers: &dyn KafkaServers, connection: &ConnectionView, topic: &str, args: &KafkaArgs, partitions: &[i32], count: usize) -> Result<(String, String), ToolError> {
    let spec = ReadSpec { topic: topic.to_string(), partitions: partitions.to_vec(), from: args.from, count };
    let page: MessagePage = servers.messages(&connection.id, spec)?;
    let mut messages = page.messages;
    // `count` is the tool's own ceiling: a service that hands back more than it
    // was asked for must not make the answer longer than one page.
    let trimmed = messages.len() > count;
    messages.truncate(count);
    let mut text = format!(
        "{} messages of \"{topic}\" on {} — partitions {}",
        messages.len(),
        connection.name,
        partitions_taken(servers, connection, topic, partitions, &page.partitions)
    );
    if let Some(from) = args.from {
        text.push_str(&format!(", from offset {from}"));
    }
    text.push('.');
    if messages.is_empty() {
        text.push_str(" No records in that window.");
    } else {
        text.push_str(&format!("\n{}", render(&messages)));
    }
    // Offsets, not a page number: retention moves the beginning of a topic,
    // so "page 2" is another place by the time it is asked for.
    if page.more && messages.is_empty() {
        text.push_str("\nThe read stopped before reaching the end. Retry the same window.");
    } else if page.more || trimmed {
        text.push_str(&format!(
            "\nMore follow. Continue with `from` where a partition stopped — {}. Read one partition at a time to continue it exactly.",
            next(&messages)
        ));
    } else {
        text.push_str("\nNothing follows these on these partitions.");
    }
    Ok((text, format!("{} messages", messages.len())))
}

/// A window looked through for one key. The answer says how much of the log
/// that took, so "not found" is not mistaken for "not there".
fn scanned(servers: &dyn KafkaServers, connection: &ConnectionView, topic: &str, args: &KafkaArgs, partitions: &[i32], key: &str, count: usize) -> Result<(String, String), ToolError> {
    let spec = ScanSpec { topic: topic.to_string(), partitions: partitions.to_vec(), from: args.from, key: key.to_string() };
    let page: ScanPage = servers.scan(&connection.id, spec)?;
    let mut messages = page.messages;
    let cut = messages.len() > count;
    messages.truncate(count);
    let mut text = format!(
        "Scanned {} records of \"{topic}\" on {} for key \"{key}\" — partitions {}",
        page.scanned,
        connection.name,
        partitions_taken(servers, connection, topic, partitions, &page.partitions)
    );
    if let Some(from) = args.from {
        text.push_str(&format!(", from offset {from}"));
    }
    text.push('.');
    match (messages.is_empty(), page.more) {
        // Never a bare "not found": the model would read it as "there is none".
        // Nor is a quiet broker the end of a log — what `more` means here is
        // that a partition had records nobody looked at.
        (true, true) => {
            let wider = match args.from {
                Some(_) => "narrow the partitions, or read again from the offset where an earlier `read` window stopped",
                None => "narrow the partitions, or give `from` — an offset a `read` window showed — to start further in",
            };
            text.push_str(&format!(
                " Not found in what it looked at, and the scan stopped before the end of the log (its ceilings: {} records, {} MiB of values, {} s per partition up to {} s in all, or {} matches, whichever came first) — {wider}.",
                kafka::MAX_SCAN,
                kafka::SCAN_BYTES / (1024 * 1024),
                kafka::SCAN_TIME.as_secs(),
                kafka::SCAN_TIME_MOST.as_secs(),
                kafka::MAX_READ_COUNT
            ));
        }
        // An offset narrows what was looked at: "everything stored" would be a lie.
        (true, false) => text.push_str(match args.from {
            Some(_) => " Not found after that offset — the records before it were not looked at, so the key may be there: scan again without `from`, or from an earlier offset.",
            None => " Not found — that is everything stored on those partitions.",
        }),
        (false, _) => {
            let note = match (cut, page.more) {
                (true, true) => format!(" (the first {count}; more matches follow, and the scan stopped before the end of the log)"),
                (true, false) => format!(" (the first {count}; the remaining matches are not shown)"),
                (false, true) => " (there may be more — the scan stopped before the end of the log)".to_string(),
                (false, false) => String::new(),
            };
            text.push_str(&format!(" {} found{note}:\n{}", messages.len(), render(&messages)));
        }
    }
    Ok((text, format!("{} messages", messages.len())))
}

fn render(messages: &[Message]) -> String {
    messages.iter().map(line).collect::<Vec<_>>().join("\n")
}

/// One record as a few header lines and its value under them.
fn line(message: &Message) -> String {
    let mut head = format!("- partition {}, offset {}", message.partition, message.offset);
    if let Some(at) = DateTime::from_timestamp_millis(message.timestamp) {
        head.push_str(&format!(", {}", at.format("%Y-%m-%d %H:%M:%S UTC")));
    }
    if let Some(key) = &message.key {
        head.push_str(&format!(", key \"{}\"", redact_text(&String::from_utf8_lossy(key))));
    }
    let (kind, text) = value(message.value.as_deref());
    head.push_str(&format!(", {kind} value, {} bytes", message.value.as_ref().map_or(0, Vec::len)));
    if !message.headers.is_empty() {
        let headers: Vec<String> = message
            .headers
            .iter()
            .map(|(name, value)| match value {
                Some(bytes) => format!("{name}={}", header(name, bytes)),
                None => name.clone(),
            })
            .collect();
        head.push_str(&format!(", headers {}", headers.join(", ")));
    }
    if text.is_empty() {
        return head;
    }
    // A dump ends with a newline; the indent should not.
    format!("{head}\n  {}", text.trim_end().replace('\n', "\n  "))
}

/// A header's value as the model reads it. Headers are where a token rides
/// along — `Authorization`, a cookie — so one named like that is hidden, and
/// any other goes through the rule a document's field of its name would: a
/// `x-api-key` hidden, a `password=…` inside a value hidden too.
fn header(name: &str, bytes: &[u8]) -> String {
    let lower = name.to_ascii_lowercase();
    if ["authorization", "cookie"].iter().any(|word| lower.contains(word)) {
        return REDACTED.to_string();
    }
    let mut field = json!({ name: String::from_utf8_lossy(bytes) });
    crate::domain::pages::mongo::redact_document(&mut field);
    field[name].as_str().unwrap_or_default().to_string()
}

/// A value as the model reads it, and what kind of thing it is. JSON goes
/// through the same redaction as `mongo`'s documents, and text through the one
/// the cluster's own text gets; a protobuf dump has numbers where field names
/// would be, so there is nothing to redact.
fn value(bytes: Option<&[u8]>) -> (String, String) {
    let Some(bytes) = bytes.filter(|bytes| !bytes.is_empty()) else {
        return ("empty".to_string(), String::new());
    };
    // JSON is parsed here rather than read out of the view's text: the view
    // cuts at its own limit first, and a cut object is not one to redact. Past
    // that limit nothing is parsed at all, as nothing is parsed for the page.
    if bytes.len() <= kafka::MAX_DECODE {
        if let Ok(mut document) = serde_json::from_slice::<Value>(bytes) {
            crate::domain::pages::mongo::redact_document(&mut document);
            return ("json".to_string(), cut(&serde_json::to_string(&document).unwrap_or_default(), true));
        }
    }
    let view = kafka::view(bytes);
    let (kind, whole) = match &view {
        ValueView::Empty => ("empty", true),
        // Out of reach while the parse above and the view's own are the same
        // parser under the same limit — kept, and redacted below like text, so
        // that a view which starts parsing something else cannot show it whole.
        ValueView::Json { truncated, .. } => ("json", !truncated),
        ValueView::Protobuf { truncated, .. } => ("protobuf", !truncated),
        ValueView::Text { truncated, .. } => ("text", !truncated),
        ValueView::Hex { truncated, .. } => ("hex", !truncated),
    };
    // A form body, a config line: a password in it is hidden by name, as the
    // text of a cluster's own objects is.
    let text = match &view {
        ValueView::Text { text, .. } | ValueView::Json { text, .. } => redact_text(text),
        other => other.text(),
    };
    (kind.to_string(), cut(&text, whole))
}

/// `whole`: the text is all of it, so the count printed is the value's. A view
/// cut before it reached here says only that more follows — a character count
/// of what is left would be a lie told in numbers.
fn cut(text: &str, whole: bool) -> String {
    let total = text.chars().count();
    if total <= VALUE_CHARS {
        return text.to_string();
    }
    let shown: String = text.chars().take(VALUE_CHARS).collect();
    let why = if whole { format!("{total} characters in all") } else { "the value is longer than this".to_string() };
    format!("{shown}… (cut: {why})")
}

/// Where each partition of a window continues: one past its last offset read.
fn next(messages: &[Message]) -> String {
    let mut last: Vec<(i32, i64)> = Vec::new();
    for message in messages {
        match last.iter_mut().find(|(partition, _)| *partition == message.partition) {
            Some(entry) => entry.1 = entry.1.max(message.offset),
            None => last.push((message.partition, message.offset)),
        }
    }
    last.iter().map(|(partition, offset)| format!("partition {partition}: {}", offset + 1)).collect::<Vec<_>>().join(", ")
}

/// The offsets a wait watches from, as the model reads them.
fn offsets(listing: &[(i32, i64)]) -> String {
    listing.iter().map(|(partition, offset)| format!("partition {partition} from offset {offset}")).collect::<Vec<_>>().join(", ")
}

/// How a wait was asked for, in a phrase: any record, or one with a key.
fn wait_what(key: Option<&str>) -> String {
    match key {
        Some(key) => format!("a message with key `{key}`"),
        None => "any message".to_string(),
    }
}

/// Starts a background wait (`docs/83-kafka.md`, K-10): a record landing
/// after now — any, or one with `key` — up to `seconds`. Answers at once;
/// the chat is woken in a later turn when the wait ends.
fn wait(open: &[ConnectionView], args: &KafkaArgs, deps: &ToolDeps) -> Result<(String, String), ToolError> {
    let connection = connection(open, args.connection.as_deref(), args.op)?;
    let topic = args.topic.as_deref().map(str::trim).filter(|t| !t.is_empty()).ok_or_else(|| missing_op(args.op, "topic"))?;
    let waits = deps.kafka_waits.as_deref().ok_or(KafkaError::WaitNone)?;
    let chat = deps.chat.ok_or(KafkaError::WaitNone)?;
    let key = args.key.as_deref().map(str::trim).filter(|k| !k.is_empty()).map(str::to_string);
    let spec = WaitSpec { topic: topic.to_string(), partitions: args.partitions.clone().unwrap_or_default(), key };
    let started = waits.start(chat, &connection.id, spec, kafka::wait_seconds(args.seconds))?;
    let text = format!(
        "Waiting on topic `{}` in {} as wait #{}: {}, on {}; up to {} s. The wait follows the log from there as it stands now, without a consumer group. Carry on with other work: you will be woken in a later turn when it ends, or read it with op `waited` and id \"{}\".",
        started.topic,
        connection.name,
        started.id,
        wait_what(started.key.as_deref()),
        offsets(&started.starting),
        started.seconds,
        started.id
    );
    Ok((text, format!("waiting up to {} s", started.seconds)))
}

/// Reads a wait: with `id` its outcome, waiting up to `waitSeconds` for it to
/// end — ending early when the user writes or the turn is stopped, as
/// `readOutput` does; without `id`, what is waiting.
fn waited(args: &KafkaArgs, deps: &ToolDeps) -> Result<(String, String), ToolError> {
    let waits = deps.kafka_waits.as_deref().ok_or(KafkaError::WaitNone)?;
    let chat = deps.chat.ok_or(KafkaError::WaitNone)?;
    let Some(id) = args.id.as_deref().map(str::trim).filter(|id| !id.is_empty()) else {
        return Ok(listed(&waits.list(chat)));
    };
    let mut seen = waits.waited(chat, id)?;
    let asked = kafka::waited_seconds(args.wait_seconds);
    if seen.outcome.is_none() && asked > 0 {
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(u64::from(asked));
        // A note typed before this call does not end the wait — only one typed
        // while it runs does, as `readOutput` counts them.
        let typed = deps.notes_typed.map(|count| (count, count()));
        while std::time::Instant::now() < deadline {
            if deps.cancelled.is_some_and(|stop| stop()) || typed.is_some_and(|(count, at)| count() != at) {
                break;
            }
            std::thread::sleep(WAITED_POLL);
            seen = waits.waited(chat, id)?;
            if seen.outcome.is_some() {
                break;
            }
        }
    }
    match &seen.outcome {
        Some(outcome) => {
            // The model read the end itself: the wake would tell it what it
            // already knows.
            waits.read(chat, id);
            Ok(ended(&seen.start, outcome))
        }
        None => Ok((
            format!(
                "Wait #{} is still waiting: topic `{}`, {} on {}; nothing has arrived yet. The turn goes on — you will be woken when it ends, or ask again with op `waited` and id \"{}\".",
                seen.start.id,
                seen.start.topic,
                wait_what(seen.start.key.as_deref()),
                offsets(&seen.start.starting),
                seen.start.id
            ),
            "still waiting".to_string(),
        )),
    }
}

/// The answer of a wait that ended: where the record is, or that nothing
/// came — which is an answer, not an error.
fn ended(start: &WaitStarted, outcome: &WaitOutcome) -> (String, String) {
    match outcome {
        WaitOutcome::Arrived { partition, offset, key } => {
            let with = match key {
                Some(key) => format!(", key `{key}`"),
                None => String::new(),
            };
            (
                format!(
                    "A record arrived for wait #{}: topic `{}`, partition {partition}, offset {offset}{with}. Read it with op `read`: topic `{}`, from {offset}, partitions [{partition}].",
                    start.id, start.topic, start.topic
                ),
                "arrived".to_string(),
            )
        }
        WaitOutcome::TimedOut => (
            format!(
                "Wait #{} ended with nothing: no message arrived in topic `{}` within {} s ({}). That is an answer, not an error — say so, or ask again with a longer time.",
                start.id,
                start.topic,
                start.seconds,
                offsets(&start.starting)
            ),
            "nothing arrived".to_string(),
        ),
        WaitOutcome::Failed { reason } => (format!("Wait #{} ended with an error: {reason}.", start.id), "wait failed".to_string()),
    }
}

/// What is waiting, or has waited, with no id asked for.
fn listed(all: &[WaitSeen]) -> (String, String) {
    if all.is_empty() {
        return (
            "No Kafka wait is known yet — start one with op `wait`: `topic`, and optionally `partitions`, `key` and `seconds` (30 by default, at most 120).".to_string(),
            "0 waits".to_string(),
        );
    }
    let mut text = format!("Kafka waits ({}):", all.len());
    for seen in all {
        let state = match &seen.outcome {
            None => format!("still waiting, up to {} s", seen.start.seconds),
            Some(WaitOutcome::Arrived { partition, offset, .. }) => format!("arrived: partition {partition}, offset {offset}"),
            Some(WaitOutcome::TimedOut) => "nothing arrived".to_string(),
            Some(WaitOutcome::Failed { reason }) => format!("failed: {reason}"),
        };
        text.push_str(&format!(
            "\n- #{} topic `{}` — {}; started on {}; {state}",
            seen.start.id,
            seen.start.topic,
            wait_what(seen.start.key.as_deref()),
            offsets(&seen.start.starting)
        ));
    }
    (text, format!("{} waits", all.len()))
}

pub(super) fn definition() -> LlmToolDefinition {
    LlmToolDefinition {
        name: "kafka".to_string(),
        description: "Reads the user's Kafka clusters — only the connections they opened to you on the Kafka page, by the \
            names they gave them. Nothing is written, and no consumer group is created: a read leaves the cluster as it \
            was. Find a topic first: op `topic` with `name` (a whole name, or part of one, any case) — one match answers \
            with its card, partitions, leaders, replicas, in-sync copies, watermarks and the configs a reader cares about; \
            an exact name answers with its card even when longer names contain it; several matches, or no `name`, list them (up to 200). Then op `read` with `connection` (may be left out when \
            only one is open), `topic`, and: `partitions` (empty is all, up to 20), `from` (an offset; empty reads the last \
            `count`), `count` (up to 50, 20 by default), `key` (only records with that key). Kafka indexes nothing by key: \
            a read with `key` is a scan of the log, bounded to 20 000 records, 8 MiB of values or 5 s per partition (30 s in all), and \
            the answer says what it looked at. A value comes as JSON, as a raw protobuf dump by field number (no schema, \
            so no field names), as text, or as hex. When more follow, the answer names the offset each partition continues \
            from; read one partition at a time to continue exactly. Waiting: op `wait` with `topic` (and `partitions`, \
            `key` to watch one key, `seconds` 30 by default and at most 120) starts watching for a record that lands after \
            now — assigned, no group — and answers at once with a wait id and the offsets it watches from; carry on with \
            other work, because you are woken in a later turn when the wait ends. op `waited` with `id` reads a wait's \
            outcome, waiting up to `waitSeconds` (at most 600) for it to end; the wait ends early when the user writes to \
            you or the turn is stopped. Without `id`, op `waited` lists the waits. A timeout is an answer, not an error: \
            say nothing came, or wait again with a longer time."
            .to_string(),
        parameters: json!({
            "type": "object",
            "properties": {
                "op": { "type": "string", "enum": ["topic", "read", "wait", "waited"] },
                "connection": { "type": ["string", "null"], "description": "The connection's name, as the user gave it. May be left out when only one is open to you." },
                "name": { "type": ["string", "null"], "description": "Only for `topic`: a topic's name, or part of one, any case. Absent lists every topic." },
                "topic": { "type": ["string", "null"], "description": "For `read` or `wait`: the topic to read, or to wait on." },
                "partitions": { "type": ["array", "null"], "items": { "type": "integer" }, "description": "For `read` or `wait`: which partitions of the topic. Empty or absent is all of them, up to 20." },
                "from": { "type": ["integer", "null"], "description": "Only for `read`: the offset to start at. Absent reads the last `count` records." },
                "count": { "type": ["integer", "null"], "description": "Only for `read`: how many records, up to 50; 20 by default." },
                "key": { "type": ["string", "null"], "description": "Only for `read` or `wait`: only records whose key is this text. In `read` a scan of the log, not a lookup; in `wait` the key that ends the wait." },
                "seconds": { "type": ["integer", "null"], "description": "Only for `wait`: how long to wait, in seconds; 30 by default, at most 120." },
                "id": { "type": ["string", "null"], "description": "Only for `waited`: the wait's id, as op `wait` answered it. Absent lists the waits." },
                "waitSeconds": { "type": ["integer", "null"], "description": "Only for `waited`: how long to wait for the wait to end before answering, up to 600; ends early when the user writes to you." }
            },
            "required": ["op"],
            "additionalProperties": false
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::pages::kafka::{ConfigView, KafkaWaiters, PartitionView, TopicList, TopicView};
    use std::sync::{Arc, Mutex};

    /// How many topics one page of the search carries: wider than the page's
    /// own hundred on purpose, so the tool's ceiling is its own and not the
    /// service's word for it.
    const PAGE: usize = 150;

    /// The broker in memory: connections, topic names, the records a read
    /// returns, what a scan says it looked at, and what was asked of it.
    #[derive(Default)]
    struct Fake {
        connections: Vec<ConnectionView>,
        names: Vec<&'static str>,
        messages: Vec<Message>,
        more: bool,
        scanned: Vec<Message>,
        scanned_count: usize,
        scan_more: bool,
        /// A topic wider than one read takes, when the test wants one.
        wide: Option<usize>,
        failed: Option<KafkaError>,
        asked: Mutex<Vec<String>>,
    }

    impl Fake {
        fn ask(&self, what: String) {
            self.asked.lock().unwrap().push(what);
        }
        fn answer(&self) -> Result<(), KafkaError> {
            match &self.failed {
                Some(error) => Err(error.clone()),
                None => Ok(()),
            }
        }
    }

    fn topic(name: &str, partitions: usize) -> TopicView {
        TopicView {
            name: name.into(),
            internal: false,
            partitions: (0..partitions)
                .map(|partition| PartitionView {
                    partition: partition as i32,
                    leader: Some(1),
                    replicas: vec![1, 2, 3],
                    in_sync: vec![1, 2],
                    earliest: 0,
                    latest: 10,
                })
                .collect(),
        }
    }

    impl KafkaServers for Fake {
        fn connections(&self) -> Result<Vec<ConnectionView>, KafkaError> {
            Ok(self.connections.clone())
        }
        fn topics(&self, connection: &str, part: Option<&str>, page: usize) -> Result<TopicList, KafkaError> {
            self.ask(format!("topics {connection} {} {page}", part.unwrap_or("*")));
            self.answer()?;
            let (names, total) = kafka::page(self.names.iter().map(|name| name.to_string()).collect(), part, page, PAGE, &Default::default());
            Ok(TopicList { favorites: Default::default(), topics: names.into_iter().map(|name| topic(&name, 3)).collect(), total })
        }
        fn topic(&self, connection: &str, name: &str) -> Result<TopicDetail, KafkaError> {
            self.ask(format!("topic {connection} {name}"));
            self.answer()?;
            Ok(TopicDetail {
                topic: topic(name, self.wide.unwrap_or(2)),
                configs: vec![ConfigView { name: "retention.ms".into(), value: "604800000".into() }],
            })
        }
        fn messages(&self, connection: &str, spec: ReadSpec) -> Result<MessagePage, KafkaError> {
            self.ask(format!("messages {connection} {} partitions {:?} from {:?} count {}", spec.topic, spec.partitions, spec.from, spec.count));
            self.answer()?;
            // The service hands back the partitions it read — the spec's own,
            // clamped as the client clamps them — or the topic's, which this
            // broker does not describe.
            let clamped = spec.clamped();
            let partitions = match clamped.partitions.is_empty() {
                // A wide topic: the service hands the ceiling's worth, as the
                // client's `read_partitions` does.
                true => match self.wide {
                    Some(_) => (0..kafka::MAX_READ_PARTITIONS as i32).collect(),
                    None => vec![0, 1],
                },
                false => clamped.partitions,
            };
            Ok(MessagePage { messages: self.messages.clone(), partitions, more: self.more })
        }
        fn produce(&self, _: &str, _: crate::domain::pages::kafka::ProduceSpec) -> Result<crate::domain::pages::kafka::Produced, KafkaError> {
            unreachable!("the read tool sends nothing")
        }
        fn scan(&self, connection: &str, spec: ScanSpec) -> Result<ScanPage, KafkaError> {
            self.ask(format!("scan {connection} {} partitions {:?} from {:?} key {}", spec.topic, spec.partitions, spec.from, spec.key));
            self.answer()?;
            let clamped = spec.partitions.clone();
            let partitions = match clamped.is_empty() {
                true => match self.wide {
                    Some(_) => (0..kafka::MAX_READ_PARTITIONS as i32).collect(),
                    None => vec![0, 1],
                },
                false => clamped,
            };
            Ok(ScanPage {
                messages: self.scanned.clone(),
                partitions,
                scanned: self.scanned_count,
                more: self.scan_more,
            })
        }
    }

    fn view(id: &str, name: &str, agent: bool) -> ConnectionView {
        ConnectionView {
            id: id.into(),
            name: name.into(),
            brokers: format!("{id}:9092"),
            tls: false,
            ca_file: None,
            login: None,
            has_password: false,
            read_only: true,
            agent,
        }
    }

    /// Local open to the agent, Prod and Staging not.
    fn servers() -> Fake {
        Fake {
            connections: vec![view("c1", "Local", true), view("c2", "Prod", false), view("c3", "Staging", false)],
            names: vec!["orders", "order-events", "payments"],
            ..Fake::default()
        }
    }

    fn run(fake: Fake, args: Value) -> (Result<ToolResult, ToolError>, Vec<String>) {
        let fake = Arc::new(fake);
        let deps = ToolDeps { kafka: Some(fake.clone()), ..ToolDeps::default() };
        let result = kafka(&serde_json::from_value(args).unwrap(), &deps);
        let asked = fake.asked.lock().unwrap().clone();
        (result, asked)
    }

    fn said(result: Result<ToolResult, ToolError>) -> String {
        match result {
            Ok(ToolResult::Kafka { text, .. }) => text,
            other => panic!("{other:?}"),
        }
    }

    fn record(partition: i32, offset: i64, key: &str, value: &[u8]) -> Message {
        Message {
            partition,
            offset,
            timestamp: 1_760_000_000_000,
            key: Some(key.as_bytes().to_vec()),
            value: Some(value.to_vec()),
            headers: vec![("trace".into(), Some(b"abc".to_vec()))],
        }
    }

    #[test]
    fn without_a_name_a_cluster_is_listed_up_to_its_ceiling() {
        let many: Vec<&'static str> = (0..LISTED + 3).map(|n| &*Box::leak(format!("topic{n}").into_boxed_str())).collect();
        let fake = Fake { names: many, ..servers() };
        let text = said(run(fake, json!({ "op": "topic" })).0);
        assert_eq!(text.lines().filter(|line| line.starts_with("- ")).count(), LISTED);
        assert!(text.contains(&format!("({LISTED} of {})", LISTED + 3)), "{text}");
        assert!(text.contains("…and 3 more"), "{text}");
    }

    #[test]
    fn part_of_a_name_finds_a_topic_in_any_case_and_one_match_is_its_card() {
        let (result, asked) = run(servers(), json!({ "op": "topic", "name": "ORDER-EV" }));
        let text = said(result);
        assert_eq!(asked[0], "topics c1 ORDER-EV 0", "the search went to the broker as it was written");
        assert!(text.starts_with("order-events — 2 partitions, 20 records on Local:"), "{text}");
        assert!(asked.contains(&"topic c1 order-events".to_string()), "one match is opened: {asked:?}");

        // Several matches are listed, not opened.
        let (result, asked) = run(servers(), json!({ "op": "topic", "name": "order" }));
        let text = said(result);
        assert!(text.contains("- order-events — 3 partitions, 30 records\n- orders — 3 partitions, 30 records"), "{text}");
        assert!(text.contains("Topics of Local whose name has \"order\" (2):"), "{text}");
        assert!(!asked.iter().any(|a| a.starts_with("topic ")), "{asked:?}");
    }

    /// A whole name is that topic's card, even with longer names containing it.
    #[test]
    fn an_exact_name_is_its_card_beside_longer_names() {
        let (result, asked) = run(Fake { names: vec!["orders", "orders-dlq"], ..servers() }, json!({ "op": "topic", "name": "orders" }));
        assert!(said(result).starts_with("orders — 2 partitions, 20 records on Local:"));
        assert!(asked.contains(&"topic c1 orders".to_string()), "{asked:?}");
    }

    /// A header carries tokens: one named for them is hidden, and so is a
    /// credential inside a key or another header's value.
    #[test]
    fn a_token_in_a_header_or_a_key_is_not_shown() {
        let mut message = record(0, 1, "user password=hunter2", b"plain");
        message.headers = vec![
            ("Authorization".into(), Some(b"Bearer abc.def".to_vec())),
            ("x-api-key".into(), Some(b"k-123".to_vec())),
            ("trace".into(), Some(b"t-1".to_vec())),
        ];
        let text = said(run(Fake { messages: vec![message], ..servers() }, json!({ "op": "read", "topic": "orders" })).0);
        for gone in ["abc.def", "k-123", "hunter2"] {
            assert!(!text.contains(gone), "{gone} in {text}");
        }
        assert!(text.contains("Authorization=<redacted>, x-api-key=<redacted>, trace=t-1"), "{text}");
    }

    #[test]
    fn a_card_carries_the_partitions_watermarks_and_the_configs_a_reader_needs() {
        // The connection's name is matched in any case, as `mongo`'s is.
        let text = said(run(servers(), json!({ "op": "topic", "name": "payments", "connection": "LOCAL" })).0);
        for said in [
            "payments — 2 partitions, 20 records on Local:",
            "partition 0: leader 1, replicas 1, 2, 3, in sync 1, 2, behind — offsets 0..10, 10 records",
            "Configs: retention.ms=604800000.",
        ] {
            assert!(text.contains(said), "{said:?} not in {text}");
        }
    }

    #[test]
    fn a_topic_that_matches_nothing_says_so_and_name_no_topic_is_read() {
        let (result, asked) = run(servers(), json!({ "op": "topic", "name": "billing" }));
        assert_eq!(said(result), "Topics of Local whose name has \"billing\": none found — another connection may have it, or the name is spelled differently.");
        assert!(!asked.iter().any(|a| a.starts_with("topic c1 ")), "{asked:?}");
    }

    #[test]
    fn a_read_is_a_window_with_its_count_claimed_at_fifty() {
        let fake = || Fake {
            messages: vec![record(0, 10, "a", b"{\"n\":1}"), record(1, 40, "b", b"plain")],
            ..servers()
        };
        let (result, asked) = run(fake(), json!({ "op": "read", "topic": "orders", "count": 500, "partitions": [0, 1] }));
        assert_eq!(asked, ["messages c1 orders partitions [0, 1] from None count 50"]);
        let text = said(result);
        assert!(text.starts_with("2 messages of \"orders\" on Local — partitions 0, 1."), "{text}");
        assert!(text.contains("- partition 0, offset 10, 2025-10-09"), "{text}");
        assert!(text.contains("key \"a\", json value, 7 bytes, headers trace=abc\n  {\"n\":1}"), "{text}");
        assert!(text.ends_with("Nothing follows these on these partitions."), "{text}");
    }

    #[test]
    fn an_offset_asked_for_is_the_one_read_and_an_empty_window_is_not_an_error() {
        let (result, asked) = run(servers(), json!({ "op": "read", "topic": "orders", "from": 812 }));
        assert_eq!(asked, ["messages c1 orders partitions [] from Some(812) count 20"]);
        assert_eq!(said(result), "0 messages of \"orders\" on Local — partitions 0, 1, from offset 812. No records in that window.\nNothing follows these on these partitions.");
    }

    #[test]
    fn an_empty_partial_read_has_no_offset_to_continue_from() {
        let fake = Fake { more: true, ..servers() };
        let text = said(run(fake, json!({ "op": "read", "topic": "orders" })).0);
        assert!(text.ends_with("Retry the same window."), "{text}");
    }

    #[test]
    fn more_messages_say_where_each_partition_continues() {
        let fake = Fake {
            messages: vec![record(0, 10, "a", b"x"), record(0, 11, "b", b"y"), record(2, 40, "c", b"z")],
            more: true,
            ..servers()
        };
        let text = said(run(fake, json!({ "op": "read", "topic": "orders" })).0);
        assert!(text.contains("More follow. Continue with `from` where a partition stopped — partition 0: 12, partition 2: 41."), "{text}");
    }

    #[test]
    fn a_key_is_a_scan_and_a_scan_that_found_nothing_says_what_it_looked_at() {
        let ceiling = Fake { scanned_count: kafka::MAX_SCAN, scan_more: true, ..servers() };
        let (result, asked) = run(ceiling, json!({ "op": "read", "topic": "orders", "key": "user-1" }));
        assert_eq!(asked, ["scan c1 orders partitions [] from None key user-1"]);
        assert_eq!(
            said(result),
            "Scanned 20000 records of \"orders\" on Local for key \"user-1\" — partitions 0, 1. Not found in what it looked at, and the scan stopped before the end of the log (its ceilings: 20000 records, 8 MiB of values, 5 s per partition up to 30 s in all, or 100 matches, whichever came first) — narrow the partitions, or give `from` — an offset a `read` window showed — to start further in."
        );

        // The whole log read and nothing in it: said plainly, without a ceiling.
        let fake = Fake { scanned_count: 12, scan_more: false, ..servers() };
        assert!(said(run(fake, json!({ "op": "read", "topic": "orders", "key": "user-1" })).0).ends_with("— that is everything stored on those partitions."));
    }

    /// A read that asked for all partitions of a wide topic says which twenty
    /// it got: "no records in that window" over 20 of 30 reads as an empty
    /// topic, and the model acts on that.
    #[test]
    fn a_read_of_all_partitions_of_a_wide_topic_says_what_it_left_out() {
        let (result, asked) = run(Fake { wide: Some(30), ..servers() }, json!({"op": "read", "topic": "orders"}));
        let text = said(result);
        assert!(text.contains("the first 20 of 30 in the topic"), "{text}");
        assert!(asked.iter().any(|a| a == "topic c1 orders"), "{asked:?}");
    }

    /// The same for a scan by key, which is the other place an empty `partitions`
    /// meets the ceiling.
    #[test]
    fn a_scan_of_all_partitions_of_a_wide_topic_says_what_it_left_out() {
        let scanned = Fake { wide: Some(30), scanned_count: 7, scanned: vec![record(0, 5, "user-1", b"x")], ..servers() };
        let (result, _) = run(scanned, json!({"op": "read", "topic": "orders", "key": "user-1"}));
        let text = said(result);
        assert!(text.contains("the first 20 of 30 in the topic"), "{text}");
    }

    /// A topic that fitted the ceiling is named as it stands — and the broker is
    /// asked nothing beyond the read itself.
    #[test]
    fn a_read_of_all_partitions_of_a_narrow_topic_asks_nothing_more() {
        let (result, asked) = run(servers(), json!({"op": "read", "topic": "orders"}));
        let text = said(result);
        assert!(!text.contains("the first 20"), "{text}");
        assert!(!asked.iter().any(|a| a.starts_with("topic ")), "{asked:?}");
    }

    #[test]
    fn a_scan_that_found_the_key_shows_the_records_and_its_cost() {
        let fake = Fake {
            scanned: vec![record(0, 812, "user-1", b"{\"paid\":true}"), record(1, 900, "user-1", b"x")],
            scanned_count: 1600,
            scan_more: true,
            ..servers()
        };
        let text = said(run(fake, json!({ "op": "read", "topic": "orders", "key": "user-1", "from": "800", "count": 1 })).0);
        assert!(text.starts_with("Scanned 1600 records of \"orders\" on Local for key \"user-1\" — partitions 0, 1, from offset 800. 1 found (the first 1; more matches follow, and the scan stopped before the end of the log):"), "{text}");
        assert!(text.contains("offset 812, 2025-10-09"), "{text}");
        assert!(!text.contains("offset 900"), "the count is what one answer carries: {text}");

        // Not cut by the count, and the log goes on: one line says there may
        // be more, without calling it a ceiling.
        let going = Fake { scanned: vec![record(0, 812, "user-1", b"x")], scanned_count: 40, scan_more: true, ..servers() };
        let text = said(run(going, json!({ "op": "read", "topic": "orders", "key": "user-1" })).0);
        assert!(text.contains("1 found (there may be more — the scan stopped before the end of the log):"), "{text}");
    }

    /// An offset narrows what a scan looked at: "everything stored" would tell
    /// the model the key is nowhere in the topic.
    #[test]
    fn a_scan_after_an_offset_claims_only_what_it_looked_at() {
        let fake = Fake { scanned_count: 40, scan_more: false, ..servers() };
        let text = said(run(fake, json!({ "op": "read", "topic": "orders", "key": "user-1", "from": 900 })).0);
        assert!(text.contains("from offset 900"), "{text}");
        assert!(text.ends_with("— the records before it were not looked at, so the key may be there: scan again without `from`, or from an earlier offset."), "{text}");
    }

    /// The window is the tool's own page, whatever the service hands back.
    #[test]
    fn a_window_is_cut_to_what_one_answer_carries() {
        let fake = Fake { messages: (0..60).map(|n| record(0, n, "a", b"x")).collect(), ..servers() };
        let text = said(run(fake, json!({ "op": "read", "topic": "orders" })).0);
        assert_eq!(text.lines().filter(|line| line.starts_with("- partition")).count(), READ_DEFAULT as usize);
        assert!(text.starts_with("20 messages of \"orders\""), "{text}");
        assert!(text.contains("More follow. Continue with `from` where a partition stopped — partition 0: 20."), "{text}");
    }

    #[test]
    fn a_json_value_has_its_secret_fields_redacted_and_a_long_one_is_cut() {
        let secret = br#"{"user":"ann","password":"hunter2","apiKey":"k1","note":"x"}"#;
        let long = format!("{{\"note\":\"{}\"}}", "y".repeat(VALUE_CHARS + 10));
        // A view cut at the domain's own decode limit says it is longer, not
        // how long the remains are: the count would be of the wrong text.
        let huge = "z".repeat(2 * 1024 * 1024);
        let fake = Fake {
            messages: vec![record(0, 1, "a", secret), record(1, 2, "b", long.as_bytes()), record(2, 3, "c", huge.as_bytes())],
            ..servers()
        };
        let text = said(run(fake, json!({ "op": "read", "topic": "orders" })).0);
        assert!(!text.contains("hunter2") && !text.contains("\"k1\""), "{text}");
        assert!(text.contains("\"password\":\"<redacted>\""), "{text}");
        // The JSON that fits says how much of it there was; the one the domain
        // cut at its own limit says only that more follows.
        assert!(text.contains(&format!("… (cut: {} characters in all)", VALUE_CHARS + 21)), "{text}");
        assert!(text.contains("… (cut: the value is longer than this)"), "{text}");
    }

    #[test]
    fn a_value_that_is_not_json_is_shown_the_way_the_page_shows_it() {
        let fake = Fake {
            messages: vec![
                record(0, 1, "a", b"just text"),
                record(1, 2, "b", &[0x08, 0x96, 0x01]),
                // A form body carries a secret as plainly as a JSON one.
                record(2, 3, "c", b"user=ann&password=hunter2"),
            ],
            ..servers()
        };
        let text = said(run(fake, json!({ "op": "read", "topic": "orders" })).0);
        assert!(text.contains(", text value, 9 bytes, headers trace=abc\n  just text"), "{text}");
        assert!(text.contains(", protobuf value, 3 bytes, headers trace=abc\n  1: 150"), "{text}");
        assert!(!text.contains("hunter2") && text.contains("password=<redacted>"), "{text}");
    }

    #[test]
    fn only_a_connection_opened_to_the_agent_is_reached_by_its_name() {
        let (result, asked) = run(servers(), json!({ "op": "read", "connection": "Prod", "topic": "orders" }));
        let error = result.unwrap_err().to_string();
        assert!(error.contains("no connection named \"Prod\" is open") && error.contains("\"Local\""), "{error}");
        assert!(!error.contains("Staging"), "a connection that is not open is not listed: {error}");
        assert!(asked.is_empty(), "{asked:?}");

        let closed = Fake { connections: vec![view("c2", "Prod", false)], ..servers() };
        assert!(matches!(run(closed, json!({ "op": "topic" })).0, Err(ToolError::Kafka(KafkaError::NoneOpen))));
        let off = kafka(&serde_json::from_value(json!({ "op": "topic" })).unwrap(), &ToolDeps::default());
        assert!(matches!(off, Err(ToolError::Kafka(KafkaError::NoneOpen))));
    }

    #[test]
    fn the_connection_may_be_left_out_only_when_one_is_open() {
        let one = Fake { connections: vec![view("c1", "Local", true), view("c2", "Prod", false)], ..servers() };
        assert!(said(run(one, json!({ "op": "read", "topic": "orders" })).0).starts_with("0 messages of \"orders\" on Local"));

        let two = Fake { connections: vec![view("c1", "Local", true), view("c3", "Staging", true)], ..servers() };
        let error = run(two, json!({ "op": "read", "topic": "orders" })).0.unwrap_err().to_string();
        assert!(error.contains("needs `connection`, one of \"Local\", \"Staging\""), "{error}");
    }

    #[test]
    fn a_read_needs_its_topic_and_nothing_is_asked_before_it_has_one() {
        let (result, asked) = run(servers(), json!({ "op": "read" }));
        assert!(matches!(result, Err(ToolError::InvalidArguments { .. })), "{result:?}");
        assert!(asked.is_empty(), "{asked:?}");
    }

    /// A model that means "every partition" often writes `null` for the list,
    /// which is how the schema describes it — and a whole call was lost on it.
    #[test]
    fn no_partitions_and_null_both_read_them_all() {
        for args in [json!({ "op": "read", "topic": "orders", "partitions": null }), json!({ "op": "read", "topic": "orders" })] {
            let (result, asked) = run(servers(), args);
            assert_eq!(asked, ["messages c1 orders partitions [] from None count 20"]);
            assert!(said(result).starts_with("0 messages of \"orders\" on Local — partitions 0, 1."));
        }
    }

    /// A topic of a hundred and twenty partitions is not one answer: the model
    /// is told which twenty it got, or it would believe all of them were read.
    #[test]
    fn a_topic_of_many_partitions_says_which_twenty_it_read() {
        let many: Vec<i32> = (0..21).collect();
        let text = said(run(servers(), json!({ "op": "read", "topic": "orders", "partitions": many })).0);
        assert!(
            text.starts_with("0 messages of \"orders\" on Local — partitions 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, the first 20 of 21 asked for."),
            "{text}"
        );
    }

    /// A value past the page's decode limit is not parsed as JSON by the tool
    /// either: the page shows hex, and the model reads the same bytes.
    #[test]
    fn a_value_past_the_decode_limit_is_hex_for_the_model_too() {
        let huge = format!("{{\"note\":\"{}\"}}", "a".repeat(kafka::MAX_DECODE));
        let fake = Fake { messages: vec![record(0, 1, "a", huge.as_bytes())], ..servers() };
        let text = said(run(fake, json!({ "op": "read", "topic": "orders" })).0);
        assert!(text.contains(", hex value, "), "{text}");
        assert!(text.contains("… (cut: the value is longer than this)"), "{text}");
    }

    /// A wait service the tool is tested against: what it was asked, and the
    /// answers the test sets.
    #[derive(Default)]
    struct WaitsFake {
        started: Mutex<Vec<(String, String, WaitSpec, u32)>>,
        seen: Mutex<Vec<(String, WaitSeen)>>,
        read: Mutex<Vec<(String, String)>>,
        /// How many `waited` calls still answer "waiting"; after that the
        /// outcome in `ends` is given.
        pending: Mutex<usize>,
        ends: Mutex<Option<WaitOutcome>>,
        polls: std::sync::atomic::AtomicUsize,
    }

    impl KafkaWaiters for WaitsFake {
        fn start(&self, chat: &str, connection: &str, spec: WaitSpec, seconds: u32) -> Result<WaitStarted, KafkaError> {
            self.started.lock().unwrap().push((chat.to_string(), connection.to_string(), spec.clone(), seconds));
            let started = WaitStarted {
                id: "w-1".into(),
                topic: spec.topic.clone(),
                key: spec.key.clone(),
                partitions: vec![0, 1],
                starting: vec![(0, 10), (1, 20)],
                seconds,
            };
            self.seen.lock().unwrap().push((chat.to_string(), WaitSeen { start: started.clone(), outcome: None }));
            Ok(started)
        }
        fn waited(&self, chat: &str, id: &str) -> Result<WaitSeen, KafkaError> {
            self.polls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            let mut pending = self.pending.lock().unwrap();
            if *pending > 0 {
                *pending -= 1;
            } else if let Some(outcome) = self.ends.lock().unwrap().clone() {
                if let Some((_, seen)) = self.seen.lock().unwrap().iter_mut().find(|(owner, seen)| owner == chat && seen.start.id == id) {
                    seen.outcome = Some(outcome);
                }
            }
            let seen = self.seen.lock().unwrap();
            seen.iter()
                .find(|(owner, seen)| owner == chat && seen.start.id == id)
                .map(|(_, seen)| seen.clone())
                .ok_or_else(|| KafkaError::WaitUnknown(id.to_string()))
        }
        fn list(&self, chat: &str) -> Vec<WaitSeen> {
            self.seen.lock().unwrap().iter().filter(|(owner, _)| owner == chat).map(|(_, seen)| seen.clone()).collect()
        }
        fn read(&self, chat: &str, id: &str) {
            self.read.lock().unwrap().push((chat.to_string(), id.to_string()));
        }
    }

    fn with_waits(waits: Arc<WaitsFake>, args: Value) -> Result<ToolResult, ToolError> {
        let fake = Arc::new(servers());
        let deps = ToolDeps { kafka: Some(fake), kafka_waits: Some(waits), chat: Some("c1"), ..ToolDeps::default() };
        kafka(&serde_json::from_value(args).unwrap(), &deps)
    }

    #[test]
    fn a_wait_answers_at_once_with_its_id_and_the_offsets_it_watches_from() {
        let waits = Arc::new(WaitsFake::default());
        let text = said(with_waits(waits.clone(), json!({ "op": "wait", "topic": "orders", "key": "user-1" })));
        assert!(text.contains("Waiting on topic `orders` in Local as wait #w-1"), "{text}");
        assert!(text.contains("a message with key `user-1`"), "{text}");
        assert!(text.contains("partition 0 from offset 10, partition 1 from offset 20"), "{text}");
        assert!(text.contains("up to 30 s") && text.contains("op `waited`"), "{text}");
        let started = waits.started.lock().unwrap().clone();
        assert_eq!(started.len(), 1);
        assert_eq!(started[0].0, "c1", "the chat that will be woken");
        assert_eq!(started[0].1, "c1", "the connection's id");
        assert_eq!(started[0].2, WaitSpec { topic: "orders".into(), partitions: vec![], key: Some("user-1".into()) });
        assert_eq!(started[0].3, 30, "thirty seconds by default");

        // Out of range is cut, not refused: none is zero, and the ceiling is 120.
        said(with_waits(waits.clone(), json!({ "op": "wait", "topic": "orders", "seconds": 0 })));
        said(with_waits(waits.clone(), json!({ "op": "wait", "topic": "orders", "seconds": 9999 })));
        let started = waits.started.lock().unwrap().clone();
        assert_eq!((started[1].3, started[2].3), (1, kafka::WAIT_SECONDS_MOST), "a timeout out of range is cut");
    }

    #[test]
    fn a_wait_needs_a_topic_and_a_waiter() {
        let waits = Arc::new(WaitsFake::default());
        let error = with_waits(waits.clone(), json!({ "op": "wait" })).unwrap_err().to_string();
        assert!(error.contains("op \"wait\" needs `topic`"), "{error}");
        assert!(waits.started.lock().unwrap().is_empty(), "nothing was started");

        // No wait service in this turn: said, not a broker call.
        let deps = ToolDeps { kafka: Some(Arc::new(servers())), ..ToolDeps::default() };
        let error = kafka(&serde_json::from_value(json!({ "op": "wait", "topic": "orders" })).unwrap(), &deps).unwrap_err().to_string();
        assert!(error.contains("not available in this turn"), "{error}");
    }

    #[test]
    fn waited_reads_the_end_and_tells_the_wake_it_was_read() {
        let waits = Arc::new(WaitsFake::default());
        said(with_waits(waits.clone(), json!({ "op": "wait", "topic": "orders" })));
        *waits.ends.lock().unwrap() = Some(WaitOutcome::Arrived { partition: 3, offset: 812, key: Some("user-1".into()) });
        let text = said(with_waits(waits.clone(), json!({ "op": "waited", "id": "w-1" })));
        assert!(text.contains("partition 3, offset 812") && text.contains("key `user-1`"), "{text}");
        assert!(text.contains("op `read`: topic `orders`, from 812, partitions [3]"), "{text}");
        assert_eq!(&waits.read.lock().unwrap()[..], &[("c1".to_string(), "w-1".to_string())], "the model read it: no wake for it");
    }

    #[test]
    fn a_wait_that_ran_out_is_an_answer_and_not_an_error() {
        let waits = Arc::new(WaitsFake::default());
        said(with_waits(waits.clone(), json!({ "op": "wait", "topic": "orders" })));
        *waits.ends.lock().unwrap() = Some(WaitOutcome::TimedOut);
        let text = said(with_waits(waits.clone(), json!({ "op": "waited", "id": "w-1" })));
        assert!(text.contains("ended with nothing") && text.contains("not an error"), "{text}");
        assert!(text.contains("partition 0 from offset 10, partition 1 from offset 20"), "{text}");

        *waits.ends.lock().unwrap() = Some(WaitOutcome::Failed { reason: "connection refused".into() });
        let text = said(with_waits(waits.clone(), json!({ "op": "waited", "id": "w-1" })));
        assert!(text.contains("ended with an error: connection refused"), "{text}");
    }

    #[test]
    fn waited_without_an_id_lists_the_waits() {
        let waits = Arc::new(WaitsFake::default());
        let empty = said(with_waits(waits.clone(), json!({ "op": "waited" })));
        assert!(empty.contains("No Kafka wait is known yet"), "{empty}");
        said(with_waits(waits.clone(), json!({ "op": "wait", "topic": "orders", "key": "user-1" })));
        let text = said(with_waits(waits.clone(), json!({ "op": "waited" })));
        assert!(text.contains("Kafka waits (1):") && text.contains("#w-1 topic `orders`"), "{text}");
        assert!(text.contains("still waiting, up to 30 s"), "{text}");
    }

    #[test]
    fn waited_that_is_still_waiting_after_its_limit_goes_on() {
        let waits = Arc::new(WaitsFake::default());
        said(with_waits(waits.clone(), json!({ "op": "wait", "topic": "orders" })));
        let text = said(with_waits(waits.clone(), json!({ "op": "waited", "id": "w-1", "waitSeconds": 0 })));
        assert!(text.contains("Wait #w-1 is still waiting"), "{text}");
        assert!(text.contains("you will be woken when it ends"), "{text}");
        assert!(waits.read.lock().unwrap().is_empty(), "not read: the end has not come");
    }

    /// `waitSeconds` holds the turn until the wait ends — and not past what
    /// the user typed or the turn's stop button, as `readOutput` does not.
    #[test]
    fn waited_stops_waiting_at_its_limit_a_note_or_a_stop() {
        use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
        let started = std::time::Instant::now();
        let waits = Arc::new(WaitsFake::default());
        said(with_waits(waits.clone(), json!({ "op": "wait", "topic": "orders" })));

        // A wait that ends while the tool looks at it: the answer is the end.
        *waits.pending.lock().unwrap() = 3;
        *waits.ends.lock().unwrap() = Some(WaitOutcome::TimedOut);
        let text = said(with_waits(waits.clone(), json!({ "op": "waited", "id": "w-1", "waitSeconds": 10 })));
        assert!(text.contains("ended with nothing"), "{text}");
        assert!(started.elapsed() < std::time::Duration::from_secs(5), "it ended long before its limit");

        // The next waits do not end of themselves: a note typed while the
        // tool waits ends one at once.
        *waits.ends.lock().unwrap() = None;
        for (_, seen) in waits.seen.lock().unwrap().iter_mut() {
            seen.outcome = None;
        }
        let typed = Arc::new(AtomicU64::new(0));
        let marker = Arc::clone(&typed);
        let typist = std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(150));
            marker.fetch_add(1, Ordering::SeqCst);
        });
        let counter = Arc::clone(&typed);
        let notes_typed: &dyn Fn() -> u64 = &move || counter.load(Ordering::SeqCst);
        let fake = Arc::new(servers());
        let deps = ToolDeps { kafka: Some(fake), kafka_waits: Some(waits.clone()), chat: Some("c1"), notes_typed: Some(notes_typed), ..ToolDeps::default() };
        let began = std::time::Instant::now();
        let text = said(kafka(&serde_json::from_value(json!({ "op": "waited", "id": "w-1", "waitSeconds": 20 })).unwrap(), &deps));
        typist.join().unwrap();
        assert!(text.contains("still waiting"), "{text}");
        assert!(began.elapsed() < std::time::Duration::from_secs(5), "the note ended the wait: {:?}", began.elapsed());

        // And the turn's stop button does the same.
        let stop = Arc::new(AtomicBool::new(false));
        let flag = Arc::clone(&stop);
        let stopper = std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(150));
            flag.store(true, Ordering::SeqCst);
        });
        let cancelled: &dyn Fn() -> bool = &move || stop.load(Ordering::SeqCst);
        let deps = ToolDeps { kafka: Some(Arc::new(servers())), kafka_waits: Some(waits.clone()), chat: Some("c1"), cancelled: Some(cancelled), ..ToolDeps::default() };
        let began = std::time::Instant::now();
        let text = said(kafka(&serde_json::from_value(json!({ "op": "waited", "id": "w-1", "waitSeconds": 20 })).unwrap(), &deps));
        stopper.join().unwrap();
        assert!(text.contains("still waiting"), "{text}");
        assert!(began.elapsed() < std::time::Duration::from_secs(5), "the stop ended the wait: {:?}", began.elapsed());
    }

    /// A cluster refuses a read by its own rights, and what the broker said is
    /// what the model reads — the app knows nothing of the account's grants.
    #[test]
    fn what_the_broker_refuses_is_said_in_its_own_words() {
        let fake = Fake { failed: Some(KafkaError::Broker("TOPIC_AUTHORIZATION_FAILED".into())), ..servers() };
        let error = run(fake, json!({ "op": "read", "topic": "orders" })).0.unwrap_err().to_string();
        assert_eq!(error, "TOPIC_AUTHORIZATION_FAILED");
    }
}

//! `kafkaProduce` — the agent's one way of writing to Kafka (`docs/83-kafka.md`,
//! K-11): one record into a topic of a connection the user opened to the
//! agent. The value is UTF-8 text — nothing here knows a schema (decision 2),
//! so a protobuf payload cannot be assembled.
//!
//! A connection marked "read-only" refuses before the broker is asked: the flag
//! is the user's promise about that cluster, not an error of rights. A record
//! is all this tool can do — an argument that would create or delete a topic,
//! or change a config, is not a field it knows (`deny_unknown_fields`) and is
//! refused before the broker, as `$out` is refused by `mongo`.

use serde_json::json;

use crate::domain::pages::kafka::{ConnectionView, KafkaError, ProduceSpec};
use crate::domain::llm::llm::LlmToolDefinition;
use crate::domain::chat::tools::{KafkaProduceArgs, ToolDeps, ToolError, ToolResult};

use super::kafka::{missing, pick_connection};

pub fn kafka_produce(args: &KafkaProduceArgs, deps: &ToolDeps) -> Result<ToolResult, ToolError> {
    let servers = deps.kafka.as_deref().ok_or(KafkaError::NoneOpen)?;
    let open: Vec<ConnectionView> = servers.connections()?.into_iter().filter(|c| c.agent).collect();
    if open.is_empty() {
        return Err(KafkaError::NoneOpen.into());
    }
    let connection = pick_connection(&open, args.connection.as_deref(), "kafkaProduce", "kafkaProduce")?;
    let topic = args.topic.as_deref().map(str::trim).filter(|t| !t.is_empty()).ok_or_else(|| missing("kafkaProduce", "kafkaProduce", "topic"))?;
    // The user's own promise about this cluster: refused here, before the broker hears of it.
    if connection.read_only {
        return Err(KafkaError::ReadOnly(connection.name.clone()).into());
    }
    let headers: Vec<(String, String)> = args
        .headers
        .clone()
        .unwrap_or_default()
        .into_iter()
        .filter(|(name, _)| !name.trim().is_empty())
        .collect();
    let spec = ProduceSpec {
        topic: topic.to_string(),
        partition: args.partition,
        key: args.key.as_deref().map(str::trim).filter(|key| !key.is_empty()).map(str::to_string),
        headers,
        value: args.value.clone().unwrap_or_default(),
    };
    let written = servers.produce(&connection.id, spec)?;
    Ok(ToolResult::KafkaProduce {
        text: format!(
            "Sent one record to \"{topic}\" on {}: partition {}, offset {}. The record is there to read back with the kafka tool, op `read` from offset {} on partition {}.",
            connection.name, written.partition, written.offset, written.offset, written.partition
        ),
        summary: format!("partition {} · offset {}", written.partition, written.offset),
    })
}

pub(super) fn definition() -> LlmToolDefinition {
    LlmToolDefinition {
        name: "kafkaProduce".to_string(),
        description: "Sends one record into a topic of a Kafka cluster the user opened to you on the Kafka page — by \
            the connection's name, and only the connections marked open to you. The value is UTF-8 text (a JSON \
            document is sent as its text); nothing here assembles protobuf or Avro. `headers` are [name, value] \
            pairs, `partition` is left out to let the producer's partitioner choose. A connection the user marked \
            read-only refuses before the broker is asked, and nothing here creates or deletes a topic or changes a \
            config. The answer names the partition and the offset the record landed at; the user approves every send \
            unless they allowed this tool."
            .to_string(),
        parameters: json!({
            "type": "object",
            "properties": {
                "connection": { "type": ["string", "null"], "description": "The connection's name, as the user gave it. May be left out when only one is open to you." },
                "topic": { "type": "string", "description": "The topic to send into." },
                "partition": { "type": ["integer", "null"], "description": "Which partition; absent lets the producer's partitioner choose." },
                "key": { "type": ["string", "null"], "description": "The record's key, as text; absent is a record with no key." },
                "value": { "type": ["string", "null"], "description": "The record's value, as UTF-8 text. May be empty." },
                "headers": { "type": ["array", "null"], "items": { "type": "array", "items": { "type": "string" }, "minItems": 2, "maxItems": 2 }, "description": "Headers, as [name, value] pairs." }
            },
            "required": ["topic"],
            "additionalProperties": false
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::pages::kafka::{KafkaServers, MessagePage, Produced, ReadSpec, ScanPage, ScanSpec, TopicDetail, TopicList};
    use crate::domain::chat::tools::ToolName;
    use std::sync::{Arc, Mutex};

    /// A broker the tool is tested against: what was sent, and what it answers.
    #[derive(Default)]
    struct Fake {
        connections: Vec<ConnectionView>,
        sent: Mutex<Vec<(String, ProduceSpec)>>,
        refuse: Option<KafkaError>,
    }

    impl KafkaServers for Fake {
        fn connections(&self) -> Result<Vec<ConnectionView>, KafkaError> {
            Ok(self.connections.clone())
        }
        fn topics(&self, _: &str, _: Option<&str>, _: usize) -> Result<TopicList, KafkaError> {
            unreachable!("produce asks nobody about topics")
        }
        fn topic(&self, _: &str, _: &str) -> Result<TopicDetail, KafkaError> {
            unreachable!("produce asks nobody about topics")
        }
        fn messages(&self, _: &str, _: ReadSpec) -> Result<MessagePage, KafkaError> {
            unreachable!("produce reads nothing")
        }
        fn scan(&self, _: &str, _: ScanSpec) -> Result<ScanPage, KafkaError> {
            unreachable!("produce reads nothing")
        }
        fn produce(&self, connection: &str, spec: ProduceSpec) -> Result<Produced, KafkaError> {
            self.sent.lock().unwrap().push((connection.to_string(), spec));
            match &self.refuse {
                Some(error) => Err(error.clone()),
                None => Ok(Produced { partition: 0, offset: 812 }),
            }
        }
    }

    fn view(id: &str, name: &str, agent: bool, read_only: bool) -> ConnectionView {
        ConnectionView {
            id: id.into(),
            name: name.into(),
            brokers: format!("{id}:9092"),
            tls: false,
            ca_file: None,
            login: None,
            has_password: false,
            read_only,
            agent,
        }
    }

    /// Local open to the agent and writable; Prod open but read-only; Staging closed.
    fn servers() -> Fake {
        Fake {
            connections: vec![view("c1", "Local", true, false), view("c2", "Prod", true, true), view("c3", "Staging", false, false)],
            ..Fake::default()
        }
    }

    fn run(fake: Fake, args: serde_json::Value) -> (Result<ToolResult, ToolError>, Vec<(String, ProduceSpec)>) {
        let fake = Arc::new(fake);
        let deps = ToolDeps { kafka: Some(fake.clone()), ..ToolDeps::default() };
        let parsed: Result<KafkaProduceArgs, _> = serde_json::from_value(args);
        let result = match parsed {
            Ok(args) => kafka_produce(&args, &deps),
            Err(error) => Err(ToolError::InvalidArguments { tool: "kafkaProduce".into(), reason: error.to_string() }),
        };
        let sent = fake.sent.lock().unwrap().clone();
        (result, sent)
    }

    #[test]
    fn a_record_is_sent_and_the_answer_names_where_it_landed() {
        let (result, sent) = run(servers(), json!({ "connection": "Local", "topic": "orders", "key": "K-1", "value": "hello", "headers": [["source", "agent"], ["", "dropped"]] }));
        let Ok(ToolResult::KafkaProduce { text, summary }) = result else {
            panic!("{result:?}");
        };
        assert!(text.contains("Sent one record to \"orders\" on Local: partition 0, offset 812"), "{text}");
        assert!(text.contains("op `read` from offset 812 on partition 0"), "{text}");
        assert_eq!(summary, "partition 0 · offset 812");
        assert_eq!(sent.len(), 1);
        assert_eq!(sent[0].0, "c1", "the open connection's id, not its name");
        assert_eq!(sent[0].1.topic, "orders");
        assert_eq!(sent[0].1.partition, None, "no partition is the partitioner's choice");
        assert_eq!(sent[0].1.key.as_deref(), Some("K-1"));
        assert_eq!(sent[0].1.value, "hello");
        assert_eq!(sent[0].1.headers, vec![("source".to_string(), "agent".to_string())], "a header with no name is not sent");

        // An empty value is a record too, with a partition asked for.
        let (result, sent) = run(servers(), json!({ "connection": "Local", "topic": "orders", "partition": 2 }));
        assert!(matches!(result, Ok(ToolResult::KafkaProduce { .. })), "{result:?}");
        assert_eq!(sent[0].1.value, "");
        assert_eq!(sent[0].1.partition, Some(2));
    }

    #[test]
    fn a_read_only_connection_is_refused_before_the_broker_is_asked() {
        let (result, sent) = run(servers(), json!({ "connection": "prod", "topic": "orders", "value": "x" }));
        let error = result.unwrap_err();
        // The connection is named by the user's spelling, and the flag with it.
        assert!(error.to_string().contains("read-only"), "{error}");
        assert!(sent.is_empty(), "the broker heard nothing");
    }

    #[test]
    fn creating_or_deleting_a_topic_is_an_argument_this_tool_does_not_know() {
        // Every one names a writable connection, so the only thing that can
        // refuse it is the field itself — not a missing connection.
        for (args, field) in [
            (json!({ "connection": "Local", "topic": "orders", "value": "x", "create": true }), "create"),
            (json!({ "connection": "Local", "topic": "orders", "deleteTopic": true }), "deleteTopic"),
            (json!({ "connection": "Local", "op": "delete", "topic": "orders" }), "op"),
            (json!({ "connection": "Local", "topic": "orders", "configs": { "retention.ms": "1" } }), "configs"),
        ] {
            let (result, sent) = run(servers(), args.clone());
            let Err(ToolError::InvalidArguments { tool, reason }) = result else {
                panic!("{args} was not refused: {result:?}");
            };
            assert_eq!(tool, "kafkaProduce");
            assert!(reason.contains("unknown field") && reason.contains(field), "{args}: {reason}");
            assert!(sent.is_empty(), "{args}: the broker heard nothing");
        }
    }

    #[test]
    fn only_a_connection_open_to_the_agent_is_seen_and_a_closed_one_is_refused_by_name() {
        let (result, sent) = run(servers(), json!({ "topic": "orders", "connection": "Staging", "value": "x" }));
        let error = result.unwrap_err().to_string();
        assert!(error.contains("no connection named \"Staging\" is open to the agent"), "{error}");
        assert!(error.contains("Local") && error.contains("Prod"), "the open ones are named: {error}");
        assert!(sent.is_empty());

        // Two open connections: one must be named.
        let fake = Fake { connections: vec![view("c1", "Local", true, false), view("c2", "Backup", true, false)], ..Fake::default() };
        let (result, _) = run(fake, json!({ "topic": "orders", "value": "x" }));
        let error = result.unwrap_err().to_string();
        assert!(error.contains("kafkaProduce needs `connection`, one of \"Local\", \"Backup\""), "{error}");

        // No connection opened: the tools are not offered, and a call says why.
        let (result, _) = run(Fake { connections: vec![view("c3", "Staging", false, false)], ..Fake::default() }, json!({ "topic": "orders" }));
        let error = result.unwrap_err().to_string();
        assert!(error.contains("no Kafka connection is open to the agent"), "{error}");
    }

    #[test]
    fn a_topic_is_needed_and_a_broker_refusal_is_read_as_it_was_said() {
        let (result, sent) = run(servers(), json!({ "connection": "Local", "value": "x" }));
        let error = result.unwrap_err().to_string();
        assert!(error.contains("kafkaProduce needs `topic`"), "{error}");
        assert!(sent.is_empty());
        let (result, sent) = run(servers(), json!({ "connection": "Local", "topic": "  ", "value": "x" }));
        let error = result.unwrap_err().to_string();
        assert!(error.contains("needs `topic`"), "{error}");
        assert!(sent.is_empty());

        let fake = Fake { refuse: Some(KafkaError::Broker("UNKNOWN_TOPIC_OR_PARTITION".into())), ..servers() };
        let error = run(fake, json!({ "connection": "Local", "topic": "nope", "value": "x" })).0.unwrap_err().to_string();
        assert_eq!(error, "UNKNOWN_TOPIC_OR_PARTITION");
    }

    #[test]
    fn it_is_a_mutating_tool_offered_in_agent_and_the_assistant_but_not_in_plan_or_ask() {
        assert!(ToolName::KafkaProduce.is_mutating());
        assert!(!ToolName::KafkaProduce.runs_alongside());
        assert!(!ToolName::KafkaProduce.rewind_sees(), "a cluster is beyond the folder's rewind");
        use crate::domain::chat::conversation_mode::{offers, ConversationMode};
        assert!(offers(ConversationMode::Agent, ToolName::KafkaProduce));
        // The plan's "not in Plan and not in Ask": today those turns are the
        // Analyst mode, Review and the explore helper — none writes.
        for quiet in [ConversationMode::Analyst, ConversationMode::Review, ConversationMode::Explore] {
            assert!(!offers(quiet, ToolName::KafkaProduce), "{quiet:?} changes nothing");
        }
        use crate::domain::chat::chat_role::ChatRole;
        assert!(ChatRole::Assistant.tools().contains(&ToolName::KafkaProduce), "the assistant sends one record");
        for role in ChatRole::ALL.iter().filter(|role| **role != ChatRole::Assistant) {
            assert!(!role.tools().contains(&ToolName::KafkaProduce), "{}: nothing writes there", role.name());
        }
    }
}

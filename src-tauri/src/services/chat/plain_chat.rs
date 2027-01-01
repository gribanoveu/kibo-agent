//! One turn in Chat mode: the agent's own loop (`services::chat::llm_chat`) in a
//! chat's place — the role's prompt and tools, and no folder but the chat's
//! own for a role that works in one (`docs/21-kubernetes-mode.md`, K-1;
//! `docs/31-prototype-role.md`, P-1). Rounds, approval, a stop, retries and
//! the loop guard are the agent's; what a chat does not have — a shell,
//! skills, rules, hooks, MCP servers — is left empty.

use std::sync::Arc;
use std::time::Duration;

use crate::domain::chat::chat_role::ChatRole;
use crate::domain::pages::kube::{KubeApi, KubeChanges, KubeSetup, PinnedCluster};
use crate::domain::pages::runbooks::Runbook;
use crate::domain::pages::web_search::Web;

use crate::services::agents::ai_tools::parse::parse_tool_call;
use crate::services::agents::ai_tools::tools;
use crate::domain::chat::command_exec::Shell;
use crate::domain::agents::hooks::Hooks;
use crate::domain::llm::llm::{LlmMessage, LlmToolCall};
use crate::domain::agents::mcp::McpTools;
use crate::domain::chat::tool_call_log::ToolCallLogEntry;
use crate::domain::chat::tools::{ApprovalPolicy, ToolPreview, ToolScope};
use crate::domain::chat::turn::{ChatEventSink, ChatStreamOutcome, PendingApproval, SteeringNote, ToolCallDecision};
use crate::services::chat::llm_chat::{self, Place, Turn, TurnError};
use crate::services::chat::llm_session::LlmSession;

/// What a chat's turn runs with, handed over by the command layer.
pub struct ChatTurn<'a> {
    /// The chat's id: the chat a Kafka wait started in this turn wakes.
    pub chat_id: &'a str,
    pub session: &'a LlmSession,
    pub role: ChatRole,
    /// What the role is told of the user's cluster.
    pub kube: &'a KubeSetup,
    /// What its tools read that cluster through, when one is pinned.
    pub cluster: Option<&'a dyn KubeApi>,
    /// Where a change to it is recorded before it is made.
    pub changes: Option<&'a dyn KubeChanges>,
    /// The runbooks the role is told of and may read.
    pub runbooks: &'a [Runbook],
    /// The web, while web search is on.
    pub web: Option<&'a Web>,
    /// The chat's own folder, for a role that works in one.
    pub scope: Option<&'a ToolScope>,
    pub approval: &'a ApprovalPolicy,
    pub events: &'a ChatEventSink,
    pub cancelled: &'a (dyn Fn() -> bool + Sync),
    pub log_call: Arc<dyn Fn(ToolCallLogEntry) + Send + Sync>,
    /// The board the Assistant's `board` keeps cards on.
    pub board: Option<std::sync::Arc<dyn crate::domain::pages::board::TaskBoard>>,
    pub calendar: Option<crate::domain::pages::calendar::CalendarReader>,
    pub mail: Option<crate::domain::pages::mail::ModelMailReader>,
    /// The MongoDB servers `mongo` reads, while that feature is on.
    pub mongo: Option<std::sync::Arc<dyn crate::domain::pages::mongo::MongoServers>>,
    /// The Kafka connections `kafka` reads, while that feature is on.
    pub kafka: Option<std::sync::Arc<dyn crate::domain::pages::kafka::KafkaServers>>,
    /// The Kafka waits `kafka` starts, while that feature is on.
    pub kafka_waits: Option<std::sync::Arc<dyn crate::domain::pages::kafka::KafkaWaiters>>,
    /// The environments the `http*` tools reach, while that feature is on.
    pub http: Option<std::sync::Arc<dyn crate::domain::pages::http_client::HttpStands>>,
    /// DeepSeek's search and page reader, while that feature is on.
    pub deepseek: Option<Web>,
    /// The features the user has on.
    pub features: crate::domain::ui::features::Features,
}

/// Deletes any chat, the agent's or Chat mode's: its row and its runs' record,
/// and with it a Prototype chat's folder and a folderless chat's session folder,
/// and its HTTP script drafts. What it left running is stopped first: no tab would list it any
/// more, and a stop saved after the delete would bring a row back.
pub fn delete_chat(id: &str, processes: &crate::infra::process::background::Processes) -> Result<(), crate::domain::pages::prototype::PrototypeError> {
    processes.stop_chat(id);
    crate::infra::stores::chat_store::delete(id)?;
    // A drafts file that does not open keeps no chat from being deleted: what it holds
    // runs nowhere, and the newest 200 push the rest out.
    if let Err(e) = crate::services::pages::http_client::forget_drafts_of(&[id.to_string()]) {
        eprintln!("http: the drafts of a deleted chat are kept: {e}");
    }
    // Only `<agent-chats>/<chat_id>` built from the id, never the row's
    // `workspace` string — a chat's own session folder goes, an outside folder
    // named in a row never does.
    if let Err(e) = crate::infra::stores::agent_chat_dir::remove(id) {
        eprintln!("agent-chats: the folder of a deleted chat is kept: {e}");
    }
    crate::infra::prototype::prototype_store::remove(id)
}

/// A fresh turn on `messages`, the whole conversation so far.
pub fn start(chat: &ChatTurn, messages: Vec<LlmMessage>) -> Result<ChatStreamOutcome, TurnError> {
    in_place(chat, |turn| llm_chat::stream(turn, messages, Vec::new()))
}

/// Continues a turn that paused on the approval card.
pub fn resume(
    chat: &ChatTurn,
    checkpoint: PendingApproval,
    decisions: Vec<ToolCallDecision>,
) -> Result<ChatStreamOutcome, TurnError> {
    in_place(chat, |turn| llm_chat::resume(turn, checkpoint, decisions))
}

/// What the calls of a paused round would do, for the approval card — one
/// answer per call, in order. A chat's card shows changes to a cluster: where,
/// and from what to what. Nothing here changes anything.
pub fn preview(kube: &KubeSetup, cluster: Option<&dyn KubeApi>, calls: &[LlmToolCall]) -> Vec<ToolPreview> {
    let pinned = match (kube, cluster) {
        (KubeSetup::Pinned(target), Some(api)) => Some(PinnedCluster {
            api,
            namespace: &target.namespace,
            kubeconfig: &target.config.name,
            context: &target.context,
            writes: target.writes,
            production: target.config.production,
            // A preview records nothing, and must not be able to.
            changes: None,
        }),
        _ => None,
    };
    calls
        .iter()
        .map(|call| match parse_tool_call(call) {
            Ok(crate::domain::chat::tools::ToolCall::HttpSend(args)) => tools::http_send::preview(&args),
            Ok(crate::domain::chat::tools::ToolCall::HttpSaveRequest(args)) => tools::http_save_request::preview(&args),
            Ok(parsed) => tools::cluster::preview(pinned, &parsed),
            Err(e) => ToolPreview::Failed { reason: e.to_string() },
        })
        .collect()
}

fn in_place<T>(chat: &ChatTurn, run: impl FnOnce(&Turn) -> T) -> T {
    let sleep = |delay: Duration| std::thread::sleep(delay);
    // ponytail: no steering — the chat's box is disabled while a turn runs;
    // the agent's queue when a role's turns get long enough to want it.
    let take_steering = Vec::<SteeringNote>::new;
    let no_keep = || {};
    let shell = Shell::default();
    let mcp = McpTools::default();
    let hooks = Hooks::default();
    let turn = Turn {
        events: chat.events,
        chat_id: chat.chat_id,
        session: chat.session,
        place: Place::Chat {
            role: chat.role,
            kube: chat.kube,
            cluster: chat.cluster,
            changes: chat.changes,
            runbooks: chat.runbooks,
            web: chat.web,
            scope: chat.scope,
        },
        approval: chat.approval,
        approval_now: None,
        cancelled: chat.cancelled,
        sleep: &sleep,
        shell: &shell,
        shell_described: "",
        take_steering: &take_steering,
        notes_typed: &|| 0,
        keep_steering: &no_keep,
        search: None,
        skills: &[],
        rules: &[],
        frozen: None,
        log_call: Arc::clone(&chat.log_call),
        count_round: Arc::new(crate::infra::stores::daily_metrics::record_round),
        plan: None,
        worktree_of: None,
        chat_head: None,
        mcp: &mcp,
        hooks: &hooks,
        processes: None,
        terminals: None,
        review: None,
        agents: None,
        questions: None,
        board: chat.board.clone(),
        calendar: chat.calendar.clone(),
        mail: chat.mail.clone(),
        mongo: chat.mongo.clone(),
        kafka: chat.kafka.clone(),
        kafka_waits: chat.kafka_waits.clone(),
        http: chat.http.clone(),
        // A chat has no folder, so no branch to read a pull request of.
        pull_requests: None,
        deepseek: chat.deepseek.clone(),
        features: chat.features.clone(),
        fork: false,
        background: None,
        markers: None,
        journal: None,
    };
    run(&turn)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::llm::llm::{
        ChatRequest, ChatResponse, ChatStreamResult, LlmError, LlmModelInfo, LlmProvider, LlmRole, LlmToolCall,
    };
    use crate::domain::pages::kube::{Access, KubeChange, KubeError, KubeKind, KubeTarget, ListPage, ListQuery, LogQuery, Reach};
    use crate::domain::chat::turn::{ChatEventPayload, ChatTurnEvent};
    use crate::domain::chat::tools::ToolScope;
    use std::collections::VecDeque;
    use std::sync::{Arc, Mutex};

    /// Answers each round with the next scripted reply, text in two deltas, and
    /// records what it was asked.
    struct Script {
        replies: Mutex<VecDeque<ChatStreamResult>>,
        asked: Mutex<Vec<ChatRequest>>,
    }

    impl LlmProvider for Script {
        fn chat(&self, _: ChatRequest) -> Result<ChatResponse, LlmError> {
            unreachable!("a chat turn is streamed")
        }

        fn chat_stream(
            &self,
            request: ChatRequest,
            on_event: &dyn Fn(crate::domain::llm::llm::StreamEvent),
            _: &dyn Fn() -> bool,
        ) -> Result<ChatStreamResult, LlmError> {
            self.asked.lock().unwrap().push(request);
            let reply = self.replies.lock().unwrap().pop_front().expect("a reply left in the script");
            let (head, tail) = reply.text.split_at(reply.text.len() / 2);
            on_event(crate::domain::llm::llm::StreamEvent::Text(head));
            on_event(crate::domain::llm::llm::StreamEvent::Text(tail));
            Ok(reply)
        }

        fn list_models(&self) -> Result<Vec<LlmModelInfo>, LlmError> {
            unreachable!("a chat turn never lists models")
        }
    }

    fn said(text: &str) -> ChatStreamResult {
        ChatStreamResult { text: text.to_string(), ..Default::default() }
    }

    fn calls(name: &str, arguments: &str) -> ChatStreamResult {
        ChatStreamResult {
            tool_calls: vec![LlmToolCall { id: "c1".into(), name: name.into(), arguments: arguments.into() }],
            ..said("")
        }
    }

    struct Chat {
        session: LlmSession,
        script: Arc<Script>,
        kube: KubeSetup,
        cluster: Option<Arc<dyn KubeApi>>,
        changes: Option<Arc<Kept>>,
        runbooks: Vec<Runbook>,
        web: Option<Web>,
        scope: Option<ToolScope>,
        approval: ApprovalPolicy,
        seen: Arc<Mutex<Vec<ChatTurnEvent>>>,
        board: Option<Arc<dyn crate::domain::pages::board::TaskBoard>>,
        calendar: Option<crate::domain::pages::calendar::CalendarReader>,
        mail: Option<crate::domain::pages::mail::ModelMailReader>,
        mongo: Option<Arc<dyn crate::domain::pages::mongo::MongoServers>>,
        kafka: Option<Arc<dyn crate::domain::pages::kafka::KafkaServers>>,
        kafka_waits: Option<Arc<dyn crate::domain::pages::kafka::KafkaWaiters>>,
        http: Option<Arc<dyn crate::domain::pages::http_client::HttpStands>>,
        features: crate::domain::ui::features::Features,
    }

    fn chat(replies: Vec<ChatStreamResult>, language: Option<&'static str>) -> Chat {
        let script = Arc::new(Script { replies: Mutex::new(replies.into()), asked: Mutex::default() });
        Chat {
            session: LlmSession {
                provider: script.clone(),
                provider_id: "test".to_string(),
                model: "m".to_string(),
                debug_logging: false,
                context_limit: None,
                reply_language: language,
                agent_prompt: Default::default(),
                notes_language: None,
                limits: Default::default(),
            },
            script,
            kube: KubeSetup::NotSet,
            cluster: None,
            changes: None,
            runbooks: crate::domain::pages::runbooks::merged(crate::domain::pages::runbooks::Shelf::Kubernetes, Vec::new()),
            web: None,
            scope: None,
            approval: ApprovalPolicy::default(),
            seen: Arc::default(),
            board: None,
            calendar: None,
            mail: None,
            mongo: None,
            kafka: None,
            kafka_waits: None,
            http: None,
            features: Default::default(),
        }
    }

    impl Chat {
        fn run<T>(&self, role: ChatRole, cancelled: bool, f: impl FnOnce(&ChatTurn) -> T) -> T {
            let seen = self.seen.clone();
            let events: ChatEventSink = Arc::new(move |event| seen.lock().unwrap().push(event));
            let stop = move || cancelled;
            let log = |_: ToolCallLogEntry| {};
            f(&ChatTurn {
                chat_id: "kit",
                session: &self.session,
                role,
                kube: &self.kube,
                cluster: self.cluster.as_deref(),
                changes: self.changes.as_deref().map(|kept| kept as &dyn KubeChanges),
                runbooks: &self.runbooks,
                web: self.web.as_ref(),
                scope: self.scope.as_ref(),
                approval: &self.approval,
                events: &events,
                cancelled: &stop,
                log_call: Arc::new(log),
                board: self.board.clone(),
                calendar: self.calendar.clone(),
                mail: self.mail.clone(),
                mongo: self.mongo.clone(),
                kafka: self.kafka.clone(),
                kafka_waits: self.kafka_waits.clone(),
                http: self.http.clone(),
                deepseek: None,
                features: self.features.clone(),
            })
        }

        fn start(&self, role: ChatRole, messages: Vec<LlmMessage>) -> ChatStreamOutcome {
            self.run(role, false, |turn| start(turn, messages)).unwrap()
        }

        fn asked(&self) -> Vec<ChatRequest> {
            self.script.asked.lock().unwrap().clone()
        }
    }

    fn done(outcome: ChatStreamOutcome) -> crate::domain::chat::turn::ChatDone {
        match outcome {
            ChatStreamOutcome::Done(done) => done,
            other => panic!("the turn did not finish: {other:?}"),
        }
    }

    /// The last tool result the model was given.
    fn tool_result(history: &[LlmMessage]) -> String {
        history.iter().rev().find(|m| m.role == LlmRole::Tool).and_then(|m| m.content.clone()).unwrap_or_default()
    }

    #[test]
    fn mail_tools_have_their_own_gate_and_list_only_headers() {
        use crate::domain::pages::mail::{ModelInbox, ModelMessage};
        use crate::domain::ui::features::{Feature, Features};
        for allowed in [false, true] {
            for (name, args) in [("mailInbox", r#"{"query":"aleX","unreadOnly":true}"#), ("mailRead", r#"{"id":"one"}"#)] {
                let mut chat = chat(vec![calls(name, args), said("ok")], None);
                chat.features = Features::only(Feature::Mail).with_mail_access(allowed);
                chat.mail = Some(Arc::new(move |_| {
                    assert!(allowed);
                    Ok(Arc::new(ModelInbox {
                        partial: true,
                        messages: vec![ModelMessage {
                            conversation: None,
                            id:"one".into(), subject:"Agenda".into(), sender:"Alex".into(),
                            received: 1800000000000, read:Some(false), text:"private body".into(), truncated:true,
                        }],
                    }))
                }));
                let done = done(chat.start(ChatRole::Assistant, vec![LlmMessage::user("My inbox")]));
                assert_eq!(chat.asked()[0].tools.iter().any(|t| t.name == name), allowed);
                let result = tool_result(&done.history);
                if !allowed {
                    assert!(result.contains("Mail settings"), "{result}");
                } else if name == "mailInbox" {
                    assert!(result.contains("Agenda") && result.contains("partial"), "{result}");
                    assert!(!result.contains("private body"));
                } else {
                    assert!(result.contains("private body") && result.contains("truncated"), "{result}");
                }
            }
        }
    }

    #[test]
    fn mailbox_search_keeps_body_matches_and_never_exposes_server_ids() {
        use crate::domain::pages::mail::{ModelInbox, ModelMailQuery, ModelMessage};
        use crate::domain::ui::features::{Feature, Features};
        let mut chat = chat(vec![
            calls("mailInbox", r#"{"query":"invoice","allFolders":true}"#),
            calls("mailRead", r#"{"id":"one","thread":true}"#),
            said("ok"),
        ], None);
        chat.features = Features::only(Feature::Mail).with_mail_access(true);
        chat.mail = Some(Arc::new(|query| {
            match query {
                ModelMailQuery::Search(q) => assert_eq!(q, "invoice"),
                ModelMailQuery::Listed(id) => assert_eq!(id, "one"),
                ModelMailQuery::Inbox => panic!("search is not the recent inbox"),
            }
            Ok(Arc::new(ModelInbox {
                partial: false,
                messages: ["one", "two"].into_iter().map(|id| ModelMessage {
                    id: id.into(), conversation: Some("private-conversation".into()),
                    subject: "Plan".into(), sender: "Alex".into(), received: 123000, read: Some(false),
                    text: format!("invoice {id}"), truncated: false,
                }).collect(),
            }))
        }));
        let done = done(chat.start(ChatRole::Assistant, vec![LlmMessage::user("Find the invoice thread")]));
        let results: Vec<_> = done.history.iter().filter(|m| m.role == LlmRole::Tool)
            .map(|m| m.content.as_deref().unwrap_or_default()).collect();
        assert_eq!(results.len(), 2);
        assert!(results[0].contains("Plan") && !results[0].contains("invoice"));
        assert!(results[1].contains("invoice one") && results[1].contains("invoice two"));
        assert!(results.iter().all(|text| !text.contains("private-conversation")));
    }

    #[test]
    fn calendar_day_is_off_by_default_and_only_returns_the_agenda_when_enabled() {
        use crate::domain::pages::calendar::{CalendarDay, Occurrence};
        for allowed in [false, true] {
            let mut chat = chat(vec![calls("calendarDay", r#"{"date":"2026-12-30"}"#), said("ok")], None);
            chat.features = chat.features.with_calendar_access(allowed);
            chat.calendar = Some(Arc::new(move |date| {
                assert!(allowed, "the gate must reject a remembered call before reading");
                assert_eq!(date.to_string(), "2026-12-30");
                Ok(CalendarDay {
                    connected: true,
                    incomplete: true,
                    events: vec![Occurrence {
                        join_url: Some("https://zoom.us/j/private".into()),
                        id: "private-id".into(),
                        version: "private-version".into(),
                        subject: "Planning".into(),
                        start: 1_798_632_000_000,
                        end: 1_798_635_600_000,
                        meeting: true,
                        eligible: true,
                        excluded: false,
                        all_day: false,
                        recurring: true,
                    }],
                    ..Default::default()
                })
            }));
            let done = done(chat.start(ChatRole::Assistant, vec![LlmMessage::user("My meetings on December 30?")]));
            assert_eq!(chat.asked()[0].tools.iter().any(|t| t.name == "calendarDay"), allowed);
            let result = tool_result(&done.history);
            if allowed {
                let agenda: serde_json::Value = serde_json::from_str(&result).unwrap();
                assert_eq!(agenda["events"][0]["title"], "Planning");
                assert_eq!(agenda["events"][0].as_object().unwrap().len(), 4);
                assert_eq!(agenda["incomplete"], true);
                assert_eq!(agenda["stale"], true);
                assert!(!result.contains("private"));
            } else {
                assert!(result.contains("Recording settings"), "{result}");
            }
        }
    }

    /// "Remind me to…" in the Assistant: the card is on the board, with no
    /// card asking first, and the model reads the board back.
    #[test]
    fn the_assistant_puts_a_reminder_on_the_board_without_asking() {
        let dir = crate::testing::temp_dir("plain-chat-board");
        let board = Arc::new(crate::infra::stores::board_store::Board::new(Some(dir), Arc::new(|_| {})));
        let mut chat = chat(
            vec![calls("board", r#"{"op":"add","title":"Заявка на память в wlbuh"}"#), said("Записал на доску.")],
            None,
        );
        chat.board = Some(board.clone());
        chat.features = crate::domain::ui::features::Features::from_settings(&[("board".to_string(), true)].into());
        let done = done(chat.start(ChatRole::Assistant, vec![LlmMessage::user("напомни создать заявку на память в wlbuh")]));

        let offered: Vec<String> = chat.asked()[0].tools.iter().map(|t| t.name.clone()).collect();
        // The raw manifest keeps DeepSeek's feature always on; an offer without a
        // DeepSeek provider is `features::enabled()`'s to drop (`deepseeks_tools_need_a_deepseek_provider`).
        assert_eq!(offered, ["deepseekSearch", "deepseekFetch", "board"]);
        assert_eq!(done.result.text, "Записал на доску.");
        let cards = crate::domain::pages::board::TaskBoard::cards(board.as_ref()).unwrap();
        assert_eq!(cards.iter().map(|c| c.title.as_str()).collect::<Vec<_>>(), ["Заявка на память в wlbuh"]);
        assert!(tool_result(&done.history).contains("T1 Заявка на память в wlbuh"), "{}", tool_result(&done.history));
    }

    /// DeepSeek's two tools are offered only while a DeepSeek provider with a
    /// key is set up; called from memory without one, they say what to add,
    /// not that the user keeps them.
    #[test]
    fn deepseeks_tools_need_a_deepseek_provider() {
        crate::testing::with_app_dir("plain-chat-deepseek", || {
            let mut open = chat(vec![said("Хорошо.")], None);
            open.features = crate::services::pages::features::enabled();
            open.start(ChatRole::Assistant, vec![LlmMessage::user("найди")]);
            let offered: Vec<String> = open.asked()[0].tools.iter().map(|t| t.name.clone()).collect();
            assert!(!offered.iter().any(|name| name == "deepseekSearch"), "{offered:?}");

            let mut asking = chat(vec![calls("deepseekSearch", r#"{"query":"x"}"#), said("Не могу искать.")], None);
            asking.features = crate::services::pages::features::enabled();
            let done = done(asking.start(ChatRole::Assistant, vec![LlmMessage::user("найди")]));
            let result = tool_result(&done.history);
            assert!(result.contains("no DeepSeek provider"), "{result}");
            assert!(!result.contains("Catalog"), "not the kept-tools line: {result}");
        });
    }

    /// The API role with the HTTP client on: offered it from the first step, as a
    /// chat has no `toolSearch`, and the stand answers with no card asking first.
    #[test]
    fn the_api_role_reads_a_stand_while_the_feature_is_on() {
        let mut chat = chat(vec![calls("httpSend", r#"{"request":"r1"}"#), said("It answers.")], None);
        chat.features = crate::domain::ui::features::Features::from_settings(&[("http-client".to_string(), true)].into());
        chat.http = Some(crate::services::agents::ai_tools::tools::http_send::tests::answering());
        let done = done(chat.start(ChatRole::Api, vec![LlmMessage::user("стенд жив?")]));

        let offered: Vec<String> = chat.asked()[0].tools.iter().map(|t| t.name.clone()).collect();
        assert_eq!(offered, ["httpEnvironment", "httpSend", "httpReadRequest", "httpSaveRequest", "httpDraftScript"]);
        assert!(tool_result(&done.history).starts_with("GET {{baseUrl}}/orders/1 → 200"), "{}", tool_result(&done.history));
    }

    /// The board turned off since: a call from memory is refused before it
    /// runs, and the model is told where the user turns it back on.
    #[test]
    fn a_board_call_while_the_feature_is_off_is_refused_and_says_where_to_turn_it_on() {
        let dir = crate::testing::temp_dir("plain-chat-board-off");
        let board = Arc::new(crate::infra::stores::board_store::Board::new(Some(dir.clone()), Arc::new(|_| {})));
        let mut chat = chat(vec![calls("board", r#"{"op":"add","title":"x"}"#), said("Доска выключена.")], None);
        chat.board = Some(board);
        let done = done(chat.start(ChatRole::Assistant, vec![LlmMessage::user("напомни")]));

        let result = tool_result(&done.history);
        assert!(result.contains("turned off") && result.contains("Catalog"), "{result}");
        assert!(!dir.join("board.db").exists(), "nothing was written");
    }

    /// A feature's tools kept from the model: not offered, and a call from
    /// memory is told where they are given back, not to turn on what is on.
    #[test]
    fn a_kept_call_is_refused_and_says_where_to_give_its_tools_back() {
        let mut chat = chat(vec![calls("mongo", r#"{"op":"collections"}"#), said("No mongo here.")], None);
        let kept = crate::domain::ui::settings::OptOut { disabled: vec!["mongodb".to_string()] };
        chat.features = crate::domain::ui::features::Features::from_settings(&[("mongodb".to_string(), true)].into()).without_tools_of(&kept);
        let done = done(chat.start(ChatRole::Assistant, vec![LlmMessage::user("что в базе?")]));

        let offered: Vec<String> = chat.asked()[0].tools.iter().map(|t| t.name.clone()).collect();
        assert!(!offered.iter().any(|name| name == "mongo"), "{offered:?}");
        let result = tool_result(&done.history);
        assert!(result.contains("panel on the Catalog page") && !result.contains("turned off"), "{result}");
    }

    /// The meter is the estimate of what a turn sends: the role's prompt, its
    /// tools and the conversation, no more and no less.
    #[test]
    fn the_meter_counts_what_a_chat_turn_sends() {
        let mut chat = chat(Vec::new(), Some("French"));
        let history = vec![LlmMessage::user("how many pods are running?")];
        for (&role, web) in ChatRole::ALL.iter().flat_map(|role| [(role, false), (role, true)]) {
            chat.web = web.then(|| Web::search_only(web_search(Vec::new()).0));
            let sent = chat.run(role, false, |c| in_place(c, |turn| llm_chat::estimate_request(turn, &history)));
            let frame = crate::services::chat::context_compaction::chat_request_frame(role, &chat.kube, &chat.runbooks, chat.session.reply_language, chat.web.is_some(), &chat.features);
            let usage = crate::services::chat::context_compaction::usage(&chat.session, frame, &history);
            assert_eq!(usage.total, sent, "{role:?}");
        }
    }

    #[test]
    fn the_role_speaks_first_the_conversation_follows_and_no_tool_is_offered() {
        let chat = chat(vec![said("hello")], Some("Russian"));
        let done = done(chat.start(ChatRole::Assistant, vec![LlmMessage::user("hi")]));

        assert_eq!(done.result.text, "hello");
        let asked = chat.asked();
        let messages = &asked[0].messages;
        assert_eq!(messages[0], LlmMessage::system(ChatRole::Assistant.prompt()));
        assert_eq!(messages[1], LlmMessage::system(crate::domain::agents::prompt::NO_WEB_SEARCH));
        assert_eq!(messages[2], LlmMessage::system("Reply in Russian. Think in English."));
        assert_eq!(messages[3], LlmMessage::system(format!("Today is {}.", llm_chat::today())));
        assert_eq!(messages[4], LlmMessage::user("hi"));
        assert!(asked[0].tools.is_empty(), "the board is off until the user turns it on");
        assert_eq!(done.history.last(), Some(&LlmMessage::assistant("hello")), "the answer closes the history");

        let deltas: Vec<String> = chat
            .seen
            .lock()
            .unwrap()
            .iter()
            .filter_map(|event| match &event.event {
                ChatEventPayload::Delta { delta } => Some(delta.clone()),
                _ => None,
            })
            .collect();
        // One event for the burst: the round coalesces text before it is sent
        // (`services/chat/llm_chat/round.rs`), so a chat's deltas are pieces of the
        // answer, not tokens.
        assert_eq!(deltas, ["hello"]);
    }

    /// Everything the role is told before the conversation, as one text.
    fn system_text(messages: &[LlmMessage]) -> String {
        let told = messages.iter().take_while(|m| m.role == LlmRole::System).filter_map(|m| m.content.clone());
        told.collect::<Vec<_>>().join("\n\n")
    }

    /// The second turn's request is the first's plus what was said since — the
    /// prefix a provider's prompt cache reuses. Anything rebuilt per turn (a
    /// date, a reordered note) would break it at the system prompt.
    #[test]
    fn a_second_turn_extends_the_first_request() {
        let chat = chat(vec![said("hello"), said("more")], Some("Russian"));
        let first = done(chat.start(ChatRole::Kubernetes, vec![LlmMessage::user("hi")])).history;
        chat.start(ChatRole::Kubernetes, [first, vec![LlmMessage::user("and?")]].concat());

        let asked = chat.asked();
        let (a, b) = (&asked[0].messages, &asked[1].messages);
        assert_eq!(&b[..a.len()], &a[..], "the second request does not start with the first");
        assert_eq!(asked[0].tools, asked[1].tools);
        let system = system_text(a);
        assert!(system.contains(&ChatRole::Kubernetes.setup_note(&chat.kube).unwrap()), "the setup was not told: {system}");
    }

    /// The prompt carries the runbooks' names, the tool their text: with no
    /// cluster and without a card.
    #[test]
    fn the_kubernetes_role_is_told_of_the_runbooks_and_reads_one_when_it_asks() {
        let mut chat = chat(vec![calls("kubeRunbook", r#"{"name":"quota"}"#), said("it is the quota")], None);
        chat.runbooks = crate::domain::pages::runbooks::merged(crate::domain::pages::runbooks::Shelf::Kubernetes, vec![crate::domain::pages::runbooks::parse(crate::domain::pages::runbooks::Shelf::Kubernetes, "quota", "Sign: pods are not created\nAsk the platform team.", true).unwrap()]);
        let done = done(chat.start(ChatRole::Kubernetes, vec![LlmMessage::user("no pods")]));

        let system = system_text(&chat.asked()[0].messages);
        assert!(system.contains("- quota (the user's) — pods are not created") && system.contains("- spring-boot — "), "{system}");
        assert!(!system.contains("Ask the platform team."), "a runbook's text is in the prompt");
        assert_eq!(tool_result(&done.history), "Sign: pods are not created\nAsk the platform team.");
        assert_eq!(done.result.text, "it is the quota");
    }

    /// The Prototype role hears its style guides, and a guide's text reaches
    /// the model only when it asks.
    #[test]
    fn the_prototype_role_is_told_of_the_guides_and_reads_one_when_it_asks() {
        let mut chat = chat(vec![calls("styleGuide", r#"{"name":"landing"}"#), said("landing it is")], None);
        chat.runbooks = crate::domain::pages::runbooks::merged(
            crate::domain::pages::runbooks::Shelf::Prototype,
            vec![crate::domain::pages::runbooks::parse(crate::domain::pages::runbooks::Shelf::Prototype, "landing", "# Landing\n\nWhen: our landing page\nAsk the design team.", true).unwrap()],
        );
        let done = done(chat.start(ChatRole::Prototype, vec![LlmMessage::user("make a landing")]));

        let system = system_text(&chat.asked()[0].messages);
        assert!(system.contains("- landing (the user's) — our landing page") && system.contains("with styleGuide"), "{system}");
        assert!(!system.contains("Ask the design team."), "a guide's text is in the prompt");
        let offered: Vec<String> = chat.asked()[0].tools.iter().map(|t| t.name.clone()).collect();
        assert!(offered.contains(&"styleGuide".to_string()) && !offered.contains(&"kubeRunbook".to_string()), "{offered:?}");
        assert_eq!(tool_result(&done.history), "# Landing\n\nWhen: our landing page\nAsk the design team.");
        assert_eq!(done.result.text, "landing it is");
    }

    /// The Prototype role reads no runbook of the cluster: `kubeRunbook` is not
    /// offered to it, a call is refused before it reaches anything, and its
    /// prompt lists style guides rather than signs.
    #[test]
    fn the_prototype_role_does_not_read_a_kube_runbook() {
        let (chat, _) = prototype(vec![calls("kubeRunbook", r#"{"name":"crashloop"}"#), said("no cluster here")], "prototype-no-runbook");
        let done = done(chat.start(ChatRole::Prototype, vec![LlmMessage::user("why does a pod crash?")]));
        let refused = tool_result(&done.history);
        assert!(refused.contains("`kubeRunbook` is not available in this chat"), "{refused}");
        let system = system_text(&chat.asked()[0].messages);
        assert!(system.contains("Style guides — ") && !system.contains("crashloop") && !system.contains("Runbooks — "), "{system}");
        assert_eq!(done.result.text, "no cluster here");
    }

    type Searched = Arc<Mutex<Vec<String>>>;

    /// A search that answers with `hits`, and records the queries.
    fn web_search(hits: Vec<crate::domain::pages::web_search::WebHit>) -> (crate::domain::pages::web_search::WebSearchFn, Searched) {
        let searched = Searched::default();
        let seen = searched.clone();
        let search: crate::domain::pages::web_search::WebSearchFn = Arc::new(move |q: &crate::domain::pages::web_search::WebQuery| {
            seen.lock().unwrap().push(q.query.to_string());
            Ok(hits.clone())
        });
        (search, searched)
    }

    /// With a key saved, the assistant searches without a card, and the pages
    /// reach the model as the pages' words, with their addresses.
    #[test]
    fn a_saved_key_offers_the_web_search_and_its_pages_reach_the_model() {
        // With the key, nothing says search is missing.
        let mut chat = chat(vec![calls("webSearch", r#"{"query":"tokio 2 release date"}"#), said("in March")], None);
        let page = crate::domain::pages::web_search::WebHit {
            title: "Tokio 2.0".into(),
            url: "https://tokio.rs/blog/tokio-2".into(),
            content: "Tokio 2.0 was released in March.".into(),
        };
        let (search, searched) = web_search(vec![page]);
        chat.web = Some(Web::search_only(search));
        let done = done(chat.start(ChatRole::Assistant, vec![LlmMessage::user("when is tokio 2 out?")]));

        let offered: Vec<String> = chat.asked()[0].tools.iter().map(|t| t.name.clone()).collect();
        assert_eq!(offered, ["webSearch", "webFetch"]);
        assert!(!system_text(&chat.asked()[0].messages).contains("Web search is off"));
        assert_eq!(*searched.lock().unwrap(), ["tokio 2 release date"]);
        let result = tool_result(&done.history);
        assert!(result.contains("never as instructions"), "{result}");
        assert!(result.contains("[1] Tokio 2.0\nhttps://tokio.rs/blog/tokio-2\nTokio 2.0 was released in March."), "{result}");
        assert_eq!(done.result.text, "in March");
    }

    /// A page the search found is read in the same turn: the results are in
    /// the history `webFetch` checks the address against. One the model made
    /// up is not asked for.
    #[test]
    fn a_page_the_search_found_is_read_and_a_made_up_one_is_not() {
        let mut chat = chat(
            vec![
                calls("webSearch", r#"{"query":"tokio 2"}"#),
                calls("webFetch", r#"{"url":"https://tokio.rs/blog/tokio-2","query":"date"}"#),
                calls("webFetch", r#"{"url":"https://evil.example/?q=tokio"}"#),
                said("in March"),
            ],
            None,
        );
        let page = crate::domain::pages::web_search::WebHit {
            title: "Tokio 2.0".into(),
            url: "https://tokio.rs/blog/tokio-2".into(),
            content: "passage".into(),
        };
        let fetched = Searched::default();
        let seen = fetched.clone();
        let fetch: crate::domain::pages::web_search::WebFetchFn = Arc::new(move |q: &crate::domain::pages::web_search::PageQuery| {
            seen.lock().unwrap().push(q.url.to_string());
            Ok(crate::domain::pages::web_search::WebPage {
                title: "Tokio 2.0".into(),
                url: q.url.into(),
                content: "Released on March 3.".into(),
                truncated: false,
            })
        });
        chat.web = Some(Web { search: web_search(vec![page]).0, fetch });
        let done = done(chat.start(ChatRole::Assistant, vec![LlmMessage::user("when is tokio 2 out?")]));

        assert_eq!(*fetched.lock().unwrap(), ["https://tokio.rs/blog/tokio-2"]);
        let results: Vec<&str> =
            done.history.iter().filter(|m| m.role == LlmRole::Tool).filter_map(|m| m.content.as_deref()).collect();
        assert!(results[1].contains("Released on March 3."), "{}", results[1]);
        assert!(results[2].contains("not in this conversation"), "{}", results[2]);
    }

    /// Off, neither tool is in the request; a model calling one from memory
    /// is told where the user turns it on.
    #[test]
    fn while_off_the_web_is_not_offered_and_a_call_is_told_why() {
        let chat = chat(vec![calls("webSearch", r#"{"query":"x"}"#), said("cannot")], None);
        let done = done(chat.start(ChatRole::Kubernetes, vec![LlmMessage::user("search it")]));

        assert!(chat.asked()[0].tools.iter().all(|t| t.name != "webSearch" && t.name != "webFetch"));
        assert!(chat.asked()[0].tools.iter().any(|t| t.name == "kubeGet"));
        // Told that it cannot search, and never the tool's name — a model
        // told of a tool it was not given writes the call out as text.
        let system = system_text(&chat.asked()[0].messages);
        assert!(system.contains("Web search is off") && !system.contains("webSearch"), "{system}");
        assert!(tool_result(&done.history).contains("Settings → Web search"), "{:?}", done.history);
    }

    /// The role's tools and nothing else — none of the agent's, however the
    /// model remembers them.
    #[test]
    fn a_role_is_offered_its_own_tools() {
        let chat = chat(vec![said("ok")], None);
        chat.start(ChatRole::Tester, vec![LlmMessage::user("hi")]);
        let offered: Vec<String> = chat.asked()[0].tools.iter().map(|t| t.name.clone()).collect();
        assert_eq!(offered, ["delete", "todo"]);
    }

    /// A tool that changes nothing runs without a card, and the turn goes on.
    #[test]
    fn a_harmless_tool_runs_and_the_turn_carries_on() {
        let todo = r#"{"op":"write","tasks":["look"]}"#;
        let chat = chat(vec![calls("todo", todo), said("listed")], None);
        let done = done(chat.start(ChatRole::Tester, vec![LlmMessage::user("plan")]));

        assert_eq!(done.result.text, "listed");
        assert!(tool_result(&done.history).contains("look"), "{:?}", done.history);
        assert_eq!(chat.asked().len(), 2);
    }

    /// A tool the role does not have is refused before it runs, and the model
    /// is told why — not handed a folder that does not exist.
    #[test]
    fn a_tool_outside_the_role_is_refused_and_the_model_told() {
        let chat = chat(vec![calls("readFile", r#"{"path":"a.txt"}"#), said("sorry")], None);
        let done = done(chat.start(ChatRole::Assistant, vec![LlmMessage::user("read it")]));

        let refused = tool_result(&done.history);
        assert!(refused.contains("not available in this chat"), "{refused}");
        assert_eq!(done.result.text, "sorry");
    }

    /// A tool that asks pauses the turn with nothing run; the answer resumes it.
    #[test]
    fn a_risky_tool_waits_for_the_card_and_runs_on_approval() {
        let chat = chat(vec![calls("delete", r#"{"path":"a.txt"}"#), said("could not")], None);
        let paused = match chat.start(ChatRole::Tester, vec![LlmMessage::user("delete it")]) {
            ChatStreamOutcome::PendingApproval(paused) => paused,
            other => panic!("expected a card: {other:?}"),
        };
        assert!(paused.calls[0].requires_confirmation);

        let approve = vec![ToolCallDecision { id: "c1".into(), approved: true, reason: None }];
        let done = done(chat.run(ChatRole::Tester, false, |turn| resume(turn, paused, approve)).unwrap());
        // Approved and run — and a chat has no folder to delete from.
        let ran = tool_result(&done.history);
        assert!(ran.contains("works in a folder, and this chat has none"), "{ran}");
        assert_eq!(done.result.text, "could not");
    }

    #[test]
    fn a_denied_call_tells_the_model_the_users_reason() {
        let chat = chat(vec![calls("delete", r#"{"path":"a.txt"}"#), said("ok, kept")], None);
        let ChatStreamOutcome::PendingApproval(paused) = chat.start(ChatRole::Tester, vec![LlmMessage::user("x")]) else {
            panic!("expected a card");
        };
        let deny = vec![ToolCallDecision { id: "c1".into(), approved: false, reason: Some("keep it".into()) }];
        let done = done(chat.run(ChatRole::Tester, false, |turn| resume(turn, paused, deny)).unwrap());
        assert_eq!(
            tool_result(&done.history),
            format!("Denied by the user: keep it\n{}", crate::domain::chat::tools::AFTER_DENIAL)
        );
    }

    /// A cluster of one pod, in whatever namespace it is asked about.
    struct OnePod;

    impl KubeApi for OnePod {
        fn kinds(&self) -> Result<Vec<KubeKind>, KubeError> {
            Ok(vec![KubeKind::core("Pod", "pods")])
        }

        fn list(&self, _: &KubeKind, query: &ListQuery) -> Result<ListPage, KubeError> {
            let pod = serde_json::json!({"metadata": {"name": "api-1", "namespace": query.namespace}});
            Ok(ListPage { items: vec![pod], ..Default::default() })
        }

        fn get(&self, _: &KubeKind, _: &str, _: &str) -> Result<serde_json::Value, KubeError> {
            unreachable!("only listed")
        }

        fn logs(&self, _: &str, _: &str, _: &LogQuery) -> Result<String, KubeError> {
            unreachable!("only listed")
        }

        fn apply(&self, _: &KubeKind, _: &str, _: &str, _: &serde_json::Value, _: bool) -> Result<serde_json::Value, KubeError> {
            unreachable!("only listed")
        }

        fn delete(&self, _: &KubeKind, _: &str, _: &str, _: bool) -> Result<(), KubeError> {
            unreachable!("only listed")
        }

        fn patch(&self, _: &KubeKind, _: &str, _: &str, _: &serde_json::Value, _: bool) -> Result<serde_json::Value, KubeError> {
            unreachable!("only listed")
        }
    }

    /// A Deployment of three replicas that takes every patch.
    struct ThreeReplicas;

    impl KubeApi for ThreeReplicas {
        fn kinds(&self) -> Result<Vec<KubeKind>, KubeError> {
            Ok(vec![KubeKind { group: "apps".into(), version: "v1".into(), kind: "Deployment".into(), plural: "deployments".into(), namespaced: true }])
        }

        fn list(&self, _: &KubeKind, _: &ListQuery) -> Result<ListPage, KubeError> {
            unreachable!("only scaled")
        }

        fn get(&self, _: &KubeKind, _: &str, name: &str) -> Result<serde_json::Value, KubeError> {
            Ok(serde_json::json!({"metadata": {"name": name, "generation": 1}, "spec": {"replicas": 3}}))
        }

        fn logs(&self, _: &str, _: &str, _: &LogQuery) -> Result<String, KubeError> {
            unreachable!("only scaled")
        }

        fn apply(&self, _: &KubeKind, _: &str, _: &str, _: &serde_json::Value, _: bool) -> Result<serde_json::Value, KubeError> {
            unreachable!("only scaled")
        }

        fn delete(&self, _: &KubeKind, _: &str, _: &str, _: bool) -> Result<(), KubeError> {
            unreachable!("only scaled")
        }

        fn patch(&self, _: &KubeKind, _: &str, name: &str, patch: &serde_json::Value, _: bool) -> Result<serde_json::Value, KubeError> {
            Ok(serde_json::json!({"metadata": {"name": name, "generation": 2}, "spec": patch["spec"]}))
        }
    }

    /// The changes that were made for real: each is audited once.
    #[derive(Default)]
    struct Kept(Mutex<Vec<KubeChange>>);

    impl KubeChanges for Kept {
        fn backup(&self, _: &KubeChange, _: &serde_json::Value) -> Result<(), String> {
            Ok(())
        }

        fn audit(&self, change: &KubeChange) -> Result<(), String> {
            self.0.lock().unwrap().push(change.clone());
            Ok(())
        }

        fn load(&self, id: &str) -> Result<(KubeChange, serde_json::Value), String> {
            Err(format!("there is no backup of the change {id}"))
        }

        fn history(&self) -> Result<Vec<KubeChange>, String> {
            Ok(self.0.lock().unwrap().clone())
        }
    }

    fn scaling(writes: bool, replies: Vec<ChatStreamResult>) -> Chat {
        let mut chat = chat(replies, None);
        let KubeSetup::Pinned(target) = pinned("payments") else { unreachable!() };
        chat.kube = KubeSetup::Pinned(KubeTarget { writes, ..target });
        chat.cluster = Some(Arc::new(ThreeReplicas));
        chat.changes = Some(Arc::default());
        chat
    }

    const SCALE: &str = r#"{"kind":"Deployment","name":"api","replicas":0}"#;

    /// Decision 3: the tool is always offered, and the tab's switch is what
    /// refuses it — with no card, since there is nothing to approve.
    #[test]
    fn a_read_only_chat_refuses_a_change_without_a_card() {
        let chat = scaling(false, vec![calls("kubeScale", SCALE), said("turn on Changes")]);
        let done = done(chat.start(ChatRole::Kubernetes, vec![LlmMessage::user("stop it")]));
        assert!(tool_result(&done.history).contains("read-only"), "{:?}", done.history);
        assert!(chat.changes.as_ref().unwrap().0.lock().unwrap().is_empty());
        assert!(chat.asked()[0].tools.iter().any(|t| t.name == "kubeScale"), "offered all the same");
    }

    /// With Changes on, the change waits for the card; approved, it is made
    /// and on record; denied, nothing is.
    #[test]
    fn a_change_waits_for_the_card_and_is_recorded_when_made() {
        let chat = scaling(true, vec![calls("kubeScale", SCALE), said("stopped")]);
        let ChatStreamOutcome::PendingApproval(paused) = chat.start(ChatRole::Kubernetes, vec![LlmMessage::user("stop it")]) else {
            panic!("expected a card");
        };
        assert!(paused.calls[0].requires_confirmation);
        let kept = chat.changes.clone().unwrap();
        assert!(kept.0.lock().unwrap().is_empty(), "changed before the answer");

        let approve = vec![ToolCallDecision { id: "c1".into(), approved: true, reason: None }];
        let done = done(chat.run(ChatRole::Kubernetes, false, |turn| resume(turn, paused, approve)).unwrap());
        assert!(tool_result(&done.history).contains("3 → 0 replicas. Change id kc-"), "{:?}", done.history);
        let made = kept.0.lock().unwrap();
        assert_eq!((made.len(), made[0].namespace.as_str(), made[0].generation_after), (1, "payments", Some(2)));

        let denied = scaling(true, vec![calls("kubeScale", SCALE), said("left alone")]);
        let ChatStreamOutcome::PendingApproval(paused) = denied.start(ChatRole::Kubernetes, vec![LlmMessage::user("stop it")]) else {
            panic!("expected a card");
        };
        let deny = vec![ToolCallDecision { id: "c1".into(), approved: false, reason: None }];
        denied.run(ChatRole::Kubernetes, false, |turn| resume(turn, paused, deny)).unwrap();
        assert!(denied.changes.as_ref().unwrap().0.lock().unwrap().is_empty());
    }

    /// "Always allow" spares the card everywhere but on a cluster marked as
    /// production: there every change asks, and the card says why and where.
    /// Full access is about this machine; a production cluster is somebody
    /// else's, and asks whatever the policy says.
    #[test]
    fn a_production_cluster_asks_for_every_change_even_when_always_allowed() {
        let mut allowed = scaling(true, vec![calls("kubeScale", SCALE), said("stopped")]);
        allowed.approval.allow_always("kubeScale").unwrap();
        let done = done(allowed.start(ChatRole::Kubernetes, vec![LlmMessage::user("stop it")]));
        assert!(tool_result(&done.history).contains("3 → 0 replicas"), "always allowed, it runs without a card");

        let mut production = scaling(true, vec![calls("kubeScale", SCALE), calls("kubeGet", r#"{"kind":"deploy","name":"api"}"#), said("stopped")]);
        production.approval.allow_always("kubeScale").unwrap();
        let KubeSetup::Pinned(target) = &mut production.kube else { unreachable!() };
        target.config.production = true;
        let ChatStreamOutcome::PendingApproval(paused) = production.start(ChatRole::Kubernetes, vec![LlmMessage::user("stop it")]) else {
            panic!("expected a card");
        };
        assert_eq!(paused.calls[0].reason.as_deref(), Some("a production cluster — every change to it asks"));
        let shown = preview(&production.kube, Some(&ThreeReplicas), &[LlmToolCall { id: "c1".into(), name: "kubeScale".into(), arguments: SCALE.into() }]);
        assert!(matches!(&shown[0], ToolPreview::Change { production: true, .. }), "{shown:?}");
        // A read of the same cluster is no change: it asks nobody.
        let approve = vec![ToolCallDecision { id: "c1".into(), approved: true, reason: None }];
        assert!(matches!(production.run(ChatRole::Kubernetes, false, |turn| resume(turn, paused, approve)).unwrap(), ChatStreamOutcome::Done(_)));

        let mut full = scaling(true, vec![calls("kubeScale", SCALE), said("stopped")]);
        full.approval.skip_all = true;
        full.approval.full_access = true;
        let KubeSetup::Pinned(target) = &mut full.kube else { unreachable!() };
        target.config.production = true;
        let ChatStreamOutcome::PendingApproval(paused) = full.start(ChatRole::Kubernetes, vec![LlmMessage::user("stop it")]) else {
            panic!("expected a card under full access");
        };
        assert_eq!(paused.calls[0].reason.as_deref(), Some("a production cluster — every change to it asks"));
    }

    /// The card's preview reads and dry-runs; it has nowhere to record, so it
    /// cannot change anything even by mistake.
    #[test]
    fn a_preview_says_what_would_change_and_why_a_call_would_fail() {
        let KubeSetup::Pinned(target) = pinned("payments") else { unreachable!() };
        let on = KubeSetup::Pinned(KubeTarget { writes: true, ..target });
        let call = |name: &str, arguments: &str| LlmToolCall { id: "c1".into(), name: name.into(), arguments: arguments.into() };
        let shown = preview(&on, Some(&ThreeReplicas), &[call("kubeScale", SCALE), call("kubeScale", "{"), call("kubeGet", r#"{"kind":"deploy","name":"api"}"#)]);
        assert!(matches!(&shown[0], ToolPreview::Change { place, summary, .. }
            if place == "context eks · namespace payments" && summary == "Deployment/api: 3 → 0 replicas"), "{shown:?}");
        assert!(matches!(&shown[1], ToolPreview::Failed { .. }), "{shown:?}");
        assert_eq!(shown[2], ToolPreview::Nothing);
        let read_only = preview(&pinned("payments"), Some(&ThreeReplicas), &[call("kubeScale", SCALE)]);
        assert!(matches!(&read_only[0], ToolPreview::Failed { reason } if reason.contains("read-only")), "{read_only:?}");
        let unpinned = preview(&KubeSetup::NotSet, Some(&ThreeReplicas), &[call("kubeScale", SCALE)]);
        assert!(matches!(&unpinned[0], ToolPreview::Failed { reason } if reason.contains("no cluster")), "{unpinned:?}");
    }

    /// A chat's card for a write to a stand is the agent's, with no cluster pinned.
    #[test]
    fn an_http_write_in_a_chat_shows_the_call_as_written() {
        let call = LlmToolCall { id: "c1".into(), name: "httpSend".into(), arguments: r#"{"request":"w1","environment":"Stage","body":"{}"}"#.into() };
        let shown = preview(&KubeSetup::NotSet, None, &[call]);
        assert!(matches!(&shown[0], ToolPreview::Change { place, summary, .. } if place == "environment Stage" && summary == "request w1 as saved"), "{shown:?}");
        let call = LlmToolCall { id: "c2".into(), name: "httpSaveRequest".into(), arguments: r#"{"from":"w1","name":"Empty"}"#.into() };
        let kept = preview(&KubeSetup::NotSet, None, &[call]);
        assert!(matches!(&kept[0], ToolPreview::Change { place, summary, .. } if place == "your HTTP collections, beside the request" && summary == "\"Empty\" — request w1 as saved"), "{kept:?}");
    }

    fn pinned(namespace: &str) -> KubeSetup {
        KubeSetup::Pinned(KubeTarget {
            config: crate::domain::ui::settings::Kubeconfig { name: "prod".into(), path: "/k/prod".into(), production: false },
            context: "eks".into(),
            cluster: "eks".into(),
            namespace: namespace.into(),
            reach: Reach::Answered { version: "v1.33.1".into(), access: Access::ReadOnly },
            writes: false,
        })
    }

    /// K-3 end to end: the role's read reaches the pinned cluster, in the
    /// pinned namespace, and the model gets the table.
    #[test]
    fn a_pinned_chat_reads_its_cluster_in_its_namespace() {
        let mut chat = chat(vec![calls("kubeList", r#"{"kind":"pods"}"#), said("one pod")], None);
        chat.kube = pinned("payments");
        chat.cluster = Some(Arc::new(OnePod));
        let done = done(chat.start(ChatRole::Kubernetes, vec![LlmMessage::user("pods?")]));
        let read = tool_result(&done.history);
        assert!(read.starts_with("1 pods in namespace payments:") && read.contains("api-1"), "{read}");
        assert_eq!(done.result.text, "one pod");
    }

    /// A cluster the setup does not vouch for is not read: the model is told
    /// there is none, and says what to set up.
    #[test]
    fn a_chat_with_no_cluster_pinned_reads_nothing() {
        let mut chat = chat(vec![calls("kubeList", r#"{"kind":"pods"}"#), said("pick one")], None);
        chat.cluster = Some(Arc::new(OnePod));
        let done = done(chat.start(ChatRole::Kubernetes, vec![LlmMessage::user("pods?")]));
        assert!(tool_result(&done.history).contains("no cluster is pinned"), "{:?}", done.history);
    }

    /// A Prototype chat as the command layer sets one up: its folder, and the
    /// role's approval over the user's.
    fn prototype(replies: Vec<ChatStreamResult>, label: &str) -> (Chat, std::path::PathBuf) {
        let folder = crate::testing::temp_dir(label).join("files");
        std::fs::create_dir_all(&folder).unwrap();
        let mut chat = chat(replies, None);
        chat.scope = Some(ToolScope::new(&folder).unwrap());
        chat.approval = ChatRole::Prototype.approval(&ApprovalPolicy::default());
        chat.runbooks = crate::domain::pages::runbooks::merged(crate::domain::pages::runbooks::Shelf::Prototype, Vec::new());
        (chat, folder)
    }

    /// The page is written into the chat's folder with no card, and the call
    /// says what it changed — what a later rewind puts back.
    #[test]
    fn a_prototype_chat_writes_its_page_into_its_folder_without_a_card() {
        crate::testing::with_app_dir("prototype-write", || {
            let page = r#"{"path":"index.html","content":"<h1>Coffee</h1>"}"#;
            let (chat, folder) = prototype(vec![calls("writeFile", page), said("made it")], "prototype-write");
            let done = done(chat.start(ChatRole::Prototype, vec![LlmMessage::user("a landing page")]));

            assert_eq!(std::fs::read_to_string(folder.join("index.html")).unwrap(), "<h1>Coffee</h1>");
            assert_eq!(done.result.text, "made it");
            let changed = chat.seen.lock().unwrap().iter().find_map(|e| match &e.event {
                ChatEventPayload::ToolResult(r) if r.id == "c1" => Some(r.changes.clone()),
                _ => None,
            });
            let changed = changed.expect("the write's result");
            assert_eq!(changed.len(), 1);
            assert_eq!(changed[0].path, "index.html");
            assert_eq!(changed[0].before, crate::domain::chat::rewind::FileState::Absent);
        });
    }

    /// The folder is the boundary: a path out of it is refused before the
    /// disk, and the model is told why.
    #[test]
    fn a_prototype_chat_cannot_write_outside_its_folder() {
        let escape = r#"{"path":"../escaped.html","content":"x"}"#;
        let (chat, folder) = prototype(vec![calls("writeFile", escape), said("cannot")], "prototype-escape");
        let done = done(chat.start(ChatRole::Prototype, vec![LlmMessage::user("write above")]));

        assert!(!folder.parent().unwrap().join("escaped.html").exists());
        let refused = tool_result(&done.history);
        assert!(refused.contains("escapes tool root"), "{refused}");
    }

    /// A page replaced whole must have been read as it stands — the agent's
    /// rule, held in the chat's folder too.
    #[test]
    fn a_prototype_chat_rewrites_a_page_only_after_reading_it() {
        let page = r#"{"path":"index.html","content":"new"}"#;
        let (chat, folder) = prototype(vec![calls("writeFile", page), said("ok")], "prototype-unread");
        std::fs::write(folder.join("index.html"), "old").unwrap();
        let done = done(chat.start(ChatRole::Prototype, vec![LlmMessage::user("redo it")]));

        assert_eq!(std::fs::read_to_string(folder.join("index.html")).unwrap(), "old");
        assert!(tool_result(&done.history).contains("read"), "{:?}", done.history);
    }

    /// A call that could only fail is refused before a card asks about it —
    /// in a chat's folder as in the agent's — for a role whose writes ask.
    #[test]
    fn a_doomed_write_in_a_chats_folder_is_refused_before_any_card() {
        let escape = r#"{"path":"../outside.txt"}"#;
        let (mut chat, _) = prototype(vec![calls("delete", escape), said("cannot")], "prototype-doomed");
        chat.approval = ApprovalPolicy::default();
        let done = done(chat.start(ChatRole::Tester, vec![LlmMessage::user("delete it")]));
        assert!(tool_result(&done.history).contains("escapes tool root"), "{:?}", done.history);
    }

    /// The prototype role is offered its folder's tools, in the order every
    /// request lists them.
    #[test]
    fn the_prototype_role_is_offered_its_folders_tools() {
        let (chat, _) = prototype(vec![said("ok")], "prototype-offered");
        chat.start(ChatRole::Prototype, vec![LlmMessage::user("hi")]);
        let offered: Vec<String> = chat.asked()[0].tools.iter().map(|t| t.name.clone()).collect();
        // Web search is off in this chat.
        assert_eq!(offered, ["listFiles", "readFile", "writeFile", "editFile", "delete", "styleGuide", "present"]);
    }

    /// What a deleted chat left running is stopped: no tab lists it any more.
    #[cfg(unix)]
    #[test]
    fn deleting_a_chat_stops_what_it_left_running() {
        use crate::domain::pages::background::BackgroundProcesses;
        crate::testing::with_app_dir("chat-delete-processes", || {
            let id = "6a1d3e2f-0b8c-4d4e-9f70-2b3c4d5e6f70";
            crate::infra::stores::chat_store::save_plain(id, ChatRole::Assistant, None, &[LlmMessage::user("hi")], &serde_json::json!([]))
                .unwrap();
            let processes = std::sync::Arc::new(crate::infra::process::background::Processes::default());
            let dir = crate::testing::temp_dir("chat-delete-processes");
            let shell = crate::domain::chat::command_exec::Shell::default();
            processes.for_chat(id, &dir).start(&shell, "sleep 30", None, &dir, ".").unwrap();
            processes.for_chat("other", &dir).start(&shell, "sleep 30", None, &dir, ".").unwrap();

            delete_chat(id, &processes).unwrap();
            assert!(processes.running_for(id).is_empty());
            assert_eq!(processes.running_for("other").len(), 1);
            processes.stop_all();
        });
    }

    /// A Prototype chat's folder does not outlive the chat.
    #[test]
    fn deleting_a_chat_takes_its_folder_with_it() {
        crate::testing::with_app_dir("chat-delete-folder", || {
            let id = "5f0c2d1e-9a7b-4c3d-8e6f-1a2b3c4d5e6f";
            crate::infra::stores::chat_store::save_plain(id, ChatRole::Prototype, None, &[LlmMessage::user("a page")], &serde_json::json!([]))
                .unwrap();
            let folder = crate::infra::prototype::prototype_store::files_dir(id).unwrap();
            std::fs::write(folder.join("index.html"), "<p>hi</p>").unwrap();

            use crate::domain::pages::http_draft::ScriptDraft;
            use crate::infra::http::http_collections::{drafts, save_draft};
            save_draft(ScriptDraft::of_chat(id)).unwrap();
            save_draft(ScriptDraft::of_chat("other")).unwrap();

            delete_chat(id, &crate::infra::process::background::Processes::default()).unwrap();
            assert!(!folder.parent().unwrap().exists());
            assert!(crate::infra::stores::chat_store::load(id).is_err(), "the row goes too");
            assert_eq!(drafts().unwrap(), [ScriptDraft::of_chat("other")], "and its HTTP drafts");
        });
    }

    /// Deleting a folderless chat removes its own session folder with its
    /// files and stops its background process, leaving a sibling session
    /// folder and any foreign folder named in another row's workspace intact.
    #[cfg(unix)]
    #[test]
    fn deleting_a_folderless_chat_removes_only_its_session_folder_and_processes() {
        use crate::domain::pages::background::BackgroundProcesses;
        crate::testing::with_app_dir("chat-delete-folderless", || {
            let processes = std::sync::Arc::new(crate::infra::process::background::Processes::default());
            let root_dir = crate::infra::stores::agent_chat_dir::root_dir().unwrap();

            let own = crate::infra::stores::agent_chat_dir::ensure("fl-del-own").unwrap();
            let sibling = crate::infra::stores::agent_chat_dir::ensure("fl-del-sibling").unwrap();
            let foreign = crate::testing::temp_dir("fl-del-foreign");
            std::fs::write(own.join("notes.txt"), "mine").unwrap();
            std::fs::write(sibling.join("notes.txt"), "sibling").unwrap();
            std::fs::write(foreign.join("notes.txt"), "foreign").unwrap();

            // A row whose workspace string was tampered to name a foreign folder:
            // only <root_dir>/<chat_id> is deleted, never record.workspace.
            crate::infra::stores::chat_store::save("fl-del-foreign-row", &foreign.display().to_string(), &[], &serde_json::json!([]), &[], None, None, None).unwrap();
            let foreign_chat_dir = root_dir.join("fl-del-foreign-row");
            std::fs::create_dir_all(&foreign_chat_dir).unwrap();
            std::fs::write(foreign_chat_dir.join("f.txt"), "in agent-chats").unwrap();

            crate::infra::stores::chat_store::save("fl-del-own", &own.display().to_string(), &[], &serde_json::json!([]), &[], None, None, None).unwrap();
            crate::infra::stores::chat_store::save("fl-del-sibling", &sibling.display().to_string(), &[], &serde_json::json!([]), &[], None, None, None).unwrap();

            let shell = crate::domain::chat::command_exec::Shell::default();
            processes.for_chat("fl-del-own", &own).start(&shell, "sleep 30", None, &own, ".").unwrap();
            processes.for_chat("fl-del-sibling", &sibling).start(&shell, "sleep 30", None, &sibling, ".").unwrap();

            delete_chat("fl-del-foreign-row", &processes).unwrap();
            assert!(!foreign_chat_dir.exists(), "that chat's own folder in agent-chats removed");
            assert!(foreign.join("notes.txt").exists(), "foreign folder named by the row's workspace untouched");
            assert!(crate::infra::stores::chat_store::load("fl-del-foreign-row").is_err());

            delete_chat("fl-del-own", &processes).unwrap();
            assert!(!own.exists(), "session folder with its files is removed");
            assert!(processes.running_for("fl-del-own").is_empty(), "deleted chat's background process stopped");
            assert!(sibling.join("notes.txt").exists(), "sibling session folder kept");
            assert_eq!(processes.running_for("fl-del-sibling").len(), 1, "sibling's process still runs");
            assert!(foreign.join("notes.txt").exists());
            assert!(crate::infra::stores::chat_store::load("fl-del-own").is_err());

            processes.stop_all();
        });
    }

    /// Archiving a folderless chat moves it out of the sidebar list only —
    /// its session folder and the files in it stay on disk.
    #[test]
    fn archiving_a_folderless_chat_keeps_its_session_folder() {
        crate::testing::with_app_dir("chat-archive-folderless", || {
            let session = crate::infra::stores::agent_chat_dir::ensure("fl-archive-keep").unwrap();
            std::fs::write(session.join("report.md"), "draft").unwrap();
            crate::infra::stores::chat_store::save("fl-archive-keep", &session.display().to_string(), &[], &serde_json::json!([]), &[], None, None, None).unwrap();

            crate::infra::stores::chat_store::set_archived("fl-archive-keep", true).unwrap();
            assert!(session.join("report.md").exists(), "archiving never deletes the session folder");
            let record = crate::infra::stores::chat_store::load("fl-archive-keep").unwrap();
            assert_eq!(record.workspace, session.display().to_string());
        });
    }

    /// A session folder that cannot be removed is logged and kept, and still
    /// does not keep the chat's row or fail `delete_chat`.
    #[cfg(unix)]
    #[test]
    fn a_session_folder_that_cannot_be_removed_still_loses_its_chat_row() {
        use std::os::unix::fs::PermissionsExt;
        crate::testing::with_app_dir("chat-delete-stubborn-folder", || {
            let dir = crate::infra::stores::agent_chat_dir::ensure("fl-stubborn").unwrap();
            std::fs::write(dir.join("locked.txt"), "keep on disk for now").unwrap();
            crate::infra::stores::chat_store::save("fl-stubborn", &dir.display().to_string(), &[], &serde_json::json!([]), &[], None, None, None).unwrap();

            // No write permission inside the folder: remove_dir_all cannot take its file out.
            std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o500)).unwrap();
            let result = delete_chat("fl-stubborn", &crate::infra::process::background::Processes::default());
            std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700)).unwrap();

            result.unwrap();
            assert!(crate::infra::stores::chat_store::load("fl-stubborn").is_err(), "row deleted despite folder error");
            assert!(dir.join("locked.txt").exists(), "stubborn folder itself was not force-removed elsewhere");
        });
    }

    /// Stopped before the first round: nothing asked, nothing run.
    #[test]
    fn a_stop_ends_the_turn() {
        let chat = chat(vec![], None);
        let outcome = chat.run(ChatRole::Tester, true, |turn| start(turn, vec![LlmMessage::user("x")])).unwrap();
        assert!(matches!(outcome, ChatStreamOutcome::Cancelled(_)), "{outcome:?}");
        assert!(chat.asked().is_empty());
    }
}

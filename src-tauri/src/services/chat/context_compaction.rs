//! Folding the older part of a conversation into a summary, so the rest of it
//! still fits.
//!
//! The rules are in `domain::chat::compaction`; what is here is the one thing they
//! cannot do, which is ask the model. Nothing decides here: the caller says
//! how much to keep and this either comes back with a shorter history or with
//! nothing at all.

use crate::domain::chat::compaction::{self, ContextUsage, RequestFrame, BRANCH_SUMMARY_INSTRUCTIONS, SUMMARY_INSTRUCTIONS};
use crate::domain::llm::llm::{ChatRequest, LlmError, LlmMessage, LlmToolDefinition};
use crate::domain::llm::request_marker::{Anchor, RequestFingerprint};
use crate::domain::agents::mcp::McpTools;
use crate::domain::agents::prompt;
use crate::domain::chat::tools::ToolName;
use crate::infra::llm::llm_debug_log;
use crate::domain::chat::chat_role::ChatRole;
use crate::domain::pages::kube::KubeSetup;
use crate::domain::pages::runbooks::Runbook;
use crate::domain::ui::features::Features;

use crate::services::chat::llm_chat::{tool_definitions_for, tool_definitions_for_role};
use crate::services::chat::llm_session::LlmSession;

/// A conversation, shorter than it was.
#[derive(Debug, Clone, PartialEq)]
pub struct Compacted {
    pub history: Vec<LlmMessage>,
    /// How many messages the summary stands for — what the transcript says
    /// happened.
    pub folded: usize,
}

/// What every request of a turn pays before a single message of the
/// conversation is added to it — built from the same prompt and tool list the
/// turn sends, so the meter and the threshold count what is actually sent.
///
/// None of it is a message, which is why an estimate over the history alone
/// could not see it: the system prompt — the project's rules and the skills
/// list in it — and the tool schemas, MCP servers' included. One large server
/// can outweigh everything else here, and a window that looks 60% free can be
/// nearly full.
/// A fresh conversation's frame: no history to say it has searched, and the
/// default window. A chat's own frame goes through [`request_parts`] with the
/// conversation and the session's window, so its tools are the ones the turn
/// will send (`docs/60`).
pub fn request_frame(ctx: &prompt::TurnContext, mcp: &McpTools, web: bool, features: &Features) -> RequestFrame {
    request_parts(ctx, mcp, web, features, &[], None, !ctx.skills.is_empty()).0
}

/// The frame and the very parts it was measured from — the system messages and
/// the tool definitions in wire order — so a caller can fingerprint the next
/// request and tell whether the last one's anchor still holds (docs/60).
///
/// `live_skills`: whether the folder's catalog has skills now. `ctx.skills` is
/// the catalog the prompt lists — the chat's snapshot — while `skill` loads
/// from the live one, so its presence in the array follows the live catalog as
/// the turn's own does (`llm_chat::offer::offered`).
pub fn request_parts(
    ctx: &prompt::TurnContext,
    mcp: &McpTools,
    web: bool,
    features: &Features,
    history: &[LlmMessage],
    context_limit: Option<u32>,
    live_skills: bool,
) -> (RequestFrame, Vec<LlmMessage>, Vec<LlmToolDefinition>) {
    // The prompt and the tools are the turn's own: a waiting set declared up
    // front is named as declared, not as left for a search the turn does not
    // offer — and the tools are the ones the request will carry, or the
    // meter's anchor stops holding (`docs/69-tool-call-wrapper.md`, decision 9).
    let up_front = crate::services::chat::llm_chat::up_front(ctx.mode, mcp, web, features, history, context_limit);
    // What a big server keeps for the search is still found there
    // (`docs/72-tool-count-cap.md`), and the meter must say so — by the same
    // rule the turn's own section is written with.
    let notes = crate::services::chat::llm_chat::rendered(ctx.mcp_servers, up_front);
    let ctx = prompt::TurnContext { mcp_servers: &notes, ..*ctx };
    let skills = prompt::skills_block(ctx.skills).map_or(0, |list| compaction::estimate_tokens(&[LlmMessage::system(list)]));
    let system_messages = prompt::system_messages(&ctx);
    let system = compaction::estimate_tokens(&system_messages);
    // A server's instructions are in the prompt and are the server's cost.
    let said = prompt::mcp_block(ctx.mcp_servers).map_or(0, |text| compaction::estimate_tokens(&[LlmMessage::system(text)]));
    // Which side `toolSearch` costs on: the servers' while any has tools
    // waiting, the app's own otherwise. A deferred tool is in the count only
    // when the waiting set is declared up front (`up_front` above).
    let servers_search = mcp.has_deferred();
    // The frame reads the conversation the request will carry: the same
    // history and window decide both — or the meter's anchor stops holding
    // (`docs/60-context-usage.md`).
    let tools = tool_definitions_for(ctx.mode, mcp, web, features, history, context_limit);
    let tools = {
        let mut tools = tools;
        crate::services::chat::llm_chat::focused(&mut tools, ctx.mode, live_skills);
        tools
    };
    let (mcp_tools, built_in): (Vec<_>, Vec<_>) = tools.clone().into_iter().partition(|definition| match ToolName::from_wire_name(&definition.name) {
        Some(ToolName::Mcp) => true,
        Some(ToolName::ToolSearch) => servers_search,
        _ => false,
    });
    let frame = RequestFrame {
        instructions: system.saturating_sub(skills).saturating_sub(said),
        skills,
        tools: compaction::estimate_tool_schema_tokens(&built_in),
        mcp: compaction::estimate_tool_schema_tokens(&mcp_tools) + said,
    };
    (frame, system_messages, tools)
}

/// [`request_frame`] for a chat in `role`: its one system message and its
/// tools, as `llm_chat` sends them — no skills, rules or MCP servers.
pub fn chat_request_frame(
    role: ChatRole,
    kube: &KubeSetup,
    runbooks: &[Runbook],
    language: Option<&str>,
    web: bool,
    features: &Features,
) -> RequestFrame {
    RequestFrame {
        instructions: compaction::estimate_tokens(&prompt::chat_system_messages(role, kube, runbooks, language, web, features, &crate::services::chat::llm_chat::today())),
        skills: 0,
        tools: compaction::estimate_tool_schema_tokens(&tool_definitions_for_role(role, web, features)),
        mcp: 0,
    }
}

/// What the next request will cost, as the window should show it.
///
/// The same arithmetic the threshold uses, handed outward rather than computed
/// a second time in TypeScript. It is an estimate and the meter says so by
/// being a meter — but it is the estimate that actually decides, so a reader
/// watching it fill is watching the thing that will fold their conversation.
pub fn usage(session: &LlmSession, frame: RequestFrame, history: &[LlmMessage]) -> ContextUsage {
    anchored_usage(session, frame, history, None, &RequestFingerprint::empty())
}

/// The meter's number with the provider's anchor (docs/60): the last request's
/// real count plus the estimate of what was added since, the parts rescaled to
/// that total. Without a trustworthy anchor — none yet, a rewritten history,
/// another model — the full estimate, and the parts as estimated.
pub fn anchored_usage(
    session: &LlmSession,
    frame: RequestFrame,
    history: &[LlmMessage],
    anchor: Option<&Anchor>,
    current: &RequestFingerprint,
) -> ContextUsage {
    let (total, anchored) = compaction::anchored_tokens(anchor, current, &session.provider_id, &session.model, frame, history);
    let mut usage = ContextUsage::new(frame, history, session.context_limit).with_total(total);
    usage.anchored = anchored;
    usage
}

/// A pass before the conversation fails rather than after, when the session
/// knows how big the window is and the estimate says the next request is
/// close to filling it.
///
/// `force` is the user asking for it outright: the threshold is skipped, but
/// nothing else is — a conversation with nothing worth folding stays as it is
/// whoever asked. `started` as in [`compact`].
pub fn compact_if_needed(
    session: &LlmSession,
    frame: RequestFrame,
    history: &[LlmMessage],
    force: bool,
    started: &dyn Fn(),
) -> Result<Option<Compacted>, LlmError> {
    anchored_compact_if_needed(session, frame, history, force, started, None, &RequestFingerprint::empty())
}

/// The same pass, deciding on the anchored total (docs/60): the trigger fires
/// at the real share of the window, not at the estimate's under-count of it.
pub fn anchored_compact_if_needed(
    session: &LlmSession,
    frame: RequestFrame,
    history: &[LlmMessage],
    force: bool,
    started: &dyn Fn(),
    anchor: Option<&Anchor>,
    current: &RequestFingerprint,
) -> Result<Option<Compacted>, LlmError> {
    let (total, _) = compaction::anchored_tokens(anchor, current, &session.provider_id, &session.model, frame, history);
    let needed = force || compaction::should_compact(total, session.context_limit);
    if !needed {
        return Ok(None);
    }
    let tail = compaction::share_of_window(session.context_limit, compaction::KEEP_TAIL_PERCENT);
    compact(session, history, tail, started)
}

/// One pass. `None` means the history is unchanged, for any reason: there was
/// nothing worth folding, or the summary came back empty.
///
/// Refusing rather than erroring, because of what the caller does with it. A
/// pass runs when the conversation has already failed to fit; if it cannot
/// help, the useful thing to report is the original failure, not a second one
/// about summarizing.
///
/// `started` is called once there is something to fold, just before the
/// summary is asked for — the one slow part, and the only point at which the
/// window can honestly say a pass is under way. A pass that stops earlier
/// never calls it.
///
/// `keep_tail_tokens` is how much of the latest conversation stays word for
/// word — [`compaction::share_of_window`] of the window, a larger share when
/// the pass is made ahead of time than when the provider has already refused.
pub fn compact(
    session: &LlmSession,
    history: &[LlmMessage],
    keep_tail_tokens: usize,
    started: &dyn Fn(),
) -> Result<Option<Compacted>, LlmError> {
    let Some(plan) = compaction::plan_compaction(history, keep_tail_tokens) else {
        return Ok(None);
    };
    started();

    let folded = &history[plan.keep_head..plan.tail_start()];
    let Some(summary) = summarize(session, SUMMARY_INSTRUCTIONS, folded)? else {
        return Ok(None);
    };
    // A search's schemas go with the summary too: the result that carried
    // them is folded away, and the model must not lose what it can call
    // (`docs/69-tool-call-wrapper.md`, decision 10). The order inside is
    // `compaction::summarized`'s.
    let summary = compaction::summarized(&summary, folded);
    Ok(Some(Compacted {
        history: compaction::apply(history, plan, &summary),
        folded: plan.summarize,
    }))
}

/// The message that stands for a branch the user rewound away from, to follow
/// the conversation it was cut from. `None` when there is nothing to tell —
/// no messages, or an empty summary.
pub fn summarize_branch(session: &LlmSession, abandoned: &[LlmMessage]) -> Result<Option<LlmMessage>, LlmError> {
    if abandoned.is_empty() {
        return Ok(None);
    }
    Ok(summarize(session, BRANCH_SUMMARY_INSTRUCTIONS, abandoned)?.map(|summary| compaction::branch_summary_message(&summary)))
}

/// `messages` summarized as `instructions` say, trimmed; `None` when it came
/// back empty.
fn summarize(session: &LlmSession, instructions: &str, messages: &[LlmMessage]) -> Result<Option<String>, LlmError> {
    let request = ChatRequest {
        messages: vec![
            LlmMessage::system(instructions),
            LlmMessage::user(compaction::render_for_summary(
                messages,
                compaction::share_of_window(session.context_limit, compaction::SUMMARY_INPUT_PERCENT),
            )),
        ],
        // No tools. The summarizer is asked for prose about work already done;
        // a tool call here would be the model trying to continue the
        // conversation it is supposed to be describing — and the schemas cost
        // context in the one request that exists to save it.
        tools: Vec::new(),
        model: session.model.clone(),
    };

    // Round zero: it belongs to no round of the turn, and a debug log missing
    // the request that changed the history is a log that cannot explain it.
    llm_debug_log::log_request(session.debug_logging, &session.provider_id, 0, &request);
    let response = session.provider.chat(request);
    llm_debug_log::log_response(session.debug_logging, &session.provider_id, 0, &response);

    let summary = response?.content.unwrap_or_default();
    // An empty summary is not a short history, it is a deleted one.
    Ok(Some(summary.trim().to_string()).filter(|summary| !summary.is_empty()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::chat::compaction::SUMMARY_PREFIX;
    use crate::domain::llm::llm::{
        ChatResponse, ChatStreamResult, LlmModelInfo, LlmProvider, LlmToolCall,
    };
    use crate::domain::chat::conversation_mode::ConversationMode;
    use crate::domain::agents::mcp::{ConnectedServer, McpCallResult, McpClient, McpError, McpTool};
    use crate::domain::agents::project_rules::RuleFile;
    use crate::domain::agents::skills::{Skill, SkillMeta};
    use std::path::{Path, PathBuf};
    use std::sync::{Arc, Mutex};

    fn frame_with(mode: ConversationMode, skills: &[Skill], rules: &[RuleFile], mcp: &McpTools) -> RequestFrame {
        request_frame(
            &prompt::TurnContext {
                mode,
                workspace: Path::new("/tmp/p"),
                scratch: false,
                shell: "/bin/sh",
                today: "26 September 2026",
                skills,
                rules,
                worktree_of: None,
                worktree_base: None,
                parallel: None,
                agent_prompt: Default::default(),
                language: None,
                mcp_servers: mcp.notes(),
            },
            mcp,
            false,
            &Features::default(),
        )
    }

    /// An Agent turn with no skills, rules or servers.
    fn bare() -> RequestFrame {
        frame_with(ConversationMode::Agent, &[], &[], &McpTools::default())
    }

    struct Idle;
    impl McpClient for Idle {
        fn list_tools(&self) -> Result<Vec<McpTool>, McpError> {
            Ok(vec![])
        }
        fn call_tool(&self, _: &str, _: serde_json::Value, _: &dyn Fn() -> bool) -> Result<McpCallResult, McpError> {
            Ok(McpCallResult { text: String::new(), is_error: false })
        }
    }

    /// One server whose one tool has a long description.
    fn server() -> McpTools {
        McpTools::new(vec![ConnectedServer {
            name: "tracker".into(),
            config: crate::domain::agents::mcp::McpServerConfig { weight: Some(1), ..Default::default() },
            client: Arc::new(Idle),
            tools: vec![McpTool {
                name: "find".into(),
                description: "Finds issues. ".repeat(200),
                input_schema: serde_json::json!({"type": "object"}),
                ..Default::default()
            }],
            instructions: None,
        }])
    }

    /// The frame of a conversation is the conversation's: one that has
    /// searched names the search in its tools, whatever the window, so the
    /// meter's anchor holds (`docs/69-tool-call-wrapper.md`, CW-5 review).
    #[test]
    fn the_frame_of_a_searched_conversation_names_the_search() {
        let search = LlmMessage {
            role: crate::domain::llm::llm::LlmRole::Assistant,
            content: None,
            tool_call_id: None,
            tool_calls: vec!(crate::domain::llm::llm::LlmToolCall { id: "s1".into(), name: "toolSearch".into(), arguments: "{}".into() }),
            native_content: None,
            images: Vec::new(),
        };
        // The search answered: a call whose result is in the history is the
        // one that counts (a refused or never-run one is no search).
        let searched = vec![search.clone(), LlmMessage::tool_result("s1", "Found `gitBlame` — call it with `callTool`.")];
        let frame = |history: &[LlmMessage], limit: Option<u32>| {
            let ctx = crate::domain::agents::prompt::TurnContext {
                mode: ConversationMode::Agent,
                workspace: Path::new("/tmp/p"),
                scratch: false,
                shell: "/bin/sh",
                today: "26 September 2026",
                skills: &[],
                rules: &[],
                worktree_of: None,
                worktree_base: None,
                parallel: None,
                agent_prompt: Default::default(),
                language: None,
                mcp_servers: &[],
            };
            let (frame, system, tools) = request_parts(&ctx, &McpTools::default(), false, &Features::default(), history, limit, !ctx.skills.is_empty());
            let names: Vec<String> = tools.into_iter().map(|t| t.name).collect();
            let said: String = system.iter().filter_map(|m| m.content.clone()).collect::<Vec<_>>().join("\n");
            (frame, names, said)
        };
        // A fresh conversation with a wide window: the waiting set declared.
        let (fresh, names, _said) = frame(&[], Some(200_000));
        assert!(names.contains(&"gitBlame".to_string()) && !names.contains(&"toolSearch".to_string()), "{names:?}");
        assert!(fresh.tools > 0);
        // The same window, searched: the search is named instead.
        let (_frame, names, _said) = frame(&searched, Some(200_000));
        assert!(names.contains(&"toolSearch".to_string()) && !names.contains(&"gitBlame".to_string()), "{names:?}");

        // And the prompt follows the same decision: a conversation that has
        // searched keeps its server's deferred paragraph, however wide the
        // window — the frame's notes are the turn's.
        let deferred = McpTools::new(vec![crate::domain::agents::mcp::ConnectedServer {
            name: "tracker".into(),
            config: crate::domain::agents::mcp::McpServerConfig { exposure: Some(crate::domain::agents::mcp::Exposure::Deferred), ..Default::default() },
            client: Arc::new(Idle),
            tools: vec![crate::domain::agents::mcp::McpTool { name: "find".into(), description: "Finds issues.".into(), ..Default::default() }],
            instructions: None,
        }]);
        let with_notes = |history: &[LlmMessage]| {
            let notes = deferred.notes().to_vec();
            let ctx = crate::domain::agents::prompt::TurnContext {
                mode: ConversationMode::Agent,
                workspace: Path::new("/tmp/p"),
                scratch: false,
                shell: "/bin/sh",
                today: "26 September 2026",
                skills: &[],
                rules: &[],
                worktree_of: None,
                worktree_base: None,
                parallel: None,
                agent_prompt: Default::default(),
                language: None,
                mcp_servers: &notes,
            };
            let (_, system, _) = request_parts(&ctx, &deferred, false, &Features::default(), history, Some(200_000), !ctx.skills.is_empty());
            system.iter().filter_map(|m| m.content.clone()).collect::<Vec<_>>().join("\n")
        };
        assert!(with_notes(&searched).contains("found with toolSearch"), "the search is still the mode");
        assert!(!with_notes(&[]).contains("found with toolSearch"), "declared up front, said so");
    }

    /// Each part of the frame is on its own row, and each is what the turn
    /// sends: the rules in the instructions, the skills list, a server's
    /// schemas under MCP — and in a review only the tools it offers, no
    /// server's among them.
    #[test]
    fn the_frame_counts_what_the_turn_sends_on_its_own_rows() {
        let base = bare();
        assert_eq!(base.skills, 0);
        assert_eq!(base.mcp, 0);

        let rules = [RuleFile::new("AGENTS.md", &"Run the tests. ".repeat(400))];
        let with_rules = frame_with(ConversationMode::Agent, &[], &rules, &McpTools::default());
        assert!(with_rules.instructions > base.instructions + 1000, "{with_rules:?}");
        assert_eq!(with_rules.tools, base.tools);

        let skills = [Skill {
            meta: SkillMeta { name: "deploy".into(), description: "Ship a release. ".repeat(20) },
            dir: PathBuf::from("/tmp/deploy"),
        }];
        let with_skills = frame_with(ConversationMode::Agent, &skills, &[], &McpTools::default());
        assert!(with_skills.skills > 50, "{with_skills:?}");
        assert_eq!(with_skills.instructions, base.instructions, "the list is not counted twice");

        let with_server = frame_with(ConversationMode::Agent, &[], &[], &server());
        assert!(with_server.mcp > 600, "{with_server:?}");
        assert_eq!(with_server.tools, base.tools);

        let said = "Search before you open. ".repeat(40);
        let talkative = McpTools::new(vec![ConnectedServer {
            name: "tracker".into(),
            config: crate::domain::agents::mcp::McpServerConfig { weight: Some(1), ..Default::default() },
            client: Arc::new(Idle),
            tools: vec![],
            instructions: Some(said),
        }]);
        let with_words = frame_with(ConversationMode::Agent, &[], &[], &talkative);
        assert!(with_words.mcp > 200, "a server's instructions are its cost: {with_words:?}");
        assert_eq!(with_words.instructions, base.instructions, "and not the prompt's");

        let deferred = McpTools::new(vec![ConnectedServer {
            name: "tracker".into(),
            config: crate::domain::agents::mcp::McpServerConfig {
                exposure: Some(crate::domain::agents::mcp::Exposure::Deferred),
                ..Default::default()
            },
            client: Arc::new(Idle),
            tools: vec![McpTool { name: "find".into(), description: "Finds issues. ".repeat(200), ..Default::default() }],
            instructions: None,
        }]);
        // A fresh frame is a fresh conversation: the waiting set is declared
        // up front while it fits the window (decision 9), so a deferred
        // tool's schema counts on the MCP row like a direct one's, and
        // toolSearch — which the request would not offer — is not charged.
        let up_front = frame_with(ConversationMode::Agent, &[], &[], &deferred);
        assert!(up_front.mcp > 600, "the schema is counted where it is sent: {up_front:?}");

        assert!(frame_with(ConversationMode::Analyst, &[], &[], &server()).mcp > 0, "Analyst offers a server's tools");
        let review = frame_with(ConversationMode::Review, &[], &[], &server());
        assert_eq!(review.mcp, 0, "a review offers no server's tools");
        assert!(review.tools < base.tools, "a review offers fewer built-in tools");
    }

    struct Summarizer {
        answer: Result<Option<String>, LlmError>,
        asked: Mutex<Vec<ChatRequest>>,
    }

    impl Summarizer {
        fn saying(answer: &str) -> Arc<Self> {
            Arc::new(Self {
                answer: Ok(Some(answer.to_string())),
                asked: Mutex::new(Vec::new()),
            })
        }
    }

    impl LlmProvider for Summarizer {
        fn chat(&self, request: ChatRequest) -> Result<ChatResponse, LlmError> {
            self.asked.lock().unwrap().push(request);
            match &self.answer {
                Ok(content) => Ok(ChatResponse {
                    content: content.clone(),
                    tool_calls: Vec::new(),
                    usage: None,
                }),
                Err(error) => Err(LlmError::Message(error.to_string())),
            }
        }

        fn chat_stream(
            &self,
            _: ChatRequest,
            _on_event: &dyn Fn(crate::domain::llm::llm::StreamEvent),
            _: &dyn Fn() -> bool,
        ) -> Result<ChatStreamResult, LlmError> {
            unreachable!("compaction never streams")
        }

        fn list_models(&self) -> Result<Vec<LlmModelInfo>, LlmError> {
            unreachable!("compaction never lists models")
        }
    }

    fn session(provider: Arc<Summarizer>) -> LlmSession {
        LlmSession {
            provider,
            provider_id: "test".to_string(),
            model: "m".to_string(),
            debug_logging: false,
            context_limit: None,
            reply_language: None,
            agent_prompt: Default::default(),
            notes_language: None,
            limits: Default::default(),
        }
    }

    fn session_with_window(provider: Arc<Summarizer>, tokens: u32) -> LlmSession {
        LlmSession {
            context_limit: Some(tokens),
            reply_language: None,
            agent_prompt: Default::default(),
            notes_language: None,
            ..session(provider)
        }
    }

    /// How many messages of `conversation(40)` these tests keep.
    const KEEP: usize = 12;

    /// The tail budget that keeps the last [`KEEP`] messages of
    /// `conversation(40)` — and every message of a shorter one.
    fn keep() -> usize {
        let history = conversation(40);
        compaction::estimate_tokens(&history[40 - KEEP..])
    }

    /// Forty messages of about a thousand tokens each.
    fn long() -> Vec<LlmMessage> {
        (0..40).map(|i| LlmMessage::user(format!("{i} {}", "x".repeat(4_000)))).collect()
    }

    fn conversation(len: usize) -> Vec<LlmMessage> {
        (0..len)
            .map(|i| {
                if i % 2 == 0 {
                    LlmMessage::user(format!("question {i}"))
                } else {
                    LlmMessage::assistant(format!("answer {i}"))
                }
            })
            .collect()
    }

    #[test]
    fn the_old_part_becomes_one_message_and_the_rest_is_untouched() {
        let provider = Summarizer::saying("they were fixing the parser");
        let history = conversation(40);

        let compacted = compact(&session(provider), &history, keep(), &|| {})
            .unwrap()
            .expect("a shorter history");

        assert_eq!(compacted.folded, 40 - KEEP);
        assert_eq!(compacted.history.len(), 1 + KEEP);
        assert!(compacted.history[0]
            .content
            .as_deref()
            .unwrap()
            .starts_with(SUMMARY_PREFIX));
        assert_eq!(&compacted.history[1..], &history[40 - KEEP..]);
    }

    /// The summarizer never mentioned the file; the summary names it anyway,
    /// because it is taken from the folded calls rather than from the prose.
    #[test]
    fn the_summary_names_the_files_the_folded_part_changed() {
        let provider = Summarizer::saying("they were fixing the parser");
        let mut history = vec![
            LlmMessage { tool_calls: vec![LlmToolCall { id: "w".into(), name: "writeFile".into(), arguments: r#"{"path":"src/parser.rs"}"#.into() }], ..LlmMessage::assistant("") },
            LlmMessage::tool_result("w", "ok"),
        ];
        history.extend(conversation(40));

        let compacted = compact(&session(provider), &history, keep(), &|| {})
            .unwrap()
            .expect("a shorter history");

        assert!(compacted.history[0]
            .content
            .as_deref()
            .unwrap()
            .ends_with("they were fixing the parser\n\n<modified-files>\nsrc/parser.rs\n</modified-files>"));
    }

    /// A rewound branch is told as what was tried, under its own prefix and
    /// instructions, and without the file lists: its files were put back.
    #[test]
    fn a_rewound_branch_is_summarized_as_what_was_tried() {
        let provider = Summarizer::saying("  the parser fix broke the lexer tests  ");
        let abandoned = [
            LlmMessage::user("fix the parser"),
            LlmMessage { tool_calls: vec![LlmToolCall { id: "w".into(), name: "writeFile".into(), arguments: r#"{"path":"src/parser.rs"}"#.into() }], ..LlmMessage::assistant("") },
            LlmMessage::tool_result("w", "ok"),
        ];
        let message = summarize_branch(&session(provider.clone()), &abandoned).unwrap().expect("a summary");
        assert_eq!(message.role, LlmMessage::user("").role);
        assert_eq!(
            message.content.as_deref(),
            Some(format!("{}\n\nthe parser fix broke the lexer tests", compaction::BRANCH_SUMMARY_PREFIX).as_str())
        );
        let asked = provider.asked.lock().unwrap();
        assert!(asked[0].tools.is_empty());
        assert_eq!(asked[0].messages[0].content.as_deref(), Some(BRANCH_SUMMARY_INSTRUCTIONS));
        assert!(asked[0].messages[1].content.as_deref().unwrap().contains("fix the parser"));
    }

    #[test]
    fn a_branch_with_nothing_in_it_or_an_empty_summary_is_no_message() {
        let provider = Summarizer::saying("a summary");
        assert_eq!(summarize_branch(&session(provider.clone()), &[]).unwrap(), None);
        assert!(provider.asked.lock().unwrap().is_empty(), "nothing asked for nothing");
        let silent = Summarizer::saying("   ");
        assert_eq!(summarize_branch(&session(silent), &[LlmMessage::user("go")]).unwrap(), None);
    }

    /// The request meant to save context must not carry the tool schemas —
    /// and a summarizer with tools tries to use them.
    #[test]
    fn the_summarizer_is_asked_for_prose_and_nothing_else() {
        let provider = Summarizer::saying("a summary");
        compact(&session(provider.clone()), &conversation(40), keep(), &|| {}).unwrap();

        let asked = provider.asked.lock().unwrap();
        assert_eq!(asked.len(), 1);
        assert!(asked[0].tools.is_empty());
        assert_eq!(asked[0].messages.len(), 2, "instructions, then the transcript");
        assert!(asked[0].messages[1]
            .content
            .as_deref()
            .unwrap()
            .contains("question 0"));
    }

    /// Replacing half a conversation with nothing is worse than leaving it
    /// long.
    #[test]
    fn an_empty_summary_changes_nothing() {
        let provider = Arc::new(Summarizer {
            answer: Ok(Some("   ".to_string())),
            asked: Mutex::new(Vec::new()),
        });

        assert_eq!(
            compact(&session(provider), &conversation(40), keep(), &|| {}).unwrap(),
            None
        );
    }

    #[test]
    fn a_summary_that_never_arrived_changes_nothing_either() {
        let provider = Arc::new(Summarizer {
            answer: Ok(None),
            asked: Mutex::new(Vec::new()),
        });

        assert_eq!(
            compact(&session(provider), &conversation(40), keep(), &|| {}).unwrap(),
            None
        );
    }

    /// Nothing to fold: the conversation is short, and whatever overflowed
    /// the window is not the history's length.
    #[test]
    fn a_short_conversation_is_not_worth_a_request() {
        let provider = Summarizer::saying("a summary");
        assert_eq!(
            compact(&session(provider.clone()), &conversation(4), keep(), &|| {}).unwrap(),
            None
        );
        assert!(provider.asked.lock().unwrap().is_empty(), "asked anyway");
    }

    /// The window says "compacting" on `started`: a pass that never asks for
    /// a summary must not have said it, and one that does says it once, before
    /// the request rather than after it.
    #[test]
    fn a_pass_says_it_started_only_when_it_asks_for_a_summary() {
        let provider = Summarizer::saying("a summary");
        let session = session_with_window(provider.clone(), 10_000);
        let calls = std::cell::Cell::new(0);
        let asked_before = std::cell::Cell::new(None);
        let started = || {
            calls.set(calls.get() + 1);
            asked_before.set(Some(provider.asked.lock().unwrap().len()));
        };

        compact(&session, &conversation(4), keep(), &started).unwrap();
        compact_if_needed(&session, bare(), &conversation(40), false, &started).unwrap();
        assert_eq!(calls.get(), 0, "said it started with nothing to fold");

        compact_if_needed(&session, bare(), &long(), true, &started).unwrap();
        assert_eq!(calls.get(), 1);
        assert_eq!(asked_before.get(), Some(0), "said it only after asking");
    }

    #[test]
    fn a_failed_summary_is_reported_rather_than_guessed_at() {
        let provider = Arc::new(Summarizer {
            answer: Err(LlmError::Http("http status 500".to_string())),
            asked: Mutex::new(Vec::new()),
        });

        assert!(compact(&session(provider), &conversation(40), keep(), &|| {}).is_err());
    }

    /// The app talks to gateways it knows nothing about. Compacting against
    /// a guessed window would throw away conversation to solve a problem that
    /// may not exist.
    #[test]
    fn without_a_known_window_nothing_happens_on_its_own() {
        let provider = Summarizer::saying("a summary");

        assert_eq!(compact_if_needed(&session(provider.clone()), bare(), &long(), false, &|| {}).unwrap(), None);
        assert!(provider.asked.lock().unwrap().is_empty());
    }

    /// What stays is a quarter of the window: two of these thousand-token
    /// messages in a 10 000-token one.
    #[test]
    fn a_conversation_filling_its_window_is_folded_before_it_fails() {
        let provider = Summarizer::saying("a summary");

        let compacted = compact_if_needed(&session_with_window(provider, 10_000), bare(), &long(), false, &|| {})
            .unwrap()
            .expect("a shorter history");
        assert_eq!(compacted.folded, 38);
    }

    /// The summarizer reads what fits in half the window whole, not the
    /// first lines of each message.
    #[test]
    fn the_summarizer_reads_the_folded_part_whole_when_it_fits() {
        let provider = Summarizer::saying("a summary");
        compact(&session_with_window(provider.clone(), 1_000_000), &long(), keep(), &|| {}).unwrap();
        let asked = provider.asked.lock().unwrap();
        let transcript = asked[0].messages[1].content.as_deref().unwrap();
        assert!(!transcript.contains("omitted"), "cut although half the window holds it");
    }

    #[test]
    fn a_conversation_with_room_to_spare_is_left_alone() {
        let provider = Summarizer::saying("a summary");
        let history = conversation(40);

        assert_eq!(
            compact_if_needed(&session_with_window(provider.clone(), 1_000_000), bare(), &history, false, &|| {})
                .unwrap(),
            None
        );
        assert!(provider.asked.lock().unwrap().is_empty());
    }

    /// What an empty chat costs. A meter reading zero over a window with
    /// ~4 000 tokens already committed is a gauge that is not connected to
    /// anything — and it reads as reassurance.
    #[test]
    fn a_conversation_that_has_not_started_already_costs_something() {
        let provider = Summarizer::saying("a summary");
        let usage = usage(&session_with_window(provider, 200_000), bare(), &[]);

        assert_eq!(usage.conversation, 0);
        assert!(usage.instructions > 0, "the prompt is free");
        assert!(usage.tools > 0, "the schemas are free");
        assert_eq!(usage.total, usage.instructions + usage.tools);
    }

    /// The three parts behave differently, and that is the reason for three:
    /// folding the conversation shortens one of them and leaves the others
    /// exactly where they were.
    #[test]
    fn only_the_conversation_moves_when_the_conversation_does() {
        let provider = Summarizer::saying("a summary");
        let session = session_with_window(provider, 200_000);

        let empty = usage(&session, bare(), &[]);
        let talking = usage(&session, bare(), &conversation(40));

        assert!(talking.conversation > empty.conversation);
        assert_eq!(talking.instructions, empty.instructions);
        assert_eq!(talking.tools, empty.tools);
        assert_eq!(talking.total, empty.total + talking.conversation);
    }

    /// The meter's scale and the threshold have to be the same threshold.
    /// A gauge whose red zone is not where compaction happens is worse than
    /// no gauge.
    #[test]
    fn the_mark_on_the_meter_is_where_a_pass_actually_starts() {
        let provider = Summarizer::saying("a summary");
        let history = conversation(40);
        let session = session_with_window(provider, 200_000);
        let at = usage(&session, bare(), &history).compacts_at.expect("a known window");

        assert!(!compaction::should_compact(at - 1, Some(200_000)));
        assert!(compaction::should_compact(at, Some(200_000)));
    }

    /// No window means a number with no scale. Inventing one would draw a
    /// ring that fills against a guess.
    #[test]
    fn without_a_window_there_is_a_total_and_no_scale() {
        let provider = Summarizer::saying("a summary");
        let usage = usage(&session(provider), bare(), &conversation(40));

        assert!(usage.total > 0);
        assert_eq!(usage.limit, None);
        assert_eq!(usage.compacts_at, None);
    }

    /// A typo in the settings field, read as a window of zero, would fill the
    /// ring and promise to fold at nothing. The threshold already treats it as
    /// "not configured"; the meter has to agree, or the two disagree about the
    /// same number.
    #[test]
    fn a_window_of_zero_is_no_window_here_too() {
        let provider = Summarizer::saying("a summary");
        let usage = usage(&session_with_window(provider, 0), bare(), &conversation(40));

        assert_eq!(usage.limit, None);
        assert_eq!(usage.compacts_at, None);
    }

    /// The failure this closes: the prompt and the tool schemas are the
    /// largest fixed item in every request and neither is a message, so the
    /// estimate could not see them. A window measured by the conversation
    /// alone reads as having room it does not have, and the pass that was
    /// supposed to happen before the wall happens after it.
    ///
    /// The window is worked out from the real numbers rather than written
    /// down: editing the prompt or a tool's description must not turn this
    /// into a test of a stale constant.
    #[test]
    fn the_prompt_and_the_schemas_are_charged_for() {
        let provider = Summarizer::saying("a summary");
        let history = long();
        let conversation_only = compaction::estimate_tokens(&history);
        let frame = frame_with(ConversationMode::Agent, &[], &[], &server());
        // Each omission would leave the others looking like a working estimate.
        assert!(frame.instructions > 0, "the system prompt was not counted");
        assert!(frame.tools > 0, "the tool schemas were not counted");
        assert!(frame.mcp > 0, "the servers' schemas were not counted");

        // The threshold halfway through the server's schemas: roomy for the
        // conversation with the bare frame, full once the server is on it.
        let at = conversation_only + bare().total() + frame.mcp / 2;
        let limit = (at as u64 * 100 / compaction::TRIGGER_PERCENT) as u32;
        assert!(
            !compaction::should_compact(conversation_only, Some(limit)),
            "the window has to be roomy for the conversation alone, or this proves nothing"
        );
        let session = session_with_window(provider, limit);
        assert!(
            compact_if_needed(&session, bare(), &history, false, &|| {}).unwrap().is_none(),
            "without the server it fits — so the server is what tips it"
        );
        assert!(
            compact_if_needed(&session, frame, &history, false, &|| {}).unwrap().is_some(),
            "the fixed cost of the request was not counted"
        );
    }

    /// CU-3: the measured prompt is the prompt a turn sends — the shell
    /// described, not named — or the anchor's system hash never matches
    /// between turns and the meter falls back to the estimate for good.
    #[test]
    fn the_measured_system_part_is_the_one_a_turn_sends() {
        // Its own app directory: the catalog and the settings are read twice
        // here, and another test's directory installed between the reads would
        // make the two prompts differ for no reason of the code's.
        crate::testing::with_app_dir("measured-prompt-app", || {
            let root = crate::testing::temp_dir("measured-prompt");
            let (_, system, _) = crate::services::chat::turn_setup::next_folder_frame(None, Some(&root), ConversationMode::Agent, None, &[], None);
            let shell = crate::infra::process::shells::for_commands();
            let described = crate::domain::chat::command_exec::describe_shell(&shell.program, crate::infra::process::process_runner::probe_shell(&shell).as_ref());
            let skills = crate::services::agents::skills::enabled_catalog(Some(&root)).unwrap_or_default();
            let rules = crate::services::agents::project_rules::load(&root);
            let today = crate::services::chat::llm_chat::today();
            let sent = prompt::system_messages(&prompt::TurnContext {
                mode: ConversationMode::Agent,
                workspace: &root,
                scratch: false,
                shell: &described,
                today: &today,
                skills: &skills,
                rules: &rules,
                worktree_of: None,
                worktree_base: None,
                parallel: None,
                agent_prompt: Default::default(),
                language: crate::infra::stores::settings_store::load().ok().map(|s| s.llm.reply_language.name(s.ui_language)),
                mcp_servers: McpTools::default().notes(),
            });
            let hash = |messages: &[LlmMessage]| crate::domain::llm::request_marker::fingerprint(messages, &[], &[]).system;
            assert_eq!(hash(&system), hash(&sent));
        });
    }

    /// CU-3: the trigger decides on the anchored total. An estimate that fits
    /// is not the number anymore: the provider's own count for the same
    /// history crosses the threshold and folds; a stale anchor falls back to
    /// the estimate and leaves the conversation alone.
    #[test]
    fn the_fold_trigger_decides_on_the_anchored_total() {
        let provider = Summarizer::saying("a summary");
        let session = session_with_window(provider.clone(), 100_000);
        let history = long();
        let current = crate::domain::llm::request_marker::fingerprint(&[], &[], &history);
        let anchor = Anchor { prompt_tokens: 95_000, fingerprint: current.clone(), provider_id: "test".into(), model: "m".into() };
        assert!(compact_if_needed(&session, bare(), &history, false, &|| {}).unwrap().is_none(), "the estimate alone fits");
        assert!(anchored_compact_if_needed(&session, bare(), &history, false, &|| {}, Some(&anchor), &current).unwrap().is_some(), "the anchored total crosses 90%");
        let stale = Anchor { fingerprint: crate::domain::llm::request_marker::fingerprint(&[], &[], &conversation(2)), ..anchor.clone() };
        assert!(anchored_compact_if_needed(&session, bare(), &history, false, &|| {}, Some(&stale), &current).unwrap().is_none(), "a rewritten history falls back to the estimate");
    }

    /// CU-3: the meter's parts sum to the anchored total, not to the estimate.
    #[test]
    fn the_meter_parts_sum_to_the_anchored_total() {
        let provider = Summarizer::saying("a summary");
        let session = session_with_window(provider, 100_000);
        let history = long();
        let current = crate::domain::llm::request_marker::fingerprint(&[], &[], &history);
        let anchor = Anchor { prompt_tokens: 95_000, fingerprint: current.clone(), provider_id: "test".into(), model: "m".into() };
        let usage = anchored_usage(&session, bare(), &history, Some(&anchor), &current);
        assert_eq!(usage.total, 95_000);
        assert!(usage.anchored, "the meter names the provider's count as its source");
        assert_eq!(usage.instructions + usage.skills + usage.tools + usage.mcp + usage.conversation, 95_000);
        assert!(!anchored_usage(&session, bare(), &history, None, &current).anchored, "no anchor: an estimate, and said so");
    }

    /// Asking for it outright skips the threshold — and nothing else. A
    /// conversation with nothing worth folding stays as it is whoever asked.
    #[test]
    fn asking_for_it_skips_the_threshold_but_not_the_plan() {
        let provider = Summarizer::saying("a summary");
        let session = session_with_window(provider.clone(), 10_000);

        assert!(compact_if_needed(&session, bare(), &long(), true, &|| {})
            .unwrap()
            .is_some());
        assert_eq!(compact_if_needed(&session, bare(), &conversation(4), true, &|| {}).unwrap(), None);
    }

    /// The pair rule of `plan_compaction`, seen from the outside: what comes
    /// back must be a history a provider would accept.
    #[test]
    fn the_shorter_history_never_opens_with_an_orphaned_tool_result() {
        let provider = Summarizer::saying("a summary");
        let mut history = conversation(30);
        history.push(LlmMessage {
            role: crate::domain::llm::llm::LlmRole::Assistant,
            content: None,
            tool_call_id: None,
            tool_calls: vec![LlmToolCall {
                id: "c1".to_string(),
                name: "readFile".to_string(),
                arguments: "{}".to_string(),
            }],
            native_content: None,
            images: Vec::new(),
        });
        for _ in 0..11 {
            history.push(LlmMessage {
                role: crate::domain::llm::llm::LlmRole::Tool,
                content: Some("ok".to_string()),
                tool_call_id: Some("c1".to_string()),
                tool_calls: Vec::new(),
                native_content: None,
                images: Vec::new(),
            });
        }

        let compacted = compact(&session(provider), &history, keep(), &|| {})
            .unwrap()
            .expect("a shorter history");

        assert_ne!(compacted.history[1].role, crate::domain::llm::llm::LlmRole::Tool);
    }
}


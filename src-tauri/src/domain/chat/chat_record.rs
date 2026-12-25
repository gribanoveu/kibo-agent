//! What a saved conversation looks like on disk, and nothing else.
//!
//! Its own file because it is a contract with two other parties: the frontend,
//! which reads these fields back to redraw a transcript, and every future
//! build of this app, which has to read what this one wrote. Changing a field
//! here is a data migration; changing it inside the store would look like an
//! edit to a struct.
//!
//! Two lists are kept, not one. `messages` is what the model sees and `blocks`
//! is what the reader sees, and they are not derivable from each other: one
//! tool call is two messages and one block, and a collapsed detail is a block
//! with no message at all. Reconstructing either from the other would lose
//! whichever half was guessed.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use thiserror::Error;

use crate::domain::chat::chat_role::ChatRole;
use crate::domain::pages::kube::KubePin;
use crate::domain::chat::compaction::SUMMARY_PREFIX;
use crate::domain::llm::llm::{LlmError, LlmMessage, LlmRole};
use crate::domain::chat::tools::Task;

/// Bumped when a field this build reads stops meaning what it meant. Adding a
/// field with `#[serde(default)]` is not that: an older record still loads.
pub const CHAT_SCHEMA_VERSION: u32 = 1;

/// Where Chat mode's conversations are filed: they are about no folder, and
/// no open folder's listing reaches them — a folder's path is never empty.
pub const NO_FOLDER: &str = "";

/// Which set of chat folders a list draws from. Chat mode keeps its own; every
/// project shares one, so a folder can hold chats of several projects — a
/// folder is a view of chats, and a chat still lives in its own project.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum GroupList {
    Chat,
    Projects,
}

impl GroupList {
    /// The key the folders of this set are filed under. A project's path is
    /// never `*`, nor empty.
    pub fn key(self) -> &'static str {
        match self {
            GroupList::Chat => NO_FOLDER,
            GroupList::Projects => "*",
        }
    }

    /// The set a chat filed under `workspace` takes its folder from.
    pub fn of_workspace(workspace: &str) -> Self {
        if workspace == NO_FOLDER { GroupList::Chat } else { GroupList::Projects }
    }
}

/// Longest title derived from a first message. Past this the sidebar elides it
/// anyway, and the rest is only weight in every listing.
const TITLE_CHARS: usize = 60;

#[derive(Debug, Error)]
pub enum ChatError {
    #[error("app directory: {0}")]
    AppDir(String),
    #[error("chat store: {0}")]
    Store(String),
    #[error("could not write the chat: {0}")]
    Write(String),
    #[error("this chat is not readable: {0}")]
    Parse(serde_json::Error),
    #[error("this chat was saved by a newer version of the app (format {0})")]
    UnsupportedVersion(u32),
    #[error("not a chat id: {0}")]
    BadId(String),
    #[error("no such chat: {0}")]
    NotFound(String),
    #[error("a folder named \"{0}\" already exists")]
    AlreadyExists(String),
    #[error("a folder's name cannot be empty")]
    EmptyName,
    #[error("could not name the chat: {0}")]
    Naming(#[from] LlmError),
    /// A move or delete asked of a chat whose turn is still running.
    #[error("this chat has a turn running or waiting for an answer — finish or stop it before moving or deleting it")]
    TurnRunning,
}

impl crate::domain::ui::ui_text::UiText for ChatError {
    fn code(&self) -> &'static str {
        match self {
            Self::AppDir(_) => "chat.app_dir",
            Self::Store(_) => "chat.store",
            Self::Write(_) => "chat.write",
            Self::Parse(_) => "chat.parse",
            Self::UnsupportedVersion(_) => "chat.unsupported_version",
            Self::BadId(_) => "chat.bad_id",
            Self::NotFound(_) => "chat.not_found",
            Self::AlreadyExists(_) => "chat.already_exists",
            Self::EmptyName => "chat.empty_name",
            Self::Naming(_) => "chat.naming",
            Self::TurnRunning => "chat.turn_running",
        }
    }

    fn params(&self) -> Vec<(&'static str, String)> {
        match self {
            Self::AppDir(detail) | Self::Store(detail) | Self::Write(detail) => {
                vec![("reason", detail.clone())]
            }
            Self::Parse(e) => crate::domain::ui::ui_text::reason(e),
            Self::UnsupportedVersion(format) => vec![("format", format.to_string())],
            Self::BadId(id) | Self::NotFound(id) => vec![("id", id.clone())],
            Self::AlreadyExists(name) => vec![("name", name.clone())],
            Self::Naming(e) => crate::domain::ui::ui_text::reason(e),
            Self::EmptyName | Self::TurnRunning => Vec::new(),
        }
    }
}

#[cfg(test)]
impl ChatError {
    pub fn ui_samples() -> Vec<Self> {
        vec![
            Self::AppDir("no home".into()),
            Self::Store("locked".into()),
            Self::Write("disk full".into()),
            Self::Parse(serde_json::from_str::<u8>("x").unwrap_err()),
            Self::UnsupportedVersion(99),
            Self::BadId("../x".into()),
            Self::NotFound("c1".into()),
            Self::AlreadyExists("group".into()),
            Self::EmptyName,
            Self::Naming(LlmError::Message("no model".into())),
            Self::TurnRunning,
        ]
    }
}

/// The provider and model a chat speaks with — its own, so a pick in
/// another chat never moves it. `model: None` means "auto": the provider's
/// own pin decides, as it does for a new chat.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ChatModel {
    pub provider: String,
    pub model: Option<String>,
}

/// One conversation, whole.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatRecord {
    pub schema_version: u32,
    pub id: String,
    /// The folder the conversation was about. The sidebar lists by it: a
    /// chat about another project is not this project's history.
    pub workspace: String,
    pub title: String,
    pub created_at: i64,
    pub updated_at: i64,
    /// What the model sees.
    pub messages: Vec<LlmMessage>,
    /// What the reader sees — opaque here on purpose. Block shapes belong to
    /// the frontend and change more often than this file; parsing them here
    /// would mean a Rust change every time a card gains a field, and a load
    /// that fails over a field Rust never uses.
    pub blocks: Value,
    pub todos: Vec<Task>,
    /// The plan document, as last written or edited. Absent in chats saved
    /// before plans existed, and in chats that never had one.
    #[serde(default)]
    pub plan: Option<String>,
    /// The chat this one was branched from, if it was. A branch starts as a
    /// copy of the earlier part of that chat, so it shares its title — this
    /// is what tells the two apart in the sidebar. Nothing is kept in step:
    /// the original may since have been deleted.
    #[serde(default)]
    pub branched_from: Option<String>,
    /// Who the model was in a Chat mode conversation; `None` for the agent's.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub role: Option<ChatRole>,
    /// The cluster a Kubernetes chat is pinned to — its own, so another chat's
    /// pick never moves it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kube: Option<KubePin>,
    /// The branch this chat's worktree started from; `None` outside one moved
    /// there by the parallel-session offer.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub worktree_base: Option<String>,
    /// The git branch its folder had checked out when it was last saved — the
    /// branch the chat works on. The folder is shared by all its chats, so
    /// another chat's switch moves the folder, never this.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub git_branch: Option<String>,
    /// The commit `HEAD` pointed at when the chat was first saved — what
    /// "this chat's work" is measured from. Set once and never rewritten,
    /// like `created_at`; absent in chats saved before the marker existed
    /// and in those begun before their folder's first commit.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub head_at_start: Option<String>,
    /// The provider and model this chat speaks with. Kept beside the record
    /// in the store's columns, never in the body: `load` fills it from them,
    /// `upsert` clears it before writing one, and a body that carries the key
    /// anyway is not read. `None` for a chat not pinned yet — one saved
    /// before the columns existed — and the global choice speaks for it.
    #[serde(skip_deserializing, skip_serializing_if = "Option::is_none")]
    pub model: Option<ChatModel>,
}

/// A row in the sidebar. Deliberately not the whole record: listing a folder
/// of long conversations to draw ten titles is the one operation that has to
/// stay cheap.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatSummary {
    pub id: String,
    pub title: String,
    pub updated_at: i64,
    pub branched_from: Option<String>,
    /// Filed away from the list. Kept by the store beside the record rather
    /// than in it, so a record alone says `false`.
    #[serde(default)]
    pub archived: bool,
    /// Held above the list, ahead of every day group. Kept beside the record
    /// for the same reason as `archived`: pinning is not something said in
    /// the chat, so a record alone says `false`.
    #[serde(default)]
    pub pinned: bool,
    /// The folder the chat was moved to — the id of a `chat_groups` row of
    /// the same workspace, `None` for unfiled chats and for rows saved
    /// before folders existed.
    #[serde(default)]
    pub group: Option<String>,
    /// Who the model is in a Chat mode conversation, for the row's sign.
    /// `None` for the agent's, and for a chat last saved before rows kept it.
    #[serde(default)]
    pub role: Option<ChatRole>,
    /// The chat's own branch, for telling it from the folder's; `None`
    /// outside a repository and for a chat last saved before rows kept it.
    #[serde(default)]
    pub git_branch: Option<String>,
}

impl From<&ChatRecord> for ChatSummary {
    fn from(record: &ChatRecord) -> Self {
        Self {
            id: record.id.clone(),
            title: record.title.clone(),
            updated_at: record.updated_at,
            branched_from: record.branched_from.clone(),
            archived: false,
            pinned: false,
            group: None,
            role: record.role,
            git_branch: record.git_branch.clone(),
        }
    }
}

/// A folder the sidebar files chats under — a theme of work, not a date.
/// Rows carry the id only; the name and order are the folder's own.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatGroup {
    pub id: String,
    pub name: String,
    pub position: i64,
}

/// Reads one stored chat, reporting a version it does not understand as
/// exactly that.
///
/// The version is read before the record, because a newer format is not a
/// syntax error and must not be reported as one: the difference decides
/// whether the file is worth keeping untouched or worth telling the user
/// about. Unknown *fields* are ignored — that is serde's default and the
/// reason adding one does not need a new version.
pub fn parse(text: &str) -> Result<ChatRecord, ChatError> {
    let value: Value = serde_json::from_str(text).map_err(ChatError::Parse)?;
    let version = value
        .get("schemaVersion")
        .and_then(Value::as_u64)
        .unwrap_or(0) as u32;
    if version > CHAT_SCHEMA_VERSION {
        return Err(ChatError::UnsupportedVersion(version));
    }
    serde_json::from_value(value).map_err(ChatError::Parse)
}

/// A name for a conversation, taken from the first thing the user said.
///
/// The name the window starts with, and the one kept when asking the model
/// for a better one fails — see `services::chat::chat_title`.
pub fn derive_title(messages: &[LlmMessage], blocks: &Value) -> String {
    let first = first_question(messages, blocks).unwrap_or("");
    let line = first.lines().map(str::trim).find(|line| !line.is_empty());

    match line {
        None => "New chat".to_string(),
        Some(line) if line.chars().count() <= TITLE_CHARS => line.to_string(),
        Some(line) => {
            let cut: String = line.chars().take(TITLE_CHARS).collect();
            // Cut on a word where there is one nearby, so the title does not
            // end mid-word for the sake of four characters.
            let cut = match cut.rsplit_once(' ') {
                Some((head, _)) if head.chars().count() >= TITLE_CHARS / 2 => head.to_string(),
                _ => cut,
            };
            format!("{}…", cut.trim_end())
        }
    }
}

/// The first thing the user said, whole.
///
/// Read from the transcript, which keeps every message. The model's copy is
/// only the fallback, past its summary: once a chat is compacted its first user
/// message is the summary, and every compacted chat had the summary's name.
pub fn first_question<'a>(messages: &'a [LlmMessage], blocks: &'a Value) -> Option<&'a str> {
    let bubble = blocks
        .as_array()
        .into_iter()
        .flatten()
        .find(|block| block.get("kind").and_then(Value::as_str) == Some("user"))
        .and_then(|block| block.get("text"))
        .and_then(Value::as_str);
    bubble.or_else(|| {
        messages
            .iter()
            .filter(|message| message.role == LlmRole::User)
            .filter_map(|message| message.content.as_deref())
            .find(|text| !text.starts_with(SUMMARY_PREFIX))
    })
}

/// What the model is told when it is asked to name a chat.
pub const TITLE_PROMPT: &str = "Name the conversation that starts with the user's message below. \
Reply with the name only: 3 to 6 words, in the language of the message, no quotes, no trailing period. \
Do not answer the message.";

/// How much of the first message the model is shown to name the chat: the
/// gist is in its opening, and a pasted log is not worth paying for.
pub const TITLE_QUESTION_CHARS: usize = 1000;

/// The model's reply as a chat's name, or `None` when it is not one: empty,
/// or longer than a name the sidebar would show — an answer to the question
/// rather than a name for it.
pub fn clean_title(reply: &str) -> Option<String> {
    let line = reply.lines().map(str::trim).find(|line| !line.is_empty())?;
    let line = line.trim_start_matches(|c: char| matches!(c, '#' | '*')).trim();
    let line = line.strip_prefix("Title:").unwrap_or(line).trim();
    let line = line.trim_matches(|c: char| c.is_whitespace() || matches!(c, '"' | '\'' | '«' | '»' | '`' | '*'));
    let line = line.strip_suffix('.').unwrap_or(line).trim_end();
    (!line.is_empty() && line.chars().count() <= TITLE_CHARS).then(|| line.to_string())
}

/// Ids come back from the window and become the store's key. Anything
/// that is not a plain identifier is refused rather than sanitised: a chat id
/// is generated by the app, so an id with a slash in it is not a chat.
pub fn check_id(id: &str) -> Result<(), ChatError> {
    let ok = !id.is_empty()
        && id.len() <= 64
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    if ok {
        Ok(())
    } else {
        Err(ChatError::BadId(id.to_string()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The window names a set as `"chat"` or `"projects"`; a project's chat
    /// takes the projects' folders, Chat mode's its own, and the two sets are
    /// filed apart — and never under a path a project could have.
    #[test]
    fn a_folder_set_is_chat_modes_or_the_projects() {
        let read = |name: &str| serde_json::from_value::<GroupList>(serde_json::json!(name)).unwrap();
        assert_eq!((read("chat"), read("projects")), (GroupList::Chat, GroupList::Projects));
        assert_eq!(GroupList::of_workspace(NO_FOLDER), GroupList::Chat);
        assert_eq!(GroupList::of_workspace("/work/api"), GroupList::Projects);
        assert_ne!(GroupList::Chat.key(), GroupList::Projects.key());
        assert!(!std::path::Path::new(GroupList::Projects.key()).is_absolute());
    }

    fn record() -> ChatRecord {
        ChatRecord {
            schema_version: CHAT_SCHEMA_VERSION,
            id: "abc".to_string(),
            workspace: "/repo".to_string(),
            title: "Fix the parser".to_string(),
            created_at: 10,
            updated_at: 20,
            messages: vec![LlmMessage::user("fix the parser")],
            blocks: serde_json::json!([{ "kind": "user", "id": "user:0", "text": "fix the parser" }]),
            todos: Vec::new(),
            plan: None,
            branched_from: None,
            role: None,
            kube: None,
            worktree_base: None,
            git_branch: None,
            head_at_start: None,
            model: None,
        }
    }

    /// The whole point of the file: these names are what an older build will
    /// look for. A rename that only this build knows about is a chat that
    /// silently loses its transcript.
    #[test]
    fn the_stored_shape_is_the_documented_one() {
        let value = serde_json::to_value(record()).unwrap();
        let object = value.as_object().unwrap();

        let mut keys: Vec<&str> = object.keys().map(String::as_str).collect();
        keys.sort_unstable();
        assert_eq!(
            keys,
            [
                "blocks",
                "branchedFrom",
                "createdAt",
                "id",
                "messages",
                "plan",
                "schemaVersion",
                "title",
                "todos",
                "updatedAt",
                "workspace",
            ]
        );
        assert_eq!(object["schemaVersion"], 1);
    }

    /// Chats saved before plans existed have no `plan` key, and must still
    /// open — as chats without a plan.
    #[test]
    fn a_chat_saved_before_plans_opens_without_one() {
        let mut value = serde_json::to_value(record()).unwrap();
        value.as_object_mut().unwrap().remove("plan");
        let loaded: ChatRecord = serde_json::from_value(value).unwrap();
        assert_eq!(loaded.plan, None);
    }

    /// The pin travels to the window on the record, but the body is not
    /// where it is read from: a body carrying the key — a foreign writer,
    /// a hand edit — opens unpinned, and the store's column decides.
    #[test]
    fn a_pin_in_the_body_is_not_read() {
        let mut value = serde_json::to_value(record()).unwrap();
        value["model"] = serde_json::json!({ "provider": "p", "model": "m" });
        assert_eq!(parse(&value.to_string()).unwrap().model, None);

        let mut pinned = record();
        pinned.model = Some(ChatModel { provider: "p".to_string(), model: None });
        let value = serde_json::to_value(&pinned).unwrap();
        assert_eq!(value["model"]["provider"], "p", "the window is told");
    }

    /// Every chat saved before branching existed is a chat that was not
    /// branched from anything.
    #[test]
    fn a_chat_saved_before_branches_is_not_a_branch() {
        let mut value = serde_json::to_value(record()).unwrap();
        value.as_object_mut().unwrap().remove("branchedFrom");
        let loaded: ChatRecord = serde_json::from_value(value).unwrap();
        assert_eq!(loaded.branched_from, None);
    }

    #[test]
    fn a_record_round_trips() {
        let text = serde_json::to_string(&record()).unwrap();
        assert_eq!(parse(&text).unwrap(), record());
    }

    /// A field this build has never heard of is the normal way the format
    /// grows. Refusing it would make every older build unable to open a chat
    /// a newer one merely annotated.
    #[test]
    fn an_unknown_field_is_ignored() {
        let mut value = serde_json::to_value(record()).unwrap();
        value["somethingNewer"] = serde_json::json!(true);

        assert_eq!(parse(&value.to_string()).unwrap(), record());
    }

    /// Told apart from damage on purpose: the store leaves a newer chat alone,
    /// and it can only do that if it knows which of the two this is.
    #[test]
    fn a_newer_format_is_reported_as_a_version_not_as_damage() {
        let mut value = serde_json::to_value(record()).unwrap();
        value["schemaVersion"] = serde_json::json!(CHAT_SCHEMA_VERSION + 1);

        match parse(&value.to_string()) {
            Err(ChatError::UnsupportedVersion(v)) => assert_eq!(v, CHAT_SCHEMA_VERSION + 1),
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn damage_is_reported_as_damage() {
        assert!(matches!(parse("{ not json"), Err(ChatError::Parse(_))));
    }

    #[test]
    fn the_title_is_the_first_thing_the_user_said() {
        let messages = vec![
            LlmMessage::system("you are an agent"),
            LlmMessage::user("why does the parser drop the last token?"),
            LlmMessage::assistant("because…"),
        ];
        assert_eq!(
            derive_title(&messages, &Value::Null),
            "why does the parser drop the last token?"
        );
    }

    fn bubble(text: &str) -> Value {
        serde_json::json!([{ "kind": "notice", "id": "n", "text": "not this" }, { "kind": "user", "id": "user:1", "text": text }])
    }

    /// Compacted, the model's first user message is the summary. Every chat
    /// compacted was once named after it, and no two could be told apart.
    #[test]
    fn a_compacted_chat_keeps_the_name_of_its_first_question() {
        let messages = vec![
            LlmMessage::user(format!("{SUMMARY_PREFIX}\n\nearlier, the user asked about tokens")),
            LlmMessage::user("and now the lexer?"),
        ];
        assert_eq!(derive_title(&messages, &bubble("why does it drop the token?")), "why does it drop the token?");
        // With no transcript to read, the first message that is not the summary.
        assert_eq!(derive_title(&messages, &Value::Null), "and now the lexer?");
    }

    /// A chat begun with `/init` is named after the command, not the page of
    /// prompt it sent — the model's copy has the prompt, the bubble the command.
    #[test]
    fn a_chat_begun_with_a_command_is_named_after_the_command() {
        let blocks = serde_json::json!([{ "kind": "user", "id": "user:0", "text": "/init the IPC layer", "sent": "Your task is to study this repository" }]);
        let messages = [LlmMessage::user("Your task is to study this repository")];
        assert_eq!(derive_title(&messages, &blocks), "/init the IPC layer");
    }

    #[test]
    fn a_long_title_is_cut_on_a_word() {
        let long = "please look at the tokenizer and explain why the parser drops the final token";
        let title = derive_title(&[], &bubble(long));

        assert!(title.ends_with('…'), "{title}");
        assert!(title.chars().count() <= TITLE_CHARS + 1, "{title}");
        assert!(!title.contains("  "), "{title}");
        assert!(long.starts_with(title.trim_end_matches('…')), "{title}");
    }

    #[test]
    fn a_chat_with_nothing_said_still_has_a_name() {
        assert_eq!(derive_title(&[], &Value::Null), "New chat");
        assert_eq!(derive_title(&[LlmMessage::user("   ")], &Value::Null), "New chat");
    }

    /// The id is the store's key, and it arrives from the window.
    #[test]
    fn a_reply_becomes_a_name_without_its_dressing() {
        assert_eq!(clean_title("Парсер теряет токен").as_deref(), Some("Парсер теряет токен"));
        assert_eq!(clean_title("\n  \"Fix the parser.\"  \nmore").as_deref(), Some("Fix the parser"));
        assert_eq!(clean_title("**Title:** «Lexer bug»").as_deref(), Some("Lexer bug"));
        assert_eq!(clean_title("# Token loss").as_deref(), Some("Token loss"));
    }

    #[test]
    fn a_reply_that_is_no_name_is_refused() {
        assert_eq!(clean_title(""), None);
        assert_eq!(clean_title("  \n \"\" "), None);
        assert_eq!(clean_title(&"word ".repeat(13)), None);
        assert!(clean_title(&"ы".repeat(TITLE_CHARS)).is_some());
    }

    #[test]
    fn an_id_that_is_not_an_id_is_refused() {
        check_id("0f8c-4a11").unwrap();
        for bad in ["", "../settings", "a/b", "a.json", &"x".repeat(65)] {
            assert!(check_id(bad).is_err(), "accepted {bad:?}");
        }
    }
}

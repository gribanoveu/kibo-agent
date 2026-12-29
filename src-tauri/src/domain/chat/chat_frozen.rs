//! The part of a chat's prompt its first turn read, kept whole.
//!
//! The system prompt comes first in every request, so a change to it is a
//! cache miss on the whole conversation behind it: an agent that kept
//! `AGENTS.md` up to date after each step paid for a 290k history in full on
//! ten turns of thirteen. Said in the prompt as it was, and as it is now in a
//! note at the end of the history (`services::chat::llm_chat::notes`), a change
//! costs the note.
//!
//! The folder is part of it for the same reason: a chat moved to a worktree
//! keeps saying the place it began in, and the move reaches the model as a
//! note. Tools resolve their paths against the live folder regardless.

use serde::{Deserialize, Serialize};

use crate::domain::agents::mcp::ServerNote;
use crate::domain::agents::project_rules::RuleFile;
use crate::domain::agents::skills::Skill;

/// Where the chat's first turn worked: the path the prompt names, the main
/// working tree when that folder is a linked worktree of it, and the branch
/// the move started from. Paths as strings: this is stored, and the prompt
/// prints them.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct FrozenFolder {
    pub workspace: String,
    pub worktree_of: Option<String>,
    pub worktree_base: Option<String>,
    /// A chat's own working folder in the app's data directory (Agent without
    /// an open folder), not a project folder: the prompt describes it as such.
    pub scratch: bool,
}

/// One chat's snapshot, taken by its first turn and never retaken: the files
/// behind the prompt, the warning about the chats beside it, the place it
/// began in, and the skills catalog the prompt lists.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Frozen {
    /// The instruction files and the memory among them.
    pub rules: Vec<RuleFile>,
    /// The shared-tree warning as this chat's first turn saw it.
    pub parallel: Option<String>,
    pub folder: FrozenFolder,
    /// The catalog as the prompt lists it. The folders it names are the first
    /// turn's: `skill` loads from the live folder's own list, not from here.
    pub skills: Vec<Skill>,
    /// What the "MCP servers" section names: the servers worth naming on the
    /// first turn — one with instructions or tools behind the search — and
    /// their own instructions. `None` — a snapshot taken before this field
    /// existed, whose section is read live; `Some([])` — none worth naming
    /// then, and none named later however many are connected.
    ///
    /// The counts are not frozen with the names, and neither are the tools:
    /// an entry carries the server's process, and a call goes to the live
    /// pool (`docs/89-mcp-section-frozen.md`).
    pub mcp: Option<Vec<ServerNote>>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::agents::skills::SkillMeta;

    /// Stored and read back whole: a snapshot that loses a part on the way to
    /// the store would change the prompt on the next turn.
    #[test]
    fn a_snapshot_survives_the_round_trip() {
        let frozen = Frozen {
            rules: vec![RuleFile::new("AGENTS.md", "Run cargo test.")],
            parallel: Some("- Other agent turns are running".into()),
            folder: FrozenFolder {
                workspace: "/repo".into(),
                worktree_of: Some("/main".into()),
                worktree_base: Some("main".into()),
                scratch: false,
            },
            skills: vec![Skill {
                meta: SkillMeta { name: "release".into(), description: "Ship a version".into() },
                dir: "/repo/.claude/skills/release".into(),
            }],
            mcp: Some(vec![ServerNote { server: "tracker".into(), instructions: Some("Find before you purge.".into()), deferred: 2, search_only: 0 }]),
        };

        let text = serde_json::to_string(&frozen).unwrap();
        assert_eq!(serde_json::from_str::<Frozen>(&text).unwrap(), frozen);
    }

    /// A snapshot stored before a field existed still reads: the parts it has
    /// are kept, the rest is empty rather than a failed parse.
    #[test]
    fn a_snapshot_from_before_a_field_reads_without_it() {
        let older = r#"{"rules":[{"name":"AGENTS.md","content":"Run cargo test.","truncated":false}]}"#;

        let frozen: Frozen = serde_json::from_str(older).unwrap();
        assert_eq!(frozen.rules.len(), 1);
        assert_eq!(frozen.folder, FrozenFolder::default());
        assert!(frozen.skills.is_empty() && frozen.parallel.is_none());
    }

    /// The place too: a field added to it later must not cost a chat its
    /// snapshot — the part that is there is kept.
    #[test]
    fn a_place_from_before_a_field_reads_without_it() {
        let older = r#"{"folder":{"workspace":"/repo"}}"#;

        let frozen: Frozen = serde_json::from_str(older).unwrap();
        assert_eq!(frozen.folder.workspace, "/repo");
        assert!(frozen.folder.worktree_of.is_none() && frozen.folder.worktree_base.is_none());

        let empty: Frozen = serde_json::from_str(r#"{"folder":{}}"#).unwrap();
        assert_eq!(empty.folder, FrozenFolder::default(), "a place with nothing in it reads as no place");
    }

    /// `scratch` added later: an older snapshot's folder reads as not scratch,
    /// and a scratch one survives a round trip.
    #[test]
    fn a_folder_without_scratch_reads_as_not_scratch() {
        let older: Frozen = serde_json::from_str(r#"{"folder":{"workspace":"/repo"}}"#).unwrap();
        assert!(!older.folder.scratch);

        let scratch = FrozenFolder { workspace: "/data/agent-chats/c1".into(), scratch: true, ..Default::default() };
        let text = serde_json::to_string(&scratch).unwrap();
        assert_eq!(serde_json::from_str::<FrozenFolder>(&text).unwrap(), scratch);
        assert!(scratch.scratch);
    }
}

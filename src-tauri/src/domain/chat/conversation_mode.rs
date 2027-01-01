//! What the agent is allowed to be this turn.
//!
//! A third axis, independent of the two that already exist. [`ToolScope`] says
//! *where* a tool may reach — a boundary, enforced against the filesystem.
//! [`ApprovalPolicy`] says *who has to agree* before a call runs. This says
//! which tools are offered at all.
//!
//! The user picks no mode: a conversation runs as the Agent. The narrower modes
//! are ones the app starts on its own — a `/review` starts its turn in `Review`,
//! and the `explore` helper runs in `Explore`. They are a real restriction,
//! not advice. A tool the mode does not offer is left out of the request *and*
//! refused if the model asks for it anyway: a model that has seen a tool
//! earlier in a conversation will call it again from memory, and "please
//! don't" in a prompt is not a gate.

use std::collections::HashSet;

use serde::Serialize;

use crate::domain::chat::tools::ToolName;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum ConversationMode {
    /// Everything: read, change, run.
    #[default]
    Agent,
    /// `/review`: the uncommitted change read, checked and reported on.
    /// Not a mode the user picks: the command starts its turn in it.
    Review,
    /// The helper turn `explore` runs: reading only, and no `explore` of its
    /// own, so a helper never sends another. Not a mode the user picks.
    Explore,
}

impl ConversationMode {
    pub const ALL: &'static [ConversationMode] = &[
        ConversationMode::Agent,
        ConversationMode::Review,
        ConversationMode::Explore,
    ];
}

/// Offered in every mode: looking, searching, and reading git history. None of
/// it changes anything, and a mode that could not read would have nothing to
/// be a mode about.
fn base_tools() -> HashSet<ToolName> {
    [
        ToolName::ReadFile,
        ToolName::Grep,
        ToolName::ListFiles,
        ToolName::GitStatus,
        ToolName::GitDiff,
        ToolName::GitBlame,
        ToolName::GitLog,
        ToolName::SemanticSearch,
        ToolName::Skill,
        // A process's output is something to look at; the process may still
        // be running from an earlier round of the same conversation.
        ToolName::ReadOutput,
        // The user's own screen, looked at.
        ToolName::ReadTerminal,
        // The web, read: offered only while Settings → Web search gives the
        // agent a search (`llm_chat::tool_definitions_for`).
        ToolName::WebSearch,
        ToolName::WebFetch,
        // The same through DeepSeek, while the user has that feature on.
        ToolName::DeepseekSearch,
        ToolName::DeepseekFetch,
        // The MongoDB connections the user opened to the agent, read, while
        // the feature is on: a question about data is asked beside the code.
        ToolName::Mongo,
        // The Kafka connections the user opened to the agent, read, while the
        // feature is on: what a service publishes is part of how it behaves.
        ToolName::Kafka,
        // The pull request of the branch, read, while the feature is on:
        // "why does it not merge" is a question about the code beside it.
        ToolName::PullRequestStatus,
    ]
    .into_iter()
    .collect()
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum ToolProfile {
    Integrated,
    #[cfg(test)]
    Default,
    #[cfg(test)]
    Five,
    #[cfg(test)]
    Hybrid,
    #[cfg(test)]
    Combined,
    #[cfg(test)]
    Focused,

}

impl ToolProfile {
    pub fn current() -> Self {
        #[cfg(test)]
        { BENCH_TOOLS.get() }
        #[cfg(not(test))]
        { Self::Integrated }
    }

    pub fn integrated() -> bool {
        Self::current() == Self::Integrated
    }

    pub fn combines_files(self) -> bool {
        #[cfg(test)]
        if matches!(self, Self::Combined | Self::Focused) {
            return true;
        }
        self == Self::Integrated
    }

    pub fn deferred(self) -> bool {
        #[cfg(test)]
        if self == Self::Hybrid {
            return true;
        }
        self.combines_files()
    }

    pub fn focused(self) -> bool {
        #[cfg(test)]
        if self == Self::Focused {
            return true;
        }
        self == Self::Integrated
    }
}

// Keep the bench's advertised schemas and execution gate in sync.
#[cfg(test)]
thread_local! {
    pub(crate) static BENCH_TOOLS: std::cell::Cell<ToolProfile> = const { std::cell::Cell::new(ToolProfile::Default) };
}

/// Every tool reachable in `mode`.
///
/// `runCommand` is out of `Explore`, and that is a judgement call: a helper
/// that could run anything could change the tree it was sent to read.
///
/// `Mcp` is mutating and goes through the approval gate as everything else
/// does — unless the user set Auto or always allowed it.
pub fn tools(mode: ConversationMode) -> HashSet<ToolName> {
    #[cfg(test)]
    if mode == ConversationMode::Agent && BENCH_TOOLS.get() == ToolProfile::Five {
        return HashSet::from([ToolName::ReadFile, ToolName::EditFile, ToolName::WriteFile, ToolName::Grep, ToolName::RunCommand]);
    }
    let mut tools = base_tools();
    match mode {
        ConversationMode::Agent => {
            tools.extend([
                ToolName::WriteFile,
                ToolName::EditFile,
                ToolName::Delete,
                ToolName::Move,
                ToolName::Todo,
                ToolName::RunCommand,
                ToolName::StopProcess,
                ToolName::WritePlan,
                // A next step put to the user, not taken (`docs/43-single-loop.md`, Ш6).
                ToolName::Offer,
                ToolName::Mcp,
                // Where the MCP tools are, so is the way to the deferred ones.
                ToolName::ToolSearch,
                ToolName::Explore,
                // A change reviewed inside the turn, transparent like explore.
                ToolName::Review,
                ToolName::Remember,
                // While the user has the feature on (`domain::ui::features`).
                ToolName::Board,
                // A record into a cluster the user opened to the agent, through
                // the approval card; the reads are in `base_tools`.
                ToolName::KafkaProduce,
                // Here and not in `base_tools`: with HC-8 it writes.
                ToolName::HttpEnvironment,
                ToolName::HttpSend,
                ToolName::HttpReadRequest,
                ToolName::HttpSaveRequest,
                ToolName::HttpDraftScript,
                // A pull request opened on the user's server, through the
                // approval card, while that feature is on.
                ToolName::PullRequestCreate,
            ]);
        }
        // Reading, running what proves something — a build, the tests — and
        // saying what is wrong. Nothing that writes a file: a review that
        // fixes as it goes is no longer a review of the change.
        ConversationMode::Review => {
            tools.extend([ToolName::RunCommand, ToolName::StopProcess, ToolName::ReportFinding]);
        }
        ConversationMode::Explore => {}
    }
    tools
}

/// Whether this mode offers this tool. The gate, asked in two places: once
/// when the request is built, once before a call runs.
pub fn offers(mode: ConversationMode, tool: ToolName) -> bool {
    tools(mode).contains(&tool)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The promise the narrower modes make. Every tool that changes the
    /// working tree, checked against the enum rather than a list written out
    /// here — a tool added later is in `ToolName::ALL` whether or not anybody
    /// remembers this test.
    #[test]
    fn nothing_that_changes_the_tree_is_offered_to_a_helper() {
        for &tool in ToolName::ALL {
            if tool.is_mutating() {
                assert!(!offers(ConversationMode::Explore, tool), "a helper offers {}", tool.wire_name());
            }
        }
    }

    /// A helper reads what every mode reads, and nothing more: no checklist,
    /// and no `explore` — one helper sending another has no floor.
    #[test]
    fn a_helper_reads_and_cannot_hand_off_again() {
        assert_eq!(tools(ConversationMode::Explore), base_tools());
        assert!(!offers(ConversationMode::Explore, ToolName::Explore));
        assert!(offers(ConversationMode::Agent, ToolName::Explore));
        assert!(!offers(ConversationMode::Review, ToolName::Explore));
    }

    /// A review is the agent's own command — and not inside a helper: no
    /// review of a review, none beside an explore.
    #[test]
    fn a_review_runs_in_agent_mode_and_not_inside_a_helper() {
        assert!(offers(ConversationMode::Agent, ToolName::Review));
        assert!(!offers(ConversationMode::Explore, ToolName::Review));
        assert!(!offers(ConversationMode::Review, ToolName::Review));
    }

    /// Looking at the user's terminal is reading; typing into it is not.
    #[test]
    fn the_terminal_is_read_in_every_mode_and_typed_into_in_agent_alone() {
        for &mode in ConversationMode::ALL {
            assert!(offers(mode, ToolName::ReadTerminal), "{mode:?}");
        }
    }

    /// The judgement call, written down so changing it is deliberate: a
    /// command line is an opaque string, so a helper that promises to change
    /// nothing cannot offer one.
    #[test]
    fn a_helper_cannot_run_a_command() {
        assert!(offers(ConversationMode::Agent, ToolName::RunCommand));
        assert!(offers(ConversationMode::Review, ToolName::RunCommand), "a review runs what proves a point");
        // Reading a process's output changes nothing; stopping one does.
        for &mode in ConversationMode::ALL {
            assert!(offers(mode, ToolName::ReadOutput), "{mode:?}");
        }
        assert!(offers(ConversationMode::Agent, ToolName::StopProcess));
        assert!(!offers(ConversationMode::Explore, ToolName::StopProcess));
        assert!(!offers(ConversationMode::Explore, ToolName::RunCommand));
    }

    /// A mode that cannot read the repository has nothing to be a mode about.
    #[test]
    fn every_mode_can_look_at_the_repository() {
        for &mode in ConversationMode::ALL {
            for tool in [
                ToolName::ReadFile,
                ToolName::Grep,
                ToolName::ListFiles,
                ToolName::GitStatus,
                ToolName::GitDiff,
                ToolName::GitBlame,
                ToolName::GitLog,
                ToolName::SemanticSearch,
            ] {
                assert!(offers(mode, tool), "{mode:?} cannot use {}", tool.wire_name());
            }
        }
    }

    /// The web tools only read, so every folder mode may have them; whether
    /// it does is Settings' — the agent's search, on or off.
    #[test]
    fn every_folder_mode_may_search_the_web() {
        for &mode in ConversationMode::ALL {
            assert!(offers(mode, ToolName::WebSearch) && offers(mode, ToolName::WebFetch), "{mode:?}");
        }
    }

    /// Every tool but a review's own — a finding needs a review to be about —
    /// the Kubernetes role's cluster tools — the agent has no cluster pinned
    /// to it — and the Prototype role's `present` and `styleGuide`, which keep a
    /// version and a guide of a chat's folder the agent does not have. The
    /// roles' web tools it shares.
    #[test]
    fn agent_mode_offers_every_tool_there_is() {
        let agent = tools(ConversationMode::Agent);
        let cluster: Vec<ToolName> =
            crate::domain::chat::chat_role::ChatRole::Kubernetes.tools().iter().copied().filter(|tool| !tool.is_web()).collect();
        assert_eq!(agent.len(), ToolName::ALL.len() - 3 - cluster.len());
        assert!(!agent.contains(&ToolName::ReportFinding));
        assert!(!agent.contains(&ToolName::Present));
        assert!(!agent.contains(&ToolName::StyleGuide), "a style guide is the Prototype role's, its prompt lists them");
        assert!(cluster.iter().all(|tool| !agent.contains(tool)));
    }

    /// A reviewer reads everything, runs commands to prove a point, and
    /// reports; nothing it has writes a file.
    #[test]
    fn a_review_reads_runs_and_reports_but_writes_nothing() {
        let review = tools(ConversationMode::Review);
        for tool in [ToolName::ReadFile, ToolName::Grep, ToolName::SemanticSearch, ToolName::GitDiff, ToolName::RunCommand, ToolName::ReportFinding] {
            assert!(review.contains(&tool), "{tool:?}");
        }
        let writes = [ToolName::WriteFile, ToolName::EditFile, ToolName::Delete, ToolName::Move];
        assert!(writes.iter().all(|tool| !review.contains(tool)));
        assert!(!review.contains(&ToolName::WritePlan) && !review.contains(&ToolName::Todo));
    }


    /// A plan is a document and a list of steps, and the button that starts
    /// it; a helper has no use for one.
    #[test]
    fn a_plan_is_agents_and_a_helper_has_no_use_for_one() {
        for tool in [ToolName::Todo, ToolName::WritePlan, ToolName::Offer] {
            assert!(offers(ConversationMode::Agent, tool), "{tool:?}");
            assert!(!offers(ConversationMode::Explore, tool), "{tool:?}");
            assert!(!offers(ConversationMode::Review, tool), "{tool:?}");
        }
    }

    /// "Remember that" is said to the agent; a helper and a reviewer have no
    /// one to remember it for.
    #[test]
    fn memory_is_kept_where_the_user_talks_to_the_agent() {
        assert!(offers(ConversationMode::Agent, ToolName::Remember));
        assert!(!offers(ConversationMode::Explore, ToolName::Remember));
        assert!(!offers(ConversationMode::Review, ToolName::Remember));
    }

    /// Nothing selected is the full harness: this app is an agent, and a
    /// default that silently disarmed it would look like a broken tool loop.
    #[test]
    fn the_default_is_the_full_harness() {
        assert_eq!(ConversationMode::default(), ConversationMode::Agent);
    }
}

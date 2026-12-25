//! Which calls the user is asked about, and what "always allow" widens.

use serde::{Deserialize, Serialize};

use super::*;

/// Which of the composer's three modes a chat's turns run in. The chip sends
/// it; [`ApprovalPolicy`] keeps what it relaxes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ApprovalMode {
    /// A card for every change.
    Ask,
    /// The turn runs on its own; what cannot be undone still asks.
    Auto,
    /// Auto, and what cannot be undone runs too.
    Full,
}

/// When the agent may act without asking.
///
/// Three relaxations, all narrowing to "ask about everything that changes the
/// tree" when left at their defaults: two sets of tools answered "always
/// allow" for, Auto for the turn, and Full access for what cannot be undone.
#[derive(Debug, Clone, Default)]
pub struct ApprovalPolicy {
    /// Tools the user answered "always allow" for. Per tool, not per call.
    /// Never holds `ToolName::Mcp`: that would be every tool of every
    /// server — see [`ApprovalPolicy::allow_always`].
    pub always_allowed: HashSet<ToolName>,
    /// The same for MCP tools, by full name (`mcp__github__create_issue`).
    pub always_allowed_mcp: HashSet<String>,
    /// Run the whole turn unattended. Deliberately not part of persisted
    /// settings: a saved "never ask me" is a brake released a month ago and
    /// forgotten. The turn that ran under it has to say so in its transcript —
    /// that is the loop's job, not this struct's.
    pub skip_all: bool,
    /// Full access: what cannot be undone on this machine runs without a card
    /// — an `Unrecoverable` command and a recursive `delete`. Never persisted,
    /// and kept per folder. What is not the machine's — a production cluster,
    /// the user's HTTP collections, a stand that asks for every write — still
    /// asks. Only ever set together with `skip_all`, which the one place that
    /// sets it guarantees.
    pub full_access: bool,
    /// The workspace's git aliases, for reading `git <alias>` as what it
    /// runs — loaded for each turn by the command layer.
    pub git_aliases: command_risk::GitAliases,
}

impl ApprovalPolicy {
    /// The mode this policy is: what the composer's chip showed when the turn began.
    pub fn mode(&self) -> ApprovalMode {
        if self.full_access {
            ApprovalMode::Full
        } else if self.skip_all {
            ApprovalMode::Auto
        } else {
            ApprovalMode::Ask
        }
    }

    /// The same policy with Full access taken off: what a helper with no card
    /// to answer runs under, whatever the calling turn's chip says.
    pub fn without_full_access(&self) -> Self {
        Self { full_access: false, ..self.clone() }
    }

    /// `risky` is the call's own verdict. Every tool here answers it with
    /// [`ToolName::is_mutating`]; `runCommand` will answer it by looking at the
    /// command line. Passing it in rather than deriving it keeps this gate the
    /// single place the three relaxations compose, and spares the call sites a
    /// rewrite when the first argument-dependent tool arrives.
    pub fn requires_approval(&self, name: ToolName, risky: bool) -> bool {
        risky && !self.skip_all && !self.always_allowed.contains(&name)
    }

    /// The gate for a parsed call — the one the loop asks. An MCP call is
    /// looked up by its own name, so "always allow" for one tool of a server
    /// leaves the rest of that server asking.
    pub fn requires_approval_for(&self, call: &ToolCall) -> bool {
        match call {
            // Off the machine, or past undoing, asks even under "always
            // allow runCommand" — CA-12.6, F-2.5. Auto still means not asking.
            ToolCall::RunCommand(request) => match command_risk::classify_with(&request.command, &self.git_aliases) {
                CommandRisk::ReadOnly => false,
                // Auto is a turn run unattended, not a licence to lose work
                // that no restart brings back: a tree deleted or a disk
                // rewritten asks in every mode but Full access, which is the
                // user saying that this time they are.
                CommandRisk::Unrecoverable(_) => !self.full_access,
                CommandRisk::AlwaysAsk(_) => !self.skip_all,
                CommandRisk::Ask => self.requires_approval(ToolName::RunCommand, true),
            },
            ToolCall::Mcp(args) => {
                call.is_risky() && !self.skip_all && !self.always_allowed_mcp.contains(&args.name)
            }
            // Others are notified of it, as of a push: one "always allow"
            // given for a draft is not given for every one after.
            ToolCall::PullRequestCreate(_) => !self.skip_all,
            // The app's own tool removes a whole tree, and `rm -rf` on the same
            // folder asks in every mode but Full access: one loss, one answer.
            ToolCall::Delete(args) if args.recursive.unwrap_or(false) => !self.full_access,
            _ => self.requires_approval(call.name(), call.is_risky()),
        }
    }

    /// Why this call asks when it asks regardless of "always allow" — shown
    /// on its card, so a card that appears despite the answer is explained.
    pub fn approval_reason(&self, call: &ToolCall) -> Option<String> {
        match call {
            ToolCall::RunCommand(crate::domain::chat::command_exec::CommandRequest { command, .. }) => {
                match command_risk::classify_with(command, &self.git_aliases) {
                    CommandRisk::AlwaysAsk(why) | CommandRisk::Unrecoverable(why) => Some(why),
                    _ => None,
                }
            }
            ToolCall::PullRequestCreate(_) => Some("opens a pull request its reviewers are notified of".to_string()),
            ToolCall::Delete(args) if args.recursive.unwrap_or(false) => {
                Some("removes a folder with everything in it".to_string())
            }
            _ => None,
        }
    }

    /// `httpSend` acting as `method` in an environment of `access` (HC-8). A read
    /// never asks. A write asks by the mode: Ask for writes every time, whatever
    /// "Always allow" and Auto say, as a production cluster does; Writes as other
    /// tools as any change does. Off and Read only ask nothing — the tool refuses.
    pub fn stand_asks(&self, access: AgentAccess, method: &str, environment: &str) -> (bool, Option<String>) {
        if is_read(method) {
            return (false, None);
        }
        match access {
            AgentAccess::Off | AgentAccess::ReadOnly => (false, None),
            AgentAccess::AskForWrites => (true, Some(format!("\"{environment}\" asks for every write"))),
            AgentAccess::WritesAsOtherTools => (self.requires_approval(ToolName::HttpSend, true), None),
        }
    }

    /// "Always allow" from an approval card, by the name the call carried.
    pub fn allow_always(&mut self, wire_name: &str) -> Result<(), String> {
        if wire_name.starts_with(MCP_PREFIX) {
            self.always_allowed_mcp.insert(wire_name.to_string());
            return Ok(());
        }
        let name = ToolName::from_wire_name(wire_name).ok_or_else(|| format!("unknown tool: {wire_name}"))?;
        self.always_allowed.insert(name);
        Ok(())
    }
}

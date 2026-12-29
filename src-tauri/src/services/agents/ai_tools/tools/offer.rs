//! `offer` — a next step put to the user, not taken: a button under the
//! answer that sends an ordinary message when pressed (`/review`, a request
//! to commit). Nothing runs here, so there is nothing to approve.
//!
//! The tool, not the prompt, decides whether there is anything to offer: a
//! review needs a change `/review` would read, a commit a tree that differs
//! from HEAD, and implementing a plan needs one. Otherwise the model reads
//! why not, and no button appears.

use crate::domain::llm::llm::LlmToolDefinition;
use crate::domain::chat::review;
use crate::domain::chat::tools::{OfferArgs, OfferKind, ToolDeps, ToolError, ToolResult, ToolScope};
use crate::infra::git::git_branches;
use crate::infra::git::git_changes;

/// A suggestion is a phrase or two, not a letter.
const MESSAGE_MAX: usize = 300;

pub fn offer(scope: &ToolScope, args: &OfferArgs, deps: &ToolDeps) -> Result<ToolResult, ToolError> {
    if args.reason.trim().is_empty() {
        return Err(ToolError::InvalidArguments {
            tool: "offer".into(),
            reason: "reason is empty — say in a few words why, the user reads it on the button".into(),
        });
    }
    let text = args.text.trim();
    if args.kind == OfferKind::Message {
        if text.is_empty() {
            return Err(ToolError::InvalidArguments {
                tool: "offer".into(),
                reason: "text is empty — a message offer sends it when pressed; write the exact message".into(),
            });
        }
        if text.chars().count() > MESSAGE_MAX {
            return Err(ToolError::InvalidArguments {
                tool: "offer".into(),
                reason: format!("text is over {MESSAGE_MAX} characters — a suggestion is a phrase or two, not a letter"),
            });
        }
    } else if !text.is_empty() {
        return Err(ToolError::InvalidArguments {
            tool: "offer".into(),
            reason: "text is only for kind message — a fixed kind sends the app's own message".into(),
        });
    }
    let base = args.base.as_deref().map(str::trim).filter(|base| !base.is_empty());
    if args.kind != OfferKind::Worktree && base.is_some() {
        return Err(ToolError::InvalidArguments {
            tool: "offer".into(),
            reason: "base is only for kind worktree — it names the branch the new worktree starts from".into(),
        });
    }
    match args.kind {
        OfferKind::Review => {
            // The button and the review read one check: the default range a
            // review would pick, on this chat's facts — the marker included,
            // so a pushed commit does not kill the button while the tool
            // itself would still find the chat's work.
            let facts = git_changes::review_facts(scope.root(), None, deps.chat_head).map_err(|e| ToolError::Git(e.to_string()))?;
            let planned = review::plan(None, None, &facts).map_err(|e| ToolError::Command(e.to_string()))?;
            let files = git_changes::review_diffs(scope.root(), planned.from.as_deref(), planned.to.as_deref())
                .map_err(|e| ToolError::Git(e.to_string()))?;
            let (kept, excluded) = review::select(files);
            if kept.is_empty() {
                return Err(ToolError::Command(review::nothing_to_review(excluded.len())));
            }
        }
        OfferKind::Commit => {
            let files = git_changes::review_diffs(scope.root(), None, None).map_err(|e| ToolError::Git(e.to_string()))?;
            if files.is_empty() {
                return Err(ToolError::Command("nothing to commit: the working tree matches HEAD".into()));
            }
        }
        OfferKind::Worktree => {
            // A folderless chat's session folder can never move to a worktree,
            // even after `git init` inside it: refuse before a button is drawn.
            if crate::infra::stores::agent_chat_dir::is_session_dir(scope.root()) {
                return Err(ToolError::Command("a chat without a project folder cannot move to a worktree".into()));
            }
            // By the record too: a chat whose record says it already moved is
            // one the move refuses, wherever its folder is now — a button
            // that can only refuse is not offered.
            if deps.worktree_base.is_some() {
                return Err(ToolError::Command("this chat is already in a worktree".into()));
            }
            // From the branch the move starts from: the current one when no
            // base names another — a detached HEAD has none — or the named
            // base, resolved as the move resolves it: a base this repository
            // does not have is the model's to read now, not the user's on
            // press.
            match base {
                Some(base) => {
                    git_branches::resolve_base(scope.root(), base).map_err(|e| ToolError::Command(e.to_string()))?;
                }
                None => {
                    if crate::infra::git::git_head::checked_out_branch(scope.root()).is_none() {
                        return Err(ToolError::Command("a worktree is offered only from a folder on a git branch".into()));
                    }
                }
            }
            // By the folder, not by the chat's record: a worktree opened as a
            // folder (from the branch menu) holds chats of another checkout.
            if git_branches::in_worktree(scope.root()).map_err(|e| ToolError::Command(e.to_string()))? {
                return Err(ToolError::Command("this chat is already in a worktree".into()));
            }
        }
        OfferKind::PullRequest => {
            let base = deps.worktree_base.ok_or_else(|| {
                ToolError::Command("a pull request is offered only from a chat moved to its own worktree".into())
            })?;
            git_branches::pr_ready(scope.root(), base).map_err(|e| ToolError::Command(e.to_string()))?;
        }
        OfferKind::SyncBase => {
            let base = deps.worktree_base.ok_or_else(|| {
                ToolError::Command("a base sync is offered only from a chat moved to its own worktree".into())
            })?;
            if git_branches::base_behind(scope.root(), base).map_err(|e| ToolError::Command(e.to_string()))? == 0 {
                return Err(ToolError::Command("the worktree is up to date with its base — nothing to sync".into()));
            }
        }
        OfferKind::Cleanup => {
            let state = git_branches::worktree_state(scope.root()).map_err(|e| ToolError::Command(e.to_string()))?;
            if !state.dirty.is_empty() {
                return Err(ToolError::Command(format!("commit the worktree changes first: {}", state.dirty.join(", "))));
            }
            if state.own_commits > 0 {
                return Err(ToolError::Command(format!(
                    "the branch has {} commit(s) on no other branch — publish or merge them first",
                    state.own_commits
                )));
            }
        }
        OfferKind::Plan => {
            if !deps.has_plan {
                return Err(ToolError::Command("no plan to show: write it with writePlan first".into()));
            }
        }
        // Nothing to check beyond the text above: the suggestion is its own
        // precondition, and the display keeps at most two.
        OfferKind::Message => {}
    }
    Ok(ToolResult::Offered { kind: args.kind })
}

pub(super) fn definition() -> LlmToolDefinition {
    LlmToolDefinition {
        name: "offer".to_string(),
        description: "Offer the user a next step as a button shown after your answer; nothing runs now, and pressing it puts that step into motion — a message to you, a tab, or the app's own next turn, as the kind says. \
review: once, at the end of a task whose change is not trivial — several files, logic, concurrency, security, error handling; not for typos, docs or renames. Pressed, it runs a review helper that reads the change with a context of its own, and its findings come back to you to fix or dismiss. \
commit: when the task is done and checked, and the user has not said they commit themselves. \
worktree: when the user asks for a worktree or for a clean base like `main` to work from, or while another chat is running in this checkout and this task needs file changes; not in a folder that is already a worktree. Pressing it moves only this chat to a clean worktree — from the current branch, or from the branch `base` names — and the app then goes on with this work there by itself, in a new turn of yours. So offer the move and end your answer: nothing has moved yet, do not wait for it and do not go on as if it had. \
pullRequest: after committing this chat's worktree changes, when the branch is ahead of and not behind its recorded base; pressing it asks you to push and create the PR with confirmed commands. \
syncBase: when this chat's worktree is behind its recorded base — the step a refused pullRequest names; pressing it asks you to bring the branch up to date from the base with confirmed commands. \
cleanup: when this chat's worktree is no longer needed — its PR merged or the attempt abandoned — and nothing would be lost: a clean tree, every commit on another branch. Pressing it steps into the main checkout and opens the removal dialog, which removes the worktree with its chats. \
plan: after writePlan, when the user asked for a plan rather than the work; pressing it opens the Plan tab, where the user reads it and starts implementation, so end your turn there. \
message: a next step of your own wording, when no fixed kind covers it and the user faces a real choice — text is the exact message sent as the user's next message when pressed, a phrase or two; at most two are shown, a later one replaces the oldest. A ready plan is kind plan, not message; starting a named phase of it can be one. \
Do not also ask about it in your answer: the button is the question. Calling a kind again replaces its reason."
            .to_string(),
        parameters: serde_json::json!({
            "type": "object",
            "properties": {
                "kind": { "type": "string", "enum": ["review", "commit", "worktree", "pullRequest", "syncBase", "cleanup", "plan", "implement", "message"], "description": "The button kind; \"implement\" is the older name for \"plan\"." },
                "reason": { "type": "string", "description": "Why, in a few words the user reads on the button: what the change touched." },
                "text": { "type": "string", "description": "For kind message only: the exact message sent when pressed, at most 300 characters." },
                "base": { "type": "string", "description": "For kind worktree only: the branch the new worktree starts from — a local branch like main, or a remote one like origin/main when it is not checked out here. Omitted, the worktree starts from the branch the chat's folder is on." }
            },
            "required": ["kind", "reason"]
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::temp_dir;
    use std::fs;

    fn folder(label: &str) -> (std::path::PathBuf, ToolScope) {
        let dir = temp_dir(label);
        let repo = git2::Repository::init(&dir).unwrap();
        let mut config = repo.config().unwrap();
        config.set_str("user.name", "Test").unwrap();
        config.set_str("user.email", "test@example.com").unwrap();
        fs::write(dir.join("a.rs"), "one\n").unwrap();
        git_changes::stage(&dir, &["a.rs".into()]).unwrap();
        git_changes::commit(&dir, "first").unwrap();
        let scope = ToolScope::new(&dir).unwrap();
        (dir, scope)
    }

    fn args(kind: OfferKind, reason: &str) -> OfferArgs {
        OfferArgs { kind, reason: reason.into(), text: String::new(), base: None }
    }

    fn message(text: &str) -> OfferArgs {
        OfferArgs { kind: OfferKind::Message, reason: "the next step".into(), text: text.into(), base: None }
    }

    #[test]
    fn a_change_can_be_offered_for_review_and_commit() {
        let (dir, scope) = folder("offer-change");
        fs::write(dir.join("a.rs"), "two\n").unwrap();
        for kind in [OfferKind::Review, OfferKind::Commit] {
            assert_eq!(offer(&scope, &args(kind, "the counter"), &ToolDeps::default()).unwrap(), ToolResult::Offered { kind });
        }
    }

    #[test]
    fn a_clean_tree_has_nothing_to_offer() {
        let (_dir, scope) = folder("offer-clean");
        let review = offer(&scope, &args(OfferKind::Review, "x"), &ToolDeps::default()).unwrap_err();
        assert!(review.to_string().contains("nothing to review"), "{review}");
        let commit = offer(&scope, &args(OfferKind::Commit, "x"), &ToolDeps::default()).unwrap_err();
        assert!(commit.to_string().contains("nothing to commit"), "{commit}");
    }

    /// The fix for "the model committed — and review stopped": a committed
    /// change on a branch ahead of its upstream is still something to
    /// review, so the button does not die with the commit.
    #[test]
    fn committed_work_is_still_something_to_review() {
        let dir = temp_dir("offer-committed-review");
        let repo = git2::Repository::init(&dir).unwrap();
        let mut config = repo.config().unwrap();
        config.set_str("user.name", "Test").unwrap();
        config.set_str("user.email", "test@example.com").unwrap();
        fs::write(dir.join("a.rs"), "one\n").unwrap();
        git_changes::stage(&dir, &["a.rs".into()]).unwrap();
        git_changes::commit(&dir, "first").unwrap();
        let first = crate::infra::git::git_head::current_commit(&dir).unwrap();
        let branch = crate::infra::git::git_head::current_branch(&dir).unwrap();
        // An upstream one commit behind: HEAD is ahead, nothing is uncommitted.
        repo.remote("origin", "https://example.invalid/upstream.git").unwrap();
        config.set_str(&format!("branch.{branch}.remote"), "origin").unwrap();
        config.set_str(&format!("branch.{branch}.merge"), &format!("refs/heads/{branch}")).unwrap();
        repo.reference(&format!("refs/remotes/origin/{branch}"), first.parse().unwrap(), false, "").unwrap();
        fs::write(dir.join("a.rs"), "two\n").unwrap();
        git_changes::stage(&dir, &["a.rs".into()]).unwrap();
        git_changes::commit(&dir, "second").unwrap();

        let scope = ToolScope::new(&dir).unwrap();
        assert_eq!(
            offer(&scope, &args(OfferKind::Review, "the counter"), &ToolDeps::default()).unwrap(),
            ToolResult::Offered { kind: OfferKind::Review }
        );
    }

    /// The button plans on the chat's facts, not the folder's alone: with
    /// the chat's start marker, work that is committed AND pushed is still
    /// this chat's work — the tool would find it, so the button must too.
    #[test]
    fn the_review_offer_reads_the_chats_marker() {
        let dir = temp_dir("offer-committed-pushed");
        let repo = git2::Repository::init(&dir).unwrap();
        let mut config = repo.config().unwrap();
        config.set_str("user.name", "Test").unwrap();
        config.set_str("user.email", "test@example.com").unwrap();
        fs::write(dir.join("a.rs"), "one\n").unwrap();
        git_changes::stage(&dir, &["a.rs".into()]).unwrap();
        git_changes::commit(&dir, "first").unwrap();
        let first = crate::infra::git::git_head::current_commit(&dir).unwrap();
        let branch = crate::infra::git::git_head::current_branch(&dir).unwrap();
        // Pushed as well: nothing uncommitted, HEAD not ahead — only the
        // marker says the second commit is this chat's.
        repo.remote("origin", "https://example.invalid/upstream.git").unwrap();
        config.set_str(&format!("branch.{branch}.remote"), "origin").unwrap();
        config.set_str(&format!("branch.{branch}.merge"), &format!("refs/heads/{branch}")).unwrap();
        fs::write(dir.join("a.rs"), "two\n").unwrap();
        git_changes::stage(&dir, &["a.rs".into()]).unwrap();
        git_changes::commit(&dir, "second").unwrap();
        let head = crate::infra::git::git_head::current_commit(&dir).unwrap();
        repo.reference(&format!("refs/remotes/origin/{branch}"), head.parse().unwrap(), false, "").unwrap();

        let scope = ToolScope::new(&dir).unwrap();
        let refused = offer(&scope, &args(OfferKind::Review, "x"), &ToolDeps::default()).unwrap_err();
        assert!(refused.to_string().contains("nothing to review"), "{refused}");
        let with_marker = ToolDeps { chat_head: Some(first.as_str()), ..ToolDeps::default() };
        assert_eq!(
            offer(&scope, &args(OfferKind::Review, "the counter"), &with_marker).unwrap(),
            ToolResult::Offered { kind: OfferKind::Review }
        );
    }

    /// Only documentation changed: worth a commit, not a review — the same
    /// line `/review` draws.
    #[test]
    fn what_review_leaves_out_is_still_a_commit() {
        let (dir, scope) = folder("offer-docs");
        fs::write(dir.join("README.md"), "# notes\n").unwrap();
        let review = offer(&scope, &args(OfferKind::Review, "x"), &ToolDeps::default()).unwrap_err();
        assert!(review.to_string().contains("left out"), "{review}");
        assert!(offer(&scope, &args(OfferKind::Commit, "the notes"), &ToolDeps::default()).is_ok());
    }

    /// The move is the user's to press wherever the chat is: no running
    /// neighbour is needed; a chat in a worktree (moved here, or a chat of a
    /// worktree opened as a folder) has nowhere to move to, and a folder off
    /// any branch has nothing to start from.
    #[test]
    fn a_worktree_is_offered_from_the_users_checkout_and_not_from_a_worktree() {
        let (_dir, scope) = folder("offer-worktree");
        assert_eq!(
            offer(&scope, &args(OfferKind::Worktree, "own place"), &ToolDeps::default()).unwrap(),
            ToolResult::Offered { kind: OfferKind::Worktree }
        );

        let base = crate::infra::git::git_head::current_branch(scope.root()).unwrap();
        let path = git_branches::add_agent_worktree(scope.root(), &base, "chat-1", &temp_dir("offer-worktree-home")).unwrap();
        let inside = ToolScope::new(&path).unwrap();
        // No chat record says the move happened: the folder alone refuses it.
        for deps in [ToolDeps::default(), ToolDeps { worktree_base: Some(base.as_str()), ..ToolDeps::default() }] {
            let refused = offer(&inside, &args(OfferKind::Worktree, "again"), &deps).unwrap_err();
            assert!(refused.to_string().contains("already in a worktree"), "{refused}");
        }

        let outside = ToolScope::new(&temp_dir("offer-worktree-outside-git")).unwrap();
        let refused = offer(&outside, &args(OfferKind::Worktree, "separate the edits"), &ToolDeps::default()).unwrap_err();
        assert!(refused.to_string().contains("git branch"), "{refused}");

        // A record that says the chat already moved refuses the move even
        // where the folder is not a worktree: the press could only fail.
        let stale = ToolDeps { worktree_base: Some(base.as_str()), ..ToolDeps::default() };
        let refused = offer(&scope, &args(OfferKind::Worktree, "again"), &stale).unwrap_err();
        assert!(refused.to_string().contains("already in a worktree"), "{refused}");
    }

    /// Even a folderless chat's session folder with a git branch inside it gets
    /// no worktree offer: `chat_move` refuses that move at press time.
    #[test]
    fn a_worktree_is_not_offered_in_a_folderless_session_folder() {
        crate::testing::with_app_dir("offer-worktree-session", || {
            let dir = crate::infra::stores::agent_chat_dir::ensure("fl-offer-chat").unwrap();
            {
                let repo = git2::Repository::init(&dir).unwrap();
                let sig = git2::Signature::now("t", "t@example.invalid").unwrap();
                let tree_id = repo.index().unwrap().write_tree().unwrap();
                let tree = repo.find_tree(tree_id).unwrap();
                repo.commit(Some("HEAD"), &sig, &sig, "first", &tree, &[]).unwrap();
            }

            let scope = ToolScope::new(&dir).unwrap();
            let refused = offer(&scope, &args(OfferKind::Worktree, "move it"), &ToolDeps::default()).unwrap_err();
            assert!(refused.to_string().contains("without a project folder"), "{refused}");
        });
    }

    /// The base the offer names is the base the move starts from: a local
    /// branch, or a remote one not checked out here; a name the repository
    /// does not have is refused while the model still reads the answer.
    #[test]
    fn a_worktree_base_must_be_a_branch_the_repository_has() {
        let (dir, scope) = folder("offer-worktree-base");
        let repo = git2::Repository::open(&dir).unwrap();
        let first = crate::infra::git::git_head::current_commit(&dir).unwrap();
        repo.branch("base-branch", &repo.find_commit(first.parse().unwrap()).unwrap(), false).unwrap();
        repo.remote("origin", "https://example.invalid/r.git").unwrap();
        repo.reference("refs/remotes/origin/trunk", first.parse().unwrap(), false, "").unwrap();

        for base in ["base-branch", "origin/trunk"] {
            let mut args = args(OfferKind::Worktree, "from another base");
            args.base = Some(base.into());
            assert_eq!(
                offer(&scope, &args, &ToolDeps::default()).unwrap(),
                ToolResult::Offered { kind: OfferKind::Worktree },
                "{base}"
            );
        }
        // Checking the name made no branch: only the remote has `trunk`.
        assert!(repo.find_branch("trunk", git2::BranchType::Local).is_err());
        let mut args = args(OfferKind::Worktree, "from nowhere");
        args.base = Some("no-such-branch".into());
        let refused = offer(&scope, &args, &ToolDeps::default()).unwrap_err();
        assert!(refused.to_string().contains("no branch named no-such-branch"), "{refused}");
        // A blank base is no base: not resolved, not refused.
        args.base = Some("   ".into());
        assert_eq!(
            offer(&scope, &args, &ToolDeps::default()).unwrap(),
            ToolResult::Offered { kind: OfferKind::Worktree }
        );
        // A detached HEAD has no current branch, but a named base gives the
        // move its branch all the same.
        repo.set_head_detached(first.parse().unwrap()).unwrap();
        let mut named = args.clone();
        named.base = Some("base-branch".into());
        assert_eq!(
            offer(&scope, &named, &ToolDeps::default()).unwrap(),
            ToolResult::Offered { kind: OfferKind::Worktree }
        );
        named.base = None;
        let refused = offer(&scope, &named, &ToolDeps::default()).unwrap_err();
        assert!(refused.to_string().contains("git branch"), "{refused}");
    }

    /// `base` belongs to kind worktree, as `text` belongs to message: on a
    /// fixed kind it would promise something the press does not do.
    #[test]
    fn a_base_on_another_kind_is_refused() {
        let (dir, scope) = folder("offer-base-other-kind");
        fs::write(dir.join("a.rs"), "two\n").unwrap();
        let mut args = args(OfferKind::Commit, "the counter");
        args.base = Some("main".into());
        let err = offer(&scope, &args, &ToolDeps::default()).unwrap_err();
        assert!(err.to_string().contains("only for kind worktree"), "{err}");
        // Blank is no base: an other kind keeps its offer.
        args.base = Some("  ".into());
        assert_eq!(
            offer(&scope, &args, &ToolDeps::default()).unwrap(),
            ToolResult::Offered { kind: OfferKind::Commit }
        );
    }

    #[test]
    fn a_pull_request_needs_its_recorded_base_and_a_ready_worktree() {
        let (dir, scope) = folder("offer-pull-request");
        let refused = offer(&scope, &args(OfferKind::PullRequest, "publish it"), &ToolDeps::default()).unwrap_err();
        assert!(refused.to_string().contains("moved"), "{refused}");

        let base = crate::infra::git::git_head::current_branch(&dir).unwrap();
        let path = git_branches::add_agent_worktree(&dir, &base, "chat-1", &temp_dir("offer-pr-home")).unwrap();
        let scope = ToolScope::new(&path).unwrap();
        let deps = ToolDeps { worktree_base: Some(&base), ..ToolDeps::default() };
        assert!(offer(&scope, &args(OfferKind::PullRequest, "publish it"), &deps).is_err(), "no commit is not a PR");

        fs::write(path.join("a.rs"), "two\n").unwrap();
        git_changes::stage(&path, &["a.rs".into()]).unwrap();
        git_changes::commit(&path, "change").unwrap();
        assert_eq!(
            offer(&scope, &args(OfferKind::PullRequest, "publish it"), &deps).unwrap(),
            ToolResult::Offered { kind: OfferKind::PullRequest }
        );
    }

    #[test]
    fn a_base_sync_needs_a_recorded_base_and_commits_behind_it() {
        let (dir, scope) = folder("offer-sync-base");
        let refused = offer(&scope, &args(OfferKind::SyncBase, "the base moved"), &ToolDeps::default()).unwrap_err();
        assert!(refused.to_string().contains("moved"), "{refused}");

        let base = crate::infra::git::git_head::current_branch(&dir).unwrap();
        let path = git_branches::add_agent_worktree(&dir, &base, "chat-1", &temp_dir("offer-sync-base-home")).unwrap();
        let scope = ToolScope::new(&path).unwrap();
        let deps = ToolDeps { worktree_base: Some(&base), ..ToolDeps::default() };
        let refused = offer(&scope, &args(OfferKind::SyncBase, "x"), &deps).unwrap_err();
        assert!(refused.to_string().contains("up to date"), "{refused}");

        // The base moves; the worktree's own commit does not cancel the sync.
        fs::write(dir.join("b.rs"), "base\n").unwrap();
        git_changes::stage(&dir, &["b.rs".into()]).unwrap();
        git_changes::commit(&dir, "base moved").unwrap();
        fs::write(path.join("a.rs"), "two\n").unwrap();
        git_changes::stage(&path, &["a.rs".into()]).unwrap();
        git_changes::commit(&path, "own work").unwrap();
        assert_eq!(
            offer(&scope, &args(OfferKind::SyncBase, "the base moved"), &deps).unwrap(),
            ToolResult::Offered { kind: OfferKind::SyncBase }
        );
    }

    #[test]
    fn cleanup_needs_a_worktree_with_nothing_left_to_lose() {
        let (dir, scope) = folder("offer-cleanup");
        let refused = offer(&scope, &args(OfferKind::Cleanup, "done"), &ToolDeps::default()).unwrap_err();
        assert!(refused.to_string().contains("worktree"), "{refused}");

        let base = crate::infra::git::git_head::current_branch(&dir).unwrap();
        let path = git_branches::add_agent_worktree(&dir, &base, "chat-1", &temp_dir("offer-cleanup-home")).unwrap();
        let scope = ToolScope::new(&path).unwrap();
        // A fresh worktree has nothing of its own: an abandoned attempt goes.
        assert_eq!(
            offer(&scope, &args(OfferKind::Cleanup, "abandoned"), &ToolDeps::default()).unwrap(),
            ToolResult::Offered { kind: OfferKind::Cleanup }
        );

        // Its own commit is not lost until it lives on another branch too.
        fs::write(path.join("a.rs"), "two\n").unwrap();
        git_changes::stage(&path, &["a.rs".into()]).unwrap();
        git_changes::commit(&path, "work").unwrap();
        let refused = offer(&scope, &args(OfferKind::Cleanup, "x"), &ToolDeps::default()).unwrap_err();
        assert!(refused.to_string().contains("publish or merge"), "{refused}");

        let repo = git2::Repository::open(&path).unwrap();
        let head = crate::infra::git::git_head::current_commit(&path).unwrap();
        let branch = crate::infra::git::git_head::current_branch(&path).unwrap();
        repo.remote("origin", "https://example.invalid/r.git").unwrap();
        repo.reference(&format!("refs/remotes/origin/{branch}"), head.parse().unwrap(), false, "").unwrap();
        assert_eq!(
            offer(&scope, &args(OfferKind::Cleanup, "merged"), &ToolDeps::default()).unwrap(),
            ToolResult::Offered { kind: OfferKind::Cleanup }
        );

        fs::write(path.join("b.rs"), "dirty\n").unwrap();
        let refused = offer(&scope, &args(OfferKind::Cleanup, "x"), &ToolDeps::default()).unwrap_err();
        assert!(refused.to_string().contains("commit the worktree changes first"), "{refused}");
    }

    #[test]
    fn a_plan_is_offered_only_once_there_is_one() {
        let (_dir, scope) = folder("offer-implement");
        let refused = offer(&scope, &args(OfferKind::Plan, "the parser"), &ToolDeps::default()).unwrap_err();
        assert!(refused.to_string().contains("no plan"), "{refused}");
        let deps = ToolDeps { has_plan: true, ..ToolDeps::default() };
        assert_eq!(
            offer(&scope, &args(OfferKind::Plan, "the parser"), &deps).unwrap(),
            ToolResult::Offered { kind: OfferKind::Plan }
        );
    }

    /// The description says what the press does — the move goes on by itself,
    /// from the base it names — and that nothing moves before the press.
    #[test]
    fn the_worktree_description_says_the_move_goes_on_by_itself_from_the_named_base() {
        let text = definition().description;
        assert!(text.contains("goes on with this work there by itself"), "{text}");
        assert!(text.contains("when the user asks for a worktree or for a clean base like `main`"), "{text}");
        assert!(text.contains("not in a folder that is already a worktree"), "{text}");
        assert!(text.contains("offer the move and end your answer"), "{text}");
    }

    /// A kind left out of the schema is one the model is never told it can use.
    #[test]
    fn the_schema_lists_every_kind() {
        let schema = definition().parameters;
        let listed = schema["properties"]["kind"]["enum"].as_array().unwrap();
        for kind in [OfferKind::Review, OfferKind::Commit, OfferKind::Worktree, OfferKind::PullRequest, OfferKind::SyncBase, OfferKind::Cleanup, OfferKind::Plan, OfferKind::Message] {
            assert!(listed.contains(&serde_json::to_value(kind).unwrap()), "{kind:?}");
        }
    }

    #[test]
    fn a_message_offer_carries_its_text() {
        let (_dir, scope) = folder("offer-message");
        assert_eq!(
            offer(&scope, &message("Start OF-1 and stop for review"), &ToolDeps::default()).unwrap(),
            ToolResult::Offered { kind: OfferKind::Message }
        );
        let empty = offer(&scope, &message("   "), &ToolDeps::default()).unwrap_err();
        assert!(empty.to_string().contains("text is empty"), "{empty}");
        // Characters, not bytes: a Russian suggestion of 300 letters fits.
        let fits = "я".repeat(MESSAGE_MAX);
        assert!(offer(&scope, &message(&fits), &ToolDeps::default()).is_ok());
        let long = offer(&scope, &message(&"я".repeat(MESSAGE_MAX + 1)), &ToolDeps::default()).unwrap_err();
        assert!(long.to_string().contains("over 300"), "{long}");
    }

    /// A fixed kind sends the app's own message; text on it would say the
    /// model can rewrite that message, which it cannot.
    #[test]
    fn a_fixed_kind_refuses_text() {
        let (dir, scope) = folder("offer-fixed-text");
        fs::write(dir.join("a.rs"), "two\n").unwrap();
        let mut args = args(OfferKind::Commit, "the counter");
        args.text = "commit it my way".into();
        let err = offer(&scope, &args, &ToolDeps::default()).unwrap_err();
        assert!(err.to_string().contains("only for kind message"), "{err}");
    }

    #[test]
    fn the_old_implement_kind_still_parses_as_plan() {
        let args: OfferArgs = serde_json::from_str(r#"{"kind":"implement","reason":"the parser"}"#).unwrap();
        assert_eq!(args.kind, OfferKind::Plan);
        assert_eq!(serde_json::to_value(OfferKind::Plan).unwrap(), "plan");
    }

    #[test]
    fn an_offer_says_why() {
        let (dir, scope) = folder("offer-reason");
        fs::write(dir.join("a.rs"), "two\n").unwrap();
        let err = offer(&scope, &args(OfferKind::Commit, "  "), &ToolDeps::default()).unwrap_err();
        assert!(err.to_string().contains("reason is empty"), "{err}");
    }
}

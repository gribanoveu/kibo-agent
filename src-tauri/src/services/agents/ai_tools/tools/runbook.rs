//! `kubeRunbook`: the text of one runbook the turn's prompt listed — a note of
//! the Kubernetes role's shelf (`domain::pages::runbooks`). It reads no cluster.
//! `styleGuide` is the same in `guide.rs`.

use crate::domain::llm::llm::LlmToolDefinition;
use crate::domain::pages::runbooks::Runbook;
use crate::domain::chat::tools::{KubeRunbookArgs, ToolDeps, ToolError, ToolResult};

/// One note by name: its text, and whose it is for the row in the transcript.
/// A wrong name is told the ones there are.
pub(super) fn note(runbooks: &[Runbook], tool: &str, kind: &str, name: &str) -> Result<ToolResult, ToolError> {
    let name = name.trim();
    match runbooks.iter().find(|note| note.name == name) {
        Some(note) => {
            let summary = if note.own { "the user's" } else { "built in" };
            Ok(ToolResult::Note { text: note.text.clone(), summary: summary.to_string() })
        }
        None => {
            if runbooks.is_empty() {
                return Err(ToolError::InvalidArguments { tool: tool.to_string(), reason: format!("there is no {kind} — the list in your instructions is empty") });
            }
            let names: Vec<&str> = runbooks.iter().map(|note| note.name.as_str()).collect();
            Err(ToolError::InvalidArguments { tool: tool.to_string(), reason: format!("there is no {kind} `{name}` — there are: {}", names.join(", ")) })
        }
    }
}

pub fn kube_runbook(args: &KubeRunbookArgs, deps: &ToolDeps) -> Result<ToolResult, ToolError> {
    note(&deps.runbooks, "kubeRunbook", "runbook", &args.name)
}

pub(super) fn definition() -> LlmToolDefinition {
    LlmToolDefinition {
        name: "kubeRunbook".to_string(),
        description: "Reads one runbook from the list in your instructions: how that kind of failure is taken apart \
                      here — what to check, in which order, with which of your tools, and what not to do. Call it \
                      when you see a runbook's sign, before digging; once per conversation is enough."
            .to_string(),
        parameters: serde_json::json!({
            "type": "object",
            "properties": { "name": { "type": "string", "description": "A name from the list of runbooks." } },
            "required": ["name"]
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::pages::runbooks::{merged, parse, Shelf};

    #[test]
    fn a_runbook_is_read_by_name_and_a_wrong_name_is_told_the_right_ones() {
        let deps = ToolDeps {
            runbooks: merged(Shelf::Kubernetes, vec![parse(Shelf::Kubernetes, "pending", "Sign: ours\nIt is the quota.", true).unwrap()]),
            ..ToolDeps::default()
        };
        let read = |name: &str| kube_runbook(&KubeRunbookArgs { name: name.into() }, &deps);
        assert_eq!(read(" pending ").unwrap(), ToolResult::Note { text: "Sign: ours\nIt is the quota.".into(), summary: "the user's".into() });
        let ToolResult::Note { text, summary } = read("oom-killed").unwrap() else { panic!() };
        assert!(text.starts_with("# OOMKilled") && summary == "built in", "{summary}: {text}");
        let Err(ToolError::InvalidArguments { reason, .. }) = read("oom") else { panic!() };
        assert!(reason.starts_with("there is no runbook `oom` — there are: crashloop, image-pull, pending, "), "{reason}");
    }
}

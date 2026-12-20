//! Test-only wording for the agent bench. Keep the actual argument types,
//! limits and tool implementations identical to the control.

use super::LlmToolDefinition;

thread_local! {
    pub(crate) static COMPACT: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

pub(super) fn apply(tool: &mut LlmToolDefinition) {
    if !COMPACT.get() {
        return;
    }
    tool.description = match tool.name.as_str() {
        "editFile" => "Change an existing file using exact replacements. Each old string must match exactly once at word boundaries in the current file. Include enough context to disambiguate. All matches use the original text and must not overlap. If any fails, nothing is written. A grep hit, range or prior diff showing the target suffices. No full read required. If the file changed on disk, unique anchors still apply and the result reports the change. Returns a diff.",
        "explore" => "Delegate broad or independent repository research to a read-only helper. Only its findings and file:line references return to this context. Prefer direct tools for a simple lookup. Give a self-contained brief with the question, known facts and expected evidence. Read the relevant code yourself before editing. Group independent calls. With fork=true the helper inherits this conversation, so give just the question. Avoid forks after changes in the same response or with long history. With background=true the answer arrives in a later turn. Continue independent work or finish without polling or restarting. Fork and background are mutually exclusive.",
        "review" => "Run an explicitly requested review in a separate context. For an optional review after a substantial change, use offer(kind=review) once instead. The reviewer can run checks and returns findings with file locations. It never edits files. Address or explain each finding. By default it reviews uncommitted changes, then this chat's commits if clean, then the branch against upstream. A focus sets priorities without restricting coverage.",
        "todo" => "Track requested work of three or more steps. Use writePlan for the full plan. `write` appends new task titles or starts a new list if all tasks are closed. The runtime assigns ids and activates the next task. Use `update` to complete checked steps, cancel unnecessary ones or record progress with a note alone. Omit id for the active task. Update alongside the work. Returns the current list, ids and notes included.",
        "writePlan" => "Replace the whole plan in the Plan tab with Markdown covering the goal, files, steps, risks and checks. The user can edit it. Use the latest plan in the conversation, including any newer [The plan as it stands] note. Keep the checklist in todo brief.",
        "readFile" => {
            tool.parameters["properties"]["endLine"]["description"] = serde_json::json!(
                "1-indexed last line to return, inclusive. Omit to read to the end. A range suffices for editFile. Replacing or deleting an existing text file requires a full read."
            );
            return;
        }
        "runCommand" => {
            tool.description = tool.description.replacen(
                "Run a shell command in the workspace — build, test, lint, inspect.",
                "Run a shell command to build, test, lint or inspect. Shell writes bypass chat rewind. For authorized workspace changes prefer available file tools (editFile, writeFile, move, delete).",
                1,
            );
            return;
        }
        _ => return,
    }.to_owned();
}

#[test]
fn compact_wording_preserves_the_tool_set_and_both_shell_variants() {
    let names = |tools: &[LlmToolDefinition]| tools.iter().map(|t| t.name.clone()).collect::<Vec<_>>();
    let original = super::tool_definitions();
    COMPACT.set(true);
    let compact = super::tool_definitions();
    let foreground = super::run_command::definition_without_background();
    COMPACT.set(false);
    assert_eq!(names(&original), names(&compact));
    assert!(foreground.description.contains("bypass chat rewind"));
    let find = |name: &str| compact.iter().find(|t| t.name == name).unwrap();
    assert!(find("runCommand").description.contains("bypass chat rewind"));
    assert!(find("readFile").parameters["properties"]["endLine"]["description"].as_str().unwrap().contains("editFile"));
    for name in ["explore", "editFile", "review", "writePlan", "todo"] {
        let control = original.iter().find(|t| t.name == name).unwrap();
        assert_eq!(find(name).parameters, control.parameters);
        assert!(find(name).description.len() < control.description.len(), "{name}");
    }
}

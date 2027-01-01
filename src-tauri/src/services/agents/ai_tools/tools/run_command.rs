//! `runCommand` — the one tool that is not a filesystem operation.

use crate::domain::chat::command_exec::{CommandError, CommandRequest, MAX_OUTPUT_CHARS};
use crate::domain::llm::llm::LlmToolDefinition;
use crate::domain::chat::tools::{ToolDeps, ToolError, ToolResult, ToolScope};
use crate::infra::process::process_runner::{self, Ran};

use super::super::resolve::resolve_existing;

pub fn run_command(
    scope: &ToolScope,
    request: &CommandRequest,
    deps: &ToolDeps,
) -> Result<ToolResult, ToolError> {
    if request.command.trim().is_empty() {
        return Err(ToolError::InvalidArguments {
            tool: "runCommand".to_string(),
            reason: "command must not be empty".to_string(),
        });
    }

    // The one path this tool has, resolved like every other. It keeps `cd`
    // honest; it does not contain the command, and nothing here should be read
    // as claiming otherwise — see `domain::chat::command_exec`.
    let cwd = match &request.cwd {
        Some(path) if !path.is_empty() && path != "." => resolve_existing(scope, path)?,
        _ => scope.root().to_path_buf(),
    };

    if request.background == Some(true) {
        if deps.tree_mutation {
            return Err(ToolError::Command(
                "a git command that changes the checkout must run in the foreground, so the parallel-turn guard stays held until it finishes".into(),
            ));
        }
        let processes = deps.processes.as_deref().ok_or_else(super::process::unavailable)?;
        let shown = request.cwd.as_deref().filter(|c| !c.is_empty()).unwrap_or(".");
        return Ok(ToolResult::ProcessStarted(processes.start(&deps.shell, &request.command, request.description.as_deref(), &cwd, shown)?));
    }

    // A note typed while it runs moves it to the background, so the model
    // hears the note now; one typed before it started has to wait its turn,
    // or every call after a note would be moved, each running beside the last.
    let typed = deps.notes_typed.map(|count| (count, count()));
    let woken = || typed.is_some_and(|(count, at)| count() != at);
    let stop = || deps.cancelled.is_some_and(|cancelled| cancelled());
    // A tree mutation cannot outlive its parallel-turn lock. With nowhere to
    // move to — a hook, a test — the timeout kills as it always did.
    let ran = if deps.tree_mutation {
        process_runner::run(&deps.shell, request, &cwd, deps.output.as_ref()).map(Ran::Finished)
    } else {
        match deps.processes.as_deref() {
            Some(processes) => {
                let shown = request.cwd.as_deref().filter(|c| !c.is_empty()).unwrap_or(".");
                process_runner::run_or_move(&deps.shell, request, &cwd, shown, deps.output.as_ref(), processes, &woken, &stop)
            }
            None => process_runner::run(&deps.shell, request, &cwd, deps.output.as_ref()).map(Ran::Finished),
        }
    };
    ran.map(|ran| match ran {
        Ran::Finished(output) => ToolResult::CommandRan(output),
        Ran::Moved { process, after_ms } => ToolResult::CommandMoved { process, after_ms },
    })
    .map_err(|e| match e {
            CommandError::Cwd(message) => ToolError::InvalidArguments {
                tool: "runCommand".to_string(),
                reason: message,
            },
            other => ToolError::Command(other.to_string()),
        })
}

/// What the model is told `runCommand` is for.
pub(super) fn definition() -> LlmToolDefinition {
    build(true)
}

/// The same for a turn that owns no background processes — a helper's or a
/// fork's. There a command that outruns its timeout is killed rather than
/// moved, and `background` could only be refused, so neither is advertised.
pub(crate) fn definition_without_background() -> LlmToolDefinition {
    // This one does not go through `tool_definitions`, which closes every
    // schema; an open one would let a typo in a key pass in silence.
    super::closed(build(false))
}

fn build(background: bool) -> LlmToolDefinition {
    let long_run = if background {
        "A command still running at its timeout, or when the user writes to you while it runs, is not killed: the call returns and the command goes on as a background process — do not run it again, read it with readOutput, which can wait for it to end. For something that has to keep running — a dev server, a watcher — set background: the call returns at once with a process number, readOutput reads what it writes, stopProcess ends it, and when one ends on its own — or the user stops it — the app starts a new turn of yours with what it left: end your turn instead of waiting for it."
    } else {
        "A command still running at its timeout is killed: nothing goes on after the call returns, so raise timeoutSeconds for a slow build rather than expecting it to."
    };
    let mut parameters = serde_json::json!({
            "type": "object",
            "properties": {
                "command": {
                    "type": "string",
                    "description": "The command line, as you would type it. Pipes, redirection and `&&` work. Prefer the project's own tooling (its test runner, its formatter) over ad-hoc shell."
                },
                "description": {
                    "type": ["string", "null"],
                    "description": "What the command does, in a few words — shown to the user approving it and beside it in the transcript. Say it in the first person, as the thing you are doing right now — \"Building the release bundle\", \"Running the tests\", not \"build the release bundle\" or \"run the tests\" — in the language you answer in, with no full stop. Explain what is not obvious from the line itself: a script's effect, why these flags, what depends on it. Omit for a self-evident line like `cargo test`."
                },
                "cwd": {
                    "type": ["string", "null"],
                    "description": "Directory to run in, relative to the workspace root. Omit for the root itself."
                },
                "background": {
                    "type": ["boolean", "null"],
                    "description": "Keep it running after this call returns; no timeout applies. At most five at once."
                },
                "raw": {
                    "type": ["boolean", "null"],
                    "description": "Set true to skip automatic reporter flags and semantic compression for this foreground command. Normal output and preview limits still apply."
                },
                "timeoutSeconds": {
                    "type": ["integer", "null"],
                    "minimum": 0,
                    "description": "How long to wait for it, up to 600. Omit for 120. Raise it for a slow build you want the result of in this call."
                }
            },
            "required": ["command"]
    });
    if !background {
        if let Some(properties) = parameters.get_mut("properties").and_then(serde_json::Value::as_object_mut) {
            properties.remove("background");
        }
    }
    LlmToolDefinition {
        name: "runCommand".to_string(),
        description: format!("Run shell commands to build, test or inspect. Use the available file tools for workspace changes, including scripted replacements. Shell writes bypass chat rewind. It runs under `/bin/sh -c` (on Windows the shell picked in Settings: cmd, PowerShell or Git Bash), not the user's shell; what that sh really is here, the prompt says under \"Shell for commands\". PATH is the user's login PATH. Each call is a fresh shell: cd and exported variables do not carry over — use cwd. Nothing can type into it: a command that waits for input or opens an editor fails at once — pass --yes, -m and the like. The exit code, stdout and stderr come back. Repetitive output may be compressed for you, with a path to the original log. Use raw to opt out. A non-zero exit is an ordinary answer, not a failure of the call. The exit code is the whole line's — in `a; b` it is `b`'s, so use `&&` when an earlier failure matters. Past {MAX_OUTPUT_CHARS} characters a stream keeps its first and last {half} and marks what it dropped; both are saved whole in the file the result names — grep, head or tail it instead of running the command again. {long_run}", half = MAX_OUTPUT_CHARS / 2),
        parameters,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::chat::tools::{ReadFiles, ToolCall};
    use crate::services::agents::ai_tools::tools::execute_tool;
    use crate::testing::temp_dir;
    use std::path::Path;

    fn ask(command: &str, cwd: Option<&str>) -> ToolCall {
        ToolCall::RunCommand(CommandRequest {
            command: command.to_string(),
            description: None,
            cwd: cwd.map(|c| c.to_string()),
            timeout_seconds: Some(10),
            background: None,
            original_command: None,
            raw: None,
        })
    }

    fn run(root: &Path, call: ToolCall) -> Result<ToolResult, ToolError> {
        let scope = ToolScope::new(root).expect("scope");
        execute_tool(
            &scope,
            &call,
            &mut ReadFiles::default(),
            &mut Vec::new(),
            &ToolDeps::default(),
        )
    }

    fn output(result: ToolResult) -> crate::domain::chat::command_exec::CommandOutput {
        match result {
            ToolResult::CommandRan(output) => output,
            other => panic!("expected a command result, got {other:?}"),
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_command_runs_in_the_workspace_root_by_default() {
        let root = temp_dir("cmd-root");
        std::fs::write(root.join("here.txt"), "x").unwrap();

        let out = output(run(&root, ask("ls", None)).expect("runs"));

        assert!(out.stdout.contains("here.txt"), "{}", out.stdout);
        assert_eq!(out.exit_code, Some(0));
    }

    #[cfg(unix)]
    #[test]
    fn a_cwd_is_resolved_inside_the_workspace() {
        let root = temp_dir("cmd-cwd");
        std::fs::create_dir(root.join("crate")).unwrap();
        std::fs::write(root.join("crate/inner.txt"), "x").unwrap();

        let out = output(run(&root, ask("ls", Some("crate"))).expect("runs"));

        assert!(out.stdout.contains("inner.txt"), "{}", out.stdout);
    }

    /// The `cwd` goes through the same resolution as every other path, so it
    /// cannot point outside — which is a convenience, not containment: the
    /// command itself is free to name any path it likes.
    #[test]
    fn a_cwd_outside_the_workspace_is_refused() {
        let root = temp_dir("cmd-escape");
        let err = run(&root, ask("ls", Some("../.."))).expect_err("refused");
        assert!(matches!(err, ToolError::PathEscape(_)), "{err}");
    }

    #[test]
    fn a_cwd_that_does_not_exist_says_so() {
        let root = temp_dir("cmd-missing-cwd");
        let err = run(&root, ask("ls", Some("nope"))).expect_err("refused");
        assert!(matches!(err, ToolError::NotFound(..)), "{err}");
    }

    /// A model that sends an empty command has made a mistake it can fix;
    /// handing that to a shell produces a silent success instead.
    #[test]
    fn an_empty_command_is_refused() {
        let root = temp_dir("cmd-empty");
        let err = run(&root, ask("   ", None)).expect_err("refused");
        assert!(matches!(err, ToolError::InvalidArguments { .. }), "{err}");
    }

    /// The point of the tool: the model finds out that the thing it changed
    /// does not work.
    #[cfg(unix)]
    #[test]
    fn a_failing_command_comes_back_as_a_result_with_its_output() {
        let root = temp_dir("cmd-failing");

        let out = output(
            run(&root, ask("echo 'assertion failed' >&2; exit 1", None)).expect("runs"),
        );

        assert_eq!(out.exit_code, Some(1));
        assert!(out.stderr.contains("assertion failed"), "{}", out.stderr);
        assert!(!out.succeeded());
    }

    #[test]
    fn a_tree_mutation_cannot_outlive_its_guard_in_the_background() {
        let root = temp_dir("cmd-tree-background");
        let scope = ToolScope::new(&root).expect("scope");
        let mut call = ask("git checkout main", None);
        let ToolCall::RunCommand(request) = &mut call else { unreachable!() };
        request.background = Some(true);
        let err = execute_tool(
            &scope,
            &call,
            &mut ReadFiles::default(),
            &mut Vec::new(),
            &ToolDeps { tree_mutation: true, ..ToolDeps::default() },
        )
        .expect_err("background tree mutation refused");
        assert!(matches!(&err, ToolError::Command(message) if message.contains("foreground")), "{err}");
    }

    #[test]
    fn the_wire_shape_is_stable_and_counts_as_risky() {
        let call = ask("cargo test", None);
        let json = serde_json::to_value(&call).unwrap();
        assert_eq!(json["tool"], "runCommand");
        assert_eq!(json["args"]["command"], "cargo test");
        assert!(json["args"].get("raw").is_none());
        for schema in [definition(), definition_without_background()] {
            assert_eq!(schema.parameters["properties"]["raw"]["type"], serde_json::json!(["boolean", "null"]));
        }
        assert!(json["args"].get("description").is_none(), "absent when the model wrote none");
        assert!(call.is_risky(), "a command line is never safe by its name alone");

        let mut explained = ask("python scripts/fix.py --apply", None);
        let ToolCall::RunCommand(request) = &mut explained else { unreachable!() };
        request.description = Some("regenerating the fixtures the tests compare against".to_string());
        let json = serde_json::to_value(&explained).unwrap();
        assert_eq!(json["args"]["description"], "regenerating the fixtures the tests compare against");
        // The approval gate and the risk class read the command line, never this.
        assert!(explained.is_risky());
    }
}

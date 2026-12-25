//! Optional main-agent command preview. Keep the window's result untouched.
use crate::domain::chat::command_exec::{truncate_output, CommandOutput};
use crate::domain::chat::tools::ToolResult;
use crate::infra::stores::command_output_store;
use crate::services::agents::ai_tools::model_text;

pub(crate) fn enabled() -> bool {
    #[cfg(test)]
    { ENABLED.get() }
    #[cfg(not(test))]
    { true }
}

#[cfg(test)]
thread_local! {
    pub(crate) static ENABLED: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

const LIMIT: usize = 8_000;

pub(crate) fn render(result: &ToolResult) -> String {
    if let ToolResult::CommandRan(output) = result {
        if let Some(short) = preview(output) {
            return model_text::for_model(&ToolResult::CommandRan(short));
        }
    }
    model_text::for_model(result)
}

fn preview(output: &CommandOutput) -> Option<CommandOutput> {
    if output.exit_code != Some(0)
        || output.stopped
        || output.timed_out
        || output.stdout.len() <= LIMIT
    {
        return None;
    }
    let (stdout, cut) = truncate_output(&output.stdout, LIMIT);
    if !cut {
        return None;
    }
    // Never present a previously shortened stream as a complete log.
    let path = match &output.full_output {
        Some(path) => path.clone(),
        None if output.truncated => return None,
        None => command_output_store::save(&output.stdout, &output.stderr)?
            .display()
            .to_string(),
    };
    Some(CommandOutput {
        stdout,
        truncated: true,
        full_output: Some(path),
        ..output.clone()
    })
}

#[test]
fn preview_keeps_errors_and_the_complete_log() {
    crate::testing::with_app_dir("agent-preview", || {
        let mut output = CommandOutput {
            stdout: format!("start\n{}\nend", "я".repeat(LIMIT)),
            stderr: "warning".into(),
            exit_code: Some(0),
            ..Default::default()
        };
        let short = preview(&output).unwrap();
        assert!(short.stdout.starts_with("start") && short.stdout.ends_with("end"));
        assert!(short.stdout.len() < output.stdout.len());
        assert_eq!(short.stderr, output.stderr);
        let path = short.full_output.unwrap();
        assert!(std::fs::read_to_string(&path)
            .unwrap()
            .contains(&output.stdout));
        output.truncated = true;
        assert!(preview(&output).is_none());
        output.full_output = Some(path.clone());
        assert_eq!(preview(&output).unwrap().full_output.unwrap(), path);
        output.exit_code = Some(1);
        assert!(preview(&output).is_none());
    });
}

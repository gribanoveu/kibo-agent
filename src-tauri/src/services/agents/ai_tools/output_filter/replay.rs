//! OC-25.3. Replay one merged stream through the actual shell selectors and
//! model renderer. No project build, stored chat, network or provider required.
use super::{for_model, CommandOutput, CommandRequest};
use crate::domain::chat::{command_filter::pipeline, compaction::estimate_text_tokens};
use std::process::Command;

macro_rules! fixture {
    ($file:literal) => {
        include_str!(concat!(
            "../../../../domain/chat/command_filter/native/fixtures/",
            $file,
            ".txt"
        ))
    };
}

struct Report {
    command: &'static str,
    stream: String,
    exit: i32,
    evidence: &'static [&'static str],
}

impl Report {
    fn replay(&self, selector: &str, normalize: bool) -> String {
        let line = format!("{} 2>&1", self.command);
        let mut request = CommandRequest {
            command: if selector.is_empty() {
                line.clone()
            } else {
                format!("{line} | {selector}")
            },
            ..Default::default()
        };
        let (stdout, exit_code, full_output) = if normalize || selector.is_empty() {
            if normalize {
                let actual = pipeline::prepare(&request, true).expect("supported tail");
                assert_eq!(actual, line);
                request.original_command = Some(std::mem::replace(&mut request.command, actual));
            }
            // Fixed path length so the results do not depend on the machine.
            (self.stream.clone(), self.exit, Some("report.log".into()))
        } else {
            assert!(pipeline::prepare(&request, true).is_none() || selector.starts_with("tail "));
            // Only constant selectors from this test enter shell source.
            // Pass the recording as data, and let /bin/sh report pipeline status.
            let output = Command::new("/bin/sh")
                .env("LC_ALL", "C")
                .arg("-c")
                .arg(format!(r#"(printf '%s' "$1"; exit "$2") | {selector}"#))
                .args(["replay", &self.stream, &self.exit.to_string()])
                .output()
                .unwrap();
            assert!(output.stderr.is_empty(), "{:?}", output.stderr);
            assert!(output.status.success(), "{selector}");
            (
                String::from_utf8(output.stdout).unwrap(),
                output.status.code().unwrap(),
                None,
            )
        };
        let result = CommandOutput {
            stdout,
            exit_code: Some(exit_code),
            full_output,
            ..Default::default()
        };
        let text = for_model(&result, Some(&request), None, true, true);
        assert!(
            text.starts_with(&format!("Exit code {exit_code}\n")),
            "{text}"
        );
        text
    }

    fn intact(&self, text: &str) -> bool {
        self.evidence.iter().all(|needle| text.contains(needle))
    }

    fn measure(&self, arm: &str, text: &str) {
        println!(
            "OC25.3\t{}\t{}\t{arm}\t{}\t{}\t{}",
            self.command,
            self.exit,
            text.len(),
            estimate_text_tokens(text),
            self.intact(text)
        );
    }
}

fn maven(failed: bool) -> Report {
    // Successful class reports surround the one failure, as in a long reactor build.
    let mut stream = String::new();
    for i in 0..60 {
        if i == 30 && failed {
            stream.push_str("[ERROR] billing.PriceIT.amount[7] expected: <14> but was: <1>\n");
        }
        stream.push_str(&format!("[INFO] Running sample.Pass{i}\n[INFO] Tests run: 1, Failures: 0, Errors: 0, Skipped: 0, Time elapsed: 0.01 s -- in sample.Pass{i}\n"));
    }
    stream.push_str(if failed {
        "[INFO] BUILD FAILURE\n"
    } else {
        "[INFO] BUILD SUCCESS\n"
    });
    Report {
        command: "mvn -o verify",
        stream,
        exit: i32::from(failed),
        evidence: if failed {
            &[
                "billing.PriceIT.amount[7]",
                "expected: <14> but was: <1>",
                "BUILD FAILURE",
            ]
        } else {
            &["BUILD SUCCESS"]
        },
    }
}

#[test]
fn replay_command_selectors() {
    println!("OC25.3\tcommand\texit of producer\tarm\tbytes\testimated tokens\tevidence");
    for report in [
        Report {
            command: "cargo nextest run",
            stream: fixture!("nextest-fail").into(),
            exit: 100,
            evidence: &[
                "billing total",
                "left: 14",
                "right: 1",
                "billing hangs",
                "1 timed out",
            ],
        },
        Report {
            command: "cargo nextest run",
            stream: fixture!("nextest-pass").into(),
            exit: 0,
            evidence: &["25 passed", "3 skipped"],
        },
        Report {
            command: "vitest run",
            stream: format!("{}{}", fixture!("vitest-fail"), fixture!("vitest-fail-err")),
            exit: 1,
            evidence: &[
                "Invoice4.test.js",
                "expected 14 to be 1",
                "1 failed",
                "Warning: React act",
            ],
        },
        Report {
            command: "vitest run",
            stream: fixture!("vitest-pass").into(),
            exit: 0,
            evidence: &["9 passed"],
        },
        maven(true),
        maven(false),
    ] {
        let direct = report.replay("", false);
        assert!(report.intact(&direct), "{direct}");
        report.measure("direct", &direct);
        for selector in ["tail -n 20", "tail -n 60"] {
            let plain = report.replay(selector, false);
            let auto = report.replay(selector, true);
            assert!(report.intact(&auto), "{auto}");
            assert!(auto.contains("Complete output: report.log"));
            assert!(auto.contains("Executed by Kibo:"));
            report.measure(selector, &plain);
            report.measure(&format!("auto {selector}"), &auto);
        }
        let head = report.replay("head -n 40", false);
        assert!(head.contains("Pipeline status only."));
        report.measure("head", &head);
        if report.command == "mvn -o verify" {
            let selected = report.replay(
                "grep -E 'Tests run|BUILD|Reactor Summary|SUCCESS|FAILURE|ERROR' | head -n 40",
                false,
            );
            assert!(selected.contains("Pipeline status only."));
            assert!(!report.intact(&selected));
            assert!(!report.intact(&head));
            report.measure("grep-head", &selected);
        }
    }
}

#[test]
fn replay_unrecognized_report_matches_shell_tail_but_keeps_failure_status() {
    let report = Report {
        command: "cargo test",
        stream: format!("{}unknown failure\nlast line", "unrecognized\n".repeat(50)),
        exit: 101,
        evidence: &["unknown failure", "last line"],
    };
    let plain = report.replay("tail -n 2", false);
    let auto = report.replay("tail -n 2", true);
    assert_eq!(plain, "Exit code 0\nstdout:\nunknown failure\nlast line");
    assert!(
        auto.contains("Compressed by tail.\nstdout:\nunknown failure\nlast line\nComplete output:")
    );
    report.measure("fallback", &auto);
}

#[test]
fn empty_grep_selection_does_not_confirm_a_build() {
    let report = maven(true);
    let text = report.replay("grep -E 'NoSuchTest' | head -40", false);
    assert!(text.contains("(no output)") && text.contains("Pipeline status only."));
}

#[test]
fn tauri_tail_preserves_the_bundle_and_the_stream_boundary() {
    let mut request = CommandRequest {
        command: "cargo tauri build | tail -20".into(),
        ..Default::default()
    };
    let actual = pipeline::prepare(&request, true).unwrap();
    request.original_command = Some(std::mem::replace(&mut request.command, actual));
    let output = CommandOutput {
        stdout: fixture!("tauri-vite").into(),
        stderr: fixture!("tauri-build").into(),
        exit_code: Some(0),
        full_output: Some("report.log".into()),
        ..Default::default()
    };
    let text = for_model(&output, Some(&request), None, true, true);
    assert!(
        text.contains("Compressed by tauri-build.") && text.contains("Invoice_0.1.0_arm64.deb")
    );
    assert!(text.contains("stderr:") && text.contains("Executed by Kibo: cargo tauri build"));
}

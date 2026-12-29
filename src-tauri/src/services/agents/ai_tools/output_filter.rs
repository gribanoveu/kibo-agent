//! Render a completed foreground command for the model. The window, hooks
//! and tool log have already received the unchanged, bounded result.
use super::{command_preview, model_text};
use crate::domain::chat::command_exec::{
    truncate_output, CommandOutput, CommandRequest, CommandStreams, MAX_OUTPUT_CHARS,
};
use crate::domain::chat::command_filter;
use crate::infra::stores::command_output_store;

#[cfg(all(test, unix))]
mod replay;

pub(crate) fn for_model(
    output: &CommandOutput,
    request: Option<&CommandRequest>,
    complete: Option<&CommandStreams>,
    preview: bool,
    enabled: bool,
) -> String {
    let mut text = render(output, request, complete, preview, enabled);
    // Provider history keeps the original schema-valid call.
    if let Some(request) = request.filter(|r| r.original_command.is_some()) {
        text.push_str(&format!("\nExecuted by Kibo: {}", request.command));
    } else if enabled
        && pipelines_enabled()
        && output.exit_code.is_some()
        && !output.stopped
        && !output.timed_out
        && request.is_some_and(|r| {
            r.raw != Some(true)
                && r.background != Some(true)
                && command_filter::pipeline::ends_in_head(&r.command)
        })
    {
        text.push_str("\nPipeline status only. The build or test exit code is unknown and head may have omitted diagnostics.");
    }
    text
}

/// The benchmark can replay the previous behavior with an unchanged tool schema.
pub(crate) fn pipelines_enabled() -> bool {
    #[cfg(test)]
    {
        use super::command_experiment::{Variant, VARIANT};
        cfg!(unix) && VARIANT.get() == Variant::Tail
    }
    #[cfg(not(test))]
    {
        cfg!(unix)
    }
}

fn render(
    output: &CommandOutput,
    request: Option<&CommandRequest>,
    complete: Option<&CommandStreams>,
    preview: bool,
    enabled: bool,
) -> String {
    // Render the actual alternative first. Agent preview may itself have
    // saved the original log, so the candidate must reuse that path.
    let short = preview.then(|| command_preview::preview(output)).flatten();
    let base = short.as_ref().unwrap_or(output);
    let original = model_text::command(base, None);
    let Some(request) = request else {
        return original;
    };
    let Some(exit) = output.exit_code else {
        return original;
    };
    if !enabled || request.raw == Some(true) || output.stopped || output.timed_out {
        return original;
    }

    let (stdout, stderr) = if output.truncated {
        let Some(streams) = complete else {
            return original;
        };
        if output.full_output.is_none() {
            return original;
        }
        (&streams.stdout, &streams.stderr)
    } else {
        (&output.stdout, &output.stderr)
    };
    let fallback = |original: String| {
        if let Some(tail) = command_filter::pipeline::fallback(request, stdout)
            .filter(|_| output.full_output.is_some())
        {
            let (stdout, cut) = truncate_output(tail, MAX_OUTPUT_CHARS);
            let result = CommandOutput {
                stdout,
                truncated: cut || output.truncated,
                ..output.clone()
            };
            let short = preview.then(|| command_preview::preview(&result)).flatten();
            return model_text::command(short.as_ref().unwrap_or(&result), Some("tail"));
        }
        original
    };
    let Some(filtered) = command_filter::filter(&request.command, stdout, stderr, exit) else {
        return fallback(original);
    };
    if filtered.stdout == *stdout && filtered.stderr == *stderr {
        return fallback(original);
    }

    // Always truncate *after* filtering. Never save a filtered stream as the
    // complete log, even if the candidate still needs the 8k preview.
    let render_at = |path: &str| {
        let (stdout, out_cut) = truncate_output(&filtered.stdout, MAX_OUTPUT_CHARS);
        let (stderr, err_cut) = truncate_output(&filtered.stderr, MAX_OUTPUT_CHARS);
        let candidate = CommandOutput {
            stdout,
            stderr,
            truncated: out_cut || err_cut,
            full_output: Some(path.to_owned()),
            duration_ms: output.duration_ms,
            exit_code: Some(exit),
            ..CommandOutput::default()
        };
        let short = preview
            .then(|| command_preview::preview(&candidate))
            .flatten();
        let text = model_text::command(short.as_ref().unwrap_or(&candidate), Some(filtered.filter));
        (text.chars().count() < original.chars().count()).then_some(text)
    };
    match &base.full_output {
        Some(path) => render_at(path),
        None => command_output_store::save_for(stdout, stderr, |path| {
            render_at(&path.to_string_lossy())
        }),
    }
    .unwrap_or_else(|| fallback(original))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::with_app_dir;
    use std::{fs, path::PathBuf};

    fn request() -> CommandRequest {
        CommandRequest {
            command: "cargo test".into(),
            ..Default::default()
        }
    }

    fn result(n: usize) -> CommandOutput {
        CommandOutput {
            stdout: format!(
                "running {n} tests\n{}test result: ok. {n} passed; 0 failed; 0 ignored\n",
                "test пример ... ok\n".repeat(n)
            ),
            stderr: "warning: всё ещё важно\n".into(),
            exit_code: Some(0),
            duration_ms: 17,
            ..Default::default()
        }
    }

    fn logs() -> PathBuf {
        crate::infra::app_dir::dir().unwrap().join("command-output")
    }

    #[cfg(unix)]
    #[test]
    fn head_status_note_respects_bypasses_and_leaves_the_selection_intact() {
        let output = CommandOutput {
            stdout: "selected line\n".into(),
            exit_code: Some(0),
            ..Default::default()
        };
        let mut request = CommandRequest {
            command: "mvn verify | grep -E 'ERROR|BUILD' | head -40".into(),
            ..Default::default()
        };
        let plain = model_text::command(&output, None);
        let show = |r: &CommandRequest, enabled| for_model(&output, Some(r), None, true, enabled);
        assert!(show(&request, true).starts_with(&format!("{plain}\nPipeline status only.")));
        assert_eq!(show(&request, false), plain);
        request.raw = Some(true);
        assert_eq!(show(&request, true), plain);
        request.raw = None;
        request.command = "cat app.log | head -40".into();
        assert_eq!(show(&request, true), plain);
    }

    #[test]
    fn tail_uses_full_stream_for_filter_then_falls_back_to_requested_lines() {
        let request = CommandRequest {
            original_command: Some("cargo test | tail -2".into()),
            ..request()
        };
        let mut output = result(100);
        output.full_output = Some("report.log".into());
        for preview in [true, false] {
            let text = render(&output, Some(&request), None, preview, true);
            assert!(text.contains("Compressed by cargo-test."), "{text}");
        }
        output.exit_code = Some(1);
        output.truncated = true;
        output.stdout = "bounded preview".into();
        for ending in ["", "\n"] {
            let complete = CommandStreams {
                stdout: format!("hidden\nα\nβ{ending}"),
                stderr: output.stderr.clone(),
            };
            let text = render(&output, Some(&request), Some(&complete), true, true);
            assert!(text.contains("Exit code 1") && text.contains("Compressed by tail."));
            assert!(text.contains("stdout:\nα\nβ\nstderr:\nwarning:"));
            assert!(!text.contains("hidden") && text.contains("Complete output: report.log"));
        }
    }

    #[test]
    fn output_filter_saves_originals_once_with_and_without_agent_preview() {
        for n in [100, 800] {
            with_app_dir("compression-save", || {
                let output = result(n);
                let text = render(&output, Some(&request()), None, true, true);
                assert!(text.starts_with("Exit code 0 after "), "{text}");
                assert!(text.contains("Compressed by cargo-test."));
                assert!(text.contains("test result: ok."));
                assert!(!text.contains("test пример"));
                assert!(text.contains("stderr:\nwarning: всё ещё важно"));
                let files: Vec<_> = fs::read_dir(logs()).unwrap().collect();
                assert_eq!(files.len(), 1);
                let path = files[0].as_ref().unwrap().path();
                assert!(text.contains(&format!("Complete output: {}", path.display())));
                assert_eq!(
                    fs::read_to_string(path).unwrap(),
                    format!(
                        "--- stdout ---\n{}\n--- stderr ---\n{}",
                        output.stdout, output.stderr
                    )
                );
                assert!(output.full_output.is_none());
            });
        }
    }

    #[test]
    fn output_filter_applies_agent_preview_to_the_candidate_without_saving_it() {
        with_app_dir("compression-after", || {
            let mut output = result(100);
            output.stdout.push_str(&"diagnostic line\n".repeat(900));
            output.stderr = "   Compiling crate v1.0.0\n".repeat(100);
            let text = render(&output, Some(&request()), None, true, true);
            assert!(text.contains("Compressed by cargo-test."));
            assert!(text.contains("omitted"));
            assert!(!text.contains("Compiling"));
            let files: Vec<_> = fs::read_dir(logs()).unwrap().collect();
            assert_eq!(files.len(), 1);
            let saved = fs::read_to_string(files[0].as_ref().unwrap().path()).unwrap();
            assert!(saved.contains(&output.stdout) && saved.contains(&output.stderr));
        });
    }

    #[test]
    fn output_filter_bypass_keeps_each_modes_existing_limits() {
        with_app_dir("compression-bypass", || {
            let output = result(800);
            let mut raw = request();
            raw.raw = Some(true);
            let full = model_text::command(&output, None);
            assert_eq!(render(&output, Some(&raw), None, false, true), full);
            assert_eq!(render(&output, Some(&request()), None, false, false), full);
            assert!(!logs().exists());
            for (request, enabled) in [(raw, true), (request(), false)] {
                let text = render(&output, Some(&request), None, true, enabled);
                assert!(text.contains("omitted") && text.contains("Complete output:"));
                assert!(!text.contains("Compressed by"));
            }
        });
    }

    #[test]
    fn output_filter_needs_a_net_saving_including_the_notice_and_path() {
        with_app_dir("compression-length", || {
            let output = result(3);
            assert_eq!(
                render(&output, Some(&request()), None, false, true),
                model_text::command(&output, None)
            );
            assert!(!logs().exists(), "no log for a rejected candidate");

            // With a preview, nearly all the noise is already outside the
            // model's budget. Filtering it must beat the preview too.
            let mut output = result(100);
            let head = "a".repeat(4_000);
            let tail = "b".repeat(4_000);
            output.stdout = format!("{head}\n{}\n{tail}", output.stdout);
            output.full_output = Some("original.log".into());
            let preview = command_preview::preview(&output).unwrap();
            assert_eq!(
                render(&output, Some(&request()), None, true, true),
                model_text::command(&preview, None)
            );
            assert!(render(&output, Some(&request()), None, false, true).contains("Compressed by"));
        });
    }

    #[test]
    fn output_filter_skips_interrupted_missing_and_unsavable_results() {
        with_app_dir("compression-fallback", || {
            let mut output = result(100);
            let check = |o: &CommandOutput| {
                assert_eq!(
                    render(o, Some(&request()), None, true, true),
                    model_text::command(o, None)
                )
            };
            check(&CommandOutput {
                stopped: true,
                ..output.clone()
            });
            check(&CommandOutput {
                timed_out: true,
                ..output.clone()
            });
            check(&CommandOutput {
                exit_code: None,
                ..output.clone()
            });
            check(&CommandOutput {
                truncated: true,
                ..output.clone()
            });
            output.truncated = true;
            output.full_output = Some("missing.log".into());
            check(&output);
            assert!(!logs().exists());
            fs::write(logs(), "a file blocks directory creation").unwrap();
            check(&result(100));
        });
    }

    #[test]
    fn gradle_keeps_the_middle_failure_when_the_footer_is_on_stderr() {
        let passed = "PriceIT > happy path PASSED\n".repeat(900);
        let failure = "PriceIT > amount(int) > [7] 7 FAILED\n    expected: <14> but was: <1>\n    at shop.PriceIT.amount(PriceIT.java:7)";
        let streams = CommandStreams {
            stdout: format!(
                "> Task :api:test\n{passed}> Task :billing:test FAILED\n{failure}\n{passed}"
            ),
            stderr: "1801 tests completed, 1 failed\nBUILD FAILED in 3s".into(),
        };
        check_middle_failure(
            1,
            streams,
            "./gradlew test",
            "gradle",
            &format!("> Task :billing:test FAILED\n{failure}"),
        );
    }

    #[test]
    fn vitest_keeps_the_middle_failure_and_separate_react_warning() {
        let passed = " ✓ src/components/Invoice.test.tsx (2 tests) 14ms\n".repeat(500);
        let failure =
            " ❯ src/Billing.test.tsx (1 test | 1 failed) 3ms\n   × Billing > renders total";
        let streams = CommandStreams {
            stdout: format!(" RUN  v3.2.7 /app\n{passed}{failure}\n{passed}\n Test Files  1 failed | 1000 passed (1001)\n      Tests  1 failed | 2000 passed (2001)\n   Start at  10:00:00\n   Duration  1s (tests 1s)"),
            stderr: "Warning: React act(...)\n FAIL  src/Billing.test.tsx > Billing > renders total\n- Expected\n+ Received".into(),
        };
        check_middle_failure(1, streams, "bun run test", "vitest", failure);
    }

    #[test]
    fn search_pipeline_preserves_the_shell_status_and_all_visible_matches() {
        let path = "src/main/java/example/billing/InvoiceSummaryService.java";
        let stdout = (1..=100)
            .map(|n| format!("{path}:{n}:  return invoice.total();\n"))
            .collect::<String>();
        for (command, exit, name) in [
            ("grep -rn 'invoice' src | head -100", 0, "grep"),
            ("rg -n invoice src missing", 2, "rg"),
        ] {
            let output = CommandOutput {
                stdout: stdout.clone(),
                stderr: "missing: No such file or directory".into(),
                exit_code: Some(exit),
                full_output: Some("report.log".into()),
                ..Default::default()
            };
            let mut request = CommandRequest {
                command: command.into(),
                ..Default::default()
            };
            for preview in [true, false] {
                let show = |request: &CommandRequest, enabled| {
                    render(&output, Some(request), None, preview, enabled)
                };
                let base = show(&request, false);
                let text = show(&request, true);
                assert!(text.starts_with(&format!("Exit code {exit}\nCompressed by {name}.")));
                assert!(
                    text.contains(&output.stderr) && text.contains("Complete output: report.log")
                );
                assert_eq!(text.matches(path).count(), 1);
                assert_eq!(text.matches("return invoice.total();").count(), 100);
                assert!(text.len() < base.len());
                request.raw = Some(true);
                assert_eq!(show(&request, true), base);
                request.raw = None;
            }
        }
    }

    #[test]
    fn file_listings_keep_middle_paths_metadata_and_totals_in_both_modes() {
        let dir = "src/main/java/example/billing/enterprise";
        let paths = (1..=64)
            .map(|i| format!("{dir}/Invoice{i}.java\n"))
            .collect::<String>();
        let counts = (1..=64)
            .map(|i| format!(" 2 {dir}/Invoice{i}.java\n"))
            .collect::<String>()
            + "128 total\n";
        let listing = (1..=64)
            .map(|i| format!("-rw-r--r-- 1 dev staff {i} Dec 27 09:00 Invoice{i}.java\n"))
            .collect::<String>();
        let tree = (1..64)
            .map(|i| format!("├── Invoice{i}.java\n"))
            .collect::<String>();
        let tree = format!("{dir}\n{tree}└── Invoice64.java\n\n1 directory, 64 files\n");
        let branches = (1..=32)
            .map(|i| {
                format!(
                    "  feature/billing/reconciliation/rule-{i} abc1234 Update Invoice{i}.java\n"
                )
            })
            .collect();
        let trees = (1..=32)
            .map(|i| {
                format!(
                    "/workspace/billing/reconciliation/checkout-{i} abc1234 [Invoice{i}.java]\n"
                )
            })
            .collect();
        let stashes = (0..32)
            .map(|i| {
                format!(
                    "stash@{{{i}}}: On feature/billing/reconciliation: Update Invoice{}.java\n",
                    i + 1
                )
            })
            .collect();
        let mut patch=String::from("commit 0123456789012345678901234567890123456789\nAuthor: Dev <dev@example.org>\nDate:   Fri Dec 25 12:00:00 2026 +0000\n\n    Update invoices\n\n");
        for i in 31..=34 {
            let path = format!("{dir}/Invoice{i}.java");
            patch.push_str(&format!("diff --git a/{path} b/{path}\nindex abc1234..def5678 100644\n--- a/{path}\n+++ b/{path}\n@@ -1 +1 @@\n-old\n+new\n"));
        }
        for (command, name, stdout, evidence) in [
            (
                "git ls-tree -r --name-only HEAD",
                "git-ls-tree",
                paths.clone(),
                dir,
            ),
            ("git branch -v", "git-branch", branches, "rule-32 abc1234"),
            ("git worktree list", "git-worktree", trees, "checkout-32"),
            ("git stash list", "git-stash", stashes, "stash@{31}"),
            ("git show HEAD", "git-show", patch, "-old\n+new"),
            ("find src -type f -name '*.java'", "find", paths, dir),
            ("wc -l src/*.java", "wc", counts, "128 total"),
            ("ls -l src", "ls", listing, "32 Dec 27 09:00 Invoice32.java"),
            ("tree src", "tree", tree, "1 directory, 64 files"),
        ] {
            let output = CommandOutput {
                stdout,
                stderr: "warning".into(),
                exit_code: Some(0),
                full_output: Some("report.log".into()),
                ..Default::default()
            };
            for preview in [true, false] {
                let mut request = CommandRequest {
                    command: command.into(),
                    ..Default::default()
                };
                let show = |request: &CommandRequest, enabled| {
                    render(&output, Some(request), None, preview, enabled)
                };
                let base = show(&request, false);
                let text = show(&request, true);
                assert!(
                    text.len() < base.len() && text.contains(&format!("Compressed by {name}.")),
                    "{command}"
                );
                assert!(text.contains(evidence) && text.contains("Invoice32.java"));
                assert!(text.contains("warning") && text.contains("Complete output: report.log"));
                request.raw = Some(true);
                assert_eq!(show(&request, true), base);
            }
        }
    }

    #[test]
    fn package_reports_keep_dependencies_and_peer_warnings_in_both_modes() {
        let packages = (0..48)
            .map(|i| format!("@org/package-{i}@1.0.0"))
            .collect::<Vec<_>>();
        let rows = |prefix: &str| {
            packages
                .iter()
                .map(|p| format!("{prefix}{p}\n"))
                .collect::<String>()
        };
        let tree =
            |connector: &str| format!("{}└{connector}last@2.0.0\n", rows(&format!("├{connector}")));
        let warning = "warning: peer dependency conflict\n";
        let progress = (1..=48)
            .map(|i| format!("Progress: resolved {i}, reused 0, downloaded 0, added 0\n"))
            .collect::<String>();
        let pnpm = format!("{progress}Progress: resolved 48, reused 0, downloaded 48, added 48, done\nDone in 1.4s\n");
        let reports = [
            (
                "bun pm ls",
                "bun-pm-ls",
                format!("/workspace node_modules (49 installed)\n{}", tree("── ")),
                warning.to_owned(),
                "@org/package-23@1.0.0",
            ),
            (
                "npm ls",
                "npm-ls",
                format!("demo@1.0.0 /workspace\n{}", tree("── ")),
                warning.to_owned(),
                "@org/package-23@1.0.0",
            ),
            (
                "yarn list",
                "yarn-list",
                format!("yarn list v1.22.22\n{}Done in 0.1s.\n", tree("─ ")),
                warning.to_owned(),
                "@org/package-23@1.0.0",
            ),
            (
                "bun install",
                "bun-install",
                format!(
                    "bun install v1.4.5\n\n{}\n48 packages installed [0.1s]\n",
                    rows("+ ")
                ),
                warning.to_owned(),
                "@org/package-23@1.0.0",
            ),
            (
                "npm ci",
                "npm-install",
                "added 48 packages in 1s\n".to_owned(),
                rows("npm warn deprecated ") + warning,
                "@org/package-23@1.0.0",
            ),
            (
                "pnpm install",
                "pnpm-install",
                pnpm,
                warning.to_owned(),
                "added 48, done",
            ),
        ];
        for (command, name, stdout, stderr, evidence) in reports {
            let output = CommandOutput {
                stdout,
                stderr,
                exit_code: Some(0),
                full_output: Some("report.log".into()),
                ..Default::default()
            };
            for preview in [true, false] {
                let mut request = CommandRequest {
                    command: command.into(),
                    ..Default::default()
                };
                let show = |request: &CommandRequest, enabled| {
                    render(&output, Some(request), None, preview, enabled)
                };
                let base = show(&request, false);
                let text = show(&request, true);
                assert!(
                    text.contains(&format!("Compressed by {name}.")) && text.len() < base.len(),
                    "{command}"
                );
                assert!(
                    text.contains(evidence)
                        && text.contains(warning.trim_end())
                        && text.contains("Complete output: report.log")
                );
                request.raw = Some(true);
                assert_eq!(show(&request, true), base);
            }
        }
    }

    #[test]
    fn reports_save_space_after_rendering_and_keep_the_actual_streams() {
        macro_rules! report {
            ($file:literal) => {
                include_str!(concat!(
                    "../../../domain/chat/command_filter/native/fixtures/",
                    $file
                ))
            };
        }
        let warning = "warning: a large chunk";
        for (command, name, stdout, stderr, exit, evidence) in [
            (
                "cargo check",
                "cargo-check",
                "",
                report!("cargo-check.txt"),
                0,
                "invoice",
            ),
            (
                "cargo build",
                "cargo-build",
                "",
                report!("cargo-build.txt"),
                0,
                "invoice",
            ),
            (
                "cargo clippy",
                "cargo-clippy",
                "",
                report!("cargo-clippy.txt"),
                101,
                "src/main.rs:4:8",
            ),
            (
                "cargo nextest run",
                "cargo-nextest",
                "",
                report!("nextest-fail.txt"),
                100,
                "billing hangs",
            ),
            (
                "bun run tauri build",
                "tauri-build",
                report!("tauri-vite.txt"),
                report!("tauri-build.txt"),
                0,
                "Invoice_0.1.0_arm64.deb",
            ),
            (
                "bun run build",
                "vite",
                report!("vite-build.txt"),
                warning,
                0,
                "gzip kB",
            ),
            (
                "next build",
                "next",
                report!("next-build.txt"),
                "",
                0,
                "/report18",
            ),
            (
                "prettier -c src",
                "prettier",
                "Checking formatting...\n",
                report!("prettier-check.txt"),
                1,
                "invoice18.js",
            ),
            (
                "playwright test",
                "playwright",
                report!("playwright-flaky.txt"),
                "",
                0,
                "retry #1",
            ),
        ] {
            let output = CommandOutput {
                stdout: stdout.into(),
                stderr: stderr.into(),
                exit_code: Some(exit),
                full_output: Some("report.log".into()),
                ..Default::default()
            };
            let mut request = CommandRequest {
                command: command.into(),
                ..Default::default()
            };
            for preview in [true, false] {
                let show =
                    |r: &CommandRequest, enabled| render(&output, Some(r), None, preview, enabled);
                let base = show(&request, false);
                request.raw = Some(true);
                assert_eq!(show(&request, true), base);
                request.raw = None;
                let text = show(&request, true);
                assert!(text.contains(&format!("Compressed by {name}.")), "{name}");
                assert!(text.contains(evidence) && text.contains("Complete output: report.log"));
                assert!(text.contains(&format!("Exit code {exit}")));
                assert!(text.len() < base.len());
                if !preview {
                    eprintln!("{name}: {} -> {} bytes", base.len(), text.len());
                }
            }
            assert_eq!(output.stdout, stdout);
            assert_eq!(output.stderr, stderr);
            assert_eq!(request.command, command);
        }
    }

    #[test]
    fn playwright_keeps_timeout_and_attachments_between_passing_files() {
        let passed =
            "  ✓   1 [webkit] › invoice.spec.ts:1:2 › renders the balance (3ms)\n".repeat(500);
        let failure = "  ✘   501 [webkit] › invoice.spec.ts:2:1 › pay (30s)\n    Timeout 30000ms exceeded\n    trace: evidence/trace.zip\n    screenshot: evidence/pay.png";
        let streams = CommandStreams {
            stdout: format!("Running 1001 tests using 1 worker\n{passed}{failure}\n{passed}  1 failed\n  1000 passed (32s)"),
            stderr: "worker warning".into(),
        };
        check_middle_failure(1, streams, "bun run test:e2e", "playwright", failure);
    }

    #[test]
    fn nextest_exposes_a_failure_hidden_by_both_output_limits() {
        let failure = "FAIL [   0.001s] (401/801) billing wrong_total";
        let mut stdout =
            String::from(" Nextest run ID demo\n    Starting 801 tests across 1 binary\n");
        for i in 1..=801 {
            if i == 401 {
                stdout.push_str(&format!("        {failure}\n"));
            } else {
                stdout.push_str(&format!(
                    "        PASS [   0.001s] ({i}/801) billing invoice_{i}\n"
                ));
            }
        }
        stdout.push_str("     Summary [   0.413s] 801 tests run: 800 passed, 1 failed, 0 skipped\nerror: test run failed\n");
        check_middle_failure(
            100,
            CommandStreams {
                stdout,
                stderr: String::new(),
            },
            "cargo nextest run 2>&1",
            "cargo-nextest",
            failure,
        );
    }

    fn check_middle_failure(
        exit: i32,
        streams: CommandStreams,
        command: &str,
        name: &str,
        failure: &str,
    ) {
        let (stdout, truncated) = truncate_output(&streams.stdout, MAX_OUTPUT_CHARS);
        assert!(truncated && !stdout.contains(failure));
        let output = CommandOutput {
            stdout,
            stderr: streams.stderr.clone(),
            truncated,
            exit_code: Some(exit),
            full_output: Some("report.log".into()),
            ..Default::default()
        };
        let mut request = CommandRequest {
            command: command.into(),
            ..Default::default()
        };
        for preview in [true, false] {
            let show = |r: &CommandRequest, enabled| {
                render(&output, Some(r), Some(&streams), preview, enabled)
            };
            let base = model_text::command(&output, None);
            assert_eq!(show(&request, false), base);
            request.raw = Some(true);
            assert_eq!(show(&request, true), base);
            request.raw = None;
            let text = show(&request, true);
            assert!(text.contains(&format!("Compressed by {name}.")));
            assert!(text.contains(failure));
            assert!(text.contains(&streams.stderr));
            assert!(text.contains("Complete output: report.log"));
        }
    }

    /// OC-26. Run explicitly with --ignored --nocapture. Timings are
    /// observations, not deadlines for slower CI machines.
    #[test]
    #[ignore = "allocates a 24 MB build report per case"]
    fn large_command_reports_keep_the_middle_failure() {
        use crate::domain::chat::command_exec::prepare_output;
        use std::time::Instant;

        for (kind, eol) in [("LF", "\n"), ("CRLF", "\r\n")] {
            let passed = format!("test inventory::invoice_41 ... ok{eol}");
            let failure = "test inventory::total ... FAILED";
            let mut input = format!("running 700001 tests{eol}");
            for _ in 0..350_000 {
                input.push_str(&passed);
            }
            input.push_str(failure);
            input.push_str(eol);
            for _ in 0..350_000 {
                input.push_str(&passed);
            }
            input.push_str("test result: FAILED. 700000 passed; 1 failed;");
            let bytes = input.len();
            let start = Instant::now();
            let (full, stdout, truncated) = prepare_output(input);
            let streams = CommandStreams {
                stdout: full,
                stderr: String::new(),
            };
            assert!(truncated && !stdout.contains(failure));
            let output = CommandOutput {
                stdout,
                truncated,
                exit_code: Some(101),
                full_output: Some("report.log".into()),
                ..Default::default()
            };
            let prepared = start.elapsed();
            let start = Instant::now();
            let text = for_model(&output, Some(&request()), Some(&streams), true, true);
            println!(
                "{kind} {bytes} bytes, preview {prepared:?}, filter {:?}, reply {} bytes",
                start.elapsed(),
                text.len()
            );
            assert!(text.contains(failure) && text.contains("700000 passed; 1 failed;"));
            assert!(
                text.starts_with("Exit code 101") && text.contains("Complete output: report.log")
            );
        }
    }

    #[test]
    fn output_filter_uses_both_complete_streams_and_never_parses_log_headings() {
        let streams = CommandStreams {
            stdout: format!("running 8000 tests\n{}test middle ... FAILED\n{}failures:\n--- stderr ---\nassertion failed\ntest result: FAILED. 7999 passed; 1 failed;",
                "test before ... ok\n".repeat(4000), "test after ... ok\n".repeat(3999)),
            stderr: "real stderr".into(),
        };
        let mut output = CommandOutput {
            stdout: "bounded result\n".repeat(100),
            stderr: streams.stderr.clone(),
            truncated: true,
            exit_code: Some(101),
            ..Default::default()
        };
        let show = |o: &CommandOutput| render(o, Some(&request()), Some(&streams), true, true);
        assert_eq!(show(&output), model_text::command(&output, None));
        output.full_output = Some("original.log".into());
        let text = show(&output);
        assert!(text.starts_with("Exit code 101"));
        assert!(text.contains("test middle ... FAILED"));
        assert!(text.contains("--- stderr ---\nassertion failed"));
        assert!(text.contains("stderr:\nreal stderr"));
        assert!(text.contains("Complete output: original.log"));
        assert!(!text.contains("bounded result"));
    }
}

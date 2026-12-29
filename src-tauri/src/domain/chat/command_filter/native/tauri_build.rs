//! Tauri sends Vite's table to stdout and the native build and bundle to stderr.
//! Only a completed frontend followed by a known sequence is safe to shorten.
use super::{cargo, web, ANSI};

pub(super) fn apply(stdout: &str, stderr: &str, exit: i32) -> Option<(String, Option<String>)> {
    let err = ANSI.replace_all(stderr, "");
    let lines: Vec<_> = err.lines().collect();
    let mut stages = lines.iter().enumerate().filter_map(|(i, line)| {
        let line = line.trim_start();
        let stage = if line.starts_with("Running beforeBuildCommand ") {
            "frontend"
        } else if line.starts_with("Finished ") && line.contains(" target(s) in ") {
            "rust"
        } else if line.starts_with("Built application at: ") {
            "app"
        } else if line.starts_with("Finished ")
            && (line.ends_with(" bundle at:") || line.ends_with(" bundles at:"))
        {
            "bundle"
        } else if line.starts_with("Error failed to build app:") {
            "rust-error"
        } else if line.starts_with("Error failed to bundle project:") {
            "bundle-error"
        } else {
            return None;
        };
        Some((stage, i))
    });
    let ("frontend", before) = stages.next()? else {
        return None;
    };
    let (_, out, _) = web::Report::Vite.apply(stdout, &err, 0)?;
    let out = out?;
    let end = match (
        exit,
        stages.next(),
        stages.next(),
        stages.next(),
        stages.next(),
    ) {
        (1, Some(("rust-error", _)), None, None, None) => return Some((out, None)),
        (1, Some(("rust", _)), Some(("app", _)), Some(("bundle-error", _)), None) => {
            return Some((out, None))
        }
        (0, Some(("rust", end)), Some(("app", _)), Some(("bundle", at)), None)
            if lines.get(at + 1)?.starts_with("        ") && !lines[at + 1].trim().is_empty() =>
        {
            end
        }
        _ => return None,
    };
    let start = before
        + 1
        + lines[before + 1..end]
            .iter()
            .position(|l| l.starts_with("   Compiling "))?;
    let compact = cargo::build(&lines[start..=end].join("\n"), 0).map(|build| {
        [
            lines[..start].join("\n"),
            build,
            lines[end + 1..].join("\n"),
        ]
        .join("\n")
    });
    Some((out, compact))
}

#[cfg(test)]
mod tests {
    use crate::domain::chat::command_filter::filter;
    const OUT: &str = include_str!("fixtures/tauri-vite.txt");
    const ERR: &str = include_str!("fixtures/tauri-build.txt");

    #[test]
    fn keeps_native_and_packaging_evidence_in_their_own_stream() {
        for cmd in ["bun run tauri build --debug", "cargo tauri build"] {
            let r = filter(cmd, OUT, ERR, 0).unwrap();
            assert!(r.stdout.contains("gzip kB"));
            assert!(r.stderr.len() < ERR.len());
            assert!(r
                .stderr
                .ends_with(ERR[ERR.find("    Finished").unwrap()..].trim_end()));
            let before = ERR.split("    Finished").next().unwrap();
            let bundle = ERR.split("    Finished 1 bundle").next().unwrap();
            for log in [
                format!("{before}Permission no-such:allow-missing not found\n       Error failed to build app: failed to build app"),
                format!("{before}error: linking with cc failed\n       Error failed to build app: failed to build app"),
                format!("{bundle}warning: signing failed\n       Error failed to bundle project: missing file"),
            ] {
                assert_eq!(filter(cmd,OUT,&log,1).unwrap().stderr,log);
            }
        }
    }

    #[test]
    fn unknown_or_incomplete_tauri_stages_fall_back() {
        for log in [
            ERR.repeat(2),
            ERR.replace("Built application", "Missing"),
            ERR.replace("Running beforeBuildCommand", "Other"),
            ERR.split("    Finished 1").next().unwrap().into(),
        ] {
            assert!(filter("cargo tauri build", OUT, &log, 0).is_none());
        }
        for cmd in [
            "cargo tauri build -v",
            "cargo tauri dev",
            "bun run tauri build 2>&1",
        ] {
            assert!(filter(cmd, OUT, ERR, 0).is_none());
        }
        assert!(filter("cargo tauri build", OUT, ERR, 1).is_none());
        assert!(filter(
            "cargo tauri build",
            "vite v8 building client...",
            "Error beforeBuildCommand failed",
            1
        )
        .is_none());
    }
}

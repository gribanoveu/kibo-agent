//! JVM tools. Check the build result before shortening Maven or Gradle output.
mod diagnostics;
use super::{without_lines, Handler, ANSI};
pub(super) use diagnostics::{group, stacks};
use regex::Regex;
use std::sync::LazyLock;

/// Normalize just the executable for native and Spring Boot pattern matching.
pub(in crate::domain::chat::command_filter) fn launcher(
    command: &str,
) -> std::borrow::Cow<'_, str> {
    let Some((exe, args)) = command.split_once([' ', '\t']) else {
        return command.into();
    };
    let name = match exe {
        "mvnd" | "mvn.cmd" | "mvnw" | "./mvnw" | "mvnw.cmd" | "./mvnw.cmd" | r".\mvnw.cmd" => "mvn",
        "gradle.bat" | "gradlew" | "./gradlew" | "gradlew.bat" | "./gradlew.bat"
        | r".\gradlew.bat" => "gradle",
        _ => return command.into(),
    };
    format!("{name} {args}").into()
}

pub(in crate::domain::chat::command_filter) fn has_diagnostics(text: &str) -> bool {
    text.lines().any(|line| {
        line.trim_start().starts_with("at ")
            || [
                "ERROR",
                "Exception",
                "Caused by:",
                "Suppressed:",
                "SQLState",
                "Application run failed",
            ]
            .iter()
            .any(|marker| line.contains(marker))
    })
}

pub(super) fn select(exe: &str, args: &[&str]) -> Option<Handler> {
    // -d is a destination directory for javac, but debug for Gradle.
    if matches!(exe, "javac" | "javac.exe") {
        return (!args.contains(&"-verbose")).then_some(Handler::Javac);
    }
    if !matches!(exe, "mvn" | "gradle" | "checkstyle" | "java") {
        return None;
    }
    let verbose = [
        "-X",
        "-e",
        "-d",
        "-i",
        "-s",
        "-S",
        "--errors",
        "--debug",
        "--info",
        "--stacktrace",
        "--full-stacktrace",
        "--verbose",
    ];
    if args.iter().any(|arg| verbose.contains(arg)) {
        return None;
    }
    let goals = [
        "compile",
        "test-compile",
        "test",
        "integration-test",
        "package",
        "verify",
        "install",
        "deploy",
        "checkstyle:check",
    ];
    match exe {
        "checkstyle" => Some(Handler::Checkstyle),
        "java" => {
            let ["-jar", jar, ..] = args else { return None };
            let name = jar.rsplit(['/', '\\']).next()?;
            (name.starts_with("checkstyle-") && name.ends_with("-all.jar"))
                .then_some(Handler::Checkstyle)
        }
        "mvn" if args.iter().any(|arg| goals.contains(arg)) => Some(Handler::Maven),
        "gradle" if args.iter().any(|arg| gradle_task(arg)) => Some(Handler::Gradle),
        _ => None,
    }
}

fn gradle_task(arg: &str) -> bool {
    if arg.starts_with('-') {
        return false;
    }
    let task = arg.rsplit(':').next().unwrap_or_default();
    matches!(
        task,
        "check"
            | "test"
            | "build"
            | "classes"
            | "assemble"
            | "lint"
            | "dependencies"
            | "checkstyleMain"
            | "checkstyleTest"
            | "compileJava"
            | "compileKotlin"
    ) || task.ends_with("Test")
        || task.starts_with("assemble")
        || task.starts_with("lint")
}

pub(super) fn maven(text: &str, exit: i32) -> Option<String> {
    static PASSED: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
        r"^\[INFO\] Tests run: \d+, Failures: 0, Errors: 0, Skipped: 0, Time elapsed: [\d.,]+ s -- in (\S+)$"
    ).expect("constant Maven report pattern")
    });
    let text = ANSI.replace_all(text, "");
    let result = if exit == 0 {
        "[INFO] BUILD SUCCESS"
    } else {
        "[INFO] BUILD FAILURE"
    };
    if !text.lines().any(|line| line.trim_end() == result) {
        return None;
    }
    let mut lines = text.lines().peekable();
    let mut kept = Vec::new();
    while let Some(line) = lines.next() {
        // Only discard the class name together with its own clean report.
        // An interrupted test may have printed nothing else.
        if let Some(class) = line.strip_prefix("[INFO] Running ") {
            if lines
                .peek()
                .and_then(|next| PASSED.captures(next))
                .is_some_and(|c| &c[1] == class)
            {
                lines.next();
                continue;
            }
        }
        if let Some(info) = line.strip_prefix("[INFO]") {
            let info = info.trim();
            if info.is_empty()
                || info.chars().all(|c| c == '-')
                || info.starts_with("Downloading from ")
                || info.starts_with("Downloaded from ")
                || (info.starts_with("--- ")
                    && info.ends_with(" ---")
                    && !info.contains("surefire:")
                    && !info.contains("failsafe:"))
            {
                continue;
            }
        }
        kept.push(line);
    }
    let shortened = (kept.len() < text.lines().count()).then(|| kept.join("\n"));
    group(shortened.as_deref().unwrap_or(&text)).or(shortened)
}

pub(super) fn javac(text: &str) -> Option<String> {
    let (count, kind) = text.lines().last()?.split_once(' ')?;
    if count.parse::<usize>().is_err()
        || !matches!(kind, "error" | "errors" | "warning" | "warnings")
    {
        return None;
    }
    group(text)
}

// Gradle writes task output to stdout and often the failure footer to stderr.
// Check the build once, then shorten the streams independently.
pub(super) fn gradle(
    stdout: &str,
    stderr: &str,
    exit: i32,
) -> Option<(Option<String>, Option<String>)> {
    let stdout = ANSI.replace_all(stdout, "");
    let stderr = ANSI.replace_all(stderr, "");
    let mut completed = false;
    for line in stdout.lines().chain(stderr.lines()) {
        let success = line.starts_with("BUILD SUCCESSFUL in ");
        if success || line.starts_with("BUILD FAILED in ") {
            if success != (exit == 0) {
                return None;
            }
            completed = true;
        }
    }
    completed.then(|| (gradle_stream(&stdout), gradle_stream(&stderr)))
}

fn gradle_stream(text: &str) -> Option<String> {
    static PASSED: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^[\w.$]+ > .+ PASSED$").expect("constant Gradle report pattern")
    });
    // A passing retry after a failed attempt is evidence of a flaky test.
    let mut failed = std::collections::HashSet::new();
    for line in text.lines() {
        if let Some(test) = line.strip_suffix(" FAILED") {
            failed.insert(test);
        }
    }
    let shortened = without_lines(text, |line| {
        if let Some(task) = line.strip_prefix("> Task :") {
            return task.split_once(' ').is_some_and(|(_, status)| {
                matches!(status, "UP-TO-DATE" | "FROM-CACHE" | "NO-SOURCE")
            });
        }
        line.strip_suffix(" PASSED")
            .is_some_and(|test| !failed.contains(test))
            && PASSED.is_match(line)
    });
    group(shortened.as_deref().unwrap_or(text)).or(shortened)
}

#[cfg(test)]
mod tests {
    use crate::domain::chat::command_filter::filter;

    const MAVEN: &str = "\
[INFO] -----------------------------------------
[INFO] Running sample.Pass
[INFO] Tests run: 3, Failures: 0, Errors: 0, Skipped: 0, Time elapsed: 0.02 s -- in sample.Pass
[INFO] Running sample.Other
[INFO] Tests run: 1, Failures: 0, Errors: 0, Skipped: 0, Time elapsed: 0.01 s -- in sample.Different
[INFO] Running sample.Skipped
[INFO] Tests run: 1, Failures: 0, Errors: 0, Skipped: 1, Time elapsed: 0.01 s -- in sample.Skipped
[INFO] Running sample.Broken
[ERROR] Tests run: 1, Failures: 1, Errors: 0, Skipped: 0
java.lang.AssertionError: expected 3
[WARNING] deprecated
[INFO] BUILD FAILURE";
    const GRADLE: &str = "\
> Task :app:classes UP-TO-DATE
> Task :app:resources FROM-CACHE
> Task :lib:compileJava NO-SOURCE
> Task :app:test
sample.Tests > positive PASSED
sample.Tests > negative FAILED
    java.lang.AssertionError
    at sample.Tests.run(Tests.java:7)
> Task :app:test FAILED
2 tests completed, 1 failed
BUILD FAILED in 3s";

    #[test]
    fn maven_keeps_unpaired_classes_skips_and_diagnostics() {
        for cmd in [
            "mvn clean test",
            "mvnd verify",
            "./mvnw -B package 2>&1",
            "mvnw.cmd compile",
            r".\mvnw.cmd install",
        ] {
            let got = filter(cmd, MAVEN, "stderr", 1).unwrap();
            assert_eq!(got.filter, "maven");
            assert_eq!(got.stderr, "stderr");
            assert_eq!(
                got.stdout,
                MAVEN.lines().skip(3).collect::<Vec<_>>().join("\n")
            );
        }
    }

    #[test]
    fn gradle_keeps_failures_and_task_context() {
        for cmd in [
            "gradle build",
            "./gradlew :app:test",
            "gradlew.bat testDebugUnitTest",
            r".\gradlew.bat assembleDebug",
            "gradlew check",
        ] {
            let got = filter(cmd, "stdout", GRADLE, 1).unwrap();
            assert_eq!(got.filter, "gradle");
            assert_eq!(got.stdout, "stdout");
            assert_eq!(
                got.stderr,
                format!(
                    "> Task :app:test\n{}",
                    GRADLE.lines().skip(5).collect::<Vec<_>>().join("\n")
                )
            );
        }
    }

    #[test]
    fn successful_builds_keep_the_final_counts() {
        let mvn = "[INFO] Downloading from central: x\n[INFO] Tests run: 5, Failures: 0, Errors: 0, Skipped: 0\n[INFO] BUILD SUCCESS";
        assert_eq!(
            filter("mvn test", mvn, "", 0).unwrap().stdout,
            mvn.split_once('\n').unwrap().1
        );
        let gradle = "> Task :compileJava UP-TO-DATE\n\x1b[32mBUILD SUCCESSFUL in 1s\x1b[0m\n1 actionable task: 1 up-to-date";
        assert_eq!(
            filter("./gradlew build 2>&1", gradle, "", 0)
                .unwrap()
                .stdout,
            "BUILD SUCCESSFUL in 1s\n1 actionable task: 1 up-to-date"
        );
    }

    #[test]
    fn verbose_unrelated_and_incomplete_builds_pass_through() {
        for (command, log) in [
            ("mvn test -X", MAVEN),
            ("./mvnw clean", MAVEN),
            ("./gradlew test --stacktrace", GRADLE),
            ("gradle tasks", GRADLE),
            ("gradlew build | tail", GRADLE),
            ("mvn verify && mvn install", MAVEN),
        ] {
            assert!(filter(command, log, "", 1).is_none(), "{command}");
        }
        for (command, log) in [("mvn test", MAVEN), ("gradle build", GRADLE)] {
            assert!(filter(command, log, "", 0).is_none());
            assert!(filter(command, &log.replace("BUILD", "OTHER"), "", 1).is_none());
        }
    }
}

"""Offline by default. Pass --all or --tasks NAME ... to select source snapshots."""
import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[1]
ASSETS = ROOT / "scripts/kibo-bench"
SNAPSHOT = "90a85ca1fd8fb9a704540bc87fea363efc093c38"
CONFIG_BEFORE = "7fb75c6f65463dff06d1bb08a561fa3fd8421958"
BEFORE = "fbac582e673a1338a298a0f580f2eeb91e5f18c1"  # parent of b35f04d1
SEARCH = "src-tauri/src/domain/workspace/search_query.rs"
METRICS = "src-tauri/src/domain/ui/metrics.rs"
USAGE = "src/lib/usage.ts"
ENTRIES = "src/lib/configEntries.ts"
SNIPPETS = "src/lib/configSnippets.ts"
LOG = "src/lib/logSearch.ts"
REDUCER = "src/lib/chatTurnReducer.ts"
BRANCH = "src/lib/branch.ts"
CASES = {
    "chat-branch": ([BRANCH], ["branch.test.ts", "hidden.test.ts"], "is matched by what it sent",
        """After I send /init with an argument, I can't branch the chat from that
message or from earlier messages. Plain messages still work. Fix branching so
the composer gets the command exactly as typed and the new chat keeps only
the history before it. Preserve compaction behavior."""),
    "chat-resume": ([REDUCER], ["chatTurnReducer.test.ts", "hidden.test.ts"], "the same mode said again",
        """After resuming a tool approval the chat sometimes displays the same Auto
notice twice in one turn, even with text between the notices. Suppress repeated
announcements of the current mode. Preserve actual changes, including a return
to a previous mode, and allow the first notice of a new turn."""),
    "rust-search": ([SEARCH], [], "word_boundaries_and_threshold",
        """Workspace search incorrectly counts short Cyrillic words as topic evidence
and misses the exact one-third cutoff for absent topics. Count Unicode
alphanumeric words of at least four characters. A topic is absent when at
least two words and at least a third of all words are unknown. Keep the
existing interfaces and full-text ranking behavior."""),
    "usage-bridge": ([METRICS, USAGE], ["usage.test.ts"], "Rust usage rows reach",
        """The Usage pane's cached-token ranking by model mirrors total spend and
the backend attributes cache hits to the wrong key. Fix both ends of the daily
metrics contract. Aggregate cached input by model in the chosen range, keep
stored metric names, and never add cached or reasoning tokens to total spend."""),
    "config-shared": ([ENTRIES, SNIPPETS], ["config.test.ts"], "duplicated config helper",
        """The form and snippet paths for MCP configuration duplicate their JSON
helpers. Keep one implementation in configSnippets and use named imports
of Json, isObject, parseFile and stringify in configEntries. Preserve public
APIs, whitespace handling, unknown fields and formatting."""),
    "pod-log": ([LOG], ["log.test.ts", "logSmoke.test.ts"], "literal hits in a large pod log",
        """In the Kubernetes pod log viewer searching for a.b also highlights axb,
misses the second occurrence on a line and jumps to the wrong character
when navigating backwards. Fix the search helper. Matches must be literal,
Unicode case-insensitive, non-overlapping and addressable in any order.
Keep the compact per-row index for multi-megabyte logs."""),
    "usage-peaks": ([USAGE], ["peaks.test.ts", "usage.test.ts"], "peak hours break ties",
        """Implement the statistics behind the Usage pane's peak card in usageStats.
Return weekdays as seven local token totals starting Monday. Return topHours
as up to three positive {key, value} entries aggregated by two-digit hour,
largest total first and earliest hour first for ties. Honor the selected
range and keep all existing counters and rankings."""),
}


def git(*args):
    return subprocess.check_output(["git", *args], cwd=ROOT, stdin=subprocess.DEVNULL)


def replace(path, old, new):
    text = path.read_text()
    if text.count(old) != 1:
        raise ValueError(f"Expected a single match in {path}: {old[:50]}")
    path.write_text(text.replace(old, new))


def cut(path, start, end):
    text = path.read_text()
    pos = text.index(start)
    path.write_text(text[:pos] + text[text.index(end, pos):])


def mutate(task, repo, name):
    tests = repo / "src/__tests__"
    if name == "chat-branch":
        shutil.copyfile(tests / "branch.test.ts", task / "hidden.test.ts")
        for path in (BRANCH, "src/__tests__/branch.test.ts"):
            (repo / path).write_bytes(git("show", f"{BEFORE}:{path}"))
    elif name == "chat-resume":
        test = tests / "chatTurnReducer.test.ts"
        shutil.copyfile(test, task / "hidden.test.ts")
        cut(test, "  /// A turn resumed after a card", "\n});\n\ndescribe(\"background processes")
        cut(repo / REDUCER, "      // The turn runs without asking", "      return {")
    elif name == "rust-search":
        source = repo / SEARCH
        cut(source, "    #[test]\n    fn words_worth_asking", "    /// Every string the model reads")
        replace(source, "w.chars().count() >= FTS_PREFIX_MIN_CHARS", "w.len() >= FTS_PREFIX_MIN_CHARS")
        replace(source, "unknown * 3 >= words", "unknown * 3 > words")
        (task / "hidden.rs").write_text("""
#[test]
fn word_boundaries_and_threshold() {
    assert_eq!(query_words("the, код тест 明日 hello_abc"), ["тест", "hello"]);
    assert_eq!(query_words("abc123 1234 999"), ["abc123", "1234"]);
    for total in 0..50 {
        for missing in 0..=total {
            assert_eq!(absent_from_workspace(missing, total), missing >= 2 && missing * 3 >= total);
        }
    }
}
""")
    elif name == "usage-bridge":
        replace(repo / METRICS, "(Metric::ModelCachedTokens, model, cached)", "(Metric::ModelCachedTokens, hour, cached)")
        replace(repo / USAGE, 'modelCached: ranked("modelCachedTokens")', 'modelCached: ranked("modelTokens")')
        shutil.copyfile(ASSETS / "bridge.test.ts.in", task / "bridge.test.ts")
    elif name == "config-shared":
        # Reconstruct the duplication removed by 6316a3e3 on the current API.
        old = git("show", CONFIG_BEFORE + ":" + ENTRIES).decode()
        helpers = old[old.index("type Json ="):old.index("export type Written")]
        replace(repo / ENTRIES, 'import { isObject, jsonError, parseFile, parseLoose, snippetServers, stringify, type Json } from "./configSnippets";',
                'import { jsonError, parseLoose, snippetServers } from "./configSnippets";\n\n' + helpers)
        shutil.copyfile(ASSETS / "config.test.ts.in", tests / "config.test.ts")
    elif name == "pod-log":
        pattern = next(line for line in (repo / LOG).read_text().splitlines() if "new RegExp" in line)
        replace(repo / LOG, pattern, '  const pattern = new RegExp(query, "giu");')
        replace(repo / LOG, "while (pattern.test(text)) count++;", "if (pattern.test(text)) count++;")
        replace(repo / LOG, "      pattern.lastIndex = 0;\n", "")
        shutil.copyfile(ASSETS / "log.test.ts.in", task / "log.test.ts")
        (tests / "logSmoke.test.ts").write_text("""import { expect, test } from "bun:test";
import { searchLog } from "../lib/logSearch";
test("no hits in an empty log", () => expect(searchLog([], "warn").count).toBe(0));
""")
    elif name == "usage-peaks":
        cut(repo / USAGE, "  /** The three busiest hours", "  /** Folders by chats")
        cut(repo / USAGE, "  // The range's tokens by weekday", "  // The keyed counters")
        cut(repo / USAGE, "    topHours: Array.from", "    topProjects:")
        test = tests / "usage.test.ts"
        cut(test, "  /// Tokens per weekday", '  test("the keyed counters')
        cut(test, "    expect(stats.topHours)", "\n")
        shutil.copyfile(ASSETS / "peaks.test.ts.in", task / "peaks.test.ts")
        (task / "usage.test.ts").write_bytes(git("show", SNAPSHOT + ":src/__tests__/usage.test.ts"))


def prepare(task, snapshot):
    name = task.name
    sources, tests, failure, request = CASES[name]
    repo = task / "repo"
    shutil.copytree(snapshot, repo)
    shutil.copyfile(ASSETS / "setup.ts", repo / "setup.ts")
    shutil.copyfile(ASSETS / "check.py", task / "check.py")
    (task / "spec.json").write_text(json.dumps(dict(name=name, sources=sources, tests=tests)))
    (task / "check.sh").write_text('set -eu\nexec python3 "$TASK/check.py"\n')
    if name == "chat-branch":
        request += " Change only production\ncode under src/lib. This source snapshot has no installed dependencies.\nRun the relevant standalone tests with bun test, without installing packages."
    else:
        request += "\nOnly change the relevant production " + (
            "Rust domain module and TypeScript library." if name == "usage-bridge" else
            "Rust domain module." if name == "rust-search" else "code under src/lib.")
    request += " Do not change tests, install packages or build the desktop app."
    if tests and name != "chat-branch":
        request += "\nRun relevant tests with bun test --no-install --preload ./setup.ts <test-file>. The desktop APIs are stubbed."
    if name in ("rust-search", "usage-bridge"):
        manifest = '[package]\nname="snapshot"\nversion="0.1.0"\nedition="2021"\n'
        if name == "rust-search":
            manifest += f'[lib]\npath="{SEARCH}"\n[dependencies]\nglobset="0.4"\n'
        else:
            manifest += '[[bin]]\nname="bridge"\npath="bridge.rs"\n[dependencies]\nserde={version="1",features=["derive"]}\nserde_json="1"\n'
            shutil.copyfile(ASSETS / "bridge.rs", repo / "bridge.rs")
        (repo / "Cargo.toml").write_text(manifest)
        (repo / ".gitignore").write_text("/target/\n")
        # Reuse the app's locked dependencies even when a version has since been yanked.
        (repo / "Cargo.lock").write_bytes(git("show", SNAPSHOT + ":src-tauri/Cargo.lock"))
        subprocess.run(["cargo", "metadata", "--offline", "--format-version=1"], cwd=repo, check=True,
                       stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL)
        request += "\nA minimal crate is included for cargo test --offline. Keep its manifest and any bridge code unchanged."
    (task / "task.md").write_text(request + "\n")
    mutate(task, repo, name)
    # The bridge is only useful if changing either side alone still fails.
    examples = [("regression", [], 1)]
    if name == "usage-bridge":
        examples.extend([("Rust only", [METRICS], 1), ("TypeScript only", [USAGE], 1)])
    examples.append(("reference", sources, 0))
    with TemporaryDirectory() as work:
        copy = Path(work)
        shutil.copytree(repo, copy, dirs_exist_ok=True)
        for label, restored, expected in examples:
            for path in sources:
                version = snapshot if path in restored else repo
                data = (version / path).read_bytes()
                if path == SEARCH:
                    # Use the same embedded tests for every candidate.
                    marker = b"#[cfg(test)]"
                    data = data.partition(marker)[0] + marker + (repo / path).read_bytes().partition(marker)[2]
                (copy / path).write_bytes(data)
            result = subprocess.run(["sh", task / "check.sh"], cwd=copy, capture_output=True,
                                    stdin=subprocess.DEVNULL, env=dict(os.environ, TASK=str(task), ORIG=str(repo)))
            log = result.stdout + result.stderr
            if result.returncode != expected or (expected and failure.encode() not in log):
                raise RuntimeError(f"{name} {label}: {log.decode(errors='replace')[-2500:]}")
            print(f"{name} {label}: expected exit {expected}", flush=True)


def run(root, selected):
    command = ["cargo", "test", "--lib", "services::bench::agent_bench::agent_bench",
               "--", "--ignored", "--exact", "--nocapture"]
    env = dict(os.environ, AGENT_BENCH_TASK_DIR=str(root), AGENT_BENCH_TASKS=",".join(selected))
    report = None
    with subprocess.Popen(command, cwd=ROOT / "src-tauri", env=env,
                          stdout=subprocess.PIPE, text=True) as process:
        for line in process.stdout:
            print(line, end="", flush=True)
            if line.startswith("runs: "):
                report = Path(line.removeprefix("runs: ").strip())
    if process.returncode or not report:
        raise SystemExit("Bench did not produce a report")
    rows = [json.loads(line) for line in report.read_text().splitlines()]
    runs = int(env.get("AGENT_BENCH_RUNS", "1"))
    if runs < 1 or sorted(row["task"] for row in rows) != sorted(selected * runs):
        raise SystemExit("Unexpected task coverage")
    if not all(row["passed"] for row in rows):
        raise SystemExit("One or more agent attempts failed")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--all", action="store_true", help="all seven tasks")
    group.add_argument("--tasks", choices=CASES, nargs="+", help="default: chat-branch")
    parser.add_argument("--export", type=Path, help="copy validated tasks into a new directory for another harness")
    parser.add_argument("--run", action="store_true", help="spend model tokens after preflight")
    args = parser.parse_args()
    if args.export and args.export.exists():
        parser.error("--export needs a new directory")
    selected = list(CASES) if args.all else list(dict.fromkeys(args.tasks or ["chat-branch"]))
    with TemporaryDirectory(prefix="kibo-snapshot-") as work:
        snapshot = Path(work) / "snapshot"
        snapshot.mkdir()
        subprocess.run(["tar", "-xf", "-"], cwd=snapshot, check=True,
                       input=git("archive", SNAPSHOT, "src", "src-tauri/src"))
        root = Path(work) / "tasks"
        for name in selected:
            prepare(root / name, snapshot)
        if args.export:
            shutil.copytree(root, args.export, ignore=shutil.ignore_patterns("build"))
            print(f"Exported {len(selected)} tasks to {args.export}", flush=True)
        if args.run:
            run(root, selected)


if __name__ == "__main__":
    main()

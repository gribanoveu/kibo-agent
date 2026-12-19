"""Recreate a slash-command branching regression on a pinned Kibo source tree.

python3 scripts/bench-kibo-branch.py          # verify the fixture offline
python3 scripts/bench-kibo-branch.py --run    # also run the configured agent bench
"""

import argparse
import json
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[1]
SNAPSHOT = "90a85ca1fd8fb9a704540bc87fea363efc093c38"
BEFORE = "fbac582e673a1338a298a0f580f2eeb91e5f18c1"  # parent of b35f04d1
SOURCE = "src/lib/branch.ts"
TEST = "src/__tests__/branch.test.ts"
TASK = "chat-branch"
REQUEST = """After I send /init with an argument, I can't branch the chat from that
message or from earlier messages. Plain messages still work. Fix branching so
the composer gets the command exactly as typed and the new chat keeps only
the history before it. Preserve compaction behavior. Change only production
code under src/lib. This source snapshot has no installed dependencies.
Run the relevant standalone tests with bun test, without installing packages.
"""
CHECK = """#!/bin/sh
set -eu
diff -qr "$ORIG/src/__tests__" src/__tests__
test -z "$(git status --porcelain --untracked-files=all -- . ':(exclude)src/lib')"
bun test src/__tests__/branch.test.ts
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
mkdir -p "$scratch/src/__tests__"
cp -R src/lib "$scratch/src/"
cp "$TASK/hidden.test.ts" "$scratch/src/__tests__/"
cd "$scratch"
bun test src/__tests__/hidden.test.ts
"""


def git(*args):
    return subprocess.check_output(["git", *args], cwd=ROOT)


def prepare(task):
    repo = task / "repo"
    repo.mkdir(parents=True)
    subprocess.run(["tar", "-xf", "-"], cwd=repo, check=True,
                   input=git("archive", SNAPSHOT, "src", "src-tauri/src"))
    (task / "task.md").write_text(REQUEST)
    (task / "check.sh").write_text(CHECK)
    (task / "hidden.test.ts").write_bytes((repo / TEST).read_bytes())
    # Keep the new chat model, but restore the old matching rule and visible tests.
    (repo / TEST).write_bytes(git("show", f"{BEFORE}:{TEST}"))
    fixed = (repo / SOURCE).read_bytes()
    (repo / SOURCE).write_bytes(git("show", f"{BEFORE}:{SOURCE}"))
    broken = (repo / SOURCE).read_bytes()
    with TemporaryDirectory() as work:
        copy = Path(work)
        subprocess.run(["cp", "-R", str(repo) + "/.", work], check=True)
        for args in [["init", "-q"], ["add", "-A"]]:
            subprocess.run(["git", *args], cwd=copy, check=True)
        # Give the scope check the same clean Git baseline as the bench.
        subprocess.run(["git", "-c", "user.name=bench", "-c", "user.email=bench@localhost",
                        "-c", "commit.gpgsign=false", "commit", "-qm", "fixture"], cwd=copy, check=True)
        for label, source, expected in [("regression", broken, 1), ("reference", fixed, 0)]:
            (copy / SOURCE).write_bytes(source)
            result = subprocess.run(["sh", task / "check.sh"], cwd=copy, capture_output=True,
                                    env=dict(os.environ, TASK=str(task), ORIG=str(repo)))
            log = result.stdout + result.stderr
            if result.returncode != expected or (expected and b"is matched by what it sent" not in log):
                raise RuntimeError(log.decode(errors="replace"))
            print(f"{label}: expected exit {expected}", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run", action="store_true", help="spend model tokens after preflight")
    args = parser.parse_args()
    with TemporaryDirectory(prefix="kibo-snapshot-") as root:
        prepare(Path(root) / TASK)
        if args.run:
            command = ["cargo", "test", "--lib", "services::agent_bench::agent_bench",
                       "--", "--ignored", "--exact", "--nocapture"]
            env = dict(os.environ, AGENT_BENCH_TASK_DIR=root, AGENT_BENCH_TASKS=TASK)
            report = None
            with subprocess.Popen(command, cwd=ROOT / "src-tauri", env=env,
                                  stdout=subprocess.PIPE, text=True) as process:
                for line in process.stdout:
                    print(line, end="", flush=True)
                    if line.startswith("runs: "):
                        report = Path(line.removeprefix("runs: ").strip())
            # The Rust test itself succeeds even when the agent fails.
            if process.returncode or not report:
                raise SystemExit("Bench did not produce a report")
            rows = [json.loads(line) for line in report.read_text().splitlines()]
            if not rows or not all(row["task"] == TASK and row["passed"] for row in rows):
                raise SystemExit("Agent failed the branching benchmark")


if __name__ == "__main__":
    main()

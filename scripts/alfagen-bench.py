#!/usr/bin/env python3
"""Bench for the AlfaGen Harness on the same tasks as the app's agent bench.

Runs the `dsh` CLI bundled in the installed AlfaGen Harness app (`@deepseek-ai/dsh`,
the upstream the app wraps) over `src-tauri/bench/agent-tasks/`: one fresh copy of
the task's `repo/` per run, `task.md` as the message, `check.sh` as the judge — the
same fixture `services/agent_bench.rs` builds, so a run can be set beside its line:

    AGENT_BENCH_RUNS=3 python3 scripts/alfagen-bench.py

The knobs are the agent bench's (`AGENT_BENCH_TASKS`, `AGENT_BENCH_RUNS`,
`AGENT_BENCH_TIMEOUT_SECS`), so both sides are driven from the same command line;
`ALFAGEN_TASKS_DIR` points at another task root (e.g. the seven snapshot tasks
`scripts/bench-kibo-branch.py --export` writes).
The model and endpoint are the headless profile's, not this script's:
`deepseek-official / deepseek-flash` unless `$DSH_HOME/profiles/headless/cordis.patch.yml`
says otherwise. Credentials come from the launch environment (`DEEPSEEK_API_KEY`, or
the provider's own variable) — headless ignores keys saved in the GUI, and its
`<cwd>/.env` fallback is not used here because the cwd is the copy the agent sees.

Two tasks are left out: their check reads something only the app's own loop produces —
`plan-on-request` (`$PLAN`, from `writePlan`) and `mcp-tracker` (`$MCP_CALLS`, from the
in-process stub server). The other 14 are files and an answer, and run as they are.

Each run is one line of `src-tauri/target/agent-bench/alfagen-<unix>.jsonl`, with the
fields the app's bench writes (check, answer, workspace, tokens, seconds; the trace's
arguments cut at 1000 characters), and `--json`'s own `usage` gives in / cached / out.
The permission preset is `danger-full-access`: the only headless preset with
`approval: never`, and the bench allows everything on the app's side too.
A failed run's copy is kept in the temp dir and its path printed.

`--self-check` runs the runner against a fake dsh in a temp dir — no model, no tokens.
"""

import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TASKS = ROOT / "src-tauri" / "bench" / "agent-tasks"
OUT = ROOT / "src-tauri" / "target" / "agent-bench"
NOT_PORTABLE = {"plan-on-request", "mcp-tracker"}
PERMISSION = "danger-full-access"


def var(name):
    return os.environ.get(name) or None


def dsh_cmd(session_id=None):
    app = var("ALFAGEN_APP") or "/Applications/AlfaGen Harness.app"
    node = var("ALFAGEN_DSH_NODE") or f"{app}/Contents/Resources/node/bin/node"
    bin_ = var("ALFAGEN_DSH_BIN") or f"{app}/Contents/Resources/runtime/lib/bin.js"
    cmd = [node, bin_, "--profile", "headless", "--permission-mode", PERMISSION, "--json"]
    if session_id:
        cmd += ["--session-id", session_id]
    return cmd + ["-"]


def dialogue(task):
    """`task.md`, then the later user messages a task's `followups.json` holds."""
    path = task / "followups.json"
    later = json.loads(path.read_text()) if path.is_file() else []
    return [(task / "task.md").read_text().strip(), *[prompt.strip() for prompt in later]]


def tasks(tasks_root):
    keep = [f for f in (var("AGENT_BENCH_TASKS") or "").split(",") if f]
    skip = NOT_PORTABLE if Path(tasks_root).resolve() == TASKS else set()
    found = sorted(
        d for d in Path(tasks_root).iterdir()
        if (d / "task.md").is_file() and d.name not in skip and (not keep or any(f in d.name for f in keep))
    )
    assert found, "no task matches AGENT_BENCH_TASKS"
    return found


def git(work, *args):
    done = subprocess.run(["git", *args], cwd=work, capture_output=True, text=True)
    assert done.returncode == 0, f"git {args} failed in {work}: {done.stderr}"


def workspace(task, run):
    """The task's repo as the user's folder would be: one commit, endings as stored."""
    work = Path(tempfile.mkdtemp(prefix=f"alfagen-bench-{run}-")).resolve()
    shutil.copytree(task / "repo", work, dirs_exist_ok=True)
    git(work, "init", "-q")
    git(work, "config", "core.autocrlf", "false")
    git(work, "add", "-A")
    git(work, "-c", "user.name=bench", "-c", "user.email=bench@localhost", "-c", "commit.gpgsign=false",
        "commit", "-qm", "fixture")
    return work


def decode(value):
    return value.decode(errors="replace") if isinstance(value, bytes) else (value or "")


def events(stdout):
    """The `--json` stream, read for what the bench compares: steps, calls, usage, ending."""
    out = {"steps": 0, "tokens_in": 0, "tokens_cached": 0, "tokens_out": 0, "usage_complete": True,
           "trace": [], "errors": [], "answer": "", "ended": "error", "round": 0, "session": None}
    by_id = {}
    for line in stdout.splitlines():
        try:
            event = json.loads(line)
        except json.JSONDecodeError:
            continue
        kind = event.get("type")
        if kind == "session":
            out["session"] = event.get("sessionId")
        elif kind == "status" and event.get("phase") == "step_start":
            out["round"] = event.get("step", out["round"])
        elif kind == "status" and event.get("phase") == "step_end":
            out["steps"] += 1
            usage = event.get("usage")
            if usage is None:
                out["usage_complete"] = False
            else:
                out["tokens_in"] += usage.get("inputTokens", 0)
                out["tokens_cached"] += usage.get("cacheReadTokens", 0)
                out["tokens_out"] += usage.get("outputTokens", 0)
        elif kind == "tool_call":
            entry = {"round": out["round"], "tool": event.get("tool"),
                     "args": json.dumps(event.get("input"), ensure_ascii=False, sort_keys=True)[:1000],
                     "status": "unanswered"}
            by_id[event.get("callId")] = entry
            out["trace"].append(entry)
        elif kind == "tool_result":
            entry = by_id.get(event.get("callId"))
            if entry is not None:
                entry["status"] = event.get("status", "completed")
            if event.get("status") == "error":
                out["errors"].append({"tool": entry["tool"] if entry else None,
                                      "args": entry["args"] if entry else None,
                                      "error": str(event.get("error") or event.get("result", ""))[:1000]})
        elif kind == "final":
            reason = event.get("reason") or {}
            out["ended"] = reason.get("kind") or "done"
            out["answer"] = event.get("text") or ""
    return out


def run_task(task, run, limit, dsh_home):
    work = workspace(task, run)
    messages = dialogue(task)
    started = time.time()
    timed_out = False
    seen = events("")
    session, code, stderr = None, 0, ""
    for prompt in messages:
        remaining = limit - (time.time() - started)
        if remaining <= 0:
            timed_out = True
            break
        try:
            proc = subprocess.run(dsh_cmd(session), cwd=work, input=prompt, capture_output=True, text=True,
                                  timeout=remaining, env={**os.environ, "DSH_HOME": str(dsh_home)})
            stdout, stderr, code = proc.stdout, proc.stderr, proc.returncode
        except subprocess.TimeoutExpired as expired:
            # ponytail: kills dsh itself; a command it spawned may outlive it.
            timed_out = True
            stdout, stderr, code = decode(expired.stdout), decode(expired.stderr), None
        part = events(stdout)
        session = session or part["session"]
        # One timeline across turns, as the app's bench numbers them.
        offset = seen["steps"]
        seen["steps"] += part["steps"]
        seen["tokens_in"] += part["tokens_in"]
        seen["tokens_cached"] += part["tokens_cached"]
        seen["tokens_out"] += part["tokens_out"]
        seen["usage_complete"] = seen["usage_complete"] and part["usage_complete"]
        seen["trace"] += [dict(entry, round=entry["round"] + offset) for entry in part["trace"]]
        seen["errors"] += part["errors"]
        seen["answer"], seen["ended"] = part["answer"], part["ended"]
        if timed_out or code != 0:
            break
    seconds = time.time() - started

    if timed_out:
        seen["ended"] = "cancelled"
    elif code != 0 and seen["ended"] == "done":
        seen["ended"] = "error"

    plan_file = Path(f"{work}.plan.md")
    plan_file.write_text("")
    mcp_calls_file = Path(f"{work}.mcp-calls.json")
    mcp_calls_file.write_text("[]")
    check = subprocess.run(
        ["sh", str(task / "check.sh")],
        cwd=work, capture_output=True, text=True,
        env={**os.environ, "WORKSPACE": str(work), "ORIG": str(task / "repo"), "TASK": str(task),
             "PLAN": str(plan_file), "MCP_CALLS": str(mcp_calls_file)},
    )
    check_output = check.stdout + check.stderr
    passed = check.returncode == 0 and code == 0 and not timed_out

    return {
        "harness": "alfagen",
        "task": task.name,
        "passed": passed,
        "ended": seen["ended"],
        "rounds": seen["steps"],
        "calls": len(seen["trace"]),
        "toolErrors": seen["errors"],
        "trace": seen["trace"],
        "tokensIn": seen["tokens_in"],
        "tokensCached": seen["tokens_cached"],
        "tokensOut": seen["tokens_out"],
        "usageComplete": seen["usage_complete"],
        "turns": len(messages),
        "seconds": seconds,
        "check": check_output,
        "answer": seen["answer"],
        "stderr": stderr[-4000:],
        "workspace": str(work),
    }


def bench(tasks_root, out_dir, dsh_home):
    runs = int(var("AGENT_BENCH_RUNS") or 1)
    limit = int(var("AGENT_BENCH_TIMEOUT_SECS") or 600)
    found = tasks(tasks_root)
    out_dir = Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    dsh_home = Path(dsh_home)
    dsh_home.mkdir(parents=True, exist_ok=True)
    path = out_dir / f"alfagen-{int(time.time())}.jsonl"
    print(f"\n=== alfagen · {len(found)} task(s) × {runs}")
    results = []
    for task in found:
        for n in range(runs):
            result = run_task(task, n, limit, dsh_home)
            cached = (result["tokensCached"] * 100) // result["tokensIn"] if result["tokensIn"] else 0
            print(f"{result['task']:<22} #{n} {'PASS' if result['passed'] else 'FAIL':<4} {result['ended']:<9} "
                  f"steps {result['rounds']:>2}  calls {result['calls']:>2}  errors {len(result['toolErrors']):>2}  "
                  f"tokens {result['tokensIn']:>7} ({cached:>3}% cached)/{result['tokensOut']:<6} {result['seconds']:>5.0f}s")
            if result["passed"]:
                shutil.rmtree(result["workspace"], ignore_errors=True)
            else:
                print(f"    kept: {result['workspace']}")
                for line in result["check"].splitlines()[-6:]:
                    print(f"    | {line}")
                for line in result["stderr"].splitlines()[-3:]:
                    print(f"    > {line}")
            with path.open("a") as out:
                out.write(json.dumps(result, ensure_ascii=False) + "\n")
            results.append(result)

    mean = lambda f: sum(f(r) for r in results) / len(results)  # noqa: E731
    passed = sum(1 for r in results if r["passed"])
    tokens_in = sum(r["tokensIn"] for r in results)
    tokens_cached = sum(r["tokensCached"] for r in results)
    print(f"\nPASS {passed}/{len(results)}  ·  mean steps {mean(lambda r: r['rounds']):.1f}, "
          f"calls {mean(lambda r: r['calls']):.1f}, tool errors {mean(lambda r: len(r['toolErrors'])):.1f}, "
          f"tokens in {mean(lambda r: r['tokensIn']):.0f} "
          f"({tokens_cached * 100 // tokens_in if tokens_in else 0}% cached), "
          f"{mean(lambda r: r['seconds']):.0f}s")
    by_tool = {}
    for call in (c for r in results for c in r["trace"]):
        count, errors = by_tool.get(call["tool"], (0, 0))
        by_tool[call["tool"]] = (count + 1, errors + (call["status"] == "error"))
    print("calls by tool (errors):")
    for tool, (count, errors) in sorted(by_tool.items()):
        print(f"  {str(tool):<18} {count:>4} ({errors})")
    print(f"runs: {path}")
    return results


def self_check():
    """A fake dsh in a temp dir: the runner's own plumbing, no model."""
    tmp = Path(tempfile.mkdtemp(prefix="alfagen-bench-check-"))
    fake_node = tmp / "node"
    fake_node.write_text(
        "#!/bin/sh\n"
        "cat >/dev/null\n"
        "printf '%s\\n' '{\"type\":\"session\",\"sessionId\":\"s\",\"cwd\":\".\"}' \\\n"
        "  '{\"type\":\"status\",\"phase\":\"step_start\",\"turn\":1,\"step\":1}' \\\n"
        "  '{\"type\":\"tool_call\",\"callId\":\"c1\",\"tool\":\"edit\",\"input\":{\"path\":\"fixed.txt\"}}' \\\n"
        "  '{\"type\":\"tool_result\",\"callId\":\"c1\",\"status\":\"completed\",\"result\":\"ok\"}' \\\n"
        "  '{\"type\":\"status\",\"phase\":\"step_end\",\"turn\":1,\"step\":1,\"usage\":{\"inputTokens\":100,\"outputTokens\":20,\"cacheReadTokens\":40}}' \\\n"
        "  '{\"type\":\"text\",\"text\":\"done\"}' \\\n"
        "  '{\"type\":\"final\",\"sessionId\":\"s\",\"reason\":{\"kind\":\"completed\"},\"text\":\"done\"}'\n"
        "echo fixed > fixed.txt\n"
    )
    fake_node.chmod(0o755)
    (tmp / "bin.js").write_text("")
    for name, check in [("good", "test -f fixed.txt && grep -q fixed fixed.txt"), ("bad", "exit 1")]:
        repo = tmp / "tasks" / name / "repo"
        repo.mkdir(parents=True)
        (repo / "note.txt").write_text("x\n")
        (tmp / "tasks" / name / "task.md").write_text("fix it\n")
        (tmp / "tasks" / name / "check.sh").write_text(check + "\n")
    (tmp / "tasks" / "good" / "followups.json").write_text('["again"]')
    os.environ.update({"ALFAGEN_DSH_NODE": str(fake_node), "ALFAGEN_DSH_BIN": str(tmp / "bin.js"),
                       "AGENT_BENCH_TASKS": "", "AGENT_BENCH_RUNS": "1", "AGENT_BENCH_TIMEOUT_SECS": "30"})
    results = {r["task"]: r for r in bench(tmp / "tasks", tmp / "out", tmp / "home")}
    good, bad = results["good"], results["bad"]
    assert good["passed"] and good["turns"] == 2 and good["rounds"] == 2 and good["calls"] == 2, good
    assert good["trace"][0]["round"] == 1 and good["trace"][1]["round"] == 2, good
    assert (good["tokensIn"], good["tokensCached"], good["tokensOut"]) == (200, 80, 40), good
    assert good["ended"] == "completed" and good["answer"] == "done", good
    assert not bad["passed"] and bad["ended"] == "completed" and bad["turns"] == 1, bad
    shutil.rmtree(tmp, ignore_errors=True)
    print("self-check ok")


if __name__ == "__main__":
    if "--self-check" in sys.argv[1:]:
        self_check()
    else:
        out = OUT
        dsh_home = var("DSH_HOME") or out / "dsh-home"
        bench(Path(var("ALFAGEN_TASKS_DIR") or TASKS), out, dsh_home)

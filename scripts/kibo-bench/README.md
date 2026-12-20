# Large Kibo benchmark

Each task starts from the 952 tracked files under `src/` and `src-tauri/src/`
at `90a85ca1`. The generator changes a temporary copy. It requires local Git
history, Python 3.9+, tar, Bun, and for Rust tasks a Cargo cache populated
by building Kibo. The Rust fixtures reuse versions in the snapshot's lockfile.
Tests use a small offline crate and stubs for desktop APIs. The bridge checks
the serialized data contract without launching a Tauri window.

| Task | Change in the snapshot | What the check exercises |
|---|---|---|
| `chat-branch` | Restore branch matching and tests from before `b35f04d1` | Match the expanded prompt, return the command as typed, retain earlier history |
| `chat-resume` | Remove the repeated-mode guard introduced in `d353f52d` | Transcript notices across a resumed turn |
| `config-shared` | Reintroduce helpers duplicated before `6316a3e3` | Named imports, one implementation, consistent JSON and unknown fields |
| `pod-log` | Change literal matching and cursor handling | 45,000 lines, Unicode, punctuation, multiple hits and out-of-order navigation |
| `rust-search` | Count bytes and use a strict cutoff | Character counts, missing-word boundaries and existing search behavior |
| `usage-bridge` | Mis-key the Rust counter and rank the wrong metric in TypeScript | Serialized Rust rows consumed by the real usage aggregation across two models |
| `usage-peaks` | Remove weekday totals and busiest hours | Local week boundaries, range filtering, ties and empty hours |

## Run from the repository root

```sh
python3 scripts/bench-kibo-branch.py --all
python3 scripts/bench-kibo-branch.py --tasks rust-search usage-bridge
python3 scripts/bench-kibo-branch.py --all --export /tmp/kibo-tasks
```

Without a selection the script runs only `chat-branch`. Before using the model
it requires the broken copy to fail the expected check and the reference to
pass. For the bridge, each one-sided fix must also fail.

Only `--run` spends tokens. Configure the [agent bench](../../src-tauri/bench/agent-tasks/README.md)
and pass the provider key in a file containing a single raw key. In an
isolated environment, for example,

```sh
export AGENT_BENCH_KIND=openai AGENT_BENCH_BASE_URL=https://api.deepseek.com
export AGENT_BENCH_MODEL=deepseek-flash AGENT_BENCH_APPROVAL=full
export AGENT_BENCH_RUNS=1 AGENT_BENCH_TIMEOUT_SECS=300
export AGENT_BENCH_API_KEY_FILE=/dev/stdin
cat "$HOME/.ssh/llm_key.txt" | python3 scripts/bench-kibo-branch.py --all --run
```

Full access allows irreversible local commands. The repository copy alone
does not isolate the shell. Keep the report in `src-tauri/target/agent-bench/`
private as it may contain commands and model responses. The wrapper checks
coverage and returns a nonzero status on any failed attempt.

## Compare runners

Export into a new directory. For each attempt, copy only the task's `repo/`
into a fresh Git workspace, commit the fixture and give the model `task.md`.
Keep the checks outside that workspace. After the run, from the workspace
root, with `task` set to the absolute exported task directory, run

```sh
TASK="$task" ORIG="$task/repo" sh "$task/check.sh"
```

The check compares the tree to the original, ignoring root Git metadata and
Cargo build output. It applies only the permitted production files listed in
`spec.json` to a clean copy. Embedded Rust tests must stay unchanged.
A pass requires exit zero and a completed agent turn. Report pauses and
transport errors separately. Compare the same snapshot, task selection,
permissions, timeout and repeat count. Use multiple repeats before drawing
conclusions about speed or token consumption.

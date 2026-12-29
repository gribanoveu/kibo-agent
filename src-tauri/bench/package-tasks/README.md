# Workspace package benchmark

The [agent bench](../agent-tasks/README.md) asks for the name and workspace
path of the only package with a legacy scope among 100 local packages.
The check rejects changes to tracked files. Generating the task needs seq
and Bun (tested with 1.4.5). All workspaces are local.

From `src-tauri`, set the provider, model and key file as in the agent bench.
The fixed task needs Bun on PATH. The free task lets the model
choose the command. These runs consume tokens and automatically approve
commands. Use an isolated environment with a trusted model.

```sh
root=$(mktemp -d)
mkdir "$root/work"
export TMPDIR="$root/work"
export AGENT_BENCH_TASKS=package-check AGENT_BENCH_TOOLS=integrated
export AGENT_BENCH_APPROVAL=auto AGENT_BENCH_RUNS=1
for prompt in fixed free; do
  sh bench/package-tasks/prepare.sh "$root/$prompt" "$prompt"
  export AGENT_BENCH_TASK_DIR="$root/$prompt"
  for mode in preview compressed; do
    AGENT_BENCH_OUTPUT="$mode" cargo test --lib services::bench::agent_bench::agent_bench -- --exact --ignored --nocapture
  done
done
```

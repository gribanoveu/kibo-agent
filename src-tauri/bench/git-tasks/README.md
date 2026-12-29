# Git tree benchmark

The [agent bench](../agent-tasks/README.md) asks for the only legacy
configuration file among 120 tracked billing rules. Its path falls outside
the default preview. The check verifies the full path and rejects changes
to tracked files. Generating the task requires seq.

From `src-tauri`, set the provider, model and key file as in the agent bench.
The fixed task needs git on PATH. The free task lets the model
choose the command. These runs consume tokens and automatically approve
commands. Use an isolated environment with a trusted model.

```sh
root=$(mktemp -d)
mkdir "$root/work"
export TMPDIR="$root/work"
export AGENT_BENCH_TASKS=git-check AGENT_BENCH_TOOLS=integrated
export AGENT_BENCH_APPROVAL=auto AGENT_BENCH_RUNS=1
for prompt in fixed free; do
  sh bench/git-tasks/prepare.sh "$root/$prompt" "$prompt"
  export AGENT_BENCH_TASK_DIR="$root/$prompt"
  for mode in preview compressed; do
    AGENT_BENCH_OUTPUT="$mode" cargo test --lib services::bench::agent_bench::agent_bench -- --exact --ignored --nocapture
  done
done
```

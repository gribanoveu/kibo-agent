# Numbered search benchmark

The [agent bench](../agent-tasks/README.md) asks for one unusual timeout
among 100 routes. The matching line is in the middle of a report longer
than the Agent preview. The check verifies the exact path, line number and
source text and rejects changes to tracked files.

From `src-tauri`, set the provider, model and key file as in the agent bench.
The fixed task needs grep and head on PATH. The free task lets the model
choose the command. These runs consume tokens and automatically approve
commands. Use an isolated environment with a trusted model.

```sh
root=$(mktemp -d)
mkdir "$root/work"
export TMPDIR="$root/work"
export AGENT_BENCH_TASKS=search-check AGENT_BENCH_TOOLS=integrated
export AGENT_BENCH_APPROVAL=auto AGENT_BENCH_RUNS=1
for prompt in fixed free; do
  sh bench/search-tasks/prepare.sh "$root/$prompt" "$prompt"
  export AGENT_BENCH_TASK_DIR="$root/$prompt"
  for mode in preview compressed; do
    AGENT_BENCH_OUTPUT="$mode" cargo test --lib services::bench::agent_bench::agent_bench -- --exact --ignored --nocapture
  done
done
```

# File listing benchmark

The [agent bench](../agent-tasks/README.md) asks for the only short export
among 120 CSV files. Its path and line count are in the middle of a report
longer than the Agent preview. The check verifies the path and count and
rejects changes to tracked exports. Generating the task requires seq.

From `src-tauri`, set the provider, model and key file as in the agent bench.
The fixed task needs wc on PATH. The free task lets the model
choose the command. These runs consume tokens and automatically approve
commands. Use an isolated environment with a trusted model.

```sh
root=$(mktemp -d)
mkdir "$root/work"
export TMPDIR="$root/work"
export AGENT_BENCH_TASKS=listing-check AGENT_BENCH_TOOLS=integrated
export AGENT_BENCH_APPROVAL=auto AGENT_BENCH_RUNS=1
for prompt in fixed free; do
  sh bench/listing-tasks/prepare.sh "$root/$prompt" "$prompt"
  export AGENT_BENCH_TASK_DIR="$root/$prompt"
  for mode in preview compressed; do
    AGENT_BENCH_OUTPUT="$mode" cargo test --lib services::bench::agent_bench::agent_bench -- --exact --ignored --nocapture
  done
done
```

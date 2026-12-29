# Rust command output benchmark

From `src-tauri`, prepare two disposable [agent bench](../agent-tasks/README.md)
tasks. Use Cargo and cargo-nextest on PATH (tested with nextest 0.9.154).
The project has no third-party dependencies. Invoice 41 initially returns
7 instead of 87. The check reruns all 81 tests and rejects edits to other
tracked files. The free prompt lets the model choose nextest flags. The fixed
prompt asks for exactly `cargo nextest run --no-fail-fast` on both runs.

```sh
root=$(mktemp -d)
for prompt in fixed free; do
  sh bench/rust-tasks/prepare.sh "$root/$prompt" "$prompt"
done
mkdir "$root/work"
export TMPDIR="$root/work"
export AGENT_BENCH_TASKS=rust-check AGENT_BENCH_TOOLS=integrated
export AGENT_BENCH_APPROVAL=auto AGENT_BENCH_RUNS=1
```

Set the provider, model and key file as in the agent bench. Run in an isolated
environment with a trusted model. These runs consume tokens and automatically
approve commands. Use a separate target directory for each workspace to avoid
reusing binaries across runs.

```sh
bin=$(cargo test --lib --no-run --message-format=json | bun -e '
  for (const line of (await Bun.stdin.text()).trim().split("\n")) {
    const item = JSON.parse(line)
    if (item.executable && item.profile.test) console.log(item.executable)
  }')
for prompt in fixed free; do
  export AGENT_BENCH_TASK_DIR="$root/$prompt"
  for mode in preview compressed; do
    CARGO_TARGET_DIR="$root/$prompt-$mode" AGENT_BENCH_OUTPUT="$mode" \
      "$bin" services::bench::agent_bench::agent_bench --exact --ignored --nocapture
  done
done
```

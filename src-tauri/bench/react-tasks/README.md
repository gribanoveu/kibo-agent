# React command output benchmark

The [agent bench](../agent-tasks/README.md) runs against a disposable React
workspace. Vitest renders 24 invoices with React DOM on the server. Invoice 13
initially returns 7 instead of 31. The check runs the tests again and rejects
changes to other tracked files. The task has two prompts. The fixed prompt
asks for exactly `vitest run` and the free prompt leaves flag selection open.

From `src-tauri`, create a temporary parent for the two task sets. Dependencies
live above the generated workspaces, outside the repositories under test.
Use Node 22 on PATH and Bun for package installation.

```sh
root=$(mktemp -d)
(cd "$root" && echo '{"private":true}' >package.json && bun add --ignore-scripts react@19.3.1 react-dom@19.3.1 vitest@3.2.7)
sh bench/react-tasks/prepare.sh "$root/free" free
sh bench/react-tasks/prepare.sh "$root/fixed" fixed
mkdir "$root/work"
export TMPDIR="$root/work"
export PATH="$root/node_modules/.bin:$PATH"
export AGENT_BENCH_TASKS=react-check AGENT_BENCH_TOOLS=integrated
export AGENT_BENCH_APPROVAL=auto AGENT_BENCH_RUNS=1
```

Set the usual provider, model and key file variables. The following loop
uses real model tokens and executes commands with automatic approval.
Run it in an isolated environment with a trusted model.

```sh
for prompt in fixed free; do
  export AGENT_BENCH_TASK_DIR="$root/$prompt"
  for mode in preview compressed; do
    AGENT_BENCH_OUTPUT="$mode" cargo test --lib services::bench::agent_bench::agent_bench -- --exact --ignored --nocapture
  done
done
```

Compare `trace` with `measurements` for each run. Count the two actual Vitest
invocations separately from directory listings or failed launcher attempts.
Check for pipelines and `originalCommand` before attributing a difference to
compression. The tests use no browser or network.

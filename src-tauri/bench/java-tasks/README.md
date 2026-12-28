# Java command output benchmark

This optional task uses a two-module Maven reactor. Both modules have the
same test names. Failsafe reports a parameterized test failure in one module.
The check runs offline and rejects edits to other tracked files.

Use a JDK 17 and Maven 3.9.9 on PATH. Warm the local Maven repository once
in a disposable copy of `java-check/repo` with `mvn -B -ntp clean verify`.
The expected failure identifies `billing`, `PriceIT.amount(int)[7]`, expected
14 and actual 1. Check that `mvn -o -B -ntp verify` reaches the same test.
Keep generated files out of the fixture, since the bench copies the entire tree.

Use the [agent bench](../agent-tasks/README.md) with its usual model and key
file settings. From `src-tauri`, select this task with the following variables.

```sh
export AGENT_BENCH_TASK_DIR="$PWD/bench/java-tasks"
export AGENT_BENCH_TASKS=java-check
export AGENT_BENCH_TOOLS=integrated
export AGENT_BENCH_APPROVAL=auto
```

Compare `AGENT_BENCH_OUTPUT=preview` and `AGENT_BENCH_OUTPUT=compressed`
on the same revision and model. The checked-in task fixes the command line.
For the free-form experiment, copy this directory elsewhere, remove the
second paragraph of the copied `task.md` and point `AGENT_BENCH_TASK_DIR` at
the copy. Compare command traces and `firstBytes` before attributing changes
to a filter. A pipeline bypasses it. Both experiments use real model tokens.

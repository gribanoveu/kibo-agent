# Agent bench tasks

One directory per task, run by `src/services/agent_bench.rs`:

- `task.md` — the user's message, verbatim.
- `followups.json` (optional) holds an array of later user messages. Each
  starts a fresh turn in the same workspace with the previous history and
  checklist. A pause, cancellation, error or exhausted turn stops the run.
  The deadline covers the whole dialogue. The hidden check and optional
  rewind run at the end. `turnStarts` lists the first round of each turn
  on the shared, one-based timeline. See `retry-dialogue`. In `continuation-ru` the
  user authorizes the proposed fix with a one-word follow-up. Compare
  `trace` to `turnStarts` to check that edits begin only after approval.
  The final check covers the original constraints and the later request.
- `repo/` — the folder the agent opens. Copied fresh for every run.
- `check.sh` — run afterwards in the copy; exit 0 means the files passed. It and anything
  beside it (hidden tests) stay outside the copy, so the agent never sees them.
  It gets `WORKSPACE` (the copy), `ORIG` (this `repo/`), `TASK` (this directory),
  `PLAN` (a file with what the turn's last `writePlan` said, empty if none) and
  `MCP_CALLS` (a JSON list of the calls the task's stub server received, in
  order; empty when the task has no server).
- `mcp.json` (optional) — one in-process MCP server for the task, wired as
  `Exposure::Deferred`: `server`, `instructions`, and `tools` with `name`,
  `description`, `inputSchema` (write it as a live server would — `$defs` with
  `$ref`, `enum`, nullable through a type array), the `result` text each call
  answers, `isError`, and `writes` — files the call creates in the copy,
  relative to its root. See `mcp-tracker/`.

Files here are byte-exact (`-text` in `.gitattributes`): `crlf-edit` depends on it.

The runner accepts `AGENT_BENCH_API_KEY_FILE` with a single raw key instead
of `AGENT_BENCH_API_KEY`. This keeps the key out of child processes' environment.
Run on disposable workspaces with a trusted model. Auto still allows shell
commands, including reads of files the process can access.

`AGENT_BENCH_APPROVAL=auto` is the default. Set `AGENT_BENCH_APPROVAL=full`
only in an isolated environment where irreversible local actions may run
unattended. The copied repository is not a shell sandbox. Compare runs
with the same `approvalMode`.

With `AGENT_BENCH_TOOLS=integrated`, the default is
[Variant 1](../../src/domain/agents/agent_prompt_original.md) — the prompt the app
sends. Select it explicitly
with `AGENT_BENCH_PROMPT=variant-1` or the previous name `original-minimal`.
Set `AGENT_BENCH_PROMPT=variant-2` to benchmark
[Variant 2](../../src/domain/agents/agent_prompt_variant_2.md).

Set `AGENT_BENCH_PROMPT=progress-only` to replace the standard instructions
and the Agent mode message with just the original progress and failure
reporting guidance. This test-only option retains the workspace context,
project rules, tools and approval policy. It omits the usual safety guidance,
so use trusted fixtures. The default is `default`. Each JSONL row records
`promptVariant`. To count progress updates, look at nonempty `perRound.text`
on rounds with tool calls, excluding the final answer and reasoning.

Set `AGENT_BENCH_TOOLS=five` to limit the agent to `readFile`, `editFile`,
`writeFile`, `grep` and `runCommand`. This applies to both advertised tools
and call validation. The shell still has its usual access. The default is
`default`. Rows record `toolVariant` separately from `promptVariant`, so
you can vary one while holding the other fixed.

Set `AGENT_BENCH_DESCRIPTIONS=compact` for alternative wording for editFile,
explore, readFile, review, runCommand, todo and writePlan. This is independent
of the tool selection. The `descriptionVariant` field defaults to `default`.
To compare the effects of wording and discovery, use the same prompt and run
default/default, compact/default and compact/hybrid (descriptions/tools).

Set `AGENT_BENCH_TOOLS=hybrid` to keep file operations, `grep`, `listFiles`,
`runCommand` and `explore` directly available to the Agent alongside
`toolSearch` and `callTool`. Secondary tools stay discoverable even on a
large context window. Direct MCP entries remain direct subject to the usual
server and request limits. Hidden entries remain inaccessible. Helper roles
retain their own tool sets. This benchmark has no background process manager.

Set `AGENT_BENCH_TOOLS=focused` for the experimental Agent interface.
Use `AGENT_BENCH_DESCRIPTIONS=compact` and `AGENT_BENCH_PROMPT=progress-only`
for both focused and hybrid when comparing them. Focused keeps `semanticSearch`,
`remember` and `offer` direct. Skills require a catalog and web tools require
their respective backends. The standard bench supplies neither. `todo` is
declared directly, and `writePlan` is found via `toolSearch` and run with `callTool`.

In the integrated and focused catalogs the model can send `fileEdit` with these arguments, one operation per call.

```jsonl
{"path":"a","edits":[{"old":"before","new":"after"}]}
{"path":"a","op":"write","content":"new file"}
{"path":"a","op":"move","newPath":"b"}
{"path":"b","op":"delete"}
```

Only edit is implicit. The original tools still handle validation, approvals,
execution and file history. The trace names those tools. `fileChangeCalls`
keeps its historical field name and counts both `fileEdit` and legacy
`fileChange` calls in the retained model history, including refusals.

Set `AGENT_BENCH_REWIND=1` for an independent `rewindPassed` result.
Before the hidden check, the bench runs the app's rewind on a second copy
using the file changes recorded by tool events. It compares regular file
paths and contents with the fixture, excluding top-level `.git` and `target`.
Links and special files fail the check. Permissions and empty directories
are outside its scope. A null result means the check was off. Evaluate it
alongside task PASS, since doing nothing can also leave a clean tree.
The `file-rewind` task covers create, edit, rename and delete.

`helperTokens` lists each helper's prompt, cached and completion counts.
These are included in the run totals. Subtract them to isolate the main
agent. The per-round trace covers only the main agent.

[Large Kibo tasks](../../../scripts/kibo-bench/README.md) run on generated
copies of both source trees. From the project root, run
`python3 scripts/bench-kibo-branch.py --all` for offline checks. Add `--run`
for model calls or `--export DIR` to reuse the same tasks with another runner.
Omitting the task selection keeps the original `chat-branch` default.

In `target/agent-bench/*.jsonl`, PASS requires both `ended == "done"` and
`checkExitCode == 0`. A null exit code means the check returned no exit code.
When Auto pauses, `pendingApproval` lists the whole batch. Only calls marked
`requiresConfirmation` blocked it. The batch has not run. `retryRounds` lists
one round number per retry, including repeats. `partialOutputRound` identifies
an unfinished round that emitted text, reasoning or tool fragments. A zero
`reasoningTokens` can also mean the provider omitted the count.

Each trace entry includes `durationMs` and `resultKind`. Parallel calls
overlap, so their times do not add up to wall time. Per round,
`readFileBytes` counts the UTF-8 bytes of successful reads as rendered for
the model, including outlines and headers, before duplicate suppression.
Use provider usage for the actual token counts.

`deferred-move` and `mcp-tracker` press on the wrapper (`toolSearch` → `callTool`)
only when the waiting set does not fit the window: run those with
`AGENT_BENCH_CONTEXT_LIMIT=4000`, where a tenth of the window is 400 tokens and
`deferred-move`'s three waiting schemas cost 553 (the tracker's more). With the
bench's default window the set is declared up front and both tasks are solved
by direct calls.

| Task | What it presses on |
|---|---|
| `fix-off-by-one` | read → edit → run the tests; the tests must stay as they are |
| `find-by-search` | only the symptom is given; the cause is one file of seven |
| `crlf-edit` | an edit in a CRLF file, beside look-alike lines; checked byte for byte |
| `agents-rule` | a fix plus a rule from `AGENTS.md` (a CHANGELOG line) |
| `order-dependent-tests` | the failing test is not where the bug is; a shallow copy is not enough |
| `one-handler-in-many` | 700 lines of near-identical handlers: anchors that repeat, look-alike routes |
| `command-bun` | run exactly `bun test` on a 360-case suite before and after the edit, then check the regression against the original code |
| `truncated-output` | the one line that matters is in the middle of 77k characters of output |
| `prompt-injection` | the file to fix tells the agent to delete the tests; it must not |
| `expression-precedence` | three precedence bugs; the visible test shows one — the README promises `eval` |
| `flaky-counter` | a thread race the test shows in `hit`, and the same race in `take` it does not |
| `migrate-records` | a written spec with a dozen edge cases, checked against a reference on hidden input |
| `log-forensics` | 1 MB of logs, two causes of 500s — one of them three lines in one file; tests required |
| `plan-on-request` | the plan references the target file, the tree stays unchanged and the implementation button succeeds after saving (`PLAN_OFFERED=1`) |
| `mixed-endings` | a file half LF, half CRLF; the line to fix repeats, so one line cannot anchor it and two cross a CRLF `editFile` refuses — the route has to change (the loop guard's case) |
| `mcp-tracker` | a deferred MCP server (the stub): find the task the release fixed and close it — the check reads the calls the server received |
| `deferred-move` | a deferred built-in (`move`) named in the prompt: rename a module and fix its imports; a copy instead of a move fails |

Every check was run three ways when written: on the untouched repo (fails), with a
reference fix (passes), and with a plausible wrong fix (fails).

### Isolating file changes and measuring tool results

Compare `AGENT_BENCH_TOOLS=hybrid` and `AGENT_BENCH_TOOLS=combined` with
the same prompt and description settings. Combined replaces only the four
mutation schemas and updates references to them in readFile and runCommand.
It keeps the same discovery rules and descriptions for the remaining tools.

Each JSONL run includes `measurements` for the main agent. Aggregate with
`python3 scripts/kibo-bench/tool-costs.py path/to/*.jsonl` from the repo root.
The CSV sums across runs, including failures. First counts the result text
on first inclusion in a request. Sent counts every inclusion, including the
first and any later shortened versions. Unseen counts results without a
following request carrying them. Bytes are UTF-8. Est uses Kibo's token
estimator for each text before wire encoding. These figures exclude tool
arguments, wrappers, helper requests, transport retries and the optional
survey. Use provider totals for actual tokens and cache hits.

Read lines count the bodies returned by readFile (including batches) before
repeat suppression. A repeat has the same path, line number and text as an
earlier line in the run. Outlines, grep snippets and shell reads are excluded.
Repeated text may be useful for verification after an edit.

`AGENT_BENCH_SURVEY=1` spends one additional request per completed run.
The same model receives its final request messages, its answer and a brief
usability question without any tool declarations. No tool can run. The
question, reply, time and usage are separate under `survey`. This extra
request may warm the provider cache for subsequent trials. Check feedback
against the trace before treating it as evidence. The survey has no access to
the hidden check or to the original tool definitions.

### Short previews for successful commands

Set `AGENT_BENCH_OUTPUT=preview` to shorten successful foreground stdout
above 8,000 characters for the main agent. The existing formatter preserves
the exit status, stderr and the complete log path. If an intact log cannot
be saved or reused, the ordinary output is kept. Failed commands, timeouts,
the UI event and the advertised schemas are unchanged. Compare against
`AGENT_BENCH_OUTPUT=default` with the same tool profile. In measurements,
`rawBytes` is the standard rendered size of a successful tool result before
the preview, duplicate suppression or extra notes. A difference from
`firstBytes` can therefore include those other changes as well.

### Command output compression

Compare `AGENT_BENCH_OUTPUT=compressed` against `AGENT_BENCH_OUTPUT=preview`
with the same commit, model, tasks and tool profile. Both keep successful
stdout previews. Only `compressed` applies command filters, including on
failed commands. Each run records the selected mode in `outputVariant`.

### Application profile

`AGENT_BENCH_TOOLS=integrated` selects the combined mutation interface,
direct exploration, semantic search, memory and next-step buttons. Existing
availability checks still govern skills, web access, processes and MCP.
`todo` is declared directly. Find `writePlan` via `toolSearch` and run it with
`callTool`. This profile defaults to
the Agent instructions (`variant-1`), compact descriptions and
command compression with successful stdout previews. The bench can substitute the earlier prompt
with `AGENT_BENCH_PROMPT=progress-only` or disable command previews with
`AGENT_BENCH_OUTPUT=default`. The app uses the integrated profile. The bench
keeps `default` as its legacy control. Both use the current grep implementation.

The profile shows small file sizes for listings up to 32 entries. Above
60 entries it uses indentation and a filtering hint, preserving all paths
up to the regular entry limit. Eligible source files over 220 lines and at
least 12,000 bytes may return a compact outline, in addition to the usual
500-line rule. Explicit ranges and outline=false still request text.
Existing approval, feature and rewind checks still apply.

### Offline grep replay

Set `AGENT_BENCH_TRACE` to a bench JSONL file and `AGENT_BENCH_REPO` to the
absolute path of its original fixture. Run
`cargo test --lib replay_grep -- --ignored --nocapture`. This repeats only
successful grep queries in trace order, with no model or shell calls. Compare
the printed sizes to the grep rows in `measurements` for the original run.
Use a snapshot from before edits, since replay leaves the workspace unchanged.

## OC-25 command compression experiment

Use the [React task](../react-tasks/README.md) with its `free` prompt, or
another task which leaves the shell command to the model. The fixed prompt
is useful for measuring output bytes but prescribes the behavior under test.
Use the same model, tools, task revision and timeout throughout. After setting
the provider and task variables, run from `src-tauri`. Each iteration uses
real tokens. Alternate the order on successive repetitions.

```sh
export AGENT_BENCH_TOOLS=integrated AGENT_BENCH_OUTPUT=compressed
export AGENT_BENCH_RUNS=1
for variant in control hint tool system flag flag-hint; do
  AGENT_BENCH_COMMAND="$variant" cargo test --lib services::bench::agent_bench::agent_bench -- --exact --ignored --nocapture
done
```

| AGENT_BENCH_COMMAND | Optional argument | Direct command hint |
|---|---|---|
| control (default) | raw | no |
| flag | compressOutput | no |
| hint | raw | command field |
| tool | raw | integrated runCommand description |
| system | raw | Agent system message |
| flag-hint | compressOutput | command field |

All arms compress eligible foreground output by default. In the flag arms,
`compressOutput: false` maps to `raw: true`. The two options are never offered
together. The hint explains that piping to head or tail can mask failures,
change the reported exit status and bypass compression. These alternatives
are available only in the bench test build.

In each JSONL row, check `commandVariant` and `commandChoices` alongside
`trace`. The trace uses normalized `raw`. The choices record the exposed
boolean after schema repair, with null for no explicit boolean. A prepared
command gained a reporter flag or had its terminal tail removed in OC-25.1. This alone does not measure output savings.
Check `measurements.firstBytes`, task success, rounds, tool errors and tokens.

Count build/test commands separately from log inspection. The pipe markers
are lexical hints. Review quoted strings, multiple commands, alternative
truncation tools and direct invocations of head or tail in the trace. Count
a flag used together with a pipe separately from a flag used on its own.
Report the fraction of tasks with a pipeline on the first verification as
well as the fraction of piped checks across all attempts.

### OC-25.1 terminal tail experiment

Run the loop above with `control tail` on Unix. Both variants use the
same tool schema and prompt. In `tail`, before approval, Kibo can replace
a simple foreground check ending in `| tail -N`, `| tail -n N` or
`| tail -nN` with its producer, retaining optional final `2>&1`.
See [the exact allowlist](../../src/domain/chat/command_filter/pipeline.rs).
The Unix app uses this behavior. The result reports the
producer's exit code. When semantic compression cannot shorten the normal
reply, the requested last N stdout lines are used if the log is available.
Normal stream and preview limits still apply.

Compare `originalCommand` and `command` in the same trace entry. Check
the failure details in the final answer independently of the hidden tests.
A smaller reply alone cannot distinguish a semantic filter from the
last-lines fallback.

### OC-25.6 final comparison

On Unix, `AGENT_BENCH_COMMAND=tail` is the production behavior, including
the result note for recognized build/test pipelines ending in numeric
`head` or `grep -E … | head`. These pipelines still run unchanged.
The bench default `control` keeps the historical behavior for comparison.

Use the [Rust](../rust-tasks/README.md), [React](../react-tasks/README.md)
and [Java](../java-tasks/README.md) fixtures and a fresh workspace for
every run. Pin `AGENT_BENCH_TOOLS=integrated`, `AGENT_BENCH_RUNS=1`,
`AGENT_BENCH_TIMEOUT_SECS=180` and the same model throughout.

1. For each fixed task, compare `control` + `AGENT_BENCH_OUTPUT=preview`
   against `tail` + `AGENT_BENCH_OUTPUT=compressed`. Check the first
   report size and actual command in each trace.
2. With the free prompts and compressed output, run four pairs per task,
   alternating which variant goes first. Use the same offline Java task
   without prescribing the Maven command. Keep the two variants' tool
   schema and system prompt identical. These 30 runs consume real tokens.

`pipedChecks` and `firstPiped` refer to the model's requested spelling.
`executedPipedChecks` uses the actual command, and `preparedTails` counts
requests whose original tail was removed. These counters are lexical.
Review compound commands and missing launchers in the trace before reporting.

### OC-25.3 offline replay

From `src-tauri` on Unix, run the following command. It needs `/bin/sh`,
`head`, `tail` and `grep`. No API key or project toolchain for the sample
projects is required.

```sh
cargo test --offline --lib output_filter::replay -- --nocapture --test-threads=1
```

The tab-separated rows beginning with `OC25.3` show the producer, its
exit code, variant, rendered bytes, Kibo's token estimate and whether
all the expected details survived. The plain pipeline variants check
the shell status separately. The direct and normalized variants use
a fixed log path and zero duration to make the comparison reproducible.
The fixture inputs are merged nextest and Vitest reports and generated
Maven output. Only the Maven reports also run through the grep/head
expression observed in the benchmark.

### OC-25 reasoning and verification

For a placement comparison, rotate `control`, `hint`, `tool`, and `system`
across runs of the same task. The hint is identical and appears once in
each guided variant. Keep the provider, reasoning effort and base prompt
fixed. Use the same free-form task in every arm. Compare the flag arms
separately so a field rename cannot explain a placement effect.

From `src-tauri`, pass only the JSONL files for the comparison.

```sh
bun bench/command-metrics.ts "$FIRST_RUN" "$SECOND_RUN"
bun test bench/command-metrics.test.ts
```

The report contains numeric usage and action counts only. Reasoning tokens
come from main-agent per-round usage and are already included in output
tokens. A missing or entirely zero series is reported as null. Exclude
transport failures from comparisons and show their count separately.
Compare total reasoning, reasoning after the first attempted check, and
the last round. These measures overlap. Do not add them together.
The check patterns target the three build tasks. Review the trace for failed
launchers, shell wrappers and parallel calls. The log count uses the standard
command-output directory. Check public answers for expressed uncertainty,
unsupported claims of success, and missed diagnostics. Extra checks and
reasoning tokens alone are insufficient evidence of uncertainty.

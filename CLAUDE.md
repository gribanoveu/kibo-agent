# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Architecture, layering rules, IPC conventions, error handling and UI rules live in
[`AGENTS.md`](./AGENTS.md) — read it, it is the primary source:

@AGENTS.md

What follows is only what `AGENTS.md` does not cover.

## Tests

Frontend tests run on **Bun's own runner** (not vitest/jest), from `src/__tests__/`:

```bash
bun test                                  # all frontend tests
bun test src/__tests__/Dropdown.test.tsx  # one file
bun test -t "Escape"                      # one test by name pattern
```

`bunfig.toml` preloads `src/__tests__/setup/happydom.ts`, which registers the DOM
globals and auto-unmounts after each test. A test that renders components works
only through `bun test` — running the file with `bun run` gives it no DOM.
`tsconfig.json` excludes `src/__tests__/**`: Bun type-checks those itself, and `tsc`
does not know `bun:test`.

Rust tests are inline `#[cfg(test)] mod tests` blocks, next to the code they cover:

```bash
cd src-tauri && cargo test              # all
cd src-tauri && cargo test resolve      # by name substring
```

Tests that load the bundled embedding model (`infra/local_embeddings.rs`) are
`#[ignore]`d: they cost seconds and most of a gigabyte per run, which a mutation run
pays once per mutant. Run them after touching the model, its loading, or embedding:

```bash
cd src-tauri && cargo test local_embeddings -- --ignored
```

The default run still checks that the weights are real files and not Git LFS pointers.

Search quality has its own bench, ignored by default because it indexes real
repositories (`src-tauri/bench/search-queries.json` lists them and the questions).
Run it after touching ranking in `services/code_search.rs`:

```bash
cd src-tauri && cargo test --release search_bench -- --ignored --nocapture
```

The agent as a whole has one too: small broken repositories in `src-tauri/bench/agent-tasks/`,
a real model working on each, a hidden check of the result, and pass rate, rounds, tool
errors and tokens per run. Run it after touching the loop, the prompt or a tool, with
the same model as before — the provider comes from `AGENT_BENCH_*` variables, listed
at the top of `services/agent_bench.rs`:

```bash
cd src-tauri && AGENT_BENCH_API_KEY=… AGENT_BENCH_MODEL=… AGENT_BENCH_RUNS=3 cargo test --release agent_bench -- --ignored --nocapture
```

The same tasks run against the AlfaGen Harness — `@deepseek-ai/dsh`, bundled in the
installed app — when its run is to be set beside the app's own: the same fixture
(`repo/`, `task.md`, `check.sh`), the same `AGENT_BENCH_TASKS` / `_RUNS` / `_TIMEOUT_SECS`,
and its own JSONL of the same fields. Two tasks are left out, whose check reads what only
the app's loop produces (`$PLAN` from `writePlan`, `$MCP_CALLS` from the MCP stub). The
provider and model are the headless profile's (`DEEPSEEK_API_KEY` from the environment —
headless ignores keys saved in the GUI); `--self-check` runs the runner against a fake
dsh with no model:

```bash
DEEPSEEK_API_KEY=… AGENT_BENCH_RUNS=3 python3 scripts/alfagen-bench.py
```

A background helper has a live test too: asked for something it need not act on at once, a
real model leaves it to a background `explore` and ends its turn; the helper answers; the
app wakes the agent, which goes on with the answer. Nobody takes the offer, as when no
window is open. The provider comes from the environment, as the agent bench's does
(`AGENT_BENCH_API_KEY` and `AGENT_BENCH_MODEL` are required, `AGENT_BENCH_BASE_URL` is an
OpenAI-compatible endpoint, DeepSeek by default); the key stays in the test process's
memory — a thread of its own adds it to the request, so the app's credential store never
sees it. Run it after touching `explore`'s description, `domain/wake.rs`,
`services/wake.rs` or `commands/wake.rs`:

```bash
cd src-tauri && AGENT_BENCH_BASE_URL=https://api.deepseek.com AGENT_BENCH_MODEL=deepseek-flash AGENT_BENCH_API_KEY=… cargo test background_explore_live -- --ignored --nocapture
```

A background process has one beside it: asked to run something in the background and end its
turn there, a real model makes the one `runCommand` call with `background: true` and stops;
the process ends; the app wakes the agent with what it left — the exit code, the last of its
output and the file the whole of it is in — and the woken turn answers. The provider is the
same, and the turn runs unattended (the composer's Auto): no window asks for approval. Run
it after touching a background process's end (`infra/background.rs`), `services/wake.rs`,
`commands/wake.rs` or what `runCommand` and `readOutput` say about waiting:

```bash
cd src-tauri && AGENT_BENCH_BASE_URL=https://api.deepseek.com AGENT_BENCH_MODEL=deepseek-flash AGENT_BENCH_API_KEY=… cargo test background_process_live -- --ignored --nocapture
```

The worktree offer has one: a real model, a repository on a branch of its own with `main`
behind it, and an ask to move the chat to a worktree from `main` and go on with the work
there — the calls are read-only at most, the last is `offer` with `kind: worktree` and
`base: main`, nothing is edited or moved, and the turn ends at the offer. The test lives in
`commands/wake.rs` beside the wake
live tests because the harness is theirs; the provider is the same (`AGENT_BENCH_*`). Run it
after touching `offer`'s description or what `domain/prompt.rs` says about the move:

```bash
cd src-tauri && AGENT_BENCH_BASE_URL=https://api.deepseek.com AGENT_BENCH_MODEL=deepseek-flash AGENT_BENCH_API_KEY=… cargo test worktree_offer_live -- --ignored --nocapture
```

The Kubernetes role has one as well: a namespace with something wrong in it on the local
cluster (OrbStack), a request, and a hidden check of the cluster and the answer —
`src-tauri/bench/kube-tasks/`. The provider is the agent bench's (`AGENT_BENCH_*`). Run it
after touching the role's prompt, a `kube*` tool or a runbook:

```bash
cd src-tauri && AGENT_BENCH_API_KEY=… AGENT_BENCH_MODEL=… AGENT_BENCH_RUNS=3 cargo test --release kube_bench -- --ignored --nocapture --test-threads=1
```

Its tasks check themselves without a model — untouched fails, the reference solution
passes, the wrong one fails. Run that after adding or changing a task:

```bash
cd src-tauri && cargo test kube_fixtures -- --ignored --nocapture
```

Sending a picture has a live test too: a phone photo with GPS and a turn in its EXIF,
sanitized and sent through the app's own wire to a real model, must be seen the right way
up. The provider is the agent bench's (`AGENT_BENCH_*`). Run it after touching
`services/image_sanitize.rs` or how a provider sends `images`:

```bash
cd src-tauri && AGENT_BENCH_KIND=openai AGENT_BENCH_BASE_URL=https://api.deepseek.com AGENT_BENCH_MODEL=deepseek-flash AGENT_BENCH_API_KEY=… cargo test vision_live -- --ignored --nocapture
```

The MongoDB page's driver has a live test against a real server — a scratch collection
written, read, indexed and dropped. It needs a MongoDB at `KIBO_MONGO_URI` (default
`mongodb://localhost:27017`); run it after touching `infra/mongo_client.rs`:

```bash
cd src-tauri && KIBO_MONGO_URI=mongodb://localhost:27017 cargo test live_server -- --ignored --nocapture
```

The same filter runs `live_server_unconfirmed`: an insert asked for two members on a
one-member replica set at `KIBO_MONGO_RS_URI` (default `mongodb://localhost:27018/?directConnection=true`),
which goes in with the write concern unmet. Such a set, for instance:

```bash
docker run -d --rm --name kibo-mongo-rs -p 27018:27017 mongo:7.0 --replSet rs0 && sleep 3 && docker exec kibo-mongo-rs mongosh --quiet --eval 'rs.initiate()'
```

The Kubernetes client has a live test against the local cluster (OrbStack's, context
`orbstack` in `~/.kube/config`), ignored because it needs that cluster running. Run it
after touching `infra/kube_client.rs`:

```bash
cd src-tauri && cargo test live_cluster -- --ignored --nocapture
```

The HTTP client's agent tool has a live test too: the API role, a real model, a
local orders API with a bug planted in it (an order that does not exist answers 200, its
spec says 404), and a hidden check — the answer says FAIL, the stand got that request
with the right token, no write reached it, the token never reached the model. The
provider is the agent bench's (`AGENT_BENCH_*`). Run it after touching `httpSend`,
its description, or how a chat turn offers it:

```bash
cd src-tauri && AGENT_BENCH_API_KEY=… AGENT_BENCH_MODEL=… cargo test http_live -- --ignored --nocapture
```

The API role has a bench of its own: a stand in Python with a bug planted against its spec
(or, for a task that asks for script drafts, one to write them against),
the user's Postman environment and collection for it, and a hidden check of the answer, of
what reached the stand and of what the model read — `src-tauri/bench/api-tasks/`. The
provider is the agent bench's (`AGENT_BENCH_*`); the stands need `python3`. Run it after
touching the role's prompt or an `http*` tool:

```bash
cd src-tauri && AGENT_BENCH_API_KEY=… AGENT_BENCH_MODEL=… AGENT_BENCH_RUNS=3 cargo test --release api_bench -- --ignored --nocapture --test-threads=1
```

Its tasks check themselves without a model — the reference turn passes, the untouched and
the wrong ones fail. Run that after adding or changing a task:

```bash
cd src-tauri && cargo test api_fixtures -- --ignored --nocapture
```

Recording a call has a live test on the real microphone and output: a few seconds with a
voice playing (`say`), checked to be a whole stereo WAV. Run it after touching
`infra/meeting_recorder.rs` or `infra/microphone.rs`. From a terminal macOS asks for the
microphone, and the call's track records as silence — System Audio Recording goes to the
`.app`, whose `Info.plist` asks for it. The same filter runs `record_live_reopened`: the microphone's stream marked
broken and opened again on the default, its track ending where the time is:

```bash
cd src-tauri && cargo test record_live -- --ignored --nocapture
```

The microphone's denoiser (`infra/speech.rs`, DPDFNet-2) has one too: noise under a tone,
taken down by about the 12 dB limit and not further, the length kept. It needs the models
(`bun scripts/fetch-meeting-models.ts`); run it after touching the denoiser or its chunks:

```bash
cd src-tauri && cargo test --release denoise_live -- --ignored --nocapture
```

Dictation has one too: a phrase in a macOS voice through GigaAM and Silero, the tone that
says "speak" opening no phrase and the one that says "heard" adding none, a thrown-away
dictation leaving nothing in the next, the same voice through the service and the real process twice, the second time warm, and the real
microphone at 16 kHz. It needs the models (`bun scripts/fetch-meeting-models.ts`) and the built
exe; run it after touching `dictation_sidecar.rs`, `services/dictation.rs`,
`infra/dictation_process.rs` or dictation's models in `infra/speech.rs`:

```bash
cd src-tauri && cargo build && cargo test dictation_live -- --ignored --nocapture --test-threads=1
```

## Mutation testing

New backend code is not done when `cargo test` is green — the tests have to be shown to
catch something. Break your own logic one edit at a time and check that each break fails
a test; a survivor is a missing test, not a bad mutant.

The method, the outcomes and what to write in the report are in
[`docs/11-mutation-testing.md`](docs/11-mutation-testing.md). The runner takes a JSON plan
(there is no `cargo-mutants` here):

```bash
python3 scripts/mutate.py plan.json -k
```

## Checks before done

```bash
bun run tsc --noEmit && bun test
```

```bash
cd src-tauri && cargo check && cargo test
```

## Dev server

`bun run tauri dev` runs the full app. The Vite dev server alone is registered in
`.claude/launch.json` as `vite-dev` on port 1420 — useful for previewing UI, but
every `invoke()` fails there because there is no Tauri backend.

Port 1420 is `strictPort` — if it is taken, the dev server exits instead of
picking another, and `tauri dev` then fails with a blank window.

## Build notes

- `scripts/clean-build-cache.sh` reclaims Rust target space.
- `scripts/embedding-model.md` describes the bundled local embedding model: its cost,
  how to rebuild it with `scripts/build-embedding-model.py`, and what to check after.
  The weights are Git LFS objects — `git lfs pull` after a clone, or the model tests
  fail with a message saying so.
- `src/lib/layoutModel.ts` is generated: the letter-trigram model behind the wrong-layout
  hint, trained on the Hunspell dictionaries in devDependencies. Rebuild it with
  `bun scripts/build-layout-model.ts`, then run `bun test src/__tests__/layoutCorrection.test.ts`
  — its corpus is what the threshold in `lib/layoutCorrection.ts` was tuned against.

# AGENTS.md

Context for AI coding agents (Claude Code and others) working in this repository.

## Project

**Kibo Agent** - a cli agent like claude code desktop 

- Identifier: `com.kibo.agent`
- Stack: Tauri v2, React + TypeScript frontend, Rust backend
- Package manager: **bun** — always use `bun`/`bunx`, never `npm`/`pnpm`/`yarn`

Tech stack
Frontend: React 19 + TypeScript, Vite build, plain CSS files per component (no CSS-in-JS/Tailwind), LunIcons for icons through the `components/icons/` adapter (paid license, see NOTICE.md; lucide-react stays for the prototype libraries), streamdown + shiki for streamed Markdown and highlighting (`components/ui/Markdown.tsx`). No global state library (Redux/Zustand/Context store) — state lives in custom hooks (`src/hooks/*`, ~20 of them) composed directly into components (e.g. `useAgentTurn`, `useWorkspace`).

`App.tsx` is the composition root: it calls most of those hooks and passes their results down as props. That is where cross-cutting state actually lives — adding a hook that more than one panel needs usually means editing it, and the file grows with every one. Before adding state there, check whether the hook can own it privately, or whether an existing hook already exposes it. React Context is not used at all; keep it that way unless a subtree genuinely needs it.

**Libraries for model-built pages are not the app's.** The Prototype role (`docs/31-prototype-role.md`) builds pages that run in a sandboxed preview, and they get libraries of their own: `@babel/standalone`, Tailwind's browser build, React bundled as ESM for an import map, Motion for React (`motion/react-sync`), Chart.js with `react-chartjs-2`, ten font families — built by `scripts/build-prototype-libs.ts` and served on `artifact://`. They are there for the model's pages only. Never import them from `src/` or use them in the app's own UI: the app stays plain CSS per component with the tokens, and its React is its own bundle. A dependency added for prototypes goes in `devDependencies` and is reached only through that script.

Backend: Tauri v2 (Rust), ureq (blocking HTTP client, not reqwest) for LLM provider calls, tauri::async_runtime::spawn_blocking to run them off the async runtime. Streaming deltas and other progress reach the frontend as tauri::Emitter events, emitted in commands/ only — services report through sinks (see Architecture).

## Setup & commands

```bash
bun install                 # install frontend deps
bun run tauri dev           # run the app with hot reload
bun run tauri dev second    # a second dev instance beside the first (own identifier + port)
bun run tauri build         # production bundle
bun run tsc --noEmit        # type-check frontend only
cd src-tauri && cargo check # fast Rust check while iterating
cd src-tauri && cargo test  # run Rust tests
cd src-tauri && cargo add <crate>   # add a Rust dependency
bun add <pkg>                       # add a JS dependency
```

Run `bun run tsc --noEmit` and `cargo check` before considering a change done. If tests exist for the touched area, run them too — don't assume green.

`bun run tauri dev second` runs a second dev instance beside the first: `scripts/tauri.ts` hands the CLI `src-tauri/tauri.dev.conf.json`, which gives it the identifier `com.kibo.agent.dev` and vite port 1422, so the first instance's single-instance lock does not turn it away, and sets `KIBO_APP_DIR=~/.kibo-dev` so its settings, sealed keys, chats and board are its own rather than the first instance's. `KIBO_APP_DIR` names the app directory for any build — an absolute path, ignored when relative; unset, it is `~/.kibo` (`infra/app_dir.rs`).

## Architecture

The app is layered; keep new code in the right layer instead of adding logic to the boundary.

```
src/                      # React frontend
├── components/           # render only — no fetching, no business rules; in feature folders (chat/, workspace/, settings/, pages/…, ui/ for shared primitives)
├── hooks/                 # frontend application layer: call invoke() wrappers, hold state; in the same feature folders as components
└── lib/                    # two things: one typed wrapper per Tauri command, plus shared pure helpers

src-tauri/src/
├── commands/              # boundary: thin #[tauri::command] fns — validate input, call a service, map errors to String
├── services/               # application layer: use-case orchestration
├── domain/                  # pure types + business rules + typed error enums (thiserror), no I/O, no framework types
└── infra/                    # git2 / filesystem / network — concrete implementations of domain traits
```

Dependency direction points inward: `commands → services → domain`, and `infra` implements traits that `domain`/`services` define — never the reverse. Don't reach for `git2` or `tauri::` types from inside `domain/` or `services/`. `src/architecture.rs` checks this, with each standing exception listed beside its rule and why:

- The agent's tools (`services/agents/ai_tools/tools/*`) are I/O adapters (`docs/03-architecture.md` §3.5): they use `std::fs` and `git2` directly, as `resolve.rs` explains for the filesystem.
- A command may call `infra` itself when it is one call with no rule in it — reading a store for the window, saving what the form sent. Anything that decides, or puts several calls together, is a service: a turn is assembled in `services::chat::turn_setup`, a web search in `services::pages::web_search`, not in `commands/`.
- `domain::pages::background` names `std::process::Child`: a timed-out command's child crosses from services into infra through the processes' trait object, and an opaque handle would need a downcast that can fail.

**Reporting outward crosses a port, never an `AppHandle`.** A service that needs to tell the UI something takes a sink — `Arc<dyn Fn(Event) + Send + Sync>`, with the event type in `domain/` — and the command layer is the only place that turns those into Tauri events. The one that exists here today is `domain::chat::turn::ChatEventSink`, adapted in `commands/chat/chat_events.rs`; `domain::chat::command_exec::CommandSink` is the same shape one layer down. The index layer's is `domain::workspace::workspace_index::IndexEventSink` (one `IndexEvent` enum: sync started, keywords ready, embedding progress, sync finished, failed), taken by `services::index::index_sync::RepoIndexer::sync` and `services::index::workspace_index::WorkspaceIndex::activate` and `::searcher`, adapted in `commands/workspace/workspace_events.rs`. The background processes' is `domain::pages::background::ProcessEventSink` (one `ProcessChanged { id }` signal), taken by `infra::process::background::Processes::new`, adapted in `commands/window/processes.rs`. The helper agents' is `domain::agents::agents::AgentEventSink` (one `AgentChanged { id }` signal), taken by `domain::agents::agents::Agents::new`, adapted in `commands/agents/agents.rs`. The board's is `domain::pages::board::BoardEventSink` (one `BoardChanged` signal), taken by `infra::stores::board_store::Board::new`, adapted in `commands/pages/board.rs`; the terminals' is `domain::pages::terminal::TerminalEventSink` (one `TerminalChanged { id }` signal), taken by `infra::process::terminal::Terminals::new`, adapted in `commands/window/terminal.rs`; the MCP servers' is `domain::agents::mcp::McpEventSink` (one `McpChanged` signal), taken by `services::agents::mcp_servers::McpServers::new`, adapted in `commands/agents/mcp.rs`; the HTTP page's is `domain::pages::http_client::HttpEventSink` (one `HttpChanged` signal), held by `services::pages::http_client::Stands`, adapted in `commands/pages/http.rs`; the Kubernetes page's is `domain::pages::kube_page::KubePageEventSink` (one `KubePageChanged` naming the kubeconfig, context and namespace), held by `services::pages::kube_page::Following`, adapted in `commands/pages/kube_page.rs`. When a service reports more than one kind of thing, use one enum rather than several callbacks. `tauri::async_runtime` used purely as a thread pool (`spawn_blocking`) is fine in `services/` — that's a runtime, not the UI.

Don't pre-build all four layers for something trivial. Introduce a trait boundary when there's a real second implementation (e.g. a test double) or a use-case spanning multiple infra calls — not speculatively.

The AI-agent tool surface lives in `domain/chat/tools/` (tool identity and loop cost in `mod.rs`, the approval gate in `approval.rs`, calls, results, errors and arguments beside them) and `services/agents/ai_tools/` (one module per tool under `tools/`, plus path resolution, argument parsing and previews). It is fully wired: `services::chat::llm_chat` runs the tool-calling loop against it, and the chat panel drives it from the UI. Adding a tool touches more places than one would like, so each is held by the compiler or a test, and the few held by neither only change how a call looks:

| Place | Held by |
|---|---|
| `ToolName` variant and its row in `ToolName::ALL` (`domain/chat/tools/mod.rs`) | test `all_is_complete` (the count) |
| `wire_name`, `loop_weight`, `is_mutating`, `rewind_sees`, `runs_alongside` on `ToolName` | compiler — exhaustive `match`, no wildcard; test `what_runs_alongside_never_writes` |
| `loads_up_front` on `ToolName` — a wildcard on purpose: an unlisted tool, a new one included, waits for `toolSearch` in Agent and Analyst and costs a request nothing until found; list it only if it is needed from the first step or the prompt names it | test `what_waits_for_tool_search_is_these` |
| `ToolCall` / `ToolResult` variants, a module under `services/agents/ai_tools/tools/`, its arm in `dispatch`, its text in `model_text.rs` | compiler |
| its row in `DEFINITIONS` (`tools/mod.rs`) | tests over `ToolName::ALL` there |
| its arm in the string `match` of `services/agents/ai_tools/parse.rs` | test `every_tool_in_all_reaches_its_variant` |
| its redaction in `domain/chat/tool_call_log.rs` | test `every_tool_is_redacted` |
| where it is offered: a mode's set in `domain/chat/conversation_mode.rs`, a role's list in `domain/chat/chat_role.rs` | a deliberate choice; not offered until listed. Analyst and a helper get nothing mutating (test), but for MCP in Analyst: a foreign tool is mutating only because nothing is known about it, an analyst's tracker and wiki live there, and a call goes through the approval gate as in Agent; a Chat role's changes reach only its own place — the Kubernetes role's pinned namespace, the Prototype role's folder, the HTTP stands the API role's environments are open to — and its tests name them |
| `ACCOUNTED` in `src/lib/rewind.ts` | test `every_tools_rewind_flag_matches_the_window` against `rewind_sees` |
| its label and summary in `src/lib/chat/describeTool.ts`, its icon in `components/chat/thread/ChatPanel.tsx` | nobody — without them the call shows its raw name and the default icon |
| `callTool` — the wrapper of `docs/69-tool-call-wrapper.md`: not a `ToolName` | declared in `llm_chat::offer::tool_definitions_for` beside `toolSearch`, unfolded in `domain::chat::call_tool` before any gate, schema, card or log sees it; the wrapper tests in `services/chat/llm_chat/tests/schema.rs` and `domain::chat::call_tool`'s own |

A sixth kind of place, or a list here that neither the compiler nor a test holds, is the contract breaking. A tool the user turns on from the Catalog belongs to a feature: a row in `domain/ui/features.rs`, and `feature: "<id>"` on its page in `components/pages.tsx` (`docs/33-features.md`); the filters and the Catalog read the manifest.

## Errors

- Model failures as data as deep into the stack as possible: `thiserror` enums in `domain/`, not `String`.
- Flatten to `String` (or a small serializable DTO) only inside `commands/`, at the IPC boundary — that's the one place stringly-typed errors are acceptable.
- No `unwrap()`/`expect()` outside of tests and truly-unreachable invariants.

## IPC conventions

- Every `#[tauri::command]` gets a matching typed wrapper in `src/lib/` — components/hooks call the wrapper, never `invoke()` directly.
- New commands must be registered in `generate_handler![]` in `lib.rs` (`main.rs` only calls `run()`). That list is also the app's command manifest: `build.rs` reads it, declares every command to Tauri, and generates `permissions/main-window.toml`, which `capabilities/default.json` gives the main window — so a new command works there with nothing more. Any other window gets only what its capability names: the Markdown viewer (`capabilities/viewer.json`) has its own `allow-viewer-*`. A command for another window is an `allow-<command-with-dashes>` entry in that window's capability; a new plugin/API surface needs its entry in `capabilities/*.json` too. A command that "does nothing" at runtime usually means a missing capability entry, not a missing registration — `architecture.rs` (`a_viewer_window_may_call_only_its_own_commands`) checks the resolved access per window.
- A synchronous `#[tauri::command]` runs on the main thread, so a command that touches SQLite, git, the keychain, the user's files, a process or the network is `async` and does its work through `commands::blocking` (`spawn_blocking` underneath) — otherwise the window freezes while it runs. Plain `fn` is for in-memory state (`chat_cancel`, `workspace_current`) and for reading or writing the app's own small settings file. `architecture.rs` (`a_command_that_waits_on_io_is_async`) holds the list of what counts as slow; a new slow module goes there.

### Keeping the frontend current

The frontend does not poll the backend for state. When backend state changes, the backend says so on a Tauri event, and the frontend reads again — a timer that re-asks is a bug, not a fallback.

- **Tauri's events are the bus.** There is no app-wide bus or dispatcher on top of them: a named channel per source, with one enum per channel (the sink rule above), is what a generic bus would reduce to, minus the types. Today's channels: `chat:turn-event` (`commands/chat/chat_events.rs`), `workspace-index:event` (`commands/workspace/workspace_events.rs`), `workspace-git:changed` (`commands/workspace/git.rs`), `processes:changed` (`commands/window/processes.rs`), `agents:changed` (`commands/agents/agents.rs`), `terminals:changed` (`commands/window/terminal.rs`), `board:changed` (`commands/pages/board.rs`), `features:changed` (`commands/window/features.rs`), `mcp:changed` (`commands/agents/mcp.rs`), `http:changed` (`commands/pages/http.rs`), `kafka:changed` (`commands/pages/kafka.rs`), `updates:changed` (`commands/window/updates.rs`), `kube-page:changed` (`commands/pages/kube_page.rs`). The name is a `pub const` beside the emitter, and a test pins it — the frontend's copy in `src/lib/` is a string.
- **An event names what it is about** — the folder (`root`, the string `workspace_add` returned) or the turn (`turnId`). Events outlive their subject: a sync of the folder just left still reports, and a listener that does not check would apply it to the next one.
- **An event is a signal to re-read, not the new state**, unless the payload is the data itself (a streamed delta). The listener calls the command it already has. This keeps one source of truth, and a lost or coalesced event costs nothing: the next one re-reads everything.
  - The channels that carry state are `workspace-index:event`: a sync's progress is a stream, like a reply's deltas. It holds only because of the order `useIndexStatus` keeps — the snapshot (`workspace_index_status`) is read once the listener is attached, and never overrides what an event said. Read before, a sync ending in between is said by neither, and the badge stays on "Indexing…". And `updates:changed`, whose payload is the update's whole state (`UpdateState`); `useAppUpdate` keeps the same order — it listens, then reads `app_update_status`. A new channel that carries state keeps the same order, or re-reads.
- **A byte stream goes down a `tauri::ipc::Channel`, not an event.** A terminal's output is the data itself and only the tab drawing that terminal wants it, so `terminal_attach` takes a `Channel` and sends raw bytes (they arrive as an `ArrayBuffer`); the tab detaches it on cleanup. `terminals:changed` still says the list changed.
- **Reuse a signal before adding one.** A change to the working tree already arrives as the index's `syncStarted`; `.git` is the one part that watcher leaves out, which is why `workspace-git:changed` exists. A new channel is for a change no existing one reports.
- **Listen only while it matters.** A hook subscribes while its pane is on screen and unsubscribes on cleanup, reading once when it starts listening — what changed while it was hidden is not replayed. `useLiveRead(read, listen, initial, on)` is that shape for a list the backend owns; a view of the open folder listens with `onFolderChanged(root, …)`, which joins the index's `syncStarted` and `workspace-git:changed`.
- **A source that changes fast is throttled where it changes**, not in the listener. A background process writing a line per millisecond is signalled at most once per 100 ms tick (`infra/process/background.rs`, `watch`), so the IPC channel never carries a burst the frontend then has to debounce.
- Wrappers in `src/lib/` own the channel: `onIndexEvent`, `onGitChanged`, `onProcessChanged`, `onAgentChanged`, `onTurnEvent`, `onBoardChanged`, `onFeaturesChanged`, `onTerminalChanged`, `onMcpChanged`, `onHttpChanged`, `onKafkaChanged`, `onFolderChanged` — components and hooks never call `listen()` directly, as with `invoke()`.

A clock that only redraws elapsed time (`ChatPanel`) is not polling.

## Filesystem & git

- Prefer `git2` over shelling out to `git` for programmatic operations (diff, blame, branch listing); shell out only for actions you don't want to reimplement, isolated to one module.
- Validate/canonicalize any path coming from the frontend against the opened repo root before touching it.
- Use `std::path::Path`/`PathBuf` throughout — no manual path string concatenation (the app targets macOS/Windows/Linux).
- In tests, expect a path in the spelling the app uses: `crate::infra::paths::canonicalize_plain` (dunce), never `Path::canonicalize()` — on Windows the latter answers with a `\\?\` UNC prefix, and temp folders under their short name (`RUNNER~1`), neither of which any in-app path carries.
- Settings change through `settings_store::update(|s| …)`, which holds a lock from the read to the write; `save` exists only for tests. A `load` then `save` from two threads loses one of the changes.

## Style

- Design and work with a maintainer's eye: maintainability over cleverness, the hidden couplings and contracts that will break as the codebase evolves, and tests complete enough to catch that breakage.
- Prefer immutable data and explicit, exhaustive error handling (`match` over ignoring `Err`).
- Keep abstractions proportionate to actual need — don't add a layer, trait, or generic parameter for a hypothetical future case.
- Match existing patterns in the file/module you're editing before introducing a new one.
- A `ponytail:` comment marks a deliberate shortcut and names its ceiling and the way past it (a poll where no event exists yet, one lock for a whole file). It is not a bug to fix in passing: change it when the ceiling is actually hit, and move or update the comment with it.

### UI

**Don't use a browser control where the app already draws its own.** The app renders its interactive widgets itself, so a native one arrives with the platform's look — a macOS `<select>` among hand-styled panels reads as something pasted in from another program, and it ignores the theme tokens everything else is built from.

The pattern for a dropdown is a `<button>` trigger plus a `role="listbox"` menu of `role="option"` buttons, dismissed by an outside `pointerdown` or `Escape`. It is written once, in `src/components/ui/Dropdown.tsx` — use that component instead of a second implementation (`Composer`, `Sidebar`, `ChatMenu` and `ToolLog` all do). The same applies to anything else the platform would draw its own way: dialogs go through `src/components/ui/Modal.tsx`, never `alert`/`confirm`.

**A key the app answers to is an entry in `src/lib/shortcuts.ts`.** A window-wide one is handled through `useShortcuts({ id: handler })`; a key local to one component checks `matches(e, id)` instead of spelling out `e.key`. The shortcuts dialog and the menus' hints are drawn from that registry, so a key written anywhere else is one the user is never told about.

**A text the window shows is asked of the catalog, never written in the component.** `t("ui.…")` for a label, a hint, a button, a tooltip; an error the backend names goes through its code (`UiText` in Rust, `errorText` here), not a sentence built where it was checked. `src/locales/{en,ru}.json` hold both languages, and three tests hold the pair: every key is translated, every count has its forms, and `src/__tests__/interfaceLanguage.test.ts` reads the JSX itself — a text node or a `title`/`aria-label`/`placeholder`/`text` literal that never went through `t()` fails it. A word that must stay English (a brand, a key's name, code the user pastes) is added to that test's `STAYS` list with the reason; a word added there to silence a finding is the bug. A count takes a `PluralBase` — the base key and its forms both, or «1 findings» reaches the screen (`docs/65-interface-language.md`).

Colours, spacing and fonts come from the tokens in `src/styles/tokens.css` (`--bg-*`, `--text-*`, `--border`, `--accent`, `--font-ui*`). A literal hex or pixel font size in a component is a bug: it will not follow the user's theme or font-size preference.

**A sheet, and a dialog that carries prose, reads at the sheet's size — and its text names a token.** A `PageSheet` body carries `.text-scale`, so the type scale inside it is the user's text size and not the app's; but that only reaches what names a step. Prose left to inherit takes `font-size` from `.page-sheet-body` (`16px × the text size`), and Markdown's `em` headings (`Markdown.css`) then land a third above everything around them — which is what a document read in such a panel looked like before it was set the way the Catalog's details are. So content sets `--fs-md` for what is read and `--fs-lg` for a heading (`.catalog-detail-text`, `.artifacts-text`, `.meeting-notes`), and the two steps under stay for what is a label — a meta line, an id, a count. A dialog that carries prose outside a sheet gets the same by putting `text-scale` on its body (the install screens, `McpInstall.tsx` and the Catalog's).

A component used from more than one place carries its own styles rather than borrowing a neighbour's — CSS is bundled globally, so borrowing appears to work right up until the neighbour is deleted.

### Tests

**A test waits for the thing, not for the clock.** A loaded runner runs the same code slower, so a wait that assumes "the work has landed by now" is a test that fails on CI and passes on the laptop. It has cost this repository two reds: `services::agents::wake::tests` on the macOS shard (2026-12-10 — the test thread was descheduled past a short sleep and the turn had already started), and `httpPage.test.tsx` with `useFollowBottom.test.tsx` on the Windows shard (2026-12-11) — red on `main` while the same tree was green in the pull request nine seconds earlier.

- **Rust: poll the condition.** A module whose tests wait on a thread keeps an `until(|| …)` beside them — a deadline and a poll interval, not a fixed pause: `services/agents/wake.rs` (5 s, 2 ms), `infra/process/background.rs` (10 s, 20 ms), and the same shape in `infra/process/terminal.rs`, `services/chat/dictation.rs`, `infra/speech/dictation_process.rs`. Each module keeps its own; there is no shared test-util module. A `thread::sleep` or a bare `pause()` belongs to a test whose subject *is* a duration — a timeout, a throttle's tick, a debounce — and even then the duration is handed to the code under test rather than slept out: `send_within(…, Duration::from_millis(300))` in `infra/http/http_client.rs` proves a stand that never answers without waiting a second for it. The one wait that stays a pause is the one asserting *nothing* happened — there is nothing to poll for — so keep it short and let the comment say what it rules out.
- **Frontend: `waitFor` for what the assertion is about.** Wait on the thing asserted, not on the field that changed on the way there: `src/__tests__/httpPage.test.tsx:1176` read the backend's copy of an environment right after the form showed the value, where the line below it already waited on that copy — one `await waitFor` apart, and the test stops depending on the runner. A `setTimeout`/`Bun.sleep` in a test is a statement that this machine is fast enough; `waitFor` is a statement about the code.
- **A test about frames advances the frames.** Where the subject is driven by `requestAnimationFrame` — a spring, a glide, a streamed repaint — the test owns the clock: stub `requestAnimationFrame` and `performance.now` in the file, step 16.67 ms at a time, and the outcome stops depending on the runner's load while the file gets fast. Measured on `src/__tests__/useFollowBottom.test.tsx` (2026-12-11): 42 s of real waits became 3 s, with 30 of its 31 tests unchanged; the one comparing an exact `scrollTop` across a spring needed a tolerance once the frames were the test's. Whole-file fake timers are not that tool: React, CodeMirror and happy-dom schedule through real timers, so faking time everywhere is a far larger change than stubbing the one driver a test follows.

## Commit / PR expectations

- Keep commits scoped to one layer or one concern where practical.
- Run the relevant checks above before marking work done; mention in the summary which checks were run.
- A finished feature adds one list item to `CHANGELOG.md` at the repo root, under `## Unreleased`, newest on top: the date and what the user can now do, e.g. `- 2026-09-26 Add selector for thinking level for providers`. Create the file if it is missing, with a `# Changelog` title and an empty `## Unreleased`. Refactors, tests and internal fixes the user never sees don't get a line.
- Creating a release tag closes the section: rename `## Unreleased` to `## <tag> — <date>` (e.g. `## v0.1.2-alfa — 2026-09-27`), open a new empty `## Unreleased` above it, and commit that before tagging, so the tag holds its own changelog. The tag is annotated: its first line is the release's title (`Kibo Agent 0.4.0-alfa`), the rest a short summary — the release workflow adds that version's CHANGELOG section under it, so it is not copied into the tag by hand.

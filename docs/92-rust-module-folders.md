# Rust-модули src-tauri/src по папкам признаков

План, предложен 2026-12-25. Четыре слоя бэкенда лежат плоскими списками: `commands/` — 40
модулей, `services/` — 49 файлов и 4 папки, `domain/` — 85 файлов и 3 папки, `infra/` — 80
файлов и 3 папки. Найти «всё про HTTP» или «всё про чат» можно только grep'ом; фронт уже
разложен по папкам признаков (#192), бэкенд — нет. Раскладываем файлы каждого слоя по
папкам признаков, не меняя ни поведения, ни имён команд, ни содержимого модулей.

## Что уже есть

- Папки-модули в репозитории уже есть и они настоящие сегменты пути: `domain/tools/`,
  `domain/tool_schema/`, `domain/prototype/`, `services/ai_tools/`, `services/llm_chat/`,
  `services/kube_page/`, `infra/llm_providers/`, `infra/prototype_export/`. Прецедента
  `pub use`-фасадов в `mod.rs` слоёв нет (0 во всех четырёх).
- `architecture.rs` ходит по слоям рекурсивно (`sources(dir)`), поэтому подпапки ему не
  мешают; пути файлов он держит только в двух исключениях (`domain/background.rs`,
  `services/ai_tools/tools/git.rs`). Списки `SLOW`/`SLOW_HELPERS` матчат текст вызова
  (`chat_store::`, `kube_page::`), а не путь модуля — переезд их не трогает.
- Связи путей: 1521 строка `use crate::…`, ~660 `super::…` внутри слоёв, 61 вложенное
  use-дерево `use crate::<слой>::{…}`; `generate_handler![]` в `lib.rs` именует команды
  путём `commands::<модуль>::<fn>`; `build.rs` читает этот список и генерирует permissions.
- `include_str!`/`include_bytes!` (~25 мест) резолвятся от положения файла: ассеты лежат
  рядом (`domain/agent_prompt*.md`, `infra/postman_prelude.js`, `infra/prototype_frame.js`,
  `infra/testdata/`, `infra/prototype_export/player.*`) или через `../../../src/lib/*.json`.
- Указатели на Rust-пути вне кода: `AGENTS.md` (8), `CLAUDE.md` (16), ~200 в `docs/*.md`,
  комментарий в `scripts/tauri.ts`, пути в `src-tauri/bench/search-queries.json` (часть уже
  устарела сама по себе — `commands/project.rs` не существует).
- Фронт держит Rust-пути только комментарием (`architecture.test.ts`) — переписывать нечего.

## Решения

### 1. Папка — сегмент пути модуля, пути переписываются

Как во фронте (#192) и как существующие папки бэкенда: `services/http_client.rs` →
`services/pages/http_client.rs`, и все обращения становятся `crate::services::pages::http_client`.
Один модуль — один путь; компилятор держит каждую перепись.

Отвергнуто: **фасад** (`pub use` в `mod.rs` слоя, старые пути живут) — два пути на модуль и
новый для репозитория приём; **`#[path]`-манифест** (папки только физические, пространство
модулей плоское) — меньше диффа, но папка перестаёт быть модулем вопреки существующим
папкам слоя.

### 2. Перепись — скриптом, ведомым компилятором

Карта «старый путь → новый» одна на слой; скрипт переписывает `crate::<слой>::<модуль>`,
`super::<модуль>` в переезжающих файлах (super плоского файла — корень слоя), вложенные
use-деревья раскрывает по листьям, и `commands::<модуль>` в `generate_handler!`. Затем
`cargo check` — оставшиеся ошибки правятся по его спискам, как tsc-цикл в #193. Содержимое
модулей не меняется: только пути и `mod.rs`.

### 3. Ассеты едут с модулем

`include_str!` остаётся относительным: `testdata/`, `postman_prelude.js`,
`prototype_frame.js`, `agent_prompt*.md` переезжают в папку своего модуля (или общего
признака), ссылки `../../../src/lib/*.json` получают ещё один `../`. Файлы, которые читают
ассет из соседней папки (`prototype_export/canvas.rs` → `../prototype_frame.js`), сохраняют
отношение после переезда обеих сторон.

### 4. Мутаций нет, страховка — компилятор и полный прогон

Чистый перенос: новых правил нет (прецеденты #192, #193). Каждый этап закрывается
`cargo check` + полным `cargo test` (≈3800 тестов, включая architecture.rs) и `bun test`
(фронт не тронут, но страховка дешёвая). Ревью сабагентом с чистым контекстом — один раз по
всему диффу переноса: сверка «содержимое не изменилось» и полнота карты.

### 5. Карта групп

Имена папок зеркалят фронт, где признак тот же (`chat`, `workspace`, `agents`, `pages`,
`settings`, `window`, `ui`); где у бэкенда свой разрез — свои имена (`index`, `bench`,
`stores`, `git`, `http`, `speech`, `process`, `llm`).

**commands/** (40): `chat/` approval, chat, chat_events, chat_history, images, plain_chat,
rewind, slash_commands, tool_log · `workspace/` files, folder_trust, git, pull_requests,
workspace, workspace_events · `agents/` agent_state, agents, artifacts, dictation, hooks,
mcp, meeting, prototype, skills, wake · `pages/` board, http, kafka, kube_page, mongo ·
`window/` catalog, features, keyboard_layout, logs, metrics, processes, settings, terminal,
updates, viewer.

**services/** (49+4): `chat/` chat_model, chat_move, chat_recovery, chat_title,
context_compaction, dictation, image_sanitize, llm_chat/, llm_session, plain_chat, rewind,
turn_setup · `agents/` ai_tools/, mcp_questions, mcp_servers, project_rules, skills, wake ·
`index/` chunk_text, code_search, embedding_index, index_sync, repo_index, search_rerank,
workspace_index · `pages/` app_update, artifacts, catalog, features, http_client,
http_draft, kafka, kube_changes, kube_page/, kubeconfigs, meeting_notes, mongo,
prototype_assets, prototype_canvas, prototype_versions, provider_meter, pull_requests,
web_search · `workspace/` commit_message, folder_open, folder_trust, text_diff ·
`bench/` agent_bench/, api_bench, kube_bench, search_bench.

**domain/** (85+3): `chat/` call_tool, chat_export, chat_frozen, chat_record, chat_role,
command_exec, command_risk, compaction, conversation_mode, dictation, file_change,
file_write, flexible_args, image, loop_guard, next_prompt, result_clearing, review, rewind,
runs, slash_commands, tool_call_log, tool_schema/, tool_schema.rs, tools/, turn,
turn_journal, voices · `agents/` agents, agent_prompt.md, agent_prompt_original.md,
agent_prompt_variant_2.md, explore_answer, hooks, mcp, prompt, project_rules, skills, wake ·
`workspace/` chunk_index, code_search, code_host, commit_message, embeddings, file_tree,
git_branches, git_changes, repo_index, search_query, workspace, workspace_index ·
`pages/` artifacts, background, board, http_auth, http_client, http_draft, http_scripts,
kafka, kube, kube_page, kube_probe, kube_view, meeting, mongo, postman, prototype/,
prototype.rs, recording, runbooks, terminal, web_search · `llm/` llm, llm_retry,
provider_balance, provider_meter, request_marker · `ui/` app_log, backend_log, catalog,
features, frontend_log, keyboard_layout, log_text, metrics, settings, ui_error, ui_text,
updates, viewer.

**infra/** (80+3): `stores/` board_store, catalog_store, chat_store, code_host_store,
command_output_store, daily_metrics, file_history, index_store, log_store, master_key,
next_prompt_log, open_folders, recent_workspaces, run_store, runbooks_store, secret_store,
settings_store, skills_store, slash_commands_store, tool_call_log · `git/` bitbucket_client,
file_tree, file_watcher, file_write, git_aliases, git_branches, git_changes, git_cli,
git_head, git_history, repository_identity, workspace_scanner · `http/` http_agent,
http_certs, http_client, http_collections, http_cookies, http_env_store, postman_dynamic,
postman_sandbox, postman_prelude.js, testdata/ · `kafka/` kafka_client, kafka_store,
kafka_waiters · `kube/` kube_changes, kube_client · `mongo/` mongo_client, mongo_store ·
`mcp/` mcp_config, mcp_http, mcp_rmcp, mcp_stdio · `prototype/` jsx_modules,
prototype_export/, prototype_export.rs, prototype_frame.js, prototype_pointer.js,
prototype_protocol, prototype_store · `speech/` dictation_process, meeting_audio,
meeting_process, meeting_recorder, meeting_store, microphone, recording_access, speech,
voices_store · `process/` background, hooks, login_path, process_runner, shells, terminal ·
`llm/` catalog_http, compact_unigram, deepseek_web, language_indexers, llm_credentials_store,
llm_debug_log, llm_providers/, local_embeddings, tavily · в корне остаются app_dir, paths,
keyboard_layout, open_web, updater (общие для окна и приложения, не признак).

## Нарезка

- **RF-1. commands/.** Карта слоя, `mod.rs`, перепись путей и `generate_handler!`,
  исключения architecture.rs если тронуты. Проверки: cargo check, cargo test, bun test.
- **RF-2. services/.** То же; `SLOW`-тексты не меняются (матч по имени вызова).
- **RF-3. domain/.** То же + переезд `agent_prompt*.md` и `tool_schema/`, `tools/`,
  `prototype/` как сегментов.
- **RF-4. infra/.** То же + ассеты и `testdata/`; ссылки `../../../src/lib/*.json`.
- **RF-5. Указатели.** AGENTS.md, CLAUDE.md, docs/*.md, scripts/tauri.ts,
  search-queries.json (только пути, которые переехали); статус плана, docs/README.md.
  CHANGELOG не получает строки: рефакторинг, не видимый пользователю.

Каждый этап — свой коммит; ревью сабагентом — по всему диффу после RF-4, до RF-5.

## Риски

- Перепись путей задевает почти каждый .rs: дифф большой, но механический; сверка
  «содержимое модулей не изменилось» — ревью и `git diff -M` (rename detection).
- `super::` в переезжающих файлах меняет смысл — скрипт переводит его в абсолютный
  `crate::<слой>::…` по карте; вложенные use-деревья раскрываются по листьям.
- Устаревшие пути в search-queries.json существовали до переноса — чиним только свои.

## Открытые вопросы

- Карта групп (решение 5): имена папок и принадлежность каждого файла — утвердить или поправить.
  Рекомендация: как в карте; спорные места — `dictation`/`voices` в chat (голос композера),
  `meeting_*` в pages/speech, `bench/` отдельной папкой services.

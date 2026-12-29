# Agent без открытой папки: каталог `<app_dir>/agent-chats/<chat_id>`

Сделано AF-1…AF-5 (2026-12-29; без ручной проверки в запущенном окне — см. AF-5 и PR). Режим Agent работает без выбора папки проекта: чат
получает постоянный рабочий каталог `<app_dir>/agent-chats/<chat_id>` (обычно
`~/.kibo/agent-chats/<chat_id>`), файловые инструменты ограничены им через
существующий `ToolScope`, чат виден в секции сайдбара «Без папки» и переживает
перезапуск. Открытые папки проектов не нужны, не закрываются и не смешиваются с
режимом Chat.

Кода в документе нет — только решения. Нарезка — этапы AF-1…AF-5 (статус каждого
отмечается здесь и в строке `docs/README.md` по мере завершения).

## Что уже есть

- Папка на чат вне workspace — роль Prototype: `infra/prototype/prototype_store.rs`
  (валидация `chat_id` как одного простого сегмента, `remove`, тесты), сборка
  `ToolScope` над ней в `run_in_chat` (`services/chat/turn_setup.rs`).
- `infra/app_dir.rs` — `app_dir::ensure()` учитывает `KIBO_APP_DIR` (`~/.kibo-dev`
  у второго dev-экземпляра `bun run tauri dev second`), ставит `0o700` и
  подменяется в тестах через `with_app_dir`.
- Привязка хода к своей папке (F-8): `AgentState::chat_workspace_in`/`chat_workspace`
  (`commands/agents/agent_state.rs:486`), `session.home` (`pinned_home`, `unsaved_home`),
  `running_root` по `chat_id`. Через них уже работают `chat_preview` (`chat.rs:247`),
  `chat_compact`/`chat_context_usage` (`chat.rs:300,375`), Rewind
  (`commands/chat/rewind.rs:30` — `state.chat_workspace(agent_chat_id)`), `chat_resume`
  и `wake` (`commands/agents/wake.rs:96`). Их интерфейсы и фронтенд-вызовы менять не нужно.
- `chat_store` хранит путь записи в колонке `chats.workspace` (миграция схемы БД не
  нужна), а `GroupList::of_workspace` для непустого пути возвращает `Projects`
  (ключ `"*"`) — то же множество групп, которое `App` в режиме Agent уже передаёт
  в `Sidebar` (`useChatGroups("projects")`).
- `plain_chat::delete_chat` (`services/chat/plain_chat.rs:70`) уже выполняет
  `processes.stop_chat(id)` → удаление записи → `prototype_store::remove(id)`
  (последний шаг best-effort с `eprintln!`). Обёртка `chat_delete` перед этим зовёт
  `cleanup_worktree`, который при `worktree_base = None` сразу выходит.
- `Processes::for_chat` + `stop_chat` изолируют фоновые процессы чата;
  `AgentState.allowed` живёт в памяти по `root`; `settings.approval.set_auto`
  ключуется парой `(chat, folder)`; `Composer` уже отключает `Full` при
  `folderOpen == false` (`Composer.tsx:629`, локализованная подсказка `needs_folder`).
- Показ папки в Finder через `tauri_plugin_opener::reveal_item_in_dir` из команды
  уже используется в `commands/agents/prototype.rs:25` (`prototype_reveal`).
- Секции сайдбара (`Sidebar.tsx`): `ChatSection` и `SectionList` завязывают шапку,
  кнопку «+», сворачивание и ключ элемента на `path !== null`; активность шапки
  папки — `section.path === activeFolder`, а верхний рейл проектов `ProjectRail`
  подсвечивает плитку по `path === activeFolder` (`ProjectRail.tsx:44`).

## Решения

1. **Реальный `PathBuf` и `ToolScope` вместо `Option` и `NO_FOLDER`.**
   `FolderTurn.workspace: &Path`, `Place::Folder` и `ToolScope` не меняют форму.
   Канонический путь (`canonicalize_plain`, без UNC-префиксов `\\?\` на Windows)
   папки сессии пишется в существующее `chats.workspace`.
   Отвергнуты: `Option` в scope (ослабляет границу файловых инструментов и тянет
   `Option` во все ресурсы), `NO_FOLDER = ""` (зарезервирован за режимом Chat и
   уводит в `GroupList::Chat`), `/tmp` (системная очистка ~3 дней на macOS и симлинк
   `/tmp` ↔ `/private/tmp`), общий `cwd` на все сессии (склеивает `running_root` и
   память) или `~` (даёт `delete`/`editFile` по всему дому пользователя).

2. **Хранение папок (`infra/stores/agent_chat_dir.rs`, новый модуль + экспорт в `infra/stores/mod.rs`):**
   - `root_dir()` — созданный и канонизированный через `canonicalize_plain`
     `app_dir::ensure()?.join("agent-chats")` (сравнения родителя не ломаются,
     даже если `~/.kibo` — симлинк).
   - `ensure(chat_id)` — валидация `chat_id` как одного простого сегмента (правило
     `prototype_store::chat_dir`: непустой, не `.`/`..`, без `/` и `\`, разумный
     предел длины), `create_dir_all`, явное выставление `0o700` на Unix и папке
     сессии, и `root_dir` (дефолтный umask даёт `0755` — недостаточно), возврат
     `canonicalize_plain`.
   - `is_session_dir(path)` — для уже канонического пути: `path.parent() == root_dir()`
     и имя последнего сегмента — валидный `chat_id`. Реестр `open` не используется.
     Симлинк наружу из папки `agent-chats` не пройдёт: сравнивается канонический путь.
   - `remove(chat_id)` — удаляет строго `<root_dir>/<проверенный chat_id>`; строка
     `record.workspace` никогда не используется как путь удаления.
   - Папка создаётся лениво при первом ходе — просто открытый и брошенный черновик
     пустой папки на диске не оставляет. Ошибки моделируются `thiserror` в `domain/`
     (`WorkspaceError`), превращаются в строку/`UiError` только в `commands/`.

3. **Разрешение cwd (`agent_state.rs`, `chat.rs`, `chat_history.rs`).**
   `chat_start` и `chat_save` получают параметр `folderless: bool` и передают его в
   `AgentState::chat_workspace_in(chat_id, typed_in, folderless)`:
   - **Сохранённый чат:** источник истины — `record.workspace` (канонизация и
     `is_dir()` как сейчас). Если путь — `is_session_dir`, а папка стёрта снаружи,
     она пересоздаётся через `ensure(chat_id)` (чат открывается и продолжает работать,
     файлы внутри при этом не восстанавливаются). Присланный окном `folderless`
     существующий чат никогда не переносит.
   - **Несохранённый при `folderless == true`:** допустим только `typed_in: None`
     (иначе ошибка `WorkspaceError` — противоречивые аргументы отклоняются, а не
     выбирается один молча). Берётся `pinned_home`, если это `is_session_dir`, иначе
     `ensure(chat_id)`. `self.workspace()` (активная открытая папка проекта) не
     читается вообще: если окно открыло проект посреди отправки первого сообщения,
     ход всё равно идёт в свою папку сессии.
   - **Несохранённый при `folderless == false`:** прежняя логика без изменений
     (`pinned_home` по `is_open`, `require_open(typed_in)`, иначе `self.workspace()`).
   - `session.home` по-прежнему фиксируется первым ходом через `get_or_insert_with`.
   - **Важное следствие для несохранённых вызовов:** в ветке `Some(home)` внутри
     `chat_workspace_in` и в `unsaved_home` условие расширяется до
     `self.is_open(&home) || agent_chat_dir::is_session_dir(&home)`. Тогда несохранённый
     чат между первым `chat_start` и первым `chat_save` (когда записи в `chats` ещё
     нет) находит свою папку во всех командах, которые ходят через `chat_workspace` /
     `chat_prompt_workspace` (`chat_preview`, `chat_compact`, `chat_context_usage`,
     Rewind, проверки приостановленного хода).

4. **Допуск хода без ослабления F-8 (`agent_state.rs`, `chat.rs:178,223`, `wake.rs:105`).**
   Новый метод `AgentState::ensure_turn_root(&self, root: &Path) -> Result<(), UiError>`
   разрешает `self.is_open(root) || agent_chat_dir::is_session_dir(root)` (иначе
   `WorkspaceError::NotOpenForChat`). Он заменяет вызов `still_open` ровно в трёх местах:
   - `chat_start` (`commands/chat/chat.rs:178`);
   - `chat_resume` (`chat.rs:223`, с прежним возвратом `paused` карточки при отказе);
   - `AppWake::prepare` (`commands/agents/wake.rs:105`).
   `still_open`, `require_open` и `ui_workspace` не меняются: терминалы
   (`commands/window/terminal.rs:59`) и все UI-команды файлов/гита по-прежнему требуют
   открытую папку. Папка сессии **никогда не регистрируется** в `open`, не пишется в
   `workspaces.json` и не возвращается `workspaces_list` — закрытие других папок и
   `workspaces_restore` её не касаются.

5. **Ресурсы хода: один общий MCP-пул, отсутствие индекса (`turn_setup.rs`, `chat.rs`).**
   - **Общий ключ MCP-пула — `agent_chat_dir::root_dir()`** (`<app_dir>/agent-chats`)
     для всех folderless-сессий. Пул `McpServers` живёт под ключом `cwd` и останавливается
     через `stop(cwd)` при закрытии папки в сайдбаре. У папок сессий такого события нет:
     пул на каждый `session_dir` оставил бы по набору MCP-процессов на каждый чат до
     конца жизни приложения. Один общий ключ даёт один пул на все безпапочные чаты —
     его живут до выхода приложения (как пул папки, которую не закрыли).
   - Чтобы живой ход и замер контекста видели одинаковый набор MCP-инструментов,
     хелпер `mcp_root_for(workspace)` (для `is_session_dir` возвращает `root_dir()`,
     иначе сам `workspace`) используется и в `mcp_for_turn` (`turn_setup.rs:219`),
     и в `next_folder_frame` (`servers.running(...)`, строка 351).
   - **Индекс не открывается:** в `chat.rs::run_off_the_event_loop` для session-путей
     `FolderHandles.search` ставится `None` (`searcher_of` не вызывается — иначе
     `WorkspaceIndex::searcher` открыл бы индекс и файловый вотчер на служебном
     каталоге). `semanticSearch` в этом режиме возвращает штатный инструментальный
     ответ «поисковый индекс недоступен», и модель переходит на `grep`/`listFiles`.
   - Процессы запускаются через `Processes::for_chat(chat_id, session_root)`:
     видны этому чату и гасятся в `stop_chat` при его удалении. `terminals_of`
     получает `session_root` — `readTerminal` видит пустой список шеллов
     (пользовательские терминалы живут только в открытых папках; команды идут через
     `runCommand`). Правило «закрытие папки гасит её процессы» (F-8.4) не нарушается.

6. **Промпт и frozen snapshot: признак `scratch`, обычный промпт неизменен.**
   - В `FrozenFolder` (`domain/chat/chat_frozen.rs`) добавляется поле
     `#[serde(default)] pub scratch: bool` (старые записи читаются с `false`, версия
     схемы не бампается — по правилу комментария в `chat_record.rs`). В `TurnContext`
     (`domain/agents/prompt.rs`) — `scratch: bool`.
   - Для `scratch == true` `folder_block` пишет «Working folder (this chat's scratch
     folder, not an open project)» вместо «Open folder»: пути инструментов относительны
     этой папке; это рабочая папка текущего чата внутри данных приложения, подходящая
     для скриптов и временных файлов; итоговые файлы (отчёты, экспорты, скачанное)
     сохраняются туда, куда попросил пользователь (при предложении пути вне рабочей
     папки запись идёт через `runCommand` с approval); в папке нет ни git-репозитория
     (если пользователь сам его не инициализировал), ни индекса `semanticSearch`.
   - Признак `scratch` вычисляется слоем `services/` по `is_session_dir` — в
     `run_in_folder`/`frozen_for` и `next_folder_frame` (`turn_setup.rs`), в
     `turn_context` (`services/chat/llm_chat/round.rs`) и при построении блока в
     `notes.rs`. Слой `domain/` к `infra::app_dir` не обращается (проверяет `architecture.rs`).
   - `FrozenFolder.workspace` и `TurnContext.workspace` содержат путь папки сессии,
     который совпадает с `scope.root()` — `notes.rs` не считает это переездом и не
     вставляет move-заметку. Переданный при чтении из `frozen` флаг `scratch` совпадает
     с тем, что был записан на первом ходе.
   - Для обычных папок текст `folder_block` остаётся **байт-в-байт прежним** — это
     охраняется существующим тестом `the_place_in_the_prompt_is_the_folder_block` и
     тестами frozen-префикса. Поэтому прогон живого `agent_bench` не обязателен.

7. **Approval: Ask/Auto работают, Full выключен, `allow_always` — в памяти на сессию приложения.**
   - `approval_set_mode` и `approval_restore` (`commands/chat/approval.rs`) получают
     `folderless: bool` и передают его в `set_approval_mode`/`restore_approval_mode`
     → `auto_folder` → `chat_workspace_in`. Без этого переключение Auto **до первого
     хода** несохранённого безпапочного чата записалось бы под путь открытого проекта
     (попав в чужую память разрешений) или упало бы с `NoFolderOpen`. Значение Auto
     хранится в `settings.approval` по паре `(chat_id, session_root)` — отдельно для
     каждого безпапочного чата. На фронтенде `folderless` пробрасывается через
     `setApprovalMode`/`restoreApprovalMode` (`src/lib/chat/chat.ts`) и параметр
     `useApprovalMemory`, где зависимостью эффекта восстановления остаётся и `folder`
     (для безпапочного чата — `null`).
   - **Full access** остаётся недоступным штатной логикой: `Composer` получает
     `folderOpen = !currentFolderless && workspace.path !== null` (пункт Full disabled
     с уже существующей подсказкой), а `grant_full_access` и отказ `Full` в
     `approval_set_mode` не меняются.
   - **`allow_always` («Всегда разрешать» на карточке):** `AgentState::allow_always`
     допускает также `agent_chat_dir::is_session_dir(root)`, чтобы существующая
     кнопка в карточке approval не падала с `NotOpen`. Ответ хранится в
     `self.allowed[session_root]` в памяти процесса: не сбрасывается закрытием чужой
     папки и пропадает при выходе из приложения. См. открытый вопрос 1.
   - `AgentState::forget_session_dir(&root)` удаляет записи этой папки из `allowed` и
     `full_access` — вызывается при удалении чата.

8. **Запрет переезда и worktree.**
   `chat_move_to_worktree` (проверка в команде `chat_history.rs:206` перед вызовом
   сервиса или в `services/chat/chat_move.rs`) отклоняет `is_session_dir` ошибкой до
   обращения к git. Иначе пользовательский `git init` внутри scratch-папки позволил бы
   перенести её в worktree и вывести `workspace` записи из-под контроля `agent-chats`.
   Перенос несохранённого чата по активной папке окна (`unsaved_home`) его не задевает,
   так как `session.home` указывает в `agent-chats`.

9. **Список чатов и сайдбар.**
   - **Команда и выборка (`chat_store.rs`, `chat_history.rs`, `lib.rs`, `savedChats.ts`):**
     новая команда `chat_list_folderless` **без параметра пути** (не передаём sentinel
     через `chat_list`/`require_open`), `async` с работой в `commands::blocking`
     (проверяется `architecture.rs`), зарегистрирована в `generate_handler![]` в
     `src-tauri/src/lib.rs` (права главного окна сгенерирует `build.rs`, правки
     `capabilities/` не требуются). `chat_store::list_folderless` фильтрует через
     `substr(workspace, 1, ?len) = ?prefix` (не `LIKE`, чтобы `%` и `_` в пути
     `app_dir` не стали SQL-шаблоном) и требует, чтобы в оставшемся хвосте пути не было
     `/` и `\` (только прямые дети `agent-chats`), с тем же `ORDER BY`
     (`pinned DESC, group_id IS NULL, updated_at DESC, id`) и `schema_version <=
     CHAT_SCHEMA_VERSION`, что у обычного списка; для них выполняется
     `rename_summary_titles`. Обёртка `listFolderlessChats()` живёт в
     `src/lib/chat/savedChats.ts`. Новых каналов Tauri-событий не вводится — список
     обновляется по тем же сигналам (`onSaved`), что и списки папок.
   - **Секция (`ChatSection` и `Sidebar.tsx`):** у `ChatSection` добавляется
     `folderless?: boolean`, наша секция — `{ path: null, folderless: true, chats }`.
     Голый второй `path: null` использовать нельзя: совпадут React `key` и ключ
     сворачивания в `localStorage`, а смысл `path: null` уже отдан режиму Chat.
     Секция ставится **последней в `sections` — ниже всех открытых проектов**
     (открытые проекты не сдвигаются вниз, а если папок не открыто, она остаётся
     единственной и видна первой). В `Sidebar` для неё:
     - `key = "folderless"`, отдельный ключ хранения сворачивания
       `"kibo-folder-folded-folderless"`, но поведение сворачивания то же, что у папок;
     - шапка использует существующий класс `.chat-workspace-head` и те же стили
       (шеврон, `font-weight: 600`, `var(--text-dim)`), с названием
       `t("ui.shell.folderless_chats")` («Без папки» / «No folder»), без пути в
       `title`, с кнопкой «+» (`onNewFolderlessChat`), но **без** меню `⋮`,
       закрытия папки и пунктов про worktree;
     - `active` её шапки — наличие `activeChat` среди `section.chats` (подсвечивается
       тот же `.chat-workspace-head.active`, что у открытой папки);
     - `onMoveUp`/`onMoveDown` папочных секций вычисляются по соседним папочным
       секциям (с `path !== null`), а не по индексу `i` общего `sections.map` — иначе
       дополнительная секция в конце сдвинула бы условия границ и порядок FO-1;
     - при поиске (`wanted`) folderless-секция без совпадений возвращает `null`
       (скрывает шапку так же, как папки), а блок «ничего не найдено»
       (`Sidebar.tsx:535`) ищет совпадения и в ней, а не требует `every(path !== null)`.
     - Верхние пользовательские группы чатов (`ChatFolders`) работают без изменений:
       группа берётся из общего множества `projects` (`GroupList::of_workspace` для
       session-пути возвращает именно `Projects`).
   - **Верхний рейл проектов `ProjectRail` и подсветка проекта при открытом folderless чате:**
     в `ProjectRail` рядом с реальными открытыми проектами (инициалы, индикаторы
     `running`/`awaitingApproval`, кнопка добавления папки) после проектов стоит
     плитка «Без папки»: иконка `Folder`, имя `ui.shell.folderless_chats`, индикатор
     активности безпапочных чатов и «+» (новый безпапочный чат). Плитка видна, когда
     есть безпапочные чаты или открыт безпапочный чат/черновик, и светится
     (`aria-pressed`) по флагу `folderlessActive` (`agentMode && currentFolderless`
     из `App.tsx`); клик по активной открывает историю, по неактивной — выбирает
     первый неархивный безпапочный чат (или создаёт новый). В `Sidebar` и в `ProjectRail`
     из `App.tsx` передаётся `activeFolder = agentMode ? shownWorkspacePath : null`
     (а не голый `workspace.path`). Поэтому, когда открыт чат «Без папки», ни шапка
     открытого проекта в списке, ни его плитка в верхнем `ProjectRail` **не светятся
     как активные** (вместо них светится плитка «Без папки»), хотя сам проект остаётся
     открытым в фоне со всеми своими чатами и статусами. Как только пользователь кликает
     любой чат внутри папки проекта, `shownWorkspacePath` снова равен её пути и
     подсветка возвращается к проекту.
   - **Данные в `useChatHistory` и выбор чата:** хук читает `folderlessChats` внутри
     общего `refresh()` (с существующей защитой от устаревших ответов) и отдаёт
     `folderlessChats`, `folderlessIds: Set<string>` и прежний `folderOf`, который
     для id из `folderlessIds` возвращает `null`. Поэтому `turnsIn` не приписывает
     безпапочные ходы открытому проекту, а `selectChat` не видит folder-пути. В
     `useChatRouting` `selectChat` для id из `folderlessIds` вызывает `agent.open(id)`
     без `workspace.open` и **не закрывает** активную папку проекта — её фоновые
     процессы и идущие ходы продолжают работать.
   - **Никаких session-путей в `require_open` с фронтенда:** в `App.tsx` вычисляются
     `currentFolderless` и `shownWorkspacePath = currentFolderless ? null : workspace.path`.
     Именно `shownWorkspacePath` передаётся в `FolderTab` (`path`), `useGitBranch`,
     `useWorktreeOf`, `useChangeTotals`, `usePullRequest` и правые панели папки
     (Files/Changes/Overview). Панели и ветка не показывают чужой открытый проект
     рядом с безпапочным чатом и не посылают session-путь в `require_open`. Чтобы
     пользователь мог добраться до созданных файлов, у начатого безпапочного чата
     есть кнопка «Открыть рабочую папку»: она вызывает новую команду
     `chat_reveal_folder(chat_id)` (без пути от окна — бэкенд сам берёт
     `chat_workspace(id)`, проверяет `is_session_dir` и вызывает `reveal_item_in_dir`;
     регистрация в `lib.rs`, обёртка `revealFolderlessChat` в `savedChats.ts`).

   Как это выглядит для открытого проекта при развёрнутой истории чатов (`History`):

   ```text
   Боковое меню (режим Agent)
   ┌─────────────────────────────────────────┐
   │ [Agent] [Chat]                          │
   │ Страницы …                              │
   │ ПРОЕКТЫ                                 │
   │ [KB] [квадратик другого проекта] [+]     │ ← ProjectRail: только реальные папки
   │ ─────────────────────────────────────── │   как сегодня («Без папки» тут нет)
   │ Папки чатов (группы)                    │ ← ChatFolders: общие для всех,
   │   Слои группы / закреплённые            │   можно складывать чаты и безпапочных
   │                                         │
   │ > kibo-agent                   [+] [⋮]  │ ← открытый проект: шапка, его чаты,
   │     Название чата проекта               │   меню ⋮ и + ровно как сейчас
   │ > other-service                [+] [⋮]  │   шапка светлая только если открыт
   │     …                                   │   чат из этой папки
   │                                         │
   │ > Без папки                    [+]      │ ← новая секция ниже проектов, без ⋮,
   │     Посчитать отчёт по CSV              │   сворачивается по шеврону; её шапка
   │   • Разобрать лог выгрузки (открыт)      │   подсвечена только при выборе её чата
   └─────────────────────────────────────────┘
   ```
   Если пользователь закрыл все папки проектов (`workspace.folders` пуст), секция
   «Без папки» остаётся одна и стоит на месте списка проектов. Кнопка `+` в шапке
   страницы/истории и общее «новое сообщение» в режиме Agent без открытой папки теперь
   тоже ведут в чат без папки, а не в принудительный выбор каталога (см. п. 10).

10. **Фронтенд-черновик и отправка (`useAgentTurn.ts`, `useChatRouting.ts`, `FolderTab.tsx`, локали).**
    - В `Session` добавляется поле `folderless: boolean` — рядом с существующим
      `folder`. Для нового чата оно фиксируется один раз из пропа хука `folderless` по
      тому же образцу, что `if (session.chatId === null) session.folder ??= folderRef.current`,
      и передаётся во все `startChat` и `saveChat` вместе с `workspace: session.folderless ? null : session.folder`.
      Изменение пропа (например, открытие папки проекта посреди идущего первого хода)
      уже начатый чат не переориентирует. Операция `branch` (ветка разговора) копирует
      `folderless` из родительской сессии и ставит `folder: null`: новый чат-ветка
      получает собственную папку `agent-chats/<новый chat_id>` на первом ходе — не
      папку открытого проекта и не общую папку с родителем.
    - В `useChatRouting` хранится `folderlessDraft` (новый несохранённый черновик
      без папки) и действие `newFolderlessChat` (для «+» секции: сбрасывает открытый
      чат через `agent.reset()`/новый черновик и ставит `folderlessDraft = true`).
      Обычный `newChat()` и `selectChat()` сбрасывают `folderlessDraft` в `false`.
    - **В `send` убирается принудительное** `if (!workspace.path && !(await workspace.pick()))`:
      - чат уже folderless (открытый чат из `folderlessIds` или `folderlessDraft`) →
        отправка с `folderless: true`, `workspace: null`;
      - новый несохранённый черновик и сейчас не открыта ни одна папка (`workspace.path === null`)
        → отправка сразу в folderless-режиме без окна выбора каталога;
      - новый черновик при открытой папке проекта и `folderlessDraft == false` →
        обычная отправка в эту папку (`folderless: false`, `workspace = session.folder`).
      Выбрать папку заранее по-прежнему можно кнопкой выбора папки в `FolderTab`.
    - `FolderTab` получает пропы `folderless?: boolean` и `onPickFolderless`:
      до первого сообщения в меню выбора есть пункт «Без папки» (ставит
      `folderlessDraft = true`, не закрывая открытую папку проекта в фоне); при
      `folderless && folderFixed` дропдаун заблокирован (`locked`) и показывает
      локализованную метку «Без папки» — иллюзии переезда нет. Прежнее поведение для
      папочного чата, потерявшего папку (`path: null, folderFixed: true` при
      `folderless` ложном), сохраняется: такой чат по-прежнему может выбрать новую папку.
      Все подписи и подсказки берутся через `t()` из `src/locales/en.json` и `ru.json`
      (проверяется `interfaceLanguage.test.ts`), новых цветов или пиксельных шрифтов —
      только существующие токены.

11. **Удаление папки (`plain_chat.rs::delete_chat`, `chat_history.rs::chat_delete`).**
    В `services::chat::plain_chat::delete_chat` рядом с `prototype_store::remove(id)`
    вызывается `agent_chat_dir::remove(id)`:
    - Порядок уже безопасный: первой строкой `delete_chat` выполняет
      `processes.stop_chat(id)` — фоновые процессы чата останавливаются и не держат
      удаляемый каталог как `cwd`. Затем удаляется запись чата и вызывается `remove`.
    - Путь удаления строится только из проверенного `chat_id` и `root_dir()`. Даже
      повреждённая или подменённая строка `workspace` в удалённой записи не приведёт
      к удалению чужой директории (например, папки проекта).
    - Ошибка удаления папки на ФС логируется через `eprintln!` и не возвращается как
      сбой команды — запись чата уже удалена, неудаляемого чата-«зомби» в списке не
      остаётся (тот же паттерн, что у соседнего `forget_drafts_of`).
    - Папка удаляется **только** при удалении чата (`chat_delete`), но не при
      архивации чата, выходе из приложения, закрытии папок проектов или переключении
      между чатами. В `commands/chat/chat_history.rs::chat_delete` дополнительно
      вызывается `state.forget_session_dir` для session-пути записи (сброс `allowed`
      и `full_access`). `cleanup_worktree` не меняется: `worktree_base` у такого чата
      всегда `None`, поэтому работа начинается с его быстрого возврата.

## Инварианты F-8

| Инвариант | Как соблюдается |
|---|---|
| **1. Путь из окна не доверен** | `require_open` и `ui_workspace` не меняются. Новые команды (`chat_list_folderless`, `chat_reveal_folder`) путей от окна не принимают. `folderless: true` с `typed_in: Some(...)` отклоняется. Session-путь не проходит `require_open` и UI-команды папки его отвергают. |
| **2. Ход работает в своей папке** | `scope.root()`, `session.home`, `running_root` и `chats.workspace` содержат один и тот же канонический путь session-папки. Активная папка окна на него не влияет ни при старте, ни при смене окна посреди хода. |
| **3. Чат не переезжает** | Папка фиксируется первым ходом (`session.home`), для записи — `record.workspace`; `chat_save` существующего чата берёт путь записи; `FolderTab` после старта залочен; `chat_move_to_worktree` для него запрещён. |
| **4–5. Закрытие папки гасит только её и не закрывает занятую** | Session-папки не входят в `open` и не закрываются через `workspace_close`. Закрытие открытого проекта `B` не трогает `running_root` безпапочного чата, его `session.home`, фоновые процессы и `allowed`. Реестр занятости `is_running_in` для папок проектов не меняется. |
| **6. Событие без папки не применяется к чужой** | Новых событийных каналов нет. Индекс на session-папке не открывается (`search: None`), поэтому `workspace-index:event` от неё не рассылается; `processes:changed` несёт только `id` и перечитывает списки. |
| **Изоляция параллельных чатов** | `Path::starts_with` сравнивает по компонентам пути, поэтому разные `agent-chats/<uuid1>` и `<uuid2>` не пересекаются: `parallel_chats` не выдаёт их за один checkout, `root_is_idle` одного не ждёт другого. |

## Слои и направление зависимостей

- `domain/`: поле `FrozenFolder.scratch` и `TurnContext.scratch` (типы и правила
  текста промпта), ошибки `thiserror` — без `infra` и `tauri`.
- `infra/`: `agent_chat_dir` (файловая система, права, пути `app_dir`) и SQL-выборка
  `chat_store::list_folderless`. `infra` не импортирует `services`.
- `services/`: `turn_setup.rs`, `round.rs`, `notes.rs`, `chat_move.rs` и
  `plain_chat.rs` — собирают ход, вычисляют `scratch` и `mcp_root_for`, удаляют папку
  в сценарии удаления чата. Пути наружу сообщаются через уже существующие sink'и,
  новых `AppHandle` в сервисах не появляется.
- `commands/`: тонкие границы (`chat_start`, `chat_save`, `chat_resume`,
  `approval_set_mode`, `approval_restore`, `chat_list_folderless`, `chat_reveal_folder`,
  `chat_delete`) и `AgentState` — проверяют вход и вызывают сервисы/`infra` по
  разрешённому правилу «один вызов без правил или оркестрация сессии». Новые команды
  с I/O — `async` через `commands::blocking`.
- Фронтенд: обёртки `invoke` только в `src/lib/chat/`, состояние — в хуках
  (`useChatHistory`, `useAgentTurn`, `useChatRouting`, `useApprovalMemory`), рендер —
  в `Sidebar` и `FolderTab`, композиция — в `App.tsx` (новых React Context и
  глобальных сторов нет).

## Нарезка

Каждый этап по скиллу `feature` заканчивается полным циклом: реализация с тестами →
зелёные проверки → мутационная проверка `python3 scripts/mutate.py <scratch>/plan.json -k`
(файл плана мутаций создаётся только во временной папке вне репозитория) → ревью
сабагентом с чистым контекстом (не `fork`) → исправления находок и повторные проверки →
коммит(ы) этапа по слоям/заботам (сообщения на английском, с трейлером атрибуции Kibo)
и отметка о статусе этапа в этом документе и в `docs/README.md`. В конце — свежий
`origin/main`, проверки и PR.

### AF-1. Каталоги сессий и допуск хода на бэкенде — сделано (2026-12-28).
Мутационная проверка: 34 мутанта (25 бэкенд, 2 фронтенд-обёртки, 7 на исправления по ревью), все 34 пойманы (один мутант исправлений не собрался — переменная стала неиспользуемой — переформулирован инверсией условия `canonical != dir` и пойман повторным прогоном); выживших и эквивалентных нет. Полные проверки после ревью и мутаций зелёные: `cargo check`, `cargo test` (3820 passed, 0 failed), `bun run tsc --noEmit`, `bun test` (2652 passed, 0 failed). Живой запуск в приложении на этом этапе не делался (проводка во фронтенд — AF-4).

Ревью сабагентом с чистым контекстом — 4 бага путей и 3 замечания, все исправлены с тестами:
- `ensure` следовал по симлинку, положенному в `<root>/<chat_id>`: отдавал канонический путь цели (чужую session-папку или папку снаружи) и сужал цели `0o700`; теперь `ensure` проверяет, что канонический путь равен самому `<root>/<chat_id>`, до выставления прав, а `is_session_dir` дополнительно требует `is_dir()`;
- `is_session_path` не находила место папки, если стёрт не только `<root>/<chat_id>`, но и весь `agent-chats`: теперь канонизируется сам `app_dir`, и `agent-chats` дописывается без требования существования; там же требуется совпадение сегмента папки записи с `chat_id` чата;
- стёртая внешне session-папка уже стартовавшего несохранённого чата (`session.home`) из-за требования существования в `is_session_dir` уводила `chat_workspace` и `chat_prompt_workspace` в активную папку проекта: ветка `pinned_home` и `unsaved_home` теперь проверяют `is_session_path` и пересоздают папку через `ensure(chat_id)`;
- `folderless: true` у несохранённого чата, уже стартовавшего в папке проекта (`pinned_home` — не session-каталог), теперь отклоняется ошибкой, а не возвращает session-папку вразрез с `session.home`.

Уточнения реализации к тексту решений и задачам ниже:
- вместо одной `is_session_dir` в `agent_chat_dir` пара функций: `is_session_path` (лексическая проверка прямого потомка канонического `agent-chats` с валидным `chat_id`, работает для стёртого пути) и `is_session_dir` (`canonicalize_plain` + `is_dir` + `is_session_path` для существующей папки); `valid_chat_id` приватна, правило — как у Prototype; `remove` с тестами уже написан в этом этапе, подключается в `delete_chat` в AF-2;
- в TS `useAgentTurn.ts` на этом этапе не менялся: `folderless = false` стоит дефолтным параметром в `startChat`/`saveChat`, поэтому прежние вызовы передают `false` без правок вызовов, а подключение живёт в AF-4.

- **Файлы:** `src-tauri/src/infra/stores/agent_chat_dir.rs` (новый), `src-tauri/src/infra/stores/mod.rs`,
  `src-tauri/src/commands/agents/agent_state.rs` (`chat_workspace_in`, `unsaved_home`,
  `ensure_turn_root`), `src-tauri/src/commands/chat/chat.rs` (`chat_start`, `chat_resume`),
  `src-tauri/src/commands/chat/chat_history.rs` (`chat_save`), `src-tauri/src/commands/agents/wake.rs`.
- **IPC-типизация без промежуточной поломки `tsc`:** в `src/lib/chat/chat.ts` и
  `src/lib/chat/savedChats.ts` добавляется параметр `folderless = false` в `startChat`/`saveChat`,
  в текущих вызовах `useAgentTurn.ts` передаётся `false` (включение логики — в AF-4).
  Все Rust-тесты, вызывающие эти команды напрямую, обновлены явно (`false` или новый кейс).
- **Тесты Rust (рядом с кодом в `#[cfg(test)]`):**
  - создание папки, права `0o700` на Unix, `canonicalize_plain` когда `app_dir` — симлинк;
  - отказ невалидным `chat_id` (`""`, `"."`, `".."`, `"a/b"`, чрезмерно длинные);
  - `is_session_dir` отклоняет соседний каталог `agent-chats-x`, вложенный подкаталог
    `agent-chats/<id>/sub` и симлинк, указывающий вне `agent-chats`;
  - `chat_start` без открытой папки при `folderless: true` стартует в session-папке,
    создаёт её и не меняет `open_folders()` и `workspaces.json`; повторный ход, `chat_save`
    и новый экземпляр `AgentState` над той же БД и `app_dir` (симуляция перезапуска)
    возвращают тот же путь; внешне удалённая session-папка сохранённого чата пересоздаётся;
  - `folderless: true` с `typed_in: Some(other)` возвращает ошибку; `require_open`/`ui_workspace`
    с session-путём отклоняются;
  - `chat_resume` и `AppWake::prepare` допускают session-путь (у `chat_resume` при
    отказе по другой причине карточка `paused` по-прежнему возвращается);
  - `chat_preview` несохранённого чата между `chat_start` и `chat_save` открывает
    `ToolScope` его session-папки (проверка ветки `session.home`);
  - при идущем folderless-ходе закрытие открытой папки проекта не отменяет его.

### AF-2. Промпт, ресурсы, approval и удаление папки на бэкенде — сделано (2026-12-29).
Мутационная проверка: 39 мутантов (34 бэкенд, 5 TS-обёрток) по всем целям плана. Первый прогон поймал 31 из 34 бэкенд и 5 из 5 TS; 3 выживших закрыты: недостающий тест порога `chat_compact` с `folderless: true` (`compact_of_a_folderless_draft_uses_its_session_folder_threshold`, упавший на мутации `folderless → false` в `chat_compact`); избыточная ранняя ветка возврата `pinned_home` в `chat_prompt_workspace` упрощена до одной проверки отказа (два мутанта перепроверки пойманы `chat_prompt_workspace_of_a_folderless_draft_is_its_session_dir`); полевой `#[serde(default)]` у `scratch` удалён как избыточный под контейнерным `#[serde(rename_all = "camelCase", default)]` у `FrozenFolder` (потеря контейнерного `default` поймана тестом `a_place_from_before_a_field_reads_without_it`). Повторный прогон — 4 из 4 пойманы; выживших и эквивалентных не осталось. Полные проверки после ревью и мутаций зелёные: `cargo check`, `cargo test --lib` (3837 passed, 0 failed), `bun run tsc --noEmit`, `bun test` (2655 passed, 0 failed). Живой запуск во фронтенде — в AF-4.

Ревью сабагентом с чистым контекстом — 4 предметных находки исправлены с тестами и мутантами (проглатывание ошибки в `auto_folder`, создание папки на диске при замере промпта, `folderless` при `chatId = null`, формулировка про approval в scratch-тексте). Компромисс `cwd` общего MCP-пула и чтение его состояния из `/` меню/вкладки MCP отложены в задачи AF-4 ниже. Ниже детали и правки по ревью:

- **Файлы:** `domain/chat/chat_frozen.rs`, `domain/agents/prompt.rs`,
  `services/chat/turn_setup.rs` (`mcp_root_for`, `scratch` в `Frozen`/`TurnContext` хода
  `run_in_folder` и в `next_folder_frame` — поле `FolderTurn` при этом не менялось, признак
  живёт в `FrozenFolder.scratch` и `TurnContext.scratch`),
  `services/chat/llm_chat/round.rs`, `services/chat/llm_chat/notes.rs`,
  `commands/chat/chat.rs` (`search: None` для session-путей через `searcher_of`, параметр
  `folderless: bool` в `chat_context_usage`/`chat_compact`),
  `commands/chat/approval.rs` (`folderless` в `approval_set_mode`, `approval_restore`,
  `auto_folder`, `set_approval_mode`, `restore_approval_mode`) и в `agent_state.rs`
  (`allow_always` для session-путей, `forget_session_dir`), запрет `move_to_worktree`
  в `services/chat/chat_move.rs` (до `chat_idle` и любых git-вызовов), `services/chat/plain_chat.rs`
  (`agent_chat_dir::remove` в `delete_chat`), `chat_delete` (`forget_session_dir` через
  тестируемое тело `delete_chat_with_state`),
  команда `chat_reveal_folder` в `chat_history.rs`, регистрация в `src-tauri/src/lib.rs`
  и обёртка `revealFolderlessChat` в `src/lib/chat/savedChats.ts`. В TS
  `setApprovalMode`/`restoreApprovalMode` получают `folderless = false`, а `useApprovalMemory`
  получает 4-й параметр `folderless = false` и передаёт его в обе функции и в зависимости
  эффекта восстановления; прежние вызовы хука не передают 4-й аргумент (значит `false`)
  до подключения в AF-4 (все проверки этапа зелёные).
- **Тесты Rust:**
  - обычный `folder_block` совпадает с прежним текстом дословно; scratch-блок не
    содержит «Open folder» и называет рабочую папку и правило сохранения итоговых файлов;
  - JSON старого `Frozen` без поля `scratch` десериализуется со `scratch == false`;
    `notes.rs` не эмитит move-заметку для session-папки;
  - два разных session-пути делят один ключ пула в `mcp_root_for`, и `next_folder_frame`
    читает `running` по тому же ключу (в тестовом `McpServers` счётчик запусков не растёт);
  - `FolderHandles.search` для session-пути равен `None` — индекс и вотчер не открываются;
  - Auto, выбранный до первого хода при открытом проекте `P` для нового folderless чата,
    записывается под session-путь (а не под `P`), `approval_restore` его возвращает, а
    настройка Auto проекта `P` не изменилась; `allow_always` для session-пути работает,
    `Full` для него отклоняется; `move_to_worktree` отклонён до git;
  - удаление чата через `delete_chat` удаляет его папку с файлами, останавливает
    запущенный им фоновый процесс, не удаляет ни соседнюю session-папку, ни чужой каталог,
    чей путь подставлен в поле `workspace` удалённой записи, и не падает при сбое удаления
    папки; архивация чата папку не удаляет; `forget_session_dir` очищает `allowed` этого пути;
  - Rewind `preview`/`apply` по id безпапочного чата откатывает изменённые в session-папке
    файлы и не трогает файлы открытого проекта.
- **Уточнение из ревью AF-1 — сделано в AF-2:** `chat_prompt_workspace(chat_id, folderless: bool)`
  для несохранённого черновика с `folderless: true` возвращает session-путь `agent_chat_dir::path_for(chat_id)`
  (session-каталог, а не `self.workspace()` проекта окна и не зависящий от `pinned_home`).
  Параметр `folderless: bool` добавлен в команды `chat_context_usage` и `chat_compact` и в TS
  `contextUsage`/`compactHistory` (`folderless = false` дефолтом, `invoke` всегда передаёт ключ);
  бэкенд-цепочка закрыта тестами (`chat_prompt_workspace_of_a_folderless_draft_is_its_session_dir`,
  `context_usage_of_a_folderless_draft_uses_its_session_folder`). Замер не создаёт пустой каталог
  на диске: используется `agent_chat_dir::path_for` (валидация id и `root_dir().join(id)` без
  `create_dir_all`), папка по-прежнему появляется только при первом ходе через `ensure`
  (решение 2); `mcp_root_for` и `scratch` в `next_folder_frame` используют `is_session_path`,
  чтобы путь до создания каталога попадал в общий пул и получал scratch-блок. Передача живого флага чата из
  `useAgentTurn.ts` в `contextUsage`/`compactHistory` — в AF-4 вместе с `Session.folderless`.

**Правки по ревью AF-2:**
- `auto_folder` в `approval.rs` стал `Result<Option<PathBuf>, UiError>`: при `folderless: true`
  ошибка `chat_workspace_in` (например, чат уже запинен в проектной папке P) больше не
  проглатывается через `.ok()` — `set_approval_mode` возвращает ошибку **до**
  `revoke_full_access` и записи настроек, `restore_approval_mode` тоже возвращает ошибку.
  При `folderless: false` прежнее поведение сохранено (нет папки → `None` → `Ok(())`/`Ask`).
  При `folderless: true` и `chat_id: None` `auto_folder` возвращает `None`: `Ask` — безопасный
  no-op, `Full` — `NoFolderOpen`, запись по открытому проекту окна исключена.
- `chat_prompt_workspace` для несохранённого черновика с `folderless: true` сверяется с
  `pinned_home` (`is_session_path` → отдаёт его; запинен в проекте → ошибка) и зовёт `path_for`
  без создания каталога; тесты проверяют, что после замера на диске папки нет.
- Текст scratch-блока больше не обещает карточку approval при записи наружу: сказано «through
  `runCommand`, under the chat's approval settings» (в Auto карточка может не понадобиться).
- Известные компромиссы решения 5 и задачи на AF-4 (найдены ревью):
  - у общего пула MCP (`root_dir()`) `cwd` stdio-процесса сервера — `<app_dir>/agent-chats`,
    а не папка конкретного чата (общий процесс на все folderless-чаты не может иметь разные
    `cwd`); модель работает в своей папке через `ToolScope` и `runCommand`. Это осознанный
    потолок одного общего пула — относительные пути MCP-сервера лежат в `agent-chats`.
  - В **AF-4** учесть читатели MCP-пула из UI: `commands/agents/mcp.rs` (`mcp_prompts`,
    `mcp_config_get`, `mcp_prompt_get` и статусы серверов) резолвит `cwd` через `ui_workspace`
    и ищет пул по сырому пути. Для открытого folderless-чата `/` меню с `workspace.path` открытого
    проекта покажет чужой пул, а с `null` — пустые промпты при работающем общем пуле. В AF-4
    явно выбрать поведение (ключ пула через `mcp_root_for` там, где уместно, или скрыть
    MCP-промпты без своей папки — без дублирования серверов и показа чужого пула); в
    `useAgentTurn` передать живой `folderless` также в оба вызова `contextUsage`/`compactHistory`.

### AF-3. Выборка списка чатов без папки и IPC списка — сделано (2026-12-29).
Мутационная проверка: 18 мутантов (15 бэкенд, 3 TS-обёртки) по целям плана. Первый прогон поймал 14 из 15 бэкенд и 3 из 3 TS; единственный выживший (`substr` → `LIKE`) выжил из-за ошибки фикстуры теста — у decoy-пути не хватало разделителя между родителем и каталогом (`baseaQb/...` вместо `base/aQb/...`), поэтому он не совпадал ни с каким префиксом вообще. Фикстура исправлена (decoy `base/aQb/decoy`: при `LIKE` `%` съедает пустоту, `_` — `Q`, разделитель стоит ровно на `length(:prefix)`), различие реального запроса и LIKE-мутанта дополнительно проверено напрямую в SQLite, повторный прогон поймал мутант тестом `folderless_list_matches_percent_literally_and_renames_only_session_summaries`. Выживших и эквивалентных не осталось. Полные проверки после ревью и мутаций зелёные: `cargo check`, `cargo test --lib` (3840 passed, 0 failed; `architecture` — 12 passed), `bun run tsc --noEmit`, `bun test` (2656 passed, 0 failed). Живой вызов из UI — в AF-4, когда `useChatHistory` начнёт читать `folderlessChats`.

Ревью сабагентом с чистым контекстом — ошибок в коде не найдено, найден 1 test-gap: сдвиг начала хвоста `length(:prefix) + 1` → `length(:prefix) + 2` переживал фикстуру, где все id и первые сегменты вложенных путей длиннее одного символа. Добавлены прямой ребёнок с односимвольным `id` (`x`) и вложенный путь с односимвольным первым сегментом (`a/b`); перепроверка отдельным мутантом `+2` поймана тестом `folderless_list_returns_only_direct_session_children_in_sidebar_order`.

Уточнение к реализации: `list` и `list_folderless` делят приватный `list_filtered` + `summary_row` + `rename_summary_titles` с именованными параметрами (`:workspace` или `:prefix` из константного `FOLDERLESS_WHERE` — строки `where_sql` берутся только из констант модуля, не из ввода); `list_folderless(root: &Path)` получает канонический `root_dir()` в команде `chat_list_folderless()` (команда не принимает путь от окна), поэтому на Windows разделитель `MAIN_SEPARATOR` совпадает с разделителем в сохранённом `workspace.display()`.

- **Файлы:** `infra/stores/chat_store.rs` (`list_folderless`), `commands/chat/chat_history.rs`
  (`chat_list_folderless`), регистрация в `src-tauri/src/lib.rs`, `listFolderlessChats()`
  в `src/lib/chat/savedChats.ts`.
- **Тесты:** `list_folderless` возвращает только прямых детей `agent-chats/<id>` и не
  возвращает вложенные пути, соседний `agent-chats-other/<id>`, проектные папки и чаты
  режима Chat; сохраняет порядок pin/group/date, возвращает и архивные (фильтруются в UI
  фильтром сайдбара), корректно работает при `%` и `_` в имени пути `app_dir` и вызывает
  `rename_summary_titles`. Зелёные `architecture.rs` (async + `blocking`), `cargo check`
  и `bun run tsc --noEmit`.

### AF-4. Фронтенд: сайдбар, маршрутизация, композер и панели — сделано (2026-12-29).
Мутационная проверка на финальном дереве: **39 пойманы, 1 эквивалентный**. Первый прогон по коду этапа до ревью — 34 мутанта по всем целям плана, все 34 пойманы. После ревью прогон повторён на объединённом наборе из 39 мутантов (34 плановых с обновлёнными якорями и 5 мутантов исправлений ревью): поймано 38, выжил один дублирующий страж `folderlessIdsRef` в раннем выходе `open` из кэша — **эквивалентный**, потому что то же самое делают эффект синхронизации по `folderlessIds` (свой мутант пойман) и страж в ветке загрузки `open` (отдельный мутант которой сначала выжил из-за фикстуры с литералом массива `ids` — новая ссылка на каждый рендер перезапускала эффект и маскировала мутант; фикстура переведена на стабильную ссылку, как мемоизированный `folderlessIds` в `App.tsx`, и мутант пойман тестом открытия из списка). Отдельный мутант возврата стража `if (!folderlessDraft)` в `clearFolderlessDraft` тоже **эквивалентный**: все места сброса `folderlessDraft` синхронно сбрасывают и сессионный флаг, поэтому состояние «routing false, сессия true» недостижимо.

Полные проверки зелёные: `bun run tsc --noEmit`, `bun test` (2682 passed, 0 failed, 154 файла; `interfaceLanguage` зелёный), `cargo check` и `cargo test` (3840 passed, 0 failed — Rust-код этапом не менялся). Ручной запуск в окне не делался — остаётся на AF-5.

Ревью сабагентом с чистым контекстом — 1 major и 3 minor, все четыре исправлены с тестами:
- **major:** чат, открытый из кэша `open` ранним выходом, фоновый `adopt` или сессия, загруженная до прихода `folderlessIds` из `chat_list_folderless`, могли остаться с `folderless: false` и показать открытый проект папкой folderless-чата (а `branch` увести в проект). Теперь `folderless: true` (и `folder = null`) ставится в обеих ветках `open` и в `adopt`, а эффект по стабильному списку `folderlessIds` домечает уже закэшированные и активную на экране сессии.
- **minor (рассинхрон двух хранилищ черновика):** `setDraftFolderless` в `useAgentTurn` теперь возвращает `boolean` (для сохранённой сессии — `false`) и не дёргает перерисовку при неизменном значении; routing вызывает его синхронно с `setFolderlessDraft(false)` в `selectChat`, `newChat`, `newChatIn` и эффекте смены `workspace.path`, `pickFolderlessDraft` ставит `folderlessDraft` только при `true` из сессии, а `clearFolderlessDraft` безусловно сбрасывает флаг сессии.
- **minor (экспорт):** `exportOpenChat` искал открытый чат только в `history.chats` активной папки и отвечал «Nothing saved to export yet» у сохранённого folderless-чата — теперь ищет в объединении `history.chats` и `history.folderlessChats`.
- **minor (`FolderTab`):** пункт «No folder» больше не добавляется в меню начатого проектного чата с потерянной папкой (`!folderFixed` в условии опции); прежний тест потерянной папки и тест `folderOptions` прошли без ослабления.

Решение по поручению ревью AF-3 про читателей MCP-пула из UI: для folderless-чата в `useMcpPrompts` и `useMcp` передаётся `shownWorkspacePath = null` — выбран вариант «скрыть MCP-промпты без своей папки, без показа чужого пула и дублирования серверов». Проверено по бэкенду: `ui_workspace(None)` даёт `Ok(None)` (не падает и не подставляет активную папку), `mcp_prompts(None)` возвращает `Ok([])` (промптов в `/` меню нет), `mcp_prompts_start(None)` сразу отклоняется `NoFolderOpen` до старта серверов, а хук ловит это в `[]` без тостов. Вкладка MCP показывает общую конфигурацию со статусами `NotStarted`, а не чужой пул; модель в самом ходе получает инструменты серверов из общего пула через `mcp_root_for` (AF-2). Пути session-папки в UI-команды с `require_open` не отправляются.

- **Файлы:** `src/lib/chat/chat.ts`, `src/lib/chat/savedChats.ts`, хуки
  `useChatHistory.ts`, `useAgentTurn.ts`, `useApprovalMemory.ts`, `useChatRouting.ts`,
  `src/App.tsx`, `src/components/window/Sidebar.tsx`, `src/components/window/ProjectRail.tsx`
  (только если потребуется пропс для точной подсветки — в текущем контракте достаточно
  переданного `activeFolder`), `src/components/workspace/folder/FolderTab.tsx`,
  `src/locales/en.json`, `src/locales/ru.json`.
- **Что внутри:** п. 9–10 решений целиком: `Session.folderless`, передача `folderless` в
  `startChat`/`saveChat` и `branch`, `folderless` в `useApprovalMemory`, отправка без
  `workspace.pick()`, `folderlessDraft` и `newFolderlessChat`, `selectChat` без `workspace.open`
  для безпапочных чатов, секция в `sections` последней, `activeFolder = agentMode ? shownWorkspacePath : null`
  для `Sidebar` и `ProjectRail`, `shownWorkspacePath` во все git-хуки и правые панели,
  `folderOpen` в `Composer`, стрелки порядка папок по папочным соседям, поиск с учётом
  пустой folderless-секции, кнопка «Открыть рабочую папку» у начатого безпапочного чата,
  локализация.
- **Тесты (`bun test` в `src/__tests__/`):**
  - `useChatRouting.test.ts`: переписать тест про строку 240 под новое решение, сохранив
    проверку сути (не удаляя тест): новый черновик без открытой папки отправляется без
    вызова `workspace.pick` и не возвращает текст; новый черновик при открытой папке
    шлёт `folderless: false`; явный `folderlessDraft` шлёт `folderless: true` даже при
    открытой папке; `selectChat` безпапочного чата не вызывает `workspace.open` и не
    закрывает открытую папку; выбор обычного чата сбрасывает `folderlessDraft`.
  - `useAgentTurn.test.tsx`: `Session.folderless` фиксируется при первом ходе и не меняется
    при изменении пропа `folder`/`folderless` посреди хода (последующие `saveChat` идут с
    `folderless: true` и `workspace: null`); `branch` безпапочного чата наследует
    `folderless: true` и `folder: null`.
  - `Sidebar.test.tsx`/`folderLists.test.tsx`/`MoveFlow.test.tsx`: шапка «Без папки» и
    «+» рисуются и работают, меню `⋮` и закрытия у неё нет, `key` и fold-ключ отдельные,
    `active` шапки включается только при выбранном чате этой секции, при открытом безпапочном
    чате и непустом `workspace.path` шапка проекта и плитка `ProjectRail` не активны,
    `ProjectRail` продолжает показывать проект и его индикаторы; стрелки Move up/Move down
    у первого и последнего папочных проектов не ломаются хвостовой секцией; при поиске
    пустая folderless-секция скрывается, а «ничего не найдено» учитывает её совпадения;
    чаты режима Chat (`NO_FOLDER`) не пересекаются с безпапочными чатами Agent.
  - `FolderTab.test.tsx`: пункт «Без папки» доступен до старта и вызывает `onPickFolderless`,
    после старта (`folderFixed && folderless`) дропдаун заблокирован и показывает переведённую
    метку; прежний тест чата с потерянной папкой проходит без изменений.
  - Тест `useApprovalMemory` проверяет передачу `folderless` и в restore, и в pick.
    `interfaceLanguage.test.ts` зелёный.

### AF-5. Документация, финальные проверки и PR — сделано (2026-12-29).
Свежий `origin/main` (`ec9e417d`) уже был базой ветки (`merge` → `Already up to date`), поэтому слияние — no-op, конфликтов нет. Локальные незакоммиченные правки окружения (`src-tauri/Cargo.toml` и `domain/agents/agent_prompt_variant_2.md`) не затрагивались и в коммиты не вошли. Строка фичи добавлена под `## Unreleased` в `CHANGELOG.md`.

Полные проверки на итоговом дереве (после исправлений полного ревью и прогонов мутаций) зелёные: `bun run tsc --noEmit`, `bun test` (**2684 passed, 0 failed**, 154 файла), `cargo check` и `cargo test` (**3845 passed, 0 failed**, 53 ignored).

Полное ревью фичи целиком — два независимых сабагента с чистым контекстом (бэкенд и фронтенд+IPC-контракт, по `origin/main...HEAD`, 45 файлов) — дали **8 уникальных подтверждённых находок (2 major, 6 minor)**. Семь исправлены с тестами, один minor не стал чиниться в этой фиче (причина ниже). Новые правила исправлений проверены мутациями: **9 мутантов (6 бэкенд, 3 фронтенд), все 9 пойманы** (при чистке блока `is_session_path` выяснилось, что существующий тест требует отказ и для существующего чужого слота, не только удалённого — оставлен строгий отказ по несовпадению `file_name`). Исправлено:
- **major — Rewind частичной ветки (`branch` до первого хода) безпапочного чата:** у нового ключа ветки нет записи в `chats` и `pinned_home`, а `rewind_preview`/`rewind_apply` звали `chat_workspace` без `folderless` и откатывали файлы в открытом проекте (или падали с `NoFolderOpen`). В `rewind_preview`/`rewind_apply` добавлен необязательный `agent_folderless: Option<bool>` (TS-обёртки передают `session.folderless`, иначе `false` — старые вызовы и форма `invoke` для Chat без изменений), `scope` зовёт `chat_workspace_in(id, None, agent_folderless)`. Тесты: Rust (без записи и `home`, при открытом проекте правится только файл session-папки) и TS (частичная ветка передаёт `agentFolderless: true` в оба вызова); 3 мутанта на это (бэкенд + 2 фронтенда) пойманы.
- **major — вкладка Files («In this chat») открывала и перезаписывала одноимённые файлы открытого проекта:** `viewer` проекта привязан к `workspace.path`, а строки строились из `chatBlocks`. Без открытой папки (`workspace === null` в `FilesPanel`) файлы чата теперь выводятся статичными строками без клика/открытия в проектном viewer (просмотр session-папки — кнопкой «Open working folder» в Finder). Тест в `files.test.tsx`, мутант пойман. В `App.tsx` `onOpenFile` в `AgentSheet` и `RuleSheet` тоже переведён на `shownWorkspacePath ? openFileLink : undefined` (две строки пропса композиционного корня без отдельного теста, проверены `tsc` и типом `AgentSheet`/`RuleSheet`).
- **minor — `approval_restore`/`approval_set_mode` создавали пустую session-папку брошенному черновику** (против решения 2 о ленивом создании): `auto_folder` при `folderless: true` теперь зовёт `chat_prompt_workspace(id, true)` через некладущий `path_for` с той же проверкой `pinned_home`. Rust-тест проверяет, что ни restore, ни выбор Ask/Auto не создают папку, а после первого `ensure` ключ памяти совпадает; мутант пойман.
- **minor — сохранённый `session`-путь в `chat_workspace_in` следовал по симлинку в `<agent-chats>/<chat_id>`:** канонизация уходила в открытый проект или папку другого чата. Все session-пути записи теперь идут через явный блок: отказ при сегменте ≠ `chat_id` (единый инвариант и для существующего, и для удалённого чужого слота), иначе `ensure(chat_id)` (который отвергает лист-симлинк по `canonical != dir`). Сюда же удалён проглатывающий `.ok()` в удалённом `unsaved_home`: в `chat_prompt_workspace` неустранимая ошибка `ensure` у session-`home` несохранённого чата возвращает ошибку, а не откатывается на активный проект. Два Rust-теста (симлинк и сегмент — `#[cfg(unix)]` для симлинков, сегмент на всех ОС; ошибка `home` на `unix`), два мутанта пойманы.
- **minor — worktree-оффер после `git init` в session-папке:** инструмент `offer` (`OfferKind::Worktree`) теперь сам отклоняет `is_session_dir(scope.root())` до git-проверок с причиной «a chat without a project folder cannot move to a worktree», поэтому модель сразу видит запрет и кнопка-обещание с гарантированной ошибкой не рисуется. Rust-тест с реальным git-репозиторием в session-папке, мутант пойман.

Не исправлено (обоснование — принято осознанно): позднее завершение `workspace.open(B)` после клика на чат в B и последующего клика на folderless-чат F сбрасывает открытый F через `useFolderConversation` (`agent.reset()` при `moved == null` и смене `path`). Это предсуществующий общий механизм смены активной папки (тот же сценарий срабатывает и для клика по чату текущей папки A до завершения `workspace.open(B)`), данные и чат F в сайдбаре не теряются; исправление потребовало бы отдельной модели отмены открытий папки во всех точках выбора папки и менять её посреди финального этапа рискованнее, чем оставить на отдельную задачу.

Уточнения поведения по итогам ревью: при перезапуске окна автоматически открывается последний чат переоткрытой проектной папки (или новый folderless-черновик при отсутствии папок), а не последний folderless-чат — последний открывается кликом из секции «Без папки» (план авто-раскрытия folderless-чата не обещал).

Не проверено вручную в запущенном приложении: живой прогон в `bun run tauri dev second` (`KIBO_APP_DIR=~/.kibo-dev`) не выполнялся (старт без папки, файлы и Finder-кнопка, фоновая команда и её остановка при удалении, перезапуск и продолжение из секции, folderless-чат рядом с открытым проектом — панели/рейл/Files/ссылки листов не трогают проект, Rewind обычного чата и частичной ветки, Auto до первого хода, отсутствие пустых папок у брошенных черновиков, удаление папки при удалении чата и под Windows при живых фоновых процессах). Живой `agent_bench` не запускался: обычный `folder_block` промпта байт-в-байт неизменен (тестом проверено), scratch-ветка новая. Проверка CI macOS и Windows — на PR.

- Финальные статусы этапов и результаты мутаций в этом документе (вторая строка и строки
  этапов), строка в `docs/README.md` и один пункт в `CHANGELOG.md` под `## Unreleased`
  (дата и что пользователь теперь может запускать Agent без выбора папки, с отдельной
  секцией чатов).
- Слияние свежего `origin/main`, разрешение конфликтов, повторный прогон всех проверок,
  push ветки `feature/agent-without-folder` и PR в `main` с описанием этапов, итогов
  мутаций, списком ручных проверок и тем, что руками проверено не было.

## Цели мутаций и проверки

`require_open` остаётся нетронутым и проверяется прежними тестами. На каждом этапе
`scripts/mutate.py` гоняется по плану вне репозитория; обязательные цели (выживший мутант
закрывается новым тестом, а не пропускается):

- **AF-1:** проверка `path.parent() == root_dir()` и проверка валидности сегмента в
  `is_session_dir` и `remove`; выставление прав `0700`; канонизация пути `root_dir`;
  чтение `self.workspace()` при `folderless == true`; допуск `typed_in: Some` при
  `folderless == true`; пересоздание внешне стёртой session-папки; учёт `is_session_dir`
  в ветке `session.home`/`unsaved_home`; замена `ensure_turn_root` на `still_open`
  по отдельности в `chat_start`, `chat_resume` и `AppWake::prepare`.
- **AF-2:** использование `session_dir` вместо общего `root_dir()` в ключе MCP (и
  отдельно — разные ключи в `mcp_for_turn` и `next_folder_frame`); вызов `searcher_of`
  для session-пути; потеря `folderless` в `auto_folder` (подмена `typed_in`/активной
  папкой); `allow_always` без допуска session-пути; отсутствие `agent_chat_dir::remove`
  в `delete_chat` или передача в `remove` строки `record.workspace` вместо `chat_id`;
  изменение текста обычного `folder_block`; отсутствие проверки `is_session_dir` в
  `chat_move_to_worktree`; проверка `is_open` вместо `chat_workspace` в Rewind-пути
  (охватывается тестом Rewind в session-папке без регистрации её в `open`).
- **AF-3:** замена фильтра плоской глубины на простой `starts_with` (возьмёт вложенные
  пути и `agent-chats-x`); использование `LIKE` без экранирования `%`/`_`; потеря
  условия `schema_version`.
- **AF-4:** `key = section.path ?? ""` и `kibo-folder-folded-${path ?? ""}` для
  folderless-секции; рендер close/`⋮` при `path === null`; расчёт `onMoveUp`/`onMoveDown`
  по индексу смешанного `sections`; передача `workspace.path` вместо `shownWorkspacePath`
  в `activeFolder`/`FolderTab`/панели; `session.folderless = folderlessRef.current` на
  каждом ходе вместо фиксации один раз; возврат `workspace.pick()` в `send`; возврат
  пути в `folderOf` для folderless чатов; отсутствие передачи `folderless` в
  `setApprovalMode`/`restoreApprovalMode`.

Полные проверки (на этой машине Bun лежит в `~/.bun/bin` — перед командами
`export PATH="$HOME/.bun/bin:$PATH"`):

```bash
bun run tsc --noEmit && bun test
cd src-tauri && cargo check && cargo test
```

Ручная проверка перед PR — в изолированном втором экземпляре `bun run tauri dev second`
(у него свой `KIBO_APP_DIR=~/.kibo-dev` и идентификатор `com.kibo.agent.dev`, боевые чаты,
ключи и настройки не трогаются) на macOS:
1. Без открытых папок отправить сообщение — без диалога выбора папки; агент пишет и
   читает файл внутри своей папки, запускает фоновую команду.
2. Пока ход идёт, открыть папку проекта — ход остаётся в своей папке сессии; шапка
   проекта и его плитка в `ProjectRail` светятся, только когда открыт чат проекта.
3. Перезапустить второй экземпляр — чат «Без папки» на месте в сайдбаре, продолжение
   диалога работает в той же папке; Rewind откатывает правки внутри неё.
4. Выбрать Auto до первого сообщения в новом безпапочном чате при открытом проекте —
   Auto применяется к этому чату и не меняет Auto проекта; пункт Full недоступен.
5. Открыть рабочую папку кнопкой (Finder), удалить чат — его фоновый процесс остановлен,
   папка `<app_dir>/agent-chats/<chat_id>` удалена, соседние папки чатов и папка проекта
   на месте. В `workspaces_list` и настройках открытых папок session-путей нет.
Зелёные CI-прогоны на macOS и Windows.

## Вне плана

- `/add-dir` (несколько разрешённых корней в `ToolScope`) и доступ `readFile`/`editFile`
  вне папки сессии напрямую — внешние пути доступны модели через `runCommand` с
  обычным approval.
- OS-песочница для `runCommand` (CA-4.7, `sandbox-runtime`, прямой Seatbelt) —
  независимая фича безопасности; риск выполнения команд в папке сессии не выше
  сегодняшнего (граница одна — approval gate, а `cwd` команд — папка сессии).
- Включение `Full` access и `semanticSearch` по папкам сессий; пользовательская вкладка
  терминалов для папки сессии.
- Перенос уже начатого безпапочного чата в проектную папку или обратно (нарушает
  инвариант «чат не переезжает»). Чтобы продолжить задачу в проекте, пользователь
  открывает папку и создаёт чат там.
- Фоновая уборка «осиротевших» папок `agent-chats/<id>`, для которых запись в БД уже
  удалена, но ФС-удаление не удалось (остаётся только `eprintln!`-лог).

## Открытые вопросы

1. **«Always allow» для безпапочных чатов.** По умолчанию в плане разрешён: ответ
   запоминается в памяти процесса только для папки этого чата, сбрасывается при выходе
   из приложения или удалении чата. Альтернатива — не показывать/не разрешать «Always
   allow» без папки (оставить одиночный approve и режим Auto). Оставляем вариант по умолчанию?
2. **Видимость и положение секции «Без папки».** По умолчанию в плане: секция видна
   всегда в режиме Agent с кнопкой «+» (можно явно создать чат без папки, не закрывая
   открытый проект) и стоит **ниже** всех открытых проектов. Альтернативы — ставить её
   первой над проектами, или скрывать пустую секцию, когда открыт хотя бы один проект.

# Документ, который стоит прочитать: `handOver` и пункт Documents в Overview

План, предложен 2026-11-28, сверен с main 0.16.0 2026-12-03, с main после него — 2026-12-04.
Модель пишет документ — план фичи в `docs/`, запись решения, отчёт — и не может сказать, что
его стоит прочитать: файл виден только в Files и строкой вызова в ленте, а Overview показывает
окружение и изменения, но не то, что написано для пользователя. Фича добавляет отдельный акт
«передать документ»: инструмент `handOver`, карточку в ленте и секцию Documents в Overview
открытого чата. Строится на двух прецедентах — `present` (карточка из вызова) и `writePlan`
(документ, который читают), — и нового состояния не вводит.

Кода в документе нет — только решения.

## Сверка с main 0.16.0 (2026-12-03)

Проверено по коду: `ToolName::ALL` — 52 варианта (тест `all_is_complete`), `handOver` не
встречается нигде; `PaneContext` по-прежнему несёт `chatBlocks`, `openFile` и `onOpenFile`
(`panes.tsx:70–74`); `presentedOf`/`versionsOf` на месте (`prototype.ts:17`, `:29`); блоки
ленты хранятся отдельно от истории сообщений (`chatTurnReducer.ts`, `turn_journal.rs`), а
`compaction.rs` и `infra/chat_store.rs` в 0.16.0 не менялись. Решения плана остаются в силе.
Изменились два места, оба учтены ниже:

- **Язык интерфейса стал правилом** (`docs/65-interface-language.md`, LC-5…LC-10): текст с
  экрана спрашивается у каталога — `t("ui.…")`, `useT()` для перерисовки при смене языка,
  ключи в `src/locales/{en,ru}.json`, счёт — `PluralBase`; `interfaceLanguage.test.ts`
  читает JSX и падает на литерале. `OverviewPanel`, `PresentedCard` и `describeTool` уже
  переведены: `LABELS` — карта wire → `MessageKey` (`ui.tool.*`), `ACTIVE_VERBS` —
  `ui.tool.act.*`, `RUN_PHRASES` — `ui.tool.ran.*`. Поэтому DH-2 и DH-3 добавляют ключи в
  оба каталога, а не английские строки.
- **Номер документа.** 67 занят дважды (`67-gigaam-v4.md`), 68 — `68-mongo-lazy-connect.md`;
  план переехал в 69 — и в 71 после сверки с main после 0.16.0.

Строки, на которые план ссылается, сверены: `agent_mode_offers_every_tool_there_is` —
`conversation_mode.rs:304`, `every_tools_rewind_flag_matches_the_window` —
`architecture.rs:441`, `overview: {…}` — `App.tsx:470`, ветка карточки `present` в ленте —
`ChatPanel.tsx:1503`.

## Сверка с main после 0.16.0 (2026-12-04)

Ветка плана слита с main `fecd7ed3` — 50 коммитов после 0.16.0; в `## Unreleased` пришли
обёртка `callTool` и производительность ленты. Решения плана остаются в силе: `ToolName::ALL` —
по-прежнему 52 варианта, `handOver` не встречается нигде; `PaneContext`, `presentedOf`/`versionsOf`,
`resolve_existing`, `FileTarget`, `ToolResult::FileWritten` на месте. Что изменилось:

- **Номер документа.** 69 и 70 заняты (`69-tool-call-wrapper.md`, `70-chat-thread-performance.md`);
  план переехал в 71.
- **Два якоря сдвинулись.** `overview: {…}` — `App.tsx:478` (было 470), ветка карточки `present`
  в ленте — `ChatPanel.tsx:1596` (было 1503). Остальные строки не изменились:
  `conversation_mode.rs:304`, `architecture.rs:441`, `domain/tools/tests.rs:122`, `parse.rs:305`,
  `prototype.ts:17` и `:29`, `panes.tsx:70–74`, `call.rs:213`, `git.ts:148`.
- **Окно ленты — только отрисовка.** Лента рисует последние 300 блоков (`ChatPanel.tsx:1625`,
  `docs/70-chat-thread-performance.md`), но `PaneContext.chatBlocks` — весь транскрипт
  (`App.tsx:450`): список Documents и `touchedFiles` считаются по всем блокам.
- **Сжатие.** `compaction.rs` изменился, но по-прежнему держит сжатую историю отдельно от блоков
  ленты; `turn_journal.rs` и `infra/chat_store.rs` не менялись. Пометка переживает сжатие.
- **Аргументы проверяет валидатор.** С обёрткой `callTool` (`docs/69-tool-call-wrapper.md`)
  аргументы встроенного инструмента сверяются со схемой его `definition()` до вызова: отказ
  называет поле и несёт схему. Таблица мест в `AGENTS.md` — те же десять строк (71–80); 81-я
  строка — `callTool`, это не `ToolName`.
- **Кнопка карточки уже переведена.** `ui.presented.open` есть в обоих каталогах — новых ключей
  для кнопки не нужно, DH-2 добавляет только подпись и строку `describeTool`.

## Что уже есть

| Что | Где | Что берём |
|---|---|---|
| План чата | `services/ai_tools/tools/write_plan.rs`, поле `plan` в `domain/chat_record.rs`, `PlanPanel.tsx`, `PlanSheet.tsx` | документ, но не файл: живёт в записи чата и уходит в каждый запрос. Только прецедент «документ для чтения» |
| Страница прототипа | `services/ai_tools/tools/present.rs`, `PresentedCard.tsx`, `presentedOf`/`versionsOf` в `src/lib/prototype.ts` | форма: вызов даёт карточку в ленте; правило «список — производная транскрипта, а не ещё одно хранилище» |
| Запись файла | `services/ai_tools/tools/write_file.rs`, `ToolResult::FileWritten` (`domain/tools/call.rs:213`) | ничего не меняем: пометка идёт после записи отдельным вызовом |
| Транскрипт | `Block` в `src/lib/chatTurnReducer.ts`, `src/lib/touchedFiles.ts` | список файлов уже выводится из блоков вызовов без бэкенда — тот же приём |
| Сохранение транскрипта | `chat_save`, журнал хода (`domain/turn_journal.rs`), сжатие (`domain/compaction.rs`) | блоки ленты хранятся отдельно от истории сообщений и сжатием не переписываются: пометка переживает сжатие и падает только откатом |
| Overview | `OverviewPanel.tsx`, `OverviewPane` в `panes.tsx`, `overview: {…}` в `App.tsx:478` | карточки Context, Connectors, Background, Changes (+ полоска PR). `PaneContext` уже даёт панели `chatBlocks`, `onOpenFile` и `openFile` — панель может считать список сама, без правки `App` |
| Открытие файла | `FileTarget { path, side }` (`src/lib/git.ts:148`), `onOpenFile` в `ChatPanel` и viewer | строка Documents открывает файл в viewer рядом с чатом, как ссылка в ответе |
| Язык интерфейса | `src/lib/i18n.ts` (`t`, `useT`, `MessageKey`, `PluralBase`), `src/locales/{en,ru}.json`, `src/__tests__/interfaceLanguage.test.ts`, `docs/65-interface-language.md` | тексты новой карточки и строки Overview — ключи в двух каталогах; `describeTool` уже говорит ключами, а не строками |
| Таблица мест инструмента | `AGENTS.md:71–80` | десять строк: пять держит компилятор или тест, `loads_up_front` — свой тест, а подпись и иконка — никто |
| Тесты, которые держат места | `what_waits_for_tool_search_is_these` (`domain/tools/tests.rs:122`), `agent_mode_offers_every_tool_there_is` (`conversation_mode.rs:304`), `every_tool_is_redacted` (`tool_call_log.rs`), `every_tool_in_all_reaches_its_variant` (`parse.rs:305`), `every_tools_rewind_flag_matches_the_window` (`architecture.rs:441`), `interfaceLanguage.test.ts` | новый вариант попадает в них сам; правки — только там, где выбор осознанный |
| Тесты панелей | `src/__tests__/OverviewPanel.test.tsx`, `asideLists.test.tsx` | карточка и её поведение проверяются там же |

## Решения

### 1. Пометка — отдельный инструмент, а не поле у `writeFile`

`handOver { path, title, note? }`: «передай пользователю этот документ». Отдельный акт, а не
признак записи, потому что пометка нужна и файлу, написанному ходом раньше, и найденному
готовому (ADR, чужой отчёт), и повторяется после правки — это три случая, в которых
`writeFile` не участвует вовсе. И потому что `writeFile`/`editFile` — самые горячие схемы в
запросе: поле, нужное в одном вызове из десяти, стоит в каждой строке каждой модели.

Отвергнуто:

- **Аргумент `reader`/`marked` у `writeFile`/`editFile`** — см. выше: не покрывает готовые
  и чужие документы, и разметка появляется там, где пишутся все файлы, включая тесты и
  конфиги.
- **Фронтматтер в самом файле** (`<!-- kibo:read -->`) — это текст пользователя в его
  репозитории: попадает в коммит и дифф, ломает «чистый Markdown» в `docs/`, и не работает
  для чужого документа без правки.
- **Расширить `present`** — он про прототип: версии папки чата, манифест `prototype.json`,
  iframe-превью, только `.html`, только роль Prototype. Markdown-план в `docs/` туда не
  ложится ни по смыслу, ни по коду.

### 2. Список документов — производная транскрипта, не новое состояние чата

Как `versionsOf` в `prototype.ts` и `touchedFiles`: «что модель пометила» — это её вызовы,
сохранённые с чатом. Ни поля в `ChatRecord`, ни журнала, ни `chat_save`, ни экспорта.
Отсюда бесплатно получаются верные свойства: пометка переживает перезапуск и сжатие (блоки
ленты сжатие не трогает), откат чата к сообщению до пометки её снимает — как снимает
показанную страницу, — а расхождения «в записи чата одно, в ленте другое» не бывает.

Отвергнуто: **поле `documents` рядом с `plan`** — пришлось бы провести через
`chat_stream_outcome`, `chat_save`, журнал хода, экспорт и восстановление, и появился бы
второй источник правды о том, что уже есть в ленте.

### 3. В Overview — карточка Documents открытого чата, и только когда она не пуста

Список того же чата, что Context и Background: это документы, написанные для разговора,
который открыт. Панель считает его сама из `chatBlocks` (как `FilesPanel`), `App` не
участвует. Карточка стоит первой — то, что стоит прочитать, важнее заполненности окна — и
скрыта целиком, когда документов нет: пустая секция в каждом чате — шум, а у полоски PR уже
есть такой же приём.

Строка: заголовок, путь, `note` в подсказке; клик открывает файл в viewer (`side: "worktree"`),
открытый файл помечен `aria-current`, как строка в Files. Счётчик — сколько документов
(число, как у Connectors, — без формы множественного числа).

Отвергнуто: **отдельная панель Documents** (новый `AsideTab`, очередь в меню «⋮» ради того,
что нужно раз в разговор) и **список по папке** (нужен свой стор, и в нём были бы документы
чатов, которых пользователь не видит).

### 4. В ленте — карточка, как у `present`, а не строка вызова

Вызов `handOver` рисуется карточкой: иконка файла, заголовок, путь, `note`, кнопка Open.
Карточка — результат работы («вот что прочитать»), а не шаг, как чтение или grep; строка
вызова с сырым JSON ничего не говорит. Ветка в `renderBlock` рядом с `presentedOf`
(`ChatPanel.tsx:1596`), открытие — через тот же `onOpenFile`, что у ссылок в ответе. Тексты
карточки — `t("ui.presented.open")` у кнопки и новые ключи у подписи; `note` — слова модели,
то есть данные, а не текст интерфейса.

### 5. Предлагается в Agent; Analyst, хелперы и роли — нет

Документ для чтения появляется там, где пишут файлы, — в Agent. Analyst отвечает, а не
предлагает работу, и документов своих у него нет; у хелперов карточка легла бы в чужую
ленту; у Prototype уже есть `present`, у Kubernetes ответ живёт в чате. Это осознанный
выбор, а не «пока»: `agent_mode_offers_every_tool_there_is` держит его числом, а
`an_analyst_gets_the_helper_handoffs_memory_board_and_servers` — набором Analyst.

### 6. «Прочитано» не отслеживается

Список отвечает на вопрос «что мне стоит прочитать», а не «что я уже прочитал». Отметка
«прочитано» в localStorage пережила бы откат и разошлась бы с лентой, а счётчик
непрочитанных — это ещё одно состояние, которое надо чистить. Открытый файл помечен в
строке, пока он открыт, — этого достаточно; отдельная отметка — вне плана.

### 7. Промпт Agent называет инструмент — поэтому он в `loads_up_front`

Модель, только что записавшая `docs/NN-…md`, не станет искать инструмент, о котором не
сказано: в `mode_instructions(Agent)` (`domain/prompt.rs`) добавляется короткий абзац —
документ, который пользователь должен прочитать (план в `docs/`, запись решения, отчёт),
передаётся `handOver` после записи и снова после правки, достойной перечитывания; план
самого разговора — это `writePlan`, не он. Раз промпт называет инструмент, он объявляется в
каждом запросе (`loads_up_front`). Тест `what_waits_for_tool_search_is_these` перечисляет
тех, кто ждёт `toolSearch`, и сравнением с точным списком: инструмент, не добавленный в
`loads_up_front`, попадёт туда и упадёт тест — то есть выбор придётся сделать явно.

### 8. Форма вызова и результата: путь и заголовок, без версий

Аргументы — `path` (относительно корня папки чата), `title` (до 80 символов, как у `present`),
`note` (необязательная строка до 200 символов — зачем читать; она показывается в карточке и
в строке Overview). Отказы: пустой или длинный заголовок, файла нет, это папка, путь уходит
за корень. Расширение не проверяется: viewer сам скажет, что не умеет, а описание
инструмента говорит «документ — Markdown, текст, AsciiDoc».

Результат — квитанция `HandedOver { path, title }` в разрешённом виде (как `Presented` без
версии): путь, нормализованный бэкендом, — то, что рисует карточка. Текст файла в результат
не идёт: модель его только что читала или писала. В журнале вызовов путь, заголовок и `note`
остаются — это слова пользователю, как `reason` у `offer`, а не содержимое файла.

## Слои

- `domain/tools/args.rs` — `HandOverArgs`; `call.rs` — `ToolCall::HandOver`,
  `ToolResult::HandedOver`; `mod.rs` — `ToolName::HandOver` и его свойства.
- `services/ai_tools/tools/hand_over.rs` — проверка аргументов и результата (I/O только на
  существование файла, через `resolve_existing`, как `present`), определение для модели;
  строка в `DEFINITIONS` и ветка `dispatch` в `tools/mod.rs`.
- `services/ai_tools/model_text.rs`, `parse.rs`; `domain/tool_call_log.rs`;
  `domain/conversation_mode.rs`; `domain/prompt.rs`.
- Фронт: `src/lib/documents.ts` (тип и деривация), `src/components/DocumentCard.tsx` + `.css`,
  `OverviewPanel.tsx` + `.css`, `OverviewPane` в `panes.tsx`, ветка в `ChatPanel.tsx`,
  `LABELS`/`ACTIVE_VERBS`/`RUN_PHRASES` в `describeTool.ts`, ключи в `src/locales/{en,ru}.json`,
  `handOver` в `ACCOUNTED` (`src/lib/rewind.ts`).
- События и команды не нужны: пометка приходит в ленте тем же потоком, что и вызов, а
  Overview читает транскрипт, который у него уже есть.

## Нарезка

Каждый этап — отдельный коммит с тестами и мутационной проверкой
([11-mutation-testing.md](11-mutation-testing.md)).

**DH-1. Инструмент, промпт и его места.** Всё, что делает вызов возможным и видимым модели;
UI ещё нет — вызов виден сырым именем.
- `HandOverArgs`, варианты `ToolCall`/`ToolResult`, `ToolName::HandOver` в `ALL`; `wire_name`
  `handOver`, `loop_weight` 1, `is_mutating` false, `runs_alongside` false (пометка не гонится
  рядом с записью того же файла), `rewind_sees` true, `loads_up_front` true с причиной.
- `hand_over.rs`: нормализация заголовка и `note`, отказы, относительный путь; строка
  `DEFINITIONS`, ветка `dispatch`, текст результата в `model_text.rs`, ветка `parse.rs`,
  строка в `tool_call_log.rs`; `handOver` в `ACCOUNTED` (`src/lib/rewind.ts`) — иначе
  `architecture.rs` краснеет.
- `conversation_mode.rs` — только Agent; абзац в `mode_instructions(Agent)`.
- Тесты: `all_is_complete` (52 → 53), `every_tool_in_all_reaches_its_variant`, отказы по
  одному тесту на каждый (пустой заголовок, 81 символ, нет файла, папка, путь за корень),
  заголовок и `note` обрезаны и без пробелов по краям, путь в результате относительный,
  `every_tool_is_redacted` (в образце `note` — слова модели, как `reason` у `offer`),
  `what_waits_for_tool_search_is_these` (новый инструмент в нём не появляется),
  `every_tools_rewind_flag_matches_the_window`, `mode_instructions(Agent)` содержит
  `handOver`, а Analyst/Review/Explore его не получают.
- Готово: `cargo check && cargo test`, `bun run tsc --noEmit` (из-за `ACCOUNTED`).

**DH-2. Карточка в ленте.**
- `src/lib/documents.ts` — `HandedOver`, `handedOverOf(block)` (только `status === "done"`,
  только `result.result === "handedOver"`), `handedOverIn(blocks)` (последняя пометка на путь
  побеждает — как `versionsOf`, — свежие сверху).
- `DocumentCard.tsx` + `.css`: иконка `FileText`, заголовок, путь, `note`, кнопка
  `t("ui.presented.open")`; ветка в `renderBlock` рядом с `presentedOf`, открытие через
  `onOpenFile`.
- `describeTool.ts` — `case "handOver"` (в строке заголовок, путём — то, что раскрывается) и
  три ключа вместо строк: `ui.tool.handOver` в `LABELS`, `ui.tool.act.handOver` в
  `ACTIVE_VERBS`, `ui.tool.ran.handOver` (форма множественного числа) в `RUN_PHRASES`; сами
  ключи — в `src/locales/en.json` и `ru.json` с формами, которых требует каталог.
- Тесты `src/__tests__/`: деривация (порядок, дубли, отказ и незавершённый вызов не
  считаются, битый результат не рисует карточку), рендер карточки (включая текст кнопки),
  строка `describeTool`; `interfaceLanguage.test.ts` проходит без добавлений в `STAYS`.
- Готово: `bun run tsc --noEmit && bun test`.

**DH-3. Пункт в Overview.**
- `OverviewPanel.tsx` — `documents`, `onOpenDocument`, `openFile`; карточка первой и скрыта
  при пустом списке, строки в стиле Connectors, `aria-current` у открытого файла; заголовок и
  подсказка — ключами `ui.overview.documents*` в обоих каталогах, `useT()` уже вызван в
  компоненте.
- `OverviewPane` в `panes.tsx` — `handedOverIn(chatBlocks)` и открытие
  `{ path, side: "worktree" }`; `App` не меняется.
- Тесты в `OverviewPanel.test.tsx`: без документов карточки нет; строки в порядке свежести;
  клик открывает файл; повторная пометка того же пути не дублирует строку.
- Готово: `bun run tsc --noEmit && bun test`.

**DH-4. Документы и проверка.** `CHANGELOG.md` (строка под `## Unreleased`, сейчас это
третья строка файла), строка статуса в `docs/README.md`; прогон `agent_bench` той же
моделью, что и раньше, — промпт и набор инструментов менялись (`CLAUDE.md`); ручная
проверка в запущенном приложении: написать план, пометить, увидеть карточку и строку
Overview, открыть файл, переключить язык и увидеть переведённые подписи.

## Вне плана

- Отметка «прочитано», счётчик непрочитанных, фильтр — вернуться, если документов в чате
  станет много.
- Отдельная панель Documents и список по всем чатам/папке.
- `handOver` у Analyst и ролей — решается по тому, спрашивают ли аналитика «что почитать».
- Разметка в самом файле (фронтматтер) — только если пометке понадобится переживать
  экспорт чата.
- Картинки и бинарные файлы: карточка ведёт в viewer, который их не покажет; отдельная
  работа — превью.

## Открытые вопросы

1. **Имя.** `handOver` (так это слово уже звучит в приложении — «handing it over» в
   `PlanSheet.tsx`) или `markDocument` (прямее говорит, что делает). Wire name дёшево
   меняется только до DH-1.
2. **Analyst.** Сейчас инструмент ему не предлагается. Нужно ли ему передавать документ,
   который он нашёл в репозитории, — это одна строка в `conversation_mode.rs` и один тест.
3. **Бенч.** `agent_bench` требует ключа и модели (`AGENT_BENCH_*`). Если ключа нет, DH-4
   пишет «не проверено» и PR идёт без замера — как в 59, 60 и 64.

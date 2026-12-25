# Ранбуки стилей для прототипов: жанр говорит, что строить, направление — как выглядеть

План, предложен 2026-12-23. **PS-1…PS-4 сделаны 2026-12-23**, на живой модели не
проверялось (нет ключа бенча). Роль Prototype получает встроенные памятки-гайды по
жанрам (лендинг, дашборд, магазин, мобильное приложение, питч-дек…) и визуальным
направлениям (editorial, brutalist, luxury…). Устройство — как у ранбуков Kubernetes
(`docs/21-kubernetes-mode.md`, решение 7): в промпт идут только имя и строка «когда
это читать», сам текст модель читает по требованию инструментом `styleGuide`.
Пользователь кладёт свои гайды в `~/.kibo/runbooks/prototype/`, они заменяют встроенные
по имени; гайд из Catalog с ролью `prototype` встаёт туда же. Работа заканчивается
набором жанров и направлений в бинаре, инструментом, ролью `prototype` в Catalog и
документом в `docs/31-prototype-role.md`.

Кода в документе нет — только решения.

## Что уже есть

**Ранбуки Kubernetes, всё переиспользуется.**

- `src-tauri/src/domain/pages/runbooks.rs` — `Runbook { name, sign, text, own }`, `parse`
  (имя из строчных букв, цифр и дефиса; строка `Sign:` или первый не-заголовок; до
  200 символов), `merged(own)` (свой файл с тем же именем заменяет встроенный, остальные
  свои идут следом по алфавиту), `listing(&[Runbook])` (в промпт — имена и строки-«sign»,
  без текстов), `is_built_in(name)`, таблица `BUILT_IN` из семи `include_str!`-файлов
  `src-tauri/runbooks/kubernetes/*.md`. Тесты: формат каждого встроенного (< 4 КБ,
  `# `-заголовок, `Sign:` длиннее 20 символов, инструменты существуют, ссылки на другие
  ранбуки существуют), разбор, слияние, вид списка.
- `src-tauri/src/infra/stores/runbooks_store.rs` — `dir()` = `<app_dir>/runbooks/kubernetes`,
  `own()` читает `*.md` до 32 КБ, битые/большие/плохо названные пропускает.
- `src-tauri/src/services/chat/turn_setup.rs:411` — каждый ход: `merged(store::own())`,
  результат едет в `ChatTurn.runbooks` (`services/chat/plain_chat.rs:41`) и дальше в
  `Place::Chat { runbooks, .. }` (`services/chat/llm_chat/calls.rs:304`).
- `src-tauri/src/domain/agents/prompt.rs:493` — список ранбуков отдельным системным сообщением
  (`chat_system_messages`), только если у роли в `tools()` есть `KubeRunbook`; список
  стоит после роли и перед языком, чтобы промпт-кеш провайдера не ломался каждый ход.
- `src-tauri/src/domain/chat/tools/scope.rs:147` — `ToolScope.runbooks: Vec<Runbook>`: что
  перечислил промпт, то инструмент и прочтёт.
- `src-tauri/src/services/agents/ai_tools/tools/runbook.rs` — инструмент `kubeRunbook`
  (аргумент `{ "name": "…" }`, ответ `ToolResult::Kube { text, summary }`, `summary` —
  `"built in"` или `"the user's"`, на неизвестное имя — ошибка со списком всех).
- Места инструмента из таблицы `AGENTS.md`: `ToolName::KubeRunbook` (`domain/chat/tools/mod.rs`:
  `ALL`, `wire_name`, `loads_up_front`, `is_mutating`, `runs_alongside`, `rewind_sees`,
  `loop_weight`), `ToolCall::KubeRunbook(KubeRunbookArgs)` (`domain/chat/tools/call.rs`,
  `kube_args.rs:134`), `parse.rs:64`, `tools/mod.rs` (`DEFINITIONS`, `dispatch`,
  тест-таблица «каждый ToolCall разбирается»), `domain/chat/tool_call_log.rs:352`,
  `ChatRole::Kubernetes.tools()`; фронт: `describeTool.ts` (метка `ui.tool.kubeRunbook`,
  ветка `block.name.startsWith("kube")` — аргумент, `meta` из `summary`, `detail` из
  `text`), локали `en/ru.json`, иконка в `ChatPanel.tsx` (`TOOL_ICON`/`ShipWheel`),
  `rewind.ts` (`ACCOUNTED` не содержит kube-инструментов — `rewind_sees` у них `false`).
- `src-tauri/src/infra/stores/runbooks_store.rs`-тесты, `services/chat/plain_chat.rs:484`
  (`the_kubernetes_role_is_told_of_the_runbooks_and_reads_one_when_it_asks`),
  `domain/agents/prompt.rs:1084` (порядок сообщений), `src/__tests__/describeTool.test.ts:835`.

**Где ранбук выбирается по «симптому», а здесь — по брифу.** `docs/21`, решение 7:
ранбук — короткая памятка «как разбирать один вид сбоя», знание компании в своих файлах
ценнее встроенного, поэтому в промпте только список.

**Catalog уже знает про роль ранбука.**

- `src-tauri/src/domain/ui/catalog.rs:46` — `RUNBOOK_ROLES = ["kubernetes"]`; запись вида
  `runbook` обязана назвать роль, `target()` кладёт её в `runbooks/<role>/<id>.md`;
  `services/pages/catalog.rs:141` — `replaces_built_in` по `runbooks::is_built_in(&item.id)`;
  `infra/stores/catalog_store.rs` хранит `Installed { role, … }`.
- Тесты каталога (`rows_say_where_each_kind_goes_and_what_a_runbook_replaces` и др.)
  читают `runbooks/kubernetes/<id>.md`.

**Роль Prototype.**

- `src-tauri/src/domain/pages/prototype/prompt.md` (в `ChatRole::Prototype.prompt()`) —
  статический текст: направление (8 слов: editorial, brutalist, luxury, playful,
  industrial, retro-futuristic, minimal, maximalist), десять шрифтов, токены
  `theme.css`, композиция, тип/цвет, Motion (`motion/react-sync`), Charts
  (`react-chartjs-2`/`chart.js`), `By kind` (web/mobile/deck), файлы и импорты.
- `domain/pages/prototype/canvas.rs` — `Kind { Web, Mobile, Deck }`, `PROVIDED` (шесть
  разрешённых bare-импортов), граф импортов; `domain/chat/chat_role.rs:170` — инструменты
  Prototype: readFile, listFiles, writeFile, editFile, delete, present, webSearch,
  webFetch; своей страницы настроек у роли нет.
- `ToolResult` помечен `#[serde(tag = "result", rename_all = "camelCase")]` — варианты
  едут как `"kube"`, `"file"`, …
- `docs/31-prototype-role.md` — решения 1–8, таблица инструментов, нарезка P-*;
  `docs/81-prototype-canvas.md` — канвас CV-*.

**Чего нет.** Второй полки ранбуков, второго инструмента чтения памяток, текстов
гайдов, роли `prototype` в каталоге, страницы настроек Prototype.

## Решения

### 1. Гайд читается по требованию инструментом, а не лежит в промпте

В промпт идёт список «имя — одна строка, когда открывать»; полный текст — за вызовом
`styleGuide`, один раз на разговор. Гайдов будет полтора десятка по 1.5–3 КБ, а модели
нужны один жанр и одно направление — класть всё в промпт значит отнимать каждый ход у
правил холста и размывать внимание. Один лишний вызов инструмента — та же цена, что у
`kubeRunbook` (`docs/21`, решение 7). Отвергнуто: вставка гайдов по `kind` в промпт
(жанров больше трёх, и направление ортогонально виду); поле стиля в `canvas.json`
(стиль выбирает модель, а не пользователь).

### 2. Одна полка `prototype`, в ней два семейства — жанры и направления

Встроенные файлы — `src-tauri/runbooks/prototype/*.md`, свои — `~/.kibo/runbooks/prototype/`.
**Жанр** отвечает на «что страница должна делать»: `landing`, `dashboard`, `ecommerce`,
`mobile-app`, `onboarding`, `pitch-deck`, `report-deck`. **Направление** — на «как она
выглядит»: те же восемь слов, что уже называет промпт (`editorial`, `brutalist`,
`luxury`, `playful`, `industrial`, `retro-futuristic`, `minimal`, `maximalist`). Модель
берёт один жанр и, если выбрала направление из списка, одно направление. В таблице
встроенных у записи есть семейство, поэтому список печатает сначала жанры, потом
направления. Отвергнуто: две полки и два инструмента (два списка за одну и ту же
работу); направления внутри жанровых гайдов (дублирование и смешение «что» и «как»).

### 3. Ранбуки обобщаются в полки (`Shelf`), второй модуль не заводится

`domain/pages/runbooks.rs` получает `Shelf { Kubernetes, Prototype }`: у полки своя таблица
встроенных, папка, маркер строки-«когда» (`Sign:` у Kubernetes, `When:` у Prototype),
семейство записи (у Kubernetes его нет) и свой вводный текст `listing`. `Runbook`,
`parse`, `merged`, `is_built_in` становятся общими по полке; `infra/runbooks_store`
получает `own(shelf)`; `turn_setup` читает полку по роли (`Kubernetes` → кубер,
`Prototype` → прототип, остальным — пусто). Поле `sign` переименовывается в `when`:
строка «when to read it» — и признак сбоя, и бриф; фронт `src/lib/kube.ts` и
`KubeSettings.tsx` переименовываются вместе с ним. Отвергнуто: копия модуля для
прототипа (два парсера, два слияния, два теста формата); оставить `sign` (в гайде
«Sign: лендинг» читается как ошибка).

### 4. Инструмент — `styleGuide`, по образцу `kubeRunbook`

Проводное имя `styleGuide`, аргумент `{ "name": "landing" }`, ответ — текст гайда и
`summary` `"built in"`/`"the user's"`; неизвестное имя — ошибка со списком доступных.
Читает из того же `ToolScope.runbooks`, что перечислил промпт: в ходе роли Prototype
там полка `prototype`, в ходе Kubernetes — кубер. Свойства как у `kubeRunbook`: не
мутирующий, не идёт параллельно, вес 1; `loads_up_front` — **да**: промпт называет
инструмент с первого шага, а нелистингованный инструмент ждал бы `toolSearch`.
Отвергнуто: обобщить `kubeRunbook` до `runbook(name, shelf)` (имя в промпте кубера
уже закреплено, а модель не должна знать про полки; для неё это разные инструменты).

### 5. Ответ обоих инструментов — `ToolResult::Note { text, summary }`

`kubeRunbook` и `styleGuide` возвращают одну и ту же форму «текст памятки + пара слов
для строки транскрипта»; вариант `Note` (в JSON `"result": "note"`) заменяет
`ToolResult::Kube` у `kubeRunbook` (у остальных kube-инструментов `Kube` остаётся —
они отдают таблицы, YAML и логи кластера). Так у фронта одна ветка на обе памятки.
Отвергнуто: `styleGuide` отдаёт `ToolResult::Kube` (имя врёт) или свой вариант
(две одинаковые формы).

### 6. Список в промпте — отдельным системным сообщением, как у кубера

`chat_system_messages` добавляет `runbooks::listing(shelf)` после роли, перед языком,
когда в `role.tools()` есть инструмент этой полки. Вводный текст прототипа: гайды —
как этот вид страницы строится здесь; при совпадении брифа открой гайд `styleGuide`
до первого файла и следуй ему; один жанр и, если подходит выбранный вид, одно
направление; помеченные «(the user's)» — свои, они главнее общего знания. Строки —
`- landing — <строка When:>`. Промпт `prompt.md` не меняется: правила холста уже
на месте, а список приходит рядом.

### 7. Catalog: роль `prototype` для ранбуков

`RUNBOOK_ROLES` получает `"prototype"`: запись `runbook` с `"role": "prototype"`
ставится в `runbooks/prototype/<id>.md` и заменяет встроенный гайд того же имени
(`is_built_in(shelf, id)` по роли записи). Иначе свои гайды кладутся только вручную,
а каталог — штатный путь для памяток роли. Тесты каталога: установка в папку
прототипа, подмена встроенного `landing`, удаление возвращает встроенный.

### 8. Формат гайда и что из него держит тест

```markdown
# Landing

When: <одна строка — какой бриф открывает этот гайд>

## Structure
## Type and tokens
## Motion
## Don'ts
## Checklist
```

Правила те же, что у ранбуков: `# `-заголовок, строка `When:` длиннее 20 и короче 200
символов, весь файл меньше 4 КБ (гайд читается в разговор целиком), имя — строчные
буквы, цифры и дефис. Дополнительно к куберу, потому что гайд пишется для холста:
каждый `font-<имя>` — из десяти вшитых семейств; каждый показанный импорт (`from
"…"`) — из `canvas::PROVIDED`; ссылка «гайд `имя`» указывает на существующий гайд;
у каждого из восьми слов направления в `prompt.md` есть гайд-направление. Встроенных
гайдов прототипа не касаются тесты кубера, но тест формата у обеих полок общий.

### 9. `styleGuide` виден rewind как чтение

В отличие от kube-инструментов, `styleGuide` пишется в `ACCOUNTED` (`src/lib/rewind.ts`,
комментарий «текст памятки, ничего не записано»), и `rewind_sees()` у него `true`:
чат Prototype живёт в настоящей папке, и откат к сообщению не должен считать чтение
гайда «могло что-то записать». Тест `every_tools_rewind_flag_matches_the_window`
держит пару.

### 10. Показ гайдов пользователю — в `docs/31` и папке, но не в UI

Список гайдов — в `KubeSettings`-подобной вкладке Prototype не появляется: у роли нет
страницы настроек, а заводить её ради чтения памяток — отдельная работа. Пользователь
видит свои файлы в `~/.kibo/runbooks/prototype/` и установленные — в Catalog.

## Слои

- `domain/pages/runbooks.rs` — `Shelf`, семейство, `when` вместо `sign`, `parse`/`merged`/
  `listing`/`is_built_in` по полке; встроенные гайды через `include_str!`.
- `domain/chat/tools/` — `ToolName::StyleGuide` со всеми свойствами, `ToolCall::StyleGuide
  (StyleGuideArgs { name })` рядом с `kube_args.rs`, `ToolResult::Note`; `scope.rs` —
  без изменений формы (`runbooks` — полка роли).
- `domain/agents/prompt.rs` — список по полке роли; `domain/chat/chat_role.rs` — `StyleGuide` в
  инструментах Prototype.
- `infra/stores/runbooks_store.rs` — `own(shelf)`; `src-tauri/runbooks/prototype/*.md`.
- `services/agents/ai_tools/tools/` — `guide.rs` (или `runbook.rs` с обеими функциями и одним
  тестом), `parse.rs`, `tools/mod.rs` (`DEFINITIONS`, `dispatch`, тест-таблица);
  `services/chat/turn_setup.rs` — полка по роли; `services/agents/ai_tools/tools/runbook.rs` —
  `ToolResult::Note`.
- `domain/chat/tool_call_log.rs` — `StyleGuide` в списке redaction; `infra/catalog_store`
  не меняется, каталог — `domain/ui/catalog.rs` (`RUNBOOK_ROLES`) и `services/pages/catalog.rs`
  (`replaces_built_in` по полке роли).
- Фронт: `src/lib/describeTool.ts` (метка, ветка kube-чтения), `src/locales/{en,ru}.json`,
  `src/components/ChatPanel.tsx` (иконка), `src/lib/rewind.ts` (`styleGuide` в
  `ACCOUNTED`), `src/lib/kube.ts` и `KubeSettings.tsx` (`when` вместо `sign`).
- Инструмент: все места из таблицы `AGENTS.md`; предлагается только роли Prototype
  (тест роли), ни одному другому режиму.

## Нарезка

**PS-1. Полка prototype, инструмент `styleGuide` и первый гайд — `landing`.**
Обобщение `domain/pages/runbooks.rs` на `Shelf` (`Kubernetes`/`Prototype`, маркер `When:`,
семейство, вводный текст списка, `when` вместо `sign`) с переносом существующих тестов;
`runbooks_store::own(shelf)`; `turn_setup` — полка по роли; `domain/agents/prompt.rs` — список
по полке; `ToolName::StyleGuide` во всех местах таблицы `AGENTS.md` (включая
`ToolResult::Note` для обеих памяток, `ACCOUNTED`, метку, иконку, локали, тесты
`describeTool.test.ts`); `guide.rs` с инструментом и ошибкой на неизвестное имя;
`ChatRole::Prototype.tools()` с `StyleGuide`; Catalog: `RUNBOOK_ROLES + "prototype"`,
`is_built_in`/`replaces_built_in` по полке; первый встроенный гайд
`runbooks/prototype/landing.md` — Structure, Type and tokens, Motion, Don'ts, Checklist
по правилам `prompt.md` и нашим библиотекам; общий тест формата для обеих полок,
тест «у Каждого вида инструмента свои гайды», тест каталога на роль `prototype`, тест
`plain_chat` «роль Prototype слышит список гайдов и читает один» и «кубер-ранбук
Prototype не читает». Мутации — на полку, маркер, роль, выдачу инструмента, каталог,
подмену встроенного.

**PS-2. Жанровые гайды.** `dashboard`, `ecommerce`, `mobile-app`, `onboarding`,
`pitch-deck`, `report-deck` в таблицу встроенных полки и в `runbooks/prototype/`.
Тесты: формат (PS-1), у каждого жанра `When:` ловит свой бриф; ссылки на соседние
гайды и импорты валидны. Кода кроме таблицы нет; мутации — снятая проверка формата
на новых файлах (существующий тест по `ALL` встроенных).

**PS-3. Направления.** Восемь гайдов-направлений (`editorial`, `brutalist`, `luxury`,
`playful`, `industrial`, `retro-futuristic`, `minimal`, `maximalist`). Тест-контракт:
у каждого слова направления в `prompt.md` есть гайд-направление той же полки; список
печатает жанры перед направлениями. Мутация — удалить строку направления из таблицы
(тест ссылки/промпта падает).

**PS-4. Документы.** `docs/31-prototype-role.md`: решение 9 «Ранбуки стилей», строка
`styleGuide` в таблице инструментов, отметка в нарезке; `docs/README.md` — статус;
`CHANGELOG.md` — строка пользователю; `AGENTS.md` — только если появится место вне
существующей таблицы (не ожидается). Проверка на живой модели — вручную: два-три
брифа разных жанров; без неё записать в отчёт.

**PS-1, 2026-12-23, выполнено.** Полка `prototype` в `domain/pages/runbooks.rs` (`Shelf`,
`Shelf::ALL`, `Family`, маркер `When:`, поле `when` вместо `sign`, `shelf_for_role`),
`runbooks_store` по полке, полка по роли в `turn_setup` и `commands/chat/plain_chat.rs::chat_frame`,
список в промпте по полке; `ToolName::StyleGuide` и `ToolResult::Note` проведены по всем
местам таблицы `AGENTS.md` (включая `ACCOUNTED`, метку, иконку, локали,
`describeTool.test.ts`); инструмент в `services/agents/ai_tools/tools/guide.rs` (разбор имени
общий — `runbook::note`); `ChatRole::Prototype` с `styleGuide`; Catalog — роль
`prototype`, `is_built_in`/`replaces_built_in` по полке, тест «установил — читается
свой, снял — снова встроенный», тест «роли каталога — это полки»; первый гайд
`runbooks/prototype/landing.md` (3419 байт); общий тест формата обеих полок (шрифты —
только десять вшитых, и список сверен со скриптом сборки; импорты — только
`canvas::PROVIDED`, ссылки — только на существующие гайды, `When:` меряется по строке
файла до обрезки); тест соответствия полки инструменту роли, тест `turn_setup` на полку
по роли, тесты `plain_chat` и `prompt` на список гайдов, чтение и отказ `kubeRunbook`
роли Prototype. Шрифты, Motion и Chart.js для страниц — отдельным коммитом до этого
(`prototype: bundled fonts, Motion for React and Chart.js for pages`): на них опираются
гайд и тест его импортов. `cargo test --lib` — 3688 прошли; `bun test` — 2548 прошли;
`bun run tsc --noEmit` чисто.

**Мутации: двенадцать, все пойманы.** Маркер полки `When:` → `Sign:`; семейство гайда
снято; `styleGuide` в ошибке зовёт «runbook»; `replaces_built_in` проверяется только по
кубер-полке; `Shelf::Prototype` у `shelf_for_role` → `Kubernetes`; `styleGuide` убран из
`ACCOUNTED` (`rewind.ts`); `styleGuide` убран из `loads_up_front`; папка полки всегда
`kubernetes`; вводный текст списка зовёт `kubeRunbook`; обе памятки отвечают
`ToolResult::Kube`; выбор полки в `turn_setup` всегда `Kubernetes`; ветка `styleGuide` в
`describeTool` снята (`bun test`). Выживших и эквивалентных нет.

**PS-2, 2026-12-23, выполнено.** Шесть жанровых гайдов — `dashboard`, `ecommerce`,
`mobile-app`, `onboarding`, `pitch-deck`, `report-deck` — в `runbooks/prototype/` и в
таблице встроенных (3337–3743 байта); разделы — по шаблону решения 8, это держит тест
формата; шрифты только из десяти вшитых, у Latin-only `Fraunces` и `Bricolage Grotesque`
оговорка про русскую копию; размеры тела и слайдов держат пол `prompt.md` (16px у
интерфейса, 24px у `deck`); футер слайдов не дублирует номер, который рисует
приложение; брейкпоинтов нет — холст фиксированный. Тесты:
`every_genre_guide_catches_its_own_brief` (слово брифа есть в `When:` и выбирает ровно
один гайд, семейство `Genre`, список жанров совпадает с таблицей, кью не повторяются)
и `every_guide_file_is_a_built_in_one` (каждый `.md` в папках обеих полок есть в
таблице). `cargo test --lib` — 3690 прошли (один флейк `services::agents::wake` на первом
прогоне, одиночный перезапуск зелёный); `bun test` — 2548 прошли; `bun run tsc --noEmit`
чисто.

**Мутации PS-2: семь, все пойманы.** Строка `report-deck` убрана из таблицы; `ecommerce`
записан направлением; под именем `dashboard` открывается текст `landing`; в новом
гайде назван невшитый `font-inter`; в новом гайде импорт вне `canvas::PROVIDED`; раздел
гайда переименован вне шаблона; из `When:` убрано слово, которое ловит бриф. Выживших
и эквивалентных нет.

**PS-3, 2026-12-23, выполнено.** Восемь гайдов-направлений — `editorial`, `brutalist`,
`luxury`, `playful`, `industrial`, `retro-futuristic`, `minimal`, `maximalist` — в
`runbooks/prototype/` и в таблице встроенных после жанров (3124–3730 байт); каждый
`When:` называет слово направления, которое выбирает ровно этот гайд. По ревью сведено с
`prompt.md`: не больше двух семейств (моно-направления используют моно как тело, а не
третье семейство), тело 16px+ при 1.5–1.7, заголовки 1.1–1.3, тайминги в диапазонах
промпта (150–250 мс отклики, 0.4–0.8 с входы), у `minimal` герой получает одну тихую
глубину по правилу промпта вместо запрета фона, у `industrial` строка сборки вместо
стат-стрипа. Тест `every_direction_the_prompt_names_has_a_guide`: слова направлений
разбираются из `prompt.md`, каждое имеет гайд `Direction` в порядке промпта, слово есть
в его `When:` как отдельное слово и выбирает только его, жанры печатаются перед
направлениями. `cargo test --lib` — 3691 прошли; `bun test` — 2548; `bun run tsc --noEmit`
чисто.

**Мутации PS-3: шесть, все пойманы.** Строка направления убрана из таблицы; `minimal`
записан жанром; из `When:` убрано слово направления; два направления переставлены
(порядок разошёлся с промптом); слово направления заменено другим с тем же префиксом
(`minimal` → `minimalist`); повторно — удалённая строка на финальном тесте. Выживших и
эквивалентных нет.

**PS-4, 2026-12-23, выполнено.** Решение 9 «Ранбуки стилей», строка `styleGuide` в таблице
инструментов и этап P-11 в нарезке — в [31-prototype-role.md](31-prototype-role.md);
строка в `docs/README.md` переведена в «Сделано PS-1…PS-4», в `CHANGELOG.md` —
пользовательская строка. `AGENTS.md` не менялся: `styleGuide` уже проведён по его
таблице в PS-1. **На живой модели не проверялось** — нет ключа бенча (`AGENT_BENCH_*`):
ручной прогон двух-трёх брифов разных жанров остаётся владельцу.

**Доработка после ревью стилевых гайдов, 2026-12-23, выполнено.** Ревью нашло одинаковые
лендинги: направления давали прилагательные («quiet space, high-contrast serif»), а не
рецепт; процесс не требовал прочитать гайд направления; пример `@theme` в промпте был
готовой палитрой. Исправлено:

- Процесс в `src-tauri/src/domain/pages/prototype/prompt.md`: до первого файла — два гайда через
  `styleGuide` (жанр + направление), выбор и причина — первой строкой ответа; направление
  решает палитру, пару шрифтов, героя и моушен; пример `@theme` помечен «синтаксис, не
  палитра, не копировать»; если ни одно из восьми не подходит — модель придумывает своё
  направление (палитра, пара, герой, моушен) и держит его, а не откатывается к шаблону;
  центрированный герой запрещён как дефолт, кроме направлений, где он задуман. `landing.md`
  отдаёт форму героя, шкалу и контейнер направлению, требует факты из брифа (без выдуманных
  метрик), прайс — только когда бриф продаёт ценой. Жанровые гайды отсылают к паре
  направления. Восемь гайдов-направлений переписаны в рецепт: конкретная палитра oklch
  (`--color-*`), названная композиция `Hero:`, конкретная пара шрифтов, свой чек-лист;
  размеры ≤4 КБ, `When:` со словом направления.
- Согласованность: вступление списка (`runbooks.rs`) и описание `styleGuide`
  (`tools/guide.rs`) говорят об обязательности обоих гайдов и о своём направлении.
- Тесты: `every_direction_names_a_hero_a_concrete_palette_and_type` (герой, oklch палитра,
  пара шрифтов, уникальность акцента), `the_prototype_listing_asks_for_a_genre_and_a_direction`,
  `the_landing_guide_leaves_the_hero_and_proof_to_the_direction_and_brief`,
  `the_tool_asks_for_a_genre_and_a_direction`, правило в `the_prompt_carries_the_design_rules`.
- Мутации: 9 из 9 пойманы (необязательное направление в списке и в описании инструмента,
  общий акцент luxury/editorial, пропавший `Hero:` у playful, пропавшие чернила editorial,
  вернувшийся обязательный прайс-карточка, убранная свобода своего направления в промпте и
  в описании). Меню шрифтов в жанровых гайдах как «если направления нет» тестом не держится —
  только порядком слов. Живая проверка на модели не проводилась (нет ключа бенча).

Не покрыто тестом отдельно: `commands/chat/plain_chat.rs::chat_frame` — одна строка выбора
полки по роли через `shelf_for_role`; сама `shelf_for_role` и её применение в `turn_setup`
и `prompt` проверены (у прежней загрузки кубер-ранбуков в `chat_frame` своего теста
тоже не было). Живая проверка на модели — в PS-4.

## Вне плана

- Вкладка гайдов в настройках Prototype и чтение их из окна (решение 10).
- Свой гайд на чат/папку проекта (как нет проектных ранбуков у кубера).
- Гайды для роли Api, Assistant или для legacy HTML-страниц отдельно (промпт тот же,
  инструмент у роли тот же).
- Живой бенч прототипов с проверкой «выбрала ли модель жанр и направление» — нет
  такого бенча; ручная проверка в PS-4.
- Гайды для других библиотек (uPlot и пр.) — библиотека одна, Chart.js.

## Открытые вопросы

1. Список жанров на старте: `landing`, `dashboard`, `ecommerce`, `mobile-app`,
   `onboarding`, `pitch-deck`, `report-deck`. Нужен ли ещё `pricing` как отдельный
   жанр или хватит раздела в `landing`?
2. Направления — ровно восемь слов, которые уже называет `prompt.md`, или нужен
   девятый-десятый вид (например `organic`/`brutal-technical`)?
3. Нужно ли ограничивать гайды видом (`mobile-app` только для `mobile`)? Пока в
   `When:` строке слова «mobile», тест вид не проверяет — гайд для mobile на web-холсте
   просто не откроют.

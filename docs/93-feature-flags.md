# Флаги функций: слой поверх выбора пользователя — сейчас JSON в репозитории, потом API

План, предложен 2026-12-26. Функции Catalog включаются выбором пользователя и умолчанием
манифеста (`docs/33-features.md`), и то и другое лежит в коде: включить возможность всем или
экстренно выключить сломанную без пересборки манифеста нельзя. Фиче-флаги дают команде
рычаг поверх этого: раскатать возможность, погасить её, спрятать недоделанную — не трогая
выбор пользователя. Сейчас источник флагов — JSON-файл в репозитории, вшитый в сборку;
в будущем тот же формат отдаёт API, а ни домен, ни потребители не меняются.

Кода в документе нет — только решения.

## Что уже есть

- **Функции и фильтр** (`docs/33-features.md`, F-0…F-4):
  `src-tauri/src/domain/ui/features.rs` — `Feature` (12 вариантов), `Manifest` (`id`, `name`,
  `summary`, `description`, `enabled_by_default`, `tools`, `data`, `within`, `legacy_ids`),
  `Features::{from_settings, without_tools_of, all, is_on, offers}`, `Feature::owning`.
  Один вход для потребителей — `services/pages/features.rs::enabled()`:
  `Features::from_settings(&settings.features).without_tools_of(&settings.feature_tools)`.
- **Потребители** читают `Features`: `services/chat/turn_setup.rs` (снимок на ход;
  `ToolDeps.board/mongo/kafka/http/pull_requests` — `filter(|_| features.is_on(...))`),
  `commands/chat/plain_chat.rs`, `commands/agents/artifacts.rs`,
  `services/pages/web_search.rs`, `services/pages/provider_meter.rs`; в чате —
  `Turn.features`, `offer::offered_here`, `round.rs`; отказ вызова —
  `services/chat/llm_chat/calls.rs:337–342` (`ToolsKept`/`FeatureOff`), тексты —
  `domain/chat/tools/error.rs:261–269`.
- **Окно** знает функции по `FeatureView` (`services/pages/features.rs`): `id`, `name`,
  `description`, `summary`, `on`, `default_on`, `tools`, `tools_on`, `layout_switch_on`,
  `layout_switch_supported`, `places`, `data`, `has_data`, `within`. Канал —
  `features:changed` (`commands/window/features.rs`, `pub const FEATURES_EVENT`, тест
  `the_channel_name_is_pinned`), команды — `features_list`, `features_set`,
  `features_set_tools`, `features_set_layout_switch`, `features_delete_data`; при
  выключении `features_set` гасит клиентов MongoDB/Kafka и останавливает распознавание
  (`MeetingNotes`, `Dictation`).
- **Фронт**: `src/lib/pages/catalog/features.ts` (тип `FeatureView`, обёртки),
  `src/hooks/pages/catalog/useFeatures.ts` (`isOn`),
  `src/components/pages/catalog/CatalogPage.tsx` (`FeatureCard`, `FeatureDetails`,
  `Switch`), `src/components/pages.tsx` (`PAGES.feature`, `pagesShown`),
  `src/App.tsx` (`pagesShown(features.isOn)`, `isOn("pull-requests")`,
  `isOn("voice-input")`, `isOn("layout-correction")`, `featureOn` у `PlainChat`).
  `Switch` (`src/components/ui/Switch.tsx`) — `{ label, on, onChange }`, без `disabled`.
- **Встроенные файлы** — практика есть: `include_str!` в `domain/pages/runbooks.rs`,
  `domain/agents/prompt.rs`, `domain/chat/chat_role.rs`.
- **Внешние источники — образцы для будущего API**: обновления — `domain/ui/updates.rs`
  (`UpdateSource`, `CHECK_EVERY`), `services/pages/app_update.rs` (снимок состояния, тик,
  sink), `commands/window/updates.rs` (`UPDATE_EVENT`), `infra/updater.rs`; каталог —
  `infra/llm/catalog_http.rs`, `infra/stores/catalog_store.rs` (ETag и кэш последнего
  индекса). Политика — `docs/08-data-policy.md`, тест `src-tauri/src/data_policy.rs`
  (`NETWORK_ALLOWED`, `only_the_provider_opens_connections`).
- **Чего нет**: ни одного флага, `feature-flags.json`, `Features::with_flags`, поля `flag`
  у `FeatureView`, `disabled` у `Switch`.

## Решения

### 1. Флаг — состояние возможности: `on`, `off` или `hidden`

Формат файла (и будущего ответа API):

| Поле | Что это |
|---|---|
| `version` | Целое; сейчас `1`. Другая версия — флаги не применяются (как будто их нет): новый формат не толкуется по-старому |
| `flags` | Карта `id` возможности → `"on"` / `"off"` / `"hidden"` |

- `on` — возможность включена принудительно (раскатка, эксперимент): функция считается
  включённой, даже если пользователь выбрал `false`.
- `off` — выключена принудительно (экстренное отключение): функция выключена, даже если
  пользователь выбрал `true`.
- `hidden` — скрыта: функции нет ни в `FeatureView`, ни в Catalog, ни в боковой панели, ни
  у модели.
- Нет записи для id — флаг нейтрален: действует выбор пользователя, иначе
  `enabled_by_default`.
- id флага — id функции (`board`, `mongodb`, …). Флаги с id вне `Feature::ALL` допустимы:
  их хранит `Flags`, а спросить о них может код (`Flags::state(id)`); механизм функций
  такие id просто не видит — это задел под эксперименты без правок манифеста.
- Неизвестный id в файле не ошибка и не удаляется (как незнакомый id в `settings.features`).

Отвергнуто: булево значение — не выражает скрытие и третий режим; отдельный список
`hidden` — два словаря об одном; процент/таргетинг — сейчас нет ни API, ни идентификатора
установки (телеметрии нет, `docs/08-data-policy.md`), а файл в репозитории одинаков у всех.

### 2. Приоритет: флаг → выбор пользователя → умолчание; личный `featureTools` остаётся сильнее для инструментов

`Features::from_settings(chosen).with_flags(&flags)` — один шаг в домене: `Off` и `Hidden`
убирают функцию из `on`, `On` добавляет, `Hidden` помечается. Все потребители (`is_on`,
`offers`, `Turn.features`, `ToolDeps.*`, preflight) получают результат без правок — три
рубежа уже сходятся в `Features`.

`On` включает функцию, но не отменяет `without_tools_of` (личную настройку «не давать
инструменты модели»): флаг говорит о доступности возможности, а этот переключатель — о том,
что видит модель, и решение пользователя о приватности и расходе флаг раскатки ломать не
должен. `Off` и `Hidden` инструменты убирают всегда. *(См. открытый вопрос 1: если
пользователь может выключить и `On`, правило меняется в `with_flags`.)*

Отвергнуто: применять флаги в каждом потребителе отдельно — три рубежа уже фильтруются
через `Features`, дублировать фильтр негде.

### 3. Сейчас — JSON в репозитории, вшитый в сборку; потребители читают один снимок

Файл `src-tauri/feature-flags.json` (рядом с `tauri.conf.json`) с `{"version": 1,
"flags": {}}`, встраивается через `include_str!` в `infra/features_flags.rs`. Изменение
флага — коммит и релиз: API сейчас нет, а так флаг проходит ревью и приезжает вместе с
кодом, который он переключает.

`services/pages/flags.rs::current()` — единственное место, откуда флаги берут
`features::enabled()` и `features::views()`; сейчас это разобранный встроенный файл
(снимок процесса), потом — тот же вход, отдающий снимок, который обновляет HTTP-источник.
Кэш, опрос и `features:changed` — «Вне плана».

Ошибка разбора или неизвестная версия — как отсутствие флагов (fail-open: приложение
работает как сегодня); встроенный файл держится тестом — опечатка в JSON или неизвестный
id валит `cargo test`, а не тихо игнорируется.

Отвергнуто: `~/.kibo/feature-flags.json` — пользователь может его сломать, и это уже не
«внутри проекта»; сразу HTTP — идти некуда, API нет; читать файл при каждом обращении —
встроенный всё равно неизменен до перезапуска.

### 4. Под `off` функция остаётся карточкой с заблокированным переключателем, под `hidden` — её нет

`FeatureView` получает `flag: "on" | "off" | null` (итог — и в `on`); `views()` не включает
`Hidden`. `on`/`off` в Catalog рисуются неактивным `Switch` (добавить необязательный
`disabled` в `src/components/ui/Switch.tsx`) и подписью из каталога текстов: «On by a
feature flag in this build» / «Off by a feature flag in this build». Вкладка Tools остаётся
читаемой; «Tools for the model» при `on` работает, при `off`/`hidden` не активен.

Почему `off` показывать: пропавшая без объяснения функция читается как поломка, а kill
switch должен говорить, что это решение сборки, а не пользователя. `hidden` — для того,
чего пользователь ещё не должен видеть.

Скрытые отсутствуют и в списке функций, и в боковой панели (`pagesShown`), и в ролях
PlainChat (`featureOn`), и в композере (`voice-input`, `layout-correction`), и в Overview
(`pull-requests`) — всё это уже идёт через `isOn`. *(См. открытый вопрос 2: показывать ли
карточку под `off` вовсе.)*

### 5. Под флагом команды не меняют выбор пользователя

- `features_set` / `features_set_tools` для функции с флагом `on`/`off` — отказ
  `FeatureError::Flagged` (выбор в `settings.json` не трогается: снимут флаг — вернётся
  прежнее); для `hidden` — `FeatureError::Unknown(id)`, как для незнакомой.
- `features_delete_data`: `off` — можно (функция выключена); `on` — отказ как сегодня
  («turn … off before deleting its data»); `hidden` — `Unknown`.
- Отвергнуто: принимать выбор, который не действует, — пользователь нажал бы переключатель
  и увидел прежнее состояние.

### 6. Отказ инструмента различает флаг и выбор пользователя

Новый вариант `ToolError::FeatureFlagged { tool, feature }`
(`domain/chat/tools/error.rs`): «…turned off in this build by a feature flag — it cannot be
turned on from the Catalog». `calls.rs` (preflight) выбирает его, когда функция не `is_on`
под `off`/`hidden`, и оставляет `FeatureOff` для пользовательского выключения. `ToolsKept` —
когда функция `on`, а инструменты убраны пользователем.

Текст `FeatureOff` при флаге врал бы (карточки может не быть, переключатель заблокирован),
а модель зовёт такой инструмент по памяти прошлого хода; отказ должен сказать ей правду.

### 7. Окно и канал: новых нет; API-обновление потом идёт через `features:changed`

Сейчас флаги не меняются в рантайме: окно узнаёт их из `features_list` (`FeatureView.flag`),
новых команд и событий нет. Когда появится API, смена снимка будет применяться как
`features_set`: эмит `features:changed` (окно перечитывает `features_list`) и те же побочные
действия — забыть клиентов MongoDB/Kafka, остановить их чтения и распознавание; нового канала
не нужно (правило «Reuse a signal before adding one»). Ходы берут `features::enabled()` раз
за ход — смена флага подействует со следующего, как и переключатель.

### 8. Общий словарь в домене, но окну сейчас отдаются только флаги функций

`Flags` хранит произвольные id; `Feature` — первый и пока единственный потребитель. Флаг вне
`Feature::ALL` доступен коду через `flags::current().state(id)`, но команды/хука для окна
нет — нет и потребителя. Появится эксперимент в окне — добавим поле или команду, когда он
появится.

## Слои

- `src-tauri/src/domain/ui/flags.rs` — `FlagState` (`on`/`off`/`hidden`), `Flags` (карта,
  `state`, `parse` с `version`), `FlagError` (`thiserror`); без I/O.
- `src-tauri/src/domain/ui/features.rs` — `with_flags`, `is_hidden`, `flag_of`,
  `FeatureError::Flagged`; приоритеты — здесь.
- `src-tauri/src/domain/chat/tools/error.rs` — `ToolError::FeatureFlagged`.
- `src-tauri/src/infra/features_flags.rs` — `bundled()`: `include_str!("../../feature-flags.json")`
  → `Flags`.
- `src-tauri/src/services/pages/flags.rs` — `current()`: снимок процесса (сейчас — разобранный
  встроенный файл).
- `src-tauri/src/services/pages/features.rs` — `enabled()`/`views()` подмешивают флаги;
  `FeatureView.flag`; отказы `set`/`set_tools`/`delete_data`.
- `src-tauri/src/services/chat/llm_chat/calls.rs` — preflight выбирает
  `FeatureFlagged`/`FeatureOff`.
- Фронт: `src/lib/pages/catalog/features.ts` (тип `flag`),
  `src/components/ui/Switch.tsx` (`disabled`),
  `src/components/pages/catalog/CatalogPage.tsx` (подпись и неактивный переключатель),
  `src/locales/{en,ru}.json`.
- Документы: `docs/33-features.md` (раздел «Флаги»), `docs/README.md`.

## Нарезка

Каждый этап — отдельный коммит с тестами и мутационной проверкой
([11-mutation-testing.md](11-mutation-testing.md)).

**FL-1. Домен флагов и встроенный файл.** `domain/ui/flags.rs` (`FlagState`, `Flags`,
`FlagError`, разбор `version`/`flags`), `src-tauri/feature-flags.json` с пустым `flags`,
`infra/features_flags.rs` с `include_str!`; `Features::with_flags`/`is_hidden`/`flag_of` и
`FeatureError::Flagged`. Тесты: разбор (валидный, пустой, неизвестная версия, мусор, значение
не из трёх), приоритет (`off` против выбора `true` и умолчания `true`; `on` против выбора
`false` и умолчания `false`; нет флага — как сегодня), `hidden` — `is_on` false и `is_hidden`
true, неизвестный id не ломает и виден в `state`, `offers` не отдаёт инструменты
выключенной/скрытой, `On` не возвращает инструменты, убранные через `without_tools_of`;
встроенный файл разбирается, версия `1`, все id — из `Feature::ALL` (опечатка валит тест).

**FL-2. Сервис, бэкенд окна и отказы.** `services/pages/flags.rs::current()`;
`services/pages/features.rs` — `enabled()` и `views()` с флагами, `FeatureView.flag`,
`set`/`set_tools`/`delete_data` (`Flagged`/`Unknown`); `ToolError::FeatureFlagged` и
`calls.rs` preflight. Тесты: `views` — скрытой нет, `off` в списке с `on=false, flag=off`,
`on` — `on=true, flag=on`, без флага — `flag=null`; `enabled()` применяет флаги (через
флаг-набор в тесте, а не встроенный файл); `set`/`set_tools` под флагом — отказ и выбор в
`settings.json` не изменён; `delete_data` под `off` можно, под `on` — нельзя, под `hidden` —
`Unknown`; preflight: флаг даёт `FeatureFlagged`, пользовательское выключение — по-прежнему
`FeatureOff`, `ToolsKept` — когда `on` и инструменты убраны; при `off` инструменты функции
не предлагаются (`offers`).

**FL-3. Окно: неактивный переключатель и подпись.** `Switch` — необязательный `disabled`
(не кликается и `aria-disabled`); `features.ts` — `flag`; `CatalogPage.tsx` — подпись и
неактивный переключатель функции и её вложенной настройки; ключи `ui.feature.flag.on`,
`ui.feature.flag.off` в обоих каталогах. Тесты `features.test.tsx`: при `flag: "off"`
переключатель неактивен, подпись про флаг, клик ничего не шлёт; при `flag: "on"` — включён,
неактивен; без флага — прежнее поведение. `i18n.test.tsx` — ключи есть в обоих языках.

**FL-4. Документы.** Раздел «Флаги поверх функций» в `docs/33-features.md` (приоритет, три
состояния, файл в репозитории, ссылка на план), строка в `docs/README.md`. `CHANGELOG.md` —
без строки: пользователь не видит изменений, пока в файле нет ни одного флага (правило
AGENTS.md про невидимые изменения).

## Вне плана

- **HTTP-источник (API).** Когда появится адрес: `infra/feature_flags_http.rs` (только
  `https`, таймаут, лимит размера, ETag/`If-None-Match`), кэш последнего удачного ответа на
  диске, опрос сервисом по образцу `AppUpdate` (`CHECK_EVERY`), смена снимка →
  `features:changed` + гашение клиентов и распознавания, как в `features_set`, строка в
  `docs/08-data-policy.md` и `data_policy::NETWORK_ALLOWED`. Формат — тот же
  `version`/`flags`, что уже читает `Flags::parse`; точка замены —
  `services/pages/flags.rs::current()`.
- **Таргетинг** (процент, сегменты, конкретный пользователь): для него нужен стабильный
  анонимный идентификатор установки, которого сейчас нет (телеметрии нет); это отдельное
  решение и строка в политике данных. JSON в репозитории одинаков у всех.
- **Флаги в окне вне функций** (эксперименты интерфейса): домен их хранит, но команды/хука
  для окна нет, пока нет потребителя.
- **Правка флагов без релиза** (файл в `~/.kibo` поверх встроенного) — см. открытый вопрос 3.

## Открытые вопросы

1. Флаг `on` перекрывает выбор пользователя (переключатель в Catalog заблокирован, выключить
   нельзя) — или только включает возможность по умолчанию, а пользователь может её выключить?
   От ответа зависит решение 2 и блокировка переключателя в FL-3. Предлагается: перекрывает
   в обе стороны — так флаг и читается как рычаг команды; режим «включить по умолчанию, но
   пусть пользователь выключит» уже есть у `enabled_by_default` в манифесте.
2. При `off`-флаге показывать карточку функции в Catalog с заблокированным переключателем и
   подписью (предлагается) — или убирать её из списка целиком, как `hidden`? От ответа
   зависит решение 4 и FL-3.
3. JSON — `src-tauri/feature-flags.json` в репозитории, вшитый в сборку (предлагается:
   «внутри проекта», проходит ревью, изменение = релиз) — или файл в `~/.kibo`, который
   можно править без пересборки? От ответа зависит решение 3 и FL-1.

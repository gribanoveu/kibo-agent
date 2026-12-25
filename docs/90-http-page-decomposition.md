# HttpPage: страница API из одного файла в десять частей

Сделано HP-1…HP-10 (2026-12-25, одним проходом по решению пользователя; без ручной проверки в запущенном приложении). Рефакторинг `src/components/pages/http/HttpPage.tsx` (3457 строк —
самый большой файл фронтенда): модульные компоненты страницы переезжают в соседние файлы
`pages/http/`, поведение сохраняется дословно. Пользовательского изменения нет; работа
заканчивается тем, что в `HttpPage.tsx` остаются только композиция и состояние верхнего
уровня (~600 строк), а каждая часть страницы читается отдельно. Строится на раскладке
фича-папок из PR #192 — этапы делаются после его мержа, ветка от свежего main.

Кода в документе нет — только решения.

## Что уже есть

- `src/components/pages/http/HttpPage.tsx` — 3457 строк, из них сам `HttpPage` — 134–575
  (~440): состояние страницы (шит, раскладка, раскрытие дерева, renaming/deleting/moving,
  reveal пути, `sendNow`, клавиша отправки) и JSX-композиция. Остальное — ~50 компонент и
  помощников **уровня модуля**, не замыканий: данные они получают пропсами. Экспортируется
  только `HttpPage`. Группы по строкам (на момент плана):
  дерево 579–746 (`Naming`, `MethodBadge`, типы узла, `ScriptsMark`, `DraftMark`,
  `draftsUnder`, `scriptMarks`, `TreeRow`, `CollectionNode`, `Items`);
  куки и наборы 749–1009 (`Opening`, `pairs`, `statusOf`, `CookieList`, `SetSheet`, `SetBlock`);
  история 1011–1094 (`HistoryList`, `HistoryRow`, `ago`, `Exchange`);
  раскладка и перенос 1096–1178 (`Tab`, `Layout`, `isLayout`, `isIds`, `isSize`, `MovePicker`);
  ввод переменных 1181–1513 (`variableTitle`, `pathTitle`, `variableMarks`,
  `variableCompletion`, `completionList`, `scriptCompletion`, `VarInput`);
  вкладки 1516–1632 (`TabFace`, `TabsRow`);
  запрос 1634–2305 (`RequestView`, `DescriptionView`, `PreviewView`, `PairsTable`,
  `authLine`, `AuthEditor`, `OAuth2Editor`, `Field`, `BodyEditor`);
  скрипты 2310–2652 (`kindOf`, `scriptLabel`, `ScriptsView`, `drafted`, `DraftBlock`,
  `draftWarnings`, `DraftWarnings`, `DraftRun`);
  ответ 2654–2893 (`ResTab`, `receivedAt`, `ScriptResults`, `testState`, `ResponseTabs`,
  `readAnswer`, `Answer`, `ResponseHead`, `ResponseBody`, `ResponseView`);
  сертификаты 2896–3226 (`Row`, `Draft`, `toSave`, `opened`, `rebased`, `Certificates`,
  `hostOfAddress`, `TakeCertificate`, `AddCertificate`);
  окружение 3228–3457 (`EnvironmentForm`).
- Общие между группами части (проверено поиском использований): `MethodBadge` — дерево,
  история, запрос и шапка страницы; `VarInput` — адрес запроса, `PairsTable`, `Field`;
  `TabsRow` — `RequestView` и `ResponseTabs`; `ScriptResults` — `DraftRun` и `ResponseBody`;
  `scriptMarks`/`Naming` — страница и дерево; `Layout`/`isLayout`/`isIds`/`isSize` — страница
  и вкладки; `Certificates` зовётся из `EnvironmentForm`. `Field`, `PairsTable`, `Exchange`,
  `ago`, `pairs`, `statusOf` — внутри своих групп.
- Состояние уже в хуках: `useHttpClient`, `useHttpCookies`, `useHttpCerts`, `useHttpSet`
  (`src/hooks/pages/http/`); правила и типы — `src/lib/pages/http/httpClient.ts`,
  `httpCommands.ts`, `pmCompletions.ts`, `tabFit.ts`, `formatText.ts`. Выделять новые хуки
  не нужно: страница уже следует правилу «состояние в хуках».
- `src/__tests__/httpPage.test.tsx` (1953 строки) рендерит `HttpPage` целиком с моками
  `@tauri-apps` (core, dialog, event) — сквозная страховка всего переноса; внутренних частей
  ни один тест не импортирует, поэтому перенос для тестов невидим.
- `HttpPage.css` (1661 строка) — классы общие для частей страницы; CSS бандлится глобально.
- Сканеры `interfaceLanguage.test.ts` и `i18n.test.tsx` рекурсивные (PR #192) — новые файлы
  под `components/` попадают под проверки сами; тексты переезжают дословно, каталог не трогается.
- Образец тона и нарезки — `docs/58-app-decomposition.md` (декомпозиция App без Context).

## Решения

### 1. Перенос файлов, не перекройка состояния

Части уже компоненты уровня модуля с пропсами — перенос в соседний файл с `export` и
импортом из `HttpPage.tsx` меняет только место объявления. Состояние, зависимости эффектов,
порядок хуков и JSX не трогаются. Отвергнуто: выносить состояние частей в новые хуки —
состояние уже в четырёх хуках страницы, новое дробление добавило бы поток данных ради
строок; и Context — запрещён правилами проекта.

### 2. Часть живёт в файле своей группы; общая — экспортируется оттуда

Файл на связную группу (`CollectionTree`, `VarInput`, `RequestView`, `ScriptsView`,
`ResponseView`, `TabsRow`, шиты, `Certificates`, `EnvironmentForm`), общие части
(`MethodBadge`, `VarInput`, `TabsRow`, `ScriptResults`, `scriptMarks`, типы раскладки)
экспортируются из файла-владельца. Отвергнуто: общий `parts.ts` для всего мелкого —
складывает несвязное в одну кучу и прячет владельца; и файл на каждый компонент (~50
файлов по 20–80 строк) — дробит связное (тип узла + строка + метки читаются вместе).

### 3. HttpPage.css остаётся одним файлом

Части приватны странице и делят классы; правило AGENTS.md «свой CSS у компонента из
нескольких мест» про компоненты, используемые извне страницы, — здесь не про них.
Отвергнуто: резать CSS по частям — классы пересекаются (`.http-mono`, `.http-quiet`,
таблицы пар), перенос правил добавил бы риск визуальных регрессий при нулевой пользе
для чтения. Вернуться, если часть станет использоваться вне страницы.

### 4. Страховка — существующий сквозной тест, мутации не нужны

Каждый этап проверяется `bun run tsc --noEmit && bun test` (весь `httpPage.test.tsx`
рендерит страницу целиком) и `bun run build` на последнем этапе. Новых правил нет —
мутационная проверка по skill'у нужна только при нетривиальной логике; чистый перенос
её не получает. Если этап окажется не чистым переносом (придётся менять пропсы или
логику) — сначала правится план, потом код, и этап получает мутации по общему правилу.
Отвергнуто: новые per-part тесты ради переноса — тестируют то же поведение, что сквозной
тест, но с моками пропсов вместо реальных.

### 5. Порядок этапов: от листьев к составным

Сначала дерево и ввод переменных (их зовут многие), затем запрос (самая большая группа,
зовёт `VarInput`/`TabsRow`), скрипты, ответ, вкладки, шиты, сертификаты, окружение.
Каждый этап самостоятелен и коммитится: страница после любого из них собирается и
проходит тесты. Отвергнуто: один коммит на всё — ревью такого диффа не читается.

## Слои

Только фронтенд, только `src/components/pages/http/`; бэкенд, команды, события, хуки и
lib не тронуты. Новые файлы: `CollectionTree.tsx`, `VarInput.tsx`, `RequestView.tsx`,
`ScriptsView.tsx`, `ResponseView.tsx`, `TabsRow.tsx`, `HistorySheet.tsx`, `CookiesSheet.tsx`,
`SetSheet.tsx`, `Certificates.tsx`, `EnvironmentForm.tsx` — render-only, как и были.

## Нарезка

По решению пользователя (2026-12-25) все части переносятся за один проход и одним
коммитом; список ниже — порядок переноса и что проверяется. Проверки: `bun run tsc
--noEmit && bun test` и `bun run build` в конце (бэкенд не тронут — `cargo` не нужен).
Ревью сабагентом с чистым контекстом — по всему диффу, как в skill'е.

**Все части перенесены за один проход — сделано.** `HttpPage.tsx` 3457 → 498 строк; 11
файлов частей (52–737 строк). Тела всех частей и самой страницы сверены с оригиналом
дословно (нормализованы только пустые строки и префикс `export`). Проверки: `bun run tsc
--noEmit` чистый; `bun test` 2568 pass / 0 fail; `bun run build` собирается. Ревью
сабагентом: 1 low — комментарий про `FetchedCert`, скопированный заголовком в файлы без
этого импорта, — убран везде, кроме `Certificates.tsx`, где он стоит над своим импортом.
Мутационная проверка не проводилась: чистый перенос, новых правил нет (решение 4).

**HP-1. Дерево коллекций.** `CollectionTree.tsx`: `Naming`, `MethodBadge`, типы узла
(`TreeNode`, `Action`, `TreeProps`, `Mark`), `ScriptsMark`, `DraftMark`, `draftsUnder`,
`scriptMarks`, `TreeRow`, `CollectionNode`, `Items`. `MethodBadge`, `Naming`, `scriptMarks`
экспортируются (зовут страница, история, запрос). Тесты: существующие сценарии дерева в
`httpPage.test.tsx` (раскрытие, переименование, метки скриптов/черновиков).

**HP-2. Ввод переменных.** `VarInput.tsx`: `VarInput`, `variableTitle`, `pathTitle`,
`variableMarks`, `variableCompletion`, `completionList`, `scriptCompletion`.
Экспортируется `VarInput` (зовут запрос, таблицы пар, окружение). Тесты: существующие
сценарии подсказок и плашек переменных, reveal пути при пустом `:id`.

**HP-3. Редактор запроса.** `RequestView.tsx`: `RequestView`, `DescriptionView`,
`PreviewView`, `PairsTable`, `authLine`, `AuthEditor`, `OAuth2Editor`, `Field`, `BodyEditor`,
`kindOf`. Самая большая группа (~670 строк); `Field`/`PairsTable` остаются приватными
файла. Тесты: существующие сценарии вкладок запроса, auth, тела, пар.

**HP-4. Скрипты и черновики.** `ScriptsView.tsx`: `scriptLabel`, `ScriptsView`, `drafted`,
`DraftBlock`, `draftWarnings`, `DraftWarnings`, `DraftRun`. Тесты: существующие сценарии
включения скриптов, черновика (перенос с разницей, отказ), прогона черновика.

**HP-5. Ответ.** `ResponseView.tsx`: `ResTab`, `receivedAt`, `ScriptResults`, `testState`,
`ResponseTabs`, `readAnswer`, `Answer`, `ResponseHead`, `ResponseBody`, `ResponseView`.
`ScriptResults` экспортируется (зовёт `DraftRun`). Тесты: существующие сценарии ответа,
вкладок, тестов скриптов.

**HP-6. Вкладки и раскладка.** `TabsRow.tsx`: `TabFace`, `TabsRow`, `Tab`, `Layout`,
`isLayout`, `isIds`, `isSize`, `MovePicker`. Типы раскладки экспортируются (зовёт страница).
Тесты: существующие сценарии вкладок и переноса запроса.

**HP-7. Шиты истории, куки и наборов.** `HistorySheet.tsx` (`HistoryList`, `HistoryRow`,
`ago`, `Exchange`, `pairs`), `CookiesSheet.tsx` (`CookieList`, `Opening`), `SetSheet.tsx`
(`SetSheet`, `SetBlock`, `statusOf` — если он общий с историей, остаётся у истории и
экспортируется). Тесты: существующие сценарии истории, куки, наборов заголовков.

**HP-8. Сертификаты.** `Certificates.tsx`: `Row`, `Draft`, `toSave`, `opened`, `rebased`,
`Certificates`, `hostOfAddress`, `TakeCertificate`, `AddCertificate`. Экспортируется
`Certificates` (зовёт окружение). Тесты: существующие сценарии сертификатов.

**HP-9. Окружение.** `EnvironmentForm.tsx`: `EnvironmentForm`. Тесты: существующие сценарии
формы окружения. Контроль: `bun run build` (весь граф), подсчёт строк — `HttpPage.tsx`
ожидается ~600.

**HP-10. Документы.** Итоговый статус плана и `docs/README.md`. Строки в CHANGELOG нет:
рефакторинг невидим пользователю.

## Вне плана

- `ChatPanel.tsx` (1798), `MongoPage.tsx` (1524), `MeetingsPage.tsx` (1182) — следующие
  кандидаты, отдельные задачи по этому же образцу.
- Разрез `HttpPage.css` — см. решение 3.
- Новые хуки состояния и per-part тесты — см. решения 1 и 4.

## Открытые вопросы

1. ~~Делать ли все этапы одним PR после мержа #192, или остановиться после HP-3?~~ —
   **решено 2026-12-25**: одним проходом и одним коммитом; #192 вмержен в main (`5dfaa477`).

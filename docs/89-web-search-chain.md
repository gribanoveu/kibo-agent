# Веб-поиск цепочкой: провайдер хода → другой провайдер → настройки

План, предложен 2026-12-24. Модель видит один поиск (`webSearch`) и одно чтение страницы
(`webFetch`), а за ними — цепочка сервисов, которую приложение пробует по очереди, пока
кто-нибудь не ответит: собственный поиск провайдера, на котором идёт чат (OpenCode Go или
DeepSeek), затем собственный поиск второго из них, затем поиск, выбранный в
Settings → Web search (Tavily или SearXNG). Строится на `docs/24-web-search.md` (W-1…W-8),
`docs/88-go-allowance.md` (фича `opencode-go` — её счётчик уже читает ключ Go) и на
OpenCode Console Web Search.

Кода в документе нет — только решения.

## Что уже есть

- `domain/web_search.rs` — `Web { search: WebSearchFn, fetch: WebFetchFn }`, `WebQuery
  { query, max_results, time_range }`, `WebHit { title, url, content }`, `PageQuery`,
  `WebPage`, `WebSearchError` (thiserror + `UiText`), `was_given` (адрес страницы должен
  быть уже в разговоре), `passages` (абзацы под запрос моделью эмбеддингов).
- Три готовых звена, каждое собирается в `Web`:
  - настройки — `services/web_search.rs::web_for(place, embeddings)`: Off → `None`,
    SearXNG — `infra/open_web.rs::searxng(base, model)` + читалка `open_web`, Tavily —
    `infra/tavily.rs::saved()` + та же читалка; `web_for` возвращает `Web` с поиском и
    читалкой сразу;
  - DeepSeek — `services/web_search.rs::deepseek_for(features, embeddings)`: по фиче
    `deepseek-api` находит провайдера с DeepSeek-хостом (`provider_balance::is_deepseek`),
    берёт его ключ и зовёт `infra/deepseek_web.rs::web(key, cert, model)` — поиск
    `POST /v1/tools/search` и чтение `POST /v1/tools/fetch` на `api.deepseek.com`;
  - OpenCode — её нет: `infra/opencode_web.rs` предстоит написать.
- `services/turn_setup.rs` собирает `web_for` и `deepseek_for` в каждом ходе — папка
  (`:210`, `:221`, `Place::Folder { web }`) и чат (`:422`, `:429`, `plain_chat::ChatTurn { web,
  deepseek }`); `Turn.deepseek: Option<Web>` (`llm_chat/mod.rs:195`), `ToolDeps.deepseek`
  и `deps` в `llm_chat/calls.rs:311`, `helpers.rs:297`.
- Инструменты: `webSearch`/`webFetch` (`services/ai_tools/tools/web_search.rs`,
  `web_fetch.rs`) читают `ToolDeps.web`; `deepseekSearch`/`deepseekFetch`
  (`tools/deepseek.rs`) — `ToolDeps.deepseek`; `is_web()` — только у `WebSearch`/`WebFetch`.
- Предложение инструментов: `services/llm_chat/offer.rs::offered_here(mode, web, features,
  tool)` = `conversation_mode::offers && (web || !tool.is_web()) && features.offers(tool)`;
  `web` — «у места есть `Web`». `deepseekSearch`/`deepseekFetch` стоят в списках Agent
  (`conversation_mode.rs:107-108`), ролей Assistant и Kubernetes (`chat_role.rs:131-132`,
  `:354-355`), в `waits()` (`offer.rs:210`), в манифесте `Feature::DeepseekApi.tools`
  (`features.rs:81-93`); `Feature::owning(tool)` + `Features::offers(tool)` = «фича
  включена и её инструменты не упрятаны» (`tools_off`). У `Feature::OpencodeGo` список
  инструментов пуст.
- Промпт: `prompt::NO_WEB_SEARCH` (без имени инструмента) и правило в
  `chat_system_messages` (`prompt.rs:496-503`): заметка ставится, если у места нет `web`
  и роли не предложен `deepseekSearch`; тесты `:1115-1143`.
- Ошибки: `ToolError::NoWebSearch`, `ToolError::NoDeepseek` (`domain/tools/error.rs:236,
  240`), `WebSearchError` + коды `web_search.*` в двух каталогах.
- Данные наружу: строки «Tavily», «SearXNG пользователя и страницы из выдачи», «DeepSeek
  Search и Fetch» в `docs/08-data-policy.md`; `data_policy::NETWORK_ALLOWED` называет
  `src/infra/tavily.rs`, `open_web.rs`, `deepseek_web.rs`; тест
  `only_the_provider_opens_connections`.
- Провайдер хода: `LlmSession.provider_id` (`services/llm_session.rs:22`) → настройки →
  `base_url`; хост узнаётся `domain::provider_meter::is_opencode_go(base_url)` и
  `domain::provider_balance::is_deepseek(base_url)`; ключ —
  `llm_credentials_store::get_api_key(provider.id)`.
- Фронт: `describeTool.ts` (метки и вид `webSearch`/`deepseekSearch`), `rewind.ts`
  (`ACCOUNTED` содержит старые имена), иконки в `ChatPanel.tsx` — для старых имён остаются;
  `ui.feature.deepseek-api.*` и `ui.feature.opencode-go.*` в `src/locales/{en,ru}.json`
  должны совпадать с манифестом в `features.rs`.
- OpenCode Web Search — проверено 2026-12-24 по странице `opencode.ai/docs/console/websearch`
  (и её исходнику `services/site/src/docs/content/console/websearch.mdx` в репозитории
  opencode), проба без ключа: `POST https://opencode.ai/console/api/websearch` без
  `Authorization` и с мусорным ключом — `401` и тело `{"_tag":"Unauthorized"}`.

  | Что | Значение |
  |---|---|
  | Запрос | `POST https://opencode.ai/console/api/websearch`, `Authorization: Bearer oc_sk_…`, `Content-Type: application/json` |
  | Тело | `{"query": "…"}` — 1…500 символов без пробелов по краям; `providerID` необязателен («opencode» — единственное значение); лишние поля, тело > 4 КБ или плохой `query` → 400 |
  | Числа результатов | в запросе нет — сервис отдаёт не больше 8; фильтра по дате (`timeRange`) нет, лишнее поле → 400 |
  | Ответ 200 | `{"providerID":"opencode","results":[{"url","title"?,"content"?,"time"?:{"published": мс}}]}`; список может быть пуст |
  | Коды | 401 — ключ не принят; 403 — ключу не хватает «Models › Request» («Models only» и «Full access» её имеют, «Read only» — нет); 404 — веб-поиск выключен в воркспейсе; 429 — 5 поисков/с на воркспейс, `Retry-After` в секундах; 400 — плохой запрос |
  | Ключ и счёт | личный ключ или ключ сервис-аккаунта (тот же, что у провайдера OpenCode в Settings → Models); поиск платный, считается в бюджет воркспейса |

## Решения

### 1. Модель видит один поиск и одно чтение; провайдерские поиски — звенья цепочки, а не тулы

`webSearch` и `webFetch` остаются единственными инструментами выхода в веб. `deepseekSearch`
и `deepseekFetch` больше **не предлагаются**: их имена остаются известными (варианты
`ToolName`, метки и иконки, `rewind.ts`, редакция в логе вызовов) — старые чаты с ними в
истории должны открываться и считаться как раньше, — но `conversation_mode::offers` и роль
их не перечисляют, и модель их в запросе не получает. Вызов по памяти из длинного старого
чата уходит в ту же цепочку, что `webSearch`/`webFetch`: `deepseekSearch` → `web_search` по
`deps.web`, `deepseekFetch` → `web_fetch` по `deps.web`.

Почему не разводить по хосту провайдера (как обсуждалось до этого): модель всё равно
остаётся свободна позвать чужой тул из тех, что есть в запросе; два схожих поиска в схеме
стоят токенов каждый запрос; и «какой сервис платит» — это свойство счёта пользователя, а
не выбор модели. Цепочка делает выбор за неё и детерминированно.

### 2. Порядок звеньев: свой провайдер хода → другой провайдер → Settings → Web search

- **первым** — собственный поиск провайдера, на котором идёт этот ход: хост OpenCode Go
  (`is_opencode_go`) даёт звено `opencode_web`, хост DeepSeek (`is_deepseek`) — звено
  DeepSeek; включается только при включённой фиче и ключе на этом хосте;
- **вторым** — собственный поиск второго из этих двух провайдеров, если его фича
  включена и ключ есть;
- **последним** — то, что выбрано в Settings → Web search для этого места (`web_for`),
  как раньше: Tavily или SearXNG.

Почему подписки раньше настроек: OpenCode Go и DeepSeek — уже оплаченные подписка/баланс
пользователя, а Tavily и SearXNG считают кредиты за каждый запрос. Почему на третьем
провайдере (OpenAI, Anthropic, локальная модель) порядок провайдеров всё равно нужен —
вопрос 1.

Гейтинг звеньев: DeepSeek — по `features.offers(ToolName::DeepseekSearch)` (та же фича
`deepseek-api`, что и раньше, и тот же тумблер «держать инструменты фичи от модели»);
OpenCode — по `features.is_on(Feature::OpencodeGo)` (у её манифеста список инструментов
остаётся пустым, отдельного тумблера нет — фича включена по умолчанию, это осознанно).

### 3. Фолбэк только на отказ сервиса; пустая выдача и запрещённый адрес — окончательные

Следующее звено пробуется, когда сервис **не ответил**: ключ отклонён (`KeyRefused`),
лимит исчерпан (`LimitReached`), ограничение частоты (`RateLimited`), отказ в запросе
(`Refused`), сервис не отвечает (`Unavailable`), нечитаемый ответ (`BadAnswer`), а для
чтения — страница не открылась или не читается (`PageUnavailable`, `NotReadable`).

Не пробуется:

- **пустая выдача** — поиск ответил, страниц нет; это валидный ответ, пусть модель
  переформулирует запрос (иначе один пустой запрос мог бы потратить три чужих);
- **`NotAllowed`** — адрес из закрытой сети или не-http(s): нельзя пересылать его
  следующему сервису, проверка безопасности должна остаться окончательной;
- **`PageStatus`** — страница ответила кодом (404 и т. п.): это свойство страницы, а не
  читалки, другая читалка увидит то же.

### 4. `Web.fetch` становится необязательным: у OpenCode нет читалки страниц

У OpenCode Web Search есть только поиск (это сказано в документации: эндпоинта чтения
страницы нет). Поэтому `Web.fetch` — `Option<WebFetchFn>`: `webSearch` предлагается, когда
`Web` есть (у него всегда есть поиск), `webFetch` — только когда у цепочки есть хотя бы одна
читалка. У чата на Go без настроек и без DeepSeek будет `webSearch` без `webFetch`;
`webFetch` по памяти отвечает новой ошибкой `ToolError::NoWebPageReader` («читалки нет —
настройте…»), без поиска по чужим сервисам.

Альтернатива — выдумать OpenCode-читалку через `open_web` (скачивать найденные адреса
самим) — отвергнута: это уже есть как читалка `open_web` в настройках и как читалка
DeepSeek; третья не нужна.

### 5. Все отказали — одна ошибка со списком причин

Если в цепочке был один сервис, модель получает его ошибку как есть (как сейчас). Если
звеньев было два и больше и все отказали — `WebSearchError::AllFailed`, в тексте список
`<звено>: <причина>` по порядку попыток (`OpenCode: …; DeepSeek: …; Settings: …`), чтобы и
модель, и пользователь увидели все причины, а не только первую. Код `UiText` —
`web_search.all_failed`, параметр `reason`, переводы в двух каталогах. Имена звеньев —
`&'static str` в domain (`WebStep`), в лог вызовов они не пишутся.

### 6. Порядок считает `turn_setup`, а не инструмент

Где место и провайдер хода известны, там и собирается цепочка:
`services::web_search::steps_for(place, provider_base_url, features, embeddings) ->
Result<Vec<(WebStep, Web)>, WebSetupError>`, а `chain_for` = `chain(steps_for(...))` из
`domain::web_search::chain`. `Turn.deepseek` и `ToolDeps.deepseek` уходят: `Place::web` и
`ToolDeps.web` теперь и есть цепочка (или `None`, когда ни одно звено не собралось).
`deepseek_for` заменяется сборкой звена в `steps_for`, `web_for` переиспользуется как
звено настроек.

`offered_here` получает `web: Option<&Web>` вместо `bool`: `webSearch` — когда `web` есть,
`webFetch` — когда у него есть `fetch`; правило `web || !tool.is_web()` заменяется на это.
Заметка `NO_WEB_SEARCH` в промпте чата ставится тогда, когда цепочка пуста: исключение
про `deepseekSearch` снимается вместе с ним.

### 7. Описания и data-policy: запрос может уйти в несколько сервисов по очереди

`webSearch` сейчас говорит «запрос уходит в поисковый сервис снаружи». Станет: «запрос
может уйти в поиск провайдера, на котором идёт чат, затем в поиск второго настроенного
провайдера, затем в поиск из Settings → Web search — по очереди, пока кто-нибудь не
ответит»; сама просьба не класть в запрос лишнее остаётся. `webFetch` — «читалка
провайдера (если есть) или выбранного в настройках поиска».

`docs/08-data-policy.md`: новая строка «OpenCode Web Search» (только `query`, ключ
провайдера на `opencode.ai/inference/go`; лимит 5 поисков/с на воркспейс; платный — в
бюджет воркспейса) и правки строк Tavily, SearXNG, DeepSeek — теперь они звенья цепочки,
и запрос может быть пробован следующими при отказе предыдущего. Описания фич
`deepseek-api` и `opencode-go` в `features.rs` и обоих каталогах: DeepSeek — «свой поиск и
читалка, к которым откатывается webSearch/webFetch», OpenCode — «плюс собственный веб-поиск
OpenCode для webSearch».

### 8. Инструмент OpenCode — отдельный модуль `infra/opencode_web.rs`

Как `infra/deepseek_web.rs`: свой ureq-агент через `infra/http_agent.rs` с сертификатом
провайдера, тело и разбор — чистые функции, статусы переводятся в `WebSearchError`:

- 401 — `Refused` с подсказкой проверить ключ провайдера OpenCode в Settings → Models
  (как у DeepSeek 401);
- 403 — `Refused`: ключу не хватает «Models › Request» («Read only» не ищет) — подсказка
  дать ключу «Models only» или «Full access»;
- 404 — `Refused`: веб-поиск выключен в воркспейсе OpenCode;
- 429 — `RateLimited` (5 поисков/с на воркспейс);
- 400 — `Refused` с текстом ответа;
- 5xx и сеть — `Unavailable`; нечитаемый JSON — `BadAnswer`.

Числа результатов в запросе нет: ответ обрезается до `max_results` из `WebQuery` (API
отдаёт не больше 8), `time_range` игнорируется (API поля не знает, а лишнее поле — 400).
`content` результата отдаётся как пришёл (до 16 000 символов), `web_search::search`
режет его до `CONTENT_CHARS`, как и остальным. `title` и `content` могут отсутствовать —
пустая строка. Путь модуля добавляется в `data_policy::NETWORK_ALLOWED`.

## Слои

- `infra/opencode_web.rs` — HTTP к OpenCode Web Search; новые модули HTTP-клиента не
  заводятся (ureq через `http_agent`), трейт-границы нет.
- `domain/web_search.rs` — `Web { search, fetch: Option<WebFetchFn> }`, `WebStep`,
  `AllFailed`, `chain(steps)` (чистая комбинация: порядок, правила фолбэка, склейка имён).
- `domain/tools/` — `ToolError::NoWebPageReader`; `NoDeepseek` уходит вместе с
  `ToolDeps.deepseek`; `DeepseekSearch`/`DeepseekFetch` остаются вариантами ради старых чатов.
- `services/web_search.rs` — `steps_for` / `chain_for`; `deepseek_for` входит в `steps_for`.
- `services/turn_setup.rs`, `services/plain_chat.rs`, `llm_chat/*` — `Place::web` = цепочка,
  `Turn.deepseek` и `ChatTurn.deepseek` убраны.
- `services/ai_tools/tools/deepseek.rs` — старые вызовы → `web_search`/`web_fetch` по
  `deps.web`.
- `services/llm_chat/offer.rs`, `domain/conversation_mode.rs`, `domain/chat_role.rs`,
  `domain/features.rs`, `domain/prompt.rs` — предложение по `Option<&Web>`, снятие старых
  имён с предложения, тексты.
- Фронт: только локали (`src/locales/{en,ru}.json`) — новые ключи ошибки; описания тулов и
  иконки старых имён остаются.

## Нарезка

**WS-1. Клиент OpenCode Web Search — без кода приложения, кроме infra.** `infra/opencode_web.rs`
(`search(key, trusted_cert_pem) -> Result<WebSearchFn, TlsError>` и `search_at(base, …)` для
тестов), база `OPENCODE_CONSOLE` в `domain/provider_meter.rs`, модуль в `infra/mod.rs`, путь
в `data_policy::NETWORK_ALLOWED` и строка «OpenCode Web Search» в `docs/08-data-policy.md`
(политика говорит раньше списка). Тесты на местном
TCP-стенде (как у `deepseek_web`): путь, `Authorization: Bearer`, тело `{"query": …}` без
лишних полей; разбор `results[]` с `title`/`content`, без них и с `null` (оба — пустые
строки, `Option<String>`); обрезка до `max_results`; `query` уходит без пробелов по краям;
коды 401 (текст называет Settings → Models), 403 (называет Models › Request), 404
(называет воркспейс), 400, 429 → `RateLimited`, 500 → `Unavailable`; отказ доходит до
вызывающего с причиной; длинное и многобайтовое тело ошибки режется по `ERROR_CHARS`.
В ход ещё не подключён.

*Сделано 2026-12-24.* **Мутационная проверка: 16 мутантов, все пойманы** — путь и хост,
ключ в заголовке, лишнее поле в теле, нетрим, обрезка (снята и на один больше), 429/401/403/404
без своей ветки, пустая выдача как ошибка, выдуманные `title`/`content`, тело ошибки без
обрезки и без трима. Ревью сабагентом нашло: пустой строки в data-policy не было (добавлена
сюда же, а не в WS-4), `null` в `title`/`content` ломал разбор (стало `Option<String>`),
`said` не резалось тестом и несло ветку `error.message` от DeepSeek без подтверждения
(убрана), `query` не тримился в модуле, хост дублировал доменную константу. Отклонено:
общий `post`/`said` с `deepseek_web` — дублирование с `tavily.rs` здесь уже принятый
паттерн, а трогать `deepseek_web` — расширять этап. Живым ключом не проверено: ответ 200
собирается по документации.

**WS-2. Цепочка как значение.** `domain/web_search.rs`: `Web.fetch: Option<WebFetchFn>`
(`open_web::web` и `deepseek_web::web` дают `Some`, `search_only` — `None`), `WebStep`,
`AllFailed` (+ `UiText`-код и локали), `chain(steps)` с правилами решения 3 и списком
причин решения 5; `ToolError::NoWebPageReader` и отказ `web_fetch::fetch` на `web.fetch ==
None` (поэтому вариант ошибки входит сюда, а не в WS-3). `services/web_search.rs`:
`steps_for(place, base_url, features, embeddings)` и `chain_for`; звено OpenCode — по
`is_opencode_go` и `features.is_on(opencode-go)`, звено DeepSeek — по `is_deepseek` и
`features.offers(DeepseekSearch)`, звено настроек — `web_for`; `deepseek_for` пока
остаётся (ход его ещё зовёт). Тесты: порядок звеньев для хода на Go, на DeepSeek, на третьем провайдере;
выключенная фича и отсутствие ключа убирают звено; `web_for` Off не даёт звена настроек;
фолбэк на отказ, отсутствие фолбэка на пустую выдачу, `NotAllowed`, `PageStatus`; одна
ошибка при одном звене, `AllFailed` с причинами при двух и больше; поиск без читалки
(`fetch: None`). Поведение хода ещё прежнее.

**WS-3. Ход, предложение, тексты.** `turn_setup` и `plain_chat` собирают цепочку
`chain_for` (провайдер хода — `session.provider_id` → `base_url`), `Turn.deepseek`,
`ChatTurn.deepseek`, `ToolDeps.deepseek`, `deepseek_for` убраны; `tools/deepseek.rs` ведёт
старые имена в `web_search`/`web_fetch`; `offered_here` и `tool_definitions_for*` получают
`Option<&Web>`; `deepseekSearch`/`deepseekFetch` сняты с `conversation_mode::offers`, ролей и
`waits()`; `deepseek_for` удалён; заметка `NO_WEB_SEARCH` по пустой
цепочке; описания `webSearch`/`webFetch`, манифесты `features.rs` и каталоги (описания фич,
`web_search.all_failed`), удаление `NoDeepseek` и его упоминаний. Тесты: `webSearch` есть в
чате на Go без настроек, `webFetch` — нет; на DeepSeek-ходе `webFetch` есть; старые имена
не предлагаются нигде, но вызываются и идут в цепочку; заметка в промпте по пустой цепочке;
предложение ролей и режимов.

**WS-4. Документы.** `docs/08-data-policy.md` (правки строк Tavily, SearXNG, DeepSeek —
они звенья цепочки; строка OpenCode Web Search уже в WS-1), отметка в
`docs/24-web-search.md`, `docs/README.md`, строка `CHANGELOG.md` под `## Unreleased`.

## Вне плана

- **Склейка выдач нескольких сервисов в один ответ.** Цепочка — последовательные попытки,
  не параллельный опрос и не объединение: второй сервис пробуется только после отказа
  первого.
- **Поле «через какой сервис искали» в результате и в логе.** Модель цитирует адреса
  страниц; источник поиска ей не нужен и в лог вызовов сейчас не пишется.
- **Своя читалка страниц для OpenCode.** Эндпоинта нет; читалки настроек и DeepSeek уже есть.
- **Отдельный тумблер поиска OpenCode в Catalog.** Пока — фича `opencode-go` целиком
  (она включена по умолчанию, и `webSearch` на Go-ходе тратит квоту Go).
- **Порядок звеньев по предпочтению пользователя** (например, настройки первыми, если
  Tavily оплачен) — когда кто-то попросит; сейчас порядок один на всех.

## Открытые вопросы

1. ~~**Порядок на третьем провайдере** (ход на OpenAI, Anthropic, локальной модели — «своего»
   поиска нет): DeepSeek → OpenCode → настройки или OpenCode → DeepSeek → настройки?~~ —
   **решено 2026-12-24**: DeepSeek → OpenCode → настройки, как предлагалось.
2. ~~**`opencode-go` включена по умолчанию и теперь тратит квоту на `webSearch`** — так и
   задумано (в рамках фичи), или ищем отдельный переключатель поиска OpenCode?~~ —
   **решено 2026-12-24**: оставляем в фиче `opencode-go`, отдельного переключателя нет.

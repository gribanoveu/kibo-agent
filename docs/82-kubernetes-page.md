# Страница Kubernetes: поды, деплойменты, логи, перезапуск и правка YAML

План, KP-1…KP-6 сделаны (2026-12-16). Страница в окне для того, что в Kubernetes нужно каждый день:
посмотреть поды и деплойменты в выбранном namespace, открыть логи пода, перезапустить
деплоймент, поправить его YAML и сохранить так, чтобы он передеплоился. Строится целиком
на инфраструктуре режима Kubernetes (`docs/21-kubernetes-mode.md`): клиент, чтение, запись
с бэкапом и откатом уже есть и проверены живыми тестами — у страницы нет своего пути к
кластеру.

Кода в документе нет — только решения.

## Что уже есть

- `infra/kube/kube_client.rs` — `Clusters` (клиент на kubeconfig и контекст, discovery с кэшем,
  проба, `namespaces`) и `ClusterApi` на трейте `domain::pages::kube::KubeApi`: `kinds`, `list`,
  `get`, `logs`, `patch`, `apply` (server-side, `force`, менеджер `kibo`, `dry_run`),
  `delete`, `watch`, `exec`. В `lib.rs` зарегистрирован `Arc<Clusters>` — состояние для
  команд уже есть.
- `domain::pages::kube` — `KubePin` (kubeconfig, контекст, namespace, `writes`), `KubeKind`,
  `resolve_kind` (по имени, короткому имени, с группой), `ListQuery`, `LogQuery`,
  `PinnedCluster`, `KubeChanges`, `undoable`.
- `domain/pages/kube_view.rs` — то, что роль уже показывает: `pod_status`, `age`, `rollout`
  (`Done`/`Going`/`Stuck`), `pod_findings`, `problem_container`, `redact`, `object_yaml`,
  `table`.
- `services/agents/ai_tools/tools/cluster/` — `read.rs` (`kube_logs`, `kube_list`, `kube_get`),
  `change.rs`: `preview(kube, call) -> ToolPreview` (место, сводка, предупреждения
  «кто вернёт обратно», diff) и `change(kube, call)` — dry-run, бэкап, запись, строка
  аудита; `Act::Apply` для `kubeApply` (`plan_apply`: разбор YAML через `yaml_serde`,
  `addressed`, отказ на `<redacted>`, diff), `plan_restart` (`restartedAt` на шаблоне
  пода — то же, что `kubectl rollout restart`), `ROLLOUT_RESTART` — единственное
  изменение, которое не откатывается.
- `infra/kube/kube_changes.rs` — `ChangeStore`: бэкап `kube-backups/<id>.bin`, аудит
  `kube-audit.jsonl`; `services/pages/kube_changes.rs` — список для Settings → Kubernetes.
- `services/pages/kubeconfigs.rs` — `list/save/remove/pick`, `contexts`, `namespaces(pin,
  clusters)`, `setup(pin, clusters) -> KubeSetup` (проба, версия, права).
- Команды: только kubeconfig'и и мелочи (`kube_settings_get`, `kube_contexts`,
  `kube_namespaces`, `kube_changes`, `kube_runbooks` в `commands/window/settings.rs`). Ни одной
  команды чтения или записи кластера нет.
- Фронт: `components/KubePanel.tsx` (три меню: kubeconfig → контекст → namespace),
  `hooks/useKubeTarget.ts` (`chosenContext`, `chosenNamespace`, `namespaceOptions`,
  загрузка контекстов и namespace'ов), `hooks/useKubeconfigs.ts`, `lib/kube.ts` (обёртки и
  типы `KubePin`, `KubeContexts`, `KubeNamespaces`, `KubeChange`), `hooks/useKubeChanges.ts`.
- Страницы: `components/pages.tsx` (`PAGES`, `feature`, `Page`, `PageSheet`), примеры —
  `MongoPage.tsx` (лист объекта справа от списка) и `BoardPage.tsx`; фича в Catalog —
  `domain/ui/features.rs` (вариант, строка манифеста, `feature: "<id>"` на странице,
  `tools` — её инструменты, `data` — её файлы).
- `components/CodeEditor.tsx` — CodeMirror с языком по имени; YAML приезжает из
  `@codemirror/language-data` (legacy-режим), новой зависимости не нужно.
- `components/Modal.tsx`, `components/Dropdown.tsx`, `lib/shortcuts.ts`, `lib/i18n.ts`,
  `locales/{en,ru}.json`.

## Решения

### 1. Страница — карточка функции `kubernetes` в Catalog; инструменты остаются у роли

Пункт `PAGES` с `feature: "kubernetes"` и `enabled_by_default: false` в манифесте, как у
MongoDB и API client: страница ходит в чужой кластер, и пока её не включили, в сайдбаре её
нет. `tools: &[]`, `data: None`: инструменты `kube*` принадлежат роли Kubernetes в Chat
(`ChatRole::Kubernetes`) и остаются её при выключенной карточке — иначе выключение
страницы молча обезоруживало бы роль, которая работает сегодня без всякой карточки.
Отвергнуто: отдать инструменты фиче (`Feature::owning` тогда гасит их у роли) — это
меняет поведение существующих чатов ради новой страницы.

### 2. У страницы своя цель — в `settings.json`, а не в чате

Закрепление чата (`ChatRecord.kube`) принадлежит чату; странице оно не годится. Её
kubeconfig, контекст и namespace лежат в `KubeSettings.page` (`Option<KubePin>`): цель
переживает перезапуск, а чаты её не двигают. Поле `writes` по `KubePin` в этом месте не
значит ничего — правило с тестом: страница всегда вправе предложить изменение, и
разрешает его не флаг, а подтверждение (решение 5). Отвергнуто: `localStorage` — выбор
кластера и так живёт в настройках, и второй источник для той же тройки полей разошёлся бы
с `KubeSettings` при удалении kubeconfig'а.

### 3. Списки — DTO, а не текстовые таблицы роли

`kubeList` отдаёт модельному контексту текст, свёрстанный под 8 000 символов; странице из
него не получить ни сортировки, ни клика. Чтение для страницы возвращает объекты как JSON,
а строки списка собирает чистая функция в `domain/pages/kube_page.rs`: у пода — имя, `ready`
(`2/2`), статус, рестарты, возраст, `problems` (есть ли находки `pod_findings`); у
деплоймента — имя, `ready`, `upToDate`, `available`, возраст, строка `rollout`
(`Done`/`Going`/`Stuck` — то же, на что смотрит `kubeWaitRollout`). Слова статусов — те же,
что в таблице роли: `pod_status` в `kube_view` становится `pub`, `columns` зовёт его же;
второго определения «как назвать статус пода» не заводится. Возраст считается на сервере в
момент чтения — страница между чтениями его не пересчитывает.

Читается весь namespace одним `list` без `limit`: пода и деплойменты одного namespace — это
сотни объектов, а не тысячи, и листание страниц в UI ради них — лишний код. Отвергнуто:
`limit` с кнопкой «ещё» — вернёмся, если на живом кластере придёт большой namespace.

### 4. Манифест для редактора рендерит бэкенд; сохранение идёт через `kubeApply`

Деплоймент отдаётся странице как YAML-текст: живой объект, из которого выкинуто то, что
пишет сервер (`declared`: `status`, `uid`, `resourceVersion`, `generation`, `managedFields`,
времена), — то есть ровно манифест, `apiVersion` и `kind` на месте. Рендерит его
`yaml_serde` на бэкенде: окно не учится второму сериализатору, и то, что показано, и то,
что потом применяется, — один и тот же текст. Отвергнуто: отдать JSON и превращать в YAML
на фронте (`js-yaml` в зависимостях нет, а второй сериализатор — это второй формат
отступов и булевых значений).

Правленные значения показываются пользователю как есть: `kube_view::redact` вырезает
литеральные `env`, чтобы они не попали в контекст модели, а здесь это его собственный
кластер и его собственный файл. Сохранение отправляет текст как единственный документ
манифеста в тот же `plan_apply`, что у `kubeApply`: разбор YAML, сверка вида и namespace,
отказ на `<redacted>`, server-side apply с `dry_run` и diff «как было / как станет».
Своего разбора YAML и своей записи у страницы нет.

### 5. Изменения страницы — тем же путём, что у инструментов; разрешает подтверждение

Перезапуск и сохранение YAML собираются в `services/pages/kube_page.rs` в `PinnedCluster` с
`writes: true` и `changes: Some(&ChangeStore)` и зовут `cluster::preview` и
`cluster::change` с `ToolCall::KubeRolloutRestart` / `ToolCall::KubeApply`. Значит, у
изменения со страницы тот же путь (dry-run → предпросмотр → бэкап → запись → строка
аудита), та же карточка-предпросмотр (место, сводка, что вернёт объект обратно, diff,
пометка production) и та же запись в Settings → Kubernetes.

Переключателя «Read only / Changes», как в чате, на странице нет: там он нужен потому, что
решение принимает модель, а здесь нажимает человек, и перед каждым изменением стоит
диалог — `Modal` с данными предпросмотра и кнопкой подтверждения. Перезапуск при этом
честно говорит, что не откатывается (`ROLLOUT_RESTART`: поды уже заменены), сохранение
YAML — что откатывается и что откат живёт в Settings → Kubernetes (и у модели через
`kubeUndo`). Отвергнуто: свой путь записи на странице без бэкапа и аудита — правило
K-5a «мутаций без записанного пути назад не бывает» не делает исключения для UI.

### 6. Канала событий в первых этапах нет; живое обновление — отдельным этапом

Изменения вносит только сама страница, и каждое отвечает результатом — она перечитывает
списки после ответа, как MongoDB-страница (комментарий в `commands/pages/mongo.rs`: «No channel
of its own: only the page changes what it shows»). Список подов при этом меняется и без
неё — кластер крутит реплики сам, — поэтому живое обновление вынесено в отдельный этап
(KP-5): опрос в бэкенде, пока страница открыта и функция включена, с секундным шагом, и
`kube:changed` только когда список изменился (образец — свежесть Bitbucket PR в `docs/62`).
Таймер во фронтенде, перечитывающий списки, отвергнут по AGENTS.md.

### 7. Что страница не делает

Ничего вне выбранного namespace, никаких Secrets (их значения не показываются и не
редактируются: страница редактирует только Deployment), никакого удаления подов и
ресурсов, никакого exec. Перезапуск — у деплоймента; удаление пода «чтобы контроллер
сделал новый» — та же мутация без пути назад и отдельным решением.

## Слои

- `domain/pages/kube_page.rs` — чистое: DTO строк и объектов (`PodRow`, `DeploymentRow`,
  `Manifest`), правила «какой контейнер открыть по умолчанию», ошибки — `KubeError`
  как есть. Модуль назван `kube_page`, не `kube`: `kube::` в пути роняет `data_policy`
  (как `tools/cluster` в K-3).
- `services/pages/kube_page.rs` — сценарий: цель из `KubeSettings.page` и `Clusters` →
  `PinnedCluster`; `setup`, `pods`, `deployments`, `manifest`, `logs`; `preview_restart`,
  `restart`, `preview_apply`, `apply` поверх `cluster::preview`/`cluster::change`.
- `services/pages/kubeconfigs.rs` — `page_pin()` и `pick_page(pin)` рядом с `pick`.
- `domain/ui/settings.rs` — `KubeSettings.page`.
- `commands/pages/kube_page.rs` — тонкие команды, `async` через `commands::blocking` (проба,
  список, манифест, логи, изменения — все ходят в сеть); команды самой цели — `pub fn`,
  как `kubeconfig_pick`. Регистрация в `generate_handler![]`, обёртки — в `src/lib/kube.ts`.
  Канал `kube:changed` — в KP-5, `pub const` с тестом.
- Фронт: `src/lib/kube.ts` (типы, обёртки, `onKubeChanged` в KP-5), `src/hooks/useKubePage.ts`,
  `src/components/KubePage.tsx` + `KubePage.css`, запись в `PAGES` с `feature: "kubernetes"`,
  `Feature::Kubernetes` в `domain/ui/features.rs`, тексты в `locales/{en,ru}.json`
  (`ui.page.kubernetes.*`, `ui.kube.page.*`, `ui.feature.kubernetes.*`).
- Тесты: `domain/pages/kube_page.rs` — модульные на JSON-фикстурах; `services/pages/kube_page.rs` — с
  дублем `KubeApi` (тестовый двойник из `services/agents/ai_tools/tools/cluster/tests`) и
  `ChangeStore` под `with_app_dir`; фронт — `src/__tests__/KubePage.test.tsx`.

## Нарезка

Каждый этап — отдельный коммит с тестами и мутационной проверкой
([11-mutation-testing.md](11-mutation-testing.md)).

**KP-1. Бэкенд чтения: цель, списки, под, манифест, логи — сделано.** `KubeSettings.page`
и `page_pin`/`pick_page` (пока на странице ничего не выбрано — kubeconfig нового чата;
`writes`, присланный окном, не сохраняется); `domain/pages/kube_page.rs` (строки подов и
деплойментов, лист пода, `chosen_log` — контейнер и `previous` по `problem_container`
или первый контейнер, `manifest_yaml`, `PageSetup`, `KubePageError` с кодами
`kube_page.*` — ещё 6 ключей в `en.json`/`ru.json`); `services/pages/kube_page.rs` (`place`,
`setup`, `pods`, `deployments`, `pod`, `manifest`, `logs`); `commands/pages/kube_page.rs` +
обёртки в `src/lib/kube.ts`; `pub` у `pod_status`, `pod_ready`, `pod_restarts` в
`kube_view`; `declared` переехал в `domain::pages::kube`. Решения по ходу: `kubeconfigs::resolve`
— разрешение pin по файлам без пробы (иначе каждое чтение платило бы `/version` и
`SelfSubjectRulesReview`, а на недоступном кластере ждало бы 10 с пробы), `setup` теперь
над ним; ошибки страницы получили свои коды вместо `raw` — переводу в русском интерфейсе
и проверке каталога подлежат все; `previous` не теряется: под с `lastState.terminated`
открывается на логе до рестарта, а присланное окном слово сильнее. Мутационная проверка:
21 мутант, все пойманы (15 первого прогона + 6 по правкам ревью: предыдущий лог для
перезапущенного контейнера, подсказка `previous` для всех контейнеров, `NoContext` как
`Missing`, чужой код у `NotSet`, пропавший kubeconfig по умолчанию, сохранённый
`writes`). Ревью в чистом контексте нашло четыре medium (лишняя проба в каждом чтении,
потерянный `previous`, коды `raw`, пустой pin без kubeconfig нового чата) и одно low
(`writes` в pin) — все пять исправлены в том же этапе. Не проверено: живой кластер
(`live_cluster…` — `#[ignore]`, нужен OrbStack), окна ещё нет.

**KP-2. Бэкенд изменений: перезапуск и сохранение YAML — сделано.** В `services/pages/kube_page.rs`: `pinned` (`PinnedCluster { writes: true, changes: Some(&ChangeStore) }`), `restart_preview`/`restart`, `apply_preview`/`apply` поверх `cluster::preview_of`/`cluster::change` (`preview` в `change.rs` стал обёрткой над новым `preview_of`, отдающим `ToolError` — чтобы страница сказала отказ своими словами, а не фразой для модели); команды `kube_page_restart_preview`, `kube_page_restart`, `kube_page_apply_preview`, `kube_page_apply`; обёртки и типы `KubeChangePreview`/`KubeChangeDone` в `src/lib/kube.ts`; DTO `ChangePreview`/`PreviewDiff`/`ChangeDone` и `save_target` в `domain/pages/kube_page.rs`. До кластера и до бэкапа отказывают `kube_page.bad_manifest` (не YAML), `kube_page.not_the_deployment` (не то имя/вид, 0 или >1 объектов), `kube_page.missing_fields` (нет `apiVersion`), `kube_page.other_version` (кластер отдаёт другой `apiVersion`), `kube_page.other_namespace` (чужой namespace), `kube_page.placeholder` (`<redacted>`); отказ бэкапа — `kube_page.backup`; «ничего не меняется» — свой вариант `ToolError::NothingToChange` и код `kube_page.not_a_change`. Тесты (`services/pages/kube_page.rs`, «Fake» с merge-patch и apply; `domain/pages/kube_page.rs`; `ChangeStore` под `with_app_dir`): рестарт пишет `restartedAt`, бэкап и строку аудита, изменение есть в `kube_changes::list()` с tool `kubeRolloutRestart`; предпросмотр — «Cannot be undone» у рестарта, diff `+1 −1` с `replicas: 2 → 3` у apply, платформа production из kubeconfig доходит; бэкап, который не пишется, не меняет кластер; все отказы — до `patch`/`apply` и без бэкапа; рулинг `cargo test cluster` обновлён под новый вариант `NothingToChange`. Мутационная проверка: 13 мутантов, все пойманы (writes, production, имя деплоймента у рестарта, отказ бэкапа как Refused, `invalid arguments for kubeApply`, `<redacted>`, `||` вместо `&&` в проверке вида/имени, свой namespace как чужой, потеря diff, снятая проверка `save_target` в `apply_of`, `NothingToChange` → Refused, `asked != served` снята, `apiVersion` без `ok_or`). Ревью в чистом контексте нашло 1 medium (отказ плана «ничего не меняется» шёл в окно английской фразой для модели через `Refused`) — исправлено переводом на отдельный вариант `ToolError::NothingToChange` и проверкой `apiVersion` до кластера. Не проверено: живой кластер (`live_cluster…` — `#[ignore]`, нужен OrbStack).

**KP-3. Страница: цель, списки, под с логами — сделано** (сделан раньше KP-2: чтения странице хватает KP-1, а перезапуск и YAML — KP-4). `Feature::Kubernetes` (`kubernetes`, выключена по умолчанию, `tools: &[]`), пункт `kubernetes` в `PAGES` (иконка `ShipWheel`), `KubePage.tsx` + `.css`, `useKubePage.ts` (`useKubePage`, `useKubePod`): три меню цели (переиспользуют `useKubeTarget`, `namespaceOptions`, `Dropdown`; выбор пишется только в pin страницы, `kubeconfig_pick` не зовётся), переключатель Pods | Deployments, Refresh, таблицы с выделением проблемных строк (`problem`, `stuck`), `PageSheet` пода: находки `pod_findings`, выбор контейнера, переключатель «Previous», лог, обновить. Обе таблицы читаются разом (`Promise.all`), вкладка только выбирает, что показать. Попутно в KP-1-бэкенде: `KubeSetup::NoContext { context: Option<String> }` — вместо сторожа «its current context» пустой контекст стал своим состоянием с кодом `kube_page.no_current_context` и своей строкой у страницы (и своя фраза у модели в `setup_role`); ключи `en.json`/`ru.json` для страницы, фичи и китайской ошибки; `KubePageSetup` в TS — `context: string | null`. Мутационная проверка: 13 мутантов, все пойманы (7 фронта: чтение списков при неготовой цели, метка проблемной строки, `writes: true` в pin, выбор контейнера, `previous`, сброс context/namespace при смене kubeconfig, Refresh; 3 бэкенда: `NoContext` с/без имени; 3 правок ревью: «Reading…» пока проба идёт, «No pods» поверх ошибки, безымянный контекст). Ревью в чистом контексте нашло 2 medium (пока проба идёт до 10 с — пустая страница вместо «Reading…»; после ошибки чтения страница говорила «No pods in this namespace») и 3 low (английское «Settings» в русском тексте; «the context its current context» из сторожа `kubeconfigs::resolve`; карточка фичи обещает перезапуск и YAML, которых на странице пока нет — оставлено нарочно: карточка описывает фичу целиком, KP-4 её доводит в этой же ветке). Не проверено: живой кластер (`live_cluster…` — `#[ignore]`, нужен OrbStack), окно запущенное вручную.

**KP-4. Деплоймент: перезапуск и правка YAML — сделано.** Строка деплоймента открывает лист (`DeploymentSheet`, `data-sheet-opener`): rollout и факты, кнопки Restart… и Save…, YAML в `CodeEditor` (`language: "yaml"`, текст из `useKubeManifest` — новый хук в `useKubePage.ts`). Restart… зовёт `kube_page_restart_preview`, Save… — `kube_page_apply_preview`, и оба показывают `Modal` с местом, сводкой, заметками (нельзя отменить / можно и где бэкап), пометкой `production`, diff'ом каждая (`PreviewDiff.truncated` говорит «…the rest is not shown»); подтверждение в диалоге зовёт `kube_page_restart`/`kube_page_apply`, после него — `page.refresh` (списки), «Done: …» и перечитывание манифеста после сохранения; отказ показывается в самом диалоге, правка в редакторе не теряется. Несохранённая правка спрашивает при закрытии листа, при клике по другой строке и при смене цели в баре (один `guard` + `dirty` в `KubePage`); лист держит снимок строки и своего pin, а `useKubePage` при перечитывании того же target больше не очищает списки (только при другом) — так Refresh не закрывает лист и не мигает пустой страницей. Мутационная проверка: 13 мутантов, все пойманы (рестарт без диалога, сохранение нетронутого манифеста, снятый guard правки, очистка списков на каждом чтении, Save… без правки, нет перечитывания манифеста после сохранения, нет перечитывания списков, отказ закрывает диалог, обрезанный diff без пометки, «Reading…» поверх ошибки чтения, редактор не получает версию кластера после сохранения, смена цели без вопроса, страница не узнаёт о правке). Ревью в чистом контексте нашло 1 high (Refresh/смена цели/подтверждённый Restart размонтировали лист и молча теряли правку — `useKubePage` чистил списки на каждом чтении), 2 medium (другая строка без вопроса; «Done: …» терялось размонтированием, манифест читался дважды зря) и 2 low (игнор `truncated`, «Reading…» навсегда после ошибки чтения манифеста) — всё исправлено, на каждое — тест. Не проверено: живой кластер (`live_cluster…` — `#[ignore]`, нужен OrbStack).

**KP-5. Живое обновление списков — сделано.** Бэкенд: `POLL = 5s`, `Following` в `services/pages/kube_page.rs` (один вотчер на страницу: `watch(pin)`/`unwatch(pin)`/`stop()`), `PageRead` + `ClusterPages` (реальный читатель: pin → `Resolved`, `pods_of` + `deployments_of` → `fingerprint`), `Look::{Seen, Missed}`; первый взгляд — тихий baseline (его роль — чтение самой страницы после follow), дальше событие только при смене отпечатка или ошибки, ошибка — одна новость. `fingerprint` в `domain/pages/kube_page.rs`: поды name/ready/status/restarts/problem, деплойменты name/ready/upToDate/available/rollout/stuck, возрасты не учитываются. Событие `KubePageChanged { kubeconfig, context, namespace }` через `domain::pages::kube_page::KubePageEventSink` → `commands/pages/kube_page.rs`: `KUBE_PAGE_EVENT = "kube-page:changed"` (имя своё: в `docs/21` под `kube:changed { id }` запланированы карточки роли); команды `kube_page_follow`/`kube_page_unfollow` (sync — только старт/стоп потока); `Following` в `manage` в `lib.rs`, `stop()` по `Destroyed` главного окна — рядом с отменой диктовки; `AGENTS.md` — sink и канал в списках. Фронт: `KUBE_PAGE_EVENT`, `onKubeChanged`, `kubePageFollow`/`kubePageUnfollow`, тип `KubePlace` в `src/lib/kube.ts`; `isOurWatch` в `useKubePage.ts` — сравнение по kubeconfig (у страницы один вотчер, а сдвинувшиеся в файле current-context/namespace — сами новость: refresh перечитывает setup и списки); подписка в `useKubePage` (follow при pinned, unfollow в cleanup, событие → refresh); `useKubePod` по событию перечитывает под, а лог — только если сменились restarts; `PodSheet` с `key={name}`. Тесты: Rust — вотчер молчит без изменений и говорит раз о смене; стоп по `unwatch` и `stop()`; повторный `watch` того же target не сбрасывает baseline, другой target заменяет вотчер, `unwatch` чужой цели не мешает; ошибка чтения — одна новость и возврат — вторая; fingerprint: возрасты не новость, а restarts/status/ready/problem/upToDate/rollout/stuck — новость; неразрешимый pin назван именами pin; команды — имя канала, payload, доставка события. Фронт — follow/unfollow на mount/unmount, событие своей цели перечитывает списки, чужого kubeconfig — нет, смена разрешённого контекста перечитывает setup, лист пода перечитывается и лог только при рестарте. Мутационная проверка: 18 мутантов, все пойманы (10 бэкенда: молчание/болтливость вотчера, перезапуск baseline, unfollow не гасит, unfollow чужого гасит, сравнение без namespace, fingerprint без restarts и без stuck, неразрешимый pin как успех, не свой context в событии; `stop()` без гашения; 7 фронта: нет follow, нет unfollow, любое событие перечитывает, `isOurWatch` всегда false/всегда true, нет перечитывания пода, лог не перечитывается при рестарте / перечитывается всегда). Ревью в чистом контексте нашло 2 medium (событие отбрасывалось при сдвиге resolved-контекста — теперь сравнение по kubeconfig с перечитыванием setup; отложенный ответ чтения пода без `live`-проверки и без `key` у листа) и 3 low (неразрешимый pin называл пустые context/namespace — закрыто сравнением по kubeconfig; `kube:changed` занят планом `docs/21` — переименован в `kube-page:changed`; вотчер переживал уничтожение главного окна — `stop()` в `on_window_event`) — всё исправлено, на каждое есть тест. Не проверено: живой кластер (`live_cluster…` — `#[ignore]`, нужен OrbStack), вотчер в запущенном окне не наблюдался.

**KP-6. Документы — сделано.** `docs/README.md` — строка плана: «Сделано KP-1…KP-6 (2026-12-16)»; `CHANGELOG.md` под `## Unreleased` — два пункта (страница: списки, логи, перезапуск, правка YAML с диалогом, бэкап, аудит, цель в settings, карточка Catalog; живое обновление); `docs/21-kubernetes-mode.md` — строка о странице со ссылкой на этот план в «Что уже есть»; `AGENTS.md` — sink `KubePageEventSink` и канал `kube-page:changed` (внесены ещё с KP-5); `docs/08-data-policy.md` не менялся — страница ходит в те же кластеры через тот же `infra/kube/kube_client.rs` (`kube-rs` уже в `NETWORK_ALLOWED`), а опрос — те же запросы, что и у роли, только чаще. Проверок кода нет: только документы.

## Дизайн-проход (2026-12-16)

- **Иконка.** У фичи `kubernetes` в Catalog и у самой страницы в рейле — `KubernetesIcon`
  (`components/KubernetesIcon.tsx`: контур штурвала Kubernetes из Simple Icons, CC0, в цвете
  текста) вместо `ShipWheel`; `PageDef.icon` в `pages.tsx` — `ComponentType<{ size?: number }>`,
  чтобы пускать свой знак рядом с lucide. Пустые состояния страницы — с тем же знаком.
- **Страница пересобрана в дизайне страницы API.** Слева панель-дерево (`kube-page-side`,
  как `http-tree`: рамка `border-soft`, фон `bg-panel-soft`, шапка капслоком, строки с
  `hover`/`on`), справа вкладки открытых ресурсов (`kube-page-tabs`, как `http-tabs`, с
  акцентом под активной) и рабочая область. Вместо таблицы с `PageSheet`: под — шапка с
  именем и пилюлей статуса, факты, находки, переключатель контейнера и «Previous», лог;
  деплоймент — шапка с пилюлей готовности и Restart… рядом с фактами rollout, ниже факты,
  секция YAML с Save… в её шапке и редактором в рамке (`kube-page-code-box`, как
  `http-code-box`). «Done: …» — зелёным (`kube-page-ok`, как `.mongo-ok`); проблемная
  строка помечается янтарной точкой (`kube-page-dot`), а не цветом всей строки; имена
  обрезаются многоточием в строке дерева. Из бара ушёл переключатель Pods | Deployments
  (дерево показывает всё разом), Refresh — кнопка с подписью (`kube-page-bar-button`, как
  `http-bar-button`).
- **Дерево: поды внутри деплойментов.** `PodRow.owner` (`domain/pages/kube_page.rs`): имя
  деплоймента, чей ReplicaSet владеет подом — `ownerReferences` с `kind: ReplicaSet`,
  минус `pod-template-hash` из метки пода; под Job, StatefulSet, голого ReplicaSet или без
  владельца — `None`. Страница строит `Map` деплоймент → его поды, остальные — в группе
  «Поды вне деплойментов»; группы сворачиваются шевроном (`aria-expanded`), по умолчанию
  развёрнуты; `owner` входит в `fingerprint` KP-5 (уход пода из группы — новость для
  живого обновления).
- **Вкладки.** Клик по строке открывает вкладку (повторный клик возвращает уже открытую);
  крестик закрывает, у вкладки с несохранённой правкой спрашивает; другая строка открывается
  во второй вкладке, и правка остаётся в своей (вкладки остаются смонтированы, скрытая —
  `hidden`); смена цели в баре закрывает вкладки, спрашивая, если есть правка, а до ответа
  вкладки остаются видны (как раньше лист). Ключи каталога: добавлены `ui.kube.page.tree`,
  `standalone`, `tree.expand`, `tree.collapse`, `empty.namespace`, `open`, `pick`, `tab.close`;
  убраны неиспользуемые `col.name`, `col.status`, `kinds*`, `empty.pods/deployments`;
  `discard.note` говорит про вкладку.
- Тесты: Rust — `owner_of` (деплоймент, голый под, Job, StatefulSet, ReplicaSet без метки
  хэша), `fingerprint` с владельцем; фронт — вложенность и группа, сворачивание, возврат
  открытой вкладки, закрытие вкладки с правкой и без, вторая строка без потери правки,
  смена цели, Restart…/Save…/Refresh/живое обновление как было, «Done: …» зелёным.
  Мутации: 9 (4 бэкенда: имя RS вместо деплоймента, StatefulSet как владелец, хэш не из
  метки, владелец не в отпечатке; 5 фронта: поды не вкладываются, группа не сворачивается,
  закрытие с правкой не спрашивает, повторный клик дублирует вкладку, смена цели закрывает
  молча), все пойманы. Проверки: `cargo test` 3436 passed (48 ignored), `bun test` 2360 pass,
  `tsc` чист. Не проверено: окно вручную (как и раньше; экран рисуется только в тестах с
  happy-dom, вёрстка в живом окне не смотрелась).

## Вне плана

- Удаление пода и ресурсов, exec в под, масштабирование со страницы — появятся, если
  ручного перезапуска и правки YAML не хватит.
- Откат изменения кнопкой на странице: откат пока в Settings → Kubernetes и у модели
  (`kubeUndo`).
- События пода и «describe» на странице — при первой же нехватке причины сбоя; пока
  находки `pod_findings` и логи.
- Другие виды (StatefulSet, DaemonSet, Job, Service, Ingress) — по потребности.
- Логи из агрегатора (Loki/ELK) — открытый вопрос 7 плана 21.

## Открытые вопросы

1. ~~**Карточка функции `kubernetes` — по умолчанию выключена?**~~ — **решено
   2026-12-16**: да, выключена, как MongoDB и API client.
2. ~~**Живое обновление (KP-5) — в этой работе или позже?**~~ — **решено 2026-12-16**:
   да, в этой работе: страница, открытая на экране, сама показывает, что в кластере
   поменялось — статус и рестарты подов, готовность и rollout деплойментов, — и лист
   открытого пода перечитывает его, а когда контейнер перезапустился, то и его лог.
   Опрос в бэкенде раз в 5 секунд, `kube:changed` только когда что-то изменилось.
3. ~~**Логи у деплоймента**~~ — **решено 2026-12-16**: только по поду.

### Поток логов пода

При открытии пода страница запрашивает последние 500 строк с ограничением в 2 МиБ.
Для текущего контейнера можно включить Live. Для предыдущего запуска доступен снимок.
Вкладка активного пода открывает через `kube_log_live` один запрос Kubernetes с
`follow=true` и собственным хвостом в 500 строк. Первая порция заменяет снимок.
При уходе с вкладки поток закрывается, при возвращении с включённым Live открывается
заново. После ошибки или завершения потока повторное подключение выполняется вручную.

`services/pages/kube_page/live.rs` собирает строки из фрагментов байтов и передаёт их через
Tauri Channel с интервалом от 250 мс. Следующий пакет ждёт подтверждения предыдущего
через `kube_log_control`. Обработчик продолжает читать поток и вытеснять старые строки.
Предел каждого буфера составляет 2 000 строк или 2 МиБ UTF-8 с разделителями.
Слишком длинная строка заканчивается многоточием.

При паузе или прокрутке вверх на экране остаются прочитанные строки. Счётчик учитывает
все поступившие записи, включая уже вытесненные. Прыжок вниз показывает свежий хвост.
В Live длинные строки переносятся по ширине панели. Интерфейс измеряет высоту видимых
записей и небольшого запаса строк по краям, чтобы сохранить позицию при прокрутке.

Лупа или Ctrl+F (⌘F на macOS) открывает поиск по всему доступному тексту, включая
строки за пределами экрана. Поиск учитывает буквальный текст без учёта регистра.
Enter и Shift+Enter переходят между совпадениями по кругу. Пока поиск открыт,
показанный текст остаётся на месте, а новые записи попадают в буфер. Esc закрывает
поиск и возвращает к свежим строкам, если до поиска было включено автоследование.

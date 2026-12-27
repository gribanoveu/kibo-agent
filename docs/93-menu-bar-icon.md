# Иконка в меню-баре macOS: приложение живёт в строке состояния

План, MB-1…MB-5 сделаны (2026-12-27; в запущенном приложении проверено пользователем: иконка видна, левый клик в полноэкранном режиме прятал окно — исправлено, теперь оба клика открывают меню; пункты переименованы в «Открыть» / «Выход»; ход — оранжевая звезда, запись встречи — мигающая красная точка (запись в приоритете), пункт «Начать запись» и строка записи с микрофоном («Микрофон включен/выключен» с иконкой) и «Остановить запись» — в живую ещё не проверялись). Рядом с батареей и Wi‑Fi появляется иконка Kibo Agent: клик —
левый или правый, одно и то же меню «Открыть» / «Выход» на языке интерфейса, а закрытие окна крестиком больше не завершает приложение — оно остаётся
в меню-баре. Строится на встроенном `tauri::tray`; с нуля — только иконка, модуль и
обработка закрытия окна.

Кода в документе нет — только решения.

## Что уже есть

- **Tauri 2.12.7, трей выключен фичей.** В `src-tauri/Cargo.toml` у `tauri` фичи
  `macos-private-api`, `protocol-asset`; нужна `tray-icon`. Крейты `tray-icon 0.25.1` и
  `muda` уже в `Cargo.lock`. `image-png` не нужна: `tauri::include_image!` декодирует PNG
  на этапе сборки и кладёт в бинарь готовые RGBA-байты (`tauri-codegen/src/image.rs`).
- **Меню-бар уже свой.** `src-tauri/src/menu.rs` — macOS-only модуль (`#[cfg(target_os =
  "macos")] mod menu;` в `lib.rs`), собирает меню из каталога локалей; `MENU_KEYS` и тест
  `both_catalogs_have_every_menu_key` держат ключи `menu.*` в `src/locales/{en,ru}.json`;
  `menu::QUIT` — id пункта «Завершить», его обрабатывает глобальный `.on_menu_event` в
  `lib.rs:128`. Тот же глобальный обработчик получает и события меню трея
  (`Builder::on_menu_event` кладёт слушателя в общий список менеджера меню).
- **Окно.** `open_main()` в `lib.rs:37` показывает/создаёт главное окно; `open_launch`,
  `RunEvent::Reopen` (клик по Dock) и `QUIT` уже ходят через него. `window_frame` и
  `tauri-plugin-window-state` сохраняют размер и позицию на `Focused(false)` и
  `CloseRequested`.
- **Как ведёт себя закрытие сейчас.** Когда разрушено последнее окно,
  `tauri-runtime-wry` (`TaoWindowEvent::Destroyed`) шлёт `RunEvent::ExitRequested { code:
  None }`, и приложение выходит, если никто не позвал `prevent_exit()`. Поэтому сейчас
  крестик завершает приложение.
- **Язык.** `ui_language_set` (`commands/window/settings.rs:268`) пересобирает меню
  приложения при смене языка (`menu::build`). Трей-меню нужно пересобирать там же.
- **Иконка.** `~/Downloads/Group.svg` — 471×550, белая буква и оранжевая (`#FE8722`)
  деталь; в репозитории её нет. `magick` (Homebrew) рендерит SVG; `rsvg-convert` и
  `sips` — нет.
- **Как macOS ставит иконку трея.** `tray-icon` (`platform_impl/macos/mod.rs`) всегда
  задаёт картинке высоту 18 pt, ширину — по пропорции, и шлёт `Click` и на `mouseDown`,
  и на `mouseUp` (`button_state` Down/Up).

Чего нет: фичи `tray-icon`, PNG иконки, модуля трея, флага «это настоящее завершение» и
перехвата закрытия окна.

## Решения

### 1. Только macOS

Модуль `src-tauri/src/tray.rs` подключается как `menu.rs` — `#[cfg(target_os =
"macos")] mod tray;`, перехват закрытия окна тоже под `cfg(target_os = "macos")`. На
Windows и Linux поведение не меняется (крестик по-прежнему завершает приложение). Там
трей — это область уведомлений, со своими правилами (иконка 16 px, клики иначе), и
решение для неё отдельное.

### 2. Цветная иконка, не template

Пользователь попросил цветную — значит, `icon_as_template` не включается, иконка рисуется
как есть, белая буква и оранжевая деталь. Отвергнуто: template-иконка (система берёт
только альфу и перекрашивает силуэт под светлую и тёмную панель) — теряет оранжевый, и
цветная, подменяемая по теме, — в `tray-icon` `TrayIcon::set_icon` всегда пишет
`is_template = false`, да и на светлой панели белая буква всё равно пропадает. Если
цветная окажется плохо читаемой на светлой панели — вернёмся к template отдельно.

### 3. PNG 31×36 из SVG

`tray-icon` сам ставит высоту 18 pt, поэтому растр берётся двойной высоты (36 px), а
ширина — по пропорции 471:550 → 31 px; одна картинка кроет Retina и обычный экран.
Исходник кладём рядом (`src-tauri/icons/tray.svg`), а команда генерации — в шапке
модуля трея. `include_image!("icons/tray.png")` встраивает пиксели в бинарь, файл на
диске приложению не нужен.

### 4. Клики: и левая, и правая кнопка — одно меню

Оба клика открывают меню («Открыть», «Выход»), `show_menu_on_left_click(true)`, `show_menu_on_right_click` по умолчанию. Отвергнуто 2026-12-27: левый клик прячет/показывает окно — в
полноэкранном режиме такой клик прятал окно (и macOS оставляла его Space пустым), пользователь попросил одинаковое меню на обе кнопки. `Открыть` в меню зовёт
`open_main` — показывает спрятанное окно, разворачивает свёрнутое.

### 5. Меню трея — из того же каталога, что меню приложения

Пункты: «Открыть» (`menu.open`, id `tray::OPEN`) и «Выход» (`menu.close`,
id `menu::QUIT`), без имени приложения — оно осталось только у «Завершить {name}» в меню
приложения; между ними разделитель. Тексты берутся из `menu::texts`
(делается `pub(crate)`), язык — `menu::current_language()`. События меню трея приходят в
существующий глобальный `.on_menu_event` в `lib.rs`, поэтому «Выход» — тот же путь
выхода, что у меню приложения, а «Открыть» просто зовёт `open_main`. В `ui_language_set`
рядом с пересборкой меню приложения — `tray::rebuild(&app)`.

### 6. Крестик прячет окно, «Завершить» завершает — решает бэкенд после проверки черновиков

У главного окна есть JS-обработчик `tauri://close-requested` (`onWindowClose` в
`src/lib/window/window.ts`, сохраняет черновики перед закрытием): Tauri при нём сам
делает `prevent_close()` и отдаёт закрытие в JS, а обёртка `onCloseRequested` из
`@tauri-apps/api` после обработчика сама вызывает `destroy()`, если тот не позвал
`preventDefault()`. Поэтому прятать окно в Rust-обработчике `CloseRequested` нельзя: JS
всё равно уничтожит окно (и приложение выйдет), а при несохранённом черновике окно
окажется спрятанным вместе с баннером об ошибке. Отвергнуто: `api.prevent_close()` +
`window.hide()` в Rust — до решения JS и против его `destroy()`.

Вместо этого решает бэкенд, после того как фронт сохранил черновики: `onWindowClose`
всегда зовёт `preventDefault()` и вызывает новую команду `window_close(stays)`;
`stays` — «окно остаётся открытым» (черновик не сохранился, окно показывает баннер).
Команда (macOS): `stays` — окно остаётся, спрятанное показывается, флаг `Quitting`
снимается (`Quit`, отменённый из-за несохранённого черновика, не оставляет защёлку);
иначе флаг `Quitting` (одноразовый, `swap(false)`) — окно уничтожается, приложение
выходит (окна пустеют → `ExitRequested` → существующая уборка в `RunEvent::Exit`, а
состояние окна сохранено ещё на `CloseRequested`); без флага — окно прячется. На
Windows и Linux команда уничтожает окно, как делала обёртка. Решение — чистая функция
`tray::on_close(&Quitting, stays) -> Stay | Hide | Destroy` под тестами.
Отвергнуто: отдельный «выход» из `QUIT` через `app.exit(0)` в обход закрытия окна —
тогда ни сохранение состояния окна, ни проверка черновиков не пройдут.

Флаг `Quitting` поднимает обработчик `menu::QUIT` перед закрытием главного окна.

### 7. Клик по Dock показывает спрятанное окно

`RunEvent::Reopen` сейчас зовёт `open_main`, только когда главного окна нет; спрятанное
окно существует, и клик по Dock ничего бы не сделал. Меняем: окна нет — создаём, окно
есть и не видимо — показываем, окно на экране — ничего.

### 8. Значок в иконке: ход — оранжевая звезда, запись встречи — мигающая красная точка

В иконке звезда — третий путь `tray.svg` (`fill="white"`); `tray-busy.svg` — тот же знак
с оранжевой звездой (`fill="#FF9500"`, ход); `tray-recording.svg` — знак без звезды
и красная круглая точка на её месте (`#FF3B30`, запись встречи); `tray-nostar.svg` —
знак вообще без третьего пути (фаза «погасло» у мигающей точки). PNG рисуются тем же
`magick` в 31×36 RGBA.

Состояние — чистая `look(running, recording) -> Look`: запись в приоритете, потом ход,
иначе покой. Ход считает счётчик `RUNNING` (агентский и чатовый пассы вместе); запись —
флаг `RECORDING`, который ставят команды записи в `commands/agents/meeting.rs`:
`meeting_record_start` (после успеха), `meeting_record_stop` (всегда после попытки —
запись могла уже кончиться сама) и синк `meeting_event_sink` (по `RecordingEnded`,
запись кончилась сама); выключение Meeting notes в `features_set` тоже снимает флаг
(`stop_all` останавливает запись без событий).

Оба режима хода — Agent и Chat — идут через две общие функции пасса:
`commands::chat::chat::run_off_the_event_loop` (туда же приходят и ходы, разбуждённые
фоном — `AppWake`) и `commands::chat::plain_chat::run_turn`. В каждой рядом с уже
живущим там гардом `_running` стоит `#[cfg(target_os = "macos")] let _busy =
crate::tray::busy(&app);`.

`refresh` под мьютексом читает счётчики (мигание, если мигающая точка, уже идёт, — не
второй поток); `Busy` и `recording` после смены счётчиков его зовут. Покой и ход —
`stop_blink` (шлёт стоп потоку, ждёт join и ставит нужную иконку); запись —
`start_blink`: поток раз в `BLINK_EVERY` (500 мс) переключает `tray-recording.png` ↔
`tray-nostar.png`. Пасс на `PendingApproval` роняет гард — пока ждём ответа
пользователя, оранжевой звезды нет; если идёт запись, точка продолжает мигать. Ручная
компакция (`chat_compact`/`plain_chat_compact`) — не ход и значок не трогает.

### 9. Запись из меню трея: начать, длина, микрофон, стоп

Без записи первый пункт — «Начать запись» (`menu.record`, id `tray::RECORD`), зовёт тот же
путь, что команда `meeting_record_start`. Идёт запись — вместо него три пункта:
- «Запись — 1:50» (`menu.recording` с `{time}`, id `tray::RECORDING_STATUS`) — выключен,
  длина читается из `MeetingNotes::recording().seconds`, формат `m:ss`, после часа
  `h:mm:ss` (`format_elapsed`/`recording_label`);
- «Микрофон включен» / «Микрофон выключен» (`menu.microphone_on`/`menu.microphone_off`,
  id `tray::MICROPHONE`) — `IconMenuItem`: цветная иконка микрофона, когда он слышен
  (`icons/mic.png`, зелёная), и перечёркнутого, когда заглушён (`icons/mic-off.png`,
  красный) — цветные, потому что `muda` ставит `NSImage` без template-режима и чёрная
  или белая иконка пропадала бы в одной из тем; клик перекидывает
  `meeting_record_mute(!muted)`;
- «Остановить запись» (`menu.record_stop`, id `tray::RECORD_STOP`) — `meeting_record_stop`.

Нативный пункт меню не может держать три кнопки в строке, поэтому строка длины —
отдельный выключенный пункт, а микрофон и стоп — пункты под ним.

Структура меню меняется только при старте/остановке записи (`tray::recording` теперь
зовёт `rebuild`) и при смене языка; длину обновляет та же поток-мигалка (тик 500 мс):
она берёт `MenuItem` из `STATUS` (стёртый `Box<dyn Any>`) и зовёт `set_text` — пересборка
меню каждый тик закрывала бы открытое меню под курсором. Смена микрофона из меню или
со страницы тоже пересобирает меню (текст и иконка микрофона) — `record_mute` в `meeting.rs`.

Клик по пунктам трея разбирает `tray::menu_clicked`, его зовёт `on_menu_event` в
`lib.rs`; работа идёт в `tauri::async_runtime::spawn`, ошибки — в stderr. Команды
`meeting_record_start`/`stop`/`mute` теперь тонкие обёртки над `record_start`/`record_stop`/
`record_mute` в `meeting.rs`, общими для страницы и меню.

Mute, поставленный из меню трея, страница видит не только у себя: событие `Recording`
несёт `muted` (`Levels.muted` из `Input::is_muted()` в рекордере, через
`recording_event` в `meeting_notes.rs`), а `hearLevels` на фронте берёт `event.muted`
вместо прежнего локального `was.muted` — раньше страница про выключение из меню не
знала и кнопка оставалась «Выключить микрофон».

Стоп, нажатый в меню трея (и кнопкой на странице), тоже доходит до страницы: `record_stop`
шлёт `RecordingEnded { id, error: None }` — поле `error` стало `Option<String>` (`None` =
остановлено по Stop, без ошибки; `Some(причина)` — запись кончилась сама). Страница убирает
карточку и перечитывает список (`useMeetings`, `recordingEnded`). Авто-транскрибация — тоже
на этом событии: при `error === null` и включённом «Transcribe when a recording stops»
обработчик зовёт `transcribe(id)` — единый путь для кнопки и трея (свой вызов из
`stopRecording` убран), а запись, упавшая сама, в транскрибацию не уходит.

«Начать запись» показывается только когда фича Meeting notes включена
(`services::pages::features::enabled().is_on(Feature::MeetingNotes)`), иначе пункт только
отвечал бы `MeetingError::Off` в stderr; `features_set` при переключении Meeting notes
пересобирает меню (вкл) или снимает запись и пересобирает (выкл).

`Close::Hide` сначала выводит окно из полноэкранного режима (`set_fullscreen(false)`),
если оно в нём: спрятанное из fullscreen окно оставляло пустой Space.

## Слои

- `src-tauri/src/tray.rs` — macOS-only, как `menu.rs`: сборка иконки и меню,
  `Quitting` и `on_close`, `install`, `rebuild`, `look`/`busy`/`Busy`/`recording`/
  `refresh`/`Blink` — значок на время хода и записи; `menu_clicked`, `STATUS`/`tick_status`,
  `format_elapsed`/`recording_label` — пункты записи. Чистые кусочки (`on_close`,
  `look`, `Running`, `format_elapsed`, `recording_label`, тексты пунктов) — под тестами.
- `src-tauri/src/commands/chat/chat.rs` и `plain_chat.rs` — `let _busy =
  crate::tray::busy(&app)` в `run_off_the_event_loop` и `run_turn` (только macOS).
- `src-tauri/src/commands/agents/meeting.rs` — `tray::recording(&app, true/false)` на
  запуск/останов записи и на `RecordingEnded` в синке `meeting_event_sink`; общие
  `record_start`/`record_stop`/`record_mute` для команд и меню; `commands/window/features.rs`
  — снятие флага при выключении Meeting notes.
- `src-tauri/src/menu.rs` — `menu.open` в `MENU_KEYS`, `pub(crate)` доступ к текстам и
  текущему языку.
- `src-tauri/src/commands/window/close.rs` — команда `window_close(stays)`: после
  сохранения черновиков прячет окно в меню-баре или уничтожает его; обёртка — в
  `src/lib/window/window.ts` (`onWindowClose` зовёт её вместо обёртки API).
- `src-tauri/src/lib.rs` — подключение модуля, `manage(Quitting)`, `install` в `setup`,
  регистрация команды, `menu::OPEN` в `on_menu_event`, `open_main` — `pub(crate)`, `Reopen`.
- `src/locales/{en,ru}.json` — `menu.open` в обоих каталогах.
- `src-tauri/icons/tray.png` (31×36) и `src-tauri/icons/tray.svg` — исходник рядом;
  `tray-busy.png`/`tray-busy.svg` — жёлто-оранжевая звезда, `tray-recording.png`/`tray-recording.svg`
  — красная точка, `tray-nostar.png`/`tray-nostar.svg` — знак без точки (фаза мигания);
  `mic.png`/`mic.svg` и `mic-off.png`/`mic-off.svg` — иконки микрофона вкл/выкл для меню.
- `src-tauri/Cargo.toml` — фича `tray-icon` у `tauri`.

## Нарезка

**MB-1. Трей: иконка, клик, меню — сделано.** Мутационная проверка (вместе с MB-2): 7 мутантов в Rust на итоговом коде (`begin`; пять в `on_close`: защёлка Quit, одноразовость, перепутанные `stays`, перепутанные `Hide`/`Destroy`, спрятать без иконки; выпавший `menu.open` из `MENU_KEYS`) — все пойманы (мутанты предиката клика и `is_on_screen` ушли вместе с переключением окна по клику). `tray-icon` в `Cargo.toml`; PNG и SVG иконки;
`menu.open` в локалях и `MENU_KEYS`; `menu::texts`/`current_language` — `pub(crate)`;
`tray.rs` с `install`: цветная иконка, `show_menu_on_left_click(true)` — оба клика
открывают меню «Открыть» / «Выход»; `on_menu_event` в `lib.rs` знает
`menu::OPEN`. Тесты: оба каталога с новым ключом; тексты пунктов в обоих языках.

**MB-2. Окно: крестик прячет, Dock возвращает, язык пересобирает меню — сделано.** Фронт: 4 мутанта в `onWindowClose` (снятый `preventDefault`, перевёрнутый `stays`, сбой `keep` как «остаётся», проглоченный сбой `window_close` без отката `destroy`), один выжил в первом прогоне — добавлен тест `a close check that fails lets the window close`; потом пойман. Ревью ветки (2 low, обе закрыты): `has_icon` — без установленной иконки окно уничтожается, а не прячется (мутант пойман); сбой команды `window_close` откатывается к уничтожению окна, как до фичи (тест `a close the backend refuses still destroys the window`, мутант пойман). `Quitting`
и `on_close` (`Stay | Hide | Destroy`); команда `window_close(stays)`;
`onWindowClose` в `src/lib/window/window.ts` всегда зовёт `preventDefault()` и её;
`QUIT` поднимает флаг; `Reopen` показывает спрятанное окно; `ui_language_set`
пересобирает меню трея. Тесты: `on_close` для всех трёх исходов и сброса флага — в
том числе что `Quit`, отменённый из-за несохранённого черновика, не оставляет защёлку;
фронтовые тесты `fileEditing` проверяют `stays`, а не `preventDefault`.

**MB-3. Документы — сделано.** Строка в `docs/README.md`, строка в `CHANGELOG.md` под
`## Unreleased`. `08-data-policy.md` не трогаем: наружу ничего не уходит.

**MB-4. Значок на время хода и записи — сделано.** Иконки `tray-busy` (оранжевая
звезда), `tray-recording` (красная точка), `tray-nostar` (без точки); `tray.rs`:
`look`, `Running`, `RECORDING`, `Busy`, `busy`, `recording`, `refresh`, `start_blink`/
`stop_blink`, `set_icon`; хуки хода в `run_off_the_event_loop`/`plain_chat::run_turn`,
записи — в `commands/agents/meeting.rs` и `features.rs`. Тесты:
`turns_are_counted_across_passes`, `a_recording_wins_over_a_turn`,
`the_blink_ticks_until_stopped`; мутации: приоритет `look` (ход перебивает запись), `any()` `> 0` → `>= 0`, `finish` `fetch_sub` → `fetch_add`, выпавший `tick()` в `spawn_blink` — все пойманы. В живую не проверялось
(нужен запущенный ход, запись встречи и взгляд на меню-бар).

**MB-5. Запись из меню трея — сделано.** Ключи `menu.record`/`menu.recording`/`menu.microphone_on`/`menu.microphone_off`/`menu.record_stop`
в обоих каталогах и `MENU_KEYS`; `menu.close` — «Выход»/«Quit»; `tray.rs`: пункты, `STATUS`/`tick_status`,
`format_elapsed`/`recording_label`, `menu_clicked`; `meeting.rs` — общие `record_*`;
`lib.rs` — `menu_clicked` в `on_menu_event`. Тест
`a_recording_label_shows_minutes_and_seconds`, метки новых пунктов в тесте языка;
мутации: `floor` → `round`, минуты после часа без `% 3600`, `hours > 1`, `replace`
выпал — все пойманы.

Mute из меню → страница: в `Recording`-событие добавлено поле `muted` (от `Input` до
`hearLevels`), тесты `a_muted_microphone_says_so_on_the_levels`,
`a_recording_level_tells_whether_the_microphone_is_muted`, фронтовой
«a microphone muted from the menu bar…»; мутации: `muted = false` в рекордере и в
событии, `was.muted` вместо `event.muted`, `||` вместо `??` — все пойманы.

Ревью ветки №1 (2026-12-27, 1 high / 1 medium / 1 low): стоп из меню не сообщал странице
(закрыто: `RecordingEnded` с `error: None`, фронтовой тест «a recording stopped from the
menu bar…»); `tick_status` держал `STATUS` на время `set_text`, а тот ждёт главный поток,
который на смене языка идёт в `keep_status` — взаимоблокировка (закрыто: пункт клонируется
под замком, `set_text` после снятия); `unused variable: app` у `record_stop`/`record_mute`
на не-macOS (закрыто `let _ = app`).

Ревью ветки №2 (2026-12-27, 0 critical / 0 high / 2 medium / 1 low): Stop из трея не
запускал авто-транскрибацию (закрыто: `transcribe` из `recordingEnded`; тест «with
Auto-transcribe on, a recording stopped from the menu bar…», мутации `error === null` и
`autoProcessRef` пойманы); «Начать запись» при выключенной фиче молча ничего не делал
(закрыто: пункт только при включённой Meeting notes + `rebuild` в `features_set`); скрытие
из fullscreen оставляло пустой Space (закрыто: выход из fullscreen перед `hide`).
В живую правки после ревью №1/№2 не проверялись.

## Вне плана

- Трей на Windows и Linux.
- Пункт «Скрыть» в меню трея и настройка «показывать иконку в меню-баре».
- Бейдж/счётчик (текст рядом с иконкой через `TrayIcon::set_title`) — отдельная фича.
- Template-вариант иконки — если цветная плохо читается на светлой панели.
- Убрать иконку из Dock (`LSUIElement`) — нельзя: вместе с ней пропадает и системное
  меню приложения, которое переведено в `menu.rs`.

## Открытые вопросы

Нет: три развилки (цветная иконка, клики, закрытие в трей) решены пользователем 2026-12-27;
клики пересмотрены в тот же день: оба открывают меню; пункты без имени приложения и
мигающая звезда на время хода добавлены по его просьбе.

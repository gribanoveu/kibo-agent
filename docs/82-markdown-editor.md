# Редактор заметок: выбор Milkdown (Crepe) и как его настраивать

Решение 2026-12-15. Сравнивали пять редакторов на демо-странице (одна и та же
заметка Markdown, по вкладке на редактор) и собирали их под окно приложения —
светлую и тёмную темы, `t()`-каталог, lucide-иконки, ленивую загрузку.
Демо-страница и зависимости из репозитория убраны; этот документ — то, что
осталось от сравнения: какой редактор выбран и как его правильно поставить.

## Решение

**Milkdown, сборка Crepe** (`@milkdown/crepe`, MIT, версия 7.x; движок —
ProseMirror + remark). Формат документа — сам Markdown: без конвертера и без
потерь на round-trip. Ставится одной зависимостью, даёт готовый интерфейс
(верхняя панель, ручки блоков, панель по выделению, таблицы, чеклисты, код на
CodeMirror, LaTeX) и принимает свои иконки и свои подписи.

Как он в итоге настроен (подробности ниже): верхняя панель включена и нарисована
иконками lucide приложения; слеш-меню выключено, ручки блоков остались; цвета,
шрифты и размеры — токенами приложения; чанк грузится лениво при первом открытии
вкладки.

## Что сравнили и почему не это

| Редактор | Движок, лицензия | Markdown | Чем не подошёл |
|---|---|---|---|
| **CodeMirror 6** (уже в приложении для файлов) | CM6, MIT | исходник, как есть | Это редактор исходника, не документов: нет модели блоков, ручек, панели. Остаётся как режим «исходник» и для правок агентом; строить поверх него WYSIWYG-блоки — свой проект (Obsidian-live-preview decoration'ами, готовой поддерживаемой библиотеки нет) |
| **MDXEditor** (`@mdxeditor/editor`, 4.x) | Lexical, MIT | вход/выход, lossy | Работает быстро, панель сверху есть, но её иконки не понравились; собственный UI мало подменяем (иконки свои подставить можно только частично), стиль чужой |
| **Editor.js** (`@editorjs/editorjs`, 2.31 + тулы) | свой, Apache-2.0 | нет: JSON блоков с инлайн-HTML | Формат не Markdown — нужен свой конвертер (две стороны: `**b**` ↔ `<b>`, списки, чеклист с `meta.checked`, таблица `withHeadings/content`, код с языком фенса, который тул кода не хранит); в `React.StrictMode` двойной монтаж ломает экземпляр (нужен отложенный на тик `new EditorJS`), подписи пунктов и попапов английские; иконки — свои SVG-строки в конфиге тулов |
| **BlockNote** (`@blocknote/{core,react,mantine}`, 0.58) | ProseMirror + TipTap, MPL-2.0 (пакеты `xl-*` — GPL-3.0 или коммерческая), React 19 — да | сам: `tryParseMarkdownToBlocks` / `blocksToMarkdownLossy`, с потерями | Ближе всего к Notion, но конвертация round-trip — своя и lossy (заметка нормализуется), тянет Mantine (288 кБ CSS чанка) и 754 кБ JS, иконки и тексты свои |

Смотрели и не стали брать: **Tiptap + `@tiptap/markdown`** (MIT; хранение — JSON,
Markdown как I/O, панель и стили писать самим — хороший вариант, если нужен
свой редактор с нуля и свои блоки), **Plate** (Slate, MIT, тяжёлый,
Slate-специфичный), **Lexical + `@lexical/markdown`** (MIT; на нём и сделан
MDXEditor — брать смысл только ради своих плагинов), **Toast UI Editor** (MIT,
WYSIWYG + вкладка исходника, но React-обёртка старая — peer `react ^17`),
**Vditor** (MIT, документация в основном китайская, своей React-обвязки нет),
**ByteMD**, **`@uiw/react-md-editor`**, **EasyMDE** (split-превью исходника, не
WYSIWYG).

Размеры чанков замеренных вариантов (JS / CSS, gzip): Milkdown 927/287 кБ +
82/16 кБ CSS; MDXEditor 644/205 кБ + 50/11 кБ CSS; BlockNote 754/228 кБ +
288/43 кБ CSS; Editor.js 357/95 кБ. Все — ленивые, грузятся при открытии вкладки.

## Установка

```bash
bun add @milkdown/crepe
```

`react-dom/server` (`renderToStaticMarkup`) уже есть в `react-dom` приложения —
нужен только для превращения lucide-иконок в SVG-строки для Crepe.

## Настройка: что важно знать и что за этим стоит

### 1. Два CSS-файла, а не один

`@milkdown/crepe/theme/classic.css` — это **только переменные цветов**
(`--crepe-color-*`, шрифты, тени, 1 кБ). Структурные стили лежат отдельно в
`@milkdown/crepe/theme/common/style.css` (импортирует `prosemirror.css` из
`@milkdown/kit`, `top-bar.css`, `toolbar.css`, `block-edit.css` и прочее).
Если импортировать только `classic.css`, редактор рисуется без вёрстки — в
сборке CSS-чанк выходит 0,94 кБ вместо 82 кБ. Импортировать оба:

```ts
import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/classic.css";
```

### 2. Верхняя панель включается флагом, иконки подменяются

`CrepeFeature.TopBar` по умолчанию выключен. Включённый, он даёт sticky-полосу
над заметкой: переключатель абзац/заголовок, bold/italic/strike/code, списки
(bullet/ordered/task), ссылка/картинка/таблица, блок кода/формула,
цитата/разделитель. Его конфиг (`TopBarFeatureConfig`) принимает SVG-строки
иконок и `headingOptions`.

Родные иконки Crepe — сплошные (заливка); иконки lucide — штриховые. Иконка
делается строкой через `renderToStaticMarkup`:

```ts
import { renderToStaticMarkup } from "react-dom/server";
import { Bold, Italic, Strikethrough, Code, Link as LinkIcon, Image as ImageIcon,
         Table2, SquareCode, Sigma, TextQuote, Minus, List, ListOrdered,
         ListChecks, ChevronDown, Plus, GripVertical, type LucideIcon } from "lucide-react";

const icon = (Icon: LucideIcon): string =>
  renderToStaticMarkup(<Icon size={18} strokeWidth={1.8} aria-hidden="true" />);

const ICONS = {
  boldIcon: icon(Bold), italicIcon: icon(Italic), strikethroughIcon: icon(Strikethrough),
  codeIcon: icon(Code), linkIcon: icon(LinkIcon), imageIcon: icon(ImageIcon),
  tableIcon: icon(Table2), codeBlockIcon: icon(SquareCode), mathIcon: icon(Sigma),
  quoteIcon: icon(TextQuote), hrIcon: icon(Minus),
  bulletListIcon: icon(List), orderedListIcon: icon(ListOrdered), taskListIcon: icon(ListChecks),
  chevronDownIcon: icon(ChevronDown),
};
```

### 3. Подписи заголовков — из каталога `t()`

```ts
[CrepeFeature.TopBar]: {
  ...ICONS,
  headingOptions: [
    { label: t("ui.…paragraph"), level: null },
    { label: t("ui.…h1"), level: 1 },
    { label: t("ui.…h2"), level: 2 },
    { label: t("ui.…h3"), level: 3 },
  ],
},
```

Каждый ключ — в `en.json` и `ru.json`. Остальные подписи Crepe (группы
верхней панели, подсказки слэш-меню и панели по выделению) приходят из пакета
по-английски; у кнопок верхней панели нет `aria-label`/`title` — это разметка
Crepe, чтобы получить своё, панель надо рисовать самим (тогда теряется готовая).

### 4. Слеш-меню выключается пустыми группами

Слеш-меню и ручки блоков — одна фича `CrepeFeature.BlockEdit`, отдельного
флага «только меню» нет. Меню живёт на `buildMenu`: `builder.clear()` оставляет
его без пунктов, а `getGroups` возвращает `size: 0` — в ветке с собственным
`renderMenu` Crepe тогда сам прячет меню и не монтирует компонент с обработкой
Enter/стрелок:

```ts
[CrepeFeature.BlockEdit]: {
  handleAddIcon: icon(Plus),
  handleDragIcon: icon(GripVertical),
  buildMenu: (builder) => { builder.clear(); },
  renderMenu: () => ({ update: () => {}, destroy: () => {} }),
},
```

С `renderMenu` без этого `buildMenu` было бы хуже: компонент меню монтируется
и перехватывает Enter, когда абзац начинается с `/`. Проверено в Chromium:
`/` в начале строки остаётся слэшем, `.milkdown-slash-menu` с
`data-show="false"`, Enter создаёт новый абзац, ручки блоков на месте. Если
слеш-меню нужно, оставляют только `buildMenu: b => b.clear()` нельзя —
достаточно не передавать оба ключа (или наполнить `buildMenu` своими
группами с иконками и подписями).

### 5. Жизненный цикл в React и StrictMode

Создание редактора асинхронное (`await crepe.create()`), а StrictMode монтирует
эффект, сразу чистит и монтирует снова. Экземпляр создаётся один на монтаж,
уничтожается только если успел создаться (у Crepe это безопасно; у Editor.js —
нет: там нужен `setTimeout(…, 0)` до `new EditorJS`):

```tsx
useEffect(() => {
  const root = host.current;
  if (!root) return;
  const crepe = new Crepe({ root, defaultValue: text, ...crepeConfig() });
  crepe.on((listener) => listener.markdownUpdated((_ctx, markdown) => latest.current(markdown)));
  let created = false;
  let dead = false;
  void crepe.create().then(
    () => { created = true; if (dead) void crepe.destroy(); },
    (e) => { if (!dead) setFailed(errorText(e)); },
  );
  return () => { dead = true; if (created) void crepe.destroy(); };
}, []);
```

- заметка входит через `defaultValue` при создании; наружу каждый шаг уходит
  `markdownUpdated` → состояние страницы;
- заметка меняется только перемонтированием (`key` на компоненте): у Crepe
  есть `getMarkdown()`/`setMarkdown()`, но перемонтирование проще и не
  расходится с остальным состоянием;
- `latest.current` (ref на `onChange`) — чтобы обработчик не держал старую
  функцию;
- ошибка `create()` ловится и показывается через `errorText` (и `t()`), а не
  текстом из компонента;
- модуль импортируется через `React.lazy`, так что вес редактора — только при
  первом открытии страницы (`EditorLab*` — это делало демо; в настоящей
  странице так же: `lazy(() => import("./MilkdownPane"))`).

Сносить редактор надо в cleanup (иначе в StrictMode останутся два экземпляра на
одном `root`).

### 6. Тема: переменные Crepe — токены приложения

`classic.css` задаёт светлую палитру; в тёмной теме её надо заменить. Вместо
двух наборов просто подставляют токены пункта меню `src/styles/tokens.css` —
они сами меняются с `data-scheme`:

```css
.milkdown {
  --crepe-color-background: var(--bg-panel);
  --crepe-color-on-background: var(--text);
  --crepe-color-surface: var(--bg-panel-soft);          /* верхняя панель, попапы */
  --crepe-color-surface-low: var(--bg-panel-soft);
  --crepe-color-on-surface: var(--text);
  --crepe-color-on-surface-variant: var(--text-dim);
  --crepe-color-outline: var(--border);
  --crepe-color-primary: var(--accent);                 /* активные пункты */
  --crepe-color-secondary: var(--bg-bubble);
  --crepe-color-on-secondary: var(--text);
  --crepe-color-inverse: var(--bg-hover);
  --crepe-color-on-inverse: var(--text);
  --crepe-color-inline-code: var(--red);
  --crepe-color-error: var(--red);
  --crepe-color-hover: var(--bg-hover);
  --crepe-color-selected: var(--bg-active);
  --crepe-color-inline-area: var(--bg-bubble);
  --crepe-base-font-size: var(--fs-lg);
  --crepe-font-default: var(--font-ui);
  --crepe-font-title: var(--font-ui);
  --crepe-font-code: var(--font-mono);
  --crepe-shadow-1: var(--shadow-tip);
  --crepe-shadow-2: var(--shadow-popover);
}
```

Ещё три правки поверх родных стилей (селекторы длиннее родных, чтобы порядок
CSS-чанков не решал):

- поля страницы Crepe — `60px 120px` под широкую страницу; под панель:
  `.milkdown .ProseMirror { padding: 20px 28px 72px; }`, а прокруткой сделать
  контейнер вокруг (`.milkdown` — flex-колонка, `min-height: 100%`, чтобы
  верхняя панель `position: sticky` липла к верху панели);
- родные стили заливают иконки: `svg { fill: var(--crepe-color-outline) }`.
  Для штриховых lucide: `fill: none; stroke: currentColor; width: 18px;
  height: 18px; color: var(--text-dim)` для `.top-bar-item svg`,
  `.toolbar-item svg`, `.operation-item svg` (ручки), у активных —
  `color: var(--accent)`, у шеврона — `stroke: var(--text-dim)`;
- `--font-*`/`--fs-*` — токены шрифтов приложения (в CSS приложения
  `font-size: Npx` писать нельзя, только `var(--fs-*)`).

### 7. Тесты в happy-dom

ProseMirror и Vue-компоненты Crepe в happy-dom рендерятся (ждать
`.milkdown .ProseMirror` и `.milkdown-top-bar` в `waitFor`). Одна особенность:
DOMPurify в happy-dom отдаёт внутренности SVG без внешнего `<svg>`, поэтому
иконку проверять как `bar.querySelector(".top-bar-item .milkdown-icon")?.children.length`,
а не как `.top-bar-item svg` с классом `lucide` (в Chromium `<svg>` на месте,
проверено: 14 иконок, `fill: none`, 18×18). Подпись заголовка в тесте —
английская локаль (“Text”).

## Что проверить при переносе в настоящую страницу

- Хранение: заметка — Markdown в файле/папке; `markdownUpdated` даёт текст,
  сохранение — по debounce или по blur, как решит страница.
- Режим «исходник» на CodeMirror 6 рядом (уже есть `CodeEditor` с
  `language="markdown"`).
- Свои иконки и подписи покрывают всё, что нужно пользователю; если понадобятся
  русские группы верхней панели — рисовать панель самим или патчить Crepe.
- Агент: если модель будет править заметку, отдавать/принимать Markdown
  (у Milkdown он нативный), а не JSON блоков.
- `bun run tsc --noEmit`, `bun test`, `bun run build`: CSS-чанк с
  `common/style.css` должен быть ~80 кБ, а не ~1 кБ.

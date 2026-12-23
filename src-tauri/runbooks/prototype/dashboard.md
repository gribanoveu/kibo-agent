# Dashboard

When: an admin panel, console or analytics dashboard where people read numbers and act on rows of data

## Structure

- One working area, not a landing page: a fixed rail (48–64px of icons or a 200–240px sidebar with the product's name), a top bar with the view's title, a date range and one primary action, then the content.
- The first row answers the one question the screen exists for: three or four KPI tiles, each a label, one number at 32–44px with tabular digits, a delta with an arrow and a unit. No hero, no illustration, no slogan.
- Below, the evidence: one chart or table wide enough to read — a line for a trend over time, bars per category — then the newest rows of what changed. A second column holds filters and a short "needs attention" list.
- Every row speaks the operator's language: a name, a status as a word beside its colour, a count, a timestamp. Loading (skeleton rows of the same height), empty and error states are written out where they appear.
- Charts come from `react-chartjs-2` over the bundled `chart.js`: a line for a trend, vertical bars for categories, horizontal bars for rankings; faint gridlines passed from `theme.css`, one accent series, the rest in neutral strokes. A tile's sparkline is a few lines of SVG.

## Type and tokens

- Two or three surface steps only — page, panel, raised row or popover: quiet, as Linear's; no decorative gradient behind routine UI, no card where a row would do. A panel earns a hairline border, not a shadow.
- Density comes from rhythm, not small type: rows 36–44px tall, cells padded 12–16px, view titles 24–28px, body 16px at 1.5 line-height, labels 12–13px uppercase with tracking. The working column stretches; the frame is fixed at 1440 wide, so filters stay in a rail or a compact row rather than a breakpoint.
- One accent for the active tab, the primary action and the one series that matters; good and bad colours stay muted and always carry a word or an icon. Numbers align right in `font-jetbrains-mono`, a monospace that also takes ids and timestamps.
- Type: a calm sans for the interface — `font-manrope`, `font-onest` or `font-rubik`, unless your direction names its pair — and a mono for figures. A display serif is noise here; keep it for the guide `pitch-deck` and the guide `landing`.

## Motion

- Motion stays functional and small: 120–180ms ease-out on hover, row expand and tab switch, a 150–250ms skeleton-to-data fade as a CSS `@keyframes` in `@theme`. `motion/react-sync` only where a panel opens (`layout`) or rows reorder, under `motion-reduce:`. Nothing pulses unless it is loading.

## Don'ts

- A row of four marketing cards with big gradient icons and captions that explain nothing.
- A pie chart of five categories, a rainbow palette, two accents, or a chart with no axis labels and no units.
- A table that cannot be read at 1440 wide, and filters that reset on refresh.

## Checklist

- The first row answers the screen's one question; the title names the view, not the product.
- Every number has a unit and a period; every status has a word; every control has hover, focus-visible, active and disabled states.
- One accent, two or three surface steps, no decoration behind the data; every chart reads in the page's own tokens.
- At 1440 wide the page has no horizontal scroll and a wide table scrolls inside its own box.

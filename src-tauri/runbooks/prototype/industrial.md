# Industrial

When: a tool, plant, logistics or hardware product — technical, measured and built like a panel: industrial, condensed caps, utility accent, spec tables

## Structure

- Hero: a measured panel grid at 1440 wide — a dense caps header with a thin rule and a working mono line (`v2.4 · last built 14:32`, a real state of this build, not sales numbers), the headline in one cell, a schematic product from `assets/` or drawn SVG with callout labels straight-on beside a spec table. Gutters 8 or 16px; the width is fixed, so no breakpoint will run.
- Tables and spec lists are first-class: label left, value right, hairline rows 36–44px tall, no zebra stripes; tick marks from CSS borders or SVG, dimensions annotated in mono.
- The primary action is a plain square-cornered button in the utility accent, placed where a hand would reach. Empty, loading and error states are written as rows, with real units and no invented serial numbers.

## Type and tokens

- Condensed display against a technical face: `font-oswald` for headlines at 56–96px in caps with tight tracking; `font-jetbrains-mono` for labels, numbers, annotations and body at 16px minimum and 1.5 line-height, labels 12–14px uppercase — `--font-display` and `--font-body` in `theme.css`.
- Palette in `theme.css`: `--color-paper: oklch(0.9 0 0)` pale concrete, `--color-ink: oklch(0.2 0 0)` dark steel, `--color-accent: oklch(0.68 0.2 45)` safety orange. The accent marks the action, one status and warnings; rules at 20% ink; never an orange background fill.
- Flat corners 0–2px, 1px rules, 2px square focus rings in the accent; contrast 4.5:1 for text, 3:1 for large numerals and icons.

## Motion

- Mechanical and brief: states snap in 150–200ms linear or short ease-out; a value may tick with `steps`, a progress bar advances in segments. Hover shifts a row one surface step and underlines its label.
- `motion/react-sync` only for a drawer that slides (`layout`/`AnimatePresence`) or a dragged handle; no bounce, no floating, no idle loops. Everything yields under `motion-reduce:` to instant state changes.

## Don'ts

- Hazard stripes on everything, every element the same orange, a technical face for body at 13px.
- Fake gauges, fake serial numbers or a progress ring with no data behind it; soft shadows, pills or glassmorphism.

## Checklist

- The grid measures what it says: tables stay in their boxes, no horizontal scroll at 1440 wide, every number has a unit.
- Pale concrete, dark steel and safety orange; Oswald against JetBrains Mono; flat corners and square focus rings.

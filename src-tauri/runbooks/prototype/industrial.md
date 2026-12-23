# Industrial

When: the brief calls for an industrial look — condensed caps, utility accents, exposed measurement-like grids and a machine-shop directness

## Structure

- Built like a panel: a dense header with the name in caps, a thin rule, a working line under it in small mono (`v2.4 · last built 14:32` — a real state of this build, not a row of sales numbers), then the content in a measured grid. The web frame is 1440 wide, so the grid is fixed columns with gutters of 8 or 16px, and the width being fixed means no breakpoint will run.
- Repeat small units: labels in caps, tick marks drawn with CSS borders or SVG, part numbers and dimensions as monospaced annotations. A product is shown like a schematic — straight-on, labelled, with callout lines, from `assets/` when the user has pictures.
- Tables and spec lists are first-class: label on the left, value on the right, hairline rows 36–44px tall, no zebra stripes. The primary action is a plain, square-cornered button in the utility accent, placed where a hand would reach.
- Real data and states: no invented serial numbers; empty, loading and error rows are written as rows, not as an illustration.

## Type and tokens

- Condensed display against a technical face for everything else: `font-oswald` for headlines at 56–96px in caps with tight tracking; labels, numbers, annotations and body in `font-jetbrains-mono` at 16px minimum and 1.5 line-height (labels 12–14px uppercase). Two families exactly, declared as `--font-display` and `--font-body`.
- Concrete and steel with one safety signal: a pale concrete surface, dark ink, neutral rules at 15–25% ink, and one `--color-accent` — safety orange, signal yellow or oxide red — for the action, one status and warning marks only; never as a large background fill.
- Flat corners (0–2px), 1px rules and hard 2px focus rings in the accent; hover changes the surface step or the rule, not the shape. Contrast 4.5:1 for text, 3:1 for large numerals and icons.

## Motion

- Mechanical and brief: states snap in 150–200ms with linear or short ease-out; a value change may tick down (CSS `--animate-*` with `steps`), a progress bar advances in segments rather than on a smooth spring. Hover shifts a row one step of surface colour and underlines its label.
- `motion/react-sync` only for a drawer that slides (`layout`/`AnimatePresence`) or a dragged handle; no bounce, no floating, no idle loops except a real loading indicator. All of it yields under `motion-reduce:` to instant state changes.

## Don'ts

- Hazard stripes as decoration on everything; every element the same orange; a technical face for body copy at 13px.
- Fake gauges, fake serial numbers or a progress ring with no data behind it.
- Soft shadows, rounded pills, glassmorphism or a playful mascot in a plant-floor design.

## Checklist

- The grid measures what it says and reads at 1440 wide with no horizontal scroll; tables stay inside their own boxes.
- Two families (a condensed display and one mono for labels, numbers and body), one utility accent on actions and warnings, flat corners, visible square focus rings.
- Every control has hover, focus-visible, active and disabled states; numbers carry units and real values; states and copy are real and in the user's language.
- Motion is brief and mechanical, respects reduced motion, and nothing reaches the network.

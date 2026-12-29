# Retro-futuristic

When: a product or event with a space-age, arcade or 70s–80s promise — a game, a hardware launch or a retro brand: retro-futuristic, phosphor glow, orbit motifs

## Structure

- Hero: a full-bleed poster — a giant centred headline in wide caps over an SVG orbit ring or perspective grid, a chrome-gradient sun-disc band or horizon line behind it, one object or product screen floating in front, a chrome rule under the headline. The hero fills the first screen at 1440 wide like a movie title card.
- Motifs repeat twice at most across the page: a starburst of SVG lines, a ringed planet, a dashed trajectory between sections, a mono readout. Sections step between a deep-space band and a paper band like scene changes.
- A control-panel block carries the content: a knob, a toggle or a launch button with real state; then a numbered list of three to five systems with real values. Empty, loading and error states are readouts with honest copy, never a fake countdown.

## Type and tokens

- Wide display against a terminal mono: `font-unbounded` for headlines at 56–96px with wide tracking, `font-jetbrains-mono` for labels, coordinates, readouts and body at 16px minimum at 1.5 line-height — `--font-display` and `--font-body` in `theme.css`.
- Palette in `theme.css`: `--color-paper: oklch(0.17 0.04 265)` deep space navy, `--color-panel: oklch(0.22 0.04 265)` raised panel, `--color-ink: oklch(0.96 0.02 195)` starlight, `--color-accent: oklch(0.82 0.17 80)` phosphor amber. Glow is a small `box-shadow` or SVG filter on one element, never on body text; chrome is a sharp-banded gradient on a numeral or rule only.
- Panels use 8–12px radius and 1px luminous borders; grid pattern from CSS `background-image` with `color-mix` of the accent at low opacity; body copy on a calm panel holds 4.5:1.

## Motion

- Lights coming on: a staggered entrance where headline letters or blocks fade and rise 8–12px with `animation-delay` per item — CSS `--animate-*` keyframes, 400–700ms; a scan line sweeps the hero once; a pilot light blinks only while something really loads.
- `motion/react-sync` for a switch that flips with `layout` or a panel that leaves with `AnimatePresence`; `useScroll` may tilt the orbit ring. No strobe, no pulsing glow beside text; everything drops under `motion-reduce:` to a plain fade.

## Don'ts

- Every neon colour at once on black, glow under a paragraph, the generic purple synthwave sun.
- Pixel faces for body, fake Latin or fake coordinates; a blinking cursor or a visualizer with no data behind it.

## Checklist

- One poster hero with a headline, one claim and one action; motifs repeat twice at most at 1440 wide.
- Deep space navy, starlight and amber; Unbounded against JetBrains Mono; glow only on live values, body at 4.5:1.

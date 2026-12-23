# Minimal

When: a single product, number or idea sold on calm and focus — a quiet studio, a simple tool or a premium object: minimal, one face, lots of space

## Structure

- Hero: one focal element in a 720px column centred in the 1440 frame — a single headline at 56–88px, one supporting line and one action, 96–128px of space around them, nothing beside. Depth is one quiet wash: a soft paper-to-paper gradient or grain as inline SVG at low opacity, never a flat bare fill.
- Quiet chapters: each section states one fact in at most two lines, separated by 96–128px of space and an optional 1px hairline. No boxes, no coloured panels behind text, no icons unless they replace a word.
- Navigation is one row of three or four words; one ink-filled primary button and one quiet text link, form fields with a bottom rule. Empty, loading and error states are one calm sentence with one action; copy is the user's own words.
- The guide `dashboard` or `ecommerce` owns that content when the brief is an app or a shop; here the page stays one idea.

## Type and tokens

- One family, two weights: `font-manrope` for everything — headline 56–88px in light weight at line-height 1.1–1.3, body 17–19px at 1.55, labels 13px uppercase with wide tracking. No second family; `--font-body` in `theme.css` is enough.
- Palette in `theme.css`: `--color-paper: oklch(0.98 0 0)` near-white, `--color-ink: oklch(0.18 0 0)` ink, `--color-accent: oklch(0.52 0.16 145)` deep green used once per screen — a link underline, the active nav mark, one dot or the button.
- Hairlines at 12% ink, radius 0–6px, no shadows except the hero's wash; whitespace is a colour — do not fill it. Ink on paper at 15:1 or more, secondary text no lighter than 4.5:1.

## Motion

- A slow breath: content fades in with an 8px rise, 400–600ms as a CSS `--animate-*` keyframe; the one movement is a hairline that draws or a number that counts once to its value. Hover is a 150–200ms colour change; nothing scales or bounces.
- `motion/react-sync` only when a sheet opens or a list reorders with `layout`, eased slowly; nothing loops, and everything yields under `motion-reduce:` to a plain appearance.

## Don'ts

- So little that hierarchy is gone: a wall of grey lines with no title and no action.
- Five shades of grey, a drop shadow under the button, eleven pills before one real headline.

## Checklist

- One focal element and one action on the first screen with 96px or more of space around them at 1440 wide.
- Manrope only; near-white, ink and one deep green use per screen; body 17px or more at 4.5:1, hairlines instead of cards.

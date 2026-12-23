# Minimal

When: the brief calls for a minimal look — almost nothing on the page, one type face and one accent, with space doing the work

## Structure

- One element carries the screen: a single headline, a single product or a single number, with 64–128px of space around it. The web frame is 1440 wide; a 720px content column centred with generous margins is the whole composition.
- A sequence of quiet chapters: each section states one fact in at most two lines, separated by 96–128px of space and an optional hairline rule. No boxes, no coloured panels behind text, no icons unless they replace a word.
- Controls are few and honest: one primary button (ink filled, square or small radius), one quiet text link beside it, form fields with a bottom rule. Navigation is a single row of three or four words.
- Empty, loading and error states are one calm sentence with one action. Copy is sparse but real — every word is the user's own; nothing is placeholder text.

## Type and tokens

- One family, two weights: `font-manrope`, `font-onest` or `font-rubik` for everything; a serif (`font-playfair-display`) only when the brief's voice wants it as the single family. Headline 56–88px in light or regular weight, line-height 1.1–1.3; body 17–19px at 1.55; labels 13px uppercase with wide tracking.
- Paper, ink and a single accent used once per screen — a link underline, the active navigation mark, one dot or the primary button — declared as `--color-paper`, `--color-ink`, `--color-accent` in `theme.css`. Whitespace is a colour: do not fill it.
- Surface steps are nearly invisible: hairlines at 10–15% ink, radius 0–6px, no shadows except the hero's one depth — a very soft paper-to-paper gradient or a grain layer drawn as inline SVG at low opacity, as `prompt.md` asks of every hero. Contrast is what matters — ink on paper at 15:1 or more, muted secondary no lighter than 4.5:1 for body.

## Motion

- Motion is a slow breath: content fades in with an 8px rise, 400–600ms as a CSS `--animate-*` keyframe; the one movement on the page is a hairline that draws or a number that counts once to its value. Hover is a 150–200ms colour change; nothing scales or bounces.
- `motion/react-sync` only when a sheet opens or a list reorders with `layout`, eased slowly; nothing loops, and every animation yields under `motion-reduce:` or `useReducedMotion()` to a plain appearance.

## Don'ts

- Removing so much that hierarchy is gone: a wall of identical grey lines with no title and no action.
- Five shades of grey, a soft shadow under the button, eleven pills in a row before one real headline.
- A dashboard's table or a shop's catalogue crammed in; the guide `dashboard` or `ecommerce` owns that content when the brief needs it.

## Checklist

- The first screen has one clear focal element and one action, with real space around them at 1440 wide.
- One family, paper, ink and one accent used once; body at 17px or more and 4.5:1 contrast; lines and space instead of cards and shadows.
- Every control has hover, focus-visible, active and disabled states; labels are plain verbs; empty, loading and error states are written.
- Motion is a single fade and respects reduced motion; nothing reaches the network; pictures come from `assets/` when used at all.

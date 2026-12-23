# Brutalist

When: a raw, plain-spoken page that shows its grid — a studio, a manifesto or an event with stark black-on-white type: brutalist, oversized, rules visible

## Structure

- Hero: the full 1440-wide frame cut into unequal grid cells by 2px black rules — a headline at 96–160px cropped at the frame edge in one cell, navigation and metadata in a narrow sidebar cell, one cell reversed black or filled with the accent. No hero photo; the grid is the depth.
- Content is direct: the page says what it is in its first line and what to do in a square button or underlined link. Lists are numbered with rules, not icons; every block keeps 16–24px padding off its rule.
- One section may break the grid with a full-bleed accent block or a reversed panel; everything else obeys the same lines. Empty and error states say plainly what happened.
- Real copy in the user's voice, abbreviated where a word will do — no marketing softening.

## Type and tokens

- One display and one plain face: `font-unbounded` for headlines at 96–160px with tight leading and tracking; `font-onest` for body, labels and metadata — labels 12–14px uppercase, body 16px or more at 1.5–1.7 — `--font-display` and `--font-body` in `theme.css`.
- Palette in `theme.css`: `--color-paper: oklch(0.98 0 0)` white, `--color-ink: oklch(0.12 0 0)` black, `--color-accent: oklch(0.88 0.21 96)` acid yellow. No gradients, no radius: square corners, 2px rules, 2px ink focus outlines.
- Hit areas 44×44px or more; a button presses down 1–2px on active; body and headlines never overlap.

## Motion

- Almost none on purpose: hover flips colour in 150–180ms, links underline. Entrance is a hard cut, or a 12px slide as a CSS `--animate-*` keyframe, 400–500ms with `steps(2)`.
- No eased brand curves, no hover lift; `motion/react-sync` only as an `AnimatePresence` short fade for a dialog. Everything yields under `motion-reduce:`.

## Don'ts

- Brutalist mistaken for broken: overlapping unreadable text, a blinking cursor, a hover that hides the way out.
- A polished landing with one monospace label and the word "brutalist" in the copy; more than two families, rounded pills, emoji icons.

## Checklist

- The grid is visible and the headline is cropped on purpose at 1440 wide; nothing overlaps illegibly.
- White, black and acid yellow only; Unbounded against Onest; square corners, 2px rules, visible focus outlines.

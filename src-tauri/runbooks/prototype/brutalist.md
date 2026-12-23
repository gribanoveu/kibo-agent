# Brutalist

When: the brief calls for a brutalist look — raw grids, stark black on white, oversized type and plain honesty about what a web page is

## Structure

- Structure is visible: a strict grid of columns and rows drawn with 1–2px black rules, cells of unequal size, a sidebar carrying navigation as plain text. The grid is the ornament and the hero's depth — show it rather than decorate around it; no gradient or blur is needed.
- Type is the image: headlines at 96–160px on a web frame, cropped at an edge or broken across lines on purpose (tight leading and tracking); labels and metadata sit in the second family at 12–14px uppercase. No hero photo is needed; if the user has one, put it raw beside the type.
- Content is direct: the page says what it is in its first line and what to do in a real button or underlined link. Lists are lists — numbers and rules, no icons for their own sake. Empty and error states say plainly what happened.
- One section may break the grid with a full-bleed colour block or a reversed black panel; the rest obeys.

## Type and tokens

- A grotesque or condensed display for the headline — `font-unbounded`, `font-oswald` or `font-bricolage-grotesque` (`font-bricolage-grotesque` is Latin only; Russian headlines take `font-unbounded` or `font-oswald`) — and one plain face for everything else: `font-jetbrains-mono` for the labellish look, or `font-onest` / `font-manrope` with labels and body in that same face. Two families at most, no serif softness.
- Two colours and one signal accent: paper white, ink black and `--color-accent` (a red or acid block, a marker behind one word) in `theme.css` — no gradients, no rounded corners; a rule and an ink token carry the rest.
- Body at least 16px at 1.5–1.7 line-height; hit areas at least 44×44px; focus outlines visible and square. Dense by design, but each block has padding that keeps it off the rule.

## Motion

- Almost none on purpose: hover flips colour in 150–180ms, a button presses down 1–2px, a link underlines. An entrance can be a hard cut — content appears, or slides in 12px as a CSS `--animate-*` keyframe of 400–500ms with `steps(2)` if the direction wants a raw edge.
- No eased brand-like curves, no hover lift, no layout springs; if a dialog must open, `AnimatePresence` from `motion/react-sync` with a short fade is the most it gets. Everything yields under `motion-reduce:` or `useReducedMotion()`.

## Don'ts

- Thinking brutalist means broken: overlapping unreadable text, a blinking cursor recreated, a hover that hides the way out.
- A polished SaaS landing with one monospace label and the word "brutalist" in the copy.
- More than two type faces, rainbow highlights, rounded pill buttons, or an emoji as an icon — icons come from `lucide-react` at one size, used sparingly.

## Checklist

- The grid is visible and does what it says; the headline is the anchor at 1440 wide with no horizontal scroll.
- Two colours plus one signal accent, two families, square corners and visible focus rings; body 16px or more at 4.5:1 contrast.
- Every control has hover, focus-visible, active and disabled states; every link goes somewhere real (`data-goto` on web or mobile frames to an existing id).
- Copy is blunt, real and in the user's language; nothing reaches the network; motion respects reduced motion.

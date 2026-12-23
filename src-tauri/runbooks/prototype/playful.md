# Playful

When: the brief calls for a playful look — rounded shapes, candy colour, bouncy type and friendly illustrations that make the product feel like a toy

## Structure

- Shape has a voice: large corner radii (`--radius-card: 24px` in `theme.css`), blobs and wobbly dividers drawn as SVG, stickers and badges tilted 3–6 degrees. One big friendly hero with a character or an illustrated object from inline SVG or `assets/`, then alternating blocks that zigzag left and right.
- Each block is one game: a big number with a mascot, a two-choice picker, a short quiz-like list. Buttons are chunky — 48–56px tall, rounded-full, a clear label in the active voice ("Start the tour", "Pick a pizza").
- Cards are allowed here because the whole block is clickable — rounded, coloured, with one thick border and a hard offset shadow (4px 4px 0 in ink), never a soft blurred shadow on everything. Keep one clear reading path through the fun.
- Real copy in the user's voice: playful means warm and plain, not baby talk or exclamation marks everywhere; the states — empty, loading, error — get a small doodle and a way out.

## Type and tokens

- A rounded or quirky display — `font-rubik`, `font-bricolage-grotesque` (`font-bricolage-grotesque` is Latin only; for Russian copy use `font-rubik` or `font-unbounded`) — paired with a friendly body face, `font-rubik` or `font-manrope`; `font-caveat` may take the display's place for a handwritten label, never for body — two families either way. Headline 56–88px with a slight rotation, body 16–18px at 1.5 line-height.
- A small candy palette in `theme.css`: one bright accent plus a pastel surface and a deep ink for text; every bright fill carries dark ink text or white text that meets 4.5:1. Use colour in blocks, not everywhere — paper and ink stay the base.
- Labels 13–14px, buttons 16–17px in a heavier weight; icons from `lucide-react` at one size with round stroke ends, plus a few hand-drawn SVG doodles.

## Motion

- Bounce where it shows the action: buttons squash to 0.96 on press and spring back in 180–250ms; cards tilt into hover by 2 degrees in the same 180–250ms; a stagger entrance where items pop in one by one (400–500ms `--animate-pop` keyframes with `animation-delay` steps of 60–80ms).
- `motion/react-sync` for drag, `layout` for a list that reorders, and `AnimatePresence` for a sticker that celebrates a done step — one celebration per screen, not confetti everywhere. Nothing loops beside content; everything yields under `motion-reduce:` or `useReducedMotion()` to a plain fade.

## Don'ts

- Comic Sans or any unbundled face, emoji as interface icons, rainbow gradients on every card.
- Low-contrast pastel text on pastel, or a playful page that hides its call to action behind six jokes.
- Bouncing animation on every element, or a spinner that keeps going once the content has loaded.

## Checklist

- One character, one bright accent and one clear action per screen; the fun never blocks the reading path at 1440 wide.
- Two families — a handwritten `font-caveat` takes the display's place, never adds a third — rounded shapes on purpose, text at 4.5:1 against its surface.
- Every control has hover, focus-visible, active and disabled states, 48px tall on mobile; copy is real and in the user's language.
- Motion is one celebration at a time and respects reduced motion; nothing reaches the network.

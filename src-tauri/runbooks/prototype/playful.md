# Playful

When: a consumer product or a kids' app that should feel like a toy — warm, round, illustrated, with a bit of bounce: playful, candy colour, rounded shapes

## Structure

- Hero: a zigzag split — a big friendly headline at 56–88px tilted 2–3°, one character or object drawn as inline SVG (or a photo from `assets/`) tilted the other way, a chunky 48–56px pill button overlapping the visual edge. Shape has a voice: 24px radii, blobs and wobbly SVG dividers.
- Blocks alternate left and right and each is one small game: a big number with a mascot, a two-choice picker, a short quiz-like list. Cards are fine here because the whole block is clickable — one thick ink border, hard offset shadow `4px 4px 0` in ink, never a soft blurred shadow.
- Real copy in the user's voice — warm and plain, no baby talk; empty, loading and error states get a small doodle and a way out. Keep one reading path through the fun; the guide `landing` owns the selling order when the page must sell.

## Type and tokens

- A rounded display and a friendly body: `font-rubik` for headlines at 56–88px and buttons, `font-manrope` for body at 16–18px and 1.5 line-height; `font-caveat` may replace the display for a handwritten label, never body — two families either way, `--font-display` and `--font-body` in `theme.css`.
- Palette in `theme.css`: `--color-paper: oklch(0.97 0.03 95)` cream, `--color-ink: oklch(0.25 0.05 280)` deep violet, `--color-accent: oklch(0.72 0.19 30)` coral, `--color-mint: oklch(0.9 0.09 150)` as a surface block. Bright fills carry dark ink text at 4.5:1; paper and ink stay the base.
- Labels 13–14px, buttons 16–17px heavier weight; icons from `lucide-react` at one size with round ends, plus two or three SVG doodles.

## Motion

- Bounce only where it shows the action: buttons squash to 0.96 and spring back in 180–250ms, cards tilt 2° on hover; a stagger entrance where items pop in one by one — 400–500ms `--animate-pop` keyframes with 60–80ms `animation-delay`.
- `motion/react-sync` for drag and `AnimatePresence` for a single sticker that celebrates a done step; nothing loops beside content, and everything yields under `motion-reduce:` to a plain fade.

## Don'ts

- Comic Sans or any unbundled face, emoji icons, rainbow gradients on every card.
- Pastel text on pastel, or a call to action hidden behind six jokes; bouncing on every element.

## Checklist

- One character, one coral accent and one clear action per screen; the fun never blocks the reading path at 1440 wide.
- Cream, deep violet, coral and mint blocks; Rubik against Manrope; hard offset shadows, text at 4.5:1.

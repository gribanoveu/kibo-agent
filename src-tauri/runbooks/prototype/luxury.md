# Luxury

When: the brief calls for a luxury look — quiet space, a high-contrast serif, a restrained metallic or ink accent and one object treated with care

## Structure

- Fewer pieces, larger: one hero image or object from `assets/` or a carefully drawn SVG, a headline that is a whisper rather than a shout, a single action. A web frame at 1440 wide gets 96–160px of margin on both sides; content sits on a calm vertical rhythm.
- The object is the anchor: a product photo, a watch face, a bottle, a hotel room — one per screen, given room and a soft shadow or a reflection drawn as an SVG gradient, never a floating card in a grid of cards.
- Sections are chapters: a statement, the detail of the craft (two or three lines with a small icon or numeral), a single quote or provenance line in italic, a closing invitation. No features grid, no badge row, no pricing table unless the brief is a shop (then the guide `ecommerce` governs the catalogue and basket).
- Real copy in a considered voice: the name, the material, the place, the number. The action is one label ("Request a fitting", "Reserve"), not a stack of competing buttons.

## Type and tokens

- A high-contrast serif for display — `font-playfair-display` (or `font-fraunces` where Latin-only copy is fine; it is Latin only) — with a light, wide-tracked sans for body: `font-manrope` or `font-onest`. Headline 64–96px in regular or light weight; body 16–18px at 1.6 line-height; captions 13–14px with wide tracking.
- Warm paper, deep ink and one restrained accent — champagne, bronze or oxblood as `--color-accent`, declared in `theme.css`; metallic means a thin gradient rule or a foil-like gradient on a numeral, not a gold gradient button everywhere. One accent use per screen: the action, a hairline, or one serif initial.
- Generous space is the luxury: 64–96px between blocks and a calm rhythm down the page; if a border is used it is a 1px hairline in ink at 15% opacity, no rounded cards with shadows.

## Motion

- Slow and weighted: entrances 500–800ms with a cubic-bezier ease-out, a soft fade with an 8px rise as CSS `--animate-*` keyframes, each block staggered after the one above instead of divided by a rule; the object may scale from 1.02 to 1 once on load. Cross-fade between images, not bounce.
- A hover is a careful response — a hairline extending, an image brightening a few percent, 200–250ms; `motion/react-sync` for one `layout` reorder or an `AnimatePresence` drawer, never a spinning badge. Everything honours `motion-reduce:` or `useReducedMotion()` by dropping to a plain fade or nothing.

## Don'ts

- Gold gradients on every button, a dark mode with neon glow, a stock photo of a limousine or a generic handshake.
- A serif headline over a template three-card grid with emoji icons; all-caps selling at 96px with an exclamation mark.
- Body text in light weight at 14px; luxury never means unreadable.

## Checklist

- One anchor object and one action on the first screen; the margins are wide and the page breathes at 1440 wide.
- One high-contrast serif and one quiet sans, paper and ink plus one restrained accent; no more than one accent use per screen; body 16px or more at 4.5:1 contrast.
- Every control has hover, focus-visible, active and disabled states; copy is the user's language and reads like their brand.
- Motion is slow, one step at a time, and respects reduced motion; nothing reaches the network; images come from `assets/`.

# Landing

When: a marketing page that sells one product or service to a visitor who decides in the first screen

## Structure

- Hero poster: the product's name, one headline carrying the promise (4–8 words), one supporting line, one primary action, one dominant visual; nothing else above the fold — no stat strip or logo row. **The direction's guide names the hero composition** (split spread, grid cells, centred object, zigzag, panel grid, full-bleed poster, collage, single centred element) — build that one; a centred hero is never the default.
- Order is the argument: hero → proof or support → detail or atmosphere → closing call to action. Keep the hero first and the action last; the direction may merge, replace or reorder the middle sections, its composition wins over this skeleton.
- Proof: two or three real facts from the brief — a number only when the user gave it, a quote only from what they said, logos only from `assets/`. Never invent metrics or logo rows; without proof the section is one honest paragraph or goes.
- Detail: two or three sections, each with one job — how it works (numbered steps if the product has them, one real screen or SVG to show it, price only when the brief sells on price; one price, not a grid of plans). Closing CTA: the promise restated in the imperative, the same button again, one reassurance line.

## Type and tokens

- A display face for the headline and a body face for everything else, from your direction's pair first, not a menu: `font-playfair-display` or `font-fraunces` for editorial warmth, `font-bricolage-grotesque` or `font-unbounded` for loud and playful, `font-manrope` or `font-onest` for a calm product page (`font-fraunces` and `font-bricolage-grotesque` are Latin only — for Russian copy pick from the eight that carry Cyrillic). Declare them as `--font-display` and `--font-body` in `theme.css`.
- One accent colour (`--color-accent`) for the primary action and nothing else — links and hovers take ink; paper and ink are the other tokens, anything else mixes them at opacity.
- Sections are separated by space and a hairline — or by the direction's own fields and rules — not cards. One container (max-w-6xl) holds the page at 1440 wide unless the direction's hero is full-bleed; a long page is one frame that scrolls, with no horizontal scroll.
- Headlines stay large with tight tracking; body 16px or more at 1.5–1.7; labels 12–14px uppercase — the direction's own scale wins when it names one.

## Motion

- Motion is CSS: the hero's headline, line and visual rise staggered over 400–600ms on load as an `--animate-*` keyframe with `animation-delay` per item. Each section reveals once on scroll with IntersectionObserver, a 12–20px rise. Hover and press stay transitions, 150–250ms ease-out; nothing loops.
- `motion/react-sync` carries only what CSS cannot: `AnimatePresence` for a panel or dialog that leaves, `layout` and `layoutId` for a block that moves into place, `drag`, springs, `useScroll` and `useTransform` for a scroll-linked accent. Every animation respects `motion-reduce:` or `useReducedMotion()`.

## Don'ts

- Three equal cards in a row with a generic icon and a sentence — the template look the prompt bans.
- A gradient button on a slate field, a purple gradient hero, a stock-photo handshake.
- Placeholder copy: every headline is the user's real promise in their language, with empty, loading and error states written out.

## Checklist

- The first screen names the product, the promise and the action without a scroll, in the hero shape your direction chose.
- One accent rarely; a display and a body face from the direction; every token declared in `theme.css`.
- Every control has hover, focus-visible, active and disabled states; hit areas 44×44px when a purchase sits one scroll away.
- At 1440 wide no horizontal scroll and the hero still reads as a poster; animations yield under `motion-reduce:`; copy is real and reaches no network.

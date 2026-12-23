# Landing

When: a marketing page that sells one product or service to a visitor who decides in the first screen

## Structure

- Hero poster: the product's name, one headline carrying the promise (4–8 words), one supporting line, one primary action, one dominant visual. Nothing else above the fold — no stat strip, logo row or feature grid.
- Proof: three concrete facts with numbers or names, each one line — a metric, a quote with the speaker's role, a row of logos only when the user's assets hold them.
- Detail: two or three sections, each with one job — how it works (three numbered steps), what it feels like (one real screen or an SVG composition), what it costs (one price card, not three).
- Closing call to action: the promise restated in the imperative, the same button again, one reassurance line under it (price, setup, cancellation).

## Type and tokens

- A display face for the headline and a body face for everything else: `font-fraunces` or `font-playfair-display` for editorial warmth, `font-bricolage-grotesque` or `font-unbounded` for loud and playful, `font-manrope` or `font-onest` for a calm product page (`font-fraunces` and `font-bricolage-grotesque` are Latin only — for Russian copy pick from the eight that carry Cyrillic). Declare them as `--font-display` and `--font-body` in `theme.css`.
- One accent colour (`--color-accent`) for the primary action and nothing else — links and hovers take the ink colour. Paper and ink are the other two tokens; anything else mixes them at opacity.
- Sections are separated by space and one hairline, not by cards. One container width (max-w-6xl) and one margin that holds the page at 1440 wide; a long page is one frame that scrolls, with no horizontal scroll at any width it is shown in.
- Headlines stay large: 56–96px on a web frame with tight tracking; body 17–19px at 1.5 line-height; labels 13–14px uppercase with tracking.

## Motion

- Ordinary motion is CSS: the hero's headline, supporting line and visual rise in a staggered 300–600ms on load, as an `--animate-*` keyframe in `@theme` with `animation-delay` per item. Each section is revealed once as it scrolls into view with IntersectionObserver, a 12–20px rise. Hover and press stay transitions, 150–250ms ease-out; nothing loops beside the content.
- `motion/react-sync` carries only what CSS cannot: `AnimatePresence` for a panel or dialog that leaves, `layout` and `layoutId` for a block that moves into place, `drag`, springs, `useScroll` and `useTransform` for a scroll-linked accent. Every animation respects `motion-reduce:` or `useReducedMotion()`.

## Don'ts

- Three equal cards in a row with a generic icon, a two-word title and a sentence — the template look the prompt bans.
- A gradient button on a slate field, a purple gradient hero, a stock-photo handshake.
- Placeholder copy: every headline is the user's real promise in their language, and the empty, loading and error states are written out.

## Checklist

- The first screen names the product, the promise and the action without a scroll.
- One accent used rarely; one display face and one body face; every token the page uses is declared in `theme.css`.
- Every control has hover, focus-visible, active and disabled states; hit areas are at least 44×44px when a purchase sits one scroll away.
- At 1440 wide the page has no horizontal scroll and the hero still reads as a poster; every animation yields under `motion-reduce:`.
- Copy is the user's language, numbers are real, and the page reaches no network.

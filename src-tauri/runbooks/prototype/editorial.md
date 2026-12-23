# Editorial

When: the brief calls for an editorial look — a magazine cover, a long read or a type-led page that tells its story through a serif display

## Structure

- Let the story lead: a strong display headline at 64–104px on a web frame, a subhead line under it, then a measure of body copy (65–75 characters) beside a pull quote, a photo from `assets/` or a drawn column rule. White space is a column, not a leftover.
- A magazine grid on a web frame at 1440 wide: twelve columns with a visible rhythm — a full-bleed cover, a two-column feature spread, a narrow sidebar for notes and captions. Use asymmetry: an oversized initial, a numeral crossing the margin, a photo breaking the text block.
- Pictures are treated as plates: one large image or an SVG illustration per section, with a caption in small italic type; no gallery of equal thumbnails. The hero is type first, art second; the guide `landing` governs the order of a selling page when the page must sell.
- Keep one reading path: the headline says the story, the subhead says why it matters, captions say what the picture is. Real copy in the user's language, no filler.

## Type and tokens

- A serif display against a quiet text face: `font-playfair-display` or `font-fraunces` for the headline, `font-manrope`, `font-onest` or `font-rubik` for body — `font-fraunces` is Latin only, so Russian copy pairs `font-playfair-display` with the text face. Headline not bold for boldness's sake; let size and contrast do it.
- Paper, ink and one accent — `--color-paper`, `--color-ink`, `--color-accent` in `theme.css`; the accent marks a single word in the headline, a rule or a link underline, never a fill everywhere. Body 17–19px at 1.55 line-height, captions 13–15px italic, labels 12–13px uppercase with tracking.
- Hairline rules and generous margins instead of boxes: sections divided by a 1px rule and 48–96px of space; no card borders around articles.

## Motion

- Motion follows reading: the headline fades in first, the subhead and the image rise 8–12px after it (CSS `--animate-*` keyframes with `animation-delay`, 400–600ms), and each block below reveals once as it scrolls into view with IntersectionObserver.
- Hover on a headline or a link is a slow underline draw or colour shift, 180–250ms ease-out; `motion/react-sync` only for a photo that opens (`layout`/`AnimatePresence`) or a scroll-linked rule (`useScroll`), never a looping flourish. All of it yields under `motion-reduce:` or `useReducedMotion()`.

## Don'ts

- A centered hero with a gradient button; three identical cards under the headline; a template "About / Features / Contact" with no story.
- All-caps headlines in a geometric sans, a rainbow of section colours, drop shadows on text.
- Lorem ipsum, stock-photo handshakes, or an image that is not from `assets/` or inline SVG.

## Checklist

- The first screen reads like a cover: headline, subhead and one anchor picture; the story is visible in a glance.
- One serif display and one text face, one accent on fewer than three elements per screen, rules and space instead of cards.
- Captions and states are real, readable and in the user's language; body at least 16px and at 4.5:1 contrast; every control has hover, focus-visible, active and disabled states.
- Every animation respects reduced motion; nothing reaches the network; the page has no horizontal scroll at 1440 wide.

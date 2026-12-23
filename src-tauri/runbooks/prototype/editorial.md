# Editorial

When: a story told at length — a magazine cover, a long read or a type-led page for a brand with a voice: editorial, serif display, columns

## Structure

- Hero: a two-column editorial spread — an oversized serif headline and standfirst in a seven-column measure on the left, one portrait or plate from `assets/` (or a drawn SVG plate) on the right, breaking the column edge by 24–48px. Type first, art second; never a centred hero.
- Body: 65–75 characters a line beside a pull quote in italic display type and a narrow notes sidebar; asymmetry is the grid — an oversized drop cap, a numeral crossing the margin, a hairline column rule between copy and notes.
- Sections: one cover, one feature spread (two columns, one picture), one quote break, a closing call to action as an editorial sign-off. Captions under every plate, 13–15px italic, naming what it is.
- Copy is the story: headline in the brand's voice, standfirst saying why it matters, no filler. The guide `landing` owns the selling order when the page must sell.

## Type and tokens

- One serif display against one quiet text face: `font-playfair-display` for the headline and pull quotes, `font-onest` for body and captions — `--font-display` and `--font-body` in `theme.css`. Headline 64–104px in regular weight with tight tracking; body 17–19px at 1.55; labels 12–13px uppercase.
- Palette in `theme.css`: `--color-paper: oklch(0.96 0.015 85)` warm ivory, `--color-ink: oklch(0.22 0.02 60)` warm black, `--color-accent: oklch(0.48 0.17 25)` oxblood. The accent marks one word or a rule per screen, never a button fill.
- No cards: 1px rules at 15% ink and 48–96px of space separate sections; body text at 4.5:1 on paper.

## Motion

- The headline fades in first, the standfirst and plate rise 8–12px after it: CSS `--animate-*` keyframes, 400–600ms, `animation-delay` per item; each section below reveals once on scroll with IntersectionObserver.
- Hover draws a slow underline or shifts colour, 180–250ms; `motion/react-sync` only for a plate that opens or a scroll-linked rule. Everything yields under `motion-reduce:`.

## Don'ts

- A centred hero with a gradient button, three equal cards or an all-caps geometric sans headline.
- A serif headline over a template About/Features/Contact page with no story, or invented quotes and captions.

## Checklist

- The first screen reads like a cover: headline, standfirst, one anchor plate, a two-column spread at 1440 wide.
- Ivory, warm black and oxblood only; Playfair Display against Onest; 1px rules, no cards, body 17px or more at 4.5:1.

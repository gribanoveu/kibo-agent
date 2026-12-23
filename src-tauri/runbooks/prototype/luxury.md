# Luxury

When: something sold on craft, price or rarity — a watch, a hotel or a private service where the mood is quiet and one object is the hero: luxury, high-contrast serif

## Structure

- Hero: one object centred on 96–160px margins — a product photo from `assets/` or a carefully drawn SVG (a watch, a bottle, a façade) with a reflection or soft shadow drawn as a gradient, a small serif headline above, one action below. Never a floating card in a card grid.
- Sections are chapters on a calm vertical rhythm: a statement line in italic, the craft in two or three lines with one numeral, a single provenance or quote line, a closing invitation. 64–96px between blocks; no features grid, no badge row.
- One object per screen, real copy in a considered voice: the name, the material, the place. A shop keeps its catalogue and basket in the guide `ecommerce`; the landing keeps the order of argument in the guide `landing`.

## Type and tokens

- A high-contrast serif against a light wide-tracked sans: `font-playfair-display` for display (or `font-fraunces`, Latin only — Russian copy stays on Playfair), `font-manrope` for body — `--font-display` and `--font-body` in `theme.css`. Headline 64–96px in light weight, body 16–18px at 1.6, captions 13–14px.
- Palette in `theme.css`: `--color-paper: oklch(0.95 0.02 80)` warm cream, `--color-surface: oklch(0.9 0.02 80)` deepened cream, `--color-ink: oklch(0.2 0.03 50)` espresso, `--color-accent: oklch(0.62 0.09 75)` bronze. One accent use per screen: the action, a hairline or a numeral; a foil gradient only on a numeral or rule.
- Borders are 1px hairlines in ink at 15%, radius 0–2px, no shadows on text; body at 4.5:1 on cream.

## Motion

- Slow and weighted: entrances 500–800ms ease-out, a soft fade with an 8px rise as CSS `--animate-*` keyframes, each block staggered after the one above; the object may scale from 1.02 to 1 once on load. Cross-fade images, never bounce.
- Hover is a careful response — a hairline extending, an image brightening a few percent, 200–250ms; `motion/react-sync` for one `layout` reorder or an `AnimatePresence` drawer. Everything yields under `motion-reduce:` to a plain fade.

## Don'ts

- Gold gradients on every button, a dark mode with neon glow, a stock limousine or handshake.
- A serif headline over a three-card grid with emoji icons; light-weight body at 14px.

## Checklist

- One anchor object on wide margins with one action; the page breathes at 1440 wide.
- Cream, espresso and one bronze accent use per screen; Playfair Display against Manrope; hairlines, no rounded cards.

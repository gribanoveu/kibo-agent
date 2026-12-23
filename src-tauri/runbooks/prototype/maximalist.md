# Maximalist

When: a cultural event, fashion, food or entertainment brand that can shout — dense layers, pattern and colour, a poster feel: maximalist, collage, bold type

## Structure

- Hero: an edge-to-edge collage in the 1440-wide frame — a headline at 120–200px cropped by the frame edge, a dense pattern field (CSS stripes or radial halftone dots) in one region, two or three ink-outlined colour fields overlapping by 12–32px, a sticker grid tilted 2–4°, and one calm paper panel holding the promise, one line and one action.
- Collage on a hand-drawn grid: three or four unequal regions per screen, each a different density, with at least one area that gives the eye a rest. Hard 2–3px ink outlines and one shadow angle; never soft blurred cards in a row.
- Rhythm changes between sections: a loud full-bleed feature, then a tight list or a quote on paper, numbered chapters with thick rules. Every paragraph sits on a calm surface or a scrim at 4.5:1.
- Real copy in the user's language with the states written; the guide `landing` owns the selling order when the page must sell.

## Type and tokens

- Two loud faces at most: `font-bricolage-grotesque` (Latin only — Russian copy takes `font-unbounded`) for the display at 120–200px, and `font-manrope` for body and texture at 16–18px and 1.5 line-height — `--font-display` and `--font-body` in `theme.css`.
- Palette in `theme.css`: `--color-paper: oklch(0.95 0.04 95)` cream, `--color-ink: oklch(0.18 0.03 290)` near-black violet, `--color-accent: oklch(0.65 0.25 25)` tomato, `--color-cobalt: oklch(0.5 0.2 265)` and `--color-acid: oklch(0.88 0.2 125)` as fields. Neutrals keep about 60% of the surface and the accent about a tenth; text sits on a surface that holds 4.5:1.
- Ornament repeats: CSS gradient stripes, radial-dot halftone and an SVG noise layer at low opacity; radius chosen per element (square and pill), one ink outline and one shadow angle throughout.

## Motion

- Layered entrances: the headline arrives first, shapes and stickers slide or scale in with `animation-delay` steps of 60–120ms — CSS `--animate-*` keyframes, 400–600ms; one pattern layer drifts once on scroll via `useScroll`/`useTransform` from `motion/react-sync`.
- Hover rotates a sticker 2–4° or lifts a panel 2px in 180–250ms; `motion/react-sync` for `layout` reorders and `AnimatePresence` for a panel that leaves. Nothing loops forever next to text; everything drops under `motion-reduce:` to a plain fade.

## Don'ts

- Everything shouting at one volume with no rest area, so the headline and action are lost.
- Every colour on every screen, gradients on body text, patterns behind copy at full strength, four shadow styles.

## Checklist

- One calm reading path across the layers: headline, promise and action unmistakable in the first screen at 1440 wide.
- Cream, near-black violet, tomato plus cobalt and acid fields; Bricolage Grotesque (or Unbounded) against Manrope; every paragraph at 4.5:1.

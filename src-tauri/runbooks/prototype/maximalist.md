# Maximalist

When: the brief calls for a maximalist look — dense layered type, pattern and colour in confident collision, with one reading path kept clear

## Structure

- Abundance with a spine: decide the one path — a headline, one promise, one action — and layer pattern, oversized type, photographs from `assets/`, SVG shapes and coloured panels around it. The hero can fill the 1440-wide frame edge to edge; a diagonal, a header strip or a sticker grid may overlap its edge.
- Collage on a hand-drawn grid: three or four unequal regions per screen, each a different density — a dense pattern field beside a calm text column, at least one area that gives the eye a rest. Panels overlap by 12–32px with hard ink outlines (2–3px) and offset shadows, never soft blurred cards all in a row.
- Sections change rhythm: a loud full-bleed feature, then a tight list or a quote on paper. Numbered chapters and thick rules keep the order; every section has one job and a headline that says it.
- Text stays readable over the chaos: a calm surface or a scrim under every paragraph; placeholder copy is banned here more than anywhere — real copy in the user's language with the states written.

## Type and tokens

- Two loud faces at most: a wide or bold display — `font-unbounded`, `font-oswald` or `font-bricolage-grotesque` (`font-bricolage-grotesque` is Latin only; Russian copy uses `font-unbounded` or `font-oswald`) — and one face for body and texture, `font-manrope` or `font-jetbrains-mono`, at 16–18px and 1.5 line-height. Sizes jump hard: 120–200px display against 16–18px body on a web frame.
- A chosen palette of three or four inks and papers plus one accent, all in `theme.css`; red, acid green, cobalt, cream — picked deliberately, not the default purple gradient. Colour goes into fields and shapes, while neutrals still hold about 60% of the surface and the accent about a tenth; text sits on a surface that holds 4.5:1.
- Ornament that repeats: stripes from CSS gradients, halftone dots from radial gradients, an SVG noise layer at low opacity. Radius and borders are chosen per element — some square, some pill — but the ink outline and one shadow angle stay consistent.

## Motion

- Layered entrances, each brief: the headline arrives first, shapes and stickers slide or scale in with `animation-delay` steps of 60–120ms (CSS `--animate-*` keyframes, 400–600ms), a pattern layer drifts slowly once as it scrolls (the `useScroll`/`useTransform` from `motion/react-sync`).
- Hover makes a sticker rotate 2–4 degrees or a panel lift 2px in 180–250ms; `motion/react-sync` for `layout` reorders and `AnimatePresence` for a panel that leaves. Nothing repeats forever next to text and everything drops under `motion-reduce:` or `useReducedMotion()` to a plain fade.

## Don'ts

- Everything shouting at the same volume with no rest area, so the headline and the action are lost in the texture.
- Every colour in the palette on every screen, gradients on body text, or patterns behind body copy at full strength.
- Four different shadows, ten radii, or a borrowed comic character; icons stay `lucide-react` at one size and one stroke.

## Checklist

- One calm reading path leads through the layers: headline, promise and action are unmistakable in the first screen.
- Two families, a chosen palette plus one accent, patterns and shapes on their own surfaces; every paragraph at 4.5:1 on paper or a scrim.
- Every control has hover, focus-visible, active and disabled states and at least 44×44px; every state of the copy is real.
- Motion comes in layers but respects reduced motion and never fights the text; nothing reaches the network; pictures come from `assets/` or inline SVG.

# Retro-futuristic

When: the brief calls for a retro-futuristic look — space-age optimism of the 1960s–80s: phosphor glows, chrome gradients, orbit motifs and wide tracking

## Structure

- A poster from a tomorrow that never came: a giant centred headline in wide caps with an orbit ring or a perspective grid drawn in SVG behind it, one object or screen floating in front, a chrome gradient band or a sun-disc on the horizon. The web frame is 1440 wide — the hero fills its first screen like a movie title card.
- Recurring motifs, used twice at most: a starburst from SVG lines, a planet with a ring, a dashed trajectory from one section to the next, a readout in monospace. Sections are separated by a full-bleed dark band stepping into paper, like scene changes.
- Content is a broadcast: a short claim, a control-panel block where the whole block is interactive (a knob, a toggle, a launch button with a state), a numbered list of systems or features. Keep one faithful reading path: the headline, the claim, the action.
- Real copy in a confident, non-cheesy voice; numbers are real, and a countdown or telemetry always reflects actual data, never a random ticking counter.

## Type and tokens

- A wide display against a terminal mono for everything else: `font-unbounded` for headlines at 56–96px with wide tracking, and `font-jetbrains-mono` for labels, coordinates, readouts and body at 16px minimum at 1.5 line-height. Two families, declared as `--font-display` and `--font-body` in `theme.css`.
- Deep space ink and one phosphor accent — amber, cyan or signal green — as `--color-accent` for glows and live values; glow is a small `box-shadow` or SVG filter on a single element, never on body text. Chrome is a gradient with a sharp specular band on a numeral or a rule only.
- Panels use 8–12px radii and 1px luminous borders; a grid pattern comes from CSS `background-image` with `color-mix` of the accent at low opacity. Body copy stays on a calm dark panel so contrast holds at 4.5:1.

## Motion

- Lights coming on: a staggered entrance where letters or blocks fade and rise 8–12px with `animation-delay` per item (CSS `--animate-*` keyframes, 400–700ms), a scan line sweeping once across the hero, a pilot light blinking only while something is loading.
- `motion/react-sync` for a switch that flips with `layout` or a panel that leaves with `AnimatePresence`; `useScroll` and `useTransform` may tilt the orbit ring as the page scrolls. No continuous fast strobe, no glow pulsing beside text; everything drops under `motion-reduce:` to a plain fade.

## Don'ts

- Every neon colour at once on a black background; glow under a paragraph; a synthwave sun over something generic.
- Pixel faces for body copy, fake Latin, fake coordinates on every panel.
- A blinking cursor or rotating element that never stops, or a visualizer with no data behind it.

## Checklist

- One poster hero with a clear headline, one claim and one action; the motifs repeat twice at most and read at 1440 wide.
- A wide display and a mono body; one phosphor accent on live values and small glows; body text at 4.5:1 on its panel.
- Every control has hover, focus-visible, active and disabled states; real numbers behind every readout; copy is in the user's language.
- Glow and scan-line motion respect reduced motion; nothing reaches the network; pictures come from `assets/` or inline SVG.

# Pitch deck

When: a deck that argues for something — an investor pitch, a product launch or a sales story told in slides

## Structure

- One idea per slide on the `deck` kind at 1920×1080: a headline that makes a claim ("Orders double every six weeks", not "Our traction"), a few supporting words, and one visual, a chart or one big number. No paragraphs anywhere — a sentence that needs two lines of body is two slides or is cut.
- An arc of ten to thirteen slides: cover; the problem as one concrete scene; the shift that makes it solvable now; the product in one screen; proof — traction, customers; how it works or the model; the market as one number with its source; competition as a quiet 2×2 or a row; the team; the ask with its use of funds; a closing line with a contact.
- Vary layouts for rhythm on one grid, one margin and one type scale: a statement, a big number, a quote, a split with a picture or product screen, a chart. A one-sentence slide can carry a full field of colour; the next returns to paper.
- Proof uses real numbers with a unit and a source line; a product slide shows a real screen or a crisp SVG composition, never a gray placeholder box. Pictures come from `assets/`.

## Type and tokens

- One loud display face for headlines and a calm body face, two families at most: `font-playfair-display` for a story with history, `font-oswald` for big numbers and posters, `font-unbounded` or `font-bricolage-grotesque` for a bold product (`font-bricolage-grotesque` is Latin only — for Russian copy pick the others), `font-manrope` or `font-onest` for the body — unless your direction names its pair, then the direction's pair wins. Headlines 64–96px, body 24–28px or more, captions 24px, declared as `--font-display` and `--font-body` in `theme.css`.
- Every slide carries a small footer: the company name, 24px muted. The app scales and numbers the slides and draws the player, arrows and keyboard navigation, so leave out slide controls, key handlers and `data-goto`.
- One accent for the number, the mark or the chart series that carries the claim; the rest in ink and paper at two steps. No more than two charts per deck — a line for a trend, bars for comparison, from `react-chartjs-2` over the bundled `chart.js` — with axis labels, units, and no legend where the headline names the series.

## Motion

- A deck is read live: transitions between slides are the app's, so inside a slide keep at most one entrance — the headline or the big number rises 8–12px as a CSS `--animate-*` keyframe, 300–500ms — and a chart draws once. No loops, no confetti, everything yields under `motion-reduce:`.
- Every headline passes the glance test from two metres: read only the headlines in order and the argument stands; the final slide's ask is worded so a stranger could repeat it.

## Don'ts

- A wall of four bullet paragraphs in 20px text, or a template problem/solution slide with identical cards.
- Stock photos, emoji icons, an unlabelled pie chart, a market slide with a huge number and no source.
- Decorative motion that competes with the claim; ten slides repeating one point.

## Checklist

- Each slide is one idea: a claim headline, supporting words, one visual or one number; no paragraphs.
- Headlines alone tell the story in order; every number has a unit and a source; the ask and the use of funds are explicit.
- Two families, one accent, consistent margins, one footer and slide numbers; charts use the deck's own tokens.
- Nothing reaches the network; pictures come from `assets/` or inline SVG; no element imitates a control the slide cannot press.

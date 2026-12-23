# Report deck

When: a quarterly, monthly or research report that reviews what happened and recommends what comes next, in slides

## Structure

- One finding per slide on the `deck` kind at 1920×1080: a headline that states the finding with its number ("Churn fell to 3.1% after the April pricing"), one chart or table that proves it, and a single note saying what it means. The deck is read aloud, and each slide stands on its own.
- A workable order: a cover with period and author; the summary with three findings as numbered lines; one slide per finding — chart, callout, what changed; a risk or cost slide; recommendations with owners and dates; an appendix for the numbers behind the charts. Ten to sixteen slides.
- Charts carry the work: a line for a trend over the period, bars for this period against the last, a single number slide when one figure says everything. Build them with `react-chartjs-2` over the bundled `chart.js`; mark the period on the x axis, label axes with units, one accent for the series that matters and neutral strokes for the rest; a table's numbers align right in `font-jetbrains-mono`.
- Every chart has three parts: the claim in the headline, the chart with its axis labels, and the source line under it ("Billing exports, 1 Jan–31 Dec, n = 2340"). A chart without a claim or a unit is a slide to cut.
- The summary slide is the executive read: three findings with their numbers and the one recommendation. Someone who sees only the cover and the summary knows what the report says.
- Detail lives in the appendix: a table of the period's figures, a methodology note, a list of definitions — 24px, readable at 1920×1080, numbers aligned right and formatted the same way as on the finding slides.

## Type and tokens

- A workhorse family, not a poster: `font-manrope`, `font-onest` or `font-rubik` throughout — or the pair your direction names — with `font-oswald` or `font-fraunces` for big numbers and the cover only (`font-fraunces` is Latin only — for Russian copy take `font-oswald` or one of the other seven that carry Cyrillic); body 24px or more, headlines 56–96px, chart labels and notes 24px. Two families at most, as `--font-display` and `--font-body` in `theme.css`.
- Paper, ink and one accent for the finding that matters and the one series in each chart; red or green only where a delta is genuinely good or bad, always beside an arrow and a word. Muted gridlines and ticks, no 3D, no gradients across data.
- One footer on every slide: report name and period, 24px. The app scales and numbers the slides and draws the player, arrows and ordering — leave out controls, key handlers and `data-goto`.

## Motion

- Keep motion out of the evidence: a slide's headline and first chart may rise 8–12px once as a CSS `--animate-*` keyframe, 300–500ms, and everything yields under `motion-reduce:`; no animated counters, no looping callouts.

## Don'ts

- Dense paragraphs, a screenshot of a spreadsheet, a chart with no title, no units and no source.
- Every slide the same bar chart; colour used decoratively; a "Thank you" slide that repeats the cover.
- Invented figures: every number comes from the user's brief, or the copy says plainly that it is an example.

## Checklist

- Each slide states one finding in its headline and proves it with one chart or table; the summary holds three findings and the recommendation.
- Every chart has a claim, axis labels with units, a period and a source line.
- Two families, one accent, one footer and numbering by the app; separators and units are the same on every slide.
- Copy is the user's language and the report's own terms; nothing reaches the network.

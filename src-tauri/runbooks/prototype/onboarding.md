# Onboarding

When: a first-run flow that walks someone through a few steps — a sign-up wizard, a setup checklist or an activation tour

## Structure

- Three to five steps, each with one job: what it is for, what the person needs to decide or enter, and one forward action. Show progress honestly — "Step 2 of 4" or a segmented bar of real steps, never a ring that fills by time.
- One column 480–560px wide with air, or a split on a web frame: the form on one side, a short promise headline and a picture or SVG composition on the other. No navigation rail, no marketing grid.
- A step asks for the least it can: real fields, labels above inputs, helper text where a value is not obvious, validation inline on blur. A choice step uses large selectable rows or tiles that whole-click, each a title and one line, selected marked with the accent and a check.
- The last step confirms and points to the first useful moment — a prepared item, a checklist with one item already done, a clear "Open …" button. A step's empty, loading and error state is written: what went wrong and what to do.

## Type and tokens

- One calm sans for the whole flow — `font-manrope`, `font-onest` or `font-rubik`, unless your direction names its pair — with a warm display for the headline only if the direction asks (`font-fraunces` or `font-playfair-display`; `font-fraunces` is Latin only, so Russian copy takes `font-playfair-display`). Body 16–18px, headline 32–44px on web and 28–34px on mobile, step titles 20–24px.
- The same tokens in every step — paper, ink, one accent — in `theme.css`; a purple gradient or a confetti burst is not a welcome. Back and next are one primary button and one quiet text button; "Skip" stays visible when a step is optional.
- Space groups the step: 32px between the headline block and the form, 16–24px between fields, generous top and bottom margins so the action sits within thumb reach.

## Motion

- Each step's entrance is 250–350ms: content fades and rises 8–12px as a CSS `--animate-*` keyframe; moving between steps cross-fades or slides with `AnimatePresence` from `motion/react-sync`, no bounce on a form, nothing repeats. `motion-reduce:` and `useReducedMotion()` turn movement into a plain fade.
- Every field has a visible focus ring, a label tied to it, and an error written as a sentence beside it. Controls meet 44×44px on mobile; the main action stays above `var(--safe-bottom)` on a `mobile` frame (the guide `mobile-app` has the frame rules). Enter advances a valid step; Escape never discards silently.

## Don'ts

- Six steps asking for company and team size before showing any value; a tour coach-mark over a blurred fake screen that explains nothing.
- A disabled "Next" with no reason, a required field marked only by colour, validation that waits for submit to say the email is wrong.
- Placeholder copy, stock-photo handshakes, progress that does not match the real steps.

## Checklist

- Each step has one job, one headline and one advance; progress matches the real number of steps.
- Fields carry labels, helper text where needed and inline errors; the primary action is always visible.
- Values entered earlier survive going back; the final screen says what was set up and where to go next.
- Every control has hover, focus-visible, active and disabled states; copy is in the user's language; motion respects reduced motion.

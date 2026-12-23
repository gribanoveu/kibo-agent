# Mobile app

When: a phone app's screens at 390×844 — a home, a detail and a flow between them, with tabs and a bottom action

## Structure

- One frame per screen on the `mobile` kind, each with an honest title; `statusBar` is `"dark"` on light surfaces and `"light"` on dark ones. The app draws the clock, signal, battery and home indicator — never draw a phone, a status bar or a home indicator yourself.
- Extend backgrounds to the edges and pad content with `var(--safe-top)` above and `var(--safe-bottom)` below; headers start below the clock; tab bars, floating buttons and bottom actions sit above the home indicator. Fixed controls take their own inset.
- Reach is the bottom third: the primary action — "Add to order", "Continue", "Save" — lives there, full width, at least 48px tall, with 8px between neighbours and 44×44px targets at minimum. A header holds a back control, a short title and one action at most.

## Type and tokens

- Design the flow the brief asks for, two to five screens: an entry (home or list), one detail, one action or confirmation. Links between screens are `data-goto="<frame-id>"` on real buttons or links, exact case, so the arrows show the path. Keep local state — a selected tab, an opened row — inside its frame.
- A list row is 56–72px: a leading icon or thumbnail, a title at 15–17px, one supporting line, a chevron or a value. Not every row in a card — a grouped list with 12–16px insets and hairlines reads calmer. Icons come from `lucide-react` at one size, never emoji.
- Type: a friendly sans for the system — `font-rubik`, `font-onest` or `font-manrope`, unless your direction names its pair — and a display face only for a greeting or a big number (`font-fraunces`, `font-bricolage-grotesque`; both are Latin only, so for Russian copy use the sans or another of the eight that carry Cyrillic); body 16–17px at 1.5–1.6 line-height, titles 20–28px, labels 12–13px. One accent for the primary action and the active tab, one paper and one ink token in `theme.css`.

## Motion

- One entrance per screen: the content rises 8–12px with a 60ms stagger as an `--animate-*` CSS keyframe. A sheet or dialog opens with `layout` or `AnimatePresence` from `motion/react-sync`, a swiped row uses `drag`; 150–250ms ease-out for taps, nothing loops, everything yields under `motion-reduce:` or `useReducedMotion()`.
- Every state is drawn: a skeleton list on first load, a written empty state with one action, an inline error with a retry, and pressed, focused and disabled states of buttons. Copy is the user's language, in the app's operational words.

## Don'ts

- Drawing a phone frame, a notch, a clock or signal bars — the app overlays them.
- A hamburger menu where a tab bar belongs; bottom tabs with more than five items or labels longer than one word.
- Desktop layouts squeezed into 390px, body text under 16px, tap targets under 44px, content sliding under the home indicator.
- A landing page hero inside an app; the guide `landing` is for marketing pages, not the home screen.

## Checklist

- Every frame fits 390×844 with `--safe-top` above the header and `--safe-bottom` below the last control; the primary action is in the bottom third.
- Tabs carry an icon and a short label; the active one is marked with the one accent; every navigation target is an existing frame id.
- Body 16px or more, targets 44px or more, not everything a card at once.
- Loading, empty and error states are written; every animation respects reduced motion; copy is real and in the user's language.

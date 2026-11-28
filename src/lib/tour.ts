// The tour a new user is offered after setup: which parts of the window are
// what, and where the card sits — pure, so the placing is a test of its own.
// What each step says is a pair of catalog keys (`docs/65-interface-language.md`,
// LC-6): a step added without its words is a `tsc` error and a failed test.

import type { MessageKey } from "./i18n";

/** A step of the tour: what to ring, what to say about it, and what to open for it. */
export type TourStep = {
  id: string;
  /** A CSS selector for what the step points at. The window carries `data-tour` for it. */
  target: string;
  titleKey: MessageKey;
  bodyKey: MessageKey;
  /**
   * Something the step needs on screen to point at — the Catalog is a page, not
   * a corner of the chat. The tour asks for it by this id and waits for it to
   * appear; every other step is on screen already.
   */
  opens?: string;
  /**
   * A control the step points into a panel of, pressed the way the user would:
   * the settings panel is the app's own state, and a second copy of it here
   * would be one more thing to keep in step.
   */
  presses?: string;
};

/**
 * The tour, and only the things a first screen cannot show: what is already
 * laid out around the chat. Anything that needs a folder open is left to the
 * moment it is wanted.
 */
export const TOUR_STEPS: TourStep[] = [
  {
    id: "mode",
    target: '[data-tour="mode"]',
    titleKey: "ui.tour.mode.title",
    bodyKey: "ui.tour.mode.body",
  },
  {
    id: "panes",
    target: '[data-tour="panes"]',
    titleKey: "ui.tour.panes.title",
    bodyKey: "ui.tour.panes.body",
  },
  {
    id: "ide",
    target: '[data-tour="ide"]',
    titleKey: "ui.tour.ide.title",
    bodyKey: "ui.tour.ide.body",
  },
  {
    id: "terminal",
    target: '[data-tour="terminal"]',
    titleKey: "ui.tour.terminal.title",
    bodyKey: "ui.tour.terminal.body",
  },
  {
    id: "overview",
    target: '[data-tour="overview"]',
    titleKey: "ui.tour.overview.title",
    bodyKey: "ui.tour.overview.body",
  },
  {
    id: "folder",
    target: '[data-tour="folder"]',
    titleKey: "ui.tour.folder.title",
    bodyKey: "ui.tour.folder.body",
  },
  {
    id: "model",
    target: '[data-tour="approve"]',
    titleKey: "ui.tour.model.title",
    bodyKey: "ui.tour.model.body",
    presses: '[data-tour="model"]',
  },
  {
    id: "catalog",
    target: '[data-tour="catalog-tab"]',
    titleKey: "ui.tour.catalog.title",
    bodyKey: "ui.tour.catalog.body",
  },
  {
    id: "catalog-page",
    target: '[data-tour="catalog-tabs"]',
    titleKey: "ui.tour.catalog-page.title",
    bodyKey: "ui.tour.catalog-page.body",
    opens: "catalog",
  },
  {
    id: "new-chat",
    target: '[data-tour="new-chat"]',
    titleKey: "ui.tour.new-chat.title",
    bodyKey: "ui.tour.new-chat.body",
  },
];

export type Box = { top: number; left: number; width: number; height: number };

/** How far the card stands from what it points at, and from the window's edges. */
const GAP = 12;

/**
 * Where the card goes: under the thing it points at, above it when the window's
 * bottom is too close, and at the bottom when neither fits — never past the
 * window's sides.
 */
export function placeCard(
  target: Box,
  card: { width: number; height: number },
  viewport: { width: number; height: number },
): { top: number; left: number } {
  const below = target.top + target.height + GAP;
  const above = target.top - GAP - card.height;
  const top =
    below + card.height <= viewport.height - GAP
      ? below
      : above >= GAP
        ? above
        : Math.max(GAP, viewport.height - card.height - GAP);
  const centred = target.left + target.width / 2 - card.width / 2;
  const left = Math.max(GAP, Math.min(centred, viewport.width - card.width - GAP));
  return { top: Math.max(GAP, top), left };
}

/** Where the card goes when there is nothing to point at: the middle of the window. */
export function placeCentred(card: { width: number; height: number }, viewport: { width: number; height: number }) {
  return {
    top: Math.max(GAP, Math.round(viewport.height / 2 - card.height / 2)),
    left: Math.max(GAP, Math.round(viewport.width / 2 - card.width / 2)),
  };
}

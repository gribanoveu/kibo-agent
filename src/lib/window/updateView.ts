import type { Language } from "../ui/i18n";
import type { AvailableUpdate, UpdateState } from "./updates";

/**
 * What the strip under the chat head shows, and whether it shows at all
 * (`docs/71-auto-update.md`, decision 6). A release the user closed stays
 * closed until a newer one; a check that failed says nothing — an app started
 * without a network is not news to put over the conversation.
 */
export function shownUpdate(state: UpdateState, dismissed: string | null): UpdateState | null {
  switch (state.state) {
    case "idle":
    case "checking":
      return null;
    // The window is still on screen while the bundle is replaced, and a press
    // that emptied the bar read as the app dying: it says so until it closes.
    case "installing":
      return state;
    case "available":
      return state.update.version === dismissed ? null : state;
    case "downloading":
    case "ready":
      return state;
    case "failed":
      if (state.update === null) return null;
      return state.update.version === dismissed ? null : state;
  }
}

/**
 * The release worth a system notification: one per version, and none for a
 * release the user closed. `notified` is the version the window already told
 * about, so a redraw of the same state does not ring twice.
 */
export function notificationFor(state: UpdateState, dismissed: string | null, notified: string | null): string | null {
  const shown = shownUpdate(state, dismissed);
  if (shown?.state !== "available") return null;
  return shown.update.version === notified ? null : shown.update.version;
}

/**
 * The announcement in the window's own language: the release's Russian text
 * when it wrote one, and the English otherwise — a release that carried one
 * announcement is read as it is rather than not at all.
 */
export function announcementFor(update: AvailableUpdate, language: Language): string | null {
  return (language === "ru" ? update.notesRu : null) ?? update.notes;
}

/** One piece of a bullet: its words, and whether the release emphasised them. */
export type AnnouncementPiece = { text: string; strong: boolean };

/**
 * The announcement as the About panel draws it: one entry per bullet, each in
 * pieces. A release writes its line as `- **Updates inside the app** — Kibo
 * tells you itself…`, so the dash is the list's own marker and the asterisks
 * around the opener are emphasis, not words to show.
 */
export function announcementLines(text: string): AnnouncementPiece[][] {
  return text
    .split("\n")
    .map((line) => line.replace(/^\s*[-•]\s*/, "").trim())
    .filter((line) => line.length > 0)
    // `**` alternates: the odd pieces are the ones the release marked.
    .map((line) =>
      line
        .split("**")
        .map((part, index) => ({ text: part, strong: index % 2 === 1 }))
        .filter((piece) => piece.text.length > 0),
    );
}

/** The version a state is about, when it is about one. */
export function stateVersion(state: UpdateState): string | null {
  switch (state.state) {
    case "idle":
    case "checking":
    case "installing":
      return null;
    case "available":
    case "downloading":
    case "ready":
      return state.update.version;
    case "failed":
      return state.update?.version ?? null;
  }
}

/** The release the window knows of, whatever the strip is doing with it. */
export function latestUpdate(state: UpdateState): AvailableUpdate | null {
  switch (state.state) {
    case "available":
    case "downloading":
    case "ready":
      return state.update;
    case "failed":
      return state.update;
    case "idle":
    case "checking":
    case "installing":
      return null;
  }
}

/**
 * How far the download is, from 0 to 1 — `null` when the answer named no
 * total, which draws a bar that pulses rather than one that lies.
 */
export function progressFraction(received: number, total: number | null): number | null {
  if (total === null || total <= 0) return null;
  return Math.min(1, Math.max(0, received / total));
}

/**
 * A size as the button names it before the download — "351 MB", "1.2 GB" —
 * or `null` when the manifest said nothing. Megabytes, because that is the
 * unit the release page and Finder show.
 */
export function sizeLabel(bytes: number | null): string | null {
  if (bytes === null) return null;
  // Decimal units, as the release page and Finder name them: the same file
  // must not read 352 here and 369 there.
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes >= 1e7) return `${Math.round(bytes / 1e6)} MB`;
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(1)} MB`;
  return `${Math.max(0, Math.round(bytes / 1e3))} KB`;
}

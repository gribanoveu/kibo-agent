// The strip's own rules, without a window: which states are news, what a
// closed release hides, and the numbers the bar draws (`docs/71-auto-update.md`,
// decisions 5 and 6).
import { test, expect } from "bun:test";
import { announcementFor, announcementLines, latestUpdate, notificationFor, progressFraction, shownUpdate, sizeLabel, stateVersion } from "../lib/window/updateView";
import type { AvailableUpdate, UpdateState } from "../lib/window/updates";

const update = (version = "0.17.0", notesRu: string | null = "- Что нового"): AvailableUpdate => ({
  version,
  notes: "- Something new",
  notesRu,
  size: 368628668,
  link: "https://example.test/releases/v0.17.0",
});

const failed = (withUpdate: boolean): UpdateState => ({
  state: "failed",
  update: withUpdate ? update() : null,
  error: { code: "updates.download", params: { reason: "no route" }, message: "the update did not download: no route" },
});

test("an offer is news, and a release the user closed stays closed until a newer one", () => {
  const offered: UpdateState = { state: "available", update: update() };
  expect(shownUpdate(offered, null)).toEqual(offered);
  expect(shownUpdate(offered, "0.17.0")).toBeNull();
  expect(shownUpdate(offered, "0.16.0")).toEqual(offered);
  // A newer release is news again, whatever was closed before it.
  expect(shownUpdate({ state: "available", update: update("0.18.0") }, "0.17.0")).not.toBeNull();
});

test("a check that failed says nothing; a download that failed says why", () => {
  expect(shownUpdate(failed(false), null)).toBeNull();
  expect(shownUpdate(failed(true), null)).toEqual(failed(true));
  expect(shownUpdate(failed(true), "0.17.0")).toBeNull();
});

test("nothing is said while the app looks; an install says so until the window closes", () => {
  expect(shownUpdate({ state: "idle" }, null)).toBeNull();
  expect(shownUpdate({ state: "checking" }, null)).toBeNull();
  // A bar that vanished on the press read as the app dying, and on macOS the
  // window is the last thing on screen while the bundle is replaced.
  expect(shownUpdate({ state: "installing" }, null)).toEqual({ state: "installing" });
});

test("a download under way and a download done are shown even for a closed release", () => {
  const downloading: UpdateState = { state: "downloading", update: update(), received: 10, total: 20 };
  const ready: UpdateState = { state: "ready", update: update() };
  expect(shownUpdate(downloading, "0.17.0")).toEqual(downloading);
  expect(shownUpdate(ready, "0.17.0")).toEqual(ready);
});

test("the version a state is about, and nothing where it is about none", () => {
  expect(stateVersion({ state: "available", update: update() })).toBe("0.17.0");
  expect(stateVersion({ state: "ready", update: update() })).toBe("0.17.0");
  expect(stateVersion(failed(true))).toBe("0.17.0");
  expect(stateVersion(failed(false))).toBeNull();
  expect(stateVersion({ state: "checking" })).toBeNull();
});

test("the bar's fraction is the answer's, and no total means no fraction", () => {
  expect(progressFraction(5, 10)).toBe(0.5);
  expect(progressFraction(0, 10)).toBe(0);
  expect(progressFraction(20, 10)).toBe(1);
  expect(progressFraction(5, null)).toBeNull();
  expect(progressFraction(5, 0)).toBeNull();
});

test("a size reads as Finder would say it, and an unnamed one says nothing", () => {
  expect(sizeLabel(368628668)).toBe("369 MB");
  expect(sizeLabel(1536 * 1024 * 1024)).toBe("1.6 GB");
  expect(sizeLabel(12 * 1024 * 1024)).toBe("13 MB");
  expect(sizeLabel(700 * 1024)).toBe("717 KB");
  expect(sizeLabel(null)).toBeNull();
  // Zero is a number the bar shows at the very start of a download.
  expect(sizeLabel(0)).toBe("0 KB");
});

test("the release known of survives the states that carry it", () => {
  expect(latestUpdate({ state: "available", update: update() })?.version).toBe("0.17.0");
  expect(latestUpdate({ state: "downloading", update: update(), received: 0, total: null })?.version).toBe("0.17.0");
  expect(latestUpdate({ state: "ready", update: update() })?.version).toBe("0.17.0");
  expect(latestUpdate(failed(true))?.version).toBe("0.17.0");
  expect(latestUpdate({ state: "idle" })).toBeNull();
});

test("a notification is due once per release, and never for a closed one", () => {
  const offered: UpdateState = { state: "available", update: update() };
  expect(notificationFor(offered, null, null)).toBe("0.17.0");
  expect(notificationFor(offered, null, "0.17.0")).toBeNull();
  expect(notificationFor(offered, "0.17.0", null)).toBeNull();
  expect(notificationFor({ state: "ready", update: update() }, null, null)).toBeNull();
  expect(notificationFor({ state: "checking" }, null, null)).toBeNull();
});

test("the announcement is read in the window's language, and the English one when only it exists", () => {
  expect(announcementFor(update(), "ru")).toBe("- Что нового");
  expect(announcementFor(update(), "en")).toBe("- Something new");
  // A release that wrote one announcement is read as it is, in either window.
  expect(announcementFor(update("0.17.0", null), "ru")).toBe("- Something new");
  expect(update("0.17.0", null).notesRu).toBeNull();
});

test("an announcement's bullets and its bold opener are its list, not its words", () => {
  const lines = announcementLines(
    "- **Обновления — в самом приложении** — Kibo сам сообщает\n\n- Модель — снова быстрая\n- **a** and **b**",
  );
  // A dash is the list's own marker now, and the blank line is no bullet.
  expect(lines).toEqual([
    [
      { text: "Обновления — в самом приложении", strong: true },
      { text: " — Kibo сам сообщает", strong: false },
    ],
    [{ text: "Модель — снова быстрая", strong: false }],
    [
      { text: "a", strong: true },
      { text: " and ", strong: false },
      { text: "b", strong: true },
    ],
  ]);
  // An announcement with no markdown is a list of plain lines, as before.
  expect(announcementLines("- Something new")).toEqual([[{ text: "Something new", strong: false }]]);
});

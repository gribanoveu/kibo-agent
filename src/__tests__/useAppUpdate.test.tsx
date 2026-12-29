// The window's half of the update (`docs/71-auto-update.md`, AU-3): the start's
// check, one per auto-off window none at all, and "Check now" taking back a
// close — otherwise a closed release could never be downloaded again.
import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import { act, renderHook, waitFor } from "@testing-library/react";

const realUpdates = await import("../lib/window/updates");

// A window of the app, not a plain browser: the hook asks only there. In
// front, so a notification is not due and the plugin is never reached.
const realHasFocus = document.hasFocus;
(window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
document.hasFocus = () => true;

const offered = {
  version: "0.17.0",
  notes: "- Something new",
  notesRu: "- Что нового",
  size: 368628668,
  link: "https://example.test/releases/v0.17.0",
};
const available = { state: "available", update: offered } as const;

/** What the mocked backend answers, and what it was asked. */
const asked: { check: boolean[]; auto: boolean[]; download: number; install: number } = { check: [], auto: [], download: 0, install: 0 };
/** The call the backend refuses, for the test below. */
const broken: { call: "check" | "download" | "install" | null } = { call: null };

mock.module("../lib/window/updates", () => ({
  ...realUpdates,
  appUpdateStatus: async () => available,
  appUpdateAuto: async (on: boolean) => {
    asked.auto.push(on);
  },
  appUpdateCheck: async (force: boolean) => {
    asked.check.push(force);
    if (broken.call === "check") throw new Error("no route to host");
    return available;
  },
  appUpdateDownload: async () => {
    asked.download += 1;
    if (broken.call === "download") throw new Error("the update did not download");
    return available;
  },
  appUpdateInstall: async () => {
    asked.install += 1;
    if (broken.call === "install") throw new Error("the update did not install");
  },
  onUpdateChanged: async () => () => {},
}));

const { useAppUpdate } = await import("../hooks/window/useAppUpdate");

afterAll(() => {
  document.hasFocus = realHasFocus;
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  mock.module("../lib/window/updates", () => realUpdates);
});

beforeEach(() => {
  asked.check.length = 0;
  asked.auto.length = 0;
  asked.download = 0;
  asked.install = 0;
  broken.call = null;
  localStorage.clear();
});

test("the start asks once, and a window with the preference off asks nobody", async () => {
  localStorage.setItem("check-updates", "false");
  const off = renderHook(() => useAppUpdate());
  await waitFor(() => expect(off.result.current.state).not.toBeNull());
  expect(asked.check).toEqual([]);
  expect(asked.auto).toEqual([false]);
  off.unmount();

  localStorage.clear();
  renderHook(() => useAppUpdate());
  await waitFor(() => expect(asked.check).toEqual([false]));
  // The first window said off, this one says on.
  expect(asked.auto).toEqual([false, true]);
});

test("a released version the user closed stays hidden, and Check now brings it back", async () => {
  localStorage.setItem("dismissed-update", JSON.stringify("0.17.0"));
  const { result } = renderHook(() => useAppUpdate());
  await waitFor(() => expect(result.current.latest?.version).toBe("0.17.0"));
  expect(result.current.state).toBeNull();

  await act(async () => {
    await result.current.check();
  });
  expect(asked.check).toEqual([false, true]);
  expect(result.current.state).toEqual(available);
  expect(localStorage.getItem("dismissed-update")).toBe("null");
});

test("closing the strip remembers the version, and a newer one is news again", async () => {
  const { result } = renderHook(() => useAppUpdate());
  await waitFor(() => expect(result.current.state).toEqual(available));

  act(() => result.current.dismiss());
  expect(localStorage.getItem("dismissed-update")).toBe('"0.17.0"');
  await waitFor(() => expect(result.current.state).toBeNull());
});

test("the strip's buttons go to the backend and not around it", async () => {
  const { result } = renderHook(() => useAppUpdate());
  await waitFor(() => expect(result.current.state).toEqual(available));

  await act(async () => {
    await result.current.download();
    await result.current.install();
  });
  expect(asked.download).toBe(1);
  expect(asked.install).toBe(1);
});

/// The buttons call these without awaiting, and a refused install or check is
/// the strip's news — an event carries it — not a broken window.
test("a refused check, download or install settles instead of rejecting", async () => {
  const { result } = renderHook(() => useAppUpdate());
  await waitFor(() => expect(result.current.state).toEqual(available));

  for (const call of ["check", "download", "install"] as const) {
    broken.call = call;
    await act(async () => {
      await result.current[call]();
    });
  }
  expect(asked.check).toEqual([false, true]);
  // The refusal said nothing new, so what was on screen stays.
  expect(result.current.state).toEqual(available);
});


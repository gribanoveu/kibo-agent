// The two ways the window calls the user out: in the background, and — for the
// install, which closes the window it is announced in — regardless of focus
// (`docs/71-auto-update.md`). The backend posts it, through the OS's own API.
import { afterAll, afterEach, expect, mock, test } from "bun:test";

const shown: { title: string; body: string }[] = [];
let fail = false;
mock.module("@tauri-apps/api/core", () => ({
  invoke: async (name: string, args?: { title: string; body: string }) => {
    expect(name).toBe("system_notify");
    if (fail) throw new Error("notifications are not allowed");
    shown.push({ title: args!.title, body: args!.body });
  },
}));

const windowish = window as unknown as Record<string, unknown>;
windowish.__TAURI_INTERNALS__ = {};
afterAll(() => {
  delete windowish.__TAURI_INTERNALS__;
});

let focused = true;
const wasFocused = document.hasFocus;
document.hasFocus = () => focused;

const { notify, notifyInBackground } = await import("../lib/window/attention");

afterEach(() => {
  shown.length = 0;
  focused = true;
  fail = false;
  document.hasFocus = wasFocused;
});

test("in the background, the window's own focus still holds a notification back", async () => {
  await notifyInBackground("A turn is done", "In the other chat");
  expect(shown).toEqual([]);
  focused = false;
  await notifyInBackground("A turn is done", "In the other chat");
  expect(shown).toEqual([{ title: "A turn is done", body: "In the other chat" }]);
});

test("the install's word is not held back by the focus the press left behind", async () => {
  // The reader has just pressed «Restart and update»: the window is in front,
  // and a notification guarded by focus would never be seen — yet it is the only
  // thing on screen while the bundle is replaced.
  expect(document.hasFocus()).toBe(true);
  await notify("Installing Kibo Agent 0.17.0", "The app restarts by itself");
  expect(shown).toEqual([{ title: "Installing Kibo Agent 0.17.0", body: "The app restarts by itself" }]);
});

test("a notification the backend could not show is not a failure of the caller", async () => {
  fail = true;
  await expect(notify("A turn is done", "In the other chat")).resolves.toBeUndefined();
  expect(shown).toEqual([]);
});

// The two ways the window calls the user out: in the background, and — for the
// install, which closes the window it is announced in — regardless of focus
// (`docs/71-auto-update.md`). The plugin draws through the webview's
// `Notification`, which Tauri replaces with the system's.
import { afterAll, afterEach, expect, test } from "bun:test";

const shown: { title: string; body?: string }[] = [];
class FakeNotification {
  static permission = "granted";
  static requestPermission = () => Promise.resolve("granted");
  constructor(title: string, options?: { body?: string }) {
    shown.push({ title, body: options?.body });
  }
}

const windowish = window as unknown as Record<string, unknown>;
const realNotification = windowish.Notification;
windowish.Notification = FakeNotification;
windowish.__TAURI_INTERNALS__ = {};
afterAll(() => {
  windowish.Notification = realNotification;
  delete windowish.__TAURI_INTERNALS__;
});

let focused = true;
const wasFocused = document.hasFocus;
document.hasFocus = () => focused;

const { notify, notifyInBackground } = await import("../lib/window/attention");

afterEach(() => {
  shown.length = 0;
  focused = true;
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

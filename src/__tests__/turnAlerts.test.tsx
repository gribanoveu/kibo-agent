import { afterAll, afterEach, describe, expect, mock, test } from "bun:test";

// The user is called back when the agent is done, failed, or waits on a card:
// a sound when a turn ends (never for a card), and a system notification only
// while the window is in the background — each moment and each way switched on its own.

const played: string[] = [];
mock.module("../lib/sounds", () => ({
  playSound: (sound: string) => {
    played.push(sound);
    return Promise.resolve();
  },
  preloadSounds: () => {},
}));

let tapped = 0;
mock.module("../lib/haptics", () => ({
  performHaptic: () => {
    tapped += 1;
    return Promise.resolve();
  },
}));

let focused = false;
const realHasFocus = document.hasFocus;
document.hasFocus = () => focused;

// What the notification plugin draws with: the webview's `Notification`,
// which Tauri replaces with the system's.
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
  document.hasFocus = realHasFocus;
});

const { attentionFor, DEFAULT_ALERTS, hapticFor, hapticOf, isAlertPrefs, soundFor } = await import("../lib/attention");
const { useTurnAlerts } = await import("../hooks/useTurnAlerts");
const { renderHook, waitFor } = await import("@testing-library/react");

afterEach(() => {
  played.length = 0;
  shown.length = 0;
  focused = false;
  tapped = 0;
});

describe("what a change of status asks of the user", () => {
  test("an end the agent reached, or a card, and nothing else", () => {
    expect(attentionFor("running", "done", false)).toBe("done");
    expect(attentionFor("running", "done", true)).toBe("failed");
    expect(attentionFor("running", "awaitingApproval", false)).toBe("approval");
    // Stopped by the user, a chat opened, a turn starting: not news.
    expect(attentionFor("running", "cancelled", false)).toBeNull();
    expect(attentionFor("idle", "done", false)).toBeNull();
    expect(attentionFor("done", "running", false)).toBeNull();
    expect(attentionFor("done", "done", false)).toBeNull();
    // A card still waiting is the same card, not a new one.
    expect(attentionFor("awaitingApproval", "awaitingApproval", false)).toBeNull();
  });
});

type Turn = import("../hooks/useTurnAlerts").TurnAlert;
type Prefs = Parameters<typeof useTurnAlerts>[0]["prefs"];
/** The chat on screen, as the cases below move it: one session key at a time. */
type Props = Turn & { sessionKey: string; prefs: Prefs };

const ALL_ON = DEFAULT_ALERTS;
const base: Props = { sessionKey: "chat-a", status: "running", failed: false, chatTitle: "Fix login", prefs: ALL_ON };

const hook = ({ sessionKey, prefs, ...turn }: Props) => useTurnAlerts({ turns: { [sessionKey]: turn }, prefs });

/** A hook that starts at `initial` and is moved through `steps`, each a change to the props before it. */
const run = (steps: Partial<Props>[], initial: Partial<Props> = {}) => {
  let props = { ...base, ...initial };
  const { rerender } = renderHook(hook, { initialProps: props });
  for (const step of steps) {
    props = { ...props, ...step };
    rerender(props);
  }
};

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

describe("calling the user back", () => {
  test("a finished turn plays its sound and, in the background, is a notification named after the chat", async () => {
    run([{ status: "done" }]);
    expect(played).toEqual(["done"]);
    await waitFor(() => expect(shown).toEqual([{ title: "Fix login", body: "The agent has finished." }]));
  });

  test("a failure plays the other sound", async () => {
    run([{ status: "done", failed: true }]);
    expect(played).toEqual(["attention"]);
    await waitFor(() => expect(shown.map((n) => n.body)).toEqual(["The turn failed."]));
  });

  test("a finished turn and a failed one both tap the trackpad", () => {
    run([{ status: "done" }]);
    expect(tapped).toBe(1);
    run([{ status: "done", failed: true }]);
    expect(tapped).toBe(2);
  });

  test("a card is not tapped", () => {
    run([{ status: "awaitingApproval" }]);
    expect(tapped).toBe(0);
  });

  test("each moment's tap is switched on its own, and prefs saved before it tap by default", () => {
    run([{ status: "done" }, { status: "running" }, { status: "done", failed: true }], {
      prefs: { ...ALL_ON, haptic: { done: false, failed: true } },
    });
    expect(tapped).toBe(1);
    // A `turn-alerts` written before the haptics existed carries no `haptic`.
    tapped = 0;
    run([{ status: "done" }], { prefs: { sound: ALL_ON.sound, notify: ALL_ON.notify } });
    expect(tapped).toBe(1);
  });

  test("a card is not heard, only notified; the end of the turn after it is heard", async () => {
    run([{ status: "awaitingApproval" }, { status: "running" }, { status: "done" }]);
    await waitFor(() =>
      expect(shown.map((n) => n.body)).toEqual(["The agent is waiting for your approval.", "The agent has finished."]),
    );
    expect(played).toEqual(["done"]);
  });

  test("each moment's sound and notification are switched on their own", async () => {
    const prefs = { sound: { done: false, failed: true }, notify: { done: true, failed: false, approval: false } };
    run([{ status: "done" }, { status: "running" }, { status: "done", failed: true }, { status: "awaitingApproval", failed: false }], {
      prefs,
    });
    expect(played).toEqual(["attention"]);
    await waitFor(() => expect(shown.map((n) => n.body)).toEqual(["The agent has finished."]));
    await settle();
    expect(shown).toHaveLength(1);
  });

  test("with the window in front there is a sound but no notification", async () => {
    focused = true;
    run([{ status: "done" }]);
    expect(played).toEqual(["done"]);
    await settle();
    expect(shown).toEqual([]);
  });

  test("a chat without a name yet is notified as the app", async () => {
    run([{ status: "done", chatTitle: null }]);
    await waitFor(() => expect(shown).toEqual([{ title: "Kibo Agent", body: "The agent has finished." }]));
  });

  test("the chat named after its turn has ended, or a card waiting while it is renamed, is still one alert", async () => {
    run(
      [
        { status: "done" },
        { chatTitle: "Fix the login form" },
        { status: "running" },
        { status: "awaitingApproval" },
        { chatTitle: "Login" },
      ],
    );
    await waitFor(() => expect(shown).toHaveLength(2));
    await settle();
    expect(shown).toHaveLength(2);
    expect(played).toEqual(["done"]);
  });

  test("a chat opened while another runs was not finished just now", async () => {
    run([{ sessionKey: "chat-b", status: "done" }], { status: "running" });
    await settle();
    expect(played).toEqual([]);
    expect(shown).toEqual([]);
  });

  test("a card waiting in the chat that was opened is not news either", async () => {
    run([{ sessionKey: "chat-b", status: "awaitingApproval" }], { status: "running" });
    await settle();
    expect(played).toEqual([]);
    expect(shown).toEqual([]);
  });

  test("the chat opened is heard once its own turn ends", async () => {
    run([{ sessionKey: "chat-b", status: "done" }, { status: "running" }, { status: "done" }], { status: "running" });
    expect(played).toEqual(["done"]);
    await waitFor(() => expect(shown.map((n) => n.body)).toEqual(["The agent has finished."]));
  });

  test("changing the settings after the end is not a second alert", async () => {
    run([{ prefs: { ...ALL_ON } }, { chatTitle: "Renamed" }], { status: "done" });
    await settle();
    expect(played).toEqual([]);
    expect(shown).toEqual([]);
  });
});

// F-8.7: a turn left working in another chat or folder is told when it ends,
// named after its own chat; the chat on screen, idle, says nothing.
describe("chats off screen", () => {
  test("a turn ending in another chat is heard and named after that chat", async () => {
    const idle: Turn = { status: "done", failed: false, chatTitle: "On screen" };
    const working: Turn = { status: "running", failed: false, chatTitle: "In the other folder" };
    const { rerender } = renderHook((turns: Record<string, Turn>) => useTurnAlerts({ turns, prefs: ALL_ON }), {
      initialProps: { shown: idle, away: working },
    });
    rerender({ shown: idle, away: { ...working, status: "done" } });
    expect(played).toEqual(["done"]);
    await waitFor(() => expect(shown).toEqual([{ title: "In the other folder", body: "The agent has finished." }]));

    rerender({ shown: idle, away: { ...working, status: "awaitingApproval" } });
    await waitFor(() => expect(shown.map((n) => n.title)).toEqual(["In the other folder", "In the other folder"]));
  });

  test("two chats ending at once are two alerts", async () => {
    const working: Turn = { status: "running", failed: false, chatTitle: null };
    const { rerender } = renderHook((turns: Record<string, Turn>) => useTurnAlerts({ turns, prefs: ALL_ON }), {
      initialProps: { a: working, b: working },
    });
    rerender({ a: { ...working, status: "done" }, b: { ...working, status: "done", failed: true } });
    expect(played.sort()).toEqual(["attention", "done"]);
  });
});

describe("the stored preferences", () => {
  test("a value of another shape falls back to the defaults", () => {
    expect(isAlertPrefs(DEFAULT_ALERTS)).toBe(true);
    expect(isAlertPrefs(true)).toBe(false);
    expect(isAlertPrefs({ sound: { done: true, failed: true }, notify: { done: true, failed: true } })).toBe(false);
    expect(isAlertPrefs({ sound: { done: "yes", failed: true }, notify: DEFAULT_ALERTS.notify })).toBe(false);
  });

  test("a card has no sound, even with every sound on", () => {
    expect(soundFor("approval", DEFAULT_ALERTS)).toBeNull();
    expect(soundFor("done", DEFAULT_ALERTS)).toBe("done");
    expect(soundFor("failed", DEFAULT_ALERTS)).toBe("attention");
  });

  test("prefs saved before the haptics existed are valid and mean them on", () => {
    const older = { sound: { done: false, failed: true }, notify: { done: true, failed: true, approval: true } };
    expect(isAlertPrefs(older)).toBe(true);
    expect(hapticOf(older)).toEqual({ done: true, failed: true });
    expect(isAlertPrefs({ ...DEFAULT_ALERTS, haptic: { done: "yes", failed: true } })).toBe(false);
  });

  test("a card is not tapped, even with every tap on", () => {
    expect(hapticFor("approval", DEFAULT_ALERTS)).toBe(false);
    expect(hapticFor("done", DEFAULT_ALERTS)).toBe(true);
    expect(hapticFor("failed", DEFAULT_ALERTS)).toBe(true);
    expect(hapticFor("done", { ...DEFAULT_ALERTS, haptic: { done: false, failed: true } })).toBe(false);
  });
});

describe("with messages queued", () => {
  test("a turn that finished with the next one waiting is not the end: no alert", async () => {
    run([{ status: "done", queued: 1 }]);
    await settle();
    expect(played).toEqual([]);
    expect(tapped).toBe(0);
    expect(shown).toEqual([]);
  });

  test("a failure is still told", async () => {
    run([{ status: "done", failed: true, queued: 1 }]);
    expect(played).toEqual(["attention"]);
  });
});

// A process the turn started outlives it, and its end starts a turn of its
// own: the turn that started it is not the one to be called back for.
describe("with a background process started in the turn", () => {
  test("the turn that started it is not heard; a later one with it still running is", async () => {
    run([
      { status: "running", runningProcesses: 0 },
      { status: "done", runningProcesses: 1 },
      // The server it started is still there, and this turn started nothing.
      { status: "running", runningProcesses: 1 },
      { status: "done", runningProcesses: 1 },
    ]);
    await waitFor(() => expect(played).toEqual(["done"]));
    await settle();
    expect(played).toEqual(["done"]);
    expect(tapped).toBe(1);
    expect(shown.map((n) => n.body)).toEqual(["The agent has finished."]);
  });

  test("a process already running when the turn began does not silence it", async () => {
    // A server left from an earlier turn: this one started nothing.
    run([{ status: "running", runningProcesses: 2 }, { status: "done", runningProcesses: 2 }], { status: "done" });
    expect(played).toEqual(["done"]);
  });

  test("a failure is still told", async () => {
    run([{ status: "running", runningProcesses: 0 }, { status: "done", failed: true, runningProcesses: 1 }]);
    expect(played).toEqual(["attention"]);
  });
});

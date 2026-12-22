import { isPermissionGranted, requestPermission, sendNotification } from "@tauri-apps/plugin-notification";
import { inTauri } from "./backend";
import type { TurnStatus } from "./chatTurnReducer";
import type { Sound } from "./sounds";
import type { MessageKey } from "./i18n";

/** A moment the user is wanted back: the work is done, it failed, or a card is waiting. */
export type Attention = "done" | "failed" | "approval";

/**
 * What a change of the turn's status asks of the user, if anything. Only an
 * end the agent reached counts: a turn the user stopped, or a chat opened
 * (idle to done), is not news to them.
 */
export function attentionFor(prev: TurnStatus, next: TurnStatus, failed: boolean): Attention | null {
  if (prev === next) return null;
  if (next === "awaitingApproval") return "approval";
  if (prev === "running" && next === "done") return failed ? "failed" : "done";
  return null;
}

export const ATTENTION_TEXT: Record<Attention, MessageKey> = {
  done: "ui.attention.done",
  failed: "ui.attention.failed",
  approval: "ui.attention.approval",
};

/**
 * Which moments call the user back, and how — each switched on its own in
 * Settings. There is no sound for a card: in Ask one comes with every step
 * that writes, and a sound for each is noise.
 */
export type AlertPrefs = {
  sound: { done: boolean; failed: boolean };
  notify: Record<Attention, boolean>;
  /** The Taptic Engine's tap on macOS — a field added later, so prefs saved
      before it carry none and mean the defaults (`hapticOf`). */
  haptic?: { done: boolean; failed: boolean };
};

export const DEFAULT_HAPTIC = { done: true, failed: true };

export const DEFAULT_ALERTS: AlertPrefs = {
  sound: { done: true, failed: true },
  notify: { done: true, failed: true, approval: true },
  haptic: DEFAULT_HAPTIC,
};

const booleans = (value: unknown, keys: string[]) =>
  typeof value === "object" && value !== null && keys.every((key) => typeof (value as Record<string, unknown>)[key] === "boolean");

/** The haptic switches of `prefs`, the defaults for prefs saved before they existed. */
export function hapticOf(prefs: AlertPrefs): { done: boolean; failed: boolean } {
  return prefs.haptic ?? DEFAULT_HAPTIC;
}

export const isAlertPrefs = (value: unknown): value is AlertPrefs =>
  typeof value === "object" &&
  value !== null &&
  booleans((value as AlertPrefs).sound, ["done", "failed"]) &&
  booleans((value as AlertPrefs).notify, ["done", "failed", "approval"]) &&
  // Absent is a prefs written before the haptics existed: valid, on by default.
  ((value as AlertPrefs).haptic === undefined || booleans((value as AlertPrefs).haptic, ["done", "failed"]));

/** The sound for a moment, if any: an end the agent reached, never a card. */
export function soundFor(attention: Attention, prefs: AlertPrefs): Sound | null {
  if (attention === "approval" || !prefs.sound[attention]) return null;
  return attention === "done" ? "done" : "attention";
}

/** Whether the moment taps the trackpad: an end the agent reached, never a card. */
export function hapticFor(attention: Attention, prefs: AlertPrefs): boolean {
  if (attention === "approval") return false;
  return hapticOf(prefs)[attention];
}

// As `lib/window.ts` has it; not imported from there, which would bring the
// window API along for nothing.

/**
 * A system notification, only while the window is in the background — in
 * front, the chat already shows it. Permission is asked the first time one is
 * due; refused, nothing is shown and nothing is asked again by the system.
 */
export async function notifyInBackground(title: string, body: string) {
  // The page's own focus, which follows the window's: no IPC, and no
  // dependency on the window API for one boolean.
  if (!inTauri() || document.hasFocus()) return;
  await notify(title, body);
}

/**
 * A system notification whether or not the window is in front — for news the
 * window itself is about to stop carrying: an update being installed, which
 * ends in a restart.
 */
export async function notify(title: string, body: string) {
  if (!inTauri()) return;
  let granted = await isPermissionGranted();
  if (!granted) granted = (await requestPermission()) === "granted";
  if (granted) sendNotification({ title, body });
}

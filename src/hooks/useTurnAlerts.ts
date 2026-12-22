import { useEffect, useRef } from "react";
import { ATTENTION_TEXT, attentionFor, hapticFor, notifyInBackground, soundFor, type AlertPrefs } from "../lib/attention";
import { performHaptic } from "../lib/haptics";
import { t } from "../lib/i18n";
import type { TurnStatus } from "../lib/chatTurnReducer";
import { playSound, preloadSounds } from "../lib/sounds";

/** One chat's turn, as the alerts follow it. */
export type TurnAlert = {
  status: TurnStatus;
  /** Whether the turn that just ended ended in an error. */
  failed: boolean;
  /** Messages waiting to be sent: a turn that ends with one is not the end of the work. */
  queued?: number;
  /** Background processes the chat on screen still runs. A turn that started
      one is not the end of the work: its end starts another turn. A process
      an earlier turn left running — a dev server — is not that, and the turn
      after it is heard. Only the chat on screen is followed. */
  runningProcesses?: number;
  chatTitle: string | null;
};

const statusesOf = (turns: Record<string, TurnAlert>) =>
  Object.fromEntries(Object.entries(turns).map(([key, turn]) => [key, turn.status]));

/**
 * Tells the user the agent needs them — it finished, failed, or waits on a
 * card: a sound and the trackpad's tap when a turn ends, and a system
 * notification titled with the chat's name while the window is in the
 * background. Each moment and each way is switched on its own in Settings.
 *
 * Every chat's turn is followed, by its session key — the one on screen and
 * those left working in another chat or folder (F-8.7). A key not seen before
 * is a chat opened, not a turn that ended: the status it opens with is where
 * it was left.
 */
export function useTurnAlerts({ turns, prefs }: { turns: Record<string, TurnAlert>; prefs: AlertPrefs }) {
  const last = useRef(statusesOf(turns));
  /// The processes each chat had running when its turn began: a turn that
  /// ends with more of them left one behind, and it is not the end of the work.
  const atStart = useRef<Record<string, number>>({});
  const anySound = prefs.sound.done || prefs.sound.failed;

  useEffect(() => {
    if (anySound) preloadSounds();
  }, [anySound]);

  useEffect(() => {
    const previous = last.current;
    last.current = statusesOf(turns);
    for (const [key, turn] of Object.entries(turns)) {
      const before = previous[key];
      if (before === undefined) continue;
      const running = turn.status === "running" || turn.status === "awaitingApproval";
      if (running && before !== "running" && before !== "awaitingApproval") {
        atStart.current[key] = turn.runningProcesses ?? 0;
      }
      const attention = attentionFor(before, turn.status, turn.failed);
      // A turn that ends with something of its own still going — a message
      // queued, a process it started — is not the end of the work: the next
      // turn comes by itself. One an earlier turn left behind, a server that
      // runs for hours, is not that. A failure or a card is still the user's.
      const leftOne = (turn.runningProcesses ?? 0) > (atStart.current[key] ?? 0);
      if (!attention || (attention === "done" && ((turn.queued ?? 0) > 0 || leftOne))) continue;
      // Neither may break the chat: no audio device, or no notification
      // permission, only means the user is not told this way.
      const sound = soundFor(attention, prefs);
      if (sound) playSound(sound).catch(() => {});
      if (hapticFor(attention, prefs)) performHaptic().catch(() => {});
      if (prefs.notify[attention]) notifyInBackground(turn.chatTitle || "Kibo Agent", t(ATTENTION_TEXT[attention])).catch(() => {});
    }
  }, [turns, prefs]);
}

import { invoke } from "@tauri-apps/api/core";
import { inTauri } from "./backend";

/**
 * The Taptic Engine's "done" rhythm (`docs/86-turn-haptics.md`). Fire and
 * forget: the taps play out over a quarter of a second on macOS, and on
 * every other platform the command is a no-op.
 */
export async function performHaptic(): Promise<void> {
  if (inTauri()) await invoke("haptic_feedback");
}

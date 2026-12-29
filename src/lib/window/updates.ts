import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { t, type UiError } from "../ui/i18n";
import { inTauri } from "../ui/backend";

/** A release the endpoint offers (`domain::ui::updates::AvailableUpdate`). */
export type AvailableUpdate = {
  version: string;
  /** The announcement; null when the manifest carries none. */
  notes: string | null;
  /** The same announcement in Russian, when the release wrote one. */
  notesRu: string | null;
  /** The artifact's size, when the manifest says — named before the download. */
  size: number | null;
  /** The release page, when the manifest links one. */
  link: string | null;
};

/**
 * The update's one state, whole (`domain::ui::updates::UpdateState`): the strip
 * redraws from it rather than patching, so a lost event costs nothing.
 */
export type UpdateState =
  | { state: "idle" }
  | { state: "checking" }
  | { state: "available"; update: AvailableUpdate }
  | { state: "downloading"; update: AvailableUpdate; received: number; total: number | null }
  | { state: "ready"; update: AvailableUpdate }
  | { state: "installing" }
  | { state: "failed"; update: AvailableUpdate | null; error: UiError };

export const UPDATES_EVENT = "updates:changed";

/** The state changed — a signal to read it again, and the state itself. */
export async function onUpdateChanged(handler: (state: UpdateState) => void): Promise<UnlistenFn> {
  if (!inTauri()) return () => {};
  return listen<UpdateState>(UPDATES_EVENT, (event) => handler(event.payload));
}

const requireBackend = () => {
  if (!inTauri()) throw new Error(t("ui.desktop_only"));
};

/** What the strip shows now. */
export async function appUpdateStatus(): Promise<UpdateState> {
  if (!inTauri()) return { state: "idle" };
  return invoke<UpdateState>("app_update_status");
}

/** Asks GitHub; `force` skips the six hours between checks. The state after it. */
export async function appUpdateCheck(force: boolean): Promise<UpdateState> {
  requireBackend();
  return invoke<UpdateState>("app_update_check", { force });
}

/**
 * Whether the app asks by itself — the service's six-hour clock, which is where
 * the asking lives: the window does not poll the backend.
 */
export async function appUpdateAuto(on: boolean): Promise<void> {
  if (!inTauri()) return;
  return invoke<void>("app_update_auto", { on });
}

/** Downloads the offered release — only ever on the strip's button. The state after it. */
export async function appUpdateDownload(): Promise<UpdateState> {
  requireBackend();
  return invoke<UpdateState>("app_update_download");
}

/** Installs what was downloaded and restarts into it: this call does not return. */
export async function appUpdateInstall(): Promise<void> {
  requireBackend();
  return invoke<void>("app_update_install");
}

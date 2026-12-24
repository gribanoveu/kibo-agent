import { useCallback, useEffect, useRef } from "react";
import {
  appUpdateAuto,
  appUpdateCheck,
  appUpdateDownload,
  appUpdateInstall,
  appUpdateStatus,
  onUpdateChanged,
  type UpdateState,
} from "../../lib/window/updates";
import { latestUpdate, notificationFor, shownUpdate, stateVersion } from "../../lib/window/updateView";
import { notify, notifyInBackground } from "../../lib/window/attention";
import { t } from "../../lib/ui/i18n";
import { inTauri } from "../../lib/ui/backend";
import { useLiveRead } from "../ui/useLiveRead";
import { useStoredState } from "../ui/useStoredState";

const isStringOrNull = (value: unknown): value is string | null => value === null || typeof value === "string";
const isBoolean = (value: unknown): value is boolean => typeof value === "boolean";

/**
 * The update the strip shows and the three things it can do
 * (`docs/71-auto-update.md`, AU-3). The backend owns the state — this reads it
 * once and then again on every `updates:changed`, which carries it whole; the
 * two preferences here are the window's own: whether this build asks at all,
 * and the release the user closed.
 */
export function useAppUpdate() {
  const listen = useCallback((changed: () => void) => onUpdateChanged(() => changed()), []);
  const reading = useLiveRead<UpdateState>(appUpdateStatus, listen, { state: "idle" }, true);
  const [auto, setAuto] = useStoredState<boolean>("check-updates", true, isBoolean);
  const [dismissed, setDismissed] = useStoredState<string | null>("dismissed-update", null, isStringOrNull);

  const state = reading.value;
  const shown = shownUpdate(state, dismissed);
  const latest = latestUpdate(state);

  // The preference is the backend clock's, and the start is this window's: the
  // app asks again every six hours by itself (`services::app_update::watch`),
  // so a window left open all day still hears of a release.
  useEffect(() => {
    if (!inTauri()) return;
    void appUpdateAuto(auto).catch(() => {});
    if (!auto) return;
    void appUpdateCheck(false).then(reading.setValue).catch(() => {});
  }, [auto]);

  // One notification per release, and only while the window is elsewhere —
  // `notifyInBackground` is where "elsewhere" is decided.
  const notified = useRef<string | null>(null);
  const offered = notificationFor(state, dismissed, notified.current);
  useEffect(() => {
    if (offered === null) return;
    notified.current = offered;
    void notifyInBackground(
      t("ui.updates.notify.title", { version: offered }),
      t("ui.updates.notify.body"),
    );
  }, [offered]);

  // "Check now" is the user asking outright: it also takes back a close, or a
  // release hidden from the strip could never be downloaded from the app again.
  // What these refuse is the state the strip says — an event carries it — and
  // the buttons call them without awaiting, so a refusal must not reach the
  // window as an unhandled rejection.
  const check = useCallback(async () => {
    setDismissed(null);
    const answered = await appUpdateCheck(true).catch(() => null);
    if (answered) reading.setValue(answered);
  }, []);

  const download = useCallback(async () => {
    const answered = await appUpdateDownload().catch(() => null);
    if (answered) reading.setValue(answered);
  }, []);

  // The call does not return: the app comes back in the new version. The word
  // goes before it — the notification outlives the window, and while the bundle
  // is replaced it is the only thing saying so (`docs/71-auto-update.md`).
  const install = useCallback(async () => {
    const version = stateVersion(reading.value);
    if (version) {
      void notify(t("ui.updates.notify.install.title", { version }), t("ui.updates.notify.install.body")).catch(() => {});
    }
    await appUpdateInstall().catch(() => {});
  }, []);

  const dismiss = useCallback(() => {
    const version = shown ? stateVersion(shown) : null;
    if (version) setDismissed(version);
  }, [shown]);

  return {
    /** What the strip shows; null for nothing. */
    state: shown,
    /** The release known of, closed or not — About shows its announcement. */
    latest,
    /** The whole state, for About's "Checking…". */
    raw: state,
    auto,
    setAuto,
    check,
    download,
    install,
    dismiss,
  };
}

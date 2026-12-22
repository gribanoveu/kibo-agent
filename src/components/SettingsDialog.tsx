import type { ComponentProps } from "react";
import { Modal } from "./Modal";
import { Settings } from "./Settings";
import { playSound } from "../lib/sounds";
import { performHaptic } from "../lib/haptics";
import { hapticOf, type AlertPrefs } from "../lib/attention";
import { t } from "../lib/i18n";

type SettingsProps = ComponentProps<typeof Settings>;

/**
 * Settings in its modal. A sound is heard, and a haptic tap felt, as its
 * alert is turned on, so the user knows what to expect; keeping the pick is
 * the caller's.
 */
export function SettingsDialog({
  open,
  onClose,
  alerts,
  onAlerts,
  ...settings
}: Omit<SettingsProps, "alerts" | "onAlerts"> & {
  open: boolean;
  onClose: () => void;
  alerts: AlertPrefs;
  onAlerts: (next: AlertPrefs) => void;
}) {
  return (
    <Modal title={t("ui.settings.title")} wide open={open} onClose={onClose}>
      <Settings
        {...settings}
        alerts={alerts}
        onAlerts={(next) => {
          // A sound is heard as it is turned on, so the user knows what to listen for.
          const turnedOn = (["done", "failed"] as const).find((kind) => next.sound[kind] && !alerts.sound[kind]);
          if (turnedOn) playSound(turnedOn === "done" ? "done" : "attention").catch(() => {});
          // And the tap is felt as it is turned on, for the same reason.
          const tapped = (["done", "failed"] as const).find((kind) => hapticOf(next)[kind] && !hapticOf(alerts)[kind]);
          if (tapped) performHaptic().catch(() => {});
          onAlerts(next);
        }}
      />
    </Modal>
  );
}
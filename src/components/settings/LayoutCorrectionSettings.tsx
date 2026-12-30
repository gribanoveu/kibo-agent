import { t } from "../../lib/ui/i18n";
import { useFeatures } from "../../hooks/pages/catalog/useFeatures";
import { Switch } from "../ui/Switch";

/**
 * Keyboard layout correction's own switch (`docs/33-features.md`): the feature
 * is always on and has no card in the Catalog, so its optional system-layout
 * switch lives here. Only macOS and Windows have it; elsewhere nothing is drawn.
 */
export function LayoutCorrectionSettings() {
  const features = useFeatures();
  const correction = features.features.find((f) => f.id === "layout-correction");
  if (!correction?.layoutSwitchSupported) return null;
  return (
    <>
      <label className="settings-switch">
        <span>{t("ui.feature.layout_switch")}</span>
        <Switch
          label={t("ui.feature.layout_switch")}
          on={correction.layoutSwitchOn}
          onChange={(on) => void features.setLayoutSwitch(on)}
        />
      </label>
      <p className="modal-note settings-hint">{t("ui.feature.layout_switch.note")}</p>
      {features.error && <p className="modal-note settings-error">{features.error}</p>}
    </>
  );
}

import { t } from "../../../lib/ui/i18n";
import { shortcutText } from "../../../lib/shortcuts";
import "./LayoutCorrectionHint.css";

export function LayoutCorrectionHint({ corrected, onApply }: { corrected: string; onApply: () => void }) {
  return (
    <div className="layout-correction" role="status">
      <span className="layout-correction-text">
        {t("ui.layout.wrong")} <b title={corrected}>«{corrected}»</b>
      </span>
      <button type="button" onClick={onApply}>
        {t("ui.layout.fix")}
      </button>
      <kbd>{shortcutText("convertLayout")}</kbd>
    </div>
  );
}

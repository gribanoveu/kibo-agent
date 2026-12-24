import { t } from "../../../lib/ui/i18n";
import { AppWindow, RotateCcw } from "lucide-react";
import type { Presented } from "../../../lib/pages/artifacts/prototype";
import "./PresentedCard.css";

type Props = {
  page: Presented;
  /** Opens the Preview panel on this version; absent where there is no panel. */
  onOpen?: (version: number) => void;
};

/** The folder put back to a version, said where it happened, with the version it is now. */
export function RestoredCard({
  from,
  version,
  before,
  onOpen,
}: {
  from: number;
  version: number;
  before: number | null;
  onOpen?: (version: number) => void;
}) {
  return (
    <div className="presented restored">
      <RotateCcw size={14} className="presented-icon" aria-hidden />
      <span className="presented-text">
        <span className="presented-title">{t("ui.presented.restored", { from })}</span>
        <span className="presented-meta">
          {t("ui.presented.now", { version })}
          {before !== null && t("ui.presented.before", { version: before })}
        </span>
      </span>
      {onOpen && (
        <button type="button" className="presented-open" onClick={() => onOpen(version)}>
          {t("ui.presented.open")}
        </button>
      )}
    </div>
  );
}

/** A page the model presented, on its own card in the transcript, and the version it kept. */
export function PresentedCard({ page, onOpen }: Props) {
  return (
    <div className="presented">
      <AppWindow size={14} className="presented-icon" aria-hidden />
      <span className="presented-text">
        <span className="presented-title">{page.title}</span>
        <span className="presented-meta">
          {t("ui.presented.version", { version: page.version, path: page.path })}
        </span>
      </span>
      {onOpen && (
        <button type="button" className="presented-open" onClick={() => onOpen(page.version)}>
          {t("ui.presented.open")}
        </button>
      )}
    </div>
  );
}

import { t } from "../../lib/ui/i18n";
import { CircleAlert, X } from "../icons";
import "./ErrorNote.css";

/** A failed action can be dismissed. Omit onClose for a persistent warning or a required retry. As wide as where it is put; `className` places it. */
export function ErrorNote({ message, onClose, className }: { message: string; onClose?: () => void; className?: string }) {
  return (
    <div className={className ? `error-note ${className}` : "error-note"} role="alert">
      <span className="error-note-icon" aria-hidden>
        <CircleAlert size={16} />
      </span>
      <p className="error-note-text">{message}</p>
      {onClose && <button type="button" className="error-note-close" aria-label={t("ui.common.close")} title={t("ui.common.close")} onClick={onClose}>
        <X size={14} />
      </button>}
    </div>
  );
}

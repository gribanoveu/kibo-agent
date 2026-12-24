import { t } from "../../lib/ui/i18n";
import { useEffect, useRef, type ReactNode } from "react";
import { X } from "lucide-react";
import { InfoTip } from "./InfoTip";
import "./Modal.css";
import { matches } from "../../lib/shortcuts";

type Props = {
  title: string;
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  /** For a table rather than a form. */
  wide?: boolean;
  /** For a picture to look at: the whole window, the body unpadded. */
  full?: boolean;
  /** A sentence about the dialog — what its body's format is, where the file lives — in an ⓘ beside the title. */
  titleInfo?: string;
};

export function Modal({ title, open, onClose, children, footer, wide, full, titleInfo }: Props) {
  // Whether the press began on the backdrop: a text selection dragged out of the dialog ends there too.
  const pressedOutside = useRef(false);
  useEffect(() => {
    if (!open) return;
    // A menu open in the dialog takes this Escape first, and says so by
    // handling the event: the dialog takes the next one (Dropdown's is in the
    // capture phase, so it always runs first).
    const onKey = (e: KeyboardEvent) => matches(e, "close") && !e.defaultPrevented && onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="modal-backdrop"
      onPointerDown={(e) => (pressedOutside.current = e.target === e.currentTarget)}
      onClick={(e) => e.target === e.currentTarget && pressedOutside.current && onClose()}
    >
      <div className={`modal${wide ? " wide" : ""}${full ? " full" : ""}`} role="dialog" aria-label={title}>
        <div className="modal-head">
          <div className="modal-head-title">
            <h2>{title}</h2>
            {titleInfo && <InfoTip below text={titleInfo} />}
          </div>
          <button className="modal-close" type="button" aria-label={t("ui.common.close")} onClick={onClose}>
            <X size={14} />
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}

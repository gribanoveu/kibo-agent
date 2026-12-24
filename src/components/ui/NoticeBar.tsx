import type { ReactNode } from "react";
import { X } from "lucide-react";
import { t } from "../../lib/ui/i18n";
import "./NoticeBar.css";

/** How a notice reads: what it is about, not how loud it is. */
export type NoticeTone = "info" | "offer" | "danger";

type Props = {
  /** The line — one line, ellipsised rather than wrapped. */
  text: string;
  tone?: NoticeTone;
  /** The mark of its kind, in the tone's colour. */
  icon?: ReactNode;
  /** The one action, most often an icon button with its own tooltip. */
  action?: ReactNode;
  /** Where to read the whole thing — "Details". Nothing is drawn without it. */
  onDetails?: () => void;
  onDismiss?: () => void;
  /** What closing it means; the bar's own word by default. */
  dismissLabel?: string;
  /** A long task's progress: 0 to 1, or `null` while its total is unknown. */
  progress?: number | null;
};

/**
 * One line of news at the top of the chat column — the update today, and any
 * other thing the window has to say later (`docs/71-auto-update.md`, decision
 * 6). Quiet on purpose: the panel's own surface, the kind in an icon's colour,
 * the action an icon with its tooltip, and `Details` for the rest. The line
 * belongs to the window, not to a chat, so it sits above the panel and stays
 * put while the chat scrolls.
 */
export function NoticeBar({ text, tone = "info", icon, action, onDetails, onDismiss, dismissLabel, progress }: Props) {
  return (
    <div className={`notice-bar ${tone}`} role="status">
      {icon && <span className="notice-bar-icon">{icon}</span>}
      <span className="notice-bar-text">{text}</span>
      {progress !== undefined && (
        <span className={`notice-bar-progress${progress === null ? " unknown" : ""}`} aria-hidden>
          <span
            className="notice-bar-progress-fill"
            style={progress === null ? undefined : { width: `${Math.round(progress * 100)}%` }}
          />
        </span>
      )}
      {action}
      {onDetails && (
        <button type="button" className="notice-bar-details" onClick={onDetails}>
          {t("ui.notice.details")}
        </button>
      )}
      {onDismiss && (
        <button type="button" className="iconbtn" onClick={onDismiss} title={dismissLabel ?? t("ui.notice.dismiss")} aria-label={dismissLabel ?? t("ui.notice.dismiss")}>
          <X size={14} aria-hidden />
        </button>
      )}
    </div>
  );
}

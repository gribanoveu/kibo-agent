import { Download, RotateCw, X } from "lucide-react";
import type { UpdateState } from "../lib/updates";
import { progressFraction, sizeLabel } from "../lib/updateView";
import { errorText, t } from "../lib/i18n";
import "./UpdateStrip.css";

type Props = {
  /** What `shownUpdate` left: never idle, checking or a failed check. */
  state: UpdateState;
  /** A turn, a process or a terminal is at work: the restart stops it. */
  running?: boolean;
  onDownload: () => void;
  onInstall: () => void;
  onDismiss: () => void;
  onWhatsNew: () => void;
};

/**
 * The update, as one line under the chat's head (`docs/71-auto-update.md`,
 * decision 6): what was released, and the one button that moves it forward —
 * Download, then Restart and update. Closing it hides the release until a
 * newer one, and only before the download started: bytes already here are
 * waiting for the restart, and a line that vanished would leave them nameless.
 */
export function UpdateStrip({ state, running = false, onDownload, onInstall, onDismiss, onWhatsNew }: Props) {
  const download = (size: number | null) => {
    const weight = sizeLabel(size);
    return (
      <button type="button" className="update-strip-action" onClick={onDownload} title={t("ui.updates.download.hint")}>
        <Download size={13} aria-hidden />
        {weight === null ? t("ui.updates.download") : t("ui.updates.download.size", { size: weight })}
      </button>
    );
  };

  switch (state.state) {
    case "available": {
      const { version, size } = state.update;
      return (
        <div className="update-strip" role="status">
          <span className="update-strip-text">{t("ui.updates.available", { version })}</span>
          {download(size)}
          <button type="button" className="update-strip-link" onClick={onWhatsNew}>
            {t("ui.updates.whats_new")}
          </button>
          <button type="button" className="update-strip-close" onClick={onDismiss} title={t("ui.updates.dismiss")} aria-label={t("ui.updates.dismiss")}>
            <X size={14} aria-hidden />
          </button>
        </div>
      );
    }
    case "downloading": {
      const { received, total } = state;
      const fraction = progressFraction(received, total);
      const said = sizeLabel(received) ?? "";
      const whole = sizeLabel(total);
      return (
        <div className="update-strip" role="status">
          <span className="update-strip-text">
            {t("ui.updates.available", { version: state.update.version })}
            {" · "}
            {whole === null ? t("ui.updates.progress.unknown", { received: said }) : t("ui.updates.progress", { received: said, total: whole })}
          </span>
          <span className={`update-strip-bar${fraction === null ? " unknown" : ""}`} aria-hidden>
            <span className="update-strip-bar-fill" style={fraction === null ? undefined : { width: `${Math.round(fraction * 100)}%` }} />
          </span>
        </div>
      );
    }
    case "ready":
      return (
        <div className="update-strip" role="status">
          <span className="update-strip-text">
            {t("ui.updates.ready", { version: state.update.version })}
            {running ? ` · ${t("ui.updates.busy_turn")}` : ""}
          </span>
          <button type="button" className="update-strip-action" onClick={onInstall} title={t("ui.updates.install.hint")}>
            <RotateCw size={13} aria-hidden />
            {t("ui.updates.install")}
          </button>
          <button type="button" className="update-strip-link" onClick={onWhatsNew}>
            {t("ui.updates.whats_new")}
          </button>
        </div>
      );
    case "failed":
      return (
        <div className="update-strip failed" role="status">
          <span className="update-strip-text">{errorText(state.error)}</span>
          <button type="button" className="update-strip-action" onClick={onDownload}>
            {t("ui.updates.retry")}
          </button>
          <button type="button" className="update-strip-close" onClick={onDismiss} title={t("ui.updates.dismiss")} aria-label={t("ui.updates.dismiss")}>
            <X size={14} aria-hidden />
          </button>
        </div>
      );
    default:
      return null;
  }
}

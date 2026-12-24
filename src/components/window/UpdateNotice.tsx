import { ArrowDownToLine, CircleArrowUp, RotateCw, TriangleAlert } from "lucide-react";
import type { UpdateState } from "../../lib/window/updates";
import { progressFraction, sizeLabel } from "../../lib/window/updateView";
import { errorText, t } from "../../lib/ui/i18n";
import { NoticeBar } from "../ui/NoticeBar";

type Props = {
  /** What `shownUpdate` left: never idle, checking or a failed check. */
  state: UpdateState;
  /** A turn or a background process is at work: the restart stops it. */
  running?: boolean;
  onDownload: () => void;
  onInstall: () => void;
  onDismiss: () => void;
  /** Opens About, where the announcement and the download are written out. */
  onDetails: () => void;
};

/**
 * The update, as the window's notice bar (`docs/71-auto-update.md`, decision
 * 6): what was released, no mark of its own — the offer's tint and the words
 * say the kind, and a sparkle beside them is decoration — one icon for the
 * step that moves it forward, and
 * `Details` for the announcement — About carries the same step as a button, so
 * the bar itself never has to be loud.
 */
export function UpdateNotice({ state, running = false, onDownload, onInstall, onDismiss, onDetails }: Props) {
  const download = (size: number | null) => {
    const weight = sizeLabel(size);
    const label = weight === null ? t("ui.updates.download") : t("ui.updates.download.size", { size: weight });
    return (
      <button type="button" className="iconbtn" onClick={onDownload} title={label} aria-label={label}>
        <ArrowDownToLine size={14} aria-hidden />
      </button>
    );
  };

  switch (state.state) {
    case "available": {
      const { version, size } = state.update;
      return (
        <NoticeBar
          tone="offer"
          icon={<CircleArrowUp size={14} aria-hidden />}
          text={t("ui.updates.available", { version })}
          action={download(size)}
          onDetails={onDetails}
          onDismiss={onDismiss}
          dismissLabel={t("ui.updates.dismiss")}
        />
      );
    }
    case "downloading": {
      const { version, size } = state.update;
      const { received, total } = state;
      const said = sizeLabel(received) ?? "";
      const whole = sizeLabel(total ?? size);
      return (
        <NoticeBar
          tone="offer"
          icon={<CircleArrowUp size={14} aria-hidden />}
          text={`${t("ui.updates.available", { version })} · ${
            whole === null ? t("ui.updates.progress.unknown", { received: said }) : t("ui.updates.progress", { received: said, total: whole })
          }`}
          progress={progressFraction(received, total)}
          onDetails={onDetails}
        />
      );
    }
    case "ready": {
      const label = t("ui.updates.install");
      return (
        <NoticeBar
          tone="offer"
          icon={<CircleArrowUp size={14} aria-hidden />}
          text={`${t("ui.updates.ready", { version: state.update.version })}${running ? ` · ${t("ui.updates.busy_turn")}` : ""}`}
          action={
            <button type="button" className="iconbtn" onClick={onInstall} title={label} aria-label={label}>
              <RotateCw size={14} aria-hidden />
            </button>
          }
          onDetails={onDetails}
        />
      );
    }
    case "failed": {
      const label = t("ui.updates.retry");
      return (
        <NoticeBar
          tone="danger"
          icon={<TriangleAlert size={14} aria-hidden />}
          text={errorText(state.error)}
          action={
            <button type="button" className="iconbtn" onClick={onDownload} title={label} aria-label={label}>
              <RotateCw size={14} aria-hidden />
            </button>
          }
          onDetails={onDetails}
          onDismiss={onDismiss}
          dismissLabel={t("ui.updates.dismiss")}
        />
      );
    }
    case "installing": {
      // No action and no close: the window is on its way out, and a press now
      // would reach only a process about to restart.
      return (
        <NoticeBar
          tone="offer"
          icon={<RotateCw size={14} className="notice-bar-spin" aria-hidden />}
          text={t("ui.updates.installing")}
        />
      );
    }
    default:
      return null;
  }
}

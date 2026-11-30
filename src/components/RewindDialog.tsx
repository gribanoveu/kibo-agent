import { t } from "../lib/i18n";
import { Modal } from "./Modal";
import type { RewindSkip } from "../lib/chat";
import type { RewindAsk } from "../hooks/useRewind";
import "./RewindDialog.css";

type Props = {
  /** What the rewind would do; `null` when closed. */
  asked: RewindAsk | null;
  /** A rewind with a summary is waiting for the model. */
  summarizing?: boolean;
  /** `summarize`: tell the agent what was tried in the part cut off. */
  onConfirm: (summarize: boolean) => void;
  onClose: () => void;
};

/** Why a file stays as it is, in the user's terms. */
export const SKIP_TEXT: Record<RewindSkip, string> = {
  notKept: "too large to have been kept",
  expired: "its copy was cleared after 30 days",
  changedBetween: "changed by something else between the agent's edits",
  changedSince: "changed since — left as it is",
  unsafePath: "outside the folder",
  writeFailed: "could not be written",
};

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** What rewinding the chat to before a message does to it and to the files. */
export function RewindDialog({ asked, summarizing = false, onConfirm, onClose }: Props) {
  const files = asked?.files ?? [];
  const ready = files.filter((file) => file.skip === null).length;
  return (
    <Modal
      title={t("ui.rewind.title")}
      open={asked !== null}
      onClose={onClose}
      wide={files.length > 0}
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={onClose} disabled={summarizing}>
            Cancel
          </button>
          <button type="button" className="btn btn-ghost" onClick={() => onConfirm(true)} disabled={summarizing}>
            {summarizing ? t("ui.rewind.summarizing") : t("ui.rewind.with_summary")}
          </button>
          <button type="button" className="btn btn-primary" onClick={() => onConfirm(false)} disabled={summarizing}>
            {t("ui.rewind")}
          </button>
        </>
      }
    >
      <p className="rewind-text">
        {t("ui.rewind.text")}
      </p>
      {files.length === 0 ? (
        <p className="rewind-text">{t("ui.rewind.no_files")}</p>
      ) : (
        <>
          <p className="rewind-text">
            {t("ui.rewind.files")}{" "}
            <b>{t("ui.rewind.files.count", { ready, left: files.length - ready })}</b>
          </p>
          <ul className="rewind-files">
            {files.map((file) => (
              <li key={file.path} className={file.skip ? "skipped" : undefined}>
                <span className="rewind-path">{file.path}</span>
                <span className="rewind-action">{file.action}</span>
                <span className="rewind-status">{file.skip ? SKIP_TEXT[file.skip] : "ready"}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      {asked && asked.unrecorded > 0 && (
        <p className="rewind-text">
          {plural(asked.unrecorded, "command or external tool", "commands or external tools")} ran after it — whatever{" "}
          {asked.unrecorded === 1 ? "it" : "they"} changed stays as it is.
        </p>
      )}
    </Modal>
  );
}

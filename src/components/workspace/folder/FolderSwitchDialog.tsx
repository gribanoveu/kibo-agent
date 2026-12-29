import { t } from "../../../lib/ui/i18n";
import { Modal } from "../../ui/Modal";
import type { SwitchBlock } from "../../../hooks/workspace/useFolderSwitch";
import "./FolderSwitchDialog.css";

type Props = {
  blocked: SwitchBlock | null;
  /** Stops the turns of these chats — the ones working in the folder that closes. */
  onStopAgent: (chats: string[]) => void;
  onClose: () => void;
};

const nameOf = (path: string | null | undefined) => path?.split(/[\\/]/).filter(Boolean).pop();

/** Says why a folder cannot close yet, or what closing it would end, before it does. */
export function FolderSwitchDialog({ blocked, onStopAgent, onClose }: Props) {
  const name = blocked?.kind === "agent" ? (nameOf(blocked.folder) ?? blocked.folder) : "";
  const closing = blocked?.kind === "processes" ? blocked.folders.map((path) => nameOf(path) ?? path).join(", ") : "";
  const agent = blocked?.kind === "agent";
  // A paused turn is ended by answering its card, not by Stop.
  const waiting = blocked?.kind === "agent" && blocked.waiting;

  return (
    <Modal
      title={
        waiting
          ? t("ui.switch.waiting.title")
          : agent
            ? t("ui.switch.working.title")
            : t("ui.switch.stop.title")
      }
      open={blocked !== null}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            {t("ui.common.cancel")}
          </button>
          {!waiting && (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                if (blocked?.kind === "agent") onStopAgent(blocked.chats);
                else blocked?.go();
                onClose();
              }}
            >
              {agent ? t("ui.switch.stop_agent") : t("ui.switch.stop_all")}
            </button>
          )}
        </>
      }
    >
      {waiting ? (
        <p className="switch-text">
          {t("ui.switch.waiting.text", { name })}
        </p>
      ) : blocked?.kind === "agent" ? (
        <p className="switch-text">
          {t("ui.switch.working.text", { name })}
        </p>
      ) : (
        blocked && (
          <>
            <p className="switch-text">
              {t("ui.switch.closing", { name: closing })}
            </p>
            <ul className="switch-processes">
              {blocked.processes.map((p) => (
                <li key={`p${p.id}`}>{p.command}</li>
              ))}
              {blocked.terminals.map((term) => (
                <li key={`term${term.id}`}>{t("ui.switch.terminal", { shell: term.shell })}</li>
              ))}
            </ul>
          </>
        )
      )}
    </Modal>
  );
}

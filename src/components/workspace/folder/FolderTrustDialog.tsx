import { Modal } from "../../ui/Modal";
import type { FolderTrust } from "../../../lib/config/skills";
import { t } from "../../../lib/ui/i18n";
import "./FolderTrustDialog.css";

type Props = {
  trust: FolderTrust | null;
  open: boolean;
  error: string | null;
  onDecide: (trusted: boolean) => void;
  /** Leaves it unanswered: asked again next time the folder opens. */
  onClose: () => void;
};

/** Asks whether the open folder's own skills and `/` commands may be loaded. */
export function FolderTrustDialog({ trust, open, error, onDecide, onClose }: Props) {
  const name = trust?.folder.split(/[\\/]/).filter(Boolean).pop() ?? t("ui.trust.this_folder");
  return (
    <Modal
      title={t("ui.trust.title")}
      open={open && trust !== null}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={() => onDecide(false)}>
            {t("ui.trust.no")}
          </button>
          <button type="button" className="btn btn-primary" onClick={() => onDecide(true)}>
            {t("ui.trust.yes")}
          </button>
        </>
      }
    >
      <p className="trust-text">
        {trust?.needed ? t("ui.trust.has", { name }) : t("ui.trust.none", { name })} {t("ui.trust.why")}
      </p>
      <p className="trust-text">
        {t("ui.trust.limit")}
      </p>
      {trust?.trusted != null && (
        <p className="trust-text">{t("ui.trust.now", { state: trust.trusted ? t("ui.trust.trusted") : t("ui.trust.untrusted") })}</p>
      )}
      {error && <p className="trust-error">{error}</p>}
    </Modal>
  );
}

import { t } from "../../../lib/ui/i18n";
import { Modal } from "../../ui/Modal";
import type { BranchConflict } from "../../../hooks/workspace/useBranchPicker";
import "./BranchConflictDialog.css";

type Props = {
  conflict: BranchConflict | null;
  onWorktree: (branch: string) => void;
  onClose: () => void;
};

/** A branch switch that was refused, and why. Nothing in the folder was touched. */
export function BranchConflictDialog({ conflict, onWorktree, onClose }: Props) {
  return (
    <Modal
      title={t("ui.conflict.title")}
      open={conflict !== null}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            {t("ui.common.cancel")}
          </button>
          <button type="button" className="btn btn-primary" onClick={() => conflict && onWorktree(conflict.branch)}>
            {t("ui.conflict.worktree")}
          </button>
        </>
      }
    >
      {conflict && (
        <>
          <p className="conflict-text">
            {t("ui.conflict.overwrite", { branch: conflict.branch })}
          </p>
          <ul className="conflict-paths">
            {conflict.paths.map((path) => (
              <li key={path}>{path}</li>
            ))}
          </ul>
          <p className="conflict-text">
            {t("ui.conflict.nothing", { branch: conflict.branch })}
          </p>
        </>
      )}
    </Modal>
  );
}

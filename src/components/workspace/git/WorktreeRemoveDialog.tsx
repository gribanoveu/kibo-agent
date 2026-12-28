import { t, type PluralBase } from "../../../lib/ui/i18n";
import { Modal } from "../../ui/Modal";
import type { WorktreeCheck } from "../../../lib/workspace/git";
import "./WorktreeRemoveDialog.css";

type Props = {
  /** The worktree to remove and what was found in it; `null` when closed. */
  asked: { path: string; check: WorktreeCheck } | null;
  /** The removal has begun: the folder closes and the chats are let go. */
  removing?: boolean;
  onConfirm: () => void;
  onClose: () => void;
};

const folderName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

/** What removing the open worktree deletes and keeps — or why it will not. */
export function WorktreeRemoveDialog({ asked, removing = false, onConfirm, onClose }: Props) {
  const check = asked?.check;
  // Refused before anyone clicks: the backend would refuse too.
  const dirty = (check?.dirty.length ?? 0) > 0;
  const loose = check !== undefined && check.branch === null && check.ownCommits > 0;
  const refused = dirty || loose;

  return (
    <Modal
      title={refused ? t("ui.wt.refused") : t("ui.wt.title")}
      open={asked !== null}
      onClose={onClose}
      footer={
        refused ? (
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            {t("ui.wt.close")}
          </button>
        ) : (
          <>
            <button type="button" className="btn btn-ghost" onClick={onClose} disabled={removing}>
              {t("ui.common.cancel")}
            </button>
            <button type="button" className="btn btn-primary" onClick={onConfirm} disabled={removing}>
              {t("ui.wt.remove")}
            </button>
          </>
        )
      }
    >
      {asked && check && dirty && (
        <>
          <p className="worktree-remove-text">{t("ui.wt.dirty.intro")}</p>
          <ul className="worktree-remove-paths">
            {check.dirty.map((path) => (
              <li key={path}>{path}</li>
            ))}
          </ul>
          <p className="worktree-remove-text">
            {t("ui.wt.dirty.nothing")}
          </p>
        </>
      )}
      {asked && check && !dirty && loose && (
        <p className="worktree-remove-text">
          {t("ui.wt.loose", { commits: t("ui.wt.commit" as PluralBase, { count: check.ownCommits }) })}
        </p>
      )}
      {asked && check && !refused && (
        <ul className="worktree-remove-facts">
          <li>
            {t("ui.wt.folder", { folder: folderName(asked.path), main: folderName(check.main) })}
          </li>
          <li>
            {check.chats === 0
              ? t("ui.wt.no_chats")
              : t("ui.wt.chats" as PluralBase, { count: check.chats })}
          </li>
          {check.branch && (
            <li>
              {check.keepsBranch ? (
                <>
                  {t("ui.wt.branch_kept", { branch: check.branch })}
                  {check.ownCommits > 0
                    ? t("ui.wt.branch_kept.commits", {
                        commits: t("ui.wt.commit" as PluralBase, { count: check.ownCommits }),
                      })
                    : t("ui.wt.branch_kept.not_made")}
                </>
              ) : (
                <>{t("ui.wt.branch_deleted", { branch: check.branch })}</>
              )}
            </li>
          )}
        </ul>
      )}
    </Modal>
  );
}

import { Folder, FolderPlus, GitBranch, GitFork, Trash2, X } from "lucide-react";
import { Dropdown } from "../../ui/Dropdown";
import type { RecentFolder } from "../../../lib/chat/chat";
import type { BranchRef } from "../../../lib/workspace/git";
import "./FolderTab.css";
import { t, useT } from "../../../lib/ui/i18n";

/** Not a path: no folder is called this. */
const PICK = "\u0000pick";

const folderName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

/**
 * The folder menu's rows: each folder the last one first, and a worktree
 * straight under the folder it was made from, marked as belonging to it. One
 * whose folder is not in the list stays where it falls, said to be one but
 * not drawn under a folder it does not belong to.
 */
export function folderOptions(recent: RecentFolder[]) {
  const trimmed = (path: string) => path.replace(/[\\/]+$/, "");
  const listed = new Set(recent.map((one) => trimmed(one.path)));
  const row = (one: RecentFolder, nested = false) =>
    one.worktreeOf
      ? { value: one.path, label: folderName(one.path), hint: t("ui.composer.folder.worktree_of", { name: folderName(one.worktreeOf) }), nested, worktree: true }
      : { value: one.path, label: folderName(one.path), hint: one.path, worktree: false };
  return recent.flatMap((one) => {
    if (one.worktreeOf) return listed.has(trimmed(one.worktreeOf)) ? [] : [row(one)];
    const own = recent.filter((other) => other.worktreeOf && trimmed(other.worktreeOf) === trimmed(one.path));
    return [row(one), ...own.map((other) => row(other, true))];
  });
}

type Props = {
  /** The open folder; `null` when nothing is open. */
  path: string | null;
  /** Folders opened lately, the last one first. */
  recent: RecentFolder[];
  onOpenFolder: (path: string) => void;
  onPickFolder: () => void;
  /** Offered on each worktree in the folder menu, except the open one. */
  onRemoveWorktree?: (path: string) => void;
  /** Offered on every folder in the menu: the entry goes, nothing else. */
  onForgetFolder?: (path: string) => void;
  /** The main working tree, when the folder is a git worktree of it. */
  worktreeOf?: string | null;
  /** The git branch checked out in the folder; `null` outside a repository. */
  branch?: string | null;
  /** Switch the folder's branch, or start a worktree from one. Without it
      the branch is only shown. */
  branchPicker?: {
    branches: BranchRef[];
    onOpen: () => void;
    onPick: (name: string) => void;
    /** Why the branch cannot be switched now — a turn is working in it. */
    locked?: string;
    /** Makes a worktree from this branch straight away — the direct gesture,
        no toggle and no base to pick first. */
    onWorktreeFrom?: (name: string) => void;
  };
  /** The chat on screen has started: its folder is its own, shown and not
      chosen here, and its branch is left to Overview — a new chat is where a
      folder and a branch are picked. */
  folderFixed?: boolean;
};

/** Where the next message will be worked on: the folder, and for a new chat its branch. Sits
    right under the composer — this is read before sending, not looked up in the
    sidebar. */
export function FolderTab({
  path,
  recent,
  onOpenFolder,
  onPickFolder,
  onRemoveWorktree,
  onForgetFolder,
  branch = null,
  worktreeOf = null,
  branchPicker,
  folderFixed = false,
}: Props) {
  useT();
  const shownBranch = branch || "";
  const branchShown = path && branch && !folderFixed;
  return (
    <div className={`folder-tab${path ? "" : " no-folder"}`} data-tour="folder">
      <Dropdown
        locked={folderFixed && !!path}
        title={
          (folderFixed && path ? t("ui.composer.folder.fixed", { path }) : null) ??
          (path && worktreeOf
            ? t("ui.composer.folder.worktree_title", { parent: worktreeOf, path })
            : (path ?? t("ui.composer.folder.empty")))
        }
        heading={t("ui.composer.folder.heading")}
        label={
          path && worktreeOf ? (
            // Named after the repository it belongs to: the worktree's own
            // folder name says no more than the branch beside it.
            <span className="folder-tab-name in-worktree">
              <GitFork size={13} />
              <span className="folder-tab-text">{folderName(worktreeOf)}</span>
              <span className="folder-tab-tag">worktree</span>
            </span>
          ) : (
            <span className="folder-tab-name">
              {path ? <Folder size={13} /> : <FolderPlus size={13} />}
              <span className="folder-tab-text">{path ? folderName(path) : t("ui.composer.folder.select")}</span>
            </span>
          )
        }
        value={path ?? ""}
        options={[
          ...folderOptions(recent).map(({ worktree, ...row }) => {
            if (worktree && onRemoveWorktree) {
              return {
                ...row,
                action: {
                  icon: <Trash2 size={13} />,
                  // The open one runs processes and terminals, watched
                  // and indexed; they stop only when another folder opens.
                  title:
                    row.value === path
                      ? t("ui.composer.folder.remove_open")
                      : t("ui.composer.folder.remove"),
                  unavailable: row.value === path,
                  onRun: () => onRemoveWorktree(row.value),
                },
              };
            }
            if (!onForgetFolder) return row;
            // The folder itself is left alone, so the open one is offered
            // too: the entry goes, and the next launch opens another.
            return {
              ...row,
              action: {
                icon: <X size={13} />,
                title: t("ui.composer.folder.forget"),
                onRun: () => onForgetFolder(row.value),
              },
            };
          }),
          { value: PICK, label: t("ui.composer.folder.open") },
        ]}
        onPick={(value) => (value === PICK ? onPickFolder() : value !== path && onOpenFolder(value))}
      />
      {branchShown && branchPicker && (
        <Dropdown
          // Openable even while a turn locks switching: the worktree rows are
          // the way round it, so they must stay reachable; the pick itself is
          // refused upstream with the reason.
          locked={false}
          title={branchPicker.locked ?? t("ui.composer.branch.switch")}
          heading={t("ui.composer.branch.heading")}
          note={branchPicker.locked}
          label={
            <span className="folder-tab-name">
              <GitBranch size={12} />
              <span className="folder-tab-text">{shownBranch}</span>
            </span>
          }
          value={shownBranch}
          options={branchPicker.branches.map((one) => ({
            value: one.name,
            hint: one.remote ? t("ui.composer.branch.remote") : undefined,
            // The direct gesture: a worktree from this branch, made now.
            ...(branchPicker.onWorktreeFrom
              ? {
                  action: {
                    icon: <GitFork size={13} />,
                    title: t("ui.composer.branch.worktree_from", { name: one.name }),
                    onRun: () => branchPicker.onWorktreeFrom!(one.name),
                  },
                }
              : {}),
          }))}
          emptyLabel={t("ui.composer.branch.loading")}
          onOpen={branchPicker.onOpen}
          onPick={branchPicker.onPick}
        />
      )}
      {branchShown && !branchPicker && (
        <span className="folder-tab-branch" title={t("ui.composer.branch.current")}>
          <GitBranch size={12} />
          <span>{branch}</span>
        </span>
      )}
    </div>
  );
}

import { useCallback, useState } from "react";
import { gitWorktreeCheck, gitWorktreeRemove, type WorktreeCheck, type WorktreeRemoved } from "../../lib/workspace/git";
import { errorText } from "../../lib/ui/i18n";

type Deps = {
  notify: (message: string) => void;
  /** The folder list, read again once the worktree is gone from it. */
  refreshRecent: () => void;
  /** Lets the window go of the worktree before it is deleted — closes its
      folder and stops its chats; `false` refuses the removal and nothing goes. */
  beforeRemove?: (path: string) => Promise<boolean>;
};

/** What the toast says once it is done. */
export function describeRemoval({ branchKept, chatsRemoved }: WorktreeRemoved) {
  const chats = chatsRemoved === 0 ? "" : chatsRemoved === 1 ? " with its chat" : ` with its ${chatsRemoved} chats`;
  const branch = branchKept ? ` — branch ${branchKept} kept` : "";
  return `Worktree removed${chats}${branch}`;
}

/**
 * Removing a worktree from the folder list: its state is read and shown
 * first, then the folder is deleted with its chats. Never the open folder —
 * the list offers that one's button disabled, and the backend refuses it.
 *
 * Nothing uncommitted is ever deleted: the backend refuses, and the dialog
 * says so before anyone clicks.
 */
export function useWorktreeRemoval({ notify, refreshRecent, beforeRemove }: Deps) {
  const [asked, setAsked] = useState<{ path: string; check: WorktreeCheck } | null>(null);
  // Letting go of the folder and its chats takes a moment; the question stays
  // up meanwhile and cannot be dismissed or asked again.
  const [removing, setRemoving] = useState(false);

  const ask = useCallback(
    async (path: string) => {
      try {
        setAsked({ path, check: await gitWorktreeCheck(path) });
      } catch (e) {
        notify(errorText(e));
      }
    },
    [notify],
  );

  const close = useCallback(() => {
    if (!removing) setAsked(null);
  }, [removing]);

  const confirm = useCallback(async () => {
    if (!asked || removing) return;
    setRemoving(true);
    try {
      // Refused: the dialog stays up with the reason said by whoever refused.
      if (beforeRemove && !(await beforeRemove(asked.path))) return;
      try {
        notify(describeRemoval(await gitWorktreeRemove(asked.path)));
      } catch (e) {
        notify(errorText(e));
      }
      setAsked(null);
    } finally {
      setRemoving(false);
      refreshRecent();
    }
  }, [asked, removing, beforeRemove, notify, refreshRecent]);

  return { asked, removing, ask, close, confirm };
}

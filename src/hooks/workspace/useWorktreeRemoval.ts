import { useCallback, useState } from "react";
import { gitWorktreeCheck, gitWorktreeRemove, type WorktreeCheck, type WorktreeRemoved } from "../../lib/workspace/git";
import { errorText } from "../../lib/ui/i18n";

type Deps = {
  notify: (message: string) => void;
  /** The folder list, read again once the worktree is gone from it. */
  refreshRecent: () => void;
  /** Lets the window go of the worktree before it is deleted — its chats
      stop and its folder closes; `false` refuses the removal and nothing goes. */
  beforeRemove?: (path: string) => Promise<boolean>;
  /** Once the worktree is gone: what was kept for its chats goes now — a
      refused removal leaves the drafts where they were. */
  afterRemove?: (path: string) => void;
};

/** What letting go of a worktree's chats and folder came to. */
export type ReleaseOutcome = "ok" | "chat" | "close";

type Release = {
  /** The worktree's chats, read while its folder is still open. */
  chats: string[];
  /** A chat that is working now: a turn keeps its own folder (F-8.7). */
  busy: (id: string) => boolean;
  /** Forgets a chat's session; `false` when it cannot be let go yet. */
  discard: (id: string) => Promise<boolean>;
  /** Closes the folder, stopping what runs in it; `false` leaves it open. */
  close: () => Promise<boolean>;
};

/**
 * Lets the window go of a worktree before the backend deletes it: every chat
 * of it is let go — one that cannot refuses the whole removal before the
 * others are touched — and then its folder closes. What is kept for the chats
 * (drafts, pictures) is not erased here: that waits for the worktree itself
 * to be gone (`afterRemove`), for a removal can still be refused.
 */
export async function releaseWorktree({ chats, busy, discard, close }: Release): Promise<ReleaseOutcome> {
  if (chats.some(busy)) return "chat";
  for (const id of chats) if (!(await discard(id))) return "chat";
  return (await close()) ? "ok" : "close";
}

/** What the toast says once it is done. */
export function describeRemoval({ branchKept, chatsRemoved }: WorktreeRemoved) {
  const chats = chatsRemoved === 0 ? "" : chatsRemoved === 1 ? " with its chat" : ` with its ${chatsRemoved} chats`;
  const branch = branchKept ? ` — branch ${branchKept} kept` : "";
  return `Worktree removed${chats}${branch}`;
}

/**
 * Removing a worktree: its state is read and shown first — while its folder may
 * still be open, so its chats keep their tabs until the user confirms — then,
 * on confirm, the window lets go of it (`beforeRemove`: its chats stop and its
 * folder closes), the backend deletes it with its chats, and what was kept for
 * those chats goes (`afterRemove`).
 *
 * Nothing uncommitted is ever deleted: the backend refuses, and the dialog
 * says so before anyone clicks.
 */
export function useWorktreeRemoval({ notify, refreshRecent, beforeRemove, afterRemove }: Deps) {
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
        afterRemove?.(asked.path);
      } catch (e) {
        notify(errorText(e));
      }
      setAsked(null);
    } finally {
      setRemoving(false);
      refreshRecent();
    }
  }, [asked, removing, beforeRemove, afterRemove, notify, refreshRecent]);

  return { asked, removing, ask, close, confirm };
}

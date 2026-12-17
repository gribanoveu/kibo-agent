import { useEffect, useRef } from "react";

type Agent = {
  turn: { blocks: readonly unknown[] };
  open: (id: string) => Promise<boolean> | boolean;
  reset: () => void;
};

/** The chat a press moved to its worktree: the object is what tells one wait from another. */
type MovedChat = { id: string; path: string; continue?: boolean };

/**
 * Which conversation the thread shows as the folder changes.
 *
 * At launch the app comes back where it was: in the folder it reopened, the
 * conversation touched last (`latest` — the list is newest first). Once;
 * after that an empty thread is the user's choice.
 *
 * On a switch the thread starts fresh: the thread shows a chat of the active
 * folder. A chat left behind — its turn still working, too (F-8.7) — stays
 * in its own folder's list and is saved there.
 */
export function useFolderConversation(
  path: string | null,
  resumed: boolean,
  latest: string | undefined,
  agent: Agent,
  moved?: MovedChat | null,
  onMoved?: (opened: boolean, moved: MovedChat) => void,
) {
  const reopened = useRef(false);
  useEffect(() => {
    if (reopened.current || !resumed || !latest) return;
    reopened.current = true;
    if (agent.turn.blocks.length === 0) void agent.open(latest);
  }, [resumed, latest, agent]);

  const shown = useRef(path);
  const movedOpened = useRef<MovedChat | null>(null);
  // Read when the move lands, not from the render that started it: by then
  // another chat may have been picked, and with it a newer callback.
  const openNow = useRef(agent.open);
  const onMovedNow = useRef(onMoved);
  useEffect(() => {
    openNow.current = agent.open;
    onMovedNow.current = onMoved;
  });
  useEffect(() => {
    if (shown.current && path !== shown.current) {
      // The launch's comeback is over once the user moves: a folder opened
      // later starts empty, even if the first one had no chat to reopen.
      reopened.current = true;
      agent.reset();
    }
    shown.current = path;
    // A moved chat is reopened only once its worktree is actually open; doing
    // it after the invoke alone would race the folder-change reset above. It
    // opens once, however many times a render looks at it, and the caller is
    // told whether it did — and of which wait, by the object it was handed.
    if (moved && moved.path === path && movedOpened.current !== moved) {
      movedOpened.current = moved;
      const landed = moved;
      void Promise.resolve()
        .then(() => openNow.current(landed.id))
        .then(
          (opened) => onMovedNow.current?.(Boolean(opened), landed),
          () => onMovedNow.current?.(false, landed),
        );
    }
  }, [path, agent, moved]);
}

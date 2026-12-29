import { useEffect, useRef, useState } from "react";
import { type ApprovalMode, getRememberScope, type RememberScope, restoreApprovalMode, setApprovalMode, setRememberScope } from "../../lib/chat/chat";
import { errorText } from "../../lib/ui/i18n";

/**
 * The composer's Ask / Auto / Full access, remembered per chat or per folder
 * (Settings says which), and put back whenever the chat, the folder or that
 * choice changes. Full access is never put back from memory: the backend
 * keeps it for the chat it was turned on in, and asking about another chat
 * leaves it there, until that chat picks another mode, the folder closes or
 * the app ends.
 *
 * The backend holds and enforces it; this follows. `onRestoredAuto` is told
 * when Auto comes back on by itself — the next write happens without anyone
 * being asked, which is worth saying even when it was chosen long ago.
 */
export function useApprovalMemory(chatId: string | null, folder: string | null, onRestoredAuto: () => void, folderless = false) {
  const [mode, setMode] = useState<ApprovalMode>("ask");
  const [remember, setRemember] = useState<RememberScope>("chat");
  // Read by the restore, which must not re-run each time the value moves.
  const current = useRef<ApprovalMode>("ask");
  // Bumped by every restore and pick: a restore answered after the user
  // picked, or after the chat changed again, is stale and dropped.
  const seq = useRef(0);
  const adopt = (next: ApprovalMode) => {
    current.current = next;
    setMode(next);
  };

  useEffect(() => {
    getRememberScope().then(setRemember, () => {});
  }, []);

  useEffect(() => {
    const mine = ++seq.current;
    restoreApprovalMode(chatId, folderless).then(
      (restored) => {
        if (mine !== seq.current) return;
        if (restored === "auto" && current.current !== "auto") onRestoredAuto();
        adopt(restored);
      },
      () => {},
    );
  }, [chatId, folder, remember, folderless]);

  /** Moves after the backend agreed; the reason on failure. */
  const pick = async (next: ApprovalMode): Promise<string | null> => {
    seq.current++;
    try {
      await setApprovalMode(next, chatId, folderless);
      adopt(next);
      return null;
    } catch (e) {
      return errorText(e);
    }
  };

  const pickRemember = async (next: RememberScope): Promise<string | null> => {
    try {
      await setRememberScope(next);
      setRemember(next);
      return null;
    } catch (e) {
      return errorText(e);
    }
  };

  return { mode, pick, remember, pickRemember };
}

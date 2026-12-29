import { useCallback, useEffect, useRef, useState } from "react";
import type { ImagePart } from "../../lib/chat/images";
import { COMMIT_REQUEST, type Offer, PULL_REQUEST, PULL_REQUEST_ON_SERVER, REVIEW_REQUEST, SYNC_BASE } from "../../lib/chat/offer";
import { continueInWorktree, exportChat, moveChatToWorktree } from "../../lib/chat/savedChats";
import { pickSavePath } from "../../lib/ui/dialog";
import { withLanguageReminder, type ReplyLanguage } from "../../lib/settings/settings";
import type { ConversationMode } from "../../lib/chat/chat";
import { STAY } from "./useSidebarActions";
import type { useAgentTurn } from "./useAgentTurn";
import type { useChatHistory } from "./useChatHistory";
import type { useFolderSwitch } from "../workspace/useFolderSwitch";
import type { usePlainChat } from "./usePlainChat";
import type { useWorkspace } from "../workspace/useWorkspace";
import { errorText, t } from "../../lib/ui/i18n";

/** What "Implement in Agent mode" says on the user's behalf. Shown in the transcript like anything they type. */
const IMPLEMENT_PLAN = "Implement the plan above. Work through the checklist in order.";

/** A chat to open once its folder is the active one; `continue` is the press on the worktree offer. */
export type PendingChat = { id: string; path: string; continue?: boolean };

/**
 * Getting a chat on screen and a message out of the box: picking a chat (of
 * another folder too), starting a new one, sending, the offers after an
 * answer, folding the history, and writing the conversation out as a file.
 */
export function useChatRouting({
  agentMode,
  agent,
  plain,
  history,
  workspace,
  folderSwitch,
  conversation,
  replyLanguage,
  notify,
  focusComposer,
  leavePage,
  worktreeMain,
  pullRequestsOn,
  openPlan,
  askWorktreeRemoval,
}: {
  agentMode: boolean;
  agent: Pick<ReturnType<typeof useAgentTurn>, "chatId" | "turn" | "open" | "reset" | "send" | "compact" | "compacting" | "setDraftFolderless">;
  plain: Pick<ReturnType<typeof usePlainChat>, "open" | "newChat">;
  history: Pick<ReturnType<typeof useChatHistory>, "chats" | "folderOf" | "folderlessIds" | "folderlessChats">;
  workspace: Pick<ReturnType<typeof useWorkspace>, "path" | "open" | "pick" | "close">;
  folderSwitch: Pick<ReturnType<typeof useFolderSwitch>, "guard">;
  conversation: { value: ConversationMode; pick: (mode: ConversationMode) => Promise<string | null> };
  replyLanguage: ReplyLanguage;
  notify: (msg: string) => void;
  focusComposer: () => void;
  leavePage: () => void;
  giveBack: (text: string, images?: ImagePart[]) => void;
  /** The main checkout when the open folder is a worktree of it (`useWorktreeOf`). */
  worktreeMain: string | null;
  /** Bitbucket in Catalog is on: the PR offer names the app's own tool. */
  pullRequestsOn: boolean;
  /** Opens the Plan tab: the plan card leads there, implementation starts in it. */
  openPlan: () => void;
  /** Opens the removal dialog for a worktree the chat has already left. */
  askWorktreeRemoval: (path: string) => void;
}) {
  // A chat to open once its folder is the active one: one moved to its
  // worktree, or one of another folder picked in the sidebar. Opened only
  // then, or the folder change's reset of the thread would close it again.
  // `continue` is the user's press on the worktree offer: the chat goes on
  // with its work in the new worktree once it is on screen.
  const [pendingChat, setPendingChat] = useState<PendingChat | null>(null);
  // An unsaved draft chosen to work without a folder while a project may stay
  // open in the window. `newChat` and `selectChat` clear it, and so does a
  // folder opening from outside this draft.
  const [folderlessDraft, setFolderlessDraft] = useState(false);
  const setDraftFolderless = agent.setDraftFolderless;
  useEffect(() => {
    setDraftFolderless(false);
    setFolderlessDraft(false);
  }, [workspace.path, setDraftFolderless]);
  // What is waiting now, read when the open lands: by then it may already be
  // another chat's.
  const pendingNow = useRef(pendingChat);
  useEffect(() => {
    pendingNow.current = pendingChat;
  });
  // A press twice over one move is one move: while a move of a chat is on
  // its way, another press on it does nothing. One entry per chat: a move of
  // one chat ending must not free another's.
  const moving = useRef(new Set<string>());
  // Only the wait that was asked to open is this call's to clear and, if the
  // press was a move's, to go on with — the object itself, not the id: a chat
  // picked since waits as an object of its own, even the same chat, and keeps
  // waiting.
  const pendingChatOpened = useCallback(
    (opened: boolean, moved: PendingChat) => {
      const still = pendingNow.current === moved;
      setPendingChat((waiting) => (waiting === moved ? null : waiting));
      if (opened && still && moved.continue) {
        void continueInWorktree(moved.id).catch((e) => notify(errorText(e)));
      }
    },
    [notify],
  );

  // A chat of another folder makes that folder the active one first (F-8.6):
  // the right panel and the next new chat follow the chat on screen.
  const selectChat = (id: string, folder: string | null = agentMode ? history.folderOf(id) : null) => {
    leavePage();
    setDraftFolderless(false);
    setFolderlessDraft(false);
    // A folderless chat lives in its session directory: its folder never
    // opens in the window, and an open project folder stays open behind it.
    const folderless = agentMode && history.folderlessIds.includes(id);
    if (agentMode && !folderless && folder && folder !== workspace.path) {
      return void folderSwitch.guard(() => {
        const placed: PendingChat = { id, path: folder };
        setPendingChat(placed);
        // A failed open drops only its own wait, not one picked since.
        void workspace.open(folder).then((opened) => opened || setPendingChat((pending) => (pending === placed ? null : pending)));
      });
    }
    // A chat of another folder still on its way is not opened over this one,
    // picked since.
    setPendingChat(null);
    // A chat that did not open shows its error in its place; there is no
    // refusal of the open's own to announce.
    void (agentMode ? agent.open(id) : plain.open(id));
  };

  // The conversation just left is already on disk and stays in the sidebar;
  // this only stops pointing at it.
  const newChat = () => {
    leavePage();
    setPendingChat(null);
    setDraftFolderless(false);
    setFolderlessDraft(false);
    if (!agentMode) {
      if (!plain.newChat()) return notify(STAY());
      return focusComposer();
    }
    if (!agent.reset()) return notify(STAY());
    focusComposer();
  };

  // The section's "+": in the active folder an ordinary new chat; in another
  // one the folder becomes active, and its change starts the thread afresh.
  const newChatIn = (folder: string) => {
    setPendingChat(null);
    setDraftFolderless(false);
    setFolderlessDraft(false);
    if (folder === workspace.path) return newChat();
    leavePage();
    void folderSwitch.guard(() => void workspace.open(folder));
  };

  // The sidebar section's «+»: a fresh thread marked folderless before its
  // first message, leaving every open project folder open behind it.
  const newFolderlessChat = () => {
    leavePage();
    setPendingChat(null);
    if (!agent.reset()) return notify(STAY());
    agent.setDraftFolderless(true);
    setFolderlessDraft(true);
    focusComposer();
  };

  // FolderTab's «Без папки» before the first message: only marks this draft,
  // without resetting the thread or opening/closing any folder.
  const pickFolderlessDraft = () => {
    if (agent.setDraftFolderless(true)) setFolderlessDraft(true);
  };

  // Picking a project folder for a draft that was marked folderless — or one
  // whose session is still marked even though the routing flag is not.
  const clearFolderlessDraft = () => {
    setDraftFolderless(false);
    setFolderlessDraft(false);
  };

  // The window the meter is drawn against.
  const busy = agent.turn.status === "running" || agent.turn.status === "awaitingApproval";
  const compactNow = async () => {
    if (busy) return notify(t("ui.chat.busy"));
    // A pass already folding this chat's history: the call would only come back
    // empty, and "nothing to fold" is not what happened.
    if (agent.compacting) return notify(t("ui.chat.compacting"));
    const folded = await agent.compact(true);
    // The reason comes back from the call: the hook's error is a render behind.
    if (folded !== true) notify(typeof folded === "string" ? folded : t("ui.chat.nothing_to_fold"));
  };

  // No folder picker here: with no project folder (or a folderless draft/chat)
  // the message goes to the chat's own session directory — nothing typed is
  // returned for a picker closed, and `FolderTab` is where a folder is chosen.
  // `command`, when given, is what the model gets in place of `text` — a `/`
  // command's prompt — with the reply language said at its end.
  const send = async (text: string, command?: string, images: ImagePart[] = []) => {
    const sent = command === undefined ? undefined : withLanguageReminder(command, replyLanguage);
    agent.send(text, sent, images);
  };

  // The mode first, and only then the message: the backend reads the mode
  // when the turn starts, and a turn sent a moment early would still be a
  // plan that cannot write.
  const implement = async () => {
    const failed = await conversation.pick("agent");
    if (failed) return notify(failed);
    // Not `send`: that would drop the checklist the plan came with.
    agent.send(IMPLEMENT_PLAN, undefined, [], true);
  };

  const pickOffer = async (offer: Offer) => {
    const kind = offer.kind;
    // The model's own suggestion: pressing sends exactly what it wrote.
    if (kind === "message") {
      if (!offer.text) return;
      return send(offer.text);
    }
    if (kind === "review") return send(REVIEW_REQUEST);
    if (kind === "commit") return send(COMMIT_REQUEST);
    if (kind === "pullRequest") return send(pullRequestsOn ? PULL_REQUEST_ON_SERVER : PULL_REQUEST);
    if (kind === "syncBase") return send(SYNC_BASE);
    if (kind === "cleanup") {
      const path = workspace.path;
      // Not silent: the card is pressable, so an unknown main checkout has to
      // say why nothing follows — the folder list can still remove it.
      if (!path || !worktreeMain) {
        return notify(t("ui.chat.worktree_unknown"));
      }
      // Closing a worktree stops its processes and terminals, and an open
      // folder is never removable: the guard asks first — a turn still
      // working there keeps the window where it is — and then the main
      // checkout opens, this folder closes, and the removal dialog reads
      // what is left to take.
      return folderSwitch.guard(
        async () => {
          if (!(await workspace.open(worktreeMain))) return;
          if (!(await workspace.close(path))) return;
          askWorktreeRemoval(path);
        },
        undefined,
        [path],
      );
    }
    // The plan is read before it is implemented: the card only opens the tab.
    if (kind === "plan") return openPlan();
    const id = agent.chatId;
    if (!id) return;
    if (moving.current.has(id)) return;
    moving.current.add(id);
    try {
      const path = await moveChatToWorktree(id, offer.base);
      // The press is the user's go-ahead: once the chat is open in the new
      // worktree, the app asks for the turn that goes on with its work there.
      const placed: PendingChat = { id, path, continue: true };
      setPendingChat(placed);
      // The worktree opens beside the folder: the neighbouring chat keeps its
      // running processes, terminals and checkout.
      if (!(await workspace.open(path))) {
        setPendingChat((waiting) => (waiting === placed ? null : waiting));
      }
      // The lists re-read as the worktree joins the open folders.
    } catch (e) {
      // A move that failed leaves whatever waited before it alone.
      notify(errorText(e));
    } finally {
      moving.current.delete(id);
    }
  };

  // The conversation as a file, for reading it somewhere else. Only what is
  // on disk can be written out — a turn saves when it comes to rest, so this
  // exports everything up to the one still running.
  const exportOpenChat = async () => {
    const chat = [...history.chats, ...history.folderlessChats].find((one) => one.id === agent.chatId);
    if (!chat) return notify(t("ui.chat.nothing_to_export"));
    const path = await pickSavePath(chat.title, "md");
    if (!path) return;
    try {
      await exportChat(chat.id, path);
      notify(t("ui.chat.exported_to", { name: path.split("/").pop() ?? path }));
    } catch (e) {
      notify(errorText(e));
    }
  };

  return {
    pendingChat,
    pendingChatOpened,
    selectChat,
    newChat,
    newChatIn,
    newFolderlessChat,
    folderlessDraft,
    pickFolderlessDraft,
    clearFolderlessDraft,
    send,
    pickOffer,
    implement,
    exportOpenChat,
    compactNow,
  };
}

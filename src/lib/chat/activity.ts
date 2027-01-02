import type { ChatActivity } from "../../types";
import type { TurnState, TurnStatus } from "../chatTurnReducer";
import type { MessageKey } from "../ui/i18n";
import type { ChatSummary } from "./savedChats";

export const activityLabel = {
  awaitingApproval: "ui.shell.approval_needed",
  failed: "ui.shell.failed_background",
  running: "ui.shell.turn_running",
  finished: "ui.shell.finished_background",
} satisfies Record<ChatActivity, MessageKey>;

export type UnseenOutcome = "finished" | "failed" | null;

/** Both chat modes append a coded notice in the same update that ends a
 * failed turn. Remember that outcome even if other notices arrive later. */
export function unseenOutcome(before: TurnStatus, turn: TurnState, background: boolean): UnseenOutcome {
  if (!background || (before !== "running" && before !== "awaitingApproval") || turn.status !== "done") return null;
  const last = turn.blocks[turn.blocks.length - 1];
  return last?.kind === "notice" && last.code === "ui.chat.turn_failed" ? "failed" : "finished";
}

const priority: Record<ChatActivity, number> = { awaitingApproval: 4, failed: 3, running: 2, finished: 1 };

/** The signal and its destination are one choice. Keep list order on ties. */
export function projectActivity(chats: ChatSummary[], activity: Record<string, ChatActivity>) {
  let best: { id: string; status: ChatActivity } | undefined;
  for (const chat of chats) {
    const status = activity[chat.id];
    if (!chat.archived && status && (!best || priority[status] > priority[best.status])) {
      best = { id: chat.id, status };
    }
  }
  return best;
}

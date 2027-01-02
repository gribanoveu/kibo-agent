import { CircleCheck, CircleX, Loader2, MessageCircleQuestion } from "../icons";
import { activityLabel } from "../../lib/chat/activity";
import { t } from "../../lib/ui/i18n";
import type { ChatActivity } from "../../types";
import "./ChatActivityIcon.css";

const icons = {
  running: Loader2,
  awaitingApproval: MessageCircleQuestion,
  failed: CircleX,
  finished: CircleCheck,
} satisfies Record<ChatActivity, typeof Loader2>;

export function ChatActivityIcon({ status, project = false }: { status: ChatActivity; project?: boolean }) {
  const Icon = icons[status];
  return (
    <Icon
      className={`chat-activity ${status}${project ? " project-signal" : ""}`}
      size={14}
      role="img"
      aria-label={t(activityLabel[status])}
    />
  );
}

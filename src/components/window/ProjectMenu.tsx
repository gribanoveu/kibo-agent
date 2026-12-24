import { ArrowDown, ArrowUp, Plus, X } from "lucide-react";
import { t } from "../../lib/ui/i18n";
import { ChatMenu } from "../chat/ChatMenu";

type Props = {
  onNewChat?: () => void;
  onMoveUp?: () => void;
  onMoveDown?: () => void;
  onClose: () => void;
  projectName?: string;
};

/** The rail and the history dialog act on the same workspace order. */
export function ProjectMenu({ projectName, onNewChat, onMoveUp, onMoveDown, onClose }: Props) {
  return (
    <ChatMenu
      title={projectName ? t("ui.shell.project_actions", { name: projectName }) : undefined}
      items={[
        ...(onNewChat ? [{ id: "new", label: t("ui.shell.new_chat"), icon: <Plus size={14} />, onSelect: onNewChat }] : []),
        ...(projectName || onMoveUp || onMoveDown ? [
          {
            id: "up", label: t("ui.shell.move_up"), icon: <ArrowUp size={14} />,
            disabled: !onMoveUp, hint: onMoveUp ? undefined : t("ui.shell.already_first"), onSelect: () => onMoveUp?.(),
          },
          {
            id: "down", label: t("ui.shell.move_down"), icon: <ArrowDown size={14} />,
            disabled: !onMoveDown, hint: onMoveDown ? undefined : t("ui.shell.already_last"), onSelect: () => onMoveDown?.(),
          },
        ] : []),
        {
          id: "close", label: t(projectName ? "ui.shell.close_project" : "ui.shell.close_folder"),
          icon: <X size={14} />, divided: true, onSelect: onClose,
        },
      ]}
    />
  );
}

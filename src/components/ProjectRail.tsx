import { useEffect, useRef } from "react";
import { FolderPlus } from "lucide-react";
import { t } from "../lib/i18n";
import type { ChatSummary } from "../lib/savedChats";
import type { ChatActivity } from "../types";
import "./ProjectRail.css";

type Props = {
  projects: { path: string | null; chats: ChatSummary[] }[];
  activeFolder: string | null;
  activeChat: string | null;
  activity: Record<string, ChatActivity>;
  onSelect: (id: string, path: string) => void;
  onNew: (path: string) => void;
  onHistory: (path: string) => void;
  onAdd: () => void;
};

function initials(path: string) {
  const name = path.split(/[\\/]/).filter(Boolean).pop() || path;
  const words = name.split(/[\s._-]+/).filter(Boolean);
  return (words.length > 1 ? words[0][0] + words[words.length - 1][0] : name.slice(0, 2)).toUpperCase();
}

export function ProjectRail({ projects, activeFolder, activeChat, activity, onSelect, onNew, onHistory, onAdd }: Props) {
  // A workspace can become active before its chat has loaded. Only remember
  // a selection once the chat belongs to this project.
  const last = useRef(new Map<string, string>());
  useEffect(() => {
    if (activeFolder && activeChat && projects.find((p) => p.path === activeFolder)?.chats.some((c) => c.id === activeChat)) {
      last.current.set(activeFolder, activeChat);
    }
  }, [activeFolder, activeChat, projects]);

  return (
    <div className="project-rail" role="group" aria-label={t("ui.shell.projects")}>
      {projects.map(({ path, chats }) => {
        if (!path) return null;
        const current = path === activeFolder;
        const statuses = chats.map((chat) => activity[chat.id]);
        const status = statuses.includes("awaitingApproval") ? "awaitingApproval"
          : statuses.includes("running") ? "running" : statuses.includes("finished") ? "finished" : null;
        const hint = status === "awaitingApproval" ? t("ui.shell.approval_needed")
          : status === "running" ? t("ui.shell.turn_running") : status === "finished" ? t("ui.shell.finished_background") : "";
        const open = () => {
          if (current) return onHistory(path);
          const previous = last.current.get(path);
          const chat = chats.find((one) => one.id === previous && !one.archived) ?? chats.find((one) => !one.archived);
          if (chat) onSelect(chat.id, path);
          else onNew(path);
        };
        return (
          <button type="button" className="project-tile" key={path} aria-pressed={current}
            title={hint ? `${path} · ${hint}` : path} aria-label={path} onClick={open}>
            {initials(path)}
            {status && <span className={`project-signal ${status}`} role="img" aria-label={hint} />}
          </button>
        );
      })}
      <button type="button" className="project-tile add" title={t("ui.dialog.open_folder")}
        aria-label={t("ui.dialog.open_folder")} onClick={onAdd}>
        <FolderPlus size={16} />
      </button>
    </div>
  );
}

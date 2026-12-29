import { useEffect, useRef } from "react";
import { Folder, FolderPlus, GitFork, Plus } from "../icons";
import { ProjectMenu } from "./ProjectMenu";
import { t } from "../../lib/ui/i18n";
import type { ChatSummary } from "../../lib/chat/savedChats";
import type { ChatActivity } from "../../types";
import "./ProjectRail.css";

type Props = {
  projects: { path: string | null; chats: ChatSummary[]; worktreeOf?: string | null }[];
  activeFolder: string | null;
  activeChat: string | null;
  activity: Record<string, ChatActivity>;
  onSelect: (id: string, path: string) => void;
  onNew: (path: string) => void;
  onHistory: (path: string) => void;
  onAdd: () => void;
  onMove?: (path: string, direction: -1 | 1) => void;
  onClose?: (path: string) => void;
  onRemoveWorktree?: (path: string) => void;
  /** The folderless «project»: its chats, and whether one is on screen. */
  folderless?: { chats: ChatSummary[]; active: boolean };
  onNewFolderless?: () => void;
  onSelectFolderless?: (id: string) => void;
  onHistoryFolderless?: () => void;
};

function initials(name: string) {
  const words = name.split(/[\s._-]+/).filter(Boolean);
  return (words.length > 1 ? words[0][0] + words[words.length - 1][0] : name.slice(0, 2)).toUpperCase();
}

export function ProjectRail({ projects, activeFolder, activeChat, activity, onSelect, onNew, onHistory, onAdd, onMove, onClose, onRemoveWorktree, folderless, onNewFolderless, onSelectFolderless, onHistoryFolderless }: Props) {
  // A workspace can become active before its chat has loaded. Only remember
  // a selection once the chat belongs to this project.
  const last = useRef(new Map<string, string>());
  useEffect(() => {
    if (activeFolder && activeChat && projects.find((p) => p.path === activeFolder)?.chats.some((c) => c.id === activeChat)) {
      last.current.set(activeFolder, activeChat);
    }
  }, [activeFolder, activeChat, projects]);

  const folderlessName = t("ui.shell.folderless_chats");
  const folderlessStatuses = folderless?.chats.map((c) => activity[c.id]) ?? [];
  const folderlessStatus = folderlessStatuses.includes("awaitingApproval") ? "awaitingApproval"
    : folderlessStatuses.includes("running") ? "running" : folderlessStatuses.includes("finished") ? "finished" : null;
  const folderlessHint = folderlessStatus === "awaitingApproval" ? t("ui.shell.approval_needed")
    : folderlessStatus === "running" ? t("ui.shell.turn_running") : folderlessStatus === "finished" ? t("ui.shell.finished_background") : "";

  return (
    <div className="project-rail" role="group" aria-label={t("ui.shell.projects")}>
      <span className="project-rail-heading">{t("ui.shell.projects")}</span>
      {projects.map(({ path, chats, worktreeOf }, index) => {
        if (!path) return null;
        const name = path.split(/[\\/]/).filter(Boolean).pop() || path;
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
        const title = worktreeOf ? t("ui.shell.worktree.title", { main: worktreeOf, path }) : path;
        return (
          <div className="project-row" key={path}>
            <button type="button" className="project-tile" aria-pressed={current}
              title={hint ? `${title} · ${hint}` : title} aria-label={path} onClick={open}>
              <span className="project-initials">
                {worktreeOf ? <GitFork size={14} aria-hidden /> : initials(name)}
              </span>
              <span className="project-name">{name}</span>
              {status && <span className={`project-signal ${status}`} role="img" aria-label={hint} />}
            </button>
            <button type="button" className="project-new" title={t("ui.shell.new_chat_in", { folder: name })}
              aria-label={t("ui.shell.new_chat_in", { folder: name })} onClick={() => onNew(path)}>
              <Plus size={14} />
            </button>
            {onClose && (
              <ProjectMenu
                projectName={name}
                onMoveUp={onMove && index > 0 ? () => onMove(path, -1) : undefined}
                onMoveDown={onMove && index < projects.length - 1 ? () => onMove(path, 1) : undefined}
                onClose={() => onClose(path)}
                onRemoveWorktree={onRemoveWorktree && worktreeOf ? () => onRemoveWorktree(path) : undefined}
              />
            )}
          </div>
        );
      })}
      {folderless && (folderless.chats.length > 0 || folderless.active) && (
        <div className="project-row">
          <button type="button" className="project-tile" aria-pressed={folderless.active}
            title={folderlessHint ? `${folderlessName} · ${folderlessHint}` : folderlessName} aria-label={folderlessName}
            onClick={() => {
              if (folderless.active) onHistoryFolderless?.();
              else {
                const chat = folderless.chats.find((c) => !c.archived);
                if (chat) onSelectFolderless?.(chat.id);
                else onNewFolderless?.();
              }
            }}>
            <span className="project-initials"><Folder size={14} aria-hidden /></span>
            <span className="project-name">{folderlessName}</span>
            {folderlessStatus && <span className={`project-signal ${folderlessStatus}`} role="img" aria-label={folderlessHint} />}
          </button>
          {onNewFolderless && (
            <button type="button" className="project-new" title={t("ui.shell.new_chat_folderless")}
              aria-label={t("ui.shell.new_chat_folderless")} onClick={onNewFolderless}>
              <Plus size={14} />
            </button>
          )}
        </div>
      )}
      <button type="button" className="project-tile add" title={t("ui.dialog.open_folder")}
        aria-label={t("ui.dialog.open_folder")} onClick={onAdd}>
        <FolderPlus size={16} />
        <span className="project-name">{t("ui.dialog.open_folder")}</span>
      </button>
    </div>
  );
}

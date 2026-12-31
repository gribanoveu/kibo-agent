import { useEffect, useRef, useState } from "react";
import { appVersion, openExternal } from "../../lib/window/window";
import {
  AppWindow,
  Archive,
  ArchiveRestore,
  ChevronRight,
  CircleCheck,
  CodeXml,
  FolderInput,
  GitBranch,
  Globe,
  Info,
  Inbox,
  Keyboard,
  Layers,
  LayoutList,
  Loader2,
  MessageCircleQuestion,
  MessageSquare,
  MessagesSquare,
  Moon,
  Pencil,
  Pin,
  PinOff,
  Plus,
  RefreshCw,
  Search,
  X,
  Settings,
  ShipWheel,
  Sun,
  Trash2,
} from "../icons";
import { ChangingText } from "../ui/ChangingText";
import { ProjectRail } from "./ProjectRail";
import { ProjectMenu } from "./ProjectMenu";
import { ChatMenu } from "../chat/ChatMenu";
import { Dropdown } from "../ui/Dropdown";
import { PAGE_GROUPS, type PAGES, type PageDef, type PageGroup, type PageId } from "../pages";
import { Modal } from "../ui/Modal";
import { useShortcuts } from "../../hooks/ui/useShortcuts";
import { isBoolean, useStoredState } from "../../hooks/ui/useStoredState";
import { comboKeys, matches, SHORTCUTS, type ShortcutId } from "../../lib/shortcuts";
import { errorText, language, t, useT, type MessageKey } from "../../lib/ui/i18n";
import type { ChatGroup, ChatSummary } from "../../lib/chat/savedChats";
import type { AvailableUpdate, UpdateState } from "../../lib/window/updates";
import { announcementFor, announcementLines, progressFraction, sizeLabel } from "../../lib/window/updateView";
import { APP_MODES, type AppMode, type ChatActivity } from "../../types";
import type { Scheme } from "../../hooks/settings/useTheme";
import "./Sidebar.css";

type Filter = "active" | "archived" | "all";

/** Releases, and the `nightly` pre-release built from every push to main. */
const RELEASES = "https://github.com/gribanoveu/kibo-agent/releases";

/** The list's one filter, as Claude Code's sidebar has it: archived chats are
    out of sight until asked for, not in a section of their own. */
const FILTERS: { value: Filter; label: MessageKey; icon: React.ReactNode }[] = [
  { value: "active", label: "ui.shell.filter.active", icon: <Inbox size={14} /> },
  { value: "archived", label: "ui.shell.filter.archived", icon: <Archive size={14} /> },
  { value: "all", label: "ui.shell.filter.all", icon: <LayoutList size={14} /> },
];

/** The registry's entries under their group headings, in its order. */
type Listed = (typeof SHORTCUTS)[ShortcutId] & { id: string };
const SHORTCUT_GROUPS = Object.entries(SHORTCUTS).reduce<Record<string, Listed[]>>((groups, [id, entry]) => {
  (groups[entry.group] ??= []).push({ id, ...entry });
  return groups;
}, {});

// Keyed by mode, so a mode added to APP_MODES does not build until it has a row here.
const MODES: Record<AppMode, { label: MessageKey; title: MessageKey; icon: React.ReactNode }> = {
  agent: { label: "ui.mode.agent", title: "ui.mode.agent.detail", icon: <CodeXml size={14} /> },
  chat: { label: "ui.mode.chat", title: "ui.mode.chat.detail", icon: <MessagesSquare size={14} /> },
};

/** What an empty list says, by the filter it is empty under: a key, read where it is drawn. */
const EMPTY: Record<Filter, MessageKey> = {
  active: "ui.shell.all_archived",
  archived: "ui.shell.no_archived",
  all: "ui.shell.no_chats",
};

/** One section of the list: an open folder's chats, the Agent's folderless
 * chats (`folderless` true, `path` null), or Chat mode's (`path` null and no
 * `folderless`). */
export type ChatSection = {
  path: string | null;
  chats: ChatSummary[];
  /** The main checkout, when the folder is a linked worktree of it. */
  worktreeOf?: string | null;
  /** Agent sessions in their own session directories, below all open projects. */
  folderless?: boolean;
};

/** The last part of a folder's path, as its section head names it. */
const folderName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

/** The history scope of the folderless chats: not a folder path, so a sentinel. */
const FOLDERLESS_SCOPE = "\u0000folderless";

/** Whether the filter and the search leave a chat in the list. */
const shownBy = (chat: ChatSummary, filter: Filter, wanted: string, path: string | null) =>
  (filter === "all" || chat.archived === (filter === "archived")) &&
  (chat.title.toLowerCase().includes(wanted) || (!!path && folderName(path).toLowerCase().includes(wanted)));

/** `useStoredState`'s screen for the collapsed-folder list. */
const isStringArray = (value: unknown): value is string[] => Array.isArray(value) && value.every((item) => typeof item === "string");

/**
 * What About says of the update under its title — the progress of a download,
 * the reason a step failed, or a running turn the restart would stop. The
 * buttons are not here: they are the modal's footer and the icon beside its
 * version (`docs/71-auto-update.md`), so About never holds two accents.
 */
function aboutUpdateSaid(update: UpdateAbout) {
  const state = update.state;
  if (state?.state === "downloading") {
    const received = sizeLabel(state.received) ?? "";
    const total = sizeLabel(state.total);
    const fraction = progressFraction(state.received, state.total);
    return (
      <span className="sidebar-about-progress">
        <span>{total === null ? t("ui.updates.progress.unknown", { received }) : t("ui.updates.progress", { received, total })}</span>
        {fraction === null ? null : <span className="sidebar-about-progress-bar" style={{ width: `${Math.round(fraction * 100)}%` }} />}
      </span>
    );
  }
  if (state?.state === "failed") return <p className="sidebar-about-note">{errorText(state.error)}</p>;
  if (state?.state === "ready" && update.running) return <p className="sidebar-about-note">{t("ui.updates.busy_turn")}</p>;
  return null;
}

/**
 * The one step that moves the update forward, as the footer's accent: the
 * download, its retry, or the restart. `null` while there is nothing to press
 * — no release known, a download under way, or the install already begun.
 */
function aboutUpdateButton(update: UpdateAbout | undefined) {
  const size = update?.latest ? sizeLabel(update.latest.size) : null;
  const download = (
    <button type="button" className="btn btn-primary" onClick={update?.onDownload}>
      {size === null ? t("ui.updates.download") : t("ui.updates.download.size", { size })}
    </button>
  );
  switch (update?.state?.state) {
    case "ready":
      return (
        <button type="button" className="btn btn-primary" onClick={update.onInstall}>
          {t("ui.updates.install")}
        </button>
      );
    case "failed":
      return (
        <button type="button" className="btn btn-primary" onClick={update.onDownload}>
          {t("ui.updates.retry")}
        </button>
      );
    case "available":
      return download;
    default:
      return null;
  }
}

type Props = {
  historyOpen: boolean;
  onHistory: (open: boolean) => void;
  onAddProject?: () => void;
  mode: AppMode;
  onMode: (mode: AppMode) => void;
  mailUnread?: number | null;
  /** The pages to list under the modes — those of features that are off left out (`pagesShown`). */
  pages: readonly (typeof PAGES)[number][];
  /** The page open in place of the chat (pages.tsx); no mode is lit then. */
  page: PageId | null;
  onPage: (page: PageId) => void;
  /** The list, a section per open folder in Agent mode (F-8.6); Chat mode's one set has `path` null. */
  sections: ChatSection[];
  /** The folder the chat on screen is in — its section's head is lit. */
  activeFolder?: string | null;
  /** A folderless chat (or draft) is on screen: the rail's «No folder» tile is lit. */
  folderlessActive?: boolean;
  activeChat: string | null;
  chatActivity?: Record<string, ChatActivity>;
  /** `folder` is the section the row is in: opening its chat makes it the active folder. */
  onSelectChat: (id: string, folder: string | null) => void;
  onArchiveChat: (id: string, archived: boolean) => void;
  onPinChat: (id: string, pinned: boolean) => void;
  onMoveChat: (id: string, groupId: string | null) => void;
  /** The chat folders of the list on screen: Chat mode's, or the ones every project shares. */
  groups: ChatGroup[];
  /** Makes a chat folder; resolves to its id, or the refusal as `error` (the dialog stays open). */
  onCreateGroup: (name: string) => Promise<{ id?: string; error?: string }>;
  /** Renames a chat folder; a refusal comes back as `error` and keeps the dialog open. */
  onRenameGroup: (id: string, name: string) => Promise<{ error?: string }>;
  onDeleteGroup: (id: string) => void;
  /** Agent mode's section heads: a new chat in that folder, and closing it. */
  onNewChatIn?: (folder: string) => void;
  /** The «+» of the folderless section's head. */
  onNewFolderlessChat?: () => void;
  onCloseFolder?: (folder: string) => void;
  /** A worktree of the open list: closes its folder and asks to remove it. */
  onRemoveWorktree?: (folder: string) => void;
  /** Moves a folder's section one place up (-1) or down (+1) (FO-1). */
  onMoveFolder?: (folder: string, dir: -1 | 1) => void;
  onDeleteChat: (id: string) => void;
  onOpenSettings: () => void;
  /** The side the window shows now, and a switch to the other one. */
  themeSide: Scheme;
  onToggleTheme: () => void;
  /** A new value opens About — the strip's "What's new" asks for it. */
  aboutSignal?: number;
  /** The release the window knows of: About says what it is and offers a check. */
  update?: UpdateAbout;
};

/** What About shows of an update (`docs/71-auto-update.md`: its announcement and Check now). */
export type UpdateAbout = {
  latest: AvailableUpdate | null;
  /** What the update is doing — the strip's state, so About offers the same next step. */
  state: UpdateState | null;
  /** A turn or a process is at work: the restart stops it. */
  running?: boolean;
  /** A check is in the air. */
  checking: boolean;
  /** A release the user has not closed: the dot on About's menu item. */
  dot?: boolean;
  onCheck: () => void;
  onDownload: () => void;
  onInstall: () => void;
};

export function Sidebar({
  historyOpen,
  onHistory,
  onAddProject,
  mode,
  onMode,
  mailUnread: unread,
  pages,
  page,
  onPage,
  sections: projects,
  activeFolder = null,
  folderlessActive = false,
  activeChat,
  chatActivity = {},
  onSelectChat,
  onArchiveChat,
  onPinChat,
  onMoveChat,
  groups,
  onCreateGroup,
  onRenameGroup,
  onDeleteGroup,
  onNewChatIn,
  onNewFolderlessChat,
  onCloseFolder,
  onRemoveWorktree,
  onMoveFolder,
  onDeleteChat,
  onOpenSettings,
  themeSide,
  onToggleTheme,
  aboutSignal = 0,
  update,
}: Props) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [filter, setFilter] = useState<Filter>("active");
  const [query, setQuery] = useState("");
  const [deleting, setDeleting] = useState<ChatSummary | null>(null);
  /** A folder being named: `group` set is a rename, unset a new one; a new
      one made from a chat's Move to folder carries `chat` into it. */
  const [naming, setNaming] = useState<{ group: ChatGroup | null; name: string; chat: ChatSummary | null } | null>(
    null,
  );
  const [nameError, setNameError] = useState<string | null>(null);
  const [deletingGroup, setDeletingGroup] = useState<ChatGroup | null>(null);
  useT();
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  useShortcuts({
    // In an editor that can be written in, ⌘/ comments the lines out instead.
    shortcuts: () => (document.activeElement?.matches('.cm-content:not([aria-readonly="true"])') ? false : setShortcutsOpen((v) => !v)),
  });
  const [aboutOpen, setAboutOpen] = useState(false);
  const [version, setVersion] = useState<string | null>(null);
  useEffect(() => {
    if (aboutOpen && version === null) void appVersion().then(setVersion, () => setVersion("unknown"));
  }, [aboutOpen, version]);
  // In the window's language: the release carries both, and one that wrote only
  // the English one is read as it is.
  const announcement = update?.latest ? announcementFor(update.latest, language()) : null;
  // The strip's "What's new": About is where the announcement is read.
  useEffect(() => {
    if (aboutSignal > 0) setAboutOpen(true);
  }, [aboutSignal]);
  const [scope, setScope] = useState<string | null>(null);
  const searchField = useRef<HTMLInputElement>(null);
  const historyList = useRef<HTMLDivElement>(null);
  const wanted = query.trim().toLowerCase();
  const sections = scope === FOLDERLESS_SCOPE
    ? projects.filter((p) => p.folderless)
    : scope && projects.some((p) => p.path === scope)
      ? projects.filter((p) => p.path === scope)
      : projects;
  const folderIndices = sections.flatMap((section, index) => (section.path !== null ? [index] : []));
  useEffect(() => {
    if (!historyOpen) {
      setQuery("");
      setScope(null);
    }
  }, [historyOpen]);
  // Another mode's list is its own: a search, a filter and a project's scope
  // belong to the list they were typed for.
  useEffect(() => {
    setQuery("");
    setFilter("active");
    setScope(null);
  }, [mode]);
  const dismiss = () => {
    if (!deleting && !naming && !deletingGroup) onHistory(false);
  };
  const anything = groups.length > 0 || sections.some((section) => section.chats.length > 0);
  // The filter is the list's heading: its glyph says which one is in force,
  // and the tooltip names it — the menu's own words stay in the menu.
  const shownFilter = FILTERS.find((f) => f.value === filter) ?? FILTERS[2];
  const userWrap = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: PointerEvent) => {
      if (!userWrap.current?.contains(e.target as Node)) setMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => matches(e, "close") && setMenuOpen(false);
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);

  const chatRow = (chat: ChatSummary, { path: scope }: ChatSection) => (
    <div key={chat.id} className={`chat-row${chat.archived ? " archived" : ""}`}>
      <button
        type="button"
        className={`chat${page === null && chat.id === activeChat ? " active" : ""}`}
        onClick={() => { onHistory(false); onSelectChat(chat.id, scope); }}
        title={chat.archived ? t("ui.shell.archived_chat") : chat.branchedFrom ? t("ui.shell.branch_of") : undefined}
      >
        {chatActivity[chat.id] === "running" ? (
          <Loader2 className="chat-activity chat-activity-running" size={14} aria-label={t("ui.shell.turn_running")} />
        ) : chatActivity[chat.id] === "awaitingApproval" ? (
          <MessageCircleQuestion className="chat-activity chat-activity-awaiting" size={14} aria-label={t("ui.shell.approval_needed")} />
        ) : chatActivity[chat.id] === "finished" ? (
          <CircleCheck className="chat-activity" size={14} aria-label={t("ui.shell.finished_background")} />
        ) : chat.archived ? (
          <Archive size={14} />
        ) : chat.branchedFrom ? (
          <GitBranch size={14} />
        ) : chat.role === "kubernetes" ? (
          <ShipWheel size={14} />
        ) : chat.role === "prototype" ? (
          <AppWindow size={14} />
        ) : chat.role === "api" ? (
          <Globe size={14} />
        ) : chat.role === "assistant" ? (
          <MessagesSquare size={14} />
        ) : (
          <MessageSquare size={14} />
        )}
        <ChangingText text={chat.title} />
        {chat.pinned && <Pin size={12} className="chat-pin" aria-label={t("ui.shell.pinned_icon")} />}
      </button>
      <ChatMenu
        items={[
          {
            id: "move",
            label: t("ui.shell.to_folder"),
            icon: <FolderInput size={14} />,
            onSelect: () => {},
            // The folders are the menu's second level — picking one is the
            // move, and a folder is never made without the chat going in.
            submenu: [
              { id: "no-folder", label: t("ui.shell.no_folder"), onSelect: () => onMoveChat(chat.id, null) },
              ...groups.map((group) => ({ id: group.id, label: group.name, onSelect: () => onMoveChat(chat.id, group.id) })),
              {
                id: "new-folder",
                label: t("ui.shell.new_folder_ellipsis"),
                divided: true,
                onSelect: () => {
                  setNaming({ group: null, name: "", chat });
                  setNameError(null);
                },
              },
            ],
          },
          // Pin is the working view's action; on an archived row it would
          // change a state no list shows until the chat is back.
          ...(!chat.archived
            ? [
                chat.pinned
                  ? {
                      id: "unpin",
                      label: t("ui.shell.unpin"),
                      icon: <PinOff size={14} />,
                      onSelect: () => onPinChat(chat.id, false),
                    }
                  : {
                      id: "pin",
                      label: t("ui.shell.pin"),
                      icon: <Pin size={14} />,
                      onSelect: () => onPinChat(chat.id, true),
                    },
              ]
            : []),
          chat.archived
            ? {
                id: "unarchive",
                label: t("ui.shell.unarchive"),
                icon: <ArchiveRestore size={14} />,
                onSelect: () => onArchiveChat(chat.id, false),
              }
            : {
                id: "archive",
                label: t("ui.shell.archive"),
                icon: <Archive size={14} />,
                onSelect: () => onArchiveChat(chat.id, true),
              },
          {
            id: "delete",
            label: t("ui.shell.delete_chat"),
            icon: <Trash2 size={14} />,
            divided: true,
            onSelect: () => setDeleting(chat),
          },
        ]}
      />
    </div>
  );

  const saveName = async () => {
    if (!naming?.name.trim()) return;
    let error: string | undefined;
    let id: string | undefined;
    if (naming.group) {
      ({ error } = await onRenameGroup(naming.group.id, naming.name));
    } else {
      ({ error, id } = await onCreateGroup(naming.name));
    }
    if (error) {
      // The refusal names the fix; the dialog stays open with it.
      setNameError(error);
      return;
    }
    setNaming(null);
    // A folder made from a chat's Move to folder is made for that chat.
    if (!naming.group && naming.chat) {
      onMoveChat(naming.chat.id, id ?? null);
    }
  };

  /** One page row, as the list under the modes draws it. */
  const pageRow = ({ id, label, title, icon: Icon }: (typeof PAGES)[number]) => (
    <button
      key={id}
      type="button"
      role="tab"
      aria-selected={page === id}
      aria-label={t(label)}
      className={`mode-opt${page === id ? " active" : ""}`}
      title={id === "mail" && unread ? t("ui.mail.badge", { n: unread }) : t(title)}
      // The tour rings this row before it opens what is behind it.
      data-tour={id === "catalog" ? "catalog-tab" : undefined}
      onClick={() => onPage(id)}
    >
      <Icon size={15} />
      <span className="mode-label">{t(label)}</span>
      {id === "mail" && !!unread && <span className="mail-badge" aria-label={t("ui.mail.badge", { n: unread })}>
        {unread > 99 ? "99+" : unread}
      </span>}
    </button>
  );

  // Consecutive pages of one group stand together; a group with a single page
  // on screen keeps it a plain row — the menu is for choosing between several.
  const runs: { group: PageGroup | null; pages: (typeof PAGES)[number][] }[] = [];
  for (const one of pages) {
    const group = (one as PageDef).group ?? null;
    const last = runs[runs.length - 1];
    if (group !== null && last?.group === group) last.pages.push(one);
    else runs.push({ group, pages: [one] });
  }

  // The history list: Chat mode's own, in the sidebar, and the modal Agent
  // mode opens from the title bar or a project — one list, two places.
  const historyKeys = (e: React.KeyboardEvent) => {
    if (e.defaultPrevented || e.nativeEvent.isComposing) return;
    const target = e.target as HTMLElement;
    if (target !== searchField.current && !target.matches("button.chat")) return;
    const direction = matches(e, "commandNext") ? 1 : matches(e, "commandPrev") ? -1 : 0;
    if (!direction || !historyList.current) return;
    e.preventDefault();
    const rows = Array.from(historyList.current.querySelectorAll<HTMLElement>("button.chat"));
    const next = rows.indexOf(target) + direction;
    (next < 0 ? searchField.current : rows[next])?.focus();
  };

  const historyPanel = (autoFocus: boolean) => (
    <>
      {scope && (
        <button type="button" className="history-scope" title={scope === FOLDERLESS_SCOPE ? t("ui.shell.folderless_chats") : scope} onClick={() => setScope(null)}>
          {scope === FOLDERLESS_SCOPE ? t("ui.shell.folderless_chats") : folderName(scope)} <X size={12} />
        </button>
      )}
      {/* The search field: the list narrowed as it is typed, and the filter
          that narrows it too — the two stand together, at the field's ends. */}
      <div className="sidebar-search">
        <label className="sidebar-search-field">
          <Search size={14} />
          <input
            ref={searchField}
            autoFocus={autoFocus}
            type="text"
            placeholder={t("ui.shell.search_chats")}
            aria-label={t("ui.shell.search_chats")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (matches(e, "close") && query) {
                e.preventDefault();
                setQuery("");
              } else if (matches(e, "accept") && !e.nativeEvent.isComposing) {
                historyList.current?.querySelector<HTMLButtonElement>(".chat")?.click();
              }
            }}
          />
        </label>
        {anything && (
          <Dropdown
            label={shownFilter.icon}
            title={t(shownFilter.label)}
            options={FILTERS.map((f) => ({ value: f.value, label: t(f.label) }))}
            value={filter}
            onPick={(value) => setFilter(value as Filter)}
            below
            right
          />
        )}
      </div>
      <div className="group" ref={historyList}>
        {/* Chat folders on screen are the state; "No chats yet." above them contradicts it. */}
        {sections.length === 0 && groups.length === 0 && <div className="empty">{t("ui.shell.no_chats")}</div>}
        {/* A folder or folderless section with nothing matching draws no section;
            with none matching anywhere, the list says so. Chat mode's own `path: null`
            section draws its empty line itself. */}
        {wanted &&
          !sections.some((section) => section.path === null && !section.folderless) &&
          !sections.some((section) => section.chats.some((chat) => shownBy(chat, filter, wanted, section.path))) && <div className="empty">{t("ui.shell.no_chats_match")}</div>}
        {/* The chat folders the user made, every folder's, above the folders'
            sections — kept on top as pinned chats are within theirs. */}
        {filter === "active" && (
          <ChatFolders
            // Keyed by mode: the folded set is read from storage when it mounts,
            // and Chat mode's is not Agent mode's.
            key={mode}
            mode={mode}
            groups={groups}
            sections={sections}
            wanted={wanted}
            row={chatRow}
            onRenameGroup={(group) => {
              setNaming({ group, name: group.name, chat: null });
              setNameError(null);
            }}
            onDeleteGroup={setDeletingGroup}
          />
        )}
        {sections.map((section, i) => {
          // Folder arrows follow neighbouring folder sections only: the tail
          // folderless section is neither a sibling in `move` nor a neighbour.
          const folderPos = section.path !== null ? folderIndices.indexOf(i) : -1;
          const folderless = section.folderless === true;
          return (
            <SectionList
              key={folderless ? "folderless" : (section.path ?? "")}
              section={section}
              groups={groups}
              filter={filter}
              wanted={wanted}
              active={
                folderless
                  ? activeChat !== null && section.chats.some((chat) => chat.id === activeChat)
                  : section.path !== null && section.path === activeFolder
              }
              row={(chat) => chatRow(chat, section)}
              onNewChat={
                folderless
                  ? onNewFolderlessChat
                    ? () => { onHistory(false); onNewFolderlessChat(); }
                    : undefined
                  : section.path !== null && onNewChatIn
                    ? () => { onHistory(false); onNewChatIn(section.path as string); }
                    : undefined
              }
              onClose={section.path !== null && onCloseFolder ? () => { onHistory(false); onCloseFolder(section.path as string); } : undefined}
              onMoveUp={section.path !== null && onMoveFolder && folderPos > 0 ? () => onMoveFolder(section.path as string, -1) : undefined}
              onMoveDown={section.path !== null && onMoveFolder && folderPos < folderIndices.length - 1 ? () => onMoveFolder(section.path as string, 1) : undefined}
              onRemoveWorktree={section.path !== null && section.worktreeOf && onRemoveWorktree ? () => { onHistory(false); onRemoveWorktree(section.path as string); } : undefined}
            />
          );
        })}
      </div>
    </>
  );

  return (
    <nav className="sidebar">
      <div className="sidebar-top">
        <div className="mode-switch" role="tablist" aria-label={t("ui.shell.mode")} data-tour="mode">
          {APP_MODES.map((value) => {
            const active = mode === value;
            return (
              <button
                key={value}
                type="button"
                role="tab"
                aria-selected={active}
                aria-label={t(MODES[value].label)}
                className={`mode-opt${active ? " active" : ""}`}
                title={t(MODES[value].title)}
                onClick={() => onMode(value)}
              >
                <span className="mode-tile">{MODES[value].icon}</span>
                <span className="mode-label">{t(MODES[value].label)}</span>
              </button>
            );
          })}
        </div>
        {pages.length > 0 && <div className="sidebar-pages-head">{t("ui.shell.workspace")}</div>}
        <div className="mode-switch sidebar-pages" role="tablist" aria-label={t("ui.shell.pages")}>
          {runs.map((run) => {
            if (run.group === null || run.pages.length === 1) return run.pages.map(pageRow);
            const head = PAGE_GROUPS[run.group];
            const HeadIcon = head.icon;
            const here = run.pages.find((one) => one.id === page)?.id ?? "";
            return (
              <div key={`group:${run.group}`} className="sidebar-pages-group">
                <Dropdown
                  row
                  active={here !== ""}
                  title={t(head.title)}
                  label={
                    <>
                      <HeadIcon className="row-icon" size={15} aria-hidden />
                      <span className="mode-label">{t(head.label)}</span>
                    </>
                  }
                  options={run.pages.map(({ id, label, icon: Icon }) => ({
                    value: id,
                    label: t(label),
                    icon: <Icon size={14} aria-hidden />,
                  }))}
                  value={here}
                  onPick={(id) => onPage(id as PageId)}
                  beside
                />
              </div>
            );
          })}
        </div>
        {mode === "agent" && onAddProject && onNewChatIn && (
          <ProjectRail projects={projects.filter((p) => p.path !== null)} activeFolder={activeFolder} activeChat={activeChat} activity={chatActivity}
            onSelect={onSelectChat} onNew={onNewChatIn} onAdd={onAddProject}
            onMove={onMoveFolder} onClose={onCloseFolder} onRemoveWorktree={onRemoveWorktree}
            onHistory={(path) => { setScope(path); setFilter("active"); onHistory(true); }}
            folderless={onNewFolderlessChat ? { chats: projects.find((p) => p.folderless)?.chats ?? [], active: folderlessActive } : undefined}
            onNewFolderless={onNewFolderlessChat}
            onSelectFolderless={(id) => onSelectChat(id, null)}
            onHistoryFolderless={() => { setScope(FOLDERLESS_SCOPE); setFilter("active"); onHistory(true); }} />
        )}
      </div>

      {/* Chat mode's history is the sidebar's own list, always there; Agent
          mode keeps its projects here and the list in the modal. While the
          modal is open it is the one list on screen — the panel and the modal
          never share the search field and the list of rows. */}
      {mode === "chat" && !historyOpen && (
        <div className="sidebar-history" onKeyDown={historyKeys}>
          {historyPanel(false)}
        </div>
      )}

      <div className="history-layer" onKeyDown={historyKeys}>
        <Modal title={t("ui.shell.history")} open={historyOpen} onClose={dismiss}>
          {historyPanel(true)}
        </Modal>
      </div>

      <Modal
        title={t("ui.shell.delete.title")}
        open={deleting !== null}
        onClose={() => setDeleting(null)}
        footer={
          <>
            <button type="button" className="btn btn-ghost" onClick={() => setDeleting(null)}>
              {t("ui.common.cancel")}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                if (deleting) onDeleteChat(deleting.id);
                setDeleting(null);
              }}
            >
              {t("ui.shell.delete_chat")}
            </button>
          </>
        }
      >
        <p className="sidebar-delete-text">
          <b>{deleting?.title}</b> {t("ui.shell.delete.confirm")}
        </p>
      </Modal>

      <Modal
        title={naming?.group ? t("ui.shell.rename_group", { name: naming.group.name }) : t("ui.shell.new_folder")}
        open={naming !== null}
        onClose={() => setNaming(null)}
        footer={
          <>
            <button type="button" className="btn btn-ghost" onClick={() => setNaming(null)}>
              {t("ui.common.cancel")}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={!naming?.name.trim()}
              onClick={() => void saveName()}
            >
              {naming?.group ? t("ui.shell.save") : t("ui.shell.create")}
            </button>
          </>
        }
      >
        <label className="sidebar-field">
          <span>{t("ui.shell.name")}</span>
          <input
            type="text"
            value={naming?.name ?? ""}
            onChange={(e) => {
              if (naming) setNaming({ ...naming, name: e.target.value });
              setNameError(null);
            }}
            onKeyDown={(e) => {
              if (!matches(e, "accept")) return;
              e.preventDefault();
              void saveName();
            }}
          />
        </label>
        {nameError && <p className="sidebar-field-error">{nameError}</p>}
      </Modal>

      <Modal
        title={t("ui.shell.delete_folder.title", { name: deletingGroup?.name ?? "" })}
        open={deletingGroup !== null}
        onClose={() => setDeletingGroup(null)}
        footer={
          <>
            <button type="button" className="btn btn-ghost" onClick={() => setDeletingGroup(null)}>
              {t("ui.common.cancel")}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                if (deletingGroup) onDeleteGroup(deletingGroup.id);
                setDeletingGroup(null);
              }}
            >
              {t("ui.common.delete")}
            </button>
          </>
        }
      >
        <p className="sidebar-delete-text">{t("ui.shell.delete_folder.text")}</p>
      </Modal>

      <Modal
        title={t("ui.shell.about")}
        open={aboutOpen}
        onClose={() => setAboutOpen(false)}
        footer={
          <>
            <button type="button" className="btn btn-ghost" onClick={() => setAboutOpen(false)}>
              {t("ui.common.close")}
            </button>
            {aboutUpdateButton(update) ?? (
              <button
                type="button"
                className="btn btn-ghost"
                title={update?.latest?.link ?? RELEASES}
                onClick={() => void openExternal(update?.latest?.link ?? RELEASES)}
              >
                {t("ui.shell.about.download")}
              </button>
            )}
          </>
        }
      >
        {/* The version and the check share a line: asking again is an icon, not a second accent. */}
        <div className="sidebar-about-head">
          <p className="sidebar-about-version">{t("ui.shell.about.version", { version: version ?? "…" })}</p>
          <button
            type="button"
            className={`sidebar-about-check${update?.checking ? " checking" : ""}`}
            disabled={update?.checking}
            title={update?.checking ? t("ui.updates.checking") : t("ui.updates.check_now")}
            aria-label={update?.checking ? t("ui.updates.checking") : t("ui.updates.check_now")}
            onClick={update?.onCheck}
          >
            <RefreshCw size={13} aria-hidden />
          </button>
        </div>
        {update?.latest ? (
          <section className="sidebar-about-update">
            <h3 className="sidebar-about-update-title">
              {/* The release's own page, where the announcement also lives: the
                  footer's accent is the step itself, so the page is a link. */}
              {update.latest.link ? (
                <button
                  type="button"
                  className="sidebar-about-title-link"
                  title={update.latest.link}
                  onClick={() => void openExternal(update.latest?.link ?? RELEASES)}
                >
                  {t("ui.updates.available", { version: update.latest.version })}
                </button>
              ) : (
                t("ui.updates.available", { version: update.latest.version })
              )}
            </h3>
            {announcement && (
              <ul className="sidebar-about-notes">
                {/* The announcement is written as bullets with a dash, and its
                    opener in bold: the list draws the first, the markup nothing. */}
                {announcementLines(announcement).map((line) => (
                  <li key={line.map((piece) => piece.text).join("")}>
                    {line.map((piece, index) =>
                      piece.strong ? <strong key={index}>{piece.text}</strong> : piece.text,
                    )}
                  </li>
                ))}
              </ul>
            )}
            {aboutUpdateSaid(update)}
          </section>
        ) : (
          <p className="sidebar-about-note">{t("ui.shell.about.note")}</p>
        )}
      </Modal>
      <Modal title={t("ui.shell.shortcuts")} wide open={shortcutsOpen} onClose={() => setShortcutsOpen(false)}>
        <div className="sidebar-shortcut-groups">
          {Object.entries(SHORTCUT_GROUPS).map(([group, entries]) => (
            <section key={group} className="sidebar-shortcuts">
              <h3>{t(group as MessageKey)}</h3>
              <dl>
                {entries.map(({ id, label, combos }) => (
                  <div key={id}>
                    <dt>{t(label)}</dt>
                    <dd>
                      {combos.map((combo) => (
                        <span key={combo.code} className="combo">
                          {comboKeys(combo).map((k) => (
                            <kbd key={k}>{k}</kbd>
                          ))}
                        </span>
                      ))}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </Modal>

      <div className="sidebar-bottom">
        <div className="user-wrap" ref={userWrap}>
          <button
            type="button"
            aria-label={t("ui.shell.account")}
            className={`user${menuOpen ? " open" : ""}`}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((v) => !v)}
          >
            {/* The app's own initial: the row opens the app's menu, and there is no
                account behind it. */}
            <span className="user-avatar" aria-hidden="true">
              K
            </span>
            <span className="meta">{t("ui.shell.account")}</span>
            <ChevronRight className="chev" size={12} />
          </button>
          {menuOpen && (
            <div className="user-menu" role="menu">
              <button
                className="user-menu-item"
                role="menuitem"
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  onToggleTheme();
                }}
              >
                <span className="ico">{themeSide === "light" ? <Moon size={14} /> : <Sun size={14} />}</span>
                {themeSide === "light" ? t("ui.shell.theme.dark") : t("ui.shell.theme.light")}
              </button>
              <button
                className="user-menu-item"
                role="menuitem"
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  onOpenSettings();
                }}
              >
                <span className="ico">
                  <Settings size={14} />
                </span>
                {t("ui.settings.title")}
              </button>
              <button
                className="user-menu-item"
                role="menuitem"
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  setShortcutsOpen(true);
                }}
              >
                <span className="ico">
                  <Keyboard size={14} />
                </span>
                {t("ui.shell.shortcuts")}
              </button>
              <button
                className="user-menu-item"
                role="menuitem"
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  setAboutOpen(true);
                }}
              >
                <span className="ico">
                  <Info size={14} />
                </span>
                {t("ui.shell.about")}
                {update?.dot && <span className="user-menu-dot" aria-hidden="true" />}
              </button>
            </div>
          )}
        </div>
      </div>
    </nav>
  );
}

type SectionProps = {
  section: ChatSection;
  /** The chat folders: a chat in one of them is drawn there, not here. */
  groups: ChatGroup[];
  filter: Filter;
  wanted: string;
  /** The active folder's section: its head is lit. */
  active: boolean;
  row: (chat: ChatSummary) => React.ReactNode;
  /** Set for an open folder's section or the folderless section — the head that names it. */
  onNewChat?: () => void;
  onClose?: () => void;
  /** Set for a worktree: closes and removes it. */
  onRemoveWorktree?: () => void;
  /** Moving the section among its neighbours (FO-1); unset at an edge. */
  onMoveUp?: () => void;
  onMoveDown?: () => void;
};

/** A section's rows the filter and search leave, split three ways: pinned,
 * in one of the chat folders, and the rest — a row shown twice reads as two
 * chats, so each takes a chat out of the rest. Chat folders are the working
 * view: only the active filter splits. A chat whose folder is not among the
 * known ones (a folder deleted mid-move, a list fresher than the folders) is
 * never lost: it falls into the rest. */
function rowsOf({ chats, path }: ChatSection, groups: ChatGroup[], filter: Filter, wanted: string) {
  const listed = chats.filter((chat) => shownBy(chat, filter, wanted, path));
  if (filter !== "active") return { listed, pinned: [], foldered: [], rest: listed };
  const groupIds = new Set(groups.map((group) => group.id));
  const foldered = (chat: ChatSummary) => !chat.pinned && chat.group != null && groupIds.has(chat.group);
  return {
    listed,
    pinned: listed.filter((chat) => chat.pinned),
    foldered: listed.filter(foldered),
    rest: listed.filter((chat) => !chat.pinned && !foldered(chat)),
  };
}

type FoldersProps = {
  /** Whose folders: Chat mode's and the projects' fold apart in window storage. */
  mode: AppMode;
  groups: ChatGroup[];
  sections: ChatSection[];
  wanted: string;
  row: (chat: ChatSummary, section: ChatSection) => React.ReactNode;
  onRenameGroup: (group: ChatGroup) => void;
  onDeleteGroup: (group: ChatGroup) => void;
};

/** The chat folders, drawn above every section: each holds its chats from
 * every open folder, in the sections' order. Only the active filter draws
 * them. */
function ChatFolders({ mode, groups, sections, wanted, row, onRenameGroup, onDeleteGroup }: FoldersProps) {
  // A chat folder shut by id, remembered per list: collapse is about the
  // view, not the chats, so it lives in window storage and not in the store.
  const [collapsed, setCollapsed] = useStoredState<string[]>(`kibo-chat-groups-${mode}`, [], isStringArray);
  const toggleFolder = (id: string) =>
    setCollapsed((shut) => (shut.includes(id) ? shut.filter((one) => one !== id) : [...shut, id]));
  const foldered = sections.flatMap((section) =>
    rowsOf(section, groups, "active", wanted).foldered.map((chat) => ({ chat, section })),
  );
  const drawn = groups.map((group) => {
    const rows = foldered.filter(({ chat }) => chat.group === group.id);
    // Searching, a folder with nothing matching is noise — the rest
    // disappear whole the same way; "Empty" is for a folder at rest.
    if (wanted && rows.length === 0) return null;
    const shut = collapsed.includes(group.id);
    return (
      <section key={group.id} className="chat-folder">
        {/* The name is cut to one line; the whole of it on hover. */}
        <div className="chat-day chat-folder-head" title={group.name}>
          <button type="button" className="chat-folder-toggle" aria-expanded={!shut} onClick={() => toggleFolder(group.id)}>
            <Layers size={14} className="chat-folder-icon" aria-hidden />
            <span className="chat-folder-name">{group.name}</span>
            <ChevronRight size={12} className={shut ? "chat-folder-chev" : "chat-folder-chev chat-folder-open"} aria-hidden />
          </button>
          <ChatMenu
            items={[
              { id: "rename", label: t("ui.shell.rename_ellipsis"), icon: <Pencil size={14} />, onSelect: () => onRenameGroup(group) },
              { id: "delete", label: t("ui.shell.delete_ellipsis"), icon: <Trash2 size={14} />, divided: true, onSelect: () => onDeleteGroup(group) },
            ]}
          />
        </div>
        {!shut &&
          (rows.length > 0 ? rows.map(({ chat, section }) => row(chat, section)) : !wanted && <div className="chat-folder-empty">{t("ui.shell.folder_empty")}</div>)}
      </section>
    );
  });
  // Nothing drawn — a search that matches no folder — is nothing at all: a rule
  // over the places below would stand for sets that are not on screen.
  if (drawn.every((one) => one === null)) return null;
  return <div className="chat-folders">{drawn}</div>;
}

/** One section's rows under its head: pinned first, then the rest — its chat
 * folders stand above every section (`ChatFolders`). */
function SectionList({ section, groups, filter, wanted, active, row, onNewChat, onClose, onRemoveWorktree, onMoveUp, onMoveDown }: SectionProps) {
  const { path, chats, worktreeOf, folderless = false } = section;
  // An open folder's (and the folderless section's) whole list folds under
  // its head, remembered per section; a search shows what matches anyway.
  // Chat mode's `path: null` list never folds.
  const [folded, setFolded] = useStoredState(`kibo-folder-folded-${folderless ? "folderless" : (path ?? "")}`, false, isBoolean);
  const open = folderless ? !folded || !!wanted : path === null || !folded || !!wanted;
  const { listed, pinned: pinnedRows, rest: restRows } = rowsOf(section, groups, filter, wanted);
  // Searching, a folder or folderless section with nothing matching says
  // nothing — its head stays out of the way the rest does.
  if ((path !== null || folderless) && wanted && listed.length === 0) return null;

  const headName = folderless || path === null ? t("ui.shell.folderless_chats") : folderName(path);

  return (
    <div className="chat-section">
      {(path !== null || folderless) && (
        <div
          className={`chat-workspace-head${active ? " active" : ""}`}
          title={folderless || path === null ? undefined : (worktreeOf ? t("ui.shell.worktree.title", { main: worktreeOf, path }) : path)}
        >
          <button type="button" className="chat-workspace-toggle" aria-expanded={open} onClick={() => setFolded(!folded)}>
            <ChevronRight size={12} className={open ? "chat-workspace-chev chat-workspace-open" : "chat-workspace-chev"} aria-hidden />
            <span className="chat-workspace-name">
              {headName}
              {path !== null && worktreeOf && <span className="chat-workspace-of">{t("ui.shell.worktree_of", { main: folderName(worktreeOf) })}</span>}
            </span>
          </button>
          {onNewChat && (
            <button type="button" className="chat-workspace-new" title={path !== null ? t("ui.shell.new_chat_in", { folder: folderName(path) }) : t("ui.shell.new_chat")}
              aria-label={path !== null ? t("ui.shell.new_chat_in", { folder: folderName(path) }) : t("ui.shell.new_chat")} onClick={onNewChat}>
              <Plus size={14} />
            </button>
          )}
          {onClose && (
            <ProjectMenu onNewChat={onNewChat} onMoveUp={onMoveUp} onMoveDown={onMoveDown} onClose={onClose} onRemoveWorktree={onRemoveWorktree} />
          )}
        </div>
      )}
      {open && (
        <>
          {/* With chat folders alive above, their Empty lines are the state —
              a "No chats yet." under them contradicts what is on screen. */}
          {listed.length === 0 && !(chats.length === 0 && groups.length > 0) && (
            <div className="empty">{chats.length === 0 ? t("ui.shell.no_chats") : wanted ? t("ui.shell.no_chats_match") : t(EMPTY[filter])}</div>
          )}
          {pinnedRows.length > 0 && (
            <section>
              <div className="chat-day">{t("ui.shell.pinned")}</div>
              {pinnedRows.map(row)}
            </section>
          )}
          {/* The rest under no heading, in the order the store gives — the
              last touched first. */}
          {restRows.length > 0 && <section className="chat-rest">{restRows.map(row)}</section>}
        </>
      )}
    </div>
  );
}

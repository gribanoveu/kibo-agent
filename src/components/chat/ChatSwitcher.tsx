import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { CircleCheck, Loader2, MessageCircleQuestion, MessageSquare, X } from "../icons";
import type { usePages } from "../../hooks/pages/usePages";
import { useStoredState } from "../../hooks/ui/useStoredState";
import { t, useT } from "../../lib/ui/i18n";
import type { ChatSummary } from "../../lib/chat/savedChats";
import type { AppMode, ChatActivity } from "../../types";
import "./ChatSwitcher.css";

const NEW = "";
const LIMIT = 10;
const isIds = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((id) => typeof id === "string" && id !== NEW);

type Props = {
  pageTabs?: ReturnType<typeof usePages>;
  mode: AppMode;
  chats: ChatSummary[];
  /** Omit in IDE mode to use the whole free title bar. */
  column?: HTMLElement | null;
  activeChat: string | null;
  activity: Record<string, ChatActivity>;
  onSelect: (id: string) => void;
  /** Closing the last tab starts a chat; the "+" itself lives in the title bar. */
  onNew: () => void;
  /** A chat left the strip — closed or pushed out by the limit: its session
      may go, the record stays. The hook keeps what is in flight. */
  onDrop?: (id: string) => void;
};

/** The chat's own sign, or what its turn is doing, at the tab's left: the
    right edge belongs to the close button. */
function ChatIcon({ status }: { status?: ChatActivity }) {
  switch (status) {
    case "running":
      return <Loader2 className="chat-tab-running" size={14} aria-label={t("ui.shell.turn_running")} />;
    case "awaitingApproval":
      return <MessageCircleQuestion className="chat-tab-awaiting" size={14} aria-label={t("ui.shell.approval_needed")} />;
    case "finished":
      return <CircleCheck size={14} aria-label={t("ui.shell.finished_background")} />;
    default:
      return <MessageSquare size={14} aria-hidden />;
  }
}

// The sidebar, viewer and docks can all resize independently. Fit the strip
// inside both the actual chat column and the title bar's free space.
function useChatBounds(column: Props["column"], page?: string) {
  const bar = useRef<HTMLElement>(null);
  // What the last fit put the row at, kept across a switch to another column:
  // a step far from it is a jump to slide there.
  const shown = useRef<{ left: number; width: number } | null>(null);
  useLayoutEffect(() => {
    const host = bar.current;
    if (!host) return;
    // Keep the previous bounds through the next layout read. Clearing them in
    // cleanup would start the transition at the title bar's left edge.
    if (!column) {
      shown.current = null;
      host.style.removeProperty("--tabs-left");
      host.style.removeProperty("--tabs-width");
      return;
    }
    const chat = (page && column.parentElement?.querySelector(".page-kept:not([hidden]) > .page")) || column;
    let settle = 0;
    const fit = () => {
      const area = host.getBoundingClientRect();
      const bounds = chat.getBoundingClientRect();
      // The agent's extra window controls consume space at the right only.
      const end = Math.min(area.right, bounds.right);
      const start = Math.max(area.left, Math.min(bounds.left, end - 164));
      const left = start - area.left;
      const width = Math.max(0, end - start);
      // Page ↔ chat, or the dock opening, moves the strip across the bar in one
      // step: slide it there (`.moving` in the CSS) rather than teleporting. A
      // dragged panel moves it a few pixels at a time, and those steps follow
      // the pointer as they are.
      const was = shown.current;
      const jumped = was !== null && (Math.abs(left - was.left) > 24 || Math.abs(width - was.width) > 24);
      shown.current = { left, width };
      if (jumped) {
        host.classList.add("moving");
        window.clearTimeout(settle);
        settle = window.setTimeout(() => host.classList.remove("moving"), 220);
      }
      host.style.setProperty("--tabs-left", left + "px");
      host.style.setProperty("--tabs-width", width + "px");
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(host);
    observer.observe(chat);
    return () => {
      window.clearTimeout(settle);
      host.classList.remove("moving");
      observer.disconnect();
    };
  }, [column, page]);
  return bar;
}

// Persist least to most recently visited. Keep the visual order stable while
// switching so a clicked tab doesn't move away from the pointer.
function visit(ids: string[], active: string) {
  const next = active ? [...ids.filter((id) => id !== active), active] : ids;
  return next.slice(-LIMIT);
}

export function ChatSwitcher({ pageTabs, mode, chats, column, activeChat, activity, onSelect, onNew, onDrop }: Props) {
  useT();
  const page = pageTabs?.onPage;
  const bar = useChatBounds(column, page?.id);
  // Dismissing the chat underneath a tool must not change its project.
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [ids, setIds] = useStoredState<string[]>(`kibo-chat-tabs-${mode}`, [], isIds);
  const order = useRef(ids);
  const selected = useRef<HTMLDivElement>(null);
  const active = activeChat ?? NEW;
  const titles = new Map(chats.filter((chat) => !chat.archived).map((chat) => [chat.id, chat.title]));
  const recent = visit(ids, active).filter((id) => id === active || titles.has(id));
  // A single unsaved draft borrows a slot until it gets a saved chat id.
  if (!active) recent.push(NEW);
  const hidden = !!page && dismissed === active;
  const visible = recent.filter((id) => !hidden || id !== active).slice(-LIMIT);
  const tabs = order.current.filter((id) => visible.includes(id));
  if (!hidden && !tabs.includes(active)) tabs.push(active);
  for (const id of visible) if (!tabs.includes(id)) tabs.push(id);

  useLayoutEffect(() => {
    order.current = tabs;
  });
  useLayoutEffect(() => {
    if (!page) {
      setDismissed(null);
      setIds((old) => visit(old, active));
    }
  }, [active, page, setIds]);

  // Both ways out of the strip — the close button and the limit's eviction —
  // land here: an id that was kept and is not anymore.
  const had = useRef(ids);
  useLayoutEffect(() => {
    const gone = had.current.filter((id) => !ids.includes(id));
    had.current = ids;
    for (const id of gone) onDrop?.(id);
  }, [ids, onDrop]);

  const count = tabs.length + (pageTabs?.openPages.length ?? 0);

  // A wider page can clamp scrollLeft before ResizeObserver runs. Remember
  // the offset before switching and recover it as the strip narrows again.
  const pendingLeft = useRef<number | null>(null);
  useLayoutEffect(() => {
    const strip = selected.current?.parentElement;
    if (!strip) return;
    return () => {
      pendingLeft.current = Math.max(pendingLeft.current ?? 0, strip.scrollLeft);
    };
  }, [page?.id]);

  useLayoutEffect(() => {
    const tab = selected.current;
    const strip = tab?.parentElement;
    if (!tab || !strip) return;
    const reveal = (animate: boolean) => {
      const box = tab.getBoundingClientRect();
      const area = strip.getBoundingClientRect();
      let delta = Math.min(0, box.left - area.left) + Math.max(0, box.right - area.right);
      if (pendingLeft.current !== null) {
        // Stop at the selected tab's left edge even if the old offset was farther right.
        const target = Math.min(pendingLeft.current, strip.scrollLeft + box.left - area.left);
        const limit = strip.scrollWidth - strip.clientWidth;
        delta = Math.max(delta, Math.min(target, limit) - strip.scrollLeft);
        if (target < pendingLeft.current) pendingLeft.current = null;
      }
      if (Math.abs(delta) < 1) return;
      if (animate && Math.abs(delta) < box.width && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        strip.scrollBy({ left: delta, behavior: "smooth" });
      } else {
        strip.scrollLeft += delta;
      }
    };
    reveal(true);
    if (typeof ResizeObserver === "undefined") return;
    // The observer's initial notification must not interrupt a scroll in flight.
    let width = strip.clientWidth;
    const observer = new ResizeObserver(() => {
      if (width === strip.clientWidth) return;
      width = strip.clientWidth;
      reveal(false);
    });
    observer.observe(strip);
    return () => observer.disconnect();
  }, [active, page?.id, count]);

  function close(id: string) {
    setIds((old) => old.filter((one) => one !== id));
    if (id !== active) return;
    if (page) return setDismissed(id);
    fallback(id);
  }

  function fallback(id: string) {
    const next = recent.filter((one) => one !== id).pop();
    if (next) onSelect(next);
    else onNew();
  }

  return (
    <nav ref={bar} className="chat-switcher" aria-label={t("ui.chat.switcher.title")}>
      <div className="chat-tab-row">
        <div className="chat-tab-strip" style={{ "--tab-count": count } as CSSProperties} onWheel={(event) => {
          if (!event.ctrlKey) pendingLeft.current = null;
          if (!event.ctrlKey && !event.deltaX && !event.shiftKey) {
            event.currentTarget.scrollLeft += event.deltaY;
          }
        }}>
          {tabs.map((id) => {
            const title = titles.get(id) || chats.find((chat) => chat.id === id)?.title || t("ui.chat.new");
            const current = !page && id === active;
            const closeLabel = t("ui.chat.switcher.close", { title });
            return (
              <div key={id} ref={current ? selected : undefined} className={current ? "chat-tab current" : "chat-tab"}>
                <button type="button" className="chat-tab-select" title={title} aria-pressed={current}
                  onClick={() => id === active ? pageTabs?.leavePage() : onSelect(id)}>
                  <span className="chat-tab-icon">
                    <ChatIcon status={activity[id]} />
                  </span>
                  <span>{title}</span>
                </button>
                {(id || tabs.length > 1) && (
                  <button type="button" className="chat-tab-close" title={closeLabel} aria-label={closeLabel}
                    onClick={() => close(id)}>
                    <X size={13} />
                  </button>
                )}
              </div>
            );
          })}
          {pageTabs?.openPages.map(({ id, label, icon: Icon }) => {
            const title = t(label);
            const current = page?.id === id;
            const closeLabel = t("ui.chat.switcher.close", { title });
            return (
              <div key={`page:${id}`} ref={current ? selected : undefined} className={current ? "chat-tab current" : "chat-tab"}>
                <button type="button" className="chat-tab-select" title={title} aria-pressed={current}
                  onClick={() => !current && pageTabs.openPage(id)}>
                  <span className="page-tab-icon"><Icon size={14} /></span>
                  <span>{title}</span>
                </button>
                <button type="button" className="chat-tab-close" title={closeLabel} aria-label={closeLabel}
                  onClick={() => {
                    pageTabs.closePage(id);
                    if (current && !pageTabs.previousPage && hidden) fallback(active);
                  }}>
                  <X size={13} />
                </button>
              </div>
            );
          })}
        </div>
      </div>
    </nav>
  );
}

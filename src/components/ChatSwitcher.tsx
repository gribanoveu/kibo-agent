import { useEffect, useLayoutEffect, useRef, type CSSProperties, type RefObject } from "react";
import { CircleCheck, Loader2, MessageCircleQuestion, Plus, X } from "lucide-react";
import { useStoredState } from "../hooks/useStoredState";
import { t, useT } from "../lib/i18n";
import type { ChatSummary } from "../lib/savedChats";
import { shortcutText } from "../lib/shortcuts";
import type { AppMode, ChatActivity } from "../types";
import "./ChatSwitcher.css";

const NEW = "";
const LIMIT = 10;
const isIds = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((id) => typeof id === "string" && id !== NEW);

type Props = {
  mode: AppMode;
  chats: ChatSummary[];
  column: RefObject<HTMLElement | null>;
  activeChat: string | null;
  activity: Record<string, ChatActivity>;
  onSelect: (id: string) => void;
  onNew: () => void;
};

function ChatIcon({ status }: { status?: ChatActivity }) {
  switch (status) {
    case "running":
      return <Loader2 className="chat-tab-running" size={14} aria-label={t("ui.shell.turn_running")} />;
    case "awaitingApproval":
      return <MessageCircleQuestion size={14} aria-label={t("ui.shell.approval_needed")} />;
    case "finished":
      return <CircleCheck size={14} aria-label={t("ui.shell.finished_background")} />;
    default:
      return null;
  }
}

// The sidebar, viewer and docks can all resize independently. Fit the strip
// inside both the actual chat column and the title bar's free space.
function useChatBounds(column: Props["column"]) {
  const bar = useRef<HTMLElement>(null);
  useEffect(() => {
    const chat = column.current;
    const host = bar.current;
    if (!chat || !host) return;
    const fit = () => {
      const area = host.getBoundingClientRect();
      const bounds = chat.getBoundingClientRect();
      const width = Math.min(area.width, bounds.width);
      const left = Math.max(0, Math.min(bounds.left - area.left, area.width - width));
      host.style.setProperty("--tabs-left", left + "px");
      host.style.setProperty("--tabs-width", width + "px");
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(host);
    observer.observe(chat);
    return () => observer.disconnect();
  }, [column]);
  return bar;
}

// Persist least to most recently visited. Keep the visual order stable while
// switching so a clicked tab doesn't move away from the pointer.
function visit(ids: string[], active: string) {
  const next = active ? [...ids.filter((id) => id !== active), active] : ids;
  return next.slice(-LIMIT);
}

export function ChatSwitcher({ mode, chats, column, activeChat, activity, onSelect, onNew }: Props) {
  useT();
  const bar = useChatBounds(column);
  const [ids, setIds] = useStoredState<string[]>(`kibo-chat-tabs-${mode}`, [], isIds);
  const order = useRef(ids);
  const selected = useRef<HTMLDivElement>(null);
  const active = activeChat ?? NEW;
  const titles = new Map(chats.filter((chat) => !chat.archived).map((chat) => [chat.id, chat.title]));
  const recent = visit(ids, active).filter((id) => id === active || titles.has(id));
  // A single unsaved draft borrows a slot until it gets a saved chat id.
  if (!active) recent.push(NEW);
  const visible = recent.slice(-LIMIT);
  const tabs = order.current.filter((id) => visible.includes(id));
  if (!tabs.includes(active)) tabs.push(active);
  for (const id of visible) if (!tabs.includes(id)) tabs.push(id);

  useLayoutEffect(() => {
    order.current = tabs;
  });
  useLayoutEffect(() => {
    setIds((old) => visit(old, active));
  }, [active, setIds]);

  useLayoutEffect(() => {
    const tab = selected.current;
    const strip = tab?.parentElement;
    if (!tab || !strip) return;
    const reveal = (animate: boolean) => {
      const box = tab.getBoundingClientRect();
      const area = strip.getBoundingClientRect();
      const delta = Math.min(0, box.left - area.left) + Math.max(0, box.right - area.right);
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
  }, [active, tabs.length]);

  function close(id: string) {
    setIds((old) => old.filter((one) => one !== id));
    if (id !== active) return;
    const next = recent.filter((one) => one !== id).pop();
    if (next) onSelect(next);
    else onNew();
  }

  return (
    <nav ref={bar} className="chat-switcher" aria-label={t("ui.chat.switcher.title")}>
      <div className="chat-tab-row">
        <div className="chat-tab-strip" style={{ "--tab-count": tabs.length } as CSSProperties} onWheel={(event) => {
          if (!event.ctrlKey && !event.deltaX && !event.shiftKey) {
            event.currentTarget.scrollLeft += event.deltaY;
          }
        }}>
          {tabs.map((id) => {
            const title = titles.get(id) || chats.find((chat) => chat.id === id)?.title || t("ui.chat.new");
            const current = id === active;
            const closeLabel = t("ui.chat.switcher.close", { title });
            return (
              <div key={id} ref={current ? selected : undefined} className={current ? "chat-tab current" : "chat-tab"}>
                <button type="button" className="chat-tab-select" title={title} aria-pressed={current}
                  onClick={() => !current && onSelect(id)}>
                  <ChatIcon status={activity[id]} />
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
        </div>
        <button type="button" className="chat-tab-new" data-tour="new-chat" aria-label={t("ui.chat.new")}
          title={t("ui.chat.new.shortcut", { keys: shortcutText("newChat") })} onClick={onNew}>
          <Plus size={16} />
        </button>
      </div>
    </nav>
  );
}

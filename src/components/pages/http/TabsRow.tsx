import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { t, useT } from "../../../lib/ui/i18n";
import {
  ChevronDown,
  ChevronRight,
  Columns2,
  Folder,
  MoreHorizontal,
  PanelTop,
  Rows2,
} from "lucide-react";
import { ChatMenu } from "../../chat/ChatMenu";
import { tabsThatFit } from "../../../lib/pages/http/tabFit";
import {
  type MovePlace,
} from "../../../lib/pages/http/httpClient";

export type Tab = "params" | "headers" | "auth" | "body" | "scripts" | "description" | "preview";

/** The response under the request, beside it, or on a tab of its own. */
export type Layout = "stacked" | "side" | "tabs";
export const LAYOUTS = [
  { value: "stacked", icon: Rows2, title: "ui.http.response_under" },
  { value: "side", icon: Columns2, title: "ui.http.response_beside" },
  { value: "tabs", icon: PanelTop, title: "ui.http.response_as_tabs" },
] as const;
export const isLayout = (v: unknown): v is Layout => v === "stacked" || v === "side" || v === "tabs";
export const isIds = (v: unknown): v is string[] => Array.isArray(v) && v.every((id) => typeof id === "string");

/**
 * Neither side closes: the request keeps its tabs and a couple of lines of
 * body, the response its tabs and a few lines — under it, or beside it. On tabs
 * there is no line between them to drag.
 */
export const PANE_MIN: Record<Layout, number> = { stacked: 160, side: 400, tabs: 160 };
export const RESPONSE_MIN: Record<Layout, number> = { stacked: 160, side: 320, tabs: 160 };
export const isSize = (v: unknown): v is number | null => v === null || (typeof v === "number" && v > 0);

/**
 * Where a move goes, as the tree it is: a list in the dialog, not a dropdown — the
 * dialog's body scrolls, and would cut a menu off. A place that holds others folds;
 * at first only the way to where the item is now is open, so many collections are
 * a short list.
 */
export function MovePicker({ places, value, onPick }: { places: MovePlace[]; value: string | null; onPick: (id: string) => void }) {
  useT();
  const holders = new Set(places.flatMap((p) => p.parents));
  const [closed, setClosed] = useState(() => {
    const here = places.find((p) => p.here);
    const open = new Set(here ? [...here.parents, here.id] : []);
    return new Set([...holders].filter((id) => !open.has(id)));
  });
  const fold = (id: string) =>
    setClosed((c) => {
      const next = new Set(c);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const all = closed.size > 0;
  return (
    <div className="http-move">
      {holders.size > 0 && (
        <button type="button" className="http-bar-button http-move-all" onClick={() => setClosed(all ? new Set() : new Set(holders))}>
          {all ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          {all ? t("ui.http.expand_all") : t("ui.http.collapse_all")}
        </button>
      )}
      <div className="http-move-list" role="listbox" aria-label={t("ui.http.move_where")}>
        {places
          .filter((p) => !p.parents.some((id) => closed.has(id)))
          .map((p) => (
            <div key={p.id} className="http-move-row" style={{ "--depth": p.parents.length } as CSSProperties}>
              {holders.has(p.id) ? (
                <button type="button" className="http-icon-button" aria-label={closed.has(p.id) ? t("ui.http.expand_named", { name: p.label }) : t("ui.http.collapse_named", { name: p.label })} aria-expanded={!closed.has(p.id)} onClick={() => fold(p.id)}>
                  {closed.has(p.id) ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                </button>
              ) : (
                <span className="http-move-gap" />
              )}
              <button
                type="button"
                role="option"
                aria-label={p.label}
                aria-selected={value === p.id}
                disabled={p.here}
                title={p.here ? t("ui.http.here_now") : p.label}
                className={`http-move-target${p.parents.length === 0 ? " collection" : ""}${value === p.id ? " on" : ""}`}
                onClick={() => onPick(p.id)}
              >
                {p.parents.length > 0 && <Folder size={13} className="http-tree-icon" />}
                <span className="http-move-name">{p.name}</span>
                {p.here && <span className="http-move-here">{t("ui.http.here_now")}</span>}
              </button>
            </div>
          ))}
      </div>
    </div>
  );
}


/** One of a row's tabs: what the row draws, and what the "⋯" names it by. */
export type TabFace<Id extends string> = {
  id: Id;
  label: ReactNode;
  /** The same tab in the "⋯", where the preview's eye alone would say nothing. */
  menu: string;
  /** The mark beside the name: a count, or the dot of something to look at. */
  extra?: ReactNode;
  /** The eye: at the row's far end where there is room for it. */
  aside?: boolean;
  title?: string;
  ariaLabel?: string;
};

/**
 * A row of tabs, each with its mark — the request's, and in the card's header the
 * answer's too, `label` naming which of the two it is.
 *
 * `fitted` is the card's header, where the window can be narrower than the row:
 * the tabs it has no room for wait behind a "⋯" at the row's end, with their
 * marks, so that none of them is off the edge. Elsewhere they all stay, and wrap.
 */
export function TabsRow<Id extends string>({
  label,
  items,
  value,
  onPick,
  fitted = false,
}: {
  /** What the row is a row of, for a reader that cannot see it. */
  label: string;
  items: TabFace<Id>[];
  value: Id;
  onPick: (id: Id) => void;
  fitted?: boolean;
}) {
  useT();
  const row = useRef<HTMLDivElement>(null);
  /** How many of the last tabs the window has no room for — none while they fit. */
  const [cut, setCut] = useState(0);

  useLayoutEffect(() => {
    if (!fitted) return;
    const el = row.current;
    const head = el?.parentElement;
    if (!el || !head) return;
    const measure = () => {
      // The room the head leaves this row: its own width less every child of the head
      // that keeps a width of its own — a spacer takes what is left, not room — and the
      // gaps between. Read on the head, and never on the row: the row gives way as tabs
      // go into the "⋯", and a width read there would put one more in on every pass.
      const gap = parseFloat(getComputedStyle(head).columnGap) || 0;
      let taken = 0;
      for (const child of Array.from(head.children) as HTMLElement[]) {
        if (child === el || child.offsetWidth === 0) continue;
        if (getComputedStyle(child).flexGrow !== "0") continue;
        taken += child.offsetWidth + gap;
      }
      const room = head.clientWidth - taken;
      const rowGap = parseFloat(getComputedStyle(el).columnGap) || 0;
      // Every tab's width, the ones already in the "⋯" included: out of the row they keep
      // the width they would have in it, and so come back when the window makes room.
      let more = 0;
      const widths = new Map<Id, number>();
      for (const child of Array.from(el.children) as HTMLElement[]) {
        const id = child.dataset.tab as Id | undefined;
        if (id === undefined) more = child.offsetWidth;
        else widths.set(id, child.offsetWidth);
      }
      // The longest run from the left that fits, the "⋯" counted in where it is needed.
      setCut(items.length - tabsThatFit(items.map((item) => widths.get(item.id) ?? 0), rowGap, more, room));
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(head);
    return () => watch.disconnect();
  });

  const shown = items.length - cut;
  // The tab on screen may be one the "⋯" took: the row then says it is in there, rather
  // than marking none as chosen while the pane below shows that very tab.
  const inMenu = cut > 0 && items.findIndex((item) => item.id === value) >= shown;
  return (
    <div className={`http-subtabs${fitted ? " http-subtabs-fit" : ""}`} role="tablist" aria-label={label} ref={row}>
      {items.map((item, i) => (
        <button
          key={item.id}
          type="button"
          role="tab"
          data-tab={item.id}
          aria-selected={value === item.id}
          // Out of the row, and out of the tab order with it: `visibility: hidden` still takes the focus.
          inert={i >= shown || undefined}
          className={`http-subtab${value === item.id ? " on" : ""}${item.aside ? " http-subtab-aside" : ""}${i >= shown ? " cut" : ""}`}
          title={item.title}
          aria-label={item.ariaLabel}
          onClick={() => onPick(item.id)}
        >
          {item.label}
          {item.extra}
        </button>
      ))}
      {fitted && (
        // Drawn whether or not anything is behind it: its width is what the row has to
        // keep for the tabs it can no longer show.
        <div className={`http-subtab-more${cut > 0 ? "" : " idle"}`}>
          <ChatMenu
            icon={<MoreHorizontal size={15} />}
            items={items.slice(shown).map((item) => ({ id: item.id, label: item.menu, icon: item.extra, onSelect: () => onPick(item.id) }))}
          />
          {inMenu && (
            <span className="http-dot http-dot-accent" role="img" aria-label={t("ui.http.tab_in_menu")} title={t("ui.http.tab_in_menu_why")} />
          )}
        </div>
      )}
    </div>
  );
}

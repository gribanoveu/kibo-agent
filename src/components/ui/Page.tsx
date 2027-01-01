import { t } from "../../lib/ui/i18n";
import { useEffect, useRef, type ComponentType, type ReactNode } from "react";
import { X } from "../icons";
import { InfoTip } from "./InfoTip";
import { matches } from "../../lib/shortcuts";
import "./Page.css";

type PageProps = {
  title: string;
  /** Tabs, a search, buttons — pinned while the page scrolls. */
  bar?: ReactNode;
  /** A `PageSheet` over the page while one is open: it moves nothing aside. */
  sheet?: ReactNode;
  /** Names the page for the first-run tour, which rings it. */
  tour?: string;
  children: ReactNode;
};

/**
 * A sidebar page (pages.tsx): a bar pinned at the top, what the page lists under
 * it, and the sheet of what it opened over its right side. The name is in the
 * window's title bar (App.tsx); `title` is what a screen reader calls the page.
 * Every page is drawn with it, so a new one only fills it in.
 */
export function Page({ title, bar, sheet, tour, children }: PageProps) {
  return (
    <section className="page" aria-label={title} data-tour={tour}>
      {bar && <header className="page-bar">{bar}</header>}
      <div className="page-body">{children}</div>
      {sheet}
    </section>
  );
}

type PanelProps = {
  icon: ComponentType<{ size?: number }>;
  /** The heading's word, as a pane names itself ("Skill", "MCP") — with a tip beside it where the
   * heading needs a sentence of its own. */
  title: ReactNode;
  /** What a screen reader calls the panel — the thing it is about. */
  label: string;
  /** A sentence about the sheet, in an ⓘ beside the heading. */
  info?: string;
  /** The sheet's own buttons, in the head beside the close one. */
  actions?: ReactNode;
  onClose: () => void;
  children: ReactNode;
};

/** What a page says while it has nothing to show; `action` is what starts it. */
export function PageEmpty({ icon: Icon, action, children }: { icon: ComponentType<{ size?: number }>; action?: ReactNode; children: ReactNode }) {
  return (
    <div className="page-empty">
      <Icon size={24} />
      <p>{children}</p>
      {action}
    </div>
  );
}

/**
 * What a page opens, laid over its right side in the look of the panes beside
 * the chat (AsidePanel): a heading with a close button, and a body that
 * scrolls on its own. The page keeps its width, and what shows of it left of
 * the sheet still answers a click — another item opens in the same sheet.
 * Escape or a click anywhere else closes it, unless a menu or a dialog is
 * open over it — that layer closes first. A key that went to a text field is
 * the field's; a click on what opens things in the sheet (`data-sheet-opener`:
 * a card, a row, a toggle) is that one's to handle.
 */
export function PageSheet({ icon: Icon, title, label, info, actions, onClose, children }: PanelProps) {
  const box = useRef<HTMLElement>(null);
  useEffect(() => {
    const layered = () => document.querySelector('.dropdown-menu, [role="menu"], [role="dialog"]') !== null;
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof Element && e.target.closest("input, textarea, [contenteditable]");
      // A tip's Escape is the tip's (it says so by handling the event).
      if (matches(e, "close") && !typing && !e.defaultPrevented && !layered()) onClose();
    };
    const onDown = (e: PointerEvent) => {
      const at = e.target instanceof Element ? e.target : null;
      // A tip is drawn in the body, outside the sheet's box, but it is the sheet's own.
      if (at && (box.current?.contains(at) || at.closest("[data-sheet-opener]") || at.closest(".info-tip-pop"))) return;
      if (!layered()) onClose();
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onDown);
    };
  }, [onClose]);
  return (
    <aside ref={box} className="page-sheet" aria-label={label}>
      <div className="page-sheet-head">
        <h2>
          <Icon size={14} />
          {title}
          {info && <InfoTip below text={info} />}
        </h2>
        <div className="page-sheet-tools">
          {actions}
          <button type="button" className="page-sheet-close" title={t("ui.panel.close")} aria-label={t("ui.panel.close")} onClick={onClose}>
            <X size={14} />
          </button>
        </div>
      </div>
      {/* `text-scale`: what a sheet holds reads at the user's text size, as the chat does. */}
      <div className="page-sheet-body text-scale">{children}</div>
    </aside>
  );
}

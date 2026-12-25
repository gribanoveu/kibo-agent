import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Info } from "lucide-react";
import { matches } from "../../lib/shortcuts";
import { t } from "../../lib/ui/i18n";
import "./InfoTip.css";

/** The tip's own width (`InfoTip.css`), and the room kept between it and the icon. */
const WIDTH = 220;
const GAP = 6;
const MARGIN = 8;

/**
 * An info icon with a tooltip of its own: hover or focus shows it, a click
 * pins it open, Escape or a click outside closes it — the app draws its own,
 * as Dropdown and Modal do, not the platform's `title`. Reusable wherever a
 * label needs a sentence of explanation.
 *
 * The tip is drawn in the body rather than beside the icon: a dialog's body
 * scrolls, and a box hanging under an icon would count toward that overflow and
 * leave a scrollbar for a hint the reader only glanced at. It is placed from the
 * icon's own box — over it, or under it with `below` — and kept inside the
 * window.
 */
export function InfoTip({ text, below = false }: { text: string; below?: boolean }) {
  const [hovered, setHovered] = useState(false);
  const [pinned, setPinned] = useState(false);
  const wrap = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!pinned) return;
    const onDown = (e: PointerEvent) => {
      if (!wrap.current?.contains(e.target as Node) && !pop.current?.contains(e.target as Node)) {
        setPinned(false);
        setHovered(false);
      }
    };
    // A real click focuses the button first, so focus's show is let go of
    // too — else Escape and the second click would leave it open. It is marked
    // handled as a menu's is: the dialog the icon sits in stays open.
    const onKey = (e: KeyboardEvent) => {
      if (matches(e, "close")) {
        e.preventDefault();
        setPinned(false);
        setHovered(false);
      }
    };
    document.addEventListener("pointerdown", onDown);
    // In the capture phase, as `Dropdown` does: a dialog's own Escape is a listener too,
    // and it was attached before this one — bubbling, it would see `defaultPrevented` still
    // false and close itself together with the tip.
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [pinned]);

  const shown = hovered || pinned;

  // Placed once drawn: its height decides whether it fits over the icon, and
  // its width keeps it off the window's edges.
  const pop = useRef<HTMLSpanElement>(null);
  const [place, setPlace] = useState<{ top: number; left: number } | null>(null);
  useLayoutEffect(() => {
    if (!shown) return setPlace(null);
    const anchor = button.current?.getBoundingClientRect();
    if (!anchor) return;
    const height = pop.current?.offsetHeight ?? 0;
    const centred = anchor.left + anchor.width / 2 - WIDTH / 2;
    const left = Math.min(Math.max(MARGIN, centred), Math.max(MARGIN, window.innerWidth - WIDTH - MARGIN));
    const over = anchor.top - GAP - height;
    // Under it when asked to, and when there is no room over it.
    setPlace({ top: below || over < MARGIN ? anchor.bottom + GAP : over, left });
  }, [shown, below, text]);

  const tip =
    shown &&
    createPortal(
      <span
        ref={pop}
        role="tooltip"
        className="info-tip-pop"
        style={{ top: place?.top ?? 0, left: place?.left ?? 0, visibility: place ? "visible" : "hidden" }}
      >
        {text}
      </span>,
      document.body,
    );

  return (
    <span className="info-tip" ref={wrap}>
      <button
        type="button"
        ref={button}
        className="info-tip-btn"
        aria-label={t("ui.common.more_info")}
        aria-expanded={shown}
        onPointerEnter={() => setHovered(true)}
        onPointerLeave={() => setHovered(false)}
        onFocus={() => setHovered(true)}
        onBlur={() => setHovered(false)}
        onClick={() => {
          setPinned((v) => !v);
          setHovered(false);
        }}
      >
        <Info size={12} aria-hidden />
      </button>
      {tip}
    </span>
  );
}

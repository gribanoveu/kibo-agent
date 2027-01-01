import { useEffect, useState } from "react";
import { isAsideTab, type AsideTab } from "../../types";
import { ideDocks, isSavedDocks, openPane, togglePane, type Docks } from "../../lib/window/docks";
import { nativeFrame, windowsFrame } from "../../lib/window/window";
import { useMediaQuery } from "../ui/useMediaQuery";
import { roomFor } from "./usePanelSizes";
import { useShortcuts } from "../ui/useShortcuts";
import { isBoolean, useStoredState } from "../ui/useStoredState";

/** A pane as the layout needs it: where its key and the menu open it. */
type PaneRef = { id: AsideTab; dock: "right" | "bottom" };

/** A stored pane id, if it still opens in `dock` — a pane may have moved docks since it was stored. */
const isPaneIn =
  (panes: readonly PaneRef[], dock: PaneRef["dock"]) =>
  (value: unknown): value is AsideTab =>
    isAsideTab(value) && panes.find((p) => p.id === value)?.dock === dock;
// Any pane may sit under the top one: Changes goes there when the top is taken.
const isBottomTab = (value: unknown): value is AsideTab | null => value === null || isAsideTab(value);

/**
 * How the window is laid out: the sidebar, the column of panes right of the
 * chat, the terminal under the message box, and the IDE layout's swap. What
 * fits a narrow window is derived, not stored — wider again, everything comes
 * back as it was left. Where each pane goes is `lib/window/docks.ts`'s rule; this
 * holds the answer and the room the window has for it.
 */
export function useDocks({
  agentMode,
  ideLayout,
  setIdeLayout,
  page,
  panes,
  viewerOpen,
  closeViewer,
  swapViewer,
  terminalPaste,
  newChat,
}: {
  agentMode: boolean;
  /** The IDE layout's flag, held by App: the pages' guard reads it too. */
  ideLayout: boolean;
  setIdeLayout: (next: boolean) => void;
  /** The open sidebar page, if any: one with a dock keeps the column beside it. */
  page: { dock: boolean } | null;
  panes: readonly PaneRef[];
  viewerOpen: boolean;
  closeViewer: () => void;
  /** Each layout keeps its own files open. */
  swapViewer: () => void;
  terminalPaste: { command: string } | null;
  /** A chat before its first message: Overview has nothing to tell of it yet,
      so it does not show and is not opened there. */
  newChat: boolean;
}) {
  const ide = agentMode && ideLayout;
  const [compact, setCompact] = useStoredState("kibo-projects-compact", false, isBoolean);
  const [historyOpen, setHistoryOpen] = useState(false);
  // Hidden until its button on the rail asks for it: a chat under way opens on
  // Overview, its own pane, unless it was closed by hand. New keys for both:
  // the old ones hold what the previous defaults wrote when the app mounted,
  // and would keep every profile on them.
  const [asideHidden, setAsideHidden] = useStoredState("atlas-dock-closed", false, isBoolean);
  const [tab, setTab] = useStoredState<AsideTab>("atlas-dock-pane", "overview", isPaneIn(panes, "right"));
  // The plan's sheet over the chat: closed until its key or menu asks for it.
  const [planOpen, setPlanOpen] = useStoredState("atlas-plan-open", false, isBoolean);
  // The terminal under the message box: closed when null.
  const [bottomTab, setBottomTab] = useStoredState<AsideTab | null>("atlas-bottom-tab", null, isBottomTab);
  // Keep the dock while compact navigation fits beside it.
  const frame = nativeFrame || windowsFrame ? 0 : 2;
  // The rail is the chat's: a page hides the chat and it with it.
  const paneRail = agentMode && !page;
  const dockFits = useMediaQuery(`(min-width: ${roomFor({ rail: true, viewer: viewerOpen, dock: true, frame, ide, paneRail })}px)`);
  // The column shows what was opened, while it fits — beside an Agent
  // chat, or beside a page that keeps it. Before the first message Overview
  // has nothing to tell yet: the column stays away, and the pane stored for
  // it shows once the chat starts.
  const docked = page ? page.dock : agentMode;
  const overviewOff = newChat && tab === "overview";
  const topHidden = asideHidden || tab === "plan" || !dockFits || !docked || overviewOff;
  // The terminal is not in the column: it opens under the message box, as wide
  // as the chat, so it needs no width of the window's own.
  const bottomShown = agentMode ? bottomTab : null;
  // The sheet overlays only the chat and never takes the column's slot.
  const planSheet = agentMode && !page && planOpen;
  const dockShown = !topHidden;
  const sidebarFits = useMediaQuery(`(min-width: ${roomFor({ rail: false, viewer: viewerOpen, dock: dockShown, frame, ide, paneRail })}px)`);
  // On screen in either dock: what decides whether a pane's data is read.
  const shown = (pane: AsideTab) => pane === "plan" ? planSheet : (tab === pane && !topHidden) || bottomShown === pane;

  const docks: Docks = { top: tab, topHidden, bottom: bottomShown, swap: ide };
  const putDocks = (next: Docks) => {
    setTab(next.top);
    // On a new chat Overview shows nowhere by rule, not by the user's hand:
    // that hidden state is not kept, or the first message would open on a
    // column they never closed.
    setAsideHidden(newChat && next.top === "overview" ? asideHidden : next.topHidden);
    setBottomTab(next.bottom);
  };
  const setDocks = (next: Docks) => {
    if (next.top === "plan") return setPlanOpen(!next.topHidden);
    // A chat before its first message has no Overview: asking for it leaves
    // the column as it was.
    if (newChat && next.top === "overview" && !next.topHidden) return;
    // A pane asked for where the viewer leaves the column no room: the viewer
    // gives way, or the pane would open out of sight.
    if (!dockFits && !next.topHidden) closeViewer();
    putDocks(next);
  };
  // The tree is what the layout is for: it opens with it, in the dock now on the
  // left. Leaving puts back the panes the user had open — as asked for, not as
  // the window's width last let them show.
  const [beforeIde, setBeforeIde] = useStoredState<Docks | null>("atlas-docks-before-ide", null, isSavedDocks);
  // Not through `setDocks` either way: there a pane with no room closes the
  // files, and these are the layout's own, put away by the swap below.
  const toggleIde = () => {
    if (!ideLayout) {
      setBeforeIde({ top: tab, topHidden: asideHidden, bottom: bottomTab });
      putDocks(ideDocks(docks));
    } else if (beforeIde) {
      putDocks(beforeIde);
    }
    // Each layout keeps its own files open.
    swapViewer();
    setIdeLayout(!ideLayout);
  };
  const openTab = (next: AsideTab) =>
    setDocks(openPane(docks, next, panes.find((p) => p.id === next)?.dock ?? "right"));
  // A command sent to a shell shows the shell.
  useEffect(() => {
    if (terminalPaste) openTab("terminal");
    // Once per ask: not again when the layout changes.
  }, [terminalPaste]);

  // A pane's key shows it, or hides it where it already is (`lib/shortcuts.ts`).
  useShortcuts(
    Object.fromEntries(
      panes.map(({ id, dock }) => [
        id,
        () => {
          if (id === "plan") return setPlanOpen((open) => !open);
          // Focus leaves the composer, so the shell that opens takes the typing.
          if (id === "terminal") (document.activeElement as HTMLElement | null)?.blur();
          setDocks(togglePane(docks, id, dock));
        },
      ]),
    ),
  );

  return {
    compactSidebar: compact || !sidebarFits,
    toggleCompact: sidebarFits ? () => setCompact((value) => !value) : undefined,
    historyOpen,
    tab,
    topHidden,
    bottomShown,
    planSheet,
    dockShown,
    docks,
    setDocks,
    openTab,
    toggleIde,
    toggleHistory: () => setHistoryOpen((open) => !open),
    shown,
    setHistoryOpen,
    closePlan: () => setPlanOpen(false),
    hideAside: () => setAsideHidden(true),
    closeBottom: () => setBottomTab(null),
  };
}
import { ChatMenu, type ChatMenuItem } from "../chat/ChatMenu";
import { Code, Download, Info, MoreVertical, Settings, TerminalSquare } from "../icons";
import { PANES } from "../panes";
import { shortcutText } from "../../lib/shortcuts";
import { t, useT } from "../../lib/ui/i18n";
import type { AsideTab } from "../../types";
import "./PaneRail.css";

type Props = {
  /** Whether the window is laid out for documents: files left, the file in the middle, the chat right. */
  ideLayout: boolean;
  onToggleIde: () => void;
  /** Whether Terminal is showing; its button shows and hides it. */
  terminalOpen: boolean;
  onToggleTerminal: () => void;
  /** Whether Overview is showing; its button shows and hides it. */
  overviewOpen: boolean;
  onToggleOverview: () => void;
  /** A chat before its first message: there is no Overview to open yet — the
      button is dimmed, and its hint says when it comes. */
  overviewDisabled?: boolean;
  /** Shows the side panel on one particular pane — the "…" menu and its rows. */
  onOpenPanel: (tab: AsideTab) => void;
  /** Settings from the "…" menu, where the window has no sidebar to open them from. */
  onOpenSettings?: () => void;
  /** Writes the conversation out as a file. One entry of the "…" menu. */
  onExport?: () => void;
};

/**
 * The window's right edge: the buttons that open the side panes, stacked as
 * an editor's activity bar, right of the pane they open. The "…" menu holds
 * the panes that have no button of their own, and what can be done to the
 * conversation itself.
 */
export function PaneRail({
  ideLayout,
  onToggleIde,
  terminalOpen,
  onToggleTerminal,
  overviewOpen,
  onToggleOverview,
  overviewDisabled = false,
  onOpenPanel,
  onOpenSettings,
  onExport,
}: Props) {
  useT();
  // The side panels first — they are what the menu is opened for — then what
  // can be done to the conversation itself.
  const menu: ChatMenuItem[] = [
    ...PANES.filter((p) => p.id !== "terminal").map(({ id, label, icon: Icon }) => {
      const off = id === "overview" && overviewDisabled;
      return {
        id,
        label: t(label),
        icon: <Icon size={14} />,
        shortcut: shortcutText(id),
        disabled: off,
        hint: off ? t("ui.chat.overview.first_message") : undefined,
        onSelect: () => onOpenPanel(id),
      };
    }),
    ...(onOpenSettings
      ? [
          {
            id: "settings",
            label: t("ui.settings.title"),
            icon: <Settings size={14} />,
            shortcut: shortcutText("settings"),
            divided: true,
            onSelect: onOpenSettings,
          },
        ]
      : []),
    ...(onExport
      ? [
          {
            id: "export",
            label: t("ui.chat.export"),
            icon: <Download size={14} />,
            divided: !onOpenSettings,
            onSelect: onExport,
          },
        ]
      : []),
  ];

  return (
    <nav className="pane-rail" aria-label={t("ui.chat.panels")}>
      <button
        type="button"
        className={`iconbtn${overviewOpen ? " on" : ""}`}
        title={
          overviewDisabled
            ? t("ui.chat.overview.first_message")
            : `${overviewOpen ? t("ui.chat.overview.hide") : t("ui.chat.overview.show")} (${shortcutText("overview")})`
        }
        aria-pressed={overviewOpen}
        data-tour="overview"
        disabled={overviewDisabled}
        onClick={onToggleOverview}
      >
        <Info size={18} />
      </button>
      <button
        type="button"
        className={`iconbtn${terminalOpen ? " on" : ""}`}
        title={`${terminalOpen ? t("ui.chat.terminal.hide") : t("ui.chat.terminal.show")} (${shortcutText("terminal")})`}
        aria-pressed={terminalOpen}
        data-tour="terminal"
        onClick={onToggleTerminal}
      >
        <TerminalSquare size={18} />
      </button>
      <button
        type="button"
        className={`iconbtn${ideLayout ? " on" : ""}`}
        title={`${ideLayout ? t("ui.chat.layout.leave_ide") : t("ui.chat.layout.enter_ide")} (${shortcutText("ideLayout")})`}
        aria-pressed={ideLayout}
        data-tour="ide"
        onClick={onToggleIde}
      >
        <Code size={18} />
      </button>
      {/* The menu holds every pane and the conversation's own actions: it is
          the one button here that does not toggle a side panel. */}
      <ChatMenu items={menu} icon={<MoreVertical size={18} />} tour="panes" />
    </nav>
  );
}

import { useEffect, useRef, useState } from "react";
import { Plus, X } from "lucide-react";
import { AgentList } from "./AgentList";
import { ProcessList } from "./ProcessList";
import { useAgents } from "../../hooks/agents/useAgents";
import { useProcesses } from "../../hooks/agents/useProcesses";
import { useTerminals } from "../../hooks/agents/useTerminals";
import { useTerminalScreen } from "../../hooks/agents/useTerminalScreen";
import { queuePaste } from "../../lib/agents/pasteAtPrompt";
import { shortcutText } from "../../lib/shortcuts";
import { t, useT } from "../../lib/ui/i18n";
import { terminalQuote, terminalTitle, type TerminalInfo } from "../../lib/agents/terminal";
import "./TerminalPanel.css";
import type { AgentFocus } from "../../lib/chat/describeTool";

type Props = {
  active: boolean;
  workspace: string | null;
  /** The background process a chat row asked to see — `null` for the list, as the Background card asks; a new object each ask. */
  processFocus: { id: number | null } | null;
  /** The open chat: only what it started is listed. `null` before its first message. */
  chatId: string | null;
  /** Opens a helper run in the sheet over the chat. */
  onOpenAgent: (agent: AgentFocus) => void;
  /** Says the ask was taken: the pane, drawn anew each time it opens, is not handed it again. */
  onFocusTaken: () => void;
  /** A command an answer asked to put in a shell; a new object each ask. */
  terminalPaste: { command: string } | null;
  /** Says the ask was taken, so it is not taken again when the pane is drawn anew. */
  onTerminalPasted: () => void;
  /** Puts text into the message being written. */
  onAddToChat: (text: string) => void;
  /** Hides the pane, as the chat header's Terminal button does; the shells keep running. */
  onClosePane?: () => void;
};

/** What the pane shows: one of the user's shells, the agent's background processes, or its helpers. */
type Shown = number | "processes" | "agents";

/** One shell's screen, and "Add to chat" over it while something is selected. */
function TerminalView({ terminal, onAddToChat }: { terminal: TerminalInfo; onAddToChat: (text: string) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [selection, setSelection] = useState("");
  const { clearSelection } = useTerminalScreen(terminal.id, ref, setSelection);
  return (
    <div className="terminal-screen">
      <div ref={ref} className="terminal-view" />
      {selection.trim() && (
        <button
          type="button"
          className="terminal-quote"
          onClick={() => {
            onAddToChat(terminalQuote(terminal, selection));
            clearSelection();
            setSelection("");
          }}
        >
          {t("ui.term.add_to_chat")}
        </button>
      )}
    </div>
  );
}

/**
 * The Terminal tab, under the message box: the user's own shells, a tab each,
 * and the agent's background processes and helper agents as the last two tabs —
 * what Overview's Background card opens it on. Opening the pane
 * gives a shell, as a terminal window does — once per folder, not again after
 * the last is closed.
 */
export function TerminalPanel({ active, workspace, chatId, processFocus, onOpenAgent, onFocusTaken, terminalPaste, onTerminalPasted, onAddToChat, onClosePane }: Props) {
  useT();
  const { processes, error: processError, stop } = useProcesses(active, chatId);
  const { agents, error: agentError, stop: stopAgent } = useAgents(active, chatId);
  const shells = useTerminals(active, workspace);
  const [picked, setPicked] = useState<Shown | null>(null);
  // The ask taken from App, kept here: the list is drawn only once it is picked.
  const [processAsk, setProcessAsk] = useState<{ id: number | null } | null>(null);
  const openedFor = useRef<string | null>(null);
  // The ask taken from App. App lets go of it once told, but StrictMode runs
  // this effect a second time before App has heard.
  const taken = useRef<object | null>(null);

  useEffect(() => {
    if (!active || !workspace || !shells.loaded) return;
    const first = openedFor.current !== workspace;
    openedFor.current = workspace;
    const ask = terminalPaste && taken.current !== terminalPaste ? terminalPaste : null;
    if (!ask) {
      // A list asked for as the pane opened stays in front of the new shell.
      if (first && shells.terminals.length === 0) void shells.open().then((t) => t && setPicked((p) => p ?? t.id));
      return;
    }
    taken.current = ask;
    onTerminalPasted();
    // The shell on screen while it still runs, else the newest that does, else a new one.
    const live = shells.terminals.filter((t) => t.state.state === "running");
    const target = live.find((t) => t.id === picked) ?? live[live.length - 1];
    // Queued by the terminal's id: whichever screen draws it pastes it.
    const show = (id: number) => {
      queuePaste(id, ask.command);
      setPicked(id);
    };
    if (target) show(target.id);
    else void shells.open().then((t) => t && show(t.id));
  }, [active, workspace, shells.loaded, shells.terminals, shells.open, terminalPaste, onTerminalPasted, picked]);

  useEffect(() => {
    if (!processFocus) return;
    setPicked("processes");
    setProcessAsk(processFocus);
    onFocusTaken();
  }, [processFocus]);

  // A picked shell that was closed falls back to the newest one left.
  const newest = shells.terminals[shells.terminals.length - 1];
  const listed = picked === "processes" || picked === "agents" ? picked : null;
  const drawn = listed ? undefined : (shells.terminals.find((t) => t.id === picked) ?? newest);
  const shown: Shown = drawn?.id ?? listed ?? "processes";
  const running = processes.filter((p) => p.state.state === "running").length;
  const helping = agents.filter((a) => a.state.state === "running").length;
  const newShell = () => void shells.open().then((t) => t && setPicked(t.id));

  return (
    <div className="terminal-panel">
      <div className="terminal-tabs" role="tablist" aria-label={t("ui.term.tabs")}>
        {shells.terminals.map((slot) => (
          <div key={slot.id} className={`terminal-tab${shown === slot.id ? " selected" : ""}`}>
            <button
              type="button"
              role="tab"
              aria-selected={shown === slot.id}
              className={`terminal-tab-name${slot.state.state === "running" ? "" : " ended"}`}
              onClick={() => setPicked(slot.id)}
            >
              {terminalTitle(slot)}
            </button>
            <button
              type="button"
              className="terminal-tab-close"
              aria-label={t("ui.term.close", { shell: slot.shell })}
              title={t("ui.term.close.title")}
              onClick={() => void shells.close(slot.id)}
            >
              <X size={12} />
            </button>
          </div>
        ))}
        <button
          type="button"
          className="iconbtn terminal-new"
          title={workspace ? t("ui.term.new") : t("ui.term.new.no_folder")}
          aria-label={t("ui.term.new")}
          disabled={!workspace}
          onClick={newShell}
        >
          <Plus size={14} />
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={shown === "processes"}
          className={`terminal-tab-name terminal-processes-tab${shown === "processes" ? " selected" : ""}`}
          onClick={() => setPicked("processes")}
        >
          {t("ui.term.processes")}
          {running > 0 && <span className="terminal-running">{running}</span>}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={shown === "agents"}
          className={`terminal-tab-name terminal-processes-tab${shown === "agents" ? " selected" : ""}`}
          onClick={() => setPicked("agents")}
        >
          {t("ui.term.agents")}
          {helping > 0 && <span className="terminal-running">{helping}</span>}
        </button>
        {onClosePane && (
          <button
            type="button"
            className="iconbtn terminal-hide"
            title={t("ui.term.hide", { key: shortcutText("terminal") ?? "" })}
            aria-label={t("ui.term.hide.short")}
            onClick={onClosePane}
          >
            <X size={14} />
          </button>
        )}
      </div>
      {shells.error && <div className="terminal-error">{shells.error}</div>}
      {drawn ? (
        <TerminalView key={drawn.id} terminal={drawn} onAddToChat={onAddToChat} />
      ) : shown === "agents" ? (
        <div className="terminal-processes">
          <AgentList agents={agents} error={agentError} onStop={stopAgent} onOpen={onOpenAgent} />
        </div>
      ) : (
        <div className="terminal-processes">
          <ProcessList processes={processes} error={processError} onStop={stop} focus={processAsk} />
        </div>
      )}
    </div>
  );
}

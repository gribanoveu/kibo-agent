import { t, useT, type PluralBase } from "../../../lib/ui/i18n";
import { useState, type ReactNode } from "react";
import { ChevronRight, GitBranch, Plug, Telescope, TerminalSquare } from "../../icons";
import { ContextBar, ContextDetails, contextPercent } from "../../chat/ContextMeter";
import { compactTokens } from "../../../lib/usage";
import { type AgentInfo, briefTitle } from "../../../lib/agents/agents";
import type { ChatUsage, ContextUsage } from "../../../lib/chat/chat";
import type { AgentFocus } from "../../../lib/chat/describeTool";
import type { ChangeTotals } from "../../../lib/workspace/git";
import type { McpServerItem, McpServerState } from "../../../lib/config/mcp";
import type { ProcessInfo } from "../../../lib/agents/processes";
import type { AsideTab } from "../../../types";
import "./OverviewPanel.css";

export type OverviewProps = {
  /** The checked-out branch, shown on the Changes row; `null` outside a repository. */
  branch: string | null;
  /** `null` outside a repository. */
  changes: ChangeTotals | null;
  /** `null` until the first estimate arrives, and when none can be made. */
  context: ContextUsage | null;
  /** The estimate is on its way: the card keeps its place with a placeholder,
      so switching chats does not shift the cards under it. */
  contextPending?: boolean;
  usage: ChatUsage | null;
  /** Every model call of the open chat, in tokens — helpers, title and checks included; `null` until read. */
  spent: number | null;
  /** The subagents' share of the session total, in tokens; `null` until read. */
  subagents: number | null;
  servers: McpServerItem[];
  /** Background processes and helper agents, running or ended. */
  processes: ProcessInfo[];
  agents: AgentInfo[];
  onOpenProcess: (id: number) => void;
  /** The Background card's heading: Terminal, on its Processes tab. */
  onOpenProcesses: () => void;
  onOpenAgent: (agent: AgentFocus) => void;
  onOpenPanel: (tab: AsideTab) => void;
  /** The branch's pull request, under the branch: the pane reads it, this only places it. */
  pullRequest?: ReactNode;
};

function serverStatus(server: McpServerItem): { label: string; tone: "ok" | "off" | "warn" } {
  if (server.error) return { label: t("ui.overview.mcp_wont_start"), tone: "warn" };
  const state: McpServerState = server.state;
  switch (state.state) {
    case "running":
      return { label: t("ui.overview.tool" as PluralBase, { count: state.tools.length }), tone: "ok" };
    case "starting":
      return { label: t("ui.overview.mcp_starting"), tone: "off" };
    case "notStarted":
      return { label: t("ui.overview.mcp_not_started"), tone: "off" };
    case "exited":
      return { label: t("ui.overview.mcp_exited"), tone: "warn" };
    case "failed":
      return { label: t("ui.overview.mcp_failed"), tone: "warn" };
  }
}

/** The open session at a glance: how full the model's window is, which MCP
    servers are on, what runs in the background, and what the folder holds
    against its last commit, on which branch. The folder is under the message box;
    the branch is picked there only for a new chat.
    Each section leads to the pane that does something about it. */
export function OverviewPanel({
  branch,
  changes,
  context,
  contextPending = false,
  usage,
  spent,
  subagents,
  servers,
  processes,
  agents,
  onOpenProcess,
  onOpenProcesses,
  onOpenAgent,
  onOpenPanel,
  pullRequest,
}: OverviewProps) {
  useT();
  const on = servers.filter((server) => server.enabled);
  const busyProcesses = processes.filter((process) => process.state.state === "running");
  const busyAgents = agents.filter((agent) => agent.state.state === "running");
  const ended = processes.length - busyProcesses.length + agents.length - busyAgents.length;
  // The context card has two states: folded — the bar, the total and the two
  // summary rows — and full, with the parts the window is spent on and the
  // helpers' share. Folded is where it stands until asked.
  const [ctxOpen, setCtxOpen] = useState(false);
  const percent = contextPercent(context);
  return (
    <div className="overview">
      {(context || contextPending) && (
        <section className="overview-card overview-ctx" aria-busy={!context}>
          <button
            type="button"
            className="overview-head overview-link overview-ctx-row"
            aria-expanded={ctxOpen}
            onClick={() => setCtxOpen((open) => !open)}
          >
            <span className="overview-ctx-title">{t("ui.ctx.window")}</span>
            <span className="overview-ctx-used">{context ? compactTokens(context.total) : <span className="ctx-skeleton" />}</span>
            <ContextBar context={context} split={false} />
            <ChevronRight size={13} className="overview-chev" />
          </button>
          {ctxOpen && context && (
            <p className="overview-ctx-fill">
              {percent !== null && context.limit
                ? t("ui.ctx.fill", { percent, used: compactTokens(context.total), limit: compactTokens(context.limit) })
                : t("ui.ctx.unknown_limit", { total: compactTokens(context.total) })}
            </p>
          )}
          <ContextDetails
            context={context}
            cache={usage}
            spent={spent}
            subagents={ctxOpen ? subagents : undefined}
            onOpenPane={onOpenPanel}
            head={false}
            parts={ctxOpen}
            bar={false}
            total={false}
          />
        </section>
      )}

      <section className="overview-card">
        <button type="button" className="overview-head overview-link" onClick={() => onOpenPanel("mcp")}>
          {t("ui.overview.connectors")}
          <span className="overview-count">{on.length}</span>
          <ChevronRight size={13} className="overview-chev" />
        </button>
        {on.length ? (
          <ul className="overview-rows">
            {on.map((server) => {
              const status = serverStatus(server);
              return (
                <li key={server.name} title={server.error ?? server.command}>
                  <Plug size={14} />
                  <span className="overview-name">{server.name}</span>
                  <span className={`overview-status ${status.tone}`}>{status.label}</span>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="overview-empty">{t("ui.overview.no_servers")}</p>
        )}
      </section>

      <section className="overview-card">
        <button type="button" className="overview-head overview-link" onClick={onOpenProcesses}>
          {t("ui.overview.background")}
          <span className="overview-count">{busyProcesses.length + busyAgents.length}</span>
          <ChevronRight size={13} className="overview-chev" />
        </button>
        {busyProcesses.length + busyAgents.length ? (
          <ul className="overview-rows">
            {busyProcesses.map((process) => (
              <li key={`p${process.id}`}>
                <button type="button" className="overview-row" title={process.command} onClick={() => onOpenProcess(process.id)}>
                  <TerminalSquare size={14} />
                  <span className="overview-name overview-mono">{process.command}</span>
                  <span className="overview-status running">{t("ui.process.running")}</span>
                </button>
              </li>
            ))}
            {busyAgents.map((agent) => (
              <li key={`a${agent.id}`}>
                <button type="button" className="overview-row" title={agent.task} data-sheet-opener onClick={() => onOpenAgent({ id: agent.id, task: agent.task })}>
                  <Telescope size={14} />
                  <span className="overview-name">{briefTitle(agent.task)}</span>
                  <span className="overview-status running">{t("ui.agent.running")}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="overview-empty">{t("ui.overview.nothing_running")}</p>
        )}
        {ended > 0 && <p className="overview-empty overview-ended">{t("ui.overview.ended", { count: ended })}</p>}
      </section>

      <section className="overview-card">
        <button type="button" className="overview-head overview-link" onClick={() => onOpenPanel("changes")}>
          {t("ui.overview.changes")}
          <ChevronRight size={13} className="overview-chev" />
        </button>
        {!changes ? (
          <p className="overview-empty">{t("ui.overview.not_repo")}</p>
        ) : (
          <button
            type="button"
            className="overview-row"
            title={t("ui.overview.files_changed" as PluralBase, { count: changes.files })}
            onClick={() => onOpenPanel("changes")}
          >
            <GitBranch size={14} />
            <span className="overview-name">{branch ?? t("ui.overview.detached")}</span>
            {changes.files ? (
              <span className="overview-lines">
                <span className="add">+{changes.add}</span>
                <span className="del">−{changes.del}</span>
              </span>
            ) : (
              <span className="overview-status">{t("ui.overview.no_changes")}</span>
            )}
          </button>
        )}
        {changes && pullRequest}
      </section>
    </div>
  );
}

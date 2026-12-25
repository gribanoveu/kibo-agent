import { t, type MessageKey, type PluralBase } from "../lib/ui/i18n";
import { lazy, Suspense, type ReactNode } from "react";
import {
  BookText,
  ClipboardList,
  FolderClosed,
  Info,
  Plug,
  Sparkles,
  SquareTerminal,
  FileDiff,
  Store,
  Webhook,
} from "lucide-react";
import { ChangesPanel } from "./workspace/git/ChangesPanel";
import { FilesPanel } from "./workspace/files/FilesPanel";
import { ItemList } from "./ui/ItemList";
import { OverviewPanel, type OverviewProps } from "./workspace/folder/OverviewPanel";
import { PullRequestStrip } from "./workspace/git/PullRequestStrip";
import type { PullRequestState } from "../hooks/workspace/usePullRequest";
import { PlanPanel } from "./chat/plan/PlanPanel";
import { useRules } from "../hooks/config/useRules";
import { useSkills } from "../hooks/config/useSkills";
import { useAgents } from "../hooks/agents/useAgents";
import { useProcesses } from "../hooks/agents/useProcesses";
import type { Task } from "../lib/chat/chat";
import type { HooksView } from "../lib/config/agentHooks";
import type { FileTarget } from "../lib/workspace/git";
import type { McpServerItem, McpServerState, McpToolInfo, McpView } from "../lib/config/mcp";
import type { RuleListItem, SkillListItem, SkillsView } from "../lib/config/skills";
import type { AsideTab, PanelItem } from "../types";
import type { Block } from "../lib/chatTurnReducer";
import type { AgentFocus } from "../lib/chat/describeTool";

/**
 * What every pane is drawn from. A pane that only it needs reads its own data
 * (skills, rules, processes); what something else in the window also reads —
 * Settings shows the MCP servers and hooks, the chat owns the plan — is read
 * once in `App` and handed in here.
 */
export type PaneContext = {
  /** On screen right now. A pane asks the backend only while it is. */
  active: boolean;
  /** Closes the dock the pane is in — for a headless one, which has no heading to close it from. */
  onClosePane?: () => void;
  workspace: string | null;
  /** The window is in the IDE layout: the Files pane shows the tree. */
  ide: boolean;
  onNotify: (msg: string) => void;
  /** The commit message being written in Changes. */
  commitDraft: { message: string; onMessage: (message: string) => void };
  /** The Catalog's `pull-requests` feature is on: Overview shows the branch's pull request. */
  pullRequests: boolean;
  /** The branch's pull request, read once in App: Overview's strip and the chat's task buttons draw the same read. */
  pr: PullRequestState;
  /** The background process a chat row asked to see — `null` for the list; a new object each ask. */
  processFocus: { id: number | null } | null;
  /** Terminal took what was asked for: App lets go of it. */
  onFocusTaken: () => void;
  /** The open chat: Overview and Terminal list only the processes and helpers it started. */
  chatId: string | null;
  /** Opens a helper run in the sheet over the chat. */
  onOpenAgent: (agent: AgentFocus) => void;
  /** Opens an instruction file in the sheet over the chat, as the catalog reads its cards. */
  onOpenRule?: (rule: RuleListItem) => void;
  /** Opens a skill's text in the sheet over the chat, as the rules read theirs. */
  onOpenSkill?: (skill: SkillListItem) => void;
  /** A command an answer asked to put in a shell; a new object each ask. */
  terminalPaste: { command: string } | null;
  /** The Terminal took it: not again when the pane is drawn anew. */
  onTerminalPasted: () => void;
  /** Puts text into the message being written — a selection from the terminal. */
  onAddToChat: (text: string) => void;
  /** The open chat's transcript, for the files its calls touched. */
  chatBlocks: Block[];
  /** The file the viewer beside the chat shows, marked where it is listed. */
  openFile: FileTarget | null;
  /** Shows a file in the viewer beside the chat: a single click previews it, `pin` keeps its tab. */
  onOpenFile: (target: FileTarget, pin?: boolean) => void;
  mcp: McpListProps;
  hooks: HooksListProps;
  /** What Overview shows besides the MCP servers, which it reads from here too, and what it reads itself. */
  overview: Omit<OverviewProps, "servers" | "processes" | "agents" | "pullRequest">;
  plan: {
    plan: string | null;
    checklist: Task[];
    onEdit: (plan: string) => void;
    onImplement?: () => void;
    locked: boolean;
  };
};

/** Where a pane opens: the column right of the chat, or the strip under it. */
export type Dock = "right" | "bottom";

export type PaneDef = {
  id: AsideTab;
  label: MessageKey;
  icon: typeof FileDiff;
  dock: Dock;
  /** Drawn without the dock's heading and close button: its own button in the chat header names it and closes it. */
  headless?: boolean;
  Component: (ctx: PaneContext) => ReactNode;
};

// ─── MCP ───────────────────────────────────────────────────────────────────

export type McpListProps = {
  view: McpView | null;
  error: string | null;
  onToggle: (name: string, enabled: boolean) => void;
  /** A tool offered to the model or hidden from it. */
  onToggleTool: (server: string, tool: string, shown: boolean) => void;
  /** Opening a server's row starts it, so the row can list its tools. */
  onOpen: (name: string) => void;
  /** A new server, one server, or the whole file. */
  onAdd: () => void;
  /** Opens the Catalog on its MCP servers tab, where more servers are listed. */
  onOpenCatalog: () => void;
  onEditServer: (name: string) => void;
  onRemoveServer: (name: string) => void;
  onEditFile: () => void;
};

/**
 * A server that cannot start says why and has no switch, like a broken skill.
 * As with skills, the ones on come first and the ones off after them, grey.
 */
function mcpItems(view: McpView | null): PanelItem[] {
  const off = (s: McpServerItem) => !s.error && !s.enabled;
  const servers = [...(view?.servers ?? [])].sort((a, b) => Number(off(a)) - Number(off(b)));
  return servers.map((server) =>
    server.error
      ? {
          id: server.name,
          badge: "!",
          kind: "mcp",
          title: server.name,
          status: { label: t("ui.pane.mcp.wont_start"), tone: "warn" },
          desc: server.error,
          source: server.command || undefined,
        }
      : {
          id: server.name,
          badge: server.name.slice(0, 2).toUpperCase(),
          kind: "mcp",
          title: server.name,
          desc: server.command,
          enabled: server.enabled,
          dim: !server.enabled,
          // The process's own trouble, when it has one, says more than the entry's.
          note: server.warning ?? undefined,
          ...(server.enabled ? mcpState(server.state, server.warning) : {}),
        },
  );
}

/** "12 tools", and how many of them the model does not see. */
function toolCount(tools: McpToolInfo[]): string {
  const hidden = tools.filter((t) => t.exposure === "hidden").length;
  const all = t("ui.pane.mcp.tool" as PluralBase, { count: tools.length });
  return hidden ? `${all} · ${t("ui.pane.mcp.hidden" as PluralBase, { count: hidden })}` : all;
}

/** What the process is doing, for a server that is switched on. */
function mcpState(state: McpServerState, warning: string | null): Partial<PanelItem> {
  switch (state.state) {
    case "notStarted":
      return { meta: t("ui.pane.mcp.start") };
    case "starting":
      return { status: { label: t("ui.pane.mcp.starting"), tone: "off" }, meta: t("ui.pane.mcp.asking") };
    case "running":
      return {
        status: { label: toolCount(state.tools), tone: "ok", count: state.tools.length },
        rows: state.tools.map((tool) => ({
          id: tool.name,
          // The server's word about its own tool, said as such by where it stands: beside the name.
          name:
            tool.name +
            (tool.destructive ? " · destructive" : tool.readOnly ? " · read-only" : "") +
            (tool.exposure === "deferred" ? " · via search" : ""),
          desc: tool.title ? `${tool.title} — ${tool.description}` : tool.description,
          enabled: tool.exposure !== "hidden",
        })),
        // What the server tells the model is said on the user's behalf, so the user can read it.
        ...(state.instructions
          ? { note: [warning, t("ui.pane.mcp.instructions", { instructions: state.instructions })].filter(Boolean).join("\n\n") }
          : {}),
      };
    case "exited":
      return { status: { label: t("ui.pane.mcp.exited"), tone: "warn" }, meta: t("ui.pane.mcp.restarts"), note: state.error };
    case "failed":
      return { status: { label: t("ui.pane.mcp.failed"), tone: "warn" }, meta: t("ui.pane.mcp.try_again"), note: state.error };
  }
}

export function McpList({ view, error, onToggle, onToggleTool, onOpen, onAdd, onOpenCatalog, onEditServer, onRemoveServer, onEditFile }: McpListProps) {
  const items = mcpItems(view);
  return (
    <>
      <ItemList
        label={t("ui.list.servers")}
        count={`${items.filter((s) => s.enabled).length}/${items.length}`}
        items={items}
        emptyLabel={t("ui.list.no_servers")}
        addLabel={t("ui.list.add_server")}
        onAdd={onAdd}
        extra={
          <button className="add-btn" type="button" onClick={onOpenCatalog}>
            <Store size={12} />
            {t("ui.list.add_from_catalog")}
          </button>
        }
        onToggle={onToggle}
        onToggleRow={onToggleTool}
        onOpen={onOpen}
        onEdit={onEditServer}
        onRemove={onRemoveServer}
        onEditFile={onEditFile}
      />
      {error && <div className="empty">{error}</div>}
    </>
  );
}

// ─── Hooks ─────────────────────────────────────────────────────────────────

export type HooksListProps = {
  view: HooksView | null;
  error: string | null;
  /** A new hook, one hook by its row, or the whole file. */
  onAdd: () => void;
  onEditHook: (index: number) => void;
  onRemoveHook: (index: number) => void;
  onEditFile: () => void;
};

const HOOK_BADGES: Record<string, string> = { PreToolUse: "PRE", PostToolUse: "PST", Stop: "STP" };

/** One row per command. What the tool name must match is part of the title, since it decides when it runs at all. */
function hookItems(view: HooksView | null): PanelItem[] {
  return (view?.hooks ?? []).map((hook, i) => ({
    id: `${i}`,
    badge: HOOK_BADGES[hook.event] ?? "?",
    kind: "hook",
    title: hook.event === "Stop" ? hook.event : `${hook.event} · ${hook.matcher.trim() || t("ui.pane.hook.every_tool")}`,
    desc: hook.command,
    ...(hook.problem
      ? { status: { label: t("ui.pane.hook.wont_run"), tone: "warn" as const }, meta: hook.problem }
      : { meta: t("ui.pane.hook.stopped_after", { secs: hook.timeoutSecs }) }),
  }));
}

export function HooksList({ view, error, onAdd, onEditHook, onRemoveHook, onEditFile }: HooksListProps) {
  const items = hookItems(view);
  return (
    <>
      <ItemList
        label={t("ui.list.hooks")}
        count={`${items.filter((h) => !h.status).length}/${items.length}`}
        items={items}
        emptyLabel={t("ui.list.no_hooks")}
        addLabel={t("ui.list.add_hook")}
        onAdd={onAdd}
        onEdit={(id) => onEditHook(Number(id))}
        onRemove={(id) => onRemoveHook(Number(id))}
        onEditFile={onEditFile}
      />
      {error && <div className="empty">{error}</div>}
    </>
  );
}

// ─── Skills ────────────────────────────────────────────────────────────────

type SkillsListProps = {
  view: SkillsView | null;
  error: string | null;
  /** By name: a skill switched off is off in every folder and repository. */
  onToggle: (name: string, enabled: boolean) => void;
  /** With it, a row opens the skill's text in a sheet over the chat instead of expanding. */
  onOpen?: (path: string) => void;
};

/**
 * `~/.agents/skills` for a skill in it: which of the user's folders a row is
 * from. Either separator: on Windows the path comes with backslashes.
 */
export function folderOf(path: string): string {
  const dir = path.replace(/[\\/][^\\/]*$/, "");
  const agent = /[\\/](\.kibo|\.agents|\.claude)[\\/]skills$/.exec(dir);
  return agent ? `~/${agent[1]}/skills` : dir;
}

/** A broken skill is shown by its folder with the reason, and has no switch: it never reaches the model. */
function skillItems(found: SkillListItem[], project: boolean, all: SkillListItem[]): PanelItem[] {
  // The ones on first, the ones off after them and grey; a broken one has no
  // switch and stays where it was found. The sort is stable, so each group
  // keeps the order a name is looked up in.
  const off = (s: SkillListItem) => !s.error && !s.enabled;
  const skills = [...found].sort((a, b) => Number(off(a)) - Number(off(b)));
  // Where the skill used instead of a hidden one is, in a word or two: the
  // full path is in the expanded row, and a card has no room for it.
  const usedFrom = (path: string) =>
    all.find((s) => s.path === path)?.source === "project" ? "this repository" : folderOf(path);
  return skills.map((skill) =>
    skill.error
      ? {
          id: skill.path,
          badge: "!",
          kind: "skill",
          title: skill.name,
          status: { label: t("ui.pane.skill.invalid"), tone: "warn" },
          desc: skill.error,
          source: skill.path,
        }
      : {
          id: skill.path,
          badge: skill.name.slice(0, 2).toUpperCase(),
          kind: "skill",
          title: skill.name,
          // On, but another skill of this name comes first and is the one used.
          ...(skill.shadowedBy
            ? {
                status: { label: t("ui.pane.skill.hidden"), tone: "off" as const },
                meta: t("ui.pane.skill.used_instead", { name: usedFrom(skill.shadowedBy) }),
              }
            : {}),
          ...(project ? {} : { tags: [folderOf(skill.path)] }),
          desc: skill.description,
          enabled: skill.enabled,
          dim: !skill.enabled,
          note: skill.description,
          source: skill.path,
        },
  );
}

const count = (items: PanelItem[]) => `${items.filter((s) => s.enabled).length}/${items.length}`;

/**
 * The repository's skills first — they are the ones used when a name is in
 * both — then the user's own. The repository's section is there only when
 * the open folder has any.
 */
export function SkillsList({ view, error, onToggle, onOpen }: SkillsListProps) {
  const all = view?.skills ?? [];
  const project = skillItems(all.filter((s) => s.source === "project"), true, all);
  const mine = skillItems(all.filter((s) => s.source === "user"), false, all);
  // Rows are told apart by folder; the switch goes by the name in it.
  const byPath = new Map(all.map((s) => [s.path, s.name]));
  const toggle = (path: string, enabled: boolean) => onToggle(byPath.get(path) ?? path, enabled);
  return (
    <>
      {project.length > 0 && (
        <ItemList label={t("ui.list.repository")} count={count(project)} items={project} emptyLabel="" onToggle={toggle} onOpen={onOpen} opensSheet={Boolean(onOpen)} />
      )}
      <ItemList
        label={project.length > 0 ? t("ui.list.yours") : t("ui.list.skills")}
        count={count(mine)}
        items={mine}
        emptyLabel={t(project.length > 0 ? "ui.list.no_own_skills" : "ui.list.no_skills", {
          dir: view?.dir || t("ui.list.app_dir"),
        })}
        onToggle={toggle}
        onOpen={onOpen}
        opensSheet={Boolean(onOpen)}
      />
      {error && <div className="empty">{error}</div>}
    </>
  );
}

function SkillsPane({ active, workspace, onOpenSkill }: PaneContext) {
  const skills = useSkills(active, workspace);
  return (
    <SkillsList
      view={skills.view}
      error={skills.error}
      onToggle={skills.setEnabled}
      onOpen={
        onOpenSkill &&
        ((path) => {
          const skill = skills.view?.skills.find((s) => s.path === path);
          if (skill) onOpenSkill(skill);
        })
      }
    />
  );
}

// ─── Rules ─────────────────────────────────────────────────────────────────

type RulesListProps = {
  rules: RuleListItem[];
  error: string | null;
  onToggle: (path: string, enabled: boolean) => void;
  /** With it, a row opens the file in a sheet over the chat instead of expanding. */
  onOpen?: (path: string) => void;
};

/** Shown whole on expand: what the model is told is worth reading. The switch is keyed by path. */
function ruleItems(rules: RuleListItem[]): PanelItem[] {
  return rules.map((rule) =>
    rule.error
      ? {
          id: rule.path,
          badge: "!",
          kind: "rule",
          title: rule.name,
          status: { label: t("ui.pane.rule.not_sent"), tone: "warn" },
          desc: rule.error,
          source: rule.path,
        }
      : {
          id: rule.path,
          badge: rule.name.slice(0, 2).toUpperCase(),
          kind: "rule",
          title: rule.name,
          ...(rule.truncated ? { status: { label: t("ui.pane.rule.cut"), tone: "warn" as const } } : {}),
          desc:
            t("ui.pane.rule.lines" as PluralBase, { count: rule.content.split("\n").length }) +
            (rule.truncated ? t("ui.pane.rule.cut_suffix") : ""),
          enabled: rule.enabled,
          note: rule.content,
          source: rule.path,
        },
  );
}

export function RulesList({ rules, error, onToggle, onOpen }: RulesListProps) {
  const items = ruleItems(rules);
  return (
    <>
      <ItemList
        label={t("ui.list.rules")}
        count={`${items.filter((r) => r.enabled).length}/${items.length}`}
        items={items}
        emptyLabel={t("ui.list.no_rules")}
        onToggle={onToggle}
        onOpen={onOpen}
        opensSheet={Boolean(onOpen)}
      />
      {error && <div className="empty">{error}</div>}
    </>
  );
}

function RulesPane({ active, workspace, onOpenRule }: PaneContext) {
  const rules = useRules(active, workspace);
  return (
    <RulesList
      rules={rules.rules}
      error={rules.error}
      onToggle={rules.setEnabled}
      onOpen={
        onOpenRule &&
        ((path) => {
          const rule = rules.rules.find((r) => r.path === path);
          if (rule) onOpenRule(rule);
        })
      }
    />
  );
}

// ─── Overview ──────────────────────────────────────────────────────────────

/** Reads the processes and helper agents itself, as Terminal does, while it is on screen; the pull request is App's one read. */
function OverviewPane({ active, chatId, mcp, overview, onNotify, pullRequests, pr, onAddToChat }: PaneContext) {
  const { processes } = useProcesses(active, chatId);
  const { agents } = useAgents(active, chatId);
  return (
    <OverviewPanel
      servers={mcp.view?.servers ?? []}
      processes={processes}
      agents={agents}
      pullRequest={pullRequests ? <PullRequestStrip {...pr} onNotify={onNotify} onTask={onAddToChat} /> : null}
      {...overview}
    />
  );
}

// ─── Files ─────────────────────────────────────────────────────────────────

// Filled by its own command wrapper once that command exists.
function FilesPane({ active, workspace, ide, chatBlocks, openFile, onOpenFile }: PaneContext) {
  return <FilesPanel active={active} blocks={chatBlocks} workspace={workspace} openFile={openFile} onOpenFile={onOpenFile} ide={ide} />;
}

// ─── The registry ──────────────────────────────────────────────────────────

// Every pane the window can show, in the order the chat header's "⋮" lists
// them. Adding one is an id in `ASIDE_TABS` and an entry here — nothing else
// names a pane. `dock` is where the menu opens it, under the message box for the
// terminal, in the column right of the chat for the rest. There is no tab strip: eight icons in a 300px column were
// unreadable, and only one of them is opened often.
// The terminal brings xterm, a quarter of the app's script, and is opened
// far less often than the app is: it is loaded the first time it is shown.
const TerminalPanel = lazy(() => import("./agents/TerminalPanel").then((m) => ({ default: m.TerminalPanel })));

export const PANES: PaneDef[] = [
  { id: "overview", label: "ui.pane.overview", icon: Info, dock: "right", headless: true, Component: OverviewPane },
  { id: "changes", label: "ui.pane.changes", icon: FileDiff, dock: "right", Component: ({ active, workspace, onNotify, commitDraft, openFile, onOpenFile }) => <ChangesPanel active={active} workspace={workspace} onNotify={onNotify} openFile={openFile} onOpenFile={onOpenFile} {...commitDraft} /> },
  { id: "plan", label: "ui.pane.plan", icon: ClipboardList, dock: "right", Component: ({ plan }) => <PlanPanel {...plan} /> },
  { id: "files", label: "ui.pane.files", icon: FolderClosed, dock: "right", Component: FilesPane },
  { id: "rules", label: "ui.pane.rules", icon: BookText, dock: "right", Component: RulesPane },
  { id: "skills", label: "ui.pane.skills", icon: Sparkles, dock: "right", Component: SkillsPane },
  { id: "mcp", label: "ui.pane.mcp", icon: Plug, dock: "right", Component: ({ mcp }) => <McpList {...mcp} /> },
  { id: "hooks", label: "ui.pane.hooks", icon: Webhook, dock: "right", Component: ({ hooks }) => <HooksList {...hooks} /> },
  { id: "terminal", label: "ui.pane.terminal", icon: SquareTerminal, dock: "bottom", headless: true, Component: (ctx) => (
      <Suspense fallback={null}>
        <TerminalPanel {...ctx} />
      </Suspense>
    ),
  },
];

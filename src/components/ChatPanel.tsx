import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  AppWindow,
  ArrowUpRight,
  BookmarkPlus,
  Bot,
  Brain,
  Loader2,
  ChevronRight,
  Code,
  Circle,
  CircleCheck,
  CircleDashed,
  CircleX,
  FileText,
  Folder,
  FolderTree,
  FoldVertical,
  GitBranch,
  GitPullRequest,
  Info,
  Globe,
  ListTodo,
  NotebookPen,
  ScrollText,
  FileCode,
  SquareKanban,
  Database,
  Telescope,
  Pencil,
  Download,
  Search,
  SearchCheck,
  Settings,
  ShieldAlert,
  ShipWheel,
  Terminal,
  TerminalSquare,
  Trash2,
  RotateCcw,
  Undo2,
  MousePointerClick,
} from "lucide-react";
import { ChatEmptyState } from "./ChatEmptyState";
import { KiboPuff } from "./KiboPuff";
import { FindingCard, ReviewReport } from "./ReviewCard";
import { findingOf, reviewOf } from "../lib/finding";
import { offerOf, offersOf, type Offer } from "../lib/offer";
import { OfferCards } from "./OfferCards";
import { PrTaskCards } from "./PrTaskCards";
import type { PrTasks } from "../lib/pullRequestView";
import { presentedOf } from "../lib/prototype";
import { PresentedCard, RestoredCard } from "./PresentedCard";
import { hasOpen } from "../lib/plan";
import { ChatMenu, type ChatMenuItem } from "./ChatMenu";
import { DiffView } from "./DiffView";
import { PANES } from "./panes";
import { shortcutText } from "../lib/shortcuts";
import type { AsideTab } from "../types";
import { CopyAction } from "./CopyAction";
import { ImageThumbs } from "./ImageThumbs";
import { McpQuestionCard } from "./McpQuestionCard";
import { Markdown } from "./Markdown";
import { describeActive, describeHelperStep, describeRun, describeTool, diffStatOf, type AgentFocus } from "../lib/describeTool";
import { highlight, splitLines, type Token } from "../lib/highlight";
import { type AgentInfo, type AgentTokens, agentSpeed, tokensLive, tokensSpent } from "../lib/agents";
import { compactTokens } from "../lib/usage";
import { useAgents } from "../hooks/useAgents";
import { FollowThread } from "./FollowThread";
import { useSteadyValue } from "../hooks/useSteadyValue";
import { liveSpeed, type Block, type TurnState } from "../lib/chatTurnReducer";
import type { ImagePart } from "../lib/images";
import { type FileDiffStats, type PendingToolCall, previewCalls, type Task, type ToolCallDecision, type ToolPreview } from "../lib/chat";
import type { McpAnswer } from "../lib/mcp";
import { type ProcessInfo, processStatus } from "../lib/processes";
import { dragOrMaximize } from "./Titlebar";
import "./ChatPanel.css";
import { useToolPreviews } from "../hooks/useToolPreviews";
import { t, useT, type MessageKey } from "../lib/i18n";

const TOOL_ICON: Record<string, typeof FileText> = {
  Read: FileText,
  Grep: Search,
  List: FolderTree,
  Write: Pencil,
  Edit: Pencil,
  Delete: Trash2,
  Mkdir: FolderTree,
  Move: FolderTree,
  Todo: ListTodo,
  Bash: TerminalSquare,
  Status: GitBranch,
  Diff: GitBranch,
  Blame: GitBranch,
  Web: Globe,
  Page: Globe,
  "DeepSeek web": Globe,
  "DeepSeek page": Globe,
  Search: Search,
  Memory: NotebookPen,
  Plan: ScrollText,
  Offer: SearchCheck,
  Review: SearchCheck,
  Explore: Telescope,
  Board: SquareKanban,
  MongoDB: Database,
  HTTP: Globe,
  "HTTP request": Globe,
  "HTTP environment": Globe,
  "Save HTTP case": BookmarkPlus,
  "HTTP script draft": FileCode,
  "Pull request": GitPullRequest,
  "Create pull request": GitPullRequest,
  Prototype: AppWindow,
};


/** Opens a background process in the Terminal tab. */
type OpenProcess = (id: number) => void;
type OpenAgent = (agent: AgentFocus) => void;

/**
 * A background process that ended, as the model was told of it: what it was
 * for first, the command and the folder under it, how it ended in the badge.
 * A quiet row, not a card — it is news, not an object. Opens the process in
 * the Terminal tab, where its output is. A command of more than three lines is
 * cut, the rest behind "Show more": a script started in the background would
 * otherwise fill the transcript.
 */
function ProcessEndedCard({ process, onOpen }: { process: ProcessInfo; onOpen?: OpenProcess }) {
  const state = process.state;
  const tone = state.state === "exited" && state.code !== 0 ? "failed" : state.state === "stopped" ? "stopped" : "ended";
  const command = useRef<HTMLElement>(null);
  const [cut, setCut] = useState(false);
  const [open, setOpen] = useState(false);
  // Measured while cut, and again as the panel's width changes: the same
  // command takes more lines in a narrow chat than in a wide one.
  useLayoutEffect(() => {
    const el = command.current;
    if (!el || open) return;
    const measure = () => setCut(el.scrollHeight > el.clientHeight + 1);
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, [process.command, open]);
  return (
    <div className="process-ended-wrap">
      <button
        type="button"
        className={`process-ended ${tone}${open ? " open" : ""}`}
        title={onOpen ? t("ui.chat.process.open") : undefined}
        disabled={!onOpen}
        onClick={() => onOpen?.(process.id)}
      >
        <span className="process-ended-eyebrow">
          {t("ui.chat.process.background")}
          <span className="process-ended-exit">{processStatus(state)}</span>
        </span>
        <span className="process-ended-head">
          {/* The title is the model's words when there are any; otherwise the line itself. */}
          {process.description ? (
            <span className="process-ended-name">{process.description}</span>
          ) : (
            <code ref={command} className="process-ended-command solo">
              {process.command}
            </code>
          )}
          {onOpen && <ArrowUpRight className="process-ended-open" size={13} aria-hidden />}
        </span>
        {process.description && (
          <code ref={command} className="process-ended-command">
            {process.command}
          </code>
        )}
        <span className="process-ended-detail">
          <span className="process-ended-num">#{process.id}</span>
          <span className="process-ended-cwd">
            <Folder size={11} aria-hidden />
            {process.cwd === "." ? t("ui.chat.process.root") : process.cwd}
          </span>
        </span>
      </button>
      {(cut || open) && (
        <button type="button" className="process-ended-more" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? t("ui.chat.show_less") : t("ui.chat.show_more")}
        </button>
      )}
    </div>
  );
}

/**
 * A pass folding older history into a summary. It takes seconds — a request of
 * its own — so it is shown while it runs rather than only once it is done.
 */
function CompactionCard({ block }: { block: Extract<Block, { kind: "compaction" }> }) {
  const n = block.folded ?? 0;
  const [title, detail] =
    block.status === "running"
      ? [t("ui.chat.compact.running.title"), t("ui.chat.compact.running.detail")]
      : block.status === "done"
        ? [t("ui.chat.compact.done.title"), t("ui.chat.compact.done.detail", { count: n })]
        : [t("ui.chat.compact.failed.title"), t("ui.chat.compact.failed.detail")];
  return (
    <div className={`compaction-card ${block.status}`} role="status">
      <span className="compaction-ico" aria-hidden>
        {block.status === "running" ? <Loader2 className="tool-run-spin" size={14} /> : <FoldVertical size={14} />}
      </span>
      <span className="compaction-body">
        <span className="compaction-title">{title}</span>
        <span className="compaction-detail">{detail}</span>
      </span>
    </div>
  );
}

/** A diff stat read as colour: added green, removed muted, and a zero
 * removed left unsaid — the row carries the fact, not the arithmetic. */
function metaStat(meta: string) {
  const stat = /^\+(\d+) -(\d+)$/.exec(meta);
  if (!stat) return meta;
  const removed = Number(stat[2]);
  return (
    <>
      <span className="add">+{stat[1]}</span>
      {removed > 0 && <span className="del"> -{removed}</span>}
    </>
  );
}

/** The command a call ran, in its own panel with a shell prompt, highlighted
 * and wrapped — revealed when the row is opened, as Claude Code Desktop does. */
function ShellCommand({ command }: { command: string }) {
  const [tokens, setTokens] = useState<Token[][] | null>(null);
  useEffect(() => {
    let live = true;
    setTokens(null);
    void highlight(command, "bash").then((result) => live && setTokens(result));
    return () => {
      live = false;
    };
  }, [command]);
  return (
    <div className="tool-cmd">
      <span className="tool-cmd-prompt" aria-hidden>
        $
      </span>
      <code className="tool-cmd-text">
        {splitLines(command).map((line, i) => (
          <span key={i}>
            {tokens?.[i]?.length
              ? tokens[i].map((token, j) => (
                  <span key={j} style={token.htmlStyle}>
                    {token.content}
                  </span>
                ))
              : line || " "}
            {"\n"}
          </span>
        ))}
      </code>
    </div>
  );
}

const ToolRow = memo(function ToolRow({
  block,
  onOpenProcess,
  onOpenAgent,
}: {
  block: Extract<Block, { kind: "tool" }>;
  onOpenProcess?: OpenProcess;
  onOpenAgent?: OpenAgent;
}) {
  // The subscription, not a read: a memoised row is skipped when the language
  // changes, so it has to hear the change itself (`docs/65-interface-language.md`,
  // decision 5).
  useT();
  const [open, setOpen] = useState(false);
  const shown = describeTool(block);
  // The row reads the model's intent when it said one; the command itself
  // is revealed in a panel when the row is opened, as Claude Code Desktop does.
  const preview = shown.note ?? shown.arg;
  // A cluster call wears its role's sign, whatever its label.
  const Icon = block.name.startsWith("kube") ? ShipWheel : (TOOL_ICON[shown.name] ?? Terminal);
  // A background start has nothing to unfold here: its output is the
  // Terminal tab's, and the row goes there.
  const process = shown.process !== undefined && onOpenProcess ? shown.process : undefined;
  // A call with no body of its own (a note kept, a folder made) unfolds to
  // its argument in full: the row cuts it off at the width of the panel.
  const detail = shown.detail || shown.arg;
  const diff = shown.diff && !!shown.detail;

  return (
    <div className={`tool-item${open ? " open" : ""} ${block.status}`}>
      <button
        className="tool"
        type="button"
        title={process !== undefined ? t("ui.chat.process.open") : undefined}
        onClick={() => (process !== undefined ? onOpenProcess?.(process) : setOpen((v) => !v))}
        disabled={!detail && process === undefined}
      >
        <span className="ico">
          <Icon size={13} />
        </span>
        <span className="name">{shown.name}</span>
        <span className={`arg${shown.note ? " as-note" : ""}`}>{preview}</span>
        {shown.meta && <span className="meta">{metaStat(shown.meta)}</span>}
        {process !== undefined ? (
          <ArrowUpRight className="chev" size={12} />
        ) : (
          detail && <ChevronRight className="chev" size={12} />
        )}
      </button>
      {/* Unfolded rather than instead of it, as a process row does: the
          answer stays readable here after the app has forgotten the run. */}
      {open && shown.agent && onOpenAgent && (
        <button type="button" className="tool-open-agent" data-sheet-opener onClick={() => onOpenAgent(shown.agent!)}>
          {t("ui.chat.show_run")}
          <ArrowUpRight size={12} aria-hidden />
        </button>
      )}
      {open && block.name === "runCommand" && (
        <>
          <ShellCommand command={shown.arg} />
          {shown.detail && <pre className="tool-output">{shown.detail}</pre>}
        </>
      )}
      {open &&
        block.name !== "runCommand" &&
        detail &&
        (diff ? (
          <div className="tool-detail-diff">
            <DiffView unified={detail} />
          </div>
        ) : (
          <pre className="tool-detail">{detail}</pre>
        ))}
    </div>
  );
});

const previewInOpenWorkspace: PreviewCalls = (calls) => previewCalls("", calls);

/**
 * A helper run — a `review` or an `explore` — as one card, the way a
 * background process is: what it was asked, what it is doing now, how it
 * stands. While it runs, the second line is its current step; a click
 * unfolds the steps so far, a settled one its answer, with its run in the
 * Agents tab a link away.
 */
/** The line every review brief opens with (`domain::review::review_message`);
 * a running review's helper is found by it, in call order. */
const REVIEW_TASK_PREFIX = "Review the change in this repository.";

/** Which helper run each helper card is. An explore by its whole brief — the
 * row's title is only the brief's question, which a context line can precede,
 * so a prefix of the title would miss it. A running review by the shared
 * opening line in call order, since two reviews share it and order tells them
 * apart. A settled one by the id its result names.
 */
function helperAgents(blocks: Block[], agents: AgentInfo[]): Map<string, AgentInfo> {
  const matched = new Map<string, AgentInfo>();
  const used = new Set<number>();
  const running = agents.filter((a) => a.state.state === "running").sort((a, b) => a.id - b.id);
  const helpers = blocks.filter(
    (b): b is Extract<Block, { kind: "tool" }> => b.kind === "tool" && (b.name === "explore" || b.name === "review"),
  );
  // The backend names the call a run started for: exact, while it runs.
  for (const block of helpers) {
    const agent = agents.find((a) => a.call === block.id);
    if (agent) {
      used.add(agent.id);
      matched.set(block.id, agent);
    }
  }
  const taskOf = (block: Extract<Block, { kind: "tool" }>): string | undefined => {
    try {
      const args = JSON.parse(block.arguments) as { task?: unknown };
      return typeof args.task === "string" ? args.task : undefined;
    } catch {
      return undefined;
    }
  };
  for (const block of helpers) {
    if (block.status !== "running" || block.name !== "explore" || matched.has(block.id)) continue;
    const task = taskOf(block);
    const agent = running.find((a) => !used.has(a.id) && a.task === task);
    if (agent) {
      used.add(agent.id);
      matched.set(block.id, agent);
    }
  }
  const reviews = running.filter((a) => !used.has(a.id) && a.task.startsWith(REVIEW_TASK_PREFIX));
  let at = 0;
  for (const block of helpers) {
    if (block.status !== "running" || block.name !== "review" || matched.has(block.id)) continue;
    const agent = reviews[at++];
    if (agent) {
      used.add(agent.id);
      matched.set(block.id, agent);
    }
  }
  for (const block of helpers) {
    if (matched.has(block.id)) continue;
    const id = block.result && typeof block.result === "object" ? (block.result as { agent?: number }).agent : undefined;
    const agent = id === undefined ? undefined : agents.find((a) => a.id === id);
    if (agent) matched.set(block.id, agent);
  }
  return matched;
}

function SubagentCard({
  block,
  onOpenAgent,
  agent,
}: {
  block: Extract<Block, { kind: "tool" }>;
  onOpenAgent?: OpenAgent;
  agent?: AgentInfo;
}) {
  const [open, setOpen] = useState(false);
  const shown = describeTool(block);
  const running = block.status === "running";
  const title = block.name === "review" ? shown.name : shown.arg;
  // The card appears as soon as the call does, before the model has written
  // the task: a shimmering bar stands where the title will land.
  const awaiting = running && !title.trim();
  // A helper's steps are its output, one line each; the last one is what it
  // is doing now. Held a moment each, so quick steps do not flicker past.
  const steps = block.output.split("\n").filter(Boolean);
  const now = useSteadyValue(running && steps.length > 0 ? describeHelperStep(steps[steps.length - 1]) : null, STEP_MS);
  const tokens =
    !block.error && block.result && typeof block.result === "object" ? (block.result as { tokens?: AgentTokens }).tokens : undefined;
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    const tick = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [running]);
  const liveSpeed = running && agent ? agentSpeed(agent, nowMs) : null;
  const liveTokens = running && agent ? tokensLive(agent) : null;
  const facts = [
    steps.length > 0 ? t("ui.chat.steps", { count: steps.length }) : "",
    tokens ? tokensSpent(tokens) : liveTokens !== null ? `~${compactTokens(liveTokens)} tokens` : "",
    liveSpeed !== null ? `~${Math.round(liveSpeed)} tok/s` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  // A call with no body of its own unfolds to its argument in full.
  const detail = shown.detail || shown.arg;
  return (
    <div className={`subagent-card ${block.status}${open ? " open" : ""}`}>
      <button type="button" className="subagent-row" onClick={() => setOpen((v) => !v)}>
        <span className="subagent-ico" aria-hidden>
          <Bot size={14} />
        </span>
        <span className="subagent-body">
          <span className={`subagent-title${awaiting ? " skeleton" : ""}`}>{awaiting ? "" : title}</span>
          <span className="subagent-meta">
            {awaiting && !now ? (
              <span className="subagent-now">{t("ui.chat.subagent.writing_task")}</span>
            ) : (
              now && <span className="subagent-now">{now}</span>
            )}
            {facts && <span className="subagent-facts">{facts}</span>}
          </span>
        </span>
        <span className="subagent-state">
          {running && <Loader2 className="tool-run-spin" size={11} aria-hidden />}
          {block.status}
        </span>
        <ChevronRight className="subagent-chev" size={13} aria-hidden />
      </button>
      {open && shown.agent && onOpenAgent && (
        <button type="button" className="tool-open-agent" data-sheet-opener onClick={() => onOpenAgent(shown.agent!)}>
          {t("ui.chat.show_run")}
          <ArrowUpRight size={12} aria-hidden />
        </button>
      )}
      {open && detail && <pre className="tool-detail">{detail}</pre>}
    </div>
  );
}

function ApprovalCard({
  block,
  onDecide,
  preview = previewInOpenWorkspace,
}: {
  block: Extract<Block, { kind: "approval" }>;
  onDecide: (decisions: ToolCallDecision[], always: string[]) => void;
  preview?: PreviewCalls;
}) {
  const [reason, setReason] = useState("");
  const { previews, error: previewError } = useToolPreviews(block.calls, preview);
  const asked = block.calls.filter((call) => call.requiresConfirmation);
  // Bundled into the round but not in question — six todo updates are one
  // line, not six lines of "update" between the diff and the buttons.
  const passive = countedNames(
    block.calls.filter((call) => !call.requiresConfirmation).map((call) => describeTool({ ...emptyTool, ...call }).name),
  );

  const answer = (approved: boolean, always: string[] = []) =>
    onDecide(
      asked.map((call) => ({
        id: call.id,
        approved,
        reason: approved || !reason.trim() ? null : reason.trim(),
      })),
      always,
    );

  return (
    <div className="approval-card">
      <div className="approval-label">
        <ShieldAlert size={13} aria-hidden />
        {t("ui.chat.approval.required", {
          tools: asked.map((call) => describeTool({ ...emptyTool, ...call }).name).join(", "),
        })}
      </div>
      {previewError && (
        <div className="approval-why">{t("ui.chat.approval.preview_unavailable", { reason: previewError })}</div>
      )}
      {block.calls.map((call, index) =>
        call.requiresConfirmation ? (
          <div key={call.id} className="approval-call">
            {/* What the call is for, in the model's own words — the question the
                reader answers, before the line that answers it. */}
            {previews[index]?.kind === "command" && previews[index].description && (
              <p className="approval-ask">{previews[index].description}</p>
            )}
            {/* A diff or a cluster change names itself below; the line a command
                runs is this block's own. */}
            {previews[index]?.kind !== "diff" && previews[index]?.kind !== "change" && (
              <pre className="approval-shell">{describeTool({ ...emptyTool, ...call }).arg}</pre>
            )}
            <Preview preview={previews[index]} />
          </div>
        ) : null,
      )}
      {/* Why a tool is asked about although it is always allowed: at the foot,
          where the answer is given, and not in the middle of what is read. */}
      {asked.some((call) => call.reason) && (
        <div className="approval-always">
          {asked.map((call) =>
            call.reason ? (
              <div className="approval-why" key={call.id} title={t("ui.chat.approval.always_title")}>
                <ShieldAlert size={13} aria-hidden />
                <span>{t("ui.chat.approval.always", { reason: call.reason })}</span>
              </div>
            ) : null,
          )}
        </div>
      )}
      {passive.length > 0 && (
        <div className="approval-cmd passive">{t("ui.chat.approval.also_runs", { tools: passive })}</div>
      )}
      <input
        className="approval-reason"
        type="text"
        placeholder={t("ui.chat.approval.reason")}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
      />
      <div className="approval-actions">
        <button className="btn btn-primary" type="button" onClick={() => answer(true)}>
          {t("ui.chat.approval.allow")}
        </button>
        <button
          className="btn btn-ghost"
          type="button"
          onClick={() => answer(true, asked.map((call) => call.name))}
        >
          {t("ui.chat.approval.always_allow")}
        </button>
        <button className="btn btn-ghost" type="button" onClick={() => answer(false)}>
          {t("ui.chat.approval.deny")}
        </button>
      </div>
    </div>
  );
}

/** What the call would do, once the backend has worked it out. */
export function Preview({ preview }: { preview?: ToolPreview }) {
  if (!preview || preview.kind === "nothing") return null;

  if (preview.kind === "failed") {
    // Worth as much as a successful preview: an edit whose anchor no longer
    // matches is better refused before agreeing to it than after.
    return <p className="approval-preview failed">{t("ui.chat.preview.failed", { reason: preview.reason })}</p>;
  }

  if (preview.kind === "removes") {
    return (
      <p className="approval-preview">{t("ui.chat.preview.removes", { count: preview.files, path: preview.path })}</p>
    );
  }

  if (preview.kind === "change") {
    // Where first: the cluster, or the server and repository, is what a
    // wrong approval costs most.
    return (
      <div className="approval-change">
        <div className={`approval-change-place${preview.production ? " production" : ""}`}>
          {preview.production && "PRODUCTION · "}
          {preview.place}
        </div>
        <div className="approval-cmd">{preview.summary}</div>
        {preview.notes.map((note) => (
          <p className="approval-preview" key={note}>
            {note}
          </p>
        ))}
        {preview.diffs?.map((object) => <DiffPreview key={object.title} title={object.title} diff={object.diff} />)}
      </div>
    );
  }

  if (preview.kind === "command") {
    // A command in the folder's root needs no line of its own — that is where
    // the thread already is. A subfolder is worth saying, and is marked as the
    // place it is rather than left as loose small print.
    if (preview.cwd === "." || preview.cwd === "") return null;
    return (
      <p className="approval-preview approval-where">
        <Folder size={12} aria-hidden />
        {t("ui.chat.preview.runs_in", { cwd: preview.cwd })}
      </p>
    );
  }

  return <DiffPreview title={preview.path} diff={preview.diff} />;
}

/** What becomes of one thing — a file, a cluster's object — under its name. */
function DiffPreview({ title, diff }: { title: string; diff: FileDiffStats }) {
  return (
    <div className="diff-preview-wrap">
      <div className="diff-preview-head">
        <span className="diff-preview-name">{title}</span>
        <span className="meta mono">
          <span className="add">+{diff.linesAdded}</span>{" "}
          <span className={diff.linesRemoved ? "del" : "zero"}>-{diff.linesRemoved}</span>
        </span>
      </div>
      <DiffView unified={diff.unifiedDiff} />
      {diff.truncated && <p className="approval-preview">{t("ui.chat.preview.truncated")}</p>}
    </div>
  );
}

/** `["Todo", "Todo", "Read"]` → `"Todo ×2, Read"`, first-seen order. */
function countedNames(names: string[]): string {
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  return [...counts].map(([name, n]) => (n > 1 ? `${name} ×${n}` : name)).join(", ");
}

/** A pending call has no result yet, and `describeTool` reads the same shape either way. */
const emptyTool = {
  kind: "tool" as const,
  round: 0,
  status: "running" as const,
  output: "",
};

/**
 * The flat block stream, grouped the way the prototype draws it: a user bubble
 * opens a turn, and everything until the next one belongs to the agent.
 */
type Group = { role: "user" | "agent" | "notice"; blocks: Block[]; start: number };

function group(blocks: Block[]): Group[] {
  const groups: Group[] = [];
  // Where the next group would begin. Counted rather than summed from the
  // groups so far: the thread is regrouped twice per frame, and a sum there is
  // a square of the chat's length in the path this work exists to keep cheap.
  let at = 0;
  for (const block of blocks) {
    // A notice is nobody's turn — it is the app saying what it did — so it
    // stands alone rather than appearing under "Agent" as something said. A
    // process that ended is news of the same kind.
    const role =
      block.kind === "notice" || block.kind === "processEnded" || block.kind === "compaction"
        ? "notice"
        : block.kind === "user" || block.kind === "steer"
          ? "user"
          : "agent";
    const last = groups[groups.length - 1];
    // A note is a message of its own: a steer block starts a group even right
    // after another steer, so each note keeps an element of its own
    // (`Transcript`, `docs/81-thread-notes-and-fit.md`).
    if (!last || last.role !== role || block.kind === "user" || block.kind === "steer" || role === "notice") {
      groups.push({ role, blocks: [block], start: at });
    } else {
      last.blocks.push(block);
    }
    at += 1;
  }
  return groups;
}

/** 12s, 1m 23s, 1h 5m — the way Claude Code says how long it worked. */
export function formatDuration(ms: number): string {
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}

/** A token count as the clock says it: 553, 1.2k, 12.3k, 123k, 1.2M, 2.1B. */
export function formatTokens(n: number): string {
  if (n < 1000) return `${n}`;
  const [value, unit] = n < 1_000_000 ? [n / 1000, "k"] : n < 1_000_000_000 ? [n / 1_000_000, "M"] : [n / 1_000_000_000, "B"];
  // One decimal while it says something; past 100 it is noise.
  return `${value < 100 ? Number(value.toFixed(1)) : Math.round(value)}${unit}`;
}

/**
 * "· 2 background processes" beside the clock: background processes outlive
 * the turn, and without this a server left running is out of sight. A click
 * opens the newest in the Terminal tab. "Running" is the clock's own word —
 * at the chat's minimum width the line has no room to say it twice — and a
 * task here is not the checklist's: the word is the process's.
 */
function RunningProcesses({ ids, onOpen }: { ids: number[]; onOpen?: (id: number) => void }) {
  if (ids.length === 0) return null;
  const label = t("ui.chat.processes", { count: ids.length });
  return (
    <>
      <span className="turn-clock-sep">·</span>
      {onOpen ? (
        <button type="button" className="turn-processes" title={t("ui.chat.process.open_tab")} onClick={() => onOpen(ids[0])}>
          {label}
        </button>
      ) : (
        <span className="turn-processes">{label}</span>
      )}
    </>
  );
}

/** "· 48 tok/s" beside the clock; nothing until there is a rate. The separator
    wears the same class: a narrow column drops the speed, and a lone "·" left
    behind would read as a missing fact. */
function Speed({ rate, prefix = "" }: { rate: number | null; prefix?: string }) {
  if (rate === null) return null;
  return (
    <>
      <span className="turn-clock-sep turn-clock-speed">·</span>
      <span className="turn-clock-time turn-clock-speed">
        {prefix}
        {Math.round(rate)} tok/s
      </span>
    </>
  );
}

/** "· 48.2k tokens" beside the speed: what the turn's requests have spent, every round's. */
function Spent({ spent }: { spent: number }) {
  if (spent === 0) return null;
  return (
    <>
      <span className="turn-clock-sep">·</span>
      <span className="turn-clock-time">{formatTokens(spent)} tokens</span>
    </>
  );
}

/** The session's average output speed, or `null` before anything was timed. */
const averageSpeed = ({ speed }: TurnState) => (speed.ms > 0 ? (speed.tokens * 1000) / speed.ms : null);

/**
 * The time the agent has spent on the turn under way, ticking, and the
 * provider's speed: estimated while a round streams, measured once it ends.
 */
function WorkingClock({
  since,
  before,
  turn,
  children,
}: {
  since: number;
  before: number;
  turn: TurnState;
  children?: ReactNode;
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, []);
  const live = liveSpeed(turn, now);
  return (
    <div className="turn-clock live" role="timer">
      <Loader />
      <span className="turn-clock-text">{t("ui.chat.working")}</span>{" "}
      <span className="turn-clock-time">{formatDuration(before + Math.max(0, now - since))}</span>
      {live === null ? <Speed rate={turn.speed.last} /> : <Speed rate={live} prefix="~" />}
      <Spent spent={turn.spent} />
      {children}
    </div>
  );
}

/** The working line's loader: Kibo's puff, breathing beside the ticking clock. */
function Loader() {
  return (
    <span className="turn-clock-grid" aria-hidden="true">
      <KiboPuff />
    </span>
  );
}

/** The message that started the turn a group belongs to. */
function turnMessage(groups: Group[], index: number) {
  for (let i = index; i >= 0; i--) {
    const found = groups[i].blocks.find((b) => b.kind === "user");
    if (found?.kind === "user") return found;
  }
  return undefined;
}

/**
 * "Worked for 1m 23s" under the last group of a finished turn's answer — the
 * turn's own, `last` being what [`lastAnswers`] says of it, and not the answer
 * the thread's running turn is still on (`live`, [`liveAnswer`]): that one
 * shows its ticking clock at the end of the thread instead, whatever notice
 * followed it.
 */
function workedFooter(groups: Group[], index: number, last: boolean, live: boolean, extra?: ReactNode) {
  if (!last || live) return null;
  const worked = turnMessage(groups, index)?.workedMs;
  if (!worked) return null;
  return (
    <div className={`turn-clock${index === groups.length - 1 ? " tail" : ""}`}>
      <span>{t("ui.chat.worked_for", { duration: formatDuration(worked) })}</span>
      {extra}
    </div>
  );
}

/**
 * Which groups carry "Worked for": the last answer of their turn — no group
 * of the agent between it and the next message (a group with a `user` block,
 * which starts the next turn). A note steered into the turn (`steer`) and a
 * notice after it are not another answer and do not close the turn
 * (`docs/81-thread-notes-and-fit.md`). One pass from the end.
 */
function lastAnswers(groups: Group[]): Set<number> {
  const last = new Set<number>();
  let open = true;
  for (let i = groups.length - 1; i >= 0; i--) {
    const group = groups[i];
    if (group.blocks.some((block) => block.kind === "user")) open = true;
    else if (group.role === "agent" && open) {
      last.add(i);
      open = false;
    }
  }
  return last;
}

/**
 * The answer the thread's running turn is still on: the last group of the
 * agent, with no message after it (a group with a `user` block began the turn
 * under way, which has not answered yet). A notice or a steered note after the
 * answer is not the turn's end — the clock at the end of the thread says its
 * time. `-1` when no turn is under way.
 */
function liveAnswer(groups: Group[], turn: TurnState): number {
  if (turn.status !== "running" && turn.status !== "awaitingApproval") return -1;
  for (let i = groups.length - 1; i >= 0; i--) {
    if (groups[i].blocks.some((block) => block.kind === "user")) return -1;
    if (groups[i].role === "agent") return i;
  }
  return -1;
}

type Tool = Extract<Block, { kind: "tool" }>;
type Run = { kind: "run"; id: string; blocks: Block[] };

/**
 * An agent's calls and thinking between two things it said, folded into one
 * line — the answer is what the reader came for, the work behind it is a click
 * away. Approvals stay out: they wait for an answer and must be seen. So do a
 * review's findings: they are what the work was for. An offer is drawn after
 * the answer, not here. Thinking with no calls to its name folds too: a line
 * of its own, like a run's.
 */
function fold(blocks: Block[]): (Block | Run)[] {
  const out: (Block | Run)[] = [];
  for (const block of blocks) {
    if (offerOf(block)) continue;
    const last = out[out.length - 1];
    // A helper — a review, an explore — stands alone, running, settled or
    // failed: it is a run of its own, shown as its own card.
    const helper = block.kind === "tool" && (block.name === "review" || block.name === "explore");
    if ((block.kind !== "tool" && block.kind !== "reasoning") || findingOf(block) || helper || presentedOf(block)) {
      out.push(block);
    } else if (last?.kind === "run") {
      last.blocks.push(block);
    } else {
      out.push({ kind: "run", id: `run:${block.id}`, blocks: [block] });
    }
  }
  return out;
}

/** How long one step stays on the folded line before the next may replace it. */
const STEP_MS = 700;

/** What the run is doing right now: the call under way, else the last thing in it. */
function activity(run: Run): string {
  const running = run.blocks.filter((b): b is Tool => b.kind === "tool" && b.status === "running").pop();
  const last = running ?? run.blocks[run.blocks.length - 1];
  return last.kind === "tool" ? describeActive(last) : t("ui.chat.thinking");
}

function ToolRun({
  run,
  live,
  onOpenProcess,
  onOpenAgent,
}: {
  run: Run;
  live: boolean;
  onOpenProcess?: OpenProcess;
  onOpenAgent?: OpenAgent;
}) {
  const tools = run.blocks.filter((b): b is Tool => b.kind === "tool");
  const failed = tools.filter((t) => t.status === "failed").length;
  // The run's diff arithmetic, summed beside the summary that folds it —
  // the "+20 -6" Claude Code shows against the group, not per row only.
  const stat = tools.reduce(
    (acc, tool) => {
      const s = diffStatOf(tool);
      if (s) {
        acc.added += s.added;
        acc.removed += s.removed;
      }
      return acc;
    },
    { added: 0, removed: 0 },
  );
  // Held for a moment each, so quick calls do not flicker past unread.
  const step = useSteadyValue(live ? activity(run) : null, STEP_MS);
  // The rows of the run are built when it is opened, and kept once they are: a
  // collapsed run of two thousand calls is a line, not two thousand rows
  // (`docs/70-chat-thread-performance.md`, TP-2). The summary still counts the
  // blocks — `tools` is the run's blocks, never the rows.
  const [shown, setShown] = useState(false);

  return (
    <details
      className={`tool-run${live ? " live" : ""}`}
      onToggle={(event) => {
        if (event.currentTarget.open) setShown(true);
      }}
    >
      <summary>
        {live && step ? (
          <span key={step} className="tool-run-text tool-run-step">
            {step}…
          </span>
        ) : (
          // A run that is only thinking has no calls to describe.
          <span className="tool-run-text">{tools.length > 0 ? describeRun(tools) : t("ui.chat.thinking")}</span>
        )}
        {live && tools.length > 0 && (
          <span className="tool-run-count">
            {t("ui.chat.calls", { count: tools.length })}
          </span>
        )}
        {(stat.added > 0 || stat.removed > 0) && (
          <span className="tool-run-stat">{metaStat(`+${stat.added} -${stat.removed}`)}</span>
        )}
        {failed > 0 && <span className="tool-run-failed">{t("ui.chat.failed", { count: failed })}</span>}
        <ChevronRight className="chev" size={12} />
      </summary>
      {shown && (
        <div className="tools">
          {run.blocks.map((block) =>
            block.kind === "tool" ? (
              <ToolRow key={block.id} block={block} onOpenProcess={onOpenProcess} onOpenAgent={onOpenAgent} />
            ) : (
              <Row key={block.id} block={block} streaming={false} live={false} onDecide={nothing} onOpenProcess={onOpenProcess} onOpenAgent={onOpenAgent} />
            ),
          )}
        </div>
      )}
    </details>
  );
}

type Props = {
  /** Whether Overview is showing; the header's last button shows and hides it. */
  overviewOpen?: boolean;
  onToggleOverview?: () => void;
  /** Writes the conversation out as a file. One entry of the header's "…" menu. */
  onExport?: () => void;
  /** Whether Terminal is showing; its own header button shows and hides it. */
  terminalOpen?: boolean;
  onToggleTerminal?: () => void;
  /** Whether the window is laid out for documents: files left, the file in the middle, the chat right. */
  ideLayout?: boolean;
  onToggleIde?: () => void;
  /** Shows the side panel on one particular panel — the rest of that menu. */
  onOpenPanel?: (tab: AsideTab) => void;
  /** Drawn at the header's left — the IDE layout's menu of chats, where there is no sidebar. */
  heading?: ReactNode;
  /** Settings from the "…" menu, where the window has no sidebar to open them from. */
  onOpenSettings?: () => void;
  /** The open chat: its running subagents feed the Working panel's line. */
  chatId?: string | null;
  turn: TurnState;
  onDecide: (decisions: ToolCallDecision[], always: string[]) => void;
  /** The agent's checklist, drawn above the clock while a turn runs. */
  checklist?: Task[];
  /** Opens the Terminal tab on a background process a call started. */
  onOpenProcess?: (id: number) => void;
  /** Opens the helper run an `explore` call was, in the sheet over the chat. */
  onOpenAgent?: OpenAgent;
  /** Background processes still running, newest first — counted beside the turn's clock. */
  runningProcesses?: number[];
  /** Puts a shell block from an answer at a prompt in the Terminal tab, not run. Kept stable: every answer re-renders when it changes. */
  onPasteCommand?: (command: string) => void;
  /** Opens a file an answer links to in the viewer. Kept stable, as `onPasteCommand`. */
  onOpenFile?: (link: string) => void;
  /** Bubbles a branch can start at; `null` while a turn runs. */
  branchable?: ReadonlySet<string> | null;
  onBranch?: (bubbleId: string) => void;
  /** Asks to take this chat, and the files, back to before a bubble — at the same points as a branch. */
  onRewind?: (bubbleId: string) => void;
  /** Puts a request to fix a review's finding into the message box. */
  onFix?: (text: string) => void;
  /** Previews approval calls in this chat's own checkout. */
  preview?: PreviewCalls;
  /** Takes what an offer under the last answer offered: a message sent, or the plan opened. */
  onOffer?: (offer: Offer) => void;
  /** The pull request's tasks under the last answer: conflicts to resolve, open remarks to address (BB-8). */
  prTasks?: PrTasks | null;
  /** Puts a pull request task's request into the message box, as `onFix` does. */
  onPrTask?: (text: string) => void;
  /** Notes sent into the running turn that no round has read yet; one taken
      back goes to the box, with the pictures it carried. */
  steered?: SteeredNote[];
  onWithdraw?: (id: string) => void;
  /** Answers an MCP server's question to a call that is waiting on it. */
  onAnswerQuestion?: (id: string, answer: McpAnswer) => void;
  /** The window's title bar, where the header is drawn when there is one. */
  headSlot?: HTMLElement | null;
};

type SteeredNote = { id: string; text: string; images?: ImagePart[]; withdrawing?: boolean };

type TranscriptProps = Pick<
  Props,
  | "turn"
  | "chatId"
  | "onDecide"
  | "onOpenProcess"
  | "onOpenAgent"
  | "runningProcesses"
  | "onPasteCommand"
  | "onOpenFile"
  | "branchable"
  | "onBranch"
  | "onRewind"
  | "onFix"
  | "onOffer"
  | "prTasks"
  | "onPrTask"
  | "steered"
  | "onWithdraw"
  | "onAnswerQuestion"
  | "checklist"
> & {
  /** Who answers, over their turns: the agent, or a chat's role. */
  speaker?: string;
  /** What a card's calls would do; the agent's folder preview when absent. */
  preview?: PreviewCalls;
  /** Opens the Preview panel on a version a `present` card kept; a Prototype chat's. */
  onOpenVersion?: (version: number) => void;
  /** The chat's subagent runs, read while a turn runs; the Working panel's line. */
  subagents?: AgentInfo[];
  /** What the caller puts under the turn itself — a chat's error line, which
   *  belongs inside the tail rather than below its spacer, out of the frame. */
  children?: ReactNode;
};

type PreviewCalls = (calls: PendingToolCall[]) => Promise<ToolPreview[]>;

/**
 * The conversation as turns — the user's bubbles, the answers, the calls and
 * their cards. The agent's chat draws it, and Chat mode draws its own with it,
 * so a role's tool calls and approval cards look as the agent's do.
 */
/**
 * A note sent into the running turn that no round has read yet. It stands at
 * the end of the thread, where it will be when it is read: then it is a `steer`
 * block in the same place, and this is gone. Taken back, it goes to the box.
 */
function UnreadNote({ note, onWithdraw }: { note: SteeredNote; onWithdraw?: (id: string) => void }) {
  return (
    <div className="user-msg">
      <ImageThumbs images={note.images ?? []} align="end" />
      {note.text && <div className="bubble">{note.text}</div>}
      <div className="bubble-foot unread">
        {t("ui.chat.not_read")}
        <button
          type="button"
          className="bubble-action"
          title={t("ui.chat.take_back")}
          disabled={note.withdrawing}
          onClick={() => onWithdraw?.(note.id)}
        >
          <Undo2 size={12} />
          {t("ui.chat.take_back.short")}
        </button>
      </div>
    </div>
  );
}

export function Transcript({
  turn,
  chatId,
  onDecide,
  speaker,
  preview,
  onOpenProcess,
  onOpenAgent,
  runningProcesses = [],
  onPasteCommand,
  onOpenFile,
  branchable = null,
  onBranch,
  onRewind,
  onFix,
  onOffer,
  prTasks = null,
  onPrTask,
  onAnswerQuestion,
  checklist = [],
  onOpenVersion,
  steered = [],
  onWithdraw,
  subagents = [],
  children,
}: TranscriptProps) {
  useT();
  // Where the drawn part of the thread starts. The rest of a long chat waits
  // behind one button: 4184 blocks took 790 ms to mount, and nobody reads four
  // thousand of them before scrolling (docs/70-chat-thread-performance.md, TP-5).
  const [asked, setAsked] = useState(() => Math.max(0, turn.blocks.length - WINDOW_BLOCKS));
  // A chat opened is a new thread: its window starts at the end again. Keyed by
  // the chat and not by a block's id — block ids are positions (`user:0` is the
  // first message of almost any chat), so they say nothing about who it is.
  const [anchoredTo, setAnchoredTo] = useState(chatId ?? null);
  if (anchoredTo !== (chatId ?? null)) {
    setAnchoredTo(chatId ?? null);
    setAsked(Math.max(0, turn.blocks.length - WINDOW_BLOCKS));
  }
  // The whole thread is grouped anyway: the clock and the "Worked for" line
  // read the turn's own start, which may sit above the window.
  const groups = group(turn.blocks);
  // The answers a turn ends with: "Worked for" is said under each of them,
  // once, whatever a note or a notice after it did (`workedFooter`).
  const answers = lastAnswers(groups);
  // The answer the turn under way is still on: the clock says its time, not a
  // "Worked for" line, even with a notice after the answer (`liveAnswer`).
  const live = liveAnswer(groups, turn);
  // The cut falls between groups, never inside one: a run folded in a group
  // would count only the calls the window kept ("Edited 299 files" for 400),
  // and its key — its first block — would move as the window moves, rebuilding
  // an open run shut on every block of a streaming turn.
  //
  // `asked` moves only when the chat opens and when "earlier" is asked for. A
  // cut counted back from the end would slide forward with every block of a
  // streaming turn, unmounting the groups above whoever scrolled up to read —
  // a thread must not pull its reader to the end (`docs/65-stick-to-bottom.md`,
  // SB-1f). The cost of holding it still: what an open chat draws only grows.
  // ponytail: an open chat's window grows for as long as it stays open; re-anchor
  // to the tail once the thread is idle and at its end, when that growth is felt.
  const cut = groups.find((group_) => group_.start + group_.blocks.length > asked);
  const from = cut?.start ?? 0;
  const visible = from > 0 ? group(turn.blocks.slice(from)) : groups;
  // Where the window begins among the groups: `workedFooter` reads the full
  // list — the turn's start, its last answer — and the window has only a suffix.
  const shift = groups.length - visible.length;
  // Under a finished answer only, gathered from the whole last turn — a notice
  // after the answer does not hide them — and gone once the user says more.
  const lastAsked = turn.blocks.map((block) => block.kind).lastIndexOf("user");
  const offers = onOffer && turn.status === "done" ? offersOf(turn.blocks.slice(lastAsked + 1)) : [];
  // The one answer still arriving: the last block of a running turn.
  const streamingId = turn.status === "running" ? turn.blocks[turn.blocks.length - 1]?.id : undefined;
  // Each helper card's own run, matched once for the whole transcript — and
  // one empty map for a transcript with no helper runs at all, so a block that
  // did not change does not re-render because a fresh map appeared.
  const helper = useMemo(
    () => (subagents.length === 0 ? noHelpers : helperAgents(turn.blocks, subagents)),
    [turn.blocks, subagents],
  );
  // A turn is the unit the thread's end is anchored to: the groups from the
  // message that began it, or the note steered into it, to the clock. Each turn
  // is one element of its own, keyed by its first block, so a send — a new turn
  // starting — does not move the previous one to another parent: its open runs
  // stay open and its Markdown is not built again
  // (`docs/75-top-anchored-turn.md`).
  const turns: { at: number; groups: Group[] }[] = [];
  visible.forEach((turnGroup, at) => {
    if (turns.length === 0 || turnGroup.role === "user") turns.push({ at, groups: [turnGroup] });
    else turns[turns.length - 1].groups.push(turnGroup);
  });
  // While the turn fits on one screen its top is the thread's end, so a send puts
  // the message at the top of what is read and the answer fills the space below
  // it. The space stays after the turn has ended: taken away, it clamps the
  // thread back by what is left of a screen, and the exchange jumped down the
  // moment it finished (seen in the running app on 2026-12-10).
  //
  // The spacer rides the last element of the list: the newest note steered into
  // the turn while one is waiting — its own element, so a second note and a
  // round reading one of them leave it where it is — and the last turn
  // otherwise (`docs/75-top-anchored-turn.md` §4, `docs/81-thread-notes-and-fit.md`).
  // What the last element keeps under its groups: the cards under a finished
  // answer, the clock of the run, what the caller put under the turn. Absent
  // when there is nothing, so the thread's end is the last group itself, with
  // the margins a finished turn has always had.
  const hasEnd =
    (onOffer !== undefined && offers.length > 0) ||
    (prTasks !== null && onPrTask !== undefined && turn.status === "done") ||
    (turn.status === "running" && turn.runningSince !== null) ||
    Boolean(children);
  const end = (
    <>
      {onOffer && <OfferCards offers={offers} onPick={onOffer} />}
      {prTasks && onPrTask && turn.status === "done" && <PrTaskCards tasks={prTasks} onTask={onPrTask} />}
      {turn.status === "running" && turn.runningSince !== null && (
        <>
          <TaskTicker checklist={checklist} />
          <WorkingClock since={turn.runningSince} before={turnMessage(groups, groups.length - 1)?.workedMs ?? 0} turn={turn}>
            <RunningProcesses ids={runningProcesses} onOpen={onOpenProcess} />
          </WorkingClock>
        </>
      )}
      {children}
    </>
  );

  // Keyed by the group's first block, not by its place: the window moves, and an
  // index would make React rebuild every group on each step — the cost the
  // window is here to remove.
  const groupView = (turnGroup: Group, index: number) => (
    <div className="turn" key={turnGroup.blocks[0].id}>
      {turnGroup.role !== "notice" && (
        <div className={`role${turnGroup.role === "agent" ? " agent" : ""}`}>
          {turnGroup.role === "agent" ? (speaker ?? t("ui.chat.speaker.agent")) : t("ui.chat.speaker.you")}
        </div>
      )}
      {fold(turnGroup.blocks).map((block, at, items) =>
        block.kind === "run" ? (
          <ToolRun
            key={block.id}
            run={block}
            // Only the work at the very end is under way; a run the
            // agent has already written past is finished.
            live={turn.status === "running" && index === visible.length - 1 && at === items.length - 1}
            onOpenProcess={onOpenProcess}
            onOpenAgent={onOpenAgent}
          />
        ) : block.kind === "user" ? (
          <UserBubble key={block.id} block={block} branchable={branchable} onBranch={onBranch} onRewind={onRewind} />
        ) : (
          <Row
            key={block.id}
            block={block}
            streaming={block.id === streamingId}
            live={turn.status === "running"}
            onDecide={onDecide}
            onOpenProcess={onOpenProcess}
            onPasteCommand={onPasteCommand}
            onOpenFile={onOpenFile}
            onFix={onFix}
            onOpenAgent={onOpenAgent}
            preview={preview}
            onAnswer={onAnswerQuestion}
            onOpenVersion={onOpenVersion}
            agent={helper.get(block.id)}
          />
        ),
      )}
      {workedFooter(
        groups,
        index + shift,
        answers.has(index + shift),
        live === index + shift,
        index === visible.length - 1 && (
          <>
            <Speed rate={averageSpeed(turn)} prefix="avg " />
            <RunningProcesses ids={runningProcesses} onOpen={onOpenProcess} />
          </>
        ),
      )}
    </div>
  );

  // The turns and the notes still waiting on a round, in one list: a note is a
  // turn of its own, under the key its block will carry once it is read
  // (`steer:<id>`), so the round replaces what the element holds, not which
  // element it is — and the spacer under the newest note (B, not the note
  // steered before it) stays where it is (`docs/81-thread-notes-and-fit.md`).
  const rows: (
    | { kind: "turn"; groups: Group[]; at: number; key: string }
    | { kind: "note"; note: SteeredNote; key: string }
  )[] = [
    ...turns.map((oneTurn) => ({ kind: "turn" as const, groups: oneTurn.groups, at: oneTurn.at, key: oneTurn.groups[0].blocks[0].id })),
    ...steered.map((note) => ({ kind: "note" as const, note, key: `steer:${note.id}` })),
  ];

  return (
    <>
      {from > 0 && (
        <button type="button" className="chat-show-earlier" onClick={() => setAsked(Math.max(0, from - WINDOW_BLOCKS))}>
          {t("ui.chat.show_earlier")}
        </button>
      )}
      {rows.map((row, i) => {
        const last = i === rows.length - 1;
        return (
          <div className={`turn-group${last ? " turn-tail" : ""}`} key={row.key}>
            {row.kind === "turn" ? (
              row.groups.map((turnGroup, at) => groupView(turnGroup, row.at + at))
            ) : (
              <div className="turn">
                <div className="role">{t("ui.chat.speaker.you")}</div>
                <UnreadNote note={row.note} onWithdraw={onWithdraw} />
              </div>
            )}
            {/* The tail carries the space: it is never shorter than the thread,
                so the thread's end is the tail's own start until the answer has
                filled the screen (`docs/75-top-anchored-turn.md`). */}
            {last && hasEnd && <div className="turn-end">{end}</div>}
          </div>
        );
      })}
    </>
  );
}

export function ChatPanel({
  overviewOpen = false,
  onToggleOverview,
  onExport,
  terminalOpen = false,
  onToggleTerminal,
  ideLayout = false,
  onToggleIde,
  onOpenPanel,
  heading,
  onOpenSettings,
  chatId = null,
  turn,
  onDecide,
  checklist = [],
  onOpenProcess,
  onOpenAgent,
  runningProcesses = [],
  onPasteCommand,
  onOpenFile,
  branchable = null,
  onBranch,
  onRewind,
  onFix,
  preview,
  onOffer,
  prTasks,
  onPrTask,
  onAnswerQuestion,
  steered = [],
  onWithdraw,
  headSlot = null,
}: Props) {
  const groups = group(turn.blocks);
  // The subagents' live meter, read only while a turn runs: the line is the
  // running ones', and a turn at rest has none.
  const { agents: subagents } = useAgents(turn.status === "running", chatId);
  // The thread follows the answer as it grows, until the user scrolls up to
  // read; scrolling back to the end picks it up again. A new message, or
  // another chat, is where the user is looking now — follow it even if they
  // had scrolled away.
  const lastUserId = turn.blocks.filter((block) => block.kind === "user").pop()?.id;

  // The side panels first — they are what the menu is opened for — then what
  // can be done to the conversation itself.
  const menu: ChatMenuItem[] = [
    ...(onOpenPanel
      ? PANES.filter((p) => !(onToggleTerminal && p.id === "terminal")).map(({ id, label, icon: Icon }) => ({
          id,
          label: t(label),
          icon: <Icon size={14} />,
          shortcut: shortcutText(id),
          onSelect: () => onOpenPanel(id),
        }))
      : []),
    ...(onOpenSettings
      ? [
          {
            id: "settings",
            label: t("ui.settings.title"),
            icon: <Settings size={14} />,
            shortcut: shortcutText("settings"),
            divided: Boolean(onOpenPanel),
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
            divided: Boolean(onOpenPanel) && !onOpenSettings,
            onSelect: onExport,
          },
        ]
      : []),
  ];

  const head = (
    <header className="chat-head" onMouseDown={headSlot ? dragOrMaximize : undefined}>
      <div className="head-left">{heading}</div>
      <div className="head-right">
        {turn.retrying && (
          <span className="head-time" title={t("ui.chat.retry.title")}>
            {t("ui.chat.retry.countdown", {
              seconds: turn.retrying.delaySeconds,
              attempt: turn.retrying.attempt,
              max: turn.retrying.maxAttempts,
            })}
          </span>
        )}
        {menu.length > 0 && <ChatMenu items={menu} tour="panes" />}
        {onToggleIde && (
          <button
            type="button"
            className={`iconbtn aside-button${ideLayout ? " on" : ""}`}
            title={`${ideLayout ? t("ui.chat.layout.leave_ide") : t("ui.chat.layout.enter_ide")} (${shortcutText("ideLayout")})`}
            aria-pressed={ideLayout}
            data-tour="ide"
            onClick={onToggleIde}
          >
            <Code size={15} />
          </button>
        )}
        {onToggleTerminal && (
          <button
            type="button"
            className={`iconbtn aside-button${terminalOpen ? " on" : ""}`}
            title={`${terminalOpen ? t("ui.chat.terminal.hide") : t("ui.chat.terminal.show")} (${shortcutText("terminal")})`}
            aria-pressed={terminalOpen}
            data-tour="terminal"
            onClick={onToggleTerminal}
          >
            <TerminalSquare size={15} />
          </button>
        )}
        {onToggleOverview && (
          <button
            type="button"
            className={`iconbtn aside-button${overviewOpen ? " on" : ""}`}
            title={`${overviewOpen ? t("ui.chat.overview.hide") : t("ui.chat.overview.show")} (${shortcutText("overview")})`}
            aria-pressed={overviewOpen}
            data-tour="overview"
            onClick={onToggleOverview}
          >
            <Info size={15} />
          </button>
        )}
      </div>
    </header>
  );

  return (
    <section className="chat-panel">
      {headSlot ? createPortal(head, headSlot) : head}

      <FollowThread
        className={`thread chat-text${groups.length === 0 ? " thread-empty" : ""}`}
        empty={groups.length === 0 ? <ChatEmptyState chatId={chatId} /> : undefined}
        open={chatId}
        // Either is where the reader is looking now: what they sent, or a note
        // they just steered into the running turn. A note a round has read, or
        // the one taken back, is not a send: the ids are compared as a set.
        sent={lastUserId}
        notes={steered.map((note) => note.id)}
      >
        <Transcript
          turn={turn}
          chatId={chatId}
          onDecide={onDecide}
          onOpenProcess={onOpenProcess}
          onOpenAgent={onOpenAgent}
          runningProcesses={runningProcesses}
          onPasteCommand={onPasteCommand}
          onOpenFile={onOpenFile}
          branchable={branchable}
          onBranch={onBranch}
          onRewind={onRewind}
          onAnswerQuestion={onAnswerQuestion}
          onFix={onFix}
          preview={preview}
          onOffer={onOffer}
          prTasks={prTasks}
          onPrTask={onPrTask}
          checklist={checklist}
          steered={steered}
          onWithdraw={onWithdraw}
          subagents={subagents}
        />
      </FollowThread>
    </section>
  );
}

/**
 * What the user said, with a way to try it differently: a branch keeps the
 * conversation up to here in a new chat and gives this text back to edit.
 *
 * Offered at rest only, and not on a message folded into the compaction
 * summary — the model no longer has what came before it. That button stays,
 * disabled, so its absence is not a mystery.
 */
const UserBubble = memo(function UserBubble({
  block,
  branchable,
  onBranch,
  onRewind,
}: {
  block: Extract<Block, { kind: "user" }>;
  branchable: ReadonlySet<string> | null;
  onBranch?: (bubbleId: string) => void;
  onRewind?: (bubbleId: string) => void;
}) {
  // As a row of the transcript: memoised, so the language is its own to hear.
  useT();
  const offered = branchable !== null && onBranch !== undefined;
  const can = branchable?.has(block.id) ?? false;
  // The action sits under the message, shown on hover in room kept for it,
  // so a long conversation is not a column of buttons and nothing moves.
  return (
    <div className="user-msg">
      <ImageThumbs images={block.images ?? []} align="end" />
      {/* A picture sent alone has no words to put in a bubble. */}
      {/* The element of a Prototype chat's page it is about. */}
      {block.element && (
        <div className="bubble-element" title={t("ui.chat.element.about")}>
          <MousePointerClick size={11} />
          <code>{block.element}</code>
        </div>
      )}
      {block.text && <div className="bubble">{block.text}</div>}
      <div className="bubble-foot">
        {/* A picture sent alone has no words to copy. */}
        {block.text && <CopyAction text={block.text} />}
        {offered && (
          <button
            type="button"
            className="bubble-action"
            disabled={!can}
            title={can ? t("ui.chat.branch.title") : t("ui.chat.branch.unavailable")}
            onClick={() => onBranch(block.id)}
          >
            <GitBranch size={12} />
            {t("ui.chat.branch.action")}
          </button>
        )}
        {branchable !== null && onRewind && (
          <button
            type="button"
            className="bubble-action"
            disabled={!can}
            title={can ? t("ui.chat.rewind.title") : t("ui.chat.rewind.unavailable")}
            onClick={() => onRewind(block.id)}
          >
            <RotateCcw size={12} />
            {t("ui.chat.rewind.action")}
          </button>
        )}
      </div>
    </div>
  );
});

function renderBlock(
  block: Block,
  onDecide: (decisions: ToolCallDecision[], always: string[]) => void,
  streaming: boolean,
  onOpenProcess?: OpenProcess,
  onPasteCommand?: (command: string) => void,
  onOpenFile?: (link: string) => void,
  onFix?: (text: string) => void,
  onOpenAgent?: OpenAgent,
  preview?: PreviewCalls,
  questions?: { live: boolean; onAnswer?: (id: string, answer: McpAnswer) => void },
  onOpenVersion?: (version: number) => void,
  agent?: AgentInfo,
) {
  switch (block.kind) {
    case "user":
      return (
        <div className="bubble" key={block.id}>
          {block.text}
        </div>
      );
    case "steer":
      // Looks like any message; what sets it apart is said on hover, in room
      // kept for it so nothing moves.
      return (
        <div className="user-msg" key={block.id}>
          <ImageThumbs images={block.images ?? []} align="end" />
          {/* A picture sent alone has no words to put in a bubble. */}
          {block.text && <div className="bubble">{block.text}</div>}
          <div className="bubble-foot">
            {/* A picture sent alone has no words to copy. */}
            {block.text && <CopyAction text={block.text} />}
            {t("ui.chat.sent_while_working")}
          </div>
        </div>
      );
    case "notice":
      // A coded notice is said in the window's language with its plural form;
      // one the backend wrote out whole — a record from before the codes — is
      // shown as it was saved.
      return (
        <p className="notice" key={block.id}>
          {block.code
            ? t(block.code, { ...block.params, ...(block.count !== undefined ? { count: block.count } : {}) })
            : block.text}
        </p>
      );
    case "restored":
      return <RestoredCard key={block.id} from={block.from} version={block.version} before={block.before} onOpen={onOpenVersion} />;
    case "processEnded":
      return <ProcessEndedCard key={block.id} process={block.process} onOpen={onOpenProcess} />;
    case "compaction":
      return <CompactionCard key={block.id} block={block} />;
    case "message":
      return (
        <div className="msg" key={block.id}>
          <Markdown text={block.text} streaming={streaming} onPaste={onPasteCommand} onOpenFile={onOpenFile} />
          {/* Room is kept while it streams, so the button appears without the thread moving. */}
          <div className="bubble-foot">{!streaming && <CopyAction text={block.text} />}</div>
        </div>
      );
    case "reasoning":
      return (
        // Drawn as a call row, so thinking and calls read as one list.
        <details className="tool-item reasoning" key={block.id}>
          <summary className="tool">
            <span className="ico">
              <Brain size={13} />
            </span>
            {/* A block of the model's thoughts, named as the thing it is
                rather than as an action: one word reads the same whether the
                round is under way or over, and leaves the first line of them
                more room. */}
            <span className="name">{t("ui.chat.thoughts")}</span>
            <span className="arg reasoning-preview">{block.text.split("\n", 1)[0]}</span>
            <ChevronRight className="chev" size={12} />
          </summary>
          <p className="tool-detail reasoning-text">{block.text}</p>
        </details>
      );
    case "tool": {
      // A review's finding is the work's result, not a step of it.
      const finding = findingOf(block);
      if (finding) return <FindingCard key={block.id} finding={finding} onOpenFile={onOpenFile} onFix={onFix} />;
      // So is a review's report, the subagent's whole answer.
      const review = reviewOf(block);
      if (review) return <ReviewReport key={block.id} review={review} onOpenFile={onOpenFile} onFix={onFix} onOpenAgent={onOpenAgent} />;
      // So is a page put in front of the user.
      const presented = presentedOf(block);
      if (presented) return <PresentedCard key={block.id} page={presented} onOpen={onOpenVersion} />;
      // A helper run is a card of its own, like a background process, not a
      // row in the calls — a review here is the running or the failed one, a
      // settled one stood as its report above.
      if (block.name === "review" || block.name === "explore") {
        return <SubagentCard key={block.id} block={block} onOpenAgent={onOpenAgent} agent={agent} />;
      }
      return (
        <div className="tools" key={block.id}>
          <ToolRow block={block} onOpenProcess={onOpenProcess} onOpenAgent={onOpenAgent} />
        </div>
      );
    }
    case "approval":
      // Its own block, not a row of the tool group: the group's rail belongs to
      // calls, and this card is a question that answers across the thread.
      return <ApprovalCard key={block.id} block={block} onDecide={onDecide} preview={preview} />;
    case "question":
      return (
        <div className="tools" key={block.id}>
          <McpQuestionCard block={block} live={questions?.live ?? false} onAnswer={questions?.onAnswer} />
        </div>
      );
  }
}

/** How many blocks of a thread are drawn before it asks: the largest chat's
 *  4184 took 790 ms to mount, and the tail is where the eye already is. */
const WINDOW_BLOCKS = 300;

/** The one decision a call inside a run has: none — an approval is the thread's. */
const nothing = () => {};

/** The helper runs a transcript has none of: one map for all of them, so a block
 *  that did not change keeps the props it had, and with them its render. */
const noHelpers: Map<string, AgentInfo> = new Map();

/**
 * A block of the thread, rendered once. The turn is a new object on every
 * delta, but a block that did not change is the same object — `replace` in the
 * reducer maps and keeps the rest — so `memo` stops at the one that changed and
 * the thousands above it are never walked. Props are the callbacks, which
 * `App.tsx` keeps steady for the same reason.
 */
const Row = memo(function Row({
  block,
  streaming,
  live,
  onDecide,
  onOpenProcess,
  onPasteCommand,
  onOpenFile,
  onFix,
  onOpenAgent,
  preview,
  onAnswer,
  onOpenVersion,
  agent,
}: {
  block: Block;
  /** The answer still arriving: the last block of a running turn. */
  streaming: boolean;
  /** The turn is under way — an MCP question is answered only then. */
  live: boolean;
  onDecide: (decisions: ToolCallDecision[], always: string[]) => void;
  onOpenProcess?: OpenProcess;
  onPasteCommand?: (command: string) => void;
  onOpenFile?: (link: string) => void;
  onFix?: (text: string) => void;
  onOpenAgent?: OpenAgent;
  preview?: PreviewCalls;
  onAnswer?: (id: string, answer: McpAnswer) => void;
  onOpenVersion?: (version: number) => void;
  agent?: AgentInfo;
}) {
  // As `ToolRow`: a memoised row hears the language's change itself.
  useT();
  return (
    <>
      {renderBlock(block, onDecide, streaming, onOpenProcess, onPasteCommand, onOpenFile, onFix, onOpenAgent, preview, { live, onAnswer }, onOpenVersion, agent)}
    </>
  );
});

const TASK_MARK: Record<Task["status"], { icon: typeof Circle; label: MessageKey }> = {
  completed: { icon: CircleCheck, label: "ui.chat.task.completed" },
  inProgress: { icon: Loader2, label: "ui.chat.task.in_progress" },
  pending: { icon: CircleDashed, label: "ui.chat.task.pending" },
  cancelled: { icon: CircleX, label: "ui.chat.task.cancelled" },
};

/**
 * The agent's checklist above the clock while it works — the Plan tab may be
 * closed, and this is where the eye already is. Three rows show (two in a
 * narrow column); a longer list scrolls itself so the task under way sits in
 * the middle, and the count beside it says how far along the whole list is —
 * a title cut short still reads as progress. Nothing once no task is open: a
 * finished or dropped list is not news.
 */
function TaskTicker({ checklist }: { checklist: Task[] }) {
  const list = useRef<HTMLUListElement>(null);
  const at = checklist.findIndex((task) => task.status === "inProgress");
  const current = at >= 0 ? at : Math.max(0, checklist.findIndex((task) => task.status === "pending"));
  const done = checklist.filter((task) => task.status === "completed").length;
  useEffect(() => {
    const box = list.current;
    const row = box?.children[current] as HTMLElement | undefined;
    if (!box || !row) return;
    box.scrollTo?.({ top: row.offsetTop - (box.clientHeight - row.offsetHeight) / 2, behavior: "smooth" });
  }, [current, checklist.length]);
  if (!hasOpen(checklist)) return null;
  // The frame holds the padding, so the list scrolls inside it and a row
  // never shows half above or below the border.
  return (
    <div className="task-ticker">
      <ul ref={list} className="task-ticker-list" aria-label={t("ui.chat.checklist.aria")}>
        {checklist.map((task, index) => {
          const { icon: Icon, label } = TASK_MARK[task.status];
          return (
            <li key={task.id} className={`task-ticker-row ${task.status}`} aria-current={index === current || undefined}>
              <Icon size={14} className="task-ticker-mark" aria-label={t(label)} />
              <span className="task-ticker-title">{task.title}</span>
            </li>
          );
        })}
      </ul>
      <span className="task-ticker-count" title={t("ui.chat.checklist.progress", { done, total: checklist.length })}>
        {done}/{checklist.length}
      </span>
    </div>
  );
}

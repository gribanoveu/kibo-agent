import { invoke } from "@tauri-apps/api/core";
import type { MessageKey } from "../ui/i18n";
import type { ProcessInfo } from "../agents/processes";
import type { WaitEndedView, WokenSubject } from "../chatTurnReducer";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { inTauri, requireBackend } from "../ui/backend";
import type { ImagePart } from "./images";
import type { McpAnswer, McpQuestion } from "../config/mcp";
import { errorText, isUiError, rawError, type UiError } from "../ui/i18n";

// One typed wrapper per command. Components and hooks call these, never
// `invoke` directly — the command names and payload shapes live here and
// nowhere else.

// ---------------------------------------------------------------- the wire

export type Role = "system" | "user" | "assistant" | "tool";

export type LlmToolCall = { id: string; name: string; arguments: string };

export type LlmMessage = {
  role: Role;
  content: string | null;
  toolCallId?: string | null;
  toolCalls?: LlmToolCall[];
  /** The provider's own blocks for this message (Anthropic's signed thinking). Opaque here: carried, never read. */
  nativeContent?: unknown;
  /** Pictures the user attached, sanitized by `prepareImage`. Only on a user message. */
  images?: ImagePart[];
};

export type TodoStatus = "pending" | "inProgress" | "completed" | "cancelled";
export type Task = { id: string; title: string; status: TodoStatus; note?: string | null };

export type PendingToolCall = {
  id: string;
  name: string;
  arguments: string;
  requiresConfirmation: boolean;
  /** Why it asks although its tool is always allowed — `rewrites a remote (git push --force)`. */
  reason?: string | null;
  /** The note the model is owed for a repaired argument; the checkpoint carries it back. */
  note?: string | null;
};

/** The whole state of a paused turn. Sent back untouched — see `chat_resume`. */
export type Checkpoint = {
  history: LlmMessage[];
  round: number;
  budgetUsed: number;
  eventSeq: number;
  calls: PendingToolCall[];
  todos: Task[];
  reads: unknown;
};

export type ToolCallDecision = { id: string; approved: boolean; reason?: string | null };

export type ChatUsage = {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  /** Of `promptTokens`, what the provider read from its prompt cache. */
  cachedTokens?: number;
  /** Of `completionTokens`, what the model spent thinking — a breakdown, never an addition. */
  reasoningTokens?: number;
};

/** Why the shared prefix was paid for again, as far as the backend's
    request marker can say — the notice's answer to "why did the cache
    miss". Mirrors `domain::llm::request_marker::MissCause`. `history.from` is
    0-based; the notice shows it 1-based. */
export type MissCause =
  | { kind: "system" }
  | { kind: "tools" }
  | { kind: "history"; from: number; of: number }
  | { kind: "unchanged" };

export type TurnResult = {
  text: string;
  reasoning?: string;
  usage?: ChatUsage | null;
  toolCalls?: LlmToolCall[];
  truncated: boolean;
  todos: Task[];
  /** The conversation as the turn left it, calls and results included — what the next message is sent with. */
  history: LlmMessage[];
  /** Rounds run, when the turn stopped at the turn limits instead of finishing. */
  limitReached?: number | null;
};

export type Outcome =
  | { status: "done"; value: TurnResult }
  | { status: "pendingApproval"; value: Checkpoint }
  | { status: "cancelled"; value: TurnResult };

/** What a failed turn hands back: the history as of its last completed
    round — every call answered, valid to send on — with its checklist and
    plan. Mirrors `domain::chat::turn::TurnRecovery`. */
export type TurnRecovery = { history: LlmMessage[]; todos: Task[]; plan: string | null };

/** A turn that failed with work to keep. Mirrors `domain::chat::turn::TurnFailure`. */
export type TurnFailure = { message: UiError; recovery?: TurnRecovery };

/**
 * Reads a `startChat`/`resumeChat` rejection: the failure itself (a refused
 * start, a closed folder) or a failed turn with work to keep. Anything else —
 * a string, an Error — reads as its message with nothing to keep.
 */
export function asTurnFailure(e: unknown): TurnFailure {
  if (isUiError(e)) return { message: e };
  if (typeof e === "object" && e !== null && !(e instanceof Error) && isUiError((e as TurnFailure).message)) {
    return e as TurnFailure;
  }
  return { message: rawError(errorText(e)) };
}

export type OutputStream = "stdout" | "stderr";

/** One event from a running turn. Flat: `type` picks the branch. */
export type TurnEvent = { turnId: string; seq: number; round: number; targetId?: string | null } & (
  | { type: "approvalMode"; payload: { mode: ApprovalMode } }
  | { type: "delta"; payload: { delta: string } }
  | { type: "reasoning"; payload: { delta: string } }
  | { type: "retrying"; payload: { attempt: number; maxAttempts: number; delaySeconds: number } }
  | { type: "steeringApplied"; payload: { id: string; text: string; images?: ImagePart[] } }
  | { type: "historyCompacting" }
  | { type: "historyCompacted"; payload: { folded: number } }
  | { type: "hookFeedback"; payload: { event: string; message: string; blocked: boolean } }
  | { type: "loopReminded"; payload: { tool: string; failing: boolean } }
  // Carries the budget note; it lands on the review card's own output, not here.
  | { type: "wrapUpReminded"; payload: { rounds: number; tokens: number; text: string } }
  | { type: "roundStarted" }
  | { type: "roundCompleted"; payload: { text: string; reasoning?: string; truncated?: boolean } }
  | { type: "toolCallDelta"; payload: LlmToolCall }
  | { type: "toolCall"; payload: LlmToolCall }
  | { type: "toolResult"; payload: { id: string; result?: unknown; error?: string | null; changes?: FileChange[] } }
  | { type: "commandOutput"; payload: { id: string; stream: OutputStream; chunk: string } }
  | { type: "mcpQuestion"; payload: { id: string; call: string; server: string; question: McpQuestion } }
  | { type: "mcpQuestionClosed"; payload: { id: string; action: McpAnswer["action"] } }
  | { type: "contextUsage"; payload: ChatUsage & { cause?: MissCause } }
  | { type: "contextEstimate"; payload: ContextUsage }
  /** A turn the app is about to start on its own: something it left running has finished. `turnId` is the turn's, `chatId` the chat it belongs to, `subject` what finished, `processes` are the ended processes and `waits` the ended Kafka waits — a card of each is drawn under the notice. */
  | { type: "turnStarted"; payload: { chatId: string; subject: WokenSubject; count: number; processes: ProcessInfo[]; waits: WaitEndedView[] } }
);

/**
 * The other half of a contract whose first half is `CHAT_TURN_EVENT` in
 * `src-tauri/src/commands/chat/chat_events.rs`; `architecture.rs` checks the two
 * match — a mismatch would show as a window where nothing ever happens.
 */
export const CHAT_TURN_EVENT = "chat:turn-event";

// ------------------------------------------------------------- the commands

/** An open folder. Mirrors `commands::workspace::workspace::OpenFolder`. */
export type OpenFolder = {
  path: string;
  active: boolean;
  /** The main checkout, when the folder is a linked worktree of it. */
  worktreeOf: string | null;
};

/** Adds a folder to the open set and makes it active; nothing of the folder active before stops (F-8). */
export async function addWorkspace(path: string): Promise<string> {
  requireBackend();
  return invoke<string>("workspace_add", { path });
}

/** At launch, reopens the folders open last time; answers the active one — the folder of the chat viewed last (F-8.8). */
export async function restoreWorkspaces(): Promise<string | null> {
  requireBackend();
  return invoke<string | null>("workspaces_restore");
}

/** Closes an open folder: out of the open set, its processes, terminals and index stopped. Refused while a turn runs in it (F-8). */
export async function closeWorkspace(path: string): Promise<void> {
  requireBackend();
  return invoke("workspace_close", { path });
}

/** The folders open in the window, the last added first. */
export async function listWorkspaces(): Promise<OpenFolder[]> {
  if (!inTauri()) return [];
  return invoke<OpenFolder[]>("workspaces_list");
}

export async function currentWorkspace(): Promise<string | null> {
  if (!inTauri()) return null;
  return invoke<string | null>("workspace_current");
}

/** The branch checked out in the folder `workspace` names; `null` outside a repository. */
export async function currentBranch(workspace: string | null): Promise<string | null> {
  if (!inTauri()) return null;
  return invoke<string | null>("workspace_branch", { workspace });
}

/** The main working tree when the folder `workspace` names is a git worktree of it; `null` otherwise. */
export async function worktreeOf(workspace: string | null): Promise<string | null> {
  if (!inTauri()) return null;
  return invoke<string | null>("workspace_worktree_of", { workspace });
}

/** Folders opened lately that still exist, the last one first. */
/** Mirrors `commands::chat::chat::RecentFolder`: `worktreeOf` is the main folder when this one is a git worktree of it. */
export type RecentFolder = { path: string; worktreeOf: string | null };

export async function recentWorkspaces(): Promise<RecentFolder[]> {
  if (!inTauri()) return [];
  return invoke<RecentFolder[]>("workspace_recent");
}

/** Drops a folder from the list offered at launch; the folder itself stays. */
export async function forgetWorkspace(path: string): Promise<void> {
  requireBackend();
  return invoke<void>("workspace_forget", { path });
}

// --------------------------------------------------------- the folder index

/**
 * The channel the open folder's index reports on. Pinned on the Rust side by
 * `the_channel_name_is_pinned` in `commands/workspace/workspace_events.rs`.
 */
export const INDEX_EVENT = "workspace-index:event";

/** One report of a sync. `root` is the string `addWorkspace` returned. */
export type IndexEvent = { root: string } & (
  | { kind: "syncStarted" }
  | { kind: "keywordsReady"; indexed: number; unchanged: number; removed: number; skipped: number }
  | { kind: "embeddingProgress"; done: number; total: number }
  | { kind: "syncFinished"; embedded: number; embeddingError: string | null }
  | { kind: "failed"; error: UiError }
);

/** The index as it stands, for a window that was not listening when the sync began. */
export type IndexSnapshot = {
  root: string;
  syncing: boolean;
  embedded: number;
  skipped: number;
  embeddingError: string | null;
};

/** `workspace`'s index — each open folder keeps its own. */
export async function indexStatus(workspace: string): Promise<IndexSnapshot | null> {
  if (!inTauri()) return null;
  return invoke<IndexSnapshot | null>("workspace_index_status", { workspace });
}

/** Every folder's index events: a sync can outlive its folder being open. */
export async function onIndexEvent(handler: (event: IndexEvent) => void): Promise<UnlistenFn> {
  if (!inTauri()) return () => {};
  return listen<IndexEvent>(INDEX_EVENT, ({ payload }) => handler(payload));
}

/** Starts a turn. `messages` is the whole conversation: the transcript is the caller's.
    What it spends is counted under `chatId` (`chatTokens`). */
export async function startChat(
  turnId: string,
  chatId: string,
  messages: LlmMessage[],
  todos: Task[] = [],
  plan: string | null = null,
  /** The folder a new chat was typed in; ignored once the chat is saved or its turn has started. */
  workspace: string | null = null,
  /** Start in the chat's own session directory instead of an open project folder. */
  folderless: boolean = false,
): Promise<Outcome> {
  requireBackend();
  return invoke<Outcome>("chat_start", { turnId, chatId, messages, todos, plan, workspace, folderless });
}

/**
 * Shortens the conversation when it is worth shortening, and returns the
 * shorter one. `null` means "leave yours alone" — the decision is the
 * backend's, including how much to fold. Once a summary is being made, a
 * `historyCompacting` event says so under `turnId` (`onTurnEvent`).
 */
export async function compactHistory(
  messages: LlmMessage[],
  force: boolean,
  turnId: string,
  chatId: string,
  folderless = false,
): Promise<{ history: LlmMessage[]; folded: number } | null> {
  if (!inTauri()) return null;
  return invoke<{ history: LlmMessage[]; folded: number } | null>("chat_compact", {
    messages,
    force,
    turnId,
    folderless,
    chatId,
  });
}

/** Continues a paused turn. `checkpoint` goes back exactly as it arrived. */
export async function resumeChat(
  turnId: string,
  chatId: string,
  checkpoint: Checkpoint,
  decisions: ToolCallDecision[],
  plan: string | null = null,
): Promise<Outcome> {
  requireBackend();
  return invoke<Outcome>("chat_resume", { turnId, chatId, checkpoint, decisions, plan });
}

/** Returns at once; the turn stops at its next checkpoint. Another chat's turn is not its to stop. */
export async function cancelChat(chatId: string): Promise<void> {
  requireBackend();
  return invoke<void>("chat_cancel", { chatId });
}

/**
 * Queues a mid-turn note and returns its id, which is what withdraws it.
 * `shown` is what the transcript shows in place of `text` — a `/` command —
 * and `images` are the pictures attached to it. `turnId` is the turn the note
 * was typed into: a turn starting keeps the notes addressed to it and drops
 * the rest.
 */
export async function steer(
  text: string,
  shown: string | undefined,
  chatId: string,
  images: ImagePart[] = [],
  turnId: string | null = null,
): Promise<string> {
  requireBackend();
  return invoke<string>("chat_steer", { text, shown: shown ?? null, images, chatId, turnId });
}

/** `false` means a round already took it — what is said to the model cannot be unsaid. */
export async function cancelSteer(id: string, chatId: string): Promise<boolean> {
  requireBackend();
  return invoke<boolean>("chat_cancel_steer", { id, chatId });
}

/** "Always allow" from a card of a turn in `chatId`: it holds in that chat's folder only. */
export async function alwaysAllow(tool: string, chatId: string): Promise<void> {
  requireBackend();
  return invoke<void>("approval_always_allow", { tool, chatId });
}

/** The composer's chip: Ask, Auto or Full access for the turns from now on. */
export type ApprovalMode = "ask" | "auto" | "full";

/**
 * Ask, Auto or Full access for the turns from now on; a running turn reads it
 * again at its next decision. Full access belongs to `chatId` in the chat's
 * folder and is remembered nowhere: only picking another mode in that chat, a
 * closed folder or the app ending takes it away — another chat opened beside
 * it does not. Ask and Auto are remembered for `chatId` or for the open folder
 * — whichever Settings says.
 */
export async function setApprovalMode(mode: ApprovalMode, chatId: string | null = null, folderless = false): Promise<void> {
  requireBackend();
  return invoke<void>("approval_set_mode", { mode, chatId, folderless });
}

/** Puts back what was chosen for this chat or folder, and says which mode it is. Asking about a chat leaves another chat's Full access where it was turned on. */
export async function restoreApprovalMode(chatId: string | null, folderless = false): Promise<ApprovalMode> {
  requireBackend();
  return invoke<ApprovalMode>("approval_restore", { chatId, folderless });
}

/** Where Ask/Auto is remembered: each chat its own, or one for the folder. */
export type RememberScope = "chat" | "repository";

export async function getRememberScope(): Promise<RememberScope> {
  requireBackend();
  return invoke<RememberScope>("approval_remember_get");
}

export async function setRememberScope(remember: RememberScope): Promise<void> {
  requireBackend();
  return invoke<void>("approval_remember_set", { remember });
}

/**
 * What the next request will cost, split into the parts that behave
 * differently: compacting shortens `conversation` and nothing else.
 *
 * Mirrors `domain::chat::compaction::ContextUsage`. An estimate, and the one the
 * backend actually decides on — which is the point of asking for it rather
 * than counting characters here.
 */
export type ContextUsage = {
  /** The system prompt but the skills list: the mode, the project's rules. */
  instructions: number;
  /** The skills list, and every skill loaded since. */
  skills: number;
  /** The built-in tools' schemas the mode offers. */
  tools: number;
  /** The running MCP servers' schemas, and what their tools returned. */
  mcp: number;
  /** Everything else the two sides have said — the only part compacting shortens. */
  conversation: number;
  total: number;
  limit: number | null;
  /** The total at which a pass starts happening on its own. */
  compactsAt: number | null;
  /** The total is the provider's own count for the last request plus what was
   * added since, not an estimate from the text — the meter names its source. */
  anchored?: boolean;
};

export async function contextUsage(chatId: string, messages: LlmMessage[], folderless = false): Promise<ContextUsage> {
  requireBackend();
  return invoke<ContextUsage>("chat_context_usage", { chatId, messages, folderless });
}

/** What the agent is allowed to be. Mirrors `domain::chat::conversation_mode::PickedMode`. */
export type ConversationMode = "agent" | "analyst";

/** The modes as the user sees them, in the composer's panel. The values are what `PickedMode` deserializes. */
export const CONVERSATION_MODES: { value: ConversationMode; label: MessageKey; hint: MessageKey }[] = [
  { value: "agent", label: "ui.mode.agent", hint: "ui.mode.agent.detail" },
  { value: "analyst", label: "ui.mode.analyst", hint: "ui.mode.analyst.detail" },
];

/**
 * Chooses the mode for the turns that follow.
 *
 * Told to the backend rather than sent with each turn, because a paused turn
 * is resumed from a checkpoint that predates the chip — and because the mode
 * is enforced there, not here: the window asking nicely for fewer tools would
 * be a rule the model never sees.
 */
export async function setConversationMode(mode: ConversationMode): Promise<void> {
  requireBackend();
  return invoke<void>("chat_set_mode", { mode });
}

/** The mode turns run in now: the one picked last, in any folder. */
export async function getConversationMode(): Promise<ConversationMode> {
  requireBackend();
  return invoke<ConversationMode>("chat_mode");
}

/**
 * Subscribes to one turn's events.
 *
 * The channel is global, so events from another turn arrive here too and are
 * dropped by id. Without that filter two overlapping turns interleave into one
 * message — which is the reason the id is on the wire at all.
 */
export async function onTurnEvent(
  turnId: string,
  handler: (event: TurnEvent) => void,
): Promise<UnlistenFn> {
  if (!inTauri()) return () => {};
  return listen<TurnEvent>(CHAT_TURN_EVENT, ({ payload }) => {
    if (payload.turnId === turnId) handler(payload);
  });
}

/** What the app offers before it starts a turn on its own: which chat, the turn's id, what finished, how many things ended, and the processes and waits themselves. */
export type TurnStarted = { chatId: string; turnId: string; subject: WokenSubject; count: number; processes: ProcessInfo[]; waits: WaitEndedView[] };

/**
 * Subscribes to the turns the app starts on its own — something it left
 * running has finished, and the agent is about to go on with what it was
 * doing.
 *
 * The window that takes one over calls `adoptTurn` with the turn's id; one
 * that does not is not waited for, and the turn runs without it.
 */
export async function onTurnStarted(handler: (started: TurnStarted) => void): Promise<UnlistenFn> {
  if (!inTauri()) return () => {};
  return listen<TurnEvent>(CHAT_TURN_EVENT, ({ payload }) => {
    if (payload.type === "turnStarted") handler({ ...payload.payload, turnId: payload.turnId });
  });
}

/** Takes over a turn the app started on its own, and answers when it ends, pauses or is stopped — as `startChat` does. */
export async function adoptTurn(turnId: string): Promise<Outcome> {
  requireBackend();
  return invoke<Outcome>("chat_adopt_turn", { turnId });
}

/** What a tool call came back with, in any turn. */
export type ToolResultEvent = Extract<TurnEvent, { type: "toolResult" }>["payload"];

/**
 * Subscribes to every turn's tool results — for a view of what a turn
 * changes that knows no turn by id: one is running under the page, in a chat
 * left mounted. The other events on the channel are dropped here.
 */
export async function onAnyToolResult(handler: (result: ToolResultEvent) => void): Promise<UnlistenFn> {
  if (!inTauri()) return () => {};
  return listen<TurnEvent>(CHAT_TURN_EVENT, ({ payload }) => {
    if (payload.type === "toolResult") handler(payload.payload);
  });
}

// ------------------------------------------------------------- previewing

export type FileDiffStats = {
  linesAdded: number;
  linesRemoved: number;
  unifiedDiff: string;
  truncated: boolean;
};

/** What a paused call would do, worked out without doing it. */
export type ToolPreview =
  | { kind: "diff"; path: string; diff: FileDiffStats }
  | { kind: "removes"; path: string; files: number }
  | { kind: "command"; command: string; description?: string | null; cwd: string }
  /** A change to a cluster: where, what becomes of what, and what to know first. */
  | { kind: "change"; place: string; summary: string; notes: string[]; production?: boolean; diffs?: { title: string; diff: FileDiffStats }[] }
  | { kind: "failed"; reason: string }
  | { kind: "nothing" };

/** One round trip for the whole card: it shows every call the round asked for. */
export async function previewCalls(chatId: string, calls: PendingToolCall[]): Promise<ToolPreview[]> {
  if (!inTauri()) return calls.map(() => ({ kind: "nothing" }) as ToolPreview);
  return invoke<ToolPreview[]>("chat_preview", { chatId, calls });
}

// ---------------------------------------------------------------- rewind

/** Mirrors `domain::chat::rewind::FileState`: a file's content at one moment, by hash. */
export type FileState = { kind: "absent" } | { kind: "stored"; hash: string } | { kind: "unstored" };
/** Mirrors `domain::chat::rewind::FileChange`: what one call did to one file. */
export type FileChange = { path: string; before: FileState; after: FileState };
/** Why a file is left as it is — `domain::chat::rewind::Skip`. */
export type RewindSkip = "notKept" | "expired" | "changedBetween" | "changedSince" | "unsafePath" | "writeFailed";
/** One file's part of a rewind — `domain::chat::rewind::FileRewind`. */
export type FileRewind = {
  path: string;
  action: "created" | "modified" | "deleted";
  expected: FileState;
  target: FileState;
  skip: RewindSkip | null;
};

/** What putting `changes` back would do, file by file. Touches nothing. */
export async function rewindPreview(changes: FileChange[], chatId?: string, agentChatId?: string, agentFolderless = false): Promise<FileRewind[]> {
  requireBackend();
  return invoke<FileRewind[]>("rewind_preview", { changes, chatId, agentChatId, agentFolderless: agentFolderless || undefined });
}

/**
 * The message standing for the part of a chat being rewound away from —
 * `messages`, from the rewound one on — told as what was tried. `null` when
 * the summary came back empty. One request to the model.
 */
export async function branchSummary(messages: LlmMessage[], chatId: string): Promise<LlmMessage | null> {
  requireBackend();
  return invoke<LlmMessage | null>("chat_branch_summary", { messages, chatId });
}

/**
 * Puts them back, each file checked again right before it is written: in the
 * agent's open folder, or — `chatId` given — in that Chat-mode chat's own.
 */
export async function rewindApply(changes: FileChange[], chatId?: string, agentChatId?: string, agentFolderless = false): Promise<FileRewind[]> {
  requireBackend();
  return invoke<FileRewind[]>("rewind_apply", { changes, chatId, agentChatId, agentFolderless: agentFolderless || undefined });
}

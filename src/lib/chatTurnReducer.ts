import { t, type MessageKey, type PluralBase } from "./ui/i18n";
import type { ApprovalMode, ChatUsage, Checkpoint, ContextUsage, FileChange, MissCause, Outcome, PendingToolCall, TurnEvent } from "./chat/chat";
import type { ImagePart } from "./chat/images";
import type { McpAnswer, McpQuestion } from "./config/mcp";
import type { ProcessInfo } from "./agents/processes";

// The transcript, assembled from one ordered stream of events.
//
// Pure and free of React on purpose: what a turn looks like is decided here,
// where it can be tested by feeding it events, and the components only render
// what comes out. The block shapes:
// a user bubble, the agent's prose, a list
// of tool items with an expandable detail, and an approval card.

export type ToolStatus = "running" | "done" | "failed";

export type CanvasComment = {
  frame: string;
  selector: string;
  version?: number;
  comment: string;
  number: number;
};

export type Block =
  | {
      kind: "user";
      id: string;
      /** What the user typed, and what the transcript shows. */
      text: string;
      /** What the model was sent instead, when that differs — a `/` command's
          prompt. The transcript shows `/init`, not the page it stands for. */
      sent?: string;
      /** The pictures sent with it. A copy of the history's, saved with the
          chat's blocks: the transcript draws from blocks alone. */
      images?: ImagePart[];
      /** The element of a Prototype chat's page it is about — its selector,
          shown on the bubble; the model was sent its HTML too (`sent`). */
      element?: string;
      canvasComments?: CanvasComment[];
      /** Linked only on successful completion, never to intermediate tool narration. */
      canvasReplyId?: string;
      /** How long the agent worked on this message, in ms — its own time,
          not the time spent waiting on an approval. Saved with the chat. */
      workedMs?: number;
    }
  | { kind: "message"; id: string; round: number; text: string }
  | { kind: "reasoning"; id: string; round: number; text: string }
  | { kind: "steer"; id: string; text: string; images?: ImagePart[] }
  /** Something the app did to the conversation, said out loud. */
  /** `code` and `count` for a notice the window translates; `text` for one the backend wrote out whole, as a recovered turn's. */
  | { kind: "notice"; id: string; text: string; code?: MessageKey | PluralBase; count?: number; params?: Record<string, string | number> }
  /** A pass folding older history into a summary: under way, done, or given up on. */
  | { kind: "compaction"; id: string; status: "running" | "done" | "failed"; folded?: number }
  /** A background process ended — a card under the notice of a turn the app
      started on its own, in the window's transcript (`beginAdopted`) and in
      the record the backend saves when no window took the turn. */
  | { kind: "processEnded"; id: string; process: ProcessInfo }
  /** A Kafka wait ended — the same card, under the same notice. */
  | { kind: "waitEnded"; id: string; wait: WaitEndedView }
  /** A Prototype chat's folder put back to version `from`, now kept as `version`;
      `before` is the version the folder was kept as first, when it had changed. */
  | { kind: "restored"; id: string; from: number; version: number; before: number | null }
  | {
      kind: "tool";
      id: string;
      round: number;
      name: string;
      /** Raw JSON. Turning it into something readable is the renderer's job. */
      arguments: string;
      status: ToolStatus;
      result?: unknown;
      error?: string;
      /** Live output of a running command, appended as it arrives. */
      output: string;
      /** What the call did to files, kept for a rewind — absent when nothing. */
      changes?: FileChange[];
    }
  /** An MCP server asking the user something in the middle of call `call`. */
  | {
      kind: "question";
      id: string;
      round: number;
      call: string;
      server: string;
      question: McpQuestion;
      /** `open` until answered, or left when its call ended. */
      status: "open" | McpAnswer["action"];
    }
  | {
      kind: "approval";
      id: string;
      round: number;
      /** One card per call the round asked for, decided or not. */
      calls: PendingToolCall[];
    };

export type TurnStatus = "idle" | "running" | "awaitingApproval" | "done" | "cancelled";

export type TurnState = {
  blocks: Block[];
  status: TurnStatus;
  /** The mode the turn last said it runs under. Said again, it draws no second line. */
  modeSaid?: ApprovalMode;
  /** The last sequence number applied. Everything at or below it is a replay. */
  lastSeq: number;
  /** Events that arrived early, kept until the gap in front of them is filled. */
  buffered: TurnEvent[];
  usage: ChatUsage | null;
  /** Tokens the turn's requests have spent so far, in and out, every round's summed; a pause does not reset it. */
  spent: number;
  /** What the running turn's next request costs, said before each round; `null` until it says. */
  estimate: ContextUsage | null;
  retrying: { attempt: number; maxAttempts: number; delaySeconds: number } | null;
  /** Set when the turn pauses; sent back verbatim to continue it. */
  checkpoint: Checkpoint | null;
  /** When the agent last started working (ms since the epoch); `null` while it is not. */
  runningSince: number | null;
  /** When the round under way streamed its first token; `null` before it has. */
  streamSince: number | null;
  /** Characters the round under way has streamed: text, reasoning, call arguments. */
  streamChars: number;
  /** The provider's output speed: the last round's tokens per second, and the
      session's tokens, streaming time and characters it averages over. */
  speed: { last: number | null; tokens: number; ms: number; chars: number };
  /** What telling a cache miss needs: the last request's prompt, model and end,
      when the one under way was sent, and whether the provider has ever said
      what it read from its cache — until it has, a zero says nothing. */
  cache: { last: { promptTokens: number; model?: string; endedAt: number } | null; sentAt: number | null; reported: boolean };
};

export const emptyTurn = (): TurnState => ({
  blocks: [],
  status: "idle",
  lastSeq: 0,
  buffered: [],
  usage: null,
  spent: 0,
  estimate: null,
  retrying: null,
  checkpoint: null,
  runningSince: null,
  streamSince: null,
  streamChars: 0,
  speed: { last: null, tokens: 0, ms: 0, chars: 0 },
  cache: { last: null, sentAt: null, reported: false },
});

/**
 * The round under way's speed while it streams, an estimate: the provider
 * counts tokens only at the end. Characters are turned into tokens at the
 * ratio this session's finished rounds had — which follows the model's
 * tokenizer and the language — or a guess before there is one. `null` for
 * the first second, when a few characters say nothing.
 */
export function liveSpeed(state: TurnState, now: number): number | null {
  if (state.streamSince === null || now - state.streamSince < 1000) return null;
  const { chars, tokens } = state.speed;
  const perToken = chars > 0 && tokens > 0 ? chars / tokens : 3.5;
  return (state.streamChars / perToken) * (1000 / (now - state.streamSince));
}

/**
 * The notice a turn the app started on its own opens with. It is also what
 * counts that turn — the place of the question it has none of.
 */
export const WOKEN = "ui.chat.woken";

/** How a Kafka wait ended. Mirrors `domain::pages::kafka::WaitOutcome`. */
export type WaitOutcomeView =
  | { kind: "arrived"; partition: number; offset: number; key: string | null }
  | { kind: "timedOut" }
  | { kind: "failed"; reason: string };

/** A Kafka wait that ended. Mirrors `domain::pages::kafka::WaitEnded`. */
export type WaitEndedView = {
  chat: string;
  id: string;
  topic: string;
  key: string | null;
  seconds: number;
  starting: [number, number][];
  outcome: WaitOutcomeView;
};

/** What finished, as the backend names it in the offer of a turn. */
export type WokenSubject = "helpers" | "processes" | "waits" | "both" | "moved";

/** What a turn nobody asked for says it was woken by. */
export type WokenNotice = {
  subject: WokenSubject;
  count: number;
  /** The processes that ended: a card of each goes under the notice. */
  processes?: ProcessInfo[];
  /** The Kafka waits that ended: a card of each goes under the notice too. */
  waits?: WaitEndedView[];
};

/**
 * The catalog entry of that notice. A name this build does not know — a newer
 * backend — says what it has always said: a helper finished.
 */
export function wokenCode(subject: WokenSubject): MessageKey | PluralBase {
  switch (subject) {
    case "processes":
      return "ui.chat.wokenProcess";
    case "waits":
      return "ui.chat.wokenWait";
    case "both":
      return "ui.chat.wokenMixed";
    case "moved":
      return "ui.chat.wokenWorktree";
    default:
      return WOKEN;
  }
}

/** What opens a turn: the user's question, or the notice of one nobody asked for. */
export function opensTurn(block: Block): boolean {
  return block.kind === "user" || (block.kind === "notice" && WOKEN_NOTICES.includes(block.code as MessageKey | PluralBase));
}

/** Every notice a turn nobody asked for may open with. */
const WOKEN_NOTICES: (MessageKey | PluralBase)[] = [WOKEN, "ui.chat.wokenProcess", "ui.chat.wokenWait", "ui.chat.wokenMixed", "ui.chat.wokenWorktree"];

/**
 * Stops the clock: the time since `runningSince` is added to the message that
 * started the turn. Every way a stretch of work ends goes through here — a
 * pause for approval, the end, a failure.
 */
function stopClock(state: TurnState, now: number): TurnState {
  if (state.runningSince === null) return state;
  const spent = Math.max(0, now - state.runningSince);
  const at = state.blocks.map((b) => b.kind).lastIndexOf("user");
  // A turn the app started on its own was asked for by nobody: its time goes
  // on no message, and on the one before it would be a lie about that one.
  if (state.blocks.map(opensTurn).lastIndexOf(true) !== at) return { ...state, runningSince: null };
  const blocks = state.blocks.map((block, i) =>
    i === at && block.kind === "user" ? { ...block, workedMs: (block.workedMs ?? 0) + spent } : block,
  );
  return { ...state, blocks, runningSince: null };
}

/** The turn ended without an outcome — it failed on the way. */
export function endTurn(state: TurnState, now = Date.now()): TurnState {
  return { ...compactionEnded(stopClock(state, now), null), status: "done" };
}

/**
 * A turn the app started on its own, which this window took over: something
 * it left running has finished, and the agent goes on with its work. No
 * question opens it, so a notice says why the agent is speaking — and that
 * notice takes the question's place in counting the turn, or this answer
 * would join the paragraph the turn before left.
 *
 * `notice` names what finished — a helper, a background process, or both —
 * and how many; each ended process draws its card under the notice, as the
 * plaque and the Terminal tab draw it. The event cursor starts again, as it
 * does for any turn.
 */
export function beginAdopted(state: TurnState, notice: WokenNotice = { subject: "helpers", count: 1 }, now = Date.now()): TurnState {
  const processes = notice.processes ?? [];
  const opened = appendNotice(
    {
      ...state,
      status: "running",
      runningSince: now,
      lastSeq: 0,
      buffered: [],
      estimate: null,
      spent: 0,
    },
    {
      code: wokenCode(notice.subject),
      count: notice.count,
      // One process is named by its number in the line, as the plaque does.
      ...(processes.length === 1 ? { params: { process: processes[0].id } } : {}),
    },
  );
  // What the turn was told about, under the line that says why it spoke.
  const from = opened.blocks.length;
  const waits = notice.waits ?? [];
  return {
    ...opened,
    blocks: [
      ...opened.blocks,
      ...processes.map((process, at) => ({ kind: "processEnded" as const, id: `ended:${from + at}`, process })),
      ...waits.map((wait, at) => ({ kind: "waitEnded" as const, id: `waited:${from + processes.length + at}`, wait })),
    ],
  };
}

/** A summary of the older history has been asked for: a card, under way. */
export function compactionStarted(state: TurnState): TurnState {
  return {
    ...state,
    blocks: [...state.blocks, { kind: "compaction", id: `compaction:${state.blocks.length}`, status: "running" }],
  };
}

/**
 * How the pass under way ended: `folded` messages summarized, or `null` —
 * it gave up (no summary came back, the request failed, the turn ended).
 *
 * With no card under way, a pass that folded something still gets one — its
 * start may never have been seen — and one that did not is nothing to show.
 */
export function compactionEnded(state: TurnState, end: { folded: number } | null): TurnState {
  // A shorter history is a new prompt: its first request is not a miss.
  if (end) state = { ...state, cache: { ...state.cache, last: null } };
  const at = state.blocks.map((b) => b.kind === "compaction" && b.status === "running").lastIndexOf(true);
  if (at < 0) {
    if (!end) return state;
    return {
      ...state,
      blocks: [...state.blocks, { kind: "compaction", id: `compaction:${state.blocks.length}`, status: "done", folded: end.folded }],
    };
  }
  const blocks = state.blocks.map((block, i) =>
    i === at && block.kind === "compaction"
      ? { ...block, status: end ? ("done" as const) : ("failed" as const), folded: end?.folded }
      : block,
  );
  return { ...state, blocks };
}

/** `sent` is what the model gets when it is not `text` — see the user block. */
export function appendUserMessage(
  state: TurnState,
  text: string,
  now = Date.now(),
  sent?: string,
  images: ImagePart[] = [],
  element?: string,
  canvasComments?: CanvasComment[],
): TurnState {
  return {
    ...state,
    status: "running",
    runningSince: now,
    // A fresh turn numbers its events from one again — `seq` is a cursor
    // within a turn, not within the conversation. Carrying the previous
    // turn's cursor over would make every event of this one look like a
    // replay, and the answer would never appear.
    lastSeq: 0,
    buffered: [],
    // The last turn's figure; the window's own, read as this one starts, is newer.
    estimate: null,
    spent: 0,
    blocks: [
      ...state.blocks,
      {
        kind: "user",
        id: `user:${state.blocks.length}`,
        text,
        ...(sent !== undefined && sent !== text && { sent }),
        ...(images.length > 0 && { images }),
        ...(element && { element }),
        ...(canvasComments?.length && { canvasComments }),
      },
    ],
  };
}

/**
 * What a notice says: a code with its parameters — drawn again whenever the
 * window redraws, in the language it has then — or a text written out whole,
 * for the few whose words are put together from parts (`rewoundNotice`).
 */
export type Notice = string | { code: MessageKey | PluralBase; params?: Record<string, string | number>; count?: number };

/** Says what the app did, in the place where it happened. */
export function appendNotice(state: TurnState, notice: Notice): TurnState {
  const said =
    typeof notice === "string"
      ? { text: notice }
      : { text: t(notice.code, { ...notice.params, ...(notice.count !== undefined ? { count: notice.count } : {}) }), ...notice };
  return {
    ...state,
    blocks: [...state.blocks, { kind: "notice", id: `notice:${state.blocks.length}`, ...said }],
  };
}

/** A restore of a Prototype chat's folder, said where it happened. */
export function appendRestored(state: TurnState, restored: { from: number; version: number; before: number | null }): TurnState {
  return {
    ...state,
    blocks: [...state.blocks, { kind: "restored", id: `restored:${state.blocks.length}`, ...restored }],
  };
}

/** What a hook did, in the words of what it changed. */
function hookNotice({ event, message, blocked }: { event: string; message: string; blocked: boolean }): Notice {
  const params = { event, message };
  if (!blocked) return { code: "ui.hooks.ran", params };
  switch (event) {
    case "PreToolUse":
      return { code: "ui.hooks.refused", params };
    case "PostToolUse":
      return { code: "ui.hooks.after", params };
    case "Stop":
      return { code: "ui.hooks.stop", params };
    default:
      return { code: "ui.hooks.other", params };
  }
}

/** Old records kept a command's whole live output; the stream now caps it.
    A reopened flood costs what a fresh one does: a head and a tail. The
    settled result is the authoritative text anyway — this is what a command
    moved to the background, and a helper's steps, are read from. */
const OUTPUT_HEAD = 10_000;
const OUTPUT_TAIL = 20_000;

function fitOutput(block: Block): Block {
  if (block.kind !== "tool" || block.output.length <= OUTPUT_HEAD + OUTPUT_TAIL) return block;
  return { ...block, output: `${block.output.slice(0, OUTPUT_HEAD)}\n…\n${block.output.slice(-OUTPUT_TAIL)}` };
}

/** A conversation reopened from disk: its transcript, and nothing in flight.
    A card left in the record is not in flight either — the question was the
    old window's, and it is drawn again only with a checkpoint to answer it
    (`PausedCard`). */
export function restoredTurn(blocks: Block[]): TurnState {
  return { ...emptyTurn(), blocks: blocks.filter((block) => block.kind !== "approval").map(fitOutput), status: "done" };
}

/**
 * Applies one event, in order.
 *
 * Three things can go wrong with a stream that crosses a process boundary, and
 * all three are handled here rather than by whoever renders it: an event can
 * arrive twice (dropped), early (buffered until its predecessor lands), or —
 * for command output alone — with no sequence number at all.
 *
 * That last one is not an oversight: command output is written from the
 * runner's reader threads, where the turn's cursor does not exist. It belongs
 * to the call named in its payload and is ordered against nothing. An MCP
 * server's question is sent from inside its call too, and is keyed by its id.
 *
 * `model` is the one the turn runs on, for saying a cache miss came with a switch.
 */
export function acceptEvent(state: TurnState, event: TurnEvent, now = Date.now(), model?: string): TurnState {
  if (event.type === "commandOutput" || event.type === "mcpQuestion" || event.type === "mcpQuestionClosed") {
    return applyEvent(state, event, now, model);
  }

  if (event.seq <= state.lastSeq) return state;
  if (event.seq > state.lastSeq + 1) {
    return { ...state, buffered: [...state.buffered, event] };
  }

  let next = applyEvent({ ...state, lastSeq: event.seq }, event, now, model);

  // The gap is filled; anything that was waiting on it may now apply, in order.
  let progressed = true;
  while (progressed) {
    progressed = false;
    const ready = next.buffered.find((e) => e.seq === next.lastSeq + 1);
    if (ready) {
      next = applyEvent(
        { ...next, lastSeq: ready.seq, buffered: next.buffered.filter((e) => e !== ready) },
        ready,
        now,
        model,
      );
      progressed = true;
    }
  }
  return next;
}

/** What the turn's own outcome adds: the pause, or the end. */
export function acceptOutcome(state: TurnState, outcome: Outcome, now = Date.now()): TurnState {
  state = stopClock(state, now);
  if (outcome.status === "pendingApproval") {
    const checkpoint = outcome.value;
    return {
      ...state,
      status: "awaitingApproval",
      checkpoint,
      // The stream is where the pause left it. In the window that saw the turn
      // run this is already true — and in one that only now draws the card it
      // is the checkpoint's count that says so, or the resume's first event
      // (numbered on from there) waits in `buffered` for a predecessor that
      // will never come.
      lastSeq: Math.max(state.lastSeq, checkpoint.eventSeq),
      blocks: [
        ...state.blocks,
        {
          kind: "approval",
          id: `approval:${checkpoint.round}`,
          round: checkpoint.round,
          calls: checkpoint.calls,
        },
      ],
    };
  }
  const ended: TurnState = {
    ...compactionEnded(state, null),
    status: outcome.status === "cancelled" ? "cancelled" : "done",
    checkpoint: null,
    retrying: null,
  };
  const rounds = outcome.value.limitReached;
  if (rounds) return appendNotice(ended, { code: "ui.chat.stopped_at_limit", count: rounds });
  if (outcome.status !== "done" || !outcome.value.text) return ended;
  const start = ended.blocks.map(opensTurn).lastIndexOf(true);
  const user = ended.blocks[start];
  if (user?.kind === "user" && user.canvasComments?.length) {
    for (let i = ended.blocks.length - 1; i > start; i--) {
      const block = ended.blocks[i];
      if (block.kind === "tool") break;
      if (block.kind === "message") {
        if (block.text === outcome.value.text) return replace(ended, user, { ...user, canvasReplyId: block.id });
        break;
      }
    }
  }
  return ended;
}

/** Removes the pause once it has been answered, so the card does not linger. */
export function clearApproval(state: TurnState, now = Date.now()): TurnState {
  return {
    ...state,
    status: "running",
    runningSince: now,
    checkpoint: null,
    blocks: state.blocks.filter((block) => block.kind !== "approval"),
  };
}

/**
 * Times the round's streaming, from its first token to its usage: time spent
 * on the prompt before the first token is the provider reading, not sending.
 */
function timeStream(state: TurnState, event: TurnEvent, now: number): TurnState {
  switch (event.type) {
    case "roundStarted":
      return { ...state, streamSince: null, streamChars: 0 };
    case "delta":
    case "reasoning":
      return streamed(state, event.payload.delta.length, now);
    case "toolCallDelta":
      return streamed(state, event.payload.arguments.length, now);
    case "contextUsage": {
      const ms = state.streamSince === null ? 0 : now - state.streamSince;
      const tokens = event.payload.completionTokens;
      const ended = { ...state, streamSince: null, streamChars: 0 };
      // An answer that arrived in one piece has no streaming time to divide by.
      if (ms < 250 || tokens <= 0) return ended;
      const { speed } = state;
      return {
        ...ended,
        speed: {
          last: (tokens * 1000) / ms,
          tokens: speed.tokens + tokens,
          ms: speed.ms + ms,
          chars: speed.chars + state.streamChars,
        },
      };
    }
    default:
      return state;
  }
}

function streamed(state: TurnState, chars: number, now: number): TurnState {
  return { ...state, streamSince: state.streamSince ?? now, streamChars: state.streamChars + chars };
}

function applyEvent(state: TurnState, event: TurnEvent, now: number, model?: string): TurnState {
  state = timeStream(state, event, now);
  switch (event.type) {
    case "approvalMode":
      // The turn runs without asking, and its transcript says so. A resumed
      // pass says it again: the same mode is not a second line.
      if (state.modeSaid === event.payload.mode) return state;
      return {
        ...appendNotice(state, { code: event.payload.mode === "full" ? "ui.chat.turn_full" : "ui.chat.turn_auto" }),
        modeSaid: event.payload.mode,
      };

    case "roundStarted":
      // Nothing to add — but the next prose must not join the previous round's
      // paragraph, so a fresh block is opened by `appendText` keying on the
      // round. Stated as an event rather than inferred, because a round that
      // ended in prose and was followed by another had its two answers
      // concatenated mid-sentence, permanently.
      // When it was sent, too: a cache miss counts the pause before it.
      return { ...state, retrying: null, cache: { ...state.cache, sentAt: now } };

    case "delta":
      return appendText(state, "message", event.round, event.payload.delta);

    case "reasoning":
      return appendText(state, "reasoning", event.round, event.payload.delta);

    case "roundCompleted":
      // The authoritative text, replacing whatever the deltas built: a delta
      // lost on the way here is permanent once the transcript is saved.
      return setText(state, "message", event.round, event.payload.text);

    case "historyCompacting":
      return compactionStarted(state);

    case "historyCompacted":
      // The transcript keeps every message; it is the model's copy that got
      // shorter. Saying so is the whole point — history that disappears on
      // its own looks like the agent forgetting for no reason.
      return compactionEnded(state, { folded: event.payload.folded });

    case "hookFeedback":
      return appendNotice(state, hookNotice(event.payload));

    case "loopReminded":
      // The model was told it is going round in circles; the reader sees why
      // the next round changes course, or why it should have.
      return appendNotice(state, {
        code: event.payload.failing ? "ui.chat.loop_failing" : "ui.chat.loop_repeating",
        params: { tool: event.payload.tool },
      });

    case "steeringApplied":
      return {
        ...state,
        blocks: [
          ...state.blocks,
          {
            kind: "steer",
            id: `steer:${event.payload.id}`,
            text: event.payload.text,
            ...(event.payload.images?.length ? { images: event.payload.images } : {}),
          },
        ],
      };

    // A delta carries what is new; the call itself, the whole arguments.
    case "toolCallDelta":
    case "toolCall":
      return upsertTool(state, event.round, event.payload.id, (block) => ({
        ...block,
        name: event.payload.name || block.name,
        arguments: event.type === "toolCallDelta" ? block.arguments + event.payload.arguments : event.payload.arguments,
      }));

    case "toolResult":
      return upsertTool(state, event.round, event.payload.id, (block) => ({
        ...block,
        status: event.payload.error ? "failed" : "done",
        result: event.payload.result ?? undefined,
        error: event.payload.error ?? undefined,
        ...(event.payload.changes?.length ? { changes: event.payload.changes } : {}),
      }));

    case "commandOutput":
      return upsertTool(state, event.round, event.payload.id, (block) => ({
        ...block,
        output: block.output + event.payload.chunk,
      }));

    case "mcpQuestion": {
      const { id, call, server, question } = event.payload;
      if (state.blocks.some((block) => block.kind === "question" && block.id === id)) return state;
      return { ...state, blocks: [...state.blocks, { kind: "question", id, round: event.round, call, server, question, status: "open" }] };
    }

    case "mcpQuestionClosed":
      return {
        ...state,
        blocks: state.blocks.map((block) =>
          block.kind === "question" && block.id === event.payload.id ? { ...block, status: event.payload.action } : block,
        ),
      };

    case "contextUsage": {
      const { promptTokens, cachedTokens = 0 } = event.payload;
      const miss = cacheMiss(state.cache, event.payload, model, event.payload.cause);
      const next = {
        ...state,
        usage: event.payload,
        spent: state.spent + promptTokens + event.payload.completionTokens,
        cache: { last: { promptTokens, model, endedAt: now }, sentAt: null, reported: state.cache.reported || cachedTokens > 0 },
      };
      return miss ? appendNotice(next, miss) : next;
    }

    case "contextEstimate":
      return { ...state, estimate: event.payload };

    case "retrying":
      return { ...state, retrying: event.payload };

    default:
      return state;
  }
}

/** Idle longer than this, a provider's prompt cache has likely expired — Anthropic's lives five minutes. */
const CACHE_TTL_MS = 5 * 60_000;
/** A smaller miss is not worth a line in the transcript. */
const MISS_WORTH_SAYING = 20_000;

/**
 * Says so when a request paid full price for a prompt the last one had already
 * sent — the part both shared, less what came from the cache. The cause is
 * named only when it was seen: a model switch, or a pause past the cache's
 * life. A provider that never reported its cache is not judged by a zero.
 */
function cacheMiss(cache: TurnState["cache"], usage: ChatUsage, model?: string, cause?: MissCause): Notice | null {
  const cached = usage.cachedTokens ?? 0;
  if (!cache.last || !(cache.reported || cached > 0)) return null;
  const missed = Math.min(cache.last.promptTokens, usage.promptTokens) - cached;
  if (missed < MISS_WORTH_SAYING) return null;
  const idle = (cache.sentAt ?? cache.last.endedAt) - cache.last.endedAt;
  // What the window saw itself comes first — a model switch, a long pause;
  // the backend's marker names the rest, down to "nothing changed on our
  // side", which is the provider losing the cache. The cause is part of the
  // code, not a fragment built here: a notice is drawn again in the language
  // the window has then, and a translated fragment would freeze in the old one.
  const tokens = Math.round(missed / 1000);
  const said = (code: MessageKey, params: Record<string, number> = {}): Notice => ({ code, params: { tokens, ...params } });
  if (model !== cache.last.model) return said("ui.turn.cache_miss_model");
  if (idle >= CACHE_TTL_MS) return said("ui.turn.cache_miss_idle", { minutes: Math.round(idle / 60_000) });
  if (cause) {
    switch (cause.kind) {
      case "system":
        return said("ui.turn.cache_miss_system");
      case "tools":
        return said("ui.turn.cache_miss_tools");
      case "history":
        return said("ui.turn.cache_miss_history", { from: cause.from + 1, of: cause.of });
      case "unchanged":
        return said("ui.turn.cache_miss_unchanged");
    }
  }
  return said("ui.turn.cache_miss");
}

function appendText(
  state: TurnState,
  kind: "message" | "reasoning",
  round: number,
  delta: string,
): TurnState {
  const id = textId(state, kind, round);
  const existing = blockWithId(state, id);
  if (!existing) {
    return { ...state, blocks: [...state.blocks, { kind, id, round, text: delta }] };
  }
  return replace(state, existing, { ...existing, text: existing.text + delta });
}

function setText(
  state: TurnState,
  kind: "message" | "reasoning",
  round: number,
  text: string,
): TurnState {
  const id = textId(state, kind, round);
  const existing = blockWithId(state, id);
  // A round that only called tools says nothing, and an empty block would draw
  // an empty paragraph in the transcript.
  if (!existing) {
    if (!text) return state;
    return { ...state, blocks: [...state.blocks, { kind, id, round, text }] };
  }
  return replace(state, existing, { ...existing, text });
}

/**
 * Where this round's prose goes — a round of *this* turn.
 *
 * Rounds are numbered from one inside every turn, so "the message block of
 * round 1" names one block per question asked. Without the turn in the key,
 * the second question's first answer was appended to the first question's
 * paragraph, halfway up the transcript. The turn is counted rather than
 * stored: a conversation has had exactly as many turns as it has questions in
 * it, including the ones restored from disk.
 */
function textId(state: TurnState, kind: "message" | "reasoning", round: number) {
  const turn = state.blocks.filter(opensTurn).length;
  return `turn:${turn}:round:${round}:${kind}`;
}

function blockWithId(state: TurnState, id: string) {
  return state.blocks.find(
    (block): block is Extract<Block, { kind: "message" | "reasoning" }> =>
      (block.kind === "message" || block.kind === "reasoning") && block.id === id,
  );
}

/**
 * Tool blocks are addressed by the model's own call id, so a result applies to
 * the call it answers however many other calls and rounds happen in between.
 */
function upsertTool(
  state: TurnState,
  round: number,
  id: string,
  update: (block: Extract<Block, { kind: "tool" }>) => Extract<Block, { kind: "tool" }>,
): TurnState {
  const existing = state.blocks.find(
    (block): block is Extract<Block, { kind: "tool" }> => block.kind === "tool" && block.id === id,
  );
  if (!existing) {
    const fresh: Extract<Block, { kind: "tool" }> = {
      kind: "tool",
      id,
      round,
      name: "",
      arguments: "",
      status: "running",
      output: "",
    };
    return { ...state, blocks: [...state.blocks, update(fresh)] };
  }
  return replace(state, existing, update(existing));
}

function replace(state: TurnState, before: Block, after: Block): TurnState {
  return {
    ...state,
    blocks: state.blocks.map((block) => (block === before ? after : block)),
  };
}

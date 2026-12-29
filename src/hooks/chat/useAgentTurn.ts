import { useCallback, useEffect, useMemo, useReducer, useRef } from "react";
import { dropOpen, writtenChecklist, writtenPlan } from "../../lib/chat/plan";
import { branchAt, branchPoints } from "../../lib/branch";
import { changesFrom, rewoundNotice } from "../../lib/rewind";
import {
  adoptTurn,
  alwaysAllow,
  asTurnFailure,
  branchSummary,
  cancelChat,
  cancelSteer,
  compactHistory,
  contextUsage,
  type ContextUsage,
  type FileRewind,
  type LlmMessage,
  onTurnEvent,
  onTurnStarted,
  resumeChat,
  rewindApply,
  rewindPreview,
  startChat,
  steer as steerCommand,
  type Task,
  type ToolCallDecision,
  type TurnEvent,
  type TurnFailure,
} from "../../lib/chat/chat";
import type { ImagePart } from "../../lib/chat/images";
import type { AgentPrompt } from "../../lib/settings/settings";
import type { WokenNotice } from "../../lib/chatTurnReducer";
import { answerMcpQuestion, type McpAnswer } from "../../lib/config/mcp";
import { useChatTokens, useSubagentTokens } from "./useChatTokens";
import { generateChatTitle, journalBlocks, loadChat, logNextPrompt, nextPromptSent, saveChat, setChatModel, type ChatModel, type ChatRecord, type PausedCard } from "../../lib/chat/savedChats";
import { modelIdentity, type ModelChoice } from "../settings/useLlmSettings";
import {
  acceptEvent,
  acceptOutcome,
  appendNotice,
  appendUserMessage,
  beginAdopted,
  clearApproval,
  compactionEnded,
  compactionStarted,
  endTurn,
  emptyTurn,
  restoredTurn,
  type TurnState,
} from "../../lib/chatTurnReducer";
import type { ChatActivity } from "../../types";
import { errorText, isUiError } from "../../lib/ui/i18n";

// Every open conversation has its own session. The active one is drawn; the
// others keep their subscriptions, histories and queues, and save themselves.
// The backend remains stateless between turns: each start gets its session's
// whole history, each resume its own checkpoint.

/** A message waiting for the running turn to end, to be sent as the next one. */
export type Queued = { id: number; text: string; images?: ImagePart[] };

/** A note typed into the running turn, until a round of it reads the note. */
export type Steered = { id: string; text: string; images?: ImagePart[]; withdrawing?: boolean };

type Session = {
  key: string;
  /** Advances only when a local send enters the transcript or pending notes. */
  sendRevision: number;
  chatId: string | null;
  turn: TurnState;
  error: string | null;
  /** The turn failed — the one thing that hands the queue back as stopped;
      an error of an operation (a refused note, a save) is not it. */
  turnFailed: boolean;
  context: ContextUsage | null;
  contextRequest: number;
  /** Whether `context` has been read for this session at all — until then the Overview draws a placeholder. */
  contextRead: boolean;
  history: LlmMessage[];
  todos: Task[];
  plan: string | null;
  turnStart: number;
  unsaved: boolean;
  turnId: number;
  /** The id of the turn running now — what a note typed into it is addressed
      to; `null` between turns. An adopted turn goes under the backend's id. */
  currentTurn: string | null;
  branchedFrom: string | null;
  draft: { text: string; seq: number; images?: ImagePart[] } | null;
  compacting: boolean;
  queued: Queued[];
  queueSeq: number;
  sentNotes: Steered[];
  /** The notes whose take-back is on its way: the row waits, a second press waits with it. */
  withdrawing: Set<string>;
  lastTurn: { id: string; user: string } | null;
  journaled: Promise<string | null> | null;
  subscribed: (() => void) | null;
  /**
   * Events that arrived but are not applied yet: a stream sends a delta per
   * token, and each one drawn on its own is a frame spent on a word. They are
   * applied once a frame, in the order they came — `acceptEvent` keeps its own
   * buffer for the gaps, which batching does not touch.
   */
  pending: { event: TurnEvent; now: number; id: string; model?: string }[];
  /** The frame asked for, and the timer that stands in for one in a window that draws none. */
  frame: number | null;
  timer: ReturnType<typeof setTimeout> | null;
  /** Serialized saves and title writes that must settle before this chat can be deleted. */
  writes: Set<Promise<unknown>>;
  writeTail: Promise<unknown>;
  /** Finished while another chat was on screen; cleared when this one opens. */
  finished: boolean;
  /**
   * The folder a new chat's first message was typed in, sent with its first
   * start and saves: the backend's active folder may already be the next one
   * while a folder opens. Unused once the chat is saved — its record says.
   */
  folder: string | null;
  /** Works in its own session directory instead of a project folder. Fixed
      when the first turn starts (or picked on a draft); never moves a started
      chat between project and folderless. */
  folderless: boolean;
  /** The provider and model this chat speaks with — its own pin; `null` until
   * the first save stamps it, and for chats saved before pins existed. */
  chatModel: ChatModel | null;
  /**
   * The turn of a card the backend handed to this window after the one that
   * asked went away. Its resume goes on writing that turn's journal, and its
   * save folds that turn: a fresh id would journal the history twice.
   */
  pausedTurnId: string | null;
  /**
   * The agent went on with this chat on its own, and this window has not seen
   * it: what it holds is older than the record. The backend refuses its starts
   * and saves until the chat is opened again — and then it is read afresh.
   */
  stale: boolean;
  /** Its tab closed while it was on screen: it goes when the next chat lands. */
  dropping: boolean;
};

/** What keeps a closed tab's session: a turn in flight, an unwritten save,
    words for the box — a draft, a queue, notes the turn never read. */
const inFlight = (session: Session) =>
  session.turn.status === "running" ||
  session.turn.status === "awaitingApproval" ||
  session.compacting ||
  session.unsaved ||
  session.writes.size > 0 ||
  session.draft !== null ||
  session.queued.length > 0 ||
  session.sentNotes.length > 0;

/** Whether a refusal says the agent went on with this chat on its own. */
const isChanged = (e: unknown) => isUiError(e) && e.code === "turn.changed";

const fresh = (key: string = crypto.randomUUID()): Session => ({
  key,
  sendRevision: 0,
  chatId: null,
  turn: emptyTurn(),
  error: null,
  turnFailed: false,
  context: null,
  contextRequest: 0,
  contextRead: false,
  history: [],
  todos: [],
  plan: null,
  turnStart: 0,
  unsaved: false,
  turnId: 0,
  currentTurn: null,
  branchedFrom: null,
  draft: null,
  compacting: false,
  queued: [],
  queueSeq: 0,
  sentNotes: [],
  withdrawing: new Set(),
  lastTurn: null,
  journaled: null,
  subscribed: null,
  pending: [],
  frame: null,
  timer: null,
  writes: new Set(),
  writeTail: Promise.resolve(),
  finished: false,
  folder: null,
  folderless: false,
  chatModel: null,
  pausedTurnId: null,
  stale: false,
  dropping: false,
});

const restored = (record: ChatRecord, paused?: PausedCard | null): Session => {
  const session: Session = {
    ...fresh(record.id),
    chatId: record.id,
    turn: restoredTurn(record.blocks),
    history: record.messages,
    todos: record.todos,
    plan: record.plan ?? null,
    branchedFrom: record.branchedFrom ?? null,
    chatModel: record.model ?? null,
  };
  if (paused) {
    // The window that asked is gone and the backend kept the question: the
    // card is drawn again over the transcript of the turn it belongs to, and
    // the answer goes on writing that turn. Its work is not in the record
    // yet, so the save that ends it must come.
    //
    // `from` counts the blocks the window draws — the record's, a card among
    // them aside — so the slice begins at it as it is.
    session.turnStart = paused.from;
    session.pausedTurnId = paused.turnId;
    session.unsaved = true;
    session.turn = acceptOutcome(session.turn, { status: "pendingApproval", value: paused.checkpoint });
  }
  return session;
};

// Turn ids on the one global event channel, counted per chat key rather than
// per hook instance. Grows by an entry per chat touched in a window's run —
// small, and a window's life is bounded.
const turnCounts = new Map<string, number>();
// How long a queued event waits for a frame before a timer draws it: a window
// that draws none — hidden, minimised — must not hold the answer's last word.
const FRAME_FALLBACK_MS = 250;

export function useAgentTurn({
  choice = null,
  agentPrompt = "variant-1",
  providerModels = {},
  folder = null,
  folderless = false,
  folderlessIds = [],
  onSaved,
  onGiveBack,
  spentShown = false,
}: {
  /** The folder the window shows — where a new chat's message is typed. */
  folder?: string | null;
  /** Whether a new draft is folderless even with a project folder open. */
  folderless?: boolean;
  /** Ids listed in the sidebar's folderless section: an opened one of these
   * keeps `session.folderless` true from the moment it opens. */
  folderlessIds?: readonly string[];
  /** The global model choice — its pair is what the first save stamps a new
   * chat with, and its provider answers when the chat has no pin yet. */
  choice?: ModelChoice | null;
  agentPrompt?: AgentPrompt;
  /** Each provider's own model pin (auto resolved), for the cache-miss hint. */
  providerModels?: Record<string, string | null>;
  onSaved?: () => void;
  /** Queued text that will not be sent after all, for the composer to take back —
      and the pictures a withdrawn note carried, which go back with it. */
  onGiveBack?: (text: string, images?: ImagePart[]) => void;
  /** The session's total is read only while something shows it — the Overview. */
  spentShown?: boolean;
} = {}) {
  const sessions = useRef(new Map<string, Session>());
  const active = useRef<Session>(null as unknown as Session);
  if (sessions.current.size === 0) {
    active.current = fresh();
    sessions.current.set(active.current.key, active.current);
  }
  const [revision, redraw] = useReducer((n: number) => n + 1, 0);
  const [spentTick, spentChanged] = useReducer((n: number) => n + 1, 0);
  const savedRef = useRef(onSaved);
  savedRef.current = onSaved;
  const giveBackRef = useRef(onGiveBack);
  giveBackRef.current = onGiveBack;
  const choiceRef = useRef(choice);
  choiceRef.current = choice;
  const providerModelsRef = useRef(providerModels);
  providerModelsRef.current = providerModels;
  const folderRef = useRef(folder);
  folderRef.current = folder;
  const folderlessRef = useRef(folderless);
  folderlessRef.current = folderless;
  const folderlessIdsRef = useRef(folderlessIds);
  folderlessIdsRef.current = folderlessIds;

  // Background deltas need no render of the chat on screen. A status change
  // does: it is what the sidebar's per-chat indicator is derived from.
  const changed = useCallback((session: Session, force = false) => {
    if (force || session === active.current) redraw();
  }, []);
  /** A message that did not reach the turn comes back to its own chat: the box
      on screen, or that chat's draft until it opens again. The words join what
      the draft already holds; the pictures come along. */
  const handBack = useCallback((session: Session, text: string, images: ImagePart[]) => {
    if (session === active.current) {
      giveBackRef.current?.(text, images);
      return;
    }
    const draft = session.draft;
    const joined = draft && draft.text.trim() ? `${draft.text.trimEnd()}\n\n${text}` : text;
    const pictures = [...(draft?.images ?? []), ...images];
    session.draft = { text: joined, seq: (draft?.seq ?? 0) + 1, ...(pictures.length > 0 && { images: pictures }) };
  }, []);
  /** Notes of a turn that is over go back to their chat before a new turn takes
      its place: the backend drops them when that turn starts, so a row still
      listed would be taken for one of the new turn — and a take-back would
      be answered `false` and lose the message. */
  const handBackEnded = useCallback(
    (session: Session) => {
      for (const note of session.sentNotes) handBack(session, note.text, note.images ?? []);
      session.sentNotes = [];
      session.withdrawing.clear();
    },
    [handBack],
  );
  const trackWrite = useCallback((session: Session, write: (snapshot: Session) => Promise<unknown>) => {
    const snapshot = { ...session };
    const queued = session.writes.size === 0 ? write(snapshot) : session.writeTail.then(() => write(snapshot));
    session.writeTail = queued.then(
      () => undefined,
      () => undefined,
    );
    session.writes.add(queued);
    void queued.then(
      () => session.writes.delete(queued),
      () => session.writes.delete(queued),
    );
    return queued;
  }, []);
  const setTurn = useCallback(
    (session: Session, update: (state: TurnState) => TurnState) => {
      const before = session.turn.status;
      session.turn = update(session.turn);
      if (session.turn.status === "running" || session.turn.status === "awaitingApproval") session.finished = false;
      const ended = before === "running" || before === "awaitingApproval";
      if (ended && (session.turn.status === "done" || session.turn.status === "cancelled") && session !== active.current) {
        session.finished = true;
      }
      changed(session, before !== session.turn.status);
    },
    [changed],
  );

  /** Applies what arrived since the last frame: one redraw for a burst of
      deltas, in the order they came. */
  const flush = useCallback(
    (session: Session) => {
      if (session.frame !== null) cancelAnimationFrame(session.frame);
      if (session.timer !== null) clearTimeout(session.timer);
      session.frame = null;
      session.timer = null;
      const batch = session.pending;
      if (batch.length === 0) return;
      session.pending = [];
      setTurn(session, (state) => batch.reduce((next, one) => acceptEvent(next, one.event, one.now, one.model), state));
      // The transcript so far, journaled once a round: a crash keeps what
      // the window drew, as the loop keeps what the model said. Queued
      // with the saves, so the turn's last save folds it, never races it.
      if (batch.some((one) => one.event.type === "roundCompleted")) {
        const { id } = batch[0];
        trackWrite(session, (snapshot) => {
          const blocks = snapshot.turn.blocks.slice(snapshot.turnStart);
          return journalBlocks(
            snapshot.key,
            id,
            blocks,
            writtenChecklist(blocks) ?? snapshot.todos,
            writtenPlan(blocks) ?? snapshot.plan,
            // Where the turn's slice joins the saved transcript: the
            // blocks before it are the record's, spliced back on recovery.
            snapshot.turnStart,
          ).catch(() => {});
        });
      }
    },
    [setTurn, trackWrite],
  );

  useEffect(
    () => () => {
      for (const session of sessions.current.values()) {
        // A delta still queued is drawn before the window goes: the frame it
        // was waiting for will not come.
        flush(session);
        session.subscribed?.();
      }
    },
    [flush],
  );

  const listen = useCallback(
    async (session: Session, id: string) => {
      session.subscribed?.();
      session.subscribed = await onTurnEvent(id, (event) => {
        // Stamped on arrival: the updater may run renders later, and the speed is timed from these.
        session.pending.push({
          event,
          now: Date.now(),
          id,
          // Which model the request was sent under, as it stood on arrival: a
          // pin that moves before the frame must not relabel this answer.
          model: modelIdentity(session.chatModel, choiceRef.current, providerModelsRef.current),
        });
        if (session.frame !== null) return;
        session.frame = requestAnimationFrame(() => flush(session));
        // A window that draws no frames — hidden, minimised — still needs its last delta.
        session.timer = setTimeout(() => flush(session), FRAME_FALLBACK_MS);
      });
    },
    [flush],
  );
  const stop = useCallback(
    (session: Session) => {
      // A delta still queued is the answer's last word, not noise.
      flush(session);
      session.subscribed?.();
      session.subscribed = null;
    },
    [flush],
  );

  const finish = useCallback(
    (session: Session, outcome: Awaited<ReturnType<typeof startChat>>) => {
      // What the stream said before the outcome said more: the text of the
      // last round is the outcome's, but a notice or a call of the same burst
      // would otherwise land after the turn had ended.
      flush(session);
      setTurn(session, (state) => acceptOutcome(state, outcome));
      if (outcome.status !== "pendingApproval") {
        session.currentTurn = null;
        session.todos = outcome.value.todos;
        // The turn's own history, calls and results included: the next
        // message is sent with what the model read, not only what it answered.
        session.history = outcome.value.history;
        stop(session);
      }
    },
    [flush, setTurn, stop],
  );

  /** A turn that failed: its work is kept when it hands any back — the
      history as of the last completed round, the checklist and plan — and
      saved as a finished turn is, so the next message is sent with it. */
  const fail = useCallback(
    (session: Session, failure: TurnFailure) => {
      if (failure.recovery) {
        session.history = failure.recovery.history;
        session.todos = failure.recovery.todos;
        if (failure.recovery.plan !== null) session.plan = failure.recovery.plan;
      }
      session.error = errorText(failure.message);
      session.turnFailed = true;
      session.currentTurn = null;
      stop(session);
      setTurn(session, (state) => appendNotice(endTurn(state), { code: "ui.chat.turn_failed", params: { reason: errorText(failure.message) } }));
    },
    [setTurn, stop],
  );

  // A new chat is in the sidebar from its first message, not from the end of
  // its first turn. Only the message is written: a live call may have no result.
  // Scanning every session is what lets a chat left in the background save too.
  useEffect(() => {
    for (const session of sessions.current.values()) {
      if (session.chatId !== null || !session.unsaved || session.turn.status !== "running") continue;
      session.chatId = session.key;
      // The first save stamps the chat with the pair the chip showed — the
      // backend writes the same; kept here so a global switch made elsewhere
      // does not move this chat's chip.
      session.chatModel ??= choiceRef.current ? { provider: choiceRef.current.providerId, model: choiceRef.current.model } : null;
      changed(session, true);
      trackWrite(
        session,
        (snapshot) => saveChat(
          snapshot.key,
          snapshot.history,
          snapshot.turn.blocks.slice(0, snapshot.turnStart + 1),
          snapshot.todos,
          snapshot.plan,
          snapshot.branchedFrom,
          snapshot.folderless ? null : snapshot.folder,
          null,
          snapshot.folderless,
        )
          .then(() => {
            savedRef.current?.();
            return generateChatTitle(snapshot.key).then(() => {
              savedRef.current?.();
              spentChanged();
            }, () => {});
          })
          .catch((e) => {
            session.error = errorText(e);
            session.stale ||= isChanged(e);
            changed(session);
          }),
      );
    }
  }, [revision, changed, trackWrite]);

  // Save only from the render that has the last block. The same effect serves
  // the active chat and one that came to rest in the background.
  useEffect(() => {
    for (const session of sessions.current.values()) {
      if (!session.unsaved || (session.turn.status !== "done" && session.turn.status !== "cancelled")) continue;
      session.unsaved = false;
      const written = writtenPlan(session.turn.blocks.slice(session.turnStart));
      if (written !== null) session.plan = written;
      session.chatId = session.key;
      // The turn this save ends — a card taken from a window that went away
      // keeps its own, so its journal and only its folds.
      const turnId = session.pausedTurnId ?? `${session.key}/turn-${session.turnId}`;
      session.pausedTurnId = null;
      // Only while there is no pin: compact and rewind mark the chat unsaved
      // too, and a saved chat keeps its own pair through every later save.
      session.chatModel ??= choiceRef.current ? { provider: choiceRef.current.providerId, model: choiceRef.current.model } : null;
      if (session.lastTurn) {
        session.journaled = logNextPrompt(session.key, session.lastTurn.id, session.lastTurn.user).catch(() => null);
        session.lastTurn = null;
      }
      trackWrite(
        session,
        (snapshot) => saveChat(snapshot.key, snapshot.history, snapshot.turn.blocks, snapshot.todos, snapshot.plan, snapshot.branchedFrom, snapshot.folderless ? null : snapshot.folder, turnId, snapshot.folderless)
          .then(() => savedRef.current?.())
          .catch((e) => {
            session.error = errorText(e);
            session.stale ||= isChanged(e);
            changed(session);
          }),
      );
      changed(session, true);
    }
  }, [revision, changed, trackWrite]);

  const refreshContext = useCallback(
    (session: Session) => {
      const request = ++session.contextRequest;
      contextUsage(session.key, session.history, session.folderless).then(
        (context) => {
          if (request !== session.contextRequest) return;
          session.context = context;
          session.contextRead = true;
          changed(session);
        },
        () => {
          if (request !== session.contextRequest) return;
          // A meter that cannot be drawn is not worth an error banner.
          session.context = null;
          session.contextRead = true;
          changed(session);
        },
      );
    },
    [changed],
  );

  const current = active.current;
  const busy = current.turn.status === "running" || current.turn.status === "awaitingApproval";
  // Only a signal that the estimate must be read again: a busy chat keeps the
  // prompt it runs with, so that prompt changing under it is not news.
  const promptSwitched = busy ? null : agentPrompt;
  useEffect(
    () => refreshContext(active.current),
    // Turns and chat switches change the history. A new prompt changes what a
    // paused chat would resume with — the system prompt an idle estimate counts.
    [current, current.chatId, current.turn.status, promptSwitched, refreshContext],
  );
  const spent = useChatTokens(current.chatId ?? current.key, spentShown, current.turn.usage, current.turn.status, spentTick);
  const subagents = useSubagentTokens(current.chatId ?? current.key, spentShown, current.turn.usage, current.turn.status, spentTick);

  const mint = useCallback((session: Session, prefix: string) => {
    const n = (turnCounts.get(session.key) ?? 0) + 1;
    turnCounts.set(session.key, n);
    session.turnId = n;
    return `${session.key}/${prefix}-${n}`;
  }, []);

  /** Folds the older part of a conversation into a summary. `true` when it
      folded; the reason it failed, when the caller forced it; `null` when
      there was nothing worth folding, or a pass is already under way. */
  const compactSession = useCallback(
    async (session: Session, force: boolean): Promise<true | string | null> => {
      if (session.turn.status === "running" || session.turn.status === "awaitingApproval") return null;
      if (session.compacting) return null;
      session.compacting = true;
      // The box stops taking messages from this press rather than from the
      // first event: the pass has already begun on the history a message
      // typed now would be sent with.
      changed(session);
      const id = mint(session, "compact");
      let ended = false;
      const off = await onTurnEvent(id, (event) => {
        if (event.type === "historyCompacting" && !ended) setTurn(session, compactionStarted);
      });
      const end = (result: { folded: number } | null) => {
        ended = true;
        off();
        setTurn(session, (state) => compactionEnded(state, result));
      };
      try {
        const shorter = await compactHistory(session.history, force, id, session.key, session.folderless);
        end(shorter && { folded: shorter.folded });
        if (!shorter) return null;
        session.history = shorter.history;
        session.unsaved = true;
        refreshContext(session);
        return true;
      } catch (e) {
        end(null);
        if (force) {
          session.error = errorText(e);
          changed(session);
          // The reason goes back to the caller: the error on the hook is a
          // render behind by the time this promise lands.
          return errorText(e);
        }
        return null;
      } finally {
        session.compacting = false;
        spentChanged();
      }
    },
    [mint, setTurn, refreshContext, changed],
  );

  const sendSession = useCallback(
    async (session: Session, text: string, sent?: string, images: ImagePart[] = [], keepChecklist = false) => {
      const trimmed = text.trim();
      const content = sent?.trim() || trimmed;
      if (!trimmed && images.length === 0) return;

      // A pass is folding this chat's history from under it: a turn started now
      // would carry the history as it was before the fold, and the fold —
      // counted on the history the press had — would then write over what the
      // turn added. A steer is not what is meant either: no turn of this chat
      // is running to take one. Refused here and not only at the box, because a
      // keystroke can come before the render that disables it — the box keeps
      // what was typed, down to a picture still being read — and a card's press
      // is simply not acted on, the card staying where it was.
      if (session.compacting) return;

      if (session.turn.status === "running") {
        try {
          const id = await steerCommand(content, content === trimmed ? undefined : trimmed, session.key, images, session.currentTurn);
          const pictures = images.length > 0 ? { images } : {};
          session.sendRevision++;
          session.sentNotes = [...session.sentNotes, { id, text: trimmed, ...pictures }];
        } catch (e) {
          // The note never reached the turn: the message goes back, whole and in
          // its own chat, and the turn goes on without it.
          handBack(session, trimmed, images);
          setTurn(session, (state) => appendNotice(state, { code: "ui.chat.steer_failed", params: { reason: errorText(e) } }));
        }
        changed(session);
        return;
      }
      if (session.turn.status === "awaitingApproval") {
        // The box is handed over whole: a picture attached to it would
        // otherwise be taken and dropped, with nothing saying so.
        session.queued = [...session.queued, { id: ++session.queueSeq, text: trimmed, ...(images.length > 0 && { images }) }];
        changed(session);
        return;
      }

      // A note the last turn never read is that turn's: it goes back to the
      // chat before this one takes the queue.
      handBackEnded(session);
      // Folderless is fixed on the first turn and stays for every later one:
      // opening a folder mid-turn must not move this chat under it.
      if (session.chatId === null) {
        session.folderless ||= folderlessRef.current || folderRef.current === null;
        session.folder = session.folderless ? null : (session.folder ?? folderRef.current);
      }
      session.error = null;
      session.turnFailed = false;
      const answered = session.journaled;
      session.journaled = null;
      void answered?.then((row) => (row ? nextPromptSent(row, trimmed) : undefined)).catch(() => {});
      session.unsaved = true;
      session.turnStart = session.turn.blocks.length;
      session.sendRevision++;
      setTurn(session, (state) => appendUserMessage(state, trimmed, Date.now(), content, images));
      session.history = [...session.history, { role: "user", content, ...(images.length > 0 && { images }) }];
      if (!keepChecklist) session.todos = dropOpen(session.todos);

      const id = mint(session, "turn");
      session.currentTurn = id;
      session.lastTurn = { id, user: trimmed };
      try {
        await listen(session, id);
        finish(session, await startChat(id, session.key, session.history, session.todos, session.plan, session.folderless ? null : session.folder, session.folderless));
      } catch (e) {
        const refused = isChanged(e);
        session.stale ||= refused;
        // The backend did not start it: the chat went on without this window,
        // and the record says nothing of this message. It goes back to the
        // box — the chat is read afresh when it is opened again, and what
        // only this window holds would not come back with it.
        if (refused) giveBackRef.current?.(text, images);
        fail(session, asTurnFailure(e));
      }
    },
    [setTurn, mint, listen, finish, fail, changed, handBackEnded],
  );

  // A finished turn sends its queue. Text that has to come back waits while
  // its chat is in the background, rather than filling another chat's composer.
  useEffect(() => {
    for (const session of sessions.current.values()) {
      if (session.turn.status !== "done" && session.turn.status !== "cancelled") continue;
      if (session !== active.current) continue;
      if (session.queued.length === 0 && session.sentNotes.length === 0) continue;
      const read = new Set(session.turn.blocks.flatMap((block) => (block.kind === "steer" ? [block.id] : [])));
      const unread = session.sentNotes.filter((note) => !read.has(`steer:${note.id}`));
      session.sentNotes = [];
      const stopped = session.turn.status === "cancelled" || session.turnFailed;
      // What the turn never read — and, stopped, what never got its turn.
      // Each message comes back whole, words and pictures, but the box has one
      // row for pictures: their words are joined and the pictures go together,
      // which is as close to pairing them again as the box can come.
      const back = stopped ? [...unread, ...session.queued] : unread;
      const said = back.map((item) => item.text).filter((text) => text.trim());
      const pictures = back.flatMap((item) => item.images ?? []);
      if (said.length > 0 || pictures.length > 0) giveBackRef.current?.(said.join("\n\n"), pictures);
      if (stopped || session.queued.length === 0) {
        session.queued = [];
        changed(session);
        continue;
      }
      const [next, ...rest] = session.queued;
      session.queued = rest;
      changed(session);
      void sendSession(session, next.text, undefined, next.images ?? []);
    }
  }, [revision, changed, sendSession]);

  const openRequest = useRef(0);
  const openLoads = useRef(new Map<string, number>());
  // A folder switch can be followed by another pick before the first load
  // finishes. Only activation makes the visible chat current again.
  const leavingFolder = useRef(false);
  const activate = useCallback(
    (session: Session) => {
      leavingFolder.current = false;
      openRequest.current += 1;
      // A chat whose tab closed while it was on screen goes now, once its
      // replacement is here — unless a wake started a turn on it meanwhile.
      const previous = active.current;
      if (previous !== session && previous.dropping) {
        previous.dropping = false;
        if (!inFlight(previous)) {
          stop(previous);
          sessions.current.delete(previous.key);
        }
      }
      // Reopened before the fallback landed: its tab is back, the mark goes.
      session.dropping = false;
      session.finished = false;
      active.current = session;
      redraw();
    },
    [stop],
  );

  /** Marks the current unsaved draft folderless (or back to a folder's)
      before its first message; saved sessions never take this and answer
      `false`, as they do when the draft was refused. */
  const setDraftFolderless = useCallback(
    (next: boolean): boolean => {
      const session = active.current;
      if (session.chatId !== null) return false;
      if (session.folderless !== next) {
        session.folderless = next;
        if (next) session.folder = null;
        changed(session, true);
      }
      return true;
    },
    [changed],
  );

  // `folderlessIds` is read from the sidebar's list and can land after a chat
  // was already opened or adopted in the background; every cached session
  // listed there works without a project folder, never with an old folder.
  useEffect(() => {
    if (folderlessIds.length === 0) return;
    const listed = new Set(folderlessIds);
    for (const session of sessions.current.values()) {
      if (session.chatId !== null && listed.has(session.chatId) && !session.folderless) {
        session.folderless = true;
        session.folder = null;
        changed(session);
      }
    }
  }, [folderlessIds, changed]);

  const reset = useCallback(() => {
    active.current.journaled = null;
    // An empty fresh chat left behind — by "+" or a folder switch — has no
    // record and no tab to evict it: it goes now, not into the map to linger.
    const previous = active.current;
    if (previous.chatId === null && previous.turn.blocks.length === 0 && !inFlight(previous)) {
      stop(previous);
      sessions.current.delete(previous.key);
    }
    const session = fresh();
    sessions.current.set(session.key, session);
    activate(session);
    return true;
  }, [activate, stop]);

  /** Opens a chat, and says whether it is the one on screen now: `false`
      when a newer open took over while it loaded, or its record could not be
      loaded — the error is the chat's to show. */
  const open = useCallback(
    async (id: string, switchedFolder = false) => {
      leavingFolder.current ||= switchedFolder;
      const request = ++openRequest.current;
      const existing = sessions.current.get(id);
      if (existing && !existing.stale) {
        if (folderlessIdsRef.current.includes(id)) {
          existing.folderless = true;
          existing.folder = null;
        }
        activate(existing);
        return true;
      }
      if (switchedFolder) redraw();
      openLoads.current.set(id, request);
      active.current.journaled = null;
      try {
        const { record, paused } = await loadChat(id);
        if (request !== openRequest.current || openLoads.current.get(id) !== request) return false;
        openLoads.current.delete(id);
        // Two clicks may have loaded the same chat together; keep only one.
        // What this window held of a chat the agent went on with is older
        // than the record: the record replaces it.
        const session = existing?.stale ? restored(record, paused) : sessions.current.get(id) ?? restored(record, paused);
        if (folderlessIdsRef.current.includes(id)) {
          session.folderless = true;
          session.folder = null;
        }
        sessions.current.set(id, session);
        activate(session);
        return true;
      } catch (e) {
        if (request !== openRequest.current || openLoads.current.get(id) !== request) return false;
        openLoads.current.delete(id);
        if (leavingFolder.current) reset();
        active.current.error = errorText(e);
        changed(active.current);
        return false;
      }
    },
    [activate, changed, reset],
  );

  /** Takes over a turn the app started on its own — something it left
      running has finished, and the agent goes on with what it was doing.

      A chat this window has not opened is loaded, not shown: a turn nobody
      asked for must not take the user off the chat they are in. The sidebar
      says that chat is working, and that it has finished. */
  const adopt = useCallback(
    async (chatId: string, id: string, notice: WokenNotice) => {
      let session = sessions.current.get(chatId);
      if (!session || session.stale) {
        try {
          const { record, paused } = await loadChat(chatId);
          // A chat the agent went on with is read afresh, as `open` reads it.
          session = session?.stale ? restored(record, paused) : sessions.current.get(chatId) ?? restored(record, paused);
          sessions.current.set(chatId, session);
        } catch {
          // No chat to take over here: the backend starts the turn itself.
          return;
        }
      }
      if (folderlessIdsRef.current.includes(chatId)) {
        session.folderless = true;
        session.folder = null;
      }
      // Busy since the offer — the user wrote, or the turn is already ours.
      if (session.turn.status === "running" || session.turn.status === "awaitingApproval") return;
      // A note the chat's last turn never read is that turn's, and the backend
      // drops it when this turn starts: it goes back to the chat first.
      handBackEnded(session);
      const before = session.turn;
      // What the window still owes the record, should the backend refuse.
      const was = { unsaved: session.unsaved, lastTurn: session.lastTurn, error: session.error, turnStart: session.turnStart, pausedTurnId: session.pausedTurnId, currentTurn: session.currentTurn, turnFailed: session.turnFailed };
      session.error = null;
      session.turnFailed = false;
      session.unsaved = true;
      session.turnStart = before.blocks.length;
      // The turn's id is the backend's: its events come under it, and the
      // save that ends it folds that turn's journal.
      session.pausedTurnId = id;
      session.currentTurn = id;
      session.lastTurn = null;
      setTurn(session, (state) => beginAdopted(state, notice));
      changed(session, true);
      try {
        // Subscribed before asking: an event sent before the call would be lost.
        await listen(session, id);
        finish(session, await adoptTurn(id));
      } catch (e) {
        const failure = asTurnFailure(e);
        if (failure.recovery) {
          // The turn ran and failed on the way: its work is kept, as a
          // failed turn of the user's is.
          fail(session, failure);
          return;
        }
        // Refused: the backend did not wait for this window — it started the
        // turn on its own, and saves it itself — or the chat went busy.
        // Nothing of it is drawn here until the chat is opened again, and
        // what the window owed the record before is still owed.
        stop(session);
        session.pending = [];
        session.unsaved = was.unsaved;
        session.lastTurn = was.lastTurn;
        session.error = was.error;
        session.turnStart = was.turnStart;
        session.pausedTurnId = was.pausedTurnId;
        session.currentTurn = was.currentTurn;
        session.turnFailed = was.turnFailed;
        // A window that has not seen what the chat went on with without it
        // is told so: the chat is read afresh when it is next opened or
        // taken over.
        session.stale ||= isChanged(e);
        setTurn(session, () => before);
        changed(session, true);
      }
    },
    [setTurn, listen, finish, fail, stop, changed, handBackEnded],
  );

  useEffect(() => {
    let live = true;
    let off: (() => void) | null = null;
    void onTurnStarted(({ chatId, turnId, subject, count, processes, waits }) => void adopt(chatId, turnId, { subject, count, processes, waits })).then((un) => {
      if (live) off = un;
      else un();
    });
    return () => {
      live = false;
      off?.();
    };
  }, [adopt]);

  /** Forgets a deleted chat once its writes settle; a running one must be stopped first. */
  const discard = useCallback(
    async (id: string) => {
      if (leavingFolder.current && openLoads.current.get(id) === openRequest.current) reset();
      openLoads.current.delete(id);
      const session = sessions.current.get(id);
      if (!session) return true;
      const busy = () => session.turn.status === "running" || session.turn.status === "awaitingApproval";
      if (busy()) return false;
      while (session.writes.size > 0) await Promise.all([...session.writes]);
      if (busy() || session.unsaved) return false;
      stop(session);
      sessions.current.delete(id);
      if (session === active.current) reset();
      else redraw();
      return true;
    },
    [reset, stop],
  );

  /** A tab closed or pushed out of the strip: an idle chat's session goes,
      its record stays — opening it reads afresh. What is in flight keeps it:
      a running or paused turn, a fold under way, an unwritten save, words
      for the box — a draft, a queue, notes the turn never read. The chat on
      screen is marked and goes when its replacement lands (`activate`). */
  const drop = useCallback(
    (id: string) => {
      const session = sessions.current.get(id);
      if (!session || inFlight(session)) return;
      if (session === active.current) {
        // The fallback chat is still loading: this one is on screen until it
        // lands, and `activate` lets it go then.
        session.dropping = true;
        return;
      }
      stop(session);
      sessions.current.delete(id);
      redraw();
    },
    [stop],
  );

  const queue = useCallback(
    (text: string, images: ImagePart[] = []) => {
      const trimmed = text.trim();
      if (!trimmed && images.length === 0) return;
      const session = active.current;
      session.queued = [...session.queued, { id: ++session.queueSeq, text: trimmed, ...(images.length > 0 && { images }) }];
      changed(session);
    },
    [changed],
  );

  const unqueue = useCallback(
    (id: number) => {
      const session = active.current;
      const item = session.queued.find((q) => q.id === id);
      if (!item) return;
      session.queued = session.queued.filter((q) => q !== item);
      giveBackRef.current?.(item.text, item.images);
      changed(session);
    },
    [changed],
  );

  const withdraw = useCallback(
    async (id: string) => {
      const session = active.current;
      const note = session.sentNotes.find((n) => n.id === id);
      if (!note || session.withdrawing.has(id)) return;
      // The row stays, marked as waiting: a second press must not send the same
      // withdrawal twice, and a refusal leaves the note where it was.
      session.withdrawing.add(id);
      changed(session);
      try {
        if (await cancelSteer(id, session.key)) {
          // In hand again — unless the turn ended while the answer was on its
          // way and already gave back what it never read.
          if (session.sentNotes.some((n) => n.id === id)) {
            session.sentNotes = session.sentNotes.filter((n) => n.id !== id);
            handBack(session, note.text, note.images ?? []);
          }
        } else {
          // A round took it: the model has it and the transcript will show it.
          session.sentNotes = session.sentNotes.filter((n) => n.id !== id);
        }
      } catch (e) {
        // Not withdrawn: the note stays, and the turn is not the one that failed.
        setTurn(session, (state) => appendNotice(state, { code: "ui.chat.withdraw_failed", params: { reason: errorText(e) } }));
      } finally {
        session.withdrawing.delete(id);
        changed(session);
      }
    },
    [changed, handBack, setTurn],
  );

  const decide = useCallback(
    async (decisions: ToolCallDecision[], always: string[] = []) => {
      const session = active.current;
      const before = session.turn;
      const checkpoint = before.checkpoint;
      if (!checkpoint) return;
      setTurn(session, clearApproval);
      session.turnFailed = false;
      // A card the backend handed this window keeps its turn: the resume goes
      // on writing the journal the paused one began. Its events come under
      // that turn, and the window that listened to it went away with the card
      // — this one subscribes before asking, as a new turn does.
      const id = session.pausedTurnId ?? `${session.key}/turn-${session.turnId}`;
      session.currentTurn = id;
      try {
        await listen(session, id);
        for (const tool of always) await alwaysAllow(tool, session.key);
        const plan = writtenPlan(session.turn.blocks.slice(session.turnStart)) ?? session.plan;
        finish(session, await resumeChat(id, session.key, checkpoint, decisions, plan));
      } catch (e) {
        const failure = asTurnFailure(e);
        session.stale ||= isChanged(e);
        if (failure.recovery) {
          // The turn ran past the card and then failed: its work is kept and
          // the card goes — deciding it again would run those calls twice.
          fail(session, failure);
        } else {
          // Admission can refuse a resume while another chat holds the last slot.
          // Keep the checkpoint and its card so the user can answer it again.
          session.error = errorText(failure.message);
          setTurn(session, () => before);
        }
      }
    },
    [setTurn, listen, finish, fail],
  );

  const cancel = useCallback(() => cancelChat(active.current.key), []);
  /** Stops every running turn, or only those of the chats in `only`. */
  const cancelAll = useCallback(async (only?: readonly string[]) => {
    const running = [...sessions.current.values()].filter(
      (session) =>
        (session.turn.status === "running" || session.turn.status === "awaitingApproval") &&
        (!only || only.includes(session.key)),
    );
    await Promise.all(running.map((session) => cancelChat(session.key)));
  }, []);

  const answerQuestion = useCallback(
    async (id: string, answer: McpAnswer) => {
      const session = active.current;
      try {
        await answerMcpQuestion(id, answer);
      } catch (e) {
        setTurn(session, (state) => appendNotice(state, { code: "ui.chat.unreached", params: { reason: errorText(e) } }));
      }
    },
    [setTurn],
  );

  const branchable = useMemo(
    () =>
      current.turn.status === "done" || current.turn.status === "cancelled"
        ? new Set(branchPoints(current.turn.blocks, current.history).keys())
        : null,
    [current.turn.status, current.turn.blocks],
  );

  const branch = useCallback(
    (bubbleId?: string) => {
      const from = active.current;
      if (from.turn.status !== "done" && from.turn.status !== "cancelled") return;
      const whole = bubbleId === undefined;
      const cut = whole
        ? { blocks: from.turn.blocks, history: from.history, text: null }
        : branchAt(from.turn.blocks, from.history, bubbleId);
      if (!cut || (whole && cut.blocks.length === 0)) return;
      from.journaled = null;
      const session = fresh();
      session.branchedFrom = from.chatId;
      session.folderless = from.folderless;
      // Saved at once when whole: in the folder on screen, not the backend's
      // active one, which an open on its way may have moved already. A
      // folderless branch has no folder of its own until it runs.
      session.folder = session.folderless ? null : folderRef.current;
      session.history = cut.history;
      session.todos = whole ? from.todos : [];
      session.plan = whole ? from.plan : writtenPlan(cut.blocks);
      session.unsaved = whole;
      session.turnStart = cut.blocks.length;
      session.turn = appendNotice(
        restoredTurn(cut.blocks),
        { code: whole ? "ui.chat.forked" : "ui.chat.branched" },
      );
      session.draft = cut.text === null ? null : { text: cut.text, seq: (from.draft?.seq ?? 0) + 1 };
      sessions.current.set(session.key, session);
      activate(session);
      refreshContext(session);
    },
    [activate, refreshContext],
  );

  const previewRewind = useCallback(
    async (bubbleId: string) => {
      const session = active.current;
      const points = session.turn.status === "done" || session.turn.status === "cancelled"
        ? new Set(branchPoints(session.turn.blocks, session.history).keys())
        : null;
      if (!points?.has(bubbleId)) return null;
      const { changes, unrecorded } = changesFrom(session.turn.blocks, bubbleId);
      return { files: changes.length ? await rewindPreview(changes, undefined, session.key, session.folderless) : [], unrecorded };
    },
    [],
  );

  const rewind = useCallback(
    async (bubbleId: string, summarize = false) => {
      const session = active.current;
      if (session.turn.status !== "done" && session.turn.status !== "cancelled") return null;
      const cut = branchAt(session.turn.blocks, session.history, bubbleId);
      if (!cut) return null;
      let summary: LlmMessage | null = null;
      if (summarize) {
        const before = session.history;
        try {
          summary = await branchSummary(before.slice(cut.history.length), session.key);
          spentChanged();
        } catch (e) {
          session.error = errorText(e);
          changed(session);
          return null;
        }
        if (session.history !== before) return null;
      }
      const { changes } = changesFrom(session.turn.blocks, bubbleId);
      let files: FileRewind[] = [];
      try {
        if (changes.length) files = await rewindApply(changes, undefined, session.key, session.folderless);
      } catch (e) {
        session.error = errorText(e);
        changed(session);
        return null;
      }
      stop(session);
      session.history = summary ? [...cut.history, summary] : cut.history;
      session.todos = [];
      session.plan = writtenPlan(cut.blocks);
      session.unsaved = true;
      session.turnStart = cut.blocks.length;
      session.error = null;
      session.turnFailed = false;
      setTurn(session, () => appendNotice(restoredTurn(cut.blocks), rewoundNotice(files, summary !== null)));
      session.draft = cut.text === null ? null : { text: cut.text, seq: (session.draft?.seq ?? 0) + 1 };
      refreshContext(session);
      return files;
    },
    [stop, setTurn, refreshContext, changed],
  );

  const editPlan = useCallback(
    (next: string) => {
      const session = active.current;
      const value = next.trim() ? next : null;
      session.plan = value;
      changed(session);
      if (!session.chatId || session.turn.status === "running") return;
      trackWrite(
        session,
        (snapshot) => saveChat(snapshot.key, snapshot.history, snapshot.turn.blocks, snapshot.todos, value, snapshot.branchedFrom, snapshot.folderless ? null : snapshot.folder, null, snapshot.folderless).catch((e) => {
          session.error = errorText(e);
          changed(session);
        }),
      );
    },
    [changed, trackWrite],
  );

  const saveBranch = useCallback(() => {
    const session = active.current;
    if (!session.chatId || session.turn.status === "running") return;
    trackWrite(
      session,
      (snapshot) => saveChat(snapshot.key, snapshot.history, snapshot.turn.blocks, snapshot.todos, snapshot.plan, snapshot.branchedFrom, snapshot.folderless ? null : snapshot.folder, null, snapshot.folderless)
        .then(() => savedRef.current?.())
        .catch((e) => {
          session.error = errorText(e);
          changed(session);
        }),
    );
  }, [changed, trackWrite]);

  const liveBlocks = busy ? current.turn.blocks.slice(current.turnStart) : [];
  const liveChecklist = writtenChecklist(liveBlocks);
  const livePlan = writtenPlan(liveBlocks);
  const steered = current.sentNotes
    .filter((note) => !current.turn.blocks.some((block) => block.kind === "steer" && block.id === `steer:${note.id}`))
    .map((note) => (current.withdrawing.has(note.id) ? { ...note, withdrawing: true } : note));
  const chatActivity: Record<string, ChatActivity> = {};
  // Every chat's turn, the ones off screen too, by session key: what the
  // alerts follow — a turn ending in another chat or folder is told as well.
  const turns: Record<string, { turn: TurnState; failed: boolean; queued: number }> = {};
  for (const session of sessions.current.values()) {
    // Only the chat on screen sends its queue when its turn ends; one off
    // screen waits for the user, so its end is told even with messages queued.
    const queued = session === active.current ? session.queued.length : 0;
    turns[session.key] = { turn: session.turn, failed: session.turnFailed, queued };
    if (!session.chatId) continue;
    if (session.turn.status === "running" || session.turn.status === "awaitingApproval") {
      chatActivity[session.chatId] = session.turn.status;
    } else if (session.finished) chatActivity[session.chatId] = "finished";
  }

  /** A pick made in this chat's chip: the chat speaks through it from the
   * next turn. An unsaved chat is stamped by its first save instead. */
  const pickChatModel = useCallback(
    (provider: string, model: string | null) => {
      const session = active.current;
      if (session.chatId === null) return;
      session.chatModel = { provider, model };
      changed(session, true);
      trackWrite(session, (snapshot) =>
        setChatModel(snapshot.key, provider, model).catch((e) => {
          session.error = errorText(e);
          changed(session);
        }),
      );
    },
    [changed, trackWrite],
  );

  return {
    turn: current.turn,
    switchingFolder: leavingFolder.current,
    chatId: current.chatId,
    folderless: current.folderless,
    setDraftFolderless,
    sendRevision: current.sendRevision,
    /** The session's identity: `chatId` is null until a fresh chat is first saved. */
    sessionKey: current.key,
    chatModel: current.chatModel,
    pickChatModel,
    chatActivity,
    turns,
    spent,
    subagents,
    error: current.error,
    context: busy ? (current.turn.estimate ?? current.context) : current.context,
    /** The open chat's estimate not read yet — a chat just opened. */
    contextPending: !current.contextRead && !(busy && current.turn.estimate),
    /** A pass is folding this chat's history: nothing is sent until it ends. */
    compacting: current.compacting,
    send: (text: string, sent?: string, images: ImagePart[] = [], keepChecklist = false) =>
      sendSession(active.current, text, sent, images, keepChecklist),
    queued: current.queued,
    queue,
    unqueue,
    steered,
    withdraw,
    decide,
    cancel,
    cancelAll,
    answerQuestion,
    open,
    reset,
    discard,
    drop,
    compact: (force: boolean) => compactSession(active.current, force),
    plan: livePlan ?? current.plan,
    editPlan,
    saveBranch,
    checklist: liveChecklist ?? current.todos,
    branch,
    branchable,
    previewRewind,
    rewind,
    draft: current.draft,
  };
}

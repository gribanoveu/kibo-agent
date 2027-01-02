import { afterAll, afterEach, describe, expect, mock, test } from "bun:test";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { Block } from "../lib/chatTurnReducer";
import type { ContextUsage } from "../lib/chat/chat";
import type { AgentPrompt } from "../lib/settings/settings";
import { isUiError, rawError } from "../lib/ui/i18n";

// When a conversation is written down, and with what. The interesting part is
// not the call itself but its timing: a turn that ended is history, a turn
// still running is not, and a chat that was merely opened is not news.

type Call = { command: string; args: Record<string, unknown> };
const calls: Call[] = [];
const results: Record<string, unknown> = {};

mock.module("@tauri-apps/api/core", () => ({
  invoke: (command: string, args: Record<string, unknown>) => {
    calls.push({ command, args });
    const answer = results[command];
    // A function answers from what was sent, as the backend does.
    const result = typeof answer === "function" ? answer(args) : answer;
    // Tauri rejects with the command's error string; a coded failure crosses as the object.
    if (isUiError(result)) return Promise.reject(result);
    return result instanceof Error ? Promise.reject(result.message) : Promise.resolve(result ?? null);
  },
}));

// Every listener, so a test can say what the backend said on the channel.
type Listener = (event: { payload: unknown }) => void;
const listeners = new Set<Listener>();
const emit = (payload: unknown) => [...listeners].forEach((listener) => listener({ payload }));

mock.module("@tauri-apps/api/event", () => ({
  listen: (_name: string, listener: Listener) => {
    listeners.add(listener);
    return Promise.resolve(() => listeners.delete(listener));
  },
}));

(window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
afterAll(() => {
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});

/** Draws what the stream left queued: one frame, as the window would
 *  (`hooks/useAgentTurn.ts` applies a burst of deltas once a frame). */
const drawn = () =>
  act(async () => {
    await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
  });

const { useAgentTurn } = await import("../hooks/chat/useAgentTurn");
const { useFolderConversation } = await import("../hooks/chat/useFolderConversation");

/** A turn that answers `text`: its history is what was sent, then the answer. */
const done = (text: string) => (args: Record<string, unknown>) => ({
  status: "done",
  value: { text, truncated: false, todos: [], history: [...(args.messages as unknown[]), { role: "assistant", content: text }] },
});

afterEach(() => {
  calls.length = 0;
  for (const key of Object.keys(results)) delete results[key];
});

const saved = () => calls.filter((call) => call.command === "chat_save");

describe("opening a chat says whether it is the one on screen", () => {
  const record = (id: string) => ({ id, title: "t", createdAt: 1, updatedAt: 2, messages: [], blocks: [], todos: [] });

  test("a chat that opened is true; one whose record failed to load is false", async () => {
    results.chat_load = { record: record("a") };
    const { result } = renderHook(() => useAgentTurn());
    let opened: boolean | undefined;
    await act(async () => {
      opened = await result.current.open("a");
    });
    expect(opened).toBe(true);
    expect(result.current.chatId).toBe("a");

    results.chat_load = new Error("the record is gone");
    await act(async () => {
      opened = await result.current.open("b");
    });
    expect(opened).toBe(false);
  });

  test("a newer open takes over: the chat it replaced says false", async () => {
    let land: (answer: unknown) => void = () => {};
    results.chat_load = (args: Record<string, unknown>) => {
      if (args.id === "b") return new Promise((resolve) => (land = resolve));
      return { record: record(String(args.id)) };
    };
    const { result } = renderHook(() => useAgentTurn());
    let first: boolean | undefined;
    let loading: Promise<void> = Promise.resolve();
    await act(async () => {
      loading = result.current.open("b").then((opened) => {
        first = opened;
      });
      await result.current.open("c");
    });
    await act(async () => {
      land({ record: record("b") });
      await loading;
    });
    expect(first).toBe(false);
    expect(result.current.chatId).toBe("c");

    // The same when the record it replaced fails to load: not this chat either.
    let failLand: (error: Error) => void = () => {};
    results.chat_load = (args: Record<string, unknown>) => {
      if (args.id === "b") return new Promise((_, reject) => (failLand = reject));
      return { record: record(String(args.id)) };
    };
    const other = renderHook(() => useAgentTurn());
    let replaced: boolean | undefined;
    let failing: Promise<void> = Promise.resolve();
    await act(async () => {
      failing = other.result.current.open("b").then((opened) => {
        replaced = opened;
      });
      await other.result.current.open("c");
    });
    await act(async () => {
      failLand(new Error("the record is gone"));
      await failing;
    });
    expect(replaced).toBe(false);
    expect(other.result.current.chatId).toBe("c");
  });
});

describe("making room before a turn", () => {
  /// Room in the window is the turn's to make, round by round: nothing is
  /// folded on the way to it, and what the turn hands back — folded or not —
  /// is what the next message is sent with.
  test("a message goes to the turn as it is, and the turn's history is kept", async () => {
    results.chat_start = (args: Record<string, unknown>) => ({
      status: "done",
      value: { text: "ok", truncated: false, todos: [], history: [{ role: "user", content: "[summary] earlier" }, ...(args.messages as unknown[]).slice(-1)] },
    });
    const { result } = renderHook(() => useAgentTurn());

    await act(async () => {
      await result.current.send("hello");
    });
    expect(calls.filter((call) => call.command === "chat_compact")).toEqual([]);
    expect(calls.find((call) => call.command === "chat_start")?.args.messages).toEqual([{ role: "user", content: "hello" }]);

    await act(async () => {
      await result.current.send("and now?");
    });
    expect(calls.filter((call) => call.command === "chat_start")[1]?.args.messages).toEqual([
      { role: "user", content: "[summary] earlier" },
      { role: "user", content: "hello" },
      { role: "user", content: "and now?" },
    ]);
  });

  /// The pictures go to the model in the message and to the transcript in its
  /// block — and a picture alone is a message.
  test("pictures go with the message, and alone are one", async () => {
    results.chat_start = done("a red square");
    const picture = { mediaType: "image/png" as const, data: "PNG", width: 2, height: 2 };
    const { result } = renderHook(() => useAgentTurn());

    await act(async () => {
      await result.current.send("", undefined, [picture]);
    });

    const started = calls.find((call) => call.command === "chat_start");
    expect(started?.args.messages).toEqual([{ role: "user", content: "", images: [picture] }]);
    await waitFor(() => expect(saved()).toHaveLength(1));
    expect((saved()[0].args.blocks as Block[])[0]).toMatchObject({ kind: "user", text: "", images: [picture] });
  });

  test("nothing said and nothing attached sends nothing", async () => {
    const { result } = renderHook(() => useAgentTurn());
    await act(async () => {
      await result.current.send("  ", undefined, []);
    });
    expect(calls.filter((call) => call.command === "chat_start")).toEqual([]);
  });

  /// A `/` command: the transcript and the chat's name have what was typed,
  /// the model has the prompt it stands for.
  test("a command's prompt goes to the model, and the command to the transcript", async () => {
    results.chat_start = done("on it");
    const { result } = renderHook(() => useAgentTurn());

    await act(async () => {
      await result.current.send("/init the IPC layer", "Study this repository. Focus: the IPC layer");
    });

    const started = calls.find((call) => call.command === "chat_start");
    expect(started?.args.messages).toEqual([{ role: "user", content: "Study this repository. Focus: the IPC layer" }]);
    await waitFor(() => expect(saved()).toHaveLength(1));
    expect((saved()[0].args.blocks as Block[])[0]).toMatchObject({
      kind: "user",
      text: "/init the IPC layer",
      sent: "Study this repository. Focus: the IPC layer",
    });
  });

  /// Typed while a turn runs, a command steers it: the model gets the prompt,
  /// and the transcript — told back by the backend — the command.
  test("a command typed mid-turn steers with its prompt, shown as typed", async () => {
    results.chat_start = () => new Promise(() => {});
    results.chat_steer = "note-1";
    const { result } = renderHook(() => useAgentTurn());
    act(() => {
      void result.current.send("go");
    });
    await waitFor(() => expect(result.current.turn.status).toBe("running"));

    await act(async () => {
      await result.current.send("/review a.rs", "Review a.rs line by line");
      await result.current.send("and b.rs");
    });

    const started = calls.find((call) => call.command === "chat_start");
    const { chatId, turnId } = started?.args ?? {};
    expect(calls.filter((call) => call.command === "chat_steer").map((call) => call.args)).toEqual([
      { text: "Review a.rs line by line", shown: "/review a.rs", images: [], chatId, turnId },
      { text: "and b.rs", shown: null, images: [], chatId, turnId },
    ]);
  });

  /// The summary takes seconds; the backend says when it starts, and the card
  /// is on screen until the call returns.
  test("a pass under way is on screen until it ends", async () => {
    let finish: (value: unknown) => void = () => {};
    results.chat_compact = (args: Record<string, unknown>) => {
      emit({ turnId: args.turnId, seq: 1, round: 0, type: "historyCompacting" });
      return new Promise((resolve) => (finish = resolve));
    };
    const { result } = renderHook(() => useAgentTurn());

    let pass: Promise<true | string | null> = Promise.resolve(null);
    act(() => {
      pass = result.current.compact(true);
    });
    await waitFor(() =>
      expect(result.current.turn.blocks).toEqual([{ kind: "compaction", id: "compaction:0", status: "running" }]),
    );

    await act(async () => {
      finish({ history: [{ role: "user", content: "summary" }], folded: 7 });
      await pass;
    });
    expect(result.current.turn.blocks).toEqual([
      { kind: "compaction", id: "compaction:0", status: "done", folded: 7 },
    ]);
  });

  test("a pass that failed says it gave up", async () => {
    results.chat_compact = (args: Record<string, unknown>) => {
      emit({ turnId: args.turnId, seq: 1, round: 0, type: "historyCompacting" });
      return new Error("provider said no");
    };
    const { result } = renderHook(() => useAgentTurn());

    await act(async () => {
      expect(await result.current.compact(true)).toContain("provider said no");
    });
    expect(result.current.turn.blocks).toEqual([{ kind: "compaction", id: "compaction:0", status: "failed" }]);
    expect(result.current.error).toContain("provider said no");
  });

  /// Another pass's start, or one arriving after its own end, is not this one.
  test("a start said under another id is not this pass", async () => {
    results.chat_compact = () => {
      emit({ turnId: "compact-elsewhere", seq: 1, round: 0, type: "historyCompacting" });
      return null;
    };
    const { result } = renderHook(() => useAgentTurn());

    await act(async () => {
      await result.current.compact(true);
    });
    expect(result.current.turn.blocks).toEqual([]);
  });

  /// A turn paused for approval hands back its own history when it ends: a
  /// fold made meanwhile would be thrown away, so none is made.
  test("not while a turn waits for approval", async () => {
    results.chat_start = {
      status: "pendingApproval",
      value: { history: [], round: 1, budgetUsed: 1, eventSeq: 3, calls: [{ id: "w1", name: "writeFile", arguments: "{}", requiresConfirmation: true }], todos: [], reads: {} },
    };
    results.chat_compact = { history: [{ role: "user", content: "summary" }], folded: 3 };
    const { result } = renderHook(() => useAgentTurn());
    await act(async () => {
      await result.current.send("write it");
    });

    let folded: true | string | null | undefined;
    await act(async () => {
      folded = await result.current.compact(true);
    });
    expect(folded).toBeNull();
    expect(calls.filter((call) => call.command === "chat_compact")).toEqual([]);
  });

  /// Asked for outright, with nothing worth folding: the answer is no, and
  /// the caller is the one that says so.
  test("asking for one that cannot help reports back", async () => {
    results.chat_compact = null;
    const { result } = renderHook(() => useAgentTurn());

    let folded: true | string | null | undefined;
    await act(async () => {
      folded = await result.current.compact(true);
    });

    expect(folded).toBeNull();
    expect(calls.filter((call) => call.command === "chat_compact")).toEqual([
      { command: "chat_compact", args: { messages: [], force: true, turnId: expect.stringMatching(/\/compact-1$/), chatId: expect.any(String), folderless: false } },
    ]);
  });
});

describe("the session's tokens", () => {
  const sentId = () => calls.find((call) => call.command === "chat_start")?.args.chatId;
  // The session total's own reads: the subagents' row reads its own counter
  // alongside, and is not what these tests count.
  const reads = () => calls.filter((call) => call.command === "daily_metrics" && (call.args.metrics as string[])[0] === "chatTokens").length;

  /// A new chat has no id until its first save, after its first turn has
  /// started: the turn is sent the id the save then uses, or what it spends
  /// is counted under nothing the Overview reads.
  test("a new chat's first turn is counted under the id it is saved with", async () => {
    results.chat_start = done("ok");
    results.daily_metrics = (args: Record<string, unknown>) =>
      (args.metrics as string[])[0] === "chatTokens"
        ? [
            { day: "2026-10-26", metric: "chatTokens", key: sentId(), value: 1200 },
            { day: "2026-10-27", metric: "chatTokens", key: sentId(), value: 34 },
            { day: "2026-10-27", metric: "chatTokens", key: "another chat", value: 5 },
          ]
        : [
            { day: "2026-10-27", metric: "subagentTokens", key: sentId(), value: 300 },
            { day: "2026-10-27", metric: "subagentTokens", key: "another chat", value: 50 },
          ];
    const { result } = renderHook(() => useAgentTurn({ spentShown: true }));

    await act(async () => {
      await result.current.send("hello");
    });

    await waitFor(() => expect(saved().length).toBeGreaterThan(0));
    expect(typeof sentId()).toBe("string");
    expect(saved().every((call) => call.args.id === sentId())).toBe(true);
    await waitFor(() => expect(result.current.spent).toBe(1234));
    // The subagents' row reads its own counter, under the same chat only.
    await waitFor(() => expect(result.current.subagents).toBe(300));
  });

  /// Nothing on screen shows it: no read, however much the turn spends.
  test("while the Overview is hidden the total is not read", async () => {
    results.chat_start = done("ok");
    const { result } = renderHook(() => useAgentTurn());
    await act(async () => {
      await result.current.send("hello");
    });
    await waitFor(() => expect(saved().length).toBeGreaterThan(0));
    expect(reads()).toBe(0);
    expect(result.current.spent).toBeNull();
  });

  /// A summary asked for before the first message belongs to the chat that
  /// message starts; and since no turn event reports it, the total is read
  /// again once it is back.
  test("Compact now counts under the chat and reads the total again", async () => {
    results.chat_compact = null;
    results.chat_start = done("ok");
    const { result } = renderHook(() => useAgentTurn({ spentShown: true }));
    await waitFor(() => expect(reads()).toBe(1));

    await act(async () => {
      await result.current.compact(true);
    });
    await waitFor(() => expect(reads()).toBe(2));

    await act(async () => {
      await result.current.send("hello");
    });
    await waitFor(() => expect(saved().length).toBeGreaterThan(0));
    const compacted = calls.find((call) => call.command === "chat_compact")?.args.chatId;
    expect(compacted).toBe(sentId());
    expect(saved()[0].args.id).toBe(compacted);
  });

  test("a turn continued after its card goes on under the same chat", async () => {
    results.chat_start = {
      status: "pendingApproval",
      value: {
        history: [],
        round: 1,
        budgetUsed: 1,
        eventSeq: 3,
        calls: [{ id: "w1", name: "writeFile", arguments: "{}", requiresConfirmation: true }],
        todos: [],
        reads: {},
      },
    };
    results.chat_resume = {
      status: "done",
      value: { text: "written", truncated: false, todos: [], history: [{ role: "assistant", content: "written" }] },
    };
    const { result } = renderHook(() => useAgentTurn());
    await act(async () => {
      await result.current.send("write it");
    });
    await act(async () => {
      await result.current.decide([{ id: "w1", approved: true }]);
    });
    await waitFor(() => expect(saved().length).toBeGreaterThan(0));
    expect(calls.find((call) => call.command === "chat_resume")?.args.chatId).toBe(sentId());
    expect(saved().every((call) => call.args.id === sentId())).toBe(true);
    // The resume is the same turn on the one channel: the start's id, not a new one.
    const startedId = calls.find((call) => call.command === "chat_start")?.args.turnId;
    expect(startedId).toBe(`${sentId()}/turn-1`);
    expect(calls.find((call) => call.command === "chat_resume")?.args.turnId).toBe(startedId);
  });

  test("a resume gets the plan written before its approval card, not the previous turn's", async () => {
    results.chat_load = { record: { id: "kept", title: "t", createdAt: 1, updatedAt: 2, messages: [], blocks: [], todos: [], plan: "# Old" } };
    results.chat_start = (args: Record<string, unknown>) => {
      emit({ turnId: args.turnId, seq: 1, round: 1, type: "toolCall", payload: { id: "p1", name: "writePlan", arguments: JSON.stringify({ content: "# Current" }) } });
      emit({ turnId: args.turnId, seq: 2, round: 1, type: "toolResult", payload: { id: "p1", result: { result: "planWritten", lines: 1 } } });
      return {
        status: "pendingApproval",
        value: { history: [], round: 1, budgetUsed: 1, eventSeq: 3, calls: [{ id: "w1", name: "writeFile", arguments: "{}", requiresConfirmation: true }], todos: [], reads: {} },
      };
    };
    results.chat_resume = done("written");
    const { result } = renderHook(() => useAgentTurn());
    await act(async () => result.current.open("kept"));
    await act(async () => result.current.send("plan it"));
    expect(result.current.turn.status).toBe("awaitingApproval");

    await act(async () => result.current.decide([{ id: "w1", approved: true }]));
    expect(calls.find((call) => call.command === "chat_resume")?.args.plan).toBe("# Current");
  });

  // F-8.5: "always allow" holds in the folder of the chat whose card it was,
  // and the backend finds that folder by the chat — the same one the resume names.
  test("always allow names the card's chat, as the resume does", async () => {
    results.chat_start = {
      status: "pendingApproval",
      value: { history: [], round: 1, budgetUsed: 1, eventSeq: 1, calls: [{ id: "w1", name: "writeFile", arguments: "{}", requiresConfirmation: true }], todos: [], reads: {} },
    };
    results.chat_resume = done("written");
    const { result } = renderHook(() => useAgentTurn());
    await act(async () => result.current.send("write it"));
    await act(async () => result.current.decide([{ id: "w1", approved: true }], ["writeFile"]));

    const allowed = calls.find((call) => call.command === "approval_always_allow")?.args;
    const resumed = calls.find((call) => call.command === "chat_resume")?.args;
    expect(allowed?.tool).toBe("writeFile");
    expect(allowed?.chatId).toBeTruthy();
    expect(allowed?.chatId).toBe(resumed?.chatId);
  });

  test("a refused resume keeps the approval card and its checkpoint", async () => {
    const checkpoint = {
      history: [],
      round: 1,
      budgetUsed: 1,
      eventSeq: 3,
      calls: [{ id: "w1", name: "writeFile", arguments: "{}", requiresConfirmation: true }],
      todos: [],
      reads: {},
    };
    results.chat_start = { status: "pendingApproval", value: checkpoint };
    results.chat_resume = new Error("the parallel-turns limit");
    const { result } = renderHook(() => useAgentTurn());
    await act(async () => result.current.send("write it"));
    await act(async () => result.current.decide([{ id: "w1", approved: true }]));

    expect(result.current.turn.status).toBe("awaitingApproval");
    expect(result.current.turn.checkpoint).toEqual(checkpoint);
    expect(result.current.error).toContain("parallel-turns limit");
  });

  /// Two reads in flight, the first landing last: the total drawn is the
  /// second's, not the smaller one that was already out of date.
  test("a read that lands after a newer one is dropped", async () => {
    results.chat_load = { record: { id: "kept", title: "t", createdAt: 1, updatedAt: 2, messages: [], blocks: [], todos: [] } };
    results.chat_compact = null;
    const pending: ((rows: unknown) => void)[] = [];
    results.daily_metrics = (args: Record<string, unknown>) =>
      (args.metrics as string[])[0] === "chatTokens" ? new Promise((resolve) => pending.push(resolve)) : Promise.resolve([]);
    const row = (value: number) => [{ day: "2026-10-26", metric: "chatTokens", key: "kept", value }];
    const { result } = renderHook(() => useAgentTurn({ spentShown: true }));
    await act(async () => {
      await result.current.open("kept");
    });
    await waitFor(() => expect(pending.length).toBe(2));
    await act(async () => {
      await result.current.compact(true);
    });
    await waitFor(() => expect(pending.length).toBe(3));

    await act(async () => {
      pending[2](row(50));
    });
    await waitFor(() => expect(result.current.spent).toBe(50));
    await act(async () => {
      pending[1](row(5));
      pending[0]([]);
    });
    expect(result.current.spent).toBe(50);
  });
});

describe("the context estimate", () => {
  /// The meter has to have something to show before the first message: an
  /// empty conversation still costs the prompt and the tool schemas.
  test("is asked for on the first render, with an empty history", async () => {
    results.chat_context_usage = {
      instructions: 1_000,
      skills: 0,
      tools: 3_000,
      mcp: 0,
      conversation: 0,
      total: 4_000,
      limit: null,
      compactsAt: null,
    };
    const { result } = renderHook(() => useAgentTurn());

    await waitFor(() => expect(result.current.context?.total).toBe(4_000));
    expect(calls).toContainEqual({
      command: "chat_context_usage",
      args: { chatId: expect.any(String), messages: [], folderless: false },
    });
  });

  test("switching prompts refreshes the idle estimate and discards older readings", async () => {
    const estimate: ContextUsage = {
      instructions: 2_000,
      skills: 0,
      tools: 3_000,
      mcp: 0,
      conversation: 0,
      total: 5_000,
      limit: null,
      compactsAt: null,
    };
    let finishFirst!: (usage: ContextUsage) => void;
    results.chat_context_usage = new Promise<ContextUsage>((resolve) => { finishFirst = resolve; });
    const { result, rerender } = renderHook(({ prompt }: { prompt: AgentPrompt }) => useAgentTurn({ agentPrompt: prompt }), {
      initialProps: { prompt: "variant-1" },
    });

    results.chat_context_usage = estimate;
    rerender({ prompt: "variant-2" });
    await waitFor(() => expect(result.current.context?.total).toBe(5_000));

    await act(async () => finishFirst({ ...estimate, instructions: 1_000, total: 4_000 }));
    expect(result.current.context?.total).toBe(5_000);
  });

  /// A chat just opened has no estimate yet: the Overview holds the card's
  /// place until the first read lands — and lets it go when that read fails,
  /// or the placeholder would stand for good.
  test("is pending until its first read lands, and not after one fails", async () => {
    results.chat_context_usage = new Error("no model");
    const { result } = renderHook(() => useAgentTurn());
    expect(result.current.contextPending).toBe(true);
    await waitFor(() => expect(result.current.contextPending).toBe(false));
    expect(result.current.context).toBeNull();
  });

  /// It is an estimate over the history, so it has to be asked again once the
  /// history is shorter — otherwise the meter still reads full after a fold.
  test("is asked again after the conversation was folded", async () => {
    results.chat_compact = { history: [{ role: "user", content: "summary" }], folded: 9 };
    const { result } = renderHook(() => useAgentTurn());
    await waitFor(() =>
      expect(calls.some((call) => call.command === "chat_context_usage")).toBe(true),
    );
    calls.length = 0;

    await act(async () => {
      await result.current.compact(true);
    });

    const chatId = calls.find((call) => call.command === "chat_compact")?.args.chatId;
    expect(chatId).toEqual(expect.any(String));
    expect(calls).toContainEqual({
      command: "chat_context_usage",
      args: { chatId, messages: [{ role: "user", content: "summary" }], folderless: false },
    });
  });
});

describe("saving", () => {
  test("a finished turn is written down, with both lists", async () => {
    results.chat_start = done("here you go");
    const { result } = renderHook(() => useAgentTurn());

    await act(async () => {
      await result.current.send("fix the parser");
    });
    await waitFor(() => expect(saved()).toHaveLength(1));

    const args = saved()[0].args;
    expect(args.messages).toEqual([
      { role: "user", content: "fix the parser" },
      { role: "assistant", content: "here you go" },
    ]);
    // The transcript, not a reconstruction of it from the messages — with
    // how long the agent worked on it, so a reopened chat still says so.
    expect(args.blocks).toEqual([
      { kind: "user", id: "user:0", text: "fix the parser", workedMs: expect.any(Number) },
    ]);
    expect(result.current.chatId).toBe(args.id as string);
  });

  test("the second turn of a conversation goes to the same chat", async () => {
    results.chat_start = done("one");
    const { result } = renderHook(() => useAgentTurn());

    await act(async () => {
      await result.current.send("first");
    });
    await waitFor(() => expect(saved()).toHaveLength(1));
    const first = saved()[0].args.id;

    await act(async () => {
      await result.current.send("second");
    });
    await waitFor(() => expect(saved()).toHaveLength(2));

    expect(saved()[1].args.id).toBe(first as string);
  });

  /// A card whose window went away: the backend keeps the question, and the
  /// chat opens with it again — over the paused turn's own transcript — instead
  /// of refusing every message with "waiting for approval".
  test("a card the backend kept is drawn again, over its own turn", async () => {
    const checkpoint = {
      history: [
        { role: "user", content: "write it" },
        { role: "assistant", content: null, toolCalls: [{ id: "w1", name: "writeFile", arguments: "{}" }] },
      ],
      round: 1,
      budgetUsed: 2,
      eventSeq: 5,
      calls: [{ id: "w1", name: "writeFile", arguments: "{}", requiresConfirmation: true }],
      todos: [],
      reads: {},
    };
    results.chat_load = {
      record: {
        schemaVersion: 1,
        id: "kept",
        workspace: "/repo",
        title: "earlier",
        createdAt: 1,
        updatedAt: 2,
        messages: [{ role: "user", content: "write it" }],
        blocks: [
          { kind: "user", id: "user:0", text: "earlier" },
          { kind: "user", id: "user:1", text: "write it" },
        ],
        todos: [],
      },
      paused: { turnId: "kept/turn-3", from: 1, checkpoint },
    };
    // A resume is answered with its history, not the request it was sent — and
    // with the events of the round it goes on to run, numbered on from the
    // checkpoint the card came with.
    results.chat_resume = (args: Record<string, unknown>) => {
      const turnId = args.turnId as string;
      emit({ turnId, seq: 6, round: 2, type: "toolCall", payload: { id: "w1", name: "writeFile", arguments: "{}" } });
      emit({ turnId, seq: 7, round: 2, type: "toolResult", payload: { id: "w1", result: { result: "written" } } });
      return { status: "done", value: { text: "written", truncated: false, todos: [], history: [] } };
    };
    const { result } = renderHook(() => useAgentTurn());

    await act(async () => {
      await result.current.open("kept");
    });

    expect(result.current.turn.status).toBe("awaitingApproval");
    expect(result.current.turn.blocks.map((block) => block.kind)).toEqual(["user", "user", "approval"]);

    await act(async () => {
      await result.current.decide([{ id: "w1", approved: true }]);
    });
    await drawn();

    // The answer streams into this window: it subscribed to the paused turn
    // before asking, and the round's events follow the checkpoint's count.
    expect(result.current.turn.blocks.find((block) => block.kind === "tool")).toMatchObject({ status: "done" });

    const resumed = calls.find((call) => call.command === "chat_resume")?.args;
    expect(resumed?.turnId).toBe("kept/turn-3");
    expect(resumed?.checkpoint).toEqual(checkpoint);
    // The save that ends it folds that turn — a fresh id would journal the
    // history before the pause twice.
    await waitFor(() => expect(saved()).toHaveLength(1));
    expect(saved()[0].args.turnId).toBe("kept/turn-3");
    expect((saved()[0].args.blocks as Block[]).some((block) => block.kind === "tool")).toBe(true);
  });

  /// A note typed into a card's turn after it is resumed is addressed to that
  /// turn — the backend's, left for this window to continue.
  test("a note typed into a kept card's turn is addressed to its id", async () => {
    const checkpoint = {
      history: [],
      round: 1,
      budgetUsed: 1,
      eventSeq: 3,
      calls: [{ id: "w1", name: "writeFile", arguments: "{}", requiresConfirmation: true }],
      todos: [],
      reads: {},
    };
    results.chat_load = {
      record: { schemaVersion: 1, id: "kept", workspace: "/repo", title: "t", createdAt: 1, updatedAt: 2, messages: [], blocks: [], todos: [] },
      paused: { turnId: "kept/turn-3", from: 0, checkpoint },
    };
    results.chat_resume = () => new Promise(() => {});
    results.chat_steer = "note-1";
    const { result } = renderHook(() => useAgentTurn());
    await act(async () => {
      await result.current.open("kept");
    });
    act(() => {
      void result.current.decide([{ id: "w1", approved: true }]);
    });
    await waitFor(() => expect(result.current.turn.status).toBe("running"));

    await act(async () => {
      await result.current.send("keep the tests green");
    });
    expect(calls.find((call) => call.command === "chat_steer")?.args).toMatchObject({ text: "keep the tests green", turnId: "kept/turn-3" });
  });

  /// The record may hold a card from an older turn, which the window drops:
  /// `from` counts the blocks the window draws, so the paused turn's slice
  /// begins right after the record's turns — and the journal follows it.
  test("a card in the saved transcript does not move the turn's slice", async () => {
    const checkpoint = {
      history: [{ role: "user", content: "write it" }],
      round: 1,
      budgetUsed: 0,
      eventSeq: 4,
      calls: [{ id: "w1", name: "writeFile", arguments: "{}", requiresConfirmation: true }],
      todos: [],
      reads: {},
    };
    results.chat_load = {
      record: {
        schemaVersion: 1,
        id: "kept",
        workspace: "/repo",
        title: "earlier",
        createdAt: 1,
        updatedAt: 2,
        messages: [{ role: "user", content: "write it" }],
        blocks: [
          { kind: "user", id: "user:0", text: "earlier" },
          { kind: "approval", id: "approval:1", round: 1, calls: [] },
          { kind: "user", id: "user:1", text: "write it" },
        ],
        todos: [],
      },
      paused: { turnId: "kept/turn-3", from: 1, checkpoint },
    };
    results.chat_resume = (args: Record<string, unknown>) => {
      const turnId = args.turnId as string;
      emit({ turnId, seq: 5, round: 2, type: "roundCompleted", payload: { text: "written" } });
      return { status: "done", value: { text: "written", truncated: false, todos: [], history: [] } };
    };
    const { result } = renderHook(() => useAgentTurn());

    await act(async () => {
      await result.current.open("kept");
    });
    expect(result.current.turn.blocks.map((block) => block.kind)).toEqual(["user", "user", "approval"], "the old card is not drawn");

    await act(async () => {
      await result.current.decide([{ id: "w1", approved: true }]);
    });
    await waitFor(() => expect(calls.some((call) => call.command === "chat_journal_blocks")).toBe(true));
    const journaled = calls.find((call) => call.command === "chat_journal_blocks")!;
    expect(journaled.args.from).toBe(1, "the one block drawn before the turn, not two");
    expect((journaled.args.blocks as Block[]).map((block) => block.kind)).toEqual(["user", "message"]);
    expect((journaled.args.blocks as Block[])[0]).toMatchObject({ kind: "user", text: "write it" });
  });

  /// Reading is not a change. Saving here would also reorder the sidebar,
  /// which lists by when a chat was last written to.
  test("opening a chat does not write it straight back", async () => {
    results.chat_load = {
      record: {
        schemaVersion: 1,
        id: "kept",
        workspace: "/repo",
        title: "earlier",
        createdAt: 1,
        updatedAt: 2,
        messages: [{ role: "user", content: "earlier" }],
        blocks: [{ kind: "user", id: "user:0", text: "earlier" }],
        todos: [],
      },
    };
    const { result } = renderHook(() => useAgentTurn());

    await act(async () => {
      await result.current.open("kept");
    });

    expect(saved()).toEqual([]);
    expect(result.current.chatId).toBe("kept");
    expect(result.current.turn.blocks).toHaveLength(1);
  });

  /// What was said carries on from where the transcript left off — otherwise
  /// the model answers the next question having forgotten the last one.
  test("a reopened chat continues its own history", async () => {
    results.chat_load = {
      record: {
        schemaVersion: 1,
        id: "kept",
        workspace: "/repo",
        title: "earlier",
        createdAt: 1,
        updatedAt: 2,
        messages: [
          { role: "user", content: "earlier" },
          { role: "assistant", content: "answered" },
        ],
        blocks: [],
        todos: [],
      },
    };
    results.chat_start = done("still here");
    const { result } = renderHook(() => useAgentTurn());

    await act(async () => {
      await result.current.open("kept");
    });
    await act(async () => {
      await result.current.send("and now?");
    });

    const started = calls.find((call) => call.command === "chat_start");
    expect(started?.args.messages).toEqual([
      { role: "user", content: "earlier" },
      { role: "assistant", content: "answered" },
      { role: "user", content: "and now?" },
    ]);
  });

  /// A turn that paused is not over: its last tool call has been asked about
  /// and not yet answered, and a transcript saved here has a hole in it.
  test("a turn waiting for approval is not written down yet", async () => {
    results.chat_start = {
      status: "pendingApproval",
      value: {
        history: [],
        round: 1,
        budgetUsed: 1,
        eventSeq: 3,
        calls: [{ id: "w1", name: "writeFile", arguments: "{}", requiresConfirmation: true }],
        todos: [],
        reads: {},
      },
    };
    const { result } = renderHook(() => useAgentTurn());

    await act(async () => {
      await result.current.send("write it");
    });

    expect(result.current.turn.status).toBe("awaitingApproval");
    expect(saved()).toEqual([]);

    await act(async () => {
      await result.current.send("after the card");
    });
    expect(result.current.queued.map((item) => item.text)).toEqual(["after the card"]);
    expect(calls.filter((call) => call.command === "chat_start")).toHaveLength(1);
  });

  /// The box is handed over whole while a card shows: a picture attached to
  /// it would otherwise be taken by the composer and dropped here.
  test("a picture sent while a card shows waits with the message", async () => {
    const picture = { mediaType: "image/png" as const, data: "PNG", width: 2, height: 2 };
    results.chat_start = {
      status: "pendingApproval",
      value: { history: [], round: 1, budgetUsed: 1, eventSeq: 3, calls: [], todos: [], reads: {} },
    };
    const { result } = renderHook(() => useAgentTurn());
    await act(async () => {
      await result.current.send("write it");
    });

    await act(async () => {
      await result.current.send("", undefined, [picture]);
    });

    expect(result.current.queued).toMatchObject([{ text: "", images: [picture] }]);
  });

  test("starting a new chat leaves the old one where it is", async () => {
    results.chat_start = done("one");
    const { result } = renderHook(() => useAgentTurn());

    await act(async () => {
      await result.current.send("first");
    });
    await waitFor(() => expect(saved()).toHaveLength(1));
    const first = saved()[0].args.id;

    act(() => result.current.reset());
    await act(async () => {
      await result.current.send("second");
    });
    await waitFor(() => expect(saved()).toHaveLength(2));

    expect(saved()[1].args.id).not.toBe(first as string);
    expect(saved()[1].args.messages).toEqual([
      { role: "user", content: "second" },
      { role: "assistant", content: "one" },
    ]);
  });
});

describe("branching", () => {
  async function twoTurns() {
    results.chat_start = done("answer");
    const hook = renderHook(() => useAgentTurn());
    await act(async () => {
      await hook.result.current.send("first");
    });
    await waitFor(() => expect(saved()).toHaveLength(1));
    await act(async () => {
      await hook.result.current.send("second");
    });
    await waitFor(() => expect(saved()).toHaveLength(2));
    return hook;
  }

  /// A new chat from the point before the message, which comes back to be
  /// changed. The original is not written to again.
  test("starts a new chat from before the message and hands it back", async () => {
    const { result } = await twoTurns();
    const original = result.current.chatId;
    expect([...(result.current.branchable ?? [])].sort()).toEqual(["user:0", "user:1"]);

    act(() => result.current.branch("user:1"));

    expect(result.current.chatId).toBeNull();
    expect(result.current.draft?.text).toBe("second");
    expect(result.current.turn.blocks.map((b) => b.kind)).toEqual(["user", "notice"]);
    expect(saved()).toHaveLength(2);

    results.chat_start = done("another answer");
    await act(async () => {
      await result.current.send("second, differently");
    });
    await waitFor(() => expect(saved()).toHaveLength(3));

    const branch = saved()[2].args;
    expect(branch.id).not.toBe(original as string);
    expect(branch.branchedFrom).toBe(original as string);
    expect(branch.messages).toEqual([
      { role: "user", content: "first" },
      { role: "assistant", content: "answer" },
      { role: "user", content: "second, differently" },
      { role: "assistant", content: "another answer" },
    ]);
  });

  /// `/fork`: the whole conversation in a new chat, nothing handed back, and
  /// saved at once — a row in the sidebar before anything is sent to it.
  test("a fork copies the whole conversation into a new chat, saved at once", async () => {
    const { result } = await twoTurns();
    const original = result.current.chatId;

    act(() => result.current.branch());

    expect(result.current.draft).toBeNull();
    expect(result.current.turn.blocks.map((b) => b.kind)).toEqual(["user", "user", "notice"]);
    await waitFor(() => expect(saved()).toHaveLength(3));

    const fork = saved()[2].args;
    expect(fork.id).not.toBe(original as string);
    expect(fork.id).toBe(result.current.chatId as string);
    expect(fork.branchedFrom).toBe(original as string);
    expect(fork.messages).toEqual(saved()[1].args.messages);

    results.chat_start = done("third answer");
    await act(async () => {
      await result.current.send("third");
    });
    await waitFor(() => expect(saved()).toHaveLength(4));
    expect(saved()[3].args.id).toBe(fork.id);
    expect(saved()[3].args.messages).toHaveLength(6);
  });

  /// A fork is saved at once: in the folder on screen, not the backend's active one.
  test("a fork is saved in the folder the window shows", async () => {
    results.chat_start = done("answer");
    const { result } = renderHook(() => useAgentTurn({ folder: "/a" }));
    await act(async () => {
      await result.current.send("first");
    });
    await waitFor(() => expect(result.current.chatId).not.toBeNull());
    const before = saved().length;
    act(() => result.current.branch());
    await waitFor(() => expect(saved()).toHaveLength(before + 1));
    expect(saved().at(-1)?.args.branchedFrom).not.toBeNull();
    expect(saved().at(-1)?.args.workspace).toBe("/a");
  });

  /// The plan the original wrote in its last turn is copied with the fork.
  test("a fork of a chat whose last turn wrote a plan keeps it", async () => {
    results.chat_load = { record: branchRecord };
    const { result } = renderHook(() => useAgentTurn());
    await act(async () => {
      await result.current.open("b");
    });

    act(() => result.current.branch());
    await waitFor(() => expect(saved()).toHaveLength(1));
    expect(saved()[0].args.plan).toBe("# Plan");
  });

  /// What an answer left open is dropped by the next request, and the model is
  /// sent the list as it stands — except the plan handed over to be implemented.
  test("a new message drops what the last answer left open", async () => {
    results.chat_start = (args: Record<string, unknown>) => ({
      status: "done",
      value: {
        text: "ok",
        truncated: false,
        todos: [
          { id: "t1", title: "read", status: "completed" },
          { id: "t2", title: "fix", status: "inProgress" },
          { id: "t3", title: "test", status: "pending" },
        ],
        history: args.messages,
      },
    });
    const { result } = renderHook(() => useAgentTurn());
    await act(async () => {
      await result.current.send("first");
    });
    await act(async () => {
      await result.current.send("something else");
    });
    const sent = calls.filter((call) => call.command === "chat_start")[1]?.args.todos as { status: string }[];
    expect(sent.map((task) => task.status)).toEqual(["completed", "cancelled", "cancelled"]);
  });

  test("the plan handed over keeps its checklist", async () => {
    results.chat_start = (args: Record<string, unknown>) => ({
      status: "done",
      value: { text: "ok", truncated: false, todos: [{ id: "t1", title: "fix", status: "inProgress" }], history: args.messages },
    });
    const { result } = renderHook(() => useAgentTurn());
    await act(async () => {
      await result.current.send("plan it");
    });
    await act(async () => {
      await result.current.send("Implement the plan above.", undefined, [], true);
    });
    const sent = calls.filter((call) => call.command === "chat_start")[1]?.args.todos as { status: string }[];
    expect(sent.map((task) => task.status)).toEqual(["inProgress"]);
  });

  test("a fork keeps the checklist", async () => {
    results.chat_start = (args: Record<string, unknown>) => ({
      status: "done",
      value: { text: "ok", truncated: false, todos: [{ id: "1", title: "later", status: "pending" }], history: args.messages },
    });
    const { result } = renderHook(() => useAgentTurn());
    await act(async () => {
      await result.current.send("first");
    });

    act(() => result.current.branch());
    expect(result.current.checklist).toHaveLength(1);
  });

  test("an empty chat is not forked", () => {
    const { result } = renderHook(() => useAgentTurn());
    act(() => result.current.branch());
    expect(result.current.turn.blocks).toEqual([]);
  });

  /// The checklist kept is the latest one, and part of it may be work done
  /// after the branch point.
  test("the branch starts without the checklist", async () => {
    results.chat_start = (args: Record<string, unknown>) => ({
      status: "done",
      value: { text: "ok", truncated: false, todos: [{ id: "1", title: "later", status: "completed" }], history: args.messages },
    });
    const { result } = renderHook(() => useAgentTurn());
    await act(async () => {
      await result.current.send("first");
    });
    expect(result.current.checklist).toHaveLength(1);

    act(() => result.current.branch("user:0"));
    expect(result.current.checklist).toEqual([]);
  });

  test("a chat opened again remembers it is a branch", async () => {
    results.chat_load = {
      record: {
        schemaVersion: 1,
        id: "b",
        workspace: "/repo",
        title: "first",
        createdAt: 1,
        updatedAt: 2,
        messages: [],
        blocks: [],
        todos: [],
        branchedFrom: "a",
      },
    };
    results.chat_start = done("ok");
    const { result } = renderHook(() => useAgentTurn());
    await act(async () => {
      await result.current.open("b");
    });
    await act(async () => {
      await result.current.send("more");
    });
    await waitFor(() => expect(saved()).toHaveLength(1));
    expect(saved()[0].args.branchedFrom).toBe("a");
  });

  const branchRecord = {
    schemaVersion: 1,
    id: "b",
    workspace: "/repo",
    title: "first",
    createdAt: 1,
    updatedAt: 2,
    messages: [
      { role: "user", content: "first" },
      { role: "assistant", content: "planned" },
      { role: "user", content: "second" },
    ],
    blocks: [
      { kind: "user", id: "user:0", text: "first" },
      { kind: "tool", id: "t", round: 1, name: "writePlan", arguments: JSON.stringify({ content: "# Plan" }), status: "done", output: "" },
      { kind: "user", id: "user:2", text: "second" },
    ],
    todos: [],
    plan: "# Plan",
    branchedFrom: "a",
  };

  /// The plan a branch starts with is the one written before its point, not
  /// one the original chat wrote later.
  test("the branch keeps the plan written before its point, and only that", async () => {
    results.chat_load = { record: branchRecord };
    const { result } = renderHook(() => useAgentTurn());
    await act(async () => {
      await result.current.open("b");
    });

    act(() => result.current.branch("user:2"));
    expect(result.current.plan).toBe("# Plan");

    await act(async () => {
      await result.current.open("b");
    });
    act(() => result.current.branch("user:0"));
    expect(result.current.plan).toBeNull();
  });

  /// A branch's own plan edit is a save of the branch, and must not forget
  /// what it is a branch of.
  test("editing the plan of a branch keeps it a branch", async () => {
    results.chat_load = { record: branchRecord };
    const { result } = renderHook(() => useAgentTurn());
    await act(async () => {
      await result.current.open("b");
    });

    act(() => result.current.editPlan("# Changed"));
    await waitFor(() => expect(saved()).toHaveLength(1));
    expect(saved()[0].args.branchedFrom).toBe("a");
  });

  test("a new chat after a branch is not a branch", async () => {
    results.chat_load = { record: branchRecord };
    results.chat_start = done("ok");
    const { result } = renderHook(() => useAgentTurn());
    await act(async () => {
      await result.current.open("b");
    });

    act(() => result.current.reset());
    await act(async () => {
      await result.current.send("fresh");
    });
    await waitFor(() => expect(saved()).toHaveLength(1));
    expect(saved()[0].args.branchedFrom).toBeNull();
  });

  test("nothing can be branched while a turn waits for approval", async () => {
    results.chat_start = {
      status: "pendingApproval",
      value: { history: [], round: 1, budgetUsed: 1, eventSeq: 3, calls: [], todos: [], reads: {} },
    };
    const { result } = renderHook(() => useAgentTurn());
    await act(async () => {
      await result.current.send("write it");
    });

    expect(result.current.branchable).toBeNull();
    const before = result.current.turn.blocks;
    act(() => result.current.branch("user:0"));
    expect(result.current.turn.blocks).toBe(before);
  });
});

describe("a turn that fails to start", () => {
  test("says why in the transcript, not only in `error`", async () => {
    results.chat_start = new Error("provider said 401");
    const { result } = renderHook(() => useAgentTurn());

    await act(async () => {
      await result.current.send("hello");
    });

    expect(result.current.turn.status).toBe("done");
    const notice = result.current.turn.blocks.find((b) => b.kind === "notice");
    expect(notice && "text" in notice && notice.text).toBe("The turn failed: provider said 401");
  });
});

describe("the turn journal", () => {
  /// TJ-4: each round's end journals the turn's blocks — the half only the
  /// window knows — and the write is queued before the save that folds it.
  test("each round's end journals the turn's blocks, before the save that folds them", async () => {
    let end: () => void = () => {};
    results.chat_start = (args: Record<string, unknown>) => new Promise((resolve) => (end = () => resolve(done("ok")(args))));
    const { result } = renderHook(() => useAgentTurn());
    act(() => void result.current.send("go"));
    await waitFor(() => expect(result.current.turn.status).toBe("running"));
    const started = calls.find((c) => c.command === "chat_start")!;
    const turnId = started.args.turnId as string;
    const chatId = started.args.chatId as string;

    act(() => emit({ turnId, seq: 1, round: 1, type: "roundCompleted", payload: { text: "working" } }));
    await waitFor(() => expect(calls.some((c) => c.command === "chat_journal_blocks")).toBe(true));
    const journaled = calls.find((c) => c.command === "chat_journal_blocks")!;
    expect(journaled.args.id).toBe(chatId);
    expect(journaled.args.turnId).toBe(turnId);
    expect(journaled.args.from).toBe(0);
    expect((journaled.args.blocks as Block[]).map((b) => b.kind)).toEqual(["user", "message"]);

    await act(async () => end());
    await waitFor(() => expect(saved().length).toBeGreaterThan(0));
    const commands = calls.map((c) => c.command);
    expect(commands.indexOf("chat_journal_blocks")).toBeLessThan(commands.lastIndexOf("chat_save"));
    // The save names the turn it ends: only that turn's journal folds, and
    // the next turn's base — already written — survives the delete.
    expect(saved().at(-1)!.args.turnId).toBe(turnId);
  });

  /// In a chat with earlier turns the journal carries only this turn's
  /// slice, and `from` says where it joins the saved transcript — the
  /// recovery splices the earlier turns back in front of it.
  test("the slice joins the saved transcript where the turn began", async () => {
    const savedBlocks: Block[] = [
      { kind: "user", id: "user:0", text: "first" },
      { kind: "message", id: "message:1:1", round: 1, text: "answered" },
    ];
    results.chat_load = { record: { id: "kept", title: "t", createdAt: 1, updatedAt: 2, messages: [], blocks: savedBlocks, todos: [], plan: null } };
    let end: () => void = () => {};
    results.chat_start = (args: Record<string, unknown>) => new Promise((resolve) => (end = () => resolve(done("ok")(args))));
    const { result } = renderHook(() => useAgentTurn());
    await act(async () => result.current.open("kept"));
    act(() => void result.current.send("second"));
    await waitFor(() => expect(result.current.turn.status).toBe("running"));
    const turnId = calls.find((c) => c.command === "chat_start")!.args.turnId as string;

    act(() => emit({ turnId, seq: 1, round: 1, type: "roundCompleted", payload: { text: "working" } }));
    await waitFor(() => expect(calls.some((c) => c.command === "chat_journal_blocks")).toBe(true));
    const journaled = calls.find((c) => c.command === "chat_journal_blocks")!;
    expect(journaled.args.from).toBe(savedBlocks.length);
    expect((journaled.args.blocks as Block[])[0]).toMatchObject({ kind: "user", text: "second" });

    await act(async () => end());
    await waitFor(() => expect(result.current.turn.status).toBe("done"));
  });

  /// Best-effort: a journal write that fails costs crash protection, not
  /// the turn — the turn ends and saves as it always did.
  test("a journal write that fails does not fail the turn", async () => {
    results.chat_journal_blocks = new Error("disk full");
    let end: () => void = () => {};
    results.chat_start = (args: Record<string, unknown>) => new Promise((resolve) => (end = () => resolve(done("ok")(args))));
    const { result } = renderHook(() => useAgentTurn());
    act(() => void result.current.send("go"));
    await waitFor(() => expect(result.current.turn.status).toBe("running"));
    const turnId = calls.find((c) => c.command === "chat_start")!.args.turnId as string;

    act(() => emit({ turnId, seq: 1, round: 1, type: "roundCompleted", payload: { text: "working" } }));
    await act(async () => end());
    await waitFor(() => expect(result.current.turn.status).toBe("done"));
    expect(result.current.error).toBeNull();
    await waitFor(() => expect(saved().length).toBeGreaterThan(0));
  });
});

describe("a turn that fails after doing work", () => {
  const recovery = {
    history: [
      { role: "user", content: "fix it" },
      { role: "assistant", content: null, toolCalls: [{ id: "r1", name: "readFile", arguments: '{"path":"a.rs"}' }] },
      { role: "tool", content: "fn one() {}", toolCallId: "r1" },
    ],
    todos: [{ id: "t1", title: "read", status: "completed" }],
    plan: "# The plan",
  };

  /// TJ-2: the failure carries the history as of the last completed round.
  /// It is saved as a finished turn is, and the next message is sent with it
  /// — the model knows what it read, not only what the user asked.
  test("the work it did is saved, and the next message is sent with it", async () => {
    results.chat_start = () => Promise.reject({ message: rawError("peer closed connection"), recovery });
    const { result } = renderHook(() => useAgentTurn());

    await act(async () => {
      await result.current.send("fix it");
    });

    expect(result.current.turn.status).toBe("done");
    const notice = result.current.turn.blocks.find((b) => b.kind === "notice");
    expect(notice && "text" in notice && notice.text).toBe("The turn failed: peer closed connection");
    expect(result.current.error).toBe("peer closed connection");
    await waitFor(() => expect(saved().length).toBeGreaterThanOrEqual(1));
    const last = saved().at(-1)!;
    expect(last.args.messages).toEqual(recovery.history);
    expect(last.args.todos).toEqual(recovery.todos);
    expect(last.args.plan).toBe("# The plan");

    results.chat_start = done("back");
    await act(async () => {
      await result.current.send("continue");
    });
    expect(calls.filter((c) => c.command === "chat_start")[1]?.args.messages).toEqual([
      ...recovery.history,
      { role: "user", content: "continue" },
    ]);
  });

  /// The turn wrote no plan: the window's own plan stands, not erased by
  /// the recovery's `null`.
  test("a recovery without a plan keeps the window's plan", async () => {
    results.chat_load = { record: { id: "kept", title: "t", createdAt: 1, updatedAt: 2, messages: [], blocks: [], todos: [], plan: "# Kept" } };
    results.chat_start = () => Promise.reject({ message: rawError("peer closed connection"), recovery: { ...recovery, plan: null } });
    const { result } = renderHook(() => useAgentTurn());
    await act(async () => result.current.open("kept"));
    await act(async () => result.current.send("fix it"));
    await waitFor(() => expect(saved().length).toBeGreaterThan(0));
    expect(saved().at(-1)!.args.plan).toBe("# Kept");
  });

  /// A failure with nothing to keep — a refused start — leaves the history
  /// as it was: the user's message, not a reconstruction.
  test("a plain refusal keeps what was sent, as before", async () => {
    results.chat_start = new Error("provider said 401");
    const { result } = renderHook(() => useAgentTurn());
    await act(async () => {
      await result.current.send("hello");
    });
    await waitFor(() => expect(saved().length).toBeGreaterThanOrEqual(1));
    expect(saved().at(-1)!.args.messages).toEqual([{ role: "user", content: "hello" }]);
  });

  /// A resume that fails mid-turn keeps the work and drops the card: the
  /// calls it asked about already ran, and deciding them again would run
  /// them twice.
  test("a resume that fails keeps the work and drops the card", async () => {
    results.chat_start = {
      status: "pendingApproval",
      value: {
        history: [],
        round: 1,
        budgetUsed: 1,
        eventSeq: 3,
        calls: [{ id: "w1", name: "writeFile", arguments: "{}", requiresConfirmation: true }],
        todos: [],
        reads: {},
      },
    };
    results.chat_resume = () => Promise.reject({ message: rawError("peer closed connection"), recovery });
    const { result } = renderHook(() => useAgentTurn());
    await act(async () => result.current.send("write it"));
    expect(result.current.turn.status).toBe("awaitingApproval");

    await act(async () => result.current.decide([{ id: "w1", approved: true }]));

    expect(result.current.turn.status).toBe("done");
    const notice = result.current.turn.blocks.find((b) => b.kind === "notice");
    expect(notice && "text" in notice && notice.text).toBe("The turn failed: peer closed connection");
    await waitFor(() => expect(saved().length).toBeGreaterThan(0));
    expect(saved().at(-1)!.args.messages).toEqual(recovery.history);
  });
});

describe("what the next message is sent with", () => {
  /// The model answers a follow-up from what it read, not from what it
  /// happened to repeat in its answer.
  test("the turn's calls and results, not only its answer", async () => {
    const read = [
      { role: "assistant", content: null, toolCalls: [{ id: "r1", name: "readFile", arguments: '{"path":"a.rs"}' }] },
      { role: "tool", content: "All 1 lines:\nfn one() {}", toolCallId: "r1" },
    ];
    results.chat_start = (args: Record<string, unknown>) => ({
      status: "done",
      value: { text: "read it", truncated: false, todos: [], history: [...(args.messages as unknown[]), ...read, { role: "assistant", content: "read it" }] },
    });
    const { result } = renderHook(() => useAgentTurn());
    await act(async () => {
      await result.current.send("read a.rs");
    });
    await act(async () => {
      await result.current.send("and now?");
    });

    const second = calls.filter((call) => call.command === "chat_start")[1];
    expect(second?.args.messages).toEqual([
      { role: "user", content: "read a.rs" },
      ...read,
      { role: "assistant", content: "read it" },
      { role: "user", content: "and now?" },
    ]);
  });
});

describe("a burst of deltas", () => {
  /// The stream sends a delta per token and the window draws once a frame: a
  /// burst is one redraw, with every word of it, in the order it came
  /// (`docs/70-chat-thread-performance.md`, TP-3).
  test("is drawn once, with all of it", async () => {
    let renders = 0;
    let end: (status: string) => void = () => {};
    results.chat_start = (args: Record<string, unknown>) =>
      new Promise((resolve) => {
        end = (status) => resolve({ ...done("")(args), status });
      });
    const { result } = renderHook(() => {
      renders += 1;
      return useAgentTurn();
    });
    act(() => void result.current.send("go"));
    await waitFor(() => expect(result.current.turn.status).toBe("running"));
    const turnId = calls.find((call) => call.command === "chat_start")?.args.turnId as string;

    const before = renders;
    act(() => {
      for (const [seq, delta] of ["one ", "two ", "three"].entries()) {
        emit({ turnId, seq: seq + 1, round: 1, type: "delta", payload: { delta } });
      }
    });
    // Nothing is drawn before the frame.
    expect(result.current.turn.blocks.filter((block) => block.kind === "message")).toEqual([]);
    await drawn();
    const said = result.current.turn.blocks.filter((block) => block.kind === "message");
    expect(said).toHaveLength(1);
    expect(said[0]).toMatchObject({ text: "one two three" });
    expect(renders - before).toBe(1);

    await act(async () => end("done"));
  });

  /// A window that draws no frames — hidden, minimised — still gets the answer.
  test("is drawn by the timer when no frame comes", async () => {
    const frame = window.requestAnimationFrame;
    window.requestAnimationFrame = () => 0;
    try {
      let end: (status: string) => void = () => {};
      results.chat_start = (args: Record<string, unknown>) =>
        new Promise((resolve) => {
          end = (status) => resolve({ ...done("")(args), status });
        });
      const { result } = renderHook(() => useAgentTurn());
      act(() => void result.current.send("go"));
      await waitFor(() => expect(result.current.turn.status).toBe("running"));
      const turnId = calls.find((call) => call.command === "chat_start")?.args.turnId as string;

      act(() => emit({ turnId, seq: 1, round: 1, type: "delta", payload: { delta: "still drawn" } }));
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 300));
      });
      expect(result.current.turn.blocks.filter((block) => block.kind === "message")[0]).toMatchObject({ text: "still drawn" });
      await act(async () => end("done"));
    } finally {
      window.requestAnimationFrame = frame;
    }
  });
});

describe("the queue", () => {
  /** A turn held open until `end` is called with how it ended. */
  function heldTurn() {
    let end: (outcome: unknown) => void = () => {};
    let first = true;
    results.chat_start = (args: Record<string, unknown>) => {
      if (!first) return done("next")(args);
      first = false;
      return new Promise((resolve) => {
        end = (status) => resolve({ ...done("first")(args), status });
      });
    };
    return { end: (status: string) => end(status) };
  }

  const started = () => calls.filter((call) => call.command === "chat_start");

  /// Stop reaches the running turn's own chat: with two chats side by side a
  /// stop without the id would end both — or the wrong one.
  test("stop is sent for the running turn's chat", async () => {
    const turn = heldTurn();
    const { result } = renderHook(() => useAgentTurn());
    act(() => void result.current.send("fix it"));
    await waitFor(() => expect(result.current.turn.status).toBe("running"));

    await act(async () => result.current.cancel());
    expect(calls.find((call) => call.command === "chat_cancel")?.args).toEqual({ chatId: started()[0].args.chatId });

    await act(async () => turn.end("cancelled"));
  });

  /// Two sessions side by side count turns from one — the chat's key in the
  /// id is what keeps an event of the one out of the other's transcript.
  test("another session's events stay out of the transcript, and the id carries its chat", async () => {
    const ends = new Map<string, (outcome: unknown) => void>();
    results.chat_start = (args: Record<string, unknown>) =>
      new Promise((resolve) => ends.set(args.turnId as string, (status) => resolve({ ...done("ok")(args), status })));
    const first = renderHook(() => useAgentTurn());
    const second = renderHook(() => useAgentTurn());

    act(() => void first.result.current.send("one"));
    await waitFor(() => expect(first.result.current.turn.status).toBe("running"));
    act(() => void second.result.current.send("two"));
    await waitFor(() => expect(second.result.current.turn.status).toBe("running"));

    const [a, b] = started().map((call) => call.args);
    expect(a.turnId).toBe(`${a.chatId}/turn-1`);
    expect(b.turnId).toBe(`${b.chatId}/turn-1`);

    const said = (hook: typeof first) => hook.result.current.turn.blocks.filter((block) => block.kind === "message").map((block) => block.text);
    act(() => emit({ turnId: b.turnId, seq: 1, round: 1, type: "delta", payload: { delta: "the other's answer" } }));
    await drawn();
    expect(said(second)).toEqual(["the other's answer"]);
    expect(said(first)).toEqual([]);

    await act(async () => {
      ends.get(a.turnId as string)?.("done");
      ends.get(b.turnId as string)?.("done");
    });
  });

  /// The count is the chat's, not the instance's: two sessions that open the
  /// same saved chat still mint different ids on the one channel.
  test("two sessions of one saved chat mint different turn ids", async () => {
    // A chat of this test's own: the count a chat has reached lives for the
    // whole process, so a second run of the test — Bun's `--rerun-each` — would
    // otherwise start it at turn-3.
    const chatId = `shared-chat-${crypto.randomUUID()}`;
    results.chat_load = { record: { id: chatId, title: "t", createdAt: 1, updatedAt: 2, messages: [], blocks: [], todos: [] } };
    results.chat_start = done("ok");
    const first = renderHook(() => useAgentTurn());
    const second = renderHook(() => useAgentTurn());

    await act(async () => {
      await first.result.current.open(chatId);
      await second.result.current.open(chatId);
    });
    await act(async () => {
      await first.result.current.send("one");
    });
    await act(async () => {
      await second.result.current.send("two");
    });

    expect(started().map((call) => call.args.turnId)).toEqual([`${chatId}/turn-1`, `${chatId}/turn-2`]);
  });

  test("a message queued mid-turn is sent as the next turn once this one is done, not steered", async () => {
    const turn = heldTurn();
    const { result } = renderHook(() => useAgentTurn());
    act(() => void result.current.send("fix it"));
    await waitFor(() => expect(result.current.turn.status).toBe("running"));

    act(() => result.current.queue("then update the docs"));
    expect(result.current.queued.map((q) => q.text)).toEqual(["then update the docs"]);
    expect(calls.some((call) => call.command === "chat_steer")).toBe(false);

    await act(async () => turn.end("done"));
    await waitFor(() => expect(started()).toHaveLength(2));
    expect((started()[1].args.messages as { content: string }[]).at(-1)).toEqual({ role: "user", content: "then update the docs" });
    await waitFor(() => expect(result.current.queued).toEqual([]));
  });

  /// The queue holds the whole message: a screenshot attached while the turn
  /// runs goes to the model with the message, not to whatever is typed next.
  test("a message queued mid-turn takes its picture into the next turn", async () => {
    const picture = { mediaType: "image/png" as const, data: "PNG", width: 2, height: 2 };
    const turn = heldTurn();
    const { result } = renderHook(() => useAgentTurn());
    act(() => void result.current.send("fix it"));
    await waitFor(() => expect(result.current.turn.status).toBe("running"));

    act(() => result.current.queue("look at this", [picture]));
    expect(result.current.queued).toMatchObject([{ text: "look at this", images: [picture] }]);

    await act(async () => turn.end("done"));
    await waitFor(() => expect(started()).toHaveLength(2));
    expect((started()[1].args.messages as unknown[]).at(-1)).toEqual({ role: "user", content: "look at this", images: [picture] });
  });

  test("a stopped turn gives the queue back instead of starting it", async () => {
    const turn = heldTurn();
    const given: string[] = [];
    const { result } = renderHook(() => useAgentTurn({ onGiveBack: (text) => given.push(text) }));
    act(() => void result.current.send("fix it"));
    await waitFor(() => expect(result.current.turn.status).toBe("running"));
    act(() => result.current.queue("one"));
    act(() => result.current.queue("two"));

    await act(async () => turn.end("cancelled"));
    await waitFor(() => expect(result.current.queued).toEqual([]));
    expect(given).toEqual(["one\n\ntwo"]);
    expect(started()).toHaveLength(1);
  });

  /// What was held but never sent comes home whole: the words and the
  /// pictures. A screenshot lost here was never seen by anyone.
  test("a stopped turn gives the queued pictures back with the words", async () => {
    const picture = { mediaType: "image/png" as const, data: "PNG", width: 2, height: 2 };
    const turn = heldTurn();
    const given: { text: string; images?: unknown[] }[] = [];
    const { result } = renderHook(() => useAgentTurn({ onGiveBack: (text, images) => given.push({ text, images }) }));
    act(() => void result.current.send("fix it"));
    await waitFor(() => expect(result.current.turn.status).toBe("running"));
    act(() => result.current.queue("look at this", [picture]));

    await act(async () => turn.end("cancelled"));
    await waitFor(() => expect(given).toEqual([{ text: "look at this", images: [picture] }]));
    expect(started()).toHaveLength(1);
  });

  test("a failed turn gives the queue back too", async () => {
    let fail: (reason: string) => void = () => {};
    results.chat_start = () => new Promise((_, reject) => (fail = reject));
    const given: string[] = [];
    const { result } = renderHook(() => useAgentTurn({ onGiveBack: (text) => given.push(text) }));
    act(() => void result.current.send("fix it"));
    await waitFor(() => expect(result.current.turn.status).toBe("running"));
    act(() => result.current.queue("one"));

    await act(async () => fail("provider said 500"));
    await waitFor(() => expect(given).toEqual(["one"]));
    expect(started()).toHaveLength(1);
  });

  /// A message that was only a picture has no words to come back with: the
  /// call says so, rather than being skipped for its empty text.
  test("a queued picture with no words comes back as one", async () => {
    const picture = { mediaType: "image/png" as const, data: "PNG", width: 2, height: 2 };
    const turn = heldTurn();
    const given: { text: string; images?: unknown[] }[] = [];
    const { result } = renderHook(() => useAgentTurn({ onGiveBack: (text, images) => given.push({ text, images }) }));
    act(() => void result.current.send("fix it"));
    await waitFor(() => expect(result.current.turn.status).toBe("running"));
    act(() => result.current.queue("", [picture]));

    await act(async () => turn.end("cancelled"));
    await waitFor(() => expect(given).toEqual([{ text: "", images: [picture] }]));
  });

  test("a row taken out goes back, and the rest stays", async () => {
    heldTurn();
    const given: string[] = [];
    const { result } = renderHook(() => useAgentTurn({ onGiveBack: (text) => given.push(text) }));
    act(() => void result.current.send("fix it"));
    await waitFor(() => expect(result.current.turn.status).toBe("running"));
    act(() => result.current.queue("one"));
    act(() => result.current.queue("two"));

    act(() => result.current.unqueue(result.current.queued[0].id));
    expect(given).toEqual(["one"]);
    expect(result.current.queued.map((q) => q.text)).toEqual(["two"]);
  });

  /// A row is taken back whole: the words and the picture that went with it.
  test("a row taken out takes its picture with it", () => {
    heldTurn();
    const picture = { mediaType: "image/png" as const, data: "PNG", width: 2, height: 2 };
    const given: { text: string; images?: unknown[] }[] = [];
    const { result } = renderHook(() => useAgentTurn({ onGiveBack: (text, images) => given.push({ text, images }) }));
    act(() => void result.current.send("fix it"));
    act(() => result.current.queue("later", [picture]));

    act(() => result.current.unqueue(result.current.queued[0].id));
    expect(given).toEqual([{ text: "later", images: [picture] }]);
    expect(result.current.queued).toEqual([]);
  });

  /** Starts a held turn and sends `note` into it; the backend calls it `note-1`. */
  async function steeredTurn(given: string[]) {
    const turn = heldTurn();
    results.chat_steer = "note-1";
    const hook = renderHook(() => useAgentTurn({ onGiveBack: (text) => given.push(text) }));
    act(() => void hook.result.current.send("fix it"));
    await waitFor(() => expect(hook.result.current.turn.status).toBe("running"));
    await act(async () => {
      await hook.result.current.send("use the helper");
    });
    const turnId = started()[0].args.turnId;
    const read = () =>
      act(() => emit({ turnId, seq: 1, round: 1, type: "steeringApplied", payload: { id: "note-1", text: "use the helper" } }));
    return { ...hook, turn, read };
  }

  test("withdrawing B exposes A without sending A again", async () => {
    const { result, turn } = await steeredTurn([]);
    results.chat_steer = "note-2";
    results.chat_cancel_steer = true;
    await act(() => result.current.send("second note"));
    expect(result.current.sendRevision).toBe(3);
    await act(() => result.current.withdraw("note-2"));
    expect(result.current.steered.map(note => note.id)).toEqual(["note-1"]);
    expect(result.current.sendRevision).toBe(3);
    await act(async () => turn.end("done"));
  });

  test("a note sent into the turn is listed until a round reads it", async () => {
    const { result, read } = await steeredTurn([]);
    expect(result.current.steered).toEqual([{ id: "note-1", text: "use the helper" }]);

    read();
    await drawn();
    expect(result.current.steered).toEqual([]);
    expect(result.current.turn.blocks.some((block) => block.kind === "steer")).toBe(true);
  });

  /// A screenshot attached to a note is part of it: the backend is asked to
  /// put it on the note, and the row waiting in the box shows it too.
  test("a note carries the pictures attached to it", async () => {
    const picture = { mediaType: "image/png" as const, data: "PNG", width: 2, height: 2 };
    const turn = heldTurn();
    results.chat_steer = "note-1";
    const { result } = renderHook(() => useAgentTurn());
    act(() => void result.current.send("fix it"));
    await waitFor(() => expect(result.current.turn.status).toBe("running"));

    await act(async () => {
      await result.current.send("", undefined, [picture]);
    });

    expect(calls.find((call) => call.command === "chat_steer")?.args).toMatchObject({
      text: "",
      images: [picture],
    });
    expect(result.current.steered).toEqual([{ id: "note-1", text: "", images: [picture] }]);
    await act(async () => turn.end("done"));
  });

  /// Taking a note back hands the box what it was given: the words and the
  /// pictures. Without them the screenshot is lost — the turn never saw it.
  test("a note taken back brings its pictures with it", async () => {
    const picture = { mediaType: "image/png" as const, data: "PNG", width: 2, height: 2 };
    const given: { text: string; images?: unknown[] }[] = [];
    const turn = heldTurn();
    results.chat_steer = "note-1";
    results.chat_cancel_steer = true;
    const { result } = renderHook(() => useAgentTurn({ onGiveBack: (text, images) => given.push({ text, images }) }));
    act(() => void result.current.send("fix it"));
    await waitFor(() => expect(result.current.turn.status).toBe("running"));
    await act(async () => {
      await result.current.send("look at this", undefined, [picture]);
    });

    await act(() => result.current.withdraw("note-1"));

    expect(given).toEqual([{ text: "look at this", images: [picture] }]);
    expect(result.current.steered).toEqual([]);
    await act(async () => turn.end("done"));
  });

  test("a note taken back before it is read goes back to the box", async () => {
    const given: string[] = [];
    const { result } = await steeredTurn(given);
    results.chat_cancel_steer = true;

    await act(() => result.current.withdraw("note-1"));
    expect(calls.find((call) => call.command === "chat_cancel_steer")?.args).toEqual({ id: "note-1", chatId: started()[0].args.chatId });
    expect(given).toEqual(["use the helper"]);
    expect(result.current.steered).toEqual([]);
  });

  /// A round took it while the user reached for the button: the model has it,
  /// and the transcript will show it, so the box does not get it back too.
  test("a note a round already took is not given back", async () => {
    const given: string[] = [];
    const { result, read } = await steeredTurn(given);
    results.chat_cancel_steer = false;

    await act(() => result.current.withdraw("note-1"));
    expect(given).toEqual([]);
    expect(result.current.steered).toEqual([]);

    // The block of the round that took it comes on its own road, after the
    // answer: it is drawn, and the note still does not come back with it.
    read();
    await drawn();
    expect(result.current.steered).toEqual([]);
    expect(result.current.turn.blocks.some((block) => block.kind === "steer" && block.id === "steer:note-1")).toBe(true);
    expect(given).toEqual([]);
  });

  /// The other order: the block of the round that took it was already drawn
  /// when the answer came, and the note is no more the box's to get.
  test("a note whose block arrived before the refusal is not given back", async () => {
    const given: string[] = [];
    const { result, read } = await steeredTurn(given);
    results.chat_cancel_steer = false;
    read();
    await drawn();
    expect(result.current.steered).toEqual([]);

    await act(() => result.current.withdraw("note-1"));

    expect(calls.filter((call) => call.command === "chat_cancel_steer")).toHaveLength(1);
    expect(given).toEqual([]);
    expect(result.current.steered).toEqual([]);
    expect(result.current.turn.blocks.some((block) => block.kind === "steer" && block.id === "steer:note-1")).toBe(true);
  });

  /// A take-back waits for its answer: the row stays, and a second press does
  /// not send the same withdrawal again.
  test("a note being taken back waits, and cannot be asked for twice", async () => {
    const given: string[] = [];
    const { result } = await steeredTurn(given);
    let answer: (gone: boolean) => void = () => {};
    results.chat_cancel_steer = () => new Promise((resolve) => (answer = resolve));
    let first: Promise<void> = Promise.resolve();
    act(() => {
      first = result.current.withdraw("note-1");
      void result.current.withdraw("note-1");
    });
    expect(result.current.steered).toEqual([{ id: "note-1", text: "use the helper", withdrawing: true }]);
    expect(calls.filter((call) => call.command === "chat_cancel_steer")).toHaveLength(1);

    await act(async () => {
      answer(true);
      await first;
    });
    expect(given).toEqual(["use the helper"]);
    expect(result.current.steered).toEqual([]);
  });

  /// An error that is not the turn's — a save that did not land — does not
  /// make the finished turn a stopped one: what was queued still starts the
  /// next turn.
  test("a failed save does not turn a finished turn into a stopped one", async () => {
    const turn = heldTurn();
    const given: string[] = [];
    const { result } = renderHook(() => useAgentTurn({ onGiveBack: (text) => given.push(text) }));
    results.chat_save = new Error("the disk is full");
    act(() => void result.current.send("fix it"));
    await waitFor(() => expect(result.current.turn.status).toBe("running"));
    await waitFor(() => expect(result.current.error).toContain("the disk is full"));
    act(() => result.current.queue("then the docs"));

    await act(async () => turn.end("done"));
    await waitFor(() => expect(started()).toHaveLength(2));
    expect(given).toEqual([]);
    expect((started()[1].args.messages as { content: string }[]).at(-1)?.content).toBe("then the docs");
  });

  /// A withdrawal that could not be made keeps the note where it was, says so
  /// in the thread, and does not turn the finished turn into a stopped one:
  /// what was queued still starts the next turn.
  test("a withdrawal the backend refused keeps the note and leaves the turn as it was", async () => {
    const given: string[] = [];
    const { result, turn } = await steeredTurn(given);
    results.chat_cancel_steer = new Error("the chat is gone");
    act(() => result.current.queue("then the docs"));

    await act(() => result.current.withdraw("note-1"));

    expect(given).toEqual([]);
    expect(result.current.steered).toEqual([{ id: "note-1", text: "use the helper" }]);
    expect(result.current.turn.blocks.some((block) => block.kind === "notice" && block.code === "ui.chat.withdraw_failed")).toBe(true);
    expect(result.current.error).toBeNull();

    await act(async () => turn.end("done"));
    await waitFor(() => expect(started()).toHaveLength(2));
    expect(given).toEqual(["use the helper"]);
    expect((started()[1].args.messages as { content: string }[]).at(-1)?.content).toBe("then the docs");
  });

  /// The turn ends while the answer to a take-back is on its way: the note it
  /// never read goes back by the turn's own rule, and the late answer does not
  /// give it back a second time.
  test("a turn ending while a note is being taken back returns it once", async () => {
    const given: string[] = [];
    const { result, turn } = await steeredTurn(given);
    let answer: (gone: boolean) => void = () => {};
    results.chat_cancel_steer = () => new Promise((resolve) => (answer = resolve));
    let withdrawing: Promise<void> = Promise.resolve();
    act(() => {
      withdrawing = result.current.withdraw("note-1");
    });

    await act(async () => turn.end("done"));
    await waitFor(() => expect(given).toEqual(["use the helper"]));

    await act(async () => {
      answer(true);
      await withdrawing;
    });
    expect(given).toEqual(["use the helper"]);
    expect(result.current.steered).toEqual([]);
  });

  /// A note an ended turn never read belongs to that turn: before a turn the
  /// backend starts in that chat, it goes back to the chat's draft — the
  /// backend drops it when the new turn starts, and a row still shown would be
  /// taken for one of the running turn, whose take-back would lose it.
  test("a note left by an ended turn goes back before a turn the backend starts", async () => {
    const record = { schemaVersion: 1, id: "kept", workspace: "/repo", title: "t", createdAt: 1, updatedAt: 2, messages: [], blocks: [], todos: [] };
    results.chat_load = { record };
    let end: (status: string) => void = () => {};
    results.chat_start = (args: Record<string, unknown>) =>
      new Promise((resolve) => {
        end = (status) => resolve({ ...done("first")(args), status });
      });
    results.chat_steer = "note-1";
    results.chat_adopt_turn = () => new Promise(() => {});
    const given: string[] = [];
    const { result } = renderHook(() => useAgentTurn({ onGiveBack: (text) => given.push(text) }));

    await act(async () => {
      await result.current.open("kept");
    });
    act(() => void result.current.send("fix it"));
    await waitFor(() => expect(result.current.turn.status).toBe("running"));
    await act(async () => {
      await result.current.send("use the helper");
    });
    expect(result.current.steered).toEqual([{ id: "note-1", text: "use the helper" }]);

    // The window moves on, and the turn ends in the background with the note
    // still unread.
    act(() => {
      result.current.reset();
    });
    await act(async () => end("done"));

    // The backend starts a turn of its own in that chat.
    await act(async () => {
      emit({ turnId: "kept/wake-1", seq: 0, round: 0, type: "turnStarted", payload: { chatId: "kept", subject: "helpers", count: 1, processes: [] } });
    });
    expect(given).toEqual([]);

    await act(async () => {
      await result.current.open("kept");
    });
    expect(result.current.turn.status).toBe("running");
    expect(result.current.steered).toEqual([]);
    expect(result.current.draft?.text).toBe("use the helper");
  });

  /// The same note, when the user starts the next turn in that chat instead:
  /// the box gets it back, and the new turn carries none of the old one's notes.
  test("a note left by an ended turn goes back to the box before the next message", async () => {
    const record = { schemaVersion: 1, id: "kept", workspace: "/repo", title: "t", createdAt: 1, updatedAt: 2, messages: [], blocks: [], todos: [] };
    results.chat_load = { record };
    let end: (status: string) => void = () => {};
    results.chat_start = (args: Record<string, unknown>) =>
      new Promise((resolve) => {
        end = (status) => resolve({ ...done("first")(args), status });
      });
    results.chat_steer = "note-1";
    const given: string[] = [];
    const { result } = renderHook(() => useAgentTurn({ onGiveBack: (text) => given.push(text) }));

    await act(async () => {
      await result.current.open("kept");
    });
    act(() => void result.current.send("fix it"));
    await waitFor(() => expect(result.current.turn.status).toBe("running"));
    await act(async () => {
      await result.current.send("use the helper");
    });
    act(() => {
      result.current.reset();
    });
    await act(async () => end("done"));

    act(() => {
      void result.current.open("kept");
      void result.current.send("and now the next one");
    });
    await waitFor(() => expect(given).toEqual(["use the helper"]));
    expect(result.current.steered).toEqual([]);
  });

  /// A note the backend refused never reached the turn: the message goes back
  /// to the box, whole, the thread says why, and the turn goes on.
  test("a note the backend refused comes back to the box, and the turn goes on", async () => {
    const picture = { mediaType: "image/png" as const, data: "PNG", width: 2, height: 2 };
    const given: { text: string; images?: unknown[] }[] = [];
    const turn = heldTurn();
    results.chat_steer = new Error("the chat is gone");
    const { result } = renderHook(() => useAgentTurn({ onGiveBack: (text, images) => given.push({ text, images }) }));
    act(() => void result.current.send("fix it"));
    await waitFor(() => expect(result.current.turn.status).toBe("running"));

    await act(async () => {
      await result.current.send("look at this", undefined, [picture]);
    });

    expect(given).toEqual([{ text: "look at this", images: [picture] }]);
    expect(result.current.steered).toEqual([]);
    expect(result.current.turn.status).toBe("running");
    expect(result.current.error).toBeNull();
    expect(result.current.turn.blocks.some((block) => block.kind === "notice" && block.code === "ui.chat.steer_failed")).toBe(true);
    await act(async () => turn.end("done"));
  });

  /// The window moved on while the note was on its way: a refusal waits in the
  /// draft of the chat the note was typed in, not in the one on screen.
  test("a refused note waits in its own chat's draft, not the one on screen", async () => {
    const turn = heldTurn();
    let refuse: (e: Error) => void = () => {};
    results.chat_steer = () => new Promise((_, reject) => (refuse = reject));
    const given: string[] = [];
    const { result } = renderHook(() => useAgentTurn({ onGiveBack: (text) => given.push(text) }));
    act(() => void result.current.send("fix it"));
    await waitFor(() => expect(result.current.turn.status).toBe("running"));
    const original = started()[0].args.chatId as string;

    let sending: Promise<void> = Promise.resolve();
    act(() => {
      sending = result.current.send("keep me");
    });
    act(() => {
      result.current.reset();
    });
    await act(async () => {
      refuse(new Error("the chat is gone"));
      await sending;
    });
    expect(given).toEqual([]);

    await act(async () => {
      await result.current.open(original);
    });
    expect(result.current.draft?.text).toBe("keep me");
    expect(result.current.turn.status).toBe("running");
    await act(async () => turn.end("cancelled"));
  });

  /// One hand-back, not two: the composer keeps only the last text it is given.
  test("a stopped turn gives back the unread note together with the queue", async () => {
    const given: string[] = [];
    const { result, turn } = await steeredTurn(given);
    act(() => result.current.queue("then the docs"));

    await act(async () => turn.end("cancelled"));
    await waitFor(() => expect(given).toEqual(["use the helper\n\nthen the docs"]));
    expect(result.current.steered).toEqual([]);
  });

  test("a stopped turn gives back an unread note with nothing queued", async () => {
    const given: string[] = [];
    const { result, turn } = await steeredTurn(given);

    await act(async () => turn.end("cancelled"));
    await waitFor(() => expect(given).toEqual(["use the helper"]));
    expect(result.current.steered).toEqual([]);
  });

  test("a finished turn gives back a note it never read, and still sends the queue", async () => {
    const given: string[] = [];
    const { result, turn } = await steeredTurn(given);
    act(() => result.current.queue("then the docs"));

    await act(async () => turn.end("done"));
    await waitFor(() => expect(started()).toHaveLength(2));
    expect(given).toEqual(["use the helper"]);
    expect((started()[1].args.messages as { content: string }[]).at(-1)?.content).toBe("then the docs");
  });

  test("a note the turn read is not given back when it ends", async () => {
    const given: string[] = [];
    const { result, turn, read } = await steeredTurn(given);
    read();

    await act(async () => turn.end("done"));
    await waitFor(() => expect(result.current.turn.status).toBe("done"));
    expect(given).toEqual([]);
  });

  /// A note typed into a resumed turn is addressed to that turn — the one the
  /// card's resume continues under, not a fresh one.
  test("a note typed into a resumed turn carries the turn's own id", async () => {
    const checkpoint = {
      history: [],
      round: 1,
      budgetUsed: 1,
      eventSeq: 3,
      calls: [{ id: "w1", name: "writeFile", arguments: "{}", requiresConfirmation: true }],
      todos: [],
      reads: {},
    };
    results.chat_start = { status: "pendingApproval", value: checkpoint };
    results.chat_resume = () => new Promise(() => {});
    results.chat_steer = "note-1";
    const { result } = renderHook(() => useAgentTurn());
    await act(async () => {
      await result.current.send("write it");
    });
    act(() => {
      void result.current.decide([{ id: "w1", approved: true }]);
    });
    await waitFor(() => expect(result.current.turn.status).toBe("running"));

    await act(async () => {
      await result.current.send("keep the tests green");
    });
    const turnId = calls.find((call) => call.command === "chat_start")?.args.turnId;
    expect(calls.find((call) => call.command === "chat_steer")?.args).toMatchObject({ text: "keep the tests green", turnId });
  });

  /// A new chat gets an empty queue; the running chat keeps its own, ready
  /// when it is opened again.
  test("a new chat leaves the running turn and its queue in their own session", async () => {
    const turn = heldTurn();
    const given: string[] = [];
    const { result } = renderHook(() => useAgentTurn({ onGiveBack: (text) => given.push(text) }));
    act(() => void result.current.send("fix it"));
    await waitFor(() => expect(result.current.turn.status).toBe("running"));
    act(() => result.current.queue("one"));
    const original = started()[0].args.chatId as string;

    let left: boolean | undefined;
    act(() => {
      left = result.current.reset();
    });
    expect(left).toBe(true);
    expect(result.current.turn.status).toBe("idle");
    expect(result.current.queued).toEqual([]);
    expect(given).toEqual([]);

    await act(async () => {
      await result.current.open(original);
    });
    expect(result.current.turn.status).toBe("running");
    expect(result.current.queued.map((q) => q.text)).toEqual(["one"]);
    await act(async () => turn.end("cancelled"));
  });
});

describe("parallel sessions", () => {
  test("a background failure stays distinct from a successful finish until its chat opens", async () => {
    let fail: (reason: string) => void = () => {};
    results.chat_start = () => new Promise((_, reject) => (fail = reject));
    results.chat_load = { record: { id: "b", title: "B", createdAt: 1, updatedAt: 2, messages: [], blocks: [], todos: [] } };
    const { result } = renderHook(() => useAgentTurn());
    act(() => void result.current.send("fix it"));
    const start = () => calls.find((call) => call.command === "chat_start");
    await waitFor(() => expect(start()?.args.chatId).toBeTruthy());
    const id = start()!.args.chatId as string;
    await act(async () => { await result.current.open("b"); });
    await act(async () => fail("provider unavailable"));
    await waitFor(() => expect(result.current.chatActivity[id]).toBe("failed"));
    expect(result.current.chatActivity.b).toBeUndefined();
    await act(async () => { await result.current.open(id); });
    expect(result.current.chatActivity[id]).toBeUndefined();
    expect(result.current.turn.blocks.some((b) => b.kind === "notice" && b.code === "ui.chat.turn_failed")).toBe(true);
  });

  test("a cancelled background turn leaves no success mark", async () => {
    let cancel: () => void = () => {};
    results.chat_start = (args: Record<string, unknown>) => new Promise((resolve) => {
      cancel = () => resolve({ ...done("")(args), status: "cancelled" });
    });
    results.chat_load = { record: { id: "b", title: "B", createdAt: 1, updatedAt: 2, messages: [], blocks: [], todos: [] } };
    const { result } = renderHook(() => useAgentTurn());
    let sent = Promise.resolve();
    act(() => { sent = result.current.send("fix it"); });
    await waitFor(() => expect(result.current.chatId).toBeTruthy());
    const id = result.current.chatId!;
    await act(async () => { await result.current.open("b"); });
    expect(result.current.chatActivity[id]).toBe("running");
    await act(async () => { cancel(); await sent; });
    expect(result.current.chatActivity[id]).toBeUndefined();
  });

  test("two chats run, receive events and save their full transcripts independently", async () => {
    results.chat_load = { record: { id: "b", title: "B", createdAt: 1, updatedAt: 2, messages: [], blocks: [], todos: [] } };
    const argsByChat = new Map<string, Record<string, unknown>>();
    const ends = new Map<string, (status: string) => void>();
    results.chat_start = (args: Record<string, unknown>) => {
      argsByChat.set(args.chatId as string, args);
      return new Promise((resolve) => {
        ends.set(args.chatId as string, (status) => resolve({ ...done(`answer ${args.chatId === "b" ? "B" : "A"}`)(args), status }));
      });
    };
    const { result } = renderHook(() => useAgentTurn());

    let aSending = Promise.resolve();
    act(() => {
      aSending = result.current.send("task A");
    });
    await waitFor(() => expect(result.current.turn.status).toBe("running"));
    const a = calls.find((call) => call.command === "chat_start")!.args;
    const aId = a.chatId as string;

    await act(async () => {
      await result.current.open("b");
    });
    let bSending = Promise.resolve();
    act(() => {
      bSending = result.current.send("task B");
    });
    await waitFor(() => expect(result.current.turn.status).toBe("running"));
    expect(result.current.chatActivity).toMatchObject({ [aId]: "running", b: "running" });

    act(() => emit({ turnId: a.turnId, seq: 1, round: 1, type: "delta", payload: { delta: "answer A" } }));
    expect(result.current.turn.blocks.some((block) => block.kind === "message" && block.text === "answer A")).toBe(false);
    await act(async () => {
      ends.get(aId)?.("done");
      await aSending;
    });
    await waitFor(() => expect(result.current.chatActivity[aId]).toBe("finished"));
    expect(result.current.chatActivity.b).toBe("running");
    expect(result.current.chatId).toBe("b");
    expect(result.current.turn.status).toBe("running");
    await waitFor(() => {
      const write = saved().filter((call) => call.args.id === aId).at(-1);
      expect(write?.args.messages).toHaveLength(2);
    });

    const b = calls.filter((call) => call.command === "chat_start")[1].args;
    act(() => emit({ turnId: b.turnId, seq: 1, round: 1, type: "delta", payload: { delta: "answer B" } }));
    await act(async () => {
      ends.get("b")?.("done");
      await bSending;
    });
    await waitFor(() => expect(result.current.turn.status).toBe("done"));

    const loads = calls.filter((call) => call.command === "chat_load").length;
    await act(async () => {
      await result.current.open(aId);
    });
    expect(calls.filter((call) => call.command === "chat_load")).toHaveLength(loads);
    expect(result.current.chatActivity[aId]).toBeUndefined();
    expect(result.current.turn.blocks).toMatchObject([
      { kind: "user", text: "task A" },
      { kind: "message", text: "answer A" },
    ]);
    await act(async () => {
      await result.current.open("b");
    });
    expect(result.current.turn.blocks).toMatchObject([
      { kind: "user", text: "task B" },
      { kind: "message", text: "answer B" },
    ]);

    for (const [id, task, answer] of [[aId, "task A", "answer A"], ["b", "task B", "answer B"]]) {
      const write = saved().filter((call) => call.args.id === id).at(-1)!;
      expect(write.args.messages).toEqual([
        { role: "user", content: task },
        { role: "assistant", content: answer },
      ]);
      expect(write.args.blocks).toMatchObject([
        { kind: "user", text: task },
        { kind: "message", text: answer },
      ]);
    }
    expect(argsByChat.size).toBe(2);
  });

  test("a running chat cannot be discarded, and a discarded one is not saved back", async () => {
    let end: (outcome: unknown) => void = () => {};
    results.chat_start = (args: Record<string, unknown>) =>
      new Promise((resolve) => {
        end = () => resolve(done("done")(args));
      });
    let firstWrite: (value: unknown) => void = () => {};
    let writeCount = 0;
    results.chat_save = () => ++writeCount === 1 ? new Promise((resolve) => (firstWrite = resolve)) : Promise.resolve({});
    const { result } = renderHook(() => useAgentTurn());
    let sending = Promise.resolve();
    act(() => {
      sending = result.current.send("task");
    });
    await waitFor(() => expect(result.current.turn.status).toBe("running"));
    await waitFor(() => expect(saved()).toHaveLength(1));
    const id = calls.find((call) => call.command === "chat_start")!.args.chatId as string;

    let refused = false;
    let refusal = Promise.resolve(false);
    act(() => {
      refusal = result.current.discard(id).then((discarded) => {
        refused = true;
        return discarded;
      });
    });
    await act(async () => Promise.resolve());
    expect(refused).toBe(true);
    expect(await refusal).toBe(false);
    await act(async () => firstWrite({}));

    await act(async () => {
      end(undefined);
      await sending;
    });
    await waitFor(() => expect(result.current.turn.status).toBe("done"));
    const writes = saved().length;
    let discarded: boolean | undefined;
    await act(async () => {
      discarded = await result.current.discard(id);
    });
    expect(discarded).toBe(true);
    expect(result.current.chatId).toBeNull();
    await act(async () => {});
    expect(saved()).toHaveLength(writes);
  });

  test("a load that lands after a newer open or a new chat does not replace it", async () => {
    const pending = new Map<string, (record: unknown) => void>();
    results.chat_load = (args: Record<string, unknown>) =>
      new Promise((resolve) => pending.set(args.id as string, resolve));
    const record = (id: string) => ({ id, title: id, createdAt: 1, updatedAt: 2, messages: [], blocks: [], todos: [] });
    const { result } = renderHook(() => useAgentTurn());

    let openingA = Promise.resolve(true);
    let openingB = Promise.resolve(true);
    act(() => {
      openingA = result.current.open("a");
      openingB = result.current.open("b");
    });
    await waitFor(() => expect(pending.size).toBe(2));
    await act(async () => {
      pending.get("b")?.({ record: record("b") });
      await openingB;
    });
    expect(result.current.chatId).toBe("b");
    await act(async () => {
      pending.get("a")?.({ record: record("a") });
      await openingA;
    });
    expect(result.current.chatId).toBe("b");

    let openingC = Promise.resolve(true);
    act(() => {
      openingC = result.current.open("c");
    });
    await waitFor(() => expect(pending.has("c")).toBe(true));
    act(() => result.current.reset());
    await act(async () => {
      pending.get("c")?.({ record: record("c") });
      await openingC;
    });
    expect(result.current.chatId).toBeNull();
    expect(result.current.turn.blocks).toEqual([]);

    let openingD = Promise.resolve(true);
    act(() => {
      openingD = result.current.open("d");
    });
    await waitFor(() => expect(pending.has("d")).toBe(true));
    expect(await result.current.discard("d")).toBe(true);
    await act(async () => {
      pending.get("d")?.({ record: record("d") });
      await openingD;
    });
    expect(result.current.chatId).toBeNull();
  });

  test("notes withdrawn after switching wait together in their own chat's draft", async () => {
    let end: (outcome: unknown) => void = () => {};
    const cancelled = new Map<string, (value: boolean) => void>();
    results.chat_start = (args: Record<string, unknown>) =>
      new Promise((resolve) => {
        end = () => resolve({ ...done("done")(args), status: "cancelled" });
      });
    let notes = 0;
    results.chat_steer = () => `note-${++notes}`;
    results.chat_cancel_steer = (args: Record<string, unknown>) =>
      new Promise((resolve) => cancelled.set(args.id as string, resolve));
    results.chat_load = { record: { id: "b", title: "B", createdAt: 1, updatedAt: 2, messages: [], blocks: [], todos: [] } };
    const given: { text: string; images?: unknown[] }[] = [];
    const { result } = renderHook(() => useAgentTurn({ onGiveBack: (text, images) => given.push({ text, images }) }));
    act(() => void result.current.send("task A"));
    await waitFor(() => expect(result.current.turn.status).toBe("running"));
    const a = calls.find((call) => call.command === "chat_start")!.args.chatId as string;
    const picture = { mediaType: "image/png" as const, data: "PNG", width: 2, height: 2 };
    await act(async () => {
      await result.current.send("use the helper", undefined, [picture]);
      await result.current.send("update the docs");
    });

    const withdrawing: Promise<void>[] = [];
    act(() => {
      withdrawing.push(result.current.withdraw("note-1"), result.current.withdraw("note-2"));
    });
    await waitFor(() => expect(cancelled.size).toBe(2));
    await act(async () => result.current.open("b"));
    await act(async () => {
      cancelled.get("note-1")?.(true);
      cancelled.get("note-2")?.(true);
      await Promise.all(withdrawing);
    });
    expect(given).toEqual([]);
    expect(result.current.draft).toBeNull();

    await act(async () => result.current.open(a));
    expect(result.current.draft?.text).toBe("use the helper\n\nupdate the docs");
    // The picture went with its words, not lost on the way to the draft.
    expect(result.current.draft?.images).toEqual([picture]);
    await act(async () => end(undefined));
  });

  test("a failed start closes its event subscription", async () => {
    results.chat_start = new Error("provider said no");
    const { result } = renderHook(() => useAgentTurn());
    // The window's own ear for the turns the app starts on its own stays;
    // the failed turn's is the one that must be gone.
    const ears = listeners.size;
    await act(async () => result.current.send("task"));
    expect(result.current.turn.status).toBe("done");
    expect(listeners.size).toBe(ears);
  });

  /// The box stops taking messages from the press, not from the first event:
  /// the pass has already begun on the history a message typed now would carry.
  test("the box is held from the press, before the backend says the pass began", async () => {
    results.chat_load = { record: { id: "a", title: "A", createdAt: 1, updatedAt: 2, messages: [], blocks: [], todos: [] } };
    results.chat_compact = () => new Promise(() => {});
    const { result } = renderHook(() => useAgentTurn());
    await act(async () => result.current.open("a"));

    act(() => {
      void result.current.compact(true);
    });
    expect(result.current.compacting).toBe(true);
  });

  /// A pass folding the history takes the box for as long as it runs: a
  /// message typed then would be sent with the history the fold is rewriting,
  /// and the fold — counted on the history the press had — would write over what
  /// it added. It waits in the box and goes as the next turn once the pass has
  /// ended.
  test("a message typed while the history is folded starts no turn", async () => {
    let finish: (value: unknown) => void = () => {};
    results.chat_load = { record: { id: "a", title: "A", createdAt: 1, updatedAt: 2, messages: [], blocks: [], todos: [] } };
    results.chat_compact = (args: Record<string, unknown>) => {
      emit({ turnId: args.turnId, seq: 1, round: 0, type: "historyCompacting" });
      return new Promise((resolve) => (finish = resolve));
    };
    results.chat_start = done("ok");
    const { result } = renderHook(() => useAgentTurn());
    await act(async () => result.current.open("a"));

    let compacting: Promise<true | string | null> = Promise.resolve(null);
    act(() => {
      compacting = result.current.compact(true);
    });
    await waitFor(() => expect(result.current.compacting).toBe(true));

    await act(async () => result.current.send("hello"));
    expect(calls.filter((call) => call.command === "chat_start")).toEqual([]);

    await act(async () => {
      finish({ history: [{ role: "user", content: "summary" }], folded: 3 });
      await compacting;
    });
    expect(result.current.compacting).toBe(false);

    await act(async () => result.current.send("hello"));
    expect(calls.find((call) => call.command === "chat_start")?.args.messages).toEqual([
      { role: "user", content: "summary" },
      { role: "user", content: "hello" },
    ]);
  });

  test("compaction ending in the background is not a finished turn", async () => {
    let finish: (value: unknown) => void = () => {};
    results.chat_load = { record: { id: "a", title: "A", createdAt: 1, updatedAt: 2, messages: [], blocks: [], todos: [] } };
    results.chat_compact = (args: Record<string, unknown>) => {
      emit({ turnId: args.turnId, seq: 1, round: 0, type: "historyCompacting" });
      return new Promise((resolve) => (finish = resolve));
    };
    const { result } = renderHook(() => useAgentTurn());
    await act(async () => result.current.open("a"));
    let compacting: Promise<true | string | null> = Promise.resolve(null);
    act(() => {
      compacting = result.current.compact(true);
    });
    await waitFor(() => expect(result.current.turn.blocks[0]).toMatchObject({ kind: "compaction", status: "running" }));
    act(() => result.current.reset());
    await act(async () => {
      finish({ history: [], folded: 2 });
      await compacting;
    });
    expect(result.current.chatActivity.a).not.toBe("finished");
  });

  test("stop all reaches both the background and the active turn", async () => {
    results.chat_load = { record: { id: "b", title: "B", createdAt: 1, updatedAt: 2, messages: [], blocks: [], todos: [] } };
    const ends = new Map<string, (status: string) => void>();
    results.chat_start = (args: Record<string, unknown>) =>
      new Promise((resolve) => ends.set(args.chatId as string, (status) => resolve({ ...done("done")(args), status })));
    const { result } = renderHook(() => useAgentTurn());
    act(() => void result.current.send("task A"));
    await waitFor(() => expect(result.current.turn.status).toBe("running"));
    const a = calls.find((call) => call.command === "chat_start")!.args.chatId as string;
    await act(async () => result.current.open("b"));
    act(() => void result.current.send("task B"));
    await waitFor(() => expect(result.current.turn.status).toBe("running"));

    await act(async () => result.current.cancelAll());
    expect(calls.filter((call) => call.command === "chat_cancel").map((call) => call.args)).toEqual([
      { chatId: a },
      { chatId: "b" },
    ]);
    await act(async () => {
      ends.get(a)?.("cancelled");
      ends.get("b")?.("cancelled");
    });
  });

  /// A new chat's folder is the one the window showed when its message was
  /// typed, kept for its start and every save after the window moves on; a
  /// saved chat opened sends none — its record says where it lives.
  test("a new chat carries the folder it was typed in; a saved one carries none", async () => {
    let end = () => {};
    results.chat_start = (args: Record<string, unknown>) => new Promise((resolve) => (end = () => resolve(done("ok")(args))));
    const { result, rerender } = renderHook(({ folder }) => useAgentTurn({ folder }), { initialProps: { folder: "/a" } });
    act(() => void result.current.send("task"));
    await waitFor(() => expect(saved()).toHaveLength(1));
    expect(calls.find((call) => call.command === "chat_start")?.args.workspace).toBe("/a");
    expect(saved()[0].args.workspace).toBe("/a");

    rerender({ folder: "/b" });
    await act(async () => end());
    await waitFor(() => expect(saved()).toHaveLength(2));
    expect(saved()[1].args.workspace).toBe("/a");

    results.chat_load = { record: { id: "old", title: "Old", createdAt: 1, updatedAt: 2, messages: [], blocks: [], todos: [] } };
    results.chat_start = done("ok");
    await act(async () => result.current.open("old"));
    await act(async () => result.current.send("more"));
    expect(calls.filter((call) => call.command === "chat_start").at(-1)?.args.workspace).toBeNull();
  });

  /// F-8.7: the window moves to another folder while A's turn works — the
  /// thread starts afresh there, a message in it runs a turn of its own, and
  /// A's turn ends and is saved in full in the background.
  test("a turn left behind by a folder change runs on and saves in full beside a new chat's", async () => {
    const ends = new Map<string, (text: string) => void>();
    results.chat_start = (args: Record<string, unknown>) =>
      new Promise((resolve) => ends.set(args.chatId as string, (text) => resolve(done(text)(args))));
    const { result } = renderHook(() => useAgentTurn());
    act(() => void result.current.send("task A"));
    await waitFor(() => expect(result.current.turn.status).toBe("running"));
    const a = calls.find((call) => call.command === "chat_start")!.args.chatId as string;
    act(() => result.current.queue("then the docs"));
    expect(result.current.turns[a].queued).toBe(1);

    act(() => void result.current.reset());
    expect(result.current.turn.blocks).toEqual([]);
    // Off screen its queue waits for the user: its end is told regardless.
    expect(result.current.turns[a].queued).toBe(0);
    act(() => void result.current.send("task B"));
    await waitFor(() => expect(result.current.turn.status).toBe("running"));
    const started = calls.filter((call) => call.command === "chat_start").map((call) => call.args.chatId);
    expect(started).toHaveLength(2);
    expect(started[1]).not.toBe(a);
    expect(result.current.chatActivity[a]).toBe("running");

    await act(async () => ends.get(a)?.("answer A"));
    await waitFor(() => expect(result.current.chatActivity[a]).toBe("finished"));
    const last = saved().filter((call) => call.args.id === a).at(-1);
    expect(JSON.stringify(last?.args.messages)).toContain("answer A");
    expect(result.current.turn.status).toBe("running");

    // Stop for the folder that closes reaches only its chats.
    await act(async () => result.current.cancelAll([a]));
    expect(calls.filter((call) => call.command === "chat_cancel")).toEqual([]);
    await act(async () => result.current.cancelAll([started[1] as string]));
    expect(calls.filter((call) => call.command === "chat_cancel").map((call) => call.args)).toEqual([{ chatId: started[1] }]);
    await act(async () => ends.get(started[1] as string)?.("answer B"));
  });

  test("a chat's saves run in order and keep their own snapshots", async () => {
    const ends: (() => void)[] = [];
    results.chat_start = (args: Record<string, unknown>) =>
      new Promise((resolve) => ends.push(() => resolve(done("answer")(args))));
    const writes: ((value: unknown) => void)[] = [];
    results.chat_save = () => new Promise((resolve) => writes.push(resolve));
    const { result } = renderHook(() => useAgentTurn());
    let sending = Promise.resolve();
    act(() => {
      sending = result.current.send("task");
    });
    await waitFor(() => expect(result.current.turn.status).toBe("running"));
    await waitFor(() => expect(saved()).toHaveLength(1));
    await act(async () => {
      ends[0]();
      await sending;
    });
    await waitFor(() => expect(result.current.turn.status).toBe("done"));
    await act(async () => Promise.resolve());
    expect(saved()).toHaveLength(1);

    let secondSending = Promise.resolve();
    act(() => {
      secondSending = result.current.send("next task");
    });
    await waitFor(() => expect(result.current.turn.status).toBe("running"));
    await act(async () => writes[0]({}));
    await waitFor(() => expect(saved()).toHaveLength(2));
    expect(saved()[1].args.messages).toEqual([
      { role: "user", content: "task" },
      { role: "assistant", content: "answer" },
    ]);
    expect(saved()[1].args.blocks).toMatchObject([{ kind: "user", text: "task" }]);
    expect(saved()[1].args.blocks).toHaveLength(1);
    await act(async () => writes[1]({}));
    await act(async () => {
      ends[1]();
      await secondSending;
    });
    await waitFor(() => expect(saved()).toHaveLength(3));
    await act(async () => writes[2]({}));
  });

  test("deleting a chat waits for a save already in flight", async () => {
    results.chat_start = done("done");
    let written: (value: unknown) => void = () => {};
    results.chat_save = () => new Promise((resolve) => (written = resolve));
    const { result } = renderHook(() => useAgentTurn());
    await act(async () => result.current.send("task"));
    await waitFor(() => expect(saved()).toHaveLength(1));
    const id = saved()[0].args.id as string;

    let settled = false;
    let deleting = Promise.resolve(false);
    act(() => {
      deleting = result.current.discard(id).then((discarded) => {
        settled = true;
        return discarded;
      });
    });
    await act(async () => Promise.resolve());
    expect(settled).toBe(false);
    expect(result.current.chatId).toBe(id);

    await act(async () => {
      written({});
      expect(await deleting).toBe(true);
    });
    expect(result.current.chatId).toBeNull();
  });
});

describe("the next-prompt journal", () => {
  const journal = () => calls.filter((call) => call.command === "next_prompt_log" || call.command === "next_prompt_sent");

  /// The input is paired with what the user really sent next, as they typed
  /// it — the command, not the prompt it stands for.
  test("a finished turn is journaled, and the next message answers it", async () => {
    results.chat_start = done("Готово. Закоммитить?");
    results.next_prompt_log = "row-1";
    const { result } = renderHook(() => useAgentTurn());

    await act(async () => {
      await result.current.send("/init", "Study this repository");
    });
    await waitFor(() => expect(journal()).toHaveLength(1));
    const chatId = result.current.chatId;
    const turnIds = () => calls.filter((call) => call.command === "chat_start").map((call) => call.args.turnId);
    expect(journal()[0].args).toEqual({ chatId, turnId: turnIds()[0], user: "/init" });

    await act(async () => {
      await result.current.send("да");
    });
    await waitFor(() => expect(journal()).toHaveLength(3));
    expect(journal()[1]).toEqual({ command: "next_prompt_sent", args: { id: "row-1", text: "да" } });
    expect(journal()[2].args).toEqual({ chatId, turnId: turnIds()[1], user: "да" });
  });

  /// What is typed into another chat is not an answer to this one.
  test("a new chat leaves the last turn unanswered", async () => {
    results.chat_start = done("ok");
    results.next_prompt_log = "row-1";
    const { result } = renderHook(() => useAgentTurn());
    await act(async () => {
      await result.current.send("first");
    });
    await waitFor(() => expect(journal()).toHaveLength(1));

    act(() => result.current.reset());
    await act(async () => {
      await result.current.send("something else");
    });
    await waitFor(() => expect(journal()).toHaveLength(2));
    expect(calls.some((call) => call.command === "next_prompt_sent")).toBe(false);
  });

  /// Nothing to journal comes back as `null`, and then nothing is answered.
  test("a turn the backend did not journal is not answered", async () => {
    results.chat_start = done("ok");
    results.next_prompt_log = null;
    const { result } = renderHook(() => useAgentTurn());
    await act(async () => {
      await result.current.send("first");
    });
    await waitFor(() => expect(journal()).toHaveLength(1));
    await act(async () => {
      await result.current.send("second");
    });
    await waitFor(() => expect(journal()).toHaveLength(2));
    expect(calls.some((call) => call.command === "next_prompt_sent")).toBe(false);
  });
});

describe("rewinding", () => {
  const stored = (hash: string) => ({ kind: "stored", hash });
  const aChange = { path: "a.rs", before: stored("a0"), after: stored("a1") };
  const bChange = { path: "b.rs", before: { kind: "absent" }, after: stored("b1") };
  const record = {
    schemaVersion: 1,
    id: "kept",
    workspace: "/repo",
    title: "fix",
    createdAt: 1,
    updatedAt: 2,
    messages: [
      { role: "user", content: "first" },
      { role: "assistant", content: "done a" },
      { role: "user", content: "second" },
      { role: "assistant", content: "done b" },
    ],
    blocks: [
      { kind: "user", id: "user:0", text: "first" },
      { kind: "tool", id: "t1", round: 1, name: "writeFile", arguments: "{}", status: "done", output: "", changes: [aChange] },
      { kind: "message", id: "m1", round: 2, text: "done a" },
      { kind: "user", id: "user:1", text: "second" },
      { kind: "tool", id: "t2", round: 1, name: "writeFile", arguments: "{}", status: "done", output: "", changes: [bChange] },
      { kind: "tool", id: "t3", round: 2, name: "runCommand", arguments: "{}", status: "done", output: "" },
      { kind: "message", id: "m2", round: 3, text: "done b" },
    ],
    todos: [],
  };

  async function opened() {
    results.chat_load = { record: record };
    const hook = renderHook(() => useAgentTurn());
    await act(async () => {
      await hook.result.current.open("kept");
    });
    return hook;
  }

  test("a preview asks about the changes from that message on, and counts the commands", async () => {
    results.rewind_preview = [{ path: "b.rs", action: "created", expected: stored("b1"), target: { kind: "absent" }, skip: null }];
    const { result } = await opened();
    let preview: Awaited<ReturnType<typeof result.current.previewRewind>> = null;
    await act(async () => {
      preview = await result.current.previewRewind("user:1");
    });
    // The agent chat names its own record, not a Chat-mode record.
    expect(calls.find((call) => call.command === "rewind_preview")?.args).toEqual({
      changes: [bChange],
      chatId: undefined,
      agentChatId: "kept",
    });
    expect(preview).toMatchObject({ unrecorded: 1, files: [{ path: "b.rs" }] });
  });

  test("a partial branch of a folderless chat passes agentFolderless to rewind preview and apply before its first turn", async () => {
    results.chat_load = { record: { ...record, workspace: "/session/kept" } };
    results.rewind_preview = [];
    results.rewind_apply = [];
    const { result } = renderHook(() => useAgentTurn({ folder: null, folderlessIds: ["kept"] }));
    await act(async () => {
      await result.current.open("kept");
    });

    act(() => result.current.branch("user:1"));
    const branchKey = result.current.sessionKey;
    expect(branchKey).not.toBe("kept");
    expect(result.current.chatId).toBeNull();
    expect(result.current.folderless).toBe(true);

    await act(async () => {
      await result.current.previewRewind("user:0");
      await result.current.rewind("user:0");
    });
    expect(calls.find((call) => call.command === "rewind_preview")?.args).toMatchObject({ agentChatId: branchKey, agentFolderless: true });
    expect(calls.find((call) => call.command === "rewind_apply")?.args).toMatchObject({ agentChatId: branchKey, agentFolderless: true });
  });

  /// In place: the same chat, cut before the message, which comes back to
  /// the box; the files first.
  test("puts the files back, cuts this chat before the message and hands it back", async () => {
    results.rewind_apply = [
      { path: "a.rs", action: "modified", expected: stored("a1"), target: stored("a0"), skip: null },
      { path: "b.rs", action: "created", expected: stored("b1"), target: { kind: "absent" }, skip: "changedSince" },
    ];
    const { result } = await opened();
    await act(async () => {
      await result.current.rewind("user:0");
    });

    expect(calls.find((call) => call.command === "rewind_apply")?.args).toEqual({
      changes: [aChange, bChange],
      chatId: undefined,
      agentChatId: "kept",
    });
    expect(result.current.chatId).toBe("kept");
    expect(result.current.draft?.text).toBe("first");
    expect(result.current.turn.blocks).toMatchObject([
      { kind: "notice", text: "Rewound to before this message — 1 file put back, 1 file left as it is" },
    ]);
    await waitFor(() => expect(saved()).toHaveLength(1));
    expect(saved()[0].args).toMatchObject({ id: "kept", messages: [] });
  });

  /// No turn event reports the summary's spending: the total is read again once it is back.
  test("a summary reads the session's total again", async () => {
    results.chat_branch_summary = { role: "user", content: "[Summary of a conversation branch]\n\ntried" };
    results.rewind_apply = [];
    results.chat_load = { record: record };
    const reads = () => calls.filter((call) => call.command === "daily_metrics").length;
    const { result } = renderHook(() => useAgentTurn({ spentShown: true }));
    await act(async () => {
      await result.current.open("kept");
    });
    await waitFor(() => expect(reads()).toBeGreaterThan(0));
    const before = reads();
    await act(async () => {
      await result.current.rewind("user:1", true);
    });
    await waitFor(() => expect(reads()).toBeGreaterThan(before));
  });

  test("with a summary, the part cut off is told to the model and kept after the conversation", async () => {
    const summary = { role: "user", content: "[Summary of a conversation branch]\n\nb.rs was tried and failed" };
    results.chat_branch_summary = summary;
    results.rewind_apply = [];
    const { result } = await opened();
    await act(async () => {
      await result.current.rewind("user:1", true);
    });

    expect(calls.find((call) => call.command === "chat_branch_summary")?.args).toEqual({ messages: record.messages.slice(2), chatId: "kept" });
    expect(result.current.draft?.text).toBe("second");
    expect(result.current.turn.blocks.at(-1)).toMatchObject({
      kind: "notice",
      text: "Rewound to before this message — no files to put back; the agent keeps a summary of what was tried",
    });
    await waitFor(() => expect(saved()).toHaveLength(1));
    expect(saved()[0].args).toMatchObject({ messages: [...record.messages.slice(0, 2), summary] });
  });

  test("a summary that failed stops the rewind before the files", async () => {
    results.chat_branch_summary = new Error("the provider is down");
    const { result } = await opened();
    await act(async () => {
      await result.current.rewind("user:1", true);
    });
    expect(result.current.error).toBe("the provider is down");
    expect(calls.some((call) => call.command === "rewind_apply")).toBe(false);
    expect(result.current.turn.blocks).toHaveLength(record.blocks.length);
  });

  test("an empty summary still rewinds, and says nothing of one", async () => {
    results.chat_branch_summary = null;
    results.rewind_apply = [];
    const { result } = await opened();
    await act(async () => {
      await result.current.rewind("user:1", true);
    });
    expect(result.current.turn.blocks.at(-1)).toMatchObject({ text: "Rewound to before this message — no files to put back" });
    await waitFor(() => expect(saved()).toHaveLength(1));
    expect(saved()[0].args).toMatchObject({ messages: record.messages.slice(0, 2) });
  });

  test("a rewind that could not reach the files leaves the chat as it was", async () => {
    results.rewind_apply = new Error("no folder is open");
    const { result } = await opened();
    await act(async () => {
      await result.current.rewind("user:1");
    });
    expect(result.current.error).toBe("no folder is open");
    expect(result.current.turn.blocks).toHaveLength(record.blocks.length);
    expect(saved()).toHaveLength(0);
  });

  test("the transcript says how the files went", async () => {
    const { rewoundNotice } = await import("../lib/rewind");
    const file = (skip: string | null) => ({ path: "a", action: "modified", expected: stored("1"), target: stored("0"), skip }) as never;
    expect(rewoundNotice([])).toBe("Rewound to before this message — no files to put back");
    expect(rewoundNotice([file(null), file(null)])).toBe("Rewound to before this message — 2 files put back");
    expect(rewoundNotice([file(null), file("expired"), file("changedSince")])).toBe(
      "Rewound to before this message — 1 file put back, 2 files left as they are",
    );
  });
});

describe("a turn the app started on its own", () => {
  const record = {
    schemaVersion: 1,
    id: "kept",
    workspace: "/repo",
    title: "t",
    createdAt: 1,
    updatedAt: 2,
    messages: [{ role: "user", content: "hi" }],
    blocks: [{ kind: "user", id: "user:0", text: "hi" }],
    todos: [],
    plan: null,
  };
  /** What the backend says before it starts the turn. */
  const offered = () => emit({ turnId: "kept/wake-1", seq: 0, round: 0, type: "turnStarted", payload: { chatId: "kept", subject: "helpers", count: 1, processes: [] } });
  const adoptCalls = () => calls.filter((call) => call.command === "chat_adopt_turn");

  test("is taken over, drawn from its first event, and saved under the backend's turn", async () => {
    results.chat_load = { record };
    results.chat_adopt_turn = (args: Record<string, unknown>) => {
      // Sent the moment the call is made: only a window that subscribed
      // before asking sees it.
      emit({ turnId: args.turnId, seq: 1, round: 1, type: "delta", payload: { delta: "it is in a.rs" } });
      return {
        status: "done",
        value: {
          text: "it is in a.rs",
          truncated: false,
          todos: [],
          history: [...record.messages, { role: "user", content: "a helper answered" }, { role: "assistant", content: "it is in a.rs" }],
        },
      };
    };
    const { result } = renderHook(() => useAgentTurn());

    await act(async () => {
      offered();
    });

    expect(adoptCalls().map((call) => call.args)).toEqual([{ turnId: "kept/wake-1" }]);
    await waitFor(() => expect(saved()).toHaveLength(1));
    expect(saved()[0].args.turnId).toBe("kept/wake-1");
    const blocks = saved()[0].args.blocks as Block[];
    expect(blocks.map((b) => b.kind)).toEqual(["user", "notice", "message"]);
    expect(blocks[1]).toMatchObject({ code: "ui.chat.woken", count: 1 });
    expect((saved()[0].args.messages as unknown[]).at(-1)).toEqual({ role: "assistant", content: "it is in a.rs" });
    // The chat was not open: it is loaded, and the user stays where they are.
    expect(result.current.chatId).toBeNull();
    expect(result.current.turn.status).toBe("idle");
    expect(result.current.chatActivity.kept).toBe("finished");
  });

  test("is stopped by Stop, as any turn", async () => {
    results.chat_load = { record };
    results.chat_adopt_turn = () => new Promise(() => {});
    const { result } = renderHook(() => useAgentTurn());
    await act(async () => {
      await result.current.open("kept");
    });

    await act(async () => {
      offered();
    });
    expect(result.current.turn.status).toBe("running");

    await act(async () => {
      await result.current.cancel();
    });
    expect(calls.find((call) => call.command === "chat_cancel")?.args).toEqual({ chatId: "kept" });
  });

  /// A note typed into a turn this window took over is addressed to the
  /// backend's turn — the id its events come under.
  test("a note typed into it is addressed to the backend's turn", async () => {
    results.chat_load = { record };
    results.chat_adopt_turn = () => new Promise(() => {});
    results.chat_steer = "note-1";
    const { result } = renderHook(() => useAgentTurn());
    await act(async () => {
      await result.current.open("kept");
    });
    await act(async () => {
      offered();
    });

    await act(async () => {
      await result.current.send("keep going");
    });
    expect(calls.find((call) => call.command === "chat_steer")?.args).toMatchObject({ text: "keep going", turnId: "kept/wake-1" });
  });

  test("pauses on its card and resumes under the backend's turn", async () => {
    results.chat_load = { record };
    results.chat_adopt_turn = {
      status: "pendingApproval",
      value: {
        history: [],
        round: 1,
        budgetUsed: 0,
        eventSeq: 0,
        calls: [{ id: "w1", name: "writeFile", arguments: "{}", requiresConfirmation: true }],
        todos: [],
        reads: {},
      },
    };
    results.chat_resume = { status: "done", value: { text: "wrote it", truncated: false, todos: [], history: [] } };
    const { result } = renderHook(() => useAgentTurn());
    await act(async () => {
      await result.current.open("kept");
    });

    await act(async () => {
      offered();
    });
    expect(result.current.turn.status).toBe("awaitingApproval");

    await act(async () => {
      await result.current.decide([{ id: "w1", approved: true }]);
    });
    expect(calls.find((call) => call.command === "chat_resume")?.args.turnId).toBe("kept/wake-1");
    await waitFor(() => expect(saved()).toHaveLength(1));
    expect(saved()[0].args.turnId).toBe("kept/wake-1");
  });

  /// The backend waits for a window for a while, then runs the turn itself.
  test("a window the backend did not wait for is left as it was", async () => {
    results.chat_load = { record };
    results.chat_adopt_turn = new Error("the chat is busy");
    const { result } = renderHook(() => useAgentTurn());
    await act(async () => {
      await result.current.open("kept");
    });

    await act(async () => {
      offered();
    });

    expect(result.current.turn.status).toBe("done");
    expect(result.current.turn.blocks).toEqual(record.blocks);
    expect(result.current.error).toBeNull();
    expect(saved()).toHaveLength(0);
  });

  test("is not taken over while the chat is busy with a turn of the user's", async () => {
    results.chat_load = { record };
    results.chat_start = () => new Promise(() => {});
    const { result } = renderHook(() => useAgentTurn());
    await act(async () => {
      await result.current.open("kept");
    });
    act(() => {
      void result.current.send("go");
    });
    await waitFor(() => expect(result.current.turn.status).toBe("running"));

    await act(async () => {
      offered();
    });
    expect(adoptCalls()).toEqual([]);
  });

  /// The offer can reach the window between a turn's end and the render that
  /// saves it; a refusal must leave that save to happen.
  test("a refusal leaves a turn that is not saved yet to be saved", async () => {
    results.chat_load = { record };
    results.chat_start = done("first answer");
    results.chat_adopt_turn = new Error("the chat is busy");
    const { result } = renderHook(() => useAgentTurn());
    await act(async () => {
      await result.current.open("kept");
    });

    // Outside `act`: the turn ends, and the offer arrives before React has
    // run the effect that saves it.
    await result.current.send("hi");
    expect(saved()).toHaveLength(0);
    offered();
    await act(async () => {});

    expect(adoptCalls()).toHaveLength(1);
    expect(result.current.turn.status).toBe("done");
    expect(saved()).toHaveLength(1);
    expect((saved()[0].args.messages as unknown[]).at(-1)).toEqual({ role: "assistant", content: "first answer" });
    // The row of the prompt that turn answered is still to be written.
    expect(calls.some((call) => call.command === "next_prompt_log" && call.args.user === "hi")).toBe(true);
  });

  test("a window that has not seen what the chat went on with is told so, and reads the chat afresh", async () => {
    results.chat_load = { record };
    results.chat_adopt_turn = { code: "turn.changed", params: {}, message: "reopen the chat" };
    const { result } = renderHook(() => useAgentTurn());
    await act(async () => {
      await result.current.open("kept");
    });

    const before = result.current.turn;
    await act(async () => {
      offered();
    });
    expect(adoptCalls()).toHaveLength(1);
    expect(result.current.turn.status).toBe(before.status);
    expect(result.current.turn.blocks).toEqual(record.blocks);

    await act(async () => {
      await result.current.open("kept");
    });
    expect(calls.filter((call) => call.command === "chat_load")).toHaveLength(2);
  });
});

describe("a chat the agent went on with on its own", () => {
  const changed = {
    code: "turn.changed",
    params: {},
    message: "the agent went on with this chat on its own — reopen the chat to see what it did",
  };
  const record = (text: string) => ({
    schemaVersion: 1,
    id: "kept",
    workspace: "/repo",
    title: "t",
    createdAt: 1,
    updatedAt: 2,
    messages: [{ role: "user", content: "hi" }],
    blocks: [{ kind: "user", id: "user:0", text }],
    todos: [],
    plan: null,
  });

  test("is not written over by the window's older copy, and is read again when reopened", async () => {
    results.chat_load = { record: record("before") };
    const { result } = renderHook(() => useAgentTurn());
    await act(async () => {
      await result.current.open("kept");
    });
    // The agent went on with the chat: what the backend answers now.
    results.chat_load = { record: record("after") };
    results.chat_start = changed;
    results.chat_save = changed;

    await act(async () => {
      await result.current.send("and now?");
    });
    await waitFor(() => expect(result.current.error).toContain("reopen the chat"));
    expect(calls.some((call) => call.command === "chat_start")).toBe(true);

    await act(async () => {
      await result.current.open("kept");
    });
    expect(calls.filter((call) => call.command === "chat_load")).toHaveLength(2);
    expect(result.current.turn.blocks).toEqual(record("after").blocks);
    expect(result.current.error).toBeNull();
  });

  /// The message the backend refused never reached the model, and the record
  /// says nothing of it: reopening the chat would take it with the copy the
  /// record replaces. It goes back to the box, the pictures that went with it too.
  test("hands the message that never went back to the box", async () => {
    results.chat_load = { record: record("before") };
    results.chat_start = changed;
    const back: [string, unknown[]][] = [];
    const { result } = renderHook(() => useAgentTurn({ onGiveBack: (text, images) => back.push([text, images ?? []]) }));
    await act(async () => {
      await result.current.open("kept");
    });

    const picture = { mediaType: "image/png" as const, data: "PNG", width: 2, height: 2 };
    await act(async () => {
      await result.current.send("and now?", undefined, [picture]);
    });
    expect(back).toEqual([["and now?", [picture]]]);
  });
});

describe("switching chat tabs across folders", () => {
  const record = (id: string) => ({
    record: { id, title: id, createdAt: 1, updatedAt: 2, messages: [], blocks: [{ id, kind: "user", text: id }], todos: [] },
  });
  const target = { path: "/b", id: "b" };

  async function setup() {
    const frames: (string | null)[] = [];
    results.chat_load = record("a");
    const hook = renderHook((path: string) => {
      const agent = useAgentTurn({ folder: path });
      useFolderConversation(path, false, undefined, agent, path === "/b" ? target : null);
      frames.push(agent.chatId);
      return agent;
    }, { initialProps: "/a" });
    await act(async () => { await hook.result.current.open("a"); });
    frames.length = 0;
    return { ...hook, frames };
  }

  test("a slow load keeps the old conversation visible and never renders a new chat", async () => {
    const h = await setup();
    let finish!: (data: unknown) => void;
    results.chat_load = () => new Promise((resolve) => { finish = resolve; });
    await act(async () => h.rerender("/b"));
    expect(h.result.current.chatId).toBe("a");
    expect(h.result.current.switchingFolder).toBe(true);
    await act(async () => finish(record("b")));
    expect(h.result.current.chatId).toBe("b");
    expect(h.frames).not.toContain(null);
    expect(h.result.current.switchingFolder).toBe(false);
  });

  test("a failed load leaves an error in the new folder, not the previous folder's chat", async () => {
    const h = await setup();
    results.chat_load = new Error("chat unavailable");
    await act(async () => h.rerender("/b"));
    expect(h.result.current.chatId).toBeNull();
    expect(h.result.current.error).toBeTruthy();
  });
});

describe("folderless sessions", () => {
  const starts = () => calls.filter((call) => call.command === "chat_start");
  const contextReads = () => calls.filter((call) => call.command === "chat_context_usage");

  test("Session.folderless is fixed on the first turn and survives folder/folderless prop changes mid-turn in saves, context and compact", async () => {
    let landStart!: (outcome: unknown) => void;
    results.chat_start = (args: Record<string, unknown>) =>
      new Promise((resolve) => {
        landStart = () =>
          resolve({
            status: "done",
            value: { text: "answer", truncated: false, todos: [], history: [...(args.messages as unknown[]), { role: "assistant", content: "answer" }] },
          });
      });
    results.chat_context_usage = { tokens: 10, limit: 100 };
    results.chat_compact = { history: [{ role: "user", content: "summary" }], folded: 1 };

    const hook = renderHook(
      ({ folder, folderless }: { folder: string | null; folderless: boolean }) => useAgentTurn({ folder, folderless }),
      { initialProps: { folder: null as string | null, folderless: true } },
    );

    let sending: Promise<void> = Promise.resolve();
    act(() => {
      sending = hook.result.current.send("hello scratch");
    });
    await waitFor(() => expect(starts()).toHaveLength(1));
    expect(starts()[0].args).toMatchObject({ workspace: null, folderless: true });

    // A project folder opens in the window while the first turn is still running.
    hook.rerender({ folder: "/proj", folderless: false });
    expect(hook.result.current.folderless).toBe(true);

    await act(async () => {
      landStart(undefined);
      await sending;
    });
    await waitFor(() => expect(saved().length).toBeGreaterThan(0));
    expect(saved().length).toBeGreaterThan(0);
    for (const save of saved()) {
      expect(save.args).toMatchObject({ workspace: null, folderless: true });
    }
    expect(contextReads().some((call) => call.args.folderless === true)).toBe(true);

    // Later turns of the same chat keep folderless too.
    results.chat_start = done("again");
    await act(async () => {
      await hook.result.current.send("again");
    });
    expect(starts().at(-1)?.args).toMatchObject({ workspace: null, folderless: true });

    await act(async () => {
      expect(await hook.result.current.compact(true)).toBe(true);
    });
    expect(calls.filter((call) => call.command === "chat_compact").at(-1)?.args).toMatchObject({ folderless: true });
    for (const save of saved()) {
      expect(save.args).toMatchObject({ workspace: null, folderless: true });
    }
  });

  test("a folderless branch inherits folderless: true with no folder, even when a project folder is open in the window", async () => {
    results.chat_start = done("answer");
    results.chat_context_usage = { tokens: 10, limit: 100 };
    const hook = renderHook(
      ({ folder, folderless }: { folder: string | null; folderless: boolean }) => useAgentTurn({ folder, folderless }),
      { initialProps: { folder: null as string | null, folderless: true } },
    );

    await act(async () => {
      await hook.result.current.send("first");
    });
    await waitFor(() => expect(saved().length).toBeGreaterThan(0));
    expect(saved().at(-1)?.args).toMatchObject({ workspace: null, folderless: true });

    hook.rerender({ folder: "/proj", folderless: false });
    act(() => hook.result.current.branch("user:0"));
    expect(hook.result.current.folderless).toBe(true);

    results.chat_start = done("branched answer");
    await act(async () => {
      await hook.result.current.send("branch question");
    });
    expect(starts().at(-1)?.args).toMatchObject({ workspace: null, folderless: true });
    expect(saved().at(-1)?.args).toMatchObject({ workspace: null, folderless: true });
  });

  test("an ordinary project chat still sends folderless: false with its folder, and an opened folderless id gets folderless: true", async () => {
    results.chat_start = done("ok");
    const project = renderHook(() => useAgentTurn({ folder: "/repo", folderless: false }));
    await act(async () => {
      await project.result.current.send("project turn");
    });
    await waitFor(() => expect(saved().length).toBeGreaterThan(0));
    expect(starts().at(-1)?.args).toMatchObject({ workspace: "/repo", folderless: false });
    expect(saved().at(-1)?.args).toMatchObject({ workspace: "/repo", folderless: false });

    results.chat_load = {
      record: { id: "fl1", title: "t", createdAt: 1, updatedAt: 2, messages: [], blocks: [], todos: [] },
    };
    // Stable reference, as useChatHistory's memoized folderlessIds is in App.
    const ids = ["fl1"];
    const reopened = renderHook(() => useAgentTurn({ folder: null, folderlessIds: ids }));
    await act(async () => {
      expect(await reopened.result.current.open("fl1")).toBe(true);
    });
    expect(reopened.result.current.folderless).toBe(true);

    results.chat_start = done("next");
    await act(async () => {
      await reopened.result.current.send("continue");
    });
    expect(starts().at(-1)?.args).toMatchObject({ workspace: null, folderless: true });
  });

  test("a chat adopted in the background and later listed in folderlessIds opens from cache with folderless: true and saves folderless", async () => {
    const record = {
      schemaVersion: 1,
      id: "fl-adopt",
      workspace: "/session/fl-adopt",
      title: "t",
      createdAt: 1,
      updatedAt: 2,
      messages: [{ role: "user", content: "hi" }],
      blocks: [{ kind: "user", id: "user:0", text: "hi" }],
      todos: [],
      plan: null,
    };
    results.chat_load = { record, paused: false };
    results.chat_adopt_turn = {
      status: "done",
      value: {
        text: "woken answer",
        truncated: false,
        todos: [],
        history: [...record.messages, { role: "assistant", content: "woken answer" }],
      },
    };

    const hook = renderHook(
      ({ folderlessIds }: { folderlessIds: string[] }) => useAgentTurn({ folder: "/proj", folderlessIds }),
      { initialProps: { folderlessIds: [] as string[] } },
    );

    // A background turn is adopted before the sidebar's folderless list has arrived.
    await act(async () => {
      emit({ turnId: "fl-adopt/wake-1", seq: 0, round: 0, type: "turnStarted", payload: { chatId: "fl-adopt", subject: "helpers", count: 1, processes: [] } });
    });
    await waitFor(() => expect(calls.some((call) => call.command === "chat_adopt_turn")).toBe(true));
    await waitFor(() => expect(saved().length).toBeGreaterThan(0));

    // Now the folderless list learns the id; opening the cached session must flag it.
    hook.rerender({ folderlessIds: ["fl-adopt"] });
    await act(async () => {
      await hook.result.current.open("fl-adopt");
    });
    expect(hook.result.current.chatId).toBe("fl-adopt");
    expect(hook.result.current.folderless).toBe(true);

    // A session already open on screen also learns a later-arriving folderless id
    // without being reopened.
    hook.rerender({ folderlessIds: [] });
    results.chat_load = { record: { ...record, id: "fl-on-screen", workspace: "/session/fl-on-screen" }, paused: false };
    await act(async () => {
      await hook.result.current.open("fl-on-screen");
    });
    expect(hook.result.current.folderless).toBe(false);
    hook.rerender({ folderlessIds: ["fl-on-screen"] });
    expect(hook.result.current.folderless).toBe(true);

    results.chat_start = done("follow-up");
    await act(async () => {
      await hook.result.current.send("continue");
    });
    expect(starts().at(-1)?.args).toMatchObject({ workspace: null, folderless: true });
    expect(saved().at(-1)?.args).toMatchObject({ folderless: true, workspace: null });
  });

  test("an adopted folderless chat known to folderlessIds saves its background turn as folderless, not in the window's project folder", async () => {
    const record = {
      schemaVersion: 1,
      id: "fl-known",
      workspace: "/session/fl-known",
      title: "t",
      createdAt: 1,
      updatedAt: 2,
      messages: [{ role: "user", content: "hi" }],
      blocks: [{ kind: "user", id: "user:0", text: "hi" }],
      todos: [],
      plan: null,
    };
    results.chat_load = { record, paused: false };
    results.chat_adopt_turn = {
      status: "done",
      value: {
        text: "woken",
        truncated: false,
        todos: [],
        history: [...record.messages, { role: "assistant", content: "woken" }],
      },
    };
    renderHook(() => useAgentTurn({ folder: "/proj", folderlessIds: ["fl-known"] }));

    await act(async () => {
      emit({ turnId: "fl-known/wake-1", seq: 0, round: 0, type: "turnStarted", payload: { chatId: "fl-known", subject: "helpers", count: 1, processes: [] } });
    });
    await waitFor(() => expect(saved().length).toBeGreaterThan(0));
    for (const save of saved()) {
      expect(save.args).toMatchObject({ workspace: null, folderless: true });
    }
  });
});

import { afterAll, afterEach, expect, mock, test } from "bun:test";
import { act, renderHook, waitFor } from "@testing-library/react";

// A tab closed or pushed out of the strip offers its chat's session for
// release: an idle one goes and is read afresh next time it opens; what is
// in flight stays — the chat on screen, a running or paused turn, a draft
// handed back to the box.

const loads: string[] = [];
/** A turn held running until the test lets it end. */
let holdStart = false;
let heldStart: ((outcome: unknown) => void) | null = null;
const DONE = { status: "done", value: { text: "", truncated: false, todos: [], history: [] } };
/** A fold or a save held in flight, so a test can close the tab first. */
let holdCompact = false;
let heldCompact: ((value: unknown) => void) | null = null;
let holdSave = false;
const heldSaves: ((value: unknown) => void)[] = [];
const record = (id: string) => ({
  id,
  title: id,
  messages: id === "empty" ? [] : [{ role: "user", content: "hello" }],
  blocks: id === "empty" ? [] : [{ kind: "user", id: "user:0", text: "hello" }],
  todos: [],
  plan: null,
});
const paused = {
  turnId: "t",
  from: 1,
  checkpoint: { history: [], round: 1, budgetUsed: 0, eventSeq: 0, calls: [], todos: [], reads: {} },
};

mock.module("@tauri-apps/api/core", () => ({
  invoke: (command: string, args: { id?: string }) => {
    if (command === "chat_load") {
      loads.push(args.id!);
      return Promise.resolve({ record: record(args.id!), paused: args.id === "p" ? paused : null });
    }
    // A turn started in a test never ends unless let go: its session must stay.
    if (command === "chat_start") return holdStart ? new Promise((resolve) => { heldStart = resolve; }) : new Promise(() => {});
    if (command === "chat_compact") return holdCompact ? new Promise((resolve) => { heldCompact = resolve; }) : Promise.resolve(null);
    if (command === "chat_save") return holdSave ? new Promise((resolve) => heldSaves.push(resolve)) : Promise.resolve(null);
    if (command === "plain_chat_list" || command === "plain_chat_roles") return Promise.resolve([]);
    return Promise.resolve(null);
  },
  transformCallback: (callback: unknown) => callback,
}));
mock.module("@tauri-apps/api/event", () => ({ listen: () => Promise.resolve(() => {}) }));

(window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
afterAll(() => {
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});

const { useAgentTurn } = await import("../hooks/chat/useAgentTurn");
const { usePlainChat } = await import("../hooks/chat/usePlainChat");

afterEach(() => {
  loads.length = 0;
  holdStart = false;
  heldStart = null;
  holdCompact = false;
  heldCompact = null;
  holdSave = false;
  heldSaves.length = 0;
  localStorage.clear();
});

const open = async (result: { current: ReturnType<typeof useAgentTurn> }, id: string) => {
  await act(async () => {
    await result.current.open(id);
  });
};

test("an idle chat a closed tab leaves is read afresh next time", async () => {
  const { result } = renderHook(() => useAgentTurn());
  await open(result, "a");
  await open(result, "b");
  expect(result.current.turns["a"]).toBeTruthy();

  act(() => result.current.drop("a"));
  expect(result.current.turns["a"]).toBeUndefined();

  await open(result, "a");
  expect(loads.filter((id) => id === "a")).toHaveLength(2);
});

test("the chat on screen keeps its session", async () => {
  const { result } = renderHook(() => useAgentTurn());
  await open(result, "a");
  await open(result, "b");

  act(() => result.current.drop("b"));
  expect(result.current.turns["b"]).toBeTruthy();
  await open(result, "b");
  expect(loads.filter((id) => id === "b")).toHaveLength(1);
});

test("a running turn keeps its session after its tab closes", async () => {
  const { result } = renderHook(() => useAgentTurn());
  await open(result, "a");
  await open(result, "b");
  act(() => {
    void result.current.send("hi");
  });
  await waitFor(() => expect(result.current.turns["b"].turn.status).toBe("running"));

  await open(result, "a");
  act(() => result.current.drop("b"));
  expect(result.current.turns["b"]?.turn.status).toBe("running");
});

test("a turn paused on its card keeps its session", async () => {
  const { result } = renderHook(() => useAgentTurn());
  await open(result, "p");
  expect(result.current.turns["p"].turn.status).toBe("awaitingApproval");
  await open(result, "a");

  act(() => result.current.drop("p"));
  expect(result.current.turns["p"]?.turn.status).toBe("awaitingApproval");
});

test("Chat mode drops an idle closed tab's session the same way", async () => {
  const { result } = renderHook(() => usePlainChat());
  await act(async () => { await result.current.open("a"); });
  await act(async () => { await result.current.open("b"); });

  act(() => result.current.drop("a"));
  await act(async () => { await result.current.open("a"); });
  expect(loads.filter((id) => id === "a")).toHaveLength(2);

  // "a" is on screen now: its session stays.
  act(() => result.current.drop("a"));
  await act(async () => { await result.current.open("a"); });
  expect(loads.filter((id) => id === "a")).toHaveLength(2);
});

test("a background chat's queued messages keep its session", async () => {
  const { result } = renderHook(() => useAgentTurn());
  await open(result, "a");
  await open(result, "b");
  holdStart = true;
  act(() => {
    void result.current.send("hi");
  });
  await waitFor(() => expect(result.current.turns["b"].turn.status).toBe("running"));
  act(() => result.current.queue("later"));
  await open(result, "a");

  // The turn ends while its chat is in the background: the queue waits for
  // the user to open it, and the save settles.
  await act(async () => {
    heldStart?.(DONE);
  });
  await waitFor(() => expect(result.current.turns["b"].turn.status).toBe("done"));
  await act(async () => {});

  // The queue waits in the background session: closing its tab must not
  // throw the typed messages away.
  act(() => result.current.drop("b"));
  expect(result.current.turns["b"]).toBeTruthy();
});

test("a closed active chat goes once its replacement lands", async () => {
  const { result } = renderHook(() => useAgentTurn());
  await open(result, "a");

  act(() => result.current.drop("a"));
  // Still on screen: the fallback has not loaded.
  expect(result.current.turns["a"]).toBeTruthy();

  await open(result, "b");
  expect(result.current.turns["a"]).toBeUndefined();
});

test("a running chat whose tab closed keeps going in the background", async () => {
  const { result } = renderHook(() => useAgentTurn());
  await open(result, "a");
  await open(result, "b");
  act(() => {
    void result.current.send("hi");
  });
  await waitFor(() => expect(result.current.turns["b"].turn.status).toBe("running"));

  act(() => result.current.drop("b"));
  await open(result, "a");
  expect(result.current.turns["b"]?.turn.status).toBe("running");
});

test("Chat mode lets a closed active chat go once its replacement lands", async () => {
  const { result } = renderHook(() => usePlainChat());
  await act(async () => { await result.current.open("a"); });
  act(() => result.current.drop("a"));
  await act(async () => { await result.current.open("b"); });

  // Dropped: opening it again reads the record afresh.
  const before = loads.filter((id) => id === "a").length;
  await act(async () => { await result.current.open("a"); });
  expect(loads.filter((id) => id === "a").length).toBe(before + 1);
});

test("a reopened chat is not dropped by a later switch", async () => {
  const { result } = renderHook(() => useAgentTurn());
  await open(result, "a");
  act(() => result.current.drop("a"));
  // Reopened from the sidebar before any fallback landed: the mark must go.
  await open(result, "a");
  await open(result, "b");
  expect(result.current.turns["a"]).toBeTruthy();
});

test("a chat folding its history keeps its session", async () => {
  const { result } = renderHook(() => useAgentTurn());
  await open(result, "a");
  await open(result, "b");
  holdCompact = true;
  act(() => {
    void result.current.compact(true);
  });
  await waitFor(() => expect(result.current.compacting).toBe(true));
  await open(result, "a");

  act(() => result.current.drop("b"));
  expect(result.current.turns["b"]).toBeTruthy();
});

test("an unwritten save keeps its session until it lands", async () => {
  const { result } = renderHook(() => useAgentTurn());
  await open(result, "a");
  holdSave = true;
  act(() => result.current.editPlan("the plan"));
  await open(result, "b");

  act(() => result.current.drop("a"));
  expect(result.current.turns["a"]).toBeTruthy();

  await act(async () => {
    heldSaves.shift()?.(null);
  });
  act(() => result.current.drop("a"));
  expect(result.current.turns["a"]).toBeUndefined();
});

test("Chat mode clears the mark when the closed chat is reopened", async () => {
  const { result } = renderHook(() => usePlainChat());
  await act(async () => { await result.current.open("a"); });
  act(() => result.current.drop("a"));
  await act(async () => { await result.current.open("a"); });
  await act(async () => { await result.current.open("b"); });

  // The session survived the switch: opening it again reads nothing.
  const before = loads.filter((id) => id === "a").length;
  await act(async () => { await result.current.open("a"); });
  expect(loads.filter((id) => id === "a").length).toBe(before);
});

test("unread notes of a turn keep their background session", async () => {
  const { result } = renderHook(() => useAgentTurn());
  await open(result, "a");
  await open(result, "b");
  holdStart = true;
  act(() => {
    void result.current.send("hi");
  });
  await waitFor(() => expect(result.current.turns["b"].turn.status).toBe("running"));
  // A second message while the turn runs is a note to it.
  act(() => {
    void result.current.send("a note");
  });
  await open(result, "a");

  await act(async () => {
    heldStart?.(DONE);
  });
  await waitFor(() => expect(result.current.turns["b"].turn.status).toBe("done"));
  await act(async () => {});

  act(() => result.current.drop("b"));
  expect(result.current.turns["b"]).toBeTruthy();
});

test("a new chat sweeps the empty one it replaces", async () => {
  const { result } = renderHook(() => useAgentTurn());
  const first = result.current.sessionKey;
  act(() => result.current.reset());
  expect(result.current.sessionKey).not.toBe(first);
  // The empty fresh chat is gone, not lingering beside the new one.
  expect(Object.keys(result.current.turns)).toHaveLength(1);
  act(() => result.current.reset());
  expect(Object.keys(result.current.turns)).toHaveLength(1);
});

test("a saved chat with no blocks survives a new chat", async () => {
  const { result } = renderHook(() => useAgentTurn());
  await open(result, "empty");
  act(() => result.current.reset());
  expect(result.current.turns["empty"]).toBeTruthy();
});

test("a running fresh turn survives a new chat", async () => {
  const { result } = renderHook(() => useAgentTurn());
  holdStart = true;
  act(() => {
    void result.current.send("hi");
  });
  await waitFor(() => expect(result.current.turn.status).toBe("running"));
  const running = result.current.sessionKey;
  act(() => result.current.reset());
  expect(result.current.turns[running]?.turn.status).toBe("running");
});

test("a draft handed back to the box keeps its session", async () => {
  const { result } = renderHook(() => useAgentTurn());
  await open(result, "a");
  act(() => result.current.branch("user:0"));
  const branched = result.current.sessionKey;
  expect(result.current.draft?.text).toBe("hello");
  await open(result, "b");

  act(() => result.current.drop(branched));
  expect(result.current.turns[branched]).toBeTruthy();
});

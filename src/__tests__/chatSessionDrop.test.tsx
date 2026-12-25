import { afterAll, afterEach, expect, mock, test } from "bun:test";
import { act, renderHook, waitFor } from "@testing-library/react";

// A tab closed or pushed out of the strip offers its chat's session for
// release: an idle one goes and is read afresh next time it opens; what is
// in flight stays — the chat on screen, a running or paused turn, a draft
// handed back to the box.

const loads: string[] = [];
const record = (id: string) => ({
  id,
  title: id,
  messages: [{ role: "user", content: "hello" }],
  blocks: [{ kind: "user", id: "user:0", text: "hello" }],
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
    // A turn started in a test never ends: its session must stay.
    if (command === "chat_start") return new Promise(() => {});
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

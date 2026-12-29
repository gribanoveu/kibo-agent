import { describe, expect, test } from "bun:test";
import { act, renderHook } from "@testing-library/react";
import { useFolderConversation } from "../hooks/chat/useFolderConversation";

type Props = { path: string | null; resumed: boolean; latest?: string; blocks?: unknown[] };

function setup(initial: Props) {
  const opened: string[] = [];
  let resets = 0;
  const agent = (blocks: unknown[] = []) => ({
    turn: { blocks },
    open: (id: string) => {
      opened.push(id);
      return true;
    },
    reset: () => resets++,
  });
  const hook = renderHook((p: Props) => useFolderConversation(p.path, p.resumed, p.latest, agent(p.blocks)), {
    initialProps: initial,
  });
  return { ...hook, opened, resets: () => resets };
}

describe("coming back to a folder", () => {
  test("its latest conversation opens once the list arrives", () => {
    const h = setup({ path: "/a", resumed: true });
    expect(h.opened).toEqual([]);
    h.rerender({ path: "/a", resumed: true, latest: "c2" });
    expect(h.opened).toEqual(["c2"]);
  });

  test("once: a later change of the list opens nothing", () => {
    const h = setup({ path: "/a", resumed: true, latest: "c2" });
    h.rerender({ path: "/a", resumed: true, latest: "c3" });
    expect(h.opened).toEqual(["c2"]);
  });

  test("not over something already on screen", () => {
    const h = setup({ path: "/a", resumed: true, latest: "c2", blocks: [{}] });
    expect(h.opened).toEqual([]);
  });

  // F-8.6: the comeback is the launch's. A folder with no chat to reopen
  // leaves it armed, and a folder opened later must not take it.
  test("not after the user has moved to another folder", () => {
    const h = setup({ path: "/a", resumed: true });
    h.rerender({ path: "/b", resumed: true });
    h.rerender({ path: "/b", resumed: true, latest: "b1" });
    expect(h.opened).toEqual([]);
  });

  test("not for a folder chosen by hand", () => {
    const h = setup({ path: "/a", resumed: false, latest: "c2" });
    expect(h.opened).toEqual([]);
  });
});

describe("switching folders", () => {
  test("starts a fresh thread", () => {
    const h = setup({ path: "/a", resumed: false });
    h.rerender({ path: "/b", resumed: false });
    expect(h.resets()).toBe(1);
    h.rerender({ path: "/b", resumed: false });
    expect(h.resets()).toBe(1);
  });

  test("but the first folder opened is not a switch, nor is a re-render", () => {
    const h = setup({ path: null, resumed: false });
    h.rerender({ path: "/a", resumed: true });
    h.rerender({ path: "/a", resumed: true });
    expect(h.resets()).toBe(0);
  });
});

describe("a chat moved to another folder", () => {
  type Outcome = boolean | "reject" | "hold";
  type Move = { id: string; path: string; continue?: boolean };
  type Props = { path: string | null; moved?: Move | null; outcome?: Outcome };

  function movedSetup(initial: Props) {
    const opened: string[] = [];
    const told: [boolean, Move, number][] = [];
    let land: (opened: boolean) => void = () => {};
    let renders = 0;
    const hook = renderHook(
      (p: Props) => {
        const version = ++renders;
        return useFolderConversation(
          p.path,
          false,
          undefined,
          {
            turn: { blocks: [] },
            open: (id: string) => {
              opened.push(id);
              if (p.outcome === "hold") return new Promise<boolean>((resolve) => (land = resolve));
              if (p.outcome === "reject") return Promise.reject(new Error("boom"));
              return Promise.resolve(p.outcome ?? true);
            },
            reset: () => {},
          },
          p.moved,
          (done, moved) => told.push([done, moved, version]),
        );
      },
      { initialProps: initial },
    );
    return { ...hook, opened, told, land: (opened: boolean) => land(opened), renders: () => renders };
  }

  test("opens once its folder is the active one, and says it did", async () => {
    const h = movedSetup({ path: "/a" });
    expect(h.opened).toEqual([]);
    const move = { id: "c1", path: "/b" };
    await act(async () => h.rerender({ path: "/b", moved: move }));
    expect(h.opened).toEqual(["c1"]);
    expect(h.told.map(([opened, moved]) => [opened, moved.id])).toEqual([[true, "c1"]]);
    // The wait itself, by identity: that is what tells it from a later one.
    expect(h.told[0][1]).toBe(move);
  });

  test("once, through re-renders of the same move, and not before its folder", async () => {
    const h = movedSetup({ path: "/a" });
    const move = { id: "c1", path: "/b" };
    // The folder has not been opened yet: the chat waits for it.
    await act(async () => h.rerender({ path: "/a", moved: move }));
    expect(h.opened).toEqual([]);
    await act(async () => h.rerender({ path: "/b", moved: move }));
    expect(h.opened).toEqual(["c1"]);
    // Another render with nothing new in it is not another open.
    await act(async () => h.rerender({ path: "/b", moved: move }));
    expect(h.opened).toEqual(["c1"]);
    expect(h.told).toHaveLength(1);
  });

  test("a chat that did not open says so, so nothing goes on in it", async () => {
    const h = movedSetup({ path: "/a" });
    await act(async () => h.rerender({ path: "/b", moved: { id: "c1", path: "/b" }, outcome: false }));
    expect(h.opened).toEqual(["c1"]);
    expect(h.told.map(([opened, moved]) => [opened, moved.id])).toEqual([[false, "c1"]]);
  });

  test("an open that throws says it did not open", async () => {
    const h = movedSetup({ path: "/a" });
    await act(async () => h.rerender({ path: "/b", moved: { id: "c1", path: "/b" }, outcome: "reject" }));
    expect(h.opened).toEqual(["c1"]);
    expect(h.told.map(([opened, moved]) => [opened, moved.id])).toEqual([[false, "c1"]]);
  });

  test("a move that lands late reports to the newest callback", async () => {
    const h = movedSetup({ path: "/a" });
    const move = { id: "c1", path: "/b" };
    await act(async () => h.rerender({ path: "/b", moved: move, outcome: "hold" }));
    expect(h.told).toHaveLength(0);
    // Another render while the record still loads: a newer callback exists.
    await act(async () => h.rerender({ path: "/b", moved: move, outcome: "hold" }));
    await act(async () => {
      h.land(true);
      await Promise.resolve();
    });
    expect(h.opened).toEqual(["c1"], "the move opened once, from its first render");
    expect(h.told).toHaveLength(1);
    const [opened, landed, version] = h.told[0];
    expect([opened, landed.id]).toEqual([true, "c1"]);
    expect(version).toBe(h.renders(), "the callback of the latest render, not the one that started it");
  });
});

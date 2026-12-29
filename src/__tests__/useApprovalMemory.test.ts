import { afterAll, afterEach, describe, expect, mock, test } from "bun:test";

// The mode is put back from the backend's memory whenever the chat or folder
// changes; Auto coming back on by itself is said out loud. Full access is never
// put back from memory, and says nothing when its own chat is restored.

const calls: { command: string; args: unknown }[] = [];
let restored = "ask";
let refuse = false;
// Set to hold restores back until the test lets them answer.
let gate: Promise<void> | null = null;
let scope = "repository";

mock.module("@tauri-apps/api/core", () => ({
  invoke: (command: string, args: unknown) => {
    calls.push({ command, args });
    if (refuse) return Promise.reject(new Error("no"));
    if (command === "approval_restore") {
      const answer = restored;
      return (gate ?? Promise.resolve()).then(() => answer);
    }
    if (command === "approval_remember_get") return Promise.resolve(scope);
    return Promise.resolve(null);
  },
  transformCallback: (callback: unknown) => callback,
}));

(window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
afterAll(() => {
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});

const { useApprovalMemory } = await import("../hooks/chat/useApprovalMemory");
const { act, renderHook, waitFor } = await import("@testing-library/react");

afterEach(() => {
  calls.length = 0;
  restored = "ask";
  refuse = false;
  gate = null;
  scope = "repository";
});

const restores = () => calls.filter((c) => c.command === "approval_restore").map((c) => c.args);

describe("remembered approval mode", () => {
  test("each chat and folder gets back what was chosen for it, and a return of Auto is said", async () => {
    let told = 0;
    restored = "auto";
    const { result, rerender } = renderHook(({ chat, folder }) => useApprovalMemory(chat, folder, () => told++), {
      initialProps: { chat: "c1" as string | null, folder: "/repo" },
    });
    await waitFor(() => expect(result.current.mode).toBe("auto"));
    expect(result.current.remember).toBe("repository");
    expect(told).toBe(1);

    rerender({ chat: "c2", folder: "/repo" });
    await waitFor(() => expect(restores()).toContainEqual({ chatId: "c2", folderless: false }));
    expect(told).toBe(1, "already on: nothing new to say");

    restored = "ask";
    rerender({ chat: null, folder: "/repo" });
    await waitFor(() => expect(result.current.mode).toBe("ask"));
    expect(restores().at(-1)).toEqual({ chatId: null, folderless: false });
  });

  /// The chat it was turned on in keeps Full access across the restore that
  /// names it: the chip stays Full, and nothing is said — it is not an Auto
  /// that came back by itself.
  test("full access put back to its own chat is not an Auto coming back", async () => {
    let told = 0;
    restored = "full";
    const { result } = renderHook(() => useApprovalMemory("c1", "/repo", () => told++));
    await waitFor(() => expect(result.current.mode).toBe("full"));
    expect(told).toBe(0);
  });

  test("a pick is remembered for the chat it was made in, and only moves once accepted", async () => {
    const { result } = renderHook(() => useApprovalMemory("c1", "/repo", () => {}));
    await waitFor(() => expect(result.current.remember).toBe("repository"));
    await act(async () => {
      expect(await result.current.pick("full")).toBeNull();
    });
    expect(calls).toContainEqual({ command: "approval_set_mode", args: { mode: "full", chatId: "c1", folderless: false } });
    expect(result.current.mode).toBe("full");

    refuse = true;
    await act(async () => {
      expect(await result.current.pick("ask")).toBeTruthy();
    });
    expect(result.current.mode).toBe("full");
  });

  test("a restore that answers after the user picked does not undo the pick", async () => {
    let open = () => {};
    gate = new Promise((resolve) => (open = resolve));
    scope = "chat"; // the default: loading it starts no second restore
    const { result } = renderHook(() => useApprovalMemory("c1", "/repo", () => {}));
    await act(async () => {
      expect(await result.current.pick("full")).toBeNull();
    });
    await act(async () => {
      open();
      await gate;
    });
    expect(result.current.mode).toBe("full");
  });

  test("a folderless chat passes its flag to restore and pick, and changing it re-restores", async () => {
    const { result, rerender } = renderHook(
      ({ folderless }) => useApprovalMemory("fl1", null, () => {}, folderless),
      { initialProps: { folderless: true } },
    );
    await waitFor(() => expect(restores()).toContainEqual({ chatId: "fl1", folderless: true }));

    await act(async () => {
      expect(await result.current.pick("auto")).toBeNull();
    });
    expect(calls).toContainEqual({ command: "approval_set_mode", args: { mode: "auto", chatId: "fl1", folderless: true } });

    rerender({ folderless: false });
    await waitFor(() => expect(restores().at(-1)).toEqual({ chatId: "fl1", folderless: false }));
  });

  test("where it is remembered is saved, and asked again under the new rule", async () => {
    const { result } = renderHook(() => useApprovalMemory("c1", "/repo", () => {}));
    await waitFor(() => expect(result.current.remember).toBe("repository"));
    const before = restores().length;
    await act(async () => {
      expect(await result.current.pickRemember("chat")).toBeNull();
    });
    expect(calls).toContainEqual({ command: "approval_remember_set", args: { remember: "chat" } });
    await waitFor(() => expect(restores().length).toBeGreaterThan(before));
  });
});

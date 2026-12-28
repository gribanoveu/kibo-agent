import { afterAll, afterEach, describe, expect, mock, test } from "bun:test";
import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import type { WorktreeCheck } from "../lib/workspace/git";

// Removing the open worktree: shown first, then the window goes back to the
// main folder, and only then is the worktree deleted with its chats. Work
// that is not committed is never deleted.

const clean: WorktreeCheck = {
  main: "/work/kibo",
  branch: "kibo/main-0925-2214",
  dirty: [],
  ownCommits: 0,
  keepsBranch: false,
  chats: 2,
};
let check: WorktreeCheck = clean;
let removeFails = false;
const calls: { command: string; args: unknown }[] = [];

mock.module("@tauri-apps/api/core", () => ({
  invoke: (command: string, args: unknown) => {
    calls.push({ command, args });
    if (command === "git_worktree_check") return Promise.resolve(check);
    if (command === "git_worktree_remove") {
      return removeFails ? Promise.reject(new Error("worktree.dirty")) : Promise.resolve({ branchKept: null, chatsRemoved: 2 });
    }
    return Promise.resolve(null);
  },
  transformCallback: (callback: unknown) => callback,
}));
(window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
afterAll(() => {
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});
afterEach(() => {
  check = clean;
  removeFails = false;
  calls.length = 0;
});

const { releaseWorktree, useWorktreeRemoval, describeRemoval } = await import("../hooks/workspace/useWorktreeRemoval");
const { WorktreeRemoveDialog } = await import("../components/workspace/git/WorktreeRemoveDialog");
const { FolderTab } = await import("../components/workspace/folder/FolderTab");

const WORKTREE = "/home/.kibo/worktrees/kibo/main-0925-2214";
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));

const removal = () => {
  const log: string[] = [];
  const hook = renderHook(() =>
    useWorktreeRemoval({
      notify: (message) => log.push(`notify ${message}`),
      refreshRecent: () => log.push("refresh"),
    }),
  );
  return { hook, log };
};

describe("removing a worktree from the list", () => {
  test("reads it, shows it, and removes that one only once confirmed", async () => {
    const { hook, log } = removal();
    await act(() => hook.result.current.ask(WORKTREE));
    expect(hook.result.current.asked).toEqual({ path: WORKTREE, check: clean });
    expect(calls).toEqual([{ command: "git_worktree_check", args: { path: WORKTREE } }]);

    await act(() => hook.result.current.confirm());
    expect(hook.result.current.asked).toBeNull();
    expect(calls[1]).toEqual({ command: "git_worktree_remove", args: { path: WORKTREE } });
    expect(log).toEqual(["notify Worktree removed with its 2 chats", "refresh"]);
  });

  test("closed without confirming, nothing is removed", async () => {
    const { hook, log } = removal();
    await act(() => hook.result.current.ask(WORKTREE));
    act(() => hook.result.current.close());
    await act(() => hook.result.current.confirm());
    expect(calls.map((call) => call.command)).toEqual(["git_worktree_check"]);
    expect(log).toEqual([]);
  });

  /// The dialog's Remove closes the folder and lets its chats go first: while
  /// that runs the question stays up, and a second press or a dismissal does
  /// nothing.
  test("while the worktree is let go, the question cannot be dismissed or confirmed twice", async () => {
    let release!: (ok: boolean) => void;
    const log: string[] = [];
    const hook = renderHook(() =>
      useWorktreeRemoval({
        notify: (message) => log.push(`notify ${message}`),
        refreshRecent: () => log.push("refresh"),
        beforeRemove: (path) => {
          log.push(`before ${path}`);
          return new Promise<boolean>((resolve) => { release = resolve; });
        },
      }),
    );
    await act(() => hook.result.current.ask(WORKTREE));
    let first!: Promise<void>;
    act(() => {
      first = hook.result.current.confirm();
    });
    expect(hook.result.current.removing).toBe(true);
    act(() => hook.result.current.close());
    expect(hook.result.current.asked).not.toBeNull();
    act(() => {
      void hook.result.current.confirm();
    });
    await act(async () => {
      release(true);
      await first;
    });
    expect(calls.map((call) => call.command)).toEqual(["git_worktree_check", "git_worktree_remove"]);
    expect(hook.result.current.asked).toBeNull();
    expect(hook.result.current.removing).toBe(false);
    expect(log).toEqual([`before ${WORKTREE}`, "notify Worktree removed with its 2 chats", "refresh"]);
  });

  test("a chat that cannot be let go refuses the removal, and nothing is deleted", async () => {
    const hook = renderHook(() => 
      useWorktreeRemoval({ notify: () => {}, refreshRecent: () => {}, beforeRemove: async () => false }),
    );
    await act(() => hook.result.current.ask(WORKTREE));
    await act(() => hook.result.current.confirm());
    expect(calls.map((call) => call.command)).toEqual(["git_worktree_check"]);
    expect(hook.result.current.asked).not.toBeNull();
    expect(hook.result.current.removing).toBe(false);
  });

  test("what was kept for the chats goes only once the worktree is gone", async () => {
    const log: string[] = [];
    const hook = renderHook(() =>
      useWorktreeRemoval({
        notify: (message) => log.push(`notify ${message}`),
        refreshRecent: () => {},
        beforeRemove: async () => true,
        afterRemove: (path) => log.push(`after ${path}`),
      }),
    );
    await act(() => hook.result.current.ask(WORKTREE));
    await act(() => hook.result.current.confirm());
    expect(log).toEqual([`notify Worktree removed with its 2 chats`, `after ${WORKTREE}`]);

    log.length = 0;
    removeFails = true;
    await act(() => hook.result.current.ask(WORKTREE));
    await act(() => hook.result.current.confirm());
    expect(log).toEqual(["notify worktree.dirty"], "a refused removal keeps the drafts");
    expect(hook.result.current.asked).toBeNull();
  });

  test("the toast says what went with it and what stayed", () => {
    expect(describeRemoval({ branchKept: null, chatsRemoved: 0 })).toBe("Worktree removed");
    expect(describeRemoval({ branchKept: null, chatsRemoved: 1 })).toBe("Worktree removed with its chat");
    expect(describeRemoval({ branchKept: "kibo/x", chatsRemoved: 3 })).toBe(
      "Worktree removed with its 3 chats — branch kibo/x kept",
    );
  });
});

describe("letting go of a worktree before it is deleted", () => {
  const steps: string[] = [];
  const release = (over: Partial<Parameters<typeof releaseWorktree>[0]> = {}) =>
    releaseWorktree({
      chats: ["c1", "c2"],
      busy: () => false,
      discard: async (id) => {
        steps.push(`discard ${id}`);
        return true;
      },
      close: async () => {
        steps.push("close");
        return true;
      },
      ...over,
    });

  test("lets every chat go, then closes the folder", async () => {
    steps.length = 0;
    expect(await release()).toBe("ok");
    expect(steps).toEqual(["discard c1", "discard c2", "close"]);
  });

  test("a chat working now refuses before any chat is let go or the folder closes", async () => {
    steps.length = 0;
    expect(await release({ busy: (id) => id === "c2" })).toBe("chat");
    expect(steps).toEqual([]);
  });

  test("a chat that cannot be let go stops the removal there", async () => {
    steps.length = 0;
    const outcome = await release({
      discard: async (id) => {
        steps.push(`discard ${id}`);
        return id !== "c2";
      },
    });
    expect(outcome).toBe("chat");
    expect(steps).toEqual(["discard c1", "discard c2"]);
  });

  test("a folder that stays open is told apart from a chat that refused", async () => {
    steps.length = 0;
    expect(await release({ close: async () => {
      steps.push("close");
      return false;
    } })).toBe("close");
    expect(steps).toEqual(["discard c1", "discard c2", "close"]);
  });
});

describe("the dialog", () => {
  const dialog = (over: Partial<WorktreeCheck>) => {
    let confirmed = 0;
    render(
      <WorktreeRemoveDialog
        asked={{ path: WORKTREE, check: { ...clean, ...over } }}
        onConfirm={() => confirmed++}
        onClose={() => {}}
      />,
    );
    return () => confirmed;
  };

  test("says what goes and asks", () => {
    const confirmed = dialog({});
    const text = screen.getByRole("dialog").textContent ?? "";
    expect(text).toContain("The folder main-0925-2214, a worktree of kibo, is deleted.");
    expect(text).toContain("Its 2 chats are deleted with it.");
    expect(text).toContain("Branch kibo/main-0925-2214 is deleted");
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(confirmed()).toBe(1);
  });

  test("names the branch it keeps and why", () => {
    dialog({ ownCommits: 2, keepsBranch: true, chats: 1 });
    const text = screen.getByRole("dialog").textContent ?? "";
    expect(text).toContain("Its chat is deleted with it.");
    expect(text).toContain("Branch kibo/main-0925-2214 is kept — 2 commits are only on it.");
  });

  test("uncommitted work: lists it and offers no way to remove", () => {
    dialog({ dirty: ["src/a.ts", "notes.md"] });
    expect(screen.getAllByRole("listitem").map((li) => li.textContent)).toEqual(["src/a.ts", "notes.md"]);
    expect(screen.queryByRole("button", { name: "Remove" })).toBeNull();
    expect(screen.getByRole("dialog").textContent).toContain("Nothing was removed");
  });

  test("commits on no branch: refused as well", () => {
    dialog({ branch: null, ownCommits: 3 });
    expect(screen.getByRole("dialog").textContent).toContain("3 commits are on no branch");
    expect(screen.queryByRole("button", { name: "Remove" })).toBeNull();
  });
});

describe("the folder menu", () => {
  const menu = (open: string) => {
    const asked: string[] = [];
    render(
      <FolderTab
        path={open}
        recent={[
          { path: "/work/kibo", worktreeOf: null },
          { path: WORKTREE, worktreeOf: "/work/kibo" },
        ]}
        onOpenFolder={() => {}}
        onPickFolder={() => {}}
        onRemoveWorktree={(path) => asked.push(path)}
      />,
    );
    fireEvent.click(screen.getByRole("button", { expanded: false }));
    return asked;
  };

  test("offers removal on a worktree's row, and not on an ordinary folder's", () => {
    const asked = menu("/work/kibo");
    const buttons = screen.getAllByRole("button", { name: /remove/i }).filter((b) => b.className === "dropdown-action");
    expect(buttons.map((b) => b.getAttribute("aria-label"))).toEqual(["Remove this worktree…"]);
    fireEvent.click(buttons[0]);
    expect(asked).toEqual([WORKTREE]);
  });

  test("the open worktree is offered too — its folder closes on confirm", () => {
    const asked = menu(WORKTREE);
    const button = screen.getByRole("button", { name: "Remove this worktree…" });
    expect(button.getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(button);
    expect(asked).toEqual([WORKTREE]);
  });
});

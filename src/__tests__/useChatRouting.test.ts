import { afterAll, describe, expect, test, mock } from "bun:test";
import { act, renderHook } from "@testing-library/react";
import { COMMIT_REQUEST, PULL_REQUEST, PULL_REQUEST_ON_SERVER, REVIEW_REQUEST, SYNC_BASE } from "../lib/chat/offer";
import { withLanguageReminder } from "../lib/settings/settings";
import { STAY } from "../hooks/chat/useSidebarActions";

// Module mocks are global to the run: keep every other export as it is, so a
// later file's import of these modules still finds what it needs. The spread
// snapshots the values — the namespace itself is live, and the mock patches
// its bindings in place.
const realSavedChats = { ...(await import("../lib/chat/savedChats")) };
const realDialog = { ...(await import("../lib/ui/dialog")) };
const moved = { path: "/repo-wt", fail: null as string | null, hold: false, lands: [] as (() => void)[], calls: [] as [string, string | undefined][] };
const continued = { fail: null as string | null, calls: [] as string[] };
const exported: [string, string][] = [];
const exportFail = { value: null as string | null };
const savePath = { value: "/tmp/chat.md" as string | null };
mock.module("../lib/chat/savedChats", () => ({
  ...realSavedChats,
  moveChatToWorktree: async (id: string, base?: string) => {
    moved.calls.push([id, base]);
    if (moved.hold) await new Promise<void>((resolve) => moved.lands.push(resolve));
    if (moved.fail) throw new Error(moved.fail);
    return moved.path;
  },
  continueInWorktree: async (id: string) => {
    continued.calls.push(id);
    if (continued.fail) throw new Error(continued.fail);
  },
  exportChat: async (id: string, path: string) => {
    exported.push([id, path]);
    if (exportFail.value) throw new Error(exportFail.value);
  },
}));
mock.module("../lib/ui/dialog", () => ({ ...realDialog, pickSavePath: async () => savePath.value }));

// File order is not alphabetical: give the real modules back, or a later
// file's own save/worktree tests would run against these doubles.
afterAll(() => {
  mock.module("../lib/chat/savedChats", () => realSavedChats);
  mock.module("../lib/ui/dialog", () => realDialog);
});

const { useChatRouting } = await import("../hooks/chat/useChatRouting");

type Over = Partial<{
  agentMode: boolean;
  path: string | null;
  chatId: string | null;
  status: string;
  openAnswer: boolean;
  pickAnswer: string | null;
  resetAnswer: boolean;
  newChatAnswer: boolean;
  compactResult: true | string | null;
  compacting: boolean;
  modeFail: string | null;
  worktreeMain: string | null;
  pullRequestsOn: boolean;
  closeAnswer: boolean;
  replyLanguage: "auto" | "english" | "russian";
  holdOpens: boolean;
  guardBlocks: boolean;
  c1Folder: string;
  folderlessIds: string[];
  draftFolderlessApplies: boolean;
}>;

/** The stores as recording doubles; the guard lets everything through unless `guardBlocks`. */
function setup(over: Over = {}) {
  const calls: string[] = [];
  const said: string[] = [];
  const asked: string[] = [];
  const guarded: string[][] = [];
  const sent: [string, string | undefined, unknown[], boolean | undefined][] = [];
  const back: [string, unknown[]][] = [];
  let sessionFolderless = false;
  let focused = 0;
  let left = 0;
  const opens: ((opened: boolean) => void)[] = [];
  const chat = { id: over.chatId === undefined ? "c1" : over.chatId };
  const agent = {
    get chatId() {
      return chat.id;
    },
    turn: { status: over.status ?? "idle", blocks: [] },
    open: async (id: string) => {
      calls.push(`agent.open:${id}`);
      return over.openAnswer ?? true;
    },
    reset: () => {
      calls.push("agent.reset");
      return over.resetAnswer ?? true;
    },
    send: (text: string, command?: string, images: unknown[] = [], implement?: boolean) => {
      sent.push([text, command, images, implement]);
    },
    compact: async (force: boolean) => {
      calls.push(`compact:${force}`);
      return over.compactResult === undefined ? true : over.compactResult;
    },
    compacting: over.compacting ?? false,
    setDraftFolderless: (next: boolean) => {
      if (over.draftFolderlessApplies === false) return false;
      if (sessionFolderless !== next) {
        sessionFolderless = next;
        calls.push(`draftFolderless:${next}`);
      }
      return true;
    },
  };
  const plain = {
    open: async (id: string) => {
      calls.push(`plain.open:${id}`);
      return over.openAnswer ?? true;
    },
    newChat: () => {
      calls.push("plain.newChat");
      return over.newChatAnswer ?? true;
    },
  };
  const folderlessIds = over.folderlessIds ?? [];
  const history = {
    chats: [{ id: "c1", title: "My chat", archived: false }],
    folderlessIds,
    folderlessChats: folderlessIds.map((id) => ({ id, title: id, updatedAt: 1, archived: false })),
    folderOf: (id: string) =>
      folderlessIds.includes(id) ? null : id === "c2" ? "/other" : (over.c1Folder ?? "/repo"),
  };
  const workspace = {
    path: over.path === undefined ? "/repo" : over.path,
    open: (path: string) => {
      calls.push(`workspace.open:${path}`);
      // Held until the test lets it land, to pick another chat meanwhile.
      if (over.holdOpens) return new Promise<boolean>((resolve) => opens.push(resolve));
      return Promise.resolve(over.openAnswer ?? true);
    },
    pick: async () => {
      calls.push("workspace.pick");
      return over.pickAnswer ?? null;
    },
    close: (folder: string) => {
      calls.push(`workspace.close:${folder}`);
      return Promise.resolve(over.closeAnswer ?? true);
    },
  };
  const folderSwitch = {
    guard: (go: () => void, _onCancel?: () => void, closing: string[] = []) => {
      calls.push("guard");
      guarded.push(closing);
      // A guard that keeps its dialog open — a running turn there, say — runs nothing after it.
      if (over.guardBlocks) return Promise.resolve();
      return Promise.resolve(go());
    },
  };
  const conversation = {
    value: "agent" as const,
    pick: async (mode: string) => {
      calls.push(`pick:${mode}`);
      return over.modeFail ?? null;
    },
  };
  const view = renderHook(() =>
    useChatRouting({
      agentMode: over.agentMode ?? true,
      agent: agent as never,
      plain: plain as never,
      history: history as never,
      workspace: workspace as never,
      folderSwitch: folderSwitch as never,
      conversation,
      replyLanguage: over.replyLanguage ?? "auto",
      notify: (msg) => said.push(msg),
      focusComposer: () => focused++,
      leavePage: () => left++,
      giveBack: (text, images = []) => back.push([text, images]),
      worktreeMain: over.worktreeMain === undefined ? "/repo-main" : over.worktreeMain,
      pullRequestsOn: over.pullRequestsOn ?? false,
      openPlan: () => calls.push("openPlan"),
      askWorktreeRemoval: (path) => asked.push(path),
    }),
  );
  const landOpens = async (opened: boolean, count = opens.length) => {
    await act(async () => {
      for (const land of opens.splice(0, count)) land(opened);
    });
  };
  return { ...view, chat, calls, said, sent, back, asked, guarded, focused: () => focused, left: () => left, landOpens };
}

describe("picking a chat", () => {
  test("a chat of this folder opens directly; one that did not open says nothing of its own", async () => {
    const { result, calls, said, left } = setup();
    await act(async () => result.current.selectChat("c1"));
    expect(calls).toEqual(["agent.open:c1"]);
    expect(left()).toBe(1);
    expect(said).toEqual([]);
    // A chat that did not open shows its error in its place: no toast about
    // a running turn that is not it.
    const refused = setup({ openAnswer: false });
    await act(async () => refused.result.current.selectChat("c1"));
    expect(refused.said).toEqual([]);
    const chat = setup({ agentMode: false });
    await act(async () => chat.result.current.selectChat("c1"));
    expect(chat.calls).toEqual(["plain.open:c1"]);
  });

  test("a chat of another folder waits for the folder, and a failed open drops only its own chat", async () => {
    const { result, calls, landOpens } = setup({ holdOpens: true });
    act(() => result.current.selectChat("c2"));
    expect(calls).toEqual(["guard", "workspace.open:/other"]);
    expect(result.current.pendingChat).toEqual({ id: "c2", path: "/other" });
    // Another chat of a third folder is picked while the first open is on its way.
    act(() => result.current.selectChat("c3", "/third"));
    expect(result.current.pendingChat).toEqual({ id: "c3", path: "/third" });
    // Only the first open lands, and fails: the chat picked since stays.
    await landOpens(false, 1);
    expect(result.current.pendingChat).toEqual({ id: "c3", path: "/third" });
    const alone = setup({ holdOpens: true });
    act(() => alone.result.current.selectChat("c2"));
    await alone.landOpens(false);
    expect(alone.result.current.pendingChat).toBeNull();
    // A chat of this folder picked meanwhile drops the one still on its way.
    const since = setup({ holdOpens: true });
    act(() => since.result.current.selectChat("c2"));
    await act(async () => since.result.current.selectChat("c1"));
    expect(since.result.current.pendingChat).toBeNull();
  });

  test("a new chat resets the mode's own thread, or says to stop the turn", () => {
    const agent = setup();
    act(() => agent.result.current.newChat());
    expect(agent.calls).toEqual(["agent.reset"]);
    expect(agent.focused()).toBe(1);
    const busy = setup({ resetAnswer: false });
    act(() => busy.result.current.newChat());
    expect(busy.said).toEqual([STAY()]);
    expect(busy.focused()).toBe(0);
    const chat = setup({ agentMode: false, newChatAnswer: false });
    act(() => chat.result.current.newChat());
    expect(chat.said).toEqual([STAY()]);
  });

  test("the section's + opens another folder through the guard; its own folder starts a chat", async () => {
    const { result, calls } = setup();
    await act(async () => result.current.newChatIn("/other"));
    expect(calls).toEqual(["guard", "workspace.open:/other"]);
    const own = setup();
    act(() => own.result.current.newChatIn("/repo"));
    expect(own.calls).toEqual(["agent.reset"]);
  });

  test("a folderless chat opens without opening or closing its project folder; a regular chat clears folderlessDraft", async () => {
    const withDraft = setup({ path: "/repo", folderlessIds: ["fl1"] });
    act(() => withDraft.result.current.newFolderlessChat());
    expect(withDraft.result.current.folderlessDraft).toBe(true);

    await act(async () => withDraft.result.current.selectChat("fl1"));
    expect(withDraft.calls).toEqual(["agent.reset", "draftFolderless:true", "draftFolderless:false", "agent.open:fl1"]);
    expect(withDraft.result.current.folderlessDraft).toBe(false);

    // Even an explicit folder passed by a caller does not move a folderless chat.
    const explicit = setup({ path: "/repo", folderlessIds: ["fl1"] });
    await act(async () => explicit.result.current.selectChat("fl1", "/other"));
    expect(explicit.calls).toEqual(["agent.open:fl1"]);

    // Selecting an ordinary chat after a folderless draft resets the draft flag.
    const regular = setup({ path: "/repo", folderlessIds: ["fl1"] });
    act(() => regular.result.current.pickFolderlessDraft());
    expect(regular.result.current.folderlessDraft).toBe(true);
    await act(async () => regular.result.current.selectChat("c1"));
    expect(regular.result.current.folderlessDraft).toBe(false);
    // The session's own flag is cleared on the way too, not just routing's state.
    expect(regular.calls).toEqual(["draftFolderless:true", "draftFolderless:false", "agent.open:c1"]);
  });

  test("newFolderlessChat marks a fresh draft folderless, respects a refused reset, and newChat clears it", () => {
    const made = setup({ path: "/repo" });
    act(() => made.result.current.newFolderlessChat());
    expect(made.calls).toEqual(["agent.reset", "draftFolderless:true"]);
    expect(made.result.current.folderlessDraft).toBe(true);
    expect(made.focused()).toBe(1);

    act(() => made.result.current.newChat());
    expect(made.result.current.folderlessDraft).toBe(false);

    const refused = setup({ path: "/repo", resetAnswer: false });
    act(() => refused.result.current.newFolderlessChat());
    expect(refused.result.current.folderlessDraft).toBe(false);
    expect(refused.said).toEqual([STAY()]);
  });
});

describe("sending", () => {
  test("a new draft with no open folder sends without workspace.pick and does not give text back", async () => {
    const { result, calls, back, sent } = setup({ path: null });
    await act(async () => result.current.send("fix it", undefined, [{ kind: "image" }]));
    expect(calls).toEqual([]);
    expect(back).toEqual([]);
    expect(sent).toEqual([["fix it", undefined, [{ kind: "image" }], undefined]]);
  });

  test("a refused draft mark is not stored in routing's folderlessDraft", () => {
    const refused = setup({ path: "/repo", draftFolderlessApplies: false });
    act(() => refused.result.current.pickFolderlessDraft());
    expect(refused.result.current.folderlessDraft).toBe(false);
  });

  test("an ordinary draft with a project folder open sends normally; folderlessDraft sends even with one open, without pick or giveBack", async () => {
    const ordinary = setup({ path: "/repo" });
    await act(async () => ordinary.result.current.send("project work"));
    expect(ordinary.calls).toEqual([]);
    expect(ordinary.back).toEqual([]);
    expect(ordinary.sent).toEqual([["project work", undefined, [], undefined]]);
    expect(ordinary.result.current.folderlessDraft).toBe(false);

    const draft = setup({ path: "/repo" });
    act(() => draft.result.current.pickFolderlessDraft());
    expect(draft.result.current.folderlessDraft).toBe(true);
    await act(async () => draft.result.current.send("scratch work"));
    expect(draft.calls).toEqual(["draftFolderless:true"]);
    expect(draft.back).toEqual([]);
    expect(draft.sent).toEqual([["scratch work", undefined, [], undefined]]);

    act(() => draft.result.current.clearFolderlessDraft());
    expect(draft.result.current.folderlessDraft).toBe(false);
    expect(draft.calls).toEqual(["draftFolderless:true", "draftFolderless:false"]);
  });

  test("a command's prompt ends with the reply language; auto names the window's own", async () => {
    const { result, sent } = setup({ replyLanguage: "russian" });
    await act(async () => result.current.send("/init", "Write AGENTS.md."));
    expect(sent).toEqual([["/init", withLanguageReminder("Write AGENTS.md.", "russian"), [], undefined]]);
    // `auto` is never silence: the model is told a language on every turn.
    const auto = setup();
    await act(async () => auto.result.current.send("/init", "Write AGENTS.md."));
    expect(auto.sent[0][1]).toMatch(/^Write AGENTS\.md\.\n\n\[Reply in (English|Russian)\.\]$/);
  });

  test("folding is refused while a turn runs; a failure says its reason, nothing to fold says so", async () => {
    const busy = setup({ status: "running" });
    await act(async () => busy.result.current.compactNow());
    expect(busy.said).toEqual(["Not while a turn is running"]);
    expect(busy.calls).toEqual([]);
    // A pass already under way is not "nothing to fold": the press is told
    // what it is waiting for, and the session is not asked at all.
    const folding = setup({ compacting: true });
    await act(async () => folding.result.current.compactNow());
    expect(folding.said).toEqual(["Already folding the history"]);
    expect(folding.calls).toEqual([]);
    const failed = setup({ compactResult: "Error: provider said no" });
    await act(async () => failed.result.current.compactNow());
    expect(failed.said).toEqual(["Error: provider said no"]);
    const nothing = setup({ compactResult: null });
    await act(async () => nothing.result.current.compactNow());
    expect(nothing.said).toEqual(["Nothing worth folding away yet"]);
    const ok = setup();
    await act(async () => ok.result.current.compactNow());
    expect(ok.calls).toEqual(["compact:true"]);
    expect(ok.said).toEqual([]);
  });
});

describe("the offers after an answer", () => {
  test("review, commit, pull request and base sync send their own request", async () => {
    const { result, sent } = setup();
    await act(async () => result.current.pickOffer({ kind: "review", reason: "why" }));
    await act(async () => result.current.pickOffer({ kind: "commit", reason: "why" }));
    await act(async () => result.current.pickOffer({ kind: "pullRequest", reason: "why" }));
    await act(async () => result.current.pickOffer({ kind: "syncBase", reason: "why" }));
    expect(sent.map(([text]) => text)).toEqual([REVIEW_REQUEST, COMMIT_REQUEST, PULL_REQUEST, SYNC_BASE]);
  });

  test("with Pull requests on, the PR offer names the app's own tool instead of gh", async () => {
    const { result, sent } = setup({ pullRequestsOn: true });
    await act(async () => result.current.pickOffer({ kind: "pullRequest", reason: "why" }));
    expect(sent.map(([text]) => text)).toEqual([PULL_REQUEST_ON_SERVER]);
  });

  test("a message offer sends exactly its text", async () => {
    const { result, sent } = setup();
    await act(async () => result.current.pickOffer({ kind: "message", reason: "why", text: "Start OF-1 and stop for review" }));
    expect(sent.map(([text]) => text)).toEqual(["Start OF-1 and stop for review"]);
  });

  test("a message offer without text sends nothing", async () => {
    const { result, sent } = setup();
    await act(async () => result.current.pickOffer({ kind: "message", reason: "why" }));
    expect(sent).toEqual([]);
  });

  test("the plan card opens the Plan tab and sends nothing; the tab's own button picks the writing mode first", async () => {
    const { result, calls, sent } = setup();
    await act(async () => result.current.pickOffer({ kind: "plan", reason: "why" }));
    expect(calls).toEqual(["openPlan"]);
    expect(sent).toEqual([]);
    await act(async () => result.current.implement());
    expect(calls).toEqual(["openPlan", "pick:agent"]);
    expect(sent).toEqual([["Implement the plan above. Work through the checklist in order.", undefined, [], true]]);
    const refused = setup({ modeFail: "not now" });
    await act(async () => refused.result.current.implement());
    expect(refused.sent).toEqual([]);
    expect(refused.said).toEqual(["not now"]);
  });

  test("worktree moves the chat and opens its folder beside this one; a failure drops the pending chat", async () => {
    const { result } = setup();
    await act(async () => result.current.pickOffer({ kind: "worktree", reason: "why" }));
    expect(result.current.pendingChat).toEqual({ id: "c1", path: "/repo-wt", continue: true });
    expect(moved.calls).toEqual([["c1", undefined]]);
    // The base the offer named goes with the press: the move starts there.
    const fromMain = setup();
    await act(async () => fromMain.result.current.pickOffer({ kind: "worktree", reason: "why", base: "main" }));
    expect(moved.calls.at(-1)).toEqual(["c1", "main"]);
    const refused = setup({ openAnswer: false });
    await act(async () => refused.result.current.pickOffer({ kind: "worktree", reason: "why" }));
    expect(refused.result.current.pendingChat).toBeNull();
    moved.fail = "boom";
    const failing = setup();
    await act(async () => failing.result.current.pickOffer({ kind: "worktree", reason: "why" }));
    expect(failing.result.current.pendingChat).toBeNull();
    expect(failing.said).toEqual(["boom"]);
    moved.fail = null;
    const noChat = setup({ chatId: null });
    await act(async () => noChat.result.current.pickOffer({ kind: "worktree", reason: "why" }));
    expect(noChat.calls).toEqual([]);
  });

  test("the pressed move goes on once its chat is open; a chat picked in the sidebar does not", async () => {
    continued.calls.length = 0;
    const pressed = setup();
    await act(async () => pressed.result.current.pickOffer({ kind: "worktree", reason: "why" }));
    const placed = pressed.result.current.pendingChat!;
    await act(async () => pressed.result.current.pendingChatOpened(true, placed));
    expect(continued.calls).toEqual(["c1"]);
    expect(pressed.result.current.pendingChat).toBeNull();

    // A chat that did not open is not asked to go on.
    const failed = setup();
    await act(async () => failed.result.current.pickOffer({ kind: "worktree", reason: "why" }));
    const notOpened = failed.result.current.pendingChat!;
    continued.calls.length = 0;
    await act(async () => failed.result.current.pendingChatOpened(false, notOpened));
    expect(continued.calls).toEqual([]);
    expect(failed.result.current.pendingChat).toBeNull();

    // A chat of another folder picked in the sidebar opens in its place: no
    // move is behind it, so nothing goes on.
    const picked = setup({ holdOpens: true });
    act(() => picked.result.current.selectChat("c2"));
    const sidebar = picked.result.current.pendingChat!;
    expect(sidebar).toEqual({ id: "c2", path: "/other" });
    await act(async () => picked.result.current.pendingChatOpened(true, sidebar));
    expect(continued.calls).toEqual([]);
    expect(picked.result.current.pendingChat).toBeNull();

    // A move whose chat is still loading loses to a chat picked since: the
    // picked one stays waiting and the moved one is not asked to go on.
    const overtaken = setup({ holdOpens: true });
    await act(async () => {
      void overtaken.result.current.pickOffer({ kind: "worktree", reason: "why" });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const moving = overtaken.result.current.pendingChat!;
    expect(moving).toEqual({ id: "c1", path: "/repo-wt", continue: true });
    act(() => overtaken.result.current.selectChat("c2"));
    expect(overtaken.result.current.pendingChat).toEqual({ id: "c2", path: "/other" });
    await act(async () => overtaken.result.current.pendingChatOpened(true, moving));
    expect(continued.calls).toEqual([]);
    expect(overtaken.result.current.pendingChat).toEqual({ id: "c2", path: "/other" });

    // The same for a wait on the very same chat: the object asked to open is
    // cleared, another wait for that chat picked since keeps waiting.
    const same = setup({ holdOpens: true, c1Folder: "/elsewhere" });
    await act(async () => {
      void same.result.current.pickOffer({ kind: "worktree", reason: "why" });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const first = same.result.current.pendingChat!;
    act(() => same.result.current.selectChat("c1"));
    const later = same.result.current.pendingChat!;
    expect(later).toEqual({ id: "c1", path: "/elsewhere" });
    await act(async () => same.result.current.pendingChatOpened(true, first));
    expect(continued.calls).toEqual([]);
    expect(same.result.current.pendingChat).toBe(later);

    // A worktree that failed to open drops only its own wait, not one picked
    // while the folder was opening.
    const unopened = setup({ holdOpens: true });
    await act(async () => {
      void unopened.result.current.pickOffer({ kind: "worktree", reason: "why" });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    act(() => unopened.result.current.selectChat("c2"));
    const chosen = unopened.result.current.pendingChat!;
    expect(chosen).toEqual({ id: "c2", path: "/other" });
    await unopened.landOpens(false, 1);
    expect(unopened.result.current.pendingChat).toBe(chosen);

    // A folder that failed to open drops only its own wait: a move of the
    // same chat pressed meanwhile keeps waiting for its worktree.
    const skipped = setup({ holdOpens: true, c1Folder: "/elsewhere" });
    act(() => skipped.result.current.selectChat("c1"));
    expect(skipped.result.current.pendingChat).toEqual({ id: "c1", path: "/elsewhere" });
    await act(async () => {
      void skipped.result.current.pickOffer({ kind: "worktree", reason: "why" });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const movedWait = skipped.result.current.pendingChat!;
    expect(movedWait).toEqual({ id: "c1", path: "/repo-wt", continue: true });
    await skipped.landOpens(false, 1);
    expect(skipped.result.current.pendingChat).toBe(movedWait);

    // A new chat drops what was waiting for its folder.
    const fresh = setup({ holdOpens: true });
    await act(async () => {
      void fresh.result.current.pickOffer({ kind: "worktree", reason: "why" });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    act(() => fresh.result.current.newChat());
    expect(fresh.result.current.pendingChat).toBeNull();

    // A move that failed leaves the chat picked since waiting for its folder.
    moved.fail = "boom";
    const failedMove = setup({ holdOpens: true });
    act(() => failedMove.result.current.selectChat("c2"));
    await act(async () => failedMove.result.current.pickOffer({ kind: "worktree", reason: "why" }));
    expect(failedMove.result.current.pendingChat).toEqual({ id: "c2", path: "/other" });
    expect(failedMove.said).toEqual(["boom"]);
    moved.fail = null;

    // A wake that fails says why instead of going quiet.
    continued.fail = "no wake";
    const failedWake = setup();
    await act(async () => failedWake.result.current.pickOffer({ kind: "worktree", reason: "why" }));
    const wakePlaced = failedWake.result.current.pendingChat!;
    await act(async () => failedWake.result.current.pendingChatOpened(true, wakePlaced));
    expect(failedWake.said).toEqual(["no wake"]);
    continued.fail = null;
  });

  /// A card pressed again while its move is on its way sends one move: a
  /// second would make a second worktree and could wipe the first's wait.
  test("a press twice over one move sends one move", async () => {
    moved.calls.length = 0;
    moved.hold = true;
    const twice = setup();
    act(() => {
      void twice.result.current.pickOffer({ kind: "worktree", reason: "why" });
      void twice.result.current.pickOffer({ kind: "worktree", reason: "why" });
      void twice.result.current.pickOffer({ kind: "worktree", reason: "why" });
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(moved.calls).toEqual([["c1", undefined]]);
    moved.hold = false;
    await act(async () => {
      for (const land of moved.lands.splice(0)) land();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(twice.result.current.pendingChat).toEqual({ id: "c1", path: "/repo-wt", continue: true });
    // Once it landed, a later press is a move of its own again (the backend
    // then refuses a chat already in a worktree).
    await act(async () => twice.result.current.pickOffer({ kind: "worktree", reason: "why" }));
    expect(moved.calls).toEqual([["c1", undefined], ["c1", undefined]]);
  });

  /// One ref cannot guard two chats: a move of another chat ending must not
  /// let a second press of the first through.
  test("a move of another chat does not free the first one's guard", async () => {
    moved.calls.length = 0;
    moved.lands.length = 0;
    moved.hold = true;
    const two = setup();
    act(() => {
      void two.result.current.pickOffer({ kind: "worktree", reason: "why" });
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    two.chat.id = "c2";
    act(() => {
      void two.result.current.pickOffer({ kind: "worktree", reason: "why" });
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(moved.calls).toEqual([["c1", undefined], ["c2", undefined]]);
    // The first lands: the second is still on its way and stays guarded.
    await act(async () => {
      moved.lands.shift()!();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    act(() => {
      void two.result.current.pickOffer({ kind: "worktree", reason: "why" });
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(moved.calls).toEqual([["c1", undefined], ["c2", undefined]], "one move per chat on its way");
    moved.hold = false;
    await act(async () => {
      for (const land of moved.lands.splice(0)) land();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  });

  test("cleanup asks the folder guard first, then opens the main checkout, closes the worktree, and asks the removal dialog", async () => {
    const { result, calls, asked, guarded } = setup();
    await act(async () => result.current.pickOffer({ kind: "cleanup", reason: "why" }));
    // What closes is what the guard reads processes and turns for — an open
    // folder is never removable, so the main checkout comes first.
    expect(guarded).toEqual([["/repo"]]);
    expect(calls).toEqual(["guard", "workspace.open:/repo-main", "workspace.close:/repo"]);
    expect(asked).toEqual(["/repo"]);
    // A guard held open by a running turn there runs nothing after it.
    const blocked = setup({ guardBlocks: true });
    await act(async () => blocked.result.current.pickOffer({ kind: "cleanup", reason: "why" }));
    expect(blocked.calls).toEqual(["guard"]);
    expect(blocked.asked).toEqual([]);
    // A failed open or close stops before the dialog: an open folder is never removable.
    const refused = setup({ openAnswer: false });
    await act(async () => refused.result.current.pickOffer({ kind: "cleanup", reason: "why" }));
    expect(refused.calls).toEqual(["guard", "workspace.open:/repo-main"]);
    expect(refused.asked).toEqual([]);
    const closeFail = setup({ closeAnswer: false });
    await act(async () => closeFail.result.current.pickOffer({ kind: "cleanup", reason: "why" }));
    expect(closeFail.calls).toEqual(["guard", "workspace.open:/repo-main", "workspace.close:/repo"]);
    expect(closeFail.asked).toEqual([]);
    const noMain = setup({ worktreeMain: null });
    await act(async () => noMain.result.current.pickOffer({ kind: "cleanup", reason: "why" }));
    expect(noMain.calls).toEqual([]);
    expect(noMain.asked).toEqual([]);
    // A press that can do nothing says why, instead of nothing happening.
    expect(noMain.said).toEqual(["The main checkout of this worktree is unknown — open it in the folder list and remove the worktree there"]);
    const noFolder = setup({ path: null });
    await act(async () => noFolder.result.current.pickOffer({ kind: "cleanup", reason: "why" }));
    expect(noFolder.calls).toEqual([]);
    expect(noFolder.asked).toEqual([]);
    expect(noFolder.said).toEqual(["The main checkout of this worktree is unknown — open it in the folder list and remove the worktree there"]);
  });
});

describe("exporting the conversation", () => {
  test("nothing saved says so; a closed picker writes nothing; a write is named, a failure said", async () => {
    const none = setup({ chatId: "ghost" });
    await act(async () => none.result.current.exportOpenChat());
    expect(none.said).toEqual(["Nothing saved to export yet"]);
    savePath.value = null;
    const cancelled = setup();
    await act(async () => cancelled.result.current.exportOpenChat());
    expect(exported).toEqual([]);
    savePath.value = "/tmp/chat.md";
    const ok = setup();
    await act(async () => ok.result.current.exportOpenChat());
    expect(exported).toEqual([["c1", "/tmp/chat.md"]]);
    expect(ok.said).toEqual(["Exported to chat.md"]);
    exportFail.value = "disk full";
    const failing = setup();
    await act(async () => failing.result.current.exportOpenChat());
    expect(failing.said).toEqual(["disk full"]);
    exportFail.value = null;
  });

  test("an open folderless chat is found by exportOpenChat from history.folderlessChats", async () => {
    const before = exported.length;
    savePath.value = "/tmp/folderless.md";
    const view = setup({ chatId: "fl1", folderlessIds: ["fl1"] });
    await act(async () => view.result.current.exportOpenChat());
    expect(exported.slice(before)).toEqual([["fl1", "/tmp/folderless.md"]]);
    expect(view.said).toEqual(["Exported to folderless.md"]);
  });
});

import { describe, expect, test } from "bun:test";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { ChatPanel, Preview, Transcript, formatDuration, formatTokens } from "../components/ChatPanel";
import { emptyTurn, type Block, type TurnState } from "../lib/chatTurnReducer";
import type { AgentInfo } from "../lib/agents";
import type { PrTasks } from "../lib/pullRequestView";
import { applyLanguage } from "../lib/i18n";

// The transcript's own rules: who a block belongs to, and what the approval
// card sends back. Both are decided here rather than by the backend, so both
// are checked here.

const state = (blocks: Block[], over: Partial<TurnState> = {}): TurnState => ({
  ...emptyTurn(),
  blocks,
  ...over,
});

/** A run builds its rows when it is opened, as a click on its line does in the
 *  window; the tests below that read a row open it first. */
const openRuns = () => {
  for (const run of document.querySelectorAll("details.tool-run")) {
    fireEvent.click(run.querySelector("summary") as HTMLElement);
  }
};

const panel = (turn: TurnState, onDecide = () => {}) =>
  render(
    <ChatPanel
      turn={turn}
      onDecide={onDecide}
    />,
  );

/** `n` questions and answers, later ones last — with the positional ids the
 *  reducer gives blocks, which is why a chat is told apart by its id and not
 *  by its first block's. */
const thread = (n: number, from = 0): Block[] => {
  const out: Block[] = [];
  for (let i = from; i < from + n; i++) {
    out.push({ kind: "user", id: `user:${i * 2}`, text: `question ${i}` });
    out.push({ kind: "message", id: `message:${i * 2 + 1}`, round: 1, text: `answer ${i}` });
  }
  return out;
};

describe("the checklist while the agent works", () => {
  const task = (id: string, title: string, status: "pending" | "inProgress" | "completed") => ({ id, title, status });
  const list = [task("1", "read", "completed"), task("2", "fix the parser", "inProgress"), task("3", "test", "pending")];
  const withList = (over: Partial<TurnState>) =>
    render(
      <ChatPanel
        turn={state([{ kind: "user", id: "u0", text: "fix it" }], over)}
        onDecide={() => {}}
        checklist={list}
      />,
    );

  test("sits above the clock, the task under way marked current", () => {
    withList({ status: "running", runningSince: Date.now() });
    const ticker = screen.getByRole("list", { name: "Checklist" });
    expect(ticker.querySelectorAll("li")).toHaveLength(3);
    expect(ticker.querySelector("[aria-current]")?.textContent).toBe("fix the parser");
    expect(ticker.compareDocumentPosition(screen.getByRole("timer")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  /// A title cut to the column's width still says where the work stands.
  test("counts what is done out of the whole list", () => {
    withList({ status: "running", runningSince: Date.now() });
    const count = screen.getByTitle("1 of 3 done");
    expect(count.textContent).toBe("1/3");
    expect(count.closest(".task-ticker")).toBeTruthy();
  });

  test("is not there once nothing on it is open", () => {
    render(
      <ChatPanel
        turn={state([{ kind: "user", id: "u0", text: "fix it" }], { status: "running", runningSince: Date.now() })}
        onDecide={() => {}}
        checklist={[task("1", "read", "completed"), { id: "2", title: "fix", status: "cancelled" as const }]}
      />,
    );
    expect(screen.queryByRole("list", { name: "Checklist" })).toBeNull();
  });

  test("is gone once the turn ends", () => {
    withList({ status: "done" });
    expect(screen.queryByRole("list", { name: "Checklist" })).toBeNull();
  });
});

describe("grouping", () => {
  test("everything after a question belongs to the answer", () => {
    panel(
      state([
        { kind: "user", id: "u0", text: "fix it" },
        { kind: "message", id: "m1", round: 1, text: "looking" },
        { kind: "tool", id: "c1", round: 1, name: "readFile", arguments: '{"path":"a.rs"}', status: "done", output: "" },
        { kind: "message", id: "m2", round: 2, text: "fixed" },
      ]),
    );

    // One "You" and one "Agent" label: the tool call did not open a third turn.
    expect(screen.getAllByText("You")).toHaveLength(1);
    expect(screen.getAllByText("Agent")).toHaveLength(1);
  });

  test("a second question opens a second turn", () => {
    panel(
      state([
        { kind: "user", id: "u0", text: "first" },
        { kind: "message", id: "m1", round: 1, text: "done" },
        { kind: "user", id: "u1", text: "second" },
      ]),
    );

    expect(screen.getAllByText("You")).toHaveLength(2);
  });

  test("with nothing said yet the empty state fills the thread", () => {
    const { container } = panel(state([]));
    expect(container.querySelector(".thread-empty .chat-empty .kibo-brand")).toBeTruthy();
    // It already is a new chat: offering another one does nothing.
    expect(screen.queryByRole("button", { name: /New chat/ })).toBeNull();
  });
});

describe("a tool row", () => {
  const read: Block = {
    kind: "tool",
    id: "c1",
    round: 1,
    name: "readFile",
    arguments: '{"path":"TaxService.java"}',
    status: "done",
    result: { content: "119  income = null;", startLine: 119, endLine: 124 },
    output: "",
  };

  test("shows what it did without being expanded", () => {
    panel(state([read]));
    openRuns();

    expect(screen.getByText("Read")).toBeDefined();
    expect(screen.getByText("TaxService.java")).toBeDefined();
    expect(screen.getByText("lines 119-124")).toBeDefined();
    expect(screen.queryByText(/income = null/)).toBeNull();
  });

  test("and the body only when asked", () => {
    panel(state([read]));
    openRuns();

    fireEvent.click(screen.getByText("Read"));
    expect(screen.getByText(/income = null/)).toBeDefined();
  });
});

describe("a long thread's window", () => {
  /** The blocks drawn: an answer is a `.msg`, a question a `.user-msg`. */
  const shown = (container: HTMLElement) => container.querySelectorAll(".msg, .user-msg").length;

  /// 4184 blocks took 790 ms to mount; the tail is where the eye already is
  /// (`docs/70-chat-thread-performance.md`, TP-5).
  test("draws only the last 300 blocks, with a line over them to the rest", () => {
    const { container } = panel(state(thread(200)));
    expect(shown(container)).toBe(300);
    expect(screen.getByText("Show earlier messages")).toBeTruthy();
    // The newest answer is on screen, the oldest question is not.
    expect(screen.getByText("answer 199")).toBeTruthy();
    expect(screen.queryByText("question 0")).toBeNull();
  });

  /// The window moves; what is on screen stays where it is. An index for a
  /// key rebuilds every group on each step — the cost the window removes.
  test("keeps what is already drawn when earlier messages arrive", () => {
    const { container } = panel(state(thread(200)));
    const kept = screen.getByText("answer 199");
    fireEvent.click(screen.getByText("Show earlier messages"));
    expect(screen.getByText("answer 199")).toBe(kept);
    expect(shown(container)).toBe(400);
  });

  test("shows another 300 at a time, and the button goes when nothing is left", () => {
    const { container } = panel(state(thread(200)));
    fireEvent.click(screen.getByText("Show earlier messages"));
    expect(shown(container)).toBe(400);
    expect(screen.getByText("question 0")).toBeTruthy();
    expect(container.querySelector(".chat-show-earlier")).toBeNull();
  });

  test("another chat opens at the end again", () => {
    // Both chats start at `user:0`, as every saved one does: the window is
    // reset by the chat, not by the block ids it happens to share.
    const { container, rerender } = render(<ChatPanel chatId="a" turn={state(thread(200))} onDecide={() => {}} />);
    fireEvent.click(screen.getByText("Show earlier messages"));
    expect(shown(container)).toBe(400);

    rerender(<ChatPanel chatId="b" turn={state(thread(200, 200))} onDecide={() => {}} />);
    expect(shown(container)).toBe(300);
    expect(screen.getByText("Show earlier messages")).toBeTruthy();
  });

  /// The thread grows under a reader who scrolled up: what is drawn stays
  /// drawn, and nothing vanishes from above them (SB-1f).
  test("does not slide forward while the turn streams", () => {
    const blocks = thread(200);
    const { container, rerender } = render(<ChatPanel chatId="a" turn={state(blocks, { status: "running" })} onDecide={() => {}} />);
    expect(shown(container)).toBe(300);
    expect(screen.getByText("answer 190")).toBeTruthy();

    // Ten more blocks of the same turn: the window keeps its place, and only
    // the end grows.
    const grown = [...blocks, ...thread(5, 200)];
    rerender(<ChatPanel chatId="a" turn={state(grown, { status: "running" })} onDecide={() => {}} />);
    expect(shown(container)).toBe(310);
    expect(screen.getByText("question 50")).toBeTruthy();
    expect(screen.getByText("answer 203")).toBeTruthy();
  });

  /// The cut falls between groups, never inside one: a run is folded from the
  /// blocks it is given, so half a run would count half its calls — and its key
  /// would move with the window, rebuilding an open run shut.
  test("never cuts a run in half", () => {
    const calls: Block[] = [{ kind: "user", id: "user:0", text: "fix them all" }];
    for (let i = 0; i < 400; i++) {
      calls.push({ kind: "tool", id: `tool:${i + 1}`, round: 1, name: "readFile", arguments: JSON.stringify({ path: `src/${i}.ts` }), status: "done", output: "" });
    }
    const { container } = panel(state(calls));
    const runs = container.querySelectorAll(".tool-run");
    expect(runs).toHaveLength(1);
    expect(runs[0].querySelector("summary")?.textContent).toMatch(/400/);
    // The question is what the window hides: the run is one group, drawn whole.
    expect(screen.queryByText("fix them all")).toBeNull();
  });

  /// A turn longer than the window still says how long it worked: the window
  /// is what is drawn, not what is known.
  test("a turn longer than the window keeps its worked time", () => {
    const blocks = thread(200);
    // The turn that finished is the last one: its question is at block 398,
    // above the window's cut at 100, and its time is what the line says.
    const asked = blocks[blocks.length - 2];
    if (asked.kind !== "user") throw new Error("a turn ends with its answer");
    blocks[blocks.length - 2] = { ...asked, workedMs: 83_000 };
    const { container } = render(<ChatPanel chatId="a" turn={state(blocks, { status: "done" })} onDecide={() => {}} />);
    expect(container.querySelector(".chat-show-earlier")).toBeTruthy();
    expect(screen.getByText(/Worked for 1m 23s/)).toBeTruthy();
  });
});

describe("a folded run's rows", () => {
  const call = (id: string): Block => ({
    kind: "tool",
    id,
    round: 1,
    name: "readFile",
    arguments: JSON.stringify({ path: "a.rs" }),
    status: "done",
    output: "",
  });

  /// Two thousand calls in a collapsed run are a line, not two thousand rows
  /// (`docs/70-chat-thread-performance.md`, TP-2) — and once opened, they stay,
  /// so opening it again does not build them anew.
  test("are built when the run is opened, and stay built after it closes", () => {
    const { container } = panel(
      state([call("c1"), call("c2"), call("c3"), { kind: "message", id: "m1", round: 1, text: "done" } as Block]),
    );
    expect(container.querySelectorAll(".tool-item")).toHaveLength(0);

    openRuns();
    expect(container.querySelectorAll(".tool-item")).toHaveLength(3);

    openRuns();
    expect(container.querySelectorAll(".tool-item")).toHaveLength(3);
  });
});

describe("a run of calls", () => {
  const call = (id: string, name: string, status: "done" | "running" = "done"): Block => ({
    kind: "tool",
    id,
    round: 1,
    name,
    arguments: '{"path":"a.rs"}',
    status,
    output: "",
  });

  test("folds into one line, and a message between two runs keeps them apart", () => {
    const { container } = panel(
      state([
        call("c1", "readFile"),
        { kind: "reasoning", id: "r1", round: 1, text: "now grep" },
        call("c2", "grep"),
        { kind: "message", id: "m1", round: 1, text: "found it" },
        call("c3", "runCommand"),
      ] as Block[]),
    );
    const runs = [...container.querySelectorAll(".tool-run > summary")].map((s) => s.textContent);
    expect(runs).toEqual(["Read a file, searched for a match", "Ran a command"]);
  });

  test("thinking with no calls folds into a line of its own", () => {
    const { container } = panel(
      state([
        { kind: "reasoning", id: "r1", round: 1, text: "where is the thermostat?" },
        { kind: "message", id: "m1", round: 1, text: "let me look" },
      ] as Block[]),
    );
    openRuns();
    const runs = [...container.querySelectorAll(".tool-run > summary")].map((s) => s.textContent);
    expect(runs).toEqual(["Thinking"]);
    // The whole thought is inside the fold, not beside it.
    expect(container.querySelector(".tool-run .reasoning-text")?.textContent).toBe("where is the thermostat?");
  });

  test("names the call under way while the turn runs", () => {
    const { container } = panel(state([call("c1", "readFile"), call("c2", "readFile", "running")], { status: "running" }));
    expect(container.querySelector(".tool-run-step")?.textContent).toBe("Reading a.rs…");
    expect(container.querySelector(".tool-run-count")?.textContent).toBe("2 calls");
  });

  test("a run the agent has written past is not under way", () => {
    const { container } = panel(
      state(
        [call("c1", "readFile"), { kind: "message", id: "m1", round: 1, text: "now" } as Block, call("c2", "grep", "running")],
        { status: "running" },
      ),
    );
    const live = [...container.querySelectorAll(".tool-run")].map((r) => r.classList.contains("live"));
    expect(live).toEqual([false, true]);
  });
});

/** The card asks the backend what its calls would do; let that answer land. */
const settle = () => act(async () => {});

// The window's language reaches the transcript: the panel draws its own words
// from the catalog, and a counter takes Russian's forms (1, 2, 5).
describe("the transcript in the window's language", () => {
  const call = (id: string, name: string) => ({
    id,
    name,
    arguments: "{}",
    requiresConfirmation: true,
    reason: null,
  });

  test("the approval card, its buttons and what a removal would take", () => {
    applyLanguage("russian");
    try {
      render(
        <ChatPanel
          turn={state([
            {
              kind: "approval",
              id: "approval:ru",
              calls: [call("a1", "writeFile"), call("a2", "writeFile")],
            } as Block,
          ])}
          onDecide={() => {}}
          preview={async () => [{ kind: "nothing" }]}
        />,
      );
      expect(screen.getByText(/Требуется одобрение/).textContent).toContain("Запись");
      expect(screen.getByRole("button", { name: "Разрешить" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Всегда разрешать" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Отклонить" })).toBeTruthy();
      expect((screen.getByPlaceholderText(/Почему нет/) as HTMLInputElement).value).toBe("");
    } finally {
      applyLanguage("auto", "en-US");
    }
  });

  /// A row is memoised: a re-render of the transcript skips it, so the
  /// language has to reach it another way — the row subscribes itself
  /// (`docs/65-interface-language.md`, decision 5).
  test("a row already on screen follows the language it is switched to", () => {
    render(
      <Transcript
        turn={state([
          { kind: "user", id: "u1", text: "hi" },
          { kind: "notice", id: "n1", text: "", code: "ui.chat.recovered", count: 2 },
        ])}
        onDecide={() => {}}
        branchable={new Set(["u1"])}
        onBranch={() => {}}
      />,
    );
    expect(screen.getByText(/The turn was interrupted/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Branch from here" })).toBeTruthy();

    act(() => applyLanguage("russian"));
    try {
      expect(screen.getByText(/Ход прерван/)).toBeTruthy();
      expect(screen.getByRole("button", { name: "Ответвить отсюда" })).toBeTruthy();
    } finally {
      applyLanguage("auto", "en-US");
    }
  });

  test("a count takes the Russian form it has", () => {
    applyLanguage("russian");
    try {
      const { rerender } = render(<Preview preview={{ kind: "removes", files: 1, path: "src" }} />);
      expect(screen.getByText("Удалит 1 файл в src")).toBeTruthy();
      rerender(<Preview preview={{ kind: "removes", files: 2, path: "src" }} />);
      expect(screen.getByText("Удалит 2 файла в src")).toBeTruthy();
      rerender(<Preview preview={{ kind: "removes", files: 5, path: "src" }} />);
      expect(screen.getByText("Удалит 5 файлов в src")).toBeTruthy();
      rerender(<Preview preview={{ kind: "failed", reason: "anchor not found" }} />);
      expect(screen.getByText("Это не сработает: anchor not found")).toBeTruthy();
    } finally {
      applyLanguage("auto", "en-US");
    }
  });
});

describe("the approval card", () => {
  const approval: Block = {
    kind: "approval",
    id: "approval:1",
    round: 1,
    calls: [
      { id: "w1", name: "writeFile", arguments: '{"path":"a.rs"}', requiresConfirmation: true },
      { id: "l1", name: "listFiles", arguments: "{}", requiresConfirmation: false },
    ],
  };

  test("asks only about the calls that need an answer", async () => {
    panel(state([approval]));
    await settle();

    expect(screen.getByText(/Approval required/).textContent).toContain("Write");
    expect(screen.getByText(/Approval required/).textContent).not.toContain("List");
  });

  test("allowing answers every call that was asked about", async () => {
    const decided: unknown[] = [];
    panel(state([approval]), (decisions, always) => decided.push({ decisions, always }));
    await settle();

    fireEvent.click(screen.getByText("Allow"));

    expect(decided).toEqual([
      { decisions: [{ id: "w1", approved: true, reason: null }], always: [] },
    ]);
  });

  /// A model told only "denied" tries the same call again, then a near variant
  /// of it. The reason is what ends that in one round — so it has to reach the
  /// decision, not just the textbox.
  test("a refusal carries the reason that was typed", async () => {
    const decided: { decisions: { reason?: string | null }[] }[] = [];
    panel(state([approval]), (decisions) => decided.push({ decisions }));
    await settle();

    fireEvent.change(screen.getByPlaceholderText(/Why not/), {
      target: { value: "use the existing helper" },
    });
    fireEvent.click(screen.getByText("Deny"));

    expect(decided[0]?.decisions[0]?.reason).toBe("use the existing helper");
  });

  test("calls that need no answer fold into one line, counted", async () => {
    panel(
      state([
        {
          ...approval,
          calls: [
            { id: "w1", name: "writeFile", arguments: '{"path":"a.rs"}', requiresConfirmation: true },
            { id: "t1", name: "todo", arguments: '{"op":"update"}', requiresConfirmation: false },
            { id: "t2", name: "todo", arguments: '{"op":"update"}', requiresConfirmation: false },
            { id: "l1", name: "listFiles", arguments: "{}", requiresConfirmation: false },
          ],
        } as Block,
      ]),
    );
    await settle();

    const passive = document.querySelectorAll(".approval-cmd.passive");
    expect(passive).toHaveLength(1);
    expect(passive[0].textContent).toMatch(/×2, List/);
    expect(screen.queryByText("update")).toBeNull();
  });

  /// The card asks a question, so the purpose comes first: the model's own
  /// words for the call, then the line that answers them. Why the tool is asked
  /// about at all waits at the foot, above the answer — and a command in the
  /// folder's root says nothing of the root, because that is where the thread is.
  test("the purpose comes before the line, and the reason at the foot", async () => {
    const call = {
      id: "c1",
      name: "runCommand",
      arguments: '{"command":"rm -rf out","description":"Clear the build"}',
      requiresConfirmation: true,
      reason: "deletes recursively (rm -rf)",
    };
    render(
      <Transcript
        turn={state([{ kind: "approval", id: "approval:cmd", round: 1, calls: [call] } as Block])}
        onDecide={() => {}}
        preview={async () => [{ kind: "command", command: "rm -rf out", description: "Clear the build", cwd: "." }]}
      />,
    );
    await settle();

    const ask = document.querySelector(".approval-ask");
    const shell = document.querySelector(".approval-shell");
    const why = document.querySelector(".approval-always");
    const actions = document.querySelector(".approval-actions");
    const after = (one: Element | null, other: Element | null) =>
      one && other && one.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING;

    expect(ask?.textContent).toBe("Clear the build");
    expect(shell?.textContent).toContain("rm -rf out");
    expect(after(ask, shell)).toBeTruthy();
    expect(after(shell, why)).toBeTruthy();
    expect(after(why, actions)).toBeTruthy();
    expect(why?.textContent).toContain("deletes recursively (rm -rf)");
    expect(document.querySelector(".approval-where")).toBeNull();
  });

  /// A subfolder is worth saying, and is marked as the place it is.
  test("a command in a subfolder says where, under the line", async () => {
    const call = {
      id: "c1",
      name: "runCommand",
      arguments: '{"command":"cargo test","cwd":"crate"}',
      requiresConfirmation: true,
    };
    render(
      <Transcript
        turn={state([{ kind: "approval", id: "approval:cwd", round: 1, calls: [call] } as Block])}
        onDecide={() => {}}
        preview={async () => [{ kind: "command", command: "cargo test", cwd: "crate" }]}
      />,
    );
    await settle();

    const shell = document.querySelector(".approval-shell");
    const where = document.querySelector(".approval-where");
    expect(where?.textContent).toContain("Runs in crate");
    expect(shell && where && shell.compareDocumentPosition(where) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  /// A card without its diff says so: otherwise it reads as a call that
  /// changes nothing, and is approved as one.
  test("says why a call's preview is missing", async () => {
    render(<Transcript turn={state([approval])} onDecide={() => {}} preview={() => Promise.reject("the file is gone")} />);
    await settle();
    expect(screen.getByText("Preview unavailable: the file is gone")).toBeTruthy();
  });

  test("always allow names the tool it should stop asking about", async () => {
    const decided: { always: string[] }[] = [];
    panel(state([approval]), (_decisions, always) => decided.push({ always }));
    await settle();

    fireEvent.click(screen.getByText("Always allow"));

    expect(decided[0]?.always).toEqual(["writeFile"]);
  });
});

describe("what a call would do", () => {
  test("a write shows its diff, coloured line by line", () => {
    render(
      <Preview
        preview={{
          kind: "diff",
          path: "Mapper.java",
          diff: {
            linesAdded: 1,
            linesRemoved: 1,
            unifiedDiff: "@@ -1 +1 @@\n-return null;\n+return IncomeAmount.zero();\n",
            truncated: false,
          },
        }}
      />,
    );

    expect(screen.getByText("Mapper.java")).toBeDefined();
    expect(screen.getByText("+1")).toBeDefined();
    expect(document.querySelectorAll(".diff-add")).toHaveLength(1);
    expect(document.querySelectorAll(".diff-del")).toHaveLength(1);
    // Of the edited line, only what changed is marked.
    expect([...document.querySelectorAll(".diff-view mark")].map((m) => m.textContent)).toEqual(["null", "IncomeAmount.zero()"]);
  });

  /// Learning that an edit cannot apply after approving it costs a round and
  /// the user's trust in the card.
  test("an edit that cannot apply says so instead", () => {
    render(<Preview preview={{ kind: "failed", reason: "edit text not found: nowhere" }} />);

    expect(screen.getByText(/would not succeed/).textContent).toContain("not found");
  });

  /// The scariest thing to approve is a path that turned out broader than it
  /// looked.
  test("a recursive delete says how much it would take", () => {
    render(<Preview preview={{ kind: "removes", path: "src", files: 428 }} />);
    expect(screen.getByText(/428 files/)).toBeDefined();
  });

  test("a command says where it would run", () => {
    render(<Preview preview={{ kind: "command", command: "cargo test", cwd: "crate" }} />);
    expect(screen.getByText(/Runs in crate/)).toBeDefined();
  });

  test("a call with nothing to show draws nothing at all", () => {
    const { container } = render(<Preview preview={{ kind: "nothing" }} />);
    expect(container.textContent).toBe("");
  });

  test("and so does a call whose preview has not arrived yet", () => {
    const { container } = render(<Preview preview={undefined} />);
    expect(container.textContent).toBe("");
  });
});

describe("how long the agent worked", () => {
  const turn: Block[] = [
    { kind: "user", id: "u0", text: "fix it", workedMs: 83_000 },
    { kind: "message", id: "m1", round: 1, text: "fixed" },
  ] as Block[];

  test("reads like Claude Code's", () => {
    expect([formatDuration(12_400), formatDuration(83_000), formatDuration(3_900_000)]).toEqual([
      "12s",
      "1m 23s",
      "1h 5m",
    ]);
  });

  test("tokens read as the clock says them", () => {
    expect([553, 1_000, 1_234, 12_345, 99_990, 123_456, 1_234_567, 2_066_000_000].map(formatTokens)).toEqual([
      "553",
      "1k",
      "1.2k",
      "12.3k",
      "100k",
      "123k",
      "1.2M",
      "2.1B",
    ]);
  });

  test("is said under a finished answer", () => {
    panel(state(turn, { status: "done" }));
    expect(screen.getByText("Worked for 1m 23s")).toBeTruthy();
  });

  /// The report's table: one turn with a note steered into it says the time
  /// once, under the last answer — not under the answer the note interrupted.
  test("is said once, under the last answer, when a note came between the answers", () => {
    const noted: Block[] = [
      { kind: "user", id: "u0", text: "fix it", workedMs: 83_000 },
      { kind: "message", id: "m1", round: 1, text: "first answer" },
      { kind: "steer", id: "steer:n1", text: "also check the parser" },
      { kind: "message", id: "m2", round: 2, text: "second answer" },
    ];
    panel(state(noted, { status: "done" }));
    expect(screen.getAllByText("Worked for 1m 23s")).toHaveLength(1);
    expect(screen.getByText("first answer").closest(".turn")?.textContent).not.toContain("Worked for");
    expect(screen.getByText("second answer").closest(".turn")?.textContent).toContain("Worked for 1m 23s");
  });

  /// A notice after the answer is the app saying what it did, not the end of
  /// the turn: the time stays under the answer, before the notice.
  test("is said under the answer when a notice follows it", () => {
    const noticed: Block[] = [
      { kind: "user", id: "u0", text: "fix it", workedMs: 83_000 },
      { kind: "message", id: "m1", round: 1, text: "the answer" },
      { kind: "notice", id: "n1", text: "earlier news" },
    ];
    panel(state(noticed, { status: "done" }));
    expect(screen.getAllByText("Worked for 1m 23s")).toHaveLength(1);
    expect(screen.getByText("the answer").closest(".turn")?.textContent).toContain("Worked for 1m 23s");
    const line = screen.getByText("Worked for 1m 23s").closest(".turn-clock") as Node;
    expect(line.compareDocumentPosition(screen.getByText("earlier news")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  test("with two notes steered into the turn the time is still said once", () => {
    const noted: Block[] = [
      { kind: "user", id: "u0", text: "fix it", workedMs: 83_000 },
      { kind: "message", id: "m1", round: 1, text: "first answer" },
      { kind: "steer", id: "steer:a", text: "first note" },
      { kind: "message", id: "m2", round: 2, text: "second answer" },
      { kind: "steer", id: "steer:b", text: "second note" },
      { kind: "message", id: "m3", round: 3, text: "third answer" },
    ];
    panel(state(noted, { status: "done" }));
    expect(screen.getAllByText("Worked for 1m 23s")).toHaveLength(1);
    expect(screen.getByText("third answer").closest(".turn")?.textContent).toContain("Worked for 1m 23s");
  });

  /// A turn that paused for an approval already has time on its message, and
  /// after the answer the thread runs on: while it runs, the clock says the
  /// time, not the finished line.
  test("a turn running again after a pause says its time with the clock, not the line", () => {
    panel(
      state(
        [
          { kind: "user", id: "u0", text: "fix it", workedMs: 83_000 },
          { kind: "message", id: "m1", round: 1, text: "so far" },
        ],
        { status: "running", runningSince: Date.now() - 5_000 },
      ),
    );
    expect(screen.getByRole("timer")).toBeTruthy();
    expect(screen.queryByText(/Worked for/)).toBeNull();
  });

  /// A notice after the answer of a turn still running is the app saying what
  /// it did, not the turn's end: the clock at the thread's end says the time,
  /// and no "Worked for" line stands under the answer beside it.
  test("a running turn's answer says no Worked for though a notice follows it", () => {
    const noticed: Block[] = [
      { kind: "user", id: "u0", text: "fix it", workedMs: 83_000 },
      { kind: "message", id: "m1", round: 1, text: "the answer" },
      { kind: "notice", id: "n1", text: "the cache missed, read again" },
    ];
    panel(state(noticed, { status: "running", runningSince: Date.now() - 5_000 }));
    expect(screen.getByRole("timer")).toBeTruthy();
    expect(screen.queryByText(/Worked for/)).toBeNull();
  });

  /// The finished turn before a running one is not the live answer: its
  /// "Worked for" stays, though no answer follows it yet.
  test("the finished turn before a running one keeps its Worked for", () => {
    const two: Block[] = [
      { kind: "user", id: "u0", text: "first", workedMs: 5_000 },
      { kind: "message", id: "m0", round: 0, text: "done" },
      { kind: "user", id: "u1", text: "second" },
    ];
    panel(state(two, { status: "running", runningSince: Date.now() - 5_000 }));
    expect(screen.getByText("Worked for 5s")).toBeTruthy();
    expect(screen.getByRole("timer")).toBeTruthy();
  });

  /// The last turn's line takes the ticking clock's box: the two swap the
  /// moment the turn ends, and the thread pinned to its end would pull the
  /// answer down by the difference. An earlier turn's line keeps its own size.
  test("the last turn's line keeps the clock's box, an earlier one does not", () => {
    const { container } = panel(state(turn, { status: "done" }));
    expect(container.querySelector(".turn-clock")?.classList.contains("tail")).toBe(true);
    const earlier = [
      { kind: "user" as const, id: "u0", text: "first", workedMs: 5_000 },
      { kind: "message" as const, id: "m0", round: 0, text: "done" },
      ...turn,
    ];
    const { container: two } = panel(state(earlier, { status: "done" }));
    const clocks = [...two.querySelectorAll(".turn-clock")];
    expect(clocks.map((c) => c.classList.contains("tail"))).toEqual([false, true]);
  });

  test("ticks at the end of the thread while the turn runs", () => {
    panel(state([{ kind: "user", id: "u0", text: "fix it" }], { status: "running", runningSince: Date.now() - 5_000 }));
    expect(screen.getByRole("timer").textContent).toBe("Working… 5s");
    expect(screen.queryByText(/Worked for/)).toBeNull();
  });

  /// Background processes outlive the turn: counted beside the clock, and a
  /// click opens the newest.
  test("counts the background processes still running, and opens the newest", () => {
    const opened: number[] = [];
    const running = (turnState: TurnState, ids: number[]) =>
      render(<ChatPanel turn={turnState} onDecide={() => {}} runningProcesses={ids} onOpenProcess={(id) => opened.push(id)} />);

    const live = running(state([{ kind: "user", id: "u0", text: "fix it" }], { status: "running", runningSince: Date.now() - 5_000 }), [3]);
    expect(screen.getByRole("timer").textContent).toBe("Working… 5s·1 background process");
    live.unmount();

    running(state(turn, { status: "done" }), [4, 2]);
    fireEvent.click(screen.getByRole("button", { name: "2 background processes" }));
    expect(opened).toEqual([4]);
  });

  test("says nothing of processes when none runs", () => {
    panel(state(turn, { status: "done" }));
    expect(screen.queryByText(/process/)).toBeNull();
  });

  /// The subagents' own meter: their tokens are not the chat's context, and
  /// while they stream their speed and tokens are the chat's own estimate —
  /// read on each helper's card, not on the chat's Working line.
  const sub = (id: number, over: Partial<AgentInfo> = {}): AgentInfo => ({
    id,
    task: "t",
    state: { state: "running" },
    steps: [],
    tokens: { prompt: 1000, cached: 0, completion: 100 },
    answer: null,
    progress: { streamSince: Date.now() - 2000, streamChars: 140, timed: { tokens: 0, ms: 0, chars: 0 } },
    ...over,
  });
  const exploring = (id: string, task = "t") =>
    ({ kind: "tool", id, round: 1, name: "explore", arguments: JSON.stringify({ task }), status: "running", output: "" }) as Block;
  const liveTurn = (blocks: Block[] = [exploring("e1")]) =>
    state([{ kind: "user", id: "u0", text: "fix it" }, ...blocks], { status: "running", runningSince: Date.now() - 5_000 });
  const transcript = (subagents: AgentInfo[], blocks?: Block[]) =>
    render(<Transcript turn={liveTurn(blocks)} onDecide={() => {}} subagents={subagents} />);
  const facts = () => [...document.querySelectorAll(".subagent-card .subagent-facts")].map((e) => e.textContent);

  test("a running subagent's speed and tokens on its card, and not on the Working line", () => {
    transcript([sub(1)]);
    expect(facts()).toEqual(["~1k tokens · ~20 tok/s"]);
    expect(screen.getByRole("timer").textContent).toBe("Working… 5s");
  });

  test("several run at once: each card carries its own meter", () => {
    transcript(
      [sub(1, { task: "t1" }), sub(2, { task: "t2", tokens: { prompt: 500, cached: 0, completion: 50 }, progress: { streamSince: Date.now() - 2000, streamChars: 70, timed: { tokens: 0, ms: 0, chars: 0 } } })],
      [exploring("e1", "t1"), exploring("e2", "t2")],
    );
    expect(facts()).toEqual(["~1k tokens · ~20 tok/s", "~570 tokens · ~10 tok/s"]);
  });

  test("an explore whose brief opens with a context line still matches its run", () => {
    const brief = "Repository: /work/kibo\nQuestion: where is X?";
    const block = { ...exploring("e1"), arguments: JSON.stringify({ task: brief }) } as Block;
    transcript([sub(1, { task: brief })], [block]);
    expect(facts()).toEqual(["~1k tokens · ~20 tok/s"]);
  });

  test("two running reviews each carry their own meter, in run order however the list is ordered", () => {
    const review = (id: string) => ({ kind: "tool", id, round: 1, name: "review", arguments: "{}", status: "running", output: "" }) as Block;
    transcript(
      [
        // newest-first, as agents_list returns it: order must not swap the meters.
        sub(2, { task: "Review the change in this repository.\nRange: b.", tokens: { prompt: 500, cached: 0, completion: 50 }, progress: { streamSince: Date.now() - 2000, streamChars: 70, timed: { tokens: 0, ms: 0, chars: 0 } } }),
        sub(1, { task: "Review the change in this repository.\nRange: a." }),
      ],
      [review("r1"), review("r2")],
    );
    expect(facts()).toEqual(["~1k tokens · ~20 tok/s", "~570 tokens · ~10 tok/s"]);
  });

  test("a run named by its call matches even when the brief's words differ", () => {
    transcript([sub(1, { task: "something else entirely", call: "e1" })], [exploring("e1")]);
    expect(facts()).toEqual(["~1k tokens · ~20 tok/s"]);
  });

  test("a subagent too young to estimate shows its tokens, no speed", () => {
    transcript([sub(1, { progress: { streamSince: Date.now() - 500, streamChars: 140, timed: { tokens: 0, ms: 0, chars: 0 } } })]);
    expect(facts()).toEqual(["~1k tokens"]);
  });

  test("a settled card shows what the provider reported, and the clock never carries a subagent line", () => {
    const done = { ...exploring("e1"), status: "done", result: { text: "ok", agent: 1, tokens: { prompt: 1000, cached: 0, completion: 100 } }, output: "grep t\n" } as Block;
    render(
      <Transcript
        turn={state([{ kind: "user", id: "u0", text: "fix it" }, done], { status: "done" })}
        onDecide={() => {}}
        subagents={[sub(1, { state: { state: "done" } })]}
      />,
    );
    expect(facts()[0]).toContain("1k tokens");
    expect(screen.queryByRole("timer")).toBeNull();
  });
});

describe("the header", () => {
  /// It is the window's title bar: the chat is named in the sidebar, the
  /// folder on the composer's tab — and, before the first message, on the
  /// empty screen — its branch and its changes on the tab too.
  test("names neither the chat nor the folder", () => {
    const { container } = panel(state([]));
    const head = container.querySelector<HTMLElement>(".chat-head");
    expect(head?.querySelector(".head-left")?.textContent).toBe("");
    expect(head?.querySelector('[title="/tmp/project"]')).toBeNull();
  });

  /// With no sidebar, the IDE layout's menu of chats is drawn there.
  test("draws the heading it is given", () => {
    render(
      <ChatPanel
        heading={<button type="button">Chats</button>}
        turn={state([])}
        onDecide={() => {}}
      />,
    );
    expect(screen.getByRole("button", { name: "Chats" })).toBeTruthy();
  });

  test("the … menu opens a side panel by name", () => {
    const opened: string[] = [];
    render(
      <ChatPanel
        turn={state([])}
        onDecide={() => {}}
        onOpenPanel={(tab) => opened.push(tab)}
      />,
    );
    fireEvent.click(screen.getByTitle("More"));
    expect(screen.getByRole("menuitem", { name: "Changes" })).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitem", { name: "Terminal" }));

    expect(opened).toEqual(["terminal"]);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  test("Terminal has its own header button, and leaves the … menu", () => {
    let toggled = 0;
    render(
      <ChatPanel
        turn={state([])}
        onDecide={() => {}}
        onOpenPanel={() => {}}
        terminalOpen
        onToggleTerminal={() => toggled++}
      />,
    );
    const button = screen.getByTitle(/^Hide terminal/);
    expect(button.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(button);
    expect(toggled).toBe(1);

    fireEvent.click(screen.getByTitle("More"));
    expect(screen.queryByRole("menuitem", { name: "Terminal" })).toBeNull();
  });

  test("Overview has its own header button right of Terminal's, and stays in the … menu", () => {
    let toggled = 0;
    render(
      <ChatPanel
        turn={state([])}
        onDecide={() => {}}
        onOpenPanel={() => {}}
        onToggleTerminal={() => {}}
        onToggleOverview={() => toggled++}
      />,
    );
    const button = screen.getByTitle(/^Show overview/);
    expect(button.previousElementSibling?.getAttribute("title")).toMatch(/^Show terminal/);
    fireEvent.click(button);
    expect(toggled).toBe(1);

    fireEvent.click(screen.getByTitle("More"));
    expect(screen.getByRole("menuitem", { name: "Overview" })).toBeTruthy();
  });

  test("the … menu offers the export, and closes once it is picked", () => {
    let exported = 0;
    render(
      <ChatPanel
        turn={state([])}
        onDecide={() => {}}
        onExport={() => exported++}
      />,
    );
    expect(screen.queryByRole("menu")).toBeNull();

    fireEvent.click(screen.getByTitle("More"));
    fireEvent.click(screen.getByRole("menuitem", { name: /Export as Markdown/ }));

    expect(exported).toBe(1);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  test("the … menu closes on Escape, and is not there with nothing in it", () => {
    const { unmount } = render(
      <ChatPanel
        turn={state([])}
        onDecide={() => {}}
        onExport={() => {}}
      />,
    );
    fireEvent.click(screen.getByTitle("More"));
    fireEvent.keyDown(document, { code: "Escape", key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    unmount();

    render(
      <ChatPanel
        turn={state([])}
        onDecide={() => {}}
      />,
    );
    expect(screen.queryByTitle("More")).toBeNull();
  });
});

describe("a notice", () => {
  /// It is the app talking, not the agent. Under an "Agent" label it reads as
  /// something the model said about itself.
  test("belongs to neither side of the conversation", () => {
    panel(
      state([
        { kind: "user", id: "u0", text: "hi" },
        { kind: "notice", id: "n0", text: "Older history compacted" },
      ]),
    );

    expect(screen.getByText("Older history compacted")).toBeTruthy();
    expect(screen.queryByText("Agent")).toBeNull();
  });

  /// A recovered turn's notice carries a code and a count, so the window says
  /// it in its own language, with the right form for the number.
  test("a recovered turn is said in the window's language, in the right form", async () => {
    const { applyLanguage } = await import("../lib/i18n");
    applyLanguage("russian");
    const recovered = (count: number) => [
      { kind: "notice" as const, id: "n0", text: `The turn was interrupted — ${count} rounds kept`, code: "ui.chat.recovered" as const, count },
    ];
    panel(state(recovered(56)));
    expect(screen.getByText("Ход прерван — сохранено 56 ходов")).toBeTruthy();
    panel(state(recovered(2)));
    expect(screen.getByText("Ход прерван — сохранено 2 хода")).toBeTruthy();
    applyLanguage("auto");
  });
});

describe("a compaction", () => {
  const card = (block: Extract<Block, { kind: "compaction" }>) => {
    panel(state([block]));
    return screen.getByRole("status").textContent;
  };

  test("is a card while the summary is made", () => {
    expect(card({ kind: "compaction", id: "c0", status: "running" })).toContain("Compacting history");
    expect(screen.queryByText("Agent")).toBeNull();
  });

  test("says what was folded", () => {
    expect(card({ kind: "compaction", id: "c0", status: "done", folded: 1 })).toContain("1 message folded");
  });

  test("says when it gave up", () => {
    expect(card({ kind: "compaction", id: "c0", status: "failed" })).toContain("not compacted");
  });
});

describe("copying a message", () => {
  const blocks = [
    { kind: "user", id: "u0", text: "why **bold**?" },
    { kind: "message", id: "m1", round: 1, text: "Because `**` is **Markdown**." },
  ] as Block[];

  test("copies what was written — the answer's Markdown source, not the page", async () => {
    const copied: string[] = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (text: string) => void copied.push(text) },
    });
    panel(state(blocks, { status: "done" }));

    const [question, answer] = screen.getAllByRole("button", { name: "Copy" });
    await act(async () => fireEvent.click(question));
    await act(async () => fireEvent.click(answer));
    expect(copied).toEqual(["why **bold**?", "Because `**` is **Markdown**."]);
    expect(screen.getAllByRole("button", { name: "Copied" })).toHaveLength(2);
  });

  test("the answer being written has nothing to copy yet", () => {
    panel(state(blocks, { status: "running" }));
    expect(screen.getAllByRole("button", { name: "Copy" })).toHaveLength(1);
  });
});

describe("branching from a message", () => {
  const blocks: Block[] = [
    { kind: "user", id: "u0", text: "folded away" },
    { kind: "user", id: "u1", text: "still seen" },
  ];
  const branchPanel = (branchable: ReadonlySet<string> | null, onBranch: (id: string) => void = () => {}) =>
    render(
      <ChatPanel
        turn={state(blocks, { status: "done" })}
        onDecide={() => {}}
        branchable={branchable}
        onBranch={onBranch}
      />,
    );

  test("is offered where the model still sees the message, and says why not elsewhere", () => {
    const picked: string[] = [];
    branchPanel(new Set(["u1"]), (id) => picked.push(id));

    const [folded, seen] = screen.getAllByRole("button", { name: "Branch from here" }) as HTMLButtonElement[];
    expect(folded.disabled).toBe(true);
    expect(folded.title).toContain("Folded into the summary");
    expect(seen.disabled).toBe(false);

    fireEvent.click(seen);
    expect(picked).toEqual(["u1"]);
  });

  test("is not offered while a turn is under way", () => {
    branchPanel(null);
    expect(screen.queryAllByRole("button", { name: "Branch from here" })).toHaveLength(0);
  });
});

describe("a card that asks although its tool is always allowed", () => {
  test("says why, and an ordinary card says nothing extra", () => {
    const block: Block = {
      kind: "approval",
      id: "approval:2",
      round: 2,
      calls: [
        {
          id: "r1",
          name: "runCommand",
          arguments: '{"command":"git pf"}',
          requiresConfirmation: true,
          reason: "rewrites a remote (git push --force)",
        },
        { id: "r2", name: "runCommand", arguments: '{"command":"cargo test"}', requiresConfirmation: true },
      ],
    };
    panel(state([block], { status: "awaitingApproval" }));

    const why = screen.getAllByText(/Always asks:/);
    expect(why).toHaveLength(1);
    expect(why[0].textContent).toBe("Always asks: rewrites a remote (git push --force)");
  });
});

describe("the answer as Markdown", () => {
  // The repair of half-written markup drops everything after an unmatched
  // `![`: right for the answer still arriving, content loss for any other.
  const blocks = [
    { kind: "user", id: "u0", text: "go" },
    { kind: "message", id: "m1", round: 1, text: "Earlier ![one and the tail" },
    { kind: "message", id: "m2", round: 2, text: "Now ![two and more" },
  ] as Block[];

  test("only the last block of a running turn is repaired as it streams", () => {
    const { container } = panel(state(blocks, { status: "running" }));
    expect(container.textContent).toContain("and the tail");
    expect(container.textContent).not.toContain("and more");
  });

  test("once the turn ends, nothing is", () => {
    const { container } = panel(state(blocks, { status: "done" }));
    expect(container.textContent).toContain("and more");
  });
});

describe("a finished call's diff", () => {
  test("opens as a diff, not as text", () => {
    const { container } = panel(
      state([
        {
          kind: "tool",
          id: "d1",
          round: 1,
          name: "gitDiff",
          arguments: '{"path":"a.md"}',
          status: "done",
          output: "",
          result: { path: "a.md", label: "index → working tree", isBinary: false, diff: { linesAdded: 1, linesRemoved: 1, unifiedDiff: "@@ -1 +1 @@\n-one\n+uno\n", truncated: false } },
        } as Block,
      ]),
    );
    openRuns();
    fireEvent.click(container.querySelector(".tool-item button.tool")!);

    expect(container.querySelector(".tool-detail")).toBeNull();
    expect(container.querySelectorAll(".diff-view .diff-add")).toHaveLength(1);
  });
});

describe("a background process started from the chat", () => {
  const started = {
    kind: "tool",
    id: "b1",
    round: 1,
    name: "runCommand",
    arguments: '{"command":"npm run dev","background":true}',
    status: "done",
    result: { result: "processStarted", id: 3, command: "npm run dev", cwd: ".", state: { state: "running" } },
    output: "",
  } as Block;

  test("its row opens it in the Terminal tab, by id", () => {
    const opened: number[] = [];
    render(
      <ChatPanel
        turn={state([started])}
        onDecide={() => {}}
        onOpenProcess={(id) => opened.push(id)}
      />,
    );
    openRuns();
    const row = screen.getByTitle("Show in Terminal") as HTMLButtonElement;
    expect(row.disabled).toBe(false);
    fireEvent.click(row);
    expect(opened).toEqual([3]);
  });

  test("with nowhere to open it, the row stays as it was", () => {
    panel(state([started]));
    openRuns();
    expect(screen.queryByTitle("Show in Terminal")).toBeNull();
  });
});

describe("a helper's explore card", () => {
  const explored = {
    kind: "tool",
    id: "e1",
    round: 1,
    name: "explore",
    arguments: '{"task":"Where is X?"}',
    status: "done",
    result: { text: "X is in a.rs:1", agent: 4, tokens: { prompt: 1000, cached: 0, completion: 10 } },
    output: "grep X\n",
  } as Block;

  test("stands as a card — the brief, what it did, a done badge — and unfolds to its answer", () => {
    panel(state([explored]));
    const card = document.querySelector(".subagent-card.done");
    expect(card).toBeTruthy();
    expect(screen.getByText("Where is X?")).toBeTruthy();
    expect(screen.getByText(/1 step/)).toBeTruthy();
    expect(screen.getByText("done")).toBeTruthy();
    expect(screen.queryByText("X is in a.rs:1")).toBeNull();
    fireEvent.click(screen.getByText("Where is X?"));
    expect(screen.getByText("X is in a.rs:1")).toBeTruthy();
  });

  test("before the model writes the task, the card shows a skeleton and says it is writing", () => {
    panel(state([{ ...explored, arguments: "", status: "running", result: undefined, output: "" } as Block]));
    expect(document.querySelector(".subagent-card.running .subagent-title.skeleton")).toBeTruthy();
    expect(screen.getByText("writing the task…")).toBeTruthy();
  });

  test("its run is a click away in the sheet over the chat", () => {
    const opened: unknown[] = [];
    render(
      <ChatPanel turn={state([explored])} onDecide={() => {}} onOpenAgent={(agent) => opened.push(agent)} />,
    );
    expect(screen.queryByText("Show run")).toBeNull();
    fireEvent.click(screen.getByText("Where is X?"));
    fireEvent.click(screen.getByText("Show run"));
    expect(opened).toEqual([{ id: 4, task: "Where is X?" }]);
    // Another run's opener: a click on it does not close the sheet it opens.
    expect(screen.getByText("Show run").closest("[data-sheet-opener]")).toBeTruthy();
  });

  test("with nowhere to open it, the answer is all there is", () => {
    panel(state([explored]));
    fireEvent.click(screen.getByText("Where is X?"));
    expect(screen.getByText("X is in a.rs:1")).toBeTruthy();
    expect(screen.queryByText("Show run")).toBeNull();
  });
});

describe("a review while it runs", () => {
  const running = {
    kind: "tool",
    id: "r1",
    round: 1,
    name: "review",
    arguments: "{}",
    status: "running",
    output: "runCommand bun test 2>&1 | tail -40\nreadFile src/a.rs\n",
  } as Block;

  test("is a card like a background process: the step under way, the count, a running badge", () => {
    panel(state([running]));
    expect(document.querySelector(".subagent-card.running")).toBeTruthy();
    expect(screen.getByText("Review")).toBeTruthy();
    expect(screen.getByText("Reading src/a.rs")).toBeTruthy();
    expect(screen.getByText("2 steps")).toBeTruthy();
    expect(screen.getByText("running")).toBeTruthy();
    // A click unfolds the steps it has taken so far.
    fireEvent.click(screen.getByText("Review"));
    expect(screen.getByText(/Running bun test/)).toBeTruthy();
  });

  test("a failed one wears the amber badge and unfolds to the reason", () => {
    const failed = { ...running, status: "failed", error: "review: stopped before it answered" } as Block;
    panel(state([failed]));
    expect(document.querySelector(".subagent-card.failed")).toBeTruthy();
    expect(screen.getByText("failed")).toBeTruthy();
    fireEvent.click(screen.getByText("Review"));
    expect(screen.getByText("review: stopped before it answered")).toBeTruthy();
  });
});

describe("a background process that ended", () => {
  const ended = (code: number, description?: string, command = "cargo build") =>
    ({
      kind: "processEnded",
      id: "ended:0",
      process: { id: 4, command, description, cwd: "src-tauri", state: { state: "exited", code } },
    }) as Block;

  test("is a two-line row — the command, the folder and how it ended — that opens the Terminal tab", () => {
    const opened: number[] = [];
    const { container } = render(
      <ChatPanel
        turn={state([ended(101)])}
        onDecide={() => {}}
        onOpenProcess={(id) => opened.push(id)}
      />,
    );
    const card = screen.getByTitle("Show in Terminal");
    expect(card.className).toContain("process-ended");
    expect(card.className).toContain("failed");
    expect(screen.getByText("Background process")).toBeTruthy();
    expect(screen.getByText("#4")).toBeTruthy();
    expect(screen.getByText("cargo build")).toBeTruthy();
    expect(screen.getByText("src-tauri")).toBeTruthy();
    expect(screen.getByText("exit 101")).toBeTruthy();
    // News from the app, not something the agent said.
    expect(container.querySelector(".role")).toBeNull();
    fireEvent.click(card);
    expect(opened).toEqual([4]);
  });

  test("with a description, the description leads and the command sits under it", () => {
    const { container } = render(
      <ChatPanel
        turn={state([ended(0, "build the crate")])}
        onDecide={() => {}}
        onOpenProcess={() => {}}
      />,
    );
    const name = container.querySelector(".process-ended-name");
    expect(name?.textContent).toBe("build the crate");
    const command = container.querySelector(".process-ended-command");
    expect(command?.textContent).toBe("cargo build");
    expect(command?.className).not.toContain("solo");
  });

  /// A script started in the background is a wall of text: the row keeps its
  /// first three lines, and Show more opens the rest where it stands.
  test("a command past three lines is cut, with Show more to open it in place", () => {
    // happy-dom lays nothing out: a command says it is cut when it holds more than one line.
    const height = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollHeight");
    Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
      configurable: true,
      get(this: HTMLElement) {
        return this.classList.contains("process-ended-command") && this.textContent!.includes("\n") ? 100 : 0;
      },
    });
    try {
      const script = "cp src/a.tsx /tmp/a.bak\nperl -pi -e 's/x/y/' src/a.tsx\nbun test -t 'one' >/tmp/a.log\ntail -3 /tmp/a.log";
      const { container } = render(
        <ChatPanel
          turn={state([ended(0, undefined, script)])}
          onDecide={() => {}}
          onOpenProcess={() => {}}
        />,
      );
      const card = container.querySelector(".process-ended")!;
      const more = screen.getByRole("button", { name: "Show more" });
      expect(more.getAttribute("aria-expanded")).toBe("false");
      expect(card.className).not.toContain("open");

      fireEvent.click(more);
      expect(card.className).toContain("open");
      const less = screen.getByRole("button", { name: "Show less" });
      expect(less.getAttribute("aria-expanded")).toBe("true");

      fireEvent.click(less);
      expect(card.className).not.toContain("open");
    } finally {
      if (height) Object.defineProperty(HTMLElement.prototype, "scrollHeight", height);
      else delete (HTMLElement.prototype as unknown as Record<string, unknown>).scrollHeight;
    }
  });

  test("a command that fits has no Show more", () => {
    panel(state([ended(0)]));
    expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
  });

  test("a clean exit is not drawn as a failure", () => {
    panel(state([ended(0)]));
    expect(screen.getByText("exit 0").closest(".process-ended")?.className).not.toContain("failed");
  });
});

describe("the transcript in Chat mode", () => {
  /// The same turns, calls and cards as the agent's — under the role's name.
  test("answers under the role's name, and its card answers as the agent's does", () => {
    const decided: unknown[] = [];
    render(
      <Transcript
        turn={state(
          [
            { kind: "user", id: "u0", text: "scale it" },
            { kind: "message", id: "m1", round: 1, text: "Scaling." },
            {
              kind: "approval",
              id: "approval:1",
              round: 1,
              calls: [{ id: "c1", name: "deleteFile", arguments: '{"path":"a"}', requiresConfirmation: true }],
            },
          ],
          { status: "awaitingApproval" },
        )}
        onDecide={(decisions) => decided.push(decisions)}
        speaker="Kubernetes"
      />,
    );
    expect(screen.getByText("Kubernetes")).toBeTruthy();
    expect(screen.queryByText("Agent")).toBeNull();
    fireEvent.click(screen.getByText("Allow"));
    expect(decided).toEqual([[{ id: "c1", approved: true, reason: null }]]);
  });

  /// A change to a cluster is approved knowing where it lands: the card asks
  /// the chat's own preview, and shows the place before the change.
  test("a change's card shows the cluster and what becomes of what", async () => {
    const calls = [{ id: "c1", name: "kubeScale", arguments: '{"kind":"Deployment","name":"api","replicas":0}', requiresConfirmation: true }];
    const asked: unknown[] = [];
    await act(async () => {
      render(
        <Transcript
          turn={state([{ kind: "approval", id: "approval:1", round: 1, calls }], { status: "awaitingApproval" })}
          onDecide={() => {}}
          preview={async (pending) => {
            asked.push(pending);
            return [{ kind: "change", place: "context eks · namespace orders", summary: "Deployment/api: 3 → 0 replicas", notes: ["Can be undone."] }];
          }}
        />,
      );
    });
    expect(asked).toEqual([calls]);
    const place = screen.getByText("context eks · namespace orders");
    const summary = screen.getByText("Deployment/api: 3 → 0 replicas");
    expect(place.compareDocumentPosition(summary) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText("Can be undone.")).toBeTruthy();
    // The summary stands for the arguments: the row is not said twice.
    expect(screen.queryByText("Deployment api → 0")).toBeNull();
  });

  /// A production cluster is the first word on the card.
  test("a change to a production cluster says so before where and what", async () => {
    const calls = [{ id: "c1", name: "kubeScale", arguments: "{}", requiresConfirmation: true, reason: "a production cluster — every change to it asks" }];
    await act(async () => {
      render(
        <Transcript
          turn={state([{ kind: "approval", id: "approval:1", round: 1, calls }], { status: "awaitingApproval" })}
          onDecide={() => {}}
          preview={async () => [{ kind: "change", place: "context eks · namespace orders", summary: "Deployment/api: 3 → 0 replicas", notes: [], production: true }]}
        />,
      );
    });
    expect(document.querySelector(".approval-change-place.production")?.textContent).toBe("PRODUCTION · context eks · namespace orders");
    expect(screen.getByText("Always asks: a production cluster — every change to it asks")).toBeTruthy();
  });

  /// A manifest's card shows each object as it is against what it would be.
  test("an applied manifest's card shows every object's diff under its name", async () => {
    const calls = [{ id: "c1", name: "kubeApply", arguments: '{"manifest":"kind: ConfigMap"}', requiresConfirmation: true }];
    const diff = (line: string) => ({ linesAdded: 1, linesRemoved: 0, unifiedDiff: `@@ -0,0 +1 @@\n+${line}\n`, truncated: false });
    await act(async () => {
      render(
        <Transcript
          turn={state([{ kind: "approval", id: "approval:1", round: 1, calls }], { status: "awaitingApproval" })}
          onDecide={() => {}}
          preview={async () => [
            {
              kind: "change",
              place: "context eks · namespace orders",
              summary: "2 objects — ConfigMap/flags: create; Deployment/api: update (+1 −1 lines)",
              notes: ["Can be undone: the object is backed up first."],
              diffs: [
                { title: "ConfigMap/flags", diff: diff("beta: on") },
                { title: "Deployment/api", diff: diff("replicas: 5") },
              ],
            },
          ]}
        />,
      );
    });
    expect(screen.getByText("ConfigMap/flags")).toBeTruthy();
    expect(screen.getByText("Deployment/api")).toBeTruthy();
    expect(document.body.textContent).not.toContain("PRODUCTION");
    expect(document.body.textContent).toContain("replicas: 5");
  });
});

describe("a message with pictures", () => {
  const picture = { mediaType: "image/jpeg" as const, data: "JPG", width: 30, height: 20 };

  test("shows them above its words", () => {
    panel(state([{ kind: "user", id: "u0", text: "why red?", images: [picture] }]));
    const img = screen.getByAltText("Image 1, 30×20");
    expect(img.getAttribute("src")).toBe("data:image/jpeg;base64,JPG");
    expect(screen.getByText("why red?")).toBeTruthy();
  });

  /// Sent alone, a picture has no words: no empty bubble under it.
  test("sent alone has no empty bubble", () => {
    const { container } = panel(state([{ kind: "user", id: "u0", text: "", images: [picture] }]));
    expect(screen.getByAltText("Image 1, 30×20")).toBeTruthy();
    expect(container.querySelector(".user-msg .bubble")).toBeNull();
  });

  test("a message without pictures shows none", () => {
    panel(state([{ kind: "user", id: "u0", text: "hi" }]));
    expect(screen.queryAllByRole("img")).toHaveLength(0);
  });

  /// A note typed while the agent works is a message too: a screenshot
  /// attached to it is drawn on its bubble, and alone it needs no bubble.
  test("a note sent mid-turn shows the picture attached to it", () => {
    panel(state([{ kind: "steer", id: "steer:n1", text: "why red?", images: [picture] }]));
    expect(screen.getByAltText("Image 1, 30×20")).toBeTruthy();
    expect(screen.getByText("why red?")).toBeTruthy();
  });

  /// Sent into a running turn, a note is in the thread at once, and says that
  /// the agent has not got to it.
  test("a note not read yet is a message that says so, and can be taken back", () => {
    const withdrawn: string[] = [];
    render(
      <Transcript
        turn={state([{ kind: "user", id: "u0", text: "go" }])}
        onDecide={() => {}}
        steered={[{ id: "n1", text: "use the helper", images: [picture] }]}
        onWithdraw={(id) => withdrawn.push(id)}
      />,
    );
    const note = screen.getByText("use the helper");
    expect(note.className).toBe("bubble");
    expect(note.closest(".user-msg")?.textContent).toContain("Not read yet");
    expect(screen.getByAltText("Image 1, 30×20")).toBeTruthy();

    // The words start the line and the take-back ends it: the row is pushed
    // apart by the action's own `margin-left` (`ChatPanel.css`), so the order
    // of the two is what puts each at its edge.
    const foot = note.closest(".user-msg")?.querySelector(".bubble-foot.unread") as HTMLElement;
    expect(foot.textContent).toMatch(/^Not read yet/);
    expect(foot.lastElementChild).toBe(screen.getByTitle("Take back to the message box"));

    fireEvent.click(screen.getByTitle("Take back to the message box"));
    expect(withdrawn).toEqual(["n1"]);
  });

  /// Read, it is an ordinary `steer` block: nothing says it is waiting.
  test("a note the turn has read no longer says it waits", () => {
    render(<Transcript turn={state([{ kind: "steer", id: "steer:n1", text: "use the helper" }])} onDecide={() => {}} />);
    expect(screen.queryByText("Not read yet")).toBeNull();
    expect(screen.queryByTitle("Take back to the message box")).toBeNull();
  });

  /// While the take-back is on its way the button waits: pressing it again is
  /// not a second withdrawal.
  test("a note being taken back cannot be asked for again", () => {
    const withdrawn: string[] = [];
    render(
      <Transcript
        turn={state([{ kind: "user", id: "u0", text: "go" }])}
        onDecide={() => {}}
        steered={[{ id: "n1", text: "use the helper", withdrawing: true }]}
        onWithdraw={(id) => withdrawn.push(id)}
      />,
    );
    const button = screen.getByTitle("Take back to the message box") as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    expect(withdrawn).toEqual([]);
  });

  /// It waits under what the agent has said so far, above the clock: where the
  /// next round will read it.
  test("a note not read yet stands after the agent's words and before the clock", () => {
    const { container } = render(
      <Transcript
        turn={{ ...state([{ kind: "user", id: "u0", text: "go" }]), status: "running", runningSince: Date.now() }}
        onDecide={() => {}}
        steered={[{ id: "n1", text: "use the helper" }]}
      />,
    );
    const clock = container.querySelector(".turn-clock.live");
    const note = screen.getByText("use the helper");
    expect(note.compareDocumentPosition(clock as Node) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  test("a note that is only a picture has no empty bubble", () => {
    const { container } = panel(state([{ kind: "steer", id: "steer:n2", text: "", images: [picture] }]));
    expect(screen.getByAltText("Image 1, 30×20")).toBeTruthy();
    expect(container.querySelector(".user-msg .bubble")).toBeNull();
  });
});

describe("a call with no body of its own", () => {
  test("unfolds to its argument in full, which the row cuts off", () => {
    const fact = "The user wants every reply in Russian, and the tests run on bun, not vitest";
    const { container } = panel(
      state([
        {
          kind: "tool",
          id: "m1",
          round: 1,
          name: "remember",
          arguments: JSON.stringify({ fact }),
          status: "done",
          result: {},
          output: "",
        } as Block,
      ]),
    );
    openRuns();
    const row = container.querySelector(".tool-item button.tool") as HTMLButtonElement;
    expect(row.disabled).toBe(false);
    fireEvent.click(row);
    expect(container.querySelector(".tool-detail")?.textContent).toBe(fact);
  });
});

describe("a command's own words for itself", () => {
  test("the row reads the intent; opening reveals the command panel and its output", () => {
    const { container } = panel(
      state([
        {
          kind: "tool",
          id: "rc1",
          round: 1,
          name: "runCommand",
          arguments: JSON.stringify({ command: "python fix.py --apply", description: "Rewrites imports in place" }),
          status: "done",
          result: { stdout: "ok\n", stderr: "", exitCode: 0, timedOut: false },
          output: "",
        } as Block,
      ]),
    );
    openRuns();
    expect(container.querySelector(".tool .arg")?.textContent).toBe("Rewrites imports in place");
    expect(container.querySelector(".tool .arg")?.className).toContain("as-note");
    // Collapsed, the command itself is not shown — only the intent.
    expect(container.querySelector(".tool-cmd")).toBeNull();

    fireEvent.click(container.querySelector(".tool-item button.tool")!);
    expect(container.querySelector(".tool-cmd-text")?.textContent).toContain("python fix.py --apply");
    expect(container.querySelector(".tool-output")?.textContent).toBe("ok\n");
  });
});

describe("the folded run's summed diff", () => {
  test("the summary carries the group's + and - beside the line that folds it", () => {
    const edit = (id: string, added: number, removed: number) =>
      ({
        kind: "tool",
        id,
        round: 1,
        name: "editFile",
        arguments: JSON.stringify({ path: "src/a.ts" }),
        status: "done",
        result: { diff: { linesAdded: added, linesRemoved: removed, unifiedDiff: "@@ -1 +1 @@\n-a\n+b" } },
      }) as Block;
    const { container } = panel(state([edit("e1", 7, 3), edit("e2", 13, 3)]));
    expect(container.querySelector(".tool-run-stat")?.textContent).toBe("+20 -6");
  });

  test("a run that changed no lines shows no stat", () => {
    const { container } = panel(
      state([
        {
          kind: "tool",
          id: "g1",
          round: 1,
          name: "grep",
          arguments: JSON.stringify({ pattern: "x" }),
          status: "done",
          result: { matches: [] },
        } as Block,
      ]),
    );
    expect(container.querySelector(".tool-run-stat")).toBeNull();
  });

  test("a read-only gitDiff beside an edit is not counted twice, and alone is no change", () => {
    const edit = {
      kind: "tool",
      id: "e1",
      round: 1,
      name: "editFile",
      arguments: JSON.stringify({ path: "src/a.ts" }),
      status: "done",
      result: { diff: { linesAdded: 7, linesRemoved: 3, unifiedDiff: "@@ -1 +1 @@\n-a\n+b" } },
    } as Block;
    const diff = {
      kind: "tool",
      id: "d1",
      round: 1,
      name: "gitDiff",
      arguments: JSON.stringify({ path: "src/a.ts" }),
      status: "done",
      result: { diff: { linesAdded: 100, linesRemoved: 50, unifiedDiff: "@@ -1 +1 @@\n-a\n+b" } },
    } as Block;
    const both = panel(state([edit, diff]));
    expect(both.container.querySelector(".tool-run-stat")?.textContent).toBe("+7 -3");
    both.unmount();
    const alone = panel(state([diff]));
    expect(alone.container.querySelector(".tool-run-stat")).toBeNull();
  });
});

describe("the pull request's tasks under the answer (BB-8)", () => {
  const tasks: PrTasks = {
    pr: {
      id: 153,
      title: "Fix the tax profile",
      version: 7,
      author: "u_author",
      authorName: "Anna Author",
      fromBranch: "feature/x",
      toBranch: "master",
      reviewers: [],
      url: "https://bitbucket.example/153",
      draft: false,
    },
    conflicted: true,
    comments: [{ id: 101, author: "u_reviewer", authorName: "Rita Reviewer", text: "Move this into the builder", path: "src/main.rs", line: 34, task: false, resolved: false }],
  };
  const withTasks = (over: Partial<TurnState>, prTasks: PrTasks | null = tasks) => {
    const said: string[] = [];
    render(
      <ChatPanel
        turn={state([{ kind: "user", id: "u0", text: "fix it" }, { kind: "message", id: "m1", round: 1, text: "done" }], over)}
        onDecide={() => {}}
        prTasks={prTasks}
        onPrTask={(text) => said.push(text)}
      />,
    );
    return said;
  };

  test("a finished answer shows the tasks; pressing puts the request in the box, sends nothing", () => {
    const said = withTasks({ status: "done" });
    fireEvent.click(screen.getByText("Resolve conflicts"));
    fireEvent.click(screen.getByText("Address comments"));
    expect(said).toHaveLength(2);
    expect(said[0]).toContain("`master`");
    expect(said[1]).toContain("src/main.rs:34");
    expect(said[1]).toContain("Rita Reviewer");
  });

  test("a running turn shows none, and no tasks shows no cards", () => {
    withTasks({ status: "running", runningSince: Date.now() });
    expect(screen.queryByLabelText("Pull request next steps")).toBeNull();
  });

  test("nothing to do draws nothing", () => {
    withTasks({ status: "done" }, null);
    expect(screen.queryByLabelText("Pull request next steps")).toBeNull();
  });

  test("only the conflict, only the remarks: each button keeps to its own state", () => {
    const conflictOnly = withTasks({ status: "done" }, { ...tasks, comments: [] });
    expect(screen.getByText("Resolve conflicts")).toBeTruthy();
    expect(screen.queryByText("Address comments")).toBeNull();
    expect(conflictOnly).toEqual([]);
  });
});

describe("the turn under way is the thread's tail", () => {
  const said = (id: string, text: string): Block => ({ kind: "user", id, text });
  const answer = (id: string, text: string): Block => ({ kind: "message", id, round: 1, text });
  const live = { status: "running" as const, runningSince: Date.now() };
  const tail = () => document.querySelector(".turn-tail");
  const inTail = (el: Element | null) => Boolean(el && el.closest(".turn-tail"));

  /// The spacer is the tail's height, and the thread's end is pinned to the
  /// tail: it has to start at the message that began the turn, or the exchange
  /// above it would be scrolled away with it (`docs/75-top-anchored-turn.md`).
  test("the last turn's tail starts at the message that began it", () => {
    panel(
      state(
        [said("u0", "first question"), answer("m1", "first answer"), said("u1", "second question"), answer("m2", "underway")],
        { status: "done" },
      ),
    );
    expect(tail()).toBeTruthy();
    expect(inTail(screen.getByText("second question"))).toBe(true);
    expect(inTail(screen.getByText("underway"))).toBe(true);
    expect(inTail(screen.getByText("first question"))).toBe(false);
    expect(inTail(screen.getByText("first answer"))).toBe(false);
  });

  test("the clock under a running turn's answer is in it", () => {
    panel(state([said("u0", "the question"), answer("m1", "underway")], live));
    expect(inTail(screen.getByRole("timer"))).toBe(true);
  });

  /// A finished turn keeps the space. Taken back, it clamps the thread by what
  /// is left of a screen, and the exchange jumped down the moment it finished —
  /// seen in the running app on 2026-12-10.
  test("a finished turn keeps the space below it", () => {
    panel(state([said("u0", "the question"), answer("m1", "the answer")], { status: "done" }));
    expect(inTail(screen.getByText("the question"))).toBe(true);
    expect(inTail(screen.getByText("the answer"))).toBe(true);
  });

  /// The app saying what it did after the answer is news of the same run: it
  /// must not be left under the spacer.
  test("a notice after the answer is in it, an earlier one is not", () => {
    panel(
      state(
        [
          said("u0", "first question"),
          answer("m1", "first answer"),
          { kind: "notice", id: "n1", text: "earlier news" },
          said("u1", "second question"),
          answer("m2", "underway"),
          { kind: "notice", id: "n2", text: "later news" },
        ],
        live,
      ),
    );
    expect(inTail(screen.getByText("later news"))).toBe(true);
    expect(inTail(screen.getByText("earlier news"))).toBe(false);
  });

  /// A note steered into the run is where the reader's eye is now: the tail
  /// starts at the note, so the run's answer above it slides away and the
  /// continuation grows under the note (`docs/75-top-anchored-turn.md`).
  test("a note steered into the run starts the tail", () => {
    render(
      <ChatPanel
        turn={state([said("u0", "the question"), answer("m1", "underway")], live)}
        onDecide={() => {}}
        steered={[{ id: "s1", text: "also check the parser" }]}
      />,
    );
    expect(inTail(screen.getByText("also check the parser"))).toBe(true);
    expect(inTail(screen.getByText("the question"))).toBe(false);
    expect(inTail(screen.getByText("underway"))).toBe(false);
  });

  /// Two notes waiting: each is a turn of its own, and the spacer is under the
  /// newest — B at the top of what is read, not the note steered before it.
  test("each waiting note is its own turn, and the spacer is under the newest", () => {
    const { container } = render(
      <Transcript
        turn={state([said("u0", "the question"), answer("m1", "underway")], live)}
        onDecide={() => {}}
        steered={[
          { id: "a", text: "first note" },
          { id: "b", text: "second note" },
        ]}
      />,
    );
    const a = screen.getByText("first note").closest(".turn-group") as Element;
    const b = screen.getByText("second note").closest(".turn-group") as Element;
    expect(a).not.toBe(b);
    expect(a.classList.contains("turn-tail")).toBe(false);
    expect(b.classList.contains("turn-tail")).toBe(true);
    expect(tail()).toBe(b);
    // The clock stays under the notes, inside the newest note's own turn end.
    const clock = container.querySelector(".turn-clock.live") as Node;
    expect(screen.getByText("second note").compareDocumentPosition(clock) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  /// A round reading the first of two notes replaces what the first note's
  /// element holds — the element stays, and so do the second note's wrapper
  /// and the spacer under it.
  test("a round reading one note leaves the other note's element and spacer in place", () => {
    const base = [said("u0", "the question"), answer("m1", "underway")];
    const view = render(
      <Transcript
        turn={state(base, live)}
        chatId={null}
        onDecide={() => {}}
        steered={[
          { id: "a", text: "first note" },
          { id: "b", text: "second note" },
        ]}
      />,
    );
    const a = screen.getByText("first note").closest(".turn-group") as Element;
    const b = screen.getByText("second note").closest(".turn-group") as Element;

    view.rerender(
      <Transcript
        turn={state([...base, { kind: "steer", id: "steer:a", text: "first note" }], live)}
        chatId={null}
        onDecide={() => {}}
        steered={[{ id: "b", text: "second note" }]}
      />,
    );
    expect(screen.getByText("first note").closest(".turn-group")).toBe(a);
    expect(screen.getByText("second note").closest(".turn-group")).toBe(b);
    expect(tail()).toBe(b);
  });

  /// Both notes read in one round: each is still its own turn, and the spacer
  /// is under the second — the newest note keeps the top of what is read.
  test("two notes read together keep their own turns, the spacer under the second", () => {
    panel(
      state(
        [
          said("u0", "q"),
          { kind: "steer", id: "steer:a", text: "first note" },
          { kind: "steer", id: "steer:b", text: "second note" },
          answer("m1", "underway"),
        ],
        live,
      ),
    );
    const a = screen.getByText("first note").closest(".turn-group") as Element;
    const b = screen.getByText("second note").closest(".turn-group") as Element;
    expect(a).not.toBe(b);
    expect(a.classList.contains("turn-tail")).toBe(false);
    expect(b.classList.contains("turn-tail")).toBe(true);
    expect(inTail(screen.getByText("underway"))).toBe(true);
  });

  /// The way to the earlier blocks is the thread's, not the tail's: under the
  /// spacer it would be out of the frame while a run works.
  test("the line to earlier messages stays out of it", () => {
    const { container } = panel(state(thread(200), live));
    expect(screen.getByText("Show earlier messages")).toBeTruthy();
    expect(container.querySelector(".turn-tail .chat-show-earlier")).toBeNull();
  });

  /// A chat's reason for a turn that stopped is its panel's to write, but it
  /// belongs inside the tail: below the spacer it would be out of the frame.
  test("what the caller puts under the turn is inside the tail", () => {
    render(
      <Transcript turn={state([said("u0", "the question")], live)} chatId={null} onDecide={() => {}}>
        <div className="plain-error">the reason</div>
      </Transcript>,
    );
    expect(inTail(screen.getByText("the reason"))).toBe(true);
  });

  /// A send starts a new turn beside the last one, not around it: the previous
  /// turn's nodes stay the nodes React already built, so a run the reader left
  /// open stays open and its Markdown is not built again.
  test("a send does not rebuild the turn above it", () => {
    const before = [said("u0", "first question"), answer("m1", "first answer")];
    const { rerender } = render(<Transcript turn={state(before, { status: "done" })} chatId={null} onDecide={() => {}} />);
    const kept = screen.getByText("first answer");
    expect(inTail(kept)).toBe(true);
    rerender(<Transcript turn={state([...before, said("u1", "second question")], live)} chatId={null} onDecide={() => {}} />);
    expect(screen.getByText("first answer")).toBe(kept);
    expect(inTail(kept)).toBe(false);
    expect(inTail(screen.getByText("second question"))).toBe(true);
  });
});

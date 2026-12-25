import { describe, expect, test } from "bun:test";
import { fireEvent, render, screen } from "@testing-library/react";
import { acceptEvent, appendUserMessage, emptyTurn, type Block } from "../lib/chatTurnReducer";
import { findingOf, reviewOf, type Finding } from "../lib/chat/finding";
import { FindingCard, ReviewReport } from "../components/chat/cards/ReviewCard";
import { Transcript } from "../components/chat/thread/ChatPanel";

type Tool = Extract<Block, { kind: "tool" }>;

const call = (over: Partial<Tool> = {}): Tool => ({
  kind: "tool",
  id: "c1",
  round: 1,
  name: "reportFinding",
  arguments: JSON.stringify({
    path: "src/pay.rs",
    existingCode: "let fee = amount / 0;",
    title: "Divides by `zero`",
    body: "Panics on every call.",
    severity: "high",
    category: "bug",
  }),
  status: "done",
  result: { result: "findingNoted", path: "src/pay.rs", startLine: 11, endLine: 12 },
  output: "",
  ...over,
});

describe("a finding is a reportFinding call the backend kept", () => {
  test("its arguments say what, its result says where", () => {
    expect(findingOf(call())).toEqual({
      path: "src/pay.rs",
      startLine: 11,
      endLine: 12,
      severity: "high",
      title: "Divides by `zero`",
      body: "Panics on every call.",
      suggestion: undefined,
    });
  });

  /// Refused, running, or another tool: a step of the work, not a finding.
  test("a refused, unfinished or other call is none", () => {
    expect(findingOf(call({ status: "failed", result: undefined, error: "existingCode was not found" }))).toBeNull();
    expect(findingOf(call({ status: "running", result: undefined }))).toBeNull();
    expect(findingOf(call({ name: "readFile" }))).toBeNull();
    expect(findingOf(call({ arguments: "{not json" }))).toBeNull();
    expect(findingOf({ kind: "notice", id: "n", text: "x" })).toBeNull();
  });

  test("an unknown severity reads as medium", () => {
    const odd = call({ arguments: JSON.stringify({ path: "a.rs", title: "t", body: "b", severity: "urgent" }) });
    expect(findingOf(odd)?.severity).toBe("medium");
  });
});

describe("the finding card", () => {
  const finding: Finding = {
    path: "src/pay.rs",
    startLine: 11,
    endLine: 12,
    severity: "high",
    title: "Divides by `zero`",
    body: "`fee` panics.",
    suggestion: "amount / rate",
  };

  test("its text is Markdown, drawn as an answer's is — bold, a list, `code`", () => {
    render(
      <FindingCard
        finding={{ ...finding, title: "**Divides** by `zero`", body: "Panics on every call:\n\n- with `fee`\n- with a zero rate" }}
      />,
    );
    expect(document.querySelector(".review-finding-title .md-strong")?.textContent).toBe("Divides");
    expect([...document.querySelectorAll(".review-body .md-li")].map((li) => li.textContent)).toEqual(["with fee", "with a zero rate"]);
    expect(document.querySelector(".review-body .md-code-inline")?.textContent).toBe("fee");
    // Nothing of the markup itself is left on screen.
    expect(document.querySelector(".review-finding")?.textContent).not.toContain("**");
  });

  test("says what, where and why; Fix asks for it, the place opens the file", () => {
    const fixed: string[] = [];
    const opened: string[] = [];
    render(<FindingCard finding={finding} onFix={(t) => fixed.push(t)} onOpenFile={(l) => opened.push(l)} />);
    expect(screen.getByText("high")).toBeTruthy();
    expect(screen.getByText("amount / rate")).toBeTruthy();
    expect([...document.querySelectorAll(".review-finding code")].map((c) => c.textContent)).toEqual(["zero", "fee"]);
    fireEvent.click(screen.getByRole("button", { name: /Fix/ }));
    expect(fixed).toEqual(["Fix the finding from the review: Divides by `zero` (src/pay.rs:11-12)"]);
    fireEvent.click(screen.getByRole("button", { name: "src/pay.rs:11-12" }));
    expect(opened).toEqual(["src/pay.rs:11"]);
  });
});

describe("the review in the transcript", () => {
  test("a review asked to wrap up says so on its card, not as a chat notice", () => {
    const state = acceptEvent(appendUserMessage(emptyTurn(), "/review", 1000), {
      turnId: "t",
      seq: 1,
      round: 11,
      type: "wrapUpReminded",
      payload: { rounds: 10, tokens: 312_400, text: "[Review budget] This review has used 80% of its budget (10 of 60 rounds)" },
    });
    expect(state.blocks).toHaveLength(1);
    expect(state.blocks[0]).toMatchObject({ kind: "user", text: "/review" });
  });
});

describe("a review a subagent ran", () => {
  const range = "/repo/.claude/worktrees/review-task · HEAD → working tree · 1 file reviewed · 1 left out (documentation)";
  const card = (): Block => ({
    kind: "tool",
    id: "review",
    round: 0,
    name: "review",
    arguments: "{}",
    status: "done",
    result: {
      result: "reviewed",
      findings: [
        { path: "src/pay.rs", startLine: 11, endLine: 11, severity: "high", category: "bug", title: "Divides by zero", body: "Panics.", suggestion: null },
      ],
      text: "One real problem.",
      agent: 4,
      tokens: { prompt: 0, cached: 0, completion: 0 },
      range,
    },
    output: "",
  });

  test("its report: the findings, what the reviewer said and what it compared", () => {
    expect(reviewOf(card())).toEqual({
      findings: [{ path: "src/pay.rs", startLine: 11, endLine: 11, severity: "high", category: "bug", title: "Divides by zero", body: "Panics.", suggestion: undefined } as Finding],
      summary: "One real problem.",
      agent: 4,
      range,
    });
    expect(reviewOf({ ...(card() as Tool), status: "failed", result: undefined, error: "nothing to review" })).toBeNull();
    expect(reviewOf(call())).toBeNull();
  });

  /// The report is what the work was for: it stands in the turn, not folded into the line of work.
  test("stands on its own in the transcript and names the worktree it read", () => {
    render(<Transcript turn={{ ...emptyTurn(), status: "done", blocks: [{ kind: "user", id: "u", text: "/review" }, card()] }} onDecide={() => {}} />);
    expect(screen.getByText("Divides by zero")).toBeTruthy();
    expect(screen.getByText(range)).toBeTruthy();
  });

  /// The findings are what to act on; the reviewer's prose waits behind a
  /// fold — unless there is nothing else, and it is the whole report.
  test("the reviewer's words fold away behind Summary, and stand open with no findings", () => {
    const mine = render(<ReviewReport review={reviewOf(card())!} />);
    const fold = document.querySelector("details.review-notes")!;
    expect(fold.hasAttribute("open")).toBe(false);
    expect(fold.querySelector(".review-report-range")?.textContent).toBe(range);
    expect(fold.querySelector(".review-report-summary")?.textContent).toContain("One real problem.");
    expect(document.querySelector(".review-finding")).toBeTruthy();
    // The fold sits below the findings, not above them.
    const last = [...document.querySelectorAll(".review-finding")].at(-1)!;
    expect(last.compareDocumentPosition(fold) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    mine.unmount();
    const bare = { ...(card() as Tool), result: { ...(card() as Tool).result, findings: [] } };
    render(<ReviewReport review={reviewOf(bare)!} />);
    expect(document.querySelector("details.review-notes")!.hasAttribute("open")).toBe(true);
  });

  /// A review that failed is still the turn's one piece of work: its card stands alone, not folded away.
  test("a failed review stays in sight", () => {
    const failed = { ...(card() as Tool), status: "failed" as const, result: undefined, error: "the review was stopped before it finished" };
    render(<Transcript turn={{ ...emptyTurn(), status: "done", blocks: [{ kind: "user", id: "u", text: "/review" }, failed] }} onDecide={() => {}} />);
    expect(document.querySelector(".tool-run")).toBeNull();
    expect(document.querySelector(".subagent-card.failed")).toBeTruthy();
  });

  /// The findings are the user's to act on whenever they choose — Fix is on
  /// each one, whoever the review was asked by.
  test("Fix on every finding, always", () => {
    const fixed: string[] = [];
    const opened: number[] = [];
    const mine = render(<ReviewReport review={reviewOf(card())!} onFix={(t) => fixed.push(t)} onOpenAgent={(a) => opened.push(a.id)} />);
    expect(screen.getByText("1 finding")).toBeTruthy();
    expect(screen.getByText("One real problem.")).toBeTruthy();
    expect(screen.queryByText(/handed to the agent/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Fix/ }));
    fireEvent.click(screen.getByRole("button", { name: /Subagent/ }));
    expect(fixed).toEqual(["Fix the finding from the review: Divides by zero (src/pay.rs:11)"]);
    expect(opened).toEqual([4]);
    mine.unmount();
    render(<ReviewReport review={reviewOf(card())!} onFix={(t) => fixed.push(t)} />);
    expect(screen.getByRole("button", { name: /Fix/ })).toBeTruthy();
  });
});

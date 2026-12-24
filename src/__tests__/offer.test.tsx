import { describe, expect, test } from "bun:test";
import { fireEvent, render, screen } from "@testing-library/react";
import { Transcript } from "../components/chat/thread/ChatPanel";
import { emptyTurn, type Block, type TurnState } from "../lib/chatTurnReducer";
import { offerOf, offersOf, type Offer, type OfferKind } from "../lib/chat/offer";

type Tool = Extract<Block, { kind: "tool" }>;

const offer = (kind: OfferKind, reason: string, over: Partial<Tool> = {}): Tool => ({
  kind: "tool",
  id: `o-${kind}-${reason}`,
  round: 1,
  name: "offer",
  arguments: JSON.stringify({ kind, reason }),
  status: "done",
  result: { result: "offered", kind },
  output: "",
  ...over,
});

const state = (blocks: Block[], over: Partial<TurnState> = {}): TurnState => ({ ...emptyTurn(), status: "done", blocks, ...over });

/// A message offer: the model's own suggestion, its text what pressing sends.
const suggestion = (text: string, reason = "the choice"): Tool => ({
  ...offer("message", reason),
  id: `o-message-${text}`,
  arguments: JSON.stringify({ kind: "message", reason, text }),
});

describe("an offer is an offer call the backend accepted", () => {
  test("its kind and reason", () => {
    expect(offerOf(offer("review", " the lock "))).toEqual({ kind: "review", reason: "the lock" });
  });

  /// A worktree offer may name the branch the new worktree starts from;
  /// without one (or with a blank) the move starts from the chat's branch.
  test("a worktree offer carries the base it starts from", () => {
    const withBase: Tool = { ...offer("worktree", "own place"), arguments: JSON.stringify({ kind: "worktree", reason: "own place", base: " main ", text: "" }) };
    expect(offerOf(withBase)).toEqual({ kind: "worktree", reason: "own place", base: "main" });
    expect(offerOf(offer("worktree", "own place"))).toEqual({ kind: "worktree", reason: "own place" });
    const blank: Tool = { ...offer("worktree", "own place"), arguments: JSON.stringify({ kind: "worktree", reason: "own place", base: "  " }) };
    expect(offerOf(blank)).toEqual({ kind: "worktree", reason: "own place" });
  });

  /// Refused, unfinished, or another tool: a step of the work, not a button.
  test("a refused, unfinished or other call is none", () => {
    expect(offerOf(offer("commit", "x", { status: "failed", result: undefined, error: "nothing to commit" }))).toBeNull();
    expect(offerOf(offer("commit", "x", { status: "running", result: undefined }))).toBeNull();
    expect(offerOf(offer("commit", "x", { name: "todo" }))).toBeNull();
    expect(offerOf({ kind: "notice", id: "n", text: "x" })).toBeNull();
  });

  test("a kind offered again is one offer, with the later reason, in its first place", () => {
    const blocks = [offer("review", "first"), offer("commit", "done"), offer("review", "second")];
    expect(offersOf(blocks)).toEqual([
      { kind: "review", reason: "second" },
      { kind: "commit", reason: "done" },
    ]);
  });

  test("a message offer is its text; without text it is none", () => {
    expect(offerOf(suggestion("Start OF-1 and stop for review"))).toEqual({
      kind: "message",
      reason: "the choice",
      text: "Start OF-1 and stop for review",
    });
    expect(offerOf(suggestion("   "))).toBeNull();
  });

  test("two suggestions stand; a third replaces the oldest; the same text is one", () => {
    const blocks = [suggestion("one"), suggestion("two"), suggestion("three")];
    expect(offersOf(blocks).map((o) => o.text)).toEqual(["two", "three"]);
    expect(offersOf([suggestion("one"), suggestion("one", "later")])).toEqual([
      { kind: "message", reason: "later", text: "one" },
    ]);
    // A text pushed out and offered again is the latest, not a silent loss.
    expect(offersOf([...blocks, suggestion("one", "again")]).map((o) => o.text)).toEqual(["three", "one"]);
    // Fixed kinds keep their own places beside the suggestions.
    const mixed = [offer("review", "x"), suggestion("one"), offer("commit", "y"), suggestion("two")];
    expect(offersOf(mixed).map((o) => o.kind)).toEqual(["review", "commit", "message", "message"]);
  });
});

describe("offers in the transcript", () => {
  const turn: Block[] = [
    { kind: "user", id: "u1", text: "make the counter race-free" },
    offer("review", "the lock in two modules"),
    { kind: "message", id: "m1", round: 2, text: "Done: the counter takes the lock." },
  ];

  test("drawn after the answer, not where the call was; a press sends the kind", () => {
    const picked: OfferKind[] = [];
    render(<Transcript turn={state(turn)} onDecide={() => {}} onOffer={(o) => picked.push(o.kind)} />);
    const answer = screen.getByText("Done: the counter takes the lock.");
    const card = screen.getByRole("button", { name: /Run a subagent for review/ });
    expect(answer.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText("the lock in two modules")).toBeTruthy();
    // Not a step of the folded work either.
    expect(screen.queryByText(/Offer/)).toBeNull();
    fireEvent.click(card);
    expect(picked).toEqual(["review"]);
  });

  /// The plan card opens the Plan tab; implementation starts there, not from the chat.
  test("a plan offer sends its kind, and the ghost button is gone", () => {
    const picked: OfferKind[] = [];
    const plan: Block[] = [turn[0], offer("plan", "the parser"), turn[2]];
    render(<Transcript turn={state(plan)} onDecide={() => {}} onOffer={(o) => picked.push(o.kind)} />);
    expect(screen.queryByRole("button", { name: "Review the plan" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Open the plan/ }));
    expect(picked).toEqual(["plan"]);
  });

  /// Chats saved before the rename carry `implement`; the card is the same.
  test("an old implement block is the plan card", () => {
    const old = offer("plan", "the parser");
    old.arguments = JSON.stringify({ kind: "implement", reason: "the parser" });
    old.result = { result: "offered", kind: "implement" };
    expect(offerOf(old)).toEqual({ kind: "plan", reason: "the parser" });
  });

  test("a base sync offer draws its label and a press sends its kind", () => {
    const picked: OfferKind[] = [];
    const blocks: Block[] = [turn[0], offer("syncBase", "the base moved"), turn[2]];
    render(<Transcript turn={state(blocks)} onDecide={() => {}} onOffer={(o) => picked.push(o.kind)} />);
    expect(screen.getByText("the base moved")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Update from the base branch/ }));
    expect(picked).toEqual(["syncBase"]);
  });

  test("a cleanup offer draws its label and a press sends its kind", () => {
    const picked: OfferKind[] = [];
    const blocks: Block[] = [turn[0], offer("cleanup", "the PR is merged"), turn[2]];
    render(<Transcript turn={state(blocks)} onDecide={() => {}} onOffer={(o) => picked.push(o.kind)} />);
    expect(screen.getByText("the PR is merged")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Remove the worktree/ }));
    expect(picked).toEqual(["cleanup"]);
  });

  /// The button says where the new worktree starts when the offer names a
  /// branch: the user sees the base before pressing it.
  test("a worktree offer names the branch it starts from", () => {
    const picked: Offer[] = [];
    const base = offer("worktree", "keep this checkout clean");
    base.arguments = JSON.stringify({ kind: "worktree", reason: "keep this checkout clean", base: "main" });
    const blocks: Block[] = [turn[0], base, turn[2]];
    render(<Transcript turn={state(blocks)} onDecide={() => {}} onOffer={(o) => picked.push(o)} />);
    expect(screen.getByText("from main")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Move to a worktree and continue/ }));
    expect(picked).toEqual([{ kind: "worktree", reason: "keep this checkout clean", base: "main" }]);
  });

  /// A notice after the answer — a hook, a cache miss — is not the end of the turn's offers.
  test("still there after a notice that follows the answer", () => {
    render(<Transcript turn={state([...turn, { kind: "notice", id: "n1", text: "Cache missed" }])} onDecide={() => {}} onOffer={() => {}} />);
    expect(screen.getByRole("button", { name: /Run a subagent for review/ })).toBeTruthy();
  });

  test("a message card shows its text and a press sends the whole offer", () => {
    const picked: Offer[] = [];
    const blocks: Block[] = [turn[0], suggestion("Start OF-1 and stop for review", "the first phase"), turn[2]];
    render(<Transcript turn={state(blocks)} onDecide={() => {}} onOffer={(o) => picked.push(o)} />);
    expect(screen.getByText("the first phase")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Start OF-1 and stop for review/ }));
    expect(picked).toEqual([{ kind: "message", reason: "the first phase", text: "Start OF-1 and stop for review" }]);
  });

  test("none while the turn runs, after the user's next message, or with nowhere to send them", () => {
    const { unmount } = render(<Transcript turn={state(turn, { status: "running" })} onDecide={() => {}} onOffer={() => {}} />);
    expect(screen.queryByText("Run a subagent for review")).toBeNull();
    unmount();
    const next: Block[] = [...turn, { kind: "user", id: "u2", text: "/review" }];
    const again = render(<Transcript turn={state(next)} onDecide={() => {}} onOffer={() => {}} />);
    expect(screen.queryByText("Run a subagent for review")).toBeNull();
    again.unmount();
    render(<Transcript turn={state(turn)} onDecide={() => {}} />);
    expect(screen.queryByText("Run a subagent for review")).toBeNull();
  });
});

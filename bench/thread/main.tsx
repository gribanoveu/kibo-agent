import { useEffect, useMemo, useRef, useState } from "react";
import ReactDOM from "react-dom/client";
import "../../src/styles/tokens.css";
import "../../src/components/ChatPanel.css";
import { FollowThread } from "../../src/components/FollowThread";
import { Transcript } from "../../src/components/ChatPanel";
import { emptyTurn, type Block, type TurnState } from "../../src/lib/chatTurnReducer";
import { applyLanguage } from "../../src/lib/i18n";

// The thread bench: the app's own `FollowThread` and `Transcript`, the app's
// own styles, inside a box the size of a window, with the backend stood in for
// by this page's state. A driver (`scripts/thread-bench.ts`) types a note into
// the textarea below — a real keystroke, a real Enter — confirms it the way a
// round reading it does (the pending note becomes a `steer` block), resizes
// the window, and reads the geometry back (`docs/81-thread-notes-and-fit.md`,
// TL-5).
//
// `?scenario=notes`  a long answer under way: two notes typed, one confirmed,
//                    then both — where B and the tail sit before and after.
// `?scenario=resize` a finished long answer: the box shrinks under a follower,
//                    under a reader up the thread, and under a reader near the
//                    end — where the end, the reader's line and the button go.
// `?scenario=worked&case=a|b|c` one turn's "Worked for": the answer, a note,
//                    a notice after the answer.
// `&box=<px>` is the window's height.

applyLanguage("english");

const params = new URLSearchParams(location.search);
const scenario = params.get("scenario") ?? "notes";
const kase = params.get("case") ?? "a";
const initialBox = Number(params.get("box") ?? 600);

const long = (n: number) =>
  Array.from(
    { length: n },
    (_, i) =>
      `Paragraph ${i + 1}. ` +
      "The answer goes on, line after line, so that the thread is taller than the box it is read in and the end of it is below the edge. ".repeat(
        2,
      ),
  ).join("\n\n");

type Opening = { blocks: Block[]; status: TurnState["status"] };

function opening(): Opening {
  const said = (id: string, text: string, workedMs?: number): Block => ({ kind: "user", id, text, ...(workedMs ? { workedMs } : {}) });
  const answer = (id: string, text: string, round = 1): Block => ({ kind: "message", id, round, text });
  if (scenario === "worked") {
    if (kase === "b")
      return {
        blocks: [
          said("u0", "fix it", 83_000),
          answer("m1", "first answer"),
          { kind: "steer", id: "steer:n0", text: "also check the parser" },
          answer("m2", "second answer", 2),
        ],
        status: "done",
      };
    if (kase === "c")
      return {
        blocks: [said("u0", "fix it", 83_000), answer("m1", "the answer"), { kind: "notice", id: "n0", text: "the app says what it did" }],
        status: "done",
      };
    return { blocks: [said("u0", "fix it", 83_000), answer("m1", "the answer")], status: "done" };
  }
  if (scenario === "resize")
    return {
      blocks: [said("u0", "fix it", 83_000), answer("m1", long(24))],
      status: "done",
    };
  return { blocks: [said("u0", "fix it"), answer("m1", long(12))], status: "running" };
}

type Note = { id: string; text: string };

const threadBox = () => document.querySelector(".thread") as HTMLElement;
const turnGroups = () => [...document.querySelectorAll(".thread .turn-group")];
/** The turn group whose text says `text` — a waiting note or its confirmed block. */
const groupOf = (text: string): Element | null => turnGroups().find((g) => g.textContent?.includes(text)) ?? null;

type Bench = {
  ready: true;
  scenario: string;
  case: string;
  measure: () => unknown;
  confirm: (id?: string) => void;
  confirmAll: () => void;
  resize: (height: number) => void;
  /** Remembers the element of a note's turn, to compare it after a round reads it. */
  mark: (slot: string, text: string) => boolean;
  same: (slot: string, text: string) => boolean;
  scrollTo: (top: number) => void;
  toEnd: (gapFromEnd: number) => void;
  /** Is the element whose text says `a` before the one whose text says `b`? */
  order: (a: string, b: string) => boolean;
};

function Bench() {
  const [opened] = useState(opening);
  const [blocks, setBlocks] = useState<Block[]>(opened.blocks);
  const [steered, setSteered] = useState<Note[]>([]);
  const [boxHeight, setBoxHeight] = useState(initialBox);
  const next = useRef(0);
  const input = useRef<HTMLTextAreaElement>(null);
  const slots = useRef<Record<string, Element | null>>({});
  const status = opened.status;
  const runningSince = useRef(Date.now()).current;
  const turn: TurnState = useMemo(
    () => ({ ...emptyTurn(), blocks, status, ...(status === "running" ? { runningSince } : {}) }),
    [blocks, status, runningSince],
  );
  const lastUser = blocks.filter((b) => b.kind === "user").pop()?.id;

  const addNote = () => {
    const el = input.current;
    const text = el?.value.trim() ?? "";
    if (!el || !text) return;
    const id = `n${next.current++}`;
    setSteered((was) => [...was, { id, text }]);
    el.value = "";
  };
  const read = (id?: string) => {
    const at = id ? steered.findIndex((n) => n.id === id) : 0;
    if (at < 0) return;
    const note = steered[at];
    setSteered(steered.filter((_, i) => i !== at));
    setBlocks([...blocks, { kind: "steer", id: `steer:${note.id}`, text: note.text }]);
  };
  const readAll = () => {
    if (steered.length === 0) return;
    setBlocks([...blocks, ...steered.map((note) => ({ kind: "steer" as const, id: `steer:${note.id}`, text: note.text }))]);
    setSteered([]);
  };

  const measure = () => {
    const box = threadBox();
    const b = box.getBoundingClientRect();
    const top = (el: Element | null) => (el ? Math.round((el.getBoundingClientRect().top - b.top) * 10) / 10 : null);
    const groups = turnGroups();
    const group = (text: string) => groups.find((g) => g.textContent?.includes(text)) ?? null;
    const tail = document.querySelector(".thread .turn-tail");
    // The turn crossing the top of the box: a paragraph's own top, so the
    // reader's line is a line and not a block taller than the window.
    let anchor: { text: string; top: number } | null = null;
    for (const el of document.querySelectorAll(".thread p")) {
      const r = el.getBoundingClientRect();
      if (r.top >= b.top && r.top < b.bottom) {
        anchor = { text: (el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 30), top: Math.round((r.top - b.top) * 10) / 10 };
        break;
      }
    }
    return {
      box: {
        height: box.clientHeight,
        width: box.clientWidth,
        scrollTop: Math.round(box.scrollTop),
        scrollHeight: box.scrollHeight,
        endGap: Math.round(box.scrollHeight - box.clientHeight - box.scrollTop),
      },
      notes: steered.map((n) => ({ id: n.id, text: n.text, top: top(group(n.text)) })),
      tail: { top: top(tail), text: (tail?.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 60) },
      button: Boolean(document.querySelector(".scroll-to-bottom")),
      worked: [...document.querySelectorAll(".turn-clock")].map((el) => ({
        text: (el.textContent ?? "").trim(),
        under: (el.closest(".turn")?.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 60),
      })),
      anchor,
    };
  };

  useEffect(() => {
    const bench: Bench = {
      ready: true,
      scenario,
      case: kase,
      measure,
      confirm: read,
      confirmAll: readAll,
      resize: (height: number) => setBoxHeight(height),
      mark: (slot: string, text: string) => {
        slots.current[slot] = groupOf(text);
        return slots.current[slot] !== null;
      },
      same: (slot: string, text: string) => slots.current[slot] !== null && slots.current[slot] === groupOf(text),
      scrollTo: (top: number) => {
        threadBox().scrollTop = top;
      },
      toEnd: (gapFromEnd: number) => {
        const box = threadBox();
        box.scrollTop = box.scrollHeight - box.clientHeight - gapFromEnd;
      },
      order: (a: string, b: string) => {
        const find = (text: string) => [...document.querySelectorAll(".thread .turn")].find((el) => el.textContent?.includes(text)) ?? null;
        const x = find(a);
        const y = find(b);
        return Boolean(x && y && x.compareDocumentPosition(y) & Node.DOCUMENT_POSITION_FOLLOWING);
      },
    };
    (window as unknown as { __bench: Bench }).__bench = bench;
  });

  return (
    <div id="bench-window" style={{ height: boxHeight, width: 760, display: "flex", flexDirection: "column", overflow: "hidden" }}>
      <FollowThread className="thread chat-text" open={`${scenario}-${kase}`} sent={lastUser} notes={steered.map((n) => n.id)}>
        <Transcript
          turn={turn}
          chatId={`${scenario}-${kase}`}
          speaker="Agent"
          onDecide={() => {}}
          steered={steered}
          onWithdraw={(id: string) => setSteered((was) => was.filter((n) => n.id !== id))}
        />
      </FollowThread>
      <textarea
        data-bench="note"
        ref={input}
        className="chat-text"
        rows={1}
        placeholder="a note for the running turn"
        style={{ flex: "none", height: 32, margin: 8 }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            addNote();
          }
        }}
      />
    </div>
  );
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(<Bench />);

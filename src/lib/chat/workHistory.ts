import type { Block } from "../chatTurnReducer";
import { findingOf } from "./finding";
import { offerOf } from "./offer";
import { presentedOf } from "../pages/artifacts/prototype";

export type Run = { kind: "run"; id: string; blocks: Block[] };

/**
 * An agent's calls and thinking between two things it said, folded into one
 * line — the answer is what the reader came for, the work behind it is a click
 * away. Approvals stay out: they wait for an answer and must be seen. So do a
 * review's findings: they are what the work was for. An offer is drawn after
 * the answer, not here. Thinking with no calls to its name folds too: a line
 * of its own, like a run's.
 */
function fold(blocks: Block[]): (Block | Run | null)[] {
  const out: (Block | Run | null)[] = [];
  for (const block of blocks) {
    // Retain a boundary even though the offer itself appears below the answer.
    if (offerOf(block)) {
      out.push(null);
      continue;
    }
    const last = out[out.length - 1];
    // A helper — a review, an explore — stands alone, running, settled or
    // failed: it is a run of its own, shown as its own card.
    const helper = block.kind === "tool" && (block.name === "review" || block.name === "explore");
    if ((block.kind !== "tool" && block.kind !== "reasoning") || findingOf(block) || helper || presentedOf(block)) {
      out.push(block);
    } else if (last?.kind === "run") {
      last.blocks.push(block);
    } else {
      out.push({ kind: "run", id: `run:${block.id}`, blocks: [block] });
    }
  }
  return out;
}

type Message = Extract<Block, { kind: "message" }>;
export type Work = { kind: "work"; id: string; rows: (Message | Run)[]; completed: number };

/** A later message closes the preceding comment + calls. Keep the last
 * message and its trailing run visible even if the turn was interrupted.
 * Start the section at the first message so its React key stays stable. */
export function workHistory(blocks: Block[]): (Block | Run | Work)[] {
  const out: (Block | Run | Work)[] = [];
  let work: Work | undefined;
  for (const row of fold(blocks)) {
    if (!row) {
      work = undefined;
      continue;
    }
    const previous = work?.rows[work.rows.length - 1];
    if (row.kind === "message") {
      if (
        work && previous?.kind === "run" && row.text.trim() &&
        !previous.blocks.some((b) => b.kind === "tool" && b.status === "running")
      ) {
        work.completed = work.rows.length;
        work.rows.push(row);
      } else {
        work = { kind: "work", id: row.id, rows: [row], completed: 0 };
        out.push(work);
      }
    } else if (
      work && previous?.kind === "message" && row.kind === "run" &&
      row.blocks.some((b) => b.kind === "tool")
    ) {
      work.rows.push(row);
    } else {
      work = undefined;
      out.push(row);
    }
  }
  return out;
}

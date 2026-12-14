import type { Block } from "./chatTurnReducer";

export type SteeredNote = Omit<Extract<Block, { kind: "steer" }>, "kind"> & { withdrawing?: boolean };
export type Group = {
  role: "user" | "agent" | "notice";
  blocks: Block[];
  pending?: SteeredNote;
  workedMs?: number;
  currentAnswer?: boolean;
  lastBlock?: boolean;
};

type Segment = { id: string; groups: Group[] };

/** A send starts a screenful. Steering starts another screenful within
 * the same timed turn. Keep both identities even across the history cut. */
export function transcript(blocks: Block[], pending: SteeredNote[], start: number) {
  const segments: Segment[] = [];
  let segment: Segment | undefined;
  let group: Group | undefined;
  let answer: Group | undefined;
  let workedMs: number | undefined;
  let lastAsked = -1;
  let from = 0;
  let groupStart = 0;

  function append(block: Block, index: number, waiting?: SteeredNote) {
    const user = block.kind === "user" || block.kind === "steer";
    const notice = block.kind === "notice" || block.kind === "processEnded" || block.kind === "compaction";
    if (block.kind === "user") {
      lastAsked = index;
      if (answer) answer.workedMs = workedMs;
      workedMs = block.workedMs;
      answer = undefined;
    }
    if (!segment || user) segment = { id: block.id, groups: [] };
    if (user || notice || group?.role !== "agent") {
      group = { role: user ? "user" : notice ? "notice" : "agent", blocks: [], pending: waiting };
      groupStart = index;
    }
    group.blocks.push(block);
    if (group.role === "agent") answer = group;
    // Keep a folded run whole even when it straddles the cut.
    if (start < blocks.length && index < start) return;
    if (segments.length === 0) from = groupStart;
    if (segments[segments.length - 1] !== segment) segments.push(segment);
    if (segment.groups[segment.groups.length - 1] !== group) segment.groups.push(group);
  }

  blocks.forEach((block, index) => append(block, index));
  if (group) group.lastBlock = true;
  if (answer) {
    answer.workedMs = workedMs;
    answer.currentAnswer = true;
  }
  // The pending list is filtered by useAgentTurn. Use the reducer's eventual
  // id immediately so acknowledgement only changes the controls on this row.
  pending.forEach((note, index) => {
    append({ kind: "steer", id: `steer:${note.id}`, text: note.text, images: note.images }, blocks.length + index, note);
  });
  return { segments, from, workedMs, lastAsked };
}

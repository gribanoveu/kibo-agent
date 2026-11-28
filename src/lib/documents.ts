// A chat's handed-over documents (docs/67-document-handover.md). What was
// handed over is not state of its own: it is the chat's `handOver` calls the
// backend kept — their results say which path and which title — so the
// transcript, saved with the chat, is the list.

import type { Block } from "./chatTurnReducer";

/** One `handOver` call that marked a document. */
export type HandedOver = { path: string; title: string; note?: string };

/** The document a settled `handOver` call marked; `null` for any other block, or one refused. */
export function handedOverOf(block: Block): HandedOver | null {
  if (block.kind !== "tool" || block.name !== "handOver" || block.status !== "done") return null;
  const result = block.result as { result?: string; path?: unknown; title?: unknown; note?: unknown } | undefined;
  if (result?.result !== "handedOver" || typeof result.path !== "string" || typeof result.title !== "string") return null;
  return {
    path: result.path,
    title: result.title,
    note: typeof result.note === "string" ? result.note : undefined,
  };
}

/**
 * Every document the chat marked, newest first: what the model handed over,
 * and the last mark on a path wins — a re-mark after a change replaces the
 * earlier row, it does not add a second one.
 */
export function handedOverIn(blocks: Block[]): HandedOver[] {
  const byPath = new Map<string, HandedOver>();
  for (const block of blocks) {
    const handed = handedOverOf(block);
    if (!handed) continue;
    byPath.set(handed.path, handed);
  }
  return [...byPath.values()].reverse();
}
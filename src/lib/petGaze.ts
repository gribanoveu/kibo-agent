//! Where the pet's face looks on the new chat screen (`docs/81-pet-poof.md`,
//! `kibo-compose.html`, 2026-12-14): at the message box's caret while one is
//! typed in, and back to rest a moment after the last key or when the box is
//! left. A store like the language's — the box and the pet are drawn by
//! different components.

import { useSyncExternalStore } from "react";

/** Where the face looks, in the artwork's own units from its resting place: `(0, 0)` is straight ahead. */
export type PetGaze = { x: number; y: number };

export const REST: PetGaze = { x: 0, y: 0 };

/** How far the face slides toward the caret either way, and how far down it looks into the box. */
const REACH = 3;
const DOWN = 3;
/** Idle for this long and the face goes back to rest. */
const REST_AFTER = 1800;

const listeners = new Set<() => void>();
let state: PetGaze = REST;

export const gaze = (): PetGaze => state;

export function subscribeGaze(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The gaze as drawn, redrawn when it moves — `useT()` in `i18n.ts` is the same shape. */
export function useGaze(): PetGaze {
  return useSyncExternalStore(subscribeGaze, gaze, gaze);
}

function setGaze(next: PetGaze) {
  if (next.x === state.x && next.y === state.y) return;
  state = next;
  for (const listener of listeners) listener();
}

/** Straight ahead again — what the box leaves the face at, and what a test starts from. */
export function restGaze(): void {
  setGaze(REST);
}

/** Where the face looks for a caret `along` the box, 0 at its left edge and 1 at its right. */
export function gazeAt(along: number): PetGaze {
  return { x: REACH * (2 * Math.max(0, Math.min(1, along)) - 1), y: DOWN };
}

/** How far along the box the caret is, 0 at its left edge and 1 at its right. */
export function caretAlong(field: HTMLTextAreaElement): number {
  const style = getComputedStyle(field);
  const room = field.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0);
  if (!(room > 0)) return 0;
  const upTo = field.value.slice(0, field.selectionStart ?? field.value.length);
  // No canvas to measure with (a test, an odd engine): the letters are the nearest guess.
  const typed = measure(upTo, style) ?? upTo.length * 7;
  return Math.max(0, Math.min(1, (typed - field.scrollLeft) / room));
}

let canvas: HTMLCanvasElement | null = null;

function measure(text: string, style: CSSStyleDeclaration): number | null {
  try {
    canvas ??= document.createElement("canvas");
    const context = canvas.getContext("2d");
    if (!context) return null;
    context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    return context.measureText(text).width;
  } catch {
    return null;
  }
}

/**
 * Makes the pet's face follow the caret of `field` — the message box: it looks
 * at where the typing is while the box has focus, and back to rest `restAfter`
 * ms after the last key or at once when the box is left. Returns the cleanup.
 */
export function watchCaret(field: HTMLTextAreaElement, restAfter = REST_AFTER): () => void {
  let idle: ReturnType<typeof setTimeout> | undefined;
  const rest = () => {
    clearTimeout(idle);
    setGaze(REST);
  };
  const look = () => {
    clearTimeout(idle);
    if (document.activeElement !== field) return rest();
    setGaze(gazeAt(caretAlong(field)));
    idle = setTimeout(rest, restAfter);
  };
  const events = ["focus", "input", "keyup", "click", "blur", "scroll"];
  for (const event of events) field.addEventListener(event, look);
  return () => {
    clearTimeout(idle);
    for (const event of events) field.removeEventListener(event, look);
    rest();
  };
}

//! The pet on the new chat screen: whether it is there and what it wears
//! (`docs/81-pet-poof.md`). Kept in this window — localStorage, `kibo-pet` —
//! and shared by the page and the screen through a store, since the chat stays
//! mounted under the page and a change has to reach it.

import { useSyncExternalStore } from "react";
import {
  ACCESSORIES,
  EYES,
  ORIGINAL,
  PALETTES,
  UNLOCKS,
  type AccessoryId,
  type EyeId,
  type PaletteId,
  type PetLook,
} from "./petConfig";

/** The pet: whether the new chat screen shows it, and what it wears. */
export type Pet = { on: boolean; look: PetLook };

const KEY = "kibo-pet";

export const DEFAULT_PET: Pet = { on: false, look: ORIGINAL };

const oneOf = <T extends string>(list: readonly T[], value: unknown): value is T => list.includes(value as T);

/**
 * What the storage held, made into a pet: a value of another build, a broken
 * one or a name the wardrobe does not know is what the Original wears.
 */
export function parsePet(raw: unknown): Pet {
  const held = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  const worn = typeof held.look === "object" && held.look !== null ? (held.look as Record<string, unknown>) : {};
  const pieces: unknown[] = Array.isArray(worn.accessories) ? worn.accessories : [];
  return {
    on: held.on === true,
    look: {
      palette: oneOf(PALETTES, worn.palette) ? worn.palette : ORIGINAL.palette,
      eyes: oneOf(EYES, worn.eyes) ? worn.eyes : ORIGINAL.eyes,
      accessories: ACCESSORIES.filter((piece) => pieces.includes(piece)),
    },
  };
}

const listeners = new Set<() => void>();

const load = (): Pet => {
  try {
    return parsePet(JSON.parse(localStorage.getItem(KEY) ?? "null"));
  } catch {
    return DEFAULT_PET;
  }
};

let state: Pet = load();

/** What the pet is right now. */
export const pet = (): Pet => state;

export function subscribePet(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Puts on `next`: the page, its preview and the new chat screen draw it at once. */
export function setPet(next: Pet): void {
  state = parsePet(next);
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    // Only the next launch loses the look.
  }
  for (const listener of listeners) listener();
}

/** The pet as drawn, redrawn when it changes — `useT()` in `i18n.ts` is the same shape. */
export function usePet(): Pet {
  return useSyncExternalStore(subscribePet, pet, pet);
}

/** What the wardrobe has unlocked by `days` days of use. */
export type Unlocked = { palettes: Set<PaletteId>; eyes: Set<EyeId>; accessories: Set<AccessoryId> };

export function unlockedAt(days: number): Unlocked {
  const unlocked: Unlocked = { palettes: new Set(), eyes: new Set(), accessories: new Set() };
  for (const rule of UNLOCKS) {
    if (rule.days > days) continue;
    for (const id of rule.palettes ?? []) unlocked.palettes.add(id);
    for (const id of rule.eyes ?? []) unlocked.eyes.add(id);
    for (const id of rule.accessories ?? []) unlocked.accessories.add(id);
  }
  return unlocked;
}

/** A piece of the wardrobe as the page names one. */
export type Piece = { kind: "palette" | "eye" | "accessory"; id: string };

/** What of `look` the days allow: a piece no longer open is taken off, back to the Original's. */
export function allowedAt(look: PetLook, days: number): PetLook {
  const unlocked = unlockedAt(days);
  return {
    palette: unlocked.palettes.has(look.palette) ? look.palette : ORIGINAL.palette,
    eyes: unlocked.eyes.has(look.eyes) ? look.eyes : ORIGINAL.eyes,
    accessories: look.accessories.filter((piece) => unlocked.accessories.has(piece)),
  };
}

/** The day a piece opens; a piece in no rule is the Original's, open from day 0. */
export function openDay(piece: Piece): number {
  for (const rule of UNLOCKS) {
    const list: readonly string[] | undefined = piece.kind === "palette" ? rule.palettes : piece.kind === "eye" ? rule.eyes : rule.accessories;
    if (list?.includes(piece.id)) return rule.days;
  }
  return 0;
}

/**
 * What the days have next to earn: the first threshold after `days` and the
 * pieces it hands out — `null` once the whole wardrobe is open.
 */
export function nextUnlock(days: number): { day: number; pieces: Piece[] } | null {
  const rule = [...UNLOCKS].sort((a, b) => a.days - b.days).find((one) => one.days > days);
  if (!rule) return null;
  return {
    day: rule.days,
    pieces: [
      ...(rule.palettes ?? []).map((id) => ({ kind: "palette" as const, id })),
      ...(rule.eyes ?? []).map((id) => ({ kind: "eye" as const, id })),
      ...(rule.accessories ?? []).map((id) => ({ kind: "accessory" as const, id })),
    ],
  };
}

/** How far `days` stand from the last threshold toward the next: 0 until it, 1 once all is open. */
export function unlockProgress(days: number): number {
  const next = nextUnlock(days);
  if (!next) return 1;
  const from = Math.max(0, ...UNLOCKS.map((rule) => rule.days).filter((day) => day <= days));
  return Math.max(0, Math.min(1, (days - from) / (next.day - from)));
}

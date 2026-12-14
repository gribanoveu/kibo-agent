/**
 * Puff's wardrobe and the day each piece opens — the only place the thresholds
 * live (`docs/81-pet-poof.md`). A day is one with tokens spent, counted as the
 * Usage streak counts a day. To move a threshold or hand a piece to another
 * day, edit this file: the rule that reads it is in `lib/pet.ts`, and nothing
 * else names a day.
 */

export type PaletteId = "sky" | "peach" | "honey" | "lilac" | "mint" | "sunset" | "night" | "cherry";
export const PALETTES: readonly PaletteId[] = ["sky", "peach", "honey", "lilac", "mint", "sunset", "night", "cherry"];

export type EyeId = "classic" | "happy" | "shine" | "sleepy" | "playful" | "angry" | "wow";
export const EYES: readonly EyeId[] = ["classic", "happy", "shine", "sleepy", "playful", "angry", "wow"];

export type AccessoryId = "ears" | "wings" | "halo" | "glasses";
export const ACCESSORIES: readonly AccessoryId[] = ["ears", "wings", "halo", "glasses"];

/** What Puff wears: the three of them, as the page picks them. */
export type PetLook = { palette: PaletteId; eyes: EyeId; accessories: readonly AccessoryId[] };

/** The Original: the look worn from the first day. */
export const ORIGINAL: PetLook = { palette: "sky", eyes: "classic", accessories: [] };

/** One threshold: from `days` on, these pieces are unlocked. */
export type UnlockRule = {
  days: number;
  palettes?: readonly PaletteId[];
  eyes?: readonly EyeId[];
  accessories?: readonly AccessoryId[];
};

export const UNLOCKS: readonly UnlockRule[] = [
  { days: 0, palettes: ["sky"], eyes: ["classic"] },
  { days: 1, palettes: ["peach"], accessories: ["ears"] },
  { days: 3, eyes: ["happy", "angry"] },
  { days: 7, palettes: ["honey", "cherry"], eyes: ["shine", "sleepy", "wow"] },
  { days: 14, palettes: ["lilac"], accessories: ["wings"] },
  { days: 30, palettes: ["mint", "sunset", "night"], eyes: ["playful"], accessories: ["halo"] },
  { days: 60, accessories: ["glasses"] },
];

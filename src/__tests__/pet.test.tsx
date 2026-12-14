import { beforeEach, describe, expect, test } from "bun:test";
import { act, render } from "@testing-library/react";
import { ACCESSORIES, EYES, ORIGINAL, PALETTES, UNLOCKS, type AccessoryId, type EyeId, type PaletteId, type PetLook } from "../lib/petConfig";
import { DEFAULT_PET, allowedAt, nextUnlock, openDay, parsePet, pet, setPet, subscribePet, unlockProgress, unlockedAt, usePet, type Piece, type Unlocked } from "../lib/pet";

const KEY = "kibo-pet";

beforeEach(() => {
  localStorage.clear();
  setPet(DEFAULT_PET);
});

/** A look with the parts not named left as the Original wears them. */
const look = (over: Partial<PetLook> = {}): PetLook => ({ palette: "sky", eyes: "classic", accessories: [], ...over });

/** Every piece the wardrobe has, as the page names them. */
const PIECES: Piece[] = [
  ...PALETTES.map((id) => ({ kind: "palette" as const, id })),
  ...EYES.map((id) => ({ kind: "eye" as const, id })),
  ...ACCESSORIES.map((id) => ({ kind: "accessory" as const, id })),
];

const wears = (unlocked: Unlocked, piece: Piece) =>
  piece.kind === "palette"
    ? unlocked.palettes.has(piece.id as PaletteId)
    : piece.kind === "eye"
      ? unlocked.eyes.has(piece.id as EyeId)
      : unlocked.accessories.has(piece.id as AccessoryId);

function Shown() {
  const held = usePet();
  return <span>{`${held.on ? "on" : "off"} ${held.look.palette} ${held.look.accessories.join("+")}`}</span>;
}

describe("the pet the window holds", () => {
  test("off, in the Original, until chosen", () => {
    expect(pet()).toEqual({ on: false, look: ORIGINAL });
    expect(localStorage.getItem(KEY)).toBe(JSON.stringify(DEFAULT_PET));
  });

  test("a broken value, another build's or a name the wardrobe does not know is the Original", () => {
    expect(parsePet(null)).toEqual(DEFAULT_PET);
    expect(parsePet("puff")).toEqual(DEFAULT_PET);
    expect(parsePet({})).toEqual(DEFAULT_PET);
    expect(parsePet({ on: "yes", look: { palette: "neon", eyes: 7, accessories: "ears" } })).toEqual(DEFAULT_PET);
  });

  test("what the wardrobe knows survives in its own order, and the rest is left out", () => {
    const parsed = parsePet({ on: true, look: { palette: "honey", eyes: "playful", accessories: ["wings", "nope", "ears", "ears"] } });
    expect(parsed).toEqual({ on: true, look: { palette: "honey", eyes: "playful", accessories: ["ears", "wings"] } });
  });

  test("putting on a look tells every subscriber, and the storage keeps it", () => {
    const seen: string[] = [];
    const one = subscribePet(() => seen.push(`on:${pet().on}`));
    const two = subscribePet(() => seen.push(`palette:${pet().look.palette}`));
    const worn = { on: true, look: look({ palette: "mint", accessories: ["ears"] }) };
    setPet(worn);
    expect(seen).toEqual(["on:true", "palette:mint"]);
    expect(pet()).toEqual(worn);
    // What another launch reads back is the same pet.
    expect(parsePet(JSON.parse(localStorage.getItem(KEY)!))).toEqual(worn);
    // Unsubscribed, neither is told again.
    one();
    two();
    setPet(DEFAULT_PET);
    expect(seen).toEqual(["on:true", "palette:mint"]);
  });

  test("a component draws the pet and is redrawn when it changes", () => {
    const { container } = render(<Shown />);
    expect(container.textContent).toBe("off sky ");
    act(() => setPet({ on: true, look: look({ palette: "lilac", accessories: ["ears", "wings"] }) }));
    expect(container.textContent).toBe("on lilac ears+wings");
  });
});

describe("what the day opens", () => {
  test("the Original's from the first day; nothing of the second day's wardrobe yet", () => {
    const first = unlockedAt(0);
    expect([...first.palettes]).toEqual(["sky"]);
    expect([...first.eyes]).toEqual(["classic"]);
    expect([...first.accessories]).toEqual([]);
  });

  test("every piece opens on its own day and not the day before", () => {
    for (const piece of PIECES) {
      const day = openDay(piece);
      expect(wears(unlockedAt(day), piece), `${piece.kind} ${piece.id} on day ${day}`).toBe(true);
      if (day > 0) expect(wears(unlockedAt(day - 1), piece), `${piece.kind} ${piece.id} the day before`).toBe(false);
    }
  });

  test("every piece the wardrobe names is scheduled, and every piece is reachable", () => {
    // A name in petConfig that no rule hands out would sit in the page locked for good.
    for (const piece of PIECES) expect(wears(unlockedAt(9999), piece), `${piece.kind} ${piece.id}`).toBe(true);
    // And every rule hands out something the wardrobe has.
    for (const rule of UNLOCKS) {
      for (const kind of ["palettes", "eyes", "accessories"] as const) {
        for (const id of rule[kind] ?? []) expect(PIECES.some((piece) => piece.id === id && openDay(piece) === rule.days), `${kind} ${id} at day ${rule.days}`).toBe(true);
      }
    }
  });

  test("nine days in: everything up to the seventh day, nothing of the fourteenth", () => {
    const nine = unlockedAt(9);
    expect([...nine.palettes].sort()).toEqual(["honey", "peach", "sky"]);
    expect([...nine.eyes].sort()).toEqual(["classic", "happy", "shine"]);
    expect([...nine.accessories]).toEqual(["ears"]);
    // The day before each of those thresholds has one fewer.
    expect([...unlockedAt(2).eyes]).toEqual(["classic"]);
    expect([...unlockedAt(3).eyes].sort()).toEqual(["classic", "happy"]);
    expect([...unlockedAt(6).accessories]).toEqual(["ears"]);
    expect([...unlockedAt(14).accessories].sort()).toEqual(["ears", "wings"]);
    expect([...unlockedAt(29).palettes].sort()).toEqual(["honey", "lilac", "peach", "sky"]);
    expect([...unlockedAt(30).palettes].sort()).toEqual(["honey", "lilac", "mint", "peach", "sky"]);
    expect([...unlockedAt(59).accessories].sort()).toEqual(["ears", "halo", "wings"]);
    expect([...unlockedAt(60).accessories].sort()).toEqual(["ears", "glasses", "halo", "wings"]);
  });

  test("sixty days in wears the whole wardrobe", () => {
    const all = unlockedAt(60);
    expect(all.palettes.size).toBe(PALETTES.length);
    expect(all.eyes.size).toBe(EYES.length);
    expect(all.accessories.size).toBe(ACCESSORIES.length);
  });

  test("a piece no rule scheduled is the Original's, open from the first day", () => {
    expect(openDay({ kind: "accessory", id: "crown" })).toBe(0);
  });

  test("what the days allow keeps the open pieces and takes the rest off to the Original", () => {
    const worn = look({ palette: "mint", eyes: "playful", accessories: ["ears", "glasses"] });
    // Nine days: Honey, Smile, Glints and Ears are open; Mint, Eager and Glasses are not.
    expect(allowedAt(worn, 9)).toEqual({ palette: "sky", eyes: "classic", accessories: ["ears"] });
    expect(allowedAt(look({ palette: "lilac", eyes: "happy", accessories: ["wings"] }), 14)).toEqual({ palette: "lilac", eyes: "happy", accessories: ["wings"] });
    expect(allowedAt(worn, 60)).toEqual(worn);
  });

  test("what comes next is the first threshold after the days, with the pieces it hands out", () => {
    // Nine days: the seventh day's threshold is behind, the fourteenth day's is next.
    expect(nextUnlock(9)).toEqual({
      day: 14,
      pieces: [
        { kind: "palette", id: "lilac" },
        { kind: "accessory", id: "wings" },
      ],
    });
    expect(nextUnlock(0)).toEqual({
      day: 1,
      pieces: [
        { kind: "palette", id: "peach" },
        { kind: "accessory", id: "ears" },
      ],
    });
    // The day of a threshold has already crossed it.
    expect(nextUnlock(14)?.day).toBe(30);
    // Sixty days in, the whole wardrobe is open: nothing is next.
    expect(nextUnlock(60)).toBeNull();
  });

  test("the progress runs from the last threshold to the next, and stands full once all is open", () => {
    // Nine days: seven behind, fourteen ahead — two of seven.
    expect(unlockProgress(9)).toBeCloseTo(2 / 7, 6);
    expect(unlockProgress(7)).toBe(0);
    expect(unlockProgress(0)).toBe(0);
    // Past the last threshold there is nothing next: full, not a division by nothing.
    expect(unlockProgress(60)).toBe(1);
    expect(unlockProgress(999)).toBe(1);
  });
});

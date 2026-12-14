import { beforeEach, describe, expect, mock, test } from "bun:test";
import { fireEvent, render, screen } from "@testing-library/react";
import type { MessageKey } from "../lib/i18n";

// The days are read once when the page opens — metrics.db in the running app;
// here the test hands them over directly, and changing `days` before a render is
// how a different number of days is tried.
let days: number | null = 9;
mock.module("../hooks/usePetDays", () => ({ usePetDays: () => days }));

const { PetPage } = await import("../components/PetPage");
const { DEFAULT_PET, pet, setPet } = await import("../lib/pet");
const { ACCESSORIES, EYES, ORIGINAL, PALETTES } = await import("../lib/petConfig");
const { applyLanguage, t } = await import("../lib/i18n");

const KEY = "kibo-pet";

beforeEach(() => {
  days = 9;
  localStorage.clear();
  setPet(DEFAULT_PET);
});

const chip = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
/** The percent of the ring around a locked piece's lock; nothing when the piece is open. */
const ring = (name: string) => chip(name).querySelector(".pet-ring")?.getAttribute("data-progress") ?? null;

describe("the pet's page", () => {
  test("nine days in: the wardrobe is one list, and each row says how near its day is", () => {
    render(<PetPage />);
    // Three lists under their headings — there is nothing to switch between them.
    expect(screen.getAllByRole("heading").map((one) => one.textContent)).toEqual(["Palette", "Eyes", "Accessories"]);
    // Open by the ninth day: the Original, Sky, Peach, Honey, Classic, Smile, Glints, Ears.
    for (const name of ["Original", "Sky", "Peach", "Honey", "Classic", "Smile", "Glints", "Ears"]) expect(chip(name).disabled, name).toBe(false);
    // No drawers: every piece of the wardrobe has its row at once, with the day it opens.
    expect(chip("Lilac").disabled).toBe(true);
    expect(chip("Lilac").title).toBe("Opens on day 14 · 9 days with Kibo");
    expect(chip("Eager").title).toBe("Opens on day 30 · 9 days with Kibo");
    expect(chip("Wings").title).toBe("Opens on day 14 · 9 days with Kibo");
    expect(chip("Glasses").title).toBe("Opens on day 60 · 9 days with Kibo");
    // The ring is the days toward the piece's own day: 9 of 14, of 30, of 60 are a part; open pieces have none.
    expect(ring("Lilac")).toBe("64");
    expect(ring("Eager")).toBe("30");
    expect(ring("Halo")).toBe("30");
    expect(ring("Glasses")).toBe("15");
    expect(ring("Honey")).toBeNull();
    expect(ring("Smile")).toBeNull();
    // The new eyes and palettes answer to the same rule: Sleepy, Grumpy, Amazed and Cherry open by day 9; Sunset and Night wait for 30.
    expect(ring("Sleepy")).toBeNull();
    expect(ring("Grumpy")).toBeNull();
    expect(ring("Amazed")).toBeNull();
    expect(ring("Cherry")).toBeNull();
    expect(ring("Sunset")).toBe("30");
    expect(ring("Night")).toBe("30");
    // Every kind is a card with the same state: a locked accessory carries the ring, the lock and its day too.
    expect(ring("Wings")).toBe("64");
    expect(ring("Ears")).toBeNull();
    expect(chip("Wings").querySelector(".pet-pick-day")?.textContent).toBe("14");
    expect(chip("Lilac").querySelector(".pet-pick-day")?.textContent).toBe("14");
    expect(chip("Ears").querySelector(".pet-pick-day")).toBeNull();
    expect(chip("Sky").getAttribute("aria-pressed")).toBe("true");
    expect(chip("Classic").getAttribute("aria-pressed")).toBe("true");
  });

  test("a locked piece changes nothing; an open one is worn at once and kept", () => {
    render(<PetPage />);
    fireEvent.click(chip("Lilac"));
    expect(pet().look).toEqual(ORIGINAL);
    fireEvent.click(chip("Smile"));
    expect(pet().look.eyes).toBe("happy");
    // A look is not the switch: picking one leaves Puff off if it was off.
    expect(pet().on).toBe(false);
    expect(JSON.parse(localStorage.getItem(KEY)!).look.eyes).toBe("happy");
    // The portrait draws what was picked: the Smile eyes' arcs are on it.
    const drawn = Array.from(document.querySelectorAll(".pet-portrait path")).map((path) => path.getAttribute("d"));
    expect(drawn).toContain("M-2.7 1Q0 -4.8 2.7 1");
  });

  test("an accessory goes on and off, a palette goes on, and the Original puts it all back", () => {
    days = 30;
    setPet({ on: true, look: { palette: "mint", eyes: "playful", accessories: ["ears"] } });
    render(<PetPage />);
    fireEvent.click(chip("Honey"));
    expect(pet().look.palette).toBe("honey");
    fireEvent.click(chip("Ears"));
    expect(pet().look.accessories).toEqual([]);
    fireEvent.click(chip("Wings"));
    expect(pet().look.accessories).toEqual(["wings"]);
    // The switch is the page's, not the outfit's: picking a look leaves it alone.
    expect(pet().on).toBe(true);
    fireEvent.click(chip("Original"));
    expect(pet().look).toEqual(ORIGINAL);
    expect(chip("Original").getAttribute("aria-pressed")).toBe("true");
  });

  test("the switch turns Puff on for the new chat screen, and off again", () => {
    render(<PetPage />);
    const toggle = screen.getByRole("switch", { name: "Show Puff on the new chat screen" });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(toggle);
    expect(pet().on).toBe(true);
    expect(JSON.parse(localStorage.getItem(KEY)!).on).toBe(true);
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(toggle);
    expect(pet().on).toBe(false);
    expect(JSON.parse(localStorage.getItem(KEY)!).on).toBe(false);
    expect(toggle.getAttribute("aria-checked")).toBe("false");
  });

  test("a look the days no longer open comes off the pet, not only under a locked row", () => {
    days = 0;
    setPet({ on: true, look: { palette: "mint", eyes: "playful", accessories: ["ears"] } });
    render(<PetPage />);
    expect(pet().look).toEqual(ORIGINAL);
    expect(chip("Mint").disabled).toBe(true);
    expect(chip("Mint").getAttribute("aria-pressed")).toBe("false");
    expect(chip("Original").getAttribute("aria-pressed")).toBe("true");
    expect(JSON.parse(localStorage.getItem(KEY)!).look).toEqual(ORIGINAL);
  });

  test("sixty days in, the whole wardrobe is open and no ring waits anywhere", () => {
    days = 60;
    render(<PetPage />);
    for (const name of ["Lilac", "Mint", "Eager", "Wings", "Halo", "Glasses"]) expect(chip(name).disabled, name).toBe(false);
    expect(chip("Glasses").title).toBe("");
    expect(document.querySelector(".pet-ring")).toBeNull();
  });

  test("every piece the wardrobe names has its word in the catalog", () => {
    days = 9999;
    render(<PetPage />);
    const groups = [
      ["palette", PALETTES],
      ["eye", EYES],
      ["accessory", ACCESSORIES],
    ] as const;
    for (const [kind, ids] of groups) {
      for (const id of ids) {
        const key = `ui.pet.${kind}.${id}` as MessageKey;
        // A piece whose name nobody wrote would show its key here.
        expect(t(key), key).not.toBe(key);
        expect(chip(t(key)), key).toBeTruthy();
      }
    }
  });

  test("the days take Russian's own forms in a locked row's hint", () => {
    applyLanguage("russian");
    const { unmount } = render(<PetPage />);
    expect(chip("Сирень").title).toBe("Откроется на 14-й день · 9 дней с Kibo");
    unmount();
    applyLanguage("auto", "en-US");
  });
});

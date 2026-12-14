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

describe("the pet's page", () => {
  test("nine days in: everything up to the seventh day is open, the fourteenth day's still waits", () => {
    render(<PetPage />);
    // Open: the Original, Sky, Peach, Honey, Classic, Smile, Glints, Ears.
    for (const name of ["Original", "Sky", "Peach", "Honey", "Classic", "Smile", "Glints", "Ears"]) expect(chip(name).disabled, name).toBe(false);
    // Locked, with the day each opens: Lilac, Eager, Wings, Halo, Glasses.
    expect(chip("Lilac").disabled).toBe(true);
    expect(chip("Lilac").title).toBe("Opens on day 14 · 9 days with Kibo");
    expect(chip("Eager").disabled).toBe(true);
    expect(chip("Eager").title).toBe("Opens on day 30 · 9 days with Kibo");
    expect(chip("Wings").disabled).toBe(true);
    expect(chip("Wings").title).toBe("Opens on day 14 · 9 days with Kibo");
    expect(chip("Halo").disabled).toBe(true);
    expect(chip("Glasses").disabled).toBe(true);
    expect(chip("Glasses").title).toBe("Opens on day 60 · 9 days with Kibo");
    expect(chip("Sky").getAttribute("aria-pressed")).toBe("true");
    expect(chip("Classic").getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText("9 days with Kibo")).toBeTruthy();
  });

  test("a locked piece changes nothing; an open one is worn at once and kept", () => {
    render(<PetPage />);
    fireEvent.click(chip("Glasses"));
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
    fireEvent.click(chip("Ears"));
    expect(pet().look.accessories).toEqual([]);
    fireEvent.click(chip("Wings"));
    expect(pet().look.accessories).toEqual(["wings"]);
    fireEvent.click(chip("Honey"));
    expect(pet().look.palette).toBe("honey");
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

  test("a look the days no longer open comes off the pet, not only under a locked chip", () => {
    days = 0;
    setPet({ on: true, look: { palette: "mint", eyes: "playful", accessories: ["ears"] } });
    render(<PetPage />);
    expect(pet().look).toEqual(ORIGINAL);
    expect(chip("Mint").disabled).toBe(true);
    expect(chip("Mint").getAttribute("aria-pressed")).toBe("false");
    expect(chip("Original").getAttribute("aria-pressed")).toBe("true");
    expect(JSON.parse(localStorage.getItem(KEY)!).look).toEqual(ORIGINAL);
  });

  test("sixty days in, the whole wardrobe is open", () => {
    days = 60;
    render(<PetPage />);
    for (const name of ["Lilac", "Mint", "Eager", "Wings", "Halo", "Glasses"]) expect(chip(name).disabled, name).toBe(false);
    expect(chip("Glasses").title).toBe("");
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

  test("the days line takes Russian's own forms", () => {
    applyLanguage("russian");
    const { unmount } = render(<PetPage />);
    expect(screen.getByText("9 дней с Kibo")).toBeTruthy();
    unmount();
    applyLanguage("auto", "en-US");
  });
});

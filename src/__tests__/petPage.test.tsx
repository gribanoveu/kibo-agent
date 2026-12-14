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
const tab = (name: string) => screen.getByRole("tab", { name }) as HTMLButtonElement;

describe("the pet's page", () => {
  test("nine days in: the drawers say what of theirs is open, and the palette drawer is out first", () => {
    render(<PetPage />);
    // Each drawer counts what the days opened of its total: 3/5, 3/4, 1/4 by the ninth day.
    expect(tab("Palette").getAttribute("aria-selected")).toBe("true");
    expect(tab("Palette").textContent).toBe("Palette3/5");
    expect(tab("Eyes").textContent).toBe("Eyes3/4");
    expect(tab("Accessories").textContent).toBe("Accessories1/4");
    // The palette drawer is open: the Original above, Sky, Peach and Honey here; Lilac waits for day 14.
    for (const name of ["Original", "Sky", "Peach", "Honey"]) expect(chip(name).disabled, name).toBe(false);
    expect(chip("Lilac").disabled).toBe(true);
    expect(chip("Lilac").title).toBe("Opens on day 14 · 9 days with Kibo");
    expect(chip("Sky").getAttribute("aria-pressed")).toBe("true");
    // The other drawers' pieces are put away.
    expect(screen.queryByRole("button", { name: "Smile" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Ears" })).toBeNull();
    expect(screen.getByText("9 days with Kibo")).toBeTruthy();
    // And the bar toward what comes next: Lilac and Wings on day 14, two of seven days past day 7.
    expect(screen.getByText("Next unlock: Lilac, Wings on day 14")).toBeTruthy();
    expect(document.querySelector<HTMLElement>(".pet-next-track span")?.style.width).toBe("29%");
  });

  test("another drawer opens on a click and shows its own pieces, with the days they open", () => {
    render(<PetPage />);
    fireEvent.click(tab("Eyes"));
    expect(tab("Eyes").getAttribute("aria-selected")).toBe("true");
    expect(tab("Palette").getAttribute("aria-selected")).toBe("false");
    expect(screen.queryByRole("button", { name: "Sky" })).toBeNull();
    for (const name of ["Classic", "Smile", "Glints"]) expect(chip(name).disabled, name).toBe(false);
    expect(chip("Eager").disabled).toBe(true);
    expect(chip("Eager").title).toBe("Opens on day 30 · 9 days with Kibo");
    expect(chip("Classic").getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(tab("Accessories"));
    expect(chip("Ears").disabled).toBe(false);
    // Only this drawer's pieces are out: the eyes went back in with the last one.
    expect(screen.queryByRole("button", { name: "Smile" })).toBeNull();
    expect(chip("Wings").disabled).toBe(true);
    expect(chip("Wings").title).toBe("Opens on day 14 · 9 days with Kibo");
    expect(chip("Halo").disabled).toBe(true);
    expect(chip("Glasses").disabled).toBe(true);
    expect(chip("Glasses").title).toBe("Opens on day 60 · 9 days with Kibo");
  });

  test("a locked piece changes nothing; an open one is worn at once and kept", () => {
    render(<PetPage />);
    fireEvent.click(chip("Lilac"));
    expect(pet().look).toEqual(ORIGINAL);
    fireEvent.click(tab("Eyes"));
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
    fireEvent.click(tab("Accessories"));
    fireEvent.click(chip("Ears"));
    expect(pet().look.accessories).toEqual([]);
    fireEvent.click(chip("Wings"));
    expect(pet().look.accessories).toEqual(["wings"]);
    // The switch is the page's, not the outfit's: picking a look leaves it alone.
    expect(pet().on).toBe(true);
    fireEvent.click(chip("Original"));
    expect(pet().look).toEqual(ORIGINAL);
    expect(chip("Original").getAttribute("aria-pressed")).toBe("true");
    // The drawer stays where it was put.
    expect(tab("Accessories").getAttribute("aria-selected")).toBe("true");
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

  test("a look the days no longer open comes off the pet, not only under a locked tile", () => {
    days = 0;
    setPet({ on: true, look: { palette: "mint", eyes: "playful", accessories: ["ears"] } });
    render(<PetPage />);
    expect(pet().look).toEqual(ORIGINAL);
    expect(chip("Mint").disabled).toBe(true);
    expect(chip("Mint").getAttribute("aria-pressed")).toBe("false");
    expect(chip("Original").getAttribute("aria-pressed")).toBe("true");
    expect(JSON.parse(localStorage.getItem(KEY)!).look).toEqual(ORIGINAL);
  });

  test("sixty days in, the whole wardrobe is open and the bar has nothing left to promise", () => {
    days = 60;
    render(<PetPage />);
    for (const name of ["Lilac", "Mint"]) expect(chip(name).disabled, name).toBe(false);
    expect(tab("Palette").textContent).toBe("Palette5/5");
    fireEvent.click(tab("Eyes"));
    expect(chip("Eager").disabled).toBe(false);
    expect(tab("Eyes").textContent).toBe("Eyes4/4");
    fireEvent.click(tab("Accessories"));
    for (const name of ["Wings", "Halo", "Glasses"]) expect(chip(name).disabled, name).toBe(false);
    expect(chip("Glasses").title).toBe("");
    expect(tab("Accessories").textContent).toBe("Accessories4/4");
    expect(document.querySelector(".pet-next")).toBeNull();
  });

  test("every piece the wardrobe names has its word in the catalog", () => {
    days = 9999;
    render(<PetPage />);
    const groups = [
      ["Palette", "palette", PALETTES],
      ["Eyes", "eye", EYES],
      ["Accessories", "accessory", ACCESSORIES],
    ] as const;
    for (const [drawerName, kind, ids] of groups) {
      fireEvent.click(tab(drawerName));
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
    expect(screen.getByText("Следующее открытие — Сирень, Крылья, 14-й день")).toBeTruthy();
    unmount();
    applyLanguage("auto", "en-US");
  });
});

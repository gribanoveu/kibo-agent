import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { act, render, screen } from "@testing-library/react";

// A new chat's screen is the wordmark and the hour's greeting: the folder, its
// branch and what the message goes out with are all in the card under it, so
// nothing here repeats them — with a folder open or without one.

mock.module("@tauri-apps/api/core", () => ({ invoke: () => Promise.resolve(null) }));

const { ChatEmptyState } = await import("../components/ChatEmptyState");
const { greetingsAt } = await import("../lib/chatSuggestions");
const { applyLanguage, t } = await import("../lib/i18n");
const { DEFAULT_PET, setPet } = await import("../lib/pet");
const { restGaze } = await import("../lib/petGaze");

beforeEach(() => {
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
  // The wordmark's screen is the pet's off: a test about Puff turns it on itself.
  setPet(DEFAULT_PET);
  restGaze();
});
afterAll(() => {
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});

describe("a new chat's screen", () => {
  test("the greeting is read in the window's language", () => {
    applyLanguage("russian");
    try {
      render(<ChatEmptyState />);
      const greeting = screen.getByRole("heading", { level: 2 }).textContent ?? "";
      expect(greetingsAt(new Date().getHours()).map((key) => t(key))).toContain(greeting);
      // Russian, not the English source of the same key.
      expect(/[а-яё]/i.test(greeting)).toBe(true);
    } finally {
      applyLanguage("auto", "en-US");
    }
  });

  test("is the wordmark and the hour's greeting — no folder picker, no button", () => {
    render(<ChatEmptyState />);
    expect(document.querySelector(".chat-empty .kibo-brand")).toBeTruthy();
    const greeting = screen.getByRole("heading", { level: 2 }).textContent ?? "";
    // The hour's greeting is a key in the catalog; the screen draws its text.
    expect(greetingsAt(new Date().getHours()).map((key) => t(key))).toContain(greeting);
    expect(screen.queryByText("Nothing is open")).toBeNull();
    expect(screen.queryByText("kibo")).toBeNull();
    expect(document.querySelector(".chat-empty-recent")).toBeNull();
    // Choosing a folder is the composer's business, not this screen's.
    expect(screen.queryByRole("button")).toBeNull();
  });

  test("with Puff on, the pet stands where the word was — dressed, and the word is gone", () => {
    setPet({ on: true, look: { palette: "peach", eyes: "happy", accessories: ["ears"] } });
    const { container } = render(<ChatEmptyState />);
    expect(container.querySelector(".chat-empty .kibo-brand")).toBeNull();
    const puff = container.querySelector(".chat-empty .kibo-puff");
    expect(puff).toBeTruthy();
    // The palette it wears and the ears' own colour are on it; the greeting still stands.
    expect(Array.from(puff!.querySelectorAll("stop")).map((stop) => stop.getAttribute("stop-color"))).toEqual(["#fff0b9", "#ffb8a5", "#f28ebc"]);
    expect(puff!.querySelector("path[fill='#ffb8a5']")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBeTruthy();
  });

  /// The chat stays mounted under the pet's page: a change there has to reach a screen
  /// already drawn, which is why the pet is a store and not read once on mount.
  test("turning the pet on reaches the screen already drawn", () => {
    const { container } = render(<ChatEmptyState />);
    expect(container.querySelector(".chat-empty .kibo-brand")).toBeTruthy();
    act(() => setPet({ on: true, look: { palette: "sky", eyes: "classic", accessories: [] } }));
    expect(container.querySelector(".chat-empty .kibo-brand")).toBeNull();
    expect(container.querySelector(".chat-empty .kibo-puff")).toBeTruthy();
    act(() => setPet(DEFAULT_PET));
    expect(container.querySelector(".chat-empty .kibo-brand")).toBeTruthy();
  });

  test("the pet's face sits at rest until a message box is typed in", () => {
    setPet({ on: true, look: { palette: "sky", eyes: "classic", accessories: [] } });
    const { container } = render(<ChatEmptyState />);
    const face = container.querySelector(".chat-empty .kibo-puff g[fill='#282d50']")!.parentElement!.parentElement!;
    expect(face.getAttribute("style")).toContain("translate(20px, 22px)");
  });
});

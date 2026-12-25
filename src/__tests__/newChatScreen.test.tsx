import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { render, screen } from "@testing-library/react";

// A new chat's screen is the wordmark and the hour's greeting: the folder, its
// branch and what the message goes out with are all in the card under it, so
// nothing here repeats them — with a folder open or without one.

mock.module("@tauri-apps/api/core", () => ({ invoke: () => Promise.resolve(null) }));

const { ChatEmptyState } = await import("../components/chat/thread/ChatEmptyState");
const { greetingsAt } = await import("../lib/chat/chatSuggestions");
const { applyLanguage, t } = await import("../lib/ui/i18n");

beforeEach(() => {
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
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
});

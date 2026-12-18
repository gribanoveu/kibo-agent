import { beforeEach, expect, test } from "bun:test";
import { fireEvent, render, screen } from "@testing-library/react";
import { ChatSwitcher } from "../components/ChatSwitcher";
import type { ChatSummary } from "../lib/savedChats";

const chats: ChatSummary[] = Array.from({ length: 12 }, (_, i) => ({
  id: String(i + 1), title: "Chat " + (i + 1), updatedAt: 0,
}));
const key = "kibo-chat-tabs-agent";
const column = { current: null };
const picked: string[] = [];
const view = (activeChat: string | null, list = chats) => (
  <ChatSwitcher mode="agent" column={column} activity={{}} chats={list} activeChat={activeChat}
    onSelect={(id) => picked.push(id)} onNew={() => picked.push("new")} />
);
const labels = () => Array.from(document.querySelectorAll(".chat-tab-select"), (node) => node.textContent);
beforeEach(() => {
  localStorage.removeItem(key);
  picked.length = 0;
});

test("revisiting a chat protects it from eviction without moving the tab", () => {
  const { rerender } = render(view("1"));
  for (let i = 2; i <= 10; i++) rerender(view(String(i)));
  const before = labels();
  fireEvent.click(screen.getByTitle("Chat 1"));
  expect(picked).toEqual(["1"]);
  rerender(view("1"));
  expect(labels()).toEqual(before);
  rerender(view("11"));
  expect(labels()).toEqual(before.filter((title) => title !== "Chat 2").concat("Chat 11"));
  expect(JSON.parse(localStorage.getItem(key)!)).toHaveLength(10);
  expect(screen.queryByRole("listbox")).toBeNull();
});

test("closing the active chat returns to the last visited one; closing another leaves it alone", () => {
  const { rerender } = render(view("1"));
  rerender(view("2"));
  rerender(view("3"));
  rerender(view("1"));
  fireEvent.click(screen.getByTitle("Close tab Chat 1"));
  expect(picked).toEqual(["3"]);
  rerender(view("3"));
  fireEvent.click(screen.getByTitle("Close tab Chat 2"));
  expect(picked).toEqual(["3"]);
  expect(labels()).toEqual(["Chat 3"]);
  fireEvent.click(screen.getByTitle("Close tab Chat 3"));
  expect(picked).toEqual(["3", "new"]);
});

test("a draft borrows the tenth slot, and only a saved chat evicts an old one", () => {
  localStorage.setItem(key, JSON.stringify(chats.map((chat) => chat.id)));
  const { rerender } = render(view("12"));
  expect(labels()).toHaveLength(10);
  fireEvent.click(screen.getByRole("button", { name: "New chat" }));
  expect(picked).toEqual(["new"]);
  rerender(view(null));
  expect(labels()).toHaveLength(10);
  expect(labels()).toContain("New chat");
  rerender(view("12"));
  expect(labels()).toContain("Chat 3");
  expect(labels()).not.toContain("New chat");
});

test("hides archived or missing chats and restores tabs as folder lists load", () => {
  localStorage.setItem(key, JSON.stringify(["1", "2", "3"]));
  const { rerender } = render(view("3", []));
  rerender(view("3", [{ ...chats[0], archived: true }, chats[2]]));
  expect(labels()).toEqual(["Chat 3"]);
  rerender(view("3"));
  expect(labels()).toHaveLength(3);
});

test("switching and renaming preserve tab elements and the user's horizontal scroll", () => {
  localStorage.setItem(key, JSON.stringify(["1", "2", "3"]));
  const { rerender } = render(view("1"));
  const button = screen.getByTitle("Chat 2");
  const strip = button.closest(".chat-tab-strip")!;
  strip.scrollLeft = 32;
  rerender(view("2"));
  expect(screen.getByTitle("Chat 2")).toBe(button);
  expect(button.getAttribute("aria-pressed")).toBe("true");
  rerender(view("2", chats.map((chat) => chat.id === "2" ? { ...chat, title: "Longer title" } : chat)));
  expect(screen.getByTitle("Longer title")).toBe(button);
  expect(strip.scrollLeft).toBe(32);
});

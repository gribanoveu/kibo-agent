import { usePages } from "../hooks/pages/usePages";
import { pagesShown } from "../components/pages";
import { beforeEach, expect, test } from "bun:test";
import type { ChatActivity } from "../types";
import { fireEvent, render, screen } from "@testing-library/react";
import { ChatSwitcher } from "../components/chat/ChatSwitcher";
import type { ChatSummary } from "../lib/chat/savedChats";

const chats: ChatSummary[] = Array.from({ length: 12 }, (_, i) => ({
  id: String(i + 1), title: "Chat " + (i + 1), updatedAt: 0,
}));
const key = "kibo-chat-tabs-agent";
const column = null;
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

test("a tab shows the chat, or what its turn is doing, before its title; the close stays beside it", () => {
  localStorage.setItem(key, JSON.stringify(["1", "2", "3", "4"]));
  const withActivity = (activity: Record<string, ChatActivity>) => (
    <ChatSwitcher mode="agent" column={column} activity={activity} chats={chats} activeChat="1"
      onSelect={() => {}} onNew={() => {}} />
  );
  const { rerender } = render(withActivity({}));
  const select = (title: string) => screen.getByTitle(title);
  expect(select("Chat 1").firstElementChild?.className).toBe("chat-tab-icon");
  expect(select("Chat 1").querySelector("span + span")?.textContent).toBe("Chat 1");
  expect(select("Chat 1").querySelector("[aria-label]")).toBeNull();
  rerender(withActivity({ "2": "running", "3": "awaitingApproval", "4": "finished" }));
  // In the leading span, not a bare child of the button: that was the one
  // the stylesheet pinned over the close button at the right.
  expect(select("Chat 2").querySelector(".chat-tab-icon [aria-label='Turn running']")).toBeTruthy();
  expect(select("Chat 3").querySelector(".chat-tab-icon [aria-label='Approval needed']")).toBeTruthy();
  expect(select("Chat 4").querySelector(".chat-tab-icon [aria-label='Finished in background']")).toBeTruthy();
  rerender(withActivity({ "2": "failed", "3": "running" }));
  expect(select("Chat 2").querySelector("[aria-label='Failed in background']")).toBeTruthy();
  expect(screen.queryByLabelText("Approval needed")).toBeNull();
  expect(screen.getByTitle("Close tab Chat 2").className).toBe("chat-tab-close");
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

test("a chat leaving the strip — evicted by the limit or closed — is offered for release", () => {
  const dropped: string[] = [];
  const view = (active: string) => (
    <ChatSwitcher mode="agent" column={column} activity={{}} chats={chats} activeChat={active}
      onSelect={() => {}} onNew={() => {}} onDrop={(id) => dropped.push(id)} />
  );
  const { rerender } = render(view("1"));
  for (let i = 2; i <= 11; i++) rerender(view(String(i)));
  expect(dropped).toEqual(["1"]);
  fireEvent.click(screen.getByTitle("Close tab Chat 3"));
  expect(dropped).toEqual(["1", "3"]);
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

function WithTools({ active, column }: { active: string | null; column?: HTMLElement }) {
  const pageTabs = usePages(false, pagesShown(() => true));
  return (
    <>
      <button onClick={() => pageTabs.openPage("catalog")}>Open catalog</button>
      <ChatSwitcher mode="agent" column={column} activity={{}} chats={chats} activeChat={active}
        pageTabs={pageTabs} onSelect={(id) => picked.push(id)} onNew={() => picked.push("new")} />
    </>
  );
}

test("tool tabs share the strip without evicting chats or resetting a draft", () => {
  localStorage.setItem(key, JSON.stringify(chats.slice(0, 9).map((chat) => chat.id)));
  render(<WithTools active={null} />);
  const draft = document.querySelector(".chat-tab.current button")!;
  fireEvent.click(screen.getByText("Open catalog"));
  expect(labels()).toHaveLength(11);
  expect(screen.getByTitle("Catalog").getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(draft);
  expect(draft.getAttribute("aria-pressed")).toBe("true");
  expect(picked).toEqual([]);
  fireEvent.click(screen.getByTitle("Catalog"));
  fireEvent.click(screen.getByTitle("Close tab Catalog"));
  expect(labels()).toHaveLength(10);
  expect(draft.getAttribute("aria-pressed")).toBe("true");
});

test("switching between chat and catalog measures from the previous tab position", () => {
  const layout = document.createElement("div");
  const chat = layout.appendChild(document.createElement("main"));
  const wrapper = layout.appendChild(document.createElement("div"));
  wrapper.className = "page-kept";
  const catalog = wrapper.appendChild(document.createElement("section"));
  catalog.className = "page";
  chat.getBoundingClientRect = () => new DOMRect(238, 38, 500, 500);
  catalog.getBoundingClientRect = () => new DOMRect(238, 38, 700, 500);
  const { container, rerender } = render(<WithTools active="1" />);
  const bar = container.querySelector<HTMLElement>(".chat-switcher")!;
  // Reading layout commits the starting position of the CSS transition.
  const measurements: string[][] = [];
  bar.getBoundingClientRect = () => {
    measurements.push(["--tabs-left", "--tabs-width"].map(key => bar.style.getPropertyValue(key)));
    return new DOMRect(150, 0, 900, 38);
  };
  rerender(<WithTools active="1" column={chat} />);
  fireEvent.click(screen.getByText("Open catalog"));
  expect(measurements.at(-1)).toEqual(["88px", "500px"]);
  fireEvent.click(screen.getByTitle("Chat 1"));
  expect(measurements.at(-1)).toEqual(["88px", "700px"]);
});

test("a wider catalog only temporarily clamps the scroll at the end of the strip", () => {
  const RealObserver = globalThis.ResizeObserver;
  let resize: () => void;
  globalThis.ResizeObserver = class {
    constructor(callback: () => void) { resize = callback; }
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  try {
    localStorage.setItem(key, JSON.stringify(chats.slice(0, 9).map(chat => chat.id)));
    render(<WithTools active="8" />);
    const strip = document.querySelector<HTMLElement>(".chat-tab-strip")!;
    let width = 514;
    Object.defineProperties(strip, {
      clientWidth: { get: () => width },
      scrollWidth: { value: 1667 },
    });
    strip.getBoundingClientRect = () => new DOMRect(0, 0, width, 38);
    fireEvent.click(screen.getByText("Open catalog"));
    Array.from(strip.children).forEach((tab, index) => {
      tab.getBoundingClientRect = () => new DOMRect(index * 167 - strip.scrollLeft, 0, 164, 38);
    });
    const fit = (next: number) => {
      width = next;
      strip.scrollLeft = Math.min(strip.scrollLeft, strip.scrollWidth - width);
      resize();
    };
    const chat = screen.getByTitle("Chat 8");
    strip.scrollLeft = 1153;
    fireEvent.click(chat);
    fireEvent.click(screen.getByTitle("Catalog"));
    fit(714);
    expect(strip.scrollLeft).toBe(953);
    fireEvent.click(chat);
    fit(614);
    expect(strip.scrollLeft).toBe(1053);
    fit(514);
    expect(strip.scrollLeft).toBe(1153);

    fireEvent.click(screen.getByTitle("Catalog"));
    fit(714);
    fireEvent.wheel(strip, { deltaY: -30 });
    fireEvent.click(chat);
    fit(514);
    expect(strip.scrollLeft).toBe(923);
  } finally {
    globalThis.ResizeObserver = RealObserver;
  }
});

test("dismissing the background chat keeps the tool in front", () => {
  localStorage.setItem(key, JSON.stringify(["1", "2"]));
  render(<WithTools active="2" />);
  fireEvent.click(screen.getByText("Open catalog"));
  fireEvent.click(screen.getByTitle("Close tab Chat 2"));
  expect(labels()).toEqual(["Chat 1", "Catalog"]);
  expect(picked).toEqual([]);
  fireEvent.click(screen.getByTitle("Close tab Catalog"));
  expect(picked).toEqual(["1"]);
});

test("one tab aligns with the chat when the title bar mounts before the column", () => {
  const viewWithColumn = (element: HTMLElement | null) => (
    <ChatSwitcher mode="agent" column={element} activity={{}} chats={chats} activeChat="1"
      onSelect={() => {}} onNew={() => {}} />
  );
  const { container, rerender } = render(viewWithColumn(null));
  const bar = container.querySelector<HTMLElement>(".chat-switcher")!;
  bar.getBoundingClientRect = () => new DOMRect(150, 0, 900, 38);
  const chat = document.createElement("main");
  chat.getBoundingClientRect = () => new DOMRect(238, 38, 700, 500);
  rerender(viewWithColumn(chat));
  expect(bar.style.getPropertyValue("--tabs-left")).toBe("88px");
  expect(bar.style.getPropertyValue("--tabs-width")).toBe("700px");
  rerender(viewWithColumn(null));
  expect(bar.style.getPropertyValue("--tabs-left")).toBe("");
  expect(bar.style.getPropertyValue("--tabs-width")).toBe("");
});

/// A switch to another column — page ↔ chat, the dock opening — moves the
/// strip across the bar in one step, so it slides there; a dragged panel moves
/// it a few pixels at a time and those steps follow as they are.
test("a jump to another column slides the strip, a small step follows at once", () => {
  const view = (element: HTMLElement | null) => (
    <ChatSwitcher mode="agent" column={element} activity={{}} chats={chats} activeChat="1"
      onSelect={() => {}} onNew={() => {}} />
  );
  const place = (left: number, width: number) => {
    const element = document.createElement("main");
    element.getBoundingClientRect = () => new DOMRect(left, 38, width, 500);
    return element;
  };
  const { container, rerender } = render(view(null));
  const bar = container.querySelector<HTMLElement>(".chat-switcher")!;
  bar.getBoundingClientRect = () => new DOMRect(150, 0, 900, 38);

  rerender(view(place(238, 700)));
  expect(bar.style.getPropertyValue("--tabs-left")).toBe("88px");
  expect(bar.classList.contains("moving")).toBe(false);

  rerender(view(place(400, 400)));
  expect(bar.style.getPropertyValue("--tabs-left")).toBe("250px");
  expect(bar.classList.contains("moving")).toBe(true);

  rerender(view(place(402, 400)));
  expect(bar.style.getPropertyValue("--tabs-left")).toBe("252px");
  expect(bar.classList.contains("moving")).toBe(false);
});

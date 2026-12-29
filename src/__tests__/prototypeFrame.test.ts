import { expect, test } from "bun:test";
import { waitFor } from "@testing-library/react";
import { connectFrame } from "../../src-tauri/src/infra/prototype/prototype_frame.js";

function mount(deck: boolean) {
  const frame = document.createElement("section");
  const messages: unknown[] = [];
  const parentForTest = { postMessage: (data: unknown) => messages.push(data) };
  const report = connectFrame({
    addEventListener: frame.addEventListener.bind(frame),
    parent: parentForTest,
  }, deck);
  frame.innerHTML = '<button data-goto="cart"><span>Go</span></button><input>';
  return { frame, messages, report, parentForTest };
}

test("a click inside a link navigates once unless the pointer or the page took it", () => {
  const { frame, messages, report } = mount(false);
  const icon = frame.querySelector("span")!;
  const click = () => new MouseEvent("click", { bubbles: true, cancelable: true });
  const first = click();
  icon.dispatchEvent(first);
  expect(first.defaultPrevented).toBe(true);
  const taken = click();
  taken.preventDefault();
  icon.dispatchEvent(taken);
  frame.dispatchEvent(click());
  frame.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft" }));
  expect(messages).toEqual([{ kibo: "goto", id: "cart" }]);
  report("x".repeat(600));
  expect(messages[1]).toEqual({ kibo: "page-error", message: "x".repeat(500) });
});

test("canvas navigation reserves Space for panning only when enabled by the parent", () => {
  const { frame, messages, parentForTest } = mount(false);
  const space = (target: Element, extra = {}) => target.dispatchEvent(
    new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true, ...extra }));
  const enable = (source: unknown, enabled: boolean) => frame.dispatchEvent(
    new MessageEvent("message", { source, data: { kibo: "canvas-space", enabled } }));
  enable(null, true);
  expect(space(frame)).toBe(true);
  enable(parentForTest, true);
  expect(space(frame.querySelector("input")!)).toBe(true);
  expect(space(frame.querySelector("button")!)).toBe(true);
  expect(space(frame, { shiftKey: true })).toBe(true);
  expect(space(frame)).toBe(false);
  expect(space(frame, { repeat: true })).toBe(false);
  frame.dispatchEvent(new KeyboardEvent("keyup", { key: " " }));
  space(frame);
  frame.dispatchEvent(new Event("blur"));
  enable(parentForTest, false);
  expect(space(frame)).toBe(true);
  expect(messages).toEqual([true, false, true, false].map(active => ({ kibo: "canvas-pan", active })));
});

test("slideshow overlay waits for content and two animation frames before revealing the slide", async () => {
  const events = document.createElement("section");
  const messages: unknown[] = [];
  const parent = { postMessage: (data: unknown) => messages.push(data) };
  const root = document.createElement("div");
  const ticks: (() => void)[] = [];
  connectFrame({
    parent, document: { getElementById: () => root }, MutationObserver,
    requestAnimationFrame: (fn: () => void) => ticks.push(fn),
    addEventListener: events.addEventListener.bind(events),
  }, true);
  const watch = (source: unknown) => events.dispatchEvent(
    new MessageEvent("message", { source, data: { kibo: "watch-slide" } }));
  watch(window);
  events.dispatchEvent(new Event("pointerdown"));
  expect(messages).toEqual([]);
  watch(parent);
  watch(parent);
  expect(ticks.length).toBe(0);
  root.textContent = "Slide";
  await waitFor(() => expect(ticks.length).toBe(1));
  ticks.shift()!();
  expect(messages).toEqual([]);
  ticks.shift()!();
  expect(messages).toEqual([{ kibo: "slide-ready" }]);
  events.dispatchEvent(new Event("pointermove"));
  events.dispatchEvent(new Event("pointermove"));
  events.dispatchEvent(new Event("pointerdown"));
  expect(messages.slice(1)).toEqual([{ kibo: "slide-pointer" }, { kibo: "slide-pointer" }]);
});

test("a slide forwards navigation keys, leaving fields and shortcuts alone", () => {
  const { frame, messages } = mount(true);
  frame.querySelector("span")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  const key = (key: string, extra = {}) => new KeyboardEvent("keydown", {
    key, bubbles: true, cancelable: true, ...extra,
  });
  frame.querySelector("input")!.dispatchEvent(key("ArrowLeft"));
  frame.querySelector("button")!.dispatchEvent(key(" "));
  for (const modifier of ["metaKey", "altKey", "ctrlKey", "shiftKey"]) {
    frame.dispatchEvent(key("ArrowRight", { [modifier]: true }));
  }
  const handled = key("Escape");
  handled.preventDefault();
  frame.dispatchEvent(handled);
  frame.dispatchEvent(key("Enter"));
  const keys = ["ArrowLeft", "ArrowRight", " "];
  for (const name of keys) {
    const event = key(name);
    frame.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  }
  expect(messages).toEqual(keys.map(key => ({ kibo: "slide-key", key })));
});

test("Escape exits either kind of frame unless the pointer or a control consumed it", () => {
  for (const deck of [true, false]) {
    const { frame, messages } = mount(deck);
    const escape = () => new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    const taken = escape();
    taken.preventDefault();
    frame.dispatchEvent(taken);
    const exit = escape();
    frame.querySelector("input")!.dispatchEvent(exit);
    expect(exit.defaultPrevented).toBe(true);
    expect(messages).toEqual([{ kibo: "frame-escape" }]);
  }
});

test("canvas comments follow the target, survive remount and stop reporting when cleared", () => {
  const events = document.createElement("section");
  let locations: { number: number; x: number; y: number }[] = [];
  let reports = 0;
  const parent = { postMessage: (data: { kibo: string; items: typeof locations }) => {
    expect(data.kibo).toBe("marker-positions");
    locations = data.items;
    reports++;
  } } as unknown as Window;
  let paint = () => {};
  let cancelled = 0;
  connectFrame({
    document, parent, innerWidth: 390, innerHeight: 844,
    addEventListener: events.addEventListener.bind(events),
    requestAnimationFrame: (fn: () => void) => { paint = fn; return 3; },
    cancelAnimationFrame: (id: number) => { cancelled = id; },
  }, false);
  const items = [1, 2].map(number => ({ number, selector: "#buy" }));
  const sync = (source: Window | null, list = items) => events.dispatchEvent(
    new MessageEvent("message", { source, data: { kibo: "markers", items: list } }));
  const target = document.createElement("button");
  target.id = "buy";
  let top = 100;
  let rect: DOMRect | undefined;
  target.getBoundingClientRect = () => rect ?? new DOMRect(30, top, 150, 40);
  try {
    sync(null);
    expect(reports).toBe(0);
    sync(parent);
    expect(locations).toEqual([]);
    document.body.appendChild(target);
    paint();
    expect(locations).toEqual([{ number: 1, x: 152, y: 88 }, { number: 2, x: 120, y: 88 }]);
    paint();
    expect(reports).toBe(2);
    top = 40;
    paint();
    expect(locations[0].y).toBe(28);
    top = -90;
    paint();
    expect(locations).toEqual([]);
    rect = new DOMRect(8, 50, 20, 20);
    paint();
    expect(locations.map(el => el.x)).toEqual([34, 2]);
    rect = new DOMRect(8, 50, 0, 0);
    paint();
    expect(locations).toEqual([]);
    rect = new DOMRect(0, 0, 0, 0);
    paint();
    expect(locations).toEqual([]);
    sync(parent, []);
    expect(cancelled).toBe(3);
  } finally {
    sync(parent, []);
    target.remove();
  }
});

test("canvas comments read the nearest JSX source and the actual click from the injected pointer", async () => {
  const script = await Bun.file(import.meta.dir + "/../../src-tauri/src/infra/prototype/prototype_pointer.js").text();
  const messages: unknown[] = [];
  const parent = { postMessage: (data: unknown) => messages.push(data) };
  const page = document.createElement("section");
  page.innerHTML = '<button data-kibo-src="components/nav.jsx:4:5"><span>Buy</span></button>';
  const icon = page.querySelector("span")!;
  // Run the same classic script as the protocol, with listeners scoped to this page.
  new Function("parent", "addEventListener", "removeEventListener", script)(
    parent, page.addEventListener.bind(page), page.removeEventListener.bind(page));
  const arm = (source: unknown) => page.dispatchEvent(new MessageEvent("message", { source, data: { kibo: "pick" } }));
  const click = () => icon.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, clientX: 120, clientY: 75 }));
  arm(null);
  expect(click()).toBe(true);
  arm(parent);
  const box = document.documentElement.lastElementChild as HTMLElement;
  icon.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
  icon.dispatchEvent(new MouseEvent("mouseout", { bubbles: true }));
  expect(box.hidden).toBe(true);
  icon.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
  expect(box.hidden).toBe(false);
  icon.dispatchEvent(new Event("scroll"));
  expect(box.hidden).toBe(true);
  expect(click()).toBe(false);
  expect(click()).toBe(true);
  expect(messages).toEqual([{
    kibo: "picked", source: "components/nav.jsx:4:5", x: 120, y: 75,
    selector: "section > button > span", html: "<span>Buy</span>", text: "Buy",
  }]);
});

test("web height waits for React, styles and images, then stops measuring before the host resizes", async () => {
  const events = document.createElement("section");
  const messages: unknown[] = [];
  const parent = { postMessage: (data: unknown) => messages.push(data) };
  const root = document.createElement("div");
  let height = 900;
  const ticks: (() => Promise<void>)[] = [];
  connectFrame({
    parent, innerHeight: 900, MutationObserver, setTimeout, clearTimeout,
    document: { getElementById: () => root, body: { scrollHeight: 900 }, documentElement: { get scrollHeight() { return height; } } },
    requestAnimationFrame: (fn: () => Promise<void>) => ticks.push(fn),
    addEventListener: events.addEventListener.bind(events),
  }, false);
  const measure = (source: unknown) => events.dispatchEvent(
    new MessageEvent("message", { source, data: { kibo: "measure-web" } }));
  root.textContent = "Intro";
  measure(window);
  expect(ticks.length).toBe(0);
  root.textContent = "";
  measure(parent);
  measure(parent);
  expect(ticks.length).toBe(0);
  root.textContent = "Intro";
  await waitFor(() => expect(ticks.length).toBe(1));
  ticks.shift()!();
  await ticks.shift()!();
  expect(messages).toEqual([]);
  const image = document.createElement("img");
  image.loading = "lazy";
  image.decode = async () => { height = 2400; };
  root.appendChild(image);
  await waitFor(() => expect(ticks.length).toBe(1));
  ticks.shift()!();
  await ticks.shift()!();
  expect(image.loading).toBe("eager");
  expect(messages).toEqual([{ kibo: "web-height", height: 2400 }]);
  root.textContent = "More";
  await new Promise(resolve => setTimeout(resolve, 10));
  expect(ticks.length).toBe(0);
});

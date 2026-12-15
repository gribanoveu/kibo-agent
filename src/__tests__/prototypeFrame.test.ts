import { expect, test } from "bun:test";
import { connectFrame } from "../../src-tauri/src/infra/prototype_frame.js";

function mount(deck: boolean) {
  const frame = document.createElement("section");
  const messages: unknown[] = [];
  const report = connectFrame({
    addEventListener: frame.addEventListener.bind(frame),
    parent: { postMessage: (data: unknown) => messages.push(data) },
  }, deck);
  frame.innerHTML = '<button data-goto="cart"><span>Go</span></button><input>';
  return { frame, messages, report };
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

test("canvas comments follow the target, survive remount and remove badges on send", () => {
  const events = document.createElement("section");
  const parent = window;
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
  const badges = () => [...document.documentElement.querySelectorAll<HTMLElement>(":scope > span[aria-hidden]")];
  const target = document.createElement("button");
  target.id = "buy";
  let top = 100;
  target.getBoundingClientRect = () => new DOMRect(30, top, 150, 40);
  try {
    sync(null);
    expect(badges()).toHaveLength(0);
    sync(parent);
    expect(badges().map(el => el.textContent)).toEqual(["1", "2"]);
    expect(badges()[0].style.display).toBe("none");
    document.body.appendChild(target);
    paint();
    expect(badges()[0].style.display).toBe("block");
    expect(badges().map(el => el.style.left)).toEqual(["152px", "120px"]);
    expect(badges()[0].style.top).toBe("88px");
    top = 40;
    paint();
    expect(badges()[0].style.top).toBe("28px");
    top = -90;
    paint();
    expect(badges()[0].style.display).toBe("none");
    sync(parent, []);
    expect(badges()).toHaveLength(0);
    expect(cancelled).toBe(3);
  } finally {
    sync(parent, []);
    target.remove();
  }
});

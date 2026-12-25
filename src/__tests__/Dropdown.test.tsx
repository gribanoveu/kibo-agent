// Guards the dropdown contract from AGENTS.md: the app draws its own menus
// (trigger button + role="listbox"), and they close on an outside pointerdown
// or Escape. Those two dismissals live in a `useEffect` that only runs while
// the menu is open — easy to break silently, since the menu still opens.
import { test, expect } from "bun:test";
import { fireEvent, render, screen } from "@testing-library/react";
import { Dropdown } from "../components/ui/Dropdown";

const OPTIONS = [{ value: "main" }, { value: "fix/npe-tax-calc", hint: "current" }];

function open() {
  const picked: string[] = [];
  render(<Dropdown label="branch" options={OPTIONS} value="main" onPick={(v) => picked.push(v)} />);
  fireEvent.click(screen.getByRole("button", { name: /branch/ }));
  return picked;
}

test("opens a listbox rather than a native select", () => {
  open();
  expect(screen.getByRole("listbox")).toBeTruthy();
  expect(screen.getAllByRole("option")).toHaveLength(2);
  expect(document.querySelector("select")).toBeNull();
});

test("picking an option reports it and closes the menu", () => {
  const picked = open();
  fireEvent.click(screen.getByRole("option", { name: /fix\/npe-tax-calc/ }));
  expect(picked).toEqual(["fix/npe-tax-calc"]);
  expect(screen.queryByRole("listbox")).toBeNull();
});

test("closes on an outside pointerdown", () => {
  open();
  fireEvent.pointerDown(document.body);
  expect(screen.queryByRole("listbox")).toBeNull();
});

test("an option's badge is drawn beside it, and only where it is given", () => {
  render(<Dropdown label="mode" options={[{ value: "auto", badge: "Recommended" }, { value: "ask" }]} value="ask" onPick={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: /mode/ }));
  expect(screen.getByRole("option", { name: /auto/ }).querySelector(".dropdown-item-badge")?.textContent).toBe("Recommended");
  expect(screen.getByRole("option", { name: /ask/ }).querySelector(".dropdown-item-badge")).toBeNull();
});

// The menu is drawn in the viewport, outside the element its trigger sits in,
// but a press in it is a press on that element's control. A panel or dialog that
// closes itself on a press outside it must not close on the option — it would
// take the option with it before the click landed.
test("a press in the menu is not a press outside what opened it", () => {
  const outside: string[] = [];
  const onDown = () => outside.push("outside");
  document.addEventListener("pointerdown", onDown);
  try {
    const picked = open();
    const option = screen.getByRole("option", { name: /fix\/npe-tax-calc/ });
    fireEvent.pointerDown(option);
    fireEvent.click(option);
    expect(outside).toEqual([]);
    expect(picked).toEqual(["fix/npe-tax-calc"]);
  } finally {
    document.removeEventListener("pointerdown", onDown);
  }
});

test("closes on Escape", () => {
  open();
  fireEvent.keyDown(document, { code: "Escape", key: "Escape" });
  expect(screen.queryByRole("listbox")).toBeNull();
});

test("tells when it closes, by a pick or a dismissal alike, and not before it opens", () => {
  const told: string[] = [];
  render(<Dropdown label="branch" options={OPTIONS} value="main" onPick={() => {}} onOpen={() => told.push("open")} onClose={() => told.push("close")} />);
  expect(told).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: /branch/ }));
  expect(told).toEqual(["open"]);
  fireEvent.keyDown(document, { code: "Escape", key: "Escape" });
  expect(told).toEqual(["open", "close"]);
  fireEvent.click(screen.getByRole("button", { name: /branch/ }));
  fireEvent.click(screen.getByRole("option", { name: /fix\/npe-tax-calc/ }));
  expect(told).toEqual(["open", "close", "open", "close"]);
});

// A mark before the label, as the app's own menus carry; and an option at the edge
// of what it belongs to stays in place, unpickable, its hint saying why.
test("an option's icon is drawn before its label, and a disabled one cannot be picked", () => {
  const picked: string[] = [];
  render(
    <Dropdown
      label="branch"
      options={[{ value: "up", label: "Move up", icon: <svg data-icon /> }, { value: "down", disabled: true, hint: "Already last" }]}
      value=""
      onPick={(v) => picked.push(v)}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: /branch/ }));
  const up = screen.getByRole("option", { name: "Move up" });
  expect(up.querySelector(".dropdown-item-icon svg")).toBeTruthy();
  fireEvent.click(screen.getByRole("option", { name: /Already last/ }));
  expect(picked).toEqual([]);
  expect(screen.getByRole("listbox")).toBeTruthy();
});

// A row's own button does something to the option rather than picking it; an
// unavailable one stays where it is, with a tooltip saying why.
test("a row's action runs without picking, and an unavailable one does nothing", () => {
  const picked: string[] = [];
  const ran: string[] = [];
  const action = (value: string, unavailable = false) => ({
    icon: "x",
    title: `remove ${value}`,
    unavailable,
    onRun: () => ran.push(value),
  });
  render(
    <Dropdown
      label="folder"
      options={[
        { value: "a", action: action("a") },
        { value: "b", action: action("b", true) },
        { value: "c" },
      ]}
      value="b"
      onPick={(v) => picked.push(v)}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: /folder/ }));
  expect(screen.getAllByRole("option")).toHaveLength(3);

  const unavailable = screen.getByRole("button", { name: "remove b" });
  expect(unavailable.getAttribute("aria-disabled")).toBe("true");
  expect(unavailable.hasAttribute("disabled")).toBe(false);
  fireEvent.click(unavailable);
  expect(ran).toEqual([]);
  expect(screen.getByRole("listbox")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "remove a" }));
  expect(ran).toEqual(["a"]);
  expect(picked).toEqual([]);
  expect(screen.queryByRole("listbox")).toBeNull();
});

// A row under the options does something to the list rather than picking from
// it, and closes the menu it was run from. As a sheet's opener it says so, or
// the sheet already open would close on the press before its click landed.
test("a footer row runs without picking, and closes the menu", () => {
  const picked: string[] = [];
  const ran: string[] = [];
  render(
    <Dropdown
      label="environment"
      options={OPTIONS}
      value="main"
      onPick={(v) => picked.push(v)}
      footer={{ icon: "x", label: "New environment", opensSheet: true, onRun: () => ran.push("new") }}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: /environment/ }));
  const row = screen.getByRole("button", { name: /New environment/ });
  expect(row.getAttribute("data-sheet-opener")).toBe("true");
  fireEvent.click(row);
  expect(ran).toEqual(["new"]);
  expect(picked).toEqual([]);
  expect(screen.queryByRole("listbox")).toBeNull();
});

test("a typed value is picked on Enter, and an empty box picks nothing", () => {
  const typed: string[] = [];
  render(
    <Dropdown
      label="namespace"
      options={[]}
      value=""
      onPick={() => {}}
      custom={{ placeholder: "Another namespace", onEnter: (v) => typed.push(v) }}
      note="The cluster did not list its namespaces"
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: /namespace/ }));
  expect(screen.getByText("The cluster did not list its namespaces")).toBeTruthy();
  const box = screen.getByLabelText("Another namespace") as HTMLInputElement;
  fireEvent.keyDown(box, { code: "Enter", key: "Enter" });
  expect(typed).toEqual([]);
  box.value = "  orders ";
  fireEvent.keyDown(box, { code: "Enter", key: "Enter" });
  expect(typed).toEqual(["orders"]);
  expect(screen.queryByRole("listbox")).toBeNull();
});

test("typing in the box narrows the options, and says when nothing matches", () => {
  render(
    <Dropdown
      label="namespace"
      options={[{ value: "orders" }, { value: "payments" }, { value: "orders-archive" }]}
      value="orders"
      onPick={() => {}}
      custom={{ placeholder: "Another namespace", onEnter: () => {} }}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: /namespace/ }));
  const names = () => screen.queryAllByRole("option").map((option) => option.querySelector(".dropdown-item-label")?.textContent);
  expect(names()).toEqual(["orders", "payments", "orders-archive"]);

  fireEvent.change(screen.getByLabelText("Another namespace"), { target: { value: "ARCH" } });
  expect(names()).toEqual(["orders-archive"]);

  fireEvent.change(screen.getByLabelText("Another namespace"), { target: { value: "zzz" } });
  expect(names()).toEqual([]);
  expect(screen.getByText("Nothing matches “zzz”")).toBeTruthy();

  // The box emptied, the whole list is back.
  fireEvent.change(screen.getByLabelText("Another namespace"), { target: { value: "" } });
  expect(names()).toEqual(["orders", "payments", "orders-archive"]);
});

test("a locked one does not open", () => {
  render(<Dropdown label="role" options={OPTIONS} value="main" onPick={() => {}} locked />);
  fireEvent.click(screen.getByRole("button", { name: /role/ }));
  expect(screen.queryByRole("listbox")).toBeNull();
});

// A long list is read by what its entries belong to — a provider's models:
// its name once over the first of them, not on every row. Filtering the list
// says it again wherever the gap leaves a group's start.
test("a group's name is said once, over the first of its options", () => {
  render(
    <Dropdown
      label="model"
      options={[
        { value: "opus", group: "OpenRouter" },
        { value: "sonnet", group: "OpenRouter" },
        { value: "qwen", group: "local" },
      ]}
      value="opus"
      onPick={() => {}}
      custom={{ placeholder: "Another model", onEnter: () => {} }}
    />,
  );
  const groups = () => [...document.querySelectorAll(".dropdown-group")].map((el) => el.textContent);
  fireEvent.click(screen.getByRole("button", { name: /model/ }));
  expect(groups()).toEqual(["OpenRouter", "local"]);

  // Narrowed to the second group alone, its name comes with it.
  fireEvent.change(screen.getByLabelText("Another model"), { target: { value: "qw" } });
  expect(groups()).toEqual(["local"]);
  expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["qwen"]);
});

// A sidebar row's menu is a level of its own: beside the row, its first option
// level with it — and on the other side when the window has no room on the right.
test("a menu asked beside opens next to its row, and flips when there is no room", () => {
  const rect = { left: 10, top: 100, width: 220, height: 34 };
  // Patched on `Element.prototype` and put back by its own descriptor, so no
  // own property is left on a subclass for the tests after this one.
  const anchor = Object.getOwnPropertyDescriptor(Element.prototype, "getBoundingClientRect")!;
  Element.prototype.getBoundingClientRect = function (this: Element) {
    const el = this as HTMLElement;
    if (el.classList?.contains("dropdown-menu")) return new DOMRect(0, 0, 200, 90);
    if (el.classList?.contains("dropdown-wrap")) return new DOMRect(rect.left, rect.top, rect.width, rect.height);
    return anchor.value!.call(this);
  };
  try {
    render(<Dropdown label="Tools" row beside options={[{ value: "http", label: "API" }]} value="" onPick={() => {}} />);
    // The chevron points at the side the menu opens on.
    expect(screen.getByRole("button", { name: "Tools" }).querySelector(".chip-chev.side")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Tools" }));
    expect(screen.getByRole("listbox").style.left).toBe("236px");
    expect(screen.getByRole("listbox").style.top).toBe("96px");

    fireEvent.keyDown(document, { code: "Escape", key: "Escape" });
    rect.left = 900;
    fireEvent.click(screen.getByRole("button", { name: "Tools" }));
    expect(screen.getByRole("listbox").style.left).toBe("694px");
  } finally {
    Object.defineProperty(Element.prototype, "getBoundingClientRect", anchor);
  }
});

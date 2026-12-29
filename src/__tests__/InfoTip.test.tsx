import { describe, expect, test } from "bun:test";
import { fireEvent, render, screen } from "@testing-library/react";
import { InfoTip } from "../components/ui/InfoTip";

// The reusable info icon: hover or focus shows the tooltip, a click pins it,
// Escape or a click outside closes it — the app's own, not the platform's.

const tip = () => render(<InfoTip text="What the number means." />);
const button = () => screen.getByRole("button", { name: "More info" });
const shown = () => screen.queryByRole("tooltip");

describe("InfoTip", () => {
  test("nothing until asked; hover shows it, leaving hides it", () => {
    tip();
    expect(shown()).toBeNull();
    fireEvent.pointerEnter(button());
    expect(shown()?.textContent).toBe("What the number means.");
    fireEvent.pointerLeave(button());
    expect(shown()).toBeNull();
  });

  test("focus shows it, blur hides it", () => {
    tip();
    fireEvent.focus(button());
    expect(shown()).toBeTruthy();
    fireEvent.blur(button());
    expect(shown()).toBeNull();
  });

  test("a click pins it open past the pointer leaving; another click closes it", () => {
    tip();
    fireEvent.click(button());
    fireEvent.pointerLeave(button());
    expect(shown()).toBeTruthy();
    fireEvent.click(button());
    expect(shown()).toBeNull();
  });

  test("Escape closes the pinned one", () => {
    tip();
    fireEvent.click(button());
    fireEvent.keyDown(document, { key: "Escape", code: "Escape" });
    expect(shown()).toBeNull();
  });

  /// A dialog the icon sits in takes only the Escape the tip did not use: as a menu
  /// in a dialog does, closing the tip marks the key handled. The dialog's own listener
  /// is on `document` already when the tip pins itself, and it is a bubbling one — so the
  /// tip's has to be in the capture phase, or the dialog sees `defaultPrevented` still
  /// false and closes together with the tip.
  test("the Escape that closes it is marked handled, so a dialog over it stays open", () => {
    const closed: string[] = [];
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) closed.push("dialog");
    };
    document.addEventListener("keydown", onKey);
    try {
      tip();
      fireEvent.click(button());
      // From something inside, as a key really comes: at `document` itself the two
      // listeners would be the node's own and run in the order they were added.
      fireEvent.keyDown(button(), { key: "Escape", code: "Escape" });
    } finally {
      document.removeEventListener("keydown", onKey);
    }
    expect(shown()).toBeNull();
    expect(closed).toEqual([]);
  });

  /// A mouse click focuses the button before it clicks: the focus's show
  /// must not keep the tooltip open past the closing click or Escape.
  test("focused by the click itself, a second click and Escape still close it", () => {
    tip();
    fireEvent.focus(button());
    fireEvent.click(button());
    expect(shown()).toBeTruthy();
    fireEvent.click(button());
    expect(shown()).toBeNull();
    // Hovering over the pinned one: Escape lets go of both shows.
    fireEvent.click(button());
    fireEvent.pointerEnter(button());
    fireEvent.keyDown(document, { key: "Escape", code: "Escape" });
    expect(shown()).toBeNull();
    // And a click outside, with the hover's show still on.
    fireEvent.click(button());
    fireEvent.pointerEnter(button());
    fireEvent.pointerDown(document.body);
    expect(shown()).toBeNull();
  });

  test("a click outside closes the pinned one; a click on the icon does not", () => {
    tip();
    fireEvent.click(button());
    fireEvent.pointerDown(button());
    expect(shown()).toBeTruthy();
    fireEvent.pointerDown(document.body);
    expect(shown()).toBeNull();
  });

  test("a tooltip is kept inside the window, whatever its icon's place", () => {
    // happy-dom lays nothing out: the icon has no box, so the tip centred on it
    // falls off the left edge — and the window's margin is what holds it in.
    render(<InfoTip text="What the number means." />);
    fireEvent.pointerEnter(button());
    expect(shown()!.style.left).toBe("8px");
  });

  test("under the icon when asked to, and over it otherwise", () => {
    const anchor = Object.getOwnPropertyDescriptor(Element.prototype, "getBoundingClientRect")!;
    Element.prototype.getBoundingClientRect = function (this: Element) {
      const box = this.classList.contains("info-tip-btn")
        ? { top: 300, bottom: 316, left: 500, right: 516 }
        : { top: 0, bottom: 0, left: 0, right: 0 };
      return { ...box, width: box.right - box.left, height: box.bottom - box.top, x: box.left, y: box.top, toJSON: () => ({}) } as DOMRect;
    };
    try {
      const over = render(<InfoTip text="Over it." />);
      fireEvent.pointerEnter(button());
      expect(shown()!.style.top).toBe("294px");
      over.unmount();

      render(<InfoTip below text="Under it." />);
      fireEvent.pointerEnter(button());
      expect(shown()!.style.top).toBe("322px");
    } finally {
      Object.defineProperty(Element.prototype, "getBoundingClientRect", anchor);
    }
  });
});

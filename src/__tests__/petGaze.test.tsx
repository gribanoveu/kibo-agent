import { beforeEach, describe, expect, test } from "bun:test";
import { act, render } from "@testing-library/react";
import { caretAlong, gaze, gazeAt, REST, restGaze, useGaze, watchCaret } from "../lib/petGaze";

beforeEach(() => restGaze());

/** A message box in the page, `width` wide, as the caret watcher sees it. */
const box = (width = 220) => {
  const field = document.createElement("textarea");
  document.body.append(field);
  Object.defineProperty(field, "clientWidth", { value: width, configurable: true });
  return field;
};

describe("where the pet looks", () => {
  test("the face slides a third of the reach each way with the caret, and looks down into the box", () => {
    expect(gazeAt(0)).toEqual({ x: -3, y: 3 });
    expect(gazeAt(0.5)).toEqual({ x: 0, y: 3 });
    expect(gazeAt(1)).toEqual({ x: 3, y: 3 });
    // Past either edge it stops there.
    expect(gazeAt(-1)).toEqual({ x: -3, y: 3 });
    expect(gazeAt(2)).toEqual({ x: 3, y: 3 });
  });

  test("the caret's place along the box is the text before it, over the room the text has", () => {
    const field = box(140);
    try {
      expect(caretAlong(field)).toBe(0);
      field.value = "12345678901234567890"; // 20 letters; no canvas to measure with, 7 a letter
      field.selectionStart = 20;
      expect(caretAlong(field)).toBe(1);
      // Halfway along the box.
      field.selectionStart = 10;
      expect(caretAlong(field)).toBeCloseTo(0.5, 5);
      // A box with no room to type in is its left edge, not a division by nothing.
      Object.defineProperty(field, "clientWidth", { value: 0, configurable: true });
      expect(caretAlong(field)).toBe(0);
    } finally {
      field.remove();
    }
  });

  test("a wrapped box counts the caret's own line, so the face does not run to the right edge", () => {
    const field = box(220);
    try {
      field.value = "a".repeat(100);
      // 220px at 7px a letter: 31 letters a line; the caret is the ninth letter of the second line.
      field.selectionStart = 40;
      expect(caretAlong(field)).toBeCloseTo((9 * 7) / 220, 5);
      // The first line still runs from its left edge towards its right.
      field.selectionStart = 10;
      expect(caretAlong(field)).toBeCloseTo((10 * 7) / 220, 5);
      // A newline starts the line over at the box's left edge.
      field.value = "first line\nab";
      field.selectionStart = field.value.length;
      expect(caretAlong(field)).toBeCloseTo(14 / 220, 5);
    } finally {
      field.remove();
    }
  });

  test("the face looks where the typing is while the box has focus, and rests when it is left", () => {
    const field = box();
    const stop = watchCaret(field, 5000);
    try {
      expect(gaze()).toEqual(REST);
      field.focus();
      field.dispatchEvent(new Event("focus"));
      // An empty box: the caret is at its left edge, and the face looks down at it.
      expect(gaze()).toEqual({ x: -3, y: 3 });
      field.value = "hello there friend";
      field.selectionStart = field.value.length;
      field.dispatchEvent(new Event("input"));
      expect(gaze().y).toBe(3);
      expect(gaze().x).toBeGreaterThan(-3);
      field.blur();
      field.dispatchEvent(new Event("blur"));
      expect(gaze()).toEqual(REST);
    } finally {
      stop();
      field.remove();
    }
  });

  test("a moment after the last key the face rests again", async () => {
    const field = box();
    const stop = watchCaret(field, 20);
    try {
      field.focus();
      field.dispatchEvent(new Event("keyup"));
      expect(gaze().y).toBe(3);
      await new Promise((resolve) => setTimeout(resolve, 80));
      expect(gaze()).toEqual(REST);
    } finally {
      stop();
      field.remove();
    }
  });

  test("the face as drawn moves with its gaze, and the cleanup puts it at rest", () => {
    function Face() {
      const at = useGaze();
      return <span>{`${at.x} ${at.y}`}</span>;
    }
    const { container } = render(<Face />);
    expect(container.textContent).toBe("0 0");
    const field = box();
    const stop = watchCaret(field, 5000);
    act(() => {
      field.focus();
      field.dispatchEvent(new Event("focus"));
    });
    expect(container.textContent).toBe("-3 3");
    act(() => stop());
    expect(container.textContent).toBe("0 0");
    field.remove();
  });
});

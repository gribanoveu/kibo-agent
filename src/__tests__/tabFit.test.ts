import { describe, expect, test } from "bun:test";
import { tabsThatFit } from "../lib/pages/http/tabFit";

// Ширины табов запроса, как они выходят в карточке на русском.
const widths = [80, 95, 95, 55, 65, 75, 34];
const gap = 2;
const menu = 26;
const whole = widths.reduce((sum, width) => sum + width, 0) + gap * (widths.length - 1);
const firstSix = whole - widths[6] - gap;

describe("what the tab row can keep", () => {
  test("every one of them, while its own width fits", () => {
    expect(tabsThatFit(widths, gap, menu, whole)).toBe(7);
    expect(tabsThatFit(widths, gap, menu, whole + 100)).toBe(7);
  });

  test("the menu takes its width from the room only once something is left out", () => {
    expect(tabsThatFit(widths, gap, menu, firstSix + gap + menu)).toBe(6);
    expect(tabsThatFit(widths, gap, menu, firstSix + gap + menu - 1)).toBe(5);
  });

  test("only the menu, when the room is barely its own", () => {
    expect(tabsThatFit(widths, gap, menu, menu)).toBe(0);
    expect(tabsThatFit(widths, gap, menu, 0)).toBe(0);
  });

  test("the last one fits where reserving the menu would have kept it out", () => {
    expect(tabsThatFit([150, 60], gap, menu, 212)).toBe(2);
    expect(tabsThatFit([150, 60], gap, menu, 211)).toBe(1);
  });
});

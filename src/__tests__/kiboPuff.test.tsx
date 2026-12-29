import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { render } from "@testing-library/react";
import { KiboPuff } from "../components/chat/thread/KiboPuff";

/** What `prefers-reduced-motion` answers in this test. */
let reduced = false;
const original = window.matchMedia;

beforeEach(() => {
  window.matchMedia = ((query: string) => ({
    matches: query.includes("prefers-reduced-motion") ? reduced : false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
});

afterEach(() => {
  window.matchMedia = original;
  reduced = false;
});

describe("Kibo at work", () => {
  test("the puff wobbles: a turn for each part of the artwork", () => {
    const { container } = render(<KiboPuff />);
    // The artwork's own: swell, lean, the body's shape, where the face is, and its blinks.
    expect(container.querySelectorAll("animateTransform").length).toBe(4);
    expect(container.querySelectorAll("animate").length).toBe(1);
    expect(container.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    expect(container.querySelector("path")?.getAttribute("fill")).toBe("url(#kibo-puff)");
    // Its colours are the theme's: the gradient's stops are the stylesheet's, from the accent on.
    expect(Array.from(container.querySelectorAll("stop")).map((stop) => stop.getAttribute("class"))).toEqual([
      "kibo-puff-top",
      "kibo-puff-mid",
      "kibo-puff-end",
    ]);
  });

  test("under reduced motion it is drawn still, the eyes where the animation would put them", () => {
    reduced = true;
    const { container } = render(<KiboPuff />);
    expect(container.querySelectorAll("animateTransform").length).toBe(0);
    expect(container.querySelectorAll("animate").length).toBe(0);
    // Still a puff: the body is drawn, and so are its two eyes, in place.
    expect(container.querySelector("path")?.getAttribute("d")).toBeTruthy();
    const eyes = container.querySelectorAll("rect");
    expect(eyes.length).toBe(2);
    expect(eyes[0].closest("g[transform='translate(20 22)']")).toBeTruthy();
  });
});

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { render } from "@testing-library/react";
import { KiboPuff } from "../components/KiboPuff";
import type { EyeId, PetLook } from "../lib/petConfig";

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
    // Its own gradient, one per instance: the body points at the gradient of its own svg.
    expect(container.querySelector("path")?.getAttribute("fill")).toBe(`url(#${container.querySelector("linearGradient")!.id})`);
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

/** A look with the parts not named left as the Original wears them. */
const look = (over: Partial<PetLook> = {}): PetLook => ({ palette: "sky", eyes: "classic", accessories: [], ...over });
/** The group the face is placed by — the one that looks at the caret. */
const gazeGroup = (container: HTMLElement) => container.querySelector("g[fill='#282d50']")!.parentElement!.parentElement!;

describe("Puff dressed", () => {
  test("it wears the palette's own three stops and keeps the puff's own sway", () => {
    const { container } = render(<KiboPuff look={look({ palette: "peach" })} />);
    expect(Array.from(container.querySelectorAll("stop")).map((stop) => stop.getAttribute("stop-color"))).toEqual(["#fff0b9", "#ffb8a5", "#f28ebc"]);
    // Swell, lean, the body's shape and the blinks; the face no longer hops — it looks.
    expect(container.querySelectorAll("animateTransform").length).toBe(3);
    expect(container.querySelectorAll("animate").length).toBe(1);
    expect(container.querySelectorAll("animateTransform[type='translate']").length).toBe(0);
  });

  test("each eye style draws the artwork's own eyes", () => {
    const drawn = (style: EyeId) => {
      const { container, unmount } = render(<KiboPuff look={look({ eyes: style })} />);
      const eyes = container.querySelector("g[fill='#282d50']")!;
      const seen = {
        rects: eyes.querySelectorAll("rect").length,
        paths: Array.from(eyes.querySelectorAll("path")).map((path) => path.getAttribute("d")),
        ellipses: eyes.querySelectorAll("ellipse").length,
        glints: eyes.querySelectorAll("circle[fill='white']").length,
        mirrored: Array.from(eyes.children).some((eye) => (eye.getAttribute("transform") ?? "").includes("scale(-1 1)")),
      };
      unmount();
      return seen;
    };
    expect(drawn("classic")).toEqual({ rects: 2, paths: [], ellipses: 0, glints: 0, mirrored: false });
    expect(drawn("happy").paths).toEqual(["M-2.7 1Q0 -4.8 2.7 1", "M-2.7 1Q0 -4.8 2.7 1"]);
    expect(drawn("shine")).toMatchObject({ ellipses: 2, glints: 4 });
    expect(drawn("playful")).toMatchObject({ paths: ["M-1.8 -2.6L1.7 0L-1.8 2.6", "M-1.8 -2.6L1.7 0L-1.8 2.6"], mirrored: true });
    // The wink keeps one eye open as Classic and shuts the other in Smile's arc, mirrored.
    expect(drawn("wink")).toMatchObject({ rects: 1, paths: ["M-2.7 1Q0 -4.8 2.7 1"], mirrored: true });
    expect(drawn("sleepy").paths).toEqual(["M-2.8 -0.8Q0 3.2 2.8 -0.8", "M-2.8 -0.8Q0 3.2 2.8 -0.8"]);
  });

  test("with glasses the eyes go to the artwork's second group and the frame is the palette's", () => {
    const { container } = render(<KiboPuff look={look({ palette: "peach", accessories: ["glasses"] })} />);
    const eyes = container.querySelector("g[fill='#282d50']")!;
    expect(Array.from(eyes.children).map((eye) => eye.getAttribute("transform"))).toEqual(["translate(-6 0) scale(0.82 0.82)", "translate(6 0) scale(0.82 0.82)"]);
    const frame = container.querySelector("g[fill='#fff']")!;
    expect(frame.getAttribute("stroke")).toBe("#733f57");
    expect(Array.from(frame.querySelectorAll("circle")).map((c) => c.getAttribute("cx"))).toEqual(["-6", "6"]);
    // The frame sits beside the eyes inside the face's own group, outside their blink.
    expect(frame.parentElement?.contains(eyes)).toBe(true);
    expect(frame.closest("g") === eyes.closest("g")).toBe(false);
  });

  test("an accessory on is drawn, and off is not", () => {
    const { container } = render(<KiboPuff look={look({ accessories: ["ears", "wings", "halo"] })} />);
    const fills = Array.from(container.querySelectorAll("path")).map((path) => path.getAttribute("fill"));
    // Ears: the palette's two lighter stops; wings: its deepest stop and the feather white.
    expect(fills.filter((fill) => fill === "#96d6ff")).toHaveLength(2);
    expect(fills.filter((fill) => fill === "#b3f3eb")).toHaveLength(2);
    expect(fills.filter((fill) => fill === "#ae98f9")).toHaveLength(2);
    expect(fills.filter((fill) => fill === "#fffaf1")).toHaveLength(2);
    expect(container.querySelectorAll("ellipse[stroke='#ffcb64']")).toHaveLength(1);
    const bare = render(<KiboPuff look={look()} />);
    expect(Array.from(bare.container.querySelectorAll("path")).filter((path) => path.getAttribute("fill") === "#96d6ff")).toEqual([]);
    expect(bare.container.querySelector("ellipse[stroke='#ffcb64']")).toBeNull();
    expect(bare.container.querySelector("g[fill='#fff']")).toBeNull();
  });

  test("the bow, the antenna and the flower are drawn with their own sways", () => {
    const { container } = render(<KiboPuff look={look({ palette: "sky", accessories: ["bow", "antenna", "flower"] })} />);
    // Swell, lean and blink; then the bow, the antenna and the flower, each on its own clock.
    expect(container.querySelectorAll("animateTransform").length).toBe(6);
    const durs = Array.from(container.querySelectorAll("animateTransform")).map((turn) => turn.getAttribute("dur"));
    expect(durs).toContain("4.2s");
    expect(durs).toContain("3.2s");
    expect(durs).toContain("3.8s");
    // The body, the bow's four wing paths, the antenna's stalk; the bow's knot and its glint, the antenna's ball and glint, the flower's five petals and heart.
    expect(container.querySelectorAll("path").length).toBe(6);
    expect(container.querySelectorAll("circle").length).toBe(10);
  });

  test("the sunset palette has its own three stops", () => {
    const { container } = render(<KiboPuff look={look({ palette: "sunset" })} />);
    expect(Array.from(container.querySelectorAll("stop")).map((stop) => stop.getAttribute("stop-color"))).toEqual(["#ffe7b8", "#ff9d7c", "#c95d8f"]);
  });

  test("the wardrobe wiggles on its own clocks inside the puff's sway", () => {
    const { container } = render(<KiboPuff look={look({ accessories: ["ears", "wings", "halo", "glasses"] })} />);
    // Swell, lean and blink; the ears two, the wings two, the halo one, the glasses' glint one.
    expect(container.querySelectorAll("animateTransform").length).toBe(9);
    const durs = Array.from(container.querySelectorAll("animateTransform")).map((turn) => turn.getAttribute("dur"));
    expect(durs).toContain("4.5s");
    expect(durs.filter((dur) => dur === "1.8s")).toHaveLength(2);
    expect(durs).toContain("2.4s");
  });

  test("a dressed puff has room for what it wears, a bare one keeps its box", () => {
    expect(render(<KiboPuff />).container.querySelector("svg")?.getAttribute("viewBox")).toBe("0 0 40 40");
    expect(render(<KiboPuff look={look({ accessories: ["wings"] })} />).container.querySelector("svg")?.getAttribute("viewBox")).toBe("-8 -12 56 56");
  });

  test("the face goes where the gaze says, sliding there on a CSS transform", () => {
    const { container } = render(<KiboPuff look={look()} gaze={{ x: 2.5, y: 3 }} />);
    const face = gazeGroup(container);
    expect(face.getAttribute("style")).toContain("translate(22.5px, 25px)");
    expect(face.getAttribute("style")).toContain("transition: transform .23s ease");
    // Watching nothing, the face is at rest.
    const rest = render(<KiboPuff look={look()} />);
    expect(gazeGroup(rest.container).getAttribute("style")).toContain("translate(20px, 22px)");
  });

  test("under reduced motion the dressed puff stands still, wardrobe on and no slide", () => {
    reduced = true;
    const { container } = render(<KiboPuff look={look({ accessories: ["ears", "glasses"] })} gaze={{ x: 2.5, y: 3 }} />);
    expect(container.querySelectorAll("animateTransform").length).toBe(0);
    expect(container.querySelectorAll("animate").length).toBe(0);
    expect(container.querySelector("g[fill='#fff']")).toBeTruthy();
    expect(Array.from(container.querySelectorAll("path")).some((path) => path.getAttribute("fill") === "#96d6ff")).toBe(true);
    expect(gazeGroup(container).getAttribute("style")).toContain("translate(22.5px, 25px)");
    expect(gazeGroup(container).getAttribute("style")).not.toContain("transition");
  });

  test("two puffs on one screen keep their own gradients", () => {
    const { container } = render(
      <>
        <KiboPuff look={look({ palette: "honey" })} />
        <KiboPuff />
      </>,
    );
    const ids = Array.from(container.querySelectorAll("linearGradient")).map((gradient) => gradient.id);
    expect(new Set(ids).size).toBe(2);
    for (const svg of Array.from(container.querySelectorAll("svg"))) {
      expect(svg.querySelector("path")?.getAttribute("fill")).toBe(`url(#${svg.querySelector("linearGradient")!.id})`);
    }
  });
});

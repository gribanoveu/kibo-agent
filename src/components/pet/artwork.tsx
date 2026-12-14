/**
 * Puff's wardrobe as the artwork draws it (`kibo-eyes.zip` and `kibo-eyes.html`,
 * 2026-12-14): the palettes' stops, the eyes, the accessories with their own
 * wiggles. Drawing is `KiboPuff`'s; the twelve-second sway there is the puff's
 * own, not the mockup's bob.
 */
import type { ReactNode } from "react";
import type { EyeId, PaletteId } from "../../lib/petConfig";

/** Each palette's three gradient stops, top to bottom. */
export const PALETTE_STOPS: Record<PaletteId, readonly [string, string, string]> = {
  sky: ["#b3f3eb", "#96d6ff", "#ae98f9"],
  peach: ["#fff0b9", "#ffb8a5", "#f28ebc"],
  honey: ["#ffedb3", "#ffc76e", "#f68e64"],
  lilac: ["#ffe2fa", "#d5b6ff", "#9181ec"],
  mint: ["#f1ffb7", "#8ce9c7", "#5bbac4"],
  sunset: ["#ffe7b8", "#ff9d7c", "#c95d8f"],
  night: ["#c7d4ff", "#8a97f5", "#3f3a8f"],
  cherry: ["#ffe0e6", "#ff8fa3", "#b83a5e"],
};

/** The glasses' frame: darkened from each palette's own colour, as the artwork tints it. */
export const GLASSES_STROKE: Record<PaletteId, string> = {
  sky: "#38426b",
  peach: "#733f57",
  honey: "#784638",
  lilac: "#50437a",
  mint: "#215868",
  sunset: "#7a3a52",
  night: "#2c2c6b",
  cherry: "#6e2740",
};

/** One eye's shape, on the eye's own origin; `Eyes` places the pair. */
const EYE_SHAPES: Record<EyeId, ReactNode> = {
  classic: <rect x="-2.1" y="-3.6" width="4.2" height="7.2" rx="2.1" />,
  happy: <path d="M-2.7 1Q0 -4.8 2.7 1" fill="none" stroke="#282d50" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" />,
  shine: (
    <>
      <ellipse rx="3.3" ry="3.8" />
      <circle cx="-1" cy="-1.4" r="1.1" fill="white" />
      <circle cx="1" cy="1" r=".55" fill="white" />
    </>
  ),
  sleepy: <path d="M-2.8 -0.8Q0 3.2 2.8 -0.8" fill="none" stroke="#282d50" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" />,
  playful: <path d="M-1.8 -2.6L1.7 0L-1.8 2.6" fill="none" stroke="#282d50" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" />,
  angry: <path d="M-2.6 -1.8L2.2 1.6" fill="none" stroke="#282d50" strokeWidth="2.2" strokeLinecap="round" />,
  wow: (
    <>
      <circle r="3.4" />
      <circle cx="-1.1" cy="-1.4" r="1.2" fill="white" />
    </>
  ),
};

/**
 * The eyes of one style, at the face's origin (0 0 is between them). Wearing
 * the glasses draws the artwork's second group — closer (±6, not ±5) and
 * smaller (0.82) — so the lenses hold them.
 */
export function Eyes({ style, glasses }: { style: EyeId; glasses: boolean }) {
  const dx = glasses ? 6 : 5;
  const s = glasses ? 0.82 : 1;
  const eye = (x: number, mirror: boolean) => (
    <g transform={`translate(${x} 0) scale(${mirror ? -s : s} ${s})`}>{EYE_SHAPES[style]}</g>
  );
  return (
    <g fill="#282d50">
      {eye(-dx, false)}
      {eye(dx, style === "playful" || style === "angry")}
    </g>
  );
}

/** One eased segment between every two key times — the artwork's own curve. */
const splines = (segments: number) => Array.from({ length: segments }, () => ".4 0 .6 1").join(";");

/** A sway of the artwork's: a `transform` over `values`, eased. */
const wiggle = (type: "rotate" | "translate", dur: string, values: string, keyTimes: string, segments: number) => ({
  type,
  dur,
  values,
  calcMode: "spline",
  keyTimes,
  keySplines: splines(segments),
});

const EAR = {
  values: "0 30 13;0 30 13;0 30 13;13 30 13;0 30 13;0 30 13;0 30 13",
  keyTimes: "0.0;0.16667;0.33333;0.5;0.66667;0.83333;1.0",
  segments: 6,
};
const WING = { values: "3 31 25;-19 31 25;3 31 25", keyTimes: "0.0;0.5;1.0", segments: 2 };
const HALO = { values: "0 0;0 -1.6;0 0", keyTimes: "0.0;0.5;1.0", segments: 2 };
const GLINT = { values: "0 0;0 0;1 -.6;0 0;0 0", keyTimes: "0.0;0.25;0.5;0.75;1.0", segments: 4 };

/** Ears: the palette's two lighter stops, each ear on its own clock, the second mirrored over the puff's middle. */
export function Ears({ stops, moving }: { stops: readonly [string, string, string]; moving: boolean }) {
  return (
    <>
      {(["3.6s", "4.5s"] as const).map((dur, side) => (
        <g key={dur} transform={side ? "translate(40 0) scale(-1 1)" : undefined}>
          <g>
            {moving && <animateTransform attributeName="transform" repeatCount="indefinite" {...wiggle("rotate", dur, EAR.values, EAR.keyTimes, EAR.segments)} />}
            <path fill={stops[1]} d="M24 10Q38 -6 33 18Z" />
            <path fill={stops[0]} d="M28 10Q34 3 32 13Z" />
          </g>
        </g>
      ))}
    </>
  );
}

/** Wings: the palette's deepest stop and the feather white, a wing a side beating together. */
export function Wings({ stops, moving }: { stops: readonly [string, string, string]; moving: boolean }) {
  return (
    <>
      {[0, 1].map((side) => (
        <g key={side} transform={side ? "translate(40 0) scale(-1 1)" : undefined}>
          <g>
            {moving && <animateTransform attributeName="transform" repeatCount="indefinite" {...wiggle("rotate", "1.8s", WING.values, WING.keyTimes, WING.segments)} />}
            <path fill={stops[2]} d="M30 22C36 22 45 11 45 18Q45 21 43 23Q46 27 41 29Q41 35 31 31Z" />
            <path fill="#fffaf1" d="M30 21C37 21 46 10 45 18Q44 22 39 24Q46 20 44 25Q43 28 37 28Q43 28 39 31Q35 33 30 29Z" />
          </g>
        </g>
      ))}
    </>
  );
}

/** Halo: a golden ring floating over the head, a little up and back. */
export function Halo({ moving }: { moving: boolean }) {
  return (
    <g>
      {moving && <animateTransform attributeName="transform" repeatCount="indefinite" {...wiggle("translate", "2.4s", HALO.values, HALO.keyTimes, HALO.segments)} />}
      <ellipse cy="0" cx="20" rx="9" ry="2.1" fill="none" stroke="#ffcb64" strokeWidth="1.8" />
      <path stroke="#fff5c3" strokeLinecap="round" d="M13 -1.3L17 -2" />
    </g>
  );
}

/** The frame and its glint, at the face's origin: the lenses are a white wash over the eyes, the stroke the palette's. */
export function Glasses({ stroke, moving }: { stroke: string; moving: boolean }) {
  return (
    <>
      <g fill="#fff" fillOpacity=".09" stroke={stroke} strokeWidth="1.2">
        <circle cx="-6" cy="0" r="5.55" />
        <circle cx="6" cy="0" r="5.55" />
        <path d="M-1 0Q0 -1 1 0" />
      </g>
      <g>
        {moving && <animateTransform attributeName="transform" repeatCount="indefinite" {...wiggle("translate", "3.6s", GLINT.values, GLINT.keyTimes, GLINT.segments)} />}
        <path stroke="white" strokeLinecap="round" d="M-9.3 -1.5l1 -1M2.7 -1.5l1 -1" />
      </g>
    </>
  );
}

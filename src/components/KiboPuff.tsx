import { useId } from "react";
import { useMediaQuery } from "../hooks/useMediaQuery";
import type { AccessoryId, PetLook } from "../lib/petConfig";
import { Antenna, Bow, Ears, Eyes, Flower, Glasses, GLASSES_STROKE, Halo, PALETTE_STOPS, Wings } from "./pet/artwork";
import "./KiboPuff.css";

/**
 * Kibo at work (`kibo-puff-12s.svg`, 2026-12-13): a puff that swells, leans and blinks over twelve
 * seconds, drawn inline so nothing is fetched and no player is loaded. Its wobble is SMIL, which
 * every engine the app runs in has — WKWebView, WebView2 and WebKitGTK.
 *
 * Under `prefers-reduced-motion` the same puff is drawn still: SMIL has no way to be paused from
 * CSS, so the turns are left out and the eyes take the place the animation would have put them in.
 * The gradient starts at the theme's accent and lets it go into the artwork's blue and violet
 * (`KiboPuff.css`), so the puff belongs to the card it sits on; the eyes are the artwork's own
 * dark. `aria-hidden` because the line beside it already says the agent is working.
 *
 * Given a `look` it is the pet of the new chat screen (`docs/81-pet-poof.md`): the palette's own
 * stops, the chosen eyes and the wardrobe — the same motion, with the accessories' own wiggles
 * around it. Its face hops no longer: it looks where `gaze` says — at the message box's caret
 * while one is typed in (`kibo-compose.html`, 2026-12-14) — sliding there on a CSS transform,
 * and sits at rest `(0, 0)` when nothing is watched. Each instance has its own gradient id, since
 * a page and a chat can show it at once.
 */

/** The puff's body: the first shape is the still one, every other one a turn of the wobble. */
const BODY =
  "M13 9C13 3 21 2 20 7C26 1 32 6 27 9C31 7 34 12 33 16C38 17 39 24 35 27C35 32 30 35 26 34C22 38 16 37 13 34C8 35 4 31 5 27C0 24 2 17 7 16C6 12 9 9 13 9Z";
const BODY_SWALLOW =
  "M13 9C16 3 24 5 21 7C30 3 33 9 27 9C31 7 34 12 33 16C38 17 39 24 35 27C35 32 30 35 26 34C22 38 16 37 13 34C8 35 4 31 5 27C0 24 2 17 7 16C6 12 9 9 13 9Z";
const BODY_LEAN =
  "M13 9C9 6 16 2 19 7C21 2 29 3 27 9C31 7 34 12 33 16C38 17 39 24 35 27C35 32 30 35 26 34C22 38 16 37 13 34C8 35 4 31 5 27C0 24 2 17 7 16C6 12 9 9 13 9Z";

/** A turn of the whole puff: a breath in, then out, over the twelve seconds. */
const SWELL = {
  keyTimes: "0.0;0.0542;0.0917;0.1333;0.2167;0.2833;0.3417;0.4292;0.4708;0.5375;0.5792;0.625;0.7;0.7542;0.7858;0.8192;0.8542;0.9417;1.0",
  values:
    "1.000 1;1.036 0.93;0.974 1.05;1.000 1;0.987 1.025;1.008 0.985;0.990 1.02;1.013 0.975;1.000 1;1.052 0.9;0.987 1.025;1.000 1;0.990 1.02;1.034 0.935;0.969 1.06;1.010 0.98;0.992 1.015;1.013 0.975;1.000 1",
};

/** A leash to the left and right, then still again. */
const LEAN = {
  keyTimes: "0.0;0.05;0.1208;0.2333;0.275;0.3708;0.4417;0.5333;0.6083;0.6917;0.75;0.8;0.8625;0.9667;1.0",
  values: "0 20 21;0 20 21;-10 20 21;-7 20 21;-8 20 21;9 20 21;7 20 21;0 20 21;0 20 21;-5 20 21;2 20 21;0 20 21;5 20 21;0 20 21;0 20 21",
};

/** Where the face is, a hop to one side and back. */
const HOP = {
  keyTimes: "0.0;0.05;0.0833;0.225;0.2583;0.2958;0.3292;0.4417;0.4875;0.5375;0.5917;0.6458;0.6792;0.7375;0.7833;0.8583;0.9083;1.0",
  values: "20 22;20 23;23 18.5;23 18.5;21 18;21 18;17 19;17 19;18 22;20 24;20 22;20 22;22 21;22 21;20 17.8;20 17.8;20 22;20 22",
};

/** The eyes open and shut three times, and once more at the end. */
const BLINK = {
  keyTimes: "0.0;0.2317;0.24;0.2508;0.5225;0.5308;0.5417;0.5517;0.56;0.5708;0.8867;0.895;0.9058;1.0",
  values: "1 1;1 1;1 0.12;1 1;1 1;1 0.12;1 1;1 1;1 0.12;1 1;1 1;1 0.12;1 1;1 1",
};

/** The body's own turns: still, swallowed, leaned, and round again. */
const BODY_TURNS = {
  keyTimes: "0.0;0.0542;0.0975;0.1417;0.2958;0.35;0.4083;0.5417;0.5917;0.7167;0.7583;0.7917;0.8292;0.8583;0.9167;1.0",
  values: [BODY, BODY_SWALLOW, BODY_LEAN, BODY, BODY, BODY_SWALLOW, BODY, BODY_LEAN, BODY, BODY, BODY_SWALLOW, BODY_LEAN, BODY, BODY_SWALLOW, BODY, BODY].join(";"),
};

/** What the working line draws: the body and its two eyes, no wardrobe. */
const WORKING_BOX = "0 0 40 40";
/** The artwork's own box with the wardrobe in: ears, wings and halo reach past the body. */
const DRESSED_BOX = "-8 -12 56 56";

export function KiboPuff({ size = 26, look, gaze, className }: { size?: number; look?: PetLook; gaze?: { x: number; y: number }; className?: string }) {
  const moving = !useMediaQuery("(prefers-reduced-motion: reduce)");
  // One gradient per instance: the page's preview and a chat's working puff can share a screen.
  const gradient = `kibo-puff-${useId().replace(/[^A-Za-z0-9_-]/g, "")}`;
  const stops = look ? PALETTE_STOPS[look.palette] : null;
  const wears = (piece: AccessoryId) => look?.accessories.includes(piece) ?? false;
  const glasses = wears("glasses");
  // Where the pet's face looks, in the artwork's units from its resting place.
  const at = gaze ?? { x: 0, y: 0 };
  const face = (
    <>
      <g>
        {moving && <animateTransform type="scale" attributeName="transform" dur="12s" repeatCount="indefinite" calcMode="spline" keySplines={splines(BLINK.keyTimes)} {...BLINK} />}
        {look ? (
          <Eyes style={look.eyes} glasses={glasses} />
        ) : (
          <g fill="#282d50">
            <rect x="-6.6" y="-4" width="4.3" height="8" rx="2.15" />
            <rect x="2.3" y="-4" width="4.3" height="8" rx="2.15" />
          </g>
        )}
      </g>
      {look && glasses && <Glasses stroke={GLASSES_STROKE[look.palette]} moving={moving} />}
    </>
  );
  return (
    <svg
      className={`kibo-puff${className ? ` ${className}` : ""}`}
      width={size}
      height={size}
      viewBox={look ? DRESSED_BOX : WORKING_BOX}
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <linearGradient id={gradient} x1=".26" y1=".08" x2=".62" y2="1">
          {stops ? (
            <>
              <stop stopColor={stops[0]} />
              <stop offset=".54" stopColor={stops[1]} />
              <stop offset="1" stopColor={stops[2]} />
            </>
          ) : (
            <>
              <stop className="kibo-puff-top" />
              <stop offset=".54" className="kibo-puff-mid" />
              <stop offset="1" className="kibo-puff-end" />
            </>
          )}
        </linearGradient>
      </defs>
      <g transform="translate(20 36)">
        <g>
          {moving && <animateTransform type="scale" attributeName="transform" dur="12s" repeatCount="indefinite" calcMode="spline" keySplines={splines(SWELL.keyTimes)} {...SWELL} />}
          <g transform="translate(-20 -36)">
            <g>
              {moving && <animateTransform type="rotate" attributeName="transform" dur="12s" repeatCount="indefinite" calcMode="spline" keySplines={splines(LEAN.keyTimes)} {...LEAN} />}
              {stops && wears("wings") && <Wings stops={stops} moving={moving} />}
              {stops && wears("ears") && <Ears stops={stops} moving={moving} />}
              <path fill={`url(#${gradient})`} d={BODY}>
                {moving && <animate attributeName="d" dur="12s" repeatCount="indefinite" calcMode="spline" keySplines={splines(BODY_TURNS.keyTimes)} {...BODY_TURNS} />}
              </path>
              {wears("halo") && <Halo moving={moving} />}
              {stops && wears("bow") && <Bow stops={stops} moving={moving} />}
              {stops && wears("antenna") && <Antenna stops={stops} moving={moving} />}
              {stops && wears("flower") && <Flower stops={stops} moving={moving} />}
              {look ? (
                // The pet's face goes by gaze, not by the hop: the message box's caret.
                <g
                  style={{
                    transform: `translate(${20 + at.x}px, ${22 + at.y}px)`,
                    transition: moving ? "transform .23s ease" : undefined,
                  }}
                >
                  {face}
                </g>
              ) : (
                <g transform={moving ? undefined : "translate(20 22)"}>
                  {moving && <animateTransform type="translate" attributeName="transform" dur="12s" repeatCount="indefinite" calcMode="spline" keySplines={splines(HOP.keyTimes)} {...HOP} />}
                  {face}
                </g>
              )}
            </g>
          </g>
        </g>
      </g>
    </svg>
  );
}

/** One eased segment between every two key times — the artwork's own curve. */
const splines = (keyTimes: string) => Array.from({ length: keyTimes.split(";").length - 1 }, () => ".4 0 .6 1").join(";");

import { useEffect, useRef } from "react";

/**
 * The selected part of the thinking scale as a living dot matrix: a fine grid
 * of lights whose brightness flows through a noise field, with a few brighter
 * sparks riding a second, slower field — the level being worked through, read
 * as signal rather than as a painted bar.
 *
 * Canvas 2D, not a WebGL shader: the picture is discrete dots anyway, a few
 * hundred per frame at this size, so sampling the same fbm noise per dot gives
 * the shader look without a GL context's compile, loss and restore handling.
 * The canvas lives inside the fill, so the field is clipped to exactly the part
 * the level reaches and springs with it; at the model's own default the fill is
 * empty and the track stays calm.
 *
 * Colours come from the tokens (`--accent`, and `--text` for the sparks, which
 * stays visible on both a light and a dark card) and are re-read when the theme
 * changes. Under `prefers-reduced-motion` one static frame is drawn instead of
 * a loop. The panel unmounts this when it closes, so nothing runs hidden.
 */

/** CSS pixels between two dots of the matrix. */
const PITCH = 4;

type Rgb = [number, number, number];

function hexToRgb(hex: string): Rgb | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

const mix = (a: Rgb, b: Rgb, t: number): Rgb => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];

const smooth = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Deterministic lattice hash in [0,1). imul keeps every step in 32 bits: a
    plain multiply here outruns 2^53 and biases the field dark. */
function hash2(ix: number, iy: number): number {
  let h = (Math.imul(ix, 374761393) + Math.imul(iy, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** Value noise: the lattice hashes, smoothly interpolated. */
function vnoise(x: number, y: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = smooth(0, 1, x - ix);
  const fy = smooth(0, 1, y - iy);
  const a = hash2(ix, iy);
  const b = hash2(ix + 1, iy);
  const c = hash2(ix, iy + 1);
  const d = hash2(ix + 1, iy + 1);
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
}

/** Three octaves: the broad waves plus the finer grain over them. */
function fbm(x: number, y: number): number {
  return 0.55 * vnoise(x, y) + 0.3 * vnoise(x * 2.1 + 13.7, y * 2.1 + 7.3) + 0.15 * vnoise(x * 4.3 + 31.1, y * 4.3 + 17.9);
}

export function ThinkingField() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    // No 2D context (a headless DOM, say): the fill's own tint still reads.
    if (!canvas || !ctx) return;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    let accent: Rgb = [196, 60, 26];
    let spark: Rgb = [80, 80, 85];
    const readColors = () => {
      const style = getComputedStyle(canvas);
      accent = hexToRgb(style.getPropertyValue("--accent")) ?? accent;
      const text = hexToRgb(style.getPropertyValue("--text"));
      // The spark is the accent pulled toward the text colour: darker on a
      // light card, lighter on a dark one — visible either way.
      if (text) spark = mix(accent, text, 0.55);
    };
    readColors();

    const draw = (t: number) => {
      const w = canvas.width;
      const h = canvas.height;
      ctx.clearRect(0, 0, w, h);
      if (w === 0 || h === 0) return;
      const pitch = PITCH * dpr;
      for (let y = pitch / 2; y < h; y += pitch) {
        for (let x = pitch / 2; x < w; x += pitch) {
          const nx = x / pitch;
          const ny = y / pitch;
          const n = fbm(nx * 0.32 + t * 0.5, ny * 0.45 - t * 0.12);
          const b = smooth(0.32, 0.78, n);
          const s = smooth(0.72, 0.9, fbm(nx * 0.5 - t * 0.35 + 51.3, ny * 0.6 + t * 0.2 + 27.7));
          const alpha = Math.min(1, 0.3 + 0.6 * b + 0.4 * s);
          const [r, g, bl] = mix(accent, spark, s);
          // Chunky lights with dark between them: every dot stays lit enough
          // to read on a light card, and the noise rides on top as waves.
          const size = (1.1 + 0.4 * b + 0.5 * s) * dpr;
          ctx.fillStyle = `rgba(${r | 0},${g | 0},${bl | 0},${alpha.toFixed(3)})`;
          ctx.fillRect(x - size, y - size, size * 2, size * 2);
        }
      }
    };

    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const resize = () => {
      canvas.width = Math.round(canvas.clientWidth * dpr);
      canvas.height = Math.round(canvas.clientHeight * dpr);
      if (reduced) draw(0);
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);
    const theme = new MutationObserver(readColors);
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "data-scheme"] });

    let raf = 0;
    if (!reduced) {
      const start = performance.now();
      const frame = (now: number) => {
        draw((now - start) / 1000);
        raf = requestAnimationFrame(frame);
      };
      raf = requestAnimationFrame(frame);
    }
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      theme.disconnect();
    };
  }, []);

  return <canvas ref={ref} className="thinking-field" aria-hidden />;
}

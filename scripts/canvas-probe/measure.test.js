import { expect, test } from "bun:test";
import { frameStats, recordPaint } from "./measure.js";

test("only distinct themed paints from opaque origins complete the run once", () => {
  const seen = new Set();
  const paint = { event: "paint", themed: true };
  for (const [data, origin] of [
    [paint, "https://example.com"], [{ ...paint, themed: false }, "null"],
    [{ event: "load", themed: true }, "null"],
  ]) {
    expect(recordPaint(seen, "1", data, origin, 2)).toBe(false);
    expect(seen.size).toBe(0);
  }
  expect(recordPaint(seen, "1", paint, "null", 2)).toBe(false);
  expect(recordPaint(seen, "1", paint, "null", 2)).toBe(false);
  expect(recordPaint(seen, "2", paint, "null", 2)).toBe(true);
  expect(recordPaint(seen, "2", paint, "null", 2)).toBe(false);
});

test("intervals use nearest-rank p95 and keep the worst stall", () => {
  const times = [100, 190, 210];
  for (let i = 0; i < 18; i++) times.push(times.at(-1) + 9);
  expect(frameStats(times, 0, 400)).toEqual({
    durationMs: 400, firstMs: 100, tailMs: 28, samples: 20, p95Ms: 20, maxMs: 90,
  });
});

test("short gestures still report stalls before and after a lone frame", () => {
  expect(frameStats([310], 10, 350)).toEqual({
    durationMs: 340, firstMs: 300, tailMs: 40, samples: 0, p95Ms: null, maxMs: null,
  });
  expect(frameStats([], 20, 200)).toEqual({
    durationMs: 180, firstMs: null, tailMs: null, samples: 0, p95Ms: null, maxMs: null,
  });
});

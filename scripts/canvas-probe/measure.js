export function recordPaint(painted, id, data, origin, total) {
  if (origin !== "null" || data?.event !== "paint" || data.themed !== true) return false;
  if (painted.has(id)) return false;
  painted.add(id);
  return painted.size === total;
}

export function frameStats(times, start, end) {
  const edges = {
    durationMs: end - start,
    firstMs: times.length ? times[0] - start : null,
    tailMs: times.length ? end - times.at(-1) : null,
  };
  const gaps = times.slice(1).map((time, i) => time - times[i]).sort((a, b) => a - b);
  if (!gaps.length) return { ...edges, samples: 0, p95Ms: null, maxMs: null };
  return { ...edges, samples: gaps.length, p95Ms: gaps[Math.ceil(gaps.length * 0.95) - 1], maxMs: gaps.at(-1) };
}

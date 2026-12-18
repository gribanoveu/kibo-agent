import { describe, expect, test } from "bun:test";
import { HEATMAP_WEEKS, barWidth, percent, tokensToday, usageHeatmap, usageReport, usageStats, type DailyMetric } from "../lib/usage";

// The usage pane's arithmetic: the weeks the heatmap draws and how
// dark each day is, and the figures for the range picked under it.

const row = (day: string, metric: DailyMetric["metric"], value: number, key = ""): DailyMetric => ({ day, metric, key, value });
const spent = (day: string, tokens: number) => row(day, "promptTokens", tokens);
// A Friday.
const today = new Date(2026, 9, 9);

describe("usageHeatmap", () => {
  test("half a year of weeks, Monday first, this one last and cut at today", () => {
    const { weeks } = usageHeatmap([], today);
    expect(weeks).toHaveLength(HEATMAP_WEEKS);
    expect(weeks[0][0]!.day).toBe("2026-04-13");
    expect(weeks[HEATMAP_WEEKS - 1].map((d) => d?.day ?? null)).toEqual([
      "2026-10-05", "2026-10-06", "2026-10-07", "2026-10-08", "2026-10-09", null, null,
    ]);
  });

  test("a month is named over the first column it starts", () => {
    const { months } = usageHeatmap([], today);
    expect(months.filter((m) => m !== null)).toEqual(["Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct"]);
  });

  test("busier days are darker, by quartile of the days that spent anything", () => {
    const { weeks } = usageHeatmap([1, 2, 3, 4].map((n) => spent(`2026-10-0${n + 4}`, n * 100)), today);
    expect(weeks[HEATMAP_WEEKS - 1].slice(0, 5).map((d) => d!.level)).toEqual([1, 2, 3, 4, 0]);
  });
});

describe("tokensToday", () => {
  /// Sent and received, as a day's tokens are counted: the cache is inside the
  /// prompt, not beside it, and another day is not today.
  test("today's sent and received, and nothing of another day or counter", () => {
    const rows = [
      row("2026-10-09", "promptTokens", 1000),
      row("2026-10-09", "completionTokens", 50),
      row("2026-10-09", "cachedTokens", 800),
      row("2026-10-09", "toolCalls", 9, "grep"),
      row("2026-10-08", "promptTokens", 999),
    ];
    expect(tokensToday(rows, today)).toBe(1050);
    expect(tokensToday([], today)).toBe(0);
  });
});

describe("usageStats", () => {
  /// A week is the calendar's, Monday first: what the Sunday before it spent is
  /// not this week's, however few days ago that was. `today` is a Friday.
  test("a week starts at its Monday, not seven days back", () => {
    const rows = [spent("2026-10-04", 999), spent("2026-10-05", 100), spent("2026-10-09", 50)];
    const week = usageStats(rows, "week", today);
    expect([week.total, week.days]).toEqual([150, 5]);
    expect(usageStats(rows, "7", today).total).toBe(1149);
  });

  /// On a Monday the week starts again; on a Sunday it is the whole seven days.
  test("a Monday counts one day, a Sunday the seven of its week", () => {
    const rows = [spent("2026-10-04", 999), spent("2026-10-05", 100), spent("2026-10-11", 20)];
    const monday = usageStats(rows, "week", new Date(2026, 9, 5));
    expect([monday.total, monday.days]).toEqual([100, 1]);
    const sunday = usageStats(rows, "week", new Date(2026, 9, 11));
    expect([sunday.total, sunday.days]).toEqual([120, 7]);
  });

  test("a day's tokens are prompt plus output, cached counted inside them", () => {
    const stats = usageStats(
      [row("2026-10-09", "cachedTokens", 800), row("2026-10-09", "completionTokens", 50), row("2026-10-09", "promptTokens", 1000)],
      "30",
      today,
    );
    expect([stats.total, stats.cached, stats.completion]).toEqual([1050, 800, 50]);
    expect([stats.activeDays, stats.days]).toEqual([1, 30]);
  });

  test("days outside the range are left out, and all time starts at the first day counted", () => {
    const rows = [spent("2026-09-01", 5), spent("2026-10-09", 7)];
    expect(usageStats(rows, "7", today).total).toBe(7);
    const all = usageStats(rows, "all", today);
    expect([all.total, all.days]).toEqual([12, 39]);
  });

  test("streaks: the longest run, and the current one still standing while today is empty", () => {
    const rows = ["2026-09-30", "2026-10-01", "2026-10-02", "2026-10-06", "2026-10-07", "2026-10-08"].map((d) => spent(d, 1));
    const stats = usageStats(rows, "30", today);
    expect([stats.currentStreak, stats.longestStreak]).toEqual([3, 3]);
    expect(usageStats([...rows, spent("2026-10-09", 1)], "30", today).currentStreak).toBe(4);
    expect(usageStats([spent("2026-10-07", 1)], "30", today).currentStreak).toBe(0);
  });

  test("the most active day is the busiest of the range", () => {
    expect(usageStats([spent("2026-10-03", 5), spent("2026-10-05", 9), spent("2026-10-08", 2)], "7", today).mostActive).toBe("2026-10-05");
    expect(usageStats([], "7", today).mostActive).toBeNull();
  });

  /// Tokens per weekday of the range, Monday first — the peak card's
  /// "most active weekday" is the busiest of these, not of one date.
  test("weekdays sum the range's tokens, Monday first", () => {
    const rows = [spent("2026-10-05", 100), spent("2026-10-06", 300), spent("2026-10-09", 50), spent("2026-10-02", 999)];
    const stats = usageStats(rows, "7", today);
    expect(stats.weekdays).toEqual([100, 300, 0, 0, 50, 0, 0]);
  });

  /// Fewer than three busy hours: the list holds only those, no empty ones.
  test("a single busy hour is the whole top, without empty hours beside it", () => {
    const stats = usageStats([row("2026-10-09", "hourTokens", 5, "07")], "7", today);
    expect(stats.topHours).toEqual([{ key: "07", value: 5 }]);
  });

  test("the keyed counters: favourite model, sessions by folder, tools by calls, tokens by hour — within the range", () => {
    const rows = [
      row("2026-09-01", "modelTokens", 999, "old"),
      row("2026-10-08", "modelTokens", 300, "qwen"),
      row("2026-10-09", "modelTokens", 200, "gpt"),
      row("2026-10-09", "modelTokens", 200, "qwen"),
      row("2026-10-08", "sessions", 2, "/work/kibo"),
      row("2026-10-09", "sessions", 1, ""),
      row("2026-10-09", "sessions", 1, "/work/kibo"),
      row("2026-10-09", "prompts", 7),
      row("2026-10-09", "toolCalls", 5, "readFile"),
      row("2026-10-09", "toolCalls", 9, "grep"),
      row("2026-10-09", "hourTokens", 40, "14"),
      row("2026-10-09", "hourTokens", 30, "09"),
      row("2026-10-09", "hourTokens", 10, "23"),
      row("2026-10-09", "hourTokens", 2, "00"),
    ];
    const stats = usageStats(rows, "7", today);
    expect(stats.favoriteModel).toBe("qwen");
    expect([stats.sessions, stats.prompts, stats.toolCalls]).toEqual([4, 7, 14]);
    expect(stats.topProjects).toEqual([{ key: "/work/kibo", value: 3 }, { key: "", value: 1 }]);
    expect(stats.topTools.map((t) => t.key)).toEqual(["grep", "readFile"]);
    expect([stats.hours.length, stats.hours[0], stats.hours[14], stats.hours[15]]).toEqual([24, 2, 40, 0]);
    // The busiest hours, most first, three at most, empty ones left out.
    expect(stats.topHours).toEqual([{ key: "14", value: 40 }, { key: "09", value: 30 }, { key: "23", value: 10 }]);
    // Keyed counters are not tokens of the day.
    expect(stats.total).toBe(0);
    expect(usageStats(rows, "all", today).favoriteModel).toBe("old");
  });
  test("lists eight models, and nine projects and tools, the busiest first", () => {
    const many = (metric: DailyMetric["metric"]) =>
      Array.from({ length: 12 }, (_, i) => row("2026-10-09", metric, i + 1, `${metric}-${i + 1}`));
    const stats = usageStats([...many("modelTokens"), ...many("sessions"), ...many("toolCalls"), ...many("folderTokens")], "7", today);
    expect(stats.topModels.map((m) => m.value)).toEqual([12, 11, 10, 9, 8, 7, 6, 5]);
    expect(stats.topProjects.map((p) => p.value)).toEqual([12, 11, 10, 9, 8, 7, 6, 5, 4]);
    expect(stats.topTools.map((t) => t.value)).toEqual([12, 11, 10, 9, 8, 7, 6, 5, 4]);
    expect(stats.topFolders.map((f) => f.value)).toEqual([12, 11, 10, 9, 8, 7, 6, 5, 4]);
  });

  /// Reasoning is a breakdown of the output, rounds and helpers are sums of
  /// their own, cache and errors keep their keys, folders rank by tokens —
  /// all within the range, as the other keyed counters.
  test("reasoning, rounds, helpers, cache by model, errors by tool, folders by tokens", () => {
    const rows = [
      row("2026-10-09", "reasoningTokens", 30),
      row("2026-10-09", "rounds", 12),
      row("2026-10-09", "subagentTokens", 400, "c1"),
      row("2026-10-09", "modelCachedTokens", 150, "qwen"),
      row("2026-10-09", "modelTokens", 500, "qwen"),
      row("2026-10-09", "toolErrors", 2, "grep"),
      row("2026-10-09", "toolCalls", 9, "grep"),
      row("2026-10-09", "folderTokens", 700, "/work/kibo"),
      row("2026-10-09", "folderTokens", 300, ""),
      row("2026-09-01", "reasoningTokens", 999),
      row("2026-09-01", "folderTokens", 999, "/old"),
    ];
    const stats = usageStats(rows, "7", today);
    expect([stats.reasoning, stats.rounds, stats.subagent]).toEqual([30, 12, 400]);
    expect(stats.modelCached).toEqual([{ key: "qwen", value: 150 }]);
    expect(stats.toolErrors).toEqual([{ key: "grep", value: 2 }]);
    expect(stats.topFolders).toEqual([{ key: "/work/kibo", value: 700 }, { key: "", value: 300 }]);
    // A breakdown of the output is not tokens of the day on top of it.
    expect(stats.total).toBe(0);
  });
});

describe("percent", () => {
  /// A share too small to round to one percent reads "<1%", not a
  /// misleading zero; nothing over nothing is plain zero.
  test("whole percents, a tiny share reads <1%, nothing is 0%", () => {
    expect(percent(50, 100)).toBe("50%");
    expect(percent(2, 3)).toBe("67%");
    expect(percent(1, 1000)).toBe("<1%");
    expect(percent(0, 100)).toBe("0%");
    expect(percent(5, 0)).toBe("0%");
    expect(percent(100, 100)).toBe("100%");
  });

  /// The fill's width is numeric — "<1%" is not a CSS width — and a
  /// non-zero share keeps a visible sliver against the track.
  test("a numeric width, a tiny share keeps a 1% sliver, zero stays empty", () => {
    expect(barWidth(50, 100)).toBe("50%");
    expect(barWidth(1, 1000)).toBe("1%");
    expect(barWidth(0, 100)).toBe("0%");
    expect(barWidth(5, 0)).toBe("0%");
  });
});

describe("usageReport", () => {
  /// One serializable object the pane is built from — and a future server
  /// sync can send as is: versioned, stamped, the raw counters untouched.
  test("a versioned envelope over the raw counters, ready to be sent as JSON", () => {
    const rows = [spent("2026-10-09", 100), row("2026-10-09", "toolErrors", 2, "grep")];
    const report = usageReport(rows, "7", today, "0.19.0");
    expect(report.schemaVersion).toBe(1);
    expect(report.range).toBe("7");
    expect(report.appVersion).toBe("0.19.0");
    expect(report.days).toEqual(rows);
    expect(new Date(report.generatedAt).getTime()).toBe(today.getTime());
    expect(JSON.parse(JSON.stringify(report))).toEqual(report);
  });
});

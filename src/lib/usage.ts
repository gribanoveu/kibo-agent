import { t, locale } from "./ui/i18n";
import { invoke } from "@tauri-apps/api/core";
import { inTauri } from "./ui/backend";

/** A counter the backend keeps per local day — `domain::ui::metrics::Metric`. */
export type Metric =
  | "promptTokens"
  | "cachedTokens"
  | "completionTokens"
  | "reasoningTokens"
  | "modelTokens"
  | "modelCachedTokens"
  | "hourTokens"
  | "folderTokens"
  | "sessions"
  | "prompts"
  | "rounds"
  | "toolCalls"
  | "toolErrors"
  | "chatTokens"
  | "subagentTokens"
  | "appVersion";

export const METRICS: Metric[] = [
  "promptTokens",
  "cachedTokens",
  "completionTokens",
  "reasoningTokens",
  "modelTokens",
  "modelCachedTokens",
  "hourTokens",
  "folderTokens",
  "sessions",
  "prompts",
  "rounds",
  "toolCalls",
  "toolErrors",
  "subagentTokens",
];

/** A token count in a few characters: 950, 38k, 2.04M — a session runs into millions, and 2040k is a number to count digits in. */
export const compactTokens = (n: number) =>
  n >= 999_500 ? `${Number((n / 1_000_000).toFixed(2))}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : `${n}`;

export interface DailyMetric {
  /** `YYYY-MM-DD`, the user's local date. */
  day: string;
  metric: Metric;
  /** What the counter is kept per: the model, the hour (`00`–`23`), the folder, the tool; empty otherwise. */
  key: string;
  value: number;
}

/** Every day `metrics` counted anything, oldest first. */
export async function dailyMetrics(metrics: Metric[]): Promise<DailyMetric[]> {
  if (!inTauri()) throw new Error(t("ui.desktop_only"));
  return invoke<DailyMetric[]>("daily_metrics", { metrics });
}

/** Every model call `chatId` made, its helpers', title's and summaries' included — the Overview's session total. */
export async function chatTokens(chatId: string): Promise<number> {
  // ponytail: reads every chat's rows to sum one; a per-chat SUM command once the table is big enough to notice.
  const rows = await dailyMetrics(["chatTokens"]);
  return rows.reduce((sum, { key, value }) => (key === chatId ? sum + value : sum), 0);
}

/** The subagents' share of `chatTokens(chatId)` — the Overview's row under the session total. */
export async function subagentTokens(chatId: string): Promise<number> {
  const rows = await dailyMetrics(["subagentTokens"]);
  return rows.reduce((sum, { key, value }) => (key === chatId ? sum + value : sum), 0);
}

/** The ranges the usage pane offers, and `week` — the calendar week the day is
    in, Monday first, which the new chat's line counts. `all` starts at the
    first day counted. */
export type UsageRange = "all" | "week" | "30" | "7";

/** The whole Usage section as one serializable object — what the pane is
    built from, and what a future server sync can send as is: the raw daily
    counters are idempotent by (day, metric, key), so a server can aggregate
    them itself and merge several machines. The view (heatmap, stats) is
    derived from `days`, never stored here. */
export interface UsageReport {
  schemaVersion: 1;
  /** When the report was built, ISO. */
  generatedAt: string;
  /** The range the pane was looking at when the report was built. */
  range: UsageRange;
  /** The app version that built it. */
  appVersion: string;
  /** Every counter of every day — the heatmap and the range cut their own windows. */
  days: DailyMetric[];
}

/** The report the pane is built from; plain JSON, ready to be sent as is. */
export function usageReport(rows: DailyMetric[], range: UsageRange, today: Date, appVersion: string): UsageReport {
  return { schemaVersion: 1, generatedAt: today.toISOString(), range, appVersion, days: rows };
}

/** How far back the heatmap reaches: half a year, enough columns to fill the card at a small cell. */
export const HEATMAP_WEEKS = 26;

/** A share as a whole percent; a share too small to round to one reads
    "<1%" rather than a misleading zero, and nothing over nothing is 0%. */
export const percent = (part: number, whole: number) => {
  if (!whole) return "0%";
  const rounded = Math.round((part / whole) * 100);
  return rounded === 0 && part > 0 ? "<1%" : `${rounded}%`;
};

/** The bar fill's width — numeric, unlike `percent`'s text: the share of
    the leader, a non-zero share never below a visible 1% sliver. */
export const barWidth = (part: number, leader: number) =>
  `${leader ? Math.max((part / leader) * 100, part > 0 ? 1 : 0) : 0}%`;

export interface UsageDay {
  day: string;
  /** Sent and received; `cached` is part of it. */
  tokens: number;
  cached: number;
  completion: number;
  /** 0 for nothing spent, then 1–4 by quartile of the heatmap's spending days, as GitHub shades. */
  level: 0 | 1 | 2 | 3 | 4;
}

export interface UsageHeatmap {
  /** Columns of seven, Monday first, the last one this week's; `null` for the days after today. */
  weeks: (UsageDay | null)[][];
  /** The month a column starts, where it differs from the column before; `null` otherwise. */
  months: (string | null)[];
}

export interface UsageStats {
  total: number;
  cached: number;
  completion: number;
  /** The part of the output the model spent thinking, when the provider breaks it out. */
  reasoning: number;
  /** Completed model rounds of the user's own turns — over `prompts`, the price of a turn. */
  rounds: number;
  /** The helpers' share of the tokens, counted in chats. */
  subagent: number;
  activeDays: number;
  /** The days the range covers, today included. */
  days: number;
  /** Days in a row with something spent, up to today — or to yesterday, while today has nothing yet. */
  currentStreak: number;
  longestStreak: number;
  /** The busiest day of the range; `null` while nothing is spent. */
  mostActive: string | null;
  /** The model that spent the most tokens; `null` while none has. */
  favoriteModel: string | null;
  /** Models by tokens spent, most first — the [`TOP_MODELS`] biggest. */
  topModels: Ranked[];
  /** Models by cached prompt tokens — the cache's share of each model's spend. */
  modelCached: Ranked[];
  sessions: number;
  prompts: number;
  toolCalls: number;
  /** Tokens per local hour of the day, midnight first. */
  hours: number[];
  /** The three busiest hours with anything spent, key `00`–`23`, most first. */
  topHours: Ranked[];
  /** Tokens per weekday of the range, Monday first — the most active weekday. */
  weekdays: number[];
  /** Folders by chats started in them, busiest first; `""` is Chat mode. */
  topProjects: Ranked[];
  /** Tools by calls, most called first. */
  topTools: Ranked[];
  /** Tools by failed calls — over `topTools`, each tool's error share. */
  toolErrors: Ranked[];
  /** Folders by tokens spent, busiest first; `""` is Chat mode. */
  topFolders: Ranked[];
}

export interface Ranked {
  key: string;
  value: number;
}

const TOP = 3;
/** Projects and tools: the cards beside each other, a longer list each. */
const TOP_LISTED = 9;
/** The models card: the eight biggest spenders of the range. */
export const TOP_MODELS = 8;

const parse = (day: string) => {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y, m - 1, d);
};
const format = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
const addDays = (date: Date, n: number) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + n);
const midnight = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate());
/** The Monday of the week `date` is in: the week is read Monday first. */
const mondayOf = (date: Date) => addDays(date, -((date.getDay() + 6) % 7));

/** Every day from `start` to `end`, each with what it spent. */
function spentDays(rows: DailyMetric[], start: Date, end: Date): UsageDay[] {
  const byDay = new Map<string, { prompt: number; cached: number; completion: number }>();
  for (const { day, metric, value } of rows) {
    if (metric !== "promptTokens" && metric !== "cachedTokens" && metric !== "completionTokens") continue;
    const known = byDay.get(day) ?? { prompt: 0, cached: 0, completion: 0 };
    if (metric === "promptTokens") known.prompt += value;
    else if (metric === "cachedTokens") known.cached += value;
    else known.completion += value;
    byDay.set(day, known);
  }
  const days: UsageDay[] = [];
  for (let date = start; date <= end; date = addDays(date, 1)) {
    const day = format(date);
    const spent = byDay.get(day);
    days.push({
      day,
      tokens: spent ? spent.prompt + spent.completion : 0,
      cached: spent?.cached ?? 0,
      completion: spent?.completion ?? 0,
      level: 0,
    });
  }
  return days;
}

/** Shades `days` in place: 1–4 by quartile of those that spent anything. */
function shade(days: UsageDay[]): UsageDay[] {
  const spending = days.map((d) => d.tokens).filter((t) => t > 0).sort((a, b) => a - b);
  const quartile = (p: number) => spending[Math.floor(p * (spending.length - 1))];
  const cuts = [quartile(0.25), quartile(0.5), quartile(0.75)];
  for (const d of days) {
    if (d.tokens > 0) d.level = (1 + cuts.filter((cut) => d.tokens > cut).length) as UsageDay["level"];
  }
  return days;
}

/** What `today` has spent so far — sent and received, as a day's tokens are counted. */
export function tokensToday(rows: DailyMetric[], today: Date): number {
  const day = format(today);
  return rows.reduce(
    (sum, row) =>
      row.day === day && (row.metric === "promptTokens" || row.metric === "completionTokens") ? sum + row.value : sum,
    0,
  );
}

/** The last [`HEATMAP_WEEKS`] weeks, this one on the right. */
export function usageHeatmap(rows: DailyMetric[], today: Date): UsageHeatmap {
  const end = midnight(today);
  const monday = mondayOf(end);
  const days = shade(spentDays(rows, addDays(monday, -7 * (HEATMAP_WEEKS - 1)), end));

  const cells: (UsageDay | null)[] = [...days];
  while (cells.length % 7) cells.push(null);
  const weeks: (UsageDay | null)[][] = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));

  let shown = "";
  const months = weeks.map((week) => {
    const month = parse(week[0]!.day).toLocaleString(locale(), { month: "short" });
    if (month === shown) return null;
    shown = month;
    return month;
  });
  return { weeks, months };
}

/** What `range` up to `today` spent. All time starts at the first day counted;
    a week at the Monday of the one today is in, however far back that is. */
export function usageStats(rows: DailyMetric[], range: UsageRange, today: Date): UsageStats {
  const end = midnight(today);
  const start =
    range === "all"
      ? (rows.length ? parse(rows[0].day) : end)
      : range === "week"
        ? mondayOf(end)
        : addDays(end, -(Number(range) - 1));
  const days = spentDays(rows, start, end);

  let run = 0;
  let longestStreak = 0;
  for (const d of days) {
    run = d.tokens > 0 ? run + 1 : 0;
    longestStreak = Math.max(longestStreak, run);
  }
  // Today not over yet: a streak that reached yesterday still stands.
  const upTo = days.length && days[days.length - 1].tokens === 0 ? days.length - 1 : days.length;
  let currentStreak = 0;
  while (currentStreak < upTo && days[upTo - 1 - currentStreak].tokens > 0) currentStreak++;

  const busiest = days.reduce<UsageDay | null>((best, d) => (d.tokens > (best?.tokens ?? 0) ? d : best), null);

  // The range's tokens by weekday, Monday first as the heatmap reads the week.
  const weekdays = Array.from({ length: 7 }, () => 0);
  for (const d of days) weekdays[(parse(d.day).getDay() + 6) % 7] += d.tokens;

  // The keyed counters, summed over the range.
  const from = format(start);
  const to = format(end);
  const sums = new Map<Metric, Map<string, number>>();
  for (const { day, metric, key, value } of rows) {
    if (day < from || day > to) continue;
    const byKey = sums.get(metric) ?? new Map<string, number>();
    byKey.set(key, (byKey.get(key) ?? 0) + value);
    sums.set(metric, byKey);
  }
  const ranked = (metric: Metric): Ranked[] =>
    [...(sums.get(metric) ?? new Map<string, number>())]
      .map(([key, value]) => ({ key, value }))
      .sort((a, b) => b.value - a.value || a.key.localeCompare(b.key));
  const sum = (metric: Metric) => ranked(metric).reduce((total, r) => total + r.value, 0);
  const hourly = sums.get("hourTokens");

  return {
    total: days.reduce((sum, d) => sum + d.tokens, 0),
    cached: days.reduce((sum, d) => sum + d.cached, 0),
    completion: days.reduce((sum, d) => sum + d.completion, 0),
    reasoning: sum("reasoningTokens"),
    rounds: sum("rounds"),
    subagent: sum("subagentTokens"),
    activeDays: days.filter((d) => d.tokens > 0).length,
    days: days.length,
    currentStreak,
    longestStreak,
    mostActive: busiest?.day ?? null,
    favoriteModel: ranked("modelTokens")[0]?.key ?? null,
    topModels: ranked("modelTokens").slice(0, TOP_MODELS),
    modelCached: ranked("modelCachedTokens"),
    sessions: sum("sessions"),
    prompts: sum("prompts"),
    toolCalls: sum("toolCalls"),
    hours: Array.from({ length: 24 }, (_, h) => hourly?.get(String(h).padStart(2, "0")) ?? 0),
    topHours: Array.from({ length: 24 }, (_, h) => ({ key: String(h).padStart(2, "0"), value: hourly?.get(String(h).padStart(2, "0")) ?? 0 }))
      .filter((h) => h.value > 0)
      .sort((a, b) => b.value - a.value || a.key.localeCompare(b.key))
      .slice(0, TOP),
    weekdays,
    topProjects: ranked("sessions").slice(0, TOP_LISTED),
    topTools: ranked("toolCalls").slice(0, TOP_LISTED),
    toolErrors: ranked("toolErrors"),
    topFolders: ranked("folderTokens").slice(0, TOP_LISTED),
  };
}

/** `2026-10-03` as `Oct 3`. */
export const shortDay = (day: string) => parse(day).toLocaleString(locale(), { month: "short", day: "numeric" });

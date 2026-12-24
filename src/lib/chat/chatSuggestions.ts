import type { MessageKey } from "../ui/i18n";

/** The empty chat's heading: one of these, or of the time of day's, as Claude
    greets. Keys rather than words — the greeting is read in the window's
    language where it is drawn. */
export const GREETINGS: readonly MessageKey[] = [
  "ui.greeting.help",
  "ui.greeting.help_today",
  "ui.greeting.on_your_mind",
  "ui.greeting.working_on",
  "ui.greeting.where_start",
  "ui.greeting.for_you",
];

/** By the hour the chat opens: before 5 is still the night. */
export const GREETINGS_BY_TIME: Record<"morning" | "afternoon" | "evening" | "night", readonly MessageKey[]> = {
  morning: ["ui.greeting.morning", "ui.greeting.morning_first"],
  afternoon: ["ui.greeting.afternoon", "ui.greeting.afternoon_next"],
  evening: ["ui.greeting.evening", "ui.greeting.evening_looking"],
  night: ["ui.greeting.night_late", "ui.greeting.night_oil"],
};

export function greetingsAt(hour: number): readonly MessageKey[] {
  const time = hour < 5 ? "night" : hour < 12 ? "morning" : hour < 18 ? "afternoon" : hour < 23 ? "evening" : "night";
  return [...GREETINGS, ...GREETINGS_BY_TIME[time]];
}

/** `count` different ones from `set`, in random order. `random` is `Math.random` outside a test. */
export function pickSuggestions<T>(set: readonly T[], count: number, random: () => number = Math.random): T[] {
  const pool = [...set];
  // The first `count` steps of a Fisher–Yates shuffle: each pick is uniform over what is left.
  for (let i = 0; i < Math.min(count, pool.length); i++) {
    const j = i + Math.floor(random() * (pool.length - i));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, count);
}

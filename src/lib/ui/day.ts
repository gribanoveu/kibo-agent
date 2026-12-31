import { locale, t } from "./i18n";

/** The list's heading for the day `created` falls on: Today, Yesterday, or the date. */
export function day(created: string | Date, now = new Date()): string {
  const date = new Date(created);
  const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const ago = Math.round((midnight(now) - midnight(date)) / 86_400_000);
  if (ago === 0) return t("ui.meet.today");
  if (ago === 1) return t("ui.meet.yesterday");
  const year = date.getFullYear() === now.getFullYear() ? undefined : "numeric";
  return date.toLocaleDateString(locale(), { weekday: "short", day: "numeric", month: "long", year });
}

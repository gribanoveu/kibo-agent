import { useMemo } from "react";
import { useUsage } from "../../hooks/usage/useUsage";
import { tokensToday, usageStats } from "../../lib/usage";
import { formatTokens } from "../chat/thread/ChatPanel";
import { t, useT, type PluralBase } from "../../lib/ui/i18n";
import "./UsageGlance.css";

/**
 * The line under a new chat's box: what today has cost, what this week has
 * cost, and how long the run of days is — the numbers a working day is
 * measured by. Nothing at all until something has been counted, and no error
 * line here: this screen is about the next message, and the figures live in
 * Settings.
 */
export function UsageGlance() {
  useT();
  const { rows } = useUsage();
  const today = useMemo(() => tokensToday(rows ?? [], new Date()), [rows]);
  // The calendar week — Monday to Sunday — not the last seven days: on a
  // Monday it starts again, as the week it is read in does.
  const week = useMemo(() => usageStats(rows ?? [], "week", new Date()), [rows]);
  // The run is counted over everything, not over the week: a streak longer than
  // the range the total is taken from still stands.
  const run = useMemo(() => usageStats(rows ?? [], "all", new Date()), [rows]);
  if (!rows?.length) return null;

  const parts = [
    today > 0 ? t("ui.glance.today", { tokens: formatTokens(today) }) : null,
    t("ui.glance.week", { tokens: formatTokens(week.total) }),
    run.currentStreak > 1
      ? t("ui.glance.streak" as PluralBase, { count: run.currentStreak })
      : null,
  ].filter((part): part is string => part !== null);
  return (
    <p className="usage-glance">
      {parts.map((part) => (
        <span key={part}>{part}</span>
      ))}
    </p>
  );
}

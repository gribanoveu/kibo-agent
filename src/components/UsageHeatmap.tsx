import { useMemo, useState, type CSSProperties, type ReactNode } from "react";
import { useUsage } from "../hooks/useUsage";
import {
  HEATMAP_WEEKS,
  shortDay,
  usageHeatmap,
  usageStats,
  type Ranked,
  type UsageDay,
  type UsageRange,
} from "../lib/usage";
import { formatTokens } from "./ChatPanel";
import { t, useT, type MessageKey, type PluralBase } from "../lib/i18n";
import "./UsageHeatmap.css";

const RANGES: { value: UsageRange; label: MessageKey }[] = [
  { value: "all", label: "ui.usage.range.all" },
  { value: "30", label: "ui.usage.range.30" },
  { value: "7", label: "ui.usage.range.7" },
];

const WEEKDAYS = ["ui.usage.weekday.mon", "", "ui.usage.weekday.wed", "", "ui.usage.weekday.fri", "", ""];

const days = (n: number) => t("ui.usage.days" as PluralBase, { count: n });
const percent = (part: number, whole: number) => `${whole ? Math.round((part / whole) * 100) : 0}%`;
const ratio = (part: number, whole: number) => (whole ? (part / whole).toFixed(1) : "0");

/** A folder by its last segment; Chat mode's chats have none. */
const projectName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? t("ui.usage.chat_mode");

const hourLabel = (h: number) => `${String(h).padStart(2, "0")}:00`;

function Cell({ day, at }: { day: UsageDay; at?: CSSProperties }) {
  return (
    <span
      role="gridcell"
      style={at}
      className={`usage-cell level-${day.level}`}
      title={
        day.tokens
          ? t("ui.usage.cell.tokens", {
              day: shortDay(day.day),
              tokens: formatTokens(day.tokens),
              cached: formatTokens(day.cached),
              output: formatTokens(day.completion),
            })
          : t("ui.usage.cell.none", { day: shortDay(day.day) })
      }
    />
  );
}

/** A card of the Usage pane: a small uppercase title, then its body. */
function Card({ title, aside, children }: { title: string; aside?: string; children: ReactNode }) {
  return (
    <section className="usage-card">
      <h4 className="usage-card-title">
        {title}
        {aside && <span>{aside}</span>}
      </h4>
      {children}
    </section>
  );
}

/** The leaders of one counter, each with its share of the whole as a bar. */
function Ranking({ items, name, figure }: { items: Ranked[]; name: (key: string) => string; figure: (item: Ranked, total: number) => string }) {
  const total = items.reduce((sum, i) => sum + i.value, 0);
  if (!items.length) return <p className="usage-none">{t("ui.usage.nothing")}</p>;
  return (
    <ol className="usage-ranking">
      {items.map((item) => (
        <li key={item.key} title={item.key || name(item.key)}>
          <div>
            <span>{name(item.key)}</span>
            <b>{figure(item, total)}</b>
          </div>
          <i style={{ width: percent(item.value, items[0].value) }} />
        </li>
      ))}
    </ol>
  );
}

/**
 * Settings → Usage, after Claude Code's `/stats`: the headline figures for
 * the range picked beside the title, the last half year as GitHub draws
 * commits, then which models, which hours, which folders and which tools.
 */
export function UsagePane() {
  useT();
  const { rows, error } = useUsage();
  const [range, setRange] = useState<UsageRange>("all");
  const map = useMemo(() => usageHeatmap(rows ?? [], new Date()), [rows]);
  const stats = useMemo(() => usageStats(rows ?? [], range, new Date()), [rows, range]);
  const peak = stats.hours.indexOf(Math.max(...stats.hours));

  // Label, figure, the line under it, and what hovering says beyond that.
  const tiles: [string, string, string, string?][] = [
    [
      t("ui.usage.tokens"),
      formatTokens(stats.total),
      t("ui.usage.tokens.cached", { percent: percent(stats.cached, stats.total) }),
      t("ui.usage.tokens.output", { tokens: formatTokens(stats.completion) }),
    ],
    [
      t("ui.usage.sessions"),
      `${stats.sessions}`,
      t("ui.usage.sessions.active", { days: days(stats.activeDays), of: days(stats.days) }),
    ],
    [t("ui.usage.prompts"), `${stats.prompts}`, t("ui.usage.prompts.per", { ratio: ratio(stats.prompts, stats.sessions) })],
    [
      t("ui.usage.tools"),
      `${stats.toolCalls}`,
      t("ui.usage.tools.per", { ratio: ratio(stats.toolCalls, stats.prompts) }),
    ],
  ];
  const activity: [string, string][] = [
    [t("ui.usage.streak.current"), days(stats.currentStreak)],
    [t("ui.usage.streak.longest"), days(stats.longestStreak)],
    [t("ui.usage.day.most_active"), stats.mostActive ? shortDay(stats.mostActive) : "—"],
    [t("ui.usage.day.per_active"), formatTokens(stats.activeDays ? Math.round(stats.total / stats.activeDays) : 0)],
  ];

  return (
    <div className="usage">
      <header className="usage-header">
        <h3 className="usage-title">{t("ui.usage.title")}</h3>
        <div className="usage-ranges" role="radiogroup" aria-label={t("ui.usage.range")}>
          {RANGES.map(({ value, label }) => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={range === value}
              className={`usage-range${range === value ? " active" : ""}`}
              onClick={() => setRange(value)}
            >
              {t(label)}
            </button>
          ))}
        </div>
      </header>

      {error && <p className="usage-error">{error}</p>}

      <dl className="usage-tiles">
        {tiles.map(([label, value, note, more]) => (
          <div key={label} className="usage-tile" title={more}>
            <dt>{label}</dt>
            <dd>{value}</dd>
            <dd className="usage-tile-note">{note}</dd>
          </div>
        ))}
      </dl>

      <Card title={t("ui.usage.activity")} aside={t("ui.usage.activity.aside", { weeks: HEATMAP_WEEKS })}>
        {/* One grid across the card: a column of weekday names, then a
            column per week sharing the rest, square cells. */}
        <div
          className="usage-map"
          role="grid"
          aria-label={t("ui.usage.per_day")}
          style={{ gridTemplateColumns: `auto repeat(${map.weeks.length}, minmax(0, 1fr))` }}
        >
          {map.months.map(
            (month, i) =>
              month && (
                <span key={`m${i}`} className="usage-month" aria-hidden style={{ gridColumn: i + 2, gridRow: 1 }}>
                  {month}
                </span>
              ),
          )}
          {WEEKDAYS.map((name, j) => (
            <span key={`d${j}`} className="usage-weekday" aria-hidden style={{ gridColumn: 1, gridRow: j + 2 }}>
              {name && t(name as MessageKey)}
            </span>
          ))}
          {map.weeks.map((week, i) => (
            <div className="usage-week" role="row" key={i}>
              {week.map((day, j) => day && <Cell key={j} day={day} at={{ gridColumn: i + 2, gridRow: j + 2 }} />)}
            </div>
          ))}
        </div>
        <div className="usage-legend" aria-hidden>
          {t("ui.usage.legend.less")}
          {[0, 1, 2, 3, 4].map((level) => (
            <span key={level} className={`usage-cell level-${level}`} />
          ))}
          {t("ui.usage.legend.more")}
        </div>
        <dl className="usage-facts">
          {activity.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      </Card>

      <div className="usage-pair">
        <Card title={t("ui.usage.models")}>
          <Ranking items={stats.topModels} name={(key) => key} figure={(m, total) => percent(m.value, total)} />
        </Card>
        <Card title={t("ui.usage.peak")} aside={stats.hours[peak] > 0 ? `${hourLabel(peak)}–${hourLabel((peak + 1) % 24)}` : undefined}>
          <div className="usage-bars" role="img" aria-label={t("ui.usage.by_hour")}>
            {stats.hours.map((tokens, h) => (
              <span
                key={h}
                className={h === peak && tokens > 0 ? "peak" : undefined}
                style={{ height: `${stats.hours[peak] ? Math.max((tokens / stats.hours[peak]) * 100, tokens ? 6 : 0) : 0}%` }}
                title={t("ui.usage.hour_tokens", { hour: hourLabel(h), tokens: formatTokens(tokens) })}
              />
            ))}
          </div>
          <div className="usage-bar-labels" aria-hidden>
            <span>00</span>
            <span>06</span>
            <span>12</span>
            <span>18</span>
            <span>24</span>
          </div>
        </Card>
      </div>

      <div className="usage-pair">
        <Card title={t("ui.usage.projects")}>
          <Ranking items={stats.topProjects} name={projectName} figure={(p, total) => percent(p.value, total)} />
        </Card>
        <Card title={t("ui.usage.tools_card")}>
          <Ranking items={stats.topTools} name={(key) => key} figure={(t) => `${t.value}`} />
        </Card>
      </div>

      <p className="usage-note">
        {t("ui.usage.note")}
      </p>
    </div>
  );
}

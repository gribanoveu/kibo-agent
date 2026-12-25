import { useMemo, useState, type CSSProperties, type ReactNode } from "react";
import { CalendarDays } from "lucide-react";
import { useUsage } from "../../hooks/usage/useUsage";
import {
  HEATMAP_WEEKS,
  TOP_MODELS,
  barWidth,
  percent,
  shortDay,
  usageHeatmap,
  usageReport,
  usageStats,
  type Ranked,
  type UsageDay,
  type UsageRange,
} from "../../lib/usage";
import { formatTokens } from "../chat/thread/ChatPanel";
import { t, useT, locale, type MessageKey, type PluralBase } from "../../lib/ui/i18n";
import "./UsageHeatmap.css";

const RANGES: { value: UsageRange; label: MessageKey }[] = [
  { value: "all", label: "ui.usage.range.all" },
  { value: "30", label: "ui.usage.range.30" },
  { value: "7", label: "ui.usage.range.7" },
];

const WEEKDAYS = ["ui.usage.weekday.mon", "", "ui.usage.weekday.wed", "", "ui.usage.weekday.fri", "", ""];

const days = (n: number) => t("ui.usage.days" as PluralBase, { count: n });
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

/** The leaders of one counter, each with its share of the leader as a fill
    in a faint track under the row, and an optional small note under the
    name — a model's cache share, a tool's error share. `bars={false}` for a
    list that decodes a chart above it: the chart is the picture already. */
function Ranking({ items, name, figure, note, bars = true }: { items: Ranked[]; name: (key: string) => string; figure: (item: Ranked, total: number) => ReactNode; note?: (item: Ranked) => string | null; bars?: boolean }) {
  const total = items.reduce((sum, i) => sum + i.value, 0);
  if (!items.length) return <p className="usage-none">{t("ui.usage.nothing")}</p>;
  return (
    <ol className="usage-ranking">
      {items.map((item) => {
        const aside = note?.(item);
        return (
          <li key={item.key} title={item.key || name(item.key)}>
            <div>
              <span>{name(item.key)}</span>
              <b>{figure(item, total)}</b>
            </div>
            {aside && <em className="usage-ranking-note">{aside}</em>}
            {bars && (
              <i className="usage-ranking-bar">
                <span style={{ width: barWidth(item.value, items[0].value) }} />
              </i>
            )}
          </li>
        );
      })}
    </ol>
  );
}

/**
 * Settings → Usage, after Claude Code's `/stats`: the headline figures for
 * the range picked beside the title, the last half year as GitHub draws
 * commits, then which models, which hours, which folders and which tools.
 * Everything is derived from one serializable report (`usageReport`) — the
 * same object a future server sync can send as is.
 */
export function UsagePane() {
  useT();
  const { rows, version, error } = useUsage();
  const [range, setRange] = useState<UsageRange>("all");
  const report = useMemo(() => usageReport(rows ?? [], range, new Date(), version), [rows, range, version]);
  const map = useMemo(() => usageHeatmap(report.days, new Date()), [report]);
  const stats = useMemo(() => usageStats(report.days, range, new Date()), [report, range]);
  const peak = stats.hours.indexOf(Math.max(...stats.hours));
  const weekdayPeak = stats.weekdays.indexOf(Math.max(...stats.weekdays));
  // 1 Jan 2024 was a Monday — the anchor the weekday names are counted from.
  const weekdayName = new Date(2024, 0, 1 + weekdayPeak).toLocaleString(locale(), { weekday: "long" });

  // Label, figure, the lines under it, and what hovering says beyond that.
  const tiles: { label: string; value: string; notes: string[]; tip?: string }[] = [
    {
      label: t("ui.usage.tokens"),
      value: formatTokens(stats.total),
      notes: [
        t("ui.usage.tokens.cached", { percent: percent(stats.cached, stats.total) }),
        ...(stats.subagent > 0
          ? [t("ui.usage.tokens.helpers", { tokens: formatTokens(stats.subagent), percent: percent(stats.subagent, stats.total) })]
          : []),
      ],
      tip:
        stats.reasoning > 0
          ? t("ui.usage.tokens.output_reasoning", { tokens: formatTokens(stats.completion), reasoning: formatTokens(stats.reasoning) })
          : t("ui.usage.tokens.output", { tokens: formatTokens(stats.completion) }),
    },
    {
      label: t("ui.usage.sessions"),
      value: `${stats.sessions}`,
      notes: [t("ui.usage.sessions.active", { days: days(stats.activeDays), of: days(stats.days) })],
    },
    {
      label: t("ui.usage.prompts"),
      value: `${stats.prompts}`,
      notes: [
        t("ui.usage.prompts.per", { ratio: ratio(stats.prompts, stats.sessions) }),
        ...(stats.rounds > 0 ? [t("ui.usage.prompts.rounds", { ratio: ratio(stats.rounds, stats.prompts) })] : []),
      ],
    },
    {
      label: t("ui.usage.tools"),
      value: `${stats.toolCalls}`,
      notes: [t("ui.usage.tools.per", { ratio: ratio(stats.toolCalls, stats.prompts) })],
    },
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
        {tiles.map(({ label, value, notes, tip }) => (
          <div key={label} className="usage-tile" title={tip}>
            <dt>{label}</dt>
            <dd>{value}</dd>
            {notes.map((note) => (
              <dd key={note} className="usage-tile-note">
                {note}
              </dd>
            ))}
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
        <Card title={t("ui.usage.models")} aside={t("ui.usage.models.top", { count: TOP_MODELS })}>
          <Ranking
            items={stats.topModels}
            name={(key) => key}
            figure={(m, total) => (
              <>
                {formatTokens(m.value)} <em>· {percent(m.value, total)}</em>
              </>
            )}
            note={(m) => {
              const cached = stats.modelCached.find(({ key }) => key === m.key)?.value ?? 0;
              return cached > 0 ? t("ui.usage.models.cache", { percent: percent(cached, m.value) }) : null;
            }}
          />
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
          {stats.total > 0 && (
            <div className="usage-peak-facts">
              <Ranking
                items={stats.topHours}
                bars={false}
                name={(key) => `${hourLabel(Number(key))}–${hourLabel((Number(key) + 1) % 24)}`}
                figure={(h) => (
                  <>
                    {formatTokens(h.value)} <em>· {percent(h.value, stats.total)}</em>
                  </>
                )}
              />
              <div
                className="usage-peak-weekday"
                role="img"
                aria-label={`${t("ui.usage.peak.weekday")}: ${weekdayName}, ${percent(stats.weekdays[weekdayPeak], stats.total)}`}
                title={t("ui.usage.peak.weekday")}
              >
                <div>
                  <span>
                    <CalendarDays size={12} className="usage-peak-weekday-icon" aria-hidden />
                    {weekdayName}
                  </span>
                  <b>{percent(stats.weekdays[weekdayPeak], stats.total)}</b>
                </div>
                <i className="usage-ranking-bar">
                  <span style={{ width: barWidth(stats.weekdays[weekdayPeak], stats.total) }} />
                </i>
              </div>
            </div>
          )}
        </Card>
      </div>

      <div className="usage-pair">
        <Card title={t("ui.usage.projects")}>
          <Ranking items={stats.topProjects} name={projectName} figure={(p, total) => percent(p.value, total)} />
        </Card>
        <Card title={t("ui.usage.tools_card")}>
          <Ranking
            items={stats.topTools}
            name={(key) => key}
            figure={(tool) => `${tool.value}`}
            note={(tool) => {
              const errors = stats.toolErrors.find(({ key }) => key === tool.key)?.value ?? 0;
              return errors > 0 ? t("ui.usage.tools.errors", { percent: percent(errors, tool.value) }) : null;
            }}
          />
        </Card>
      </div>

      <Card title={t("ui.usage.folders")}>
        <Ranking items={stats.topFolders} name={projectName} figure={(f, total) => (
          <>
            {formatTokens(f.value)} <em>· {percent(f.value, total)}</em>
          </>
        )} />
      </Card>

      <p className="usage-note">
        {t("ui.usage.note")}
      </p>
    </div>
  );
}

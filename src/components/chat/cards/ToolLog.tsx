import { useState } from "react";
import { Dropdown } from "../../ui/Dropdown";
import { LABELS, toolLabel } from "../../../lib/chat/describeTool";
import type { CallStatus, ToolLogFilter, ToolLogRow } from "../../../lib/chat/toolLog";
import "./ToolLog.css";
import { t, useT, type MessageKey, locale } from "../../../lib/ui/i18n";
import "../../ui/Segmented.css";

type Props = {
  rows: ToolLogRow[];
  total: number;
  filter: ToolLogFilter;
  onFilter: (filter: ToolLogFilter) => void;
  onMore: () => void;
  onClear: () => void;
  enabled: boolean;
  onToggle: (enabled: boolean) => void;
  error: string | null;
};

const STATUSES: { value: string; label: MessageKey }[] = [
  { value: "", label: "ui.log.all_outcomes" },
  { value: "ok", label: "ui.log.ok" },
  { value: "error", label: "ui.log.error" },
  { value: "denied", label: "ui.log.denied" },
];

const TONE: Record<CallStatus, string> = { ok: "ok", error: "bad", denied: "warn" };

/** A row's own word for how the call ended. */
const STATUS_LABEL: Record<CallStatus, MessageKey> = {
  ok: "ui.log.ok",
  error: "ui.log.error",
  denied: "ui.log.denied",
};

/** What the call was about, in one line: the path, the command, the query or the skill. */
function target(row: ToolLogRow): string {
  const args = row.args?.args ?? {};
  for (const key of ["path", "command", "query", "pattern", "name"]) {
    if (typeof args[key] === "string") return args[key] as string;
  }
  return row.args === null ? t("ui.log.unparsed") : "";
}

function time(tsMs: number): string {
  const at = new Date(tsMs);
  const clock = at.toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  return at.toDateString() === new Date().toDateString() ? clock : `${at.toLocaleDateString(locale())} ${clock}`;
}

function Row({ row }: { row: ToolLogRow }) {
  const [open, setOpen] = useState(false);
  return (
    <li className={`log-row${open ? " open" : ""}`}>
      <button type="button" className="log-head" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span className="log-time">{time(row.tsMs)}</span>
        <span className="log-tool">{toolLabel(row.tool)}</span>
        <span className="log-target">{target(row)}</span>
        <span className={`log-status ${TONE[row.status]}`}>{t(STATUS_LABEL[row.status])}</span>
        <span className="log-ms">{row.durationMs} ms</span>
      </button>
      {open && (
        <div className="log-detail">
          <div className="log-meta">
            {row.providerId} · {row.model} · {t("ui.log.round", { round: row.round })} · {row.repoRoot}
          </div>
          {row.error && <div className="log-error">{row.error}</div>}
          <pre>{JSON.stringify(row.args, null, 2)}</pre>
          {row.result !== null && row.result !== undefined && <pre>{JSON.stringify(row.result, null, 2)}</pre>}
        </div>
      )}
    </li>
  );
}

/** The log window's body: filters, the rows, and the switch. Never shows file content — the log holds none. */
export function ToolLog({ rows, total, filter, onFilter, onMore, onClear, enabled, onToggle, error }: Props) {
  useT();
  // Emptying is irreversible, so it takes a second press.
  const [confirming, setConfirming] = useState(false);
  const tools = [
    { value: "", label: t("ui.log.all_tools") },
    ...Object.keys(LABELS).map((wire) => ({ value: wire, label: toolLabel(wire) })),
  ];

  return (
    <div className="tool-log">
      <div className="log-filters">
        <Dropdown
          label={filter.tool ? toolLabel(filter.tool) : t("ui.log.all_tools")}
          options={tools}
          value={filter.tool ?? ""}
          onPick={(tool) => onFilter({ ...filter, tool: tool || undefined })}
        />
        <Dropdown
          label={
            filter.status
              ? t(STATUSES.find((s) => s.value === filter.status)?.label ?? "ui.log.all_outcomes")
              : t("ui.log.all_outcomes")
          }
          options={STATUSES.map(({ value, label }) => ({ value, label: t(label) }))}
          value={filter.status ?? ""}
          onPick={(status) => onFilter({ ...filter, status: (status || undefined) as CallStatus | undefined })}
        />
        <input
          className="log-search"
          type="search"
          placeholder={t("ui.log.search")}
          aria-label={t("ui.log.search.aria")}
          value={filter.search ?? ""}
          onChange={(e) => onFilter({ ...filter, search: e.target.value || undefined })}
        />
      </div>

      {error && <div className="log-error">{error}</div>}
      {rows.length === 0 ? (
        <div className="empty">{enabled ? t("ui.log.empty.match") : t("ui.log.empty.off")}</div>
      ) : (
        <ul className="log-rows">
          {rows.map((row) => (
            <Row key={row.id} row={row} />
          ))}
        </ul>
      )}

      <div className="log-foot">
        <span className="log-count">{t("ui.log.count", { shown: rows.length, total })}</span>
        {rows.length < total && (
          <button type="button" className="btn btn-ghost" onClick={onMore}>
            {t("ui.log.more")}
          </button>
        )}
        <div className="segmented" role="radiogroup" aria-label={t("ui.log.record")}>
          {[
            ["ui.log.recording", true],
            ["ui.log.off", false],
          ].map(([label, value]) => (
            <button
              key={String(label)}
              type="button"
              role="radio"
              aria-checked={enabled === value}
              className={`segment${enabled === value ? " active" : ""}`}
              onClick={() => onToggle(Boolean(value))}
            >
              {t(label as MessageKey)}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="btn btn-ghost"
          disabled={total === 0}
          onClick={() => {
            if (!confirming) return setConfirming(true);
            setConfirming(false);
            onClear();
          }}
          onBlur={() => setConfirming(false)}
        >
          {confirming ? t("ui.log.clear.confirm", { count: total }) : t("ui.log.clear")}
        </button>
      </div>
    </div>
  );
}

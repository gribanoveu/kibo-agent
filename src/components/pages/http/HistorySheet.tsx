import { useMemo, useState } from "react";
import { errorText, t, useT } from "../../../lib/ui/i18n";
import {
  Bot,
  ChevronDown,
  ChevronRight,
} from "lucide-react";
import { CodeEditor } from "../../workspace/files/CodeEditor";
import type { HttpHistoryEntry, HttpOutcome } from "../../../lib/pages/http/httpCommands";
import {
  asHttpText,
  contentTypeOf,
  pretty,
  statusTone,
  type Pair,
} from "../../../lib/pages/http/httpClient";
import { MethodBadge } from "./CollectionTree";

export function ago(at: number): string {
  const minutes = Math.round((Date.now() - at) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.round(hours / 24)}d`;
}

/** Opening a send's request from the history, if it is still there. */
export type Opening = { canOpen: (requestId: string) => boolean; onOpen: (requestId: string) => void };

export const pairs = (headers: [string, string][]): Pair[] => headers.map(([key, value]) => ({ key, value }));
export const statusOf = (outcome: HttpOutcome) => (outcome.kind === "response" ? outcome.status : null);

export function HistoryList({ entries, ...opening }: { entries: HttpHistoryEntry[] | null } & Opening) {
  useT();
  const [shown, setShown] = useState<string | null>(null);
  if (entries === null) return <p className="http-quiet">{t("ui.http.reading")}</p>;
  if (entries.length === 0) return <p className="http-quiet">{t("ui.http.nothing_sent")}</p>;
  return (
    <ul className="http-history">
      {entries.map((h) => (
        <HistoryRow key={h.id} entry={h} expanded={shown === h.id} onToggle={() => setShown(shown === h.id ? null : h.id)} {...opening} />
      ))}
    </ul>
  );
}

export function HistoryRow({ entry, expanded, onToggle, ...opening }: { entry: HttpHistoryEntry; expanded: boolean; onToggle: () => void } & Opening) {
  const path = entry.templateUrl.replace(/^\{\{baseUrl\}\}/, "");
  useT();
  const where = entry.environment ?? t("ui.http.no_environment_lower");
  const status = statusOf(entry.outcome);
  return (
    <li>
      <button
        type="button"
        className={`http-tree-row http-history-row${expanded ? " on" : ""}`}
        aria-expanded={expanded}
        title={`${t("ui.http.history_title", { method: entry.request.method, url: entry.templateUrl, where })}${entry.agentChat ? t("ui.http.history_title_agent", { chat: entry.agentChat }) : ""}`}
        onClick={onToggle}
      >
        {expanded ? <ChevronDown size={13} className="http-tree-chevron" /> : <ChevronRight size={13} className="http-tree-chevron" />}
        <MethodBadge method={entry.request.method} />
        <span className="http-tree-name http-mono">{path}</span>
        <span className="http-quiet">{where}</span>
        {entry.agentChat && <Bot size={12} className="http-tree-mark" aria-label={t("ui.http.sent_by_agent")} />}
        {status === null ? (
          <span className="http-status-text http-tone-server">{t("ui.http.failed_status")}</span>
        ) : (
          <span className={`http-status-text http-tone-${statusTone(status)}`}>{status}</span>
        )}
        <span className="http-quiet">{ago(entry.at)}</span>
      </button>
      {expanded && <Exchange entry={entry} {...opening} />}
    </li>
  );
}

/** One send in full: the request as it left, a secret masked, and what came back. */
export function Exchange({ entry, canOpen, onOpen }: { entry: HttpHistoryEntry } & Opening) {
  useT();
  const { request, outcome } = entry;
  const response = outcome.kind === "response" ? outcome : null;
  const body = useMemo(() => (response && entry.responseBody ? pretty(entry.responseBody, contentTypeOf(response.headers)) : null), [response, entry.responseBody]);
  const requestId = entry.requestId && canOpen(entry.requestId) ? entry.requestId : null;
  return (
    <div className="http-exchange">
      <div className="http-exchange-head">
        <span className="http-label">{t("ui.http.request")}</span>
        <span className="http-quiet">
          {new Date(entry.at).toLocaleString()} · {entry.environment ?? t("ui.http.no_environment_lower")}
          {entry.agentChat && t("ui.http.the_agent_in", { chat: entry.agentChat })}
        </span>
        <span className="http-spacer" />
        {requestId && (
          <button type="button" className="http-bar-button" onClick={() => onOpen(requestId)}>
            {t("ui.http.open_request")}
          </button>
        )}
      </div>
      <div className="http-code-box http-code-box-log">
        <CodeEditor text={asHttpText(`${request.method} ${request.url}`, pairs(request.headers), request.body)} language="http" numbered={false} label={t("ui.http.request")} />
      </div>
      <div className="http-exchange-head">
        <span className="http-label">{t("ui.http.response")}</span>
        {response && <span className="http-quiet">{response.elapsedMs} ms</span>}
      </div>
      {response ? (
        <div className="http-code-box http-code-box-log">
          <CodeEditor text={asHttpText(`HTTP/1.1 ${response.status}`, pairs(response.headers), body)} language="http" numbered={false} label={t("ui.http.response")} />
        </div>
      ) : (
        <p className="http-error">{outcome.kind === "failed" && errorText(outcome.error)}</p>
      )}
    </div>
  );
}


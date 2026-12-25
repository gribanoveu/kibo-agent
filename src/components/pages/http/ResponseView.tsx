import { errorText, t, useT, type PluralBase } from "../../../lib/ui/i18n";
import {
  Check,
  Copy,
  Download,
  FileCode2,
  Loader2,
  Minus,
  X,
} from "lucide-react";
import { CodeEditor } from "../../workspace/files/CodeEditor";
import { type Sent } from "../../../hooks/pages/http/useHttpClient";
import { useCopied } from "../../../hooks/ui/useCopied";
import type { HttpScriptReport, HttpTestResult } from "../../../lib/pages/http/httpCommands";
import {
  contentTypeOf,
  pretty,
  responseLanguage,
  sizeLabel,
  statusTone,
} from "../../../lib/pages/http/httpClient";
import { TabsRow } from "./TabsRow";
import type { TabFace } from "./TabsRow";
import { AddCertificate } from "./Certificates";

export type ResTab = "body" | "headers" | "tests";

/** `14:32` today, `27 Oct 14:32` before. */
export function receivedAt(at: number): string {
  const d = new Date(at);
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return d.toDateString() === new Date().toDateString() ? time : `${d.toLocaleDateString([], { day: "numeric", month: "short" })} ${time}`;
}

/** What the scripts of a send said: the tests, what stopped them, their console. */
export function ScriptResults({ report, scripts }: { report: HttpScriptReport; scripts: boolean }) {
  useT();
  const { tests, console: lines, error } = report;
  if (!tests.length && !lines.length && !error) return <p className="http-quiet">{scripts ? t("ui.http.no_tests") : t("ui.http.no_scripts")}</p>;
  return (
    <>
      {error && <p className="http-error">{error}</p>}
      {tests.length > 0 && (
        <ul className="http-tests" aria-label={t("ui.http.tests")}>
          {tests.map((t, i) => (
            // By place: two tests can share a name.
            <li key={i} className={`http-test http-test-${testState(t)}`}>
              {t.skipped ? <Minus size={13} /> : t.passed ? <Check size={13} /> : <X size={13} />}
              <span>
                {t.name}
                {t.error && <span className="http-test-error">{t.error}</span>}
              </span>
            </li>
          ))}
        </ul>
      )}
      {lines.length > 0 && (
        <ol className="http-console" aria-label={t("ui.http.console")}>
          {lines.map((line, i) => (
            <li key={i} className={`http-mono http-console-${line.level}`}>
              {line.text}
            </li>
          ))}
        </ol>
      )}
    </>
  );
}

export const testState = (t: HttpTestResult) => (t.skipped ? "skipped" : t.passed ? "passed" : "failed");

/** The answer's own tabs — what came back, its headers, its scripts' tests. In the card's
    header the window can be narrower than the row, and what does not fit waits in its "⋯". */
export function ResponseTabs({ sent, tab, onTab, fitted = false }: { sent: Sent | undefined; tab: ResTab; onTab: (tab: ResTab) => void; fitted?: boolean }) {
  useT();
  const view = sent?.view;
  const report = view?.scripts;
  const response = view?.outcome.kind === "response" ? view.outcome : null;
  const failed = (report?.tests.filter((t) => testState(t) === "failed").length ?? 0) + (report?.error ? 1 : 0);
  const count = (n: number | undefined) => (n ? <span className="http-count">{n}</span> : null);
  const faces: TabFace<ResTab>[] = [
    { id: "body", label: t("ui.http.response"), menu: t("ui.http.response") },
    { id: "headers", label: t("ui.http.headers"), menu: t("ui.http.headers"), extra: count(response?.headers.length) },
    {
      id: "tests",
      label: t("ui.http.tests"),
      menu: t("ui.http.tests"),
      extra: failed ? <span className="http-count http-count-failed">{t("ui.http.failed_tests", { count: failed })}</span> : count(report?.tests.length),
    },
  ];
  return <TabsRow label={t("ui.http.response")} items={faces} value={tab} onPick={onTab} fitted={fitted} />;
}

/** What the answer says, in the shapes its head and its body draw. */
export function readAnswer(sent: Sent | undefined) {
  const view = sent?.view;
  const response = view?.outcome.kind === "response" ? view.outcome : null;
  const contentType = response ? contentTypeOf(response.headers) : "";
  // Undefined when there is no text to show: nothing came back, or not text.
  const body = response && view?.body != null ? pretty(view.body, contentType) : undefined;
  return { view, response, contentType, body, language: responseLanguage(body ?? "", contentType), report: view?.scripts };
}

export type Answer = ReturnType<typeof readAnswer>;

/**
 * The answer's head: its tabs, the status it came back with, and what can be done with it.
 * Under the request or beside it, it is the head of the answer's section; on tabs it is the
 * card's header, on the far side of the switch and as narrow as the request's — so its tabs
 * go into the header's "⋯" as the request's do.
 */
export function ResponseHead({
  answer,
  sent,
  scripts,
  tab,
  onTab,
  onSave,
  fitted = false,
}: {
  answer: Answer;
  sent: Sent | undefined;
  scripts: boolean;
  tab: ResTab;
  onTab: (tab: ResTab) => void;
  onSave: () => void;
  /** The card's header: the tabs it has no room for wait in its "⋯". */
  fitted?: boolean;
}) {
  useT();
  const { view, response, body } = answer;
  const { copied, copy } = useCopied();
  return (
    <>
      <ResponseTabs sent={sent} tab={tab} onTab={onTab} fitted={fitted} />
      <span className="http-spacer" />
      {/* A script can wait on a timer or on pm.sendRequest for up to a minute. */}
      {sent?.busy && scripts && <span className="http-quiet">{t("ui.http.scripts_waiting")}</span>}
      {sent?.busy && <Loader2 size={13} className="http-spin" />}
      {response && <span className={`http-status http-tone-${statusTone(response.status)}`}>{response.status}</span>}
      {view && (
        <span className="http-quiet http-response-meta" title={t("ui.http.received", { at: new Date(view.at).toLocaleString() }) + (view.environment ? t("ui.http.received_from", { environment: view.environment }) : "")}>
          {[response && `${response.elapsedMs} ms`, response && sizeLabel(view.size), receivedAt(view.at), view.environment].filter(Boolean).join(" · ")}
        </span>
      )}
      {body !== undefined && (
        <button type="button" className="http-icon-button" title={copied ? t("ui.http.copied") : t("ui.http.copy_body")} aria-label={t("ui.http.copy_body")} onClick={() => copy(body)}>
          {copied ? <Check size={13} /> : <Copy size={13} />}
        </button>
      )}
      {/* The body goes as bytes from the backend; the extension follows what the stand sent. */}
      {response && (
        <button type="button" className="http-icon-button" title={t("ui.http.save_response_why")} aria-label={t("ui.http.save_response")} onClick={onSave}>
          <Download size={13} />
        </button>
      )}
    </>
  );
}

/** What the answer's tabs show. */
export function ResponseBody({
  answer,
  sent,
  environment,
  address,
  tab,
  scripts,
  onShowScripts,
}: {
  answer: Answer;
  sent: Sent | undefined;
  environment: string | null;
  address: string;
  tab: ResTab;
  scripts: boolean;
  onShowScripts: () => void;
}) {
  useT();
  const { view, response, contentType, body, report } = answer;
  return (
    <div className="http-response-body">
      {sent?.notSent && <p className="http-error">{sent.notSent}</p>}
      {view?.outcome.kind === "failed" && (
        <div className="http-failed">
          <p className="http-error">{errorText(view.outcome.error)}</p>
          {/* A refused handshake is fixed by the stand's own certificate, and this is where the
              user meets it: taken from the address the request went to, not typed in by hand. */}
          {view.outcome.error.code === "http.stand.certificate" && environment && (
            <AddCertificate environment={environment} address={address} />
          )}
        </div>
      )}
      {!view && !sent?.busy && !sent?.notSent && <p className="http-quiet http-empty">{t("ui.http.send_to_see")}</p>}
      {report && report.off.length > 0 && (
        <p className="http-note">
          <FileCode2 size={13} />
          <span title={report.off.join("\n")}>
            {t("ui.http.off_scripts" as PluralBase, { count: report.off.length })}
          </span>
          <span className="http-spacer" />
          <button type="button" className="http-bar-button" onClick={onShowScripts}>
            {t("ui.http.show_scripts")}
          </button>
        </p>
      )}
      {response?.redirects && <p className="http-quiet http-mono" title={t("ui.http.redirected_through")}>{[...response.redirects, response.url].join(" → ")}</p>}
      {response && tab === "body" &&
        (body ? (
          <div className="http-code-box http-code-box-fill">
            <CodeEditor text={body} language={answer.language} label={t("ui.http.response_body")} />
          </div>
        ) : (
          <p className="http-quiet">{view && view.size > 0 ? t("ui.http.not_text", { size: sizeLabel(view.size), type: contentType ? t("ui.http.of_type", { type: contentType }) : "" }) : t("ui.http.no_body_short")}</p>
        ))}
      {response && tab === "headers" && (
        <table className="http-pairs http-pairs-read">
          <tbody>
            {response.headers.map(([key, value], i) => (
              // By place: a header can come more than once (`Set-Cookie`).
              <tr key={i}>
                <td className="http-mono">{key}</td>
                <td className="http-mono">{value}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {report && tab === "tests" && <ScriptResults report={report} scripts={scripts} />}
    </div>
  );
}

/** The answer as one section — under the request or beside it: its head, and what it shows. */
export function ResponseView({
  answer,
  sent,
  scripts,
  onShowScripts,
  environment,
  address,
  tab,
  onTab,
  onSave,
}: {
  answer: Answer;
  sent: Sent | undefined;
  scripts: boolean;
  onShowScripts: () => void;
  environment: string | null;
  address: string;
  tab: ResTab;
  onTab: (tab: ResTab) => void;
  onSave: () => void;
}) {
  useT();
  return (
    <section className="http-response" aria-label={t("ui.http.response")} aria-busy={sent?.busy}>
      <div className="http-response-head">
        <ResponseHead answer={answer} sent={sent} scripts={scripts} tab={tab} onTab={onTab} onSave={onSave} />
      </div>
      <ResponseBody answer={answer} sent={sent} environment={environment} address={address} tab={tab} scripts={scripts} onShowScripts={onShowScripts} />
    </section>
  );
}


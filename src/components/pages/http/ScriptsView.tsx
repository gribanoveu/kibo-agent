import { useMemo, useState } from "react";
import { t, useT, type MessageKey, type PluralBase } from "../../../lib/ui/i18n";
import {
  FilePen,
  Info,
  ShieldAlert,
} from "lucide-react";
import { CodeEditor } from "../../workspace/files/CodeEditor";
import { type PmScope } from "../../../lib/pages/http/pmCompletions";
import { Switch } from "../../ui/Switch";
import { Modal } from "../../ui/Modal";
import { DiffView } from "../../workspace/git/DiffView";
import { fileRows } from "../../../lib/workspace/diffRows";
import type { HttpDraftReport, HttpScriptDraft, HttpScriptState } from "../../../lib/pages/http/httpCommands";
import {
  levelOf,
  type Collection,
} from "../../../lib/pages/http/httpClient";
import { NO_DRAFTS } from "./CollectionTree";
import { scriptCompletion } from "./VarInput";
import { receivedAt, ScriptResults } from "./ResponseView";

export const KIND = { prerequest: "ui.http.pre_request", test: "ui.http.post_response" } as const;

/** A level of the tree, as the window calls it — `of` where a sentence goes on ("deletes the {level}"), `nom` where it stands alone. */
export const kindOf = (kind: string | undefined, which: "of" | "nom" = "of"): MessageKey =>
  kind === "folder" ? (which === "of" ? "ui.http.kind_folder" : "ui.http.kind_folder_nom") : kind === "collection" ? (which === "of" ? "ui.http.kind_collection" : "ui.http.kind_collection_nom") : which === "of" ? "ui.http.kind_request" : "ui.http.kind_request_nom";

/** `Orders · pre-request`, or the request's own `Pre-request`. */
export function scriptLabel(collection: Collection, s: HttpScriptState) {
  const level = levelOf(collection, s.item);
  const kind = t(KIND[s.listen]);
  return level?.kind === "request" ? kind : `${level?.name ?? "?"} · ${kind.toLowerCase()}`;
}

/**
 * The scripts that run with this request, picked one at a time, as the Body tab picks its mode;
 * each with its switch (HC-11a). The code shown is the backend's — what runs and what the switch
 * turns on — not read again here. A collection's or folder's switch is for all its requests.
 * The request's own two are there even empty, and are edited here (HC-11b).
 */
export function ScriptsView({
  collection,
  request,
  chain,
  all,
  typed,
  onTurn,
  onEdit,
  drafts,
  onApplyDraft,
  onRejectDraft,
  variables,
}: {
  collection: Collection;
  request: string;
  /** What `pm.environment.get('…` offers, by scope: each name by its value, a secret masked. */
  variables: Record<PmScope, ReadonlyMap<string, string>>;
  /** What was typed into requests' own scripts, by `request\nlisten`: shown over what was read. */
  typed: Record<string, string>;
  /** This request's scripts, in the order they are listed. */
  chain: HttpScriptState[];
  /** The whole collection's: what "turn on all" turns on. */
  all: HttpScriptState[];
  onTurn: (hashes: string[], on: boolean) => void;
  onEdit: (listen: "prerequest" | "test", code: string) => void;
  drafts: HttpScriptDraft[];
  onApplyDraft: (draft: HttpScriptDraft) => void;
  onRejectDraft: (draft: HttpScriptDraft) => void;
}) {
  useT();
  // In the order Postman runs them: every level's pre-request, then every level's post-response.
  const scripts = (["prerequest", "test"] as const).flatMap((listen) => {
    const above = chain.filter((s) => s.listen === listen && s.item !== request);
    const own = chain.find((s) => s.listen === listen && s.item === request);
    return [
      ...above.map((state) => ({ id: `${state.item ?? "collection"}-${listen}`, listen, own: false, label: scriptLabel(collection, state), text: state.codes.join("\n\n"), state: state as HttpScriptState | undefined })),
      { id: `own-${listen}`, listen, own: true, label: listen === "prerequest" ? t("ui.http.pre_request") : t("ui.http.post_response"), text: typed[`${request}\n${listen}`] ?? own?.codes.join("\n\n") ?? "", state: own },
    ];
  });
  // A draft waiting is what the tab opens on; else the first script there is.
  const [shown, setShown] = useState((scripts.find((s) => s.own && drafts.some((d) => d.listen === s.listen)) ?? scripts.find((s) => s.state) ?? scripts[0]).id);
  const [turningAll, setTurningAll] = useState(false);
  const off = all.filter((s) => !s.on);
  const current = scripts.find((script) => script.id === shown) ?? scripts[0];
  const owner = current.state ? levelOf(collection, current.state.item)?.kind : "request";
  const type = (code: string) => onEdit(current.listen, code);
  // Keyed by what the variables say: typing elsewhere makes new maps of the same values.
  const variablesKey = JSON.stringify(Object.entries(variables).map(([scope, values]) => [scope, [...values]]));
  const suggested = useMemo(() => scriptCompletion(current.listen, variables), [current.listen, variablesKey]);
  const waiting = current.own ? drafts.filter((d) => d.listen === current.listen) : NO_DRAFTS;
  return (
    <div className={`http-form${waiting.length ? " with-drafts" : ""}`}>
      <div className="http-segments" role="tablist" aria-label={t("ui.http.scripts_order")}>
        {scripts.map((script) => (
          <button
            key={script.id}
            type="button"
            role="tab"
            aria-selected={script.id === current.id}
            className={`http-segment${script.id === current.id ? " on" : ""}`}
            onClick={() => setShown(script.id)}
          >
            {script.label}
            {script.state?.on === false && <span className="http-dot http-dot-amber" role="img" aria-label={t("ui.http.off")} />}
            {script.own && drafts.some((d) => d.listen === script.listen) && <span className="http-dot http-dot-accent" role="img" aria-label={t("ui.http.draft_waiting_lower")} />}
          </button>
        ))}
      </div>
      <div className="http-script-bar">
        {current.state ? (
          <label className="http-script-switch">
            <Switch label={t("ui.http.run_named", { name: current.label })} on={current.state.on} onChange={(on) => current.state && onTurn(current.state.hashes, on)} />
            <span>{current.state.on ? t("ui.http.switch_on") : t("ui.http.switch_off")}</span>
          </label>
        ) : (
          <span className="http-quiet">{t("ui.http.script_empty")}</span>
        )}
        {owner && owner !== "request" && <span className="http-quiet">{owner === "folder" ? t("ui.http.script_shared_folder") : t("ui.http.script_shared_collection")}</span>}
        {current.own && current.state?.on === false && <span className="http-quiet">{t("ui.http.edit_leaves_off")}</span>}
        <span className="http-spacer" />
        {off.length > 0 && (
          <button type="button" className="http-bar-button" onClick={() => setTurningAll(true)}>
            {t("ui.http.turn_on_off" as PluralBase, { count: off.length })}
          </button>
        )}
      </div>
      {waiting.length > 0 && (
        <div className="http-drafts">
          {waiting.map((d) => (
            <DraftBlock
              key={d.chat}
              draft={d}
              current={current.text}
              label={current.label}
              alsoOn={all.filter((s) => !s.on && !(s.item === request && s.listen === d.listen) && s.codes.includes(d.code)).map((s) => scriptLabel(collection, s))}
              onApply={onApplyDraft}
              onReject={onRejectDraft}
            />
          ))}
        </div>
      )}
      <div className="http-code-box http-code-box-fill">
        <CodeEditor
          key={current.id}
          text={current.text}
          language="javascript"
          label={current.label}
          onChange={current.own ? type : undefined}
          extensions={current.own ? suggested : undefined}
        />
      </div>
      <Modal
        title={t("ui.http.turn_on_title", { name: collection.name })}
        open={turningAll}
        onClose={() => setTurningAll(false)}
        footer={
          <>
            <button type="button" className="btn btn-ghost" onClick={() => setTurningAll(false)}>
              {t("ui.common.cancel")}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                setTurningAll(false);
                onTurn(
                  off.flatMap((s) => s.hashes),
                  true,
                );
              }}
            >
              {t("ui.http.turn_on_named" as PluralBase, { count: off.length })}
            </button>
          </>
        }
      >
        <p className="http-confirm">
          {t("ui.http.turn_on_why")}
        </p>
        {off.map((s) => {
          const level = levelOf(collection, s.item);
          return (
            <div key={`${s.item ?? "collection"}-${s.listen}`} className="http-script-read">
              <p className="http-quiet">{t("ui.http.script_place", { kind: t(kindOf(level?.kind, "nom")), name: level?.name ?? "?", moment: t(KIND[s.listen]).toLowerCase() })}</p>
              <pre className="http-mono">{s.codes.join("\n\n")}</pre>
            </div>
          );
        })}
      </Modal>
    </div>
  );
}

/** The chat's drafts of one request's scripts. */
export function drafted(drafts: HttpScriptDraft[], collection: string, request: string): HttpScriptDraft[] {
  const these = drafts.filter((d) => d.collection === collection && d.request === request);
  return these.length ? these : NO_DRAFTS;
}

/**
 * A chat's draft of the request's own script (HC-11d): its code, what its run with nothing
 * sent did, and the user's two answers. Moving it shows what it replaces first: it is on
 * from then, and runs on every Send.
 */
export function DraftBlock({
  draft,
  current,
  label,
  alsoOn,
  onApply,
  onReject,
}: {
  draft: HttpScriptDraft;
  current: string;
  label: string;
  /** The scripts off elsewhere in the collection with the same code: moving this one turns them on too. */
  alsoOn: string[];
  onApply: (draft: HttpScriptDraft) => void;
  onReject: (draft: HttpScriptDraft) => void;
}) {
  // What the dialog shows is held as it was opened: a draft the model writes again while it is
  // read is not what the button moves — the backend refuses the one read, as no longer there.
  useT();
  const [moving, setMoving] = useState<{ draft: HttpScriptDraft; current: string; alsoOn: string[] } | null>(null);
  const rows = useMemo(() => (moving ? fileRows(moving.current, moving.draft.code, true) : []), [moving]);
  const { report } = draft;
  return (
    <section className="http-draft" aria-label={t("ui.http.draft_from", { chat: draft.chatTitle })}>
      <div className="http-draft-head">
        <FilePen size={13} className="http-draft-icon" />
        <span className="http-draft-title">{t("ui.http.draft_from", { chat: draft.chatTitle })}</span>
      </div>
      <div className="http-draft-actions">
        <button type="button" className="http-bar-button" onClick={() => onReject(draft)}>
          {t("ui.http.reject")}
        </button>
        <button type="button" className="http-bar-button" onClick={() => setMoving({ draft, current, alsoOn })}>
          {t("ui.http.move_into_request")}
        </button>
      </div>
      <DraftWarnings draft={draft} alsoOn={alsoOn} />
      <DraftRun report={report} />
      {/* A test that fails only because the value is masked, said where its red line is. */}
      {report.masked.length > 0 && (
        <p className="http-draft-note">
          <Info size={13} aria-hidden />
          {t("ui.http.draft_masked", { names: report.masked.join(", ") })}
        </p>
      )}
      <pre className="http-mono http-draft-code">{draft.code}</pre>
      <Modal
        title={t("ui.http.move_draft_title", { moment: label.toLowerCase() })}
        open={moving !== null}
        onClose={() => setMoving(null)}
        footer={
          <>
            <button type="button" className="btn btn-ghost" onClick={() => setMoving(null)}>
              {t("ui.common.cancel")}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                if (moving) onApply(moving.draft);
                setMoving(null);
              }}
            >
              {t("ui.http.move_and_turn_on")}
            </button>
          </>
        }
      >
        {/* What the button does and what it ran on, read together; then the one thing the
            script may do with the secrets it can see; then what to read, and the difference. */}
        <div className="http-draft-move">
          <div className="http-draft-move-why">
            <p className="http-confirm">{t("ui.http.move_draft_why")}</p>
            {moving && (
              <p className="http-quiet">
                {t("ui.http.move_draft_meta", { environment: moving.draft.environment, at: receivedAt(moving.draft.at) })}
              </p>
            )}
          </div>
          <p className="http-draft-caution">
            <ShieldAlert size={14} aria-hidden />
            {t("ui.http.move_draft_secrets")}
          </p>
          {moving && moving.draft.code !== draft.code && (
            <p className="http-error">{t("ui.http.draft_rewritten")}</p>
          )}
          {moving && <DraftWarnings draft={moving.draft} alsoOn={moving.alsoOn} />}
          <DiffView rows={rows} />
        </div>
      </Modal>
    </section>
  );
}

/** Characters that show as nothing, or turn the text around it: code that reads one way and runs another. */
export const INVISIBLE = /[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/;

/**
 * What a draft asks to be read for before it is moved (decision 7): every request it would send
 * that asks to be read — with a hidden value in it, or to a host none of the collection's
 * requests goes to; what it ran blind to; scripts it would turn on with it; code that does not
 * show. The rest of the report — the sends that ask for nothing, what the chat supplied — is the
 * model's to say in the chat, where it has the same report in words.
 */
export function draftWarnings(draft: HttpScriptDraft, alsoOn: string[]): string[] {
  const { report } = draft;
  return [
    ...report.sends
      .filter((s) => s.masked || s.foreign)
      .map((s) => {
        const why = [s.masked && t("ui.http.draft_loud_masked"), s.foreign && t("ui.http.draft_loud_foreign")].filter(Boolean);
        return t("ui.http.draft_sends", { method: s.method, url: s.url }) + t("ui.http.draft_sends_loud", { why: why.join(", ") });
      }),
    ...(report.skipped ? [t("ui.http.draft_skips")] : []),
    // Hidden ones it names: whatever it computed from them was computed from the mask.
    ...(report.hidden.length ? [t("ui.http.draft_hidden", { names: report.hidden.join(", ") })] : []),
    ...(INVISIBLE.test(draft.code) ? [t("ui.http.draft_invisible")] : []),
    ...(alsoOn.length ? [t("ui.http.draft_also_on", { names: alsoOn.join(", ") })] : []),
  ];
}

/** The warnings under the card, and in the dialog that moves it. */
export function DraftWarnings({ draft, alsoOn }: { draft: HttpScriptDraft; alsoOn: string[] }) {
  useT();
  const warnings = draftWarnings(draft, alsoOn);
  if (!warnings.length) return null;
  return (
    <ul className="http-draft-warnings" aria-label={t("ui.http.read_before_moving")}>
      {warnings.map((w, i) => (
        <li key={i} className="http-draft-warning">
          {w}
        </li>
      ))}
    </ul>
  );
}

/** What a draft's run did: its tests and console, what it would write, how the request would change. */
export function DraftRun({ report }: { report: HttpDraftReport }) {
  useT();
  return (
    <>
      <ScriptResults report={{ off: [], tests: report.tests, console: report.console, error: report.error ?? undefined, changed: false }} scripts />
      {report.request.length > 0 && (
        <table className="http-draft-changes" aria-label={t("ui.http.the_request_after")}>
          <tbody>
            {report.request.map((c) => (
              <tr key={c.part}>
                <th scope="row">{c.part}</th>
                <td className="http-mono">{c.before ?? "—"}</td>
                <td className="http-mono">{c.after ?? t("ui.http.removed")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {report.requestError && <p className="http-error">{t("ui.http.request_after_broken", { reason: report.requestError, }) }</p>}
      {report.writes.length > 0 && (
        <p className="http-quiet">{t("ui.http.would_set", { writes: report.writes.map((w) => (w.value === null ? t("ui.http.writes_removed", { scope: w.scope, key: w.key }) : t("ui.http.writes_set", { scope: w.scope, key: w.key, value: w.value }))).join("; ") })}</p>
      )}
    </>
  );
}


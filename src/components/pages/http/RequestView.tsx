import { useEffect, useMemo, useRef, useState } from "react";
import { type Extension } from "@codemirror/state";
import { t, useT, type MessageKey, type PluralBase } from "../../../lib/ui/i18n";
import {
  Check,
  Copy,
  Eye,
  FileCode2,
  Loader2,
  Plus,
  Send,
  Trash2,
  WandSparkles,
  X,
} from "lucide-react";
import { CodeEditor } from "../../workspace/files/CodeEditor";
import { Dropdown } from "../../ui/Dropdown";
import { PanelResizeHandle } from "../../ui/PanelResizeHandle";
import { type Sent } from "../../../hooks/pages/http/useHttpClient";
import { useCopied } from "../../../hooks/ui/useCopied";
import { useStoredState } from "../../../hooks/ui/useStoredState";
import { formatJson, formatXml } from "../../../lib/pages/http/formatText";
import { shortcutText } from "../../../lib/shortcuts";
import type { HttpScriptDraft, HttpScriptState } from "../../../lib/pages/http/httpCommands";
import {
  METHODS,
  asHttpText,
  effectiveAuth,
  authParam,
  scriptsFor,
  paramsOf,
  resolveRequest,
  scope,
  shownValues,
  toCurl,
  withAuthParam,
  withParams,
  pathVarsOf,
  withPathVars,
  setsIn,
  setNamesOf,
  setRef,
  addSetRows,
  withoutSetRow,
  type Auth,
  type Body,
  type Collection,
  type EnvVariable,
  type Environment,
  type HttpMethod,
  type HttpRequest,
  type Pair,
  type Place,
} from "../../../lib/pages/http/httpClient";
import { CURL, MethodBadge } from "./CollectionTree";
import { PANE_MIN, RESPONSE_MIN, isSize, TabsRow } from "./TabsRow";
import type { Tab, Layout, TabFace } from "./TabsRow";
import { variableMarks, variableCompletion, VarInput } from "./VarInput";
import { ScriptsView } from "./ScriptsView";
import { readAnswer, ResponseHead, ResponseBody, ResponseView } from "./ResponseView";
import type { ResTab } from "./ResponseView";


export function RequestView({
  collection,
  request,
  environment,
  globals,
  layout,
  sent,
  onEdit,
  onPasteCurl,
  onSend,
  revealPath,
  onRevealed,
  scripts: states,
  onTurnScripts,
  onEditScript,
  typedScripts,
  drafts,
  onApplyDraft,
  onRejectDraft,
  onSaveResponse,
}: {
  collection: Collection;
  request: HttpRequest;
  environment: Environment | null;
  globals: EnvVariable[];
  layout: Layout;
  sent: Sent | undefined;
  onEdit: (r: HttpRequest) => void;
  onPasteCurl: (command: string) => void;
  onSend: () => void;
  /** A path variable with no value that the last Send was aimed at; null when none. */
  revealPath: string | null;
  /** The page has put the cursor there. */
  onRevealed: () => void;
  scripts: HttpScriptState[];
  onTurnScripts: (hashes: string[], on: boolean) => void;
  onEditScript: (listen: "prerequest" | "test", code: string) => void;
  /** What was typed into requests' own scripts, by `request\nlisten`. */
  typedScripts: Record<string, string>;
  /** The chats' drafts of this request's scripts. */
  drafts: HttpScriptDraft[];
  onApplyDraft: (draft: HttpScriptDraft) => void;
  onRejectDraft: (draft: HttpScriptDraft) => void;
  /** The answer on screen at the path the save dialog says. */
  onSaveResponse: () => void;
}) {
  const [tab, setTab] = useState<Tab>(request.body.mode === "none" ? "params" : "body");
  // The answer's own tab: in its head in two layouts, and in the card's header on tabs.
  const [resTab, setResTab] = useState<ResTab>("body");
  const answer = useMemo(() => readAnswer(sent), [sent]);
  // Dragged by the line between the request and the response, a size per layout. Until then, stacked,
  // the request takes what it needs up to 45%; side by side, half.
  const [height, setHeight] = useStoredState<number | null>("http.requestHeight", null, isSize);
  const [width, setWidth] = useStoredState<number | null>("http.requestWidth", null, isSize);
  const split = useRef<HTMLDivElement>(null);
  const pane = useRef<HTMLDivElement>(null);
  const stacked = layout === "stacked";
  // The third layout shows one of them at a time, under two tabs of its own.
  const [shown, setShown] = useState<"request" | "response">("request");
  // Its answer would be behind the request's tab: a send takes it there.
  useEffect(() => {
    if (layout === "tabs" && sent?.busy) setShown("response");
  }, [layout, sent?.busy]);
  const resize = (delta: number) => {
    if (!split.current || !pane.current) return;
    const whole = split.current.getBoundingClientRect();
    const own = pane.current.getBoundingClientRect();
    const fit = (from: number | null, now: number, room: number) => Math.max(PANE_MIN[layout], Math.min((from ?? now) + delta, room - RESPONSE_MIN[layout]));
    if (stacked) setHeight((h) => fit(h, own.height, whole.bottom - own.top));
    else setWidth((w) => fit(w, own.width, whole.right - own.left));
  };
  const size = layout === "tabs" ? undefined : stacked ? (height === null ? undefined : { height, maxHeight: "none" }) : width === null ? undefined : { width, flexBasis: "auto" };
  const resolved = useMemo(() => resolveRequest(collection, request, environment, "mask", globals), [collection, request, environment, globals]);
  const values = useMemo(() => shownValues(scope(collection, environment, globals)), [collection, environment, globals]);
  const scoped = useMemo(
    () => ({
      environment: shownValues(scope(null, environment)),
      collectionVariables: shownValues(scope(collection, null)),
      globals: shownValues(scope(null, null, globals)),
      variables: values,
    }),
    [collection, environment, globals, values],
  );
  const valuesKey = JSON.stringify([...values]);
  // Keyed by what the values say, not by the map: typing makes a new map of the same values,
  // and new marks would have the editors draw every variable again.
  const marks = useMemo(() => variableMarks(values), [valuesKey]);
  const typed = useMemo(() => [marks, variableCompletion(values)], [valuesKey]);
  const { copied, copy } = useCopied();
  const notIn = (names: string[]) => (names.length > 0 ? `Not in ${environment?.name ?? "any environment"}: ${names.map((m) => `{{${m}}}`).join(", ")}` : undefined);
  const missing = notIn(resolved.missing);
  // Marked where it is written: the address for its own, a tab's dot for the rest.
  const pathMissing = resolved.pathMissing.length > 0 ? t("ui.http.path_missing", { names: resolved.pathMissing.map((n) => `:${n}`).join(", ") }) : undefined;
  const missingInUrl = [notIn(resolved.missingIn.url), pathMissing].filter(Boolean).join("\n") || undefined;
  const warn = (place: Place) => {
    const said = notIn(resolved.missingIn[place]);
    return said ? <span className="http-dot http-dot-amber" role="img" aria-label={said} title={said} /> : null;
  };
  const params = paramsOf(request);
  // The address's `:name`s, their values from Params: the send refuses while one has none (docs/77).
  const pathRows = pathVarsOf(request);
  const pathValues = useMemo(() => new Map((request.pathVars ?? []).map((r) => [r.key, r.value])), [request.pathVars]);
  // The collection's shared headers (`docs/78`): sets of rows its requests write as `{{hdr.…}}`.
  const sharedSets = setsIn(collection.variables);
  const setNames = setNamesOf(sharedSets);
  // Where the last Send wanted the value typed: that tab first, then the cursor in its field.
  useEffect(() => {
    if (revealPath === null) return;
    if (tab !== "params") return setTab("params");
    pane.current?.querySelector<HTMLInputElement>(`[data-path="${revealPath}"]`)?.focus();
    onRevealed();
  }, [revealPath, tab, onRevealed]);
  const set = (patch: Partial<HttpRequest>) => onEdit({ ...request, ...patch });
  const count = (n: number) => (n > 0 ? <span className="http-count">{n}</span> : null);
  // As the backend reads them: what is not read yet is not said to be on.
  const chain = useMemo(() => scriptsFor(collection, request.id, states), [collection, request.id, states]);
  const scripts = chain.length > 0;
  const scriptsOff = chain.some((s) => !s.on);

  // The request's own tabs: in the pane under the address in two layouts, and in the card's
  // header on tabs, beside the switch that puts the answer there instead.
  const faces: TabFace<Tab>[] = [
    { id: "params", label: t("ui.http.params"), menu: t("ui.http.params"), extra: count(params.filter((p) => !p.disabled).length) },
    { id: "headers", label: t("ui.http.headers"), menu: t("ui.http.headers"), extra: <>{count(request.headers.filter((h) => !h.disabled).length)}{warn("headers")}</> },
    { id: "auth", label: t("ui.http.auth"), menu: t("ui.http.auth"), extra: warn("auth") },
    { id: "body", label: t("ui.http.body"), menu: t("ui.http.body"), extra: warn("body") ?? (request.body.mode === "none" ? null : <span className="http-dot" />) },
    {
      id: "scripts",
      label: t("ui.http.scripts"),
      menu: t("ui.http.scripts"),
      extra:
        drafts.length > 0 ? (
          <span className="http-dot http-dot-accent" role="img" aria-label={t("ui.http.draft_waiting")} title={t("ui.http.draft_waiting_why")} />
        ) : scriptsOff ? (
          <span className="http-dot http-dot-amber" role="img" aria-label={t("ui.http.scripts_off")} title={t("ui.http.scripts_off_why")} />
        ) : scripts ? (
          <span className="http-dot" role="img" aria-label={t("ui.http.scripts_on")} title={t("ui.http.scripts_on_why")} />
        ) : null,
    },
    { id: "description", label: t("ui.http.description"), menu: t("ui.http.description") },
    {
      id: "preview",
      label: <Eye size={15} />,
      menu: t("ui.http.preview"),
      extra: missing || resolved.notes.length ? <span className="http-dot http-dot-amber" /> : null,
      aside: true,
      title: t("ui.http.preview_why"),
      ariaLabel: t("ui.http.preview"),
    },
  ];
  const requestTabs = <TabsRow label={t("ui.http.request")} items={faces} value={tab} onPick={setTab} />;
  // In the card, where the window can be narrower than the row: what does not fit goes into its "⋯".
  const requestTabsInCard = <TabsRow label={t("ui.http.request")} items={faces} value={tab} onPick={setTab} fitted />;

  return (
    <div className="http-request">
      <div className={`http-url-row${missingInUrl ? " missing" : ""}`} title={missingInUrl}>
        <Dropdown
          below
          label={<MethodBadge method={request.method} />}
          title={t("ui.http.method")}
          options={METHODS.map((m) => ({ value: m }))}
          value={request.method}
          onPick={(m) => set({ method: m as HttpMethod })}
        />
        <VarInput
          className="http-url http-mono"
          aria-label={t("ui.http.address")}
          spellCheck={false}
          values={values}
          pathValues={pathValues}
          value={request.url}
          // A whole `curl …`, as DevTools copies it, becomes the request rather than its address —
          // caught on `paste`, and again on the input it makes, for a webview whose paste event
          // carries no text (in the app the curl landed in the address as it was).
          onChange={(e) => {
            const pasted = (e.nativeEvent as InputEvent).inputType === "insertFromPaste";
            if (pasted && CURL.test(e.target.value)) onPasteCurl(e.target.value.trim());
            else set({ url: e.target.value });
          }}
          onPaste={(e) => {
            const pasted = e.clipboardData.getData("text/plain");
            if (!CURL.test(pasted)) return;
            e.preventDefault();
            onPasteCurl(pasted.trim());
          }}
          placeholder={t("ui.http.address_placeholder")}
        />
        <button
          type="button"
          className="http-icon-button"
          title={copied ? t("ui.http.copied") : t("ui.http.copy_as_curl")}
          aria-label={t("ui.http.copy_as_curl_label")}
          onClick={() => copy(toCurl(resolveRequest(collection, request, environment, "name", globals)))}
        >
          {copied ? <Check size={14} /> : <Copy size={14} />}
        </button>
        <button type="button" className="http-send" title={t("ui.http.send_with_shortcut", { shortcut: shortcutText("httpSend") })} disabled={sent?.busy} onClick={onSend}>
          {sent?.busy ? <Loader2 size={14} className="http-spin" /> : <Send size={14} />}
          {t("ui.http.send")}
        </button>
      </div>

      <div ref={split} className={`http-split ${layout}${layout === "tabs" && shown === "response" ? " response-shown" : ""}`}>
        {layout === "tabs" && (
          // One row over both: the tabs of what is shown, and the switch to the other at its end.
          <div className="http-split-head">
            {shown === "request" ? requestTabsInCard : <ResponseHead answer={answer} sent={sent} scripts={scripts} tab={resTab} onTab={setResTab} onSave={onSaveResponse} fitted />}
            <div className="http-split-tabs" role="tablist" aria-label={t("ui.http.request_and_response")}>
              {(
                [
                  ["request", t("ui.http.request")],
                  ["response", t("ui.http.response")],
                ] as ["request" | "response", string][]
              ).map(([id, label]) => (
                <button key={id} type="button" role="tab" aria-selected={shown === id} className={`http-segment${shown === id ? " on" : ""}`} onClick={() => setShown(id)}>
                  {label}
                  {/* A send of its own while the request is on screen: the dot says the answer is coming. */}
                  {id === "response" && sent?.busy && <span className="http-dot http-dot-accent" />}
                </button>
              ))}
            </div>
          </div>
        )}
        <div ref={pane} className="http-request-pane" style={size}>
          {layout !== "tabs" && requestTabs}

          <div className={`http-editor${(tab === "body" && request.body.mode === "raw") || tab === "scripts" || tab === "description" || tab === "preview" ? " fills" : ""}`}>
            {tab === "params" && (
              <div className="http-params">
                {pathRows.length > 0 && (
                  <>
                    <h4 className="http-params-title">{t("ui.http.path_variables")}</h4>
                    <PairsTable rows={pathRows} keyLabel={t("ui.http.path_variable")} values={values} fixedKeys onChange={(rows) => onEdit(withPathVars(request, rows))} />
                  </>
                )}
                <h4 className="http-params-title">{t("ui.http.query_params")}</h4>
                <PairsTable rows={params} keyLabel={t("ui.http.parameter")} values={values} onChange={(rows) => onEdit(withParams(request, rows))} />
              </div>
            )}
            {tab === "headers" && (
              <div className="http-headers">
                <PairsTable
                  rows={request.headers}
                  keyLabel={t("ui.http.header")}
                  values={values}
                  onChange={(headers) => set({ headers })}
                  setNames={setNames}
                  onRemoveSetRow={(name) => onEdit(withoutSetRow(request, name))}
                />
                {sharedSets.length > 0 && (
                  <div className="http-set-bar">
                    <Dropdown
                      below
                      heading={t("ui.http.set_add")}
                      label={
                        <span className="http-env-label">
                          <Plus size={13} />
                          {t("ui.http.set_add")}
                        </span>
                      }
                      title={t("ui.http.set_add_why")}
                      options={sharedSets.map((set) => ({
                        value: set.name,
                        label: set.name,
                        hint: t("ui.http.set_rows" as PluralBase, { count: set.rows.length }),
                      }))}
                      value=""
                      onPick={(name) => {
                        const set = sharedSets.find((found) => found.name === name);
                        if (set) onEdit(addSetRows(request, set));
                      }}
                    />
                  </div>
                )}
              </div>
            )}
            {tab === "auth" && <AuthEditor auth={request.auth} inherited={effectiveAuth(collection, request.id)} values={values} onChange={(auth) => set({ auth })} />}
            {tab === "body" && <BodyEditor body={request.body} values={values} marks={typed} onChange={(body) => set({ body })} />}
            {tab === "scripts" && <ScriptsView collection={collection} request={request.id} chain={chain} all={states} typed={typedScripts} onTurn={onTurnScripts} onEdit={onEditScript} drafts={drafts} onApplyDraft={onApplyDraft} onRejectDraft={onRejectDraft} variables={scoped} />}
            {tab === "description" && <DescriptionView text={request.description ?? ""} onChange={(description) => set({ description: description === "" ? undefined : description })} />}
            {tab === "preview" && <PreviewView resolved={resolved} missing={missing} marks={marks} />}
          </div>
        </div>
        {layout !== "tabs" && (
          <PanelResizeHandle
            axis={stacked ? "y" : "x"}
            ariaLabel={t("ui.http.resize")}
            onResize={resize}
            onResizeEnd={(px) => px && (stacked ? setHeight : setWidth)(Math.round(px))}
          />
        )}
        {layout === "tabs" ? (
          // Its head is the card's own header: below it, only what its tabs show.
          <section className="http-response" aria-label={t("ui.http.response")} aria-busy={sent?.busy}>
            <ResponseBody answer={answer} sent={sent} environment={environment?.id ?? null} address={resolved.url} tab={resTab} scripts={scripts} onShowScripts={() => {
              // The scripts are the request's, and this layout keeps the request behind its own tab.
              setShown("request");
              setTab("scripts");
            }} />
          </section>
        ) : (
          <ResponseView
            answer={answer}
            sent={sent}
            scripts={scripts}
            onShowScripts={() => setTab("scripts")}
            environment={environment?.id ?? null}
            address={resolved.url}
            tab={resTab}
            onTab={setResTab}
            onSave={onSaveResponse}
          />
        )}
      </div>
    </div>
  );
}

/** The request's description: the prose Postman keeps with it, for whoever reads the collection. */
export function DescriptionView({ text, onChange }: { text: string; onChange: (text: string) => void }) {
  useT();
  return (
    <textarea
      className="http-description"
      aria-label={t("ui.http.description")}
      placeholder={t("ui.http.description_placeholder")}
      spellCheck
      value={text}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

/** The request as it will leave — what Send sends, a secret masked. */
export function PreviewView({ resolved, missing, marks }: { resolved: ReturnType<typeof resolveRequest>; missing?: string; marks: Extension }) {
  useT();
  // The body as written, not reformatted: a preview that pretty-prints shows `1250` for the `1250.00` sent.
  const text = asHttpText(`${resolved.method} ${resolved.url}`, resolved.headers, resolved.body);
  return (
    <div className="http-form">
      {missing && <p className="http-error">{t("ui.http.nothing_would_be_sent", { missing })}</p>}
      {resolved.notes.map((n) => (
        <p key={n} className="http-note">
          <FileCode2 size={13} />
          {n[0].toUpperCase() + n.slice(1)}.
        </p>
      ))}
      <div className="http-code-box http-code-box-fill">
        <CodeEditor text={text} language="http" numbered={false} label={t("ui.http.request_as_it_leaves")} extensions={marks} />
      </div>
    </div>
  );
}

export function PairsTable({
  rows,
  keyLabel,
  values,
  onChange,
  fixedKeys = false,
  setNames,
  onRemoveSetRow,
}: {
  rows: Pair[];
  keyLabel: string;
  values: ReadonlyMap<string, string>;
  onChange: (rows: Pair[]) => void;
  fixedKeys?: boolean;
  /** The collection's sets of shared headers, by full name: a row that writes one is the set's. */
  setNames?: string[];
  onRemoveSetRow?: (name: string) => void;
}) {
  useT();
  // The last row is always empty: typing into it adds one. A path variable's name is its `:name`
  // in the address — it is not typed here, and a row comes from the address or not at all.
  const shown = fixedKeys ? rows : [...rows, { key: "", value: "" }];
  const put = (i: number, patch: Partial<Pair>) => {
    const next = shown.map((r, j) => (j === i ? { ...r, ...patch } : r));
    onChange(next.filter(({ key, value }, j) => j < rows.length || key !== "" || value !== ""));
  };
  return (
    <table className={`http-pairs${fixedKeys ? " http-pairs-fixed" : ""}`}>
      <thead>
        <tr>
          {/* A path variable has no on/off and no row to remove: its cells are empty, the columns stay. */}
          <th aria-label={fixedKeys ? undefined : t("ui.http.on")} />
          <th>{keyLabel}</th>
          <th>{t("ui.http.value")}</th>
          <th aria-label={fixedKeys ? undefined : t("ui.http.remove")} />
        </tr>
      </thead>
      <tbody>
        {shown.map((r, i) => {
          const last = !fixedKeys && i === rows.length;
          // A row a set writes: exactly its reference, as adding the set writes it — so a value built
          // around a reference (`Bearer {{hdr.backend.token}}`) stays the request's to type.
          const owned = setNames?.find((name) => r.value === setRef(name));
          return (
            <tr key={i} className={[r.disabled ? "off" : "", owned === undefined ? "" : "in-set"].filter(Boolean).join(" ")}>
              <td>{!last && !fixedKeys && <input type="checkbox" aria-label={t("ui.http.send_named", { name: r.key })} checked={!r.disabled} onChange={(e) => put(i, { disabled: !e.target.checked })} />}</td>
              <td>
                {fixedKeys ? (
                  <span className="http-mono http-pairs-name">:{r.key}</span>
                ) : owned === undefined ? (
                  <VarInput className="http-mono" aria-label={keyLabel} spellCheck={false} values={values} value={r.key} placeholder={last ? t("ui.http.new_row") : ""} onChange={(e) => put(i, { key: e.target.value })} />
                ) : (
                  // A row of the set is the set's whole: its name and its value are edited there.
                  <VarInput className="http-mono http-set-row" aria-label={keyLabel} readOnly values={values} value={r.key} />
                )}
              </td>
              <td title={owned === undefined ? undefined : t("ui.http.set_row_why", { name: owned })}>
                {owned === undefined ? (
                  <VarInput
                    className="http-mono"
                    aria-label={t("ui.http.value")}
                    spellCheck={false}
                    values={values}
                    value={r.value}
                    // A path variable's row is nothing but its name: the field says what goes there.
                    placeholder={fixedKeys ? t("ui.http.path_value_hint") : ""}
                    // Where a Send that stopped for it puts the cursor.
                    data-path={fixedKeys ? r.key : undefined}
                    onChange={(e) => put(i, { value: e.target.value })}
                  />
                ) : (
                  <VarInput className="http-mono http-set-row" aria-label={t("ui.http.value")} readOnly values={values} value={r.value} />
                )}
              </td>
              {!fixedKeys && (
                <td>
                  {owned !== undefined && onRemoveSetRow ? (
                    <button type="button" className="http-icon-button" title={t("ui.http.set_row_why", { name: owned })} aria-label={t("ui.http.set_row_remove", { name: owned })} onClick={() => onRemoveSetRow(owned)}>
                      <X size={13} />
                    </button>
                  ) : (
                    !last && (
                      <button type="button" className="http-icon-button" title={t("ui.http.remove")} aria-label={t("ui.http.remove_named", { name: r.key })} onClick={() => onChange(rows.filter((_, j) => j !== i))}>
                        <Trash2 size={13} />
                      </button>
                    )
                  )}
                </td>
              )}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

export const AUTH_TYPES: { value: string; label: MessageKey }[] = [
  { value: "inherit", label: "ui.http.auth_inherit" },
  { value: "noauth", label: "ui.http.no_auth" },
  { value: "bearer", label: "ui.http.auth_bearer" },
  { value: "basic", label: "ui.http.auth_basic" },
  { value: "apikey", label: "ui.http.auth_api_key" },
  { value: "digest", label: "ui.http.auth_digest" },
  { value: "oauth2", label: "ui.http.auth_oauth2" },
];

/** The grants Kibo gets a token by; anything else is shown as written, and takes a pasted token. */
export const GRANTS: { value: string; label: MessageKey }[] = [
  { value: "client_credentials", label: "ui.http.grant_client" },
  { value: "password_credentials", label: "ui.http.grant_password" },
];

export function authLine(auth: Auth): string {
  switch (auth.type) {
    case "bearer":
      return `Bearer ${auth.token}`;
    case "basic":
      return `Basic ${auth.username}:•••`;
    case "apikey":
      return `${auth.key}: ${auth.value} (${auth.in})`;
    case "digest":
      return `Digest ${authParam(auth, "username")}:•••`;
    case "oauth2":
      return `OAuth 2.0 ${authParam(auth, "grant_type")}`.trim();
    case "other":
      return t("ui.http.kept_from_postman_named", { name: auth.name });
    default:
      return t("ui.http.no_auth");
  }
}

export function AuthEditor({
  auth,
  inherited,
  values,
  onChange,
}: {
  auth: Auth;
  inherited: { auth: Auth; from: string } | null;
  values: ReadonlyMap<string, string>;
  onChange: (a: Auth) => void;
}) {
  useT();
  const pick = (type: string) => {
    if (type === "bearer") onChange({ type, token: "{{token}}" });
    else if (type === "basic") onChange({ type, username: "", password: "" });
    else if (type === "apikey") onChange({ type, key: "X-Api-Key", value: "{{apiKey}}", in: "header" });
    else if (type === "digest") onChange({ type, params: [] });
    else if (type === "oauth2") onChange({ type, params: [{ key: "grant_type", value: "client_credentials", type: "string" }] });
    else onChange({ type: type as "inherit" | "noauth" });
  };
  return (
    <div className="http-form">
      <div className="http-field-row">
        <span className="http-label">{t("ui.http.type")}</span>
        {auth.type === "other" ? (
          <span className="http-kept">{t("ui.http.kept_not_editable", { name: auth.name })}</span>
        ) : (
          <Dropdown below label={t(AUTH_TYPES.find((a) => a.value === auth.type)?.label ?? "ui.http.no_auth")} options={AUTH_TYPES.map((a) => ({ value: a.value, label: t(a.label) }))} value={auth.type} onPick={pick} />
        )}
      </div>
      {auth.type === "inherit" && inherited && (
        <p className="http-quiet">
          {t("ui.http.from")} <strong>{inherited.from}</strong>: <span className="http-mono">{authLine(inherited.auth)}</span>
          {inherited.auth.type === "other" && t("ui.http.not_sent_yet")}
        </p>
      )}
      {auth.type === "bearer" && <Field label={t("ui.http.token")} values={values} value={auth.token} onChange={(token) => onChange({ ...auth, token })} />}
      {auth.type === "basic" && (
        <>
          <Field label={t("ui.http.username")} values={values} value={auth.username} onChange={(username) => onChange({ ...auth, username })} />
          <Field label={t("ui.http.password")} values={values} value={auth.password} onChange={(password) => onChange({ ...auth, password })} />
        </>
      )}
      {auth.type === "apikey" && (
        <>
          <Field label={t("ui.http.key")} values={values} value={auth.key} onChange={(key) => onChange({ ...auth, key })} />
          <Field label={t("ui.http.value")} values={values} value={auth.value} onChange={(value) => onChange({ ...auth, value })} />
        </>
      )}
      {auth.type === "digest" && (
        <>
          <Field label={t("ui.http.username")} values={values} value={authParam(auth, "username")} onChange={(v) => onChange(withAuthParam(auth, "username", v))} />
          <Field label={t("ui.http.password")} values={values} value={authParam(auth, "password")} onChange={(v) => onChange(withAuthParam(auth, "password", v))} />
        </>
      )}
      {auth.type === "oauth2" && <OAuth2Editor auth={auth} values={values} onChange={onChange} />}
    </div>
  );
}

export function OAuth2Editor({ auth, values, onChange }: { auth: Extract<Auth, { params: unknown }>; values: ReadonlyMap<string, string>; onChange: (a: Auth) => void }) {
  useT();
  const param = (label: string, key: string) => <Field label={label} values={values} value={authParam(auth, key)} onChange={(v) => onChange(withAuthParam(auth, key, v))} />;
  const pick = (label: string, key: string, options: { value: string; label: string }[], fallback: string) => {
    const value = authParam(auth, key) || fallback;
    return (
      <div className="http-field-row">
        <span className="http-label">{label}</span>
        <Dropdown below label={options.find((o) => o.value === value)?.label ?? value} options={options} value={value} onPick={(v) => onChange(withAuthParam(auth, key, v))} />
      </div>
    );
  };
  const grant = authParam(auth, "grant_type");
  const known = GRANTS.some((g) => g.value === grant);
  return (
    <>
      {pick(t("ui.http.grant"), "grant_type", GRANTS.map((g) => ({ value: g.value, label: t(g.label) })), grant)}
      {!known && <p className="http-quiet">{t("ui.http.grant_unknown")}</p>}
      {param(t("ui.http.access_token"), "accessToken")}
      {known && (
        <>
          {param(t("ui.http.token_url"), "accessTokenUrl")}
          {param(t("ui.http.client_id"), "clientId")}
          {param(t("ui.http.client_secret"), "clientSecret")}
          {param(t("ui.http.scope"), "scope")}
          {grant === "password_credentials" && param(t("ui.http.username"), "username")}
          {grant === "password_credentials" && param(t("ui.http.password"), "password")}
          {pick(
            t("ui.http.client_goes_in"),
            "client_authentication",
            [
              { value: "header", label: t("ui.http.basic_auth_header") },
              { value: "body", label: t("ui.http.request_body") },
            ],
            "header",
          )}
        </>
      )}
      {pick(
        t("ui.http.token_goes_in"),
        "addTokenTo",
        [
          { value: "header", label: t("ui.http.header") },
          { value: "queryParams", label: t("ui.http.query") },
        ],
        "header",
      )}
      {known && <p className="http-quiet">{t("ui.http.token_kept")}</p>}
    </>
  );
}

export function Field({ label, value, values, onChange }: { label: string; value: string; values: ReadonlyMap<string, string>; onChange: (v: string) => void }) {
  return (
    <label className="http-field-row">
      <span className="http-label">{label}</span>
      <VarInput className="http-input http-mono" spellCheck={false} values={values} value={value} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}

export const BODY_MODES = [
  { value: "none", label: "none" },
  { value: "raw", label: "raw" },
  { value: "urlencoded", label: "x-www-form-urlencoded" },
  { value: "formdata", label: "form-data" },
];

export function BodyEditor({ body, values, marks, onChange }: { body: Body; values: ReadonlyMap<string, string>; marks: Extension; onChange: (b: Body) => void }) {
  useT();
  if (body.mode === "other") return <p className="http-kept">{t("ui.http.body_kept", { name: body.name })}</p>;
  return (
    <div className="http-form">
      <div className="http-segments" role="radiogroup" aria-label={t("ui.http.body")}>
        {BODY_MODES.map((m) => (
          <button
            key={m.value}
            type="button"
            role="radio"
            aria-checked={body.mode === m.value}
            className={`http-segment${body.mode === m.value ? " on" : ""}`}
            onClick={() =>
              onChange(m.value === "raw" ? { mode: "raw", language: "json", raw: "" } : m.value === "urlencoded" || m.value === "formdata" ? { mode: m.value, fields: [] } : { mode: "none" })
            }
          >
            {m.label}
          </button>
        ))}
        {body.mode === "raw" && (
          <>
            <span className="http-spacer" />
            {body.language !== "text" && (
              <button
                type="button"
                className="http-icon-button"
                title={t("ui.http.beautify_why", { language: body.language.toUpperCase() })}
                aria-label={t("ui.http.beautify")}
                onClick={() => onChange({ ...body, raw: body.language === "json" ? formatJson(body.raw) : formatXml(body.raw) })}
              >
                <WandSparkles size={14} />
              </button>
            )}
            <Dropdown
              below
              right
              label={body.language.toUpperCase()}
              options={["json", "text", "xml"].map((l) => ({ value: l, label: l.toUpperCase() }))}
              value={body.language}
              onPick={(language) => onChange({ ...body, language: language as "json" | "text" | "xml" })}
            />
          </>
        )}
      </div>
      {body.mode === "none" && <p className="http-quiet">{t("ui.http.no_body")}</p>}
      {body.mode === "raw" && (
        <div className="http-code-box http-code-box-input">
          <CodeEditor text={body.raw} language={body.language} label={t("ui.http.body")} extensions={marks} onChange={(raw) => onChange({ ...body, raw })} />
        </div>
      )}
      {body.mode === "urlencoded" && <PairsTable rows={body.fields} keyLabel={t("ui.http.field")} values={values} onChange={(fields) => onChange({ ...body, fields })} />}
      {body.mode === "formdata" && <PairsTable rows={body.fields} keyLabel={t("ui.http.field")} values={values} onChange={(fields) => onChange({ ...body, fields })} />}
      {body.mode === "formdata" && body.fields.some((f) => f.file !== undefined) && <p className="http-quiet">{t("ui.http.file_field")}</p>}
    </div>
  );
}


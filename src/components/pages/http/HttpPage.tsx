import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type InputHTMLAttributes, type KeyboardEvent, type ReactNode } from "react";
import { Decoration, keymap, MatchDecorator, tooltips, ViewPlugin, type DecorationSet, type EditorView, type ViewUpdate } from "@codemirror/view";
import { Prec, type Extension } from "@codemirror/state";
import { errorText, t, useT, type MessageKey, type PluralBase } from "../../../lib/ui/i18n";
import { acceptCompletion, autocompletion, closeCompletion, moveCompletionSelection, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
import {
  ArrowDown,
  ArrowUp,
  Bot,
  ChevronDown,
  ChevronRight,
  Check,
  ClipboardPaste,
  Columns2,
  Cookie,
  Copy,
  Download,
  Eye,
  EyeOff,
  FileCode2,
  FileUp,
  FilePen,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  Globe,
  History,
  Info,
  Layers,
  Loader2,
  Lock,
  LockOpen,
  Minus,
  MoreHorizontal,
  PanelTop,
  Plus,
  Rows2,
  Send,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Upload,
  WandSparkles,
  X,
} from "lucide-react";
import { Page, PageSheet } from "../../ui/Page";
import { CodeEditor } from "../../workspace/files/CodeEditor";
import { pmCompletions, pmVariableAt, type PmScope } from "../../../lib/pages/http/pmCompletions";
import { Dropdown } from "../../ui/Dropdown";
import { ChatMenu } from "../../chat/ChatMenu";
import { InfoTip } from "../../ui/InfoTip";
import { Switch } from "../../ui/Switch";
import { Modal } from "../../ui/Modal";
import { PanelResizeHandle } from "../../ui/PanelResizeHandle";
import { DiffView } from "../../workspace/git/DiffView";
import { fileRows } from "../../../lib/workspace/diffRows";
import { tabsThatFit } from "../../../lib/pages/http/tabFit";
import { windowsFrame } from "../../../lib/window/window";
import { useHttpClient, type Sent } from "../../../hooks/pages/http/useHttpClient";
import { useCopied } from "../../../hooks/ui/useCopied";
import { useHttpCookies } from "../../../hooks/pages/http/useHttpCookies";
import { useHttpCerts } from "../../../hooks/pages/http/useHttpCerts";
import { useHttpSet } from "../../../hooks/pages/http/useHttpSet";
import type { SetChanged } from "../../../hooks/pages/http/useHttpSet";
import type { HttpSet } from "../../../lib/pages/http/httpCommands";
import { pemFromBytes } from "../../../lib/settings/providerForm";
import { useShortcuts } from "../../../hooks/ui/useShortcuts";
import { useStoredState } from "../../../hooks/ui/useStoredState";
import { formatJson, formatXml } from "../../../lib/pages/http/formatText";
import { matches, shortcutText } from "../../../lib/shortcuts";
import type { HttpDraftReport, HttpHistoryEntry, HttpOutcome, HttpScriptDraft, HttpScriptReport, HttpScriptState, HttpTestResult } from "../../../lib/pages/http/httpCommands";
// The handshake's answer: the same shape the Bitbucket form's button shows (`ui.host.*`).
import type { FetchedCert } from "../../../lib/workspace/pullRequests";
import {
  type AgentAccess,
  requestsUnder,
  METHODS,
  asHttpText,
  contentTypeOf,
  SECRET_MASK,
  effectiveAuth,
  authParam,
  findRequest,
  levelOf,
  scriptsFor,
  paramsOf,
  pretty,
  responseLanguage,
  resolveRequest,
  scope,
  shownValues,
  sizeLabel,
  statusTone,
  toCurl,
  VARIABLE,
  putVariable,
  moveTargets,
  canShift,
  type MovePlace,
  variableAt,
  variableHints,
  agentReference,
  variableParts,
  variableValue,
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
  type Item,
  type Pair,
  type Place,
} from "../../../lib/pages/http/httpClient";
import "./HttpPage.css";

/**
 * The API page (docs/45-http-client.md): collections on the left, the open
 * requests on the right — what is written on top, what came back under it —
 * the environment and every send's history in the bar.
 */
export function HttpPage() {
  useT();
  const [sheet, setSheet] = useState<{ kind: "environment"; id: string } | { kind: "history" } | { kind: "cookies" } | { kind: "set"; collection: string } | null>(null);
  const http = useHttpClient(sheet?.kind === "history");
  const [layout, setLayout] = useStoredState<Layout>("http.layout", "stacked", isLayout);
  // What was open in the tree is open again on the next visit, and after a restart.
  const [opened, setOpened] = useStoredState<string[]>("http.expanded", [], isIds);
  const expanded = useMemo(() => new Set(opened), [opened]);
  const toggle = (id: string) => setOpened((o) => (o.includes(id) ? o.filter((open) => open !== id) : [...o, id]));

  // A name being typed: for a node renamed, or for a collection or request made only once it is confirmed.
  const [renaming, setRenaming] = useState<Naming | null>(null);
  const [deleting, setDeleting] = useState<{ id: string; name: string; what: string; environment?: boolean } | null>(null);
  const [moving, setMoving] = useState<{ id: string; name: string; to: string | null } | null>(null);
  const targets = moving ? moveTargets(http.collections, moving.id) : [];
  const [failed, setFailed] = useState<string | null>(null);
  const shownProblem = failed ?? http.problem;
  const dismiss = () => (failed ? setFailed(null) : http.dismissProblem());
  // A key of the header set renamed rewrites the collection's file: what was typed and not yet
  // written goes first (that is the sheet's order), and then every collection is read again.
  const setRenamed = useCallback(() => void http.reload(), [http.reload]);
  const setChanged = useMemo(
    () => ({ changed: http.reloadVariables, renamed: setRenamed, flush: http.flush }),
    [http.reloadVariables, setRenamed, http.flush],
  );
  const marks = useMemo(() => scriptMarks(http.collections, http.scripts), [http.collections, http.scripts]);
  // A path variable with no value stops the send before it leaves (docs/77): the request is not
  // sent, and the cursor goes where the value is typed.
  const [revealPath, setRevealPath] = useState<string | null>(null);
  const revealRevealed = useCallback(() => setRevealPath(null), []);
  const sendNow = useCallback(
    (id: string) => {
      const found = findRequest(http.collections, id);
      if (!found) return;
      const empty = resolveRequest(found.collection, found.request, http.environment, "name", http.globals).pathMissing;
      if (empty.length > 0) return setRevealPath(empty[0]);
      http.send(id);
    },
    [http.collections, http.environment, http.globals, http.send],
  );

  useShortcuts({
    // Not under a dialog or a sheet: their ⌘Enter is theirs, not the request's.
    httpSend: () => {
      if (renaming || deleting || moving || shownProblem || sheet || !http.active) return false;
      sendNow(http.active);
    },
  });
  const rename = () => {
    const name = renaming?.name.trim();
    if (!renaming || !name) return;
    setRenaming(null);
    if (renaming.kind === "rename") http.rename(renaming.id, name);
    else if (renaming.kind === "request") {
      reveal(renaming.parent);
      http.newRequest(renaming.parent, name);
    } else if (renaming.kind === "folder") {
      reveal(renaming.parent);
      http.newFolder(renaming.parent, name);
    } else
      http.newCollection(name).then(
        (id) => reveal(id),
        (e) => setFailed(`The collection was not made: ${e}`),
      );
  };
  const move = () => {
    if (!moving?.to) return;
    reveal(moving.to);
    http.move(moving.id, moving.to);
    setMoving(null);
  };
  const remove = () => {
    if (!deleting) return;
    if (deleting.environment) {
      setSheet(null);
      http.deleteEnvironment(deleting.id).catch((e) => setFailed(t("ui.http.environment_not_deleted", { reason: errorText(e) })));
    } else http.remove(deleting.id);
    setDeleting(null);
  };
  const reveal = (id: string) => setOpened((o) => (o.includes(id) ? o : [...o, id]));
  // A request picked outside the tree is shown in it: its collection and folders opened, its row scrolled to.
  const [scrollTo, setScrollTo] = useState<string | null>(null);
  const showInTree = (id: string) => {
    const found = findRequest(http.collections, id);
    if (!found) return;
    setOpened((o) => (found.ids.every((open) => o.includes(open)) ? o : [...o, ...found.ids.filter((open) => !o.includes(open))]));
    setScrollTo(id);
  };
  useEffect(() => {
    if (!scrollTo) return;
    const row = [...document.querySelectorAll<HTMLElement>("[data-tree-request]")].find((r) => r.dataset.treeRequest === scrollTo);
    row?.scrollIntoView?.({ block: "nearest" });
    setScrollTo(null);
  }, [scrollTo]);
  const newCollection = () => setRenaming({ kind: "collection", name: t("ui.http.new_collection") });
  const newRequest = (parent: string) => setRenaming({ kind: "request", parent, name: t("ui.http.new_request") });
  const newFolder = (parent: string) => setRenaming({ kind: "folder", parent, name: t("ui.http.new_folder") });
  const importFile = () =>
    http.importFile().then(
      (imported) => imported?.kind === "collection" && reveal(imported.id),
      (e) => setFailed(t("ui.http.nothing_imported", { reason: errorText(e) })),
    );
  const newEnvironment = () =>
    http.newEnvironment().then(
      (id) => setSheet({ kind: "environment", id }),
      (e) => setFailed(t("ui.http.environment_not_made", { reason: errorText(e) })),
    );
  const menu = (node: TreeNode): Action[] => {
    // Counted when Delete is picked, not for every row on every render.
    const holds = () => {
      const requests = requestsUnder(http.collections, node.id).length;
      if (requests === 0) return t("ui.http.nothing_inside");
      return t("ui.http.holds_requests" as PluralBase, { count: requests });
    };
    // A file that does not read can only go.
    const broken = node.kind === "collection" && http.collections.some((c) => c.id === node.id && c.error);
    // Once per row, not twice and not per render of the tree where it can be helped: `edit`
    // replaces `collections` on every keystroke in the request form.
    const [up, down] = [canShift(http.collections, node.id, true), canShift(http.collections, node.id, false)];
    return [
      ...(node.kind === "request" || broken
        ? []
        : [
            { value: "new", label: t("ui.http.new_request"), icon: <Plus size={14} />, run: () => newRequest(node.id) },
            { value: "folder", label: t("ui.http.new_folder"), icon: <FolderPlus size={14} />, run: () => newFolder(node.id) },
          ]),
      ...(broken ? [] : [{ value: "rename", label: t("ui.http.rename"), icon: <FilePen size={14} />, run: () => setRenaming({ kind: "rename", id: node.id, name: node.name }) }]),
      ...(node.kind === "collection" ? [] : [{ value: "move", label: t("ui.http.move_to"), icon: <FolderInput size={14} />, run: () => setMoving({ id: node.id, name: node.name, to: null }) }]),
      // Its place among its neighbours in its own level — the order Postman's file keeps, so the
      // page writes it there. At the edge there is nowhere to go, and the item says so.
      ...(node.kind === "collection" || broken
        ? []
        : [
            { value: "up", label: t("ui.shell.move_up"), icon: <ArrowUp size={14} />, disabled: !up, hint: up ? undefined : t("ui.shell.already_first"), run: () => http.shift(node.id, true) },
            { value: "down", label: t("ui.shell.move_down"), icon: <ArrowDown size={14} />, disabled: !down, hint: down ? undefined : t("ui.shell.already_last"), run: () => http.shift(node.id, false) },
          ]),
      ...(node.kind === "request"
        ? [
            {
              value: "copy-for-agent",
              label: t("ui.http.copy_for_agent"),
              icon: <Copy size={14} />,
              hint: t("ui.http.copy_for_agent_hint"),
              run: () => {
                const text = agentReference(http.collections, node.id);
                if (text) navigator.clipboard.writeText(text).catch((e) => setFailed(t("ui.http.not_copied", { reason: errorText(e) })));
              },
            },
          ]
        : []),
      ...(node.kind === "collection" && !broken
        ? [{ value: "export", label: t("ui.http.export"), icon: <Download size={14} />, hint: t("ui.http.export_hint"), run: () => void http.exportCollection(node.id).catch((e) => setFailed(t("ui.http.export_failed", { reason: errorText(e) }))) }]
        : []),
      {
        value: "delete",
        label: t("ui.http.delete"),
        icon: <Trash2 size={14} />,
        run: () =>
          setDeleting({
            id: node.id,
            name: node.name,
            what: node.kind === "request" ? t("ui.http.deletes_request") : t("ui.http.deletes_level", { level: t(kindOf(node.kind)), holds: holds() }),
          }),
      },
    ];
  };

  const editingEnv = sheet?.kind === "environment" ? (http.environments.find((e) => e.id === sheet.id) ?? null) : null;
  const openTab = http.active ? findRequest(http.collections, http.active) : null;

  return (
    <Page
      title="API"
      bar={
        <>
          <Dropdown
            below
            heading={t("ui.http.environment")}
            label={
              <span className="http-env-label">
                <Globe size={13} />
                {http.environment?.name ?? t("ui.http.no_environment")}
              </span>
            }
            title={t("ui.http.environment_tip")}
            options={[
              { value: "", label: t("ui.http.no_environment"), hint: t("ui.http.no_environment_hint") },
              ...http.environments.map((e) => ({
                value: e.id,
                label: e.name,
                hint: e.variables.find(({ key }) => key === "baseUrl")?.value,
                action: { icon: <Settings2 size={13} />, title: t("ui.http.edit_named", { name: e.name }), onRun: () => setSheet({ kind: "environment", id: e.id }) },
              })),
            ]}
            value={http.environment?.id ?? ""}
            onPick={(id) => http.setEnvironmentId(id || null)}
            footer={{ icon: <Plus size={13} />, label: t("ui.http.new_environment"), opensSheet: true, onRun: () => void newEnvironment() }}
          />
          <button
            type="button"
            className="http-icon-button"
            data-sheet-opener
            title={t("ui.http.edit_named", { name: http.environment?.name ?? t("ui.http.the_environment") })}
            aria-label={t("ui.http.edit_environment")}
            disabled={!http.environment}
            onClick={() => http.environment && setSheet({ kind: "environment", id: http.environment.id })}
          >
            <Settings2 size={14} />
          </button>
          <span className="http-spacer" />
          <div className="http-layout-switch" role="group" aria-label={t("ui.http.response_place")}>
            {LAYOUTS.map(({ value, icon: Icon, title }) => (
              <button key={value} type="button" className={`http-icon-button${layout === value ? " on" : ""}`} title={t(title)} aria-label={t(title)} aria-pressed={layout === value} onClick={() => setLayout(value)}>
                <Icon size={14} />
              </button>
            ))}
          </div>
          <button type="button" className="http-bar-button" data-sheet-opener title={t("ui.http.cookies_tip")} onClick={() => setSheet({ kind: "cookies" })}>
            <Cookie size={13} />
            {t("ui.http.cookies")}
          </button>
          <button
            type="button"
            className="http-bar-button"
            data-sheet-opener
            title={t("ui.http.set_open_why")}
            disabled={openTab === null}
            onClick={() => openTab && setSheet({ kind: "set", collection: openTab.collection.id })}
          >
            <Layers size={13} />
            {t("ui.http.set")}
          </button>
          <button type="button" className="http-bar-button" data-sheet-opener title={t("ui.http.history_tip")} onClick={() => setSheet({ kind: "history" })}>
            <History size={13} />
            {t("ui.http.history")}
          </button>
        </>
      }
      sheet={
        editingEnv ? (
          <PageSheet icon={Globe} title={t("ui.http.environment")} label={t("ui.http.environment_label", { name: editingEnv.name })} onClose={() => setSheet(null)}>
            <EnvironmentForm
              key={editingEnv.id}
              environment={editingEnv}
              onSave={http.saveEnvironment}
              onReveal={(key) => http.secretOf(editingEnv.id, key)}
              onExport={() => http.exportEnvironment(editingEnv.id)}
              onDelete={() => setDeleting({ id: editingEnv.id, name: editingEnv.name, what: t("ui.http.deletes_environment"), environment: true })}
            />
          </PageSheet>
        ) : sheet?.kind === "history" ? (
          <PageSheet icon={History} title={t("ui.http.history")} label={t("ui.http.history_label")} onClose={() => setSheet(null)}>
            <HistoryList
              entries={http.history}
              // A request deleted since keeps its history, with nothing to open.
              canOpen={(id) => findRequest(http.collections, id) !== null}
              onOpen={(id) => {
                http.open(id);
                showInTree(id);
                setSheet(null);
              }}
            />
          </PageSheet>
        ) : sheet?.kind === "cookies" ? (
          <PageSheet icon={Cookie} title={t("ui.http.cookies")} label={t("ui.http.cookies_label")} onClose={() => setSheet(null)}>
            <CookieList />
          </PageSheet>
        ) : sheet?.kind === "set" ? (
          <PageSheet
            icon={Layers}
            title={
              <>
                {t("ui.http.set")}
                <InfoTip text={t("ui.http.set_why")} />
              </>
            }
            label={t("ui.http.set_label", { name: http.collections.find((c) => c.id === sheet.collection)?.name ?? sheet.collection })}
            onClose={() => setSheet(null)}
          >
            <SetSheet collection={sheet.collection} on={setChanged} />
          </PageSheet>
        ) : null
      }
    >
      <div className="http-layout">
        <nav className="http-tree" aria-label={t("ui.http.collections")}>
          <div className="http-tree-head">
            <span>{t("ui.http.collections")}</span>
            <button type="button" className="http-icon-button" title={t("ui.http.import_tip")} aria-label={t("ui.http.import")} onClick={importFile}>
              <Upload size={14} />
            </button>
            <button type="button" className="http-icon-button" title={t("ui.http.new_collection")} aria-label={t("ui.http.new_collection")} onClick={newCollection}>
              <Plus size={14} />
            </button>
          </div>
          <ul className="http-tree-list">
            {http.collections.map((c) => (
              <CollectionNode key={c.id} collection={c} expanded={expanded} toggle={toggle} active={http.active} open={http.open} menu={menu} marks={marks} drafts={http.drafts} />
            ))}
          </ul>
        </nav>

        <section className="http-main" aria-label={t("ui.http.requests")}>
          <div className="http-tabs" role="tablist" aria-label={t("ui.http.open_requests")}>
            {http.tabs.map((id) => {
              const found = findRequest(http.collections, id);
              if (!found) return null;
              const on = id === http.active;
              return (
                <div key={id} className={`http-tab${on ? " on" : ""}`}>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={on}
                    className="http-tab-name"
                    title={[...found.path, found.request.name].join(" › ")}
                    onClick={() => {
                      http.setActive(id);
                      showInTree(id);
                    }}
                  >
                    <MethodBadge method={found.request.method} />
                    {found.request.name}
                    {http.sent[id]?.busy && <Loader2 size={11} className="http-spin" />}
                  </button>
                  <button type="button" className="http-tab-close" title={t("ui.common.close")} aria-label={t("ui.http.close_named", { name: found.request.name })} onClick={() => http.close(id)}>
                    <X size={12} />
                  </button>
                </div>
              );
            })}
          </div>
          {openTab ? (
            <RequestView
              key={openTab.request.id}
              collection={openTab.collection}
              request={openTab.request}
              environment={http.environment}
              globals={http.globals}
              layout={layout}
              sent={http.sent[openTab.request.id]}
              onEdit={http.edit}
              onPasteCurl={(command) => http.pasteCurl(openTab.request, command).catch((e) => setFailed(t("ui.http.curl_not_read", { reason: errorText(e) })))}
              onSend={() => sendNow(openTab.request.id)}
              revealPath={revealPath}
              onRevealed={revealRevealed}
              onSaveResponse={() => http.saveResponse(openTab.request.id).catch((e) => setFailed(t("ui.http.response_not_saved", { reason: errorText(e) })))}
              scripts={http.scripts[openTab.collection.id] ?? NO_SCRIPTS}
              onTurnScripts={(hashes, on) => void http.turnScripts(openTab.collection.id, hashes, on)}
              onEditScript={(listen, code) => http.editScript(openTab.collection.id, openTab.request.id, listen, code)}
              typedScripts={http.typed}
              drafts={drafted(http.drafts, openTab.collection.id, openTab.request.id)}
              onApplyDraft={(d) => void http.applyDraft(d)}
              onRejectDraft={(d) => void http.rejectDraft(d)}
            />
          ) : (
            <p className="http-quiet http-empty">{t("ui.http.pick_request")}</p>
          )}
        </section>
      </div>
      <Modal
        title={t(NAMING_TITLE[renaming?.kind ?? "rename"])}
        open={renaming !== null}
        onClose={() => setRenaming(null)}
        footer={
          <>
            <button type="button" className="btn btn-ghost" onClick={() => setRenaming(null)}>
              {t("ui.common.cancel")}
            </button>
            <button type="button" className="btn btn-primary" disabled={!renaming?.name.trim()} onClick={rename}>
              {renaming?.kind === "rename" ? t("ui.common.rename") : t("ui.http.create")}
            </button>
          </>
        }
      >
        <input
          className="http-rename"
          ref={selectAll}
          value={renaming?.name ?? ""}
          aria-label={t("ui.http.name")}
          onChange={(e) => renaming && setRenaming({ ...renaming, name: e.target.value })}
          // A form field's Enter, as in every settings form here — not a shortcut.
          onKeyDown={(e) => {
            if (!matches(e, "accept")) return;
            e.preventDefault();
            rename();
          }}
        />
      </Modal>
      <Modal
        title={t("ui.http.delete_named", { name: deleting?.name ?? "" })}
        open={deleting !== null}
        onClose={() => setDeleting(null)}
        footer={
          <>
            <button type="button" className="btn btn-ghost" onClick={() => setDeleting(null)}>
              {t("ui.common.cancel")}
            </button>
            <button type="button" className="btn btn-primary" onClick={remove}>
              {t("ui.common.delete")}
            </button>
          </>
        }
      >
        <p className="http-confirm">{deleting?.what}</p>
      </Modal>
      <Modal
        title={t("ui.http.move_named", { name: moving?.name ?? "" })}
        open={moving !== null}
        onClose={() => setMoving(null)}
        footer={
          <>
            <button type="button" className="btn btn-ghost" onClick={() => setMoving(null)}>
              {t("ui.common.cancel")}
            </button>
            <button type="button" className="btn btn-primary" disabled={!moving?.to} onClick={move}>
              {t("ui.http.move")}
            </button>
          </>
        }
      >
        {targets.every((t) => t.here) ? (
          <p className="http-confirm">{t("ui.http.nowhere_to_put_it")}</p>
        ) : (
          moving && <MovePicker key={moving.id} places={targets} value={moving.to} onPick={(to) => setMoving({ ...moving, to })} />
        )}
      </Modal>
      <Modal
        title={t("ui.http.not_done")}
        open={shownProblem !== null}
        onClose={dismiss}
        footer={
          <button type="button" className="btn btn-primary" onClick={dismiss}>
            {t("ui.common.ok")}
          </button>
        }
      >
        <p className="http-confirm">{shownProblem}</p>
      </Modal>
    </Page>
  );
}

// Focused with the name selected, as a new name replaces it more often than not. Outside
// the component: a new function each render would be called again, and select again.
const selectAll = (input: HTMLInputElement | null) => input?.select();

/** A curl command, as DevTools and docs write it. */
const CURL = /^\s*curl\s/;

/** What the name dialog names: a node there is, or one made on Create. */
type Naming =
  | { kind: "rename"; id: string; name: string }
  | { kind: "collection"; name: string }
  | { kind: "request" | "folder"; parent: string; name: string };

const NAMING_TITLE: Record<Naming["kind"], MessageKey> = { rename: "ui.common.rename", collection: "ui.http.new_collection", request: "ui.http.new_request", folder: "ui.http.new_folder" };

function MethodBadge({ method }: { method: HttpMethod }) {
  return <span className={`http-method http-method-${method.toLowerCase()}`}>{method === "DELETE" ? "DEL" : method === "OPTIONS" ? "OPT" : method}</span>;
}

type TreeNode = { id: string; name: string; kind: "collection" | "folder" | "request" };
type Action = { value: string; label: string; hint?: string; icon?: ReactNode; disabled?: boolean; run: () => void };
type TreeProps = {
  expanded: Set<string>;
  toggle: (id: string) => void;
  active: string | null;
  open: (id: string) => void;
  menu: (node: TreeNode) => Action[];
  /** A level's own scripts, by its id or its collection's: "off" when any of them is. */
  marks: Map<string, Mark>;
  /** The model's drafts waiting, each marked on its request. */
  drafts: HttpScriptDraft[];
};
type Mark = "on" | "off";

/** Says a level carries Postman scripts and whether they run — on hover, in words. */
function ScriptsMark({ mark }: { mark: Mark | undefined }) {
  useT();
  if (!mark) return null;
  const said = mark === "on" ? t("ui.http.scripts_mark_on") : t("ui.http.scripts_mark_off");
  const where = mark === "on" ? t("ui.http.scripts_mark_on_why") : t("ui.http.scripts_mark_off_why");
  return (
    <span className={`http-tree-mark${mark === "off" ? " off" : ""}`} title={t("ui.http.said_where", { said, where })} aria-label={said}>
      <FileCode2 size={12} />
    </span>
  );
}

/** Says a chat's script draft waits on this request (HC-11d). */
function DraftMark({ count }: { count: number }) {
  useT();
  if (!count) return null;
  const said = t("ui.http.drafts_waiting" as PluralBase, { count });
  return (
    <span className="http-tree-mark draft" title={t("ui.http.draft_where", { said })} aria-label={said}>
      <FilePen size={12} />
    </span>
  );
}

/** The drafts waiting on the requests in `folder`, however deep. */
function draftsUnder(drafts: HttpScriptDraft[], collection: string, folder: Item): number {
  const requests = new Set<string>();
  const walk = (item: Item): void => void (item.kind === "request" ? requests.add(item.id) : item.items.forEach(walk));
  walk(folder);
  return drafts.filter((d) => d.collection === collection && requests.has(d.request)).length;
}

const NO_SCRIPTS: HttpScriptState[] = [];
const NO_DRAFTS: HttpScriptDraft[] = [];

/** Each level's mark: its own scripts' states, "off" when any is. */
function scriptMarks(collections: Collection[], states: Record<string, HttpScriptState[]>): Map<string, Mark> {
  const marks = new Map<string, Mark>();
  for (const c of collections)
    for (const s of states[c.id] ?? []) {
      const at = s.item ?? c.id;
      if (marks.get(at) !== "off") marks.set(at, s.on ? "on" : "off");
    }
  return marks;
}

/** A row of the tree, and beside it what can be done to it. */
function TreeRow({ node, menu, children }: { node: TreeNode; menu: TreeProps["menu"]; children: ReactNode }) {
  useT();
  const actions = menu(node);
  return (
    <div className="http-tree-item">
      {children}
      <span className="http-tree-menu">
        <Dropdown
          label={<MoreHorizontal size={14} aria-label={t("ui.http.actions_for", { name: node.name })} />}
          title={t("ui.http.actions_for", { name: node.name })}
          options={actions.map(({ value, label, hint, icon, disabled }) => ({ value, label, hint, icon, disabled }))}
          value=""
          onPick={(value) => actions.find((a) => a.value === value)?.run()}
          below
          right
        />
      </span>
    </div>
  );
}

function CollectionNode({ collection, ...tree }: { collection: Collection } & TreeProps) {
  useT();
  const isOpen = tree.expanded.has(collection.id);
  return (
    <li>
      <TreeRow node={{ id: collection.id, name: collection.name, kind: "collection" }} menu={tree.menu}>
        <button type="button" className="http-tree-row http-tree-collection" aria-expanded={isOpen} onClick={() => tree.toggle(collection.id)}>
          {isOpen ? <ChevronDown size={13} className="http-tree-chevron" /> : <ChevronRight size={13} className="http-tree-chevron" />}
          <Layers size={13} className="http-tree-icon" />
          <span className="http-tree-name">{collection.name}</span>
          <ScriptsMark mark={tree.marks.get(collection.id)} />
          <DraftMark count={tree.drafts.filter((d) => d.collection === collection.id).length} />
        </button>
      </TreeRow>
      {isOpen &&
        (collection.error ? (
          <p className="http-error http-tree-empty">{t("ui.http.does_not_read", { reason: collection.error })}</p>
        ) : collection.items.length > 0 ? (
          <Items items={collection.items} collection={collection.id} {...tree} />
        ) : (
          <p className="http-quiet http-tree-empty">{t("ui.http.no_requests_yet")}</p>
        ))}
    </li>
  );
}

function Items({ items, collection, ...tree }: { items: Item[]; collection: string } & TreeProps) {
  useT();
  return (
    <ul className="http-tree-list">
      {items.map((item) =>
        item.kind === "folder" ? (
          <li key={item.id}>
            <TreeRow node={{ id: item.id, name: item.name, kind: "folder" }} menu={tree.menu}>
              <button type="button" className="http-tree-row" aria-expanded={tree.expanded.has(item.id)} onClick={() => tree.toggle(item.id)}>
                {tree.expanded.has(item.id) ? <FolderOpen size={13} className="http-tree-icon" /> : <Folder size={13} className="http-tree-icon" />}
                <span className="http-tree-name">{item.name}</span>
                <ScriptsMark mark={tree.marks.get(item.id)} />
                <DraftMark count={draftsUnder(tree.drafts, collection, item)} />
              </button>
            </TreeRow>
            {tree.expanded.has(item.id) && <Items items={item.items} collection={collection} {...tree} />}
          </li>
        ) : (
          <li key={item.id}>
            <TreeRow node={{ id: item.id, name: item.name, kind: "request" }} menu={tree.menu}>
              <button type="button" className={`http-tree-row${tree.active === item.id ? " on" : ""}`} data-tree-request={item.id} onClick={() => tree.open(item.id)}>
                <MethodBadge method={item.method} />
                <span className="http-tree-name">{item.name}</span>
                <ScriptsMark mark={tree.marks.get(item.id)} />
                <DraftMark count={tree.drafts.filter((d) => d.collection === collection && d.request === item.id).length} />
              </button>
            </TreeRow>
          </li>
        ),
      )}
    </ul>
  );
}

function ago(at: number): string {
  const minutes = Math.round((Date.now() - at) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.round(hours / 24)}d`;
}

/** Opening a send's request from the history, if it is still there. */
type Opening = { canOpen: (requestId: string) => boolean; onOpen: (requestId: string) => void };

const pairs = (headers: [string, string][]): Pair[] => headers.map(([key, value]) => ({ key, value }));
const statusOf = (outcome: HttpOutcome) => (outcome.kind === "response" ? outcome.status : null);

/** The jar by domain: names and dates, no value leaves the backend. */
function CookieList() {
  useT();
  const { cookies, problem, remove, clear } = useHttpCookies();
  if (cookies === null) return <p className="http-quiet">{problem ?? t("ui.http.reading")}</p>;
  if (cookies.length === 0) return <p className="http-quiet">{t("ui.http.no_cookies")}</p>;
  return (
    <div className="http-form">
      {problem && <p className="http-kept">{problem}</p>}
      <table className="http-pairs http-cookies">
        <thead>
          <tr>
            <th>{t("ui.http.domain")}</th>
            <th>{t("ui.http.name")}</th>
            <th>{t("ui.http.path")}</th>
            <th>{t("ui.http.expires")}</th>
            <th aria-label={t("ui.http.remove")} />
          </tr>
        </thead>
        <tbody>
          {cookies.map((c) => (
            <tr key={`${c.domain} ${c.path} ${c.name}`}>
              <td className="http-mono">{c.domain}</td>
              <td className="http-mono">{c.name}</td>
              <td className="http-mono">{c.path}</td>
              <td>{c.expiresAt ? new Date(c.expiresAt).toLocaleString() : t("ui.http.when_cleared")}</td>
              <td>
                <button type="button" className="http-icon-button" title={t("ui.http.delete_named_action", { name: c.name })} aria-label={t("ui.http.delete_named_action", { name: c.name })} onClick={() => remove(c)}>
                  <X size={13} />
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div>
        <button type="button" className="btn" onClick={clear}>
          {t("ui.http.clear_all")}
        </button>
      </div>
    </div>
  );
}

/**
 * A collection's shared headers (`docs/78`): its sets, the values living in the collection's own
 * variables — so what is typed here is a change to the file, and every request that writes
 * `{{hdr.…}}` follows.
 */
function SetSheet({ collection, on }: { collection: string; on: SetChanged }) {
  useT();
  const { sets, problem, saveRow, removeRow, removeSet, renameKey, renameSet } = useHttpSet(collection, on);
  // A set is no set until it has a row: a new one is a name, `headers_1` and on, waiting for its
  // first — and a draft nobody typed into is no set at all.
  const [drafts, setDrafts] = useState<string[]>([]);
  const addSet = () => {
    const taken = new Set([...(sets ?? []).map((set) => set.name), ...drafts]);
    let at = 1;
    while (taken.has(`headers_${at}`)) at++;
    setDrafts((all) => [...all, `headers_${at}`]);
  };
  const renameDraft = (from: string, to: string) => setDrafts((all) => all.map((name) => (name === from ? to : name)));
  const dropDraft = (name: string) => setDrafts((all) => all.filter((found) => found !== name));
  if (sets === null) return <p className="http-quiet">{problem ?? t("ui.http.reading")}</p>;
  // A draft whose first row was written is a set of the file, and the file's to show.
  const waiting = drafts.filter((name) => !sets.some((set) => set.name === name));
  return (
    <div className="http-set">
      {sets.map((set) => (
        <SetBlock key={set.name} set={set} saveRow={saveRow} removeRow={removeRow} renameKey={renameKey} renameSet={renameSet} removeSet={removeSet} />
      ))}
      {waiting.map((name) => (
        <SetBlock
          key={`draft:${name}`}
          set={{ name, rows: [] }}
          saveRow={saveRow}
          removeRow={() => {}}
          renameKey={() => {}}
          renameSet={renameDraft}
          removeSet={dropDraft}
        />
      ))}
      <div className="http-set-add">
        <button type="button" className="http-bar-button" title={t("ui.http.set_new_set_why")} onClick={addSet}>
          <Plus size={13} />
          {t("ui.http.set_new_set")}
        </button>
      </div>
      {problem && <p className="http-quiet http-set-problem">{problem}</p>}
    </div>
  );
}

/** One set: its rows, a key renamed within it, a row added, and the set itself renamed or gone. */
function SetBlock({
  set,
  saveRow,
  removeRow,
  renameKey,
  renameSet,
  removeSet,
}: {
  set: HttpSet;
  saveRow: (set: string, key: string, value: string) => void;
  removeRow: (set: string, key: string) => void;
  renameKey: (set: string, from: string, to: string) => void;
  renameSet: (from: string, to: string) => void;
  removeSet: (set: string) => void;
}) {
  useT();
  // A key of this set being renamed, the set's own name being renamed, and the row being typed.
  const [renaming, setRenaming] = useState<{ from: string; to: string } | null>(null);
  const [naming, setNaming] = useState<{ from: string; to: string } | null>(null);
  const [fresh, setFresh] = useState({ key: "", value: "" });
  const typed = useRef(fresh);
  typed.current = fresh;
  const commitNow = useRef<() => void>(() => {});
  commitNow.current = () => {
    const { key, value } = typed.current;
    if (!key.trim()) return;
    saveRow(set.name, key.trim(), value);
    setFresh({ key: "", value: "" });
  };
  useEffect(
    () => () => {
      const { key, value } = typed.current;
      if (key.trim() && value !== "") commitNow.current();
    },
    [],
  );
  const renameKeyNow = () => {
    if (!renaming) return;
    const to = renaming.to.trim();
    if (to && to !== renaming.from) renameKey(set.name, renaming.from, to);
    setRenaming(null);
  };
  const renameSetNow = () => {
    if (!naming) return;
    const to = naming.to.trim();
    if (to && to !== naming.from) renameSet(naming.from, to);
    setNaming(null);
  };
  return (
    <section className="http-set-block">
      <header className="http-set-head">
        {naming?.from === set.name ? (
          <input
            className="http-mono"
            aria-label={t("ui.http.set_rename")}
            autoFocus
            value={naming.to}
            onChange={(e) => setNaming({ from: set.name, to: e.target.value })}
            onBlur={renameSetNow}
            onKeyDown={(e) => {
              if (!matches(e, "accept")) return;
              e.preventDefault();
              renameSetNow();
            }}
          />
        ) : (
          <button type="button" className="http-mono http-set-name" title={t("ui.http.set_rename_set_why")} aria-label={t("ui.http.set_rename_set", { name: set.name })} onClick={() => setNaming({ from: set.name, to: set.name })}>
            {set.name}
          </button>
        )}
        <button type="button" className="http-icon-button" title={t("ui.http.set_delete_why")} aria-label={t("ui.http.set_delete", { name: set.name })} onClick={() => removeSet(set.name)}>
          <Trash2 size={13} />
        </button>
      </header>
      <table className="http-pairs">
        <thead>
          <tr>
            <th>{t("ui.http.set_key")}</th>
            <th>{t("ui.http.value")}</th>
            <th className="http-set-uses">{t("ui.http.set_used")}</th>
            <th aria-label={t("ui.http.remove")} />
          </tr>
        </thead>
        <tbody>
          {set.rows.map((row) => (
            <tr key={row.key}>
              <td>
                {renaming?.from === row.key ? (
                  <input
                    className="http-mono"
                    aria-label={t("ui.http.set_rename")}
                    autoFocus
                    value={renaming.to}
                    onChange={(e) => setRenaming({ from: row.key, to: e.target.value })}
                    onBlur={renameKeyNow}
                    onKeyDown={(e) => {
                      if (!matches(e, "accept")) return;
                      e.preventDefault();
                      renameKeyNow();
                    }}
                  />
                ) : (
                  <button type="button" className="http-mono http-set-key" title={t("ui.http.set_rename_why")} aria-label={t("ui.http.set_rename_named", { name: row.key })} onClick={() => setRenaming({ from: row.key, to: row.key })}>
                    {row.key}
                  </button>
                )}
              </td>
              <td>
                <input
                  key={`${row.key}:${row.value}`}
                  className="http-mono"
                  aria-label={t("ui.http.value")}
                  defaultValue={row.value}
                  onBlur={(e) => {
                    if (e.target.value !== row.value) saveRow(set.name, row.key, e.target.value);
                  }}
                  onKeyDown={(e) => {
                    if (matches(e, "accept")) e.currentTarget.blur();
                  }}
                />
              </td>
              <td className="http-set-uses" title={t("ui.http.set_uses" as PluralBase, { count: row.uses })}>
                {row.uses}
              </td>
              <td>
                <button type="button" className="http-icon-button" title={t("ui.http.remove")} aria-label={t("ui.http.remove_named", { name: row.key })} onClick={() => removeRow(set.name, row.key)}>
                  <Trash2 size={13} />
                </button>
              </td>
            </tr>
          ))}
          <tr>
            <td>
              <input className="http-mono" aria-label={t("ui.http.set_new_key")} placeholder={t("ui.http.set_new_key")} value={fresh.key} onChange={(e) => setFresh({ ...fresh, key: e.target.value })} onKeyDown={(e) => { if (!matches(e, "accept")) return; e.preventDefault(); commitNow.current(); }} />
            </td>
            <td>
              <input
                className="http-mono"
                aria-label={t("ui.http.set_new_value")}
                placeholder={t("ui.http.set_new_value")}
                value={fresh.value}
                onChange={(e) => setFresh({ ...fresh, value: e.target.value })}
                onBlur={() => commitNow.current()}
                onKeyDown={(e) => {
                  if (!matches(e, "accept")) return;
                  e.preventDefault();
                  commitNow.current();
                }}
              />
            </td>
            <td />
            <td>
              <button type="button" className="http-icon-button" title={t("ui.http.set_add_row")} aria-label={t("ui.http.set_add_row")} onClick={() => commitNow.current()}>
                <Plus size={13} />
              </button>
            </td>
          </tr>
        </tbody>
      </table>
    </section>
  );
}

function HistoryList({ entries, ...opening }: { entries: HttpHistoryEntry[] | null } & Opening) {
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

function HistoryRow({ entry, expanded, onToggle, ...opening }: { entry: HttpHistoryEntry; expanded: boolean; onToggle: () => void } & Opening) {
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
function Exchange({ entry, canOpen, onOpen }: { entry: HttpHistoryEntry } & Opening) {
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

type Tab = "params" | "headers" | "auth" | "body" | "scripts" | "description" | "preview";

/** The response under the request, beside it, or on a tab of its own. */
type Layout = "stacked" | "side" | "tabs";
const LAYOUTS = [
  { value: "stacked", icon: Rows2, title: "ui.http.response_under" },
  { value: "side", icon: Columns2, title: "ui.http.response_beside" },
  { value: "tabs", icon: PanelTop, title: "ui.http.response_as_tabs" },
] as const;
const isLayout = (v: unknown): v is Layout => v === "stacked" || v === "side" || v === "tabs";
const isIds = (v: unknown): v is string[] => Array.isArray(v) && v.every((id) => typeof id === "string");

/**
 * Neither side closes: the request keeps its tabs and a couple of lines of
 * body, the response its tabs and a few lines — under it, or beside it. On tabs
 * there is no line between them to drag.
 */
const PANE_MIN: Record<Layout, number> = { stacked: 160, side: 400, tabs: 160 };
const RESPONSE_MIN: Record<Layout, number> = { stacked: 160, side: 320, tabs: 160 };
const isSize = (v: unknown): v is number | null => v === null || (typeof v === "number" && v > 0);

/**
 * Where a move goes, as the tree it is: a list in the dialog, not a dropdown — the
 * dialog's body scrolls, and would cut a menu off. A place that holds others folds;
 * at first only the way to where the item is now is open, so many collections are
 * a short list.
 */
function MovePicker({ places, value, onPick }: { places: MovePlace[]; value: string | null; onPick: (id: string) => void }) {
  useT();
  const holders = new Set(places.flatMap((p) => p.parents));
  const [closed, setClosed] = useState(() => {
    const here = places.find((p) => p.here);
    const open = new Set(here ? [...here.parents, here.id] : []);
    return new Set([...holders].filter((id) => !open.has(id)));
  });
  const fold = (id: string) =>
    setClosed((c) => {
      const next = new Set(c);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const all = closed.size > 0;
  return (
    <div className="http-move">
      {holders.size > 0 && (
        <button type="button" className="http-bar-button http-move-all" onClick={() => setClosed(all ? new Set() : new Set(holders))}>
          {all ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          {all ? t("ui.http.expand_all") : t("ui.http.collapse_all")}
        </button>
      )}
      <div className="http-move-list" role="listbox" aria-label={t("ui.http.move_where")}>
        {places
          .filter((p) => !p.parents.some((id) => closed.has(id)))
          .map((p) => (
            <div key={p.id} className="http-move-row" style={{ "--depth": p.parents.length } as CSSProperties}>
              {holders.has(p.id) ? (
                <button type="button" className="http-icon-button" aria-label={closed.has(p.id) ? t("ui.http.expand_named", { name: p.label }) : t("ui.http.collapse_named", { name: p.label })} aria-expanded={!closed.has(p.id)} onClick={() => fold(p.id)}>
                  {closed.has(p.id) ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                </button>
              ) : (
                <span className="http-move-gap" />
              )}
              <button
                type="button"
                role="option"
                aria-label={p.label}
                aria-selected={value === p.id}
                disabled={p.here}
                title={p.here ? t("ui.http.here_now") : p.label}
                className={`http-move-target${p.parents.length === 0 ? " collection" : ""}${value === p.id ? " on" : ""}`}
                onClick={() => onPick(p.id)}
              >
                {p.parents.length > 0 && <Folder size={13} className="http-tree-icon" />}
                <span className="http-move-name">{p.name}</span>
                {p.here && <span className="http-move-here">{t("ui.http.here_now")}</span>}
              </button>
            </div>
          ))}
      </div>
    </div>
  );
}

/** What a variable is said to be on hover: its value, or that nothing in scope has it. */
const variableTitle = (name: string, value: string | null) =>
  name.startsWith("$")
    ? value === null
      ? t("ui.http.var_unknown_dynamic", { name })
      : t("ui.http.var_dynamic", { name, value })
    : value === null
      ? t("ui.http.var_unset", { name })
      : t("ui.http.var_value", { name, value });

/** What a path variable is said to be on hover: the value Params holds, or that it has none. */
const pathTitle = (name: string, value: string | null) =>
  value === null ? t("ui.http.path_unset", { name: `:${name}` }) : t("ui.http.path_value", { name: `:${name}`, value });

/** `{{variables}}` in an editor, found or not, their value on hover. */
function variableMarks(values: ReadonlyMap<string, string>): Extension {
  const decorator = new MatchDecorator({
    regexp: new RegExp(VARIABLE.source, "g"),
    decoration: (m) => {
      const value = variableValue(m[1], values);
      return Decoration.mark({ class: value === null ? "cm-variable missing" : "cm-variable", attributes: { title: variableTitle(m[1], value) } });
    },
  });
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = decorator.createDeco(view);
      }
      update(update: ViewUpdate) {
        this.decorations = decorator.updateDeco(update, this.decorations);
      }
    },
    { decorations: (plugin) => plugin.decorations },
  );
}

/**
 * The list a `{{` opens in an editor — the body — of the variables in scope, a
 * secret masked; picked, `{{name}}` replaces what was typed, the closer kept once.
 * Its keys by the registry, as the field's list has them.
 */
function variableCompletion(values: ReadonlyMap<string, string>): Extension {
  const source = (context: CompletionContext) => {
    const at = context.matchBefore(/\{\{\s*[^{}\s]*/);
    if (!at) return null;
    return {
      from: at.from,
      filter: false,
      options: variableHints(values, variableAt(at.text, at.text.length)?.typed ?? "").map(({ name, value }) => ({
        label: `{{${name}}}`,
        detail: value,
        apply: (view: EditorView, _: unknown, from: number, to: number) => {
          const text = view.state.sliceDoc(from, Math.min(view.state.doc.length, to + 200));
          const put = putVariable(text, 0, to - from, name);
          view.dispatch({ changes: { from, to: from + text.length, insert: put.text }, selection: { anchor: from + put.caret } });
        },
      })),
    };
  };
  return completionList(source);
}

/**
 * An editor's list of `source`: drawn into the page's body, where the editor's box does not
 * cut it or what it says beside it, and moved, picked and closed by the registry's keys, as a
 * field's list is.
 */
function completionList(source: (context: CompletionContext) => CompletionResult | null): Extension {
  return [
    autocompletion({ override: [source], icons: false, defaultKeymap: false, tooltipClass: () => "http-completions" }),
    tooltips({ parent: document.body }),
    COMPLETION_KEYS,
  ];
}

const COMPLETION_KEYS = Prec.highest(
  keymap.of([
    {
      any: (view, e) =>
        matches(e, "httpVarNext")
          ? moveCompletionSelection(true)(view)
          : matches(e, "httpVarPrev")
            ? moveCompletionSelection(false)(view)
            : matches(e, "httpVarPick")
              ? acceptCompletion(view)
              : matches(e, "close") && closeCompletion(view),
    },
  ]),
);

/**
 * What a script's own editor offers as it is typed: Postman's `pm.*` (`pmApi.json`), what a
 * script running at `listen` has — the response only after it — each with its arguments and what it does.
 */
function scriptCompletion(listen: "prerequest" | "test", variables: Record<PmScope, ReadonlyMap<string, string>>): Extension {
  const source = (context: CompletionContext) => {
    const before = context.state.sliceDoc(Math.max(0, context.pos - 2000), context.pos);
    // The name in `pm.environment.get('…`: that scope's variables, each by its value, a secret masked.
    const named = pmVariableAt(before);
    if (named) {
      return {
        from: context.pos - (before.length - named.from),
        validFor: /^[^'"`\\\n]*$/,
        options: [...variables[named.scope]].map(([name, value]) => ({ label: name, type: "variable", detail: value })),
      };
    }
    const found = pmCompletions(before, listen);
    if (!found) return null;
    return {
      from: context.pos - (before.length - found.from),
      validFor: /^[\w$]*$/,
      options: found.members.map((m) => ({ label: m.name, type: m.kind, detail: m.detail, info: m.info })),
    };
  };
  return completionList(source);
}

/**
 * Whether a one-line `input` pulls its own text along while a selection is dragged past its
 * edge: Chromium does, the Windows webview (WebView2) among them. WebKit scrolls a
 * `textarea` that way and an `input` not (bugs 74346, 119760), and on macOS it does not
 * even scroll the page at its edge (317717) — there the field is moved by the drag itself.
 */
const FIELD_SCROLLS_ITSELF = windowsFrame;

/**
 * A text field whose `{{variables}}` are drawn found or not. A field cannot
 * colour part of its text, so while it holds a variable its own text is made
 * invisible and drawn again over it — the caret, the selection and the
 * field's look stay the field's. The value of each is on the field's hover.
 */
function VarInput({ values, value, className, pathValues, ...field }: InputHTMLAttributes<HTMLInputElement> & { value: string; values: ReadonlyMap<string, string>; pathValues?: ReadonlyMap<string, string> }) {
  const input = useRef<HTMLInputElement>(null);
  const over = useRef<HTMLSpanElement>(null);
  const id = useId();
  // Where the caret is while the field has focus; `null` keeps the list closed.
  const [caret, setCaret] = useState<number | null>(null);
  const [active, setActive] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const typing = caret === null || dismissed ? null : variableAt(value, caret);
  const hints = typing ? variableHints(values, typing.typed) : [];
  const picked = hints[Math.min(active, hints.length - 1)];
  // The hint the keys moved to stays in sight: `{{$` lists a hundred.
  const pickedAt = picked ? hints.indexOf(picked) : -1;
  useEffect(() => {
    if (pickedAt >= 0) document.getElementById(`${id}-${pickedAt}`)?.scrollIntoView({ block: "nearest" });
  }, [id, pickedAt]);
  // The caret a pick leaves, set once React has put the new text in.
  const after = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (after.current === null || !input.current) return;
    input.current.setSelectionRange(after.current, after.current);
    setCaret(after.current);
    after.current = null;
  });
  // Put in as typing would be — the field's own onChange gets it — so every caller takes it as it takes a key.
  const pick = (name: string) => {
    if (!typing || caret === null || !input.current) return;
    const put = putVariable(value, typing.from, caret, name);
    after.current = put.caret;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input.current, put.text);
    input.current.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const keyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (picked) {
      const moves = matches(e, "httpVarNext") ? 1 : matches(e, "httpVarPrev") ? -1 : 0;
      if (moves) {
        e.preventDefault();
        return setActive((active + moves + hints.length) % hints.length);
      }
      if (matches(e, "httpVarPick")) {
        e.preventDefault();
        return pick(picked.name);
      }
      if (matches(e, "close")) {
        e.stopPropagation();
        return setDismissed(true);
      }
    }
    field.onKeyDown?.(e);
  };
  const parts = variableParts(value, values, pathValues);
  const marked = parts.some((part) => part.variable || part.path);
  // The drawn text sits where the field's would: its font, padding and border, and where it is scrolled to.
  const follow = () => {
    if (input.current && over.current) over.current.scrollLeft = input.current.scrollLeft;
  };
  useLayoutEffect(() => {
    if (!input.current || !over.current) return;
    const s = getComputedStyle(input.current);
    Object.assign(over.current.style, {
      fontFamily: s.fontFamily,
      fontSize: s.fontSize,
      fontWeight: s.fontWeight,
      letterSpacing: s.letterSpacing,
      color: s.color,
      textDecorationLine: s.textDecorationLine,
      paddingTop: s.paddingTop,
      paddingRight: s.paddingRight,
      paddingBottom: s.paddingBottom,
      paddingLeft: s.paddingLeft,
      borderTopWidth: s.borderTopWidth,
      borderRightWidth: s.borderRightWidth,
      borderBottomWidth: s.borderBottomWidth,
      borderLeftWidth: s.borderLeftWidth,
    });
    follow();
  });
  // A selection dragged past the field's edge pulls the text under it along, so that what
  // the drag reaches is what the drag shows. Only the field is moved here, and never the
  // selection: the browser's drag owns that, and a range written back into it comes out
  // from the wrong end — the next move takes its anchor to be where the range says.
  const drag = useRef<{ at: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  useLayoutEffect(() => {
    const el = input.current;
    if (!dragging || !el || FIELD_SCROLLS_ITSELF) return;
    let frame = requestAnimationFrame(function step() {
      const held = drag.current;
      if (held) {
        const box = el.getBoundingClientRect();
        const out = held.at < box.left ? held.at - box.left : held.at > box.right ? held.at - box.right : 0;
        // Faster the further out the pointer is — a scroll at an edge, not a step.
        const by = Math.sign(out) * Math.min(24, Math.max(4, Math.abs(out) / 3));
        if (by !== 0) el.scrollLeft = Math.max(0, Math.min(el.scrollLeft + by, el.scrollWidth - el.clientWidth));
      }
      frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [dragging]);
  // Where the pointer is, taken from the window: dragging a selection past the field's edge
  // takes it out of the field, and a pointer up out there ends the drag all the same.
  useEffect(() => {
    if (!dragging) return;
    const moved = (e: PointerEvent) => {
      if (drag.current) drag.current.at = e.clientX;
    };
    const letGo = () => {
      drag.current = null;
      setDragging(false);
    };
    window.addEventListener("pointermove", moved);
    window.addEventListener("pointerup", letGo);
    window.addEventListener("pointercancel", letGo);
    return () => {
      window.removeEventListener("pointermove", moved);
      window.removeEventListener("pointerup", letGo);
      window.removeEventListener("pointercancel", letGo);
    };
  }, [dragging]);
  const title = parts.flatMap((part) => (part.variable ? [variableTitle(part.variable.name, part.variable.value)] : part.path ? [pathTitle(part.path.name, part.path.value)] : [])).join("\n");
  return (
    <span className="http-var-field">
      <input
        {...field}
        ref={input}
        value={value}
        title={title || field.title}
        className={`${className ?? ""}${marked ? " http-var-hidden" : ""}`}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={!!picked}
        aria-controls={picked ? `${id}-list` : undefined}
        aria-activedescendant={picked ? `${id}-${hints.indexOf(picked)}` : undefined}
        autoComplete="off"
        onChange={(e) => {
          field.onChange?.(e);
          setCaret(e.target.selectionStart);
          setActive(0);
          setDismissed(false);
        }}
        onKeyDown={keyDown}
        onBlur={(e) => {
          setCaret(null);
          field.onBlur?.(e);
        }}
        onScroll={follow}
        onPointerDown={(e) => {
          field.onPointerDown?.(e);
          if (e.button !== 0) return;
          // Where the pointer is until it is let go; the text it drags is the field's own.
          drag.current = { at: e.clientX };
          setDragging(true);
        }}
        onSelect={(e) => {
          follow();
          setCaret(e.currentTarget.selectionStart);
        }}
        onKeyUp={follow}
      />
      {picked && (
        <div className="http-var-list" role="listbox" id={`${id}-list`} aria-label={t("ui.http.variables")}>
          {hints.map((hint, i) => (
            <div
              key={hint.name}
              id={`${id}-${i}`}
              role="option"
              aria-selected={hint === picked}
              className={`http-var-option${hint === picked ? " active" : ""}`}
              // Picked without taking the focus from the field.
              onPointerDown={(e) => {
                e.preventDefault();
                pick(hint.name);
              }}
            >
              <span className="http-mono">{`{{${hint.name}}}`}</span>
              <span className="http-var-value">{hint.value}</span>
            </div>
          ))}
        </div>
      )}
      {marked && (
        <span ref={over} className="http-var-over" aria-hidden="true">
          <span className="http-var-line">
            {parts.map((part, i) =>
              part.variable ? (
                <span key={i} className={`http-var${part.variable.value === null ? " missing" : ""}`}>
                  {part.text}
                </span>
              ) : part.path ? (
                <span key={i} className={`http-var http-path${part.path.value === null ? " missing" : ""}`}>
                  {part.text}
                </span>
              ) : (
                part.text
              ),
            )}
          </span>
        </span>
      )}
    </span>
  );
}

/** One of a row's tabs: what the row draws, and what the "⋯" names it by. */
type TabFace<Id extends string> = {
  id: Id;
  label: ReactNode;
  /** The same tab in the "⋯", where the preview's eye alone would say nothing. */
  menu: string;
  /** The mark beside the name: a count, or the dot of something to look at. */
  extra?: ReactNode;
  /** The eye: at the row's far end where there is room for it. */
  aside?: boolean;
  title?: string;
  ariaLabel?: string;
};

/**
 * A row of tabs, each with its mark — the request's, and in the card's header the
 * answer's too, `label` naming which of the two it is.
 *
 * `fitted` is the card's header, where the window can be narrower than the row:
 * the tabs it has no room for wait behind a "⋯" at the row's end, with their
 * marks, so that none of them is off the edge. Elsewhere they all stay, and wrap.
 */
function TabsRow<Id extends string>({
  label,
  items,
  value,
  onPick,
  fitted = false,
}: {
  /** What the row is a row of, for a reader that cannot see it. */
  label: string;
  items: TabFace<Id>[];
  value: Id;
  onPick: (id: Id) => void;
  fitted?: boolean;
}) {
  useT();
  const row = useRef<HTMLDivElement>(null);
  /** How many of the last tabs the window has no room for — none while they fit. */
  const [cut, setCut] = useState(0);

  useLayoutEffect(() => {
    if (!fitted) return;
    const el = row.current;
    const head = el?.parentElement;
    if (!el || !head) return;
    const measure = () => {
      // The room the head leaves this row: its own width less every child of the head
      // that keeps a width of its own — a spacer takes what is left, not room — and the
      // gaps between. Read on the head, and never on the row: the row gives way as tabs
      // go into the "⋯", and a width read there would put one more in on every pass.
      const gap = parseFloat(getComputedStyle(head).columnGap) || 0;
      let taken = 0;
      for (const child of Array.from(head.children) as HTMLElement[]) {
        if (child === el || child.offsetWidth === 0) continue;
        if (getComputedStyle(child).flexGrow !== "0") continue;
        taken += child.offsetWidth + gap;
      }
      const room = head.clientWidth - taken;
      const rowGap = parseFloat(getComputedStyle(el).columnGap) || 0;
      // Every tab's width, the ones already in the "⋯" included: out of the row they keep
      // the width they would have in it, and so come back when the window makes room.
      let more = 0;
      const widths = new Map<Id, number>();
      for (const child of Array.from(el.children) as HTMLElement[]) {
        const id = child.dataset.tab as Id | undefined;
        if (id === undefined) more = child.offsetWidth;
        else widths.set(id, child.offsetWidth);
      }
      // The longest run from the left that fits, the "⋯" counted in where it is needed.
      setCut(items.length - tabsThatFit(items.map((item) => widths.get(item.id) ?? 0), rowGap, more, room));
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(head);
    return () => watch.disconnect();
  });

  const shown = items.length - cut;
  // The tab on screen may be one the "⋯" took: the row then says it is in there, rather
  // than marking none as chosen while the pane below shows that very tab.
  const inMenu = cut > 0 && items.findIndex((item) => item.id === value) >= shown;
  return (
    <div className={`http-subtabs${fitted ? " http-subtabs-fit" : ""}`} role="tablist" aria-label={label} ref={row}>
      {items.map((item, i) => (
        <button
          key={item.id}
          type="button"
          role="tab"
          data-tab={item.id}
          aria-selected={value === item.id}
          // Out of the row, and out of the tab order with it: `visibility: hidden` still takes the focus.
          inert={i >= shown || undefined}
          className={`http-subtab${value === item.id ? " on" : ""}${item.aside ? " http-subtab-aside" : ""}${i >= shown ? " cut" : ""}`}
          title={item.title}
          aria-label={item.ariaLabel}
          onClick={() => onPick(item.id)}
        >
          {item.label}
          {item.extra}
        </button>
      ))}
      {fitted && (
        // Drawn whether or not anything is behind it: its width is what the row has to
        // keep for the tabs it can no longer show.
        <div className={`http-subtab-more${cut > 0 ? "" : " idle"}`}>
          <ChatMenu
            icon={<MoreHorizontal size={15} />}
            items={items.slice(shown).map((item) => ({ id: item.id, label: item.menu, icon: item.extra, onSelect: () => onPick(item.id) }))}
          />
          {inMenu && (
            <span className="http-dot http-dot-accent" role="img" aria-label={t("ui.http.tab_in_menu")} title={t("ui.http.tab_in_menu_why")} />
          )}
        </div>
      )}
    </div>
  );
}

function RequestView({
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
function DescriptionView({ text, onChange }: { text: string; onChange: (text: string) => void }) {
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
function PreviewView({ resolved, missing, marks }: { resolved: ReturnType<typeof resolveRequest>; missing?: string; marks: Extension }) {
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

function PairsTable({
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

const AUTH_TYPES: { value: string; label: MessageKey }[] = [
  { value: "inherit", label: "ui.http.auth_inherit" },
  { value: "noauth", label: "ui.http.no_auth" },
  { value: "bearer", label: "ui.http.auth_bearer" },
  { value: "basic", label: "ui.http.auth_basic" },
  { value: "apikey", label: "ui.http.auth_api_key" },
  { value: "digest", label: "ui.http.auth_digest" },
  { value: "oauth2", label: "ui.http.auth_oauth2" },
];

/** The grants Kibo gets a token by; anything else is shown as written, and takes a pasted token. */
const GRANTS: { value: string; label: MessageKey }[] = [
  { value: "client_credentials", label: "ui.http.grant_client" },
  { value: "password_credentials", label: "ui.http.grant_password" },
];

function authLine(auth: Auth): string {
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

function AuthEditor({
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

function OAuth2Editor({ auth, values, onChange }: { auth: Extract<Auth, { params: unknown }>; values: ReadonlyMap<string, string>; onChange: (a: Auth) => void }) {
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

function Field({ label, value, values, onChange }: { label: string; value: string; values: ReadonlyMap<string, string>; onChange: (v: string) => void }) {
  return (
    <label className="http-field-row">
      <span className="http-label">{label}</span>
      <VarInput className="http-input http-mono" spellCheck={false} values={values} value={value} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}

const BODY_MODES = [
  { value: "none", label: "none" },
  { value: "raw", label: "raw" },
  { value: "urlencoded", label: "x-www-form-urlencoded" },
  { value: "formdata", label: "form-data" },
];

function BodyEditor({ body, values, marks, onChange }: { body: Body; values: ReadonlyMap<string, string>; marks: Extension; onChange: (b: Body) => void }) {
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

const KIND = { prerequest: "ui.http.pre_request", test: "ui.http.post_response" } as const;

/** A level of the tree, as the window calls it — `of` where a sentence goes on ("deletes the {level}"), `nom` where it stands alone. */
const kindOf = (kind: string | undefined, which: "of" | "nom" = "of"): MessageKey =>
  kind === "folder" ? (which === "of" ? "ui.http.kind_folder" : "ui.http.kind_folder_nom") : kind === "collection" ? (which === "of" ? "ui.http.kind_collection" : "ui.http.kind_collection_nom") : which === "of" ? "ui.http.kind_request" : "ui.http.kind_request_nom";

/** `Orders · pre-request`, or the request's own `Pre-request`. */
function scriptLabel(collection: Collection, s: HttpScriptState) {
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
function ScriptsView({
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
function drafted(drafts: HttpScriptDraft[], collection: string, request: string): HttpScriptDraft[] {
  const these = drafts.filter((d) => d.collection === collection && d.request === request);
  return these.length ? these : NO_DRAFTS;
}

/**
 * A chat's draft of the request's own script (HC-11d): its code, what its run with nothing
 * sent did, and the user's two answers. Moving it shows what it replaces first: it is on
 * from then, and runs on every Send.
 */
function DraftBlock({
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
const INVISIBLE = /[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/;

/**
 * What a draft asks to be read for before it is moved (decision 7): every request it would send
 * that asks to be read — with a hidden value in it, or to a host none of the collection's
 * requests goes to; what it ran blind to; scripts it would turn on with it; code that does not
 * show. The rest of the report — the sends that ask for nothing, what the chat supplied — is the
 * model's to say in the chat, where it has the same report in words.
 */
function draftWarnings(draft: HttpScriptDraft, alsoOn: string[]): string[] {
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
function DraftWarnings({ draft, alsoOn }: { draft: HttpScriptDraft; alsoOn: string[] }) {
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
function DraftRun({ report }: { report: HttpDraftReport }) {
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

type ResTab = "body" | "headers" | "tests";

/** `14:32` today, `27 Oct 14:32` before. */
function receivedAt(at: number): string {
  const d = new Date(at);
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return d.toDateString() === new Date().toDateString() ? time : `${d.toLocaleDateString([], { day: "numeric", month: "short" })} ${time}`;
}

/** What the scripts of a send said: the tests, what stopped them, their console. */
function ScriptResults({ report, scripts }: { report: HttpScriptReport; scripts: boolean }) {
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

const testState = (t: HttpTestResult) => (t.skipped ? "skipped" : t.passed ? "passed" : "failed");

/** The answer's own tabs — what came back, its headers, its scripts' tests. In the card's
    header the window can be narrower than the row, and what does not fit waits in its "⋯". */
function ResponseTabs({ sent, tab, onTab, fitted = false }: { sent: Sent | undefined; tab: ResTab; onTab: (tab: ResTab) => void; fitted?: boolean }) {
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
function readAnswer(sent: Sent | undefined) {
  const view = sent?.view;
  const response = view?.outcome.kind === "response" ? view.outcome : null;
  const contentType = response ? contentTypeOf(response.headers) : "";
  // Undefined when there is no text to show: nothing came back, or not text.
  const body = response && view?.body != null ? pretty(view.body, contentType) : undefined;
  return { view, response, contentType, body, language: responseLanguage(body ?? "", contentType), report: view?.scripts };
}

type Answer = ReturnType<typeof readAnswer>;

/**
 * The answer's head: its tabs, the status it came back with, and what can be done with it.
 * Under the request or beside it, it is the head of the answer's section; on tabs it is the
 * card's header, on the far side of the switch and as narrow as the request's — so its tabs
 * go into the header's "⋯" as the request's do.
 */
function ResponseHead({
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
function ResponseBody({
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
function ResponseView({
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

/** A variable in the form; `kept` while a secret's value is sealed behind its empty field. */
type Row = EnvVariable & { kept?: boolean; shown?: boolean; revealed?: string };
type Draft = Omit<Environment, "variables"> & { variables: Row[] };

/**
 * What the form saves: a sealed value left empty, or as the eye read it, goes back as
 * the mask, which keeps it — so a secret only looked at is not a change.
 */
const toSave = (d: Draft): Environment => ({
  ...d,
  variables: d.variables.map(({ kept, shown: _, revealed, ...v }) => (kept && (v.value === "" || v.value === revealed) ? { ...v, value: SECRET_MASK } : v)),
});

/** The rows as the form opens them: a saved secret's field empty, `kept` behind it. */
const opened = (e: Environment): Draft => ({
  ...e,
  variables: e.variables.map((v): Row => (v.secret && v.value === SECRET_MASK ? { ...v, value: "", kept: true } : v)),
});

/**
 * The form's rows after the backend changed under it — a script's `pm.environment.set`, a save:
 * a row the user has not touched since `was` is as `now` has it, one the backend added
 * comes in, and what the user typed stays.
 */
const rebased = (draft: Draft, was: Draft, now: Draft): Draft => {
  const same = (a: Row, b: Row | undefined) => b !== undefined && a.value === b.value && a.secret === b.secret && a.enabled === b.enabled && a.kept === b.kept;
  const before = new Map(was.variables.map((v) => [v.key, v]));
  const after = new Map(now.variables.map((v) => [v.key, v]));
  const variables = draft.variables.flatMap((v) => {
    if (!same(v, before.get(v.key))) return [v];
    const fresh = after.get(v.key);
    return fresh ? [fresh] : [];
  });
  const mine = new Set(draft.variables.map((v) => v.key));
  const added = now.variables.filter((v) => !before.has(v.key) && !mine.has(v.key));
  return { ...draft, variables: [...variables, ...added] };
};

const AGENT_ACCESS: { value: string; label: MessageKey; hint: MessageKey }[] = [
  { value: "off", label: "ui.http.access_off", hint: "ui.http.access_off_hint" },
  { value: "readOnly", label: "ui.http.access_read", hint: "ui.http.access_read_hint" },
  { value: "askForWrites", label: "ui.http.access_ask", hint: "ui.http.access_ask_hint" },
  { value: "writesAsOtherTools", label: "ui.http.access_writes", hint: "ui.http.access_writes_hint" },
];

/**
 * The certificates an environment trusts, a file each: loaded from files — several at
 * once — or pasted, listed, exported and removed one by one; or taken from a stand's
 * address by one handshake, shown first and added only when the user asks. All of them
 * are trusted together, instead of the public roots.
 */
function Certificates({ environment, address, onSaid }: { environment: string; address: string; onSaid: (said: { error: boolean; text: string }) => void }) {
  useT();
  const { certs, failed, add, remove, exportCert, fetchAt } = useHttpCerts(environment);
  const file = useRef<HTMLInputElement>(null);
  const [pasting, setPasting] = useState<{ name: string; pem: string } | null>(null);
  const added = (named: string) => onSaid({ error: false, text: t("ui.http.added_named", { name: named }) });
  const refused = (what: string) => (e: unknown) => onSaid({ error: true, text: `${what}: ${errorText(e)}` });

  const load = async (files: File[]) => {
    for (const chosen of files) {
      const name = chosen.name.replace(/\.[^.]*$/, "");
      try {
        added(await add(name, pemFromBytes(new Uint8Array(await chosen.arrayBuffer()))));
      } catch (e) {
        refused(t("ui.http.file_not_added", { name: chosen.name }))(e);
      }
    }
  };

  return (
    <section className="http-certs http-env-divider" aria-label={t("ui.http.certificates")}>
      <div className="http-certs-head http-env-head">
        <span className="http-label">
          <ShieldCheck size={13} /> {t("ui.http.certificates")}
        </span>
        <InfoTip text={t("ui.http.certificates_why")} />
        <span className="http-spacer" />
        <button type="button" className="http-bar-button" onClick={() => file.current?.click()}>
          <FileUp size={13} />
          {t("ui.http.load_file")}
        </button>
        <button type="button" className="http-bar-button" aria-pressed={!!pasting} onClick={() => setPasting(pasting ? null : { name: "", pem: "" })}>
          <ClipboardPaste size={13} />
          {t("ui.http.paste")}
        </button>
        <input
          ref={file}
          type="file"
          hidden
          multiple
          accept=".pem,.crt,.cer,.der"
          data-testid="http-cert-file"
          onChange={(e) => {
            load(Array.from(e.target.files ?? []));
            e.target.value = "";
          }}
        />
        {/* The third way in, beside the other two: its button sits among them and
            what it opens falls under the row (`HttpPage.css`, `display: contents`). */}
        <TakeCertificate address={address} add={add} fetchCert={fetchAt} onSaid={onSaid} />
      </div>
      {certs.length === 0 ? (
        <p className="http-quiet">{t("ui.http.no_certificates")}</p>
      ) : (
        <ul className="http-cert-list">
          {certs.map((c) => (
            <li key={c.name}>
              <span className="http-cert-name">{c.name}</span>
              <span className="http-quiet">
                {t("ui.http.certificates_count" as PluralBase, { count: c.certificates })}
              </span>
              <span className="http-spacer" />
              <button
                type="button"
                className="http-icon-button"
                title={t("ui.http.export_pem")}
                aria-label={t("ui.http.export_named", { name: c.name })}
                onClick={() => exportCert(c.name).catch(refused(t("ui.http.file_not_exported", { name: c.name })))}
              >
                <Download size={13} />
              </button>
              <button type="button" className="http-icon-button" title={t("ui.http.remove")} aria-label={t("ui.http.remove_named", { name: c.name })} onClick={() => remove(c.name).catch(refused(t("ui.http.file_not_removed", { name: c.name })))}>
                <Trash2 size={13} />
              </button>
            </li>
          ))}
        </ul>
      )}
      {pasting && (
        <div className="http-cert-paste">
          <input
            className="http-input"
            aria-label={t("ui.http.certificate_name")}
            placeholder={t("ui.http.certificate_name_placeholder")}
            value={pasting.name}
            onChange={(e) => setPasting({ ...pasting, name: e.target.value })}
          />
          <textarea
            className="http-input http-mono http-cert"
            rows={5}
            spellCheck={false}
            aria-label={t("ui.http.certificate_pem")}
            value={pasting.pem}
            placeholder={"-----BEGIN CERTIFICATE-----\n…\n-----END CERTIFICATE-----"}
            onChange={(e) => setPasting({ ...pasting, pem: e.target.value })}
          />
          <div className="http-actions">
            <button
              type="button"
              className="http-bar-button"
              disabled={!pasting.pem.trim()}
              onClick={() =>
                add(pasting.name, pasting.pem).then((named) => {
                  added(named);
                  setPasting(null);
                }, refused(t("ui.http.not_added")))
              }
            >
              <Plus size={13} />
              {t("ui.http.add")}
            </button>
            <button type="button" className="http-bar-button" onClick={() => setPasting(null)}>
              {t("ui.common.cancel")}
            </button>
          </div>
        </div>
      )}
      {failed && <p className="http-error">{failed}</p>}
    </section>
  );
}

/** The host of an address, as the certificate's file is named: `stage.test` out of `https://stage.test:8443/x`. */
function hostOfAddress(address: string): string {
  try {
    return new URL(address.trim()).hostname;
  } catch {
    return address.trim();
  }
}

/**
 * The certificate a stand hands over: one handshake with its address and no request, so no token
 * and no path leave while the certificate is still in doubt. What came back is shown before it is
 * kept — whom it was issued to and by whom, its dates, its SHA-256 and the caution to compare that
 * fingerprint — and only Add writes it, as a file of the environment's certificates.
 */
function TakeCertificate({
  address,
  add,
  fetchCert,
  onSaid,
}: {
  /** Where the handshake starts: the environment's `baseUrl`, or the address a request went to. */
  address: string;
  add: (name: string, pem: string) => Promise<string>;
  fetchCert: (address: string) => Promise<FetchedCert>;
  onSaid: (said: { error: boolean; text: string }) => void;
}) {
  useT();
  // The address a certificate is taken from, and what came back: shown, trusted only once added.
  const [taking, setTaking] = useState<string | null>(null);
  const [taken, setTaken] = useState<FetchedCert | null>(null);
  const [fetching, setFetching] = useState(false);
  const host = hostOfAddress(taking ?? "");
  const added = (named: string) => onSaid({ error: false, text: t("ui.http.added_named", { name: named }) });
  const refused = (what: string) => (e: unknown) => onSaid({ error: true, text: `${what}: ${errorText(e)}` });
  const take = async () => {
    setFetching(true);
    try {
      setTaken(await fetchCert((taking ?? "").trim()));
    } catch (e) {
      onSaid({ error: true, text: errorText(e) });
    } finally {
      setFetching(false);
    }
  };
  return (
    <div className="http-take">
      <button
        type="button"
        className="http-bar-button"
        aria-pressed={taking !== null}
        onClick={() => {
          setTaken(null);
          setTaking(taking === null ? address : null);
        }}
      >
        <ShieldAlert size={13} />
        {t("ui.http.cert_fetch")}
      </button>
      {taking !== null && !taken && (
        <div className="http-cert-paste">
          <input
            className="http-input http-mono"
            aria-label={t("ui.http.cert_address")}
            placeholder="https://localhost:8443"
            spellCheck={false}
            value={taking}
            onChange={(e) => setTaking(e.target.value)}
          />
          <div className="http-actions">
            <button type="button" className="http-bar-button" disabled={!taking.trim() || fetching} onClick={take}>
              {fetching ? <Loader2 size={13} className="http-spin" /> : <ShieldAlert size={13} />}
              {t("ui.http.cert_take")}
            </button>
            <button type="button" className="http-bar-button" onClick={() => setTaking(null)}>
              {t("ui.common.cancel")}
            </button>
          </div>
        </div>
      )}
      {taking !== null && taken && (
        <div className="http-cert-taken">
          <p className="http-cert-taken-head">
            <ShieldAlert size={13} /> {t("ui.host.cert_from", { host })}
          </p>
          <dl className="http-cert-facts">
            <dt>{t("ui.host.issued_to")}</dt>
            <dd>{taken.subject}</dd>
            <dt>{t("ui.host.issued_by")}</dt>
            <dd>
              {taken.issuer}
              {taken.selfSigned && <span className="http-cert-badge">{t("ui.host.self_signed")}</span>}
            </dd>
            <dt>{t("ui.host.valid_until")}</dt>
            <dd className={taken.expired || taken.notYetValid ? "http-error" : undefined}>
              {taken.validUntil}
              {taken.expired && t("ui.host.expired")}
              {taken.notYetValid && t("ui.host.not_yet")}
            </dd>
            {/* The fingerprint is longer than the pair's own column: it takes the row whole,
                where it fits on one line and does not break mid-pair. */}
            <dt className="http-cert-span">SHA-256</dt>
            <dd className="http-mono http-cert-fingerprint http-cert-span">{taken.fingerprint}</dd>
          </dl>
          {/* It came over the channel that is not trusted yet, and the fingerprint above is what is
              compared, not assumed. The chain says which certificate is being added — a root, not
              the leaf that expires first — and only where more than one came back. */}
          <p className="http-note" title="openssl s_client -showcerts -connect host:443">
            <ShieldAlert size={13} /> {t("ui.host.caution")}
            {taken.chain > 1 &&
              ` ${taken.selfSigned ? t("ui.host.chain_root") : t("ui.host.chain_last")}`}
          </p>
          <div className="http-actions">
            <button
              type="button"
              className="http-bar-button"
              onClick={() =>
                add(host || "certificate", taken.pem).then((named) => {
                  added(named);
                  setTaken(null);
                  setTaking(null);
                }, refused(t("ui.http.not_added")))
              }
            >
              <Plus size={13} />
              {t("ui.http.add")}
            </button>
            <button
              type="button"
              className="http-bar-button"
              onClick={() => {
                setTaken(null);
                setTaking(null);
              }}
            >
              {t("ui.host.discard")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * The same control beside a failed send — where a refused handshake is first met — to put the stand's
 * certificate into the environment the request went with, and to say what became of it right there.
 */
function AddCertificate({ environment, address }: { environment: string; address: string }) {
  useT();
  const { add, fetchAt } = useHttpCerts(environment);
  const [said, setSaid] = useState<{ error: boolean; text: string } | null>(null);
  return (
    <>
      <TakeCertificate address={address} add={add} fetchCert={fetchAt} onSaid={setSaid} />
      {said && <p className={said.error ? "http-error" : "http-quiet"}>{said.text}</p>}
    </>
  );
}

function EnvironmentForm({
  environment,
  onSave,
  onReveal,
  onExport,
  onDelete,
}: {
  environment: Environment;
  onSave: (e: Environment) => Promise<void>;
  /** A saved secret's value, by its name — asked for by the eye button only. */
  onReveal: (key: string) => Promise<string>;
  onExport: () => Promise<boolean>;
  onDelete: () => void;
}) {
  useT();
  // A saved secret's field starts empty — typing replaces it — never `•••` to type after. `kept` says
  // a sealed value is behind the row: left empty, it goes back as the mask, which keeps the value —
  // and is refused when the row was renamed away from it, rather than saved empty.
  const [draft, setDraft] = useState<Draft>(() => opened(environment));
  const [said, setSaid] = useState<{ error: boolean; text: string } | null>(null);
  // What was last sent, as text: a field left with nothing changed saves nothing.
  const sent = useRef(JSON.stringify(toSave(draft)));
  // The environment as the backend last said. A save is the whole of it, so what a script
  // wrote since the form opened is taken in — or the next save would write over it.
  const base = useRef(environment);
  useEffect(() => {
    const was = base.current;
    if (was === environment) return;
    base.current = environment;
    setDraft((d) => rebased(d, opened(was), opened(environment)));
    sent.current = JSON.stringify(toSave(opened(environment)));
  }, [environment]);
  const put = (i: number, patch: Partial<Row>) => setDraft((d) => ({ ...d, variables: d.variables.map((v, j) => (j === i ? { ...v, ...patch } : v)) }));
  // Only a secret saved under the name the row still has: its value is what the eye asks for.
  const sealed = new Set(environment.variables.filter((s) => s.secret).map((s) => s.key));
  const saved = (v: Row) => v.secret && sealed.has(v.key);
  const reveal = (i: number, v: Row) => {
    if (v.shown) return put(i, { shown: false });
    if (v.value !== "") return put(i, { shown: true });
    // By the name, not the index: a row removed while the value is read moves the rest up,
    // and the value must not land in another — or in one the user has typed into meanwhile.
    const key = v.key;
    onReveal(key).then(
      (value) =>
        setDraft((d) => ({ ...d, variables: d.variables.map((r) => (r.secret && key === r.key && r.value === "" ? { ...r, value, shown: true, revealed: value } : r)) })),
      (e) => setSaid({ error: true, text: t("ui.http.secret_not_read", { reason: errorText(e) }) }),
    );
  };
  // Saved as a field is left, a switch is flipped, a row goes — and as the form closes. No Save button.
  const save = (from: Draft = draft) => {
    const next = toSave(from);
    const text = JSON.stringify(next);
    if (text === sent.current) return;
    sent.current = text;
    const typed = new Map(next.variables.filter((v) => v.secret && v.value !== SECRET_MASK).map((v) => [v.key, v.value]));
    onSave(next).then(
      () => {
        setSaid({ error: false, text: t("ui.http.saved") });
        // A secret just typed is sealed now: its field empties, as a saved one's is — unless the eye
        // shows it, or something else has been typed there since.
        setDraft((d) => ({
          ...d,
          variables: d.variables.map((v) => (v.secret && !v.shown && v.value !== "" && typed.get(v.key) === v.value ? { ...v, value: "", kept: true } : v)),
        }));
      },
      (e) => {
        sent.current = "";
        setSaid({ error: true, text: errorText(e) });
      },
    );
  };
  const change = (next: Draft) => {
    setDraft(next);
    save(next);
  };
  const flip = (i: number, patch: Partial<Row>) => change({ ...draft, variables: draft.variables.map((v, j) => (j === i ? { ...v, ...patch } : v)) });
  // The draft as it is now, for a flip that waits on the backend: a value read does not land in
  // a field typed into meanwhile, nor carry the rest of the form back.
  const now = useRef(draft);
  now.current = draft;
  const latest = useRef(save);
  latest.current = save;
  /**
   * The lock, on and off. On, a row with nothing in its field is sealed — what it holds is behind
   * the mask. Off, the row is a plain one: a sealed value is read back first, so the field shows
   * what the lock hid and what is saved is the value itself — a mask left in an unmarked row would
   * be kept by nothing, and the backend would refuse it.
   */
  const lock = (i: number, v: Row) => {
    if (!v.secret) return flip(i, { secret: true, shown: false });
    if (v.value !== "") return flip(i, { secret: false, shown: false, kept: false });
    const key = v.key;
    onReveal(key).then(
      (value) => {
        const d = now.current;
        change({ ...d, variables: d.variables.map((r) => (r.secret && r.value === "" && key === r.key ? { ...r, secret: false, shown: false, kept: false, value, revealed: value } : r)) });
      },
      (e) => setSaid({ error: true, text: t("ui.http.secret_not_read", { reason: errorText(e) }) }),
    );
  };
  useEffect(() => () => latest.current(), []);
  return (
    <div className="http-form http-env" onBlur={() => save()}>
      <label className="http-field-row">
        <span className="http-label">{t("ui.http.name")}</span>
        <input className="http-input" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
      </label>

      <div className="http-env-head http-env-divider">
        <span className="http-label">{t("ui.http.variables")}</span>
        <InfoTip text={t("ui.http.environment_saved")} />
      </div>

      <table className="http-pairs">
        <thead>
          <tr>
            <th aria-label="On" />
            <th>{t("ui.http.variable")}</th>
            <th>{t("ui.http.value")}</th>
            <th aria-label={t("ui.http.secret")} />
            <th aria-label={t("ui.http.remove")} />
          </tr>
        </thead>
        <tbody>
          {draft.variables.map((v, i) => (
            <tr key={i} className={v.enabled ? "" : "off"}>
              <td>
                <input type="checkbox" aria-label={t("ui.http.use_named", { name: v.key })} checked={v.enabled} onChange={(e) => flip(i, { enabled: e.target.checked })} />
              </td>
              <td>
                <input className="http-mono" aria-label={t("ui.http.variable")} spellCheck={false} value={v.key} onChange={(e) => put(i, { key: e.target.value })} />
              </td>
              <td>
                <input
                  className="http-mono"
                  aria-label={t("ui.http.value")}
                  spellCheck={false}
                  type={v.secret && !v.shown ? "password" : "text"}
                  value={v.value}
                  placeholder={v.secret && v.kept ? t("ui.http.masked_saved", { mask: SECRET_MASK }) : ""}
                  onChange={(e) => put(i, { value: e.target.value })}
                />
              </td>
              <td className="http-env-secret">
                {(saved(v) || (v.secret && v.value !== "")) && (
                  <button
                    type="button"
                    className="http-icon-button"
                    title={v.shown ? t("ui.http.hide_value") : t("ui.http.show_value")}
                    aria-label={v.shown ? t("ui.http.hide_named", { name: v.key }) : t("ui.http.show_named", { name: v.key })}
                    aria-pressed={!!v.shown}
                    onClick={() => reveal(i, v)}
                  >
                    {v.shown ? <EyeOff size={13} /> : <Eye size={13} />}
                  </button>
                )}
                <button
                  type="button"
                  className={`http-icon-button${v.secret ? " on" : ""}`}
                  title={v.secret ? t("ui.http.secret_why") : t("ui.http.make_secret")}
                  aria-label={v.secret ? t("ui.http.is_secret", { name: v.key }) : t("ui.http.make_named_secret", { name: v.key })}
                  aria-pressed={v.secret}
                  onClick={() => lock(i, v)}
                >
                  {v.secret ? <Lock size={13} /> : <LockOpen size={13} />}
                </button>
              </td>
              <td>
                <button
                  type="button"
                  className="http-icon-button"
                  title={t("ui.http.remove")}
                  aria-label={t("ui.http.remove_named", { name: v.key })}
                  onClick={() => change({ ...draft, variables: draft.variables.filter((_, j) => j !== i) })}
                >
                  <Trash2 size={13} />
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <button type="button" className="http-bar-button" onClick={() => setDraft({ ...draft, variables: [...draft.variables, { key: "", value: "", secret: false, enabled: true }] })}>
        <Plus size={13} />
        {t("ui.http.variable")}
      </button>

      <div className="http-field-row http-agent-row http-env-divider">
        <span className="http-env-head">
          <span className="http-label">
            <Bot size={13} /> {t("ui.http.agent_access")}
          </span>
          <InfoTip text={t("ui.http.agent_access_why")} />
        </span>
        <Dropdown
          below
          right
          label={t(AGENT_ACCESS.find((a) => a.value === (draft.agent ?? "off"))?.label ?? "ui.http.access_off")}
          options={AGENT_ACCESS.map((a) => ({ value: a.value, label: t(a.label), hint: t(a.hint) }))}
          value={draft.agent ?? "off"}
          onPick={(agent) => change({ ...draft, agent: agent as AgentAccess })}
        />
      </div>

      <Certificates
        environment={environment.id}
        address={draft.variables.find((v) => v.key.toLowerCase() === "baseurl" && v.enabled && !v.secret)?.value ?? ""}
        onSaid={setSaid}
      />

      <div className="http-actions http-env-divider">
        <button
          type="button"
          className="http-bar-button"
          title={t("ui.http.export_environment_why")}
          onClick={() => onExport().catch((e) => setSaid({ error: true, text: t("ui.http.not_exported", { reason: errorText(e) }) }))}
        >
          <Download size={13} />
          {t("ui.http.export")}
        </button>
        <button type="button" className="http-bar-button" onClick={onDelete}>
          <Trash2 size={13} />
          {t("ui.http.delete")}
        </button>
        <span className="http-spacer" />
        {said && <span className={said.error ? "http-error" : "http-quiet"}>{said.text}</span>}
      </div>
    </div>
  );
}

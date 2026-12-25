import { useCallback, useEffect, useMemo, useState } from "react";
import { errorText, t, useT, type PluralBase } from "../../../lib/ui/i18n";
import {
  ArrowDown,
  ArrowUp,
  Cookie,
  Copy,
  Download,
  FilePen,
  FolderInput,
  FolderPlus,
  Globe,
  History,
  Layers,
  Loader2,
  Plus,
  Settings2,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { Page, PageSheet } from "../../ui/Page";
import { Dropdown } from "../../ui/Dropdown";
import { InfoTip } from "../../ui/InfoTip";
import { Modal } from "../../ui/Modal";
import { useHttpClient } from "../../../hooks/pages/http/useHttpClient";
import { useShortcuts } from "../../../hooks/ui/useShortcuts";
import { useStoredState } from "../../../hooks/ui/useStoredState";
import { matches } from "../../../lib/shortcuts";
import {
  requestsUnder,
  findRequest,
  resolveRequest,
  moveTargets,
  canShift,
  agentReference,
} from "../../../lib/pages/http/httpClient";
import "./HttpPage.css";
import { selectAll, NAMING_TITLE, MethodBadge, NO_SCRIPTS, scriptMarks, CollectionNode } from "./CollectionTree";
import type { Naming, TreeNode, Action } from "./CollectionTree";
import { HistoryList } from "./HistorySheet";
import { CookieList } from "./CookiesSheet";
import { SetSheet } from "./SetSheet";
import { LAYOUTS, isLayout, isIds, MovePicker } from "./TabsRow";
import type { Layout } from "./TabsRow";
import { RequestView } from "./RequestView";
import { kindOf, drafted } from "./ScriptsView";
import { EnvironmentForm } from "./EnvironmentForm";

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
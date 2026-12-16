import { useEffect, useRef, useState } from "react";
import { FileCog, Layers, RefreshCw, RotateCw, Save, Server, ShipWheel } from "lucide-react";
import { CodeEditor } from "./CodeEditor";
import { Dropdown } from "./Dropdown";
import { Modal } from "./Modal";
import { Page, PageEmpty, PageSheet } from "./Page";
import { Switch } from "./Switch";
import { useKubeManifest, useKubePage, useKubePod, type KubeKind } from "../hooks/useKubePage";
import { namespaceOptions, useKubeTarget } from "../hooks/useKubeTarget";
import {
  kubePageApply,
  kubePageApplyPreview,
  kubePageRestart,
  kubePageRestartPreview,
  rememberNamespace,
  type KubeChangePreview,
  type KubeDeploymentRow,
  type KubePageSetup,
  type KubePin,
  type KubePlace,
  type KubePodRow,
} from "../lib/kube";
import { errorText, t, useT, type MessageKey } from "../lib/i18n";
import type { PageContext } from "./pages";
import "./KubePage.css";

const KINDS: { kind: KubeKind; label: MessageKey }[] = [
  { kind: "pods", label: "ui.kube.page.kinds.pods" },
  { kind: "deployments", label: "ui.kube.page.kinds.deployments" },
];

/** What an unready target says of itself — the page has no list to draw. */
function stateText(setup: KubePageSetup): string {
  switch (setup.state) {
    case "notSet":
      return t("ui.kube.page.state.not_set");
    case "missing":
      return t("ui.kube.page.state.missing", { name: setup.kubeconfig });
    case "unreadable":
      return t("ui.kube.page.state.unreadable", { name: setup.kubeconfig, reason: setup.reason });
    case "noContext":
      return setup.context === null
        ? t("ui.kube.page.state.no_current_context", { name: setup.kubeconfig })
        : t("ui.kube.page.state.no_context", { name: setup.kubeconfig, context: setup.context });
    case "pinned":
      return "";
  }
}

/** What a sheet is open on: a pod's name, or a deployment with the row it was opened from. */
type Opened =
  | { kind: "pod"; name: string }
  | { kind: "deployment"; name: string; row: KubeDeploymentRow; pin: KubePin | null };

/**
 * The Kubernetes page (`docs/82-kubernetes-page.md`): the pods and
 * deployments of the namespace its own pin names, and a pod's state and logs.
 * The pin is the page's own — picked in the bar, kept in `settings.json` — and
 * a change of kubeconfig there leaves every chat's pin alone.
 */
export function KubePage(_: PageContext) {
  useT();
  const page = useKubePage();
  const [kind, setKind] = useState<KubeKind>("pods");
  const [open, setOpen] = useState<Opened | null>(null);
  const [dirty, setDirty] = useState(false);
  const [pending, setPending] = useState<{ next: Opened | null } | null>(null);
  const pinned = page.setup?.state === "pinned" ? page.setup : null;
  // The last row the list said: the sheet keeps its place while the lists are read again.
  const listed = open?.kind === "deployment" ? page.deployments.find((one) => one.name === open.name) : undefined;
  const row = open?.kind === "deployment" ? (listed ?? open.row) : undefined;

  // An edit in the sheet is the user's: anything that would put the sheet away —
  // closing it, another row, another target in the bar — asks about it first.
  const guard = (next: Opened | null) => {
    if (dirty) setPending({ next });
    else {
      setOpen(next);
      setDirty(false);
    }
  };
  const pinKey = `${page.pin?.kubeconfig ?? ""}|${page.pin?.context ?? ""}|${page.pin?.namespace ?? ""}`;
  const shownPin = useRef(pinKey);
  useEffect(() => {
    if (shownPin.current === pinKey) return;
    shownPin.current = pinKey;
    if (open) guard(null);
  }, [pinKey]);

  return (
    <Page
      title={t("ui.page.kubernetes")}
      bar={<KubeBar page={page} kind={kind} onKind={setKind} />}
      sheet={
        open?.kind === "pod" ? (
          <PodSheet key={open.name} pin={page.pin} name={open.name} place={page.place} onClose={() => guard(null)} />
        ) : open?.kind === "deployment" && row ? (
          <DeploymentSheet
            key={open.name}
            pin={open.pin}
            row={row}
            onDirty={setDirty}
            onClose={() => guard(null)}
            onChanged={page.refresh}
          />
        ) : undefined
      }
    >
      <div className="kube-page-body">
        {page.error && <p className="kube-page-error">{page.error}</p>}
        {page.setup && !pinned && <PageEmpty icon={ShipWheel}>{stateText(page.setup)}</PageEmpty>}
        {!page.setup && !page.error && <p className="kube-page-note">{t("ui.kube.page.reading")}</p>}
        {pinned && page.reading && page.pods.length === 0 && page.deployments.length === 0 && (
          <p className="kube-page-note">{t("ui.kube.page.reading")}</p>
        )}
        {pinned && !page.error && kind === "pods" &&
          (page.pods.length > 0 ? (
            <PodList rows={page.pods} open={open?.kind === "pod" ? open.name : null} onOpen={(name) => guard({ kind: "pod", name })} />
          ) : (
            !page.reading && <PageEmpty icon={ShipWheel}>{t("ui.kube.page.empty.pods")}</PageEmpty>
          ))}
        {pinned && !page.error && kind === "deployments" &&
          (page.deployments.length > 0 ? (
            <DeploymentList
              rows={page.deployments}
              open={open?.kind === "deployment" ? open.name : null}
              onOpen={(name) => {
                const found = page.deployments.find((one) => one.name === name)!;
                guard({ kind: "deployment", name, row: found, pin: page.pin });
              }}
            />
          ) : (
            !page.reading && <PageEmpty icon={ShipWheel}>{t("ui.kube.page.empty.deployments")}</PageEmpty>
          ))}
      </div>
      <Modal
        title={t("ui.kube.page.discard.title")}
        open={pending !== null}
        onClose={() => setPending(null)}
        footer={
          <>
            <button type="button" className="btn btn-ghost" onClick={() => setPending(null)}>
              {t("ui.common.cancel")}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                const next = pending?.next ?? null;
                setPending(null);
                setDirty(false);
                setOpen(next);
              }}
            >
              {t("ui.kube.page.discard")}
            </button>
          </>
        }
      >
        <p>{t("ui.kube.page.discard.note")}</p>
      </Modal>
    </Page>
  );
}

type PageState = ReturnType<typeof useKubePage>;

/** The bar: where the page looks, which list it shows, and Refresh. */
function KubeBar({ page, kind, onKind }: { page: PageState; kind: KubeKind; onKind: (kind: KubeKind) => void }) {
  const config = page.configs.find((c) => c.name === page.pin?.kubeconfig) ?? null;
  const target = useKubeTarget(config ? page.pin : null);
  const pinned = page.setup?.state === "pinned" ? page.setup : null;
  const pick = (next: Partial<KubePin>) => {
    if (!page.pin) return;
    void page.pick({ ...page.pin, ...next, writes: false });
  };
  const choseNamespace = (namespace: string) => {
    pick({ namespace });
    if (page.pin) void rememberNamespace(page.pin.kubeconfig, namespace).catch(() => {});
  };

  return (
    <div className="kube-page-bar">
      <Dropdown
        below
        title={t("ui.kube.page.config.title")}
        heading={t("ui.kube.config.heading")}
        label={
          <span className={`kube-page-target${config?.production ? " kube-page-production" : ""}`}>
            <FileCog size={14} />
            {config?.name ?? t("ui.kube.no_config")}
          </span>
        }
        value={config?.name ?? ""}
        options={page.configs.map((c) => ({ value: c.name, hint: c.path }))}
        onPick={(kubeconfig) => pick({ kubeconfig, context: null, namespace: null })}
      />
      {config && page.pin && (
        <Dropdown
          below
          title={t("ui.kube.page.context.title")}
          heading={t("ui.kube.context.heading")}
          label={
            <span className="kube-page-target">
              <Server size={14} />
              {target.context?.name ?? page.pin.context ?? t("ui.kube.none")}
            </span>
          }
          value={target.context?.name ?? ""}
          options={(target.contexts?.contexts ?? []).map((c) => ({
            value: c.name,
            hint: [c.cluster, c.namespace, c.name === target.contexts?.current ? t("ui.kube.context.current") : null].filter(Boolean).join(" · "),
          }))}
          emptyLabel={target.error ?? t("ui.kube.context.empty")}
          onPick={(context) => pick({ context, namespace: null })}
        />
      )}
      {config && page.pin && target.context && (
        <Dropdown
          below
          title={t("ui.kube.page.namespace.title")}
          heading={t("ui.kube.namespace.heading")}
          label={
            <span className="kube-page-target">
              <Layers size={14} />
              {target.namespace}
            </span>
          }
          value={target.namespace}
          options={namespaceOptions(target.namespace, target.namespaces)}
          onOpen={target.loadNamespaces}
          note={
            target.namespaces === null
              ? t("ui.kube.namespace.asking")
              : target.namespaces.clusterError
                ? t("ui.kube.namespace.error", { reason: target.namespaces.clusterError })
                : undefined
          }
          custom={{ placeholder: t("ui.kube.namespace.other"), onEnter: choseNamespace }}
          onPick={choseNamespace}
        />
      )}
      {pinned && (
        <span className="kube-page-about">
          {pinned.production && <span className="kube-page-production">{t("ui.kube.production")}</span>}
          {pinned.version && <span>{t("ui.kube.page.version", { version: pinned.version })}</span>}
          {pinned.unreachable && <span className="kube-page-unreachable">{t("ui.kube.page.unreachable", { reason: pinned.unreachable })}</span>}
        </span>
      )}
      <div className="kube-page-kinds" role="group" aria-label={t("ui.kube.page.kinds")}>
        {KINDS.map((one) => (
          <button
            key={one.kind}
            type="button"
            className={`kube-page-kind${kind === one.kind ? " kube-page-kind-on" : ""}`}
            aria-pressed={kind === one.kind}
            onClick={() => onKind(one.kind)}
          >
            {t(one.label)}
          </button>
        ))}
      </div>
      <button
        type="button"
        className="kube-page-refresh"
        title={t("ui.kube.page.refresh.title")}
        aria-label={t("ui.kube.page.refresh")}
        disabled={!pinned || page.reading}
        onClick={page.refresh}
      >
        <RefreshCw size={14} />
      </button>
    </div>
  );
}

/** The pods of the namespace: a row is a pod, a troubled one is marked, a click opens it. */
function PodList({ rows, open, onOpen }: { rows: KubePodRow[]; open: string | null; onOpen: (name: string) => void }) {
  return (
    <table className="kube-page-table" aria-label={t("ui.kube.page.kinds.pods")}>
      <thead>
        <tr>
          <th>{t("ui.kube.page.col.name")}</th>
          <th>{t("ui.kube.page.col.ready")}</th>
          <th>{t("ui.kube.page.col.status")}</th>
          <th>{t("ui.kube.page.col.restarts")}</th>
          <th>{t("ui.kube.page.col.age")}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((pod) => (
          <tr key={pod.name} className={`kube-page-row${pod.problem ? " kube-page-row-problem" : ""}${pod.name === open ? " kube-page-row-open" : ""}`}>
            <td>
              <button type="button" className="kube-page-open" data-sheet-opener onClick={() => onOpen(pod.name)}>
                {pod.name}
              </button>
            </td>
            <td>{pod.ready}</td>
            <td>{pod.status}</td>
            <td>{pod.restarts}</td>
            <td>{pod.age}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** The deployments of the namespace: readiness, where the rollout stands, its age; a click opens one. */
function DeploymentList({ rows, open, onOpen }: { rows: KubeDeploymentRow[]; open: string | null; onOpen: (name: string) => void }) {
  return (
    <table className="kube-page-table" aria-label={t("ui.kube.page.kinds.deployments")}>
      <thead>
        <tr>
          <th>{t("ui.kube.page.col.name")}</th>
          <th>{t("ui.kube.page.col.ready")}</th>
          <th>{t("ui.kube.page.col.up_to_date")}</th>
          <th>{t("ui.kube.page.col.available")}</th>
          <th>{t("ui.kube.page.col.age")}</th>
          <th>{t("ui.kube.page.col.rollout")}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((deployment) => (
          <tr key={deployment.name} className={`kube-page-row${deployment.stuck ? " kube-page-row-problem" : ""}${deployment.name === open ? " kube-page-row-open" : ""}`}>
            <td>
              <button type="button" className="kube-page-open" data-sheet-opener onClick={() => onOpen(deployment.name)}>
                {deployment.name}
              </button>
            </td>
            <td>{deployment.ready}</td>
            <td>{deployment.upToDate}</td>
            <td>{deployment.available}</td>
            <td>{deployment.age}</td>
            <td className="kube-page-rollout">{deployment.rollout}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** A pod's sheet: what is wrong with it, its containers, and one container's log. */
function PodSheet({ pin, name, place, onClose }: { pin: KubePin | null; name: string; place: KubePlace | null; onClose: () => void }) {
  const pod = useKubePod(pin, name, place);
  const detail = pod.detail;
  const containers = detail?.containers ?? [];
  return (
    <PageSheet icon={ShipWheel} title={name} label={t("ui.kube.page.pod.label", { name })} onClose={onClose}>
      <div className="kube-page-sheet">
        {pod.error && <p className="kube-page-error">{pod.error}</p>}
        {detail && (
          <>
            <dl className="kube-page-facts">
              <dt>{t("ui.kube.page.col.status")}</dt>
              <dd>{detail.status}</dd>
              <dt>{t("ui.kube.page.col.ready")}</dt>
              <dd>{detail.ready}</dd>
              <dt>{t("ui.kube.page.col.restarts")}</dt>
              <dd>{detail.restarts}</dd>
              <dt>{t("ui.kube.page.col.age")}</dt>
              <dd>{detail.age}</dd>
              <dt>{t("ui.kube.page.col.node")}</dt>
              <dd>{detail.node}</dd>
            </dl>
            {detail.findings.length > 0 && (
              <ul className="kube-page-findings" aria-label={t("ui.kube.page.findings")}>
                {detail.findings.map((finding) => (
                  <li key={finding}>{finding}</li>
                ))}
              </ul>
            )}
            <div className="kube-page-logbar">
              {containers.length > 1 && (
                <Dropdown
                  below
                  title={t("ui.kube.page.container.title")}
                  heading={t("ui.kube.page.container.heading")}
                  label={<span className="kube-page-target">{pod.container ?? containers[0]}</span>}
                  value={pod.container ?? containers[0]}
                  options={containers.map((container) => ({ value: container }))}
                  onPick={(container) => pod.pickContainer(container)}
                />
              )}
              <label className="kube-page-previous">
                <Switch label={t("ui.kube.page.previous")} on={pod.previous} onChange={(on) => pod.setPrevious(on)} />
                {t("ui.kube.page.previous")}
              </label>
              <button
                type="button"
                className="kube-page-refresh"
                title={t("ui.kube.page.refresh.title")}
                aria-label={t("ui.kube.page.refresh")}
                onClick={pod.refresh}
              >
                <RefreshCw size={14} />
              </button>
            </div>
            <pre className="kube-page-log">{pod.logs?.text || t("ui.kube.page.logs.empty")}</pre>
          </>
        )}
      </div>
    </PageSheet>
  );
}

/**
 * A deployment's sheet: where its rollout stands, Restart…, and its manifest
 * as YAML. A change is asked about first in a dialog with the role's own
 * preview — where it is, what happens, whether it can be undone, the diff —
 * and the editor keeps its text if the change is refused.
 */
function DeploymentSheet({
  pin,
  row,
  onDirty,
  onClose,
  onChanged,
}: {
  pin: KubePin | null;
  row: KubeDeploymentRow;
  onDirty: (dirty: boolean) => void;
  onClose: () => void;
  onChanged: () => void;
}) {
  const source = useKubeManifest(pin, row.name);
  // What the user typed, or `null` while the editor shows the manifest as the
  // cluster has it — a reload after a save puts that text back.
  const [edit, setEdit] = useState<string | null>(null);
  const text = edit ?? source.manifest ?? "";
  const [preview, setPreview] = useState<{ what: "restart" | "apply"; data: KubeChangePreview } | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => {
    setEdit(null);
  }, [source.manifest]);
  const dirty = edit !== null && edit !== source.manifest;
  // The page asks about leaving when the editor holds an unsaved edit.
  useEffect(() => {
    onDirty(dirty);
  }, [dirty]);

  const ask = async (what: "restart" | "apply") => {
    setError(null);
    setPreviewing(true);
    try {
      const data = what === "restart" ? await kubePageRestartPreview(pin, row.name) : await kubePageApplyPreview(pin, row.name, text);
      setFailure(null);
      setPreview({ what, data });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setPreviewing(false);
    }
  };

  const commit = async () => {
    if (!preview) return;
    setBusy(true);
    setFailure(null);
    try {
      const done = preview.what === "restart" ? await kubePageRestart(pin, row.name) : await kubePageApply(pin, row.name, text);
      setPreview(null);
      setNote(t("ui.kube.page.changed", { summary: done.summary }));
      onChanged();
      if (preview.what === "apply") source.reload();
    } catch (e) {
      setFailure(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <PageSheet icon={Layers} title={row.name} label={t("ui.kube.page.deployment.label", { name: row.name })} onClose={onClose}>
      <div className="kube-page-sheet">
        {(error ?? source.error) && <p className="kube-page-error">{error ?? source.error}</p>}
        {note && <p className="kube-page-note">{note}</p>}
        <dl className="kube-page-facts">
          <dt>{t("ui.kube.page.col.rollout")}</dt>
          <dd className={row.stuck ? "kube-page-unreachable" : undefined}>{row.rollout}</dd>
          <dt>{t("ui.kube.page.col.ready")}</dt>
          <dd>{row.ready}</dd>
          <dt>{t("ui.kube.page.col.up_to_date")}</dt>
          <dd>{row.upToDate}</dd>
          <dt>{t("ui.kube.page.col.available")}</dt>
          <dd>{row.available}</dd>
          <dt>{t("ui.kube.page.col.age")}</dt>
          <dd>{row.age}</dd>
        </dl>
        <div className="kube-page-actions">
          <button
            type="button"
            className="btn btn-ghost"
            title={t("ui.kube.page.restart.title")}
            disabled={previewing}
            onClick={() => void ask("restart")}
          >
            <RotateCw size={14} />
            {t("ui.kube.page.restart")}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            title={t("ui.kube.page.save.title")}
            disabled={previewing || !dirty}
            onClick={() => void ask("apply")}
          >
            <Save size={14} />
            {t("ui.kube.page.save")}
          </button>
        </div>
        <div className="kube-page-yaml">
          {source.manifest === null ? (
            source.error === null && <p className="kube-page-note">{t("ui.kube.page.reading")}</p>
          ) : (
            <CodeEditor text={text} language="yaml" label={t("ui.kube.page.yaml.label")} onChange={setEdit} />
          )}
        </div>
      </div>
      <Modal
        title={
          preview?.what === "restart"
            ? t("ui.kube.page.confirm.restart.title", { name: row.name })
            : t("ui.kube.page.confirm.apply.title", { name: row.name })
        }
        open={preview !== null}
        wide={preview !== null && preview.data.diffs.length > 0}
        onClose={() => !busy && setPreview(null)}
        footer={
          <>
            <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => setPreview(null)}>
              {t("ui.common.cancel")}
            </button>
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void commit()}>
              {preview?.what === "restart" ? t("ui.kube.page.confirm.restart") : t("ui.kube.page.confirm.apply")}
            </button>
          </>
        }
      >
        {preview && (
          <div className="kube-page-preview">
            {preview.data.production && <p className="kube-page-production">{t("ui.kube.production")}</p>}
            <p className="kube-page-preview-place">{preview.data.place}</p>
            <p className="kube-page-preview-summary">{preview.data.summary}</p>
            {preview.data.notes.length > 0 && (
              <ul className="kube-page-findings" aria-label={t("ui.kube.page.preview.notes")}>
                {preview.data.notes.map((one) => (
                  <li key={one}>{one}</li>
                ))}
              </ul>
            )}
            {preview.data.diffs.map((diff) => (
              <div key={diff.title} className="kube-page-diff">
                <p className="kube-page-diff-title">
                  {t("ui.kube.page.diff.title", { title: diff.title, added: diff.linesAdded, removed: diff.linesRemoved })}
                </p>
                <pre className="kube-page-log">{diff.unified}</pre>
                {diff.truncated && <p className="kube-page-note">{t("ui.chat.preview.truncated")}</p>}
              </div>
            ))}
            {failure && <p className="kube-page-error">{failure}</p>}
          </div>
        )}
      </Modal>
    </PageSheet>
  );
}

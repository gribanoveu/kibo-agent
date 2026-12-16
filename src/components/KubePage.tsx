import { useEffect, useRef, useState } from "react";
import { Box, ChevronDown, ChevronRight, FileCog, Layers, RefreshCw, Rocket, RotateCw, Save, Server, X } from "lucide-react";
import { CodeEditor } from "./CodeEditor";
import { Dropdown } from "./Dropdown";
import { KubernetesIcon } from "./KubernetesIcon";
import { Modal } from "./Modal";
import { Page, PageEmpty } from "./Page";
import { Switch } from "./Switch";
import { useKubeManifest, useKubePage, useKubePod } from "../hooks/useKubePage";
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
import { errorText, t, useT } from "../lib/i18n";
import type { PageContext } from "./pages";
import "./KubePage.css";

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

/** An open resource: a pod's name, or a deployment with the row it was opened from. */
type Tab =
  | { kind: "pod"; name: string }
  | { kind: "deployment"; name: string; row: KubeDeploymentRow; pin: KubePin | null };
const tabKey = (tab: Pick<Tab, "kind" | "name">) => `${tab.kind}:${tab.name}`;

/** What a pod's row says under its name: status, readiness, restarts when there were any. */
const podMeta = (pod: KubePodRow) =>
  [pod.status, pod.ready, pod.restarts > 0 ? `${t("ui.kube.page.col.restarts")} ${pod.restarts}` : null].filter(Boolean).join(" · ");

/** What a deployment's row says under its name: readiness and where its rollout stands. */
const depMeta = (one: KubeDeploymentRow) => [one.ready, one.rollout].join(" · ");

/**
 * The Kubernetes page (`docs/82-kubernetes-page.md`), drawn as the API page is:
 * the namespace's deployments and pods in a tree on the left — a deployment
 * with the pods it runs nested under it, pods of no deployment in a group of
 * their own — and the opened ones in tabs on the right: a pod with its facts
 * and log, a deployment with its rollout, a restart and its YAML. The pin is
 * the page's own — picked in the bar, kept in `settings.json` — and a change
 * of kubeconfig there leaves every chat's pin alone.
 */
export function KubePage(_: PageContext) {
  useT();
  const page = useKubePage();
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [active, setActive] = useState<string | null>(null);
  // Which open deployment's manifest is edited, by tab key: the page asks before a tab goes.
  const [dirty, setDirty] = useState<Record<string, boolean>>({});
  const [pending, setPending] = useState<{ what: "close"; key: string } | { what: "target" } | null>(null);
  // Which groups of the tree are folded: a group is open until it is folded.
  const [folded, setFolded] = useState<Record<string, boolean>>({});
  const toggle = (group: string) => setFolded((was) => ({ ...was, [group]: !was[group] }));
  const pinned = page.setup?.state === "pinned" ? page.setup : null;

  const open = (tab: Tab) => {
    const key = tabKey(tab);
    setTabs((was) => (was.some((one) => tabKey(one) === key) ? was : [...was, tab]));
    setActive(key);
  };
  const remove = (key: string) => {
    const at = tabs.findIndex((one) => tabKey(one) === key);
    const rest = tabs.filter((one) => tabKey(one) !== key);
    if (active === key) setActive(rest.length === 0 ? null : tabKey(rest[Math.min(Math.max(at, 0), rest.length - 1)]));
    setTabs(rest);
    setDirty((was) => {
      if (!(key in was)) return was;
      const next = { ...was };
      delete next[key];
      return next;
    });
  };
  const closeAll = () => {
    setTabs([]);
    setActive(null);
    setDirty({});
  };
  // Closing a tab with an unsaved edit asks first; another row opens in a tab of its own, so it asks nothing.
  const closeTab = (tab: Tab) => {
    const key = tabKey(tab);
    if (dirty[key]) setPending({ what: "close", key });
    else remove(key);
  };
  const markDirty = (key: string, on: boolean) =>
    setDirty((was) => (Boolean(was[key]) === on ? was : { ...was, [key]: on }));

  // The tabs belong to the target they were opened on: another kubeconfig, context
  // or namespace in the bar closes them — asking first if a manifest is edited.
  const pinKey = `${page.pin?.kubeconfig ?? ""}|${page.pin?.context ?? ""}|${page.pin?.namespace ?? ""}`;
  const shownPin = useRef(pinKey);
  useEffect(() => {
    if (shownPin.current === pinKey) return;
    shownPin.current = pinKey;
    if (tabs.length === 0) return;
    if (Object.values(dirty).some(Boolean)) setPending({ what: "target" });
    else closeAll();
  }, [pinKey]);

  const discard = () => {
    if (pending?.what === "close") remove(pending.key);
    else if (pending?.what === "target") closeAll();
    setPending(null);
  };
  // Pods nested under the deployment that runs them; the rest stand on their own.
  const owned = new Map<string, KubePodRow[]>(page.deployments.map((one) => [one.name, []]));
  const loose: KubePodRow[] = [];
  for (const pod of page.pods) {
    const group = pod.owner ? owned.get(pod.owner) : undefined;
    if (group) group.push(pod);
    else loose.push(pod);
  }
  const podOpen = (pod: KubePodRow) => active === tabKey({ kind: "pod", name: pod.name });
  /** Why a tab is marked: a pod with something wrong, a deployment stuck in its rollout. */
  const warnOf = (tab: Tab): string | null => {
    if (tab.kind === "pod") {
      const row = page.pods.find((one) => one.name === tab.name);
      return row?.problem ? row.status : null;
    }
    const row = page.deployments.find((one) => one.name === tab.name) ?? tab.row;
    return row.stuck ? row.rollout : null;
  };

  return (
    <Page title={t("ui.page.kubernetes")} bar={<KubeBar page={page} />}>
      <div className="kube-page-body">
        {page.error && <p className="kube-page-error">{page.error}</p>}
        {page.setup && !pinned && <PageEmpty icon={KubernetesIcon}>{stateText(page.setup)}</PageEmpty>}
        {!page.setup && !page.error && <p className="kube-page-quiet">{t("ui.kube.page.reading")}</p>}
        {(pinned || tabs.length > 0) && (
          <div className="kube-page-layout">
            <nav className="kube-page-side" aria-label={t("ui.kube.page.tree")}>
              <div className="kube-page-side-head">
                <span>{t("ui.kube.page.tree")}</span>
              </div>
              {page.error ? null : page.deployments.length === 0 && loose.length === 0 ? (
                <p className="kube-page-quiet kube-page-side-quiet">{t(page.reading ? "ui.kube.page.reading" : "ui.kube.page.empty.namespace")}</p>
              ) : (
                <ul className="kube-page-list">
                  {page.deployments.map((deployment) => {
                    const pods = owned.get(deployment.name) ?? [];
                    const expanded = !folded[deployment.name];
                    const toggleLabel = t(expanded ? "ui.kube.page.tree.collapse" : "ui.kube.page.tree.expand", { name: deployment.name });
                    return (
                      <li key={deployment.name}>
                        <div className="kube-page-node">
                          <button
                            type="button"
                            className="kube-page-chevron"
                            aria-expanded={expanded}
                            aria-label={toggleLabel}
                            title={toggleLabel}
                            onClick={() => toggle(deployment.name)}
                          >
                            {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                          </button>
                          <button
                            type="button"
                            className={`kube-page-row${active === tabKey({ kind: "deployment", name: deployment.name }) ? " on" : ""}`}
                            aria-label={deployment.name}
                            title={deployment.name}
                            onClick={() => open({ kind: "deployment", name: deployment.name, row: deployment, pin: page.pin })}
                          >
                            <span className="kube-page-row-line">
                              {deployment.stuck && (
                                <span className="kube-page-dot" role="img" aria-label={deployment.rollout} title={deployment.rollout} />
                              )}
                              <span className="kube-page-row-name">{deployment.name}</span>
                            </span>
                            <span className="kube-page-row-meta">{depMeta(deployment)}</span>
                          </button>
                        </div>
                        {expanded && pods.length > 0 && (
                          <ul className="kube-page-sublist">
                            {pods.map((pod) => (
                              <li key={pod.name}>
                                <button
                                  type="button"
                                  className={`kube-page-row${podOpen(pod) ? " on" : ""}`}
                                  aria-label={pod.name}
                                  title={pod.name}
                                  onClick={() => open({ kind: "pod", name: pod.name })}
                                >
                                  <span className="kube-page-row-line">
                                    {pod.problem && <span className="kube-page-dot" role="img" aria-label={pod.status} title={pod.status} />}
                                    <span className="kube-page-row-name">{pod.name}</span>
                                  </span>
                                  <span className="kube-page-row-meta">{podMeta(pod)}</span>
                                </button>
                              </li>
                            ))}
                          </ul>
                        )}
                      </li>
                    );
                  })}
                  {loose.length > 0 && (
                    <li>
                      <button type="button" className="kube-page-row kube-page-group-row" aria-expanded={!folded.loose} onClick={() => toggle("loose")}>
                        {!folded.loose ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                        <span>{t("ui.kube.page.standalone")}</span>
                      </button>
                      {!folded.loose && (
                        <ul className="kube-page-sublist">
                          {loose.map((pod) => (
                            <li key={pod.name}>
                              <button
                                type="button"
                                className={`kube-page-row${podOpen(pod) ? " on" : ""}`}
                                aria-label={pod.name}
                                title={pod.name}
                                onClick={() => open({ kind: "pod", name: pod.name })}
                              >
                                <span className="kube-page-row-line">
                                  {pod.problem && <span className="kube-page-dot" role="img" aria-label={pod.status} title={pod.status} />}
                                  <span className="kube-page-row-name">{pod.name}</span>
                                </span>
                                <span className="kube-page-row-meta">{podMeta(pod)}</span>
                              </button>
                            </li>
                          ))}
                        </ul>
                      )}
                    </li>
                  )}
                </ul>
              )}
            </nav>
            <section className="kube-page-main" aria-label={t("ui.kube.page.open")}>
              {tabs.length > 0 && (
                <div className="kube-page-tabs" role="tablist" aria-label={t("ui.kube.page.open")}>
                  {tabs.map((tab) => {
                    const key = tabKey(tab);
                    const on = key === active;
                    const Icon = tab.kind === "pod" ? Box : Rocket;
                    const warn = warnOf(tab);
                    return (
                      <div key={key} className={`kube-page-tab${on ? " on" : ""}`}>
                        <button type="button" role="tab" aria-selected={on} className="kube-page-tab-name" title={tab.name} onClick={() => setActive(key)}>
                          <Icon size={12} />
                          {tab.name}
                          {warn && <span className="kube-page-dot" role="img" aria-label={warn} title={warn} />}
                        </button>
                        <button
                          type="button"
                          className="kube-page-tab-close"
                          title={t("ui.kube.page.tab.close", { name: tab.name })}
                          aria-label={t("ui.kube.page.tab.close", { name: tab.name })}
                          onClick={() => closeTab(tab)}
                        >
                          <X size={12} />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
              {tabs.length === 0 ? (
                <p className="kube-page-quiet kube-page-empty">{t("ui.kube.page.pick")}</p>
              ) : (
                tabs.map((tab) => {
                  const key = tabKey(tab);
                  const listed = tab.kind === "deployment" ? page.deployments.find((one) => one.name === tab.name) : undefined;
                  const row = tab.kind === "deployment" ? (listed ?? tab.row) : null;
                  return (
                    <div
                      key={key}
                      className="kube-page-pane"
                      hidden={key !== active}
                      role="tabpanel"
                      aria-label={
                        tab.kind === "pod"
                          ? t("ui.kube.page.pod.label", { name: tab.name })
                          : t("ui.kube.page.deployment.label", { name: tab.name })
                      }
                    >
                      {tab.kind === "pod" ? (
                        <PodView pin={page.pin} name={tab.name} place={page.place} />
                      ) : (
                        row && <DeploymentView pin={tab.pin} row={row} onDirty={(on) => markDirty(key, on)} onChanged={page.refresh} />
                      )}
                    </div>
                  );
                })
              )}
            </section>
          </div>
        )}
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
            <button type="button" className="btn btn-primary" onClick={discard}>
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

/** The bar: where the page looks and Refresh. */
function KubeBar({ page }: { page: PageState }) {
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
      <span className="kube-page-spacer" />
      <button
        type="button"
        className="kube-page-bar-button"
        title={t("ui.kube.page.refresh.title")}
        disabled={!pinned || page.reading}
        onClick={page.refresh}
      >
        <RefreshCw size={13} />
        {t("ui.kube.page.refresh")}
      </button>
    </div>
  );
}

/** An open pod: its state, what is wrong with it, and one container's log. */
function PodView({ pin, name, place }: { pin: KubePin | null; name: string; place: KubePlace | null }) {
  const pod = useKubePod(pin, name, place);
  const detail = pod.detail;
  const containers = detail?.containers ?? [];
  return (
    <div className="kube-page-view">
      <div className="kube-page-head">
        <h3 className="kube-page-title">{name}</h3>
        {detail && <span className={`kube-page-status${detail.findings.length > 0 ? " kube-page-status-warn" : ""}`}>{detail.status}</span>}
        <span className="kube-page-spacer" />
        <button
          type="button"
          className="kube-page-icon-button"
          title={t("ui.kube.page.refresh.title")}
          aria-label={t("ui.kube.page.refresh.title")}
          onClick={pod.refresh}
        >
          <RefreshCw size={14} />
        </button>
      </div>
      {pod.error && <p className="kube-page-error">{pod.error}</p>}
      {detail && (
        <>
          <dl className="kube-page-facts">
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
          </div>
          <pre className="kube-page-log">{pod.logs?.text || t("ui.kube.page.logs.empty")}</pre>
        </>
      )}
    </div>
  );
}

/**
 * An open deployment: where its rollout stands, Restart…, and its manifest as
 * YAML with Save…. A change is asked about first in a dialog with the role's
 * own preview — where it is, what happens, whether it can be undone, the diff —
 * and the editor keeps its text if the change is refused.
 */
function DeploymentView({
  pin,
  row,
  onDirty,
  onChanged,
}: {
  pin: KubePin | null;
  row: KubeDeploymentRow;
  onDirty: (dirty: boolean) => void;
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
    <div className="kube-page-view">
      <div className="kube-page-head">
        <h3 className="kube-page-title">{row.name}</h3>
        <span className={`kube-page-status${row.stuck ? " kube-page-status-warn" : ""}`}>{row.ready}</span>
        <span className="kube-page-spacer" />
        <button
          type="button"
          className="kube-page-bar-button"
          title={t("ui.kube.page.restart.title")}
          disabled={previewing}
          onClick={() => void ask("restart")}
        >
          <RotateCw size={13} />
          {t("ui.kube.page.restart")}
        </button>
      </div>
      {(error ?? source.error) && <p className="kube-page-error">{error ?? source.error}</p>}
      {note && <p className="kube-page-ok">{note}</p>}
      <dl className="kube-page-facts">
        <dt>{t("ui.kube.page.col.rollout")}</dt>
        <dd className={row.stuck ? "kube-page-unreachable" : undefined}>{row.rollout}</dd>
        <dt>{t("ui.kube.page.col.up_to_date")}</dt>
        <dd>{row.upToDate}</dd>
        <dt>{t("ui.kube.page.col.available")}</dt>
        <dd>{row.available}</dd>
        <dt>{t("ui.kube.page.col.age")}</dt>
        <dd>{row.age}</dd>
      </dl>
      <div className="kube-page-yaml">
        <div className="kube-page-yaml-head">
          <span className="kube-page-yaml-label">{t("ui.kube.page.yaml.label")}</span>
          <span className="kube-page-spacer" />
          <button
            type="button"
            className="kube-page-send"
            title={t("ui.kube.page.save.title")}
            disabled={previewing || !dirty}
            onClick={() => void ask("apply")}
          >
            <Save size={13} />
            {t("ui.kube.page.save")}
          </button>
        </div>
        <div className="kube-page-code-box">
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
    </div>
  );
}

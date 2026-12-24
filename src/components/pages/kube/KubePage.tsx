import { useEffect, useRef, useState } from "react";
import { AlertTriangle, Box, ChevronDown, ChevronRight, FileCode, FileCog, Layers, ListTree, Minus, Pause, Play, Plus, RefreshCw, Rocket, RotateCw, Save, Search, Server, Terminal, X } from "lucide-react";
import { CodeEditor } from "../../workspace/files/CodeEditor";
import { Dropdown } from "../../ui/Dropdown";
import { KubernetesIcon } from "./KubernetesIcon";
import { Modal } from "../../ui/Modal";
import { Page, PageEmpty } from "../../ui/Page";
import { Switch } from "../../ui/Switch";
import { PodLog } from "./PodLog";
import { useLiveLog } from "../../../hooks/pages/kube/useLiveLog";
import { useKubeManifest, useKubePage, useKubePod } from "../../../hooks/pages/kube/useKubePage";
import { namespaceOptions, useKubeTarget } from "../../../hooks/pages/kube/useKubeTarget";
import {
  kubePageApply,
  kubePageApplyPreview,
  kubePageRestart,
  kubePageRestartPreview,
  kubePageScale,
  kubePageScalePreview,
  rememberNamespace,
  type KubeChangePreview,
  type KubeDeploymentRow,
  type KubePageSetup,
  type KubePin,
  type KubePlace,
  type KubePodRow,
} from "../../../lib/pages/kube/kube";
import { errorText, isUiError, t, useT } from "../../../lib/ui/i18n";
import type { PageContext } from "../../pages";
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
type Resource =
  | { kind: "pod"; name: string }
  | { kind: "deployment"; name: string; row: KubeDeploymentRow; pin: KubePin | null };
type Tab = Resource & { scope: string };
const tabKey = (tab: Tab) => JSON.stringify([tab.scope, tab.kind, tab.name, tab.kind === "deployment" ? tab.row.uid : null]);

const podMeta = (pod: KubePodRow) =>
  [pod.status, pod.ready, pod.restarts > 0 ? `${t("ui.kube.page.col.restarts")} ${pod.restarts}` : null].filter(Boolean).join(" · ");

// A running pod can still be waiting for some of its containers.
function showPodMeta(pod: KubePodRow) {
  const [ready, total] = pod.ready.split("/");
  return pod.problem || pod.restarts > 0 || ready !== total || pod.status !== "Running";
}

/** Keep the full rollout explanation on hover, including which stage is progressing. */
function rolloutLabel(row: KubeDeploymentRow) {
  const counts = /^(\d+) of (\d+) /.exec(row.rollout);
  return counts && !row.stuck
    ? t("ui.kube.page.rollout.count", { current: counts[1], total: counts[2] })
    : row.rollout;
}

/** The sidebar lists deployments and standalone pods. Owned pods live in the deployment overview. */
export function KubePage({ visible = true }: PageContext) {
  useT();
  const page = useKubePage(visible);
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [active, setActive] = useState<string | null>(null);
  // Which open deployment's manifest is edited, by tab key: the page asks before a tab goes.
  const [dirty, setDirty] = useState<Record<string, boolean>>({});
  const [pending, setPending] = useState<{ what: "close"; key: string } | { what: "target"; pin: KubePin } | null>(null);
  const [query, setQuery] = useState("");
  const [problems, setProblems] = useState(false);
  const [looseOpen, setLooseOpen] = useState(true);
  const search = query.trim().toLowerCase();
  const filtering = Boolean(search || problems);
  const selectedTab = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const tab = selectedTab.current;
    if (!tab?.parentElement) return;
    const reveal = () => tab.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(tab.parentElement);
    return () => observer.disconnect();
  }, [active]);
  const pinned = page.setup?.state === "pinned" ? page.setup : null;

  const open = (resource: Resource) => {
    const tab = { ...resource, scope: page.scope };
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

  // Keep the bar, tree and editors on the same target until the user confirms.
  const pick = (pin: KubePin) => {
    if (pin.kubeconfig === page.pin?.kubeconfig && pin.context === page.pin.context && pin.namespace === page.pin.namespace) return;
    if (Object.values(dirty).some(Boolean)) setPending({ what: "target", pin });
    else void changeTarget(pin);
  };
  const changeTarget = async (pin: KubePin) => {
    if (!(await page.pick(pin))) return;
    if (pin.namespace && pin.namespace !== page.pin?.namespace) {
      void rememberNamespace(pin.kubeconfig, pin.namespace).catch(() => {});
    }
    closeAll();
    setLooseOpen(true);
    setQuery("");
    setProblems(false);
  };

  const discard = () => {
    if (pending?.what === "close") remove(pending.key);
    else if (pending?.what === "target") void changeTarget(pending.pin);
    setPending(null);
  };
  const matches = (name: string) => name.toLowerCase().includes(search);
  const owned = new Map<string, KubePodRow[]>(page.deployments.map((one) => [one.name, []]));
  const loose: KubePodRow[] = [];
  const stuck = page.deployments.filter((one) => one.stuck);
  const broken = page.pods.filter((one) => one.problem);
  for (const pod of page.pods) {
    const group = pod.owner ? owned.get(pod.owner) : undefined;
    if (group) group.push(pod);
    else if (matches(pod.name) && (!problems || pod.problem)) loose.push(pod);
  }
  const deployments = page.deployments.filter((one) => {
    const pods = owned.get(one.name) ?? [];
    if (problems && !one.stuck && !pods.some((pod) => pod.problem)) return false;
    return matches(one.name) || pods.some((pod) => matches(pod.name) && (!problems || pod.problem));
  });
  const openDeployment = (row: KubeDeploymentRow) => open({ kind: "deployment", name: row.name, row, pin: page.resolved });
  const podOpen = (pod: KubePodRow) => active === tabKey({ kind: "pod", name: pod.name, scope: page.scope });
  const podList = (pods: KubePodRow[]) => (
    <ul className="kube-page-sublist">
      {pods.map((pod) => (
        <li key={pod.name}>
          <button
            type="button"
            className={`kube-page-row${podOpen(pod) ? " on" : ""}`}
            aria-label={pod.name}
            title={`${pod.name} · ${podMeta(pod)}`}
            aria-description={podMeta(pod)}
            onClick={() => open({ kind: "pod", name: pod.name })}
          >
            <span className="kube-page-row-line">
              {pod.problem ? <span className="kube-page-dot" /> : <Box size={12} />}
              <span className="kube-page-row-name">{pod.name}</span>
            </span>
            {showPodMeta(pod) && <span className="kube-page-row-meta">{podMeta(pod)}</span>}
          </button>
        </li>
      ))}
    </ul>
  );
  /** Why a tab is marked: a pod with something wrong, a deployment stuck in its rollout. */
  const warnOf = (tab: Tab): string | null => {
    if (tab.scope !== page.scope || page.error) return t("ui.kube.page.unavailable");
    if (tab.kind === "pod") {
      const row = page.pods.find((one) => one.name === tab.name);
      return !row ? t("ui.kube.page.unavailable") : row.problem ? row.status : null;
    }
    const row = page.deployments.find((one) => one.uid === tab.row.uid && one.name === tab.name);
    if (!row) return t("ui.kube.page.unavailable");
    return row.stuck ? row.rollout : null;
  };

  return (
    <Page title={t("ui.page.kubernetes")} bar={<KubeBar page={page} onPick={pick} />}>
      <div className="kube-page-body">
        {page.error && <p className="kube-page-error">{page.error}</p>}
        {page.setup && !pinned && <PageEmpty icon={KubernetesIcon}>{stateText(page.setup)}</PageEmpty>}
        {!page.setup && !page.error && <p className="kube-page-quiet">{t("ui.kube.page.reading")}</p>}
        {(pinned || tabs.length > 0) && (
          <div className="kube-page-layout">
            <nav className="kube-page-side" aria-label={t("ui.kube.page.tree")}>
              <div className="kube-page-side-head">
                <span>{t("ui.kube.page.resources")}</span>
                <button type="button" className="kube-page-filter" aria-pressed={problems}
                  title={t("ui.kube.page.problems")} aria-label={t("ui.kube.page.problems")}
                  onClick={() => { setProblems(!problems); setLooseOpen(true); }}>
                  <AlertTriangle size={13} />{broken.length + stuck.length}
                </button>
              </div>
              <div className="kube-page-search">
                <Search size={14} />
                <input value={query} placeholder={t("ui.kube.page.find")} aria-label={t("ui.kube.page.search")}
                  onChange={(e) => { setQuery(e.target.value); setLooseOpen(true); }} />
                {query && (
                  <button type="button" className="kube-page-icon-button" aria-label={t("ui.kube.page.clear")}
                    onClick={() => { setQuery(""); setLooseOpen(true); }}>
                    <X size={13} />
                  </button>
                )}
              </div>
              {page.error ? null : deployments.length === 0 && loose.length === 0 ? (
                <p className="kube-page-quiet kube-page-side-quiet">
                  {t(page.reading ? "ui.kube.page.reading" : filtering ? "ui.kube.page.no_matches" : "ui.kube.page.empty.namespace")}
                </p>
              ) : (
                <ul className="kube-page-list">
                  {deployments.map((deployment) => {
                    const pods = owned.get(deployment.name) ?? [];
                    const warning = deployment.stuck || pods.some((pod) => pod.problem);
                    const description = [deployment.ready, deployment.rollout, warning && !deployment.stuck && t("ui.kube.page.pod_warning")]
                      .filter(Boolean).join(" · ");
                    return (
                      <li key={deployment.name}>
                        <button
                          type="button"
                          className={`kube-page-row kube-page-deployment${active === tabKey({ kind: "deployment", name: deployment.name, row: deployment, pin: page.resolved, scope: page.scope }) ? " on" : ""}`}
                          aria-label={deployment.name}
                          title={`${deployment.name} · ${description}`}
                          aria-description={description}
                          onClick={() => openDeployment(deployment)}
                        >
                          <span className="kube-page-row-line">
                            <span className="kube-page-row-name">{deployment.name}</span>
                            {warning && <span className="kube-page-dot" />}
                            <span className="kube-page-ready">{deployment.ready}</span>
                          </span>
                          {deployment.stuck && <span className="kube-page-row-meta">{deployment.rollout}</span>}
                        </button>
                      </li>
                    );
                  })}
                  {loose.length > 0 && (
                    <li>
                      <button type="button" className="kube-page-row kube-page-group-row" aria-expanded={looseOpen} onClick={() => setLooseOpen(!looseOpen)}>
                        {looseOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                        <span>{t("ui.kube.page.standalone")}</span>
                      </button>
                      {looseOpen && podList(loose)}
                    </li>
                  )}
                </ul>
              )}
            </nav>
            <section className="kube-page-main" aria-label={t("ui.kube.page.open")}>
              {tabs.length > 0 && (
                <div className="kube-page-tabs" role="tablist" aria-label={t("ui.kube.page.open")}>
                  <button type="button" className="kube-page-icon-button" title={t("ui.kube.page.overview")}
                    aria-label={t("ui.kube.page.overview")} onClick={() => setActive(null)}>
                    <ListTree size={16} />
                  </button>
                  {tabs.map((tab) => {
                    const key = tabKey(tab);
                    const on = key === active;
                    const Icon = tab.kind === "pod" ? Box : Rocket;
                    const warn = warnOf(tab);
                    return (
                      <div key={key} ref={on ? selectedTab : null} className={`kube-page-tab${on ? " on" : ""}`}>
                        <button type="button" role="tab" aria-selected={on} className="kube-page-tab-name" title={tab.name} onClick={() => setActive(key)}>
                          <Icon size={12} />
                          <span className="kube-page-row-name">{tab.name}</span>
                          {dirty[key] && <span className="kube-page-dirty" role="img" aria-label={t("ui.kube.page.unsaved")} title={t("ui.kube.page.unsaved")} />}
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
              {!active && pinned && !page.error && (page.pods.length + page.deployments.length > 0) && (
                <div className="kube-page-overview">
                  <h3 className="kube-page-title"><Layers size={16} /> {pinned.namespace}</h3>
                  <div className="kube-page-counts">
                    <span><Rocket size={14} />{t("ui.kube.page.deployments")} <b>{page.deployments.length}</b></span>
                    <span><Box size={14} />{t("ui.kube.page.pods")} <b>{page.pods.length}</b></span>
                  </div>
                  <p className="kube-page-quiet">{t("ui.kube.page.pick")}</p>
                  <h4>{t("ui.kube.page.attention")} · {stuck.length + broken.length}</h4>
                  {stuck.map((row) => (
                    <button type="button" key={row.name} onClick={() => openDeployment(row)}>
                      <Rocket size={15} /><span>{t("ui.kube.page.deployment.label", { name: row.name })}<small>{row.rollout}</small></span>
                      <ChevronRight size={14} />
                    </button>
                  ))}
                  {broken.map((pod) => (
                    <button type="button" key={pod.name} onClick={() => open({ kind: "pod", name: pod.name })}>
                      <Box size={15} /><span>{t("ui.kube.page.pod.label", { name: pod.name })}<small>{podMeta(pod)}</small></span>
                      <ChevronRight size={14} />
                    </button>
                  ))}
                </div>
              )}
              {tabs.map((tab) => {
                const key = tabKey(tab);
                const current = visible && !page.error && tab.scope === page.scope;
                const listed = current && tab.kind === "deployment"
                  ? page.deployments.find((one) => one.name === tab.name && one.uid === tab.row.uid)
                  : undefined;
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
                      current && page.pods.some((one) => one.name === tab.name)
                        ? <PodView active={active === key} pin={page.resolved} name={tab.name} place={page.place} />
                        : <p className="kube-page-note">{t("ui.kube.page.unavailable")}</p>
                    ) : (
                      row && (
                        <DeploymentView
                          available={Boolean(listed)}
                          active={active === key}
                          pin={tab.pin}
                          row={row}
                          pods={owned.get(row.name) ?? []}
                          onPod={(name) => open({ kind: "pod", name })}
                          onDirty={(on) => markDirty(key, on)}
                          onChanged={page.refresh}
                        />
                      )
                    )}
                  </div>
                );
              })}
            </section>
          </div>
        )}
      </div>
      <Modal
        title={t("ui.kube.page.discard.title")}
        open={visible && pending !== null}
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
function KubeBar({ page, onPick }: { page: PageState; onPick: (pin: KubePin) => void }) {
  const config = page.configs.find((c) => c.name === page.pin?.kubeconfig) ?? null;
  const target = useKubeTarget(config ? page.resolved ?? page.pin : null);
  const pinned = page.setup?.state === "pinned" ? page.setup : null;
  const pick = (next: Partial<KubePin>) => {
    if (!page.pin) return;
    onPick({ ...page.pin, ...next, writes: false });
  };
  const choseNamespace = (namespace: string) => pick({ namespace });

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
              {pinned?.context ?? target.context?.name ?? page.pin.context ?? t("ui.kube.none")}
            </span>
          }
          value={pinned?.context ?? target.context?.name ?? ""}
          options={(target.contexts?.contexts ?? []).map((c) => ({
            value: c.name,
            hint: [c.cluster, c.namespace, c.name === target.contexts?.current ? t("ui.kube.context.current") : null].filter(Boolean).join(" · "),
          }))}
          emptyLabel={target.error ?? t("ui.kube.context.empty")}
          onPick={(context) => pick({ context, namespace: null })}
        />
      )}
      {config && page.pin && (target.context || pinned) && (
        <Dropdown
          below
          title={t("ui.kube.page.namespace.title")}
          heading={t("ui.kube.namespace.heading")}
          label={
            <span className="kube-page-target">
              <Layers size={14} />
              {pinned?.namespace ?? target.namespace}
            </span>
          }
          value={pinned?.namespace ?? target.namespace}
          options={namespaceOptions(pinned?.namespace ?? target.namespace, target.namespaces)}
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
function PodView({ active, pin, name, place }: { active: boolean; pin: KubePin | null; name: string; place: KubePlace | null }) {
  const pod = useKubePod(pin, name, place);
  const [searching, setSearching] = useState(false);
  const stream = useLiveLog(active, pin, name, pod.logs, searching);
  const hasLog = !!(pod.logs?.text || stream.lines);
  const resume = useRef(false);
  const openSearch = () => {
    if (!searching) resume.current = !stream.paused && !stream.away;
    setSearching(true);
  };
  const closeSearch = () => {
    if (searching && resume.current) stream.latest();
    setSearching(false);
  };
  useEffect(() => { if (!hasLog || !active) setSearching(false); }, [hasLog, active]);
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
            <div><dt>{t("ui.kube.page.col.ready")}</dt><dd>{detail.ready}</dd></div>
            <div><dt>{t("ui.kube.page.col.restarts")}</dt><dd>{detail.restarts}</dd></div>
            <div><dt>{t("ui.kube.page.col.age")}</dt><dd>{detail.age}</dd></div>
            <div><dt>{t("ui.kube.page.col.node")}</dt><dd>{detail.node}</dd></div>
          </dl>
          {detail.findings.length > 0 && (
            <ul className="kube-page-findings" aria-label={t("ui.kube.page.findings")}>
              {detail.findings.map((finding) => (
                <li key={finding}>{finding}</li>
              ))}
            </ul>
          )}
          <div className="kube-page-logbar">
            <Terminal size={15} />{t("ui.kube.page.logs")}
            {containers.length === 1 && <span className="kube-page-quiet">{containers[0]}</span>}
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
            <span className="kube-page-spacer" />
            {hasLog && (
              <button type="button" className="kube-page-icon-button" aria-label={t("ui.kube.page.logs.search")}
                title={t("ui.kube.page.logs.search")} aria-pressed={searching} onClick={searching ? closeSearch : openSearch}>
                <Search size={15} />
              </button>
            )}
            {stream.available && (
              <>
                <label className="kube-page-previous" title={t("ui.kube.page.logs.limit")}>
                  <Switch label={t("ui.kube.page.logs.live")} on={stream.live} onChange={stream.setLive} />
                  {t("ui.kube.page.logs.live")}
                </label>
                {stream.live && !searching && (
                  <button
                    type="button"
                    className="kube-page-icon-button"
                    title={t(stream.paused ? "ui.kube.page.logs.resume" : "ui.kube.page.logs.pause")}
                    aria-label={t(stream.paused ? "ui.kube.page.logs.resume" : "ui.kube.page.logs.pause")}
                    onClick={() => stream.paused ? stream.latest() : stream.setPaused(true)}
                  >
                    {stream.paused ? <Play size={14} /> : <Pause size={14} />}
                  </button>
                )}
              </>
            )}
            <label className="kube-page-previous">
              <Switch label={t("ui.kube.page.previous")} on={pod.previous} onChange={(on) => pod.setPrevious(on)} />
              {t("ui.kube.page.previous")}
            </label>
          </div>
          {stream.status !== null && <p className={stream.status ? "kube-page-error" : "kube-page-quiet"}>{stream.status || t("ui.kube.page.logs.ended")}</p>}
          {pod.logs && hasLog ? (
            <PodLog key={pod.logs.container + pod.logs.previous} text={pod.logs.text} stream={stream} active={active}
              searching={searching} openSearch={openSearch} closeSearch={closeSearch} />
          ) : (
            !pod.error && <p className="kube-page-quiet">{t(pod.logs ? "ui.kube.page.logs.empty" : "ui.kube.page.reading")}</p>
          )}
        </>
      )}
    </div>
  );
}

type DeploymentChange = { what: "restart" } | { what: "apply"; manifest: string } | { what: "scale"; replicas: number };

function ReplicaControl({ current, disabled, onScale }: { current: number; disabled: boolean; onScale: (count: number) => void }) {
  const [value, setValue] = useState(String(current));
  const count = Number(value);
  const max = 2147483647; // Deployment.spec.replicas is a non-negative int32.
  const valid = /^\d+$/.test(value) && count <= max;
  return (
    <div className="kube-page-scale">
      <span>{t("ui.kube.page.scale.replicas")}</span>
      <div className="kube-page-stepper">
        <button type="button" className="kube-page-icon-button" aria-label={t("ui.kube.page.scale.less")}
          disabled={disabled || !valid || count === 0} onClick={() => setValue(String(count - 1))}>
          <Minus size={13} />
        </button>
        <input aria-label={t("ui.kube.page.scale.replicas")} inputMode="numeric" value={value}
          aria-invalid={!valid} disabled={disabled} onChange={(e) => setValue(e.target.value)} />
        <button type="button" className="kube-page-icon-button" aria-label={t("ui.kube.page.scale.more")}
          disabled={disabled || !valid || count === max} onClick={() => setValue(String(count + 1))}>
          <Plus size={13} />
        </button>
      </div>
      <button type="button" className="kube-page-bar-button" disabled={disabled || !valid || count === current} onClick={() => onScale(count)}>
        {t("ui.kube.page.scale")}
      </button>
      {!valid && <span className="kube-page-error">{t("ui.kube.page.scale.invalid")}</span>}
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
  available,
  active,
  pin,
  row,
  pods,
  onPod,
  onDirty,
  onChanged,
}: {
  pin: KubePin | null;
  available: boolean;
  active: boolean;
  row: KubeDeploymentRow;
  pods: KubePodRow[];
  onPod: (name: string) => void;
  onDirty: (dirty: boolean) => void;
  onChanged: () => void;
}) {
  // Fetch on first open, then keep the editor and its undo history across view changes.
  const [view, setView] = useState<"initial" | "overview" | "yaml">("initial");
  const yaml = view === "yaml";
  const source = useKubeManifest(pin, view === "initial" ? null : row.name, available);
  // What the user typed, or `null` while the editor shows the manifest as the
  // cluster has it — a reload after a save puts that text back.
  const [edit, setEdit] = useState<string | null>(null);
  const text = edit ?? source.manifest ?? "";
  const [preview, setPreview] = useState<DeploymentChange & { data: KubeChangePreview } | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => {
    if (preview && (!available || !active)) setPreview(null);
  }, [available, active, preview]);
  const dirty = edit !== null && edit !== source.manifest;
  // The page asks about leaving when the editor holds an unsaved edit.
  useEffect(() => {
    onDirty(dirty);
  }, [dirty]);

  const ask = async (change: DeploymentChange) => {
    setNote(null);
    setError(null);
    setPreviewing(true);
    try {
      const data = await (change.what === "scale"
        ? kubePageScalePreview(pin, row.name, change.replicas)
        : change.what === "restart"
          ? kubePageRestartPreview(pin, row.name)
          : kubePageApplyPreview(pin, row.name, change.manifest));
      if (data.uid !== row.uid) {
        setError(t("kube_page.stale_preview"));
        onChanged();
        return;
      }
      setFailure(null);
      setPreview({ ...change, data });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setPreviewing(false);
    }
  };

  const commit = async () => {
    if (!preview || !available || !active || busy) return;
    setBusy(true);
    setFailure(null);
    try {
      const done = await (preview.what === "scale"
        ? kubePageScale(pin, row.name, preview.replicas, preview.data.revision)
        : preview.what === "restart"
          ? kubePageRestart(pin, row.name, preview.data.revision)
          : kubePageApply(pin, row.name, preview.manifest, preview.data.revision));
      setPreview(null);
      setNote(t("ui.kube.page.changed", { summary: done.summary }));
      onChanged();
      if (preview.what === "apply") {
        const submitted = preview.manifest;
        setEdit((current) => current === submitted ? null : current);
        source.reload(submitted);
      } else if (!dirty) {
        setEdit(null);
        setView("initial");
      }
    } catch (e) {
      if (isUiError(e) && e.code === "kube_page.stale_preview") {
        setPreview(null);
        setError(errorText(e));
        onChanged();
      } else {
        setFailure(errorText(e));
      }
    } finally {
      setBusy(false);
    }
  };

  if (!available) {
    return (
      <div className="kube-page-view">
        <p className="kube-page-note">{t("ui.kube.page.unavailable")}</p>
        {dirty && (
          <details>
            <summary>{t("ui.kube.page.draft", { context: pin?.context ?? "", namespace: pin?.namespace ?? "" })}</summary>
            <pre className="kube-page-draft">{text}</pre>
          </details>
        )}
      </div>
    );
  }

  return (
    <div className="kube-page-view">
      <div className="kube-page-head">
        <h3 className="kube-page-title">{row.name}</h3>
        <span className={`kube-page-status${row.stuck ? " kube-page-status-warn" : ""}`}>{row.ready}</span>
        <span className="kube-page-spacer" />
        <button
          type="button"
          className="kube-page-bar-button"
          disabled={previewing}
          onClick={() => setView(yaml ? "overview" : "yaml")}
        >
          {yaml ? <ListTree size={14} /> : <FileCode size={14} />}
          {t(yaml ? "ui.kube.page.deployment.overview" : "ui.kube.page.yaml.open")}
          {!yaml && dirty && <span className="kube-page-dirty" role="img" aria-label={t("ui.kube.page.unsaved")} />}
        </button>
        <button
          type="button"
          className="kube-page-bar-button"
          title={t("ui.kube.page.restart.title")}
          disabled={previewing}
          onClick={() => void ask({ what: "restart" })}
        >
          <RotateCw size={13} />
          {t("ui.kube.page.restart")}
        </button>
      </div>
      {error && <p className="kube-page-error">{error}</p>}
      {note && <p className="kube-page-ok">{note}</p>}
      {!yaml && (
        <>
          <dl className="kube-page-facts kube-page-deployment-facts">
            <div><dt>{t("ui.kube.page.col.rollout")}</dt><dd title={row.rollout} className={row.stuck ? "kube-page-status-warn" : undefined}>{rolloutLabel(row)}</dd></div>
            <div><dt>{t("ui.kube.page.col.up_to_date")}</dt><dd>{row.upToDate}</dd></div>
            <div><dt>{t("ui.kube.page.col.available")}</dt><dd>{row.available}</dd></div>
            <div><dt>{t("ui.kube.page.col.age")}</dt><dd>{row.age}</dd></div>
          </dl>
          <ReplicaControl key={row.replicas} current={row.replicas} disabled={previewing || dirty}
            onScale={(replicas) => void ask({ what: "scale", replicas })} />
          {dirty && <p className="kube-page-note">{t("ui.kube.page.scale.dirty")}</p>}
          <section className="kube-page-replicas" aria-label={t("ui.kube.page.pods")}>
            <h4>{t("ui.kube.page.pods")} · {pods.length}</h4>
            {pods.length === 0 && <p className="kube-page-quiet">{t("ui.kube.page.deployment.empty")}</p>}
            {pods.map((pod) => (
              <button type="button" key={pod.name} onClick={() => onPod(pod.name)}>
                <Box size={15} />
                <span>
                  {pod.name}
                  <small className={pod.problem ? "kube-page-status-warn" : undefined}>{podMeta(pod)}</small>
                </span>
                <span className="kube-page-quiet">{pod.age}</span>
                <span className="kube-page-log-link"><Terminal size={14} />{t("ui.kube.page.logs")}</span>
              </button>
            ))}
          </section>
        </>
      )}
      {view !== "initial" && (
        <div className="kube-page-yaml" hidden={!yaml}>
          {source.error && <p className="kube-page-error">{source.error}</p>}
          <div className="kube-page-yaml-head">
            <span className="kube-page-yaml-label">{t("ui.kube.page.yaml.label")}</span>
            <span className="kube-page-spacer" />
            <button
              type="button"
              className="kube-page-send"
              title={t("ui.kube.page.save.title")}
              disabled={previewing || !dirty}
              onClick={() => void ask({ what: "apply", manifest: text })}
            >
              <Save size={13} />
              {t("ui.kube.page.save")}
            </button>
          </div>
          <div className="kube-page-code-box">
            {source.manifest === null ? (
              source.error === null && <p className="kube-page-note">{t("ui.kube.page.reading")}</p>
            ) : (
              <CodeEditor text={text} language="yaml" label={t("ui.kube.page.yaml.label")} onChange={previewing || preview || busy ? undefined : setEdit} />
            )}
          </div>
        </div>
      )}
      <Modal
        title={
          preview?.what === "scale"
            ? t("ui.kube.page.confirm.scale.title", { name: row.name })
            : preview?.what === "restart"
              ? t("ui.kube.page.confirm.restart.title", { name: row.name })
              : t("ui.kube.page.confirm.apply.title", { name: row.name })
        }
        open={active && preview !== null}
        wide={preview !== null && preview.data.diffs.length > 0}
        onClose={() => !busy && setPreview(null)}
        footer={
          <>
            <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => setPreview(null)}>
              {t("ui.common.cancel")}
            </button>
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void commit()}>
              {preview?.what === "scale"
                ? t("ui.kube.page.confirm.scale")
                : preview?.what === "restart" ? t("ui.kube.page.confirm.restart") : t("ui.kube.page.confirm.apply")}
            </button>
          </>
        }
      >
        {preview && (
          <div className="kube-page-preview">
            {preview.data.production && <p className="kube-page-production">{t("ui.kube.production")}</p>}
            <p className="kube-page-preview-place">{preview.data.place}</p>
            <p className="kube-page-preview-summary">{preview.data.summary}</p>
            {preview.what === "scale" && preview.replicas === 0 && <p className="kube-page-error">{t("ui.kube.page.scale.zero")}</p>}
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

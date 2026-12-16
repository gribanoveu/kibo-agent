import { useState } from "react";
import { FileCog, Layers, RefreshCw, Server, ShipWheel } from "lucide-react";
import { Dropdown } from "./Dropdown";
import { Page, PageEmpty, PageSheet } from "./Page";
import { Switch } from "./Switch";
import { useKubePage, useKubePod, type KubeKind } from "../hooks/useKubePage";
import { namespaceOptions, useKubeTarget } from "../hooks/useKubeTarget";
import { rememberNamespace, type KubeDeploymentRow, type KubePageSetup, type KubePin, type KubePodRow } from "../lib/kube";
import { t, useT, type MessageKey } from "../lib/i18n";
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
  const [openPod, setOpenPod] = useState<string | null>(null);
  const pinned = page.setup?.state === "pinned" ? page.setup : null;

  return (
    <Page
      title={t("ui.page.kubernetes")}
      bar={<KubeBar page={page} kind={kind} onKind={setKind} />}
      sheet={openPod && <PodSheet pin={page.pin} name={openPod} onClose={() => setOpenPod(null)} />}
    >
      <div className="kube-page-body">
        {page.error && <p className="kube-page-error">{page.error}</p>}
        {page.setup && !pinned && <PageEmpty icon={ShipWheel}>{stateText(page.setup)}</PageEmpty>}
        {!page.setup && !page.error && <p className="kube-page-note">{t("ui.kube.page.reading")}</p>}
        {pinned && page.reading && page.pods.length === 0 && page.deployments.length === 0 && (
          <p className="kube-page-note">{t("ui.kube.page.reading")}</p>
        )}
        {pinned && !page.reading && !page.error && kind === "pods" && (
          page.pods.length === 0 ? (
            <PageEmpty icon={ShipWheel}>{t("ui.kube.page.empty.pods")}</PageEmpty>
          ) : (
            <PodList rows={page.pods} open={openPod} onOpen={setOpenPod} />
          )
        )}
        {pinned && !page.reading && !page.error && kind === "deployments" && (
          page.deployments.length === 0 ? (
            <PageEmpty icon={ShipWheel}>{t("ui.kube.page.empty.deployments")}</PageEmpty>
          ) : (
            <DeploymentList rows={page.deployments} />
          )
        )}
      </div>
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

/** The deployments of the namespace: readiness, where the rollout stands, its age. */
function DeploymentList({ rows }: { rows: KubeDeploymentRow[] }) {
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
          <tr key={deployment.name} className={`kube-page-row${deployment.stuck ? " kube-page-row-problem" : ""}`}>
            <td className="kube-page-name">{deployment.name}</td>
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
function PodSheet({ pin, name, onClose }: { pin: KubePin | null; name: string; onClose: () => void }) {
  const pod = useKubePod(pin, name);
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

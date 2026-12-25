import { FileCog, Layers, PencilLine, Server } from "lucide-react";
import { ComposerPanel, PanelLine, PanelSwitch, panelRow } from "../../chat/composer/ComposerSettings";
import { Dropdown } from "../../ui/Dropdown";
import type { KubeconfigsState } from "../../../hooks/pages/kube/useKubeconfigs";
import { namespaceOptions, useKubeTarget } from "../../../hooks/pages/kube/useKubeTarget";
import { rememberNamespace, type KubePin } from "../../../lib/pages/kube/kube";
import "./KubePanel.css";
import { t, useT } from "../../../lib/ui/i18n";

// Not a kubeconfig's name: the menu's last row, which opens Settings instead.
const MANAGE_KUBECONFIGS = "\u0000manage";

type Props = {
  /** The chat's own cluster, as it is pinned. */
  pin: KubePin | null;
  onPin: (pin: KubePin) => void;
  kube: KubeconfigsState;
  /** Opens Settings → Kubernetes. */
  onSetUpKube: () => void;
};

/**
 * Where a Kubernetes chat works and whether it may change anything: said on the
 * line under the box — a cluster marked production in red, a chat that may
 * change it in amber, both read without opening anything — and set in a panel.
 */
export function KubePanel({ pin, onPin, kube, onSetUpKube }: Props) {
  // The chat's own cluster: its kubeconfig from Settings, and what its pin resolves to.
  const config = kube.configs.find((c) => c.name === pin?.kubeconfig) ?? null;
  const target = useKubeTarget(config ? pin : null);
  useT();
  const known = config && pin && target.context ? pin : null;

  return (
    <ComposerPanel
      left
      title={t("ui.kube.panel.title")}
      className="kube-panel"
      summary={
        <>
          <span className={`composer-settings-shrink${config ? "" : " kube-panel-unset"}${config?.production ? " kube-panel-production" : ""}`}>
            {config?.name ?? t("ui.kube.no_config")}
          </span>
          {known && <span className="composer-settings-shrink">{target.namespace}</span>}
          {known?.writes && <span className="kube-panel-changes">{t("ui.kube.changes")}</span>}
        </>
      }
    >
      <Dropdown
        right
        title={t("ui.kube.config.title")}
        heading={t("ui.kube.config.heading")}
        label={panelRow(
          <FileCog size={14} />,
          t("ui.kube.config.heading"),
          <span className={`composer-settings-model${config?.production ? " kube-panel-production" : ""}`}>
            {config?.name ?? t("ui.kube.none")}
          </span>,
        )}
        value={config?.name ?? ""}
        options={[
          ...kube.configs.map((c) => ({ value: c.name, hint: c.path })),
          {
            value: MANAGE_KUBECONFIGS,
            label: kube.configs.length ? t("ui.kube.config.manage") : t("ui.kube.config.add"),
          },
        ]}
        onPick={(value) => {
          if (value === MANAGE_KUBECONFIGS) return onSetUpKube();
          onPin({ kubeconfig: value, context: null, namespace: null });
          // Where the next new chat starts.
          void kube.pick(value);
        }}
      />
      {config && pin && (
        <Dropdown
          right
          title={t("ui.kube.context.title")}
          heading={t("ui.kube.context.heading")}
          label={panelRow(
            <Server size={14} />,
            t("ui.kube.context.heading"),
            <span className="composer-settings-model">
              {target.context?.name ?? pin.context ?? t("ui.kube.none")}
            </span>,
          )}
          value={target.context?.name ?? ""}
          options={(target.contexts?.contexts ?? []).map((c) => ({
            value: c.name,
            hint: [c.cluster, c.namespace, c.name === target.contexts?.current ? t("ui.kube.context.current") : null]
              .filter(Boolean)
              .join(" · "),
          }))}
          emptyLabel={target.error ?? t("ui.kube.context.empty")}
          onPick={(context) => onPin({ ...pin, context, namespace: null, writes: false })}
        />
      )}
      {known && (
        <Dropdown
          right
          title={t("ui.kube.namespace.title")}
          heading={t("ui.kube.namespace.heading")}
          label={panelRow(
            <Layers size={14} />,
            t("ui.kube.namespace.heading"),
            <span className="composer-settings-model">{target.namespace}</span>,
          )}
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
          custom={{
            placeholder: t("ui.kube.namespace.other"),
            onEnter: (namespace) => {
              onPin({ ...known, namespace, writes: false });
              void rememberNamespace(known.kubeconfig, namespace).catch(() => {});
            },
          }}
          onPick={(namespace) => onPin({ ...known, namespace, writes: false })}
        />
      )}
      {known && (
        <>
          <PanelLine />
          <PanelSwitch
            label={t("ui.kube.writes")}
            icon={<PencilLine size={14} />}
            title={t("ui.kube.writes.title", { namespace: target.namespace })}
            on={known.writes ?? false}
            onChange={(writes) => onPin({ ...known, writes })}
            warn
          />
        </>
      )}
    </ComposerPanel>
  );
}

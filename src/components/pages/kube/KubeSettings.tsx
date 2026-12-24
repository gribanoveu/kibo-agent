import { useState } from "react";
import { BookOpen, ChevronRight, FolderOpen, History, Server, ShieldAlert, Trash2 } from "lucide-react";
import { pickFile } from "../../../lib/ui/dialog";
import type { KubeconfigsState } from "../../../hooks/pages/kube/useKubeconfigs";
import { useKubeChanges } from "../../../hooks/pages/kube/useKubeChanges";
import { useKubeRunbooks } from "../../../hooks/pages/kube/useKubeRunbooks";
import { Markdown } from "../../ui/Markdown";
import { Tabs, type TabItem } from "../../ui/Tabs";
import { t, locale } from "../../../lib/ui/i18n";
import "./KubeSettings.css";

type View = "clusters" | "runbooks" | "changes";

/** Settings → Kubernetes: the kubeconfig files Chat mode's Kubernetes role knows of. */
export function KubeSettings({ kube }: { kube: KubeconfigsState }) {
  const [name, setName] = useState("");
  const [path, setPath] = useState("");
  const changes = useKubeChanges();
  const { dir, runbooks, error: runbooksError } = useKubeRunbooks();
  const [view, setView] = useState<View>("clusters");
  // The runbook opened for reading, one at a time.
  const [reading, setReading] = useState<string | null>(null);
  const views: TabItem<View>[] = [
    { id: "clusters", label: t("ui.kube.tab.clusters"), count: kube.configs.length },
    { id: "runbooks", label: t("ui.kube.tab.runbooks"), count: runbooks.length },
    { id: "changes", label: t("ui.kube.tab.changes"), count: changes.length },
  ];

  const add = async () => {
    if (await kube.save(name, path)) {
      setName("");
      setPath("");
    }
  };

  const browse = async () => {
    const chosen = await pickFile(t("ui.kube.choose"));
    if (!chosen) return;
    setPath(chosen);
    // The file's own name is a fair first guess at the cluster's.
    if (!name.trim())
      setName(
        chosen
          .split(/[\\/]/)
          .pop()
          ?.replace(/\.(ya?ml|conf)$/i, "") ?? "",
      );
  };

  return (
    <>
      <h3 className="settings-title">{t("ui.kube.settings.title")}</h3>
      <div className="kube-views">
        <Tabs label={t("ui.kube.settings.label")} tabs={views} value={view} onChange={setView} />
      </div>

      {view === "clusters" && (
        <>
          <p className="modal-note kube-intro">
            {t("ui.kube.intro")}
          </p>

          {kube.configs.length > 0 && (
            <ul className="kube-list">
              {kube.configs.map((config) => (
                <li key={config.name} className="kube-row">
                  <Server size={14} className="kube-row-icon" />
                  <span className="kube-row-text">
                    <span className="kube-row-name">
                      {config.name}
                      {kube.active?.name === config.name && <span className="kube-row-badge">{t("ui.kube.in_use")}</span>}
                      {config.production && <span className="kube-row-badge production">{t("ui.kube.production")}</span>}
                    </span>
                    <span className="kube-row-path">{config.path}</span>
                  </span>
                  <button
                    type="button"
                    className={`iconbtn kube-production${config.production ? " on" : ""}`}
                    title={
                      config.production
                        ? t("ui.kube.production.on")
                        : t("ui.kube.production.off")
                    }
                    aria-label={t("ui.kube.production.aria", { name: config.name })}
                    aria-pressed={!!config.production}
                    onClick={() => kube.setProduction(config.name, !config.production)}
                  >
                    <ShieldAlert size={14} />
                  </button>
                  <button
                    type="button"
                    className="iconbtn"
                    title={t("ui.kube.remove", { name: config.name })}
                    aria-label={t("ui.kube.remove", { name: config.name })}
                    onClick={() => kube.remove(config.name)}
                  >
                    <Trash2 size={14} />
                  </button>
                </li>
              ))}
            </ul>
          )}

          <form
            className="kube-add"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              add();
            }}
          >
            <div className="modal-field">
              <label htmlFor="kube-path">{t("ui.kube.file")}</label>
              <div className="kube-path">
                <input
                  id="kube-path"
                  type="text"
                  value={path}
                  placeholder="~/.kube/config"
                  onChange={(e) => setPath(e.target.value)}
                />
                <button type="button" className="btn btn-ghost" onClick={browse}>
                  <FolderOpen size={13} />
                  {t("ui.kube.browse")}
                </button>
              </div>
            </div>
            <div className="modal-field">
              <label htmlFor="kube-name">{t("ui.kube.name")}</label>
              <input
                id="kube-name"
                type="text"
                value={name}
                placeholder="prod"
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            {kube.error && <p className="modal-note settings-hint settings-error">{kube.error}</p>}
            <div className="kube-actions">
              <button type="submit" className="btn btn-primary" disabled={!name.trim() || !path.trim()}>
                {t("ui.kube.add")}
              </button>
            </div>
          </form>
        </>
      )}

      {view === "runbooks" && (
        <>
          <p className="modal-note kube-intro">
            {t("ui.kube.runbooks.intro", { dir: dir || "~/.kibo/runbooks/kubernetes" })}
          </p>
          {runbooksError && <p className="modal-note settings-hint settings-error">{runbooksError}</p>}
          <ul className="kube-list">
            {runbooks.map((runbook) => (
              <li key={runbook.name} className="kube-runbook">
                <button
                  type="button"
                  className="kube-row kube-runbook-head"
                  aria-expanded={reading === runbook.name}
                  title={t("ui.kube.read")}
                  onClick={() => setReading(reading === runbook.name ? null : runbook.name)}
                >
                  <BookOpen size={14} className="kube-row-icon" />
                  <span className="kube-row-text">
                    <span className="kube-row-name">
                      {runbook.name}
                      {runbook.own && <span className="kube-row-badge">{t("ui.kube.yours")}</span>}
                    </span>
                    <span className="kube-row-path">{runbook.when}</span>
                  </span>
                  <ChevronRight size={13} className={`kube-runbook-chev${reading === runbook.name ? " open" : ""}`} />
                </button>
                {reading === runbook.name && (
                  <div className="kube-runbook-text">
                    <Markdown text={runbook.text} streaming={false} />
                  </div>
                )}
              </li>
            ))}
          </ul>
        </>
      )}

      {view === "changes" && (
        <>
          <p className="modal-note kube-intro">
            {t("ui.kube.changes.intro")}
          </p>
          {changes.length === 0 ? (
            <p className="modal-note">{t("ui.kube.changes.none")}</p>
          ) : (
            <ul className="kube-list">
              {changes.map((change) => (
                <li key={change.id} className="kube-row">
                  <History size={14} className="kube-row-icon" />
                  <span className="kube-row-text">
                    <span className="kube-row-name">
                      {change.kind}/{change.name} · {change.summary}
                      {change.undoes && <span className="kube-row-badge">{t("ui.kube.undo_of", { id: change.undoes })}</span>}
                      {change.error && <span className="kube-row-badge">{t("ui.kube.refused")}</span>}
                    </span>
                    <span className="kube-row-path">
                      {change.id} · {change.context} · {change.namespace} · {new Date(change.at).toLocaleString(locale())}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </>
  );
}

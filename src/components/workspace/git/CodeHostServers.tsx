import { useState } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { Modal } from "../../ui/Modal";
import { CodeHostConnect } from "./CodeHostConnect";
import { t, useT, type PluralBase } from "../../../lib/ui/i18n";
import { useCodeHosts } from "../../../hooks/workspace/useCodeHosts";
import { certificateCount } from "../../../lib/settings/providerForm";
import type { CodeHostServer } from "../../../lib/workspace/pullRequests";
import "./CodeHostServers.css";

const NEW: CodeHostServer = { id: "", baseUrl: "", hosts: [], trustedCertPem: null, tokenSet: false };

/**
 * The Bitbucket servers, in Settings → Bitbucket: the servers the pull request
 * under the branch is read from, each
 * with its address, the hosts learnt from its clone links, its certificate and
 * whether a token is kept. The token goes in and never comes back.
 */
export function CodeHostServers() {
  useT();
  const { servers, error, save, remove, detect, fetchCert } = useCodeHosts();
  const [editing, setEditing] = useState<CodeHostServer | null>(null);
  const [deleting, setDeleting] = useState<CodeHostServer | null>(null);

  return (
    <section className="code-hosts-section" aria-label={t("ui.host.servers")}>
      <h3 className="code-hosts-title">{t("ui.host.servers")}</h3>
      <p className="code-hosts-intro">{t("ui.host.intro")}</p>
      {error && <p className="code-hosts-error">{error}</p>}
      <ul className="code-hosts">
        {servers.map((server) => {
          const certs = certificateCount(server.trustedCertPem ?? "");
          return (
            <li key={server.id} className="code-host">
              <div className="code-host-text">
                <span className="code-host-url">{server.baseUrl}</span>
                <span className="code-host-meta">
                  {[
                    server.tokenSet ? t("ui.host.token_kept") : t("ui.host.no_token"),
                    server.hosts.length > 0 && t("ui.host.also", { hosts: server.hosts.join(", ") }),
                    certs > 0 && t("ui.host.certificates" as PluralBase, { count: certs }),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </div>
              <button type="button" className="code-host-icon" aria-label={t("ui.host.edit", { url: server.baseUrl })} onClick={() => setEditing(server)}>
                <Pencil size={12} />
              </button>
              <button type="button" className="code-host-icon" aria-label={t("ui.host.delete", { url: server.baseUrl })} onClick={() => setDeleting(server)}>
                <Trash2 size={12} />
              </button>
            </li>
          );
        })}
        {servers.length === 0 && <li className="code-host-empty">{t("ui.host.empty")}</li>}
      </ul>
      <button type="button" className="btn btn-ghost" onClick={() => setEditing(NEW)}>
        <Plus size={12} /> {t("ui.host.add")}
      </button>

      <CodeHostConnect
        open={editing !== null}
        server={editing ?? NEW}
        forFolder={false}
        onClose={() => setEditing(null)}
        onSave={save}
        onDetect={detect}
        onFetch={fetchCert}
      />
      <Modal
        title={t("ui.host.delete.title")}
        open={deleting !== null}
        onClose={() => setDeleting(null)}
        footer={
          <>
            <button type="button" className="btn btn-ghost" onClick={() => setDeleting(null)}>
              {t("ui.common.cancel")}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                if (deleting) void remove(deleting.id);
                setDeleting(null);
              }}
            >
              {t("ui.common.delete")}
            </button>
          </>
        }
      >
        <p className="modal-note">
          {t("ui.host.delete.confirm", { url: deleting?.baseUrl ?? "" })}
        </p>
      </Modal>
    </section>
  );
}

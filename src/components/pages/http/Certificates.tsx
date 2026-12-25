import { useRef, useState } from "react";
import { errorText, t, useT, type MessageKey, type PluralBase } from "../../../lib/ui/i18n";
import {
  ClipboardPaste,
  Download,
  FileUp,
  Loader2,
  Plus,
  ShieldAlert,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { InfoTip } from "../../ui/InfoTip";
import { useHttpCerts } from "../../../hooks/pages/http/useHttpCerts";
import { pemFromBytes } from "../../../lib/settings/providerForm";
// The handshake's answer: the same shape the Bitbucket form's button shows (`ui.host.*`).
import type { FetchedCert } from "../../../lib/workspace/pullRequests";
import {
  SECRET_MASK,
  type EnvVariable,
  type Environment,
} from "../../../lib/pages/http/httpClient";

/** A variable in the form; `kept` while a secret's value is sealed behind its empty field. */
export type Row = EnvVariable & { kept?: boolean; shown?: boolean; revealed?: string };
export type Draft = Omit<Environment, "variables"> & { variables: Row[] };

/**
 * What the form saves: a sealed value left empty, or as the eye read it, goes back as
 * the mask, which keeps it — so a secret only looked at is not a change.
 */
export const toSave = (d: Draft): Environment => ({
  ...d,
  variables: d.variables.map(({ kept, shown: _, revealed, ...v }) => (kept && (v.value === "" || v.value === revealed) ? { ...v, value: SECRET_MASK } : v)),
});

/** The rows as the form opens them: a saved secret's field empty, `kept` behind it. */
export const opened = (e: Environment): Draft => ({
  ...e,
  variables: e.variables.map((v): Row => (v.secret && v.value === SECRET_MASK ? { ...v, value: "", kept: true } : v)),
});

/**
 * The form's rows after the backend changed under it — a script's `pm.environment.set`, a save:
 * a row the user has not touched since `was` is as `now` has it, one the backend added
 * comes in, and what the user typed stays.
 */
export const rebased = (draft: Draft, was: Draft, now: Draft): Draft => {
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

export const AGENT_ACCESS: { value: string; label: MessageKey; hint: MessageKey }[] = [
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
export function Certificates({ environment, address, onSaid }: { environment: string; address: string; onSaid: (said: { error: boolean; text: string }) => void }) {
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
export function hostOfAddress(address: string): string {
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
export function TakeCertificate({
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
export function AddCertificate({ environment, address }: { environment: string; address: string }) {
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


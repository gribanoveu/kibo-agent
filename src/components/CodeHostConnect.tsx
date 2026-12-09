import { useEffect, useRef, useState } from "react";
import { Loader2, ShieldAlert } from "lucide-react";
import { Modal } from "./Modal";
import { Certificate } from "./Certificate";
import { InfoTip } from "./InfoTip";
import { CopyAction } from "./CopyAction";
import type { CodeHostServer, FetchedCert } from "../lib/pullRequests";
import "./CodeHostConnect.css";
import { errorText, t, useT, type PluralBase } from "../lib/i18n";

type Props = {
  open: boolean;
  /** The server edited, or a new one filled from the folder's remote (`id` empty). */
  server: CodeHostServer;
  /** From the strip: the open folder's repository is proven to be on the server before it is kept. */
  forFolder: boolean;
  onClose: () => void;
  /** `token` of `null` keeps the saved one. */
  onSave: (server: CodeHostServer, token: string | null) => Promise<unknown>;
  /** What the address answers as, asked without a token. */
  onDetect: (server: CodeHostServer) => Promise<string>;
  /** The certificate the address presents, taken without a token (BB-10). */
  onFetch: (baseUrl: string) => Promise<FetchedCert>;
};

const NEW_HOST = /^(https?:\/\/)?([^/]+)/;

/** The host of what is typed, for the block's heading; the text itself when it is not an address yet. */
const hostOf = (url: string) => url.trim().match(NEW_HOST)?.[2] ?? url.trim();

/**
 * Adds or edits a Bitbucket Data Center server: its address, the certificate
 * it is trusted by (before Check, which goes through it), and an HTTP access
 * token. Check asks the address what it is, without the token.
 */
export function CodeHostConnect({ open, server, forFolder, onClose, onSave, onDetect, onFetch }: Props) {
  useT();
  const [baseUrl, setBaseUrl] = useState(server.baseUrl);
  const [cert, setCert] = useState(server.trustedCertPem ?? "");
  const [token, setToken] = useState("");
  const [detected, setDetected] = useState<{ ok: boolean; text: string } | null>(null);
  const [fetched, setFetched] = useState<FetchedCert | null>(null);
  const [busy, setBusy] = useState<"check" | "save" | "fetch" | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The address the answer being awaited was asked about. The field stays
  // editable while a check or a handshake runs, and an answer about another
  // host is not this one's — a certificate least of all: taking it would trust
  // one host's key for another's.
  const asked = useRef<string | null>(null);

  // A form opened again starts from the server it is opened for.
  useEffect(() => {
    if (!open) return;
    setBaseUrl(server.baseUrl);
    setCert(server.trustedCertPem ?? "");
    setToken("");
    setDetected(null);
    setFetched(null);
    setError(null);
    asked.current = null;
    // Only on opening: a parent's new object for the same server must not wipe what is being typed.
  }, [open]);

  const draft = (): CodeHostServer => ({ ...server, baseUrl: baseUrl.trim(), trustedCertPem: cert.trim() ? cert : null });

  const check = async () => {
    const address = baseUrl.trim();
    asked.current = address;
    setBusy("check");
    setFetched(null);
    try {
      const text = await onDetect(draft());
      if (asked.current === address) setDetected({ ok: true, text });
    } catch (e) {
      if (asked.current === address) setDetected({ ok: false, text: errorText(e) });
    } finally {
      setBusy(null);
    }
  };

  const fetch = async () => {
    const address = baseUrl.trim();
    asked.current = address;
    setBusy("fetch");
    try {
      const certificate = await onFetch(address);
      // The address was edited while the handshake ran: this certificate is not
      // the one the field now names.
      if (asked.current !== address) return;
      setFetched(certificate);
      setError(null);
    } catch (e) {
      if (asked.current === address) setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  const save = async () => {
    setBusy("save");
    try {
      await onSave(draft(), token.trim() ? token : null);
      onClose();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  const tokenNeeded = !server.tokenSet && !token.trim();
  return (
    <Modal
      title={server.id ? t("ui.host.edit.title") : t("ui.host.connect")}
      open={open}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            {t("ui.common.cancel")}
          </button>
          <button type="button" className="btn btn-primary" disabled={!baseUrl.trim() || tokenNeeded || busy !== null} onClick={save}>
            {busy === "save" && <Loader2 className="code-host-spin" size={12} />}
            {forFolder ? t("ui.host.connect.do") : t("ui.host.save")}
          </button>
        </>
      }
    >
      <div className="modal-field code-host-field">
        <label htmlFor="code-host-url">{t("ui.host.address")}</label>
        <div className="code-host-row">
          <input
            id="code-host-url"
            value={baseUrl}
            placeholder="https://bitbucket.example.com"
            spellCheck={false}
            onChange={(e) => {
              setBaseUrl(e.target.value);
              setDetected(null);
              // A certificate belongs to the address it was fetched from: left
              // here, it could be accepted for another host. An answer still on
              // its way is dropped the same way, by no longer being awaited for
              // this text.
              setFetched(null);
              asked.current = null;
            }}
          />
          <button type="button" className="btn btn-ghost" disabled={!baseUrl.trim() || busy !== null} onClick={check}>
            {busy === "check" && <Loader2 className="code-host-spin" size={12} />}
            {t("ui.host.check")}
          </button>
        </div>
        {detected && (
          <p className={`modal-note${detected.ok ? " code-host-ok" : " code-host-error"}`} title={detected.text}>
            {/* The refusal names the Catalog panel the user is already in, and rustls'
                own words; the short line is what they need, the whole text a hover away. */}
            {!detected.ok && detected.text.includes("certificate is not trusted")
              ? t("ui.host.untrusted")
              : detected.text}
          </p>
        )}
        {/* Only where Check failed: a certificate is what a refused handshake is about. */}
        {detected && !detected.ok && !fetched && (
          <button type="button" className="btn btn-ghost" disabled={busy !== null} onClick={fetch}>
            {busy === "fetch" && <Loader2 className="code-host-spin" size={12} />}
            {t("ui.host.fetch_cert")}
          </button>
        )}
        {fetched && (
          <div className="code-host-fetched">
            <h4 className="code-host-fetched-title">{t("ui.host.cert_from", { host: hostOf(baseUrl) })}</h4>
            <dl className="code-host-facts">
              <dt>{t("ui.host.issued_to")}</dt>
              <dd>{fetched.subject}</dd>
              <dt>{t("ui.host.issued_by")}</dt>
              <dd>
                {fetched.issuer}
                {fetched.selfSigned && <span className="code-host-badge">{t("ui.host.self_signed")}</span>}
              </dd>
              <dt>{t("ui.host.valid_until")}</dt>
              <dd className={fetched.expired || fetched.notYetValid ? "code-host-error" : undefined}>
                {fetched.validUntil}
                {fetched.expired && t("ui.host.expired")}
                {fetched.notYetValid && t("ui.host.not_yet")}
                
              </dd>
              <dt>SHA-256</dt>
              <dd className="code-host-fingerprint">
                <code>{fetched.fingerprint}</code>
                <CopyAction text={fetched.fingerprint} />
              </dd>
            </dl>
            <p
              className="modal-note code-host-caution"
              title="openssl s_client -showcerts -connect host:443"
            >
              <ShieldAlert size={14} /> {t("ui.host.caution")}
              {fetched.chain > 1 &&
                (fetched.selfSigned
                  ? t("ui.host.chain_root" as PluralBase, { count: fetched.chain })
                  : t("ui.host.chain_last" as PluralBase, { count: fetched.chain }))}
            </p>
            <div className="code-host-fetched-actions">
              <button type="button" className="btn btn-ghost" onClick={() => setFetched(null)}>
                {t("ui.host.discard")}
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  // Into the field, not into the saved server: Check and Save are still the user's.
                  setCert(fetched.pem);
                  setFetched(null);
                  setDetected(null);
                }}
              >
                {t("ui.host.use_cert")}
              </button>
            </div>
          </div>
        )}
      </div>

      <Certificate pem={cert} onChange={setCert} />

      <div className="modal-field code-host-field code-host-token">
        {/* The sentence about where the token goes is what a reader wants once and
            then knows: an icon beside the label, not a paragraph under the field. */}
        <div className="code-host-field-head">
          <label htmlFor="code-host-token">{t("ui.host.token")}</label>
          <InfoTip
            below
            text={`${t("ui.host.token_note")}${forFolder ? t("ui.host.token_note_folder") : ""}`}
          />
        </div>
        <input
          id="code-host-token"
          type="password"
          value={token}
          placeholder={server.tokenSet ? t("ui.host.token_kept_hint") : t("ui.host.token_hint")}
          autoComplete="off"
          onChange={(e) => setToken(e.target.value)}
        />
      </div>
      {error && <p className="modal-note code-host-error">{error}</p>}
    </Modal>
  );
}

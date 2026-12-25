import { useEffect, useRef, useState } from "react";
import { errorText, t, useT } from "../../../lib/ui/i18n";
import {
  Bot,
  Download,
  Eye,
  EyeOff,
  Lock,
  LockOpen,
  Plus,
  Trash2,
} from "lucide-react";
import { Dropdown } from "../../ui/Dropdown";
import { InfoTip } from "../../ui/InfoTip";
import {
  type AgentAccess,
  SECRET_MASK,
  type Environment,
} from "../../../lib/pages/http/httpClient";
import { toSave, opened, rebased, AGENT_ACCESS, Certificates } from "./Certificates";
import type { Row, Draft } from "./Certificates";

export function EnvironmentForm({
  environment,
  onSave,
  onReveal,
  onExport,
  onDelete,
}: {
  environment: Environment;
  onSave: (e: Environment) => Promise<void>;
  /** A saved secret's value, by its name — asked for by the eye button only. */
  onReveal: (key: string) => Promise<string>;
  onExport: () => Promise<boolean>;
  onDelete: () => void;
}) {
  useT();
  // A saved secret's field starts empty — typing replaces it — never `•••` to type after. `kept` says
  // a sealed value is behind the row: left empty, it goes back as the mask, which keeps the value —
  // and is refused when the row was renamed away from it, rather than saved empty.
  const [draft, setDraft] = useState<Draft>(() => opened(environment));
  const [said, setSaid] = useState<{ error: boolean; text: string } | null>(null);
  // What was last sent, as text: a field left with nothing changed saves nothing.
  const sent = useRef(JSON.stringify(toSave(draft)));
  // The environment as the backend last said. A save is the whole of it, so what a script
  // wrote since the form opened is taken in — or the next save would write over it.
  const base = useRef(environment);
  useEffect(() => {
    const was = base.current;
    if (was === environment) return;
    base.current = environment;
    setDraft((d) => rebased(d, opened(was), opened(environment)));
    sent.current = JSON.stringify(toSave(opened(environment)));
  }, [environment]);
  const put = (i: number, patch: Partial<Row>) => setDraft((d) => ({ ...d, variables: d.variables.map((v, j) => (j === i ? { ...v, ...patch } : v)) }));
  // Only a secret saved under the name the row still has: its value is what the eye asks for.
  const sealed = new Set(environment.variables.filter((s) => s.secret).map((s) => s.key));
  const saved = (v: Row) => v.secret && sealed.has(v.key);
  const reveal = (i: number, v: Row) => {
    if (v.shown) return put(i, { shown: false });
    if (v.value !== "") return put(i, { shown: true });
    // By the name, not the index: a row removed while the value is read moves the rest up,
    // and the value must not land in another — or in one the user has typed into meanwhile.
    const key = v.key;
    onReveal(key).then(
      (value) =>
        setDraft((d) => ({ ...d, variables: d.variables.map((r) => (r.secret && key === r.key && r.value === "" ? { ...r, value, shown: true, revealed: value } : r)) })),
      (e) => setSaid({ error: true, text: t("ui.http.secret_not_read", { reason: errorText(e) }) }),
    );
  };
  // Saved as a field is left, a switch is flipped, a row goes — and as the form closes. No Save button.
  const save = (from: Draft = draft) => {
    const next = toSave(from);
    const text = JSON.stringify(next);
    if (text === sent.current) return;
    sent.current = text;
    const typed = new Map(next.variables.filter((v) => v.secret && v.value !== SECRET_MASK).map((v) => [v.key, v.value]));
    onSave(next).then(
      () => {
        setSaid({ error: false, text: t("ui.http.saved") });
        // A secret just typed is sealed now: its field empties, as a saved one's is — unless the eye
        // shows it, or something else has been typed there since.
        setDraft((d) => ({
          ...d,
          variables: d.variables.map((v) => (v.secret && !v.shown && v.value !== "" && typed.get(v.key) === v.value ? { ...v, value: "", kept: true } : v)),
        }));
      },
      (e) => {
        sent.current = "";
        setSaid({ error: true, text: errorText(e) });
      },
    );
  };
  const change = (next: Draft) => {
    setDraft(next);
    save(next);
  };
  const flip = (i: number, patch: Partial<Row>) => change({ ...draft, variables: draft.variables.map((v, j) => (j === i ? { ...v, ...patch } : v)) });
  // The draft as it is now, for a flip that waits on the backend: a value read does not land in
  // a field typed into meanwhile, nor carry the rest of the form back.
  const now = useRef(draft);
  now.current = draft;
  const latest = useRef(save);
  latest.current = save;
  /**
   * The lock, on and off. On, a row with nothing in its field is sealed — what it holds is behind
   * the mask. Off, the row is a plain one: a sealed value is read back first, so the field shows
   * what the lock hid and what is saved is the value itself — a mask left in an unmarked row would
   * be kept by nothing, and the backend would refuse it.
   */
  const lock = (i: number, v: Row) => {
    if (!v.secret) return flip(i, { secret: true, shown: false });
    if (v.value !== "") return flip(i, { secret: false, shown: false, kept: false });
    const key = v.key;
    onReveal(key).then(
      (value) => {
        const d = now.current;
        change({ ...d, variables: d.variables.map((r) => (r.secret && r.value === "" && key === r.key ? { ...r, secret: false, shown: false, kept: false, value, revealed: value } : r)) });
      },
      (e) => setSaid({ error: true, text: t("ui.http.secret_not_read", { reason: errorText(e) }) }),
    );
  };
  useEffect(() => () => latest.current(), []);
  return (
    <div className="http-form http-env" onBlur={() => save()}>
      <label className="http-field-row">
        <span className="http-label">{t("ui.http.name")}</span>
        <input className="http-input" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
      </label>

      <div className="http-env-head http-env-divider">
        <span className="http-label">{t("ui.http.variables")}</span>
        <InfoTip text={t("ui.http.environment_saved")} />
      </div>

      <table className="http-pairs">
        <thead>
          <tr>
            <th aria-label="On" />
            <th>{t("ui.http.variable")}</th>
            <th>{t("ui.http.value")}</th>
            <th aria-label={t("ui.http.secret")} />
            <th aria-label={t("ui.http.remove")} />
          </tr>
        </thead>
        <tbody>
          {draft.variables.map((v, i) => (
            <tr key={i} className={v.enabled ? "" : "off"}>
              <td>
                <input type="checkbox" aria-label={t("ui.http.use_named", { name: v.key })} checked={v.enabled} onChange={(e) => flip(i, { enabled: e.target.checked })} />
              </td>
              <td>
                <input className="http-mono" aria-label={t("ui.http.variable")} spellCheck={false} value={v.key} onChange={(e) => put(i, { key: e.target.value })} />
              </td>
              <td>
                <input
                  className="http-mono"
                  aria-label={t("ui.http.value")}
                  spellCheck={false}
                  type={v.secret && !v.shown ? "password" : "text"}
                  value={v.value}
                  placeholder={v.secret && v.kept ? t("ui.http.masked_saved", { mask: SECRET_MASK }) : ""}
                  onChange={(e) => put(i, { value: e.target.value })}
                />
              </td>
              <td className="http-env-secret">
                {(saved(v) || (v.secret && v.value !== "")) && (
                  <button
                    type="button"
                    className="http-icon-button"
                    title={v.shown ? t("ui.http.hide_value") : t("ui.http.show_value")}
                    aria-label={v.shown ? t("ui.http.hide_named", { name: v.key }) : t("ui.http.show_named", { name: v.key })}
                    aria-pressed={!!v.shown}
                    onClick={() => reveal(i, v)}
                  >
                    {v.shown ? <EyeOff size={13} /> : <Eye size={13} />}
                  </button>
                )}
                <button
                  type="button"
                  className={`http-icon-button${v.secret ? " on" : ""}`}
                  title={v.secret ? t("ui.http.secret_why") : t("ui.http.make_secret")}
                  aria-label={v.secret ? t("ui.http.is_secret", { name: v.key }) : t("ui.http.make_named_secret", { name: v.key })}
                  aria-pressed={v.secret}
                  onClick={() => lock(i, v)}
                >
                  {v.secret ? <Lock size={13} /> : <LockOpen size={13} />}
                </button>
              </td>
              <td>
                <button
                  type="button"
                  className="http-icon-button"
                  title={t("ui.http.remove")}
                  aria-label={t("ui.http.remove_named", { name: v.key })}
                  onClick={() => change({ ...draft, variables: draft.variables.filter((_, j) => j !== i) })}
                >
                  <Trash2 size={13} />
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <button type="button" className="http-bar-button" onClick={() => setDraft({ ...draft, variables: [...draft.variables, { key: "", value: "", secret: false, enabled: true }] })}>
        <Plus size={13} />
        {t("ui.http.variable")}
      </button>

      <div className="http-field-row http-agent-row http-env-divider">
        <span className="http-env-head">
          <span className="http-label">
            <Bot size={13} /> {t("ui.http.agent_access")}
          </span>
          <InfoTip text={t("ui.http.agent_access_why")} />
        </span>
        <Dropdown
          below
          right
          label={t(AGENT_ACCESS.find((a) => a.value === (draft.agent ?? "off"))?.label ?? "ui.http.access_off")}
          options={AGENT_ACCESS.map((a) => ({ value: a.value, label: t(a.label), hint: t(a.hint) }))}
          value={draft.agent ?? "off"}
          onPick={(agent) => change({ ...draft, agent: agent as AgentAccess })}
        />
      </div>

      <Certificates
        environment={environment.id}
        address={draft.variables.find((v) => v.key.toLowerCase() === "baseurl" && v.enabled && !v.secret)?.value ?? ""}
        onSaid={setSaid}
      />

      <div className="http-actions http-env-divider">
        <button
          type="button"
          className="http-bar-button"
          title={t("ui.http.export_environment_why")}
          onClick={() => onExport().catch((e) => setSaid({ error: true, text: t("ui.http.not_exported", { reason: errorText(e) }) }))}
        >
          <Download size={13} />
          {t("ui.http.export")}
        </button>
        <button type="button" className="http-bar-button" onClick={onDelete}>
          <Trash2 size={13} />
          {t("ui.http.delete")}
        </button>
        <span className="http-spacer" />
        {said && <span className={said.error ? "http-error" : "http-quiet"}>{said.text}</span>}
      </div>
    </div>
  );
}

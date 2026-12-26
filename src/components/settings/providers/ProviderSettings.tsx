import { useEffect, useState } from "react";
import { Check, Circle, CircleDot, Plus, RefreshCw, Search, X } from "lucide-react";
import { DEFAULT_CONTEXT_LIMIT, type KeyStore, type LlmSettings, type ProviderConfig, type ProviderKind } from "../../../lib/settings/settings";
import { EFFORTS, filterBy, filterModels, freeName } from "../../../lib/settings/providerForm";
import { Certificate } from "./Certificate";
import { builtinSourceOf, defaultContextLimitOf, isBuiltIn, KNOWN_PROVIDERS, type BuiltinProvider } from "../../../lib/settings/builtinProviders";
import "./ProviderSettings.css";
import { InfoTip } from "../../ui/InfoTip";
import "../../ui/Segmented.css";
import { matches } from "../../../lib/shortcuts";
import { errorText, t, useT, type MessageKey } from "../../../lib/ui/i18n";

// The provider form. Segmented controls rather than the app's dropdown,
// because a popup menu is clipped by the modal's own overflow — the same
// reason the theme picker is segmented.

/** Past this many models the list gets a search box. */
const SEARCH_FROM = 8;

const BLANK = {
  id: "",
  kind: "openAiCompatible" as ProviderKind,
  baseUrl: "",
  modelsUrl: "",
  model: "",
  contextLimit: String(DEFAULT_CONTEXT_LIMIT),
  reasoningEffort: "",
  // "" is "not set": nothing is sent, and the model uses its own default.
  temperature: "",
  topP: "",
  cert: "",
  // Not drawn anywhere in the form: a provider the app carries brings the
  // headers its gateway wants, and a stored one keeps whatever it has.
  headers: {} as Record<string, string>,
  supportsImages: false,
};

type Draft = typeof BLANK;

const KINDS: [ProviderKind, MessageKey, string][] = [
  ["openAiCompatible", "ui.prov.kind.openai", "https://api.openai.com/v1"],
  ["anthropic", "ui.prov.kind.anthropic", "https://api.anthropic.com/v1"],
];

type Props = {
  settings: LlmSettings | null;
  busy: boolean;
  error: string | null;
  /**
   * Resolves to whether it was stored — the form says so rather than making it
   * a guess. `renamedFrom` is the id the form was opened on, when the user
   * typed another name for it.
   */
  onSave: (provider: ProviderConfig, apiKey: string | null, renamedFrom: string | null) => void | Promise<boolean>;
  onRemove: (id: string) => void;
  onSelect: (id: string) => void;
  /** Moves the key the API keys are sealed under between `~/.kibo` and the system keychain. */
  onKeyStore?: (store: KeyStore) => void;
  /** Asks the provider, as the form has it now, what it serves. */
  onProbe?: (provider: ProviderConfig, apiKey: string | null) => Promise<string[]>;
  /** What each provider was last seen to serve, by id. */
  served?: Record<string, string[]>;
};

/** A stored f32 comes back as 0.699999988; the form shows what was typed. */
const sampling = (value: number | null | undefined) =>
  value == null ? "" : String(Math.round(value * 100) / 100);

const fromConfig = (config: ProviderConfig): Draft => ({
  id: config.id,
  kind: config.kind ?? "openAiCompatible",
  baseUrl: config.baseUrl,
  modelsUrl: config.modelsUrl ?? "",
  model: config.model ?? "",
  contextLimit: String(config.contextLimit || defaultContextLimitOf(config)),
  reasoningEffort: config.reasoningEffort ?? "",
  temperature: sampling(config.temperature),
  topP: sampling(config.topP),
  cert: config.trustedCertPem ?? "",
  headers: config.requestHeaders ?? {},
  supportsImages: config.supportsImages ?? false,
});

export function ProviderSettings({
  settings,
  busy,
  error,
  onSave,
  onRemove,
  onSelect,
  onKeyStore,
  onProbe,
  served = {},
}: Props) {
  useT();
  const providers = settings?.providers ?? [];
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft>(BLANK);
  // `null` means the field was never touched, which is not the same as an
  // empty one: an empty one deletes the stored key.
  const [apiKey, setApiKey] = useState<string | null>(null);
  // Saving a key gives nothing back to look at — the field empties either way,
  // and a key that silently did not arrive is found out a turn later.
  const [saved, setSaved] = useState(false);
  // The last ask for a list, by the name it was asked under: a switch to
  // another provider must not show this one's spinner or refusal.
  const [listing, setListing] = useState<{ id: string; loading: boolean; error: string | null } | null>(null);

  // Follow the backend rather than remember a stale copy of it: a save that
  // renamed or removed a provider must not leave the form editing a ghost.
  useEffect(() => {
    if (!settings) return;
    const active = settings.activeProviderId ?? providers[0]?.id ?? null;
    setEditing(active);
    const chosen = providers.find((p) => p.id === active);
    setDraft(chosen ? fromConfig(chosen) : BLANK);
    setApiKey(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings]);

  const chosen = providers.find((p) => p.id === editing);
  const pick = (id: string | null) => {
    setEditing(id);
    setApiKey(null);
    setSaved(false);
    const next = providers.find((p) => p.id === id);
    setDraft(next ? fromConfig(next) : BLANK);
    if (id) onSelect(id);
  };

  const config = (): ProviderConfig => ({
    ...chosen,
    id: draft.id.trim(),
    kind: draft.kind,
    baseUrl: draft.baseUrl.trim(),
    // Blank is the default path, built from the base URL.
    modelsUrl: draft.modelsUrl.trim() || null,
    model: draft.model.trim() || null,
    // Blank, zero or a typo is "not set", which the backend reads as the
    // default window rather than as a window of nothing.
    contextLimit: Number.parseInt(draft.contextLimit, 10) || null,
    // Blank sends nothing and leaves the model's own default.
    reasoningEffort: draft.reasoningEffort.trim() || null,
    temperature: draft.temperature === "" ? null : Number(draft.temperature),
    topP: draft.topP === "" ? null : Number(draft.topP),
    trustedCertPem: draft.cert.trim() || null,
    // Carried through the draft rather than left on `chosen`: a provider the
    // app carries brings them, and a save must not drop them.
    requestHeaders: draft.headers,
    supportsImages: draft.supportsImages,
  });

  const save = async (e?: React.FormEvent) => {
    // The form is here for one reason: Enter. Every other box in this app
    // sends on Enter, and a settings box that quietly does nothing looks
    // exactly like a settings box that saved.
    e?.preventDefault();
    const ok = await onSave(config(), apiKey, chosen?.id ?? null);
    setSaved(ok !== false);
  };

  const edit = (next: Partial<Draft>) => {
    setDraft((prev) => ({ ...prev, ...next }));
    setSaved(false);
  };

  const models = served[draft.id.trim()] ?? null;
  const canList = !!onProbe && !!draft.id.trim() && !!draft.baseUrl.trim();
  // The form as it stands, unless told otherwise: the effect below runs
  // before a newly picked provider's values reach `draft`.
  const list = async (provider = config(), key = apiKey) => {
    if (!onProbe || !provider.id || !provider.baseUrl) return;
    const id = provider.id;
    setListing({ id, loading: true, error: null });
    try {
      await onProbe(provider, key);
      setListing({ id, loading: false, error: null });
    } catch (e) {
      setListing({ id, loading: false, error: errorText(e) });
    }
  };
  const status = listing?.id === draft.id.trim() ? listing : null;

  // A stored provider with a key is asked once when it is opened, so its
  // list is there without a click. Not a new one: its URL is half-typed.
  useEffect(() => {
    if (chosen?.hasApiKey && !served[chosen.id]) list(chosen, null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chosen?.id]);

  return (
    <div className="provider-settings">
      {providers.length > 0 && (
        <div className="provider-tabs" role="radiogroup" aria-label={t("ui.prov.group")}>
          {providers.map((provider) => (
            <button
              key={provider.id}
              type="button"
              role="radio"
              aria-checked={provider.id === editing}
              className={`provider-tab${provider.id === editing ? " active" : ""}`}
              // The active provider is where a new chat starts; an open chat
              // keeps its own (docs/64-chat-model.md).
              title={
                provider.id === settings?.activeProviderId
                  ? t("ui.prov.tab.active")
                  : t("ui.prov.tab.start")
              }
              onClick={() => pick(provider.id)}
            >
              {provider.id}
            </button>
          ))}
          <button
            type="button"
            className={`provider-tab provider-tab-add${editing === null ? " active" : ""}`}
            onClick={() => pick(null)}
            title={t("ui.prov.add")}
          >
            <Plus size={12} />
            {t("ui.prov.add.short")}
          </button>
        </div>
      )}

      <form
        onSubmit={save}
        // The checks are the backend's. A browser's own would block the
        // submit silently — a slider's step read as a mismatch did.
        noValidate
        // Enter in any of the boxes, stated rather than left to the browser's
        // implicit submission — which a webview can decline, and which is
        // indistinguishable from a settings panel that does not save.
        onKeyDown={(e) => {
          if (!matches(e, "accept") || !(e.target instanceof HTMLInputElement)) return;
          e.preventDefault();
          save();
        }}
      >
        {editing === null && (
          <section className="provider-card">
            <h4 className="provider-card-title">
              {t("ui.provider.known")}
              <span className="provider-count">{KNOWN_PROVIDERS.length}</span>
            </h4>
            <Catalog
              entries={KNOWN_PROVIDERS}
              baseUrl={draft.baseUrl.trim()}
              onPick={(entry) =>
                edit({
                  id: freeName(entry.id, providers.map((p) => p.id)),
                  kind: entry.kind,
                  baseUrl: entry.baseUrl,
                  // A provider the app carries comes with its gateway's
                  // certificate; a plain catalog one starts without, so a
                  // certificate belongs to the entry that brought it.
                  cert: entry.trustedCertPem ?? "",
                  // Same rule for the headers: they belong to the entry that
                  // brought them, not to the one picked before it.
                  headers: entry.requestHeaders ?? {},
                  // And for the window: AlfaGen's gateway carries 400k, the rest
                  // the app's default.
                  contextLimit: String(entry.contextLimit ?? DEFAULT_CONTEXT_LIMIT),
                })
              }
            />
          </section>
        )}

        <section className="provider-card">
          <h4 className="provider-card-title">{t("ui.prov.connection")}</h4>
          <div className="modal-field">
            <label>{t("ui.prov.name")}</label>
            <input type="text" value={draft.id} placeholder="openai" onChange={(e) => edit({ id: e.target.value })} />
          </div>
          <div className="modal-field">
            <label>{t("ui.prov.protocol")}</label>
            <div className="segmented" role="radiogroup" aria-label={t("ui.prov.protocol")}>
              {KINDS.map(([kind, label]) => (
                <button
                  key={kind}
                  type="button"
                  role="radio"
                  aria-checked={draft.kind === kind}
                  className={`segment${draft.kind === kind ? " active" : ""}`}
                  onClick={() => edit({ kind })}
                >
                  {t(label)}
                </button>
              ))}
            </div>
          </div>
          <div className="modal-field">
            <label>{t("ui.prov.base_url")}</label>
            <input
              type="text"
              value={draft.baseUrl}
              placeholder={KINDS.find(([kind]) => kind === draft.kind)?.[2]}
              onChange={(e) => edit({ baseUrl: e.target.value })}
            />
          </div>
          <div className="modal-field">
            <label>{t("ui.prov.models_url")}</label>
            <input
              type="text"
              value={draft.modelsUrl}
              // The path it takes when left blank, spelled out: that is what
              // someone correcting it starts from.
              placeholder={
                draft.baseUrl.trim()
                  ? `${draft.baseUrl.trim().replace(/\/+$/, "")}/models`
                  : t("ui.prov.models_url.hint")
              }
              onChange={(e) => edit({ modelsUrl: e.target.value })}
            />
          </div>
          <div className="modal-field">
            <label>
              {t("ui.prov.key")}
              <InfoTip below text={keyStoreText(t, settings?.keyStore ?? "file")} />
            </label>
            <input
              type="password"
              value={apiKey ?? ""}
              placeholder={chosen?.hasApiKey ? t("ui.prov.key.stored") : t("ui.prov.key.none")}
              onChange={(e) => {
                setApiKey(e.target.value);
                setSaved(false);
              }}
              // A key typed and left is stored at once, with the provider it
              // belongs to: the list refresh and the composer's model menu both
              // need it, and a Save not yet pressed is not something to fail on.
              // Not a cleared field — that deletes the stored key, and only Save
              // should do it.
              onBlur={() => {
                if (apiKey?.trim() && draft.id.trim() && draft.baseUrl.trim()) save();
              }}
            />
          </div>
          {settings?.keyError && <p className="modal-note provider-error">{settings.keyError}</p>}
          <KeyStorage store={settings?.keyStore ?? "file"} busy={busy} onMove={onKeyStore} />
        </section>

        <section className="provider-card">
          <div className="provider-card-head">
            <h4 className="provider-card-title">
              {t("ui.prov.models")}
              {models && models.length > 0 && <span className="provider-count">{models.length}</span>}
            </h4>
            <button
              type="button"
              className="btn btn-ghost provider-refresh"
              disabled={!canList || status?.loading}
              onClick={() => list()}
              title={canList ? t("ui.prov.list") : t("ui.prov.list.blocked")}
            >
              <RefreshCw size={12} className={status?.loading ? "spinning" : undefined} />
              {models ? t("ui.prov.refresh") : t("ui.prov.load_list")}
            </button>
          </div>
          {status?.error && <p className="modal-note provider-error">{status.error}</p>}
          {models && models.length > 0 ? (
            <ModelList models={models} current={draft.model.trim()} onPick={(model) => edit({ model })} />
          ) : (
            <div className="modal-field">
              <label>{t("ui.prov.model")}</label>
              <input
                type="text"
                value={draft.model}
                placeholder={t("ui.prov.model.auto")}
                onChange={(e) => edit({ model: e.target.value })}
              />
            </div>
          )}
          <div className="modal-field">
            <label>
              {t("ui.prov.images")}
              <InfoTip below text={t("ui.prov.images.note")} />
            </label>
            <div className="segmented" role="radiogroup" aria-label={t("ui.prov.images")}>
              {([
                [false, t("ui.prov.images.text")],
                [true, t("ui.prov.images.both")],
              ] as const).map(([value, label]) => (
                <button
                  key={label}
                  type="button"
                  role="radio"
                  aria-checked={draft.supportsImages === value}
                  className={`segment${draft.supportsImages === value ? " active" : ""}`}
                  onClick={() => edit({ supportsImages: value })}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        </section>

        <section className="provider-card">
          <h4 className="provider-card-title">{t("ui.prov.generation")}</h4>
          <Slider
            label={t("ui.prov.temperature")}
            value={draft.temperature}
            max={2}
            onChange={(temperature) => edit({ temperature })}
          />
          <Slider label={t("ui.prov.top_p")} value={draft.topP} max={1} onChange={(topP) => edit({ topP })} />
          {draft.kind === "anthropic" && draft.temperature !== "" && draft.topP !== "" && (
            <p className="modal-note settings-hint provider-warn">
              {t("ui.prov.both_warn")}
            </p>
          )}
          <div className="modal-field">
            <label>{t("ui.prov.effort")}</label>
            <div className="segmented" role="radiogroup" aria-label={t("ui.prov.effort")}>
              {EFFORTS.map(({ value, label }) => (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={draft.reasoningEffort.trim() === value}
                  className={`segment${draft.reasoningEffort.trim() === value ? " active" : ""}`}
                  onClick={() => edit({ reasoningEffort: value })}
                >
                  {t(label)}
                </button>
              ))}
            </div>
            <div className="provider-effort-custom">
              <span>{t("ui.prov.effort.custom")}</span>
              <input
                type="text"
                value={draft.reasoningEffort}
                placeholder={
                  draft.kind === "anthropic" ? t("ui.prov.effort.anthropic_hint") : t("ui.prov.effort.hint")
                }
                onChange={(e) => edit({ reasoningEffort: e.target.value })}
              />
            </div>
          </div>
          <div className="modal-field">
            <label>
              {t("ui.prov.context")}
              <InfoTip below text={t("ui.prov.context.note")} />
            </label>
            <input
              type="text"
              inputMode="numeric"
              value={draft.contextLimit}
              placeholder={t("ui.prov.context.tokens", { limit: defaultContextLimitOf({ id: draft.id.trim(), baseUrl: draft.baseUrl.trim() }) })}
              onChange={(e) => edit({ contextLimit: e.target.value.replace(/\D/g, "") })}
            />
          </div>
        </section>

        <Certificate
          pem={draft.cert}
          source={builtinSourceOf(draft.cert)?.name}
          onChange={(cert) => edit({ cert })}
        />

        <div className="provider-foot">
          <button className="btn btn-primary" type="submit" disabled={busy}>
            {t("ui.prov.save")}
          </button>
          {chosen && (
            <button
              className="btn btn-ghost provider-remove"
              type="button"
              disabled={busy}
              onClick={() => onRemove(chosen.id)}
            >
              {t("ui.prov.remove")}
            </button>
          )}
          {error && <span className="modal-note provider-error">{error}</span>}
          {saved && !error && (
            <span className="modal-note provider-saved">
              <Check size={12} />
              {t("ui.prov.saved")}
            </span>
          )}
        </div>
      </form>
    </div>
  );
}

/**
 * Where the keys are kept, and the offer to move them into the keychain.
 * Opt-in: the keychain asks the user for access, which on a first launch reads
 * as distrust — and after every update, for an ad-hoc signed build.
 */
/** The note beside the key: how the keys are kept, said once, in the tip. */
function keyStoreText(t: typeof import("../../../lib/ui/i18n").t, store: KeyStore): string {
  return store === "keychain" ? t("ui.prov.keys.keychain") : t("ui.prov.keys.file");
}

function KeyStorage({
  store,
  busy,
  onMove,
}: {
  store: KeyStore;
  busy: boolean;
  onMove?: (store: KeyStore) => void;
}) {
  const inKeychain = store === "keychain";
  return (
    <div className="provider-key-store">
      {onMove && (
        <button
          type="button"
          className="btn btn-ghost"
          disabled={busy}
          title={inKeychain ? undefined : t("ui.prov.keys.ask")}
          onClick={() => onMove(inKeychain ? "file" : "keychain")}
        >
          {inKeychain ? t("ui.prov.keys.to_file") : t("ui.prov.keys.to_keychain")}
        </button>
      )}
    </div>
  );
}

/**
 * The model new chats start with. "Auto" leaves it to the provider's first;
 * a name the list does not have can still be typed into the search. An open
 * chat keeps the model it was begun on — this pick is for the next new chat.
 */
function ModelList({
  models,
  current,
  onPick,
}: {
  models: string[];
  current: string;
  onPick: (model: string) => void;
}) {
  const [query, setQuery] = useState("");
  const shown = filterModels(models, query);
  const typed = query.trim();
  // The default stays in view even when the provider no longer lists it, or
  // the search hides it: it is what the next turn will send.
  const pinned = current && !shown.includes(current) ? [current] : [];

  const row = (model: string, label = model, hint?: string) => (
    <button
      key={`m:${model}`}
      type="button"
      role="radio"
      aria-checked={model === current}
      className={`model-row${model === current ? " active" : ""}`}
      onClick={() => onPick(model)}
    >
      {model === current ? (
        <CircleDot className="model-radio" size={15} aria-hidden />
      ) : (
        <Circle className="model-radio" size={15} aria-hidden />
      )}
      <span className="model-name">{label}</span>
      {hint && <span className="model-hint">{hint}</span>}
      {model === current && <span className="model-badge">{t("ui.prov.model.for_new")}</span>}
    </button>
  );

  return (
    <div className="model-picker">
      {models.length > SEARCH_FROM && (
        <label className="model-search">
          <Search size={12} />
          <input
            type="search"
            value={query}
            placeholder={t("ui.prov.model.search", { count: models.length })}
            onChange={(e) => setQuery(e.target.value)}
            // Enter picks the first match rather than saving the form.
            onKeyDown={(e) => {
              if (!matches(e, "accept")) return;
              e.preventDefault();
              e.stopPropagation();
              const first = shown[0] ?? typed;
              if (first) onPick(first);
            }}
          />
        </label>
      )}
      <div className="model-list" role="radiogroup" aria-label={t("ui.prov.model.group")}>
        {!typed && row("", "Auto", t("ui.prov.model.auto.hint"))}
        {pinned.map((model) => row(model, model, t("ui.prov.model.not_listed")))}
        {shown.map((model) => row(model))}
        {typed && !models.includes(typed) && row(typed, t("ui.prov.model.use", { name: typed }))}
        {typed && !shown.length && <p className="model-empty">{t("ui.prov.model.none")}</p>}
      </div>
    </div>
  );
}

/**
 * The known providers, searched by name — the app's own rows first, then the
 * catalog generated from models.dev. Picking one fills the name, protocol and
 * base URL, all still editable — a URL with `${…}` in it wants the user's own
 * account or host put there — and a row that carries a certificate fills that
 * too.
 */
function Catalog({
  entries,
  baseUrl,
  onPick,
}: {
  entries: BuiltinProvider[];
  baseUrl: string;
  onPick: (entry: BuiltinProvider) => void;
}) {
  const [query, setQuery] = useState("");
  // Several providers share a URL (a plan and its API), so the row picked is
  // remembered; it stays marked only while the URL is still its own.
  const [picked, setPicked] = useState<string | null>(null);
  const shown = filterBy(entries, query, (entry) => `${entry.name} ${entry.id}`);
  const pick = (entry: BuiltinProvider) => {
    setPicked(entry.id);
    onPick(entry);
  };

  return (
    <div className="model-picker">
      <label className="model-search">
        <Search size={12} />
        <input
          type="search"
          value={query}
          placeholder={t("ui.prov.catalog.search", { count: entries.length })}
          onChange={(e) => setQuery(e.target.value)}
          // Enter picks the first match rather than saving the form.
          onKeyDown={(e) => {
            if (!matches(e, "accept")) return;
            e.preventDefault();
            e.stopPropagation();
            if (shown[0]) pick(shown[0]);
          }}
        />
      </label>
      <div className="model-list" role="radiogroup" aria-label={t("ui.prov.catalog.group")}>
        {shown.map((entry) => {
          const active = entry.id === picked && entry.baseUrl === baseUrl;
          return (
            <button
              key={entry.id}
              type="button"
              role="radio"
              aria-checked={active}
              className={`model-row${active ? " active" : ""}`}
              onClick={() => pick(entry)}
            >
              {active ? (
                <CircleDot className="model-radio" size={15} aria-hidden />
              ) : (
                <Circle className="model-radio" size={15} aria-hidden />
              )}
              <span className="model-name">{entry.name}</span>
              <span className="model-hint">{entry.baseUrl.replace(/^https:\/\//, "")}</span>
              {isBuiltIn(entry.id) && <span className="model-note">{t("ui.prov.catalog.builtin")}</span>}
            </button>
          );
        })}
        {!shown.length && <p className="model-empty">{t("ui.prov.catalog.none")}</p>}
      </div>
    </div>
  );
}

/**
 * A sampling setting: a slider, or "default" — nothing sent, which is not the
 * same as any value on it.
 */
function Slider({
  label,
  value,
  max,
  onChange,
}: {
  label: string;
  value: string;
  max: number;
  onChange: (value: string) => void;
}) {
  const unset = value === "";
  return (
    <div className="modal-field">
      <label>{label}</label>
      <div className={`provider-slider${unset ? " unset" : ""}`}>
        <input
          type="range"
          aria-label={label}
          aria-valuetext={unset ? t("ui.prov.slider.model_default") : value}
          min={0}
          max={max}
          step={0.05}
          value={unset ? max / 2 : value}
          style={{ "--fill": `${((unset ? 0 : Number(value)) / max) * 100}%` } as React.CSSProperties}
          onChange={(e) => onChange(String(Number(e.target.value)))}
        />
        <span className="provider-slider-value">{unset ? t("ui.prov.slider.default") : Number(value).toFixed(2)}</span>
        <button
          type="button"
          className="provider-slider-reset"
          disabled={unset}
          title={t("ui.prov.slider.use_default")}
          aria-label={t("ui.prov.slider.reset", { label })}
          onClick={() => onChange("")}
        >
          <X size={12} />
        </button>
      </div>
    </div>
  );
}

import { useRef, useState } from "react";
import { ArrowLeft, Check, Globe, Search } from "lucide-react";
import { KiboBrand } from "../ui/KiboBrand";
import { ProviderLogo } from "../settings/providers/ProviderLogo";
import { useHeldShortcuts } from "../../hooks/ui/useShortcuts";
import { Field } from "../ui/EntryField";
import { BUILTIN_PROVIDERS, KNOWN_PROVIDERS, type BuiltinProvider } from "../../lib/settings/builtinProviders";
import { filterBy } from "../../lib/settings/providerForm";
import { ONBOARDING_STEPS, extrasFor, isDeepSeek } from "../../lib/window/onboarding";
import { matches } from "../../lib/shortcuts";
import { featureText, type FeatureView } from "../../lib/pages/catalog/features";
import type { ProviderConfig, ProviderKind, UiLanguage } from "../../lib/settings/settings";
import "./Onboarding.css";
import { errorText, t, useT, type MessageKey } from "../../lib/ui/i18n";

/** Saving a provider and asking one for its models — what Settings' form is given too. */
export type ProviderOps = {
  busy: boolean;
  error: string | null;
  /** Resolves to whether it was stored, as the settings form's save does. */
  onSave: (provider: ProviderConfig, apiKey: string | null, renamedFrom: string | null) => void | Promise<boolean>;
  /** What `provider` serves, asked before it is saved — the same live call the form's "Load list" makes. */
  onProbe: (provider: ProviderConfig, apiKey: string | null) => Promise<string[]>;
};

/** The features the app leaves off until asked for, and a switch for each. */
export type FeatureOps = {
  /** What the build says it should be until the user chooses: the list carries both. */
  list: FeatureView[];
  /** Turns one on or off; the app reads the list back itself. */
  onSet: (id: string, on: boolean) => void | Promise<void>;
  error?: string | null;
};

type Props = {
  provider: ProviderOps;
  features: FeatureOps;
  /** The interface language, and the picker's way to change it: the first
      screen is read before anything in Settings can be reached. */
  uiLanguage: UiLanguage;
  onUiLanguage: (language: UiLanguage) => void;
  /** Not now: remembered, so the next launch opens the app as it is. */
  onSkip: () => void;
  /** A provider is saved and the screen is done with. */
  onFinish: () => void;
  /** The screen is done, and the window itself is shown instead — a step at a time. */
  onTour: () => void;
};

/**
 * The first-run screen: what the app is, and the one thing it cannot work
 * without — a provider to answer with. A layer over the body rather than a
 * dialog: with nothing to answer with there is nothing to go back to, so the
 * only way out is Skip, and the title bar above it stays the window's own
 * handle.
 *
 * Choosing and connecting are two pages: the cards are a choice, and the key,
 * the address and the model list want the whole window, not the room left
 * under a grid of them.
 */
export function Onboarding({ provider, features, uiLanguage, onUiLanguage, onSkip, onFinish, onTour }: Props) {
  // Subscribed: the wizard redraws where it stands when the language changes.
  useT();
  const [step, setStep] = useState(0);
  // The window's keys are the panes' business, and those panes are still
  // mounted behind this layer: held, so ⌘/ cannot open a dialog nobody sees
  // and ⌘E cannot close a file that is not on screen.
  useHeldShortcuts();
  // What is being connected, and the key it takes — here rather than in a step,
  // so going back to the cards and returning finds both as they were: a blank
  // key would be saved as "no key", and that deletes the one that was there.
  const [draft, setDraft] = useState<Draft>(BLANK);
  const [key, setKey] = useState("");
  // Skipping says what is lost before it is done: the steps stay mounted under
  // it, so Back finds the step as it was left — models fetched and all.
  const [confirmingSkip, setConfirmingSkip] = useState(false);

  const choose = (entry: BuiltinProvider) => {
    // A key typed for one provider is not the next one's: the check would send
    // it to another endpoint, and it could be saved under another name.
    if (draft.entry?.id !== entry.id) setKey("");
    setDraft({ id: entry.id, kind: entry.kind, baseUrl: entry.baseUrl, entry });
    setStep(2);
  };

  const edit = (next: Partial<Draft>) => setDraft((prev) => ({ ...prev, ...next }));

  return (
    <div className="onboarding text-scale" role="dialog" aria-modal="true" aria-label={t("ui.onboarding.title")}>
      <div className="onboarding-top">
        {/* Where in the setup this is, and nothing while the question is
            whether to leave it. */}
        {!confirmingSkip && (
          <div className="onboarding-dots" aria-hidden="true">
            {ONBOARDING_STEPS.map((name, i) => (
              <span key={name} className={`onboarding-dot${i === step ? " active" : ""}`} />
            ))}
          </div>
        )}
        {!confirmingSkip && (
          <button className="onboarding-skip" type="button" onClick={() => setConfirmingSkip(true)}>
            {t("ui.onboarding.skip")}
          </button>
        )}
      </div>
      <div className="onboarding-steps" hidden={confirmingSkip}>
        {step === 0 && <Welcome onNext={() => setStep(1)} onSkip={() => setConfirmingSkip(true)} />}
        {/* Kept mounted while a later step is up, so the way back finds the page
            as it was left rather than a fresh one. */}
        {step >= 1 && <ProviderStep hidden={step !== 1} onBack={() => setStep(0)} onChoose={choose} />}
        {step >= 2 && (
          <ConnectStep
            provider={provider}
            draft={draft}
            apiKey={key}
            hidden={step !== 2}
            onEdit={edit}
            onKey={setKey}
            onBack={() => setStep(1)}
            onDone={() => setStep(3)}
          />
        )}
        {step === 3 && (
          <ExtrasStep
            features={features}
            // A balance and a search are DeepSeek's own endpoints: with another
            // provider the two switches would change nothing, so they are not
            // offered here — the Catalog still has them.
            deepseek={isDeepSeek(draft.baseUrl)}
            onBack={() => setStep(2)}
            onNext={() => setStep(4)}
          />
        )}
        {step === 4 && (
          <TourStep
            onTour={() => {
              onTour();
              onFinish();
            }}
            onBack={() => setStep(3)}
            onFinish={onFinish}
          />
        )}
      </div>
      {confirmingSkip && <SkipStep onBack={() => setConfirmingSkip(false)} onOk={onSkip} />}
      {/* The corner, not the top bar: the top says where in the setup you are,
          and the bottom-left is where the way out of a first screen has stood
          in the app's own dialogs. */}
      <div className="onboarding-lang-corner">
        {/* The language is the one thing a first screen can be unreadable in:
            someone who cannot read English reaches it here, before Settings.
            A tray of three, read the way the sidebar reads Agent and Chat. */}
        <div className="onboarding-lang" role="radiogroup" aria-label={t("ui.settings.language.interface")}>
          {LANGUAGE_SEGMENTS.map(({ value, code, title }) => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={uiLanguage === value}
              aria-label={t(title)}
              title={t(title)}
              className={`onboarding-lang-opt${uiLanguage === value ? " active" : ""}`}
              onClick={() => onUiLanguage(value)}
            >
              {code ?? <Globe size={13} aria-hidden />}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

function Welcome({ onNext, onSkip }: { onNext: () => void; onSkip: () => void }) {
  return (
    <div className="onboarding-page">
      <div className="onboarding-body">
        <KiboBrand />
        <h1 className="onboarding-title">{t("ui.onboarding.welcome.title")}</h1>
        <p className="onboarding-lead">{t("ui.onboarding.welcome.lead")}</p>
      </div>
      <footer className="onboarding-foot">
        <button className="btn btn-primary" type="button" autoFocus onClick={onNext}>
          {t("ui.onboarding.welcome.start")}
        </button>
        <button className="btn btn-ghost" type="button" onClick={onSkip}>
          {t("ui.onboarding.welcome.skip")}
        </button>
      </footer>
    </div>
  );
}

/**
 * What skipping costs, said before it is done: where a provider goes instead,
 * and that the wizard will not open by itself again. The only button here that
 * skips is the one the user means — the corner's and the footer's both lead to
 * this step, and Back leaves it without a mark.
 */
function SkipStep({ onBack, onOk }: { onBack: () => void; onOk: () => void }) {
  return (
    <div className="onboarding-page">
      <div className="onboarding-body">
        <h1 className="onboarding-title">{t("ui.onboarding.skip_confirm.title")}</h1>
        <p className="onboarding-lead">{t("ui.onboarding.skip_confirm.lead", { section: t("ui.settings.section.models") })}</p>
      </div>
      <footer className="onboarding-foot">
        <button className="btn btn-primary" type="button" autoFocus onClick={onOk}>
          {t("ui.onboarding.skip_confirm.ok")}
        </button>
        <button className="btn btn-ghost" type="button" onClick={onBack}>
          {t("ui.onboarding.back")}
        </button>
      </footer>
    </div>
  );
}

/**
 * The last step: the parts of the app that stay off until asked for —
 * dictation, a MongoDB page, notes from a call. A shortcut, not a gate: every
 * one of them is a switch in the Catalog afterwards, and the agent works
 * without any of them.
 */
function ExtrasStep({
  features,
  deepseek,
  onBack,
  onNext,
}: {
  features: FeatureOps;
  /** Whether the provider just connected is DeepSeek itself. */
  deepseek: boolean;
  onBack: () => void;
  onNext: () => void;
}) {
  const extras = extrasFor(features.list, deepseek);

  return (
    <div className="onboarding-page">
      <div className="onboarding-body">
        <h1 className="onboarding-title">{t("ui.onboarding.extras.title")}</h1>
        <p className="onboarding-lead">{t("ui.onboarding.extras.lead")}</p>

        <div className="onboarding-extras">
          {extras.map((one) => {
            // Named by the catalog, as the Catalog names it: the manifest's words are English.
            const words = featureText(one);
            return (
              <button
                key={one.id}
                type="button"
                aria-pressed={one.on}
                className={`onboarding-extra${one.on ? " on" : ""}`}
                onClick={() => void features.onSet(one.id, !one.on)}
              >
                <span className="onboarding-extra-text">
                  <span className="onboarding-extra-name">{words.name}</span>
                  <span className="onboarding-extra-summary">{words.summary}</span>
                </span>
                {/* Always there, so the text does not move when it appears. */}
                <Check size={13} aria-hidden className={`onboarding-extra-check${one.on ? " on" : ""}`} />
              </button>
            );
          })}
        </div>
        {features.error && <p className="onboarding-error">{features.error}</p>}
      </div>

      <footer className="onboarding-foot">
        <button className="btn btn-ghost" type="button" onClick={onBack}>
          {t("ui.onboarding.back")}
        </button>
        <div className="onboarding-foot-end">
          <button className="btn btn-primary" type="button" onClick={onNext}>
            {t("ui.onboarding.next")}
          </button>
        </div>
      </footer>
    </div>
  );
}

/**
 * The last thing asked: whether to be shown around. The screen is a setup,
 * and the window it sets up has not been seen yet — so the offer is here,
 * where the provider and the extras are already settled, rather than a tour
 * nobody asked for.
 */
function TourStep({ onTour, onBack, onFinish }: { onTour: () => void; onBack: () => void; onFinish: () => void }) {
  return (
    <div className="onboarding-page">
      <div className="onboarding-body">
        <h1 className="onboarding-title">{t("ui.onboarding.tour.title")}</h1>
        <p className="onboarding-lead">{t("ui.onboarding.tour.lead")}</p>
      </div>

      <footer className="onboarding-foot">
        <button className="btn btn-ghost" type="button" onClick={onBack}>
          {t("ui.onboarding.back")}
        </button>
        <div className="onboarding-foot-end">
          <button className="btn btn-ghost" type="button" onClick={onFinish}>
            {t("ui.onboarding.tour.start")}
          </button>
          <button className="btn btn-primary" type="button" autoFocus onClick={onTour}>
            {t("ui.onboarding.tour.show")}
          </button>
        </div>
      </footer>
    </div>
  );
}

/** What is being connected, as the form has it so far. */
type Draft = { id: string; kind: ProviderKind; baseUrl: string; entry: BuiltinProvider | null };

const BLANK: Draft = { id: "", kind: "openAiCompatible", baseUrl: "", entry: null };

/** The "Other…" card: an endpoint the catalog does not list, typed by hand. */
const OTHER: BuiltinProvider = { id: "", name: "Other", kind: "openAiCompatible", baseUrl: "" };

/** The two wires the app speaks: a card brings its own, a typed endpoint picks one. */
const KINDS: [ProviderKind, MessageKey][] = [
  ["openAiCompatible", "ui.onb.kind.openai"],
  ["anthropic", "ui.onb.kind.anthropic"],
];

const hostOf = (url: string) => url.replace(/^https?:\/\//, "").replace(/\/.*$/, "");

/**
 * The choice: the providers the app carries, the catalog behind them, and the
 * card for an endpoint of the user's own. Picking any of them is the next
 * page's business.
 */
function ProviderStep({
  hidden,
  onBack,
  onChoose,
}: {
  /** On screen or kept for the way back from a later step. */
  hidden: boolean;
  onBack: () => void;
  onChoose: (entry: BuiltinProvider) => void;
}) {
  const [browsing, setBrowsing] = useState(false);

  return (
    <div className="onboarding-page" hidden={hidden}>
      <div className="onboarding-body">
        <h1 className="onboarding-title">{t("ui.onboarding.provider.title")}</h1>
        <p className="onboarding-lead">{t("ui.onboarding.provider.lead")}</p>

        <div className="onboarding-providers">
          {BUILTIN_PROVIDERS.map((entry) => (
            <button key={entry.id} type="button" className="onboarding-provider" onClick={() => onChoose(entry)}>
              <span className="onboarding-provider-name">{entry.name}</span>
              <span className="onboarding-provider-host">{hostOf(entry.baseUrl)}</span>
            </button>
          ))}
          <button type="button" className="onboarding-provider" onClick={() => onChoose(OTHER)}>
            <span className="onboarding-provider-name">{t("ui.onboarding.provider.other")}</span>
            <span className="onboarding-provider-host">{t("ui.onboarding.provider.other_desc")}</span>
          </button>
        </div>

        <button className="onboarding-more" type="button" onClick={() => setBrowsing((open) => !open)}>
          {browsing
            ? t("ui.onboarding.provider.hide")
            : t("ui.onboarding.provider.more", { count: KNOWN_PROVIDERS.length })}
        </button>
        {browsing && <Catalog onPick={onChoose} />}
      </div>

      <footer className="onboarding-foot">
        <button className="btn btn-ghost" type="button" onClick={onBack}>
          {t("ui.onboarding.back")}
        </button>
      </footer>
    </div>
  );
}

/**
 * The connection: what the provider is called, where it answers, and the key.
 * "Continue" asks the provider what it serves; the list that comes back is
 * what "Connect" then pins, so a key that does not work is found out here
 * rather than on the first message.
 */
function ConnectStep({
  provider,
  draft,
  apiKey,
  hidden,
  onEdit,
  onKey,
  onBack,
  onDone,
}: {
  provider: ProviderOps;
  draft: Draft;
  apiKey: string;
  /** On screen or kept for the way back from the last step. */
  hidden: boolean;
  onEdit: (next: Partial<Draft>) => void;
  onKey: (key: string) => void;
  onBack: () => void;
  onDone: () => void;
}) {
  // The check: its list once it passes, its refusal once it does not. What
  // comes back decides what the one primary button does.
  const [models, setModels] = useState<string[] | null>(null);
  const [checking, setChecking] = useState(false);
  // What the provider answered, kept as it came: a rendered string would stay
  // in the language it was read in when the screen changes language.
  const [refused, setRefused] = useState<unknown>(null);
  // What the saved provider pins; "" is the provider's default (its first).
  const [model, setModel] = useState("");
  const [saving, setSaving] = useState(false);

  const custom = draft.entry === OTHER;
  const busy = provider.busy || saving;
  const named = !!draft.id.trim() && !!draft.baseUrl.trim();

  // `pin` null leaves the model to the provider — "auto", then its first one.
  const config = (pin: string | null = model.trim() || null): ProviderConfig => ({
    id: draft.id.trim(),
    kind: draft.kind,
    baseUrl: draft.baseUrl.trim(),
    model: pin,
    // Carried with the card: they belong to the entry that brought them, and
    // AlfaGen's gateway answers to nothing without its certificate and header.
    trustedCertPem: draft.entry?.trustedCertPem ?? null,
    requestHeaders: draft.entry?.requestHeaders ?? {},
    // What the card knows of the window it carries (AlfaGen's 400k); absent is
    // the backend's default for that provider.
    contextLimit: draft.entry?.contextLimit ?? null,
  });

  // What is being checked, numbered: a probe still in flight answers for the
  // form as it was, and an edit since means its list is not this form's.
  const seq = useRef(0);

  // The form changed: what was checked no longer is, and a check in flight is
  // for the old address or key — its answer is dropped, not applied.
  const forget = () => {
    seq.current += 1;
    setChecking(false);
    setModels(null);
    setRefused(null);
  };

  const edit = (next: Partial<Draft>) => {
    onEdit(next);
    forget();
  };

  const check = async () => {
    if (!named || checking) return;
    const at = ++seq.current;
    setChecking(true);
    setRefused(null);
    try {
      const list = await provider.onProbe(config(null), apiKey.trim());
      if (at !== seq.current) return;
      setModels(list);
      setModel(list[0] ?? "");
    } catch (e) {
      if (at !== seq.current) return;
      setRefused(e);
    } finally {
      if (at === seq.current) setChecking(false);
    }
  };

  const connect = async (pin: string | null) => {
    if (!named || busy) return;
    setSaving(true);
    const stored = await provider.onSave(config(pin), apiKey.trim(), null);
    setSaving(false);
    if (stored !== false) onDone();
  };

  const primary = models ? "ui.onboarding.connect.connect" : refused ? "ui.onboarding.connect.retry" : "ui.onboarding.connect.continue";

  /** What the one primary button does, and what Enter in a field does with it. */
  const submit = () => void (models ? connect(model.trim() || null) : check());

  return (
    <div className="onboarding-page" hidden={hidden}>
      <div
        className="onboarding-body"
        // Enter in any of the fields is the step's own button, as it is in the
        // app's other forms: a box that quietly does nothing looks exactly
        // like a box that saved. A button hears Enter as its own click.
        onKeyDown={(e) => {
          if (!matches(e, "accept") || !(e.target instanceof HTMLInputElement)) return;
          e.preventDefault();
          submit();
        }}
      >
        <div className="onboarding-picked">
          {/* The way back to the cards, at the step's own left edge — the footer's
              Back is gone from this step, so this is the only one, and a pill
              says it is a way out rather than a setting. */}
          <button className="onboarding-back" type="button" onClick={onBack}>
            <ArrowLeft size={14} aria-hidden />
            {t("ui.onboarding.back")}
          </button>
          <ProviderLogo id={custom ? undefined : draft.entry?.id} name={draft.entry?.name} className="onboarding-logo" />
          {/* The empty third column keeps the mark in the middle of the row. */}
          <span />
        </div>
        {/* An endpoint of its own has no mark to be named by. */}
        {custom && <h1 className="onboarding-title">{t("ui.onboarding.connect.custom")}</h1>}

        <div className="onboarding-form">
          {custom && (
            <div className="onboarding-field">
              <span className="entry-label">{t("ui.onboarding.connect.protocol")}</span>
              <div
                className="onboarding-segmented"
                role="radiogroup"
                aria-label={t("ui.onboarding.connect.protocol")}
              >
                {KINDS.map(([kind, label]) => (
                  <button
                    key={kind}
                    type="button"
                    role="radio"
                    aria-checked={draft.kind === kind}
                    className={`onboarding-segment${draft.kind === kind ? " active" : ""}`}
                    onClick={() => edit({ kind })}
                  >
                    {t(label)}
                  </button>
                ))}
              </div>
            </div>
          )}
          <Field label={t("ui.onboarding.connect.name")}>
            <input className="entry-input" type="text" value={draft.id} onChange={(e) => edit({ id: e.target.value })} />
          </Field>
          <Field label={t("ui.onboarding.connect.base_url")}>
            <input
              className="entry-input"
              type="text"
              value={draft.baseUrl}
              placeholder={draft.kind === "anthropic" ? "https://api.anthropic.com/v1" : "https://api.openai.com/v1"}
              onChange={(e) => edit({ baseUrl: e.target.value })}
            />
          </Field>
          <Field
            label={t("ui.onboarding.connect.api_key")}
            info={t("ui.onboarding.connect.key_info")}
            hint={draft.id === "ollama" ? t("ui.onboarding.connect.ollama_hint") : undefined}
          >
            <input
              className="entry-input"
              type="password"
              value={apiKey}
              placeholder={draft.id === "ollama" ? t("ui.onboarding.connect.not_needed") : t("ui.onboarding.connect.paste_key")}
              onChange={(e) => {
                onKey(e.target.value);
                // A different key is a different check.
                forget();
              }}
            />
          </Field>
        </div>

        {models && (
          <div className="onboarding-models">
            <div className="onboarding-models-head">
              <span>{t("ui.onboarding.connect.model")}</span>
              <span className="onboarding-count">
                {t("ui.onboarding.connect.models", { count: models.length })}
              </span>
            </div>
            <div className="onboarding-model-list" role="radiogroup" aria-label={t("ui.onboarding.connect.model")}>
              {(models.length ? models : [""]).map((name) => (
                <button
                  key={name || "default"}
                  type="button"
                  role="radio"
                  aria-checked={model === name}
                  className={`onboarding-model${model === name ? " active" : ""}`}
                  onClick={() => setModel(name)}
                >
                  <span>{name || t("ui.onboarding.connect.default_model")}</span>
                  {model === name && <Check size={12} aria-hidden />}
                </button>
              ))}
            </div>
          </div>
        )}

        {refused !== null && (
          <div className="onboarding-refusal" role="alert">
            <p>{errorText(refused)}</p>
            <p className="onboarding-note">{t("ui.onboarding.connect.refused_note")}</p>
          </div>
        )}
      </div>

      <footer className="onboarding-foot">
        <div className="onboarding-foot-end">
          {provider.error && <span className="onboarding-error">{provider.error}</span>}
          {refused !== null && (
            <button className="btn btn-ghost" type="button" disabled={busy} onClick={() => void connect(null)}>
              {t("ui.onboarding.connect.save_anyway")}
            </button>
          )}
          <button
            className="btn btn-primary"
            type="button"
            disabled={!named || busy || checking}
            title={named ? undefined : t("ui.onboarding.connect.needs_name")}
            onClick={submit}
          >
            {checking ? t("ui.onboarding.connect.checking") : busy ? t("ui.onboarding.connect.saving") : t(primary)}
          </button>
        </div>
      </footer>
    </div>
  );
}

/**
 * The interface language as a tray: the system's own as a globe, and the two
 * languages by the codes the world knows them by. The full name is the
 * button's own, for the reader who is not sure what `EN` means.
 */
const LANGUAGE_SEGMENTS: { value: UiLanguage; code?: string; title: MessageKey }[] = [
  { value: "auto", title: "ui.onboarding.language.auto" },
  { value: "english", code: "EN", title: "ui.settings.language.english" },
  { value: "russian", code: "RU", title: "ui.settings.language.russian" },
];

/** Everything else the form knows by name, searched — the same list Settings offers. */
function Catalog({ onPick }: { onPick: (entry: BuiltinProvider) => void }) {
  const [query, setQuery] = useState("");
  const shown = filterBy(KNOWN_PROVIDERS, query, (entry) => `${entry.name} ${entry.id}`);

  return (
    <div className="onboarding-catalog">
      <label className="onboarding-search">
        <Search size={12} aria-hidden />
        <input
          type="search"
          className="entry-input"
          value={query}
          placeholder={t("ui.onboarding.catalog.search", { count: KNOWN_PROVIDERS.length })}
          onChange={(e) => setQuery(e.target.value)}
          // Enter takes the first match rather than going on to the check.
          onKeyDown={(e) => {
            if (!matches(e, "accept")) return;
            e.preventDefault();
            e.stopPropagation();
            if (shown[0]) onPick(shown[0]);
          }}
        />
      </label>
      <div className="onboarding-catalog-list">
        {shown.map((entry) => (
          <button key={entry.id} type="button" className="onboarding-catalog-row" onClick={() => onPick(entry)}>
            <span>{entry.name}</span>
            <span className="onboarding-catalog-host">{hostOf(entry.baseUrl)}</span>
          </button>
        ))}
        {!shown.length && <p className="onboarding-note">{t("ui.onboarding.catalog.none")}</p>}
      </div>
    </div>
  );
}

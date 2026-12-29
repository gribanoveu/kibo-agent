import { Fragment, useState, type ComponentProps } from "react";
import { Activity, Bell, Bot, Check, Gauge, GitPullRequest, Globe, Languages, Palette, Shield, ShieldCheck, ShipWheel, Sparkles } from "../icons";
import { ProviderSettings } from "./providers/ProviderSettings";
import { InfoTip } from "../ui/InfoTip";
import { Switch } from "../ui/Switch";
import { KubeSettings } from "../pages/kube/KubeSettings";
import { WebSearchSettings } from "./WebSearchSettings";
import { CodeHostServers } from "../workspace/git/CodeHostServers";
import { ShellSettings } from "./ShellSettings";
import { LayoutCorrectionSettings } from "./LayoutCorrectionSettings";
import { UsagePane } from "../usage/UsageHeatmap";
import { DataPolicy } from "./DataPolicy";
import { ItemList } from "../ui/ItemList";
import type { RememberScope } from "../../lib/chat/chat";
import { AGENT_PROMPTS, type AgentPrompt, DEFAULT_TURN_LIMITS, type ReplyLanguage, type TurnLimits, type UiLanguage } from "../../lib/settings/settings";
import type { SkillSourceItem, SkillsView } from "../../lib/config/skills";
import type { PanelItem } from "../../types";
import { MODES, sideOf, THEME_LABELS, themesOf, type Mode, type Theme, type ThemeChoice } from "../../hooks/settings/useTheme";
import { FONT_SIZES, type FontSize } from "../../hooks/settings/useChatFontSize";
import type { AlertPrefs, Attention } from "../../lib/window/attention";
import { t, UI_LANGUAGE_CHOICES, useT, type MessageKey } from "../../lib/ui/i18n";
import "./Settings.css";
import "../ui/Segmented.css";

// The settings dialog: one subject per section, picked on the left, so the
// provider form is not scrolled past to reach the theme. Its texts are keys
// (`docs/65-interface-language.md`, LC-5): the words are in the catalogs.

const PROMPT_LABELS: Record<AgentPrompt, MessageKey> = {
  "variant-1": "ui.settings.agent.prompt.variant-1",
  "variant-2": "ui.settings.agent.prompt.variant-2",
};

const SECTIONS = [
  { id: "models", label: "ui.settings.section.models", icon: Bot },
  { id: "language", label: "ui.settings.section.language", icon: Languages },
  { id: "agent", label: "ui.settings.section.agent", icon: Gauge },
  { id: "appearance", label: "ui.settings.section.appearance", icon: Palette },
  { id: "notifications", label: "ui.settings.section.notifications", icon: Bell },
  { id: "skills", label: "ui.settings.section.skills", icon: Sparkles },
  { id: "kubernetes", label: "ui.settings.section.kubernetes", icon: ShipWheel },
  { id: "web", label: "ui.settings.section.web", icon: Globe },
  { id: "bitbucket", label: "ui.settings.section.bitbucket", icon: GitPullRequest },
  { id: "permissions", label: "ui.settings.section.permissions", icon: ShieldCheck },
  { id: "privacy", label: "ui.settings.section.privacy", icon: Shield },
  { id: "usage", label: "ui.settings.section.usage", icon: Activity },
] as const satisfies readonly { id: string; label: MessageKey; icon: unknown }[];

export type SettingsSection = (typeof SECTIONS)[number]["id"];

const REMEMBER: { value: RememberScope; label: MessageKey; hint: MessageKey }[] = [
  { value: "chat", label: "ui.settings.permissions.chat", hint: "ui.settings.permissions.chat_hint" },
  { value: "repository", label: "ui.settings.permissions.repository", hint: "ui.settings.permissions.repository_hint" },
];

/** What each interface language does, said under the segments as the reply
    language's own hint is — the two pickers read and behave the same. */
const UI_LANGUAGE_HINTS: Record<UiLanguage, MessageKey> = {
  auto: "ui.settings.interface.auto_hint",
  english: "ui.settings.interface.english_hint",
  russian: "ui.settings.interface.russian_hint",
};

const LANGUAGES: { value: ReplyLanguage; label: MessageKey; hint: MessageKey }[] = [
  { value: "auto", label: "ui.settings.language.auto", hint: "ui.settings.reply.auto_hint" },
  { value: "english", label: "ui.settings.language.english", hint: "ui.settings.reply.english_hint" },
  { value: "russian", label: "ui.settings.language.russian", hint: "ui.settings.reply.russian_hint" },
];

/** What each skills folder is called here, and what reading it means. */
const SOURCES: Record<SkillSourceItem["id"], { badge: string; title: MessageKey; desc: MessageKey }> = {
  project: {
    badge: "PR",
    title: "ui.settings.skills.source.project",
    desc: "ui.settings.skills.source.project_desc",
  },
  app: { badge: "KI", title: "ui.settings.skills.source.app", desc: "ui.settings.skills.source.app_desc" },
  agents: { badge: "AG", title: "ui.settings.skills.source.agents", desc: "ui.settings.skills.source.agents_desc" },
  claude: { badge: "CL", title: "ui.settings.skills.source.claude", desc: "ui.settings.skills.source.claude_desc" },
};

/** A row opens to the skills its folder gave: the user's by the folder they sit in, the repository's by source. */
function sourceItems({ sources, skills }: SkillsView): PanelItem[] {
  return sources.map((source) => {
    const rows = skills
      .filter((s) =>
        source.id === "project"
          ? s.source === "project"
          : s.source === "user" && s.path.replace(/[\\/][^\\/]*$/, "") === source.path,
      )
      .map((s) => ({
        name: s.name,
        desc:
          s.error ??
          (s.shadowedBy ? t("ui.settings.skills.hidden") : !s.enabled ? t("ui.settings.skills.disabled") : "") + s.description,
      }));
    return {
      id: source.id,
      kind: "skill",
      badge: SOURCES[source.id].badge,
      title: t(SOURCES[source.id].title),
      desc: t(SOURCES[source.id].desc),
      enabled: source.enabled,
      meta: source.path || t("ui.settings.skills.no_folder"),
      rows,
      note: !source.enabled ? t("ui.settings.skills.off") : rows.length === 0 ? t("ui.settings.skills.none") : undefined,
    };
  });
}

type Props = {
  /** Where it opens; Models unless something sent the user to another. */
  section?: SettingsSection;
  provider: ComponentProps<typeof ProviderSettings>;
  kube: ComponentProps<typeof KubeSettings>["kube"];
  /** The skills folders: which of them are read at all. */
  skills: { view: SkillsView | null; error: string | null; onToggle: (id: SkillSourceItem["id"], enabled: boolean) => void };
  /** Where the composer's Ask/Auto is remembered. */
  remember: RememberScope;
  onRemember: (remember: RememberScope) => void;
  debugLogging: boolean;
  onDebugLogging: (enabled: boolean) => void;
  /** What the model writes its replies in. */
  replyLanguage: ReplyLanguage;
  onReplyLanguage: (language: ReplyLanguage) => void;
  onAgentPrompt: (prompt: AgentPrompt) => void;
  /** What the app writes its own texts in. */
  uiLanguage: UiLanguage;
  onUiLanguage: (language: UiLanguage) => void;
  /** How far one agent turn may run before it stops. */
  turnLimits: TurnLimits;
  onTurnLimits: (limits: TurnLimits) => void;
  theme: ThemeChoice;
  onThemeMode: (mode: Mode) => void;
  onThemePalette: (theme: Theme) => void;
  fontSize: FontSize;
  onFontSize: (size: FontSize) => void;
  /** The file viewer's long lines: wrapped, or scrolled sideways. */
  wrapLines: boolean;
  onWrapLines: (wrap: boolean) => void;
  /** Which moments call the user back, by sound and by system notification. */
  alerts: AlertPrefs;
  onAlerts: (next: AlertPrefs) => void;
  /** Whether this build asks GitHub for a newer release by itself (`docs/71-auto-update.md`). */
  updates: { auto: boolean; onAuto: (on: boolean) => void };
  onOpenLog: () => void;
  policy: ComponentProps<typeof DataPolicy>;
};

/** The chat text sizes as the catalog says them — the segmented control no
    longer capitalizes, so the raw factor keys must not reach the screen. */
const SIZE_LABELS: Record<FontSize, MessageKey> = {
  small: "ui.settings.appearance.text_size.small",
  medium: "ui.settings.appearance.text_size.medium",
  large: "ui.settings.appearance.text_size.large",
  larger: "ui.settings.appearance.text_size.larger",
};

export function Settings({
  section: opening = "models",
  provider,
  kube,
  skills,
  remember,
  onRemember,
  debugLogging,
  onDebugLogging,
  replyLanguage,
  onReplyLanguage,
  onAgentPrompt,
  uiLanguage,
  onUiLanguage,
  turnLimits,
  onTurnLimits,
  theme,
  onThemeMode,
  onThemePalette,
  fontSize,
  onFontSize,
  wrapLines,
  onWrapLines,
  alerts,
  onAlerts,
  updates,
  onOpenLog,
  policy,
}: Props) {
  const agentPrompt = provider.settings?.agentPrompt ?? "variant-1";
  const [section, setSection] = useState<SettingsSection>(opening);
  // Subscribed so the language changing under the dialog redraws it as it is:
  // the section picked and every draft field stay where they were.
  useT();

  return (
    <div className="settings">
      <nav className="settings-nav" aria-label={t("ui.settings.sections")}>
        {SECTIONS.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            className={`settings-nav-item${section === id ? " active" : ""}`}
            aria-current={section === id ? "page" : undefined}
            onClick={() => setSection(id)}
          >
            <Icon size={14} />
            {t(label)}
          </button>
        ))}
      </nav>

      <div className="settings-pane">
        {/* Shown whichever section is open: an error from saving a setting
            belongs where the user is looking, not in the section that raised it. */}
        {provider.error && <p className="modal-note settings-error" role="alert">{provider.error}</p>}
        {section === "models" && (
          <>
            <h3 className="settings-title">{t("ui.settings.title.models")}</h3>
            <ProviderSettings {...provider} />
          </>
        )}

        {section === "language" && (
          <>
            <h3 className="settings-title">{t("ui.settings.title.language")}</h3>
            <div className="modal-field">
              <label>
                {t("ui.settings.language.interface")}
                <InfoTip below text={t(UI_LANGUAGE_HINTS[uiLanguage])} />
              </label>
              <div className="segmented" role="radiogroup" aria-label={t("ui.settings.language.interface")}>
                {UI_LANGUAGE_CHOICES.map(({ value, label }) => (
                  <button
                    key={value}
                    type="button"
                    role="radio"
                    aria-checked={uiLanguage === value}
                    className={`segment${uiLanguage === value ? " active" : ""}`}
                    onClick={() => onUiLanguage(value)}
                  >
                    {t(label)}
                  </button>
                ))}
              </div>
            </div>
            <div className="modal-field">
              <label>
                {t("ui.settings.reply.title")}
                <InfoTip
                  below
                  text={t(LANGUAGES.find((l) => l.value === replyLanguage)?.hint ?? "ui.settings.reply.auto_hint")}
                />
              </label>
              <div className="segmented" role="radiogroup" aria-label={t("ui.settings.reply.title")}>
                {LANGUAGES.map(({ value, label }) => (
                  <button
                    key={value}
                    type="button"
                    role="radio"
                    aria-checked={replyLanguage === value}
                    className={`segment${replyLanguage === value ? " active" : ""}`}
                    onClick={() => onReplyLanguage(value)}
                  >
                    {t(label)}
                  </button>
                ))}
              </div>
            </div>
            <LayoutCorrectionSettings />
          </>
        )}

        {section === "agent" && (
          <>
            <h3 className="settings-title">{t("ui.settings.title.agent")}</h3>
            <div className="modal-field">
              <label>{t("ui.settings.agent.prompt")}</label>
              <div className="segmented" role="radiogroup" aria-label={t("ui.settings.agent.prompt")} aria-describedby="agent-prompt-hint">
                {AGENT_PROMPTS.map((value) => (
                  <button
                    key={value}
                    type="button"
                    role="radio"
                    aria-checked={agentPrompt === value}
                    className={`segment${agentPrompt === value ? " active" : ""}`}
                    disabled={!provider.settings || provider.busy}
                    onClick={() => { if (agentPrompt !== value) onAgentPrompt(value); }}
                  >
                    {t(PROMPT_LABELS[value])}
                  </button>
                ))}
              </div>
            </div>
            <p className="modal-note settings-hint" id="agent-prompt-hint">
              {t("ui.settings.agent.prompt.scope")}
            </p>
            {/* Keyed on the saved values, so a save or a reset redraws the fields from them. */}
            <TurnLimitsFields key={`${turnLimits.rounds}/${turnLimits.budget}/${turnLimits.parallel}`} limits={turnLimits} onSave={onTurnLimits} />
            <ShellSettings />
          </>
        )}

        {section === "appearance" && (
          <>
            <h3 className="settings-title">{t("ui.settings.title.appearance")}</h3>
            <div className="modal-field">
              <label>{t("ui.settings.appearance.text_size")}</label>
              <div className="segmented" role="radiogroup" aria-label={t("ui.settings.appearance.text_size")}>
                {(Object.keys(FONT_SIZES) as FontSize[]).map((name) => (
                  <button
                    key={name}
                    type="button"
                    role="radio"
                    aria-checked={fontSize === name}
                    className={`segment${fontSize === name ? " active" : ""}`}
                    onClick={() => onFontSize(name)}
                  >
                    {t(SIZE_LABELS[name])}
                  </button>
                ))}
              </div>
            </div>
            <div className="modal-field">
              <label>{t("ui.settings.appearance.long_lines")}</label>
              <div className="segmented" role="radiogroup" aria-label={t("ui.settings.appearance.long_lines")}>
                {(
                  [
                    ["ui.settings.appearance.wrap", true],
                    ["ui.settings.appearance.scroll", false],
                  ] as const
                ).map(([label, value]) => (
                  <button
                    key={label}
                    type="button"
                    role="radio"
                    aria-checked={wrapLines === value}
                    className={`segment${wrapLines === value ? " active" : ""}`}
                    onClick={() => onWrapLines(value)}
                  >
                    {t(label)}
                  </button>
                ))}
              </div>
            </div>
            <div className="modal-field">
              <label>{t("ui.settings.appearance.theme")}</label>
              <div className="segmented" role="radiogroup" aria-label={t("ui.settings.appearance.theme")}>
                {MODES.map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    role="radio"
                    aria-checked={theme.mode === mode}
                    className={`segment${theme.mode === mode ? " active" : ""}`}
                    onClick={() => onThemeMode(mode)}
                  >
                    {t(MODE_LABELS[mode])}
                  </button>
                ))}
              </div>
            </div>
            <p className="modal-note settings-hint">
              {theme.mode === "system"
                ? t("ui.settings.appearance.system_hint", { light: THEME_LABELS[theme.light], dark: THEME_LABELS[theme.dark] })
                : t("ui.settings.appearance.always_hint", { theme: THEME_LABELS[theme[theme.mode]] })}
            </p>
            {(["light", "dark"] as const).map((side) => (
              <section key={side} className="theme-group">
                <h4 className="theme-group-title">
                  {t(side === "light" ? "ui.settings.appearance.light" : "ui.settings.appearance.dark")}
                  {sideOf(theme) === side && <span className="theme-group-badge">{t("ui.settings.appearance.showing")}</span>}
                </h4>
                <div
                  className="theme-cards"
                  role="radiogroup"
                  aria-label={t(side === "light" ? "ui.settings.appearance.light" : "ui.settings.appearance.dark")}
                >
                  {themesOf(side).map((name) => (
                    <button
                      key={name}
                      type="button"
                      role="radio"
                      aria-checked={theme[side] === name}
                      className={`theme-card${theme[side] === name ? " active" : ""}`}
                      onClick={() => onThemePalette(name)}
                    >
                      <ThemePreview theme={name} />
                      <span className="theme-card-name">
                        {theme[side] === name && <Check size={13} aria-hidden />}
                        {THEME_LABELS[name]}
                      </span>
                    </button>
                  ))}
                </div>
              </section>
            ))}
          </>
        )}

        {section === "notifications" && (
          <>
            <h3 className="settings-title">
              {t("ui.settings.title.notifications")}
              <InfoTip below text={t("ui.settings.notifications.note")} />
            </h3>
            <table className="alert-table">
              <thead>
                <tr>
                  <th />
                  <th scope="col">{t("ui.settings.notifications.sound")}</th>
                  <th scope="col">{t("ui.settings.notifications.notification")}</th>
                </tr>
              </thead>
              <tbody>
                {ALERT_ROWS.map(({ attention, label }) => (
                  <tr key={attention}>
                    <th scope="row">{t(label)}</th>
                    <td>
                      {attention === "approval" ? (
                        <span className="alert-none" title={t("ui.settings.notifications.none")}>
                          —
                        </span>
                      ) : (
                        <Switch
                          label={`${t(label)}: ${t("ui.settings.notifications.sound")}`}
                          on={alerts.sound[attention]}
                          onChange={(on) => onAlerts({ ...alerts, sound: { ...alerts.sound, [attention]: on } })}
                        />
                      )}
                    </td>
                    <td>
                      <Switch
                        label={`${t(label)}: ${t("ui.settings.notifications.notification")}`}
                        on={alerts.notify[attention]}
                        onChange={(on) => onAlerts({ ...alerts, notify: { ...alerts.notify, [attention]: on } })}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <h4 className="settings-subtitle">
              {t("ui.settings.updates.title")}
              <InfoTip below text={t("ui.settings.updates.note")} />
            </h4>
            {/* A switch row, as the Catalog's: a long name wraps in place
                instead of squeezing into the label column. */}
            <label className="settings-switch">
              <span>{t("ui.settings.updates.check")}</span>
              <Switch label={t("ui.settings.updates.check")} on={updates.auto} onChange={updates.onAuto} />
            </label>
          </>
        )}

        {section === "skills" && (
          <>
            <h3 className="settings-title">
              {t("ui.settings.title.skills")}
              <InfoTip below text={t("ui.settings.skills.note")} />
            </h3>
            <ItemList
              label={t("ui.settings.skills.sources")}
              count={t("ui.settings.skills.read", {
                count: (skills.view?.sources ?? []).filter((s) => s.enabled).length,
                on: (skills.view?.sources ?? []).filter((s) => s.enabled).length,
                total: skills.view?.sources.length ?? 0,
              })}
              items={skills.view ? sourceItems(skills.view) : []}
              emptyLabel={t("ui.settings.skills.reading")}
              onToggle={(id, enabled) => skills.onToggle(id as SkillSourceItem["id"], enabled)}
            />
            {skills.error && <p className="modal-note settings-error">{skills.error}</p>}
          </>
        )}

        {section === "kubernetes" && <KubeSettings kube={kube} />}
        {section === "web" && <WebSearchSettings />}
        {section === "bitbucket" && <CodeHostServers />}
        {section === "usage" && <UsagePane />}

        {section === "permissions" && (
          <>
            <h3 className="settings-title">{t("ui.settings.title.permissions")}</h3>
            <div className="modal-field">
              <label>{t("ui.settings.permissions.remember")}</label>
              <div className="segmented" role="radiogroup" aria-label={t("ui.settings.permissions.remember")}>
                {REMEMBER.map(({ value, label }) => (
                  <button
                    key={value}
                    type="button"
                    role="radio"
                    aria-checked={remember === value}
                    className={`segment${remember === value ? " active" : ""}`}
                    onClick={() => onRemember(value)}
                  >
                    {t(label)}
                  </button>
                ))}
              </div>
            </div>
            <p className="modal-note settings-hint">
              {t(REMEMBER.find((r) => r.value === remember)?.hint ?? "ui.settings.permissions.chat_hint")}
            </p>
          </>
        )}

        {section === "privacy" && (
          <>
            <h3 className="settings-title">{t("ui.settings.title.privacy")}</h3>
            <div className="modal-field">
              <label>{t("ui.settings.privacy.request_log")}</label>
              <div className="segmented" role="radiogroup" aria-label={t("ui.settings.privacy.request_log")}>
                {(
                  [
                    ["ui.settings.privacy.off", false],
                    ["ui.settings.privacy.on", true],
                  ] as const
                ).map(([label, value]) => (
                  <button
                    key={label}
                    type="button"
                    role="radio"
                    aria-checked={debugLogging === value}
                    className={`segment${debugLogging === value ? " active" : ""}`}
                    onClick={() => onDebugLogging(value)}
                  >
                    {t(label)}
                  </button>
                ))}
              </div>
            </div>
            <p className="modal-note settings-hint">{t("ui.settings.privacy.log_hint")}</p>
            <div className="modal-field">
              <label>{t("ui.settings.privacy.tool_calls")}</label>
              <div>
                <button className="btn btn-ghost" type="button" onClick={onOpenLog}>
                  {t("ui.settings.privacy.open_log")}
                </button>
              </div>
            </div>
            <DataPolicy {...policy} />
          </>
        )}
      </div>
    </div>
  );
}

const ALERT_ROWS: { attention: Attention; label: MessageKey }[] = [
  { attention: "done", label: "ui.settings.notifications.finished" },
  { attention: "failed", label: "ui.settings.notifications.failed" },
  { attention: "approval", label: "ui.settings.notifications.approval" },
];

const MODE_LABELS: Record<Mode, MessageKey> = {
  system: "ui.settings.theme.system",
  light: "ui.settings.theme.light",
  dark: "ui.settings.theme.dark",
};

/**
 * A few of the app's own elements — a message, an answer with code and a
 * link, a changed line, a button — in `theme`'s palette, drawn with the classes
 * the chat and the diff use, so a card shows what the app will look like
 * rather than a picture of it. The palette comes from `data-theme` on it.
 * The words are sample content, not the app's own text: a theme card is a
 * picture of a conversation.
 */
function ThemePreview({ theme }: { theme: Theme }) {
  return (
    <span className="theme-preview" data-theme={theme} aria-hidden>
      <span className="theme-preview-body">
        <span className="bubble theme-preview-ask">{t("ui.settings.preview.ask")}</span>
        <span className="theme-preview-answer">
          {t("ui.settings.preview.answer")} <span className="md-link">{t("ui.settings.preview.notes")}</span>
        </span>
        <span className="theme-preview-diff">
          <span className="diff-row diff-del">
            <span className="diff-sign">-</span>
            <span className="diff-text">
              let <mark>old</mark> = watch(root);
            </span>
          </span>
          <span className="diff-row diff-add">
            <span className="diff-sign">+</span>
            <span className="diff-text">
              let <mark>watcher</mark> = watch(root);
            </span>
          </span>
        </span>
        <span className="theme-preview-actions">
          <span className="btn btn-primary">{t("ui.settings.preview.implement")}</span>
          <span className="btn btn-ghost">{t("ui.settings.preview.review")}</span>
        </span>
      </span>
    </span>
  );
}

const LIMIT_FIELDS: { key: keyof TurnLimits; label: MessageKey; hint: MessageKey }[] = [
  { key: "rounds", label: "ui.settings.agent.rounds", hint: "ui.settings.agent.rounds_hint" },
  { key: "budget", label: "ui.settings.agent.budget", hint: "ui.settings.agent.budget_hint" },
  { key: "parallel", label: "ui.settings.agent.parallel", hint: "ui.settings.agent.parallel_hint" },
];

/**
 * The ceilings of the agent's turns, saved as a field is left. An empty
 * field or a zero is not a limit: it goes back to the saved value.
 */
function TurnLimitsFields({ limits, onSave }: { limits: TurnLimits; onSave: (limits: TurnLimits) => void }) {
  useT();
  const [draft, setDraft] = useState({
    rounds: String(limits.rounds),
    budget: String(limits.budget),
    parallel: String(limits.parallel),
  });
  const commit = () => {
    const next = { rounds: Number(draft.rounds), budget: Number(draft.budget), parallel: Number(draft.parallel) };
    if (next.rounds < 1 || next.budget < 1 || next.parallel < 1) {
      setDraft({ rounds: String(limits.rounds), budget: String(limits.budget), parallel: String(limits.parallel) });
    } else if (next.rounds !== limits.rounds || next.budget !== limits.budget || next.parallel !== limits.parallel) {
      onSave(next);
    }
  };
  const isDefault =
    limits.rounds === DEFAULT_TURN_LIMITS.rounds &&
    limits.budget === DEFAULT_TURN_LIMITS.budget &&
    limits.parallel === DEFAULT_TURN_LIMITS.parallel;

  return (
    <>
      {LIMIT_FIELDS.map(({ key, label, hint }) => (
        <Fragment key={key}>
          <div className="modal-field">
            <label htmlFor={`turn-limit-${key}`}>{t(label)}</label>
            <input
              id={`turn-limit-${key}`}
              type="text"
              inputMode="numeric"
              value={draft[key]}
              placeholder={String(DEFAULT_TURN_LIMITS[key])}
              onChange={(e) => setDraft({ ...draft, [key]: e.target.value.replace(/\D/g, "") })}
              onBlur={commit}
            />
          </div>
          <p className="modal-note settings-hint">
            {t(hint)} {t("ui.settings.agent.default", { value: DEFAULT_TURN_LIMITS[key] })}
          </p>
        </Fragment>
      ))}
      <p className="modal-note settings-hint">{t("ui.settings.agent.note")}</p>
      {!isDefault && (
        <div className="modal-field">
          <label />
          <div>
            <button className="btn btn-ghost" type="button" onClick={() => onSave(DEFAULT_TURN_LIMITS)}>
              {t("ui.settings.agent.reset")}
            </button>
          </div>
        </div>
      )}
    </>
  );
}

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Bot, Brain, ChevronDown, Cpu, Database } from "lucide-react";
import { Dropdown } from "./Dropdown";
import { Switch } from "./Switch";
import { matches } from "../lib/shortcuts";
import { CONVERSATION_MODES, type ConversationMode } from "../lib/chat";
import { choiceKey, type ModelChoice } from "../hooks/useLlmSettings";
import { effortOptions } from "../lib/providerForm";
import { t, useT } from "../lib/i18n";
import "./ComposerSettings.css";

/** A row of a panel: for a `Dropdown`'s `label`, stretched across the panel. */
export const panelRow = (icon: ReactNode, name: string, value: ReactNode) => (
  <span className="composer-settings-row-label">
    {icon}
    <span className="composer-settings-name">{name}</span>
    <span className="composer-settings-value">{value}</span>
  </span>
);

export const PanelLine = () => <div className="composer-settings-line" />;

type SwitchRow = {
  label: string;
  icon: ReactNode;
  title: string;
  on: boolean;
  onChange: (on: boolean) => void;
  /** On, this is a state not to be missed: its icon says so in amber. */
  warn?: boolean;
  /** Names the row for the first-run tour, which rings it. */
  tour?: string;
};

export function PanelSwitch({ label, icon, title, on, onChange, warn, tour }: SwitchRow) {
  return (
    <label className={`composer-settings-switch${on && warn ? " warn" : ""}`} title={title} data-tour={tour}>
      {icon}
      <span className="composer-settings-name">{label}</span>
      <Switch label={label} on={on} onChange={onChange} />
    </label>
  );
}

/**
 * Settings said in one line under the box and changed in a panel over it. The
 * button has no position of its own, so the panel hangs from the box's wrapper:
 * above the box and what waits on it, neither of which it covers.
 */
export function ComposerPanel({
  title,
  summary,
  className,
  left,
  tour,
  children,
}: {
  title: string;
  /** The words on the button, a span each. */
  summary: ReactNode;
  className: string;
  /** Hangs from the box's left corner, for a button on the left of the line. */
  left?: boolean;
  /** Names the button for the first-run tour, which rings it. */
  tour?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    // A menu open in the panel takes this Escape; the panel takes the next.
    const onKey = (e: KeyboardEvent) => {
      if (matches(e, "close") && !e.defaultPrevented) setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div className={className} ref={wrap}>
      <button
        type="button"
        className={`composer-settings-toggle${open ? " open" : ""}`}
        title={title}
        aria-haspopup="dialog"
        aria-expanded={open}
        data-tour={tour}
        onClick={() => setOpen(!open)}
      >
        <span className="composer-settings-summary">{summary}</span>
        <ChevronDown className="composer-settings-chev" size={10} />
      </button>
      {open && (
        <div className={`composer-settings-panel${left ? " left" : ""}`} role="dialog" aria-label={title}>
          {children}
        </div>
      )}
    </div>
  );
}

type Props = {
  /** Every configured `provider/model`, the one turns go to now, and its thinking level. */
  models: { choices: ModelChoice[]; current: ModelChoice | null; effort?: string | null };
  onModel: (choice: ModelChoice) => void;
  /** `null` is the model's default — nothing sent. */
  onEffort: (effort: string | null) => void;
  /** Asks the providers what they serve; called when the model menu opens. */
  onLoadModels: () => void;
  /** What the agent is for; a plain chat has no such question. */
  mode?: { value: ConversationMode; onPick: (mode: ConversationMode) => void };
  /** Under the line: what is simply on or off. */
  toggles?: SwitchRow[];
  /** A span said last on the line under the box. */
  note?: ReactNode;
  /** The folder's index, at the panel's end: read, not set. */
  status?: ReactNode;
};

/** What the next message goes out with: the mode, the model, its thinking level. */
export function ComposerSettings({ models, onModel, onEffort, onLoadModels, mode, toggles = [], note, status }: Props) {
  useT();
  const effort = models.effort ?? "";
  const efforts = effortOptions(effort);
  const effortLabel = efforts.find((e) => e.value === effort)?.label;
  const modeLabelKey = CONVERSATION_MODES.find((c) => c.value === mode?.value)?.label;
  const modeLabel = modeLabelKey && t(modeLabelKey);
  // The provider is read in the panel; the line has room for the model alone.
  const label = models.current?.label ?? t("ui.composer.panel.no_model");
  const cut = label.lastIndexOf("/") + 1;

  return (
    <ComposerPanel
      title={t("ui.composer.panel.title")}
      className="composer-settings"
      tour="model"
      summary={
        <>
          {modeLabel && <span className="composer-settings-mode">{modeLabel.toLowerCase()}</span>}
          <span className="composer-settings-shrink">{label.slice(cut)}</span>
          {models.current && <span>{effortLabel?.toLowerCase()}</span>}
          {note}
        </>
      }
    >
      {/* Two questions, not one: this row is what the agent is for; the
          switch under the line is who has to agree before it acts — an
          Analyst turn still asks before a server's tool, and an unattended
          agent still cannot edit a file there. */}
      {mode && (
        <Dropdown
          right
          title={t("ui.composer.panel.mode_title")}
          heading={t("ui.composer.panel.mode")}
          label={panelRow(<Bot size={14} />, t("ui.composer.panel.mode"), modeLabel ?? t("ui.mode.agent"))}
          value={mode.value}
          options={CONVERSATION_MODES.map((c) => ({ value: c.value, label: t(c.label), hint: t(c.hint) }))}
          onPick={(v) => mode.onPick(v as ConversationMode)}
        />
      )}
      <Dropdown
        right
        title={t("ui.composer.panel.model")}
        heading={t("ui.composer.panel.model")}
        label={panelRow(
          <Cpu size={14} />,
          t("ui.composer.panel.model"),
          <>
            <span className="composer-settings-provider">{label.slice(0, cut)}</span>
            <span className="composer-settings-model">{label.slice(cut)}</span>
          </>,
        )}
        value={models.current ? choiceKey(models.current) : ""}
        options={models.choices.map((choice) => ({
          value: choiceKey(choice),
          // The provider is the group's name over its rows, said once instead of
          // on every one: what is left on the row is the model alone.
          label: choice.label.slice(choice.providerId.length + 1),
          group: choice.providerId,
          hint: choice.model ? undefined : t("ui.composer.panel.first_model"),
        }))}
        emptyLabel={t("ui.composer.panel.no_provider")}
        onOpen={onLoadModels}
        onPick={(key) => {
          const choice = models.choices.find((c) => choiceKey(c) === key);
          if (choice) onModel(choice);
        }}
      />
      {/* The active provider's setting, as in Settings → Models — so it follows
          the model it was set for, and a switch back finds it still set. */}
      {models.current && (
        <Dropdown
          right
          title={t("ui.composer.panel.thinking_title")}
          heading={t("ui.composer.panel.thinking")}
          label={panelRow(<Brain size={14} />, t("ui.composer.panel.thinking"), effortLabel)}
          value={effort}
          options={efforts}
          onPick={(v) => onEffort(v || null)}
        />
      )}
      {toggles.length > 0 && <PanelLine />}
      {toggles.map((toggle) => (
        <PanelSwitch key={toggle.label} {...toggle} />
      ))}
      {status && (
        <div className="composer-settings-status">
          <Database size={14} />
          <span className="composer-settings-name">{t("ui.composer.panel.index")}</span>
          {status}
        </div>
      )}
    </ComposerPanel>
  );
}

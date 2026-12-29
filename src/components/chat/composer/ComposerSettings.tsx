import { useEffect, useRef, useState, type ReactNode } from "react";
import { Brain, ChevronDown, ChevronLeft, ChevronRight, Cpu, Database } from "../../icons";
import { Dropdown } from "../../ui/Dropdown";
import { Switch } from "../../ui/Switch";
import { matches } from "../../../lib/shortcuts";
import { choiceKey, type ModelChoice } from "../../../hooks/settings/useLlmSettings";
import { useProviderMeter } from "../../../hooks/settings/useProviderMeter";
import { effortOptions } from "../../../lib/settings/providerForm";
import { t, useT } from "../../../lib/ui/i18n";
import { ProviderMeterRows } from "../../settings/providers/ProviderMeter";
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
 * panel hangs from the button that opens it, so it opens right above the row
 * it belongs to — the box below is covered while it stands, which a press
 * outside or Escape ends.
 */
export function ComposerPanel({
  title,
  summary,
  className,
  left,
  onOpen,
  children,
}: {
  title: string;
  /** The words on the button, a span each. */
  summary: ReactNode;
  className: string;
  /** Hangs from the box's left corner, for a button on the left of the line. */
  left?: boolean;
  /** Called each time the button opens the panel (not when it closes). */
  onOpen?: () => void;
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
        onClick={() => {
          if (!open) onOpen?.();
          setOpen(!open);
        }}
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
  /** Mid-turn automatic meter reads wait for the answer; opening the panel still refreshes. */
  running: boolean;
  /** The folder's index, at the panel's end: read, not set. */
  status?: ReactNode;
};

/** What the next message goes out with: the model and its thinking level — the
 *  mode and who approves are at the box's own row. The provider's limit — a
 *  balance, or Go's allowance windows — is read for the chosen model's provider
 *  (`docs/88-go-allowance.md`) and stands as rows beside the model. */
export function ComposerSettings({ models, onModel, onEffort, onLoadModels, running, status }: Props) {
  useT();
  const { meter, error, refresh } = useProviderMeter(models.current?.providerId ?? null, running);
  const effort = models.effort ?? "";
  // The levels on offer, a level typed by hand in Settings included as one more
  // pill; the line under the box says the chosen one's words.
  const efforts = effortOptions(effort);
  const at = Math.max(
    0,
    efforts.findIndex((level) => level.value === effort),
  );
  const effortLabel = efforts[at]?.label;
  const step = (delta: number) => {
    const next = efforts[at + delta];
    if (next && next.value !== effort) onEffort(next.value || null);
  };
  // The provider is read in the panel; the line has room for the model alone.
  const label = models.current?.label ?? t("ui.composer.panel.no_model");
  const cut = label.lastIndexOf("/") + 1;

  return (
    <ComposerPanel
      title={t("ui.composer.panel.title")}
      onOpen={refresh}
      className="composer-settings"
      summary={
        <>
          <span className="composer-settings-shrink">{label.slice(cut)}</span>
          {models.current && <span>{effortLabel?.toLowerCase()}</span>}
        </>
      }
    >
      {/* Read-only statuses at the top of the panel — the provider's limit, read
          for the chosen model's provider before the chat starts (the ring waits
          for the first message, and the provider is chosen here), and the
          folder's index — set apart from the settings below by a divider. */}
      <ProviderMeterRows meter={meter} error={error} />
      {status && (
        <div className="composer-settings-status">
          <Database size={14} />
          <span className="composer-settings-name">{t("ui.composer.panel.index")}</span>
          {status}
        </div>
      )}
      {(meter !== null || error !== null || Boolean(status)) && <PanelLine />}
      {/* What the agent is for and who agrees before it acts are both at the
          box's own row now: an Analyst turn still asks before a server's tool,
          and an unattended agent still cannot edit a file there. */}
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
      {/* The level as a ‹ Low › stepper on one row: no slider's unlabelled scale
          and no second menu opening over this one. At an end the arrow that way
          is disabled; the arrows are plain buttons for Tab and Enter. */}
      {models.current && (
        <div
          className="composer-settings-effort"
          data-level={effort === "" ? "default" : effort === "low" || effort === "medium" || effort === "high" ? effort : "other"}
        >
          <Brain size={14} />
          <span className="composer-settings-name">{t("ui.composer.panel.thinking")}</span>
          <div className="composer-settings-stepper" role="group" aria-label={t("ui.composer.panel.thinking_title")}>
            <button
              type="button"
              className="composer-settings-step"
              title={t("ui.composer.panel.effort_prev")}
              aria-label={t("ui.composer.panel.effort_prev")}
              disabled={at === 0}
              onClick={() => step(-1)}
            >
              <ChevronLeft size={12} />
            </button>
            <span className="composer-settings-step-value">{effortLabel}</span>
            <button
              type="button"
              className="composer-settings-step"
              title={t("ui.composer.panel.effort_next")}
              aria-label={t("ui.composer.panel.effort_next")}
              disabled={at === efforts.length - 1}
              onClick={() => step(1)}
            >
              <ChevronRight size={12} />
            </button>
          </div>
        </div>
      )}
    </ComposerPanel>
  );
}

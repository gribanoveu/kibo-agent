import { useEffect, useState, type ComponentType, type KeyboardEvent } from "react";
import { DeepSeekIcon } from "./DeepSeekIcon";
import { KafkaIcon } from "../kafka/KafkaIcon";
import { KubernetesIcon } from "../kube/KubernetesIcon";
import { MongoIcon } from "../mongo/MongoIcon";
import { Steps } from "../../ui/Steps";
import { ArrowRight, AudioLines, BookOpen, Check, GitPullRequest, Keyboard, Loader2, Mic, Plug, Plus, Puzzle, RefreshCw, Search, Sparkles, SquareKanban, SquareSlash, Store, Webhook, X, type LucideIcon } from "lucide-react";
import { Markdown } from "../../ui/Markdown";
import { DiffView } from "../../workspace/git/DiffView";
import { Modal } from "../../ui/Modal";
import { CodeHostServers } from "../../workspace/git/CodeHostServers";
import { Page, PageEmpty, PageSheet } from "../../ui/Page";
import { PAGES, type PageContext, type PageDef } from "../../pages";
import { sameEntry, useCatalog, useCatalogPreview, useCatalogUpdatePreview, type EntryKey } from "../../../hooks/pages/catalog/useCatalog";
import { t, useT, type MessageKey, type PluralBase } from "../../../lib/ui/i18n";
import { useFeatures } from "../../../hooks/pages/catalog/useFeatures";
import { Switch } from "../../ui/Switch";
import { featureText, type FeatureView } from "../../../lib/pages/catalog/features";
import type { CatalogEntry, CatalogKind, CatalogSource } from "../../../lib/pages/catalog/catalog";
import "./CatalogPage.css";

// In the order the page lists them.
const KINDS: { kind: CatalogKind; label: MessageKey; one: MessageKey; icon: LucideIcon }[] = [
  { kind: "skill", label: "ui.catalog.kind.skills", one: "ui.catalog.kind.skills.one", icon: Sparkles },
  { kind: "mcp", label: "ui.catalog.kind.mcp", one: "ui.catalog.kind.mcp.one", icon: Plug },
  { kind: "command", label: "ui.catalog.kind.commands", one: "ui.catalog.kind.commands.one", icon: SquareSlash },
  { kind: "runbook", label: "ui.catalog.kind.runbooks", one: "ui.catalog.kind.runbooks.one", icon: BookOpen },
  { kind: "hooks", label: "ui.catalog.kind.hooks", one: "ui.catalog.kind.hooks.one", icon: Webhook },
];
const kindOf = (kind: CatalogKind) => KINDS.find((k) => k.kind === kind) ?? KINDS[0];

type Tab = CatalogKind | "all" | "features";
const TABS: { value: Tab; label: MessageKey }[] = [
  { value: "all", label: "ui.catalog.tab.all" },
  { value: "features", label: "ui.catalog.tab.features" },
  ...KINDS.map(({ kind, label }) => ({ value: kind, label })),
];

/** The tab an `item` names, if it names one — how the MCP pane opens the page on its servers. */
const tabOf = (item?: string) => TABS.find((one) => one.value === item)?.value ?? null;

/** The two halves of a feature's sheet: what it adds to the window, and what it gives the model. */
const SHEET_TABS = [
  { value: "settings", label: "ui.catalog.sheet.settings" },
  { value: "tools", label: "ui.catalog.sheet.tools" },
] as const;

/** A feature's icon, by its id; one without its own gets the generic piece. */
const FEATURE_ICONS: Record<string, ComponentType<{ size?: number }>> = {
  board: SquareKanban,
  "deepseek-api": DeepSeekIcon,
  "meeting-notes": AudioLines,
  mongodb: MongoIcon,
  kafka: KafkaIcon,
  kubernetes: KubernetesIcon,
  "voice-input": Mic,
  "layout-correction": Keyboard,
  "pull-requests": GitPullRequest,
};
const featureIcon = (id: string) => FEATURE_ICONS[id] ?? Puzzle;
const featureMatches = (feature: FeatureView, query: string) => {
  const q = query.trim().toLowerCase();
  const words = featureText(feature);
  return !q || [feature.id, words.name, words.summary, words.description].some((text) => text.toLowerCase().includes(q));
};

/** How many cells a kind fills under All: a row is one to four wide, so eight is two rows of four — seven cards and "Show all" in the eighth's place. */
const PREVIEW = 8;

/** `raw.githubusercontent.com/<owner>/<repo>/<branch>/` as the repository it is; any other address as it is. */
function sourceName(url: string): string {
  const github = /^https:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\//.exec(url);
  return github ? `${github[1]}/${github[2]}` : url.replace(/^https?:\/\//, "").replace(/\/$/, "");
}

/** A skill's frontmatter as the YAML it is: left in, `---` would draw it as a heading. */
const fencedFrontmatter = (text: string) => text.replace(/^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/, "```yaml\n$1\n```\n");

const roleName = (role: string) => `${role[0].toUpperCase()}${role.slice(1)}`;

type Entry = { item: CatalogEntry; source: string };
const keyOf = ({ item, source }: Entry): EntryKey => ({ source, kind: item.kind, id: item.id });

function matches({ item }: Entry, query: string): boolean {
  const q = query.trim().toLowerCase();
  return !q || [item.id, item.name, item.description].some((text) => text.toLowerCase().includes(q));
}

/** What the card's button and the panel's line say for each state. */
const STATE_NOTE: Record<CatalogEntry["state"], string | null> = {
  available: null,
  installed: "ui.catalog.state.installed",
  update: "ui.catalog.state.update",
  changed: "ui.catalog.state.changed",
  taken: "ui.catalog.state.taken",
};

type Actions = {
  busy: EntryKey | null;
  /** Installs at once — or, for a server or hooks, asks first. */
  onInstall: (entry: EntryKey) => void;
};

/** What is in its place, as the panel names it: a server is a name in a shared file. */
const placeOf = (item: CatalogEntry) =>
  item.kind === "mcp"
    ? t("ui.catalog.place.mcp", { id: item.id, target: item.target ?? "" })
    : item.kind === "hooks"
      ? t("ui.catalog.place.hooks", { target: item.target ?? "" })
      : item.target ?? "";

/** What runs something on its own once installed: shown whole in a dialog before it is. */
const asks = (kind: CatalogKind) => kind === "mcp" || kind === "hooks";

function Card({ entry, icon: Icon, selected, onOpen, busy, onInstall }: { entry: Entry; icon: LucideIcon; selected: boolean; onOpen: () => void } & Actions) {
  const { item, source } = entry;
  const role = item.role && t("ui.catalog.role", { role: roleName(item.role) });
  const working = sameEntry(busy, keyOf(entry));
  // What the details' Update would write: the rev this source installed is not its anymore.
  const updateReady = item.installedRev !== null && item.installedRev !== item.rev;
  const open = (e: KeyboardEvent) => {
    if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
      e.preventDefault();
      onOpen();
    }
  };
  return (
    <article
      className={`catalog-card${selected ? " selected" : ""}`}
      role="button"
      data-sheet-opener
      tabIndex={0}
      aria-label={item.name}
      aria-pressed={selected}
      onClick={onOpen}
      onKeyDown={open}
    >
      <div className={`catalog-card-ico ${item.kind}`}>
        <Icon size={16} />
        {updateReady && <span className="catalog-card-dot" aria-hidden="true" />}
      </div>
      <div className="catalog-card-body">
        <h3>{item.name}</h3>
        <p title={item.description}>{item.description}</p>
        <div className="catalog-card-meta">{[sourceName(source), role].filter(Boolean).join(" · ")}</div>
      </div>
      {item.state === "available" ? (
        <button
          type="button"
          className="catalog-card-add"
          disabled={item.target === null || busy !== null}
          title={t("ui.catalog.install")}
          aria-label={t("ui.catalog.install.aria", { name: item.name })}
          onClick={(e) => {
            e.stopPropagation();
            onInstall(keyOf(entry));
          }}
        >
          {working ? <Loader2 size={14} className="catalog-spin" /> : <Plus size={14} />}
        </button>
      ) : (
        <span
          className={`catalog-card-state ${item.state}`}
          title={STATE_NOTE[item.state] ? t(STATE_NOTE[item.state] as MessageKey) : undefined}
          aria-label={STATE_NOTE[item.state] ? t(STATE_NOTE[item.state] as MessageKey) : undefined}
        >
          {item.state === "taken" ? <X size={14} /> : <Check size={14} />}
        </span>
      )}
    </article>
  );
}

/** The panel right of the page, as the MCP pane sits right of the chat: one entry, what installing it does, and its text. */
function Details({
  entry,
  busy,
  error,
  onInstall,
  onRemove,
  onUpdate,
  onClose,
}: { entry: Entry; error: string | null; onRemove: (entry: EntryKey) => void; onUpdate: (entry: EntryKey) => void; onClose: () => void } & Actions) {
  const { item, source } = entry;
  const kind = kindOf(item.kind);
  const key = keyOf(entry);
  const preview = useCatalogPreview(key);
  const [confirming, setConfirming] = useState(false);
  const working = sameEntry(busy, key);
  const ours = item.state === "installed" || item.state === "update" || item.state === "changed";
  const newer = ours && item.installedRev !== null && item.installedRev !== item.rev;
  const place = placeOf(item);
  const file = item.kind === "skill" ? "SKILL.md" : item.path.split("/").pop();

  return (
    <PageSheet icon={kind.icon} title={t(kind.one)} label={t("ui.catalog.details", { name: item.name })} onClose={onClose}>
      <h3 className="catalog-detail-name">{item.name}</h3>
      {item.description && <p className="catalog-detail-desc">{item.description}</p>}

      <div className="catalog-detail-actions">
        {ours ? (
          <>
            {newer && (
              <button type="button" className="btn btn-primary" disabled={busy !== null} onClick={() => onUpdate(key)}>
                {t("ui.catalog.update")}
              </button>
            )}
            <button type="button" className="btn btn-ghost" disabled={busy !== null} onClick={() => (item.state === "changed" ? setConfirming(true) : onRemove(key))}>
              {working && <Loader2 size={13} className="catalog-spin" />}
              {t("ui.catalog.remove")}
            </button>
          </>
        ) : (
          <button type="button" className="btn btn-primary" disabled={item.state !== "available" || item.target === null || busy !== null} onClick={() => onInstall(key)}>
            {working && <Loader2 size={13} className="catalog-spin" />}
            {t("ui.catalog.install")}
          </button>
        )}
        {STATE_NOTE[item.state] && (
          <span className={`catalog-detail-state ${item.state}`}>{t(STATE_NOTE[item.state] as MessageKey)}</span>
        )}
      </div>
      {error && <div className="catalog-detail-error">{error}</div>}
      {item.state === "taken" && (
        <p className="catalog-detail-note">
          {item.kind === "hooks"
            ? t("ui.catalog.taken.hooks", { id: item.id, target: item.target ?? "" })
            : t(item.kind === "mcp" ? "ui.catalog.taken.mcp" : "ui.catalog.taken.other", {
                id: item.id,
                target: item.target ?? "",
              })}
        </p>
      )}
      {newer && item.state === "changed" && <p className="catalog-detail-note">{t("ui.catalog.note.newer")}</p>}
      {item.replacesBuiltIn && item.state !== "taken" && (
        <p className="catalog-detail-note">{t("ui.catalog.note.replaces_builtin", { id: item.id })}</p>
      )}

      <dl className="catalog-detail-facts">
        <dt>{t("ui.catalog.fact.source")}</dt>
        <dd title={source}>{sourceName(source)}</dd>
        <dt>{t("ui.catalog.fact.version")}</dt>
        <dd>{newer ? t("ui.catalog.installed_version", { rev: item.rev, installed: item.installedRev ?? "" }) : item.rev}</dd>
        {item.role && (
          <>
            <dt>{t("ui.catalog.fact.role")}</dt>
            <dd>{roleName(item.role)}</dd>
          </>
        )}
        {item.target && (
          <>
            <dt>{t("ui.catalog.fact.target")}</dt>
            <dd className="mono">{item.target}</dd>
          </>
        )}
        {item.files.length > 0 && (
          <>
            <dt>{t("ui.catalog.fact.files")}</dt>
            <dd className="mono">
              {item.files.map((f) => (
                <div key={f}>{f}</div>
              ))}
            </dd>
          </>
        )}
      </dl>

      {preview?.read && preview.read.projectFiles.length > 0 && (
        <p className="catalog-detail-note">
          {t("ui.catalog.note.projects", { files: preview.read.projectFiles.map((file) => file.path).join(", ") })}
        </p>
      )}

      <h4 className="catalog-detail-file">{file}</h4>
      {preview?.error ? (
        <div className="catalog-detail-error">{preview.error}</div>
      ) : !preview?.read ? (
        <div className="catalog-detail-note">{t("ui.catalog.preview.reading")}</div>
      ) : file?.endsWith(".json") ? (
        <pre className="catalog-detail-text">{preview.read.text}</pre>
      ) : (
        <div className="catalog-detail-text">
          <Markdown text={fencedFrontmatter(preview.read.text)} streaming={false} />
        </div>
      )}

      <Modal
        title={t("ui.catalog.remove.confirm", { name: item.name })}
        open={confirming}
        onClose={() => setConfirming(false)}
        footer={
          <>
            <button type="button" className="btn btn-ghost" onClick={() => setConfirming(false)}>
              {t("ui.catalog.cancel")}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                setConfirming(false);
                onRemove(key);
              }}
            >
              {t("ui.catalog.remove")}
            </button>
          </>
        }
      >
        <p className="catalog-confirm">
          {item.kind === "hooks"
            ? t("ui.catalog.confirm.hooks", { target: item.target ?? "" })
            : t("ui.catalog.confirm.other", { place })}
        </p>
      </Modal>
    </PageSheet>
  );
}

/** A feature of the app's own (docs/33-features.md): a card like an entry's, turned on rather than installed. */
function FeatureCard({ feature, selected, onOpen, onTurnOn }: { feature: FeatureView; selected: boolean; onOpen: () => void; onTurnOn: () => void }) {
  const Icon = featureIcon(feature.id);
  const words = featureText(feature);
  const open = (e: KeyboardEvent) => {
    if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
      e.preventDefault();
      onOpen();
    }
  };
  return (
    <article
      className={`catalog-card${selected ? " selected" : ""}`}
      role="button"
      data-sheet-opener
      tabIndex={0}
      aria-label={words.name}
      aria-pressed={selected}
      onClick={onOpen}
      onKeyDown={open}
    >
      <div className="catalog-card-ico feature">
        <Icon size={16} />
      </div>
      <div className="catalog-card-body">
        <h3>{words.name}</h3>
        <p title={words.description}>{words.summary}</p>
        <div className="catalog-card-meta">{t("ui.catalog.builtin")}</div>
      </div>
      {feature.on ? (
        <span className="catalog-card-state installed" title={t("ui.catalog.card.on")} aria-label={t("ui.catalog.card.on")}>
          <Check size={14} />
        </span>
      ) : (
        <button
          type="button"
          className="catalog-card-add"
          title={t("ui.catalog.turn_on")}
          aria-label={t("ui.catalog.turn_on.aria", { name: words.name })}
          onClick={(e) => {
            e.stopPropagation();
            onTurnOn();
          }}
        >
          <Plus size={14} />
        </button>
      )}
    </article>
  );
}

/** What turning a feature on gives the model and the window, and where its data is. */
function FeatureDetails({
  feature,
  children = [],
  error,
  onSet,
  onSetTools,
  onSetLayoutSwitch,
  onDeleteData,
  onClose,
}: {
  feature: FeatureView;
  /** The features that are settings of this one (`within`): their switches live here. */
  children?: FeatureView[];
  error: string | null;
  onSet: (id: string, on: boolean) => void;
  onSetTools: (on: boolean) => void;
  onSetLayoutSwitch: (on: boolean) => void;
  onDeleteData: (id: string) => void;
  onClose: () => void;
}) {
  const [confirming, setConfirming] = useState<string | null>(null);
  const confirmingFeature = [feature, ...children].find((one) => one.id === confirming) ?? null;
  const words = featureText(feature);
  // Settings first: turning a feature on is what most openings are about.
  const [tab, setTab] = useState<(typeof SHEET_TABS)[number]["value"]>("settings");
  // Whether it brings a page of its own — what the Tools tab says when there are no tools.
  const hasPage = PAGES.some((page) => (page as PageDef).feature === feature.id);
  return (
    <PageSheet
      icon={featureIcon(feature.id)}
      title={t("ui.feature.title")}
      label={t("ui.feature.label", { name: words.name })}
      onClose={onClose}
    >
      <h3 className="catalog-detail-name">{words.name}</h3>
      <p className="catalog-detail-desc">{words.summary}</p>

      {/* Above the tabs: a switch on either tab can fail, and the message about it
          must be read where it was clicked. */}
      {error && <div className="catalog-detail-error">{error}</div>}

      <div className="catalog-sheet-tabs" role="tablist" aria-label={t("ui.feature.tabs", { name: words.name })}>
        {SHEET_TABS.map(({ value, label }) => (
          <button key={value} type="button" role="tab" aria-selected={tab === value} className={tab === value ? "active" : ""} onClick={() => setTab(value)}>
            {t(label)}
          </button>
        ))}
      </div>

      {tab === "settings" && (
        <div role="tabpanel" aria-label={t("ui.catalog.sheet.settings")}>
          {/* The state and its control in one row, as the switches below it: a button
              named for the opposite of the state made the reader work out which it was. */}
          <label className="catalog-detail-switch">
            <span>{t("ui.feature.enabled")}</span>
            <Switch label={t("ui.feature.enabled.aria", { name: words.name })} on={feature.on} onChange={(on) => onSet(feature.id, on)} />
          </label>
          {feature.tools.length > 0 && (
            <p className="catalog-detail-note">
              {/* Only a feature with a page in PAGES can promise one: Bitbucket adds a row
                  in Overview, not a sidebar entry. And tools the switch on the Tools tab
                  turned off are not promised either. */}
              {!feature.on
                ? hasPage
                  ? t("ui.feature.off.page")
                  : t("ui.feature.off")
                : feature.toolsOn
                  ? t("ui.feature.on.next")
                  : t("ui.feature.on.no_tools")}
            </p>
          )}
          {/* A setting of the feature: a switch here rather than a card of its own in the Catalog. */}
          {children.map((child) => {
            const childWords = featureText(child);
            return (
              <div key={child.id}>
                <label className="catalog-detail-switch">
                  <span>{childWords.name}</span>
                  <Switch label={childWords.name} on={child.on} onChange={(on) => onSet(child.id, on)} />
                </label>
                <p className="catalog-detail-note">{childWords.description}</p>
                {!child.on && child.hasData && (
                  <div className="catalog-detail-actions">
                    <button type="button" className="btn btn-ghost" onClick={() => setConfirming(child.id)}>
                      {t("ui.feature.delete_data.named", { name: childWords.name })}
                    </button>
                  </div>
                )}
              </div>
            );
          })}
          {!feature.on && feature.hasData && (
            <div className="catalog-detail-actions">
              <button type="button" className="btn btn-ghost" onClick={() => setConfirming(feature.id)}>
                {t("ui.feature.delete_data")}
              </button>
            </div>
          )}
          {feature.id === "layout-correction" && feature.layoutSwitchSupported && (
            <label className="catalog-detail-switch">
              <span>{t("ui.feature.layout_switch")}</span>
              <Switch label={t("ui.feature.layout_switch")} on={feature.layoutSwitchOn} onChange={onSetLayoutSwitch} />
            </label>
          )}
          {/* Its servers where it is turned on, rather than a trip to Settings after. */}
          {feature.id === "pull-requests" && feature.on && <CodeHostServers />}

          {/* The long text and the facts about the build: read when wanted, out of the
              way of the switch and the servers above. */}
          <details className="catalog-detail-more">
            <summary>{t("ui.feature.more", { name: words.name })}</summary>
            <div className="catalog-detail-text">{words.description}</div>
            <dl className="catalog-detail-facts">
              <dt>{t("ui.catalog.fact.source")}</dt>
              <dd>{t("ui.catalog.builtin")}</dd>
              {/* What it is until the user decides — the answer to "why is this on?" */}
              <dt>{t("ui.feature.default")}</dt>
              <dd>{feature.defaultOn ? t("ui.feature.default.on") : t("ui.feature.default.off")}</dd>
              {feature.data && (
                <>
                  <dt>{t("ui.feature.keeps")}</dt>
                  <dd className="mono">{feature.data}</dd>
                </>
              )}
            </dl>
          </details>
        </div>
      )}

      {tab === "tools" && (
        <div role="tabpanel" aria-label={t("ui.catalog.sheet.tools")}>
          {feature.tools.length === 0 ? (
            // Said rather than hidden: no tools is a fact about the feature, and an
            // empty list would read as something that failed to load.
            <p className="catalog-detail-text">
              {hasPage ? t("ui.feature.no_tools.page") : t("ui.feature.no_tools")}
            </p>
          ) : (
            <>
              <label className="catalog-detail-switch">
                <span>{t("ui.feature.tools_for_model")}</span>
                <Switch label={t("ui.feature.tools_for_model")} on={feature.toolsOn} onChange={onSetTools} />
              </label>
              {feature.places.length > 0 && <p className="catalog-detail-note">{t("ui.feature.where", { places: feature.places.join(", ") })}</p>}
              {feature.tools.map((tool) => (
                <div key={tool.name}>
                  <h4 className="catalog-detail-file">{tool.name}</h4>
                  <div className="catalog-detail-text">{tool.description}</div>
                </div>
              ))}
            </>
          )}
        </div>
      )}

      <Modal
        title={t("ui.feature.delete_data.confirm", { name: confirmingFeature ? featureText(confirmingFeature).name : "" })}
        open={confirmingFeature !== null}
        onClose={() => setConfirming(null)}
        footer={
          <>
            <button type="button" className="btn btn-ghost" onClick={() => setConfirming(null)}>
              {t("ui.catalog.cancel")}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                const id = confirming;
                setConfirming(null);
                if (id !== null) onDeleteData(id);
              }}
            >
              {t("ui.feature.delete")}
            </button>
          </>
        }
      >
        <p className="catalog-confirm">
          {t("ui.feature.delete_data.note", { data: confirmingFeature?.data ?? "" })}
        </p>
      </Modal>
    </PageSheet>
  );
}

/** A field for each `${NAME}` a server needs; the value goes only into mcp.json. */
function SecretFields({ names, values, onChange, target }: { names: string[]; values: Record<string, string>; onChange: (values: Record<string, string>) => void; target: string | null }) {
  if (names.length === 0) return null;
  return (
    <>
      {names.map((name) => (
        <div key={name} className="modal-field">
          <label htmlFor={`secret-${name}`}>{name}</label>
          <input
            id={`secret-${name}`}
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={values[name] ?? ""}
            onChange={(e) => onChange({ ...values, [name]: e.target.value })}
          />
        </div>
      ))}
      <p className="modal-note">{t("ui.catalog.secrets.note", { target: target ?? "" })}</p>
    </>
  );
}

const filled = (names: string[], values: Record<string, string>) => names.every((name) => values[name]?.trim());

/** What the update writes, file by file against what is there now, before it does. */
function UpdateDialog({ entry, onUpdate, onClose }: { entry: Entry; onUpdate: (secrets: Record<string, string>) => void; onClose: () => void }) {
  const { item } = entry;
  const preview = useCatalogUpdatePreview(keyOf(entry));
  const [secrets, setSecrets] = useState<Record<string, string>>({});
  const read = preview?.read;
  const changed = read?.changes.filter((change) => change.diff) ?? [];
  const same = read?.changes.filter((change) => !change.diff) ?? [];

  return (
    <Modal
      title={t("ui.catalog.update.title", { name: item.name })}
      open
      wide
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            {t("ui.catalog.cancel")}
          </button>
          <button type="button" className="btn btn-primary" disabled={!read || !filled(read.secrets, secrets)} onClick={() => onUpdate(secrets)}>
            {t("ui.catalog.update")}
          </button>
        </>
      }
    >
      <p className="catalog-detail-confirm">
        {t("ui.catalog.update.from_to", { from: item.installedRev ?? "", rev: item.rev })}
      </p>
      {preview?.error ? (
        <div className="catalog-detail-error">{preview.error}</div>
      ) : !read ? (
        <div className="catalog-detail-note">{t("ui.catalog.preview.reading")}</div>
      ) : (
        <>
          {read.edited && (
            <p className="catalog-update-edited">
              {item.kind === "hooks" ? t("ui.catalog.update.edited.hooks") : t("ui.catalog.update.edited")}
            </p>
          )}
          {changed.map((change) => (
            <div key={change.name} className="catalog-update-file">
              <h4 className="catalog-detail-file">
                {change.name} <span className="catalog-update-count">+{change.added} −{change.removed}</span>
              </h4>
              <DiffView unified={change.diff} />
            </div>
          ))}
          {changed.length === 0 && <p className="catalog-detail-note">{t("ui.catalog.update.same")}</p>}
          {same.length > 0 && (
            <p className="modal-note">
              {t("ui.catalog.update.unchanged", { files: same.map((change) => change.name).join(", ") })}
            </p>
          )}
          {read.projectFiles.length > 0 && (
            <p className="catalog-detail-note">
              {t("ui.catalog.update.projects", { files: read.projectFiles.map((file) => file.path).join(", ") })}
            </p>
          )}
          <SecretFields names={read.secrets} values={secrets} onChange={setSecrets} target={item.target} />
        </>
      )}
      {(item.kind === "mcp" || item.kind === "hooks") && (
        <p className="modal-note">{t("ui.catalog.layout.note", { target: item.target ?? "" })}</p>
      )}
    </Modal>
  );
}

/** Hooks as the dialog lists them: event, matcher and the command as it runs —
    unescaped, since the command is what has to be read. Null when the text is
    not that shape; the backend has refused it already, and the raw text shows. */
function hookLines(text: string): { event: string; matcher: string; command: string }[] | null {
  try {
    const { hooks } = JSON.parse(text) as { hooks: Record<string, { matcher?: string; hooks: { command: string }[] }[]> };
    return Object.entries(hooks).flatMap(([event, groups]) =>
      groups.flatMap((group) => group.hooks.map(({ command }) => ({ event, matcher: group.matcher || t("ui.pane.hook.every_tool"), command }))),
    );
  } catch {
    return null;
  }
}

type InstallStep = "entry" | "secrets";

// The install dialog's steps; the second is only there when the entry holds a
// `${NAME}` to fill.
const INSTALL_STEPS: { id: InstallStep; label: MessageKey }[] = [
  { id: "entry", label: "ui.catalog.install.step.entry" },
  { id: "secrets", label: "ui.catalog.install.step.secrets" },
];

/** A server is a command the app will run, or an address it will send to;
    a hook is a command run on tool calls with no card to approve it. Either is
    shown whole and installed only from here — a server with its secrets typed
    in, on a step of their own so the entry is read before the tokens are. */
function InstallDialog({ entry, onInstall, onClose }: { entry: Entry; onInstall: (secrets: Record<string, string>) => void; onClose: () => void }) {
  const { item } = entry;
  const preview = useCatalogPreview(keyOf(entry));
  const [secrets, setSecrets] = useState<Record<string, string>>({});
  const [step, setStep] = useState<InstallStep>("entry");
  const read = preview?.read;
  const ready = !!read && filled(read.secrets, secrets);
  // The step is there only when the entry has a placeholder to fill.
  const askSecrets = !!read && read.secrets.length > 0;
  const hooks = item.kind === "hooks" && read ? hookLines(read.text) : null;

  return (
    <Modal
      title={t("ui.catalog.install.title", { name: item.name })}
      open
      onClose={onClose}
      footer={
        step === "secrets" ? (
          <>
            <button type="button" className="btn btn-ghost" onClick={() => setStep("entry")}>
              {t("ui.catalog.install.back")}
            </button>
            <button type="button" className="btn btn-primary" disabled={!ready} onClick={() => onInstall(secrets)}>
              {t("ui.catalog.install")}
            </button>
          </>
        ) : (
          <>
            <button type="button" className="btn btn-ghost" onClick={onClose}>
              {t("ui.catalog.cancel")}
            </button>
            {askSecrets ? (
              <button type="button" className="btn btn-primary" onClick={() => setStep("secrets")}>
                {t("ui.catalog.install.next")}
              </button>
            ) : (
              <button type="button" className="btn btn-primary" disabled={!ready} onClick={() => onInstall(secrets)}>
                {t("ui.catalog.install")}
              </button>
            )}
          </>
        )
      }
    >
      {/* `text-scale`: the dialog reads at the user's text size, as a page's
          sheet does — what it asks to read and confirm is content, not a label. */}
      <div className="text-scale">
        {askSecrets && (
          <div className="catalog-install-steps">
            <Steps
              steps={INSTALL_STEPS.map(({ id, label }) => ({ id, label: t(label) }))}
              current={step}
              onGo={setStep}
            />
          </div>
        )}
        {step === "secrets" ? (
          <SecretFields names={read?.secrets ?? []} values={secrets} onChange={setSecrets} target={item.target} />
        ) : (
          <>
            {item.kind === "hooks" ? (
              <p className="catalog-detail-confirm">{t("ui.catalog.install.hooks", { target: item.target ?? "" })}</p>
            ) : (
              <p className="catalog-detail-confirm">{t("ui.catalog.install.mcp", { id: item.id, target: item.target ?? "" })}</p>
            )}
            {item.kind === "mcp" && read && read.projectFiles.length > 0 && (
              <p className="catalog-detail-note">
                {t("ui.catalog.install.projects", { files: read.projectFiles.map((file) => file.path).join(", ") })}
              </p>
            )}
            {preview?.error ? (
              <div className="catalog-detail-error">{preview.error}</div>
            ) : !read ? (
              <div className="catalog-detail-note">{t("ui.catalog.preview.reading")}</div>
            ) : hooks ? (
              hooks.map(({ event, matcher, command }, i) => (
                <div key={i} className="catalog-hook">
                  <div className="catalog-hook-when">
                    {event} · {matcher}
                  </div>
                  <pre className="catalog-detail-text catalog-server-entry">{command}</pre>
                </div>
              ))
            ) : (
              <pre className="catalog-detail-text catalog-server-entry">{read.text}</pre>
            )}
          </>
        )}
        <p className="modal-note">{t("ui.catalog.layout.note", { target: item.target ?? "" })}</p>
      </div>
    </Modal>
  );
}

/** What went wrong reading a source, if anything; a source read well says nothing — its name is on each card. */
function SourceLine({ source }: { source: CatalogSource }) {
  if (!source.error && source.problems.length === 0) return null;
  return (
    <div className="catalog-source">
      {source.error && (
        <div className="catalog-source-error">
          {sourceName(source.url)}: {source.fetchedAt !== null ? t("ui.catalog.source.stale") : ""}
          {source.error}
        </div>
      )}
      {source.problems.length > 0 && (
        <details className="catalog-problems">
          <summary>
            {t("ui.catalog.problems" as PluralBase, { count: source.problems.length })}
          </summary>
          <ul>
            {source.problems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

/** Skills, commands, runbooks, MCP servers and hooks published to the
    catalogs (docs/32-catalog.md), and installing them — and the app's own
    features (docs/33-features.md), turned on here. */
export function CatalogPage({ item }: PageContext) {
  const { sources, loading, error, refresh, busy, failed, install, remove, update } = useCatalog();
  const features = useFeatures();
  const [tab, setTab] = useState<Tab>(() => tabOf(item) ?? "all");
  // Opened on a kind — from the MCP pane — the page lands on that kind's tab,
  // and a later opening on another kind moves it there.
  useEffect(() => {
    const wanted = tabOf(item);
    if (wanted) setTab(wanted);
  }, [item]);
  const [query, setQuery] = useState("");
  const [open, setOpenEntry] = useState<EntryKey | null>(null);
  const [openFeature, setOpenFeatureId] = useState<string | null>(null);
  // One panel at a time: an entry's or a feature's.
  const setOpen = (key: EntryKey | null) => {
    setOpenEntry(key);
    setOpenFeatureId(null);
  };
  const setOpenFeature = (id: string | null) => {
    setOpenFeatureId(id);
    setOpenEntry(null);
  };
  const [asking, setAsking] = useState<EntryKey | null>(null);
  const [updating, setUpdating] = useState<EntryKey | null>(null);

  const entries: Entry[] = (sources ?? []).flatMap((source) => source.items.map((item) => ({ item, source: source.url })));
  const found = entries.filter((entry) => matches(entry, query));
  // A feature with `within` is a switch in another feature's panel, not a card of its own;
  // an always-on one is one the app does for everyone — no card, nothing to choose.
  const featuresFound = tab === "all" || tab === "features" ? features.features.filter((f) => !f.within && !f.alwaysOn && featureMatches(f, query)) : [];
  const shownFeature = features.features.find((f) => f.id === openFeature) ?? null;
  const sections = KINDS.filter(({ kind }) => tab === "all" || tab === kind)
    .map((k) => ({ ...k, entries: found.filter(({ item }) => item.kind === k.kind) }))
    .filter(({ entries }) => entries.length > 0);
  // Looked up again on every list, so the panel shows the state after an action.
  const shown = entries.find((entry) => sameEntry(keyOf(entry), open)) ?? null;
  const asked = entries.find((entry) => sameEntry(keyOf(entry), asking)) ?? null;
  const toUpdate = entries.find((entry) => sameEntry(keyOf(entry), updating)) ?? null;
  useT();
  const onInstall = (key: EntryKey) => (asks(key.kind) ? setAsking(key) : void install(key));

  return (
    <Page
      title={t("ui.catalog.page")}
      tour="catalog-page"
      bar={
        <>
          <div className="catalog-tabs" role="tablist" aria-label={t("ui.catalog.kind")} data-tour="catalog-tabs">
            {TABS.map(({ value, label }) => (
              <button
                key={value}
                type="button"
                role="tab"
                aria-selected={tab === value}
                className={tab === value ? "active" : undefined}
                onClick={() => setTab(value)}
              >
                {t(label)}
              </button>
            ))}
          </div>
          <label className="catalog-search">
            <Search size={14} />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("ui.catalog.search")} aria-label={t("ui.catalog.search.aria")} />
          </label>
          <button type="button" className="catalog-refresh" onClick={() => void refresh()} disabled={loading} title={t("ui.catalog.refresh.title")} aria-label={t("ui.catalog.refresh")}>
            <RefreshCw size={15} className={loading ? "catalog-spin" : undefined} />
          </button>
        </>
      }
      sheet={
        shownFeature ? (
          <FeatureDetails
            key={shownFeature.id}
            feature={shownFeature}
            children={features.features.filter((f) => f.within === shownFeature.id)}
            error={features.error}
            onSet={(id, on) => void features.set(id, on)}
            onSetTools={(on) => void features.setTools(shownFeature.id, on)}
            onSetLayoutSwitch={(on) => void features.setLayoutSwitch(on)}
            onDeleteData={(id) => void features.deleteData(id)}
            onClose={() => setOpenFeature(null)}
          />
        ) : (
          shown && (
            <Details
              key={`${shown.source}/${shown.item.kind}/${shown.item.id}`}
              entry={shown}
              busy={busy}
              error={failed && sameEntry(failed.entry, open) ? failed.error : null}
              onInstall={onInstall}
              onRemove={(key) => void remove(key)}
              onUpdate={setUpdating}
              onClose={() => setOpen(null)}
            />
          )
        )
      }
    >
      {error && <div className="catalog-source-error">{error}</div>}
      {/* An action's failure, when its panel is not open to say so. */}
      {failed && !sameEntry(failed.entry, open) && <div className="catalog-source-error">{failed.error}</div>}
      {sources === null
        ? !error && <div className="catalog-empty">{t("ui.catalog.reading")}</div>
        : sources.map((source) => <SourceLine key={source.url} source={source} />)}

      {featuresFound.length > 0 && (
        <section className="catalog-section" aria-label={t("ui.catalog.section.features")}>
          <div className="catalog-section-head">
            <h2>{t("ui.catalog.section.features")}</h2>
          </div>
          <div className="catalog-grid">
            {featuresFound.map((feature) => (
              <FeatureCard
                key={feature.id}
                feature={feature}
                selected={feature.id === openFeature}
                onOpen={() => setOpenFeature(feature.id)}
                onTurnOn={() => void features.set(feature.id, true)}
              />
            ))}
          </div>
        </section>
      )}
      {sections.map(({ kind, label, icon, entries }) => {
        const cut = tab === "all" && entries.length > PREVIEW;
        return (
          <section key={kind} className="catalog-section" aria-label={t(label)}>
            <div className="catalog-section-head">
              <h2>{t(label)}</h2>
            </div>
            <div className="catalog-grid">
              {(cut ? entries.slice(0, PREVIEW - 1) : entries).map((entry) => (
                <Card
                  key={`${entry.source}/${kind}/${entry.item.id}`}
                  entry={entry}
                  icon={icon}
                  selected={sameEntry(keyOf(entry), open)}
                  onOpen={() => setOpen(keyOf(entry))}
                  busy={busy}
                  onInstall={onInstall}
                />
              ))}
              {/* The rest of the list, as the grid's last card: the cut is visible where the cards are. */}
              {cut && (
                <button type="button" className="catalog-card catalog-card-all" onClick={() => setTab(kind)}>
                  {t("ui.catalog.card.show_all", { count: entries.length })} <ArrowRight size={14} />
                </button>
              )}
            </div>
          </section>
        );
      })}
      {asked && (
        <InstallDialog
          key={`${asked.source}/${asked.item.kind}/${asked.item.id}`}
          entry={asked}
          onClose={() => setAsking(null)}
          onInstall={(secrets) => {
            setAsking(null);
            void install(keyOf(asked), secrets);
          }}
        />
      )}
      {toUpdate && (
        <UpdateDialog
          key={`${toUpdate.source}/${toUpdate.item.kind}/${toUpdate.item.id}`}
          entry={toUpdate}
          onClose={() => setUpdating(null)}
          onUpdate={(secrets) => {
            setUpdating(null);
            void update(keyOf(toUpdate), secrets);
          }}
        />
      )}
      {sources !== null && entries.length > 0 && sections.length === 0 && featuresFound.length === 0 && (
        <PageEmpty icon={Store}>{query.trim() ? t("ui.catalog.empty.matches", { query: query.trim() }) : t("ui.catalog.empty.kind")}</PageEmpty>
      )}
    </Page>
  );
}

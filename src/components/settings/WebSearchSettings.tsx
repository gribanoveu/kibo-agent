import { t, type MessageKey } from "../../lib/ui/i18n";
import { useEffect, useState } from "react";
import { openExternal } from "../../lib/window/window";
import { ExternalLink } from "lucide-react";
import { useWebSearchKey } from "../../hooks/settings/useWebSearchKey";
import { describeUsage, type WebSearchBackend, type WebSearchPlace } from "../../lib/settings/settings";
import "./WebSearchSettings.css";
import "../ui/Segmented.css";

const KEYS_PAGE = "https://app.tavily.com";

const BACKENDS: { value: WebSearchBackend; label: MessageKey }[] = [
  { value: "off", label: "ui.web.backend.off" },
  { value: "searxng", label: "ui.web.backend.searxng" },
  { value: "tavily", label: "ui.web.backend.tavily" },
];

const PLACES: { value: WebSearchPlace; label: MessageKey }[] = [
  { value: "chat", label: "ui.web.place.chat" },
  { value: "agent", label: "ui.web.place.agent" },
];

/**
 * Settings → Web search: which search `webSearch` asks in a chat and in a folder, SearXNG's address
 * when either uses it, and the Tavily key when either is Tavily's. The key goes in and never comes back.
 */
export function WebSearchSettings() {
  const { backends, choose, searxng, saveSearxng, hasKey, usage, error, save } = useWebSearchKey();
  const uses = (backend: WebSearchBackend) => backends !== null && (backends.chat === backend || backends.agent === backend);
  const [key, setKey] = useState("");
  const [address, setAddress] = useState(searxng);
  // The saved address arrives after the first render, and comes back cleaned up after a save.
  useEffect(() => setAddress(searxng), [searxng]);

  return (
    <>
      <h3 className="settings-title">{t("ui.settings.websearch")}</h3>
      <p className="modal-note web-search-intro">
        {t("ui.web.intro")}
      </p>

      {PLACES.map((place) => (
        <div className="modal-field" key={place.value}>
          <label>{t(place.label)}</label>
          <div className="segmented" role="radiogroup" aria-label={t("ui.web.asks", { place: t(place.label) })}>
            {BACKENDS.map(({ value, label }) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={backends?.[place.value] === value}
                className={`segment${backends?.[place.value] === value ? " active" : ""}`}
                onClick={() => void choose(place.value, value)}
              >
                {t(label)}
              </button>
            ))}
          </div>
        </div>
      ))}
      <p className="modal-note settings-hint">
        {t("ui.web.note")}
      </p>

      {uses("searxng") && (
        <form
          className="web-search-key"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            void saveSearxng(address);
          }}
        >
          <div className="modal-field">
            <label htmlFor="searxng-url">{t("ui.web.searxng")}</label>
            <input id="searxng-url" value={address} placeholder="http://localhost:8080/" onChange={(e) => setAddress(e.target.value)} />
          </div>
          <p className="modal-note settings-hint">{t("ui.web.searxng.hint")}</p>
          <div className="web-search-actions">
            <button type="submit" className="btn btn-primary" disabled={!address.trim() || address === searxng}>
              {t("ui.web.searxng.save")}
            </button>
          </div>
        </form>
      )}

      {uses("tavily") && (
        <form
          className="web-search-key"
          noValidate
          onSubmit={async (e) => {
            e.preventDefault();
            if (await save(key)) setKey("");
          }}
        >
          <div className="modal-field">
            <label htmlFor="web-search-key">{t("ui.web.key")}</label>
            <input
              id="web-search-key"
              type="password"
              value={key}
              placeholder={hasKey ? t("ui.web.key.stored") : t("ui.web.key.none")}
              onChange={(e) => setKey(e.target.value)}
            />
          </div>
          {usage && <p className="modal-note settings-hint">{describeUsage(usage)}</p>}
          <div className="web-search-actions">
            <button type="submit" className="btn btn-primary" disabled={!key.trim()}>
              {t("ui.web.key.save")}
            </button>
            {hasKey && (
              <button type="button" className="btn btn-ghost" onClick={() => save("")}>
                {t("ui.web.key.remove")}
              </button>
            )}
            <button type="button" className="btn btn-ghost" title={KEYS_PAGE} onClick={() => void openExternal(KEYS_PAGE)}>
              <ExternalLink size={13} />
              {t("ui.web.key.get")}
            </button>
          </div>
        </form>
      )}
      {error && <p className="modal-note settings-hint settings-error">{error}</p>}
    </>
  );
}

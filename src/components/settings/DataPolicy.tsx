import { t, type PluralBase } from "../../lib/ui/i18n";
import type { HookItem } from "../../lib/config/agentHooks";
import type { McpServerItem } from "../../lib/config/mcp";
import type { ProviderView } from "../../lib/settings/settings";
import "./DataPolicy.css";

// Where the workspace's contents can go, drawn from what is configured right
// now. The policy it summarises is `docs/08-data-policy.md`; each row names an
// exit and who opened it.

type Props = {
  provider: ProviderView | null;
  debugLogging: boolean;
  /** `null` while not loaded yet. */
  mcpServers: McpServerItem[] | null;
  hooks: HookItem[] | null;
};

/** The host a request goes to — what the user would recognise. */
function host(baseUrl: string): string {
  try {
    return new URL(baseUrl).host || baseUrl;
  } catch {
    return baseUrl;
  }
}

function listed(names: string[]): string {
  return names.length <= 3 ? names.join(", ") : t("ui.data.more" as PluralBase, { names: names.slice(0, 3).join(", "), count: names.length - 3 });
}

export function DataPolicy({ provider, debugLogging, mcpServers, hooks }: Props) {
  // A server reached at a URL names its host: that is where the call goes.
  const enabled =
    mcpServers
      ?.filter((server) => server.enabled)
      .map((server) => (/^https?:\/\//i.test(server.command) ? `${server.name} (${host(server.command)})` : server.name)) ?? null;
  const rows: { name: string; value: string; note: string }[] = [
    {
      name: t("ui.policy.provider"),
      value: provider ? `${host(provider.baseUrl)} (${provider.id})` : t("ui.policy.provider.none"),
      note: t("ui.policy.provider.note"),
    },
    {
      name: t("ui.policy.mcp"),
      value: enabled === null ? "…" : enabled.length ? listed(enabled) : t("ui.policy.mcp.none"),
      note: t("ui.policy.mcp.note"),
    },
    {
      name: t("ui.policy.hooks"),
      value:
        hooks === null
          ? "…"
          : hooks.length
            ? t("ui.policy.hooks.count" as PluralBase, { count: hooks.length })
            : t("ui.policy.hooks.none"),
      note: t("ui.policy.hooks.note"),
    },
    {
      name: t("ui.policy.catalog"),
      value: t("ui.policy.catalog.value"),
      note: t("ui.policy.catalog.note"),
    },
    {
      name: t("ui.policy.commands"),
      value: t("ui.policy.commands.value"),
      note: t("ui.policy.commands.note"),
    },
    {
      name: t("ui.policy.log"),
      value: debugLogging ? t("ui.policy.log.on") : t("ui.policy.log.off"),
      note: debugLogging ? t("ui.policy.log.on.note") : t("ui.policy.log.off.note"),
    },
  ];

  return (
    <section className="data-policy" aria-label={t("ui.policy.title")}>
      <h3 className="data-policy-title">{t("ui.policy.title")}</h3>
      <dl className="data-policy-rows">
        {rows.map((row) => (
          <div className="data-policy-row" key={row.name}>
            <dt>{row.name}</dt>
            <dd>
              <span className="data-policy-value">{row.value}</span>
              <span className="data-policy-note">{row.note}</span>
            </dd>
          </div>
        ))}
      </dl>
      <p className="data-policy-note">
        {t("ui.policy.rest")}
      </p>
    </section>
  );
}

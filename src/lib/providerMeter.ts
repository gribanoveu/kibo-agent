import { locale, t } from "./i18n";
import { invoke } from "@tauri-apps/api/core";
import { inTauri } from "./backend";

/** `domain::provider_balance::ProviderBalance`: what is left on a provider's account. */
export type ProviderBalance = {
  /** The provider's word on whether it still covers a request. */
  available: boolean;
  /** One per currency; amounts as the provider writes them, `"110.00"`. */
  amounts: { currency: string; total: string; granted: string; toppedUp: string }[];
};

/** `domain::provider_meter::AllowanceWindow`: one of OpenCode Go's three windows. */
export type AllowanceWindow = {
  /** Out of 100, as the server rounds it. */
  percent: number;
  /** ISO 8601, as the server writes it. */
  resetsAt: string;
  /** The server's own word that the limit is used up. */
  rateLimited: boolean;
};

/** Go's three windows over one allowance (`docs/88-go-allowance.md`). */
export type Allowance = { rolling: AllowanceWindow; weekly: AllowanceWindow; monthly: AllowanceWindow };

/** `domain::provider_meter::ProviderMeter`: the one answer to what the provider says about its
    limit — `kind` names which. `null` while the feature is off or the provider says nothing. */
export type ProviderMeter = ({ kind: "balance" } & ProviderBalance) | ({ kind: "allowance" } & Allowance);

/** `null` while the feature is off or the provider does not say. */
export async function providerMeter(id: string): Promise<ProviderMeter | null> {
  if (!inTauri()) return null;
  return invoke<ProviderMeter | null>("provider_meter", { id });
}

const SIGNS: Record<string, string> = { CNY: "¥", USD: "$" };

/** The money as the panel writes it: `¥110.00`, or `37.70 AUD` for a currency with no sign. */
const money = (a: { currency: string; total: string }) =>
  SIGNS[a.currency] ? `${SIGNS[a.currency]}${a.total}` : `${a.total} ${a.currency}`;

/** What fills a balance line to the top, per currency: DeepSeek names no limit, and the
    panel draws against 350 ¥ and $50 — a scale of its own (`docs/88-go-allowance.md`,
    decision 2). */
export const BALANCE_FULL: Record<string, number> = { CNY: 350, USD: 50 };

/** The currencies the balance shows, a line each, in this order. */
const BALANCE_SHOWN = ["CNY", "USD"] as const;

/** One currency of the balance drawn as a line of the meter: the money, the share of its
    full that fills the bar, and the small line under it. */
export type BalanceLine = { key: string; value: string; share: number; caption: string; spent: boolean };

/** The balance as the lines the meter shows: a line each for 350 ¥ and $50, both even when
    the account has only one of them; and a spent account with no currency at all
    (`balance_infos: []`) is one line, a dash. */
export function balanceLines(balance: ProviderBalance): BalanceLine[] {
  if (balance.amounts.length === 0) {
    return [
      { key: "none", value: "—", share: 0, caption: balance.available ? "" : t("ui.balance.low"), spent: !balance.available },
    ];
  }
  return BALANCE_SHOWN.map((currency) => {
    const held = balance.amounts.find((a) => a.currency === currency);
    const total = held ? Number(held.total) : 0;
    const full = BALANCE_FULL[currency] ?? 1;
    return {
      key: currency,
      value: money(held ?? { currency, total: "0.00" }),
      share: Number.isFinite(total) ? Math.max(0, total / full) : 0,
      caption: t("ui.balance.of", { limit: `${full} ${SIGNS[currency]}` }),
      spent: !balance.available,
    };
  });
}

/** The balance row's title: every currency in full with its own code, and why it is
    red. Neither how much was granted or topped up nor a heading of its own — the row's
    heading and label say that (`docs/88-go-allowance.md`, decision 2). */
export function balanceTitle(balance: ProviderBalance): string {
  const lines = balance.amounts.map((a) => `${a.total} ${a.currency}`);
  if (!balance.available) lines.push(t("ui.balance.low"));
  return lines.join("\n");
}

/** One line of Go's allowance: the window, the share left (what the line is filled
    to), the small line under the bar (`caption`), and what the title says. */
export type AllowanceRow = { key: keyof Allowance; label: string; left: number; value: string; caption: string; title: string; spent: boolean };

const WINDOWS: { key: keyof Allowance; label: "ui.allowance.rolling" | "ui.allowance.weekly" | "ui.allowance.monthly" }[] = [
  { key: "rolling", label: "ui.allowance.rolling" },
  { key: "weekly", label: "ui.allowance.weekly" },
  { key: "monthly", label: "ui.allowance.monthly" },
];

/** The server's ISO 8601 in the reader's clock; as written when it is not a date. */
export function resetAt(iso: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return iso;
  return at.toLocaleString(locale(), { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

/** Go's three windows as the panel's lines: one per window in the order the window
    shows — the 5-hour one, the week's, the month's. The server reports what is used;
    the line shows what is left, so it starts full and empties as the window goes. */
export function allowanceRows(allowance: Allowance): AllowanceRow[] {
  return WINDOWS.map(({ key, label }) => {
    const window = allowance[key];
    const left = Math.max(0, 100 - window.percent);
    const at = resetAt(window.resetsAt);
    const lines = [t("ui.allowance.line", { percent: left, at })];
    if (window.rateLimited) lines.push(t("ui.allowance.reached"));
    return {
      key,
      label: t(label),
      left,
      value: `${left}%`,
      caption: window.rateLimited ? t("ui.allowance.reached") : t("ui.allowance.resets", { at }),
      title: lines.join("\n"),
      spent: window.rateLimited,
    };
  });
}

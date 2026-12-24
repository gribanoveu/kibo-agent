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

/** `¥110.00 · $2.50` — the balance row. A currency with nothing on it is left
    out (the title still has it), unless every one is empty. */
export function balanceText(balance: ProviderBalance): string {
  const held = balance.amounts.filter((a) => Number(a.total) !== 0);
  return (held.length > 0 ? held : balance.amounts.slice(0, 1))
    .map((a) => (SIGNS[a.currency] ? `${SIGNS[a.currency]}${a.total}` : `${a.total} ${a.currency}`))
    .join(" · ");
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

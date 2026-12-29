import { locale, t } from "../ui/i18n";
import { invoke } from "@tauri-apps/api/core";
import { inTauri } from "../ui/backend";

/** `domain::llm::provider_balance::ProviderBalance`: what is left on a provider's account. */
export type ProviderBalance = {
  /** The provider's word on whether it still covers a request. */
  available: boolean;
  /** One per currency; amounts as the provider writes them, `"110.00"`. */
  amounts: { currency: string; total: string; granted: string; toppedUp: string }[];
};

/** `domain::llm::provider_meter::AllowanceWindow`: one of OpenCode Go's three windows. */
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

/** `domain::llm::provider_meter::ProviderMeter`: the one answer to what the provider says about its
    limit — `kind` names which. `null` while the feature is off or the provider says nothing. */
export type ProviderMeter = ({ kind: "balance" } & ProviderBalance) | ({ kind: "allowance" } & Allowance);

/** `null` while the feature is off or the provider does not say. */
export async function providerMeter(id: string): Promise<ProviderMeter | null> {
  if (!inTauri()) return null;
  return invoke<ProviderMeter | null>("provider_meter", { id });
}

const SIGNS: Record<string, string> = { CNY: "¥", USD: "$" };

/** The money as the row writes it: `¥110.00`, or `37.70 AUD` for a currency with no sign. */
const money = (a: { currency: string; total: string }) =>
  SIGNS[a.currency] ? `${SIGNS[a.currency]}${a.total}` : `${a.total} ${a.currency}`;

/** `¥110.00 · $2.50` — the balance row. A currency with nothing on it is left
    out (the title still has it), unless every one is empty. */
export function balanceText(balance: ProviderBalance): string {
  const held = balance.amounts.filter((a) => Number(a.total) !== 0);
  return (held.length > 0 ? held : balance.amounts.slice(0, 1)).map(money).join(" · ");
}

/** The balance row's title: every currency in full with its own code, and why it is
    red. Neither how much was granted or topped up nor a heading of its own — the row's
    label says that (`docs/88-go-allowance.md`, decision 2). */
export function balanceTitle(balance: ProviderBalance): string {
  const lines = balance.amounts.map((a) => `${a.total} ${a.currency}`);
  if (!balance.available) lines.push(t("ui.balance.low"));
  return lines.join("\n");
}

/** One row of Go's allowance: the window, what is left of it, the reset's countdown and what the title says. */
export type AllowanceRow = { key: keyof Allowance; label: string; value: string; resetIn: string; title: string; spent: boolean };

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

/** Go's three windows as the meter's rows: one per window in the order the window
    shows — the 5-hour one, the week's, the month's. The server reports what is used;
    the row shows what is left, and the reset when it is spelled out. */
export function allowanceRows(allowance: Allowance, now: number = Date.now()): AllowanceRow[] {
  return WINDOWS.map(({ key, label }) => {
    const window = allowance[key];
    const left = Math.max(0, 100 - window.percent);
    const lines = [t("ui.allowance.line", { percent: left, at: resetAt(window.resetsAt) })];
    if (window.rateLimited) lines.push(t("ui.allowance.reached"));
    return { key, label: t(label), value: `${left}%`, resetIn: resetInText(window.resetsAt, now), title: lines.join("\n"), spent: window.rateLimited };
  });
}

/** How long until a reset, in compact units (`3h 12m`, `2d 4h`); `""` when the
    server's reset is not a date. The short units read the same for every number
    («ч», «мин», «д» and `h`/`m`/`d`), so no plural forms are needed. Computed when
    the rows are drawn or re-read — a clock timer just for this would be polling. */
export function resetInText(iso: string, now: number = Date.now()): string {
  const at = new Date(iso).getTime();
  if (Number.isNaN(at)) return "";
  const minutes = Math.max(0, Math.ceil((at - now) / 60_000));
  const days = Math.floor(minutes / (24 * 60));
  const hours = Math.floor((minutes % (24 * 60)) / 60);
  if (days > 0) return t("ui.allowance.dur_dh", { d: days, h: hours });
  if (hours > 0) return t("ui.allowance.dur_hm", { h: hours, m: minutes % 60 });
  return t("ui.allowance.dur_m", { m: minutes });
}

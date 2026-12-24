import { ClockFading, Gauge, Wallet } from "lucide-react";
import { t } from "../../../lib/ui/i18n";
import { allowanceRows, balanceText, balanceTitle, type ProviderMeter } from "../../../lib/settings/providerMeter";
import { InfoTip } from "../../ui/InfoTip";
import "./ProviderMeter.css";

/** The provider's limit in the model panel (`docs/88-go-allowance.md`): rows in the
    panel's own manner — an icon, what is left on the account or one of Go's three
    windows, the figure at the right — no bars: the panel is where a provider is picked,
    and a number on a row says enough beside the model. A row's longer words — the reset,
    the currencies, why it is red — stay in its `title`; a failed read says why beside
    its name, where a keyboard reaches it. */
export function ProviderMeterRows({ meter, error }: { meter: ProviderMeter | null; error: string | null }) {
  if (error) {
    const why = t("ui.meter.with_error", { reason: error });
    return (
      <div className="provider-meter-row" title={why}>
        <Gauge size={14} />
        <span className="provider-meter-name">
          {t("ui.ctx.meter")}
          <InfoTip text={why} />
        </span>
        <span className="provider-meter-value">—</span>
      </div>
    );
  }
  if (!meter) return null;
  if (meter.kind === "balance") {
    return (
      <div className="provider-meter-row" title={balanceTitle(meter)}>
        <Wallet size={14} />
        <span className="provider-meter-name">{t("ui.ctx.balance")}</span>
        <span className={meter.available ? "provider-meter-value" : "provider-meter-value spent"}>
          {balanceText(meter) || "—"}
        </span>
      </div>
    );
  }
  return (
    <>
      {allowanceRows(meter).map((row) => (
        <div key={row.key} className="provider-meter-row" title={row.title}>
          <ClockFading size={14} />
          <span className="provider-meter-name">{`${t("ui.allowance.quota")} · ${row.label}`}</span>
          <span className={row.spent ? "provider-meter-value spent" : "provider-meter-value"}>{row.value}</span>
        </div>
      ))}
    </>
  );
}

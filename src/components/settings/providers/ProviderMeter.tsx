import { ClockFading, Gauge, Wallet } from "../../icons";
import { t } from "../../../lib/ui/i18n";
import { allowanceRows, balanceText, balanceTitle, type ProviderMeter } from "../../../lib/settings/providerMeter";
import { InfoTip } from "../../ui/InfoTip";
import "./ProviderMeter.css";

/** The provider's limit in the model panel (`docs/88-go-allowance.md`): a row for
    the account's balance, or one group for Go's three windows under a single clock
    and a "quota remaining" heading — the figure at the right, no bars: the panel is
    where a provider is picked, and a number on a row says enough beside the model.
    A row's longer words — the reset, the currencies, why it is red — stay in its
    `title`; a failed read says why beside its name, where a keyboard reaches it. */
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
  // One heading says whose share and that it is what is left; the three windows
  // under it name only their span and figure, with no repeated icon or "Quota".
  const heading = t("ui.allowance.remaining");
  return (
    <div className="provider-meter-group" role="group" aria-label={heading}>
      <div className="provider-meter-group-head">
        <ClockFading size={14} />
        <span>{heading}</span>
      </div>
      {allowanceRows(meter).map((row) => (
        <div key={row.key} className="provider-meter-row" title={row.title}>
          <span className="provider-meter-name">
            {row.label}
            {row.resetIn && <span className="provider-meter-reset">{t("ui.allowance.reset_in", { time: row.resetIn })}</span>}
          </span>
          <span className={row.spent ? "provider-meter-value spent" : "provider-meter-value"}>{row.value}</span>
        </div>
      ))}
    </div>
  );
}

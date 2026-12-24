import { t } from "../lib/i18n";
import { allowanceRows, balanceText, balanceTitle, type ProviderMeter } from "../lib/providerMeter";
import { InfoTip } from "./InfoTip";
import "./ProviderMeter.css";

/** The provider's meter as rows of the context ring's panel (`docs/88-go-allowance.md`):
    DeepSeek's balance or OpenCode Go's three allowance windows, decided by the host of
    the provider chosen; nothing while the read says the provider has none, a dash with
    the reason when the read failed. What a row holds beyond its label and number —
    currencies, the reset time, why it is red — is in the row's `title` and beside the
    label in an `InfoTip`, which a keyboard can reach. */
export function ProviderMeterRows({ meter, error }: { meter: ProviderMeter | null; error: string | null }) {
  if (error) {
    const why = t("ui.meter.with_error", { reason: error });
    return (
      <div className="ctx-meter">
        <dl className="ctx-rows">
          <div title={why}>
            <dt>
              <i className="ctx-dot ctx-dot--meter" />
              {t("ui.ctx.meter")}
              <InfoTip text={why} />
            </dt>
            <dd>—</dd>
          </div>
        </dl>
      </div>
    );
  }
  if (!meter) return null;
  if (meter.kind === "balance") {
    const detail = balanceTitle(meter);
    // A spent account can come back with no currency at all (`balance_infos: []`):
    // the row stays, with the panel's dash where a number would be.
    const held = balanceText(meter) || "—";
    return (
      <div className="ctx-meter">
        <dl className="ctx-rows">
          <div title={detail}>
            <dt>
              <i className="ctx-dot ctx-dot--meter" />
              {t("ui.ctx.balance")}
              <InfoTip text={detail} />
            </dt>
            <dd className={meter.available ? undefined : "spent"}>{held}</dd>
          </div>
        </dl>
      </div>
    );
  }
  return (
    <div className="ctx-meter">
      <p className="ctx-note">{t("ui.ctx.allowance")}</p>
      <dl className="ctx-rows">
        {allowanceRows(meter).map((row) => (
          <div key={row.key} title={row.title}>
            <dt>
              <i className="ctx-dot ctx-dot--meter" />
              {row.label}
              <InfoTip text={row.title} />
            </dt>
            <dd className={row.spent ? "spent" : undefined}>{row.value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

import { t } from "../lib/i18n";
import { allowanceRows, balanceText, balanceTitle, type ProviderMeter } from "../lib/providerMeter";
import { InfoTip } from "./InfoTip";
import "./ProviderMeter.css";

/** The provider's meter in the context ring's panel (`docs/88-go-allowance.md`):
    DeepSeek's balance under a heading that names it — as Go's allowance stands under its
    own — or OpenCode Go's three allowance windows as the window itself is drawn: a head
    with the share left, the fill bar, and a small line under it with the reset — the
    server reports what is used, the line starts full and empties as the window goes.
    Chosen by the host of the provider; nothing while the read says the provider has none,
    a dash with the reason when it read failed. What a balance holds beyond its label and
    number — currencies, why it is red — is in its `title` and beside the label in an
    `InfoTip`, which a keyboard can reach; a window's own facts are written out. */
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
        <p className="ctx-note">{t("ui.ctx.deepseek")}</p>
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
      <div className="ctx-allowance">
        {allowanceRows(meter).map((row) => (
          <div key={row.key} className="ctx-allowance-window" title={row.title}>
            <div className="ctx-allowance-head">
              <span className="ctx-allowance-label">{row.label}</span>
              <span className={row.spent ? "ctx-allowance-percent spent" : "ctx-allowance-percent"}>{row.value}</span>
            </div>
            <div
              className="ctx-allowance-bar"
              role="progressbar"
              aria-label={row.label}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={row.left}
            >
              <span
                className={row.spent ? "ctx-allowance-fill spent" : "ctx-allowance-fill"}
                style={{ width: `${row.left}%` }}
              />
            </div>
            <p className={row.spent ? "ctx-allowance-total spent" : "ctx-allowance-total"}>{row.caption}</p>
          </div>
        ))}
      </div>
    </div>
  );
}

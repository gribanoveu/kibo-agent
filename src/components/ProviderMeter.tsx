import { t } from "../lib/i18n";
import { allowanceRows, balanceLines, balanceTitle, type ProviderMeter } from "../lib/providerMeter";
import { InfoTip } from "./InfoTip";
import "./ProviderMeter.css";

/** One line of the meter, drawn as the window itself is in `ContextMeter`: a head with
    the value on the right, a fill bar, and a small line under it. Both of the provider's
    answers borrow it — Go's three windows filled to the share left, DeepSeek's balance
    filled against the 200 of its own currency. */
function MeterLine({
  label,
  ariaLabel,
  value,
  share,
  caption,
  spent,
  title,
}: {
  label: string;
  /** The bar's own name where the label alone would not tell two lines apart. */
  ariaLabel?: string;
  value: string;
  /** 0..1 — what the bar is filled to. */
  share: number;
  caption: string;
  spent: boolean;
  title: string;
}) {
  const percent = Math.min(100, Math.max(0, Math.round(share * 100)));
  return (
    <div className="ctx-meter-line" title={title}>
      <div className="ctx-meter-head">
        <span className="ctx-meter-label">{label}</span>
        <span className={spent ? "ctx-meter-value spent" : "ctx-meter-value"}>{value}</span>
      </div>
      <div
        className="ctx-meter-bar"
        role="progressbar"
        aria-label={ariaLabel ?? label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
      >
        <span className={spent ? "ctx-meter-fill spent" : "ctx-meter-fill"} style={{ width: `${percent}%` }} />
      </div>
      {caption !== "" && <p className={spent ? "ctx-meter-total spent" : "ctx-meter-total"}>{caption}</p>}
    </div>
  );
}

/** The provider's meter in the context ring's panel (`docs/88-go-allowance.md`):
    DeepSeek's balance under a heading that names it — as Go's allowance stands under its
    own — as lines like the window's own: Go's three allowance windows filled to the share
    left with the reset written under the bar, DeepSeek's balance filled against the 200
    of its currency (the server reports what is used, the line starts full and empties as
    the window goes). Chosen by the host of the provider; nothing while the read says the
    provider has none, a dash with the reason when it read failed. A line's longer words —
    currencies, why it is red — stay in its `title`. */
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
    return (
      <div className="ctx-meter">
        <p className="ctx-note">{t("ui.ctx.deepseek")}</p>
        <div className="ctx-meter-lines">
          {balanceLines(meter).map((line) => (
            <MeterLine
              key={line.key}
              label={t("ui.ctx.balance")}
              ariaLabel={`${t("ui.ctx.balance")} (${line.key})`}
              value={line.value}
              share={line.share}
              caption={line.caption}
              spent={line.spent}
              title={detail}
            />
          ))}
        </div>
      </div>
    );
  }
  return (
    <div className="ctx-meter">
      <p className="ctx-note">{t("ui.ctx.allowance")}</p>
      <div className="ctx-meter-lines">
        {allowanceRows(meter).map((row) => (
          <MeterLine
            key={row.key}
            label={row.label}
            value={row.value}
            share={row.left / 100}
            caption={row.caption}
            spent={row.spent}
            title={row.title}
          />
        ))}
      </div>
    </div>
  );
}

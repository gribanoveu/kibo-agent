import { t } from "../lib/i18n";
import { useProviderBalance } from "../hooks/useProviderBalance";
import { balanceText, balanceTitle } from "../lib/providerBalance";
import "./ProviderBalance.css";

/** What is left on the account of the provider turns go to — nothing while
    the Catalog's "Provider balance" is off or the provider does not say. */
export function ProviderBalance({ providerId, running }: { providerId: string | null; running: boolean }) {
  const { balance, error } = useProviderBalance(providerId, running);
  if (error) {
    return (
      <span className="provider-balance unknown" title={t("ui.balance.with_error", { reason: error })}>
        —
      </span>
    );
  }
  if (!balance || balance.amounts.length === 0) return null;
  return (
    <span className={`provider-balance${balance.available ? "" : " spent"}`} title={balanceTitle(balance)}>
      <span className="provider-balance-text">{balanceText(balance)}</span>
    </span>
  );
}

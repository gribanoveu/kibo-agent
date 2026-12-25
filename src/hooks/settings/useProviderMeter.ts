import { useEffect, useState } from "react";
import { onFeaturesChanged } from "../../lib/pages/catalog/features";
import { providerMeter, type ProviderMeter } from "../../lib/settings/providerMeter";
import { errorText } from "../../lib/ui/i18n";

/**
 * What `providerId` says about its limit — DeepSeek's balance, OpenCode Go's
 * allowance windows (`docs/88-go-allowance.md`): read when the provider changes,
 * when a feature is turned on or off, and when a turn ends — an answer is what
 * spends it. Nothing is read while a turn runs; the last value stays.
 */
export function useProviderMeter(providerId: string | null, running: boolean) {
  const [meter, setMeter] = useState<ProviderMeter | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [switched, setSwitched] = useState(0);

  useEffect(() => {
    let live = true;
    let unlisten: (() => void) | undefined;
    onFeaturesChanged(() => setSwitched((n) => n + 1)).then((off) => (live ? (unlisten = off) : off()));
    return () => {
      live = false;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    if (running) return;
    if (!providerId) {
      setMeter(null);
      setError(null);
      return;
    }
    let live = true;
    providerMeter(providerId).then(
      (next) => {
        if (!live) return;
        setMeter(next);
        setError(null);
      },
      (e) => {
        if (!live) return;
        setMeter(null);
        setError(errorText(e));
      },
    );
    return () => {
      live = false;
    };
  }, [providerId, running, switched]);

  return { meter, error };
}

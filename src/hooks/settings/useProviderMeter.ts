import { useCallback, useEffect, useRef, useState } from "react";
import { onFeaturesChanged } from "../../lib/pages/catalog/features";
import { providerMeter, type ProviderMeter } from "../../lib/settings/providerMeter";
import { errorText } from "../../lib/ui/i18n";

type MeterRead = { id: string; meter: ProviderMeter | null; error: string | null };

/**
 * What `providerId` says about its limit — DeepSeek's balance, OpenCode Go's
 * allowance windows (`docs/88-go-allowance.md`): read when the provider changes,
 * when a feature is turned on or off, when a turn ends — an answer is what spends
 * it — and when `refresh` is called (the model panel opened, like its model list).
 * Automatic reads do not start while a turn runs; an explicit `refresh` does, and
 * a read already under way is never thrown away. Figures and errors are shown
 * only for the `providerId` they were read for.
 */
export function useProviderMeter(providerId: string | null, running: boolean) {
  const [read, setRead] = useState<MeterRead | null>(null);
  const [switched, setSwitched] = useState(0);
  const seq = useRef(0);
  const currentId = useRef(providerId);
  currentId.current = providerId;

  const load = useCallback((id: string) => {
    // Only a newer read bumps `seq`: a provider switch or a fresh read supersedes
    // an older answer still in flight; `running` changes touch neither.
    const at = ++seq.current;
    providerMeter(id).then(
      (next) => {
        if (at !== seq.current || currentId.current !== id) return;
        setRead({ id, meter: next, error: null });
      },
      (e) => {
        if (at !== seq.current || currentId.current !== id) return;
        setRead({ id, meter: null, error: errorText(e) });
      },
    );
  }, []);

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
    if (running || !providerId) return;
    load(providerId);
  }, [providerId, running, switched, load]);

  const refresh = useCallback(() => {
    if (currentId.current) load(currentId.current);
  }, [load]);

  const own = providerId !== null && read?.id === providerId ? read : null;
  return { meter: own?.meter ?? null, error: own?.error ?? null, refresh };
}

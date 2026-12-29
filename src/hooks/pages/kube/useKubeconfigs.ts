import { useCallback, useEffect, useState } from "react";
import {
  activeKubeconfig,
  kubeSettings,
  pickKubeconfig,
  removeKubeconfig,
  saveKubeconfig,
  setKubeconfigProduction,
  type KubeSettings,
} from "../../../lib/pages/kube/kube";
import { errorText } from "../../../lib/ui/i18n";

/** The kubeconfig files of Settings → Kubernetes, and the one the chat's panel picked. */
export function useKubeconfigs(visible = true) {
  const [settings, setSettings] = useState<KubeSettings | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      setSettings(await kubeSettings());
    } catch (e) {
      setError(errorText(e));
    }
  }, []);

  useEffect(() => {
    if (visible) reload();
  }, [reload, visible]);

  const run = useCallback(
    async (work: () => Promise<void>) => {
      setError(null);
      try {
        await work();
        await reload();
        return true;
      } catch (e) {
        setError(errorText(e));
        return false;
      }
    },
    [reload],
  );

  return {
    configs: settings?.configs ?? [],
    active: activeKubeconfig(settings),
    error,
    save: useCallback((name: string, path: string) => run(() => saveKubeconfig(name, path)), [run]),
    setProduction: useCallback((name: string, production: boolean) => run(() => setKubeconfigProduction(name, production)), [run]),
    remove: useCallback((name: string) => run(() => removeKubeconfig(name)), [run]),
    pick: useCallback((name: string) => run(() => pickKubeconfig(name)), [run]),
  };
}

export type KubeconfigsState = ReturnType<typeof useKubeconfigs>;

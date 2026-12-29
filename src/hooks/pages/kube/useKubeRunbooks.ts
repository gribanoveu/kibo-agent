import { useEffect, useState } from "react";
import { kubeRunbooks, type Runbook } from "../../../lib/pages/kube/kube";
import { errorText } from "../../../lib/ui/i18n";

/** Settings → Kubernetes → Runbooks: read when the pane opens; `error` says why they could not be. */
export function useKubeRunbooks() {
  const [listed, setListed] = useState<{ dir: string; runbooks: Runbook[] }>({ dir: "", runbooks: [] });
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    kubeRunbooks().then(setListed, (e) => setError(errorText(e)));
  }, []);
  return { ...listed, error };
}

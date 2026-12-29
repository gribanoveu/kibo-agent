import { useEffect, useState } from "react";
import { dailyMetrics, METRICS, type DailyMetric } from "../../lib/usage";
import { appVersion } from "../../lib/window/window";
import { errorText } from "../../lib/ui/i18n";

/**
 * Settings → Usage: every counter of every day, read once when the
 * pane opens, and the app version the report is stamped with. Nothing
 * announces a new count — the pane is a look back, and opening it again
 * reads again.
 */
export function useUsage() {
  const [rows, setRows] = useState<DailyMetric[] | null>(null);
  const [version, setVersion] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    dailyMetrics(METRICS).then(setRows, (e) => setError(errorText(e)));
    // The version stamps the report; without the backend there is none.
    appVersion().then(setVersion, () => {});
  }, []);

  return { rows, version, error };
}

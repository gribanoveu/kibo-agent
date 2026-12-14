import { useEffect, useState } from "react";
import { dailyMetrics, usageStats } from "../lib/usage";

/**
 * How many days the pet counts: the days with tokens spent, as the Usage
 * streak counts a day — all of them, not in a row (`docs/81-pet-poof.md`).
 * `null` until read; a metrics file that cannot be read is no days, which is
 * all the Original's look needs.
 */
export function usePetDays(): number | null {
  const [days, setDays] = useState<number | null>(null);
  useEffect(() => {
    let live = true;
    dailyMetrics(["promptTokens", "completionTokens"]).then(
      (rows) => {
        if (live) setDays(usageStats(rows, "all", new Date()).activeDays);
      },
      () => {
        if (live) setDays(0);
      },
    );
    return () => {
      live = false;
    };
  }, []);
  return days;
}

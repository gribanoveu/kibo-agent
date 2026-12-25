import { useCallback, useEffect, useRef, useState } from "react";
import { type RuleListItem, rulesList, setRuleEnabled } from "../../lib/config/skills";
import { errorText } from "../../lib/ui/i18n";

/**
 * The open folder's instruction files, re-read when the tab opens or the
 * folder changes: they are edited in the repository, outside the app.
 */
export function useRules(visible: boolean, workspace: string | null) {
  const [rules, setRules] = useState<RuleListItem[]>([]);
  const [error, setError] = useState<string | null>(null);

  // An answer for a folder left meanwhile is not this one's.
  const shown = useRef(workspace);
  shown.current = workspace;

  const reload = useCallback(async () => {
    try {
      const read = await rulesList(workspace);
      if (shown.current === workspace) setRules(read);
    } catch (e) {
      if (shown.current === workspace) setError(errorText(e));
    }
  }, [workspace]);

  // Another folder's refusal is not this one's.
  useEffect(() => setError(null), [workspace]);

  useEffect(() => {
    if (visible) reload();
  }, [visible, workspace, reload]);

  const setEnabled = useCallback(
    async (path: string, enabled: boolean) => {
      setError(null);
      setRules((list) => list.map((r) => (r.path === path ? { ...r, enabled } : r)));
      try {
        await setRuleEnabled(path, enabled);
      } catch (e) {
        if (shown.current === workspace) setError(errorText(e));
      }
      await reload();
    },
    [reload, workspace],
  );

  return { rules, error, setEnabled };
}

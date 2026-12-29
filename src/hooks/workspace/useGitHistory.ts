import { useCallback, useEffect, useRef, useState } from "react";
import { gitHistory, type GitHistory, onGitChanged } from "../../lib/workspace/git";
import { errorText } from "../../lib/ui/i18n";

/** Commits asked for at a time: the first screen, then each "Load more". */
const PAGE = 50;

/**
 * The open folder's branch and recent commits, read while the History tab is
 * on screen: when it opens, and when the backend says `.git` changed — a
 * commit, a checkout or a fetch, from here or from a terminal.
 */
export function useGitHistory(visible: boolean, workspace: string | null) {
  const [limit, setLimit] = useState(PAGE);
  const [history, setHistory] = useState<GitHistory | null>(null);
  const [error, setError] = useState<string | null>(null);
  // An answer for a folder left meanwhile is not this one's.
  const shown = useRef(workspace);
  shown.current = workspace;

  useEffect(() => {
    setHistory(null);
    setError(null);
  }, [workspace]);

  const load = useCallback(
    () =>
      gitHistory(limit, workspace).then(
        (next) => {
          if (shown.current !== workspace) return;
          setHistory(next);
          setError(null);
        },
        (e) => {
          if (shown.current !== workspace) return;
          setHistory(null);
          setError(errorText(e));
        },
      ),
    [limit, workspace],
  );

  useEffect(() => {
    if (!visible) return;
    void load();
    let stop: (() => void) | undefined;
    let live = true;
    onGitChanged((root) => root === workspace && void load()).then((unlisten) => (live ? (stop = unlisten) : unlisten()));
    return () => {
      live = false;
      stop?.();
    };
  }, [visible, workspace, load]);

  return { history, error, loadMore: () => setLimit((n) => n + PAGE) };
}

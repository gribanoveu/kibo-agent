import { useCallback, useEffect, useRef, useState } from "react";
import { type McpPromptItem, mcpPrompts, startMcpPrompts } from "../../lib/config/mcp";

/** How long a start may take before the menu says it is waiting: servers already running answer at once, and the line would flash. */
const SAY_STARTING_AFTER_MS = 150;

/**
 * The prompts of the MCP servers for the open folder — or, for a folderless
 * chat (`folderless`), the one shared `agent-chats` pool its turns use — for
 * the `/` menu. Read when another folder is opened and when a turn starts or
 * ends — the turn is what starts servers and re-reads their lists. `start`,
 * called as the menu opens, starts the servers not running yet first: typing
 * `/` is asking what there is. A list that cannot be read is no prompts.
 */
export function useMcpPrompts(workspace: string | null, turnStatus: unknown, folderless = false) {
  const [prompts, setPrompts] = useState<McpPromptItem[]>([]);
  const [starting, setStarting] = useState(false);
  // Folderless chats share one pool, so they share one key.
  const poolKey = folderless ? "folderless" : workspace;
  // A start in flight, by pool: another pool's does not hold this one's.
  const pending = useRef<string | null | undefined>(undefined);
  // An answer for a pool left meanwhile is not this one's.
  const shown = useRef(poolKey);
  shown.current = poolKey;
  const take = useCallback((next: McpPromptItem[]) => shown.current === poolKey && setPrompts(next), [poolKey]);

  const reload = useCallback(() => {
    mcpPrompts(workspace, folderless).then(take, () => take([]));
  }, [workspace, folderless, take]);

  useEffect(reload, [workspace, folderless, turnStatus, reload]);

  const start = useCallback(() => {
    if (pending.current === poolKey) return;
    pending.current = poolKey;
    const say = setTimeout(() => shown.current === poolKey && setStarting(true), SAY_STARTING_AFTER_MS);
    startMcpPrompts(workspace, folderless)
      .then(take, () => take([]))
      .finally(() => {
        clearTimeout(say);
        if (pending.current === poolKey) pending.current = undefined;
        if (shown.current === poolKey) setStarting(false);
      });
  }, [workspace, folderless, poolKey, take]);

  // A start of the pool left says nothing over this one.
  useEffect(() => setStarting(false), [workspace, folderless]);

  return { prompts, reload, start, starting };
}

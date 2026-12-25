import { useCallback, useEffect, useState } from "react";
import { deleteHttpSet, deleteHttpSetRow, listHttpSet, renameHttpSet, renameHttpSetKey, saveHttpSetRow, type HttpSet } from "../../../lib/pages/http/httpCommands";
import { errorText } from "../../../lib/ui/i18n";

/** What the page gives the sheet for the sets' changes: what was typed is written first, and then
 * what is read again — a value only its variables, a renamed set or key every collection. */
export type SetChanged = { changed: () => void; renamed: () => void; flush: () => Promise<unknown> };

/**
 * A collection's shared headers (`docs/78`), read when its sheet opens and after every change. The
 * values are the collection's own variables, so what the sheet holds is a copy of the file, and the
 * page is told to read again: every request writes them by reference.
 */
export function useHttpSet(collection: string, on: SetChanged) {
  const [sets, setSets] = useState<HttpSet[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const run = useCallback(
    async (change?: () => Promise<void>, after?: () => void) => {
      try {
        await change?.();
        setSets(await listHttpSet(collection));
        setProblem(null);
        after?.();
      } catch (e) {
        setProblem(errorText(e));
      }
    },
    [collection],
  );

  useEffect(() => {
    void run();
  }, [run]);

  return {
    sets,
    problem,
    saveRow: (set: string, key: string, value: string) => void run(() => saveHttpSetRow(collection, set, key, value), on.changed),
    removeRow: (set: string, key: string) => void run(() => deleteHttpSetRow(collection, set, key), on.changed),
    removeSet: (set: string) => void run(() => deleteHttpSet(collection, set), on.changed),
    // A renamed key or set is written through the collection's references: what is typed and not yet
    // saved goes first, or it would write the old names back over the rename.
    renameKey: (set: string, from: string, to: string) =>
      void run(async () => {
        await on.flush();
        await renameHttpSetKey(collection, set, from, to);
      }, on.renamed),
    renameSet: (from: string, to: string) =>
      void run(async () => {
        await on.flush();
        await renameHttpSet(collection, from, to);
      }, on.renamed),
  };
}

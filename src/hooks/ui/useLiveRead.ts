import { useEffect, useState } from "react";
import { errorText } from "../../lib/ui/i18n";

/**
 * A list the backend owns, read while `on`: when it starts, and again each
 * time `listen`'s event says it changed — the event is a signal to read
 * again, never the state itself (AGENTS.md, "Keeping the frontend current").
 * A read that lands after it stopped listening is dropped. `setValue` and
 * `setError` are for the hook's own actions, which answer with the new list.
 * `key` names what is read — an open folder, say: a new one starts over, and
 * `read` is the one drawn with it.
 */
export function useLiveRead<T>(
  read: () => Promise<T>,
  listen: (changed: () => void) => Promise<() => void>,
  initial: T,
  on = true,
  key = "",
) {
  const [value, setValue] = useState<T>(initial);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!on) return;
    // What failed is the last key's: the new one has not failed yet.
    setError(null);
    let live = true;
    const load = () =>
      read().then(
        (next) => {
          if (!live) return;
          setValue(next);
          setError(null);
        },
        (e) => live && setError(errorText(e)),
      );
    void load();
    let unlisten: (() => void) | undefined;
    listen(() => void load()).then((off) => (live ? (unlisten = off) : off()));
    return () => {
      live = false;
      unlisten?.();
    };
  }, [on, key]);
  return { value, setValue, error, setError };
}

import { useEffect, useState } from "react";
import { saveSearxngUrl, saveWebSearchKey, searxngUrl, setWebSearchBackend, webSearchBackend, type WebSearchBackend, webSearchKeyStatus, type WebSearchPlace, webSearchUsage, type WebUsage } from "../../lib/settings/settings";
import { errorText } from "../../lib/ui/i18n";

/**
 * Settings → Web search: which search a chat and an agent use, where SearXNG is,
 * whether a Tavily key is saved and what it has spent — read when the pane
 * opens and again after a save, which is also how a mistyped key is found out.
 */
export function useWebSearchKey() {
  const [backends, setBackends] = useState<Record<WebSearchPlace, WebSearchBackend> | null>(null);
  const [searxng, setSearxng] = useState("");
  const [hasKey, setHasKey] = useState(false);
  const [usage, setUsage] = useState<WebUsage | null>(null);
  const [error, setError] = useState<string | null>(null);

  const readUsage = () =>
    webSearchUsage().then(
      (read) => {
        setUsage(read);
        setError(null);
      },
      (e) => {
        setUsage(null);
        setError(errorText(e));
      },
    );

  useEffect(() => {
    Promise.all([webSearchBackend("chat"), webSearchBackend("agent")]).then(
      ([chat, agent]) => setBackends({ chat, agent }),
      (e) => setError(errorText(e)),
    );
    searxngUrl().then(setSearxng, (e) => setError(errorText(e)));
    // Fails when the saved keys cannot be read — said here, not shown as "no key".
    webSearchKeyStatus().then(setHasKey, (e) => setError(errorText(e)));
    void readUsage();
  }, []);

  /** Saves `key`, or deletes the stored one when it is empty. */
  const save = async (key: string): Promise<boolean> => {
    try {
      await saveWebSearchKey(key);
      setHasKey(key.trim() !== "");
      setError(null);
      await readUsage();
      return true;
    } catch (e) {
      setError(errorText(e));
      return false;
    }
  };

  /** From the next turn on: the tools are given, or not, per request. */
  const choose = async (place: WebSearchPlace, next: WebSearchBackend) => {
    try {
      await setWebSearchBackend(place, next);
      setBackends((current) => (current ? { ...current, [place]: next } : current));
      setError(null);
    } catch (e) {
      setError(errorText(e));
    }
  };

  /** Saves the SearXNG address; `false` with the reason in `error` when it is not one. */
  const saveSearxng = async (url: string): Promise<boolean> => {
    try {
      setSearxng(await saveSearxngUrl(url));
      setError(null);
      return true;
    } catch (e) {
      setError(errorText(e));
      return false;
    }
  };

  return { backends, choose, searxng, saveSearxng, hasKey, usage, error, save };
}

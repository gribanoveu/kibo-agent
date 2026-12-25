import { useCallback, useEffect, useState } from "react";
import { setUiLanguage, uiLanguage, type UiLanguage } from "../../lib/settings/settings";
import { applyLanguage, errorText } from "../../lib/ui/i18n";

/**
 * The language the app writes its own texts in, as saved, and saving a new
 * one. The store in `lib/i18n` redraws every window from the backend's
 * signal; this holds what the picker shows and puts it back if the save is
 * refused (`docs/65-interface-language.md`, LC-5).
 */
export function useUiLanguage() {
  const [picked, setPicked] = useState<UiLanguage | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    uiLanguage().then(setPicked, (e: unknown) => setError(errorText(e)));
  }, []);

  const choose = useCallback(
    async (next: UiLanguage) => {
      const before = picked;
      // Drawn at once — a picker that waits for the round trip reads as a
      // dead control — and put back if the file cannot be written.
      setPicked(next);
      applyLanguage(next);
      try {
        await setUiLanguage(next);
        setError(null);
      } catch (e) {
        setPicked(before);
        applyLanguage(before ?? "auto");
        setError(errorText(e));
      }
    },
    [picked],
  );

  return { picked, error, choose };
}

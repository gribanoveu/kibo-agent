import { useCallback, useEffect, useRef, useState } from "react";
import { errorText } from "../../lib/ui/i18n";
import { shouldOnboard } from "../../lib/window/onboarding";
import { setOnboarding, type LlmSettings, type OnboardingStatus } from "../../lib/settings/settings";

export function useOnboarding(settings: LlmSettings | null, notify: (message: string) => void) {
  const [open, setOpen] = useState(false);
  const decided = useRef(false);
  const remember = useCallback((status: OnboardingStatus) => {
    void setOnboarding(status).catch((error) => notify(errorText(error)));
  }, [notify]);

  // Decide only on the first read. Saving or removing a provider during
  // this launch must not interrupt either the wizard or Settings.
  useEffect(() => {
    if (decided.current || !settings) return;
    decided.current = true;
    if (!shouldOnboard(settings)) return;
    setOpen(true);
    if (!settings.onboarding) remember("started");
  }, [settings, remember]);

  const dismiss = useCallback(() => {
    remember("dismissed");
    setOpen(false);
  }, [remember]);
  const finish = useCallback(() => {
    remember("finished");
    setOpen(false);
  }, [remember]);

  return { open, dismiss, finish };
}

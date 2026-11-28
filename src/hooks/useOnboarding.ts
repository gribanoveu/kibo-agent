import { useCallback, useEffect, useRef, useState } from "react";
import { shouldOnboard } from "../lib/onboarding";
import type { LlmSettings } from "../lib/settings";
import { isBoolean, useStoredState } from "./useStoredState";

/** The "Skip" flag: this window was asked about setup and said not now. */
const DISMISSED = "atlas-onboarding-dismissed";
/** Walked through to its end — the setup is done, whatever Settings says later. */
const FINISHED = "atlas-onboarding-finished";
/** Opened once, and perhaps left: a setup begun comes back until it is over. */
const STARTED = "atlas-onboarding-started";

/**
 * The first-run screen: whether it is up, and the two ways out of it.
 *
 * The question is answered once per launch, when the settings are first read,
 * and then left alone: removing the last provider in Settings must not throw
 * the screen over the dialog that was just closed. A launch that finds a
 * provider and never opened the screen leaves it alone too; one that opened it
 * and quit before the end brings it back (`docs/66-onboarding.md`).
 */
export function useOnboarding(settings: LlmSettings | null) {
  const [dismissed, setDismissed] = useStoredState(DISMISSED, false, isBoolean);
  const [finished, setFinished] = useStoredState(FINISHED, false, isBoolean);
  const [started, setStarted] = useStoredState(STARTED, false, isBoolean);
  const [open, setOpen] = useState(false);
  // Whether the question has been answered for this launch. The settings
  // arrive after the first render, so there is nothing to answer yet.
  const decided = useRef(false);

  useEffect(() => {
    if (decided.current || settings === null) return;
    decided.current = true;
    if (!shouldOnboard(settings, { dismissed, finished, started })) return;
    setOpen(true);
    // Remembered as begun: a launch that quits here asks again next time.
    if (!started) setStarted(true);
  }, [settings, dismissed, finished, started, setStarted]);

  /** Skipped: remembered, so the next launch opens the app as it is. */
  const dismiss = useCallback(() => {
    setDismissed(true);
    setOpen(false);
  }, [setDismissed]);

  /** Set up: closed, and remembered as done — a provider removed later is not a reason to ask again. */
  const finish = useCallback(() => {
    setFinished(true);
    setOpen(false);
  }, [setFinished]);

  return { open, dismiss, finish };
}

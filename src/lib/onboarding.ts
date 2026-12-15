// When the first-run screen is up, and what it walks through: pure, so the
// rule it rests on is a test of its own.

import type { LlmSettings } from "./settings";
import type { FeatureView } from "./features";

/** The steps, in the order the dots show and Back and Next move. */
export const ONBOARDING_STEPS = ["welcome", "provider", "connect", "extras", "tour"] as const;

export type OnboardingStep = (typeof ONBOARDING_STEPS)[number];

/** What this window remembers about the first run. */
export type OnboardingState = {
  /** Said «Пропустить»: never asked again in this window. */
  dismissed: boolean;
  /** Walked through to its end: never asked again in this window. */
  finished: boolean;
  /** Was opened at least once — a setup begun and left, which comes back. */
  started: boolean;
};

/**
 * Whether to show the screen: the settings have loaded, it was neither skipped
 * nor finished, and either no provider is saved or the screen was opened
 * before. A provider is what makes the app able to answer at all, so its
 * absence asks for setup; but one saved mid-way is not a finished setup —
 * quitting there brings the screen back, until it is finished or skipped.
 * A launch that finds a provider and never started the screen — an upgrade, or
 * a setup done another way — is left alone (`docs/66-onboarding.md`).
 */
export function shouldOnboard(settings: LlmSettings | null, state: OnboardingState): boolean {
  if (settings === null) return false;
  if (state.dismissed || state.finished) return false;
  return settings.providers.length === 0 || state.started;
}

/**
 * Whether the provider at `baseUrl` is DeepSeek itself — the host only, as
 * `domain::provider_balance::is_deepseek` reads it: the name is the user's, and
 * a gateway in front of DeepSeek has none of its own endpoints.
 */
export function isDeepSeek(baseUrl: string): boolean {
  try {
    return new URL(baseUrl.trim()).host.toLowerCase() === "api.deepseek.com";
  } catch {
    return false;
  }
}

/**
 * The feature that asks DeepSeek for something — a balance, a search — so with
 * any other provider it is a switch that changes nothing. Off the wizard's
 * list for that reason alone; the Catalog still offers it.
 */
const DEEPSEEK_ONLY = ["deepseek-api"];

/**
 * What the last step offers: the features the build leaves off that are cards of
 * their own. A setting inside another feature (Meeting notes' Remember voices —
 * a voice print of the people on a call, biometric data consented to in the
 * Catalog deliberately) is turned on there, not by a press on a welcome screen.
 */
export function extrasFor(features: FeatureView[], deepseek: boolean): FeatureView[] {
  return features.filter(
    (one) =>
      !one.defaultOn &&
      !one.within &&
      (deepseek || !DEEPSEEK_ONLY.includes(one.id)),
  );
}

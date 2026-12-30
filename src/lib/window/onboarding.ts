// When the first-run screen is up, and what it walks through: pure, so the
// rule it rests on is a test of its own.

import type { LlmSettings } from "../settings/settings";
import type { FeatureView } from "../pages/catalog/features";

/** The steps, in the order the dots show and Back and Next move. */
export const ONBOARDING_STEPS = ["welcome", "provider", "connect", "extras", "tour"] as const;

export type OnboardingStep = (typeof ONBOARDING_STEPS)[number];

/** A setup left partway through resumes even if a provider was already saved. */
export function shouldOnboard(settings: LlmSettings | null): boolean {
  if (!settings || settings.onboarding === "dismissed" || settings.onboarding === "finished") return false;
  return settings.providers.length === 0 || settings.onboarding === "started";
}

/**
 * Whether the provider at `baseUrl` is DeepSeek itself — the host only, as
 * `domain::llm::provider_balance::is_deepseek` reads it: the name is the user's, and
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
 * their own. Remember voices is left out for a reason of its own — a voice
 * print of the people on a call is biometric data, turned on in the Catalog
 * deliberately, not by a press on a welcome screen.
 */
// Mail also needs a deliberate choice before using the connected account.
const NOT_OFFERED = ["voice-memory", "mail"];

export function extrasFor(features: FeatureView[], deepseek: boolean): FeatureView[] {
  return features.filter(
    (one) =>
      !one.defaultOn &&
      !one.within &&
      !NOT_OFFERED.includes(one.id) &&
      (deepseek || !DEEPSEEK_ONLY.includes(one.id)),
  );
}

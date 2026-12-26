import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { inTauri, requireBackend } from "../ui/backend";
import { language as language_, locale, t } from "../ui/i18n";

// Settings: providers, keys, web search, the shell, how replies are written.

/** Mirrors `domain::ui::settings::DEFAULT_CONTEXT_LIMIT`: what a provider that never set a window gets. */
export const DEFAULT_CONTEXT_LIMIT = 260_000;

/** The wire protocol an endpoint speaks. Absent means OpenAI-compatible. */
export type ProviderKind = "openAiCompatible" | "anthropic";

export type ProviderConfig = {
  id: string;
  kind?: ProviderKind;
  baseUrl: string;
  /** Where the model list is asked for. Unset is `{baseUrl}/models`. */
  modelsUrl?: string | null;
  model?: string | null;
  trustedCertPem?: string | null;
  requestHeaders?: Record<string, string>;
  temperature?: number | null;
  /** Nucleus sampling. Unset sends nothing, leaving the model's default. */
  topP?: number | null;
  maxTokens?: number | null;
  /** The model's context window in tokens. Unset means the app does not know. */
  contextLimit?: number | null;
  reasoningEffort?: string | null;
  /** Whether attached pictures are sent. Unset is off: each goes as a note that it was left out. */
  supportsImages?: boolean;
};

/** A provider as the window sees it: the configuration, plus whether a key is stored. */
export type ProviderView = ProviderConfig & { hasApiKey: boolean };

/** Mirrors `domain::ui::settings::ReplyLanguage`: what the model writes in; `auto` is the interface language's, and it is said like any other. */
export type ReplyLanguage = "auto" | "english" | "russian";

/** Mirrors `domain::ui::settings::UiLanguage`: the language the app's own texts are written in; `auto` follows the system. */
export type UiLanguage = "auto" | "english" | "russian";

/**
 * A `/` command's prompt with the reply language said at its end, as
 * `domain::agents::prompt::with_language_reminder` does for the app's own notes: the
 * prompt is the app's words, usually English, and what the user typed — the
 * one thing in their language — is not what the model gets.
 */
export function withLanguageReminder(prompt: string, language: ReplyLanguage): string {
  // `auto` is the interface language's own, said as plainly as a picked one:
  // a reply left to guess the language answered in Chinese, mid-review.
  const name = language === "auto" ? (language_() === "ru" ? "Russian" : "English") : language === "english" ? "English" : "Russian";
  return `${prompt}\n\n[Reply in ${name}.]`;
}

/**
 * Mirrors `domain::ui::settings::TurnLimits`: `rounds`/`budget` bound one turn,
 * `parallel` the window — how many chats' turns may run at once.
 */
export type TurnLimits = { rounds: number; budget: number; parallel: number };

export const DEFAULT_TURN_LIMITS: TurnLimits = { rounds: 100, budget: 500, parallel: 3 };

/** Mirrors `infra::stores::master_key::KeyStore`: where the key the API keys are sealed under is kept. */
export type KeyStore = "file" | "keychain";

export type OnboardingStatus = "started" | "dismissed" | "finished";

export const AGENT_PROMPTS = ["variant-1", "variant-2"] as const;
export type AgentPrompt = (typeof AGENT_PROMPTS)[number];

export type LlmSettings = {
  onboarding?: OnboardingStatus | null;
  providers: ProviderView[];
  activeProviderId: string | null;
  debugLogging: boolean;
  replyLanguage: ReplyLanguage;
  agentPrompt: AgentPrompt;
  turnLimits: TurnLimits;
  keyStore: KeyStore;
  /** Why the saved API keys cannot be read, when they cannot: then no provider shows a key, though one was saved. */
  keyError?: string | null;
};

/** The provider the data policy names: the open chat's own, else the active
 * one — "where do these messages go" is about the chat in front of you. */
export function policyProvider(settings: LlmSettings | null, chatProviderId: string | null | undefined): ProviderView | null {
  return settings?.providers.find((p) => p.id === (chatProviderId ?? settings.activeProviderId)) ?? null;
}

// Only a standalone browser lacks an application data directory.
const browserSetupKey = "kibo-browser-onboarding";
function browserOnboarding(): OnboardingStatus | null {
  try {
    const status = localStorage.getItem(browserSetupKey);
    return status === "started" || status === "dismissed" || status === "finished" ? status : null;
  } catch {
    return null;
  }
}

export async function setOnboarding(status: OnboardingStatus): Promise<void> {
  if (inTauri()) return invoke<void>("onboarding_set", { status });
  localStorage.setItem(browserSetupKey, status);
}

export async function llmSettings(): Promise<LlmSettings> {
  if (!inTauri()) return { onboarding: browserOnboarding(), providers: [], activeProviderId: null, debugLogging: false, replyLanguage: "auto", agentPrompt: "variant-1", turnLimits: DEFAULT_TURN_LIMITS, keyStore: "file" };
  return invoke<LlmSettings>("llm_settings_get");
}

export async function saveProvider(provider: ProviderConfig, renamedFrom: string | null = null): Promise<void> {
  requireBackend();
  return invoke<void>("llm_provider_save", { provider, renamedFrom });
}

export async function removeProvider(id: string): Promise<void> {
  requireBackend();
  return invoke<void>("llm_provider_remove", { id });
}

/**
 * Sends the key to be sealed. There is no command that reads one back — an
 * empty string deletes the stored one.
 */
export async function saveApiKey(id: string, key: string): Promise<void> {
  requireBackend();
  return invoke<void>("llm_api_key_save", { id, key });
}

/** Where a chat's web search goes: nowhere, the user's SearXNG, or Tavily with the user's key. */
export type WebSearchBackend = "off" | "searxng" | "tavily";

/** Where the web tools are offered, each with its own search: a chat, and an agent in a folder. */
export type WebSearchPlace = "chat" | "agent";

/**
 * The search chosen for `place` in Settings → Web search — or, never chosen: a chat's is
 * Tavily with a key and off without, an agent's is off.
 */
export async function webSearchBackend(place: WebSearchPlace): Promise<WebSearchBackend> {
  requireBackend();
  return invoke<WebSearchBackend>("web_search_backend_get", { place });
}

export async function setWebSearchBackend(place: WebSearchPlace, backend: WebSearchBackend): Promise<void> {
  requireBackend();
  return invoke<void>("web_search_backend_set", { place, backend });
}

/** A shell to pick on Windows, for the agent's commands and the terminal tab. */
export type ShellKind = "cmd" | "windowsPowershell" | "powershell" | "gitBash";

export type ShellChoices = {
  /** Installed here — none off Windows, where there is nothing to pick. */
  options: { kind: ShellKind; program: string }[];
  /** The one in use: the picked one while installed, else Git Bash, else cmd. */
  chosen: ShellKind | null;
};

export async function shellChoices(): Promise<ShellChoices> {
  requireBackend();
  return invoke<ShellChoices>("shell_choices_get");
}

/** From the next command and the next terminal tab on. */
export async function setShell(kind: ShellKind): Promise<void> {
  requireBackend();
  return invoke<void>("shell_set", { kind });
}

/** Where the user's SearXNG answers — `http://localhost:8080/` until one is saved. */
export async function searxngUrl(): Promise<string> {
  requireBackend();
  return invoke<string>("web_search_searxng_url_get");
}

/** Saves the SearXNG address and returns it as kept: with a trailing `/`, without a query. Rejects a non-http(s) one. */
export async function saveSearxngUrl(url: string): Promise<string> {
  requireBackend();
  return invoke<string>("web_search_searxng_url_set", { url });
}

/** Whether a Tavily key is saved for the chat's web search. The key itself never comes back. */
export async function webSearchKeyStatus(): Promise<boolean> {
  requireBackend();
  return invoke<boolean>("web_search_key_status");
}

/** What the saved key has spent this billing cycle; `limit` is null when Tavily sets none. */
export type WebUsage = { plan: string | null; used: number; limit: number | null };

/** "Researcher · 150 of 1,000 credits used this billing cycle, 850 left". */
export function describeUsage({ plan, used, limit }: WebUsage): string {
  const n = (value: number) => value.toLocaleString(locale());
  const spent =
    limit === null
      ? t("ui.web.usage_no_limit", { used: n(used) })
      : t("ui.web.usage", { used: n(used), limit: n(limit), left: n(Math.max(limit - used, 0)) });
  return plan ? `${plan} · ${spent}` : spent;
}

/** Asks Tavily what the saved key has spent — `null` without a key. Rejects when Tavily refuses the key. */
export async function webSearchUsage(): Promise<WebUsage | null> {
  requireBackend();
  return invoke<WebUsage | null>("web_search_usage");
}

/** Seals the Tavily key; an empty string deletes the stored one. */
export async function saveWebSearchKey(key: string): Promise<void> {
  requireBackend();
  return invoke<void>("web_search_key_save", { key });
}

/** Moves the master key to `store`. The system may ask the user before the keychain answers. */
export async function setKeyStore(store: KeyStore): Promise<void> {
  requireBackend();
  return invoke<void>("llm_key_store_set", { store });
}

export async function setActiveProvider(id: string | null): Promise<void> {
  requireBackend();
  return invoke<void>("llm_active_provider_set", { id });
}

export async function setDebugLogging(enabled: boolean): Promise<void> {
  requireBackend();
  return invoke<void>("llm_debug_logging_set", { enabled });
}

export async function setAgentPrompt(prompt: AgentPrompt): Promise<void> {
  requireBackend();
  return invoke<void>("llm_agent_prompt_set", { prompt });
}

export async function setReplyLanguage(language: ReplyLanguage): Promise<void> {
  requireBackend();
  return invoke<void>("llm_reply_language_set", { language });
}

/** The interface language, as saved; `auto` is the system's. */
export async function uiLanguage(): Promise<UiLanguage> {
  if (!inTauri()) return "auto";
  return invoke<UiLanguage>("ui_language_get");
}

/** Every window re-reads it on `ui-language:changed`. */
export async function setUiLanguage(language: UiLanguage): Promise<void> {
  requireBackend();
  return invoke<void>("ui_language_set", { language });
}

/** Mirrors `commands::window::settings::UI_LANGUAGE_EVENT`: the language was saved. */
export const UI_LANGUAGE_EVENT = "ui-language:changed";

export async function onUiLanguageChanged(handler: () => void): Promise<UnlistenFn> {
  if (!inTauri()) return () => {};
  return listen(UI_LANGUAGE_EVENT, () => handler());
}

/** From the next turn on; each limit is at least 1. */
export async function setTurnLimits(limits: TurnLimits): Promise<void> {
  requireBackend();
  return invoke<void>("llm_turn_limits_set", { limits });
}

/** A live call, so it is also what proves the URL and the key are both right. */
export async function listModels(id?: string): Promise<string[]> {
  requireBackend();
  return invoke<string[]>("llm_models_list", { id: id ?? null });
}

/**
 * What `provider` serves, as the form has it now — saved or not. `apiKey`
 * `null` uses the stored key.
 */
export async function probeModels(provider: ProviderConfig, apiKey: string | null): Promise<string[]> {
  requireBackend();
  return invoke<string[]>("llm_models_probe", { provider, apiKey });
}

import { useSyncExternalStore } from "react";
import en from "../../locales/en.json";
import ru from "../../locales/ru.json";
import { inTauri } from "./backend";
import { onUiLanguageChanged, uiLanguage, type UiLanguage } from "../settings/settings";

// The interface language: one catalog per language, `t()` to read it, and a
// store so a window redraws its own texts the moment the setting changes
// (`docs/65-interface-language.md`, LC-5; decisions 2, 3 and 5).

/** The languages the app writes its own texts in. English is the source. */
export type Language = "en" | "ru";

/** Every key the source catalog has: a typo in `t()` is a `tsc` error. */
export type MessageKey = keyof typeof en;

/**
 * A plural group's own key — what `t()` is given when the text has forms
 * (`read_one`, `read_few`, …): the suffix is chosen at the call, from `count`.
 */
export type PluralBase = {
  [K in MessageKey]: K extends `${infer Base}_one` ? Base : never;
}[MessageKey];

type Params = Record<string, string | number>;

const CATALOGS: Record<Language, Record<string, string>> = { en, ru };

/** `auto` on a Russian system is Russian; anything else is English. */
export function resolveLanguage(picked: UiLanguage, system: string = navigator.language): Language {
  if (picked === "english") return "en";
  if (picked === "russian") return "ru";
  return system.toLowerCase().split(/[-_]/)[0] === "ru" ? "ru" : "en";
}

let current: Language = resolveLanguage("auto");
const listeners = new Set<() => void>();

/** The language texts are drawn in right now. */
export function language(): Language {
  return current;
}

/** The locale `Intl` formats numbers and dates with (decision 9). */
export function locale(): string {
  return current === "ru" ? "ru-RU" : "en-US";
}

/** Applies the setting — from the window's first read, or once it changed. */
export function applyLanguage(picked: UiLanguage, system: string = navigator.language): void {
  const next = resolveLanguage(picked, system);
  // What the window says of itself: `<html lang>` is what a reader and the
  // hyphenator go by, and it is not English once the window is Russian. Set
  // even when the language does not move: `auto` on a Russian system resolves
  // to the module's initial `current`, and the page ships `lang="en"`.
  if (typeof document !== "undefined") document.documentElement.lang = next;
  if (next === current) return;
  current = next;
  for (const listener of listeners) listener();
}

/** Subscribed once per drawing component, through `useT()`. */
export function subscribeLanguage(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Reads the window's saved language and follows it from then on: another
 * window saving it, and — while the setting is `auto` — the system's own
 * language changing under an open window. Each window passes its own command:
 * the Markdown window may not call the main one (`capabilities/viewer.json`).
 */
export async function startLanguage(read: () => Promise<UiLanguage> = uiLanguage): Promise<void> {
  applyLanguage(await read());
  if (!inTauri()) return;
  await onUiLanguageChanged(() => systemChange(read));
  window.addEventListener("languagechange", () => void systemChange(read));
}

/**
 * The system's language changed under an open window. The setting is read
 * again rather than assumed to be `auto`: a language the user picked must
 * outlive a change made in the system — only `auto` follows it.
 */
export async function systemChange(read: () => Promise<UiLanguage>): Promise<void> {
  applyLanguage(await read());
}

/**
 * The text for `key`, `{name}` filled from `params`. A key missing from the
 * chosen catalog falls back to English, so a half-translated screen reads
 * rather than breaks (decision 3); a key nobody wrote is shown as itself
 * rather than swallowed.
 *
 * A count takes its plural form when the source catalog has one:
 * `key_one`, `key_few`, `key_many`, `key_other`, chosen by
 * `Intl.PluralRules` — which is what makes Russian's 1 / 2 / 5 right.
 */
export function t(key: MessageKey | PluralBase, params: Params = {}): string {
  const text = lookup(key, params);
  return text === undefined ? key : fill(text, params);
}

function lookup(key: string, params: Params): string | undefined {
  const count = params.count;
  const own = CATALOGS[current];
  const source = CATALOGS.en;
  if (typeof count === "number") {
    const form = `${key}_${new Intl.PluralRules(current).select(count)}`;
    const other = `${key}_other`;
    // The source says which suffixes exist: a language that has fewer forms
    // (`en` has `one` and `other`) still finds its text.
    for (const catalog of [own, source]) {
      for (const candidate of [form, other]) {
        const found = catalog[candidate];
        if (found !== undefined) return found;
      }
    }
  }
  return own[key] ?? source[key];
}

function fill(text: string, params: Params): string {
  return text.replace(/\{(\w+)\}/g, (whole, name: string) => (name in params ? String(params[name]) : whole));
}

/** A failure as it crosses the IPC boundary (`domain::ui::ui_error::UiError`). */
export type UiError = { code: string; params?: Record<string, string>; message?: string };

/**
 * The three choices of the interface language, as both pickers offer them —
 * the first-run screen's and Settings'.
 */
export const UI_LANGUAGE_CHOICES: { value: UiLanguage; label: MessageKey }[] = [
  { value: "auto", label: "ui.settings.language.auto" },
  { value: "english", label: "ui.settings.language.english" },
  { value: "russian", label: "ui.settings.language.russian" },
];

/** A failure with no code behind it, built on this side — a string a hook was handed. */
export function rawError(text: string): UiError {
  return { code: "raw", params: { detail: text }, message: text };
}

/** Whether `value` is a failure with a code — the shape every command rejects with. */
export function isUiError(value: unknown): value is UiError {
  return typeof value === "object" && value !== null && typeof (value as UiError).code === "string";
}

/**
 * What a screen shows for a rejection: the code's text in the interface
 * language, `message` for a code this build's catalog does not know, and a
 * plain string as it is — a turn's own words, an older command, an `Error`.
 */
export function errorText(error: unknown): string {
  if (isUiError(error)) {
    const text = CATALOGS[current][error.code] ?? CATALOGS.en[error.code];
    if (text === undefined) return error.message ?? error.code;
    return fill(text, error.params ?? {});
  }
  if (error instanceof Error) return error.message;
  return String(error);
}

/**
 * The language a component draws with. Subscribing inside the component — not
 * in a prop — is what redraws it under `memo` too, while its state stays put
 * (decision 5).
 */
export function useT(): typeof t {
  useSyncExternalStore(subscribeLanguage, language, language);
  return t;
}

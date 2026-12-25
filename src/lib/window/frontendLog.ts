import { invoke } from "@tauri-apps/api/core";
import { inTauri } from "../ui/backend";

// The window's own failures, kept where they can be read afterwards: a release
// build's webview has no console anybody can open, and a render that throws
// leaves the window empty with nothing to say why (`domain::ui::frontend_log`).

/** Where a failure came from: the browser's `error` event, a rejection nobody
    handled, or a render that threw. */
export type FrontendErrorKind = "error" | "rejection" | "render";

/** One failure as the window saw it — one row in `~/.kibo/logs.db` (`domain::ui::app_log`). */
export type FrontendError = {
  kind: FrontendErrorKind;
  message: string;
  /** The JS stack, and for a render the React component stack under it. */
  stack?: string;
  /** The script the browser named. */
  source?: string;
  line?: number;
  column?: number;
};

/**
 * Sends one failure to the backend's log. Best effort on purpose: it is called
 * when the window is already broken — a render that threw, a listener with
 * nowhere else to report — so a log that cannot be written is dropped rather
 * than raised, and a plain browser (`bun run dev`) has no backend at all.
 */
export async function reportFrontendError(error: FrontendError): Promise<void> {
  if (!inTauri()) return;
  try {
    await invoke("frontend_log_append", { error });
  } catch {
    // The screen that would say so is the one that broke; nothing to ask the user.
  }
}

/** The table's file, for the error screen to name so the user can open it. */
export async function logsPath(): Promise<string | null> {
  if (!inTauri()) return null;
  try {
    return await invoke<string>("logs_path");
  } catch {
    return null;
  }
}

/**
 * A thrown value that is not an `Error`, as text. `String(value)` itself throws
 * on a value with no prototype (`Object.create(null)`) — and a throw inside the
 * error boundary's own render takes the boundary down with the tree.
 */
export function thrownText(error: unknown): string {
  if (typeof error === "string") return error;
  try {
    return String(error);
  } catch {
    return Object.prototype.toString.call(error);
  }
}

/** A rejection is usually an `Error`, but a promise may reject with anything. */
function messageOf(reason: unknown): string {
  if (reason instanceof Error) return reason.message || reason.name;
  if (typeof reason === "string") return reason;
  try {
    // A plain object reads best as JSON; one that will not stringify — a
    // circle, a `toJSON` that throws — falls back to `thrownText`, which is
    // safe on the value `String` itself cannot take.
    return JSON.stringify(reason) ?? thrownText(reason);
  } catch {
    return thrownText(reason);
  }
}

/** The browser's `error` event as the log's entry. */
export function errorEntry(event: ErrorEvent): FrontendError {
  return {
    kind: "error",
    message: event.message || messageOf(event.error),
    stack: event.error instanceof Error ? event.error.stack : undefined,
    source: event.filename || undefined,
    line: event.lineno || undefined,
    column: event.colno || undefined,
  };
}

/** What a promise rejected with, as the log's entry. */
export function rejectionEntry(reason: unknown): FrontendError {
  return {
    kind: "rejection",
    message: messageOf(reason),
    stack: reason instanceof Error ? reason.stack : undefined,
  };
}

/**
 * Listens for the two failures React never hears about: an error thrown
 * outside a render and a promise nobody caught. Installed once, before the
 * first render — a tree that is gone must still leave its reason in the log.
 */
export function watchFrontendErrors(target: Window = window): void {
  target.addEventListener("error", (event) => void reportFrontendError(errorEntry(event)));
  target.addEventListener("unhandledrejection", (event) => void reportFrontendError(rejectionEntry(event.reason)));
}

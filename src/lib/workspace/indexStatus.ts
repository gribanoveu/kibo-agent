import type { IndexEvent, IndexSnapshot } from "../chat/chat";
import { errorText, t, type PluralBase, type UiError } from "../ui/i18n";

/** What the window knows about one folder's index. */
export type IndexState = {
  phase: "syncing" | "embedding" | "ready" | "failed";
  done: number;
  total: number;
  embedded: number;
  /** Files the index would not take — binary, too large, unreadable. */
  skipped: number;
  /** Why search by meaning is off; search by words still works. */
  embeddingError: string | null;
  /**
   * Why the index is not current at all, as the backend sent it: a code and
   * its values, translated where it is drawn — a failure kept as text would
   * stay in the language it arrived in (`docs/65`, decision 5).
   */
  error: UiError | null;
};

const EMPTY: IndexState = {
  phase: "syncing",
  done: 0,
  total: 0,
  embedded: 0,
  skipped: 0,
  embeddingError: null,
  error: null,
};

export function fromSnapshot(snapshot: IndexSnapshot): IndexState {
  return {
    ...EMPTY,
    phase: snapshot.syncing ? "syncing" : "ready",
    embedded: snapshot.embedded,
    skipped: snapshot.skipped,
    embeddingError: snapshot.embeddingError,
  };
}

export function applyIndexEvent(state: IndexState | undefined, event: IndexEvent): IndexState {
  const s = state ?? EMPTY;
  switch (event.kind) {
    case "syncStarted":
      return { ...s, phase: "syncing", done: 0, total: 0, error: null };
    case "keywordsReady":
      return { ...s, skipped: event.skipped };
    case "embeddingProgress":
      return { ...s, phase: "embedding", done: event.done, total: event.total };
    case "syncFinished":
      return { ...s, phase: "ready", embedded: event.embedded, embeddingError: event.embeddingError };
    case "failed":
      return { ...s, phase: "failed", error: event.error };
  }
}

/** One short label for the title bar, and the detail behind it. */
export function describeIndex(state: IndexState): {
  label: string;
  detail: string;
  tone: "busy" | "ok" | "warn" | "error";
} {
  const skipped = state.skipped > 0 ? t("ui.index.skipped" as PluralBase, { count: state.skipped }) : "";
  const lines = (...parts: string[]) => parts.filter(Boolean).join("\n");
  switch (state.phase) {
    case "syncing":
      return { label: t("ui.index.syncing"), detail: t("ui.index.syncing.detail"), tone: "busy" };
    case "embedding": {
      const percent = state.total > 0 ? Math.floor((state.done / state.total) * 100) : 0;
      return {
        label: t("ui.index.embedding", { percent }),
        detail: lines(t("ui.index.embedding.detail"), skipped),
        tone: "busy",
      };
    }
    case "failed":
      return { label: t("ui.index.failed"), detail: lines(state.error ? errorText(state.error) : "", skipped), tone: "error" };
    case "ready":
      if (state.embeddingError) {
        return {
          label: t("ui.index.words_only"),
          detail: lines(t("ui.index.words_only.detail", { reason: state.embeddingError }), skipped),
          tone: "warn",
        };
      }
      return {
        label: t("ui.index.ready"),
        detail: lines(t("ui.index.ready.detail" as PluralBase, { count: state.embedded }), skipped),
        tone: "ok",
      };
  }
}

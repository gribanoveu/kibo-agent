import { useEffect, useRef, useState } from "react";
import { mailAutosave, type LocalDraft } from "../../lib/pages/mail";
import { t } from "../../lib/ui/i18n";

export type Draft = Omit<LocalDraft, "files" | "attempt" | "saveAttempt"> & { files: File[] };

export function restoreDraft(copy: LocalDraft): Draft {
  const { files, attempt: _attempt, saveAttempt: _saveAttempt, ...draft } = copy;
  return { ...draft, files: files.map(({ name, data }) => {
    const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
    return new File([bytes], name);
  }) };
}

const encoded = new WeakMap<File, Promise<{ name: string; data: string }>>();

function readFile(file: File) {
  const prior = encoded.get(file);
  if (prior) return prior;
  const result = new Promise<{ name: string; data: string }>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve({ name: file.name, data: String(reader.result).split(",")[1] });
    reader.onerror = reader.onabort = () => {
      encoded.delete(file);
      reject(new Error(t("mail.invalidDraft")));
    };
    reader.readAsDataURL(file);
  });
  encoded.set(file, result);
  return result;
}

export function draftFiles(files: File[]) {
  if (files.length > 25 || files.reduce((total, file) => total + file.size, 0) > 25 * 1024 * 1024) {
    throw new Error(t("ui.mail.fileLimit"));
  }
  return Promise.all(files.map(readFile));
}

// A remount must read after the previous editor has flushed its last edit.
// Serializing also prevents a slow attachment read from undoing a discard.
let writes = Promise.resolve();
export const pendingDraftWrites = () => writes;

export function useMailAutosave(session?: string) {
  const [status, setStatus] = useState<"idle" | "pending" | "saved" | "failed" | "clearFailed">("idle");
  const revision = useRef(0);
  const pending = useRef<(() => void) | undefined>(undefined);
  const timer = useRef<number | undefined>(undefined);

  function cancel() {
    window.clearTimeout(timer.current);
    pending.current = undefined;
    revision.current++;
  }

  function flush() {
    pending.current?.();
    return writes;
  }

  function write(draft: Draft | null, attempt?: string, saveAttempt?: string) {
    cancel();
    if (!session) return writes;
    const current = revision.current;
    setStatus(draft ? "pending" : "idle");
    writes = writes.then(async () => {
      const copy = draft && { ...draft, files: await draftFiles(draft.files), attempt, saveAttempt };
      await mailAutosave(session, copy);
      if (current === revision.current) setStatus(copy ? "saved" : "idle");
    }).catch(() => {
      if (current === revision.current) setStatus(draft ? "failed" : "clearFailed");
    });
    return writes;
  }

  function schedule(draft: Draft) {
    cancel();
    setStatus("pending");
    pending.current = () => { void write(draft); };
    timer.current = window.setTimeout(flush, 750);
  }

  useEffect(() => {
    setStatus("idle");
    const save = () => { void flush(); };
    window.addEventListener("pagehide", save);
    return () => {
      window.removeEventListener("pagehide", save);
      save();
      cancel();
    };
  }, [session]);

  return { status, schedule, write, flush };
}

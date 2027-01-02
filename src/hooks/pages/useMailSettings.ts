import { useEffect, useRef, useState } from "react";
import { mailSettings, saveMailSettings, type MailSettings, type MailRequest, type ReadMode } from "../../lib/pages/mail";
import { onCalendarChanged } from "../../lib/pages/meetings/calendar";
import { errorText } from "../../lib/ui/i18n";
import { useLiveRead } from "../ui/useLiveRead";

export function useMailSettings(session?: string) {
  const [attempt, retry] = useState(0);
  const profile = useLiveRead<MailSettings | null | undefined>(mailSettings, onCalendarChanged, undefined, true, String(attempt));
  const [draft, edit] = useState<MailSettings>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const generation = useRef(0);
  const connected = profile.value === undefined ? null : profile.value !== null;

  useEffect(() => {
    edit(undefined);
    setError("");
    setSaving(false);
    return () => { generation.current++; };
  }, [session, connected]);

  async function persist(value?: MailSettings) {
    if (!session || !value || saving) return;
    const current = generation.current;
    setSaving(true);
    setError("");
    try {
      await saveMailSettings(session, value);
      if (current !== generation.current) return;
      profile.setValue(value);
      edit(undefined);
    } catch (reason) {
      if (current === generation.current) setError(errorText(reason));
    } finally {
      if (current === generation.current) setSaving(false);
    }
  }

  return {
    value: profile.value, connected, retry: () => retry((n) => n + 1), loadError: profile.error, saving, error, draft, edit, save: () => persist(draft),
    saveFavorites: (favorites: MailSettings["favorites"]) => {
      if (profile.value && !draft) return persist({ ...profile.value, favorites });
    },
    clearError: () => setError(""),
    setModelAccess: (modelAccess: boolean) => {
      if (draft) edit({ ...draft, modelAccess, modelAllFolders: modelAccess && draft.modelAllFolders });
    },
    show: () => { setError(""); edit(profile.value ?? undefined); },
    close: () => { if (!saving) edit(undefined); },
  };
}

// A single explicit selection may cause one automatic write. A subsequent
// manual "mark unread", server failure or background refresh cannot rearm it.
export function useMailReadTimer(
  session: string | undefined, id: string | undefined, mode: ReadMode, active: boolean,
  request: (action: MailRequest) => Promise<void>,
) {
  const [target, setTarget] = useState<string>();
  const [marked, setMarked] = useState<string>();
  useEffect(() => {
    setTarget(undefined);
    setMarked(undefined);
  }, [session]);

  useEffect(() => {
    if (!session || !id || target !== id || mode === "manual" || !active) return;
    let timer: number | undefined;
    function cancel() {
      window.clearTimeout(timer);
      timer = undefined;
    }
    function start() {
      cancel();
      if (document.hidden || !document.hasFocus()) return;
      timer = window.setTimeout(() => {
        if (!session || !id || document.hidden || !document.hasFocus() || document.querySelector('[role="dialog"]')) return;
        setTarget(undefined);
        setMarked(id);
        void request({ kind: "setRead", session, id, read: true });
      }, mode === "delayed" ? 3000 : 0);
    }
    window.addEventListener("focus", start);
    window.addEventListener("blur", cancel);
    document.addEventListener("visibilitychange", start);
    start();
    return () => {
      cancel();
      window.removeEventListener("focus", start);
      window.removeEventListener("blur", cancel);
      document.removeEventListener("visibilitychange", start);
    };
  }, [session, id, target, active, mode, request]);

  return {
    marked,
    arm: (message?: string) => {
      setMarked(undefined);
      setTarget(mode === "manual" ? undefined : message);
    },
  };
}

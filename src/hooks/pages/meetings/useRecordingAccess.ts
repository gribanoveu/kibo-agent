import { useCallback, useEffect, useState } from "react";
import { meetingRecordingAccess, meetingRecordingAccessRequest, meetingRecordingAccessSettings, type Access, type RecordingAccess, type Source } from "../../../lib/pages/meetings/meeting";
import { errorText } from "../../../lib/ui/i18n";

/**
 * Whether the system lets the app record each side of a call, read when the
 * page opens and again whenever the window comes back to the front — System
 * Settings, where a refused one is turned on, is another window. `allow` asks
 * with the system's prompt, or opens System Settings for one refused before:
 * no prompt asks that again; it resolves with the system's answer, when a prompt
 * gave one. `ready` once the system output is available. Off, nothing is asked.
 */
export function useRecordingAccess(on = true) {
  const [access, setAccess] = useState<RecordingAccess | null>(null);
  const [error, setError] = useState<string | null>(null);
  const read = useCallback(() => void meetingRecordingAccess().then(setAccess, (e) => setError(errorText(e))), []);

  useEffect(() => {
    if (!on) return;
    read();
    window.addEventListener("focus", read);
    return () => window.removeEventListener("focus", read);
  }, [read, on]);

  const allow = async (source: Source): Promise<Access | undefined> => {
    setError(null);
    try {
      if (access?.[source] === "denied") await meetingRecordingAccessSettings(source);
      else {
        const now = await meetingRecordingAccessRequest(source);
        setAccess((was) => was && { ...was, [source]: now });
        return now;
      }
    } catch (e) {
      setError(errorText(e));
    }
  };

  // Manual capture can still record the call without microphone access.
  const ready = access?.call === "granted" || access?.call === "unknown";
  const startMuted = access?.microphone === "denied" || access?.microphone === "notAsked";
  return { access, ready, startMuted, error, clearError: () => setError(null), allow };
}

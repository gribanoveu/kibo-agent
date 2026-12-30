import { useEffect, useState } from "react";
import { type ActiveRecording, meetingScheduleActive, onCalendarChanged } from "../../../lib/pages/meetings/calendar";
import { meetingRecordStop } from "../../../lib/pages/meetings/meeting";
import { errorText } from "../../../lib/ui/i18n";

export function useScheduledStop(onError: (message: string) => void) {
  const [active, setActive] = useState<ActiveRecording | null>(null);
  useEffect(() => {
    let live = true;
    let version = 0;
    let off: (() => void) | undefined;
    // A handoff can publish several changes before the first read returns.
    const read = () => {
      const current = ++version;
      void meetingScheduleActive().then((next) => {
        if (live && current === version) setActive(next);
      }, () => {
        if (live && current === version) setActive(null);
      });
    };
    void onCalendarChanged(read).then((unsubscribe) => {
      if (!live) return unsubscribe();
      off = unsubscribe;
      read();
    }, () => { if (live) read(); });
    return () => { live = false; off?.(); };
  }, []);
  const [pending, setPending] = useState(false);
  async function stop() {
    if (!active || pending) return;
    setPending(true);
    try { await meetingRecordStop(active.id); }
    catch (e) { onError(errorText(e)); }
    finally { setPending(false); }
  }
  return { active, pending, stop };
}

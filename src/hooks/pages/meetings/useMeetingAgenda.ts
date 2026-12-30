import { useEffect, useState } from "react";
import { localDay } from "../../../lib/pages/board/board";
import {
  meetingCalendarDay, meetingCalendarExclude, meetingCalendarSync, onCalendarChanged,
  type CalendarDay, type CalendarEvent,
} from "../../../lib/pages/meetings/calendar";
import { openExternal } from "../../../lib/window/window";
import { errorText, t } from "../../../lib/ui/i18n";
import type { MeetingInfo, RecordingInfo } from "../../../lib/pages/meetings/meeting";

export function useMeetingAgenda(picked: string | null, shift: number, list: MeetingInfo[], recordings: RecordingInfo[]) {
  const [now, setNow] = useState(() => new Date());
  const today = localDay(now);
  const date = picked ?? today;
  const month = new Date(now.getFullYear(), now.getMonth() + shift, 1);
  const first = localDay(month);
  const query = date + first;
  const [snapshot, setSnapshot] = useState<{ query: string; day: CalendarDay }>();
  const day = snapshot?.query === query ? snapshot.day : undefined;
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);
  const [expandedDate, expand] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    let request = 0;
    let stop: (() => void) | undefined;
    setError(undefined);
    const read = async () => {
      const current = ++request;
      try {
        const day = await meetingCalendarDay(date, first);
        if (live && current === request) {
          setSnapshot({ query, day });
          setError(undefined);
        }
      } catch (e) {
        if (live && current === request) setError(errorText(e));
      }
    };
    void onCalendarChanged(read).then((off) => {
      if (!live) return off();
      stop = off;
      void read();
    }, (e) => { if (live) setError(errorText(e)); });
    return () => { live = false; stop?.(); };
  }, [query, date, first]);

  // Redraw at local midnight and event boundaries. Only a date change reads another day.
  const events = day?.events;
  useEffect(() => {
    const tick = () => setNow(new Date());
    const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    let next = midnight.getTime();
    for (const event of events ?? []) {
      if (event.start > +now) next = Math.min(next, event.start);
      if (event.end > +now) next = Math.min(next, event.end);
    }
    const timer = window.setTimeout(tick, Math.max(0, next - Date.now()));
    window.addEventListener("focus", tick);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", tick);
    };
  }, [events, now]);

  async function run(action: () => Promise<void>) {
    if (pending) return;
    setPending(true);
    setError(undefined);
    try { await action(); }
    catch (e) { setError(errorText(e)); }
    finally { setPending(false); }
  }

  // Resolve journal IDs against the current archive. Removing a result
  // removes its link without erasing the scheduler's decision.
  const available = new Map<string, { id: string; created: string; transcript: boolean }>([
    ...recordings.map((r) => [r.id, { id: r.id, created: r.created, transcript: false }] as const),
    ...list.map((m) => [m.id, { id: m.id, created: m.created, transcript: true }] as const),
  ]);
  const all = events ?? [];
  const upcoming = all.filter((event) => event.end > +now);
  const expanded = expandedDate === date;
  const visible = expanded || all.length <= 4 ? all : upcoming.length ? upcoming.slice(0, 4) : all.slice(-4);
  return {
    date, month, day, error, today: today === date, pending, expanded,
    canExpand: all.length > 4, toggle: () => expand(expanded ? null : date),
    rows: visible.map((event) => ({
      fragments: (day?.archive?.[event.id]?.fragments ?? []).flatMap((id) => available.get(id) ?? []),
      skipped: day?.archive?.[event.id]?.skipped,
      event, future: event.start > +now, current: !event.allDay && event.start <= +now && event.end > +now,
      crosses: localDay(new Date(event.start)) !== localDay(new Date(event.end)),
    })),
    refresh: () => run(meetingCalendarSync),
    join: (url: string) => {
      if (!url.startsWith("https://")) return;
      void openExternal(url).catch(() => setError(t("ui.calendar.joinFailed")));
    },
    exclude: (event: CalendarEvent) => run(() => meetingCalendarExclude(date, event.id, !event.excluded)),
  };
}

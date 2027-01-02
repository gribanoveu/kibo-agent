import { useEffect, useMemo, useState } from "react";
import { localDay } from "../../../lib/pages/board/board";
import {
  calendarWeek, meetingCalendarDay, meetingCalendarExclude, meetingCalendarSync, onCalendarChanged,
  type CalendarDay, type CalendarEvent,
} from "../../../lib/pages/meetings/calendar";
import { freeSlots, weekBlocks } from "../../../lib/pages/meetings/weekLayout";
import { openExternal } from "../../../lib/window/window";
import { errorText, t } from "../../../lib/ui/i18n";
import type { MeetingInfo, RecordingInfo } from "../../../lib/pages/meetings/meeting";

export function useMeetingAgenda(picked: string | null, shift: number, list: MeetingInfo[], recordings: RecordingInfo[], weekly = false) {
  const [now, setNow] = useState(() => new Date());
  const today = localDay(now);
  const date = picked ?? today;
  const month = new Date(now.getFullYear(), now.getMonth() + shift, 1);
  const first = localDay(month);
  const week = calendarWeek(date, today);
  // Moving within a week reuses its snapshot. Only the month grid needs day markers.
  const anchor = weekly ? week.days[0].key : date;
  const query = useMemo(() => weekly
    ? { keys: calendarWeek(anchor, today).days.filter((d) => d.allowed).map((d) => d.key), marks: undefined }
    : { keys: [anchor], marks: first }, [weekly, anchor, today, first]);
  const [snapshot, setSnapshot] = useState<{ query: typeof query; days: Map<string, CalendarDay> }>();
  const days = snapshot?.query === query ? snapshot.days : undefined;
  const day = days?.get(date);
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
        const days = new Map(await Promise.all(query.keys.map(async (key) =>
          [key, await meetingCalendarDay(key, query.marks)] as const)));
        if (live && current === request) {
          setSnapshot({ query, days });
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
  }, [query]);

  // Redraw at local midnight and event boundaries. Only a date change reads another day.
  const events = useMemo(() => weekly && days
    ? [...days.values()].flatMap((source) => source.events) : day?.events, [weekly, days, day]);
  useEffect(() => {
    const tick = () => setNow(new Date());
    const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    let next = midnight.getTime();
    if (weekly) {
      // Retire elapsed slots without reading the server.
      const boundary = new Date(now);
      next = Math.min(next, boundary.setMinutes(now.getMinutes() < 30 ? 30 : 60, 0, 0));
    }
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
  }, [events, now, weekly]);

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
  const all = day?.events ?? [];
  const upcoming = all.filter((event) => event.end > +now);
  const expanded = weekly || expandedDate === date;
  const planned = (event: CalendarEvent, source = day) => source?.automatic && !source.paused && event.eligible &&
    !event.excluded && !event.allDay && event.start > +now;
  const columns = weekly ? week.days.map(({ day: date, key, allowed }) => {
    const source = days?.get(key);
    const events = source?.events ?? [];
    const blocks = weekBlocks(date, events).map((block) => ({ ...block, planned: planned(block.event, source) }));
    const slots = source?.createSession && !source.incomplete && source.createSession === day?.createSession
      ? freeSlots(date, events, +now) : [];
    return { day: date, key, allowed, slots, blocks, allDay: events.filter((event) => event.allDay) };
  }) : [];
  const availableSlots = columns.find(({ key }) => key === date)?.slots;
  const suggested = availableSlots?.find((slot) => slot.minute >= 540) ?? availableSlots?.[0];
  const firstSlot = Math.min(1440, ...columns.map((col) => col.blocks[0]?.start ?? 1440));
  const hasAllDay = columns.some((col) => col.allDay.length);
  const scheduled = all.filter((event) => planned(event) || day?.active?.occurrence === event.id);
  const visible = expanded || all.length <= 4 ? all : upcoming.length ? upcoming.slice(0, 4) : all.slice(-4);
  return {
    date, month, day, error, today: today === date, pending, expanded,
    weekly, week, days, todayKey: today,
    grid: {
      columns, suggested, start: firstSlot === 1440 ? 540 : firstSlot, hasAllDay,
      empty: !hasAllDay && firstSlot === 1440,
      incomplete: days && [...days.values()].some((day) => day.incomplete),
    },
    canExpand: !weekly && all.length > 4, toggle: () => expand(expanded ? null : date),
    rows: visible.map((event) => ({
      planned: planned(event),
      overlap: planned(event) && scheduled.some((other) => other.id !== event.id &&
        other.start < event.end && event.start < other.end),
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

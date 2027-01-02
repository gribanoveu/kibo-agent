import { useLayoutEffect, useRef, type CSSProperties } from "react";
import type { useMeetingAgenda } from "../../../hooks/pages/meetings/useMeetingAgenda";
import { Mic, Plus } from "../../icons";
import { locale, useT } from "../../../lib/ui/i18n";
import type { WeekSelection } from "./MeetingWeek";
import "./MeetingGrid.css";

export function MeetingGrid({ agenda, onSelect, onCreate }: {
  onCreate?: (at: number) => void;
  agenda: ReturnType<typeof useMeetingAgenda>;
  onSelect: (selection: WeekSelection) => void;
}) {
  const t = useT();
  const box = useRef<HTMLDivElement>(null);
  const clock = new Intl.DateTimeFormat(locale(), { hour: "2-digit", minute: "2-digit" });
  const date = new Intl.DateTimeFormat(locale(), { weekday: "short", day: "numeric" });
  const { columns, start, hasAllDay, empty, incomplete } = agenda.grid;
  const ready = !!agenda.days;
  useLayoutEffect(() => {
    const grid = box.current;
    if (!grid) return;
    const axis = grid.querySelector<HTMLElement>(".meeting-grid-hours");
    if (axis) grid.scrollTop = axis.offsetHeight * Math.max(0, start - 60) / 1440;
    const picked = grid.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (!picked) return;
    const center = () => {
      grid.scrollLeft = picked.offsetLeft - (grid.clientWidth - picked.offsetWidth) / 2;
    };
    center();
    const resize = new ResizeObserver(center);
    resize.observe(grid);
    return () => resize.disconnect();
  }, [agenda.date, ready, start]);
  if (agenda.error) return <p role="alert">{agenda.error}</p>;
  if (!agenda.days) return <p role="status">{t("ui.calendar.loading")}</p>;
  const issue = agenda.day?.issue;
  return <>
    {issue && <p role="alert">{t(issue)}</p>}
    {incomplete && <p>{t("ui.calendar.incomplete")}</p>}
    {empty && !issue && !incomplete && <p>{t("ui.calendar.noEvents")}</p>}
    <div className="meeting-grid" ref={box} role="group" aria-label={t("ui.calendar.grid")}>
      <div className="meeting-grid-head">
        <small>{hasAllDay && t("ui.calendar.allDay")}</small>
        {columns.map(({ day, key, allowed, allDay }) => <div key={key}>
          <button type="button" disabled={!allowed} aria-pressed={key === agenda.date}
            onClick={() => onSelect({ date: key })}>{date.format(day)}</button>
          {allDay.map((event) => <button type="button" key={event.id} className="meeting-grid-event"
            onClick={() => onSelect({ date: key, id: event.id })}>{event.subject || t("ui.calendar.untitled")}</button>)}
        </div>)}
      </div>
      <div className="meeting-grid-body">
        <div className="meeting-grid-hours">
          {Array.from({ length: 24 }, (_, i) => <span key={i}>{String(i).padStart(2, "0") + ":00"}</span>)}
        </div>
        {columns.map(({ key, day, allowed, blocks, slots }) => <div className="meeting-grid-day" key={key} aria-disabled={!allowed}>
          {/* Pointer shortcuts to the same date and time fields as the keyboard-accessible header action. */}
          {onCreate && slots.map(({ at, minute }) => {
            const label = t("ui.mail.newMeeting") + " · " + date.format(day) + " · " + clock.format(at);
            return <button type="button" className="meeting-grid-slot" key={at} tabIndex={-1}
              aria-label={label} title={label} style={{ "--start": minute } as CSSProperties}
              onClick={() => onCreate(at)}>
              <Plus size={12} />{clock.format(at)}
            </button>;
          })}
          {blocks.map(({ event, start, end, column, columns, planned }) => {
            const subject = event.subject || t("ui.calendar.untitled");
            const when = clock.format(event.start) + " – " + clock.format(event.end);
            const label = date.format(day) + " · " + when + " · " + subject + (planned ? " · " + t("ui.calendar.planned") : "");
            return <button type="button" key={event.id} className="meeting-grid-event" title={label} aria-label={label}
              style={{ "--start": start, "--duration": end - start, "--lane": column, "--lanes": columns } as CSSProperties}
              onClick={() => onSelect({ date: key, id: event.id })}>
              <strong>{planned && <Mic size={11} />}{subject}</strong>
              <span>{clock.format(event.start)}</span>
            </button>;
          })}
        </div>)}
      </div>
    </div>
  </>;
}

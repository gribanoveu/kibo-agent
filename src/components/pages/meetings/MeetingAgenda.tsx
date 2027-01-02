import type { useMeetingAgenda } from "../../../hooks/pages/meetings/useMeetingAgenda";
import { locale, useT } from "../../../lib/ui/i18n";
import { CircleX, ExternalLink, RefreshCw, Undo2 } from "../../icons";
import { MeetingCalendar } from "./MeetingCalendar";
import "./MeetingAgenda.css";

export function MeetingAgenda({ agenda, onOpen, onListen, onOpenCalendar, onWeek, focusId, onManage }: {
  agenda: ReturnType<typeof useMeetingAgenda>;
  onOpen: (id: string) => void;
  onListen: (id: string) => void;
  onOpenCalendar: () => void;
  onWeek: (selection: { date: string; id?: string }) => void;
  focusId?: string;
  onManage?: (revision: string, cancel: boolean) => void;
}) {
  const t = useT();
  const { date, day, error, rows, pending } = agenda;
  const focused = rows.find(({ event }) => event.id === focusId);
  const issue = error ?? (day?.issue && t(day.issue));
  const when = new Date(date + "T12:00:00").toLocaleDateString(locale(), { day: "numeric", month: "long" });
  const time = new Intl.DateTimeFormat(locale(), { hour: "2-digit", minute: "2-digit" });
  const full = new Intl.DateTimeFormat(locale(), { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  return (
    <section className="meeting-agenda" aria-label={t("ui.calendar.title")}>
      <header>
        <strong>{agenda.today ? t("ui.meet.today") + ", " : ""}{when}</strong>
        {day?.connected && !agenda.weekly && (
          <button type="button" className="btn btn-ghost" data-sheet-opener onClick={() => onWeek({ date })}>
            {t("ui.calendar.week")}
          </button>
        )}
        {day?.connected && (
          <button type="button" className="iconbtn" aria-label={t("ui.calendar.refresh")} title={t("ui.calendar.refresh")}
            disabled={pending || day.syncing} onClick={agenda.refresh}>
            <RefreshCw size={14} />
          </button>
        )}
      </header>
      {day?.updated != null && <small>{t("ui.calendar.updated", { time: full.format(day.updated) })}</small>}
      {issue && <p role="alert">{issue}</p>}
      {day?.paused && <p>{t("ui.calendar.paused")}</p>}
      {day?.incomplete && <p>{t("ui.calendar.incomplete")}</p>}
      {((!day && !issue) || day?.syncing) && <small role="status">{t("ui.calendar.loading")}</small>}
      {day && !day.connected && !day.syncing && <MeetingCalendar connect onOpen={onOpenCalendar} />}
      {day?.connected && !day.syncing && !issue && !day.incomplete && !rows.length &&
        <p>{t(agenda.today ? "ui.calendar.empty" : "ui.calendar.emptyDay")}</p>}
      {focused && (
        <button type="button" className="btn btn-ghost" onClick={() => onWeek({ date })}>
          {t("ui.calendar.allEvents")}
        </button>
      )}
      {(focused ? [focused] : rows).map(({ event, future, current, crosses, fragments, skipped, planned, overlap }) => {
        const revision = day?.managed?.[event.id];
        const format = crosses ? full : time;
        const { joinUrl } = event;
        const subject = event.subject || t("ui.calendar.untitled");
        return (
          <article key={event.id} className={current ? "current" : undefined}>
            <div className="meeting-agenda-when">
              <small>
                {event.allDay ? t("ui.calendar.allDay") : format.format(event.start) + " – " + format.format(event.end)}
                {current && <strong>{t("ui.calendar.now")}</strong>}
              </small>
              <span className="meeting-agenda-actions">
                {joinUrl && (
                  <button type="button" className="iconbtn meeting-agenda-join"
                    aria-label={t("ui.calendar.join")} title={t("ui.calendar.join")}
                    onClick={() => agenda.join(joinUrl)}>
                    <ExternalLink size={14} />
                  </button>
                )}
                {future && event.eligible && (
                  <button type="button" className="iconbtn" disabled={pending} aria-pressed={event.excluded}
                    aria-label={t(event.excluded ? "ui.calendar.restore" : "ui.calendar.exclude")}
                    title={t(event.excluded ? "ui.calendar.restore" : "ui.calendar.exclude")}
                    onClick={() => agenda.exclude(event)}>
                    {event.excluded ? <Undo2 size={14} /> : <CircleX size={14} />}
                  </button>
                )}
              </span>
            </div>
            {focused ? <strong>{subject}</strong> : (
              <button type="button" className="meeting-agenda-subject" data-sheet-opener
                onClick={() => onWeek({ date, id: event.id })}>{subject}</button>
            )}
            {agenda.weekly && event.recurring && <small>{t("ui.calendar.recurring")}</small>}
            {planned && <small>{t("ui.calendar.planned")}</small>}
            {overlap && agenda.weekly && <p>{t("ui.calendar.overlap")}</p>}
            {day?.active?.occurrence === event.id && (
              <strong>{t("ui.calendar.until", { time: time.format(day.active.deadline) })}</strong>
            )}
            {focused && future && revision && onManage && <div className="meeting-agenda-manage">
              <button type="button" className="btn btn-ghost" onClick={() => onManage(revision, false)}>
                {t(event.recurring ? "ui.mail.editSeries" : "ui.mail.editEvent")}
              </button>
              <button type="button" className="btn btn-ghost" onClick={() => onManage(revision, true)}>
                {t(event.recurring ? "ui.mail.cancelSeries" : "ui.mail.cancelEvent")}
              </button>
            </div>}
            {fragments.map((part) => (
              <button type="button" className="btn btn-ghost" key={part.id}
                onClick={() => part.transcript ? onOpen(part.id) : onListen(part.id)}>
                {t(part.transcript ? "ui.calendar.openTranscript" : "ui.calendar.listen", { time: time.format(new Date(part.created)) })}
              </button>
            ))}
            {skipped && <small>{t(`ui.calendar.skipped.${skipped}`)}</small>}
            {future && event.excluded && <small>{t("ui.calendar.excluded")}</small>}
            {future && !event.excluded && (!event.eligible || !day?.automatic) && <small>{t("ui.calendar.manual")}</small>}
          </article>
        );
      })}
      {agenda.canExpand && (
        <button type="button" className="btn btn-ghost" aria-expanded={agenda.expanded} onClick={agenda.toggle}>
          {t(agenda.expanded ? "ui.calendar.less" : "ui.calendar.more")}
        </button>
      )}
    </section>
  );
}

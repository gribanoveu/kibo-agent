import { useMailMeeting } from "../../../hooks/pages/useMailMeeting";
import { useFeatures } from "../../../hooks/pages/catalog/useFeatures";
import { MailMeetingDialog } from "../mail/MailMeetingDialog";
import { useState } from "react";
import { MeetingGrid } from "./MeetingGrid";
import { useMeetingAgenda } from "../../../hooks/pages/meetings/useMeetingAgenda";
import type { MeetingInfo, RecordingInfo } from "../../../lib/pages/meetings/meeting";
import { locale, useT } from "../../../lib/ui/i18n";
import { Calendar, ChevronLeft, ChevronRight, Plus } from "../../icons";
import { PageSheet } from "../../ui/Page";
import { MeetingAgenda } from "./MeetingAgenda";
import "./MeetingWeek.css";

export type WeekSelection = { date: string; id?: string };

export function MeetingWeek({ selection, onSelect, list, recordings, onOpen, onListen, onOpenCalendar, onClose }: {
  selection: WeekSelection;
  onSelect: (selection: WeekSelection) => void;
  list: MeetingInfo[];
  recordings: RecordingInfo[];
  onOpen: (id: string) => void;
  onListen: (id: string) => void;
  onOpenCalendar: () => void;
  onClose: () => void;
}) {
  const t = useT();
  const mailEnabled = useFeatures().isOn("mail");
  const [grid, setGrid] = useState(false);
  const agenda = useMeetingAgenda(selection.date, 0, list, recordings, true);
  const planner = useMailMeeting(mailEnabled ? agenda.day?.createSession : undefined);
  const suggested = agenda.grid.suggested;
  const { days, previous, next } = agenda.week;
  const weekday = new Intl.DateTimeFormat(locale(), { weekday: "short" });
  const range = new Intl.DateTimeFormat(locale(), { day: "numeric", month: "short", year: "numeric" });
  const short = new Intl.DateTimeFormat(locale(), { day: "numeric", month: "short" });
  const title = t("ui.calendar.schedule");
  return (
    <PageSheet icon={Calendar} title={title} label={title} onClose={onClose}
      actions={mailEnabled && suggested && <button className="btn btn-ghost meeting-week-create" type="button"
        title={t("ui.mail.newMeeting")} aria-label={t("ui.mail.newMeeting")} onClick={() => planner.at(suggested.at)}>
        <Plus size={14} /><span>{t("ui.mail.newMeeting")}</span>
      </button>}>
      <div className="meeting-week">
        <div className="meeting-week-nav">
          <button type="button" className="iconbtn" aria-label={t("ui.calendar.prevWeek")}
            disabled={!previous.allowed} onClick={() => onSelect({ date: previous.key })}>
            <ChevronLeft size={16} />
          </button>
          <strong>{short.format(days[0].day) + " – " + short.format(days[6].day)}</strong>
          <button type="button" className="iconbtn" aria-label={t("ui.calendar.nextWeek")}
            disabled={!next.allowed} onClick={() => onSelect({ date: next.key })}>
            <ChevronRight size={16} />
          </button>
          <button type="button" className="btn btn-ghost" onClick={() => setGrid(!grid)}>
            {t(grid ? "ui.calendar.list" : "ui.calendar.grid")}
          </button>
          <button type="button" className="btn btn-ghost" onClick={() => onSelect({ date: agenda.todayKey })}>
            {t("ui.meet.today")}
          </button>
        </div>
        {grid ? <MeetingGrid agenda={agenda} onCreate={mailEnabled ? planner.at : undefined} onSelect={(next) => { setGrid(false); onSelect(next); }} /> : <>
          <div className="meeting-week-days" role="group" aria-label={t("ui.calendar.week")}>
            {days.map(({ day, key, allowed }) => {
              const count = agenda.days?.get(key)?.events.length;
              return (
                <button type="button" key={key} disabled={!allowed} aria-pressed={key === selection.date}
                  aria-current={key === agenda.todayKey ? "date" : undefined}
                  aria-label={range.format(day) + (count ? ", " + t("ui.calendar.marked") : "")}
                  onClick={() => onSelect({ date: key })}>
                  {weekday.format(day)}
                  <strong>{day.getDate()}</strong>
                  <span>{count || ""}</span>
                </button>
              );
            })}
          </div>
          <MeetingAgenda onManage={mailEnabled ? planner.manage : undefined} agenda={agenda} focusId={selection.id} onWeek={onSelect}
            onOpen={onOpen} onListen={onListen} onOpenCalendar={onOpenCalendar} />
        </>}
      </div>
      <MailMeetingDialog planner={planner} />
    </PageSheet>
  );
}

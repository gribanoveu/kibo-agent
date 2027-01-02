import { ErrorNote } from "../../ui/ErrorNote";
import type { useMailMeeting } from "../../../hooks/pages/useMailMeeting";
import { locale, useT } from "../../../lib/ui/i18n";
import { CalendarDays } from "../../icons";
import { Dropdown } from "../../ui/Dropdown";
import { Modal } from "../../ui/Modal";
import "./MailMeetingDialog.css";

export function MailMeetingDialog({ planner }: { planner: ReturnType<typeof useMailMeeting> }) {
  const t = useT();
  const { mode, fields, change, proposal, result, busy, error, close } = planner;
  if (!planner.open) return null;
  const cancel = mode === "cancel";
  const revise = mode !== "create";
  const series = fields && fields.frequency !== "once";
  const action = cancel ? t(series ? "ui.mail.cancelSeries" : "ui.mail.cancelEvent")
    : t(series ? "ui.mail.editSeries" : "ui.mail.editEvent");
  if (!fields) return <Modal open onClose={close} title={action}>
    <div className="mail-planner text-scale">
      {error ? <ErrorNote message={error} /> : <small role="status">{t("ui.calendar.loading")}</small>}
    </div>
  </Modal>;
  const minutes = (value: string) => t("ui.mail.meetingMinutes", { value });
  const title = revise ? action : t(proposal && !result ? "ui.mail.meetingReview" : "ui.mail.newMeeting");
  const submit = !proposal ? t("ui.mail.meetingReview")
    : cancel ? (proposal.attendees.length ? t("ui.mail.cancelSend") : action)
    : revise ? t(proposal.attendees.length ? "ui.mail.updateSend" : "ui.meet.save")
    : t(proposal.attendees.length ? "ui.mail.meetingSend" : "ui.mail.meetingCreate");
  const footer = result ? <button className="btn btn-primary" onClick={close}>{t("ui.common.close")}</button> : <>
    <button className="btn btn-ghost" disabled={busy} onClick={proposal && !cancel ? planner.edit : close}>
      {t(cancel ? "ui.mail.keepEvent" : proposal ? "ui.mail.edit" : "ui.common.cancel")}
    </button>
    <button className={cancel ? "btn mail-planner-cancel" : "btn btn-primary"} disabled={busy} onClick={proposal ? planner.submit : planner.review}>
      {submit}
    </button>
  </>;
  const when = new Intl.DateTimeFormat(locale(), { dateStyle: "medium", timeStyle: "short" });
  const sameDay = proposal && new Date(proposal.start).toDateString() === new Date(proposal.end).toDateString();
  const until = sameDay ? new Intl.DateTimeFormat(locale(), { timeStyle: "short" }) : when;
  return <Modal title={title} open onClose={close} footer={footer}>
    <div className="mail-planner text-scale" aria-busy={busy}>
      {(result === "unknown" || result === "unconfirmed") &&
        <ErrorNote message={t(result === "unknown" ? "ui.mail.meetingUnknown" : revise ? "ui.mail.noticePartial" : "ui.mail.meetingPartial")} />}
      {(result === "sent" || result === "personal") &&
        <strong role="status">{revise ? t(cancel ? "ui.mail.cancelledEvent" : "ui.mail.updatedEvent")
          : t(result === "sent" ? "ui.mail.meetingSent" : "ui.mail.meetingSaved")}
          {revise && result === "sent" && " " + t("ui.mail.noticeSent")}</strong>}
      {proposal ? <>
        <strong dir="auto">{proposal.subject}</strong>
        <div className="mail-planner-range"><CalendarDays size={16} />
          <span>{when.format(proposal.start)} – {until.format(proposal.end)}</span>
        </div>
        <small>{when.resolvedOptions().timeZone}</small>
        {proposal.repeat && <span>{t(`ui.mail.${proposal.repeat.frequency}`)} · {t("ui.mail.repeatInfo", { n: proposal.repeat.count })}</span>}
        {revise && !result && (cancel || proposal.attendees.length > 0) &&
          <strong>{t(!cancel ? "ui.mail.changeNotice" : proposal.attendees.length ? "ui.mail.cancelNotice" : "ui.mail.cancelPersonal")}</strong>}
        {proposal.location && <span dir="auto">{proposal.location}</span>}
        {!!proposal.attendees.length && <div>
          <small>{t("ui.mail.meetingGuests")}</small>
          <div className="mail-planner-guests">{proposal.attendees.map((address) => <span key={address}>{address}</span>)}</div>
        </div>}
        {proposal.body && <div className="mail-planner-body" dir="auto">{proposal.body}</div>}
      </> : <>
        <label>{t("ui.mail.subject")}
          <input autoFocus maxLength={255} value={fields.subject} onChange={(e) => change({ subject: e.target.value })} />
        </label>
        <div className="mail-planner-time">
          <label>{t("ui.mail.meetingDate")}
            <input maxLength={10} value={fields.date} onChange={(e) => change({ date: e.target.value })} />
          </label>
          <label>{t("ui.mail.meetingTime")}
            <input maxLength={5} value={fields.time} onChange={(e) => change({ time: e.target.value })} />
          </label>
          <div><small>{t("ui.mail.meetingLength")}</small>
            <Dropdown below right title={t("ui.mail.meetingLength")} label={minutes(fields.duration)} value={fields.duration}
              options={["15", "30", "45", "60", "90", "120"].map((value) => ({ value, label: minutes(value) }))}
              onPick={(duration) => change({ duration })} />
          </div>
        </div>
        <small>{when.resolvedOptions().timeZone}</small>
        {revise ? fields.frequency !== "once" && <span>{t(`ui.mail.${fields.frequency}`)} · {t("ui.mail.repeatInfo", { n: Number(fields.count) })}</span>
          : <div className="mail-planner-time">
            <div><small>{t("ui.mail.repeat")}</small>
              <Dropdown below title={t("ui.mail.repeat")} label={t(`ui.mail.${fields.frequency}`)} value={fields.frequency}
                options={(["once", "daily", "weekly"] as const).map((value) => ({ value, label: t(`ui.mail.${value}`) }))}
                onPick={(value) => change({ frequency: value as typeof fields.frequency })} />
            </div>
            {fields.frequency !== "once" && <label>{t("ui.mail.repeatCount")}
              <input inputMode="numeric" maxLength={2} value={fields.count} onChange={(e) => change({ count: e.target.value })} />
            </label>}
          </div>}
        <label>{t("ui.mail.meetingGuests")}
          <textarea rows={2} readOnly={revise} value={fields.guests} onChange={(e) => change({ guests: e.target.value })} />
        </label>
        {!revise && <small>{t("ui.mail.meetingHint")}</small>}
        <label>{t("ui.mail.meetingPlace")}
          <input maxLength={255} value={fields.location} onChange={(e) => change({ location: e.target.value })} />
        </label>
        <label>{t("ui.mail.meetingNotes")}
          <textarea rows={3} value={fields.body} onChange={(e) => change({ body: e.target.value })} />
        </label>
      </>}
      {error && <ErrorNote message={error} />}
    </div>
  </Modal>;
}

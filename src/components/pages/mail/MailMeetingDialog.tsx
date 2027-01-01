import { ErrorNote } from "../../ui/ErrorNote";
import type { useMailMeeting } from "../../../hooks/pages/useMailMeeting";
import { locale, useT } from "../../../lib/ui/i18n";
import { CalendarDays } from "../../icons";
import { Dropdown } from "../../ui/Dropdown";
import { Modal } from "../../ui/Modal";
import "./MailMeetingDialog.css";

export function MailMeetingDialog({ planner }: { planner: ReturnType<typeof useMailMeeting> }) {
  const t = useT();
  const { fields, change, proposal, result, busy, error, close } = planner;
  if (!fields) return null;
  const minutes = (value: string) => t("ui.mail.meetingMinutes", { value });
  const title = t(proposal && !result ? "ui.mail.meetingReview" : "ui.mail.newMeeting");
  const footer = result ? <button className="btn btn-primary" onClick={close}>{t("ui.common.close")}</button> : <>
    <button className="btn btn-ghost" disabled={busy} onClick={proposal ? planner.edit : close}>
      {t(proposal ? "ui.mail.edit" : "ui.common.cancel")}
    </button>
    <button className="btn btn-primary" disabled={busy} onClick={proposal ? planner.submit : planner.review}>
      {t(!proposal ? "ui.mail.meetingReview" : proposal.attendees.length ? "ui.mail.meetingSend" : "ui.mail.meetingCreate")}
    </button>
  </>;
  const when = new Intl.DateTimeFormat(locale(), { dateStyle: "medium", timeStyle: "short" });
  const sameDay = proposal && new Date(proposal.start).toDateString() === new Date(proposal.end).toDateString();
  const until = sameDay ? new Intl.DateTimeFormat(locale(), { timeStyle: "short" }) : when;
  return <Modal title={title} open onClose={close} footer={footer}>
    <div className="mail-planner text-scale" aria-busy={busy}>
      {(result === "unknown" || result === "unconfirmed") &&
        <ErrorNote message={t(result === "unconfirmed" ? "ui.mail.meetingPartial" : "ui.mail.meetingUnknown")} />}
      {(result === "sent" || result === "personal") &&
        <strong role="status">{t(result === "sent" ? "ui.mail.meetingSent" : "ui.mail.meetingSaved")}</strong>}
      {proposal ? <>
        <strong dir="auto">{proposal.subject}</strong>
        <div className="mail-planner-range"><CalendarDays size={16} />
          <span>{when.format(proposal.start)} – {until.format(proposal.end)}</span>
        </div>
        <small>{when.resolvedOptions().timeZone}</small>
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
        <label>{t("ui.mail.meetingGuests")}
          <textarea rows={2} value={fields.guests} onChange={(e) => change({ guests: e.target.value })} />
        </label>
        <small>{t("ui.mail.meetingHint")}</small>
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

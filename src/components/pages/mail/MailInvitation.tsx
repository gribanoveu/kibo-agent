import { ErrorNote } from "../../ui/ErrorNote";
import type { useMeetingReply } from "../../../hooks/pages/useMeetingReply";
import type { Invitation } from "../../../lib/pages/mail";
import { locale, useT } from "../../../lib/ui/i18n";
import { CalendarDays, Check, CircleHelp, Trash2, X } from "../../icons";
import { Modal } from "../../ui/Modal";
import { Switch } from "../../ui/Switch";
import "./MailInvitation.css";

export function MailInvitation({ invitation, title, meeting, disabled }: {
  invitation: Invitation;
  title: string;
  meeting: ReturnType<typeof useMeetingReply>;
  disabled: boolean;
}) {
  const t = useT();
  const { proposal, outcome, busy, close } = meeting;
  const format = new Intl.DateTimeFormat(locale(), { dateStyle: "medium", timeStyle: invitation.allDay ? undefined : "short" });
  const end = invitation.allDay ? invitation.end - 1 : invitation.end;
  const date = "formatRange" in format && typeof format.formatRange === "function"
    ? format.formatRange(invitation.start, end)
    : [format.format(invitation.start), format.format(end)].join(" – ");
  const details = <>
    <strong>{date}{invitation.allDay && " · " + t("ui.mail.allDay")}</strong>
    {invitation.organizer && <span>{t("ui.mail.organizer", { name: invitation.organizer })}</span>}
    {invitation.location && <span>{invitation.location}</span>}
    {!invitation.cancelled && invitation.series && !invitation.occurrence && <strong>{t("ui.mail.wholeSeries")}</strong>}
  </>;
  if (invitation.cancelled) {
    const action = t(invitation.series ? "ui.mail.removeSeries" : "ui.mail.removeMeeting");
    return <section className="mail-invitation" aria-label={t("ui.mail.cancelled")}>
      <div className="mail-invite-title"><CalendarDays size={16} />{t("ui.mail.cancelled")}</div>
      {details}
      {outcome && "error" in outcome ? <ErrorNote message={outcome.error} /> :
        outcome && "removal" in outcome ? <strong role="status">{t(`ui.mail.removal.${outcome.removal}`)}</strong> :
        invitation.occurrence ? <span>{t("ui.mail.cancelInstance")}</span> :
        !invitation.removable ? <span>{t("ui.mail.removal.unmatched")}</span> :
        <button type="button" className="btn btn-ghost" disabled={disabled || busy} onClick={() => meeting.choose("remove")}>
          <Trash2 size={14} />{action}
        </button>}
      {proposal && "remove" in proposal && <Modal open onClose={close}
        title={t(invitation.series ? "ui.mail.confirmSeriesRemoval" : "ui.mail.confirmRemoval")} footer={<>
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={close}>{t("ui.common.cancel")}</button>
          <button type="button" className="btn mail-invite-delete" disabled={busy} onClick={meeting.submit}>
            {busy ? t("ui.mail.responding") : action}
          </button>
        </>}>
        <div className="mail-invite-confirm text-scale">
          <strong>{title}</strong>
          {details}
          <span>{t("ui.mail.removalNote")}</span>
          {meeting.error && <ErrorNote message={meeting.error} />}
        </div>
      </Modal>}
    </section>;
  }
  return <section className="mail-invitation" aria-label={t("ui.mail.meeting")}>
    <div className="mail-invite-title"><CalendarDays size={16} />{t("ui.mail.meeting")}</div>
    {details}
    {invitation.occurrence ? <span>{t("ui.mail.singleInstance")}</span> : outcome && !("removal" in outcome) ?
      "error" in outcome ? <ErrorNote message={outcome.error} /> :
        <strong role="status">{t(`ui.mail.answered.${outcome.attendance}`)}{" · "}
          {t(outcome.notify ? "ui.mail.organizerNotified" : "ui.mail.calendarOnly")}</strong> :
      <div className="mail-invite-actions">
        {([["accept", Check], ["tentative", CircleHelp], ["decline", X]] as const).map(([answer, Icon]) =>
          <button key={answer} type="button" className="btn btn-ghost" disabled={disabled || busy}
            onClick={() => meeting.choose(answer)}><Icon size={14} />{t(`ui.mail.attend.${answer}`)}</button>)}
      </div>}
    {proposal && "attendance" in proposal && <Modal open onClose={close} title={t(`ui.mail.confirm.${proposal.attendance}`)} footer={<>
      <button type="button" className="btn btn-ghost" disabled={busy} onClick={close}>{t("ui.common.cancel")}</button>
      <button type="button" className="btn btn-primary" disabled={busy} onClick={meeting.submit}>
        {t(busy ? "ui.mail.responding" : proposal.notify ? "ui.mail.sendResponse" : "ui.mail.updateCalendar")}
      </button>
    </>}>
      <div className="mail-invite-confirm text-scale">
        <strong>{title}</strong>
        {details}
        {invitation.responseRequested && <label>{t("ui.mail.notifyOrganizer")}
          <Switch label={t("ui.mail.notifyOrganizer")} on={proposal.notify} disabled={busy} onChange={meeting.notify} />
        </label>}
        {!proposal.notify && <span>{t("ui.mail.noNotification")}</span>}
        {meeting.error && <ErrorNote message={meeting.error} />}
      </div>
    </Modal>}
  </section>;
}

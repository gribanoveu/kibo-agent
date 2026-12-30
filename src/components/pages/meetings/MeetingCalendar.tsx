import { useState } from "react";
import { useMeetingCalendar } from "../../../hooks/pages/meetings/useMeetingCalendar";
import { locale, useT } from "../../../lib/ui/i18n";
import { Calendar } from "../../icons";
import { Modal } from "../../ui/Modal";
import { Switch } from "../../ui/Switch";
import "./MeetingCalendar.css";

export function MeetingCalendar({ connect = false }: { connect?: boolean }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="btn btn-ghost" onClick={() => setOpen(true)}
        title={t("ui.calendar.title")}>
        <Calendar size={14} />
        {t(connect ? "ui.calendar.connect" : "ui.meet.calendar")}
      </button>
      {open && <CalendarDialog close={() => setOpen(false)} />}
    </>
  );
}

function CalendarDialog({ close }: { close: () => void }) {
  const t = useT();
  const c = useMeetingCalendar();
  const { day } = c;
  const issue = c.error ?? (day?.issue && t(day.issue));
  const time = new Intl.DateTimeFormat(locale(), { hour: "2-digit", minute: "2-digit" });
  const updated = new Intl.DateTimeFormat(locale(), { dateStyle: "medium", timeStyle: "short" });
  return (
    <Modal open onClose={close} title={t("ui.calendar.title")} footer={
      c.removing ? (
        <>
          <button type="button" className="btn btn-ghost" onClick={() => c.setRemoving(false)}>{t("ui.common.cancel")}</button>
          <button type="button" className="btn btn-primary" disabled={c.pending} onClick={c.disconnect}>{t("ui.calendar.disconnect")}</button>
        </>
      ) : day?.connected || day?.issue === "calendar.store" ? (
        <>
          <button type="button" className="btn btn-ghost" disabled={c.pending} onClick={() => c.setRemoving(true)}>{t("ui.calendar.disconnect")}</button>
          {day.connected && <button type="button" className="btn btn-primary" disabled={c.busy} onClick={c.sync}>{t("ui.calendar.refresh")}</button>}
        </>
      ) : (
        <button type="button" className="btn btn-primary" disabled={!day || !c.canConnect} onClick={c.connect}>{t("ui.calendar.connect")}</button>
      )
    }>
      <div className="meeting-calendar-dialog text-scale">
        {issue && <p role="alert">{issue}</p>}
        {c.removing ? <p>{t("ui.calendar.removeNote")}</p> : day?.connected ? (
          <>
            <label className="meeting-calendar-consent">
              <Switch label={t("ui.calendar.auto")} on={day.automatic} onChange={c.toggleAuto} />
              {t("ui.calendar.auto")}
            </label>
            {day.automatic && <small>{t("ui.meet.startMuted")}</small>}
            {day.paused && <p>{t("ui.calendar.paused")}</p>}
            {day.active && <p>{t("ui.calendar.until", { time: time.format(day.active.deadline) })}</p>}
            {c.confirmAuto && !day.automatic && (
              <>
                <p>{t("ui.calendar.autoNote")}</p>
                <div className="meeting-calendar-presets">
                  <button type="button" className="btn btn-ghost" disabled={c.pending} onClick={c.cancelAuto}>
                    {t("ui.common.cancel")}
                  </button>
                  <button type="button" className="btn btn-primary" disabled={c.busy} onClick={c.enableAuto}>
                    {t("ui.calendar.enable")}
                  </button>
                </div>
              </>
            )}
            <small>{t(c.permission === "denied" ? "ui.calendar.blocked" :
              c.permission === "granted" ? "ui.calendar.allowed" : "ui.calendar.unknown")}</small>
            <div className="meeting-calendar-presets">
              <button type="button" className="btn btn-ghost" disabled={c.pending} onClick={c.testNotice}>
                {t("ui.calendar.test")}
              </button>
              {c.hasSettings && (
                <button type="button" className="btn btn-ghost" disabled={c.pending} onClick={c.openSettings}>
                  {t("ui.calendar.settings")}
                </button>
              )}
            </div>
            <div className="meeting-calendar-delay">
              <label>
                {t("ui.calendar.delay")}
                <input inputMode="numeric" value={c.delay} disabled={c.pending} aria-invalid={c.invalidDelay}
                  onChange={(e) => c.editDelay(e.target.value)} />
              </label>
              <button type="button" className="btn btn-ghost" disabled={!c.canSaveDelay} onClick={c.saveDelay}>
                {t("ui.calendar.saveDelay")}
              </button>
            </div>
            <div className="meeting-calendar-presets">
              {[0, 5, 10, 15, 30, 60].map((minutes) => (
                <button key={minutes} type="button" className="btn btn-ghost" disabled={c.pending}
                  aria-pressed={c.delay === String(minutes)} onClick={() => c.editDelay(String(minutes))}>
                  {minutes}
                </button>
              ))}
            </div>
            {c.invalidDelay && <small role="alert">{t("calendar.delay")}</small>}
            <small>{t("ui.calendar.delayNote")}</small>
            <strong>{t("ui.calendar.today")}</strong>
            {day.updated !== null && <small>{t("ui.calendar.updated", { time: updated.format(day.updated) })}</small>}
            {day.incomplete && <p>{t("ui.calendar.incomplete")}</p>}
            {day.events.length === 0 && !day.incomplete && !issue && <p>{t("ui.calendar.empty")}</p>}
            {day.events.map((event) => (
              <div className="meeting-calendar-row" key={event.id}>
                <span>{event.allDay ? t("ui.calendar.allDay") : [time.format(event.start), time.format(event.end)].join(" – ")}</span>
                <span>{event.subject || t("ui.calendar.untitled")}</span>
              </div>
            ))}
          </>
        ) : day && day.issue !== "calendar.store" ? (
          <>
            <p>{t("ui.calendar.intro")}</p>
            {(["server", "domain", "login", "password"] as const).map((field) => (
              <label key={field}>
                {t(`ui.calendar.${field}`)}
                <input type={field === "password" ? "password" : "text"} autoComplete="off" spellCheck={false}
                  value={c.login[field]} disabled={c.busy} onChange={(e) => c.edit(field, e.target.value)} />
              </label>
            ))}
            <small>{t("ui.calendar.policy")}</small>
            <label className="meeting-calendar-consent">
              <Switch label={t("ui.calendar.consent")} on={c.consent} onChange={c.setConsent} />
              {t("ui.calendar.consent")}
            </label>
          </>
        ) : null}
        {(!day && !issue || c.busy) && <small role="status">{t("ui.calendar.loading")}</small>}
      </div>
    </Modal>
  );
}

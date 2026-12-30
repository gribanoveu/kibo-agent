import { useMeetingCalendar } from "../../../hooks/pages/meetings/useMeetingCalendar";
import { locale, useT } from "../../../lib/ui/i18n";
import { Calendar } from "../../icons";
import { PageSheet } from "../../ui/Page";
import { InfoTip } from "../../ui/InfoTip";
import { Switch } from "../../ui/Switch";
import "./MeetingCalendar.css";

/** The button that opens the calendar's sheet: the bar's own, or the one an
    unconnected agenda shows in place of its list. */
export function MeetingCalendar({ connect = false, onOpen }: { connect?: boolean; onOpen: () => void }) {
  const t = useT();
  return (
    <button type="button" className="btn btn-ghost" data-sheet-opener onClick={onOpen}
      title={t("ui.calendar.title")}>
      <Calendar size={14} />
      {t(connect ? "ui.calendar.connect" : "ui.meet.calendar")}
    </button>
  );
}

/** The sheet over the page — as Voices is: connection, notifications and the
    auto-recording delay, nothing that the page already shows. */
export function CalendarSettings({ onClose }: { onClose: () => void }) {
  const t = useT();
  const c = useMeetingCalendar();
  const { day } = c;
  const issue = c.error ?? (day?.issue && t(day.issue));
  const time = new Intl.DateTimeFormat(locale(), { hour: "2-digit", minute: "2-digit" });
  // The login form: no account yet, or the saved one was wiped on the server side.
  const login = !!day && !day.connected && day.issue !== "calendar.store";
  // What the OS said about notifications: a short state beside the heading, the
  // sentence on what to do about it in the tip. Unknown is the OS not saying.
  const status = c.permission === "granted" ? "ui.calendar.notify.allowed" :
    c.permission === "denied" ? "ui.calendar.notify.blocked" :
    c.permission === "notAsked" ? "ui.calendar.notify.notAsked" : "ui.calendar.notify.unknown";
  const note = c.permission === "denied" ? "ui.calendar.blocked" :
    c.permission === "notAsked" ? "ui.calendar.notAsked" :
    c.permission === "granted" ? null : "ui.calendar.unknown";
  const tone = c.permission === "granted" ? " ok" : c.permission === "unknown" ? "" : " warn";
  const action = c.removing ? (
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
  );
  return (
    <PageSheet icon={Calendar} title={t("ui.calendar.title")} label={t("ui.calendar.title")} onClose={onClose}
      info={!c.removing && login ? t("ui.calendar.intro") : undefined} actions={action}>
      <div className="meeting-calendar-dialog">
        {issue && <p role="alert">{issue}</p>}
        {c.removing ? <p>{t("ui.calendar.removeNote")}</p> : day?.connected ? (
          <>
            {day.paused && <p className="meeting-calendar-warn">{t("ui.calendar.paused")}</p>}
            {day.active && <p>{t("ui.calendar.until", { time: time.format(day.active.deadline) })}</p>}
            <div className="meeting-calendar-section">
              <span className="meeting-calendar-heading">
                {t("ui.calendar.notifications")}
                {note && <InfoTip below text={t(note)} />}
              </span>
              <small className={`meeting-calendar-status${tone}`}>{t(status)}</small>
            </div>
            <div className="meeting-calendar-presets">
              <button type="button" className="btn btn-ghost" disabled={c.pending || c.testing} onClick={() => void c.testNotice()}>
                {t("ui.calendar.test")}
              </button>
              {c.hasSettings && (
                <button type="button" className="btn btn-ghost" disabled={c.pending} onClick={c.openSettings}>
                  {t("ui.calendar.settings")}
                </button>
              )}
            </div>
            <div className="meeting-calendar-section">
              <span className="meeting-calendar-heading">
                {t("ui.calendar.automation")}
                <InfoTip below text={t("ui.calendar.autoNote")} />
              </span>
            </div>
            <div className="meeting-calendar-delay">
              <span className="meeting-calendar-delay-label">
                <label htmlFor="meeting-calendar-delay">{t("ui.calendar.delay")}</label>
                <InfoTip below text={t("ui.calendar.delayNote")} />
              </span>
              <input id="meeting-calendar-delay" inputMode="numeric" value={c.delay} disabled={c.pending} aria-invalid={c.invalidDelay}
                onChange={(e) => c.editDelay(e.target.value)} />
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
          </>
        ) : login ? (
          <>
            {(["server", "domain", "login", "password"] as const).map((field) => (
              <label key={field}>
                {t(`ui.calendar.${field}`)}
                <input type={field === "password" ? "password" : "text"} autoComplete="off" spellCheck={false}
                  value={c.login[field]} disabled={c.busy} onChange={(e) => c.edit(field, e.target.value)} />
              </label>
            ))}
            <label className="meeting-calendar-consent">
              <Switch label={t("ui.calendar.consent")} on={c.consent} onChange={c.setConsent} />
              <span>
                {t("ui.calendar.consent")}
                <InfoTip below text={t("ui.calendar.policy")} />
              </span>
            </label>
          </>
        ) : null}
        {(!day && !issue || c.busy) && <small role="status">{t("ui.calendar.loading")}</small>}
      </div>
    </PageSheet>
  );
}

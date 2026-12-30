import { useMail } from "../../../hooks/pages/useMail";
import { locale, useT } from "../../../lib/ui/i18n";
import { Inbox, RefreshCw, Search } from "../../icons";
import type { PageContext } from "../../pages";
import { InfoTip } from "../../ui/InfoTip";
import { Page, PageEmpty, PageSheet } from "../../ui/Page";
import "./MailPage.css";

export function MailPage({ openPage }: Pick<PageContext, "openPage">) {
  const t = useT();
  const mail = useMail();
  const { selected, connected, loading, error } = mail;
  const date = new Intl.DateTimeFormat(locale(), { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  const bar = (
    <div className="mail-bar">
      <strong>{t("ui.mail.inbox")}</strong>
      <span>{t("ui.mail.period")}</span>
      <InfoTip below text={t("ui.mail.readOnly")} />
      {connected && <>
        <label className="mail-search">
          <Search size={14} />
          <input value={mail.query} onChange={(e) => mail.setQuery(e.target.value)}
            aria-label={t("ui.mail.search")} placeholder={t("ui.mail.search")} />
        </label>
        <button type="button" className="btn btn-ghost" aria-pressed={mail.unread}
          onClick={() => mail.setUnread(!mail.unread)}>{t("ui.mail.unread")}</button>
        <button type="button" className="iconbtn" title={t("ui.mail.refresh")} aria-label={t("ui.mail.refresh")}
          disabled={loading} onClick={mail.refresh}><RefreshCw size={15} /></button>
      </>}
    </div>
  );
  const sheet = selected && (
    <PageSheet icon={Inbox} title={selected.subject || t("ui.mail.noSubject")} label={selected.subject || t("ui.mail.noSubject")}
      onClose={() => mail.select(undefined)}>
      <div className="mail-reader">
        <div className="mail-meta">
          <strong>{selected.sender || t("ui.mail.noSender")}</strong>
          {selected.received !== null && <time>{date.format(selected.received)}</time>}
        </div>
        <div className="mail-text" dir="auto">{selected.text || t("ui.mail.noText")}</div>
        {selected.truncated && <p className="mail-note">{t("ui.mail.truncated")}</p>}
      </div>
    </PageSheet>
  );
  return (
    <Page title={t("ui.page.mail")} bar={bar} sheet={sheet}>
      {error && <p role="alert" className="mail-error">{error}</p>}
      {!error && (connected === null || loading) && <p role="status" className="mail-note">{t("ui.mail.loading")}</p>}
      {connected === false && <PageEmpty icon={Inbox} action={
        <button type="button" className="btn btn-primary" onClick={() => openPage("meetings")}>{t("ui.mail.openMeetings")}</button>
      }>{t("ui.mail.connect")}</PageEmpty>}
      {connected && <>
        {mail.partial && <p className="mail-note">{t("ui.mail.partial")}</p>}
        {!loading && !error && !mail.rows.length && <PageEmpty icon={Inbox}>
          {t(mail.empty ? "ui.mail.empty" : "ui.mail.noMatches")}
        </PageEmpty>}
        {mail.rows.map((message) => (
          <button type="button" key={message.id} className="mail-row" data-sheet-opener
            aria-expanded={message.id === selected?.id} onClick={() => mail.select(message.id)}>
            {!message.read && <span className="mail-dot" role="img" aria-label={t("ui.mail.unreadMessage")} />}
            <span className="mail-sender">{message.sender || t("ui.mail.noSender")}</span>
            {message.received !== null && <time>{date.format(message.received)}</time>}
            <span className="mail-subject">{message.subject || t("ui.mail.noSubject")}</span>
            {message.text && <span className="mail-preview">{message.text.slice(0, 240)}</span>}
          </button>
        ))}
      </>}
    </Page>
  );
}

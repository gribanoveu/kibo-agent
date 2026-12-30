import { useMemo } from "react";
import { useMail } from "../../../hooks/pages/useMail";
import { attachmentSize, folderOptions, senderParts, type MailMessage, type Period } from "../../../lib/pages/mail";
import { locale, useT } from "../../../lib/ui/i18n";
import { ArrowLeft, ChevronDown, CircleDot, Download, FilePen, FileText, Folder, Inbox, RefreshCw, Search, Send, Trash2, X } from "../../icons";
import type { PageContext } from "../../pages";
import { Dropdown } from "../../ui/Dropdown";
import { InfoTip } from "../../ui/InfoTip";
import { Page, PageEmpty } from "../../ui/Page";
import "./MailPage.css";

type Mail = ReturnType<typeof useMail>;
const folderIcon = (kind: number) => ({ 2: Inbox, 3: FilePen, 4: Trash2, 5: Send, 6: Send }[kind] ?? Folder);

function MessageRow({ message, mail, date }: { message: MailMessage; mail: Mail; date: Intl.DateTimeFormat }) {
  const t = useT();
  const contact = mail.outgoing && message.recipient ? message.recipient : message.sender;
  const sender = senderParts(contact);
  return (
    <button type="button" className="mail-row" aria-expanded={message.id === mail.selected?.id}
      onClick={() => mail.select(message.id)}>
      {!message.read && <span className="mail-dot" role="img" aria-label={t("ui.mail.unreadMessage")} />}
      <span className="mail-sender" title={contact}>{sender.name || t("ui.mail.noSender")}</span>
      <span className="mail-row-meta">
        {!!message.attachments?.length && <span role="img" aria-label={t("ui.mail.attachments")}><FileText size={13} /></span>}
        {message.received !== null && <time>{date.format(message.received)}</time>}
      </span>
      <span className="mail-subject">{message.subject || t("ui.mail.noSubject")}</span>
      {message.text && <span className="mail-preview">{message.text.slice(0, 240)}</span>}
    </button>
  );
}

function Reader({ message, mail }: { message: MailMessage; mail: Mail }) {
  const t = useT();
  const sender = senderParts(message.sender);
  const title = message.subject || t("ui.mail.noSubject");
  return (
    <aside className="mail-reader text-scale" aria-label={title}>
      <div className="mail-reader-head">
        <button type="button" className="iconbtn" aria-label={t("ui.panel.close")} onClick={() => mail.select(undefined)}>
          <ArrowLeft size={16} />
        </button>
        <h2>{title}</h2>
      </div>
      <div className="mail-meta">
        <span className="mail-avatar" aria-hidden>{Array.from(sender.name)[0]?.toLocaleUpperCase() || <Inbox size={16} />}</span>
        <div>
          <strong>{sender.name || t("ui.mail.noSender")}</strong>
          {sender.address && <div>{sender.address}</div>}
        </div>
        {message.received !== null && <time>{new Date(message.received).toLocaleString(locale(), { dateStyle: "medium", timeStyle: "short" })}</time>}
      </div>
      {message.recipient && <div className="mail-recipient">{t("ui.mail.to", { recipient: message.recipient })}</div>}
      {!!message.attachments?.length && (
        <section className="mail-files" aria-label={t("ui.mail.attachments")}>
          {message.attachments.map((file) => (
            <button type="button" className="mail-file" key={file.id} disabled={!!mail.pending || file.oversized}
              onClick={() => void mail.saveAttachment(file.id)} aria-label={t("ui.mail.save", { name: file.name })}
              title={file.oversized ? t("mail.tooLarge") : file.name}>
              <FileText size={16} />
              <span className="mail-file-name" dir="auto">{file.name}</span>
              <small>{file.oversized ? t("ui.mail.limit") : mail.saving === file.id ? t("ui.mail.saving")
                : mail.saved.includes(file.id) ? t("ui.mail.saved") : file.size !== null && attachmentSize(file.size, locale())}</small>
              {!file.oversized && <Download size={15} />}
            </button>
          ))}
        </section>
      )}
      {message.truncated && <div className="mail-truncated">
        <span>{t("ui.mail.truncated")}</span>
        <button type="button" className="btn btn-ghost" disabled={!!mail.pending} onClick={mail.full}>
          {t(mail.pending === "body" ? "ui.mail.fetching" : "ui.mail.full")}
        </button>
      </div>}
      <div className="mail-text" dir="auto">{message.text || t("ui.mail.noText")}</div>
    </aside>
  );
}

export function MailPage({ openPage }: Pick<PageContext, "openPage">) {
  const t = useT();
  const mail = useMail();
  const { selected, connected, pending, error } = mail;
  const folders = useMemo(() => folderOptions(mail.folders).map((folder) => {
    const Icon = folderIcon(folder.kind);
    return { ...folder, icon: <Icon size={15} /> };
  }), [mail.folders]);
  const active = folders.find((item) => item.value === mail.folder);
  const periods = [
    { value: "week", label: t("ui.mail.period") },
    { value: "month", label: t("ui.mail.month") },
    { value: "all", label: t("ui.mail.all") },
  ];
  const date = new Intl.DateTimeFormat(locale(), { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  const bar = (
    <div className="mail-bar">
      <div className="mail-title"><Inbox size={17} /><strong>{t("ui.page.mail")}</strong>
        <InfoTip below text={t("ui.mail.readOnly")} />
      </div>
      {connected && <>
        <label className="mail-search">
          <Search size={14} />
          <input value={mail.query} onChange={(e) => mail.setQuery(e.target.value)}
            aria-label={t("ui.mail.search")} placeholder={t("ui.mail.search")} />
          {mail.query && <button type="button" className="iconbtn" aria-label={t("ui.mail.clear")} onClick={() => mail.setQuery("")}><X size={13} /></button>}
        </label>
        <Dropdown below right label={periods.find((p) => p.value === mail.period)?.label}
          title={t("ui.mail.range")} options={periods} value={mail.period} locked={!!pending}
          onPick={(value) => mail.open(undefined, value as Period)} />
        <button type="button" className="iconbtn" title={t("ui.mail.refresh")} aria-label={t("ui.mail.refresh")}
          disabled={!!pending} onClick={() => mail.open()}><RefreshCw size={15} /></button>
      </>}
    </div>
  );
  return (
    <Page title={t("ui.page.mail")} bar={bar}>
      {error && <p role="alert" className="mail-error">{error}</p>}
      {connected === null && !error && <p role="status" className="mail-note">{t("ui.mail.loading")}</p>}
      {connected === false && <PageEmpty icon={Inbox} action={
        <button type="button" className="btn btn-primary" onClick={() => openPage("meetings")}>{t("ui.mail.openMeetings")}</button>
      }>{t("ui.mail.connect")}</PageEmpty>}
      {connected && <div className={`mail-layout${selected ? " reading" : ""}`}>
        <nav className="mail-folders" aria-label={t("ui.mail.folders")}>
          <div className="mail-heading">{t("ui.mail.folders")}</div>
          {folders.map((item) => <button type="button" key={item.value} title={item.label}
            aria-current={mail.folder === item.value} disabled={!!pending} onClick={() => mail.open(item.value)}>
            {item.icon}<span>{item.label}</span>
          </button>)}
        </nav>
        <section className="mail-list">
          <div className="mail-list-head">
            <strong className="mail-list-title">{active?.label ?? t("ui.mail.inbox")}</strong>
            <div className="mail-picker">
              <Dropdown below label={<span>{active?.label ?? t("ui.mail.inbox")}</span>} title={t("ui.mail.folders")}
                options={folders} value={mail.folder ?? ""} locked={!!pending} onPick={(id) => mail.open(id)} />
            </div>
            <button type="button" className="btn btn-ghost" aria-pressed={mail.unread} onClick={() => mail.setUnread(!mail.unread)}>
              <CircleDot size={13} />{t("ui.mail.unread")}
            </button>
          </div>
          <div className="mail-rows" key={mail.folder + mail.period}>
            {pending === "open" && <p className="mail-note" role="status">{t("ui.mail.loading")}</p>}
            {!pending && !error && !mail.rows.length && <PageEmpty icon={Inbox}>
              {t(mail.empty ? "ui.mail.empty" : "ui.mail.noMatches")}
            </PageEmpty>}
            {mail.rows.map((message) => <MessageRow key={message.id} message={message} mail={mail} date={date} />)}
            {mail.partial && <button type="button" className="btn btn-ghost mail-more" disabled={!!pending} onClick={mail.more}>
              <ChevronDown size={14} />{t(pending === "more" ? "ui.mail.loading" : "ui.mail.more")}
            </button>}
          </div>
        </section>
        {selected ? <Reader key={selected.id} message={selected} mail={mail} /> :
          <div className="mail-placeholder"><Inbox size={30} />{t("ui.mail.choose")}</div>}
      </div>}
    </Page>
  );
}

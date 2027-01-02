import { ErrorNote } from "../../ui/ErrorNote";
import { Fragment, useEffect, useMemo, useState } from "react";
import { useMail } from "../../../hooks/pages/useMail";
import { attachmentSize, folderOptions, senderParts, type ConversationRow, type MailMessage, type Period } from "../../../lib/pages/mail";
import { locale, useT } from "../../../lib/ui/i18n";
import { CalendarDays, ArrowLeft, Undo2, Users, FileCode, Info, Loader2, ChevronDown, ChevronRight, GitBranch, MessagesSquare, CircleCheck, CircleDot, PencilLine, Download, FilePen, FileText, Folder, FolderInput, FolderTree, ListChecks, Square, Star, Inbox, Mail as MailIcon, RefreshCw, Settings2, Search, Send, Trash2, X } from "../../icons";
import type { PageContext } from "../../pages";
import { day } from "../../../lib/ui/day";
import { Tabs } from "../../ui/Tabs";
import { Dropdown } from "../../ui/Dropdown";
import { NoticeBar } from "../../ui/NoticeBar";
import { Page, PageEmpty } from "../../ui/Page";
import { recipients, type Person } from "../../../lib/pages/mailCompose";
import { Recipients } from "./Recipients";
import { MailContactsSheet } from "./MailContactsSheet";
import { MailFoldersSheet } from "./MailFoldersSheet";
import { MailMeetingDialog } from "./MailMeetingDialog";
import { MailSettingsSheet } from "./MailSettingsSheet";
import { MailText } from "./MailQuote";
import { MailHtml } from "./MailHtml";
import { MailInvitation } from "./MailInvitation";
import { AssistantMenu, AssistantResult } from "./MailAssistant";
import { MailCompose } from "./MailCompose";
import "./MailPage.css";

type Mail = ReturnType<typeof useMail>;
const folderIcon = (kind: number) => ({ 2: Inbox, 3: FilePen, 4: Trash2, 5: Send, 6: Send }[kind] ?? Folder);
// How long the reader waits behind a spinner for a formatted body before
// showing the plain preview and letting the body arrive on its own.
const waitForHtml = 5_000;

function MessageRow({ message, mail, date }: { message: MailMessage; mail: Mail; date: Intl.DateTimeFormat }) {
  const t = useT();
  const contact = mail.outgoing && message.recipient ? message.recipient : message.sender;
  const sender = mail.outgoing ? recipients(contact)[0] : senderParts(contact);
  const checked = mail.checked?.includes(message.id);
  return (
    <button type="button" className="mail-row" aria-expanded={mail.checked ? undefined : message.id === mail.selected?.id}
      role={mail.checked ? "checkbox" : undefined} aria-checked={checked}
      disabled={!!mail.checked && (!!mail.pending || (!checked && mail.checked.length >= 50))}
      onClick={() => mail.toggle(message.id)}>
      {mail.checked && <span className="mail-check">{checked ? <CircleCheck size={15} /> : <Square size={15} />}</span>}
      {!message.read && <span className="mail-dot" role="img" aria-label={t("ui.mail.unreadMessage")} />}
      <span className="mail-sender" title={sender?.address || sender?.name}>{sender?.name || t("ui.mail.noSender")}</span>
      <span className="mail-row-meta">
        {message.invitation && <span role="img" aria-label={t("ui.mail.meeting")}><CalendarDays size={13} /></span>}
        {message.flagged && <span className="mail-flag" role="img" aria-label={t("ui.mail.flagged")}><Star size={13} /></span>}
        {message.attachments?.some((file) => !file.contentId) && <span role="img" aria-label={t("ui.mail.attachments")}><FileText size={13} /></span>}
        {message.received !== null && <time>{date.format(message.received)}</time>}
      </span>
      <span className="mail-subject">{message.subject || t("ui.mail.noSubject")}</span>
      {message.text && <span className="mail-preview">{message.text.slice(0, 240)}</span>}
    </button>
  );
}

function Branch({ row }: { row: ConversationRow }) {
  const { guides, fork, parent, continues } = row;
  return <span className="mail-graph" aria-hidden>
    {guides.map((through, i) => <span key={i}
      className={`mail-lane${through ? " through" : ""}${fork && i === guides.length - 1 ? " elbow" : ""}`} />)}
    <span className={`mail-node${parent && !fork ? " from" : ""}${continues ? " to" : ""}`}><span /></span>
  </span>;
}

function MoveActions({ mail }: { mail: Mail }) {
  const t = useT();
  const locked = mail.locked || mail.checked?.length === 0;
  return <div className="mail-move">
    {!!mail.destinations.length && <Dropdown below right label={<span role="img" aria-label={t("ui.mail.move")}><FolderInput size={15} /></span>} title={t("ui.mail.move")}
      heading={t("ui.mail.move")} options={mail.destinations} value="" locked={locked} onPick={mail.move} />}
    {mail.trash && <button type="button" className="iconbtn" title={t("ui.mail.trash")} aria-label={t("ui.mail.trash")}
      disabled={locked} onClick={() => mail.trash && mail.move(mail.trash.value)}><Trash2 size={15} /></button>}
  </div>;
}

function Reader({ message, mail }: { message: MailMessage; mail: Mail }) {
  const t = useT();
  const sender = senderParts(message.sender);
  const files = message.attachments?.filter((file) => !file.contentId);
  const author = recipients(message.sender)[0];
  const to = useMemo(() => recipients(message.recipient), [message.recipient]);
  const cc = useMemo(() => recipients(message.cc), [message.cc]);
  const disabled = !mail.canReply || !mail.canCompose;
  const contact = (p: Person) => mail.contacts.view(p, mail.inDrafts ? undefined : message.id);
  const flagAction = t(message.flagged ? "ui.mail.unflag" : "ui.mail.flag");
  const action = t(message.read ? "ui.mail.markUnread" : "ui.mail.markRead");
  const format = t(mail.pending === "html" ? "ui.mail.fetching" : mail.formatted ? "ui.mail.plain" : "ui.mail.html");
  const title = message.subject || t("ui.mail.noSubject");
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (!mail.openingHtml) return;
    const timer = setTimeout(() => setSlow(true), waitForHtml);
    return () => clearTimeout(timer);
  }, [mail.openingHtml, message.id]);
  return (
    <aside className="mail-reader text-scale" aria-label={title}>
      <div className="mail-reader-head">
        <button type="button" className="iconbtn" title={t("ui.mail.backToList")}
          aria-label={t("ui.mail.backToList")} onClick={() => mail.select(undefined)}>
          <ArrowLeft size={16} />
        </button>
        <div className="mail-actions">
          {mail.sourceFolder && <button type="button" className="btn btn-ghost"
            disabled={mail.sessionLocked || mail.search.busy} onClick={mail.openSource}>
            <Folder size={14} />{t("ui.mail.openSource", { folder: mail.sourceFolder.name })}
          </button>}
          {mail.canReply && (mail.inDrafts ? message.editableDraft && <button type="button" className="btn btn-ghost"
            disabled={disabled} onClick={() => mail.compose.resume(message)}><FilePen size={14} />{t("ui.mail.editDraft")}</button>
            : (["reply", "replyAll", "forward"] as const).map((mode) =>
            <button type="button" className={`mail-response mail-${mode}`} key={mode}
              title={t(`ui.mail.${mode}`)} aria-label={t(`ui.mail.${mode}`)} disabled={disabled}
              onClick={() => void mail.compose.begin(mode, message)}>
              {mode === "replyAll" ? <Users size={16} /> : mode === "forward" ? <Undo2 size={16} /> : null}
              <span>{t(`ui.mail.${mode}`)}</span>
            </button>))}
        </div>
        {!mail.search.active && <div className="mail-reader-tools">
          {!mail.compose.open && <AssistantMenu assistant={mail.assistant} />}
          <button type="button" className="iconbtn mail-toggle-flag" title={flagAction} aria-label={flagAction}
            aria-pressed={!!message.flagged} disabled={mail.cached || mail.compose.busy || !!mail.pending} onClick={() => mail.setFlag(!message.flagged)}>
            <Star size={15} />
          </button>
          <MoveActions mail={mail} />
          <button type="button" className="iconbtn" title={action} aria-label={action}
            disabled={mail.cached || mail.compose.busy || !!mail.pending} onClick={() => mail.setRead(!message.read)}>
            {message.read ? <CircleDot size={16} /> : <CircleCheck size={16} />}
          </button>
          <button type="button" className="iconbtn" disabled={mail.cached || mail.compose.busy || !!mail.pending}
            title={format} aria-label={format} onClick={mail.toggleHtml}>
            {mail.pending === "html" ? <Loader2 className="mail-spin" size={16} /> : mail.formatted ? <FileText size={16} /> : <FileCode size={16} />}
          </button>
        </div>}
      </div>
      <h2 dir="auto">{title}</h2>
      {!mail.compose.open && <AssistantResult assistant={mail.assistant} />}
      {mail.parent && <button type="button" className="mail-parent" onClick={mail.openParent}>
        <GitBranch size={13} />
        {t("ui.mail.parent", { name: senderParts(mail.parent.sender).name || t("ui.mail.noSender") })}
      </button>}
      <div className="mail-meta">
        {author?.address.includes("@") ?
          <button type="button" className="mail-author" title={t("ui.mail.contactOpen", { address: author.address })}
            aria-label={t("ui.mail.contactOpen", { address: author.address })} onClick={() => contact(author)}>
            <span className="mail-avatar" aria-hidden>{Array.from(author.name)[0]?.toLocaleUpperCase()}</span>
            <span><strong>{author.name}</strong>{author.name !== author.address && <bdi>{author.address}</bdi>}</span>
          </button> :
          <div className="mail-author">
            <span className="mail-avatar" aria-hidden>{Array.from(sender.name)[0]?.toLocaleUpperCase() || <MailIcon size={16} />}</span>
            <strong>{sender.name || t("ui.mail.noSender")}</strong>
          </div>}
        {message.received !== null && <time>{new Date(message.received).toLocaleString(locale(), { dateStyle: "medium", timeStyle: "short" })}</time>}
      </div>
      {mail.liveInbox && message.invitation && <MailInvitation invitation={message.invitation}
        title={title} meeting={mail.meeting} disabled={disabled} />}
      <Recipients field="to" people={to} contact={contact} />
      <Recipients field="cc" people={cc} contact={contact} />
      {mail.inDrafts && <Recipients field="bcc" people={recipients(message.bcc)} contact={contact} />}
      {mail.inDrafts && !message.editableDraft && <p className="mail-note">{t("ui.mail.readOnlyDraft")}</p>}
      {!!files?.length && (
        <section className="mail-files" aria-label={t("ui.mail.attachments")}>
          {files.map((file) => (
            <button type="button" className="mail-file" key={file.id} disabled={mail.cached || mail.compose.busy || !!mail.pending || file.oversized}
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
      {!mail.formatted && message.truncated && <div className="mail-truncated">
        <span>{t("ui.mail.truncated")}</span>
        {!mail.search.active && <button type="button" className="btn btn-ghost" disabled={mail.cached || mail.compose.busy || !!mail.pending} onClick={mail.full}>
          {t(mail.pending === "body" ? "ui.mail.fetching" : "ui.mail.full")}
        </button>}
      </div>}
      {mail.formatted ? <MailHtml separateQuotes tree={mail.formatted.tree} files={mail.formatted.files ?? message.attachments} images={mail.formatted.images}
        load={mail.loadImage} busy={mail.compose.busy || !!mail.pending} /> :
        mail.openingHtml && !slow ?
          <div className="mail-body-wait" role="status" aria-label={t("ui.mail.fetching")}><Loader2 size={20} /></div> :
          <MailText text={message.text || t("ui.mail.noText")} />}
    </aside>
  );
}

function MailWarning({ message }: { message: string }) {
  const [closed, setClosed] = useState(false);
  return closed ? null : <ErrorNote message={message} onClose={() => setClosed(true)} />;
}

export function MailPage({ openPage, visible }: Pick<PageContext, "openPage" | "visible">) {
  const t = useT();
  const mail = useMail(visible);
  const { selected, connected, pending, error, compose } = mail;
  const { locked, checked, moved, target, search } = mail;
  const changingSelection = pending === "move" || pending === "setMany" || (search.active && !!pending);
  const composeLabel = t(compose.draft ? "ui.mail.draft" : "ui.mail.compose");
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
  const time = new Intl.DateTimeFormat(locale(), { hour: "2-digit", minute: "2-digit" });
  const today = new Date();
  const refreshing = pending === "open" || search.busy;
  const refreshLabel = t(refreshing ? "ui.mail.refreshing" : mail.inboxChanged ? "ui.mail.inboxChanged" : "ui.mail.refresh");
  const copy = mail.cachedAt === undefined ? undefined :
    t(mail.unreachable ? "ui.mail.offlineCopy" : "ui.mail.cached", { date: date.format(mail.cachedAt) });
  const bar = connected !== false && (
    <div className="mail-bar">
      <button type="button" className="btn btn-primary mail-write" aria-label={composeLabel} title={composeLabel}
        disabled={!mail.canCompose} onClick={() => void compose.begin("compose")}>
        <PencilLine size={15} /><span>{composeLabel}</span>
      </button>
      <button type="button" className="btn btn-ghost mail-plan" title={t("ui.mail.newMeeting")} aria-label={t("ui.mail.newMeeting")}
        disabled={!mail.canCompose || locked || search.active} onClick={mail.planner.begin}><CalendarDays size={15} /><span>{t("ui.mail.newMeeting")}</span></button>
      <div className="mail-search">
        <Search size={14} />
        <input disabled={changingSelection} value={mail.query} onChange={(e) => mail.setQuery(e.target.value)}
          aria-label={t("ui.mail.search")} placeholder={t("ui.mail.searchShort")} />
        {mail.query && <button type="button" className="iconbtn" aria-label={t("ui.mail.clear")} disabled={changingSelection} onClick={() => mail.setQuery("")}><X size={13} /></button>}
        {search.available && !search.active && !checked && <button className="iconbtn mail-search-all" type="button"
          title={t("ui.mail.searchAll")} aria-label={t("ui.mail.searchAll")} disabled={locked} onClick={mail.searchAll}>
          <FolderTree size={15} /><span>{t("ui.mail.allFolders")}</span>
        </button>}
      </div>
      {copy ? <span className="mail-copy" role={mail.unreachable ? "alert" : "status"} title={copy} aria-label={copy}>
        <Info size={14} />{t(mail.unreachable ? "ui.mail.offlineShort" : "ui.mail.cachedShort")}
      </span> : !search.active && <Dropdown below right label={periods.find((p) => p.value === mail.period)?.label}
        title={t("ui.mail.range")} options={periods} value={mail.period} locked={mail.sessionLocked || !!checked || !connected}
        onPick={(value) => mail.open(undefined, value as Period)} />}
      <button type="button" className="iconbtn mail-refresh" title={refreshLabel} aria-label={refreshLabel}
        data-changed={mail.inboxChanged && !refreshing || undefined}
        disabled={mail.sessionLocked || !!checked || search.busy || !connected} onClick={search.active ? mail.searchAll : () => mail.open()}>
        {refreshing ? <Loader2 className="mail-spin" size={15} /> : <RefreshCw size={15} />}
      </button>
      <button type="button" className="iconbtn" title={t("ui.mail.contacts")} aria-label={t("ui.mail.contacts")}
        disabled={!mail.folder || search.busy} onClick={mail.contacts.list}><Users size={15} /></button>
      <button type="button" className="iconbtn" title={t("ui.mail.settings")} aria-label={t("ui.mail.settings")}
        disabled={!mail.canConfigure} onClick={mail.settings.show}><Settings2 size={15} /></button>
    </div>
  );
  return (
    <Page title={t("ui.page.mail")} bar={bar} sheet={connected && (
      mail.contacts.open && !mail.contacts.picker ? <MailContactsSheet mail={mail} /> :
        mail.folderEditor.open ? <MailFoldersSheet folders={mail.folderEditor} /> :
        <MailSettingsSheet settings={mail.settings} periods={periods} />
    )}>
      {connected && <MailMeetingDialog planner={mail.planner} />}
      {connected && <MailCompose mail={mail} compose={compose} assistant={mail.assistant} />}
      <div className="mail-notices">
        {connected && mail.folderEditor.notice && <NoticeBar icon={<CircleCheck size={16} />}
          text={mail.folderEditor.notice} onDismiss={mail.folderEditor.dismiss} dismissLabel={t("ui.common.close")} />}
        {compose.announceRecovery && !compose.open && <NoticeBar onDismiss={compose.dismissRecovery} dismissLabel={t("ui.common.close")} icon={<FilePen size={16} />} text={t("ui.mail.restored")}
          action={<button type="button" className="btn btn-ghost" disabled={!mail.canCompose}
            onClick={() => void compose.begin("compose")}>{t("ui.mail.continueDraft")}</button>} />}
        {compose.restoreFailed && <MailWarning message={t("ui.mail.restoreFailed")} />}
        {compose.autosave === "clearFailed" && <MailWarning message={t("ui.mail.clearFailed")} />}
        {compose.autosave === "failed" && !compose.open && <MailWarning message={t("ui.mail.draftBlocked")} />}
        {compose.savedDraft && <NoticeBar icon={<CircleCheck size={16} />} text={t("ui.mail.draftSaved")}
          onDismiss={compose.dismiss} dismissLabel={t("ui.common.close")}
          action={mail.drafts && !mail.inDrafts && <button type="button" className="btn btn-ghost" disabled={locked || !!checked}
            onClick={() => { compose.dismiss(); mail.open(mail.drafts); }}>{t("ui.mail.openDrafts")}</button>} />}
        {compose.sent && <NoticeBar icon={<Send size={16} />} text={t("ui.mail.sent")}
          onDismiss={compose.dismiss} dismissLabel={t("ui.common.close")} />}
        {moved && target && <NoticeBar icon={<FolderInput size={16} />} onDismiss={mail.dismissMove} dismissLabel={t("ui.common.close")}
          text={t("ui.mail.moved", { n: moved.count, total: moved.total, folder: target.label })}
          action={<button type="button" className="btn btn-ghost" disabled={mail.sessionLocked} onClick={() => mail.open(target.value)}>{t("ui.mail.openTarget")}</button>} />}
        {mail.cacheFailed && <MailWarning message={t("ui.mail.cacheFailed")} />}
        {error && <ErrorNote message={error} onClose={mail.clearError} />}
        {error && (mail.settings.loadError || !mail.folder) && <button type="button" className="btn btn-ghost mail-retry"
          disabled={locked} onClick={mail.settings.loadError ? mail.settings.retry : () => mail.open()}>
          <RefreshCw size={14} />{t("ui.mail.retryLoading")}
        </button>}
      </div>
      {connected === false && <PageEmpty icon={MailIcon} action={
        <button type="button" className="btn btn-primary" onClick={() => openPage("meetings")}>{t("ui.mail.openMeetings")}</button>
      }>{t("ui.mail.connect")}</PageEmpty>}
      {connected !== false && (mail.folder || !error) && <div className={`mail-layout${selected ? " reading" : ""}`}>
        <section className="mail-list" aria-busy={refreshing}>
          <div className="mail-list-head">
            {search.active ? <>
              <span className="mail-count">{t("ui.mail.allFolders")}</span>
              <button type="button" className="iconbtn" title={t("ui.mail.searchBack")} aria-label={t("ui.mail.searchBack")}
                disabled={!!pending} onClick={mail.exitSearch}><X size={15} /></button>
            </> : checked ? <>
              <span className="mail-count">{t("ui.mail.selected", { n: checked.length })}</span>
              <MoveActions mail={mail} />
            </> : <>
              <div className="mail-picker">
                <Dropdown below label={<span>{active?.label ?? t("ui.mail.inbox")}</span>} title={t("ui.mail.folders")}
                  footer={{ icon: <FolderTree size={15} />, label: t("ui.mail.manageFolders"), onRun: mail.folderEditor.begin }}
                  options={folders} value={mail.folder ?? ""} locked={mail.cached || mail.sessionLocked || connected === null} onPick={(id) => mail.open(id)} />
              </div>
              <button type="button" className="iconbtn" title={t("ui.mail.flaggedOnly")} aria-label={t("ui.mail.flaggedOnly")}
                aria-pressed={mail.flaggedOnly} onClick={() => mail.setFlaggedOnly(!mail.flaggedOnly)}><Star size={14} /></button>
            </>}
            {!search.active && <button type="button" className="iconbtn" aria-label={t(checked ? "ui.mail.stopSelecting" : "ui.mail.select")}
              title={t(checked ? "ui.mail.stopSelecting" : "ui.mail.select")} disabled={mail.cached || locked || (!checked && !mail.rows.length)}
              onClick={mail.selectMany}>{checked ? <X size={14} /> : <ListChecks size={15} />}</button>}
          </div>
          {!search.active && !checked && <Tabs label={t("ui.mail.filter")}
            tabs={[{ id: "all", label: t("ui.mail.allMessages") }, { id: "unread", label: t("ui.mail.unread") }]}
            value={mail.unread ? "unread" : "all"} onChange={(value) => mail.setUnread(value === "unread")} />}
          {checked && <div className="mail-list-head">
            <button type="button" className="btn btn-ghost" disabled={locked} onClick={mail.toggleAll}>
              {t(checked.length ? "ui.mail.clearSelection" : mail.rows.length > 50 ? "ui.mail.first50" : "ui.mail.selectAll")}
            </button>
            <Dropdown below right label={t("ui.mail.mark")} value="" options={mail.marks}
              locked={locked || !checked.length} onPick={mail.markMany} />
          </div>}
          <div className="mail-rows" key={mail.folder + mail.period}>
            {(pending === "open" || connected === null) && !mail.rows.length && <p className="mail-note" role="status"><Loader2 size={15} />{t("ui.mail.loading")}</p>}
            {search.busy && !mail.rows.length && <p className="mail-note" role="status"><Loader2 size={15} />{t("ui.mail.searching")}</p>}
            {connected && !pending && !search.busy && !error && !mail.rows.length && <PageEmpty icon={MailIcon}>
              {t(mail.empty ? "ui.mail.empty" : "ui.mail.noMatches")}
            </PageEmpty>}
            {mail.threads.map(({ key, messages, tree }, index) => {
              const expanded = mail.expanded.has(key);
              const received = messages[0].received;
              const rowDate = (message: MailMessage) => !search.active && received !== null && message.received !== null &&
                new Date(message.received).toDateString() === new Date(received).toDateString() ? time : date;
              const previous = mail.threads[index - 1]?.messages[0].received;
              const heading = received !== null && !search.active &&
                (previous == null || new Date(received).toDateString() !== new Date(previous).toDateString());
              return <Fragment key={key}>
                {heading && <h3 className="mail-day">{day(new Date(received), today)}</h3>}
                {messages.length === 1 ? <MessageRow message={messages[0]} mail={mail} date={search.active ? date : time} /> :
                  <div className="mail-conversation">
                    <button type="button" className="mail-thread" aria-expanded={expanded} onClick={() => mail.toggleThread(key)}>
                      {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                      {tree ? <GitBranch size={14} /> : <MessagesSquare size={14} />}
                      {t("ui.mail.thread", { n: messages.length })}
                      {messages.some((m) => !m.read) && <span className="mail-dot" aria-label={t("ui.mail.unread")} role="img" />}
                    </button>
                    {expanded && tree ? tree.map((row) =>
                      <div className="mail-branch" key={row.message.id}>
                        <Branch row={row} />
                        <MessageRow message={row.message} mail={mail} date={rowDate(row.message)} />
                      </div>) :
                      (expanded ? messages : messages.slice(0, 1)).map((message) =>
                        <MessageRow key={message.id} message={message} mail={mail}
                          date={rowDate(message)} />)}
                  </div>}
              </Fragment>;
            })}
            {mail.partial && !checked && <button type="button" className="btn btn-ghost mail-more" disabled={locked || search.busy} onClick={mail.more}>
              <ChevronDown size={14} />{t(search.busy ? "ui.mail.searching" : pending === "more" ? "ui.mail.loading" : "ui.mail.more")}
            </button>}
          </div>
        </section>
        {selected ? <Reader key={selected.id} message={selected} mail={mail} /> :
          <PageEmpty icon={checked ? ListChecks : MailIcon}>{t(checked ? "ui.mail.selectHint" : "ui.mail.choose")}</PageEmpty>}
      </div>}
    </Page>
  );
}

import { ErrorNote } from "../../ui/ErrorNote";
import { useRef } from "react";
import type { useMailCompose } from "../../../hooks/pages/useMailCompose";
import { fields } from "../../../lib/pages/mailCompose";
import { attachmentSize } from "../../../lib/pages/mail";
import { locale, useT } from "../../../lib/ui/i18n";
import { Users, Eye, FilePen, Plus, Send, X } from "../../icons";
import { Modal } from "../../ui/Modal";
import { AssistantResult, type Assistant } from "./MailAssistant";
import { MailHtml } from "./MailHtml";
import { MailBodyEditor } from "./MailBodyEditor";
import type { useMail } from "../../../hooks/pages/useMail";
import { MailContactsSheet } from "./MailContactsSheet";
import { Recipients } from "./Recipients";
import "./MailCompose.css";

export function MailCompose({ mail, compose, assistant }: { mail: ReturnType<typeof useMail>; compose: ReturnType<typeof useMailCompose>; assistant: Assistant }) {
  const t = useT();
  const files = useRef<HTMLInputElement>(null);
  const { draft, review, busy, update, directory } = compose;
  if (!draft) return null;
  if (mail.contacts.picker && compose.open) return <MailContactsSheet mail={mail} />;
  if (compose.replacing) return <Modal open title={t("ui.mail.draftConflict")} onClose={compose.cancelReplacement}
    footer={<>
      <button type="button" className="btn btn-ghost" onClick={compose.replace}>{t("ui.mail.replaceDraft")}</button>
      <button type="button" className="btn btn-primary" onClick={() => compose.begin("compose")}>{t("ui.mail.continueDraft")}</button>
    </>}>
    <div className="mail-compose text-scale"><p>{t("ui.mail.oneDraft")}</p></div>
  </Modal>;
  const footer = <>
    {compose.error && <ErrorNote message={compose.error} />}
    {(!review || compose.uncertain) && <button className="btn btn-ghost" type="button" disabled={busy} onClick={compose.discard}>{t(draft.serverId ? "ui.mail.discardChanges" : "ui.mail.discard")}</button>}
    {review && !compose.uncertain && <button className="btn btn-ghost" type="button" disabled={busy} onClick={compose.edit}>{t("ui.mail.edit")}</button>}
    {compose.canSave && <button className="btn btn-ghost" type="button" disabled={busy} onClick={compose.saveDraft}>
      <FilePen size={14} />{t(busy ? "ui.mail.savingDraft" : compose.restored && draft.serverId ? "ui.mail.saveCopy" : "ui.mail.saveDraft")}
    </button>}
    <button key={review ? "send" : "review"} className="btn btn-primary" type="button" disabled={busy || compose.waitingPreview} onClick={review ? compose.send : compose.check}>
      {review ? <Send size={14} /> : <Eye size={14} />}{t(!review ? "ui.mail.review" : busy ? "ui.mail.sending" : compose.uncertain ? "ui.mail.retry" : "ui.mail.send")}
    </button>
  </>;
  return <Modal wide open={compose.open} title={t(review ? "ui.mail.review" : draft.serverId ? "ui.mail.editDraft" : `ui.mail.${draft.mode}`)}
    onClose={compose.hide} footer={footer}>
    <div className="mail-compose text-scale" inert={busy}>
      {draft.serverId && !draft.markdown && <p>{t(compose.restored ? "ui.mail.restoredCopy" : "ui.mail.savedCopyHint")}</p>}
      {review && <p>{t("ui.mail.recipientsTotal", { n: fields.reduce((n, key) => n + draft.people[key].length, 0) })}</p>}
      {draft.unknownSelf && <p>{t("ui.mail.unknownSelf")}</p>}
      {draft.mode === "forward" && <p>{t("ui.mail.forwardNote")}</p>}
      {fields.map((key) => <div className="mail-field" key={key}
        onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) directory.focus(undefined); }}>
        <Recipients contact={review ? undefined : (p) => mail.contacts.pick(key, p)} field={key} people={draft.people[key]} review={review}
          remove={review ? undefined : (p) => update({ people: { ...draft.people, [key]: draft.people[key].filter((person) => person !== p) } })} />
        {!review && <div className="mail-address">
          <input value={draft.input[key]} aria-label={t(`ui.mail.${key}`)} placeholder={draft.people[key].length ? t("ui.mail.addMore") : t(`ui.mail.${key}`) + " · " + t("ui.mail.nameOrAddress")}
            onFocus={() => directory.focus(key)}
            onPaste={(e) => {
              const value = e.clipboardData.getData("text/plain");
              if (!draft.input[key] && /[,;\n\r]/.test(value)) {
                e.preventDefault();
                compose.add(key, value);
              }
            }}
            onChange={(e) => update({ input: { ...draft.input, [key]: e.target.value } })} />
          <button type="button" className="iconbtn" onClick={() => mail.contacts.pick(key)}
            title={t("ui.mail.contacts")} aria-label={t("ui.mail.pick", { field: t(`ui.mail.${key}`) })}>
            <Users size={15} />
          </button>
          <button type="button" className="iconbtn" disabled={!draft.input[key].trim()} onClick={() => compose.add(key)}
            aria-label={t("ui.mail.addPerson", { field: t(`ui.mail.${key}`) })}><Plus size={14} /></button>
        </div>}
        {directory.field === key && <div className="mail-directory" role="group" aria-label={t("ui.mail.directory")}>
          {directory.contacts.map((person) => <button type="button" key={person.address}
            onMouseDown={(e) => e.preventDefault()} onClick={() => compose.choose(key, person)}>
            <bdi>{person.name}</bdi>{person.name !== person.address && <bdi>{person.address}</bdi>}
          </button>)}
          {!directory.contacts.length && <p role="status">{t(directory.busy ? "ui.mail.directoryBusy"
            : directory.failed ? "ui.mail.directoryError" : "ui.mail.directoryEmpty")}</p>}
        </div>}
      </div>)}
      {review ? <>
        <h3>{draft.subject || t("ui.mail.noSubject")}</h3>
        {compose.preview ? <MailHtml tree={compose.preview} /> : compose.waitingPreview && !compose.error
          ? <p role="status">{t("ui.mail.previewBusy")}</p>
          : <div className="mail-review-body">{draft.body}</div>}
      </>
        : <>
          <input aria-label={t("ui.mail.subject")} placeholder={t("ui.mail.subject")} value={draft.subject}
            onChange={(e) => update({ subject: e.target.value })} />
          <MailBodyEditor body={draft.body} markdown={!!draft.markdown} update={update} assistant={assistant} />
          <AssistantResult assistant={assistant} />
        </>}
      {draft.files.map((file, i) => <div className="mail-address" key={i}>
        <span>{file.name}</span><small>{attachmentSize(file.size, locale())}</small>
        {!review && <button className="iconbtn" type="button" aria-label={t("ui.mail.remove", { name: file.name })}
          onClick={() => update({ files: draft.files.filter((_, n) => n !== i) })}><X size={14} /></button>}
      </div>)}
      {!review && <>
        <input hidden ref={files} type="file" multiple onChange={(e) => {
          update({ files: [...draft.files, ...Array.from(e.target.files ?? [])] });
          e.target.value = "";
        }} />
        <button type="button" className="btn btn-ghost" onClick={() => files.current?.click()}><Plus size={14} />{t("ui.mail.attach")}</button>
      </>}
      {compose.autosave === "failed" ? <ErrorNote message={t("ui.mail.autosaveFailed")} />
        : !review && <p role="status">{t(compose.autosave === "saved" ? "ui.mail.savedLocally"
          : compose.autosave === "pending" ? "ui.mail.savingDraft" : "ui.mail.draftNote")}</p>}
    </div>
  </Modal>;
}

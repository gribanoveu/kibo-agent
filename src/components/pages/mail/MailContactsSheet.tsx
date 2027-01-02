import type { useMail } from "../../../hooks/pages/useMail";
import { useCopied } from "../../../hooks/ui/useCopied";
import type { MailContact } from "../../../lib/pages/mail";
import { useT } from "../../../lib/ui/i18n";
import { ArrowLeft, Check, Copy, Plus, PencilLine, Search, Star, Users, X } from "../../icons";
import { ErrorNote } from "../../ui/ErrorNote";
import { Modal } from "../../ui/Modal";
import { PageSheet } from "../../ui/Page";
import "./MailContactsSheet.css";

type Mail = ReturnType<typeof useMail>;

function Avatar({ person }: { person: MailContact }) {
  return <span className="mail-contact-avatar" aria-hidden>{Array.from(person.name || person.address)[0]?.toLocaleUpperCase()}</span>;
}

function AddRecipient({ mail, person, full }: { mail: Mail; person: MailContact; full?: boolean }) {
  const t = useT();
  const field = mail.contacts.picker;
  if (!field) return null;
  const added = mail.compose.chosen.has(person.address.toLowerCase());
  const label = added ? t("ui.mail.picked") : t("ui.mail.pickAddress", { address: person.address });
  return <button type="button" className={full ? "btn btn-primary" : "iconbtn"} title={label} aria-label={label} disabled={added}
    onClick={() => mail.compose.pick(field, person)}>
    {added ? <Check size={16} /> : <Plus size={16} />}
    {full && (added ? label : t("ui.mail.addPerson", { field: t(`ui.mail.${field}`) }))}
  </button>;
}

function ContactRow({ mail, person, resolved }: { mail: Mail; person: MailContact; resolved: boolean }) {
  return <div className="mail-contact-item">
    <button type="button" className="mail-contact-row" onClick={() => mail.contacts.view(person, undefined, resolved)}>
      <Avatar person={person} />
      <span><bdi>{person.name}</bdi>{person.name !== person.address && <bdi>{person.address}</bdi>}</span>
    </button>
    <AddRecipient mail={mail} person={person} />
  </div>;
}

function ContactCard({ mail, person }: { mail: Mail; person: MailContact }) {
  const t = useT();
  const { contacts, settings } = mail;
  const { group, picker } = contacts;
  const { copied, copy } = useCopied();
  const star = t(contacts.favorite ? "ui.mail.contactRemove" : "ui.mail.contactAdd");
  const fields = [
    ["contactTitle", person.title], ["contactCompany", person.company], ["contactOffice", person.office],
    ["contactPhone", person.phone], ["contactMobile", person.mobile],
  ] as const;
  return <div className="mail-contact-card">
    <div className="mail-contact-heading">
      <Avatar person={person} />
      <h3 dir="auto">{person.name}</h3>
      <button type="button" className="iconbtn" title={star} aria-label={star} aria-pressed={contacts.favorite}
        disabled={settings.saving} onClick={contacts.toggleFavorite}><Star size={17} /></button>
    </div>
    <div className="mail-contact-actions">
      {picker ? <AddRecipient full mail={mail} person={person} /> :
      <button className="btn btn-primary" type="button" disabled={!mail.canCompose} onClick={() => mail.writeContact(false)}>
        <PencilLine size={14} />{t("ui.mail.writePerson")}
      </button>}
      {contacts.online && <button type="button" className="btn btn-ghost" disabled={group.busy || contacts.directory.busy}
        aria-expanded={group.expand} onClick={group.toggle}><Users size={14} />{t("ui.mail.group")}</button>}
      {!picker && mail.canReplyToContact &&
        <button className="btn btn-ghost" type="button" disabled={!mail.canCompose}
          aria-label={t("ui.mail.replyPerson", { name: person.address })} onClick={() => mail.writeContact(true)}>
          {t("ui.mail.reply")}
        </button>}
    </div>
    {settings.error && <ErrorNote message={settings.error} onClose={settings.clearError} />}
    <dl>
      <dt>{t("ui.mail.contactEmail")}</dt>
      <dd><bdi>{person.address}</bdi>
        <button className="iconbtn" type="button" title={t(copied ? "ui.chat.copied" : "ui.mail.contactCopy")}
          aria-label={t("ui.mail.contactCopy")} onClick={() => copy(person.address)}>
          {copied ? <Check size={14} /> : <Copy size={14} />}
        </button>
      </dd>
      {fields.map(([label, value]) => value && <div key={label}>
        <dt>{t(`ui.mail.${label}`)}</dt><dd dir="auto">{value}</dd>
      </div>)}
    </dl>
    {group.expand && <section>
      <h3>{t("ui.mail.group")}{group.total > 0 && ` · ${group.total}`}</h3>
      {group.total > 5 && <div className="mail-contact-search">
        <Search size={15} /><input value={group.filter} onChange={(e) => group.setFilter(e.target.value)}
          aria-label={t("ui.mail.findPerson")} placeholder={t("ui.mail.findPerson")} />
      </div>}
      {!group.visible.length && <p role="status">{t(group.busy ? "ui.mail.directoryBusy" : group.failed
        ? "ui.mail.groupError" : group.total ? "ui.mail.noMatches" : "ui.mail.groupEmpty")}</p>}
      {group.visible.map((member) => <ContactRow key={member.address} mail={mail} person={member} resolved={false} />)}
      {group.more && <button type="button" className="btn btn-ghost" onClick={contacts.more}>{t("ui.mail.more")}</button>}
    </section>}
  </div>;
}

export function MailContactsSheet({ mail }: { mail: Mail }) {
  const t = useT();
  const { contacts } = mail;
  const { person, query, directory, favorites, recent, results } = contacts;
  const title = t(person ? "ui.mail.contactCard" : "ui.mail.contacts");
  function group(label: string, rows: MailContact[], resolved = false) {
    return rows.length > 0 && <section>
      <h3>{label}</h3>
      {rows.map((entry) => <ContactRow key={entry.address} mail={mail} person={entry} resolved={resolved} />)}
    </section>;
  }
  const back = person && <button className="btn btn-ghost" type="button" onClick={contacts.list}>
    <ArrowLeft size={14} />{t("ui.mail.backToList")}
  </button>;
  const content = <div className="mail-contacts">
      {person ? <ContactCard mail={mail} person={person} key={person.address} /> : <>
        <div className="mail-contact-search">
          <Search size={15} />
          <input autoFocus value={query} onChange={(e) => contacts.setQuery(e.target.value)}
            placeholder={t("ui.mail.contactSearch")} aria-label={t("ui.mail.contactSearch")} />
          {query && <button type="button" className="iconbtn" aria-label={t("ui.mail.clear")}
            onClick={() => contacts.setQuery("")}><X size={14} /></button>}
        </div>
        {contacts.online && !directory.active && <p>{t("ui.mail.contactHint")}</p>}
        {group(t("ui.mail.contactFavorites"), favorites)}
        {group(t("ui.mail.directory"), results, true)}
        {group(t("ui.mail.contactRecent"), recent)}
        {contacts.hasMore && <button type="button" className="btn btn-ghost" onClick={contacts.more}>{t("ui.mail.more")}</button>}
        {!directory.busy && !directory.failed && !favorites.length && !results.length && !recent.length &&
          <p>{t("ui.mail.noMatches")}</p>}
      </>}
      {directory.busy && <p role="status">{t("ui.mail.directoryBusy")}</p>}
      {directory.failed && <p role="status">{t("ui.mail.contactError")}</p>}
    </div>;
  if (contacts.picker) return <Modal open onClose={contacts.close}
    title={t("ui.mail.pick", { field: t(`ui.mail.${contacts.picker}`) })}
    footer={<>{back}<button type="button" className="btn btn-primary" onClick={contacts.close}>
      {t("ui.mail.donePicking")}</button></>}>
    <div className="text-scale">{content}</div>
  </Modal>;
  return <PageSheet icon={Users} title={title} label={title} onClose={contacts.close} actions={back}>
    {content}
  </PageSheet>;
}

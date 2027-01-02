import type { useMail } from "../../../hooks/pages/useMail";
import { useCopied } from "../../../hooks/ui/useCopied";
import type { MailContact } from "../../../lib/pages/mail";
import { useT } from "../../../lib/ui/i18n";
import { ArrowLeft, Check, Copy, PencilLine, Search, Star, Users, X } from "../../icons";
import { ErrorNote } from "../../ui/ErrorNote";
import { PageSheet } from "../../ui/Page";
import "./MailContactsSheet.css";

type Mail = ReturnType<typeof useMail>;

function Avatar({ person }: { person: MailContact }) {
  return <span className="mail-contact-avatar" aria-hidden>{Array.from(person.name || person.address)[0]?.toLocaleUpperCase()}</span>;
}

function ContactCard({ mail, person }: { mail: Mail; person: MailContact }) {
  const t = useT();
  const { contacts, settings } = mail;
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
      <button className="btn btn-primary" type="button" disabled={!mail.canCompose} onClick={() => mail.writeContact(false)}>
        <PencilLine size={14} />{t("ui.mail.writePerson")}
      </button>
      {mail.canReplyToContact &&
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
      {rows.map((entry) => <button key={entry.address} type="button" className="mail-contact-row"
        onClick={() => contacts.view(entry, undefined, resolved)}>
        <Avatar person={entry} />
        <span><bdi>{entry.name}</bdi>{entry.name !== entry.address && <bdi>{entry.address}</bdi>}</span>
      </button>)}
    </section>;
  }
  return <PageSheet icon={Users} title={title} label={title} onClose={contacts.close}
    actions={person && <button className="btn btn-ghost" type="button" onClick={contacts.list}>
      <ArrowLeft size={14} />{t("ui.mail.backToList")}
    </button>}>
    <div className="mail-contacts">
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
    </div>
  </PageSheet>;
}

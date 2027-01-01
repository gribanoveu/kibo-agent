import { useMemo, useState, type ReactNode } from "react";
import { textSections } from "../../../lib/pages/mailQuotes";
import { useT } from "../../../lib/ui/i18n";
import { ChevronDown, ChevronRight } from "../../icons";
import "./MailQuote.css";

export function MailQuote({ children }: { children: ReactNode }) {
  const t = useT();
  // The previous letter stays folded: the reader opens what is being asked of it.
  const [open, setOpen] = useState(false);
  return <section className="mail-quote">
    <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
      {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
      {t("ui.mail.quoted")}
    </button>
    {open && <div className="mail-quote-body" dir="auto">{children}</div>}
  </section>;
}

export function MailText({ text }: { text: string }) {
  const sections = useMemo(() => textSections(text), [text]);
  return <div className="mail-text" dir="auto">
    {sections[0]}
    {sections.slice(1).map((part, i) => <MailQuote key={i}>{part}</MailQuote>)}
  </div>;
}

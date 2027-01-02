import { useState } from "react";
import type { Field, Person } from "../../../lib/pages/mailCompose";
import { useT } from "../../../lib/ui/i18n";
import { X } from "../../icons";
import "./Recipients.css";

const collapsedLimit = 8;

export function Recipients({ field, people, remove, contact, review }: {
  field: Field;
  people: Person[];
  remove?: (person: Person) => void;
  contact?: (person: Person) => void;
  review?: boolean;
}) {
  const t = useT();
  const [expanded, expand] = useState(false);
  const [search, setSearch] = useState("");
  if (!people.length) return null;
  const term = search.trim().toLocaleLowerCase();
  const visible = expanded ? people.filter((p) => !term || (p.name + " " + p.address).toLocaleLowerCase().includes(term)) : people.slice(0, collapsedLimit);
  const label = t(`ui.mail.${field}`);
  return (
    <div className="mail-people" role="group" aria-label={label}>
      <div className="mail-people-line">
        <button type="button" className="mail-people-toggle" aria-expanded={expanded} onClick={() => { expand(!expanded); setSearch(""); }}>
          {label}
        </button>
        <div className="mail-people-list">
          {!expanded && visible.map((p, i) => <span className="mail-person" key={i}>
            <button type="button" title={p.address} onClick={() => contact && p.address.includes("@") ? contact(p) : expand(true)}>
              <bdi>{review ? p.address : p.name}</bdi>
            </button>
            {remove && <button type="button" aria-label={t("ui.mail.remove", { name: p.address })} onClick={() => remove(p)}><X size={12} /></button>}
          </span>)}
          {(expanded || people.length > collapsedLimit) && <button type="button" className="mail-people-toggle" onClick={() => { expand(!expanded); setSearch(""); }}>
            {expanded ? t("ui.mail.collapse") : t("ui.mail.others", { n: people.length - collapsedLimit })}
          </button>}
        </div>
      </div>
      {expanded && <div className="mail-people-box">
        {people.length > 5 && <input aria-label={t("ui.mail.findPerson")} placeholder={t("ui.mail.findPerson")}
          value={search} onChange={(e) => setSearch(e.target.value)} />}
        <div className="mail-people-scroll">
          {!visible.length && <span>{t("ui.mail.noMatches")}</span>}
          {visible.map((p, i) => <div key={i}>
            {contact && p.address.includes("@") ?
              <button type="button" className="mail-person-details" onClick={() => contact(p)}>
                <bdi>{p.name}</bdi>{p.name !== p.address && <bdi>{p.address}</bdi>}
              </button> :
              <span><bdi>{p.name}</bdi>{p.name !== p.address && <bdi>{p.address}</bdi>}</span>}
            {remove && <button type="button" className="iconbtn" aria-label={t("ui.mail.remove", { name: p.address })} onClick={() => remove(p)}><X size={13} /></button>}
          </div>)}
        </div>
      </div>}
    </div>
  );
}

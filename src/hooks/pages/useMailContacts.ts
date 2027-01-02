import { useEffect, useMemo, useState } from "react";
import type { InboxSnapshot, MailContact } from "../../lib/pages/mail";
import { recipients, type Person } from "../../lib/pages/mailCompose";
import { useDirectoryQuery } from "./useMailSearch";
import type { useMailSettings } from "./useMailSettings";

const key = (person: Person) => person.address.toLowerCase();

export function useMailContacts(snapshot: InboxSnapshot | undefined, settings: ReturnType<typeof useMailSettings>) {
  const [openedSession, show] = useState<string>();
  const [limit, setLimit] = useState(50);
  const [query, setQuery] = useState("");
  const [selected, select] = useState<{ person: MailContact; sourceId?: string; resolved?: boolean }>();
  const session = snapshot?.session;
  const open = !!session && session === openedSession;
  const online = snapshot?.cachedAt === undefined;
  const favorites = settings.value?.favorites ?? [];
  const term = query.trim().toLowerCase();
  const lookup = selected ? selected.resolved ? "" : selected.person.address : query.trim();
  const directory = useDirectoryQuery(open && online ? session : undefined, lookup);

  useEffect(() => {
    setLimit(50);
    show(undefined);
    select(undefined);
    setQuery("");
  }, [session]);

  const listing = open && !selected;
  const people = useMemo(() => {
    const byAddress = new Map<string, Person>();
    if (!listing || !snapshot) return [];
    for (const message of snapshot.messages) {
      for (const raw of [message.sender, message.recipient, message.cc]) {
        for (const person of recipients(raw)) {
          if (!person.address.includes("@")) continue;
          const prior = byAddress.get(key(person));
          if (!prior || prior.name === prior.address) byAddress.set(key(person), person);
        }
      }
    }
    return [...byAddress.values()];
  }, [listing, snapshot]);

  const matches = (p: Person) => !term || key(p).includes(term) || p.name.toLowerCase().includes(term);
  const exact = (person: Person) => directory.contacts.find((hit) => key(hit) === key(person));
  const hit = selected && exact(selected.person);
  const person = selected && (hit ? { ...hit, address: selected.person.address,
    name: hit.name === hit.address ? selected.person.name : hit.name } : selected.person);
  const starred = new Set(favorites.map(key));
  const found = new Set(directory.contacts.map(key));
  const known = new Set([...starred, ...found]);
  const recent = people.filter((p) => !known.has(key(p)) && matches(p));
  const favorite = person && starred.has(key(person));

  function view(person: MailContact, sourceId?: string, resolved = false) {
    settings.clearError();
    select({ person, sourceId, resolved });
    show(session);
  }

  return {
    open, query, person, sourceId: selected?.sourceId, online, directory, favorite,
    setQuery: (value: string) => { setLimit(50); setQuery(value); },
    favorites: favorites.filter((p) => matches(p) || found.has(key(p))),
    recent: recent.slice(0, limit), hasMore: recent.length > limit, more: () => setLimit(limit + 50),
    results: directory.contacts.filter((p) => !starred.has(key(p))),
    list: () => { settings.clearError(); select(undefined); show(session); },
    view,
    close: () => { setLimit(50); show(undefined); setQuery(""); select(undefined); },
    toggleFavorite: () => {
      if (!person) return;
      void settings.saveFavorites(favorite ? favorites.filter((p) => key(p) !== key(person))
        : [...favorites, { name: person.name, address: person.address }]);
    },
  };
}

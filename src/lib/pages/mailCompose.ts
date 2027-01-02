import type { MailMessage } from "./mail";

export type Person = { name: string; address: string };
export type Field = "to" | "cc" | "bcc";
export const fields = ["to", "cc", "bcc"] as const;
export type People = Record<Field, Person[]>;
export type Mode = "compose" | "reply" | "replyAll" | "forward";

// Exchange separates mailboxes with commas. Pasted Outlook lists also use semicolons.
export function recipients(raw = ""): Person[] {
  const people: Person[] = [];
  let quoted = false, start = 0;
  function take(end: number) {
    const value = raw.slice(start, end).trim();
    start = end + 1;
    if (!value) return;
    const match = value.match(/^([^<>]*)<([^<>]+)>$/u);
    const address = (match?.[2] ?? value).trim();
    const name = match?.[1].trim().replace(/^"(.*)"$/u, "$1").replace(/\\(["\\])/g, "$1") || address;
    people.push({ name, address });
  }
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (quoted && c === "\\") i++;
    else if (c === '"') quoted = !quoted;
    else if (!quoted && /[,;\r\n]/.test(c)) take(i);
  }
  take(raw.length);
  return people;
}

export function initialPeople(mode: Mode, message?: MailMessage, own: string[] = [], person?: Person): People {
  const people: People = { to: [], cc: [], bcc: [] };
  if (person) return { ...people, to: [{ name: person.name, address: person.address }] };
  if (!message || mode === "forward" || mode === "compose") return people;
  const seen = new Set(own.map((address) => address.toLowerCase()));
  function add(field: Field, raw?: string) {
    for (const p of recipients(raw)) {
      const key = p.address.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      people[field].push(p);
    }
  }
  add("to", message.replyTo || message.sender);
  if (mode === "replyAll") {
    add("to", message.recipient);
    add("cc", message.cc);
  }
  return people;
}

export function initialSubject(mode: Mode, message?: MailMessage) {
  if (!message || mode === "compose") return "";
  const prefix = mode === "forward" ? "Fwd:" : "Re:";
  return message.subject.toLowerCase().startsWith(prefix.toLowerCase()) ? message.subject : prefix + " " + message.subject;
}

export function addresses(people: People, allowEmpty = false) {
  const seen = new Set<string>();
  const result: Record<Field, string[]> = { to: [], cc: [], bcc: [] };
  for (const key of fields) {
    for (const { address } of people[key]) {
      if (!/^[^\s<>@,;"]+@[^\s<>@,;"]+$/u.test(address) || seen.has(address.toLowerCase())) return;
      seen.add(address.toLowerCase());
      result[key].push(address);
    }
  }
  if ((allowEmpty || seen.size) && seen.size <= 1000) return result;
}

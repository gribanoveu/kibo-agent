import { useEffect, useRef, useState } from "react";
import { mailSearch, normalizeMail, type MailMessage, type MailContact } from "../../lib/pages/mail";
import { fields, type Field, type People } from "../../lib/pages/mailCompose";
import { errorText } from "../../lib/ui/i18n";

export function useMailboxSearch(session: string | undefined, input: string) {
  const query = input.trim();
  const [results, setResults] = useState<MailMessage[]>();
  const [next, setNext] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const generation = useRef(0);

  function reset() {
    generation.current++;
    setResults(undefined);
    setNext(null);
    setError(undefined);
    setBusy(false);
  }

  useEffect(() => {
    reset();
    return () => { generation.current++; };
  }, [session, query]);

  const length = Array.from(query).length;
  const available = !!session && length >= 2 && length <= 256;
  async function run(offset = 0) {
    if (!session || !available || busy) return;
    const current = ++generation.current;
    setBusy(true);
    setError(undefined);
    if (!offset) {
      setResults([]);
      setNext(null);
    }
    try {
      const hits = await mailSearch(session, query, false, offset);
      if (current !== generation.current) return;
      const rows = hits.messages.map((m) => normalizeMail(m));
      setResults((prior) => offset ? [...(prior ?? []), ...rows] : rows);
      setNext(hits.next);
    } catch (reason) {
      if (current === generation.current) setError(errorText(reason));
    } finally {
      if (current === generation.current) setBusy(false);
    }
  }
  return { available, results, busy, error, clearError: () => setError(undefined), active: results !== undefined, reset, run,
    more: next !== null, loadMore: () => next !== null && run(next) };
}

export function useDirectoryQuery(session: string | undefined, query: string) {
  const [result, setResult] = useState<{ query: string; session: string; contacts: MailContact[]; failed?: boolean }>();
  const length = Array.from(query).length;
  const active = !!session && length >= 3 && length <= 256 && !/[,;<>\r\n]/.test(query);
  useEffect(() => {
    setResult(undefined);
    if (!session || !active) return;
    let live = true;
    const timer = window.setTimeout(async () => {
      try {
        const { contacts } = await mailSearch(session, query, true);
        if (live) setResult({ session, query, contacts });
      } catch {
        if (live) setResult({ session, query, contacts: [], failed: true });
      }
    }, 350);
    return () => { live = false; window.clearTimeout(timer); };
  }, [session, query, active]);

  const matches = active && result?.session === session && result?.query === query ? result : undefined;
  return { active, busy: active && !matches, failed: matches?.failed, contacts: matches?.contacts ?? [] };
}

export function useMailDirectory(session: string | undefined, input: Record<Field, string> | undefined, people?: People) {
  const [field, focus] = useState<Field>();
  const query = (field && input?.[field]?.trim()) || "";
  const { active, busy, failed, contacts } = useDirectoryQuery(session, query);
  const existing = new Set(active && people ? fields.flatMap((f) => people[f].map((p) => p.address.toLowerCase())) : []);
  return { field: active ? field : undefined, focus, busy, failed,
    contacts: contacts.filter((p) => !existing.has(p.address.toLowerCase())) };
}

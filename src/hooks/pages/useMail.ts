import { useEffect, useMemo, useState } from "react";
import { mailConnected, mailInbox, type InboxSnapshot } from "../../lib/pages/mail";
import { onCalendarChanged } from "../../lib/pages/meetings/calendar";
import { errorText } from "../../lib/ui/i18n";
import { useLiveRead } from "../ui/useLiveRead";

export function useMail() {
  // Calendar events include recording and sync progress. Only a change of
  // connection should trigger a new mail request.
  const connection = useLiveRead<boolean | null>(mailConnected, onCalendarChanged, null);
  const connected = connection.value;
  const [snapshot, setSnapshot] = useState<InboxSnapshot>();
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [selected, select] = useState<string>();
  const [query, setQuery] = useState("");
  const [unread, setUnread] = useState(false);

  useEffect(() => {
    let live = true;
    setError(undefined);
    if (!connected) {
      setSnapshot(undefined);
      select(undefined);
      setQuery("");
      setUnread(false);
      setLoading(false);
      return;
    }
    setLoading(true);
    void mailInbox().then(
      (next) => {
        if (!live) return;
        setSnapshot(next);
        select((id) => next.messages.some((m) => m.id === id) ? id : undefined);
      },
      (reason) => {
        if (!live) return;
        setSnapshot(undefined);
        select(undefined);
        setError(errorText(reason));
      },
    ).finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [connected, attempt]);

  const rows = useMemo(() => {
    const term = query.trim().toLocaleLowerCase();
    return snapshot?.messages.filter((message) =>
      (!unread || !message.read) && (!term || [message.sender, message.subject, message.text]
        .some((value) => value.toLocaleLowerCase().includes(term))),
    ) ?? [];
  }, [snapshot, query, unread]);

  return {
    connected, loading, error: connection.error ?? error,
    rows, selected: connected ? rows.find((m) => m.id === selected) : undefined, select,
    query, setQuery, unread, setUnread, partial: snapshot?.partial, empty: !snapshot?.messages.length,
    refresh: () => setAttempt((n) => n + 1),
  };
}

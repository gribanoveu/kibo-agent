import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { mailConnected, mailInbox, mailSaveAttachment, mergeMail, type InboxSnapshot, type MailRequest, type Period } from "../../lib/pages/mail";
import { onCalendarChanged } from "../../lib/pages/meetings/calendar";
import { errorText } from "../../lib/ui/i18n";
import { matches } from "../../lib/shortcuts";
import { useMailCompose } from "./useMailCompose";
import { useLiveRead } from "../ui/useLiveRead";

export function useMail() {
  const connection = useLiveRead<boolean | null>(mailConnected, onCalendarChanged, null);
  const connected = connection.value;
  const [snapshot, setSnapshot] = useState<InboxSnapshot>();
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState<MailRequest["kind"] | "attachment">();
  const [saving, setSaving] = useState<string>();
  const [saved, setSaved] = useState<string[]>([]);
  const [period, setPeriod] = useState<Period>("week");
  const [selected, select] = useState<string>();
  const [query, setQuery] = useState("");
  const [unread, setUnread] = useState(false);
  const compose = useMailCompose(connected ? snapshot?.session : undefined);
  const generation = useRef(0);

  const request = useCallback(async (action: MailRequest) => {
    const current = ++generation.current;
    setError(undefined);
    setPending(action.kind);
    try {
      const batch = await mailInbox(action);
      if (current !== generation.current) return;
      setSnapshot((previous) => mergeMail(previous, batch));
      if (action.kind === "open") {
        setPeriod(action.period);
        setSaved([]);
      }
      select((id) => id && (batch.removed.includes(id) ||
        (action.kind === "open" && !batch.messages.some((m) => m.id === id))) ? undefined : id);
    } catch (reason) {
      if (current !== generation.current) return;
      setError(errorText(reason));
    } finally {
      if (current === generation.current) setPending(undefined);
    }
  }, []);

  useEffect(() => {
    if (connected) void request({ kind: "open", folder: null, period: "week" });
    else {
      setSnapshot(undefined);
      setSaved([]);
      setSaving(undefined);
      select(undefined);
      setQuery("");
      setUnread(false);
      setPending(undefined);
      setError(undefined);
    }
    return () => { generation.current++; };
  }, [connected, request]);

  useEffect(() => {
    if (!selected) return;
    const close = (e: KeyboardEvent) => {
      if (matches(e, "close") && !e.defaultPrevented && !document.querySelector('[role="listbox"],[role="dialog"]')) select(undefined);
    };
    document.addEventListener("keydown", close);
    return () => document.removeEventListener("keydown", close);
  }, [selected]);

  const rows = useMemo(() => {
    const term = query.trim().toLocaleLowerCase();
    return snapshot?.messages.filter((message) =>
      (!unread || !message.read) && (!term || [message.sender, message.recipient ?? "", message.cc ?? "", message.subject, message.text]
        .some((value) => value.toLocaleLowerCase().includes(term))),
    ) ?? [];
  }, [snapshot, query, unread]);

  async function saveAttachment(id: string) {
    if (!snapshot || !selected || pending) return;
    const current = ++generation.current;
    setSaving(id);
    setPending("attachment");
    setError(undefined);
    try {
      const completed = await mailSaveAttachment(snapshot.session, selected, id);
      if (completed && current === generation.current) {
        setSaved((prior) => prior.includes(id) ? prior : [...prior, id]);
      }
    } catch (reason) {
      if (current === generation.current) setError(errorText(reason));
    } finally {
      if (current === generation.current) {
        setSaving(undefined);
        setPending(undefined);
      }
    }
  }

  function open(folder = snapshot?.folder ?? null, range = period) {
    if (folder !== snapshot?.folder || range !== period) {
      select(undefined);
      setQuery("");
      setUnread(false);
    }
    void request({ kind: "open", folder, period: range });
  }

  return {
    compose, canCompose: !!snapshot && !pending && !compose.busy,
    saveAttachment, saving, saved,
    connected, pending, error: connection.error ?? error, query, setQuery, unread, setUnread, period,
    rows, selected: connected ? rows.find((m) => m.id === selected) : undefined, select,
    outgoing: [3, 5, 6].includes(snapshot?.folders.find((f) => f.id === snapshot.folder)?.kind ?? 0),
    folders: snapshot?.folders ?? [], folder: snapshot?.folder, partial: snapshot?.partial, empty: !snapshot?.messages.length,
    open, more: () => snapshot && request({ kind: "more", session: snapshot.session }),
    setRead: (read: boolean) => {
      if (snapshot && selected && !pending) void request({ kind: "setRead", session: snapshot.session, id: selected, read });
    },
    full: () => snapshot && selected && request({ kind: "body", session: snapshot.session, id: selected }),
  };
}

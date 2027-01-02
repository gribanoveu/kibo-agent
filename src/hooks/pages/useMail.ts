import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { mailHtml, bodyOpening, matchesPreview, type MailNode } from "../../lib/pages/mailHtml";
import { reportFrontendError } from "../../lib/window/frontendLog";
import { matchesMailFetch, mailThreads, folderOptions, mailCached, mailInbox, mailSaveAttachment, onMailChanged, mergeMail, type InboxSnapshot, type MailAttachment, type MailMessage, type MailRequest, type Period } from "../../lib/pages/mail";
import { errorText, isUiError, t } from "../../lib/ui/i18n";
import { matches } from "../../lib/shortcuts";
import { useMailContacts } from "./useMailContacts";
import { useMailAssistant } from "./useMailAssistant";
import { useFeatures } from "./catalog/useFeatures";
import { useMailFolders } from "./useMailFolders";
import { useMailboxSearch } from "./useMailSearch";
import { useMeetingReply } from "./useMeetingReply";
import { useMailMeeting } from "./useMailMeeting";
import { pendingDraftWrites } from "./useMailAutosave";
import { useMailCompose } from "./useMailCompose";
import { useMailReadTimer, useMailSettings } from "./useMailSettings";

export function useMail(visible = true) {
  const [inboxChanged, setInboxChanged] = useState(false);
  const [extended, setExtended] = useState(false);
  const [snapshot, setSnapshot] = useState<InboxSnapshot>();
  const settings = useMailSettings(snapshot?.session);
  const contacts = useMailContacts(snapshot, settings);
  const cached = snapshot?.cachedAt !== undefined;
  const offline = useRef(false);
  offline.current = !!settings.value?.offline;
  const { connected } = settings;
  const initialPeriod = useRef<Period>("week");
  initialPeriod.current = settings.value?.period ?? "week";
  const [unreachable, setUnreachable] = useState(false);
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState<MailRequest["kind"] | "attachment">();
  const [saving, setSaving] = useState<string>();
  const [saved, setSaved] = useState<string[]>([]);
  const [period, setPeriod] = useState<Period>("week");
  const [selected, select] = useState<string>();
  const [formatted, setFormatted] = useState<{ session: string; id: string; files?: MailAttachment[]; tree: MailNode[]; images: Map<string, string> }>();
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [checked, setChecked] = useState<string[]>();
  const [moved, setMoved] = useState<{ destination: string; count: number; total: number }>();
  const [query, setQuery] = useState("");
  const [flaggedOnly, setFlaggedOnly] = useState(false);
  const search = useMailboxSearch(connected && !cached ? snapshot?.session : undefined, query);
  const [unread, setUnread] = useState(false);
  const compose = useMailCompose(connected && !cached ? snapshot?.session : undefined, settings.value?.signature, snapshot?.recovery, snapshot?.recoveryFailed);
  const generation = useRef(0);

  const request = useCallback(async (action: MailRequest, options: {
    preview?: boolean; locate?: MailMessage; automaticHtml?: boolean; htmlFor?: { folder: string; message: MailMessage };
  } = {}) => {
    const { preview, locate, automaticHtml } = options;
    const current = ++generation.current;
    if (!automaticHtml) setError(undefined);
    setUnreachable(false);
    setPending(action.kind);
    if (action.kind === "move" || action.kind === "setMany") setMoved(undefined);
    try {
      if (preview) {
        // A missing or unreadable local copy must never block a live refresh.
        const copy = await mailCached().catch(() => null);
        if (current !== generation.current) return;
        if (copy && offline.current) setSnapshot(mergeMail(undefined, copy));
      }
      if (action.kind === "open") {
        await pendingDraftWrites();
        if (current !== generation.current) return;
      }
      const batch = await mailInbox(action);
      if (current !== generation.current) return;
      if (action.kind === "inline") {
        const image = batch.image;
        if (!image || !["image/png", "image/jpeg"].includes(image.mediaType)) return setError(t("mail.image"));
        const src = "data:" + image.mediaType + ";base64," + image.data;
        setFormatted((view) => {
          if (!view || view.session !== action.session || view.id !== action.id) return view;
          const images = new Map(view.images);
          if (images.size >= 6) images.delete(images.keys().next().value!);
          images.set(action.attachment, src);
          return { ...view, images };
        });
        return;
      }
      if (action.kind === "html") {
        const target = options.htmlFor;
        const fetched = batch.messages[0];
        const tree = batch.html && mailHtml(batch.html);
        if (!tree || !target || batch.session !== action.session || batch.folder !== target.folder ||
            batch.messages.length !== 1 || fetched.id !== action.id || !matchesMailFetch(target.message, fetched) ||
            !matchesPreview(target.message.text, tree)) {
          // A refused HTML body looks like any other unformatted mail in the window:
          // keep why it was refused in `~/.kibo/logs.db` to read afterwards.
          void reportFrontendError({ kind: "error", message: "mail-html-rejected " + JSON.stringify({
            tree: !!tree, target: !!target, session: batch.session === action.session,
            folder: `${batch.folder} / ${target?.folder}`, count: batch.messages.length,
            id: `${fetched?.id} / ${action.id}`,
            fetch: !!target && !!fetched && matchesMailFetch(target.message, fetched),
            preview: !!tree && !!target && matchesPreview(target?.message.text ?? "", tree),
            plain: (target?.message.text ?? "").slice(0, 160),
            html: tree ? bodyOpening(tree).slice(0, 160) : null,
          }) });
          if (!automaticHtml) setError(t("mail.html"));
          return;
        }
        setFormatted({ session: action.session, id: action.id, tree, files: fetched.attachments, images: new Map() });
        return;
      }
      setSnapshot((previous) => mergeMail(previous, batch));
      if (action.kind === "more") setExtended(true);
      if (action.kind === "open") {
        setExtended(false);
        setInboxChanged(false);
        setChecked(undefined);
        setMoved(undefined);
        if (!action.folder || locate) setExpanded(new Set());
        setFormatted(undefined);
        setPeriod(action.period);
        setSaved([]);
      }
      if (action.kind === "setMany") {
        const updated = new Set(batch.messages.map((message) => message.id));
        const failed = action.ids.filter((id) => !updated.has(id));
        setChecked(failed.length ? failed : undefined);
        if (failed.length) setError(t("ui.mail.bulkFailed", { n: failed.length, total: action.ids.length }));
      }
      if (action.kind === "move") {
        setFormatted((view) => view && batch.removed.includes(view.id) ? undefined : view);
        setMoved({ destination: action.destination, count: batch.removed.length, total: action.ids.length });
        setChecked((current) => current && current.length > batch.removed.length
          ? current.filter((id) => !batch.removed.includes(id)) : undefined);
      }
      if (locate && action.kind === "open") {
        setQuery(locate.subject.trim() || locate.sender.trim());
        setUnread(false);
        setFlaggedOnly(false);
        // Preview only a unique match. Every action uses the actual synced row.
        const matches = batch.messages.filter((row) => locate.received !== null && locate.sender &&
          row.received === locate.received && row.sender === locate.sender &&
          (row.subject ?? "") === locate.subject && (row.recipient ?? "") === (locate.recipient ?? ""));
        select(matches.length === 1 ? matches[0].id : undefined);
        return;
      }
      select((id) => id && (batch.removed.includes(id) ||
        (action.kind === "open" && !batch.messages.some((m) => m.id === id))) ? undefined : id);
    } catch (reason) {
      if (current !== generation.current) return;
      if (automaticHtml && isUiError(reason) && ["mail.html", "mail.network"].includes(reason.code)) return;
      if (isUiError(reason) && ["mail.access", "mail.detached", "mail.disabled", "mail.store"].includes(reason.code)) {
        setChecked(undefined);
        setSnapshot(undefined);
        select(undefined);
        setFormatted(undefined);
      }
      setUnreachable(isUiError(reason) && reason.code === "mail.network");
      setError(errorText(reason));
    } finally {
      if (current === generation.current) setPending(undefined);
    }
  }, []);

  useEffect(() => {
    if (connected) void request({ kind: "open", folder: null, period: initialPeriod.current }, { preview: offline.current });
    else {
      setSnapshot(undefined);
      setExpanded(new Set());
      setFormatted(undefined);
      setChecked(undefined);
      setMoved(undefined);
      setSaved([]);
      setSaving(undefined);
      select(undefined);
      setQuery("");
      setUnread(false);
      setFlaggedOnly(false);
      setPending(undefined);
      setError(undefined);
    }
    return () => { generation.current++; };
  }, [connected, request]);

  useEffect(() => {
    if ((!selected && !checked) || pending === "setMany" || pending === "move") return;
    const close = (e: KeyboardEvent) => {
      if (matches(e, "close") && !e.defaultPrevented && !document.querySelector('[role="listbox"],[role="dialog"],.page-sheet')) { select(undefined); setChecked(undefined); }
    };
    document.addEventListener("keydown", close);
    return () => document.removeEventListener("keydown", close);
  }, [selected, checked, pending]);

  useEffect(() => {
    if (cached && !settings.value?.offline) {
      setSnapshot(undefined);
      select(undefined);
    }
  }, [cached, settings.value?.offline]);

  const rows = useMemo(() => {
    if (search.results) return search.results;
    const term = query.trim().toLocaleLowerCase();
    return snapshot?.messages.filter((message) =>
      (!flaggedOnly || message.flagged) && (!unread || !message.read) && (!term || [message.sender, message.recipient ?? "", message.cc ?? "", message.subject, message.text]
        .some((value) => value.toLocaleLowerCase().includes(term))),
    ) ?? [];
  }, [snapshot, query, unread, flaggedOnly, search.results]);

  const planner = useMailMeeting(connected && !cached ? snapshot?.session : undefined);
  const folderEditor = useMailFolders(connected && !cached ? snapshot : undefined, (folder) => {
    // A confirmed hierarchy change ends the old session, even if opening the
    // destination fails. A subsequent refresh then starts at the inbox.
    select(undefined);
    setSnapshot(undefined);
    setFormatted(undefined);
    setMoved(undefined);
    setQuery("");
    setUnread(false);
    setFlaggedOnly(false);
    void request({ kind: "open", folder, period });
  });
  const current = connected ? rows.find((m) => m.id === selected) : undefined;
  const autoRead = useMailReadTimer(snapshot?.session, current?.id, settings.value?.readMode ?? "manual",
    visible && !cached && !search.active && !folderEditor.open && !planner.open && !!current && !current.read && !pending && !compose.open && !compose.replacing && !compose.busy && !settings.draft, request);
  // Automatic marking can remove a row under the unread filter. Keep the
  // reader open until the user finishes with that message.
  const reader = current ?? (!search.active && connected && unread && selected && autoRead.marked === selected
    ? snapshot?.messages.find((m) => m.id === selected) : undefined);

  // Try once per opening. The plain-text button must not trigger another fetch.
  const attempted = useRef<{ session: string; id: string } | undefined>(undefined);
  const session = snapshot?.session;
  const messageId = reader?.id;
  const folder = snapshot?.folder;
  useEffect(() => {
    if (!reader || !messageId || !folder || !session || search.active || cached) {
      attempted.current = undefined;
      return;
    }
    if (!visible || (pending && pending !== "html") || compose.busy || compose.open) return;
    if (attempted.current?.session === session && attempted.current.id === messageId) return;
    attempted.current = { session, id: messageId };
    setFormatted(undefined);
    void request({ kind: "html", session, id: messageId }, { automaticHtml: true, htmlFor: { folder, message: reader } });
  }, [reader, folder, messageId, session, search.active, cached, visible, pending, compose.busy, compose.open, request]);

  const inbox = snapshot?.folders.find((f) => f.kind === 2)?.id;
  const liveInbox = !!inbox && inbox === snapshot?.folder && !cached && !search.active;
  const meeting = useMeetingReply(connected && !cached ? snapshot?.session : undefined, liveInbox ? reader : undefined);
  const threads = useMemo(() => mailThreads(rows, !checked), [rows, checked]);
  const activeThread = reader && threads.find((thread) => thread.messages.includes(reader));
  const parent = activeThread?.tree?.find((row) => row.message === reader)?.parent;
  function openParent() {
    if (!activeThread || !parent) return;
    if (!expanded.has(activeThread.key)) toggleThread(activeThread.key);
    toggle(parent.id);
  }
  function toggleThread(key: string) {
    setExpanded((before) => {
      const after = new Set(before);
      if (after.has(key)) after.delete(key);
      else after.add(key);
      return after;
    });
  }

  const destinations = useMemo(() => folderOptions(snapshot?.folders ?? [])
    .filter((f) => f.value !== snapshot?.folder && f.kind !== 6), [snapshot?.folder, snapshot?.folders]);
  const trash = destinations.find((f) => f.kind === 4);
  const target = destinations.find((f) => f.value === moved?.destination);
  const locked = planner.open || folderEditor.open || meeting.busy || !!pending || compose.open || compose.replacing || compose.busy;
  // Only changing the session would lose an unsaved local edit.
  const sessionLocked = locked || (!!compose.draft && (compose.autosave === "pending" || compose.autosave === "failed"));
  const features = useFeatures();
  const assistant = useMailAssistant({
    session: connected && !cached && settings.value?.modelAccess && features.features.find((f) => f.id === "mail")?.toolsOn !== false
      ? session : undefined,
    message: liveInbox ? reader : undefined, compose, planner, board: features.isOn("board"),
    locked: !!pending || meeting.busy || compose.busy || !!settings.draft || planner.open || folderEditor.open,
  });
  const drafts = snapshot?.folders.find((f) => f.kind === 3)?.id;
  const inDrafts = !!drafts && drafts === snapshot?.folder;
  useEffect(() => {
    if (compose.savedDraft && inDrafts) {
      void request({ kind: "open", folder: drafts, period });
    }
  }, [compose.savedDraft, inDrafts, drafts, period, request]);
  const watching = !!settings.value?.background && !!inbox && inbox === snapshot?.folder;
  useEffect(() => {
    setInboxChanged(false);
    if (!watching || !visible) return;
    let live = true;
    const subscription = onMailChanged(({ changed }) => {
      if (live && changed) setInboxChanged(true);
    });
    return () => { live = false; void subscription.then((off) => off()); };
  }, [watching, visible, snapshot?.session]);

  // A fresh Open replaces the session. Never invalidate a draft, selection,
  // search, or an extended history while the user is working with it.
  useEffect(() => {
    if (contacts.open || compose.draft || !inboxChanged || !watching || !visible || locked || checked || selected || settings.draft ||
        query || unread || flaggedOnly || expanded.size || extended || error) return;
    setInboxChanged(false);
    void request({ kind: "open", folder: inbox, period });
  }, [contacts.open, compose.draft, inboxChanged, watching, visible, locked, checked, selected, settings.draft, query, unread, flaggedOnly,
      expanded, extended, error, inbox, period, request]);

  useEffect(() => {
    if (!moved || moved.count !== moved.total) return;
    const timeout = window.setTimeout(() => setMoved(undefined), 8000);
    return () => window.clearTimeout(timeout);
  }, [moved]);

  const ids = checked ?? (selected ? [selected] : []);
  const selection = checked ? rows.filter((message) => checked.includes(message.id)) : [];
  const marks = [
    { value: "read", label: t("ui.mail.bulkRead"), change: { read: true } },
    { value: "unread", label: t("ui.mail.bulkUnread"), change: { read: false } },
    { value: "flag", label: t("ui.mail.flag"), change: { flag: true } },
    { value: "unflag", label: t("ui.mail.unflag"), change: { flag: false } },
  ].map(({ change, ...option }) => {
    const ids = selection.filter((message) => change.read !== undefined
      ? message.read !== change.read : !!message.flagged !== change.flag).map((message) => message.id);
    return { ...option, change, ids, disabled: !ids.length };
  });

  function markMany(value: string) {
    const mark = marks.find((item) => item.value === value);
    if (!snapshot || cached || search.active || locked || !mark || mark.disabled) return;
    void request({ kind: "setMany", session: snapshot.session, ids: mark.ids, change: mark.change });
  }

  function move(destination: string) {
    if (search.active || !snapshot || locked || !ids.length || !destinations.some((f) => f.value === destination)) return;
    void request({ kind: "move", session: snapshot.session, destination, ids });
  }

  function toggle(id: string) {
    if (!checked) {
      if (!cached && !inDrafts && !search.active && selected !== id) autoRead.arm(rows.find((m) => m.id === id)?.read ? undefined : id);
      return select(id);
    }
    if (pending) return;
    if (checked.includes(id)) setChecked(checked.filter((item) => item !== id));
    else if (checked.length < 50) setChecked([...checked, id]);
  }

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

  const sourceFolder = search.active && reader?.searchFolder
    ? snapshot?.folders.find((folder) => folder.id === reader.searchFolder) : undefined;
  function openSource() {
    if (!sourceFolder || !reader || sessionLocked || search.busy) return;
    void request({ kind: "open", folder: sourceFolder.id, period: "all" }, { locate: reader });
  }

  function searchAll() {
    if (locked || search.busy) return;
    select(undefined);
    setFormatted(undefined);
    setError(undefined);
    setMoved(undefined);
    void search.run();
  }

  function open(folder = cached ? null : snapshot?.folder ?? null, range = period) {
    if (sessionLocked) return;
    if (!cached && (folder !== snapshot?.folder || range !== period)) {
      select(undefined);
      setExpanded(new Set());
      setQuery("");
      setUnread(false);
      setFlaggedOnly(false);
    }
    void request({ kind: "open", folder, period: range });
  }

  const canReplyToContact = !!reader && contacts.sourceId === reader.id && (!search.active || !!reader.canReply);
  const activeHtml = formatted && formatted.session === session && formatted.id === reader?.id && !search.active ? formatted : undefined;
  // The reader greets a click with a spinner: opening a message fetches its
  // formatted body, and the plain preview stays in reserve when that takes long.
  const openingHtml = !activeHtml && (pending === "html" ||
    (!!reader && !!session && !cached && !search.active && !compose.open && !compose.busy &&
      !(attempted.current?.session === session && attempted.current.id === reader.id)));
  return {
    contacts,
    canReplyToContact,
    writeContact: (reply: boolean) => {
      if (!contacts.person || (reply && !canReplyToContact)) return;
      contacts.close();
      compose.begin(reply ? "reply" : "compose", reply ? reader : undefined, contacts.person);
    },
    sessionLocked,
    assistant, planner, folderEditor, sourceFolder, openSource, canReply: !search.active || !!reader?.canReply,
    meeting, liveInbox, drafts, inDrafts: inDrafts && !search.active, search, searchAll, exitSearch: () => { select(undefined); search.reset(); },
    cached, unreachable: cached && unreachable, cachedAt: snapshot?.cachedAt, cacheFailed: snapshot?.cacheFailed,
    canConfigure: !settings.saving && !search.active && !!snapshot && !pending && !compose.busy && !checked && !compose.open,
    inboxChanged: inboxChanged && !search.active, settings, compose, canCompose: !search.busy && !!snapshot && !cached && !pending && !compose.busy && !checked,
    threads, expanded, toggleThread, parent, openParent,
    formatted: activeHtml, openingHtml,
    toggleHtml: () => {
      if (activeHtml) setFormatted(undefined);
      else if (snapshot && reader && !pending) void request({ kind: "html", session: snapshot.session, id: reader.id },
        { htmlFor: { folder: snapshot.folder, message: reader } });
    },
    loadImage: (attachment: string) => {
      if (snapshot && selected && !pending) void request({ kind: "inline", session: snapshot.session, id: selected, attachment });
    },
    marks, markMany,
    toggleAll: () => setChecked(checked?.length ? [] : rows.slice(0, 50).map((message) => message.id)),
    checked, toggle, locked, destinations, trash, moved, target, move,
    dismissMove: () => setMoved(undefined),
    selectMany: () => { select(undefined); setChecked(checked ? undefined : []); },
    saveAttachment, saving, saved,
    clearError: search.error ? search.clearError : settings.loadError || !snapshot ? undefined : () => setError(undefined),
    connected, pending, error: search.error ?? settings.loadError ?? (cached && unreachable ? undefined : error),
    query, setQuery: (value: string) => {
      if (search.active && value.trim() !== query.trim()) select(undefined);
      setChecked(undefined);
      setQuery(value);
    },
    unread, setUnread, flaggedOnly, setFlaggedOnly, period,
    rows, selected: reader, select,
    outgoing: !search.active && [3, 5, 6].includes(snapshot?.folders.find((f) => f.id === snapshot.folder)?.kind ?? 0),
    folders: snapshot?.folders ?? [], folder: snapshot?.folder, partial: search.active ? search.more : snapshot?.partial, empty: !search.active && !snapshot?.messages.length,
    open, more: () => search.active ? search.loadMore() : snapshot && request({ kind: "more", session: snapshot.session }),
    setFlag: (flagged: boolean) => {
      if (snapshot && selected && !pending) void request({ kind: "setFlag", session: snapshot.session, id: selected, flagged });
    },
    setRead: (read: boolean) => {
      autoRead.arm();
      if (snapshot && selected && !pending) void request({ kind: "setRead", session: snapshot.session, id: selected, read });
    },
    full: () => snapshot && selected && request({ kind: "body", session: snapshot.session, id: selected }),
  };
}

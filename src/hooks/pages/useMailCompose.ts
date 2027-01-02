import { useEffect, useRef, useState } from "react";
import { mailHtml, type MailNode } from "../../lib/pages/mailHtml";
import { mailInbox, mailPreview, mailSaveDraft, mailSend, type MailMessage, type LocalDraft } from "../../lib/pages/mail";
import { addresses, fields, recipients, type Field, initialPeople, initialSubject, type Mode, type Person } from "../../lib/pages/mailCompose";
import { useMailDirectory } from "./useMailSearch";
import { errorText, t } from "../../lib/ui/i18n";
import { draftFiles, restoreDraft, useMailAutosave, type Draft } from "./useMailAutosave";

export function useMailCompose(session?: string, signature = "", copy?: LocalDraft, loadFailed?: boolean) {
  const autosave = useMailAutosave(session);
  const [restored, setRestored] = useState(false);
  const [restoreFailed, setRestoreFailed] = useState(false);
  const [draft, setDraft] = useState<Draft>();
  const [replacement, setReplacement] = useState<() => void>();
  const [announceRecovery, setAnnounceRecovery] = useState(false);
  const [open, show] = useState(false);
  const [review, setReview] = useState(false);
  const [preview, setPreview] = useState<MailNode[]>();
  const previewBody = review && draft?.markdown ? draft.body : undefined;
  const waitingPreview = previewBody !== undefined && !preview;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [savedDraft, setSavedDraft] = useState(false);
  const [sent, setSent] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const saveAttempt = useRef("");
  const attempt = useRef<string>("");
  const generation = useRef(0);
  const locked = useRef(false);

  const directory = useMailDirectory(open && !review ? session : undefined, draft?.input, draft?.people);

  useEffect(() => {
    setPreview(undefined);
    if (previewBody === undefined) return;
    let active = true;
    void mailPreview(previewBody).then((html) => {
      if (!active) return;
      const tree = previewBody.trim() ? mailHtml(html) : [];
      if (tree) setPreview(tree);
      else setError(t("mail.formatting"));
    }).catch((reason) => {
      if (active) setError(errorText(reason));
    });
    return () => { active = false; };
  }, [previewBody]);

  const chosen = new Set(draft ? fields.flatMap((f) => draft.people[f].map((p) => p.address.toLowerCase())) : []);
  function pick(key: Field, { name, address }: Person) {
    if (!draft || busy || review || chosen.has(address.toLowerCase())) return;
    update({ people: { ...draft.people, [key]: [...draft.people[key], { name, address }] } });
  }

  function choose(key: Field, { name, address }: Person) {
    if (!draft || directory.field !== key) return;
    update({ people: { ...draft.people, [key]: [...draft.people[key], { name, address }] },
      input: { ...draft.input, [key]: "" } });
  }

  function reset() {
    setReplacement(undefined);
    setAnnounceRecovery(false);
    setRestored(false);
    setDraft(undefined);
    show(false);
    setReview(false);
    setError("");
    setUncertain(false);
    saveAttempt.current = "";
    attempt.current = "";
  }

  function discard() {
    void autosave.write(null);
    reset();
  }

  useEffect(() => {
    const reopening = !!draft;
    reset();
    setRestoreFailed(!!loadFailed);
    if (session && copy) {
      try {
        setDraft(restoreDraft(copy));
        setRestored(true);
        setAnnounceRecovery(!reopening);
        attempt.current = copy.attempt ?? "";
        saveAttempt.current = copy.saveAttempt ?? "";
        if (copy.attempt) {
          setReview(true);
          setUncertain(true);
          setError(t("mail.unconfirmed"));
        } else if (copy.saveAttempt) {
          setError(t("mail.draftUnconfirmed"));
        }
      } catch {
        setRestoreFailed(true);
      }
    }
    setSavedDraft(false);
    setSent(false);
    setBusy(false);
    locked.current = false;
    return () => { generation.current++; };
  }, [session]);

  function begin(mode: Mode, message?: MailMessage, person?: Person, suggestion = "") {
    if (!session || locked.current) return;
    if (draft && mode === "compose" && !person) {
      setAnnounceRecovery(false);
      setReplacement(undefined);
      show(true);
      return;
    }
    const start = () => void startDraft(mode, message, person, suggestion);
    if (draft) setReplacement(() => start);
    else start();
  }

  async function startDraft(mode: Mode, message?: MailMessage, person?: Person, suggestion = "") {
    if (!session) return;
    setSavedDraft(false);
    setSent(false);
    let own: string[] = [];
    if (mode === "replyAll") {
      const current = generation.current;
      locked.current = true;
      setBusy(true);
      try {
        own = (await mailInbox({ kind: "addresses", session })).addresses ?? [];
      } catch {
        // Some servers omit Settings/UserInformation. Warn before review.
      }
      if (current !== generation.current) return;
      locked.current = false;
      setBusy(false);
    }
    const source = message ? mode === "forward" ? { forward: message.id } : { reply: message.id } : null;
    const next: Draft = { mode, source, input: { to: "", cc: "", bcc: "" }, people: initialPeople(mode, message, own, person), unknownSelf: mode === "replyAll" && !own.length,
      subject: initialSubject(mode, message), body: suggestion + (signature.trim() ? "\n\n" + signature.trim() : ""), files: [] };
    setDraft(next);
    if (suggestion || (mode === "compose" && person)) autosave.schedule(next);
    show(true);
  }

  function resume(message: MailMessage) {
    if (!session || locked.current || !message.editableDraft) return;
    if (draft) setReplacement(() => () => editServerDraft(message));
    else editServerDraft(message);
  }

  function editServerDraft(message: MailMessage) {
    setSent(false);
    setSavedDraft(false);
    setDraft({ mode: "compose", serverId: message.id, source: null, input: { to: "", cc: "", bcc: "" },
      people: { to: recipients(message.recipient), cc: recipients(message.cc), bcc: recipients(message.bcc) },
      subject: message.subject, body: message.text, files: [], unknownSelf: false });
    show(true);
  }

  function update(patch: Partial<Draft>) {
    if (locked.current || review || !draft) return;
    setError("");
    const next = { ...draft, ...patch };
    setDraft(next);
    autosave.schedule(next);
    saveAttempt.current = "";
    attempt.current = "";
  }

  function add(key: Field, pasted?: string) {
    if (!draft) return;
    const value = pasted ?? draft.input[key];
    if (!value.trim()) return;
    update({ people: { ...draft.people, [key]: [...draft.people[key], ...recipients(value)] },
      input: { ...draft.input, [key]: "" } });
  }

  function collect(value: Draft) {
    const people = { ...value.people };
    for (const key of fields) people[key] = [...people[key], ...recipients(value.input[key])];
    return people;
  }

  const canSave = draft?.mode === "compose" && !draft.markdown && !draft.files.length && !review;
  async function saveDraft() {
    if (!canSave || !draft || !session || locked.current) return;
    const lists = addresses(collect(draft), true);
    if (!lists) return setError(t("ui.mail.checkAddresses"));
    if (!draft.subject.trim() && !draft.body.trim() && !fields.some((key) => lists[key].length)) {
      return setError(t("ui.mail.emptyDraft"));
    }
    const current = generation.current;
    locked.current = true;
    setBusy(true);
    setError("");
    try {
      saveAttempt.current ||= crypto.randomUUID();
      await autosave.write(draft, undefined, saveAttempt.current);
      if (current !== generation.current) return;
      await mailSaveDraft({ session, ...lists, clientId: saveAttempt.current, id: restored ? null : draft.serverId ?? null,
        subject: draft.subject, body: draft.body });
      await autosave.write(null);
      if (current !== generation.current) return;
      reset();
      setSavedDraft(true);
    } catch (reason) {
      if (current === generation.current) setError(errorText(reason));
    } finally {
      if (current === generation.current) {
        setBusy(false);
        locked.current = false;
      }
    }
  }

  function check() {
    if (!draft || locked.current) return;
    const people = collect(draft);
    update({ people, input: { to: "", cc: "", bcc: "" } });
    if (!addresses(people)) return setError(t("ui.mail.checkAddresses"));
    if (draft.files.length > 25 || draft.files.reduce((n, file) => n + file.size, 0) > 25 * 1024 * 1024) {
      return setError(t("ui.mail.fileLimit"));
    }
    setError("");
    setReview(true);
  }

  async function send() {
    if (!draft || !session || locked.current || !review || waitingPreview) return;
    const lists = addresses(draft.people);
    if (!lists) return;
    const current = generation.current;
    locked.current = true;
    setBusy(true);
    setError("");
    try {
      attempt.current ||= crypto.randomUUID();
      const files = await draftFiles(draft.files);
      if (current !== generation.current) return;
      await autosave.write(draft, attempt.current);
      if (current !== generation.current) return;
      await mailSend({ session, ...lists, markdown: draft.markdown, source: draft.source, clientId: attempt.current, files,
        subject: draft.subject, body: draft.body });
      await autosave.write(null);
      if (current !== generation.current) return;
      reset();
      setSent(true);
    } catch (reason) {
      if (current !== generation.current) return;
      if (typeof reason === "object" && reason && "code" in reason && reason.code === "mail.unconfirmed") {
        setUncertain(true);
      } else {
        void autosave.write(draft);
      }
      setError(errorText(reason));
    } finally {
      if (current === generation.current) {
        setBusy(false);
        locked.current = false;
      }
    }
  }

  return {
    announceRecovery, dismissRecovery: () => setAnnounceRecovery(false),
    replacing: !!replacement, cancelReplacement: () => setReplacement(undefined),
    replace: () => {
      if (!replacement || locked.current) return;
      discard();
      replacement();
    },
    chosen, pick, preview, waitingPreview, restored, restoreFailed, autosave: autosave.status, resume, saveDraft, savedDraft, canSave, directory, choose, draft, begin, busy, error, open, review, uncertain, sent, update, add, check, send, discard,
    hide: () => {
      if (!locked.current) {
        // An untouched form (including the automatic signature) has no local edits.
        if (!restored && autosave.status === "idle") return reset();
        if (autosave.status === "failed" && draft) void autosave.write(draft, attempt.current || undefined, saveAttempt.current || undefined);
        else void autosave.flush();
        show(false);
      }
    },
    edit: () => { setError(""); setReview(false); },
    dismiss: () => { setSent(false); setSavedDraft(false); },
  };
}

import { useEffect, useRef, useState } from "react";
import { mailInbox, mailSaveDraft, mailSend, type MailMessage, type Outgoing } from "../../lib/pages/mail";
import { addresses, fields, recipients, type Field, initialPeople, initialSubject, type Mode, type People, type Person } from "../../lib/pages/mailCompose";
import { useMailDirectory } from "./useMailSearch";
import { errorText, t } from "../../lib/ui/i18n";

type Draft = {
  mode: Mode;
  serverId?: string;
  source: Outgoing["source"];
  people: People;
  input: Record<Field, string>;
  subject: string;
  body: string;
  files: File[];
  unknownSelf: boolean;
};

function readFile(file: File) {
  return new Promise<{ name: string; data: string }>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve({ name: file.name, data: String(reader.result).split(",")[1] });
    reader.onerror = reader.onabort = () => reject(new Error(t("mail.invalidDraft")));
    reader.readAsDataURL(file);
  });
}

export function useMailCompose(session?: string, signature = "") {
  const [draft, setDraft] = useState<Draft>();
  const [open, show] = useState(false);
  const [review, setReview] = useState(false);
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

  function choose(key: Field, person: Person) {
    if (!draft || directory.field !== key) return;
    update({ people: { ...draft.people, [key]: [...draft.people[key], person] },
      input: { ...draft.input, [key]: "" } });
  }

  function discard() {
    setDraft(undefined);
    show(false);
    setReview(false);
    setError("");
    setUncertain(false);
    saveAttempt.current = "";
    attempt.current = "";
  }

  useEffect(() => {
    discard();
    setSavedDraft(false);
    setSent(false);
    setBusy(false);
    locked.current = false;
    return () => { generation.current++; };
  }, [session]);

  async function begin(mode: Mode, message?: MailMessage, person?: Person) {
    if (!session || locked.current) return;
    if (draft) { show(true); return; }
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
    setDraft({ mode, source, input: { to: "", cc: "", bcc: "" }, people: initialPeople(mode, message, own, person), unknownSelf: mode === "replyAll" && !own.length,
      subject: initialSubject(mode, message), body: signature.trim() ? "\n\n" + signature.trim() : "", files: [] });
    show(true);
  }

  function resume(message: MailMessage) {
    if (!session || locked.current || draft || !message.editableDraft) return;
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
    setDraft({ ...draft, ...patch });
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

  const canSave = draft?.mode === "compose" && !draft.files.length && !review;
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
      await mailSaveDraft({ session, ...lists, clientId: saveAttempt.current, id: draft.serverId ?? null,
        subject: draft.subject, body: draft.body });
      if (current !== generation.current) return;
      discard();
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
    if (!draft || !session || locked.current || !review) return;
    const lists = addresses(draft.people);
    if (!lists) return;
    const current = generation.current;
    locked.current = true;
    setBusy(true);
    setError("");
    try {
      attempt.current ||= crypto.randomUUID();
      const files = await Promise.all(draft.files.map(readFile));
      if (current !== generation.current) return;
      await mailSend({ session, ...lists, source: draft.source, clientId: attempt.current, files,
        subject: draft.subject, body: draft.body });
      if (current !== generation.current) return;
      discard();
      setSent(true);
    } catch (reason) {
      if (current !== generation.current) return;
      if (typeof reason === "object" && reason && "code" in reason && reason.code === "mail.unconfirmed") setUncertain(true);
      setError(errorText(reason));
    } finally {
      if (current === generation.current) {
        setBusy(false);
        locked.current = false;
      }
    }
  }

  return { resume, saveDraft, savedDraft, canSave, directory, choose, draft, begin, busy, error, open, review, uncertain, sent, update, add, check, send, discard,
    hide: () => { if (!locked.current) show(false); },
    edit: () => { setError(""); setReview(false); },
    dismiss: () => { setSent(false); setSavedDraft(false); },
  };
}

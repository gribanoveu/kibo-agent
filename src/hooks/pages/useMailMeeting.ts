import { useEffect, useRef, useState } from "react";
import { mailCreateMeeting, meetingCalendarEdit, meetingCalendarRevise, type MeetingDelivery, type NewMeeting } from "../../lib/pages/mail";
import { addresses, recipients } from "../../lib/pages/mailCompose";
import { errorText, isUiError, t } from "../../lib/ui/i18n";

type Frequency = "once" | NonNullable<NewMeeting["repeat"]>["frequency"];

function initial(meeting?: NewMeeting, slot?: number) {
  const next = new Date(meeting?.start ?? slot ?? Date.now());
  if (!meeting && slot === undefined) next.setMinutes(next.getMinutes() < 30 ? 30 : 60, 0, 0);
  const two = (n: number) => String(n).padStart(2, "0");
  const frequency: Frequency = meeting?.repeat?.frequency ?? "once";
  return {
    subject: meeting?.subject ?? "", guests: meeting?.attendees.join("; ") ?? "",
    location: meeting?.location ?? "", body: meeting?.body ?? "",
    duration: meeting ? String((meeting.end - meeting.start) / 60000) : "30",
    frequency,
    count: String(meeting?.repeat?.count ?? 5),
    date: [two(next.getDate()), two(next.getMonth() + 1), next.getFullYear()].join("."),
    time: [two(next.getHours()), two(next.getMinutes())].join(":"),
  };
}

type Fields = ReturnType<typeof initial>;

function prepare(session: string, fields: Fields): NewMeeting | undefined {
  const { date, time, guests, duration, body } = fields;
  if (!/^\d{2}\.\d{2}\.\d{4}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) return;
  const [day, month, year] = date.split(".").map(Number);
  const [hour, minute] = time.split(":").map(Number);
  const at = new Date(year, month - 1, day, hour, minute);
  // Reject invalid dates and times skipped by a daylight-saving transition.
  if (at.getFullYear() !== year || at.getMonth() !== month - 1 || at.getDate() !== day ||
    at.getHours() !== hour || at.getMinutes() !== minute || at.getTime() <= Date.now()) return;
  const to = addresses({ to: recipients(guests), cc: [], bcc: [] }, !guests.trim())?.to;
  const subject = fields.subject.trim();
  if (!to || !subject) return;
  const count = Number(fields.count);

  return { session, start: at.getTime(), end: at.getTime() + Number(duration) * 60000,
    ...(fields.frequency === "once" ? {} : { repeat: { frequency: fields.frequency, count } }),
    attendees: to, subject, body, location: fields.location.trim() };
}

export function useMailMeeting(session?: string) {
  const [fields, setFields] = useState<Fields>();
  const [proposal, setProposal] = useState<NewMeeting>();
  const [result, setResult] = useState<MeetingDelivery | "unknown">();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<"create" | "edit" | "cancel">("create");
  const [original, setOriginal] = useState<NewMeeting>();
  const loading = useRef(0);
  const active = useRef<NewMeeting | undefined>(undefined);
  function close() {
    if (active.current) return;
    loading.current++;
    setBusy(false);
    setOriginal(undefined);
    setMode("create");
    setFields(undefined);
    setProposal(undefined);
    setResult(undefined);
    setError("");
  }
  useEffect(() => {
    close();
    setBusy(false);
    return () => { loading.current++; active.current = undefined; };
  }, [session]);

  async function manage(revision: string, cancel: boolean) {
    if (busy || fields || active.current) return;
    const generation = ++loading.current;
    setBusy(true);
    setMode(cancel ? "cancel" : "edit");
    setError("");
    try {
      const current = await meetingCalendarEdit(revision);
      if (generation !== loading.current) return;
      setOriginal(current);
      setFields(initial(current));
      if (cancel) setProposal(current);
    } catch (reason) {
      if (generation === loading.current) setError(errorText(reason));
    } finally {
      if (generation === loading.current) setBusy(false);
    }
  }

  const key = original?.session ?? session;
  function review() {
    if (!key || !fields || mode === "cancel") return;
    const count = Number(fields.count);
    if (fields.frequency !== "once" && (!/^\d+$/.test(fields.count) || count < 2 || count > 52)) {
      setError(t("ui.mail.repeatError"));
      return;
    }
    const draft = prepare(key, fields);
    if (draft && original) {
      if (draft.start === original.start && draft.end === original.end && draft.subject === original.subject &&
        draft.location === original.location && draft.body === original.body) {
        setError(t("ui.mail.unchanged"));
        return;
      }
      draft.attendees = original.attendees;
    }
    setError(draft ? "" : t("mail.meetingInput"));
    setProposal(draft);
  }

  async function submit() {
    if (!proposal || proposal.session !== key || active.current || result) return;
    active.current = proposal;
    setBusy(true);
    setError("");
    try {
      const delivery = mode === "create" ? await mailCreateMeeting(proposal)
        : await meetingCalendarRevise(proposal, mode === "cancel");
      if (active.current === proposal) setResult(delivery);
    } catch (reason) {
      if (active.current !== proposal) return;
      if (!isUiError(reason) || reason.code === "mail.meetingUnconfirmed") setResult("unknown");
      else setError(errorText(reason));
    } finally {
      if (active.current === proposal) {
        active.current = undefined;
        setBusy(false);
      }
    }
  }

  return { mode, manage, open: !!fields || mode !== "create", fields, proposal, result, busy, error, close, review, submit,
    fromMail: (subject: string, body: string) => {
      if (session && !fields) setFields({ ...initial(), subject, body });
    },
    begin: () => { if (session && !fields) setFields(initial()); },
    at: (slot: number) => {
      if (!session || fields || busy || mode !== "create" || slot <= Date.now()) return;
      setFields(initial(undefined, slot));
    },
    change: (patch: Partial<Fields>) => {
      if (fields && !proposal) setFields({ ...fields, ...patch });
      setError("");
    },
    edit: () => { setProposal(undefined); setError(""); },
  };
}

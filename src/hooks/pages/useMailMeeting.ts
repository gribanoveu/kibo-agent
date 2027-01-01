import { useEffect, useRef, useState } from "react";
import { mailCreateMeeting, type MeetingDelivery, type NewMeeting } from "../../lib/pages/mail";
import { addresses, recipients } from "../../lib/pages/mailCompose";
import { errorText, isUiError, t } from "../../lib/ui/i18n";

function initial() {
  const next = new Date();
  next.setMinutes(next.getMinutes() < 30 ? 30 : 60, 0, 0);
  const two = (n: number) => String(n).padStart(2, "0");
  return {
    subject: "", guests: "", location: "", body: "", duration: "30",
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
  return { session, start: at.getTime(), end: at.getTime() + Number(duration) * 60000,
    attendees: to, subject, body, location: fields.location.trim() };
}

export function useMailMeeting(session?: string) {
  const [fields, setFields] = useState<Fields>();
  const [proposal, setProposal] = useState<NewMeeting>();
  const [result, setResult] = useState<MeetingDelivery | "unknown">();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const active = useRef<NewMeeting | undefined>(undefined);
  function close() {
    if (active.current) return;
    setFields(undefined);
    setProposal(undefined);
    setResult(undefined);
    setError("");
  }
  useEffect(() => {
    close();
    setBusy(false);
    return () => { active.current = undefined; };
  }, [session]);

  function review() {
    if (!session || !fields) return;
    const draft = prepare(session, fields);
    setError(draft ? "" : t("mail.meetingInput"));
    setProposal(draft);
  }

  async function submit() {
    if (!proposal || proposal.session !== session || active.current || result) return;
    active.current = proposal;
    setBusy(true);
    setError("");
    try {
      const delivery = await mailCreateMeeting(proposal);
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

  return { open: !!fields, fields, proposal, result, busy, error, close, review, submit,
    fromMail: (subject: string, body: string) => {
      if (session && !fields) setFields({ ...initial(), subject, body });
    },
    begin: () => { if (session && !fields) setFields(initial()); },
    change: (patch: Partial<Fields>) => {
      if (fields && !proposal) setFields({ ...fields, ...patch });
      setError("");
    },
    edit: () => { setProposal(undefined); setError(""); },
  };
}

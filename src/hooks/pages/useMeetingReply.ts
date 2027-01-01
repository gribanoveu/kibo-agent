import { useEffect, useRef, useState } from "react";
import { mailRespond, type Attendance, type MailMessage, type MeetingReply } from "../../lib/pages/mail";
import { errorText, isUiError } from "../../lib/ui/i18n";

type Outcome = { attendance: Attendance; notify: boolean } | { error: string };

export function useMeetingReply(session?: string, message?: MailMessage) {
  const [proposal, setProposal] = useState<MeetingReply>();
  const [outcomes, setOutcomes] = useState(new Map<string, Outcome>());
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const generation = useRef(0);
  const id = message?.id;
  const invitation = message?.invitation;
  const outcome = id ? outcomes.get(id) : undefined;

  useEffect(() => {
    setOutcomes(new Map());
    setBusy(false);
    sending.current = false;
    return () => { generation.current++; };
  }, [session]);
  useEffect(() => {
    setProposal(undefined);
    setError("");
  }, [session, id]);

  function choose(attendance: Attendance) {
    if (!session || !id || !invitation || invitation.occurrence || outcome || sending.current) return;
    setError("");
    setProposal({ session, id, attendance, notify: invitation.responseRequested });
  }

  async function submit() {
    if (!proposal || !id || proposal.id !== id || proposal.session !== session || sending.current || outcome) return;
    const current = generation.current;
    sending.current = true;
    setBusy(true);
    setError("");
    try {
      await mailRespond(proposal);
      if (current !== generation.current) return;
      setOutcomes((previous) => new Map(previous).set(id, proposal));
      setProposal(undefined);
    } catch (reason) {
      if (current !== generation.current) return;
      if (isUiError(reason) && ["mail.replyUnconfirmed", "mail.invitation"].includes(reason.code)) {
        const error = errorText(reason);
        setOutcomes((previous) => new Map(previous).set(id, { error }));
        setProposal(undefined);
      } else {
        setError(errorText(reason));
      }
    } finally {
      if (current === generation.current) {
        sending.current = false;
        setBusy(false);
      }
    }
  }

  return { choose, proposal, outcome, error, busy, submit,
    close: () => { if (!sending.current) setProposal(undefined); },
    notify: (notify: boolean) => {
      if (proposal && invitation?.responseRequested && !sending.current) {
        setError("");
        setProposal({ ...proposal, notify });
      }
    },
  };
}

import { useEffect, useRef, useState } from "react";
import { mailRemoveCancelled, mailRespond, type Removal, type Attendance, type MailMessage, type MeetingReply } from "../../lib/pages/mail";
import { errorText, isUiError } from "../../lib/ui/i18n";

type Proposal = MeetingReply | { session: string; id: string; remove: true };
type Outcome = { removal: Removal } | { attendance: Attendance; notify: boolean } | { error: string };

export function useMeetingReply(session?: string, message?: MailMessage) {
  const [proposal, setProposal] = useState<Proposal>();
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

  function choose(attendance: Attendance | "remove") {
    if (!session || !id || !invitation || invitation.occurrence || outcome || sending.current) return;
    setError("");
    if (attendance === "remove") {
      if (invitation.cancelled && invitation.removable) setProposal({ session, id, remove: true });
    } else if (!invitation.cancelled) {
      setProposal({ session, id, attendance, notify: attendance !== "accept" && invitation.responseRequested });
    }
  }

  async function submit() {
    if (!proposal || !id || proposal.id !== id || proposal.session !== session || sending.current || outcome) return;
    const current = generation.current;
    sending.current = true;
    setBusy(true);
    setError("");
    try {
      let result: Outcome;
      if ("remove" in proposal) {
        result = { removal: await mailRemoveCancelled(proposal.session, proposal.id) };
      } else {
        await mailRespond(proposal);
        result = proposal;
      }
      if (current !== generation.current) return;
      setOutcomes((previous) => new Map(previous).set(id, result));
      setProposal(undefined);
    } catch (reason) {
      if (current !== generation.current) return;
      if (isUiError(reason) && ["mail.removalUnconfirmed", "mail.replyUnconfirmed", "mail.invitation"].includes(reason.code)) {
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
      if (proposal && "notify" in proposal && invitation?.responseRequested && !sending.current) {
        setError("");
        setProposal({ ...proposal, notify });
      }
    },
  };
}

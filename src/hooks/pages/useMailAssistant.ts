import { useLayoutEffect, useRef, useState } from "react";
import { boardChange } from "../../lib/pages/board/board";
import { mailAssist, type MailAssistRequest, type MailMessage } from "../../lib/pages/mail";
import { errorText, t } from "../../lib/ui/i18n";
import type { useMailCompose } from "./useMailCompose";
import type { useMailMeeting } from "./useMailMeeting";

type Action = MailAssistRequest["action"];
type Suggestion = { action: Action; text: string; title: string };
type Context = {
  session?: string;
  compose: ReturnType<typeof useMailCompose>;
  planner: ReturnType<typeof useMailMeeting>;
  message?: MailMessage;
  board: boolean;
  locked: boolean;
};

export function useMailAssistant({ session, compose, planner, message, board, locked }: Context) {
  const editing = compose.open && !compose.review;
  const draft = editing ? compose.draft?.body : undefined;
  const source = compose.open ? undefined : message;
  const [result, setResult] = useState<Suggestion>();
  const [error, setError] = useState("");
  const [pending, setPending] = useState<Action>();
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const generation = useRef(0);

  function close() {
    generation.current++;
    setPending(undefined);
    setResult(undefined);
    setError("");
    setSaving(false);
    setSaved(false);
  }
  // Clear the prior suggestion before painting another message or a changed draft.
  useLayoutEffect(() => {
    close();
    return () => { generation.current++; };
  }, [session, source?.id, source?.subject, source?.text, draft, editing]);

  const actions: MailAssistRequest[] = [];
  if (session && draft !== undefined) {
    for (const action of ["correct", "shorten", "formal", "friendly"] as const) actions.push({ action, text: draft });
  } else if (session && source?.received != null && source.received >= Date.now() - 7 * 86400000) {
    const id = source.id;
    actions.push({ action: "summary", id });
    if (!compose.draft) actions.push({ action: "reply", id }, { action: "replyAll", id });
    if (board) actions.push({ action: "task", id });
    actions.push({ action: "meeting", id });
  }
  const tooLong = draft !== undefined && Array.from(draft).length > 8000;
  const disabled = locked || saving || !!pending || tooLong || (editing && !draft?.trim());

  async function ask(value: string) {
    const request = actions.find((option) => option.action === value);
    if (!request || !session || disabled) return;
    close();
    const current = generation.current;
    setPending(request.action);
    try {
      const answer = await mailAssist(session, request);
      if (current !== generation.current) return;
      const [first, ...rest] = answer.split(/\r?\n/);
      setResult(request.action === "task"
        ? { action: request.action, title: first, text: rest.join("\n").trim() }
        : { action: request.action, title: "", text: answer });
    } catch (reason) {
      if (current === generation.current) setError(errorText(reason));
    } finally {
      if (current === generation.current) setPending(undefined);
    }
  }

  async function apply() {
    if (!result || !session || disabled) return;
    const { action, text, title } = result;
    switch (action) {
      case "summary": return;
      case "task": {
        if (!board || !source || !title.trim()) return;
        const current = generation.current;
        setSaving(true);
        setError("");
        try {
          await boardChange({ op: "add", title: title.trim(), note: text.trim() });
          if (current === generation.current) { setSaved(true); setResult(undefined); }
        } catch (reason) {
          if (current === generation.current) setError(errorText(reason));
        } finally {
          if (current === generation.current) setSaving(false);
        }
        return;
      }
      case "meeting":
        if (!source) return;
        planner.fromMail(source.subject, text);
        break;
      case "reply":
      case "replyAll":
        if (!source || compose.draft) return;
        void compose.begin(action, source, undefined, text);
        break;
      case "correct":
      case "shorten":
      case "formal":
      case "friendly":
        if (!editing) return;
        compose.update({ body: text });
        break;
    }
    close();
  }

  return {
    actions, result, error, pending, saving, saved, close, ask, apply, disabled, editing, tooLong,
    partial: !!source && (source.truncated || source.text.length > 8000),
    changeTitle: (title: string) => result && setResult({ ...result, title }),
    changeText: (text: string) => result && setResult({ ...result, text }),
    accept: result && result.action !== "summary" ? t(result.action === "task" ? "ui.mail.ai.addTask"
      : result.action === "meeting" ? "ui.mail.ai.openMeeting" : editing ? "ui.mail.ai.replace" : "ui.mail.ai.openReply") : undefined,
  };
}

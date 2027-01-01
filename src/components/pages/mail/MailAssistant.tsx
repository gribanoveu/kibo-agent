import type { useMailAssistant } from "../../../hooks/pages/useMailAssistant";
import { useT } from "../../../lib/ui/i18n";
import { Markdown } from "../../ui/Markdown";
import { Dropdown } from "../../ui/Dropdown";
import { ErrorNote } from "../../ui/ErrorNote";
import { KiboPuff } from "../../chat/thread/KiboPuff";
import { Sparkles, X } from "../../icons";
import "./MailAssistant.css";

export type Assistant = ReturnType<typeof useMailAssistant>;

export function AssistantMenu({ assistant }: { assistant: Assistant }) {
  const t = useT();
  if (!assistant.actions.length) return null;
  const title = t(assistant.tooLong ? "ui.mail.ai.limit" : "ui.mail.ai.title");
  return <div className="mail-assist-menu">
    <Dropdown below right={!assistant.editing} title={title} heading={t(assistant.editing ? "ui.mail.ai.shareDraft" : "ui.mail.ai.title")}
      label={<span role="img" aria-label={title}><Sparkles size={16} /></span>}
      value="" locked={assistant.disabled} onPick={assistant.ask}
      options={assistant.actions.map(({ action }) => ({ value: action, label: t(`ui.mail.ai.${action}`) }))} />
  </div>;
}

export function AssistantResult({ assistant }: { assistant: Assistant }) {
  const t = useT();
  const { pending, result, saving, saved, error, close } = assistant;
  if (!assistant.actions.length || !(pending || result || error || saved)) return null;
  const action = pending ?? result?.action;
  return <section className="mail-assist" aria-label={t("ui.mail.ai.title")}>
    <div className="mail-assist-head">
      {pending ? <KiboPuff size={18} /> : <Sparkles size={15} />}
      <strong role="status">{saved ? t("ui.mail.ai.saved") : pending ? t("ui.mail.ai.busy")
        : action ? t(`ui.mail.ai.${action}`) : t("ui.mail.ai.title")}</strong>
      <button className="iconbtn" type="button" disabled={saving} onClick={close} aria-label={t("ui.common.close")}><X size={14} /></button>
    </div>
    {error && <ErrorNote message={error} />}
    {result && <>
      {assistant.partial && <p>{t("ui.mail.ai.partial")}</p>}
      {result.action === "task" && <input aria-label={t("ui.mail.ai.taskTitle")} value={result.title}
        disabled={saving} onChange={(e) => assistant.changeTitle(e.target.value)} />}
      {result.action === "task" ? <textarea aria-label={t("ui.mail.ai.taskNote")} value={result.text}
        disabled={saving} onChange={(e) => assistant.changeText(e.target.value)} /> :
        <div className="mail-assist-text" dir="auto">
          {result.action === "summary" ? <Markdown text={result.text} streaming={false} allowImages={false} /> : result.text}
        </div>}
      {assistant.accept && <button className="btn btn-ghost" type="button"
        disabled={assistant.disabled || (result.action === "task" && !result.title.trim())}
        onClick={assistant.apply}>{assistant.accept}</button>}
    </>}
  </section>;
}

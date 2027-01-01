import { useLayoutEffect, useRef } from "react";
import { formatSelection, type MailFormat } from "../../../lib/pages/mailFormat";
import { useT } from "../../../lib/ui/i18n";
import { ExternalLink, LayoutList } from "../../icons";
import { AssistantMenu, type Assistant } from "./MailAssistant";
import { Switch } from "../../ui/Switch";

export function MailBodyEditor({ body, markdown, update, assistant }: {
  assistant: Assistant;
  body: string;
  markdown: boolean;
  update: (patch: { body?: string; markdown?: boolean }) => void;
}) {
  const t = useT();
  const field = useRef<HTMLTextAreaElement>(null);
  const selection = useRef<{ start: number; end: number } | null>({ start: 0, end: 0 });
  useLayoutEffect(() => {
    if (!field.current || !selection.current) return;
    field.current.setSelectionRange(selection.current.start, selection.current.end);
    selection.current = null;
  });

  function apply(action: MailFormat) {
    const area = field.current;
    if (!area) return;
    const edit = formatSelection(area.value, area.selectionStart, area.selectionEnd, action);
    area.focus();
    selection.current = edit;
    update({ body: edit.body, markdown: true });
  }

  return <>
    <div className="mail-format" role="group" aria-label={t("ui.mail.format")}>
      {(["bold", "italic", "bullets", "numbers", "insertLink"] as const).map((action) =>
        <button type="button" className="iconbtn" key={action} title={t(`ui.mail.${action}`)} aria-label={t(`ui.mail.${action}`)}
          onMouseDown={(e) => e.preventDefault()} onClick={() => apply(action)}>
          {action === "bullets" ? <LayoutList size={15} /> : action === "insertLink" ? <ExternalLink size={15} />
            : <span aria-hidden className={"mail-format-" + action}>{t(`ui.mail.${action}Symbol`)}</span>}
        </button>)}
      <AssistantMenu assistant={assistant} />
      <label>{t("ui.mail.markdown")}<Switch label={t("ui.mail.markdown")} on={markdown}
        onChange={(on) => update({ markdown: on })} /></label>
    </div>
    <textarea ref={field} aria-label={t("ui.mail.body")} placeholder={t("ui.mail.body")} value={body}
      onChange={(e) => update({ body: e.target.value })} />
    {markdown && <p>{t("ui.mail.formatHint")}</p>}
  </>;
}

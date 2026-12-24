import { Check, Copy } from "lucide-react";
import { useCopied } from "../../hooks/ui/useCopied";
import "./CopyAction.css";
import { t, useT } from "../../lib/ui/i18n";

/** Copies a message's text as written — Markdown source for an answer, not the rendered page. */
export function CopyAction({ text }: { text: string }) {
  useT();
  const { copied, copy } = useCopied();
  return (
    <button type="button" className="copy-action" onClick={() => copy(text)}>
      {copied ? <Check size={12} /> : <Copy size={12} />}
      {copied ? t("ui.chat.copied") : t("ui.chat.copy")}
    </button>
  );
}

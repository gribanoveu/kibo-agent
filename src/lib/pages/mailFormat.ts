import { t } from "../ui/i18n";

export type MailFormat = "bold" | "italic" | "bullets" | "numbers" | "insertLink";

/** Textarea selection offsets and String.slice both count UTF-16 code units. */
export function formatSelection(body: string, start: number, end: number, action: MailFormat) {
  function replace(text: string, from: number, to: number) {
    return { body: body.slice(0, start) + text + body.slice(end), start: start + from, end: start + to };
  }

  if (action === "bullets" || action === "numbers") {
    start = start === 0 ? 0 : body.lastIndexOf("\n", start - 1) + 1;
    if (end > start && body[end - 1] === "\n") end--;
    const lineEnd = body.indexOf("\n", end);
    end = lineEnd < 0 ? body.length : lineEnd;
    const lines = body.slice(start, end).split("\n");
    const numbers = action === "numbers";
    const remove = lines.every((line) => (numbers ? /^\d+\. / : /^- /).test(line));
    const text = lines.map((line, i) => {
      const content = line.replace(/^(?:[-*+]|\d+\.) /, "");
      if (remove) return content;
      return (numbers ? (i + 1) + ". " : "- ") + (content || t("ui.mail.sampleText"));
    }).join("\n");
    return replace(text, !remove && start === end ? (numbers ? 3 : 2) : 0, text.length);
  }

  const selected = body.slice(start, end);
  if (action === "insertLink") {
    const url = /^https?:\/\/\S+$/i.test(selected) ? selected : "";
    const label = (url || !selected ? t("ui.mail.linkText") : selected).replace(/[\\[\]]/g, "\\$&");
    const text = "[" + label + "](" + (url || "https://") + ")";
    return url ? replace(text, 1, label.length + 1) : replace(text, label.length + 3, text.length - 1);
  }

  const marker = action === "bold" ? "**" : "_";
  if (start >= marker.length && body.slice(start - marker.length, start) === marker && body.startsWith(marker, end)) {
    start -= marker.length;
    end += marker.length;
    return replace(selected, 0, selected.length);
  }
  const content = selected.trim() || t("ui.mail.sampleText");
  const leading = selected.trim() ? selected.indexOf(content) : selected.length;
  const text = selected.slice(0, leading) + marker + content + marker + selected.slice(leading + content.length);
  return replace(text, leading + marker.length, leading + marker.length + content.length);
}

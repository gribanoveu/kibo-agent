import { createElement, useMemo, type MouseEvent, type ReactNode } from "react";
import type { MailAttachment } from "../../../lib/pages/mail";
import { readerHtml, type MailNode } from "../../../lib/pages/mailHtml";
import { styleObject } from "../../../lib/pages/mailCss";
import { openExternal } from "../../../lib/window/window";
import { useT } from "../../../lib/ui/i18n";
import { Image } from "../../icons";
import { htmlSections } from "../../../lib/pages/mailQuotes";
import { MailQuote } from "./MailQuote";
import "./MailHtml.css";

// The layout attributes `mailHtml` keeps, in React's spelling. Anything else
// the sanitizer left is a plain HTML attribute with the same name.
const props: Record<string, string> = {
  class: "className", colspan: "colSpan", rowspan: "rowSpan", cellpadding: "cellPadding", cellspacing: "cellSpacing",
};

export function MailHtml({ tree, files, images, load, busy, separateQuotes }: {
  separateQuotes?: boolean;
  tree: MailNode[];
  files?: MailAttachment[];
  images?: Map<string, string>;
  load?: (id: string) => void;
  busy?: boolean;
}) {
  const t = useT();
  const sections = useMemo(() => separateQuotes ? htmlSections(tree).map(readerHtml) : [tree], [tree, separateQuotes]);
  const inline = useMemo(() => new Map(files?.filter((f) => f.contentId).map((f) => [f.contentId, f])), [files]);
  function render(node: MailNode, key: number): ReactNode {
    if (typeof node === "string") return node;
    if ("tag" in node) {
      const attrs: Record<string, string | number | Record<string, string> | ((event: MouseEvent) => void)> = { key };
      for (const [name, value] of Object.entries(node.attrs ?? {})) {
        const style = name === "style" ? styleObject(value) : undefined;
        attrs[props[name] ?? name] = style ?? value;
      }
      // The window is not the browser: a click opens the destination beside it,
      // never instead of it.
      const href = node.tag === "a" ? node.attrs?.href : undefined;
      // The address is shown before the click: the letter names the link.
      if (href) {
        attrs.title = href;
        attrs.onClick = (event: MouseEvent) => { event.preventDefault(); void openExternal(href); };
      }
      return createElement(node.tag, attrs, ...node.children.map(render));
    }
    if ("css" in node) return <style key={key}>{node.css}</style>;
    if ("missing" in node) {
      const label = node.missing || undefined;
      const box = node.width && node.height ? { width: node.width, height: node.height } : undefined;
      const icon = box ? Math.min(14, Math.min(node.width!, node.height!) - 4) : 14;
      return <span key={key} className={box ? "mail-image-missing mail-image-box" : "mail-image-missing"} style={box}
        title={label} aria-label={label} role={label ? "img" : undefined}>
        {icon > 0 && <Image size={icon} />}
      </span>;
    }
    const file = node.cid && inline.get(node.cid);
    if (!file || !load) return <span key={key} className="mail-image-alt">{node.alt}</span>;
    const src = images?.get(file.id);
    return src ? <img key={key} src={src} alt={node.alt || file.name} /> :
      <button key={key} type="button" className="btn btn-ghost" disabled={busy} onClick={() => load(file.id)}>
        <Image size={14} />{t("ui.mail.showImage", { name: node.alt || file.name })}
      </button>;
  }
  return <div dir="auto" className="mail-html">
    {sections[0].map(render)}
    {sections.slice(1).map((part, i) => <MailQuote key={i}>{part.map(render)}</MailQuote>)}
  </div>;
}

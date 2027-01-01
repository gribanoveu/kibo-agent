import { parseFragment, type DefaultTreeAdapterTypes } from "parse5";
import { sanitizeClass, sanitizeStyle, sanitizeStylesheet } from "./mailCss";

// parse5 has no DOM, resource loader or script execution. Rebuild only this
// vocabulary. No sender attributes, URLs or custom tags reach React: styles, the
// one attribute of a letter that carries the app's own look, go through the
// whitelist in `mailCss`.
const elements = new Set([
  "p", "div", "span", "br", "hr", "strong", "b", "em", "i", "s", "u", "sup", "sub", "small",
  "ul", "ol", "li", "blockquote", "pre", "code", "h1", "h2", "h3", "h4", "h5", "h6",
  "table", "caption", "thead", "tbody", "tfoot", "tr", "th", "td", "a",
]);
const discard = new Set([
  "title", "script", "template", "noscript", "iframe", "object", "embed", "svg", "math",
  "form", "button", "input", "select", "textarea", "audio", "video", "canvas", "applet",
]);

export type MailNode = string | { tag: string; children: MailNode[]; attrs?: Record<string, string> } | { cid: string; alt: string } | { missing: string; width?: number; height?: number } | { css: string };

// Layout email is built from nested tables: their size, spans and alignment come
// from presentational attributes rather than CSS. Keep those, each checked
// against what it may hold — no styles, ids or handlers reach React.
const presentational: Record<string, string[]> = {
  table: ["width", "height", "align", "bgcolor", "cellpadding", "cellspacing"],
  tr: ["align", "valign", "bgcolor", "height"],
  td: ["width", "height", "colspan", "rowspan", "align", "valign", "bgcolor"],
  th: ["width", "height", "colspan", "rowspan", "align", "valign", "bgcolor"],
  p: ["align"],
  div: ["align"],
};
const values: Record<string, RegExp> = {
  width: /^\d{1,4}(?:%|px)?$/,
  height: /^\d{1,4}(?:px)?$/,
  colspan: /^\d{1,3}$/,
  rowspan: /^\d{1,3}$/,
  align: /^(left|right|center|justify)$/,
  valign: /^(top|middle|bottom|baseline)$/,
  bgcolor: /^#[0-9a-f]{3,8}$/i,
  cellpadding: /^\d{1,2}$/,
  cellspacing: /^\d{1,2}$/,
};

const XHTML = "http://www.w3.org/1999/xhtml";

export function mailHtml(html: string): MailNode[] | null {
  if (html.length > 1_048_576) return null;
  let remaining = 20_000;
  function convert(nodes: DefaultTreeAdapterTypes.ChildNode[], depth: number): MailNode[] {
    if (depth > 64) throw new RangeError();
    const result: MailNode[] = [];
    for (const node of nodes) {
      if (--remaining < 0) throw new RangeError();
      if ("value" in node) { result.push(node.value); continue; }
      // A `<style>` is the letter's own sheet: its text goes through the CSS
      // whitelist and stays as a node of its own. A fragment has no head — the
      // parser lifts the head's style up into the body.
      if ("tagName" in node && node.namespaceURI === XHTML && node.tagName === "style") {
        const css = sanitizeStylesheet(node.childNodes.map((child) => "value" in child ? child.value : "").join(""));
        if (css) result.push({ css });
        continue;
      }
      if (!("tagName" in node) || node.namespaceURI !== XHTML || discard.has(node.tagName)) continue;
      const attr = (name: string) => node.attrs.find((a) => a.name === name)?.value.trim() ?? "";
      if (node.tagName === "img") {
        const src = attr("src");
        const alt = attr("alt");
        if (/^cid:/i.test(src)) {
          let cid = "";
          try { cid = decodeURIComponent(src.slice(4)); } catch { /* malformed reference stays blocked */ }
          if (cid || alt) result.push({ cid, alt });
          continue;
        }
        // A remote image never loads here: it becomes its own box of the
        // sender's size (or a small icon), the alt kept as a tooltip — an avatar
        // named by a sentence cannot spread the table it sits in.
        const width = /^\d{1,4}$/.test(attr("width")) ? Number(attr("width")) : 0;
        const height = /^\d{1,4}$/.test(attr("height")) ? Number(attr("height")) : 0;
        if (!alt && !width && !height) continue; // a tracking pixel
        result.push(width && height ? { missing: alt, width, height } : { missing: alt });
        continue;
      }
      const children = convert(node.childNodes, depth + 1);
      if (node.tagName === "a" && !/^https?:\/\//i.test(attr("href"))) {
        result.push(...children);
        continue;
      }
      if (elements.has(node.tagName)) {
        const attrs: Record<string, string> = {};
        for (const name of presentational[node.tagName] ?? []) {
          const value = attr(name);
          if (values[name].test(value)) attrs[name] = value;
        }
        const style = sanitizeStyle(attr("style"));
        if (style) attrs.style = style;
        const className = sanitizeClass(attr("class"));
        if (className) attrs.class = className;
        if (node.tagName === "a") attrs.href = attr("href");
        result.push(Object.keys(attrs).length ? { tag: node.tagName, children, attrs } : { tag: node.tagName, children });
      }
      else result.push(...children);
    }
    return result;
  }
  try {
    const tree = convert(parseFragment(html).childNodes, 0);
    const visible = (node: MailNode): boolean => typeof node === "string" ? !!node.trim()
      : "cid" in node ? !!(node.cid || node.alt) : "css" in node ? false
      : "missing" in node ? true : node.children.some(visible);
    return tree.some(visible) ? tree : null;
  } catch {
    return null;
  }
}

// Outlook uses empty paragraphs and runs of breaks for spacing. The reader
// already spaces paragraphs. Leave the compose preview and structured blocks alone.
export function readerHtml(nodes: MailNode[]): MailNode[] {
  const result: MailNode[] = [];
  let breaks = 0;
  let content = false;
  for (const node of nodes) {
    if (typeof node === "string" && !node.trim()) {
      if (!breaks && content) result.push(node);
      continue;
    }
    if (typeof node !== "string" && "tag" in node) {
      if (node.tag === "br") {
        if (content) breaks++;
        continue;
      }
      if (node.tag === "p" || node.tag === "div" || node.tag === "blockquote") {
        const children = readerHtml(node.children);
        if (!children.length) continue;
        result.push(node.attrs ? { tag: node.tag, children, attrs: node.attrs } : { tag: node.tag, children });
        breaks = 0;
        content = false;
        continue;
      }
    }
    for (let i = 0; i < Math.min(breaks, 2); i++) result.push({ tag: "br", children: [] });
    breaks = 0;
    result.push(node);
    content = true;
  }
  return result;
}

// Sync and ItemOperations render links, inline images and spacing differently.
// Compare the beginning, not a substring: another reply may quote the whole
// selected message further down. A truncated Sync preview is still useful.
function opening(text: string) {
  // Exchange's plain part writes a link's address in brackets after its text
  // (a mention reads "@Name<mailto:name@org.ru>"), while the HTML keeps only
  // the text: both the address and a cid reference are no part of the opening.
  return text.replace(/https?:\/\/[^\s<>]+|mailto:[^\s<>]+|\[cid:[^\]\r\n]*\]/gi, "")
    .normalize("NFC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "").slice(0, 256);
}

/** How the tree's text opens by the same measure as {@link matchesPreview} — for a log. */
export function bodyOpening(tree: MailNode[]) {
  const text: string[] = [];
  function collect(nodes: MailNode[]) {
    for (const node of nodes) {
      if (typeof node === "string") text.push(node);
      else if ("tag" in node) collect(node.children);
      // The plain part names an image by its alt ("[Corporate Wowtax]"): count it
      // where the image stands, or the two openings never meet.
      else if ("cid" in node) text.push(node.alt);
      else if ("missing" in node) text.push(node.missing);
    }
  }
  collect(tree);
  return opening(text.join(" "));
}

export function matchesPreview(plain: string, tree: MailNode[]): boolean {
  const expected = opening(plain);
  if (!expected) return true;
  return bodyOpening(tree).startsWith(expected);
}

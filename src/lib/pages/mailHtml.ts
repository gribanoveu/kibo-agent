import { parseFragment, type DefaultTreeAdapterTypes } from "parse5";

// parse5 has no DOM, resource loader or script execution. Rebuild only this
// vocabulary. No sender attributes, CSS, URLs or custom tags reach React.
const elements = new Set([
  "p", "div", "br", "hr", "strong", "b", "em", "i", "s", "u", "sup", "sub", "small",
  "ul", "ol", "li", "blockquote", "pre", "code", "h1", "h2", "h3", "h4", "h5", "h6",
  "table", "caption", "thead", "tbody", "tfoot", "tr", "th", "td",
]);
const discard = new Set([
  "head", "title", "script", "style", "template", "noscript", "iframe", "object", "embed", "svg", "math",
  "form", "button", "input", "select", "textarea", "audio", "video", "canvas", "applet",
]);

export type MailNode = string | { tag: string; children: MailNode[] } | { cid: string; alt: string };

export function mailHtml(html: string): MailNode[] | null {
  if (html.length > 1_048_576) return null;
  let remaining = 20_000;
  function convert(nodes: DefaultTreeAdapterTypes.ChildNode[], depth: number): MailNode[] {
    if (depth > 64) throw new RangeError();
    const result: MailNode[] = [];
    for (const node of nodes) {
      if (--remaining < 0) throw new RangeError();
      if ("value" in node) { result.push(node.value); continue; }
      if (!("tagName" in node) || node.namespaceURI !== "http://www.w3.org/1999/xhtml" || discard.has(node.tagName)) continue;
      const attr = (name: string) => node.attrs.find((a) => a.name === name)?.value.trim() ?? "";
      if (node.tagName === "img") {
        const src = attr("src");
        let cid = "";
        if (/^cid:/i.test(src)) {
          try { cid = decodeURIComponent(src.slice(4)); } catch { /* malformed reference stays blocked */ }
        }
        if (cid || attr("alt")) result.push({ cid, alt: attr("alt") });
        continue;
      }
      const children = convert(node.childNodes, depth + 1);
      if (elements.has(node.tagName)) result.push({ tag: node.tagName, children });
      else {
        result.push(...children);
        // Keep the actual destination copyable without creating a live link.
        const href = node.tagName === "a" ? attr("href") : "";
        if (/^https?:\/\//i.test(href) && children[0] !== href) result.push(" (" + href + ")");
      }
    }
    return result;
  }
  try {
    const tree = convert(parseFragment(html).childNodes, 0);
    const visible = (node: MailNode): boolean => typeof node === "string" ? !!node.trim()
      : "cid" in node ? !!(node.cid || node.alt) : node.children.some(visible);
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
        result.push({ tag: node.tag, children });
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
  return text.replace(/https?:\/\/[^\s<>]+|\[cid:[^\]\r\n]*\]/gi, "")
    .normalize("NFC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "").slice(0, 256);
}

export function matchesPreview(plain: string, tree: MailNode[]): boolean {
  const expected = opening(plain);
  if (!expected) return true;
  const text: string[] = [];
  function collect(nodes: MailNode[]) {
    for (const node of nodes) {
      if (typeof node === "string") text.push(node);
      else if ("tag" in node) collect(node.children);
    }
  }
  collect(tree);
  return opening(text.join(" ")).startsWith(expected);
}

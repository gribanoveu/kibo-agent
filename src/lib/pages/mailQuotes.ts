import type { MailNode } from "./mailHtml";

// Require a sequence of Outlook fields. A rule or an isolated "From:" can
// just as easily belong to the current message.
function boundaries(lines: { text: string; start: number }[]) {
  const starts = new Set<number>();
  for (let i = 0; i + 2 < lines.length; i++) {
    if (/^(?:от|from)\s*:\s*\S/i.test(lines[i].text) &&
        /^(?:отправлено|дата|sent|date)\s*:\s*\S/i.test(lines[i + 1].text) &&
        /^(?:кому|тема|to|subject)\s*:\s*\S/i.test(lines[i + 2].text)) {
      starts.add(lines[i].start);
    }
  }
  return starts;
}

export function textSections(text: string): string[] {
  const lines = [];
  let start = 0;
  let separator: number | undefined;
  for (const match of text.matchAll(/[^\r\n]+/g)) {
    const value = match[0].trim();
    if (!value) continue;
    if (/^(?:_{5,}|-{3,}\s*(?:Original Message|Исходное сообщение)\s*-{3,})$/i.test(value)) {
      separator = match.index;
      continue;
    }
    lines.push({ text: value, start: separator ?? match.index });
    separator = undefined;
  }
  const sections = [];
  for (const index of boundaries(lines)) {
    sections.push(text.slice(start, index).trimEnd());
    start = index;
  }
  sections.push(text.slice(start));
  return sections;
}

const atomic = new Set(["table", "ul", "ol", "pre", "code", "br", "hr"]);

// Read visual lines from the sanitized tree. Index by leaf position so a
// boundary can fall inside an Outlook wrapper without flattening the markup.
export function htmlSections(tree: MailNode[]): MailNode[][] {
  const lines: { text: string; start: number }[] = [];
  let text = "";
  let start = 0;
  let leaf = 0;
  let rule: number | undefined;
  function flush() {
    if (text.trim()) {
      lines.push({ text: text.trim(), start: rule ?? start });
      rule = undefined;
    }
    text = "";
    start = leaf;
  }
  function scan(nodes: MailNode[]) {
    for (const node of nodes) {
      if (typeof node === "string") {
        text += node;
        leaf++;
      } else if ("css" in node) {
        // A stylesheet is no part of the letter's text, but keeps its leaf
        // position so a quote boundary still falls where it was found.
        leaf++;
      } else if (!("tag" in node) || atomic.has(node.tag)) {
        if ("tag" in node && (node.tag === "hr" || node.tag === "br")) {
          flush();
          if (node.tag === "hr") rule = leaf;
          start = ++leaf;
        } else {
          // Keep tables, lists and code samples intact.
          text += "\uFFFC";
          leaf++;
        }
      } else {
        const block = /^(div|p|blockquote|h[1-6])$/.test(node.tag);
        if (block) flush();
        scan(node.children);
        if (block) flush();
      }
    }
  }
  scan(tree);
  flush();
  const cuts = boundaries(lines);
  if (!cuts.size) return [tree];

  leaf = 0;
  function split(nodes: MailNode[]): MailNode[][] {
    const parts: MailNode[][] = [[]];
    for (const node of nodes) {
      if (typeof node === "string" || !("tag" in node) || atomic.has(node.tag)) {
        if (cuts.has(leaf++)) {
          parts.push([]);
          if (typeof node !== "string" && "tag" in node && node.tag === "hr") continue;
        }
        parts[parts.length - 1].push(node);
      } else {
        split(node.children).forEach((children, i) => {
          if (i) parts.push([]);
          if (children.length) parts[parts.length - 1].push(node.attrs ? { tag: node.tag, children, attrs: node.attrs } : { tag: node.tag, children });
        });
      }
    }
    return parts;
  }
  return split(tree);
}

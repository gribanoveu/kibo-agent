import { useEffect, useMemo, useState, type ComponentProps, type MouseEvent } from "react";
import { openExternal } from "../../../lib/window/window";
import { t } from "../../../lib/ui/i18n";
import type { Element as HastElement, Nodes } from "hast";
import { Fragment, jsx, jsxs } from "react/jsx-runtime";
import { createPortal } from "react-dom";
import { parseFragment } from "parse5";
import { fromParse5 } from "hast-util-from-parse5";
import { defaultSchema, sanitize, type Schema } from "hast-util-sanitize";
import { toJsxRuntime } from "hast-util-to-jsx-runtime";
import { asciidocHtml } from "../../../lib/workspace/asciidoc";
import { fileView } from "../../../lib/workspace/git";
import { plantumlSvg } from "../../../lib/workspace/plantuml";
import { highlight, type Token } from "../../../lib/ui/highlight";
import { DiagramView } from "../../ui/DiagramView";
import "./AsciiDocPreview.css";
import { errorText } from "../../../lib/ui/i18n";

// The classes asciidoctor marks its blocks with that the look is drawn by
// (AsciiDocPreview.css), or that are read below — and no others: the window's
// CSS is global, and a document's own role, `[.modal-backdrop]`, would be
// drawn as the window's. A listing's `language-*` is GitHub's rule for `code`.
const CLASSES = [
  "title", "content", "icon", "toc", "attribution", "quoteblock", "verseblock", "exampleblock", "sidebarblock",
  "admonitionblock", "note", "tip", "important", "caution", "warning", "tableblock", "plantuml",
];

// GitHub's rules — no script, handler, style or frame, ids prefixed so a
// document cannot shadow the window's — plus those classes.
const schema: Schema = {
  ...defaultSchema,
  tagNames: [...(defaultSchema.tagNames ?? []), "colgroup", "col"],
  attributes: { ...defaultSchema.attributes, "*": [...(defaultSchema.attributes?.["*"] ?? []), ["className", ...CLASSES]] },
};
const PREFIX = defaultSchema.clobberPrefix ?? "";

const text = (node: Nodes): string =>
  node.type === "text" ? node.value : "children" in node ? node.children.map(text).join("") : "";

/**
 * A PlantUML diagram as the engine draws it: an image, so its SVG runs
 * nothing and styles nothing outside it. Its source until then, or with what
 * the engine said when it could not. A click opens it the whole window over.
 */
function Diagram({ source }: { source: string }) {
  const [svg, setSvg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    plantumlSvg(source).then(
      (done) => current && setSvg(done),
      (e) => current && setError(errorText(e)),
    );
    return () => {
      current = false;
    };
  }, [source]);
  const [large, setLarge] = useState(false);
  if (svg) {
    const src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    return (
      <>
        <button type="button" className="adoc-diagram" title={t("ui.asciidoc.open_larger")} onClick={() => setLarge(true)}>
          <img alt={t("ui.asciidoc.diagram_alt")} src={src} />
        </button>
        {/* Out of the document, whose styles would reach into it. */}
        {large && createPortal(<DiagramView src={src} onClose={() => setLarge(false)} />, document.body)}
      </>
    );
  }
  return (
    <div className="listingblock">
      {error && <div className="title">{t("ui.asciidoc.diagram", { reason: error })}</div>}
      <pre>{source}</pre>
    </div>
  );
}

/** A PlantUML file as it draws. */
export const PlantumlPreview = ({ text }: { text: string }) => (
  <div className="adoc">
    <Diagram source={text.replace(/\n+$/, "")} />
  </div>
);

/** A `[source,lang]` listing's code, coloured once its grammar has loaded. */
function Listing({ lang, source }: { lang: string; source: string }) {
  const [tokens, setTokens] = useState<Token[][] | null>(null);
  useEffect(() => {
    let current = true;
    setTokens(null);
    void highlight(source, lang).then((done) => current && setTokens(done));
    return () => {
      current = false;
    };
  }, [source, lang]);
  return (
    <code className={`language-${lang}`}>
      {tokens
        ? tokens.map((line, i) => (
            <Fragment key={i}>
              {i > 0 && "\n"}
              {line.map((token, j) => (
                <span key={j} style={token.htmlStyle}>
                  {token.content}
                </span>
              ))}
            </Fragment>
          ))
        : source}
    </code>
  );
}

// What `asciidoc.ts` marked as a diagram is drawn, a listing's code coloured;
// anything else as it is.
const components = {
  code: ({ node, ...props }: ComponentProps<"code"> & { node?: HastElement }) => {
    const lang = /(?:^| )language-(\S+)/.exec(props.className ?? "")?.[1];
    return node && lang ? <Listing lang={lang} source={text(node)} /> : <code {...props} />;
  },
  div: ({ node, ...props }: ComponentProps<"div"> & { node?: HastElement }) =>
    node && [node.properties.className].flat().includes("plantuml") ? <Diagram source={text(node).replace(/^\n+|\n+$/g, "")} /> : <div {...props} />,
};

const readFile = (workspace: string | null) => (path: string) => fileView({ path, side: "worktree" }, workspace).then((view) => view.new);

/** An AsciiDoc file of the folder `workspace` names as it renders, with its includes put in. */
export function AsciiDocPreview({ text, path, workspace }: { text: string; path: string; workspace: string | null }) {
  const [html, setHtml] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    asciidocHtml(text, path, readFile(workspace)).then(
      (done) => current && (setHtml(done), setError(null)),
      (e) => current && setError(errorText(e)),
    );
    return () => {
      current = false;
    };
  }, [text, path, workspace]);
  const content = useMemo(
    () => html !== null && toJsxRuntime(sanitize(fromParse5(parseFragment(html)), schema), { Fragment, jsx, jsxs, components, passNode: true }),
    [html],
  );

  // A link out opens in the browser; one within the document scrolls to it.
  const follow = (e: MouseEvent<HTMLDivElement>) => {
    const href = (e.target as Element).closest("a")?.getAttribute("href");
    if (!href) return;
    e.preventDefault();
    if (href.startsWith("#")) document.getElementById(PREFIX + decodeURIComponent(href.slice(1)))?.scrollIntoView();
    else if (/^(https?:|mailto:)/i.test(href)) void openExternal(href);
  };

  if (error) return <div className="file-viewer-note">{t("ui.asciidoc.render", { reason: error })}</div>;
  return (
    <div className="adoc" onClick={follow}>
      {content}
    </div>
  );
}

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import ts from "typescript";

/**
 * The ratchet `docs/65-interface-language.md` (LC-10) asks for: a screen's words
 * go through `t()`, and no text reaches it otherwise. A scan for quoted strings
 * never saw `<button>Save</button>`, and six screens kept their English through
 * three passes because of it — this reads the JSX itself, where the text is a
 * node of its own.
 */

/** The attributes a window shows: a label, a hint, a placeholder. */
const SHOWN_ATTRIBUTES = new Set([
  // A label, a hint, a placeholder — and the props a component is handed prose by:
  // InfoTip's `text`, ErrorNote's `message`, a sheet's `description`.
  "title",
  "aria-label",
  "placeholder",
  "label",
  "heading",
  "emptyLabel",
  "action",
  "hint",
  "alt",
  "text",
  "message",
  "note",
  "description",
  "caption",
]);

/**
 * What is not the app's prose: a name, a format, a key, a sample. The list is
 * short on purpose — a word here is a word the window shows in English, so it
 * is added with the reason it has to stay.
 */
const STAYS: { why: string; matches: RegExp }[] = [
  // Brand and proper names, spelled the same in both languages.
  { why: "a name", matches: /\b(MongoDB|Mongo|Kibo|Kibo Agent|GitHub|Bitbucket|OpenAI|Anthropic|Tavily|SearXNG|DeepSeek|Claude|OrbStack)\b/ },
  // Symbols, keys and units: ⌘B, ≈, ×2, 200 ms.
  { why: "a symbol or a unit", matches: /^[^A-Za-z]*$/ },
  // The name of a key on the keyboard: a keycap is not a label.
  { why: "a key's name", matches: /^(Tab|Esc|Escape|Enter|Return|Shift|Cmd|Ctrl|Alt|Option|Space|Backspace|Delete|↑|↓|←|→)$/ },
  // What the user types or pastes, shown as it must be typed.
  { why: "code the user pastes", matches: /-----BEGIN [A-Z ]+-----|^https?:\/\/|\bopenssl s_client\b/ },
  { why: "a query or JSON sample", matches: /^\s*["'{\[].*[}"'\]]$/ },
  // A name typed into a field, shown as a sample of the shape it takes.
  { why: "an example name", matches: /^[A-Za-z]+(, [A-Za-z]+)+…$/ },
  // The theme sample draws a diff of code, and code is not the app's text.
  { why: "a line of code in the theme sample", matches: /\b(let|const|watch\().*[;)]$/ },
];

/**
 * What reads as the app's own words: two or more Latin words, or a single one
 * written as a button's label is — capitalised, with lowercase letters in it.
 * An abbreviation in capitals (`JSON`, `MCP`) and a name (`MongoDB`, `GitHub`)
 * are not the app's prose, and the list below says which names are its.
 */
function isProse(text: string): boolean {
  const trimmed = text.trim();
  const words = trimmed.match(/[A-Za-z][A-Za-z'’-]*/g) ?? [];
  if (words.length >= 2) return /\s/.test(trimmed);
  const [word] = words;
  return word !== undefined && word.length >= 3 && /^[A-Z][a-z]/.test(word);
}

/**
 * The functions a hook says a thing to the window with: a toast, a refusal, a
 * warning. Their first argument is a sentence the reader takes in.
 */
const SPEAKS = new Set(["notify", "toast", "warn", "fail"]);

/** The properties that carry text to a screen from a module that has no JSX. */
const SHOWN_PROPERTIES = new Set([...SHOWN_ATTRIBUTES, "unavailable", "detail", "error", "problem", "why", "summary", "argumentHint"]);

/** A property's name, whether it is written as an identifier or as a string. */
function nameOf(name: ts.PropertyName | ts.JsxAttributeName | ts.Expression): string {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name)) return name.text;
  if (ts.isPropertyAccessExpression(name)) return name.name.text;
  return "";
}

/** The text an attribute shows, when it is not an expression that builds it. */
function attributeText(node: ts.JsxAttribute): string | null {
  const init = node.initializer;
  if (init === undefined) return null;
  if (ts.isStringLiteral(init)) return init.text;
  if (!ts.isJsxExpression(init) || !init.expression) return null;
  return expressionText(init.expression);
}

/** The text a property's value shows, when it is a literal rather than built. */
function initializerText(init: ts.Expression): string | null {
  return expressionText(init);
}

/** The literal text of an expression: a string, a template, a choice of two. */
function expressionText(expr: ts.Expression): string | null {
  if (ts.isNoSubstitutionTemplateLiteral(expr) || ts.isStringLiteral(expr)) return expr.text;
  if (ts.isTemplateExpression(expr)) return [expr.head.text, ...expr.templateSpans.map((span) => span.literal.text)].join(" ");
  // A choice between literals: `{open ? "Show" : "Hide"}` shows one of them.
  if (ts.isConditionalExpression(expr)) {
    const parts = [expr.whenTrue, expr.whenFalse].filter(ts.isStringLiteral).map((literal) => literal.text);
    return parts.length > 0 ? parts.join(" ") : null;
  }
  return null;
}

type Finding = { file: string; line: number; text: string };

/** Every text a component shows without asking the catalog for it. */
export function unreadable(file: string, text: string): Finding[] {
  const kind = file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
  const found: Finding[] = [];
  const add = (node: ts.Node, shown: string) => {
    const trimmed = shown.replace(/\s+/g, " ").trim();
    if (!isProse(trimmed)) return;
    if (STAYS.some(({ matches }) => matches.test(trimmed))) return;
    const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
    found.push({ file, line: line + 1, text: trimmed.slice(0, 60) });
  };
  const visit = (node: ts.Node) => {
    if (ts.isJsxText(node)) add(node, node.text);
    if (ts.isJsxAttribute(node) && SHOWN_ATTRIBUTES.has(node.name.getText(source))) {
      const shown = attributeText(node);
      if (shown !== null) add(node, shown);
    }
    if (ts.isPropertyAssignment(node) && SHOWN_PROPERTIES.has(nameOf(node.name))) {
      const shown = initializerText(node.initializer);
      if (shown !== null) add(node, shown);
    }
    // A child built in an expression: `{done ? "Saved" : "Save"}`.
    if (ts.isJsxExpression(node) && node.expression && !ts.isJsxAttribute(node.parent)) {
      const shown = expressionText(node.expression);
      if (shown !== null) add(node, shown);
    }
    // What a hook says to the window: `notify("Nothing to export yet")`.
    if (ts.isCallExpression(node) && SPEAKS.has(nameOf(node.expression)) && node.arguments[0]) {
      const shown = initializerText(node.arguments[0]);
      if (shown !== null) add(node, shown);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

describe("the interface's words", () => {
  test("every text a screen is shown is asked of the catalog", () => {
    const here = import.meta.dir;
    const files = [
      // A component's text nodes and attributes. Recursive: components live in
      // feature folders (chat/, workspace/, pages/…), not only at the top.
      // Windows scans with backslashes; the finding's path uses forward ones.
      ...new Bun.Glob("**/*.tsx").scanSync({ cwd: `${here}/../components` }).map((name) => `components/${name.replaceAll("\\", "/")}`),
      // A module's properties that carry a label to a screen. Recursive: lib
      // lives in domain folders (chat/, workspace/, pages/…).
      ...new Bun.Glob("**/*.ts").scanSync({ cwd: `${here}/../lib` }).map((name) => `lib/${name.replaceAll("\\", "/")}`),
      // A hook's toasts, and the Markdown window's own toolbar. Recursive:
      // hooks live in the same feature folders as components.
      ...new Bun.Glob("**/*.{ts,tsx}").scanSync({ cwd: `${here}/../hooks` }).map((name) => `hooks/${name.replaceAll("\\", "/")}`),
      "App.tsx",
      "viewer.tsx",
    ];
    const findings = files.flatMap((file) => unreadable(file, readFileSync(`${here}/../${file}`, "utf8")));
    expect(findings.map((f) => `${f.file}:${f.line}: ${f.text}`)).toEqual([]);
  });
});

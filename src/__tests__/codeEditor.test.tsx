import { describe, expect, spyOn, test } from "bun:test";
import { act, render, waitFor } from "@testing-library/react";
import { EditorView } from "@codemirror/view";
import { undo, undoDepth } from "@codemirror/commands";
import { syntaxTree, syntaxTreeAvailable } from "@codemirror/language";
import { jsonLanguage } from "@codemirror/lang-json";
import { highlightTree } from "@lezer/highlight";
import { CodeEditor, editorColours } from "../components/workspace/files/CodeEditor";

const viewOf = (container: HTMLElement) => EditorView.findFromDOM(container.querySelector(".cm-editor") as HTMLElement)!;

describe("a text put into the editor from outside", () => {
  test("an editable one — Beautify — is undone as an edit is", () => {
    const changes: string[] = [];
    const onChange = (text: string) => changes.push(text);
    const page = render(<CodeEditor text='{"a":1}' language="json" onChange={onChange} />);
    page.rerender(<CodeEditor text={'{\n  "a": 1\n}'} language="json" onChange={onChange} />);
    const view = viewOf(page.container);
    expect(view.state.doc.toString()).toBe('{\n  "a": 1\n}');
    expect(changes).toEqual([]);
    act(() => {
      undo(view);
    });
    expect(view.state.doc.toString()).toBe('{"a":1}');
    expect(changes).toEqual(['{"a":1}']);
  });

  test("a read-only one, another response or script, leaves nothing to undo", () => {
    const page = render(<CodeEditor text="one" language="text" />);
    page.rerender(<CodeEditor text="two" language="text" />);
    expect(undoDepth(viewOf(page.container).state)).toBe(0);
  });

  test("a long response is parsed to its end when shown, and when it is replaced", async () => {
    const long = (key: string, items: number) => JSON.stringify(Array.from({ length: items }, (_, i) => ({ [key]: i, name: `item ${i}` })), null, 2);
    // CodeMirror parses by the clock — a time budget per transaction, another for
    // `forceParsing` — so a slow machine parses less in the same budget. A clock that
    // ticks once per look makes each budget a count of parse steps, the same anywhere:
    // a transaction's own reaches about 11k characters, the editor's about 4 times that.
    let now = 0;
    const clock = spyOn(Date, "now").mockImplementation(() => (now += 1));
    try {
      const page = render(<CodeEditor text={long("id", 1000)} language="json" />);
      const view = viewOf(page.container);
      await waitFor(() => expect(syntaxTree(view.state).length).toBeGreaterThan(0));
      expect(syntaxTreeAvailable(view.state, view.state.doc.length)).toBe(true);
      // Longer than the replacing transaction's own parse reaches.
      page.rerender(<CodeEditor text={long("key", 1000)} language="json" />);
      expect(view.state.doc.length).toBeGreaterThan(40_000);
      expect(syntaxTreeAvailable(view.state, view.state.doc.length)).toBe(true);
    } finally {
      clock.mockRestore();
    }
  });

  test("the label follows the text it names", () => {
    const page = render(<CodeEditor text="a" language="javascript" label="Pre-request" />);
    page.rerender(<CodeEditor text="b" language="javascript" label="Tests" />);
    expect(page.container.querySelector(".cm-content")?.getAttribute("aria-label")).toBe("Tests");
  });
});

// Тело запроса и ответ на странице API — тот же редактор, что у файлов, и его же палитра.
const body = '{"name": "kibo", "size": 12, "open": true, "none": null}';

/** Объявленные палитрой правила: класс → его свойства, в том порядке, в каком они стоят в CSS. */
function paletteRules(): Map<string, string> {
  const rules = new Map<string, string>();
  for (const rule of (editorColours.module?.getRules() ?? "").split("\n")) {
    const [, name, style] = /^\.(\S+) \{(.*)\}$/.exec(rule) ?? [];
    if (name && style) rules.set(name, style);
  }
  return rules;
}
const rules = paletteRules();

/** Чем нарисован кусок текста в редакторе: из классов на нём побеждает поздний, как в CSS. */
function paint(container: HTMLElement, text: string): string {
  const span = [...container.querySelectorAll(".cm-line span")].find((one) => one.textContent === text);
  let win = "";
  for (const [name, style] of rules) if (span?.classList.contains(name)) win = style;
  return win;
}

/** Как палитра размечает тело, грамматикой и стилем без редактора — путь файла `.json`. */
const drawn = new Map<string, string>();
highlightTree(jsonLanguage.parser.parse(body), editorColours, (from, to, name) => drawn.set(body.slice(from, to), rules.get(name) ?? ""));

/** Первое число каждой пары «что нарисовано» → «каким цветом». */
const KINDS = ['"name"', '"kibo"', "12", "true"] as const;

async function drawnBody() {
  const page = render(<CodeEditor text={body} language="json" />);
  const view = viewOf(page.container);
  await waitFor(() => expect(syntaxTreeAvailable(view.state, view.state.doc.length)).toBe(true));
  await waitFor(() => expect(paint(page.container, '"name"')).not.toBe(""));
  return (text: string) => paint(page.container, text);
}

describe("the colours of a JSON body", () => {
  test("HTTP previews and history keep the JSON colours after the headers", async () => {
    for (const head of ["POST /items", "HTTP/1.1 200\nContent-Type: application/json"]) {
      const page = render(<CodeEditor text={head + "\n\n" + body} language="http" />);
      await waitFor(() => expect(paint(page.container, '"name"')).toContain("var(--syntax-key"));
      for (const kind of KINDS) expect(paint(page.container, kind)).toBe(drawn.get(kind)!);
      page.unmount();
    }
  });

  test("a key, a string, a number, a constant and null, each in a colour of its own", async () => {
    const colourOf = await drawnBody();
    for (const kind of [...KINDS, "null"]) expect(colourOf(kind)).not.toBe("");
    expect(new Set(KINDS.map(colourOf)).size).toBe(KINDS.length);
    expect(colourOf("null")).toBe(colourOf("true"));
  });

  test("from the theme's own colours, and none of them the red of a mistake", async () => {
    const colourOf = await drawnBody();
    expect(colourOf('"name"')).toContain("var(--accent)");
    expect(colourOf('"kibo"')).toContain("var(--green)");
    expect(colourOf("12")).toContain("var(--amber)");
    expect(colourOf("true")).toContain("var(--purple)");
    expect(colourOf("null")).toContain("var(--purple)");
    // Кра́сный остаётся неправильному токену: значение в нём не нарисовано ни одно.
    for (const kind of [...KINDS, "null"]) expect(colourOf(kind)).not.toContain("var(--red)");
  });

  test("and a file's JSON, read by the other grammar, by the same palette", () => {
    const colourOf = (text: string) => drawn.get(text) ?? "";
    expect(colourOf('"name"')).toContain("var(--accent)");
    expect(colourOf('"kibo"')).toContain("var(--green)");
    expect(colourOf("12")).toContain("var(--amber)");
    expect(colourOf("true")).toContain("var(--purple)");
    expect(colourOf(":")).toContain("var(--text-dim)");
  });
});

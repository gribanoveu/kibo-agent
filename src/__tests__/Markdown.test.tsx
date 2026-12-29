import { describe, expect, mock, test } from "bun:test";
import { fireEvent, render, waitFor } from "@testing-library/react";

mock.module("@tauri-apps/plugin-opener", () => ({ openUrl: async () => {} }));
// Here it is the call and its answer that matter, not what Pele draws.
const drawn: string[] = [];
let drawing: (source: string) => Promise<string> = async () => '<svg data-drawn="yes"></svg>';
const { themed } = await import("../lib/ui/mermaid");
mock.module("../lib/ui/mermaid", () => ({
  themed,
  renderMermaid: (source: string) => {
    drawn.push(source);
    return drawing(source);
  },
}));

const { Markdown } = await import("../components/ui/Markdown");
const { highlight, resolveLanguage } = await import("../lib/ui/highlight");

/** The repair of half-written markup drops text to bet on the next delta.
 * On a finished answer no delta is coming, and what the model wrote must stay. */
const finished: Array<[name: string, text: string, kept: string[]]> = [
  ["a bracket", "Take arr[0 and look at the result", ["arr[0", "result"]],
  ["an unclosed link", "See [the import docs", ["the import docs"]],
  ["an unclosed bold", "Bottom line: **important", ["important"]],
  ["an unclosed fence", "Code:\n```ts\nconst a = 1;", ["const a = 1;"]],
  ["underscores in names", "chat_store.rs and llm_chat.rs", ["chat_store", "llm_chat"]],
];

describe("Markdown", () => {
  for (const [name, text, kept] of finished) {
    test(`a finished answer keeps its text: ${name}`, () => {
      const { container } = render(<Markdown text={text} streaming={false} />);
      for (const part of kept) expect(container.textContent).toContain(part);
    });
  }

  test("draws the markup, not the characters", () => {
    const { container } = render(
      <Markdown text={"## Plan\n\n- **one**\n- two\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\nuse `rg`"} streaming={false} />,
    );
    expect(container.querySelector("h2")?.textContent).toBe("Plan");
    expect(container.querySelectorAll("li")).toHaveLength(2);
    expect(container.querySelector("strong")?.textContent).toBe("one");
    expect(container.querySelectorAll("td")).toHaveLength(2);
    expect(container.querySelector(".md-code-inline")?.textContent).toBe("rg");
    expect(container.textContent).not.toContain("**");
  });

  test("breaks: a single newline is a line of its own; without it the paragraph flows", () => {
    const note = "first line\nsecond line\n\nnew paragraph";
    const plain = render(<Markdown text={note} streaming={false} />);
    expect(plain.container.querySelectorAll("br")).toHaveLength(0);
    plain.unmount();
    const { container } = render(<Markdown text={note} streaming={false} breaks />);
    expect(container.querySelectorAll("p")).toHaveLength(2);
    expect(container.querySelectorAll("br")).toHaveLength(1);
    expect(container.querySelector("p")?.textContent).toBe("first line\nsecond line");
  });

  test("breaks: a fence keeps its own lines, not extra breaks", () => {
    const { container } = render(<Markdown text={"line one\nline two\n\n```sh\na\nb\n```"} streaming={false} breaks />);
    expect(container.querySelectorAll("br")).toHaveLength(1);
    expect(container.querySelectorAll(".md-code-line")).toHaveLength(2);
  });

  // The window lets `artifact:` frames in for the Prototype preview
  // (docs/31-prototype-role.md). A frame the model writes into an answer would
  // be one without the preview's sandbox, so none of its HTML may become one.
  test("a frame, object or embed the model writes is not drawn", () => {
    const { container } = render(
      <Markdown
        text={'Look:\n\n<iframe src="artifact://localhost/abc/files/index.html"></iframe>\n\n<object data="artifact://localhost/x"></object><embed src="artifact://localhost/y">'}
        streaming={false}
      />,
    );
    expect(container.querySelector("iframe, object, embed, frame")).toBeNull();
    expect(container.innerHTML).not.toContain("artifact:");
  });

  test("a fenced block has numbered lines and is coloured once closed", async () => {
    // The first ask pays for the grammar, loaded in the highlight worker: on a
    // cold machine that is past what `waitFor` gives. Ask once here, so the
    // block under test finds its answer already made.
    await highlight("fn main() {\n}", "rust");
    const { container } = render(<Markdown text={"```rust\nfn main() {\n}\n```"} streaming={false} />);
    const gutters = [...container.querySelectorAll(".md-code-gutter")].map((g) => g.textContent);
    expect(gutters).toEqual(["1", "2"]);
    await waitFor(() => expect(container.querySelector(".md-code-text span")).not.toBeNull());
    expect(container.querySelector(".md-code-text")?.textContent).toBe("fn main() {");
  });

  test("a task list draws its own boxes, without bullets; other items keep theirs", () => {
    const { container } = render(<Markdown text={"- [ ] todo\n- [x] done\n- plain"} streaming={false} />);
    expect(container.querySelector("input")).toBeNull();
    const boxes = [...container.querySelectorAll(".md-check")].map((b) => b.getAttribute("aria-checked"));
    expect(boxes).toEqual(["false", "true"]);
    expect([...container.querySelectorAll("li")].map((li) => li.className)).toEqual(["md-li md-task", "md-li md-task", "md-li"]);
  });

  test("a fence without a language is a block, its lines kept", () => {
    const { container } = render(<Markdown text={"```\nsrc/\n├── a/\n└── b/\n```"} streaming={false} />);
    expect(container.querySelector(".md-code-inline")).toBeNull();
    expect(container.querySelectorAll(".md-code-line")).toHaveLength(3);
  });

  test("a shell block hands its command to the terminal; other blocks and unfinished ones do not", () => {
    const pasted: string[] = [];
    const text = "```bash\nbun test\n```\n\n```ts\nconst a = 1;\n```";
    const { container, getAllByLabelText, rerender } = render(<Markdown text={text} streaming={false} onPaste={(c) => pasted.push(c)} />);
    const run = getAllByLabelText("Paste into terminal");
    expect(run).toHaveLength(1);
    run[0].click();
    expect(pasted).toEqual(["bun test"]);
    rerender(<Markdown text={"```bash\nrm -rf bu"} streaming onPaste={(c) => pasted.push(c)} />);
    expect(container.querySelector('[aria-label="Paste into terminal"]')).toBeNull();
    rerender(<Markdown text={text} streaming={false} />);
    expect(container.querySelector('[aria-label="Paste into terminal"]')).toBeNull();
  });

  test("a fence still streaming stays plain, not re-coloured on every delta", async () => {
    const { container } = render(<Markdown text={"Code:\n```rust\nfn main() {"} streaming={true} />);
    // The grammar is loaded and the highlighter answers — and still no colour.
    await highlight("fn main() {", "rust");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(container.querySelector(".md-code-text")?.textContent).toBe("fn main() {");
    expect(container.querySelector(".md-code-text span")).toBeNull();
  });

  test("a tree the model did not fence keeps its lines", () => {
    const { container } = render(<Markdown text={"src/\n├── a.rs\n└── b.rs"} streaming={false} />);
    expect(container.querySelector(".md-code")).not.toBeNull();
    expect(container.querySelectorAll(".md-code-line")).toHaveLength(3);
  });
  test("a link to a file opens it in the viewer, and a web link still goes to the browser", () => {
    const opened: string[] = [];
    const { getByText } = render(
      <Markdown
        text={"See [mutation](docs/11-mutation-testing.md), [readme](README.md:42) and [site](https://example.com)."}
        streaming={false}
        onOpenFile={(link) => opened.push(link)}
      />,
    );
    getByText("mutation").click();
    getByText("readme").click();
    getByText("site").click();
    expect(opened).toEqual(["docs/11-mutation-testing.md", "README.md:42"]);
    expect(getByText("site").getAttribute("href")).toBe("https://example.com/");
  });

  test("without a handler a file link is plain text, not a blocked one", () => {
    const { container } = render(<Markdown text={"See [notes](docs/notes.md)."} streaming={false} />);
    expect(container.querySelector("a")).toBeNull();
    expect(container.textContent).toBe("See notes.");
  });
});

describe("highlight", () => {
  test("colours for both themes, from the JavaScript engine", async () => {
    const tokens = await highlight("let x = 1;", "ts");
    const styles = tokens?.flat().map((t) => t.htmlStyle ?? {}) ?? [];
    expect(styles.some((s) => s["--shiki-light"] && s["--shiki-dark"])).toBe(true);
  });

  test("the same text asked again is the same answer, not a second tokenizing", async () => {
    const first = highlight("const same = 1;", "ts");
    expect(highlight("const same = 1;", "typescript")).toBe(first);
    expect(highlight("const other = 1;", "ts")).not.toBe(first);
    // The same text in another language is another answer.
    expect(highlight("const same = 1;", "rust")).not.toBe(first);
    expect((await first)?.[0]?.map((t) => t.content).join("")).toBe("const same = 1;");
  });

  test("an unknown language stays plain", async () => {
    expect(await highlight("x", "no-such-lang")).toBeNull();
    expect(await highlight("x", null)).toBeNull();
  });

  test("the tags models write resolve to grammars", () => {
    expect(resolveLanguage("bash")).toBe("shell");
    expect(resolveLanguage(" RS ")).toBe("rust");
    expect(resolveLanguage("tsx")).toBe("tsx");
  });
});

describe("a mermaid block", () => {
  const fence = "```mermaid\ngraph TD\n  A --> B\n```";

  const shown = (container: HTMLElement) => decodeURIComponent(container.querySelector<HTMLImageElement>(".md-diagram img")?.src ?? "");

  test("is drawn once closed, as an image, and shows its code on request", async () => {
    drawing = async () => '<svg data-drawn="yes"></svg>';
    const { container, getByTitle } = render(<Markdown text={fence} streaming={false} />);
    await waitFor(() => expect(shown(container)).toContain('data-drawn="yes"'));
    expect(container.querySelector(".md-diagram svg")).toBeNull();
    expect(container.querySelector(".md-code-line")).toBeNull();

    fireEvent.click(getByTitle("Show code"));
    expect(container.querySelector(".md-diagram")).toBeNull();
    expect(container.textContent).toContain("A --> B");
    fireEvent.click(getByTitle("Show diagram"));
    expect(shown(container)).toContain('data-drawn="yes"');
  });

  test("opens larger the whole window over, on the theme's background", async () => {
    drawing = async () => '<svg data-drawn="big"></svg>';
    const { container, getByTitle, getByRole, queryByRole } = render(<Markdown text={fence} streaming={false} />);
    await waitFor(() => expect(shown(container)).toContain("big"));
    fireEvent.click(getByTitle("Open larger"));
    const dialog = getByRole("dialog", { name: "Diagram" });
    expect(decodeURIComponent(dialog.querySelector("img")?.getAttribute("src") ?? "")).toContain("big");
    expect(dialog.querySelector(".diagram-view.themed")).toBeTruthy();
    fireEvent.keyDown(document, { code: "Escape", key: "Escape" });
    expect(queryByRole("dialog")).toBeNull();
  });

  test("half written, it stays code and Mermaid is not asked", () => {
    drawn.length = 0;
    const { container } = render(<Markdown text={"```mermaid\ngraph TD\n  A -->"} streaming={true} />);
    expect(container.querySelector(".md-diagram")).toBeNull();
    expect(drawn).toEqual([]);
  });

  test("one Mermaid cannot read stays code, and says why", async () => {
    drawing = async () => {
      throw new Error("Parse error on line 2");
    };
    const { container, queryByTitle } = render(<Markdown text={fence} streaming={false} />);
    await waitFor(() => expect(container.querySelector(".md-diagram-error")?.textContent).toContain("Parse error on line 2"));
    expect(container.textContent).toContain("A --> B");
    expect(queryByTitle("Show code")).toBeNull();
  });

  test("is drawn again when the theme changes, to take its colours", async () => {
    drawing = async () => "<svg></svg>";
    document.documentElement.dataset.theme = "ember";
    drawn.length = 0;
    render(<Markdown text={fence} streaming={false} />);
    await waitFor(() => expect(drawn).toHaveLength(1));
    // Both dark: the scheme stays, the colours do not.
    document.documentElement.dataset.theme = "basalt";
    await waitFor(() => expect(drawn).toHaveLength(2));
  });

  test("other languages are never drawn", async () => {
    drawn.length = 0;
    const { container } = render(<Markdown text={"```rust\nfn main() {}\n```"} streaming={false} />);
    await waitFor(() => expect(container.querySelector(".md-code-line")).toBeTruthy());
    expect(drawn).toEqual([]);
  });
});

describe("a drawn diagram's colours", () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" style="--_bg:var(--pele-bg,#fff);color:var(--_fg)"><g/></svg>';

  test("are the theme's, written on the SVG an image of it has alone", () => {
    const out = themed(svg, [
      ["bg", "#232326"],
      ["font", '"SF Pro Text", sans-serif'],
    ]);
    const root = new DOMParser().parseFromString(out, "image/svg+xml").documentElement;
    const style = root.getAttribute("style") ?? "";
    expect(style).toStartWith('--pele-bg:#232326;--pele-font:"SF Pro Text", sans-serif;');
    expect(style).toContain("--_bg:var(--pele-bg,#fff)");
  });

  test("one the theme leaves empty keeps Pele's own", () => {
    expect(themed(svg, [["bg", ""]])).not.toContain("--pele-bg:");
  });

  test("what is not an SVG is left as it came", () => {
    expect(themed("<html/>", [["bg", "#000"]])).toBe("<html/>");
  });
});

describe("a document's pictures (docs/91)", () => {
  const img = (text: string, baseDir?: string) => {
    const { container } = render(
      <Markdown
        text={text}
        streaming={false}
        baseDir={baseDir}
        assetUrl={baseDir ? (path: string) => `asset://localhost/${encodeURIComponent(path)}` : undefined}
      />,
    );
    return container;
  };

  test("a relative src with a base folder loads through the asset protocol", () => {
    const c = img("![logo](docs/logo.svg)", "/repo/project");
    const src = c.querySelector("img")?.getAttribute("src") ?? "";
    expect(src).toMatch(/^(asset:\/\/localhost\/|http:\/\/asset\.localhost\/)/);
    expect(src).toContain(encodeURIComponent("/repo/project/docs/logo.svg"));
  });

  test("an escape above the folder is a placeholder, not a request", () => {
    const c = img("![x](../secret.png)", "/repo/project");
    expect(c.querySelector("img")).toBeNull();
    expect(c.querySelector(".md-img-missing")?.textContent).toContain("x");
  });

  test("a root-relative src has no base in the window and is a placeholder", () => {
    const c = img("![x](/etc/passwd)", "/repo/project");
    expect(c.querySelector("img")).toBeNull();
    expect(c.querySelector(".md-img-missing")).toBeTruthy();
  });

  test("a raw asset: src is never honoured, with a base folder or without", () => {
    const withBase = img("![x](asset://localhost/etc/passwd)", "/repo/project");
    expect(withBase.querySelector("img")).toBeNull();
    expect(withBase.querySelector(".md-img-missing")).toBeTruthy();
    // Without a base folder the default sanitize strips the scheme before any
    // component sees it: Streamdown's own indicator, and no request either way.
    const without = img("![x](asset://localhost/etc/passwd)");
    expect(without.querySelector("img")).toBeNull();
  });

  test("an outside src stays as written — the CSP refuses it, the placeholder explains", () => {
    const c = img("![badge](https://img.shields.io/badge.png)", "/repo/project");
    expect(c.querySelector("img")?.getAttribute("src")).toBe("https://img.shields.io/badge.png");
  });

  test("a data: src stays as written", () => {
    const c = img("![p](data:image/png;base64,AAAA)", "/repo/project");
    expect(c.querySelector("img")?.getAttribute("src")).toBe("data:image/png;base64,AAAA");
  });

  test("without a base folder a relative src never loads — Streamdown blocks it", () => {
    const c = img("![logo](docs/logo.svg)");
    expect(c.querySelector("img")).toBeNull();
  });

  test("a reference-style picture loads, and its definition stays a file link", () => {
    const c = img("![logo][ref]\n\n[the docs][ref]\n\n[ref]: docs/logo.svg", "/repo/project");
    const src = c.querySelector("img")?.getAttribute("src") ?? "";
    expect(src).toContain(encodeURIComponent("/repo/project/docs/logo.svg"));
    // The definition was not turned into an asset URL: the link stays a file
    // link, which the viewer (no folder open) draws as plain text.
    expect(c.querySelector("a")).toBeNull();
    expect(c.textContent).toContain("the docs");
  });

  test("a raw <img> with a relative src loads too", () => {
    const c = img('<img src="docs/logo.svg" alt="logo">', "/repo/project");
    const src = c.querySelector("img")?.getAttribute("src") ?? "";
    expect(src).toContain(encodeURIComponent("/repo/project/docs/logo.svg"));
  });
});

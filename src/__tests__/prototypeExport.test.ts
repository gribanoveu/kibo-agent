import { afterEach, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { play } from "../../src-tauri/src/infra/prototype_export/player.js";

const shell = await Bun.file(import.meta.dir + "/../../src-tauri/src/infra/prototype_export/player.html").text();
let host: Window;

afterEach(() => host?.close());

function openPlayer(kind: string, count = 3) {
  host = new Window({ settings: { enableIframePageLoading: true } });
  const doc = host.document;
  doc.write(shell);
  const frames = ["one", "two", "three"].slice(0, count).map((id, i) => ({
    id, title: id, statusBar: i === 0 ? "light" : "dark",
  }));
  const main = doc.querySelector("main")!;
  Object.defineProperties(main, { clientWidth: { value: 800 }, clientHeight: { value: 450 } });
  play(host, { kind, frames, size: [400, 225], document: "<body>Screen</body></html>" });
  const current = () => doc.querySelector("iframe")!;
  const button = (id: string) => doc.querySelector<HTMLButtonElement>("#" + id)!;
  const say = (data: unknown, source = current().contentWindow) =>
    host.dispatchEvent(new host.MessageEvent("message", { data, source }));
  const key = (key: string, extra = {}) => host.dispatchEvent(new host.KeyboardEvent("keydown", {
    key, cancelable: true, ...extra,
  }));
  return { doc, current, button, say, key };
}

test("canvas export keeps screen history and only trusts the current sandbox", () => {
  const { doc, current, button, say, key } = openPlayer("mobile");
  const original = current().contentWindow;
  expect(!!original).toBe(true);
  expect(current().getAttribute("sandbox")).toBe("allow-scripts allow-modals allow-forms");
  expect(current().srcdoc).toContain('data-entry="kibo/frames/one.jsx"');
  expect(current().srcdoc).toContain("<body>Screen</body>");
  expect(button("stage").style.transform).toContain("scale(1)");
  expect(button("status").hidden).toBe(false);
  expect(button("status").style.color).toBe("white");
  expect(button("prev").disabled).toBe(true);
  expect(button("next").hidden).toBe(true);
  say({ kibo: "slide-key", key: " " });
  key("ArrowRight");
  say({ kibo: "goto", id: "missing" });
  say({ kibo: "goto", id: "one" });
  expect(current().title).toBe("one");
  say({ kibo: "page-error", message: "<b>failure</b>" });
  expect(doc.querySelector("aside")?.textContent).toBe("<b>failure</b>");
  expect(doc.querySelector("aside b") === null).toBe(true);
  say({ kibo: "goto", id: "three" });
  expect(doc.querySelector("aside")?.hidden).toBe(true);
  expect(doc.querySelectorAll("iframe").length).toBe(1);
  expect(button("status").style.color).toBe("");
  expect(current().title).toBe("three");
  say({ kibo: "goto", id: "one" }, original);
  expect(current().title).toBe("three");
  say({ kibo: "goto", id: "two" });
  expect(current().title).toBe("two");
  button("prev").click();
  expect(current().title).toBe("three");
  button("prev").click();
  expect(current().title).toBe("one");
  expect(button("prev").disabled).toBe(true);
});

test("canvas export plays a deck in order with buttons and keys, including forwarded keys", () => {
  const { current, button, key, say } = openPlayer("deck");
  expect(button("stage").style.transform).toContain("scale(2)");
  expect(button("status").hidden).toBe(true);
  expect(button("count").textContent).toBe("1 / 3");
  expect(button("prev").disabled).toBe(true);
  say({ kibo: "goto", id: "three" });
  key("ArrowLeft");
  key("ArrowRight", { ctrlKey: true });
  key(" ", { shiftKey: true });
  expect(current().title).toBe("one");
  button("next").click();
  expect(current().title).toBe("two");
  key("ArrowRight");
  expect(button("next").disabled).toBe(true);
  expect(button("count").textContent).toBe("3 / 3");
  say({ kibo: "slide-key", key: " " });
  expect(current().title).toBe("three");
  key("ArrowLeft");
  expect(current().title).toBe("two");
  button("prev").click();
  expect(current().title).toBe("one");
  key(" ");
  expect(current().title).toBe("two");
  say({ kibo: "slide-key", key: "ArrowLeft" });
  expect(current().title).toBe("one");
});

test("canvas export of one web page hides navigation", () => {
  const { current, doc, button } = openPlayer("web", 1);
  expect(doc.querySelector("nav")?.hidden).toBe(true);
  expect(button("status").hidden).toBe(true);
  expect(current().title).toBe("one");
});

test("canvas export can leave full screen from within a slide and report refusal", async () => {
  const { doc, button, say } = openPlayer("deck");
  let active: Element | null = null;
  Object.defineProperty(doc, "fullscreenElement", { get: () => active });
  doc.documentElement.requestFullscreen = async () => { active = doc.documentElement; };
  doc.exitFullscreen = async () => { active = null; };
  await button("full").onclick!();
  expect(active === doc.documentElement).toBe(true);
  say({ kibo: "frame-escape" });
  expect(active === null).toBe(true);
  doc.documentElement.requestFullscreen = async () => { throw new Error("blocked"); };
  await button("full").onclick!();
  expect(doc.querySelector("aside")?.textContent).toContain("blocked");
});

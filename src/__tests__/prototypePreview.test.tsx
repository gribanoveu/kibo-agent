import { afterAll, describe, expect, mock, test } from "bun:test";
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { CHAT_MIN, PANEL_LIMITS, usePanelSizes } from "../hooks/window/usePanelSizes";
import { acceptOutcome, emptyTurn, restoredTurn, type Block } from "../lib/chatTurnReducer";

// A Prototype chat's Preview panel (docs/31-prototype-role.md, P-5): what was
// presented is read off the transcript, and the panel follows the turn.

const canvasCalls: unknown[] = [];
let canvasReply: unknown = null;
let failDrop = false;
const revealed: string[] = [];
const exported: unknown[] = [];
let exportFails = false;
// What `prototype_assets` answers, and the calls that change the folder's pictures.
let listed: unknown = null;
const assetCalls: { command: string; args: unknown }[] = [];
const picture = { mediaType: "image/png", data: "PNG", width: 2, height: 2 };
mock.module("@tauri-apps/api/core", () => ({
  invoke: (command: string, args: { chatId: string }) => {
    if (command === "prototype_canvas" || command === "prototype_layout_save") canvasCalls.push({ command, args });
    if (command === "prototype_layout_save" && failDrop) return Promise.reject("disk full");
    if (command === "prototype_canvas") return Promise.resolve(canvasReply);
    if (command === "prototype_assets") {
      assetCalls.push({ command, args });
      return Promise.resolve(listed);
    }
    if (command === "image_prepare_file") return Promise.resolve(picture);
    if (command === "prototype_asset_add" || command === "prototype_asset_remove") assetCalls.push({ command, args });
    if (command === "prototype_reveal") revealed.push(args.chatId);
    if (command === "prototype_export") {
      if (exportFails) return Promise.reject("no space left");
      exported.push(args);
    }
    return Promise.resolve(null);
  },
}));
// The save dialog answers with this; `null` is a cancel. The file picker with `picked`.
let savePath: string | null = null;
let picked: string[] | null = null;
const saveAsked: unknown[] = [];
mock.module("@tauri-apps/plugin-dialog", () => ({
  open: () => Promise.resolve(picked),
  save: (options: unknown) => {
    saveAsked.push(options);
    return Promise.resolve(savePath);
  },
}));
(window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
afterAll(() => {
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});

const { canvasDiscussions, canvasPoint, prototypeCanvas, savePrototypeLayout, assetsNote, edits, pageUrl, pointedOf, pointNote, presentedOf, restoreNote, sizeLabel, versionsOf } = await import("../lib/pages/artifacts/prototype");
const { usePrototypePreview } = await import("../hooks/pages/artifacts/usePrototypePreview");
const { PrototypePreview } = await import("../components/pages/artifacts/PrototypePreview");
const { Transcript } = await import("../components/chat/thread/ChatPanel");

type Tool = Extract<Block, { kind: "tool" }>;

const tool = (id: string, name: string, over: Partial<Tool> = {}): Tool => ({
  kind: "tool",
  id,
  round: 1,
  name,
  arguments: "{}",
  status: "done",
  output: "",
  ...over,
});

const presented = (id: string, version: number, path = "index.html", title = "Coffee shop") =>
  tool(id, "present", { result: { result: "presented", path, title, version } });

const edit = (id: string) => tool(id, "editFile");

describe("what was presented is the transcript's", () => {
  test("a settled present is a version; a refused one or another call is not", () => {
    expect(presentedOf(presented("a", 2))).toEqual({ version: 2, path: "index.html", title: "Coffee shop" });
    expect(presentedOf(tool("b", "present", { status: "failed" }))).toBeNull();
    expect(presentedOf(tool("c", "writeFile", { result: { result: "presented", version: 1, path: "x" } }))).toBeNull();
    const blocks: Block[] = [presented("a", 1), edit("e1"), presented("b", 2, "deck.html", "Deck")];
    expect(versionsOf(blocks).map((v) => v.version)).toEqual([1, 2]);
  });

  /// The backend answers an unchanged folder with the version it already is.
  test("a page presented again unchanged is one version, named as it was last", () => {
    const blocks: Block[] = [presented("a", 1), presented("b", 2), presented("c", 2, "index.html", "Coffee shop, final")];
    expect(versionsOf(blocks)).toEqual([
      { version: 1, path: "index.html", title: "Coffee shop" },
      { version: 2, path: "index.html", title: "Coffee shop, final" },
    ]);
  });

  test("only finished changes to the folder count as edits", () => {
    expect(
      edits([edit("a"), tool("b", "writeFile"), tool("c", "delete"), tool("d", "readFile"), edit("e"), tool("f", "editFile", { status: "running" })]),
    ).toBe(4);
  });

  test("a page's address is the platform's, its path segments encoded", () => {
    expect(pageUrl("c1", null, "my page.html", false)).toBe("artifact://localhost/c1/files/my%20page.html");
    expect(pageUrl("c1", 3, "pages/index.html", true)).toBe("http://artifact.localhost/c1/versions/3/pages/index.html");
  });
});

describe("an element pointed at", () => {
  const picked = { kibo: "picked", selector: " main > h1 ", html: "<h1>Coffee</h1>", text: " Coffee " };

  test("is taken from the pointer's message alone, checked and cut to size", () => {
    expect(pointedOf(picked, "index.html")).toEqual({ page: "index.html", selector: "main > h1", html: "<h1>Coffee</h1>", text: "Coffee" });
    expect(pointedOf({ ...picked, kibo: "page-error" }, "index.html")).toBeNull();
    expect(pointedOf({ ...picked, html: 1 }, "index.html")).toBeNull();
    expect(pointedOf({ ...picked, selector: "  " }, "index.html")).toBeNull();
    expect(pointedOf(null, "index.html")).toBeNull();
    const long = pointedOf({ ...picked, html: "x".repeat(900), selector: "s".repeat(400), text: "t".repeat(300) }, "a.html")!;
    expect([long.html.length, long.html.endsWith("…"), long.selector.length, long.text.length]).toEqual([801, true, 300, 200]);
    expect(pointedOf({ ...picked, html: "x".repeat(800) }, "a.html")!.html).toBe("x".repeat(800));
  });

  test("tells the model which element, as drawn, and to change it alone", () => {
    const note = pointNote(pointedOf(picked, "index.html")!);
    expect(note).toStartWith("[The user pointed at an element on the page index.html: `main > h1`.");
    expect(note).toContain("```html\n<h1>Coffee</h1>\n```");
    expect(note).toContain("with editFile — do not write the page again");
  });
});

describe("a restore is a version too", () => {
  const restored = (id: string, from: number, version: number, before: number | null): Block => ({ kind: "restored", id, from, version, before });
  const user = (id: string): Block => ({ kind: "user", id, text: "hi" });

  test("the version put back is listed with the page it was, and the folder before it when it was kept", () => {
    const blocks: Block[] = [presented("p1", 1, "index.html"), presented("p2", 2, "deck.html", "Deck"), restored("r1", 1, 4, 3)];
    expect(versionsOf(blocks).slice(2)).toEqual([
      { version: 3, path: "deck.html", title: "Before restoring version 1" },
      { version: 4, path: "index.html", title: "Version 1, restored" },
    ]);
    expect(versionsOf([presented("p1", 1), restored("r1", 1, 2, null)]).map((v) => v.version)).toEqual([1, 2]);
  });

  test("the model is told of a restore since the user's last message, and of the last one only", () => {
    expect(restoreNote([user("u1"), presented("p1", 1)])).toBeNull();
    expect(restoreNote([user("u1"), restored("r1", 1, 3, null), user("u2")])).toBeNull();
    const note = restoreNote([user("u1"), restored("r1", 1, 3, null), restored("r2", 2, 4, null)]);
    expect(note).toContain("version 2 (now kept as version 4)");
    expect(note).toContain("read them before you edit them");
  });
});

describe("the panel follows the turn", () => {
  const hook = (initial: { chatId: string | null; blocks: Block[] | null; running: boolean }) =>
    renderHook((props: typeof initial) => usePrototypePreview(props.chatId, props.blocks, props.running), { initialProps: initial });

  test("a page presented in the turn under way opens the panel on the folder as it is", () => {
    const { result, rerender } = hook({ chatId: "c1", blocks: [], running: true });
    expect(result.current.open).toBe(false);
    rerender({ chatId: "c1", blocks: [presented("p1", 1)], running: true });
    expect(result.current.open).toBe(true);
    expect(result.current.shown).toBeNull();
    expect(result.current.url).toBe("artifact://localhost/c1/files/index.html");
  });

  test("canvas split starts narrow on agent present and manual reopen, but survives edits and browsing", () => {
    const { result, rerender } = renderHook(({ blocks }: { blocks: Block[] }) => {
      const preview = usePrototypePreview("c", blocks, true);
      const panels = usePanelSizes({}, preview.open ? preview.canvasKey : null);
      return { preview, panels };
    }, { initialProps: { blocks: [] as Block[] } });
    const panels = () => result.current.panels;
    act(() => { panels().resizeChatBy(90); panels().resizeViewerBy(175); });
    const saved = panels().widths;
    expect(saved.chat).toBe(PANEL_LIMITS.chat.initial + 90);
    expect(saved.viewer).toBe(PANEL_LIMITS.viewer.initial + 175);
    const first = presented("p1", 1, ".kibo-frame-menu");
    const next = presented("p2", 2, ".kibo-frame-menu");
    rerender({ blocks: [first] });
    expect(result.current.preview.open).toBe(true);
    expect(panels().widths.chat).toBe(CHAT_MIN);
    act(() => { panels().resizeViewerBy(-125); panels().endResize("viewer", 445); });
    expect(panels().widths.chat).toBe(CHAT_MIN + 125);
    rerender({ blocks: [first, edit("change")] });
    expect(panels().widths.chat).toBe(CHAT_MIN + 125);
    rerender({ blocks: [first, next] });
    expect(panels().widths.chat).toBe(CHAT_MIN);
    act(() => panels().resizeViewerBy(-60));
    act(() => result.current.preview.show(1));
    expect(panels().widths.chat).toBe(CHAT_MIN + 60);
    const chat = document.createElement("main");
    Object.defineProperty(chat, "offsetWidth", { value: CHAT_MIN + 25 });
    panels().chatRef.current = chat;
    act(() => { panels().resizeViewerBy(-10); panels().resizeViewerBy(-10); });
    expect(panels().widths.chat).toBe(CHAT_MIN + 45);
    panels().chatRef.current = null;
    act(() => result.current.preview.close());
    expect(panels().widths).toEqual(saved);
    act(() => result.current.preview.toggle());
    expect(panels().widths.chat).toBe(CHAT_MIN);
    act(() => panels().resizeViewerBy(100));
    expect(panels().widths.chat).toBe(CHAT_MIN);
    rerender({ blocks: [first, next, presented("legacy", 3)] });
    expect(panels().widths).toEqual(saved);
  });

  test("a saved chat opens closed, its versions there to pick", () => {
    const { result, rerender } = hook({ chatId: "c1", blocks: [], running: false });
    // The chat is switched to first; its transcript arrives a render later.
    rerender({ chatId: "c2", blocks: [], running: false });
    rerender({ chatId: "c2", blocks: [presented("p1", 1), presented("p2", 2)], running: false });
    expect(result.current.open).toBe(false);
    expect(result.current.available).toBe(true);
    act(() => result.current.show(1));
    expect(result.current.open).toBe(true);
    expect(result.current.url).toBe("artifact://localhost/c2/versions/1/index.html");
  });

  test("an edit draws the folder again, but not a version kept", () => {
    const { result, rerender } = hook({ chatId: "c1", blocks: [presented("p1", 1)], running: false });
    act(() => result.current.show(null));
    const before = result.current.key;
    rerender({ chatId: "c1", blocks: [presented("p1", 1), edit("e1")], running: false });
    expect(result.current.key).not.toBe(before);

    act(() => result.current.show(1));
    const kept = result.current.key;
    rerender({ chatId: "c1", blocks: [presented("p1", 1), edit("e1"), edit("e2")], running: false });
    expect(result.current.key).toBe(kept);
    act(() => result.current.refresh());
    expect(result.current.key).not.toBe(kept);
  });

  test("expands over the chat until it is closed, toggled shut or another chat opens", () => {
    const { result, rerender } = renderHook(({ chatId }) => usePrototypePreview(chatId, [presented("p1", 1)], false), {
      initialProps: { chatId: "c1" },
    });
    act(() => result.current.show(null));
    act(() => result.current.toggleExpanded());
    expect(result.current.expanded).toBe(true);
    act(() => result.current.close());
    act(() => result.current.show(null));
    expect(result.current.expanded).toBe(false);
    act(() => result.current.toggleExpanded());
    act(() => result.current.toggle());
    act(() => result.current.toggle());
    expect(result.current.expanded).toBe(false);
    act(() => result.current.toggleExpanded());
    rerender({ chatId: "c2" });
    act(() => result.current.show(null));
    expect(result.current.expanded).toBe(false);
  });

  test("another chat closes it; a chat in another role has no panel", () => {
    const { result, rerender } = hook({ chatId: "c1", blocks: [presented("p1", 1)], running: false });
    act(() => result.current.show(null));
    rerender({ chatId: "c2", blocks: [presented("p9", 1)], running: false });
    expect(result.current.open).toBe(false);
    rerender({ chatId: "c2", blocks: null, running: false });
    expect(result.current.available).toBe(false);
  });
});

describe("the panel", () => {
  const panel = (blocks: Block[]) => {
    const { result } = renderHook(() => usePrototypePreview("c1", blocks, false));
    act(() => result.current.show(null));
    return result;
  };

  test("draws the page in a sandboxed frame that may not reach the window", () => {
    const preview = panel([presented("p1", 1)]);
    const { container } = render(<PrototypePreview preview={preview.current} chatId="c1" onNotify={() => {}} />);
    const frame = container.querySelector("iframe")!;
    expect(frame.getAttribute("src")).toBe("artifact://localhost/c1/files/index.html");
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts allow-modals allow-forms");
    expect(frame.getAttribute("allow")).toBe("fullscreen *");
  });

  test("Play puts the page itself over the whole screen and hands it the keys", async () => {
    const preview = panel([presented("p1", 1)]);
    const told: string[] = [];
    const { container } = render(<PrototypePreview preview={preview.current} chatId="c1" onNotify={(m) => told.push(m)} />);
    const frame = container.querySelector("iframe")!;
    const asked: Element[] = [];
    frame.requestFullscreen = function (this: Element) {
      asked.push(this);
      return Promise.resolve();
    };
    let focused = false;
    frame.focus = () => void (focused = true);
    fireEvent.click(screen.getByTitle("Play full screen — Escape to come back"));
    await waitFor(() => expect(focused).toBe(true));
    expect(asked).toEqual([frame]);

    frame.requestFullscreen = () => Promise.reject(new Error("denied"));
    focused = false;
    fireEvent.click(screen.getByTitle("Play full screen — Escape to come back"));
    await waitFor(() => expect(told).toEqual(["Full screen was refused: denied"]));
    expect(focused).toBe(false);
  });

  test("lists the page's own errors, ignores anyone else's, and hands one to the composer", () => {
    const preview = panel([presented("p1", 1)]);
    const asked: string[] = [];
    const shown = { ...preview.current, askFix: (text: string) => asked.push(text) };
    const { container } = render(<PrototypePreview preview={shown} chatId="c1" onNotify={() => {}} />);
    const page = container.querySelector("iframe")!.contentWindow;
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data: { kibo: "page-error", message: "x is not defined" }, source: page }));
      window.dispatchEvent(new MessageEvent("message", { data: { kibo: "page-error", message: "from elsewhere" }, source: window }));
      window.dispatchEvent(new MessageEvent("message", { data: { other: "thing" }, source: page }));
    });
    expect(screen.queryByText("x is not defined")).not.toBeNull();
    expect(screen.queryByText("from elsewhere")).toBeNull();
    fireEvent.click(screen.getByText("Fix"));
    expect(asked).toEqual(["The page shows an error: x is not defined. Fix it."]);
  });

  test("restores the version it shows, and offers nothing to restore on the folder as it is", () => {
    const preview = panel([presented("p1", 1), presented("p2", 2)]);
    const asked: number[] = [];
    const { rerender } = render(<PrototypePreview preview={preview.current} chatId="c1" onNotify={() => {}} onRestore={(v) => asked.push(v)} />);
    expect(screen.queryByText("Restore")).toBeNull();
    act(() => preview.current.show(1));
    rerender(<PrototypePreview preview={preview.current} chatId="c1" onNotify={() => {}} onRestore={(v) => asked.push(v)} />);
    fireEvent.click(screen.getByText("Restore"));
    expect(asked).toEqual([1]);
    // While a turn runs there is no restore to offer.
    rerender(<PrototypePreview preview={preview.current} chatId="c1" onNotify={() => {}} />);
    expect((screen.getByText("Restore").closest("button") as HTMLButtonElement).disabled).toBe(true);
  });

  test("saves the page it shows as one file, where the user picked, and says so", async () => {
    const preview = panel([presented("p1", 1), presented("p2", 2, "deck.html", "Deck")]);
    act(() => preview.current.show(2));
    const told: string[] = [];
    render(<PrototypePreview preview={preview.current} chatId="c1" onNotify={(m) => told.push(m)} />);
    const save = screen.getByTitle("Save as one HTML file, for any browser");

    // A cancel saves nothing.
    await act(async () => fireEvent.click(save));
    expect(saveAsked).toEqual([{ defaultPath: "Deck.html", filters: [{ name: "HTML", extensions: ["html"] }] }]);
    expect(exported).toEqual([]);

    savePath = "/Users/me/Desktop/deck.html";
    await act(async () => fireEvent.click(save));
    expect(exported).toEqual([{ chatId: "c1", version: 2, page: "deck.html", path: "/Users/me/Desktop/deck.html" }]);
    expect(told).toEqual(["Saved to deck.html"]);

    exportFails = true;
    await act(async () => fireEvent.click(save));
    expect(told).toEqual(["Saved to deck.html", "no space left"]);
    exportFails = false;
    savePath = null;
  });

  test("saves the folder as it is when that is what it shows", async () => {
    const preview = panel([presented("p1", 1, "index.html", "Coffee")]);
    render(<PrototypePreview preview={preview.current} chatId="c1" onNotify={() => {}} />);
    savePath = "/tmp/now.html";
    exported.length = 0;
    await act(async () => fireEvent.click(screen.getByTitle("Save as one HTML file, for any browser")));
    expect(exported).toEqual([{ chatId: "c1", version: null, page: "index.html", path: "/tmp/now.html" }]);
    savePath = null;
  });

  test("with no page left to show — a rewind took them all — it is not expanded", () => {
    const { result, rerender } = renderHook(({ blocks }) => usePrototypePreview("c1", blocks, false), {
      initialProps: { blocks: [presented("p1", 1)] as Block[] },
    });
    act(() => result.current.show(null));
    act(() => result.current.toggleExpanded());
    expect(result.current.expanded).toBe(true);
    rerender({ blocks: [] });
    expect(result.current.expanded).toBe(false);
  });

  test("its expand button says which way it goes", () => {
    const preview = panel([presented("p1", 1)]);
    const { rerender } = render(<PrototypePreview preview={preview.current} chatId="c1" onNotify={() => {}} />);
    fireEvent.click(screen.getByTitle("Expand over the chat"));
    rerender(<PrototypePreview preview={preview.current} chatId="c1" onNotify={() => {}} />);
    expect(screen.getByTitle("Back beside the chat").getAttribute("aria-pressed")).toBe("true");
  });

  test("points at an element only when asked, on the folder as it is, and hands it over", () => {
    const preview = panel([presented("p1", 1), presented("p2", 2)]);
    const pointed: unknown[] = [];
    const shown = { ...preview.current, point: (p: unknown) => pointed.push(p) };
    const { container, rerender } = render(<PrototypePreview preview={shown} chatId="c1" onNotify={() => {}} />);
    const page = container.querySelector("iframe")!.contentWindow!;
    const asked: unknown[] = [];
    page.postMessage = ((data: unknown) => asked.push(data)) as typeof page.postMessage;
    const say = (data: unknown) => act(() => window.dispatchEvent(new MessageEvent("message", { data, source: page })));
    const pick = { kibo: "picked", selector: "main > h1", html: "<h1>Hi</h1>", text: "Hi" };

    // Not asked: the page cannot put an element in the message box by itself.
    say(pick);
    expect(pointed).toEqual([]);

    fireEvent.click(screen.getByTitle("Point at an element to ask for a change to it alone"));
    expect(asked).toEqual([{ kibo: "pick" }]);
    expect(screen.getByTitle("Stop pointing (Escape on the page)").getAttribute("aria-pressed")).toBe("true");
    // Another window's word is not the page's.
    act(() => window.dispatchEvent(new MessageEvent("message", { data: pick, source: window })));
    expect(pointed).toEqual([]);
    say(pick);
    expect(pointed).toEqual([{ page: "index.html", selector: "main > h1", html: "<h1>Hi</h1>", text: "Hi" }]);
    // One pick per ask.
    say(pick);
    expect(pointed.length).toBe(1);

    // Asked again and stopped from the panel, or from the page.
    fireEvent.click(screen.getByTitle("Point at an element to ask for a change to it alone"));
    fireEvent.click(screen.getByTitle("Stop pointing (Escape on the page)"));
    expect(asked.at(-1)).toEqual({ kibo: "pick-stop" });
    fireEvent.click(screen.getByTitle("Point at an element to ask for a change to it alone"));
    say({ kibo: "pick-cancelled" });
    expect(screen.getByTitle("Point at an element to ask for a change to it alone").getAttribute("aria-pressed")).toBe("false");

    // A kept version is not pointed at: the folder may no longer have its elements.
    act(() => preview.current.show(1));
    rerender(<PrototypePreview preview={preview.current} chatId="c1" onNotify={() => {}} />);
    expect(screen.queryByTitle("Point at an element to ask for a change to it alone")).toBeNull();
  });

  test("another chat drops the element pointed at", () => {
    const { result, rerender } = renderHook(({ chatId }) => usePrototypePreview(chatId, [presented("p1", 1)], false), {
      initialProps: { chatId: "c1" },
    });
    act(() => result.current.point({ page: "index.html", selector: "h1", html: "<h1/>", text: "" }));
    expect(result.current.pointed[0]?.selector).toBe("h1");
    rerender({ chatId: "c2" });
    expect(result.current.pointed).toEqual([]);
  });

  test("shows the chat's folder when asked", () => {
    const preview = panel([presented("p1", 1)]);
    render(<PrototypePreview preview={preview.current} chatId="c1" onNotify={() => {}} />);
    fireEvent.click(screen.getByTitle("Show the chat's folder"));
    expect(revealed).toEqual(["c1"]);
  });
});

describe("a restore in the transcript", () => {
  test("says which version came back and what it is now, and opens it", () => {
    const opened: number[] = [];
    const turn = { ...emptyTurn(), status: "done" as const, blocks: [presented("p1", 1), { kind: "restored", id: "r1", from: 1, version: 3, before: 2 } as Block] };
    render(<Transcript turn={turn} onDecide={() => {}} onOpenVersion={(v) => opened.push(v)} />);
    expect(screen.getByText("Restored version 1")).not.toBeNull();
    expect(screen.getByText("now version 3 · the folder before it kept as version 2")).not.toBeNull();
    fireEvent.click(screen.getAllByText("Open")[1]);
    expect(opened).toEqual([3]);
  });
});

describe("a presented page in the transcript", () => {
  test("stands on its own card, and its button opens that version", () => {
    const opened: number[] = [];
    const turn = { ...emptyTurn(), status: "done" as const, blocks: [edit("e1"), presented("p1", 2), edit("e2")] };
    render(<Transcript turn={turn} onDecide={() => {}} onOpenVersion={(v) => opened.push(v)} />);
    expect(screen.getByText("Coffee shop")).not.toBeNull();
    expect(screen.getByText("version 2 · index.html")).not.toBeNull();
    fireEvent.click(screen.getByText("Open"));
    expect(opened).toEqual([2]);
  });
  test("a message about an element shows its selector above the words typed, not the HTML sent", () => {
    const user: Block = { kind: "user", id: "u1", text: "make it bigger", sent: "make it bigger\n\n[… <h1>Coffee</h1> …]", element: "main > h1" };
    const turn = { ...emptyTurn(), status: "done" as const, blocks: [user] };
    const { container } = render(<Transcript turn={turn} onDecide={() => {}} />);
    expect(container.querySelector(".bubble-element code")?.textContent).toBe("main > h1");
    expect(container.querySelector(".bubble")?.textContent).toBe("make it bigger");
  });
});

describe("the user's pictures", () => {
  const logo = { name: "logo.png", bytes: 3, width: 512, height: 128 };
  const note = { name: "notes.txt", bytes: 2048, width: null, height: null };
  const folder = { assets: [logo, note], folderBytes: 1536, limitBytes: 5 * 1024 * 1024 };

  test("the model is told their paths and sizes; sizes read as kilobytes or megabytes", () => {
    expect(assetsNote([])).toBeNull();
    expect(assetsNote([logo])).toBe("[Attached picture, now in your folder: `assets/logo.png` (512×128).]");
    expect(assetsNote([logo, note])).toBe("[Attached pictures, now in your folder: `assets/logo.png` (512×128), `assets/notes.txt`.]");
    expect([0, 10, 1536, 5 * 1024 * 1024, 1.25 * 1024 * 1024, 1023 * 1024 * 1024, 1024 ** 3, 245.5 * 1024 ** 3].map(sizeLabel)).toEqual([
      "0 KB",
      "1 KB",
      "2 KB",
      "5 MB",
      "1.3 MB",
      "1023 MB",
      "1 GB",
      "245.5 GB",
    ]);
  });

  test("open the panel before there is a page, on its drawer; another chat closes the drawer", async () => {
    listed = folder;
    const { result, rerender } = renderHook((p: { chatId: string }) => usePrototypePreview(p.chatId, [], false), { initialProps: { chatId: "c1" } });
    await waitFor(() => expect(result.current.assets).toEqual(folder));
    expect(result.current.available).toBe(true);
    expect(result.current.open).toBe(false);
    act(() => result.current.showAssets());
    expect(result.current.open && result.current.assetsOpen).toBe(true);
    expect(result.current.url).toBeNull();
    rerender({ chatId: "c2" });
    expect(result.current.assetsOpen || result.current.open).toBe(false);
    listed = null;
  });

  test("a chat with no folder of pictures, or in another role, asks for none", async () => {
    assetCalls.length = 0;
    listed = { assets: [], folderBytes: 0, limitBytes: 1 };
    const none = renderHook(() => usePrototypePreview("c1", null, false));
    const fresh = renderHook(() => usePrototypePreview(null, [], false));
    await waitFor(() => expect(none.result.current.assets).toBeNull());
    expect(fresh.result.current.available).toBe(false);
    expect(assetCalls).toEqual([]);
    listed = null;
  });

  test("the drawer is closed until asked; open, it shows them and adds, names and deletes", async () => {
    listed = folder;
    const { result } = renderHook(() => usePrototypePreview("c1", [presented("p1", 1)], false));
    await waitFor(() => expect(result.current.assets).toEqual(folder));
    const asked: string[] = [];
    const draw = () => <PrototypePreview preview={{ ...result.current, askFix: (text: string) => asked.push(text) }} chatId="c1" onNotify={() => {}} />;
    const { container, rerender } = render(draw());
    expect(container.querySelector(".prototype-assets-grid")).toBeNull();
    expect(screen.getByText("2 · 2 KB of 5 MB")).not.toBeNull();

    fireEvent.click(screen.getByText("Assets"));
    rerender(draw());
    const images = [...container.querySelectorAll(".prototype-assets-thumb img")].map((img) => img.getAttribute("src"));
    expect(images).toEqual(["artifact://localhost/c1/files/assets/logo.png?3"]);
    expect(screen.getByText("512×128")).not.toBeNull();
    expect(screen.getByText("2 KB"), "a file not a picture by its size").not.toBeNull();

    fireEvent.click(screen.getAllByTitle("Put its name in the message")[0]);
    expect(asked).toEqual(["`assets/logo.png`"]);

    assetCalls.length = 0;
    await act(async () => fireEvent.click(screen.getAllByTitle(/^Delete from the folder/)[0]));
    expect(assetCalls[0]).toEqual({ command: "prototype_asset_remove", args: { chatId: "c1", name: "logo.png" } });

    assetCalls.length = 0;
    picked = ["/Users/me/Our Logo.png"];
    await act(async () => fireEvent.click(screen.getByTitle("Add pictures to the chat's folder")));
    await waitFor(() => expect(assetCalls.some((c) => c.command === "prototype_asset_add")).toBe(true));
    expect(assetCalls.find((c) => c.command === "prototype_asset_add")?.args).toEqual({ chatId: "c1", name: "Our Logo.png", image: picture });
    picked = null;
    listed = null;
  });
});

/// A row of a Prototype chat is memoised by its props: a `show` rebuilt on every
/// render would walk all of them on each delta (`docs/70-chat-thread-performance.md`, TP-1).
test("show keeps the identity the rows are compared by", () => {
  const blocks = [presented("p1", 1)];
  const { result, rerender } = renderHook(({ shown }) => usePrototypePreview("c1", blocks, shown), { initialProps: { shown: false } });
  const first = result.current.show;
  rerender({ shown: true });
  expect(result.current.show).toBe(first);
});

test("canvas reads the working copy or the historical page and saves chat-wide positions", async () => {
  const page = { path: "old.html", title: "Old" };
  const layout = { menu: { x: -40.5, y: 120 } };
  await prototypeCanvas("chat");
  await prototypeCanvas("chat", 3, page);
  await prototypeCanvas("chat", null, page);
  await savePrototypeLayout("chat", layout);
  expect(canvasCalls).toEqual([
    { command: "prototype_canvas", args: { chatId: "chat", version: null, legacy: null } },
    { command: "prototype_canvas", args: { chatId: "chat", version: 3, legacy: page } },
    { command: "prototype_canvas", args: { chatId: "chat", version: null, legacy: page } },
    { command: "prototype_layout_save", args: { chatId: "chat", layout } },
  ]);
  const result = { result: "presented", version: 4, title: "Site", path: ".kibo-frame-menu", focus: "menu" };
  expect(presentedOf(tool("id", "present", { status: "done", result }))?.focus).toBe("menu");
});

describe("prototype canvas", () => {
  const page = presented("p", 1, ".kibo-frame-home");
  const frames = ["home", "menu"].map((id, i) => ({
    id, title: id, path: ".kibo-frame-" + id, position: { x: 430 * i, y: 0 },
    modules: ["frames/" + id + ".jsx"], revision: "1", statusBar: "light",
  }));
  const mobile = { kind: "mobile", frames, edges: [], errors: [] };
  const Panel = ({ blocks }: { blocks: Block[] }) => {
    const preview = usePrototypePreview("c", blocks, true);
    return <PrototypePreview preview={preview} chatId="c" onNotify={() => {}} />;
  };

  const shared = "components/nav.jsx";
  const annotated = { ...mobile, kind: "mobile" as const, frames: frames.map(frame => ({
    ...frame, modules: [...frame.modules, shared], statusBar: "light" as const,
  })) };
  const pick = { kibo: "picked", selector: "#buy", html: "<button>Buy</button>", text: "Buy", source: shared + ":12:5", x: 50, y: 80 };

  test("canvas comments use the working copy from the latest card and a trusted snapshot on older cards", async () => {
    canvasReply = annotated;
    const blocks = [page, presented("next", 2, ".kibo-frame-menu")];
    const { result } = renderHook(() => usePrototypePreview("c", blocks, false));
    act(() => result.current.openCard(1));
    expect(result.current.shown).toBe(1);
    const panel = () => <PrototypePreview preview={result.current} chatId="c" onNotify={() => {}} />;
    const { container, rerender } = render(panel());
    const home = await screen.findByTitle("home") as HTMLIFrameElement;
    const cover = () => home.parentElement!.querySelector(".canvas-cover");
    fireEvent.click(cover()!);
    expect(cover()).toBeTruthy();
    fireEvent.doubleClick(cover()!);
    expect(cover()).toBeNull();
    fireEvent.click(container.querySelector(".canvas-pointer")!);
    fireEvent(window, new MessageEvent("message", { source: home.contentWindow, data: { ...pick, version: 99 } }));
    const editor = container.querySelector("input")!;
    fireEvent.change(editor, { target: { value: "New price" } });
    fireEvent.keyDown(editor, { code: "Enter" });
    const [point] = result.current.pointed;
    expect(point.version).toBe(1);
    expect(pointNote(point)).toContain("saved version 1");
    expect(pointNote(point)).toContain("only to the working version");
    rerender(panel());
    expect(container.querySelector(".canvas-notes")).toBeTruthy();
    act(() => result.current.openCard(2));
    expect(result.current.shown).toBeNull();
    rerender(panel());
    await screen.findByTitle("home");
    expect(container.querySelector(".canvas-notes")).toBeNull();
    act(() => result.current.show(2));
    expect(result.current.shown).toBe(2);
  });

  test("canvas comments link only a completed final answer after reloading the saved blocks", () => {
    const pin = { number: 1, frame: "home", selector: "#buy", comment: "Edit" };
    const user: Block = { kind: "user", id: "a", text: "", canvasComments: [pin] };
    const message: Block = { kind: "message", id: "b", round: 1, text: "Checking" };
    const state = { ...emptyTurn(), blocks: [user, message] };
    const value = { text: "Checking", truncated: false, todos: [], history: [] };
    const reply = (turn: { blocks: Block[] }) =>
      canvasDiscussions(restoredTurn(JSON.parse(JSON.stringify(turn.blocks))).blocks, false)[0].reply;
    expect(reply(acceptOutcome(state, { status: "done", value }))).toBe("Checking");
    expect(reply(acceptOutcome(state, { status: "cancelled", value }))).toBeUndefined();
    expect(reply(acceptOutcome(state, { status: "done", value: { ...value, limitReached: 3 } }))).toBeUndefined();
    expect(reply(acceptOutcome({ ...state, blocks: [user, message, tool("t", "editFile")] }, { status: "done", value }))).toBeUndefined();
    expect(reply({ blocks: [user, message, { kind: "notice", id: "f", text: "", code: "ui.chat.turn_failed" }] })).toBeUndefined();
  });

  test("canvas comments only show real replies from the same turn and distinguish shared answers", () => {
    const pin = { number: 1, frame: "home", selector: "#buy", comment: "Edit" };
    const user: Block = { kind: "user", id: "a", text: "", canvasReplyId: "b", canvasComments: [pin, { ...pin, number: 2 }] };
    const answer: Block = { kind: "message", id: "b", round: 1, text: "#2 — Blue\n#1: Larger" };
    const later: Block = { kind: "user", id: "c", text: "Next" };
    expect(canvasDiscussions([user, answer, later], true).map(n => n.reply)).toEqual(["Larger", "Blue"]);
    const wake: Block = { kind: "notice", id: "wake", code: "ui.chat.wokenProcess", text: "" };
    expect(canvasDiscussions([user, answer, wake, { ...answer, text: "Other" }], false)[0].reply).toBe("Larger");
    expect(canvasDiscussions([user, later, answer], false)[0].reply).toBeUndefined();
    expect(canvasDiscussions([user, answer], true)[0]).toMatchObject({ status: "running", reply: undefined });
    expect(canvasDiscussions([user, { ...answer, text: "Both done" }], false)[1]).toMatchObject({ shared: true, reply: "Both done" });
    expect(canvasDiscussions([user, { ...answer, text: "#1 — Done" }], false)[1].reply).toBeUndefined();
  });

  test("canvas comments open from a trusted pin or the list without entering the frame", async () => {
    canvasReply = annotated;
    const pin = { number: 1, frame: "home", selector: "#buy", comment: "Edit" };
    const blocks: Block[] = [page, { kind: "user", id: "a", text: "", canvasReplyId: "b", canvasComments: [pin] },
      { kind: "message", id: "b", round: 1, text: "Done" }];
    const { result } = renderHook(() => usePrototypePreview("c", blocks, false));
    const { container } = render(<PrototypePreview preview={result.current} chatId="c" onNotify={() => {}} />);
    const home = await screen.findByTitle("home") as HTMLIFrameElement;
    const locate = (source: Window, x: number) => fireEvent(window, new MessageEvent("message", {
      source, data: { kibo: "marker-positions", items: [{ number: 1, x, y: 30 }] },
    }));
    locate(window, 20);
    expect(container.querySelector(".canvas-pin")).toBeNull();
    locate(home.contentWindow!, Infinity);
    expect(container.querySelector(".canvas-pin")).toBeNull();
    locate(home.contentWindow!, 20);
    const badge = container.querySelector<HTMLElement>(".canvas-pin")!;
    expect(badge.style.left).toBe("20px");
    fireEvent.click(badge);
    expect(screen.getByText("Done")).toBeTruthy();
    expect(screen.getByText("Edit")).toBeTruthy();
    expect(container.querySelectorAll(".canvas-cover").length).toBe(2);
    fireEvent.keyDown(window, { code: "Escape" });
    expect(screen.queryByText("Done")).toBeNull();
    fireEvent.click(container.querySelector(".canvas-notes")!);
    fireEvent.click(container.querySelector(".canvas-pin-toggle")!);
    expect(container.querySelector(".canvas-pin")).toBeNull();
    expect(screen.getByText("Done")).toBeTruthy();
  });

  test("canvas comments accept source locations from the sending frame's own modules", () => {
    const point = (source: unknown) => canvasPoint({ ...pick, source }, annotated, "home");
    expect(point(pick.source)).toMatchObject({ frame: "home", source: pick.source, sharedWith: ["menu"] });
    expect(point("frames/home.jsx:1:5")).toMatchObject({ source: "frames/home.jsx:1:5", sharedWith: [] });
    for (const source of ["frames/menu.jsx:1:2", shared + ":0:2", shared + ":2:", null, { path: shared }]) {
      expect(point(source)?.source).toBeUndefined();
    }
    const long = canvasPoint({ ...pick, selector: "a".repeat(5000) }, annotated, "menu");
    expect(long?.anchor?.length).toBe(4096);
    expect(long?.selector.length).toBe(300);
    expect(canvasPoint(pick, annotated, "missing")).toBeNull();
    expect(canvasPoint({ ...pick, html: null }, annotated, "menu")).toBeNull();
    const local = pointNote({ ...point("frames/home.jsx:1:5")!, comment: "Edit" });
    expect(local).not.toContain("Shared component");
    expect(local).toContain("frames/home.jsx:1:5");
  });

  test("canvas comments on the overview pick either frame without entering it", async () => {
    canvasReply = annotated;
    const { result } = renderHook(() => usePrototypePreview("c", [page], false));
    const { container } = render(<PrototypePreview preview={result.current} chatId="c" onNotify={() => {}} />);
    const home = await screen.findByTitle("home") as HTMLIFrameElement;
    const menu = screen.getByTitle("menu") as HTMLIFrameElement;
    const button = container.querySelector<HTMLButtonElement>(".canvas-pointer")!;
    const editor = () => container.querySelector<HTMLInputElement>(".canvas-comment input");
    const say = (source: Window) => fireEvent(window, new MessageEvent("message", { source, data: pick }));
    const messages = [home, menu].map(frame => {
      const sent: string[] = [];
      frame.contentWindow!.postMessage = ((data: { kibo: string }) => sent.push(data.kibo)) as typeof window.postMessage;
      return sent;
    });
    const covered = () => {
      expect(container.querySelectorAll(".canvas-cover").length).toBe(2);
      expect(container.querySelectorAll("iframe[inert]").length).toBe(2);
      expect(button.getAttribute("aria-pressed")).toBe("false");
    };
    expect(!!button.closest(".canvas-toolbar")).toBe(true);
    expect(!!container.querySelector(".prototype-preview-head .canvas-pointer")).toBe(false);
    button.focus();
    fireEvent.click(button);
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(document.activeElement === button).toBe(true);
    expect(container.querySelectorAll(".canvas-cover, iframe[inert]").length).toBe(0);
    expect(messages).toEqual([["pick"], ["pick"]]);
    say(window);
    expect(!!editor()).toBe(false);
    say(menu.contentWindow!);
    expect(messages).toEqual([["pick", "pick-stop"], ["pick", "pick-stop"]]);
    covered();
    fireEvent.change(editor()!, { target: { value: "Bigger" } });
    fireEvent.keyDown(editor()!, { code: "Enter" });
    expect(result.current.pointed[0]).toMatchObject({ frame: "menu", comment: "Bigger" });
    expect(button.getAttribute("aria-pressed")).toBe("true");
    say(home.contentWindow!);
    fireEvent.keyDown(editor()!, { code: "Escape" });
    expect(!!editor()).toBe(false);
    fireEvent.click(button);
    fireEvent.keyDown(window, { code: "Escape" });
    covered();
    fireEvent.click(button);
    fireEvent.pointerDown(container.querySelector(".react-flow__pane")!);
    covered();
    say(home.contentWindow!);
    expect(!!editor()).toBe(false);
  });

  test("canvas comments on the overview close when the picked frame changes", async () => {
    canvasReply = annotated;
    const { container, rerender } = render(<Panel blocks={[page]} />);
    const home = await screen.findByTitle("home") as HTMLIFrameElement;
    fireEvent.click(container.querySelector(".canvas-pointer")!);
    fireEvent(window, new MessageEvent("message", { source: home.contentWindow, data: pick }));
    expect(!!container.querySelector(".canvas-comment")).toBe(true);
    canvasReply = { ...annotated, frames: [{ ...annotated.frames[0], revision: "2" }, annotated.frames[1]] };
    rerender(<Panel blocks={[page, presented("next", 2, ".kibo-frame-home")]} />);
    await waitFor(() => expect(screen.getByTitle("home") !== home).toBe(true));
    expect(!!container.querySelector(".canvas-comment")).toBe(false);
  });

  test("canvas wheel scrolls the open screen and zooms on the surrounding pane", async () => {
    canvasReply = mobile;
    const { container } = render(<Panel blocks={[page]} />);
    const home = await screen.findByTitle("home");
    const pane = container.querySelector(".react-flow__pane")!;
    const wheel = (target: Element) => fireEvent.wheel(target, { deltaY: 1, clientX: 10, clientY: 20, cancelable: true });
    fireEvent.doubleClick(home.parentElement!.querySelector(".canvas-cover")!);
    expect(wheel(home)).toBe(true);
    expect(!!pane.closest(".nowheel")).toBe(false);
    fireEvent.keyDown(window, { code: "Escape" });
    expect(!!home.closest(".nowheel")).toBe(false);
    expect(wheel(pane)).toBe(false);
  });

  test("canvas comments attach on Enter, number across frames and clear only sent markers", async () => {
    canvasReply = annotated;
    const { result } = renderHook(() => usePrototypePreview("c", [page], false));
    const panel = () => <PrototypePreview preview={result.current} chatId="c" onNotify={() => {}} />;
    const { container, rerender } = render(panel());
    const home = await screen.findByTitle("home") as HTMLIFrameElement;
    const menu = screen.getByTitle("menu") as HTMLIFrameElement;
    const sent = (frame: HTMLIFrameElement) => {
      const messages: unknown[] = [];
      frame.contentWindow!.postMessage = ((message: unknown) => messages.push(message)) as typeof window.postMessage;
      return messages;
    };
    const a = sent(home);
    const b = sent(menu);
    const button = () => container.querySelector<HTMLButtonElement>(".canvas-pointer")!;
    const editor = () => container.querySelector<HTMLInputElement>(".canvas-comment input")!;
    const say = (frame: HTMLIFrameElement, data: unknown = pick) =>
      fireEvent(window, new MessageEvent("message", { source: frame.contentWindow, data }));
    const enter = (frame: HTMLIFrameElement) => fireEvent.doubleClick(frame.parentElement!.querySelector(".canvas-cover")!);
    const start = () => { fireEvent.pointerDown(button()); fireEvent.click(button()); };
    const submit = (value: string) => {
      fireEvent.change(editor(), { target: { value } });
      fireEvent.keyDown(editor(), { code: "Enter" });
    };
    expect(button().disabled).toBe(false);
    enter(home);
    say(home);
    expect(!!editor()).toBe(false);
    start();
    expect(a.at(-1)).toEqual({ kibo: "pick" });
    say(menu);
    say(home, { kibo: "page-error", message: "runtime" });
    expect(screen.getByText("home · runtime")).toBeTruthy();
    say(home, { ...pick, x: Infinity });
    say(home, { ...pick, y: "0" });
    expect(!!editor()).toBe(false);
    say(home);
    expect(a.at(-1)).toEqual({ kibo: "pick-stop" });
    expect(document.activeElement === editor()).toBe(true);
    fireEvent.pointerDown(editor());
    submit("  ");
    expect(result.current.pointed).toEqual([]);
    submit("  Change price  ");
    expect(result.current.pointed[0]).toMatchObject({ frame: "home", comment: "Change price", sharedWith: ["menu"] });
    expect(!!editor()).toBe(false);
    rerender(panel());
    expect(a.at(-1)).toEqual({ kibo: "markers", items: [{ selector: "#buy", number: 1 }] });
    const first = result.current.pointed;
    enter(menu);
    start();
    say(menu);
    fireEvent.keyDown(editor(), { code: "Escape" });
    expect(!!editor()).toBe(false);
    expect(button().disabled).toBe(false);
    start();
    say(menu, { kibo: "pick-cancelled" });
    say(menu);
    expect(!!editor()).toBe(false);
    start();
    say(menu, { ...pick, selector: "#cart" });
    submit("Move up");
    rerender(panel());
    expect(result.current.pointed.map(p => p.frame)).toEqual(["home", "menu"]);
    expect(b.at(-1)).toEqual({ kibo: "markers", items: [{ selector: "#cart", number: 2 }] });
    act(() => result.current.unpoint(first));
    rerender(panel());
    expect(a.at(-1)).toEqual({ kibo: "markers", items: [] });
    expect(b.at(-1)).toEqual({ kibo: "markers", items: [{ selector: "#cart", number: 1 }] });
    b.length = 0;
    fireEvent.load(menu);
    expect(b.at(-1)).toEqual({ kibo: "markers", items: [{ selector: "#cart", number: 1 }] });
    act(() => result.current.unpoint(result.current.pointed));
    rerender(panel());
    expect(b.at(-1)).toEqual({ kibo: "markers", items: [] });
    act(() => result.current.show(1));
    rerender(panel());
    await screen.findByTitle("home");
    expect(!!button()).toBe(true);
  });

  test("canvas export sends the whole manifest or just the chosen frame of the displayed version", async () => {
    canvasReply = mobile;
    const { result } = renderHook(() => usePrototypePreview("c", [page], false));
    const told: string[] = [];
    const panel = () => <PrototypePreview preview={result.current} chatId="c" onNotify={message => told.push(message)} />;
    const { rerender } = render(panel());
    const all = () => screen.getByTitle("Save as one HTML file, for any browser");
    await screen.findByTitle("Save menu as a single frame");
    exported.length = 0;
    savePath = null;
    await act(async () => fireEvent.click(all()));
    expect(exported).toEqual([]);
    savePath = "/tmp/all.html";
    await act(async () => fireEvent.click(all()));
    expect(exported).toEqual([{ chatId: "c", version: null, page: "canvas.json", path: savePath }]);
    act(() => result.current.show(1));
    rerender(panel());
    const single = await screen.findByTitle("Save menu as a single frame");
    savePath = "/tmp/one.html";
    await act(async () => fireEvent.click(single));
    expect(exported.at(-1)).toEqual({ chatId: "c", version: 1, page: ".kibo-frame-menu", path: savePath });
    expect(told).toEqual(["Saved to all.html", "Saved to one.html"]);
    await act(async () => fireEvent.click(all()));
    expect(exported.at(-1)).toEqual({ chatId: "c", version: 1, page: "canvas.json", path: savePath });
    savePath = null;
  });

  test("enter on a single click, leave from the active window or outside", async () => {
    canvasReply = mobile;
    const running = tool("e", "editFile", { status: "running", arguments: '{"path":"./frames/home.jsx"}' });
    const { container } = render(<Panel blocks={[page, running]} />);
    const home = await screen.findByTitle("home") as HTMLIFrameElement;
    const menu = await screen.findByTitle("menu") as HTMLIFrameElement;
    const device = home.closest(".canvas-device")!;
    expect(device.classList.contains("working")).toBe(true);
    expect(device.querySelector(".canvas-status.light")).toBeTruthy();
    expect(home.getAttribute("sandbox")).toBe("allow-scripts allow-modals allow-forms");
    expect(home.getAttribute("src")).toBe("artifact://localhost/c/files/.kibo-frame-home");
    const cover = () => device.querySelector(".canvas-cover")!;
    fireEvent.click(cover());
    expect(cover()).toBeTruthy();
    fireEvent.doubleClick(cover());
    expect(cover() === null).toBe(true);
    const escape = (frame: HTMLIFrameElement) => fireEvent(window, new MessageEvent("message", {
      source: frame.contentWindow, data: { kibo: "frame-escape" },
    }));
    escape(menu);
    expect(cover() === null).toBe(true);
    escape(home);
    expect(cover()).toBeTruthy();
    fireEvent.doubleClick(cover());
    fireEvent.keyDown(window, { code: "Escape" });
    expect(cover()).toBeTruthy();
    fireEvent.doubleClick(cover());
    fireEvent.pointerDown(container.querySelector(".react-flow__pane")!);
    expect(cover()).toBeTruthy();
  });

  test("canvas navigation centers the clicked screen and Escape fits the whole canvas again", async () => {
    canvasReply = { ...mobile, frames: [frames[0], { ...frames[1], position: { x: 3100, y: 0 } }] };
    const { container } = render(<Panel blocks={[page]} />);
    const home = await screen.findByTitle("home") as HTMLIFrameElement;
    await screen.findByTitle("menu");
    fireEvent.doubleClick(home.parentElement!.querySelector(".canvas-cover")!);
    await waitFor(() => expect(!!screen.queryByTitle("menu")).toBe(false));
    fireEvent(window, new MessageEvent("message", { source: home.contentWindow, data: { kibo: "frame-escape" } }));
    await waitFor(() => expect(container.querySelectorAll(".canvas-cover").length).toBe(2));
    fireEvent.doubleClick(home.parentElement!.querySelector(".canvas-cover")!);
    await waitFor(() => expect(!!screen.queryByTitle("menu")).toBe(false));
    const exit = screen.getByText("Back to canvas (Esc)");
    fireEvent.pointerDown(exit);
    expect(exit.isConnected).toBe(true);
    fireEvent.click(exit);
    await waitFor(() => expect(container.querySelectorAll(".canvas-cover").length).toBe(2));
  });

  test("canvas navigation enables Space drag only on the open screen and releases it", async () => {
    canvasReply = mobile;
    const { container } = render(<Panel blocks={[page]} />);
    const home = await screen.findByTitle("home") as HTMLIFrameElement;
    const menu = await screen.findByTitle("menu") as HTMLIFrameElement;
    const commands: unknown[] = [];
    home.contentWindow!.postMessage = ((message: unknown) => commands.push(message)) as typeof window.postMessage;
    const pan = (frame: HTMLIFrameElement, active: unknown) => fireEvent(window, new MessageEvent("message", {
      source: frame.contentWindow, data: { kibo: "canvas-pan", active },
    }));
    const overlay = () => container.querySelector(".canvas-pan");
    fireEvent.doubleClick(home.parentElement!.querySelector(".canvas-cover")!);
    expect(document.activeElement === home).toBe(true);
    expect(commands.at(-1)).toEqual({ kibo: "canvas-space", enabled: true });
    pan(menu, true);
    expect(!!overlay()).toBe(false);
    pan(home, "yes");
    expect(!!overlay()).toBe(false);
    pan(home, true);
    fireEvent.pointerDown(overlay()!);
    const mouse = { view: window, button: 0, cancelable: true, clientX: 20, clientY: 40 };
    const viewport = container.querySelector<HTMLElement>(".react-flow__viewport")!;
    const before = viewport.style.transform;
    const accepted = fireEvent.mouseDown(overlay()!, mouse);
    fireEvent.mouseMove(window, { ...mouse, clientX: 55 });
    fireEvent.mouseUp(window, { ...mouse, clientX: 55 });
    expect(accepted).toBe(false);
    expect(viewport.style.transform).not.toBe(before);
    expect(home.hasAttribute("inert")).toBe(false);
    pan(home, false);
    expect(!!overlay()).toBe(false);
    pan(home, true);
    fireEvent.keyUp(window, { code: "Space" });
    expect(!!overlay()).toBe(false);
    pan(home, true);
    fireEvent(window, new Event("blur"));
    expect(!!overlay()).toBe(false);
    fireEvent.keyDown(window, { code: "Escape" });
    expect(commands.at(-1)).toEqual({ kibo: "canvas-space", enabled: false });
    pan(home, true);
    expect(!!overlay()).toBe(false);
  });

  test("a revision keeps unrelated visible frames alive", async () => {
    canvasReply = mobile;
    const running = tool("e", "editFile", { status: "running", arguments: '{"path":"./frames/home.jsx"}' });
    const { container, rerender } = render(<Panel blocks={[page, running]} />);
    const home = await screen.findByTitle("home") as HTMLIFrameElement;
    const menu = await screen.findByTitle("menu") as HTMLIFrameElement;
    for (const [source, message] of [[home.contentWindow, "home failure"], [menu.contentWindow, "menu failure"]]) {
      fireEvent(window, new MessageEvent("message", { source, data: { kibo: "page-error", message } }));
    }
    expect(!!screen.queryByText("home · home failure")).toBe(true);
    canvasReply = { ...mobile, frames: [{ ...frames[0], revision: "2" }, frames[1]] };
    rerender(<Panel blocks={[page, { ...running, status: "done" }]} />);
    await waitFor(() => expect(screen.getByTitle("home") !== home).toBe(true));
    expect(screen.getByTitle("menu") === menu).toBe(true);
    expect(!!screen.queryByText("home · home failure")).toBe(false);
    expect(!!screen.queryByText("menu · menu failure")).toBe(true);
    expect(container.querySelector(".working")).toBeNull();
  });

  test("dragging at the current zoom writes one position on drop, and saved pages stay isolated", async () => {
    canvasCalls.length = 0;
    canvasReply = mobile;
    const { result } = renderHook(() => usePrototypePreview("c", [page], false));
    act(() => result.current.show(1));
    const notices: string[] = [];
    const { container } = render(<PrototypePreview preview={result.current} chatId="c" onNotify={message => notices.push(message)} />);
    const home = await screen.findByTitle("home");
    expect(home.getAttribute("src")).toContain("/versions/1/");
    const handle = home.closest(".canvas-device")!.querySelector(".canvas-grip") as HTMLElement;
    handle.setPointerCapture = () => {};
    const viewport = container.querySelector(".react-flow__viewport") as HTMLElement;
    await waitFor(() => {
      expect((screen.getByTitle("Zoom out") as HTMLButtonElement).disabled).toBe(false);
    });
    fireEvent.click(screen.getByTitle("Zoom out"));
    await waitFor(() => expect(viewport.style.transform).not.toContain("scale(1)"));
    const pointer = { button: 0, isPrimary: true, pointerId: 1, clientX: 20, clientY: 10 };
    fireEvent.pointerDown(handle, pointer);
    fireEvent.pointerMove(handle, { ...pointer, clientY: 4000 });
    expect(handle.isConnected).toBe(true);
    fireEvent.pointerCancel(handle, pointer);
    expect(handle.isConnected).toBe(true);
    fireEvent.pointerDown(handle, pointer);
    fireEvent.pointerMove(handle, { ...pointer, clientX: 50 });
    expect(canvasCalls.length).toBe(1);
    const transform = viewport.style.transform;
    const zoom = Number(transform.match(/scale\(([^)]+)\)/)?.[1]);
    expect(zoom).toBeGreaterThan(0);
    fireEvent.pointerUp(handle, { ...pointer, clientX: 70, clientY: 5 });
    await waitFor(() => expect(canvasCalls.length).toBe(2));
    expect(canvasCalls[1]).toEqual({
      command: "prototype_layout_save", args: { chatId: "c", layout: { home: { x: 50 / zoom, y: -5 / zoom } } },
    });
    const node = handle.closest(".react-flow__node") as HTMLElement;
    const saved = node.style.transform;
    failDrop = true;
    try {
      fireEvent.pointerDown(handle, pointer);
      fireEvent.pointerUp(handle, { ...pointer, clientX: 90 });
      await waitFor(() => expect(notices.length).toBe(1));
      expect(node.style.transform).toBe(saved);
    } finally {
      failDrop = false;
    }
  });

  test("an old read cannot replace new frame types and diagnostics", async () => {
    let finish!: (value: unknown) => void;
    canvasReply = new Promise(resolve => { finish = resolve; });
    canvasCalls.length = 0;
    const { container, rerender } = render(<Panel blocks={[page]} />);
    await waitFor(() => expect(canvasCalls.length).toBe(1));
    canvasReply = { ...mobile, kind: "web", errors: ["broken import"] };
    rerender(<Panel blocks={[page, edit("change")]} />);
    await screen.findByText("broken import");
    await act(async () => finish(mobile));
    expect(container.querySelector(".canvas-address")).toBeTruthy();
    expect(container.querySelector(".canvas-status")).toBeNull();
    expect(screen.getByText("broken import")).toBeTruthy();
    canvasReply = { ...mobile, kind: "deck" };
    rerender(<Panel blocks={[page, edit("change"), edit("again")]} />);
    await waitFor(() => expect(container.querySelector(".deck .canvas-grip b")?.textContent).toBe("1"));
  });

  test("presenting the same version with a new focus reopens the working canvas", () => {
    const { result, rerender } = renderHook((blocks: Block[]) => usePrototypePreview("c", blocks, true), { initialProps: [page] });
    act(() => result.current.show(1));
    rerender([page, tool("focus", "present", { result: { result: "presented", version: 1, path: ".kibo-frame-menu", focus: "menu" } })]);
    expect(result.current.shown).toBeNull();
    expect(result.current.page?.focus).toBe("menu");
  });

  test("focus keeps offscreen frames unmounted through a chat update, fit brings them back", async () => {
    const focused = tool("focus", "present", {
      result: { result: "presented", version: 1, title: "Phone", path: ".kibo-frame-menu", focus: "menu" },
    });
    canvasReply = { ...mobile, frames: [frames[0], { ...frames[1], position: { x: 3000, y: 0 } }] };
    const { rerender } = render(<Panel blocks={[focused]} />);
    await waitFor(() => {
      expect(!!screen.queryByTitle("menu")).toBe(true);
      expect(!!screen.queryByTitle("home")).toBe(false);
    });
    rerender(<Panel blocks={[focused, tool("read", "readFile", { status: "running", arguments: '{"path":"frames/menu.jsx"}' })]} />);
    expect(!!screen.queryByTitle("home")).toBe(false);
    fireEvent.click(screen.getByTitle("Fit all frames"));
    await screen.findByTitle("home");
    expect(!!screen.queryByTitle("menu")).toBe(true);
  });

  const playTitle = "Play full screen — Escape to come back";
  function send(source: Window | null, id: unknown, kibo = "goto") {
    fireEvent(window, new MessageEvent("message", { source, data: { kibo, id } }));
  }

  test("transitions draw arrows and only the entered frame can navigate to a known screen", async () => {
    canvasReply = { ...mobile, edges: [{ from: "home", to: "menu" }, { from: "menu", to: "home" }] };
    const { container } = render(<Panel blocks={[page]} />);
    const home = await screen.findByTitle("home") as HTMLIFrameElement;
    const menu = await screen.findByTitle("menu") as HTMLIFrameElement;
    await waitFor(() => expect(container.querySelectorAll(".react-flow__edge-path").length).toBe(2));
    const paths = [...container.querySelectorAll(".react-flow__edge-path")];
    expect(paths.every(path => path.getAttribute("marker-end")?.includes("url("))).toBe(true);
    expect(paths[0].getAttribute("d")).not.toBe(paths[1].getAttribute("d"));
    send(home.contentWindow, "menu");
    expect(container.querySelectorAll(".canvas-cover").length).toBe(2);
    fireEvent.doubleClick(home.parentElement!.querySelector(".canvas-cover")!);
    send(menu.contentWindow, "menu");
    expect(home.hasAttribute("inert")).toBe(false);
    send(home.contentWindow, { id: "menu" });
    expect(!!container.querySelector(".prototype-preview-error")).toBe(false);
    send(home.contentWindow, "absent");
    expect(!!screen.queryByText("Frame “absent” was not found.")).toBe(true);
    expect(home.hasAttribute("inert")).toBe(false);
    send(home.contentWindow, "menu");
    expect(!!screen.queryByText("Frame “absent” was not found.")).toBe(false);
    expect(menu.hasAttribute("inert")).toBe(false);
    expect(home.hasAttribute("inert")).toBe(true);
  });

  test("transitions bring an offscreen destination into view", async () => {
    canvasReply = { ...mobile, frames: [frames[0], { ...frames[1], position: { x: 3100, y: 0 } }] };
    const focused = tool("p", "present", { result: { result: "presented", version: 1, path: ".kibo-frame-home", focus: "home" } });
    render(<Panel blocks={[focused]} />);
    const home = await screen.findByTitle("home") as HTMLIFrameElement;
    await waitFor(() => expect(!!screen.queryByTitle("menu")).toBe(false));
    fireEvent.doubleClick(home.parentElement!.querySelector(".canvas-cover")!);
    send(home.contentWindow, "menu");
    await waitFor(() => expect(screen.queryByTitle("menu")?.hasAttribute("inert")).toBe(false));
  });

  // happy-dom has no native full screen. Keep the actual canvas, iframe
  // windows, navigation and keyboard handlers and replace only that API.
  async function fullscreen(host: HTMLElement, run: (change: (element?: Element) => void) => Promise<void>) {
    const descriptors = ["fullscreenElement", "exitFullscreen"].map(key => [key, Object.getOwnPropertyDescriptor(document, key)] as const);
    let active: Element | null = null;
    const change = (element: Element | null = null) => {
      active = element;
      fireEvent(document, new Event("fullscreenchange"));
    };
    Object.defineProperty(document, "fullscreenElement", { configurable: true, get: () => active });
    Object.defineProperty(document, "exitFullscreen", { configurable: true, value: async () => change() });
    host.requestFullscreen = async () => { active = host; };
    try {
      await run(change);
    } finally {
      for (const [key, descriptor] of descriptors) {
        if (descriptor) Object.defineProperty(document, key, descriptor);
        else Reflect.deleteProperty(document, key);
      }
    }
  }

  test("the player starts from the first or chosen screen, validates the sender, goes back and exits", async () => {
    canvasReply = mobile;
    const { result } = renderHook(() => usePrototypePreview("c", [page], false));
    act(() => result.current.show(1));
    const { container } = render(<PrototypePreview preview={result.current} chatId="c" onNotify={() => {}} />);
    const host = container.querySelector(".canvas-player") as HTMLElement;
    const current = () => host.querySelector("iframe")!;
    const back = () => host.querySelector("[title=Back]") as HTMLButtonElement;
    const menu = await screen.findByTitle("Play from menu");
    const outsider = (screen.getByTitle("home") as HTMLIFrameElement).contentWindow;
    await fullscreen(host, async change => {
      await act(async () => fireEvent.click(screen.getByTitle(playTitle)));
      expect(current().title).toBe("home");
      expect(current().src).toContain("/versions/1/.kibo-frame-home");
      expect(!!host.querySelector(".canvas-status.light")).toBe(true);
      expect(back().disabled).toBe(true);
      send(outsider, "menu");
      expect(current().title).toBe("home");
      send(current().contentWindow, ["menu"]);
      expect(!!host.querySelector("[role=alert]")).toBe(false);
      fireEvent(window, new MessageEvent("message", { source: current().contentWindow, data: { kibo: "page-error", message: "runtime" } }));
      expect(host.querySelector("[role=alert]")?.textContent).toBe("runtime");
      send(current().contentWindow, "missing");
      expect(host.querySelector("[role=alert]")?.textContent).toContain("missing");
      expect(current().title).toBe("home");
      send(current().contentWindow, "home");
      expect(back().disabled).toBe(true);
      send(current().contentWindow, "menu");
      expect(current().title).toBe("menu");
      expect(!host.querySelector("[role=alert]")).toBe(true);
      expect(back().disabled).toBe(false);
      change(current());
      send(current().contentWindow, null, "frame-escape");
      change(host);
      expect(current()?.title).toBe("menu");
      expect(back().disabled).toBe(false);
      fireEvent.click(back());
      expect(current().title).toBe("home");
      expect(back().disabled).toBe(true);
      send(current().contentWindow, null, "frame-escape");
      await waitFor(() => expect(!!current()).toBe(false));
      await act(async () => fireEvent.click(menu));
      expect(current().title).toBe("menu");
      expect(back().disabled).toBe(true);
      change();
      expect(!!current()).toBe(false);
      await act(async () => fireEvent.click(menu));
      fireEvent.keyDown(window, { code: "Escape" });
      await waitFor(() => expect(!!current()).toBe(false));
    });
  });

  test("web height expands the sending page once, moves the next row and resets on revision", async () => {
    canvasCalls.length = 0;
    const web = { ...mobile, kind: "web", frames: [frames[0], { ...frames[1], position: { x: 0, y: 976 } }] };
    canvasReply = web;
    const { result } = renderHook(() => usePrototypePreview("c", [page], false));
    const panel = () => <PrototypePreview preview={result.current} chatId="c" onNotify={() => {}} />;
    const { rerender } = render(panel());
    const home = await screen.findByTitle("home") as HTMLIFrameElement;
    const menu = await screen.findByTitle("menu") as HTMLIFrameElement;
    const node = (el: HTMLElement) => el.closest<HTMLElement>(".react-flow__node")!;
    const commands: unknown[] = [];
    home.contentWindow!.postMessage = ((message: unknown) => commands.push(message)) as typeof window.postMessage;
    fireEvent.load(home);
    expect(commands).toContainEqual({ kibo: "measure-web" });
    const report = (source: Window, height: unknown) => fireEvent(window,
      new MessageEvent("message", { source, data: { kibo: "web-height", height, id: "menu" } }));
    report(window, 1550);
    report(home.contentWindow!, "1700");
    report(home.contentWindow!, Infinity);
    report(home.contentWindow!, 600);
    expect(node(home).style.height).toBe("936px");
    report(home.contentWindow!, 1800);
    expect(node(home).style.height).toBe("1836px");
    expect(node(menu).style.height).toBe("936px");
    expect(node(menu).style.transform).toContain("1876px");
    report(home.contentWindow!, 2800);
    expect(node(home).style.height).toBe("1836px");
    const handle = menu.closest(".canvas-device")!.querySelector<HTMLElement>(".canvas-grip")!;
    handle.setPointerCapture = () => {};
    const pointer = { button: 0, isPrimary: true, pointerId: 1, clientX: 20, clientY: 10 };
    fireEvent.pointerDown(handle, pointer);
    expect(node(menu).style.transform).toContain("1876px");
    fireEvent.pointerUp(handle, pointer);
    fireEvent.pointerDown(handle, pointer);
    fireEvent.pointerMove(handle, { ...pointer, clientY: 22 });
    fireEvent.pointerCancel(handle, pointer);
    expect(node(menu).style.transform).toContain("1876px");
    await act(async () => {});
    report(menu.contentWindow!, 999999);
    expect(node(menu).style.height).toBe("16420px");
    expect(canvasCalls.some(call => (call as { command: string }).command === "prototype_layout_save")).toBe(false);
    canvasReply = { ...web, frames: [{ ...web.frames[0], revision: "2" }, web.frames[1]] };
    act(() => result.current.refresh());
    rerender(panel());
    await waitFor(() => expect(node(screen.getByTitle("home")).style.height).toBe("936px"));
    expect(node(screen.getByTitle("menu")).style.transform).toContain("976px");
  });

  test("web height respects toolbar zoom while waiting for the measurement", async () => {
    canvasReply = { ...mobile, kind: "web", frames: [frames[0]] };
    const { container } = render(<Panel blocks={[page]} />);
    const home = await screen.findByTitle("home") as HTMLIFrameElement;
    const node = home.closest<HTMLElement>(".react-flow__node")!;
    const viewport = container.querySelector<HTMLElement>(".react-flow__viewport")!;
    const zoomOut = screen.getByTitle("Zoom out") as HTMLButtonElement;
    await waitFor(() => expect(zoomOut.disabled).toBe(false));
    // React Flow queues fitView and applies it on a later commit: let the opening
    // fit land and settle before touching the toolbar. A fit still in flight when
    // the message below arrives would take the taller node and refit the canvas.
    await waitFor(() => expect(viewport.style.transform).not.toContain("scale(1)"));
    const fit = viewport.style.transform;
    await act(async () => { await new Promise(resolve => requestAnimationFrame(resolve)); });
    expect(viewport.style.transform).toBe(fit);
    fireEvent.click(zoomOut);
    await waitFor(() => expect(viewport.style.transform).not.toBe(fit));
    const zoom = viewport.style.transform;
    fireEvent(window, new MessageEvent("message", { source: home.contentWindow, data: { kibo: "web-height", height: 9000 } }));
    await waitFor(() => expect(node.style.height).toBe("9036px"));
    await act(async () => { await new Promise(resolve => requestAnimationFrame(resolve)); });
    expect(viewport.style.transform).toBe(zoom);
  });

  test("web height leaves mobile and slide viewports unchanged", async () => {
    for (const kind of ["mobile", "deck"]) {
      canvasReply = { ...mobile, kind };
      const { unmount } = render(<Panel blocks={[page]} />);
      const home = await screen.findByTitle("home") as HTMLIFrameElement;
      const commands: unknown[] = [];
      home.contentWindow!.postMessage = ((message: unknown) => commands.push(message)) as typeof window.postMessage;
      fireEvent.load(home);
      expect(commands).not.toContainEqual({ kibo: "measure-web" });
      fireEvent(window, new MessageEvent("message", { source: home.contentWindow, data: { kibo: "web-height", height: 3000 } }));
      expect(home.closest<HTMLElement>(".react-flow__node")!.style.height).toBe(kind === "deck" ? "1080px" : "844px");
      unmount();
    }
  });

  test("web playback keeps the address bar and reports a refused request, slides have no screen navigation", async () => {
    canvasReply = { ...mobile, kind: "web" };
    const { result } = renderHook(() => usePrototypePreview("c", [page], false));
    const notices: string[] = [];
    const panel = () => <PrototypePreview preview={result.current} chatId="c" onNotify={message => notices.push(message)} />;
    const { container, rerender } = render(panel());
    const host = container.querySelector(".canvas-player") as HTMLElement;
    await screen.findByTitle("Play from home");
    host.requestFullscreen = () => Promise.reject(new Error("denied"));
    await act(async () => fireEvent.click(screen.getByTitle(playTitle)));
    expect(notices).toEqual(["Full screen was refused: denied"]);
    expect(!!host.querySelector("iframe")).toBe(false);
    await fullscreen(host, async () => {
      await act(async () => fireEvent.click(screen.getByTitle(playTitle)));
      slide(host.querySelector("iframe")!.contentWindow, "ArrowRight");
      fireEvent.keyDown(window, { code: "ArrowRight" });
      expect(host.querySelector(".canvas-address")?.textContent).toBe("home");
      await act(async () => fireEvent.click(screen.getByTitle("Exit full screen")));
      expect(!!host.querySelector("iframe")).toBe(false);
    });
    canvasReply = { ...mobile, kind: "deck" };
    act(() => result.current.refresh());
    rerender(panel());
    await screen.findAllByTitle("Next slide");
    expect((screen.getByTitle(playTitle) as HTMLButtonElement).disabled).toBe(false);
    const home = screen.getByTitle("home") as HTMLIFrameElement;
    fireEvent.doubleClick(home.parentElement!.querySelector(".canvas-cover")!);
    send(home.contentWindow, "menu");
    expect(home.hasAttribute("inert")).toBe(false);
  });

  function slide(source: Window | null, key: unknown) {
    fireEvent(window, new MessageEvent("message", { source, data: { kibo: "slide-key", key } }));
  }

  const deck = {
    ...mobile, kind: "deck", edges: [{ from: "home", to: "menu" }],
    frames: frames.map((frame, i) => ({ ...frame, position: { x: 1960 * (1 - i), y: 0 } })),
  };

  test("canvas thumbnails follow manifest order, pick slides and ignore thumbnail messages", async () => {
    canvasReply = deck;
    const { container } = render(<Panel blocks={[page]} />);
    const strip = await screen.findByRole("navigation", { name: "Slide thumbnails" });
    expect(container.querySelectorAll(".canvas-toolbar .canvas-pointer").length).toBe(1);
    expect(!!container.querySelector(".prototype-preview-head .canvas-pointer")).toBe(false);
    const buttons = strip.querySelectorAll("button");
    expect([...buttons].map(button => button.textContent)).toEqual(["1home", "2menu"]);
    expect(buttons[0].getAttribute("aria-current")).toBe("true");
    const mini = strip.querySelector("iframe")!;
    expect(mini.getAttribute("src")).toContain("/files/.kibo-frame-home");
    expect(mini.getAttribute("sandbox")).toBe("allow-scripts");
    expect(mini.hasAttribute("inert")).toBe(true);
    expect(mini.hasAttribute("allow")).toBe(false);
    fireEvent(window, new MessageEvent("message", {
      source: mini.contentWindow, data: { kibo: "page-error", message: "thumbnail failure" },
    }));
    expect(container.textContent).not.toContain("thumbnail failure");
    const scrolled: Element[] = [];
    const second = buttons[1].parentElement!;
    second.scrollIntoView = () => { scrolled.push(second); };
    fireEvent.click(buttons[1]);
    expect(buttons[0].hasAttribute("aria-current")).toBe(false);
    expect(buttons[1].getAttribute("aria-current")).toBe("true");
    expect(scrolled.length).toBe(1);
    expect(container.querySelector(".canvas-toolbar .canvas-slides span")?.textContent).toBe("2 / 2");
    const menu = screen.getByTitle("menu") as HTMLIFrameElement;
    expect(document.activeElement === menu).toBe(true);
    slide(menu.contentWindow, "ArrowLeft");
    expect(buttons[0].getAttribute("aria-current")).toBe("true");
    Object.defineProperties(strip, { clientWidth: { value: 200 }, scrollWidth: { value: 500 } });
    expect(fireEvent.wheel(strip, { deltaY: 40, cancelable: true })).toBe(false);
    expect(strip.scrollLeft).toBe(40);
    fireEvent.wheel(strip, { deltaY: 15, deltaX: 2 });
    const pinch = new WheelEvent("wheel", { deltaY: 10 });
    Object.defineProperty(pinch, "ctrlKey", { value: true });
    fireEvent(strip, pinch);
    expect(strip.scrollLeft).toBe(40);
  });

  test("canvas thumbnails mount nearby slides and release offscreen previews", async () => {
    const original = globalThis.IntersectionObserver;
    const watched = new Map<Element, (visible: boolean) => void>();
    globalThis.IntersectionObserver = class {
      constructor(private callback: (entries: { isIntersecting: boolean }[]) => void) {}
      observe(element: Element) {
        watched.set(element, visible => this.callback([{ isIntersecting: visible }]));
      }
      disconnect() {}
    } as unknown as typeof IntersectionObserver;
    try {
      canvasReply = deck;
      const { container } = render(<Panel blocks={[page]} />);
      await screen.findByTitle("home");
      const items = container.querySelectorAll(".canvas-thumbnail");
      expect(items.length).toBe(2);
      expect(!!items[1].querySelector("iframe")).toBe(false);
      act(() => watched.get(items[1])!(true));
      expect(items[1].querySelector("iframe")?.getAttribute("src")).toContain("/files/.kibo-frame-menu");
      act(() => watched.get(items[1])!(false));
      expect(!!items[1].querySelector("iframe")).toBe(false);
    } finally {
      globalThis.IntersectionObserver = original;
    }
  });

  test("canvas thumbnails use the displayed version and stay out of mobile projects", async () => {
    canvasReply = deck;
    const { result } = renderHook(() => usePrototypePreview("c", [page], false));
    act(() => result.current.show(1));
    const panel = () => <PrototypePreview preview={result.current} chatId="c" onNotify={() => {}} />;
    const { container, rerender } = render(panel());
    await screen.findByTitle("home");
    expect(container.querySelector(".canvas-strip iframe")?.getAttribute("src")).toContain("/versions/1/");
    canvasReply = mobile;
    act(() => result.current.show(null));
    rerender(panel());
    await screen.findByTitle("home");
    expect(!!container.querySelector(".canvas-strip")).toBe(false);
  });

  test("slides follow manifest order on the board and only accept keys from the entered slide", async () => {
    canvasReply = deck;
    const { container } = render(<Panel blocks={[page]} />);
    const home = await screen.findByTitle("home") as HTMLIFrameElement;
    const menu = screen.getByTitle("menu") as HTMLIFrameElement;
    const buttons = (title: string) => screen.getAllByTitle(title) as HTMLButtonElement[];
    expect(container.querySelectorAll(".react-flow__edge-path").length).toBe(0);
    expect(buttons("Previous slide")[0].disabled).toBe(true);
    expect(buttons("Next slide").length).toBe(1);
    expect(container.querySelector(".canvas-toolbar .canvas-slides span")?.textContent).toBe("1 / 2");
    expect(buttons("Next slide")[0].disabled).toBe(false);
    slide(home.contentWindow, "ArrowRight");
    expect(menu.hasAttribute("inert")).toBe(true);
    fireEvent.click(buttons("Next slide")[0]);
    expect(menu.hasAttribute("inert")).toBe(false);
    expect(document.activeElement === menu).toBe(true);
    expect(menu.closest(".chosen") !== null).toBe(true);
    slide(menu.contentWindow, " ");
    expect(menu.hasAttribute("inert")).toBe(false);
    slide(menu.contentWindow, "ArrowLeft");
    expect(document.activeElement === home).toBe(true);
    expect(home.hasAttribute("inert")).toBe(false);
    slide(home.contentWindow, ["ArrowRight"]);
    expect(home.hasAttribute("inert")).toBe(false);
    slide(home.contentWindow, " ");
    expect(menu.hasAttribute("inert")).toBe(false);
    expect(buttons("Next slide")[0].disabled).toBe(true);
    expect(container.querySelector(".canvas-toolbar .canvas-slides span")?.textContent).toBe("2 / 2");
    fireEvent.click(buttons("Previous slide")[0]);
    expect(home.hasAttribute("inert")).toBe(false);
    slide(home.contentWindow, "ArrowRight");
    expect(menu.hasAttribute("inert")).toBe(false);
  });

  test("canvas navigation follows the next presented focus after a manual selection", async () => {
    canvasReply = deck;
    const { container, rerender } = render(<Panel blocks={[page]} />);
    const home = await screen.findByTitle("home");
    fireEvent.doubleClick(home.parentElement!.querySelector(".canvas-cover")!);
    const focused = tool("new", "present", { result: { result: "presented", version: 2,
      path: ".kibo-frame-menu", title: "Menu", focus: "menu" } });
    rerender(<Panel blocks={[page, focused]} />);
    await waitFor(() => expect(container.querySelector(".canvas-toolbar .canvas-slides span")?.textContent).toBe("2 / 2"));
    expect(home.hasAttribute("inert")).toBe(true);
    expect(screen.getByTitle("menu").closest(".chosen") !== null).toBe(true);
    expect((screen.getByTitle("Next slide") as HTMLButtonElement).disabled).toBe(true);
  });

  test("canvas navigation presents the clicked slide from either toolbar and returns to the overview", async () => {
    canvasReply = deck;
    const { container } = render(<Panel blocks={[page]} />);
    const host = container.querySelector(".canvas-player") as HTMLElement;
    const menu = await screen.findByTitle("menu") as HTMLIFrameElement;
    fireEvent.doubleClick(menu.parentElement!.querySelector(".canvas-cover")!);
    expect(document.activeElement === menu).toBe(true);
    expect(container.querySelector(".canvas-toolbar .canvas-slides span")?.textContent).toBe("2 / 2");
    await fullscreen(host, async () => {
      for (const button of [screen.getByText("Present"), screen.getByTitle(playTitle)]) {
        fireEvent.pointerDown(button);
        await act(async () => fireEvent.click(button));
        expect(host.querySelector("iframe")?.title).toBe("menu");
        await act(async () => fireEvent.click(screen.getByTitle("Exit full screen")));
      }
    });
    fireEvent.click(screen.getByTitle("Fit all frames"));
    await waitFor(() => expect(container.querySelectorAll(".canvas-cover").length).toBe(2));
  });

  test("slideshow overlay keeps the painted slide until the current frame is ready", async () => {
    canvasReply = deck;
    const { container } = render(<Panel blocks={[page]} />);
    const host = container.querySelector(".canvas-player") as HTMLElement;
    await screen.findByTitle("Play from home");
    const current = () => host.querySelector("iframe")!;
    const ready = (source: Window | null) => send(source, null, "slide-ready");
    await fullscreen(host, async () => {
      await act(async () => fireEvent.click(screen.getByTitle(playTitle)));
      expect(host.classList.contains("slideshow")).toBe(true);
      expect(!!host.querySelector(".canvas-player-head")).toBe(false);
      const bar = host.querySelector(".canvas-playback-controls")!;
      expect(!!bar.querySelector('[title="Exit full screen"]')).toBe(true);
      const home = current();
      expect(home.classList.contains("pending")).toBe(true);
      expect(document.activeElement === home.parentElement).toBe(true);
      ready(home.contentWindow);
      expect(document.activeElement === home).toBe(true);
      expect(home.classList.contains("pending")).toBe(false);
      fireEvent.click(bar.querySelector('[title="Next slide"]')!);
      const menu = current();
      expect(menu.title).toBe("menu");
      expect(menu.classList.contains("pending")).toBe(true);
      expect(home.isConnected).toBe(true);
      expect(home.hasAttribute("inert")).toBe(true);
      ready(home.contentWindow);
      expect(menu.classList.contains("pending")).toBe(true);
      fireEvent.click(bar.querySelector('[title="Previous slide"]')!);
      expect(current() === home).toBe(true);
      expect(home.hasAttribute("inert")).toBe(false);
      expect(menu.isConnected).toBe(false);
      slide(home.contentWindow, "ArrowRight");
      ready(current().contentWindow);
      expect(current().classList.contains("pending")).toBe(false);
      expect(home.isConnected).toBe(false);
      await act(async () => fireEvent.click(bar.querySelector('[title="Exit full screen"]')!));
      expect(!!host.querySelector("iframe")).toBe(false);
    });
  });

  test("deck playback starts at the chosen slide, isolates keyboard events and stops at both ends", async () => {
    canvasReply = deck;
    const { container } = render(<Panel blocks={[page]} />);
    const host = container.querySelector(".canvas-player") as HTMLElement;
    const current = () => host.querySelector("iframe")!;
    const counter = () => host.querySelector(".canvas-slides span")?.textContent;
    const next = () => host.querySelector<HTMLButtonElement>('[title="Next slide"]')!;
    const prev = () => host.querySelector<HTMLButtonElement>('[title="Previous slide"]')!;
    const chosen = await screen.findByTitle("Play from menu");
    const outsider = (screen.getByTitle("menu") as HTMLIFrameElement).contentWindow;
    await fullscreen(host, async change => {
      await act(async () => fireEvent.click(chosen));
      expect(current().title).toBe("menu");
      expect(counter()).toBe("2 / 2");
      expect(next().disabled).toBe(true);
      expect(!!host.querySelector("[title=Back]")).toBe(false);
      const old = current().contentWindow;
      send(old, "home");
      slide(outsider, "ArrowLeft");
      slide(old, "ArrowRight");
      expect(current().title).toBe("menu");
      change(current());
      slide(old, "ArrowLeft");
      fireEvent.keyDown(window, { code: "ArrowLeft" });
      expect(current().title).toBe("menu");
      change(host);
      fireEvent(window, new MessageEvent("message", { source: old, data: { kibo: "page-error", message: "broken" } }));
      expect(host.querySelector("[role=alert]")?.textContent).toBe("broken");
      slide(old, "ArrowLeft");
      expect(!!host.querySelector("[role=alert]")).toBe(false);
      expect(current().title).toBe("home");
      expect(document.activeElement === current().parentElement).toBe(true);
      send(current().contentWindow, null, "slide-ready");
      expect(document.activeElement === current()).toBe(true);
      expect(prev().disabled).toBe(true);
      slide(old, " ");
      slide(current().contentWindow, "Enter");
      fireEvent.keyDown(window, { code: "ArrowLeft" });
      fireEvent.keyDown(window, { code: "Space", ctrlKey: true });
      fireEvent.keyDown(next(), { code: "Space" });
      expect(counter()).toBe("1 / 2");
      slide(current().contentWindow, " ");
      expect(current().title).toBe("menu");
      fireEvent.keyDown(window, { code: "ArrowLeft" });
      expect(current().title).toBe("home");
      fireEvent.keyDown(window, { code: "ArrowRight" });
      expect(current().title).toBe("menu");
      fireEvent.click(prev());
      expect(current().title).toBe("home");
      fireEvent.click(next());
      expect(current().title).toBe("menu");
      fireEvent.keyDown(window, { code: "Escape" });
      await waitFor(() => expect(!!current()).toBe(false));
      await act(async () => fireEvent.click(screen.getByTitle(playTitle)));
      expect(current().title).toBe("home");
      fireEvent.keyDown(window, { code: "Space" });
      expect(current().title).toBe("menu");
    });
  });

  test("the player clears errors only when the displayed page is redrawn", async () => {
    canvasReply = mobile;
    const { container, rerender } = render(<Panel blocks={[page]} />);
    const host = container.querySelector(".canvas-player") as HTMLElement;
    await screen.findByTitle("Play from home");
    await fullscreen(host, async () => {
      await act(async () => fireEvent.click(screen.getByTitle(playTitle)));
      const source = host.querySelector("iframe")!.contentWindow;
      fireEvent(window, new MessageEvent("message", { source, data: { kibo: "page-error", message: "old error" } }));
      const change = tool("edit", "editFile", { arguments: '{"path":"frames/menu.jsx"}' });
      canvasReply = { ...mobile, frames: frames.map(frame => ({ ...frame })), errors: ["new diagnostic"] };
      await act(async () => rerender(<Panel blocks={[page, change]} />));
      await screen.findByText("new diagnostic");
      expect(host.querySelector("[role=alert]")?.textContent).toBe("old error");
      canvasReply = { ...mobile, frames: [{ ...frames[0], revision: "fixed" }, frames[1]] };
      await act(async () => rerender(<Panel blocks={[page, change, tool("fix", "editFile", { arguments: '{"path":"frames/home.jsx"}' })]} />));
      await waitFor(() => expect(host.querySelector("iframe")?.contentWindow !== source).toBe(true));
      expect(!!host.querySelector("[role=alert]")).toBe(false);
    });
  });
});

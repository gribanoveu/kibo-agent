import { afterAll, afterEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import type { ImagePart } from "../lib/chat/images";

// Pictures pasted or dropped into the box: each goes to the backend to be
// sanitized and only what comes back is attached, sent, and drawn — and a
// model set to text only takes none.

const prepared: number[][] = [];
let refusal: string | null = null;

const part = (n: number): ImagePart => ({ mediaType: "image/png", data: `PNG${n}`, width: 10 + n, height: 5 });

const dropped: string[] = [];
/** Pictures whose sanitizing waits for `release()`, instead of a timer. */
let manual = false;
const waiting: (() => void)[] = [];
/** Lets one picture land — the first handed over unless another is named. */
const release = (at = 0) => waiting.splice(at, 1)[0]?.();

mock.module("@tauri-apps/api/core", () => ({
  invoke: (command: string, args: unknown) => {
    if (command === "image_prepare_file") {
      const path = (args as { path: string }).path;
      dropped.push(path);
      const n = Number(path.match(/(\d+)\.png$/)?.[1]);
      return Number.isNaN(n) ? Promise.reject("this file is not supported: save the image as PNG or JPEG") : Promise.resolve(part(n));
    }
    if (command !== "image_prepare") return Promise.resolve(null);
    const bytes = Array.from(args as Uint8Array);
    prepared.push(bytes);
    const answer = () => (refusal ? Promise.reject(refusal) : Promise.resolve(part(bytes[0])));
    return manual ? new Promise<void>((resolve) => waiting.push(resolve)).then(answer) : answer();
  },
  transformCallback: (callback: unknown) => callback,
}));

// The window's own drag and drop: what the test emits is what Tauri would.
type Drop = { payload: { type: "enter" | "over" | "drop" | "leave"; paths?: string[] } };
let onDrop: ((event: Drop) => void) | null = null;
// Nothing here listens to backend events: the meter hook subscribes to
// features being turned on and off.
mock.module("@tauri-apps/api/event", () => ({ listen: () => Promise.resolve(() => {}) }));

mock.module("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    onDragDropEvent: (handler: (event: Drop) => void) => {
      onDrop = handler;
      return Promise.resolve(() => {
        if (onDrop === handler) onDrop = null;
      });
    },
  }),
}));
const emitDrop = (payload: Drop["payload"]) => act(() => onDrop!({ payload }));

// The platform's picture picker: what it offered, and what it answers.
let picked: string[] | null = [];
let pickerRefusal: string | null = null;
const pickerAsked: { filters?: { name: string; extensions: string[] }[] }[] = [];
mock.module("@tauri-apps/plugin-dialog", () => ({
  open: (options: { filters?: { name: string; extensions: string[] }[] }) => {
    pickerAsked.push(options);
    return pickerRefusal ? Promise.reject(pickerRefusal) : Promise.resolve(picked);
  },
  save: () => Promise.resolve(null),
}));

(window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
afterAll(() => {
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});

const { Composer } = await import("../components/chat/composer/Composer");
const { MAX_IMAGES, forgetKeptPictures, useAttachments } = await import("../hooks/chat/useAttachments");
const { readChatDraft } = await import("../hooks/chat/useChatDraft");

afterEach(() => {
  prepared.length = 0;
  dropped.length = 0;
  pickerAsked.length = 0;
  picked = [];
  pickerRefusal = null;
  manual = false;
  waiting.length = 0;
  refusal = null;
  // The box keeps its text per chat, and every box here is the same chat.
  localStorage.clear();
  // The boxes keep their pictures per chat in memory, as they keep their text
  // in storage: each test starts with none.
  for (const key of ["draft", "another-chat", "chat-a", "chat-b", "chat-draft.agent.new"]) forgetKeptPictures(key);
  for (let n = 0; n < 12; n++) forgetKeptPictures(`kept-chat-${n}`);
  forgetKeptPictures("kept-chat-huge");
});

/** A picture whose one byte says which it is, as the mock hands it back. */
const picture = (n: number, type = "image/png") => new File([new Uint8Array([n])], `shot${n}.png`, { type });

type Sent = { text: string; images: ImagePart[] };

function box({ imagesEnabled = true, running = false, draftKey = "draft", blocked = false, owner }: { imagesEnabled?: boolean; running?: boolean; draftKey?: string; blocked?: boolean; owner?: string } = {}) {
  const sent: Sent[] = [];
  const queued: Sent[] = [];
  // The box's whole state, so a test can open another chat — the key is what
  // decides whose pictures the box is holding, the owner whose chat it is — and
  // a pass can begin between two renders of it.
  const build = (key = draftKey, folding = blocked, whose = owner ?? key) => (
    <Composer
      draftKey={key}
      owner={whose}
      onSend={(text, images) => sent.push({ text, images })}
      onQueue={(text, images) => queued.push({ text, images })}
      imagesEnabled={imagesEnabled}
      onStop={() => {}}
      running={running}
      blocked={folding}
      conversation="agent"
      onConversation={() => {}}
      approvalMode="ask"
      onApprovalMode={() => {}} folderOpen
      models={{ choices: [], current: null }}
      onModel={() => {}}
      onEffort={() => {}}
      onLoadModels={() => {}}
      context={null}
      usage={null}
      onCompact={() => {}}
    />
  );
  const view = render(build());
  const area = screen.getByRole("textbox");
  const paste = (files: File[]) => fireEvent.paste(area, { clipboardData: { files } });
  const type = (text: string) => fireEvent.change(area, { target: { value: text } });
  const enter = () => fireEvent.keyDown(area, { code: "Enter", key: "Enter" });
  const altEnter = () => fireEvent.keyDown(area, { code: "Enter", key: "Enter", altKey: true });
  return { sent, queued, area, paste, type, enter, altEnter, rerender: view.rerender, build };
}

const thumbs = () => screen.queryAllByRole("img");

describe("attaching a picture", () => {
  test("a pasted one is sanitized, shown, and sent with the words", async () => {
    const { sent, paste, type, enter } = box();
    // Kept out of the box: a picture is not text to paste.
    expect(paste([picture(1)])).toBe(false);
    await waitFor(() => expect(thumbs()).toHaveLength(1));
    expect(prepared).toEqual([[1]]);
    expect(thumbs()[0].getAttribute("src")).toBe("data:image/png;base64,PNG1");

    type("what is this?");
    enter();
    expect(sent).toEqual([{ text: "what is this?", images: [part(1)] }]);
    expect(thumbs()).toHaveLength(0);
  });

  test("a picture alone is a message", async () => {
    const { sent, paste, enter } = box();
    paste([picture(2)]);
    await waitFor(() => expect(thumbs()).toHaveLength(1));
    enter();
    expect(sent).toEqual([{ text: "", images: [part(2)] }]);
  });

  /// A picture still being read is part of the message: the box waits for it
  /// rather than sending the words alone and leaving it for the next one — and
  /// a second Enter is the same message, not a copy of it.
  test("a message waits for a picture that is still being read", async () => {
    manual = true;
    const { sent, paste, type, enter } = box();
    paste([picture(4)]);
    expect(screen.getAllByLabelText(/Preparing a picture/)).toHaveLength(1);
    type("look at this");
    enter();
    enter();
    await act(async () => {});
    expect(sent).toEqual([]);

    await waitFor(() => expect(prepared).toHaveLength(1));
    await act(async () => release());
    await waitFor(() => expect(sent).toEqual([{ text: "look at this", images: [part(4)] }]));
  });

  /// A pass folding the history may begin while a picture is still being
  /// read: the message is not taken out of the box — words and picture wait for
  /// the press after the pass.
  test("a message being assembled is not sent into a pass that began meanwhile", async () => {
    manual = true;
    const { sent, paste, type, enter, rerender, build } = box();
    paste([picture(5)]);
    type("look at this");
    enter();
    await act(async () => {});
    expect(sent).toEqual([]);

    // The press was made, and the picture was still being read when the pass
    // began.
    rerender(build(undefined, true));
    await act(async () => release());
    await waitFor(() => expect(thumbs()).toHaveLength(1));
    expect(sent).toEqual([]);
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("look at this");
  });

  /// Dropped anywhere on the window, the file goes to the backend by its
  /// path, and the box says it takes it while it is held over.
  test("a dropped one is taken by its path", async () => {
    box();
    await waitFor(() => expect(onDrop).not.toBeNull());
    emitDrop({ type: "enter", paths: ["/Users/me/Desktop/shot3.png"] });
    expect(screen.getByText("Drop to attach")).toBeTruthy();
    emitDrop({ type: "drop", paths: ["/Users/me/Desktop/shot3.png"] });
    expect(screen.queryByText("Drop to attach")).toBeNull();
    await waitFor(() => expect(thumbs()).toHaveLength(1));
    expect(dropped).toEqual(["/Users/me/Desktop/shot3.png"]);
    expect(prepared).toEqual([]);
  });

  test("the drop hint goes when the drag leaves", async () => {
    box();
    await waitFor(() => expect(onDrop).not.toBeNull());
    emitDrop({ type: "over" });
    expect(screen.getByText("Drop to attach")).toBeTruthy();
    emitDrop({ type: "leave" });
    expect(screen.queryByText("Drop to attach")).toBeNull();
  });

  /// A file that is not a picture is the backend's to judge, by its content:
  /// its refusal is said by the file's name.
  test("a dropped file that is not a picture is refused by name", async () => {
    box();
    await waitFor(() => expect(onDrop).not.toBeNull());
    emitDrop({ type: "drop", paths: ["/Users/me/notes.txt"] });
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe("notes.txt: this file is not supported: save the image as PNG or JPEG"),
    );
    expect(thumbs()).toHaveLength(0);

    // Said until closed: a refusal the user has read need not stay over the box.
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("a model set to text only takes no drop either", async () => {
    box({ imagesEnabled: false });
    await waitFor(() => expect(onDrop).not.toBeNull());
    emitDrop({ type: "drop", paths: ["/Users/me/shot1.png"] });
    expect(dropped).toEqual([]);
    expect(screen.getByRole("alert").textContent).toContain("Settings → Models");
  });

  /// The box listens only while it is on screen.
  test("a box gone from the screen hears no drops", async () => {
    box();
    await waitFor(() => expect(onDrop).not.toBeNull());
    cleanup();
    await waitFor(() => expect(onDrop).toBeNull());
  });

  /// Pasted text is text: the box handles it as it always did.
  test("a paste without a picture is left alone", () => {
    const { paste } = box();
    const notPrevented = paste([new File(["x"], "notes.txt", { type: "text/plain" })]);
    expect(notPrevented).toBe(true);
    expect(prepared).toEqual([]);
  });

  test("a picture taken off is not sent", async () => {
    const { sent, paste, type, enter } = box();
    paste([picture(1), picture(2)]);
    await waitFor(() => expect(thumbs()).toHaveLength(2));
    fireEvent.click(screen.getByRole("button", { name: "Remove image 1" }));
    expect(thumbs()).toHaveLength(1);
    type("this one");
    enter();
    expect(sent).toEqual([{ text: "this one", images: [part(2)] }]);
  });

  test("what the backend refuses is said, by name, and not attached", async () => {
    refusal = "WebP is not supported: save the image as PNG or JPEG";
    const { paste } = box();
    paste([picture(4, "image/webp")]);
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe(`shot4.png: ${refusal}`));
    expect(thumbs()).toHaveLength(0);
  });

  /// Off for the model turns go to: nothing is sent to be prepared, and the
  /// box says where to change it.
  test("a model set to text only takes none", () => {
    const { sent, paste, type, enter } = box({ imagesEnabled: false });
    paste([picture(1)]);
    expect(prepared).toEqual([]);
    expect(screen.getByRole("alert").textContent).toContain("Settings → Models");
    type("hi");
    enter();
    expect(sent).toEqual([{ text: "hi", images: [] }]);
  });

  test(`no more than ${MAX_IMAGES} in one message`, async () => {
    const { paste } = box();
    paste(Array.from({ length: MAX_IMAGES + 2 }, (_, n) => picture(n)));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain(`Up to ${MAX_IMAGES}`));
    expect(thumbs()).toHaveLength(MAX_IMAGES);
    expect(prepared).toHaveLength(MAX_IMAGES);
    // The ones the limit stopped before reaching leave no placeholder behind.
    expect(screen.queryAllByLabelText(/Preparing a picture/)).toHaveLength(0);
  });

  /// Two pastes in quick succession share the limit: the second does not
  /// count from what the box held before the first one's pictures arrived.
  test("two pastes at once still stop at the limit", async () => {
    const { paste } = box();
    paste(Array.from({ length: 6 }, (_, n) => picture(n)));
    paste(Array.from({ length: 6 }, (_, n) => picture(n + 6)));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain(`Up to ${MAX_IMAGES}`));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(thumbs()).toHaveLength(MAX_IMAGES);
  });

  /// A note steering a running turn takes its picture with it: a screenshot
  /// is often the whole point of the note.
  test("while a turn runs, the words steer and the picture goes with them", async () => {
    const { sent, paste, type, enter } = box({ running: true });
    paste([picture(1)]);
    await waitFor(() => expect(thumbs()).toHaveLength(1));
    type("also check b");
    enter();
    expect(sent).toEqual([{ text: "also check b", images: [part(1)] }]);
    expect(thumbs()).toHaveLength(0);
  });

  /// Nothing typed around it: the note is the picture.
  test("a picture alone steers a running turn too", async () => {
    const { sent, paste, enter } = box({ running: true });
    paste([picture(2)]);
    await waitFor(() => expect(thumbs()).toHaveLength(1));
    enter();
    expect(sent).toEqual([{ text: "", images: [part(2)] }]);
  });

  /// Alt+Enter holds the box for after the turn — pictures included: left in
  /// the box they would ride along with whatever is typed next.
  test("a picture held for after the turn goes with the message", async () => {
    const { sent, queued, paste, type, altEnter } = box({ running: true });
    paste([picture(3)]);
    await waitFor(() => expect(thumbs()).toHaveLength(1));
    type("then look at this");
    altEnter();
    expect(queued).toEqual([{ text: "then look at this", images: [part(3)] }]);
    expect(sent).toEqual([]);
    expect(thumbs()).toHaveLength(0);
  });

  /// A picture being read and sanitized has a placeholder where it will land:
  /// the row does not appear out of nowhere a moment later.
  test("a picture being prepared waits as a placeholder, then becomes one", async () => {
    manual = true;
    const { paste } = box();
    paste([picture(1), picture(2)]);
    expect(screen.getAllByLabelText(/Preparing a picture/)).toHaveLength(2);
    expect(thumbs()).toHaveLength(0);

    // One by one: the placeholder of the first turns into its picture while the
    // second is still being read.
    await waitFor(() => expect(prepared).toHaveLength(1));
    await act(async () => release());
    await waitFor(() => expect(thumbs()).toHaveLength(1));
    expect(screen.getAllByLabelText(/Preparing a picture/)).toHaveLength(1);

    await waitFor(() => expect(prepared).toHaveLength(2));
    await act(async () => release());
    await waitFor(() => expect(thumbs()).toHaveLength(2));
    expect(screen.queryAllByLabelText(/Preparing a picture/)).toHaveLength(0);
  });

  /// A refused picture takes its placeholder with it; the error names the file.
  test("a refused picture leaves no placeholder behind", async () => {
    manual = true;
    refusal = "this file is not supported: save the image as PNG or JPEG";
    const { paste } = box();
    paste([picture(1)]);
    expect(screen.getAllByLabelText(/Preparing a picture/)).toHaveLength(1);

    await waitFor(() => expect(prepared).toHaveLength(1));
    await act(async () => release());
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("not supported"));
    expect(screen.queryAllByLabelText(/Preparing a picture/)).toHaveLength(0);
    expect(thumbs()).toHaveLength(0);
  });

  test("a thumbnail opens the picture whole", async () => {
    const { paste } = box();
    paste([picture(1)]);
    await waitFor(() => expect(thumbs()).toHaveLength(1));
    await act(async () => fireEvent.click(screen.getByTitle("11×5 — click to open")));
    const dialog = screen.getByRole("dialog", { name: "Image · 11×5" });
    expect(dialog.querySelector("img")?.getAttribute("src")).toBe("data:image/png;base64,PNG1");
  });
});

describe("whose pictures the box holds", () => {
  /// Pictures belong to the chat they were attached in: another chat opens
  /// with an empty box, or a screenshot meant for one message would be sent
  /// with another chat's.
  test("another chat starts with an empty box", async () => {
    const { paste, rerender, build } = box();
    paste([picture(5)]);
    await waitFor(() => expect(thumbs()).toHaveLength(1));

    rerender(build("another-chat"));
    await waitFor(() => expect(thumbs()).toHaveLength(0));
  });

  /// A chat come back to finds the pictures it left, as it finds its text —
  /// and the chat opened in between kept its own.
  test("a chat come back to finds its pictures, each chat its own", async () => {
    const { sent, paste, enter, rerender, build } = box({ draftKey: "chat-a" });
    paste([picture(7)]);
    await waitFor(() => expect(thumbs()).toHaveLength(1));

    rerender(build("chat-b"));
    await waitFor(() => expect(thumbs()).toHaveLength(0));
    paste([picture(8)]);
    await waitFor(() => expect(thumbs()[0]?.getAttribute("src")).toBe("data:image/png;base64,PNG8"));

    rerender(build("chat-a"));
    await waitFor(() => expect(thumbs()).toHaveLength(1));
    expect(thumbs()[0].getAttribute("src")).toBe("data:image/png;base64,PNG7");
    enter();
    expect(sent).toEqual([{ text: "", images: [part(7)] }], "the picture it was attached with, and not the other chat's");

    rerender(build("chat-b"));
    await waitFor(() => expect(thumbs()).toHaveLength(1));
    expect(thumbs()[0].getAttribute("src")).toBe("data:image/png;base64,PNG8");
  });

  /// A picture sent is the message's, not the box's: coming back to the chat
  /// does not bring it back for the next message.
  test("a chat come back to after sending has an empty box", async () => {
    const { sent, paste, enter, rerender, build } = box({ draftKey: "chat-a" });
    paste([picture(9)]);
    await waitFor(() => expect(thumbs()).toHaveLength(1));
    enter();
    expect(sent).toEqual([{ text: "", images: [part(9)] }]);

    rerender(build("chat-b"));
    await waitFor(() => expect(thumbs()).toHaveLength(0));
    rerender(build("chat-a"));
    await waitFor(() => expect(thumbs()).toHaveLength(0));
  });

  /// What was left in other chats is bounded: a picture beyond the budget
  /// leaves with the oldest box, never with the one just left.
  test("pictures left in too many chats let the oldest boxes go", () => {
    const big = (n: number): ImagePart => ({ mediaType: "image/png", data: String(n).repeat(2_000_000), width: 1, height: 1 });
    for (let n = 0; n < 10; n++) {
      const view = renderHook(({ k }: { k: string }) => useAttachments(true, k), { initialProps: { k: `kept-chat-${n}` } });
      act(() => view.result.current.restore([big(n)], true));
      view.unmount();
    }
    const back = (k: string) => renderHook(({ k }: { k: string }) => useAttachments(true, k), { initialProps: { k } });
    // 10 boxes of 2 MB are 20 MB kept; the 16 MB budget let the oldest two go.
    expect(back("kept-chat-0").result.current.images).toHaveLength(0);
    expect(back("kept-chat-1").result.current.images).toHaveLength(0);
    expect(back("kept-chat-2").result.current.images).toHaveLength(1);
    expect(back("kept-chat-9").result.current.images).toHaveLength(1);
  });

  /// The chat just left is the most recent one: its pictures stay even when on
  /// their own they are more than the budget.
  test("a box just left stays, however big it is on its own", () => {
    const huge: ImagePart = { mediaType: "image/png", data: "H".repeat(17_000_000), width: 1, height: 1 };
    const view = renderHook(({ k }: { k: string }) => useAttachments(true, k), { initialProps: { k: "kept-chat-huge" } });
    act(() => view.result.current.restore([huge], true));
    view.unmount();
    expect(renderHook(({ k }: { k: string }) => useAttachments(true, k), { initialProps: { k: "kept-chat-huge" } }).result.current.images).toHaveLength(1);
  });

  /// A picture still being read when another chat opens belongs to the box it
  /// was attached in: it does not land in the one now on screen.
  test("a picture read for the chat before does not land in the next", async () => {
    manual = true;
    const { paste, rerender, build } = box();
    paste([picture(6)]);
    await waitFor(() => expect(prepared).toHaveLength(1));

    rerender(build("another-chat"));
    await act(async () => release());
    await waitFor(() => expect(thumbs()).toHaveLength(0));
    expect(screen.queryAllByLabelText(/Preparing a picture/)).toHaveLength(0);
  });
});

describe("a message pressed in one chat", () => {
  /// Another chat took the box while the picture was still being read: the
  /// message goes nowhere — it waits in the draft of the chat it was typed in,
  /// and the chat now on screen keeps its empty box.
  test("is not sent once another chat took the box, and stays in its own draft", async () => {
    manual = true;
    const { sent, paste, type, enter, rerender, build } = box({ draftKey: "chat-a" });
    paste([picture(7)]);
    type("for the first chat");
    enter();

    rerender(build("chat-b"));
    await act(async () => release());
    await waitFor(() => expect(screen.queryAllByLabelText(/Preparing a picture/)).toHaveLength(0));
    expect(sent).toEqual([]);
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("");
    expect(readChatDraft("chat-a")).toBe("for the first chat");
    expect(readChatDraft("chat-b")).toBe("");
  });

  /// Alt+Enter holds the message for after the turn — in the chat it was typed
  /// in, not in the one that took the box meanwhile.
  test("is not queued into the chat now on screen", async () => {
    manual = true;
    const { queued, sent, paste, type, altEnter, rerender, build } = box({ draftKey: "chat-a", running: true });
    paste([picture(8)]);
    type("after this turn");
    altEnter();

    rerender(build("chat-b"));
    await act(async () => release());
    await waitFor(() => expect(screen.queryAllByLabelText(/Preparing a picture/)).toHaveLength(0));
    expect(queued).toEqual([]);
    expect(sent).toEqual([]);
    expect(readChatDraft("chat-a")).toBe("after this turn");
  });

  /// The chat not saved yet keeps one draft slot, and «New chat» gives the next
  /// chat the same key: the owner is what tells the two apart.
  test("is not sent into a new chat that shares the draft key", async () => {
    manual = true;
    const { sent, paste, type, enter, rerender, build } = box({ draftKey: "chat-draft.agent.new", owner: "session-a" });
    paste([picture(9)]);
    type("typed in the chat before");
    enter();

    rerender(build("chat-draft.agent.new", false, "session-b"));
    await waitFor(() => expect(prepared).toHaveLength(1));
    await act(async () => release());
    await waitFor(() => expect(screen.queryAllByLabelText(/Preparing a picture/)).toHaveLength(0));
    expect(sent).toEqual([]);
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("typed in the chat before");
  });

  /// Going to another chat and back before the picture lands does not send: the
  /// press was made in a box that is gone, and the picture read for it is not in
  /// the box that came back. The words wait in its draft for the next Enter.
  test("is not sent after leaving the chat and coming back", async () => {
    manual = true;
    const { sent, paste, type, enter, rerender, build } = box({ draftKey: "chat-a", owner: "session-a" });
    paste([picture(11)]);
    type("still here?");
    enter();

    rerender(build("chat-b", false, "session-b"));
    rerender(build("chat-a", false, "session-a"));
    await act(async () => release());
    await waitFor(() => expect(screen.queryAllByLabelText(/Preparing a picture/)).toHaveLength(0));
    expect(sent).toEqual([]);
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("still here?");
    expect(thumbs()).toHaveLength(0);
  });

  /// The other chat's Enter does not wait for the picture this one is still
  /// reading: its own message goes out at once.
  test("another chat's Enter does not wait for a picture read here", async () => {
    manual = true;
    const { sent, paste, type, enter, rerender, build } = box({ draftKey: "chat-a" });
    paste([picture(12)]);
    type("here");
    enter();

    rerender(build("chat-b"));
    type("there");
    enter();
    await waitFor(() => expect(sent).toEqual([{ text: "there", images: [] }]));
    expect(readChatDraft("chat-b")).toBe("");
    expect(readChatDraft("chat-a")).toBe("here");

    await act(async () => release());
    expect(sent).toHaveLength(1);
  });

  /// The box's draft moved for the same chat while the picture was read: the
  /// box is not the one the press was made in — its pictures went with the old
  /// key — so the words wait in its draft instead of going without the picture.
  test("is not sent when the box's draft key moved while the picture was read", async () => {
    manual = true;
    const { sent, paste, type, enter, rerender, build } = box({ draftKey: "chat-a", owner: "session-a" });
    paste([picture(13)]);
    type("with the picture");
    enter();

    rerender(build("chat-a-saved", false, "session-a"));
    await waitFor(() => expect(prepared).toHaveLength(1));
    await act(async () => release());
    await waitFor(() => expect(screen.queryAllByLabelText(/Preparing a picture/)).toHaveLength(0));
    expect(sent).toEqual([]);
    expect(readChatDraft("chat-a")).toBe("with the picture");
  });

  /// A picture attached after the press that lands before the one being waited
  /// for is not taken with the message: it was not in the box at the keystroke.
  test("a picture attached after the press stays in the box even when it lands first", async () => {
    manual = true;
    const { sent, paste, type, enter } = box();
    paste([picture(14)]);
    type("look");
    enter();
    paste([picture(15)]);

    await waitFor(() => expect(prepared).toHaveLength(2));
    // The second lands first — the smaller file of the two, as it can be.
    await act(async () => release(1));
    await waitFor(() => expect(thumbs()).toHaveLength(1));
    expect(sent).toEqual([]);

    await act(async () => release(0));
    await waitFor(() => expect(sent).toEqual([{ text: "look", images: [part(14)] }]));
    expect(thumbs()).toHaveLength(1);
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("");
  });

  /// What was in the box at the keystroke is what goes out: text typed and a
  /// picture pasted while the first picture is still being read stay in the box.
  test("takes what was in the box at the press, and leaves what came after", async () => {
    manual = true;
    const { sent, paste, type, enter } = box();
    paste([picture(1)]);
    type("first");
    enter();
    paste([picture(2)]);
    type("first, and more");

    await waitFor(() => expect(prepared).toHaveLength(2));
    await act(async () => release());
    await waitFor(() => expect(sent).toEqual([{ text: "first", images: [part(1)] }]));
    expect(thumbs()).toHaveLength(0);
    expect(screen.getAllByLabelText(/Preparing a picture/)).toHaveLength(1);
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("first, and more");

    await act(async () => release());
    await waitFor(() => expect(thumbs()).toHaveLength(1));
    expect(sent).toHaveLength(1);
  });
});

describe("choosing a picture", () => {
  const attachButton = () => screen.queryByRole("button", { name: "Attach a picture" });

  /// The button is for a model that sees pictures, and it opens the line: what
  /// goes with the text, in front of it.
  test("is right before the text when the model takes pictures", () => {
    box();
    const attach = attachButton();
    expect(attach).toBeTruthy();
    expect(attach!.nextElementSibling?.querySelector("textarea")).toBeTruthy();
  });

  test("is not there for a model set to text only", () => {
    box({ imagesEnabled: false });
    expect(attachButton()).toBeNull();
  });

  /// PNG and JPEG are what sanitizing writes and what a provider accepts; the
  /// picker offers nothing else, and the backend refuses the rest by content.
  test("offers PNG and JPEG only, and attaches what comes back", async () => {
    picked = ["/shots/1.png"];
    box();
    await act(async () => fireEvent.click(attachButton()!));

    await waitFor(() => expect(thumbs()).toHaveLength(1));
    expect(pickerAsked[0]?.filters).toEqual([{ name: "Pictures", extensions: ["png", "jpg", "jpeg"] }]);
    expect(dropped).toEqual(["/shots/1.png"]);
    expect(thumbs()[0].getAttribute("src")).toBe("data:image/png;base64,PNG1");
  });

  test("a cancelled picker attaches nothing", async () => {
    picked = null;
    box();
    await act(async () => fireEvent.click(attachButton()!));
    expect(thumbs()).toHaveLength(0);
    expect(dropped).toEqual([]);
  });

  /// A dialog that refuses is said in the box, not a click that does nothing.
  test("a picker that fails says why", async () => {
    pickerRefusal = "the dialog could not open";
    box();
    await act(async () => fireEvent.click(attachButton()!));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("the dialog could not open"));
  });
});

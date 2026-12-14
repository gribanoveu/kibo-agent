import { afterEach, describe, expect, mock, test } from "bun:test";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";

// Chat mode's box belongs to its chat, as the agent's does (`docs/80-steering-delivery.md`,
// SD-1): a message pressed while a picture is still being read goes out only
// while that box is still the one on screen, and what was typed or attached
// after the press stays in the box.

const prepared: number[][] = [];
/** Pictures whose sanitizing waits for `release()`, instead of a timer. */
let manual = false;
const waiting: (() => void)[] = [];
/** Lets one picture land — the first handed over unless another is named. */
const release = (at = 0) => waiting.splice(at, 1)[0]?.();
const part = (n: number) => ({ mediaType: "image/png", data: `PNG${n}`, width: 10 + n, height: 5 });

mock.module("@tauri-apps/api/core", () => ({
  invoke: (command: string, args: unknown) => {
    if (command !== "image_prepare") return Promise.resolve(null);
    const bytes = Array.from(args as Uint8Array);
    prepared.push(bytes);
    const answer = () => Promise.resolve(part(bytes[0]));
    return manual ? new Promise<void>((resolve) => waiting.push(resolve)).then(answer) : answer();
  },
  transformCallback: (callback: unknown) => callback,
}));

mock.module("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ onDragDropEvent: () => Promise.resolve(() => {}) }),
}));

mock.module("@tauri-apps/api/event", () => ({
  listen: () => Promise.resolve(() => {}),
}));

(window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};

const { PlainChat } = await import("../components/PlainChat");
const { chatDraftKey, readChatDraft } = await import("../hooks/useChatDraft");

afterEach(() => {
  prepared.length = 0;
  manual = false;
  waiting.length = 0;
  localStorage.clear();
});

type Chat = Parameters<typeof PlainChat>[0]["chat"];
type Kube = Parameters<typeof PlainChat>[0]["kube"];
/** What the box hands over: the sanitized picture with its slot and name. */
const attached = (n: number, slot = 1) => ({ slot, name: `shot${n}.png`, image: part(n) });
type Sent = { text: string; images: { image: { data: string } }[] };

const picture = (n: number) => new File([new Uint8Array([n])], `shot${n}.png`, { type: "image/png" });
const thumbs = () => screen.queryAllByRole("img");

/** The box as `PlainChat` is drawn for one chat of Chat mode — the session key
 *  is the chat's own, the draft key the one its mode and id give it. */
function box({ chatId = "a" as string | null, sessionKey = "session-a", sent = [] as Sent[] } = {}) {
  const build = (id: string | null, key: string) => (
    <PlainChat
      chat={
        {
          chatId: id,
          sessionKey: key,
          role: "assistant",
          roles: [{ id: "assistant", name: "Assistant", description: "Answers in text" }],
          turn: { blocks: [], status: "done", usage: null },
          busy: false,
          draft: null,
          preview: null,
          branchable: null,
          error: null,
          kube: null,
          context: null,
          spent: null,
          send: (text: string, images: Sent["images"]) => sent.push({ text, images }),
          decide: () => {},
          stop: () => {},
          setRole: () => {},
          setPin: () => {},
        } as unknown as Chat
      }
      featureOn={() => false}
      focus={0}
      imagesEnabled
      models={{ choices: [], current: null }}
      onModel={() => {}}
      onEffort={() => {}}
      onLoadModels={() => {}}
      kube={{ configs: [], pick: () => {} } as unknown as Kube}
      onSetUpKube={() => {}}
      onCompact={() => {}}
    />
  );
  const view = render(build(chatId, sessionKey));
  const area = () => screen.getByRole("textbox") as HTMLTextAreaElement;
  const paste = (files: File[]) => fireEvent.paste(area(), { clipboardData: { files } });
  const type = (text: string) => fireEvent.change(area(), { target: { value: text } });
  const enter = () => fireEvent.keyDown(area(), { code: "Enter", key: "Enter" });
  return { sent, paste, type, enter, rerender: view.rerender, build };
}

describe("a message pressed in one chat", () => {
  /// The chat switched while the picture was still being read: the words stay
  /// in the draft of the chat they were typed in, and the picture read for the
  /// box that went away does not land in the box that came back (the epoch of
  /// `useAttachments`).
  test("is not sent into the chat the reader moved to", async () => {
    manual = true;
    const { sent, paste, type, enter, rerender, build } = box();
    paste([picture(1)]);
    type("fix it");
    enter();

    rerender(build("b", "session-b"));
    await act(async () => release());
    await waitFor(() => expect(screen.queryAllByLabelText(/Preparing a picture/)).toHaveLength(0));
    expect(sent).toEqual([]);
    expect(readChatDraft(chatDraftKey("chat", "a"))).toBe("fix it");
    expect(readChatDraft(chatDraftKey("chat", "b"))).toBe("");

    // Back in its own chat: the words wait there for the next Enter.
    rerender(build("a", "session-a"));
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("fix it");
    expect(thumbs()).toHaveLength(0);
  });

  /// The chat not saved yet keeps one draft slot, and a new chat shares it: the
  /// session is what tells the two apart.
  test("is not sent into a new chat that shares the draft key", async () => {
    manual = true;
    const { sent, paste, type, enter, rerender, build } = box({ chatId: null, sessionKey: "session-a" });
    paste([picture(2)]);
    type("typed in the chat before");
    enter();

    rerender(build(null, "session-b"));
    await waitFor(() => expect(prepared).toHaveLength(1));
    await act(async () => release());
    await waitFor(() => expect(screen.queryAllByLabelText(/Preparing a picture/)).toHaveLength(0));
    expect(sent).toEqual([]);
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("typed in the chat before");
  });

  /// A second Enter on the same box while the picture is read is the same
  /// message, not a copy of it.
  test("a second Enter on the same box does not send twice", async () => {
    manual = true;
    const { sent, paste, type, enter } = box();
    paste([picture(3)]);
    type("look");
    enter();
    enter();
    await waitFor(() => expect(prepared).toHaveLength(1));
    await act(async () => release());
    await waitFor(() => expect(sent).toEqual([{ text: "look", images: [attached(3)] }]));
    expect(sent).toHaveLength(1);
  });

  /// Another chat's Enter does not wait for the picture this one is reading.
  test("another chat's Enter does not wait for a picture read here", async () => {
    manual = true;
    const { sent, paste, type, enter, rerender, build } = box();
    paste([picture(4)]);
    type("here");
    enter();

    rerender(build("b", "session-b"));
    type("there");
    enter();
    await waitFor(() => expect(sent).toEqual([{ text: "there", images: [] }]));
    expect(readChatDraft(chatDraftKey("chat", "b"))).toBe("");
    expect(readChatDraft(chatDraftKey("chat", "a"))).toBe("here");

    await act(async () => release());
    expect(sent).toHaveLength(1);
  });

  /// What was in the box at the press goes out; what was typed and attached
  /// after it stays in the box.
  test("takes what was in the box at the press, and leaves what came after", async () => {
    manual = true;
    const { sent, paste, type, enter } = box();
    paste([picture(5)]);
    type("first");
    enter();
    paste([picture(6)]);
    type("first, and more");

    await waitFor(() => expect(prepared).toHaveLength(2));
    await act(async () => release());
    await waitFor(() => expect(sent).toEqual([{ text: "first", images: [attached(5)] }]));
    expect(thumbs()).toHaveLength(0);
    expect(screen.getAllByLabelText(/Preparing a picture/)).toHaveLength(1);
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("first, and more");
    expect(readChatDraft(chatDraftKey("chat", "a"))).toBe("first, and more");

    await act(async () => release());
    await waitFor(() => expect(thumbs()).toHaveLength(1));
    expect(sent).toHaveLength(1);
  });

  /// A picture attached after the press that lands before the one being waited
  /// for stays in the box: it was not there at the keystroke.
  test("a picture attached after the press stays in the box even when it lands first", async () => {
    manual = true;
    const { sent, paste, type, enter } = box();
    paste([picture(7)]);
    type("look");
    enter();
    paste([picture(8)]);

    await waitFor(() => expect(prepared).toHaveLength(2));
    await act(async () => release(1));
    await waitFor(() => expect(thumbs()).toHaveLength(1));
    expect(sent).toEqual([]);

    await act(async () => release(0));
    await waitFor(() => expect(sent).toEqual([{ text: "look", images: [attached(7)] }]));
    expect(thumbs()).toHaveLength(1);
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("");
  });
});

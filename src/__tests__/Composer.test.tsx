import { afterAll, afterEach, describe, expect, mock, test } from "bun:test";
import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import type { ApprovalMode } from "../lib/chat/chat";
import type { ImagePart } from "../lib/chat/images";
import type { IndexState } from "../lib/workspace/indexStatus";

// The panel is the only way to reach `chat_set_mode`, and what it says has to
// be what the backend was actually told — a label reading "Analyst" over a turn
// that is still armed is the failure worth a test.

const calls: { command: string; args: unknown }[] = [];
let refuse = false;

mock.module("@tauri-apps/api/core", () => ({
  invoke: (command: string, args: unknown) => {
    calls.push({ command, args });
    return refuse ? Promise.reject(new Error("no")) : Promise.resolve(null);
  },
  transformCallback: (callback: unknown) => callback,
}));

// Nothing here listens to backend events: the meter hook subscribes to
// features being turned on and off.
mock.module("@tauri-apps/api/event", () => ({ listen: () => Promise.resolve(() => {}) }));

// The box listens for files dropped on the window; nothing is dropped here.
mock.module("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ onDragDropEvent: () => Promise.resolve(() => {}) }),
}));

(window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
afterAll(() => {
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});

const { Composer } = await import("../components/chat/composer/Composer");
const { setConversationMode } = await import("../lib/chat/chat");
const { modelChoices } = await import("../hooks/settings/useLlmSettings");

afterEach(() => {
  calls.length = 0;
  refuse = false;
  localStorage.clear();
  // A box keeps its pictures per chat in memory, as it keeps its text in
  // storage: each test starts with none.
  for (const key of ["draft", "chat-draft.agent.a", "chat-draft.agent.b", "chat-draft.agent.new"]) forgetKeptPictures(key);
});

/** The panel the mode, the model and the switches live in. */
const openSettings = () => fireEvent.click(screen.getByTitle("Model and thinking"));
/** The mode at the box's row: an icon whose menu holds the two words. */
const openMode = () => fireEvent.click(document.querySelector(".composer-mode .chip") as HTMLElement);

/**
 * A press as the browser sends it: pointerdown, then click. Worth spelling out:
 * the panel closes itself on a pointerdown outside it, and the menu is drawn in
 * the viewport rather than in the panel — so a bare `click`, which no pointer
 * ever preceded, is a press that cannot happen and a bug it cannot see.
 */
const press = (el: Element) => {
  fireEvent.pointerDown(el);
  fireEvent.click(el);
};

function composer(
  conversation: "agent" | "analyst",
  onConversation: (mode: "agent" | "analyst") => void = () => {},
  approvalMode: ApprovalMode = "ask",
  onApprovalMode: (mode: ApprovalMode) => void = () => {},
  folderOpen = true,
) {
  return render(
    <Composer
      draftKey="draft"
      onSend={() => {}}
      onStop={() => {}}
      running={false}
      conversation={conversation}
      onConversation={onConversation}
      approvalMode={approvalMode}
      onApprovalMode={onApprovalMode} folderOpen={folderOpen}
      models={{ choices: [], current: null }}
      onModel={() => {}}
      onEffort={() => {}}
      onLoadModels={() => {}}
      context={null}
      usage={null}
      onCompact={() => {}}
    />,
  );
}

describe("the settings panel", () => {
  /// Read before sending, without opening anything.
  test("says on one line what the message goes out with", () => {
    render(
      <Composer
        draftKey="draft"
        onSend={() => {}}
        onStop={() => {}}
        running={false}
        conversation="analyst"
        onConversation={() => {}}
        approvalMode="ask"
        onApprovalMode={() => {}} folderOpen
        models={{
          choices: [],
          current: { providerId: "OpenRouter", model: "anthropic/claude-sonnet-5", label: "openrouter/anthropic/claude-sonnet-5" },
          effort: "high",
        }}
        onModel={() => {}}
        onEffort={() => {}}
        onLoadModels={() => {}}
        context={null}
        usage={null}
        onCompact={() => {}}
      />,
    );
    const words = [...document.querySelectorAll(".composer-settings-summary > span")].map((el) => el.textContent);
    expect(words).toEqual(["claude-sonnet-5", "high"]);
  });

  /// The app's words are lower case on the line; a model's name is its own.
  test("a model's name keeps its case on the line", () => {
    render(
      <Composer
        draftKey="draft"
        onSend={() => {}}
        onStop={() => {}}
        running={false}
        conversation="agent"
        onConversation={() => {}}
        approvalMode="ask"
        onApprovalMode={() => {}} folderOpen
        models={{ choices: [], current: { providerId: "Local", model: "GPT-4o", label: "local/GPT-4o" } }}
        onModel={() => {}}
        onEffort={() => {}}
        onLoadModels={() => {}}
        context={null}
        usage={null}
        onCompact={() => {}}
      />,
    );
    expect(document.querySelector(".composer-settings-shrink")?.textContent).toBe("GPT-4o");
  });

  test("with no model, the line says so and no level", () => {
    composer("agent");
    const words = [...document.querySelectorAll(".composer-settings-summary > span")].map((el) => el.textContent);
    expect(words).toEqual(["no model"]);
  });

  test("opens and closes on its button, and stays open while a row is used", () => {
    const picked: string[] = [];
    render(
      <Composer
        draftKey="draft"
        onSend={() => {}}
        onStop={() => {}}
        running={false}
        conversation="agent"
        onConversation={() => {}}
        approvalMode="ask"
        onApprovalMode={() => {}} folderOpen
        models={{ choices: [{ providerId: "Local", model: "GPT-4o", label: "local/GPT-4o" }], current: null }}
        onModel={(model) => picked.push(model.label)}
        onEffort={() => {}}
        onLoadModels={() => {}}
        context={null}
        usage={null}
        onCompact={() => {}}
      />,
    );
    expect(screen.queryByRole("dialog")).toBeNull();

    openSettings();
    fireEvent.click(screen.getByTitle("Model"));
    press(screen.getByRole("option", { name: /GPT-4o/ }));
    expect(picked).toEqual(["local/GPT-4o"]);
    expect(screen.getByRole("dialog")).toBeTruthy();

    openSettings();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  /// One key, one thing closed: the menu over the panel goes first.
  test("Escape closes a menu open in it first, then the panel", () => {
    composer("agent");
    openSettings();
    fireEvent.click(screen.getByTitle("Model"));
    expect(screen.getByRole("listbox")).toBeTruthy();

    fireEvent.keyDown(document.body, { code: "Escape", key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(screen.getByRole("dialog")).toBeTruthy();

    fireEvent.keyDown(document.body, { code: "Escape", key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("a press outside it closes it, a press inside does not", () => {
    composer("agent");
    openSettings();
    fireEvent.pointerDown(screen.getByRole("dialog"));
    expect(screen.getByRole("dialog")).toBeTruthy();

    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("the conversation mode", () => {
  test("offers each mode and reports the one that was picked", () => {
    const picked: string[] = [];
    composer("agent", (mode) => picked.push(mode));

    openMode();
    expect(screen.getAllByRole("option").map((option) => option.textContent?.split(/(?<=[a-z])(?=[A-Z])/)[0])).toEqual(["Agent", "Analyst"]);

    press(screen.getByRole("option", { name: /Analyst/ }));
    expect(picked).toEqual(["analyst"]);
  });

  /// Back the other way, with a real press: an analyst that cannot return to
  /// Agent is stuck.
  test("switches back from analyst with a real press", () => {
    const picked: string[] = [];
    composer("analyst", (mode) => picked.push(mode));

    openMode();
    press(screen.getByRole("option", { name: /Agent/ }));
    expect(picked).toEqual(["agent"]);
  });

  /// The wire value and the word on screen are different things: "analyst" is
  /// what `domain::conversation_mode` deserializes, not a word for a menu.
  test("shows the word, not the wire value", () => {
    composer("analyst");
    openMode();
    const words = screen.getAllByRole("option").map((option) => option.textContent ?? "");
    expect(words[0]).toContain("Agent");
    expect(words[1]).toContain("Analyst");
    expect(words.join(" ")).not.toMatch(/\banalyst\b/);
  });

  /// Two controls, two questions. Permissions decide who agrees before a call;
  /// the mode decides whether the call exists at all.
  test("does not replace the permission menu", () => {
    composer("agent");
    // At the box's row, not inside the panel this opens.
    const approve = document.querySelector(".composer-approve");
    expect(approve).toBeTruthy();
    expect(approve?.closest(".composer-settings-panel")).toBeNull();
    openSettings();
    expect(screen.getByTitle("What the agent may do — Agent")).toBeTruthy();
  });

  /// The chip is an icon alone, so the mode it stands for is said where a screen
  /// reader — or a reader who does not know the glyph — can find it.
  test("names the mode in force on the chip", () => {
    composer("agent");
    composer("analyst");
    expect(screen.getByTitle("What the agent may do — Agent")).toBeTruthy();
    expect(screen.getByTitle("What the agent may do — Analyst")).toBeTruthy();
  });
});

describe("the permission menu", () => {
  /** The icon in the box's row, which opens the three states. */
  const openMenu = () => fireEvent.click(document.querySelector(".composer-approve .chip") as HTMLElement);

  test("picking automatic approval reports that nothing will be asked", () => {
    const picked: ApprovalMode[] = [];
    composer("agent", () => {}, "ask", (mode) => picked.push(mode));

    openMenu();
    fireEvent.click(screen.getByRole("option", { name: /Approve automatically/ }));
    expect(picked).toEqual(["auto"]);
  });

  /// All three states are always offered: the menu says what the one in force
  /// is and what the others would be.
  test("marks the state it was given", () => {
    composer("agent", () => {}, "auto");
    openMenu();
    expect(screen.getByRole("option", { name: /Approve automatically/ }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("option", { name: /Ask before each change/ }).getAttribute("aria-selected")).toBe("false");
    expect(screen.getByRole("option", { name: /Full access/ }).getAttribute("aria-selected")).toBe("false");
  });

  /// Two menus, two names: each says what it asks, as the settings panel's own
  /// rows do.
  test("each menu is named for its question", () => {
    composer("agent");
    openMenu();
    expect(screen.getByRole("listbox", { name: "Approval" })).toBeTruthy();
    fireEvent.pointerDown(document.body);

    openMode();
    expect(screen.getByRole("listbox", { name: "Mode" })).toBeTruthy();
  });

  test("picking asking turns it off again", () => {
    const picked: ApprovalMode[] = [];
    composer("agent", () => {}, "auto", (mode) => picked.push(mode));
    openMenu();
    fireEvent.click(screen.getByRole("option", { name: /Ask before each change/ }));
    expect(picked).toEqual(["ask"]);
  });

  /// Full access is the one mode the menu does not hide: its own hint says
  /// what it means, and the chip that follows says it is on.
  test("picking full access turns it on", () => {
    const picked: ApprovalMode[] = [];
    composer("agent", () => {}, "ask", (mode) => picked.push(mode));

    openMenu();
    fireEvent.click(screen.getByRole("option", { name: /Full access/ }));
    expect(picked).toEqual(["full"]);
  });

  /// Auto is what the app recommends: the menu says so beside that one option,
  /// and beside no other.
  test("Auto is marked as the recommended mode", () => {
    composer("agent", () => {}, "ask");

    openMenu();
    const marked = screen.getAllByRole("option").filter((option) => option.textContent?.includes("Recommended"));
    expect(marked).toHaveLength(1);
    expect(marked[0].textContent).toContain("Approve automatically");
  });

  /// Without a folder there is nothing to lose, and the backend would refuse
  /// it: the menu says so in the option's place instead of offering it.
  test("full access is not offered without a folder", () => {
    const picked: ApprovalMode[] = [];
    composer("agent", () => {}, "ask", (mode) => picked.push(mode), false);

    openMenu();
    const full = screen.getByRole("option", { name: /Full access/ });
    expect(full.getAttribute("aria-disabled")).toBe("true");
    expect(full.textContent).toContain("Open a folder first");
    fireEvent.click(full);
    expect(picked).toEqual([]);
  });

  /// The chip says which policy is in force before anything is opened: the word
  /// of the state, and an icon that is the second word of it — a raised hand
  /// while every change is put to the reader, a shield while the agent runs on
  /// its own, the classifier still holding the unrecoverable back, and an open
  /// shield when nothing is held back.
  test("the chip is the state", () => {
    const chip = () => document.querySelector(".composer-approve .chip");
    const icon = () => chip()?.querySelector("svg")?.classList;
    const word = () => document.querySelector(".composer-approve .composer-chip-icon")?.textContent;

    const first = composer("agent", () => {}, "ask");
    expect(icon()?.contains("icon-hand")).toBe(true);
    expect(word()).toBe("Will ask");
    first.unmount();

    const second = composer("agent", () => {}, "auto");
    expect(icon()?.contains("icon-shield-check")).toBe(true);
    expect(word()).toBe("Auto");
    second.unmount();

    composer("agent", () => {}, "full");
    expect(icon()?.contains("icon-shield-off")).toBe(true);
    expect(word()).toBe("Full access");
    expect(document.querySelector(".composer-approve")?.classList.contains("full")).toBe(true);
  });

  /// The settings chip under the box is the mode, the model and its thinking;
  /// the policy is not repeated there — the shield in the row is where it lives.
  test("the settings line does not repeat the policy", () => {
    composer("agent", () => {}, "auto");
    const words = [...document.querySelectorAll(".composer-settings-summary > span")].map((one) => one.textContent);
    expect(words).not.toContain("auto");
    expect(words).not.toContain("on request");
  });
});


describe("the folder's index", () => {
  const box = (index: IndexState | null) =>
    render(
      <Composer
        index={index}
        draftKey="draft"
        onSend={() => {}}
        onStop={() => {}}
        running={false}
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
      />,
    );
  const ready: IndexState = { phase: "ready", done: 0, total: 0, embedded: 12, skipped: 0, embeddingError: null, error: null };

  /// It says little most of the time: it is in the panel, not on the line.
  test("is said in the settings panel, with its detail, and not on the line", () => {
    box(ready);
    expect(screen.queryByRole("status")).toBeNull();
    openSettings();
    const badge = screen.getByRole("status");
    expect(badge.textContent).toBe("Indexed");
    expect(badge.title).toContain("12 passages");
    expect(badge.closest(".composer-settings-panel")).toBeTruthy();
  });

  test("with nothing known, or no folder, the panel has no such row", () => {
    box(null);
    openSettings();
    expect(document.querySelector(".composer-settings-status")).toBeNull();
  });
});

describe("the folder and settings line", () => {
  const line = (stacked: boolean) =>
    render(
      <Composer
        stacked={stacked}
        tab={<span>the folder</span>}
        draftKey="draft"
        onSend={() => {}}
        onStop={() => {}}
        running={false}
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
      />,
    );

  test("a chat under way keeps it under the box; a new chat keeps it outside, above", () => {
    const started = line(true);
    let strip = document.querySelector(".composer-strip")!;
    expect(strip.className).not.toContain("above");
    expect(strip.previousElementSibling?.className).toBe("composer");
    started.unmount();
    line(false);
    strip = document.querySelector(".composer-strip")!;
    expect(strip.className).toContain("above");
    expect(strip.parentElement?.className).toBe("composer-wrap");
    expect(strip.nextElementSibling?.className).toBe("composer");
  });

  test("holds the folder and the settings, in that order", () => {
    line(true);
    const strip = document.querySelector(".composer-strip");
    const [folder, settings] = [...(strip?.children ?? [])];
    expect(folder.textContent).toBe("the folder");
    expect(settings.className).toBe("composer-settings");
    expect(strip?.children.length).toBe(2);
  });
});

describe("telling the backend", () => {
  test("the mode goes to the command that enforces it", async () => {
    await setConversationMode("analyst");
    expect(calls).toEqual([{ command: "chat_set_mode", args: { mode: "analyst" } }]);
  });

  /// A refusal has to reach the caller: the chip only moves after the backend
  /// agreed, and it can only do that if the failure is not swallowed here.
  test("a refused change is not reported as a success", async () => {
    refuse = true;
    expect(setConversationMode("analyst")).rejects.toThrow();
  });
});

const { useBackendSetting } = await import("../hooks/settings/useBackendSetting");
const { chatDraftKey, readChatDraft } = await import("../hooks/chat/useChatDraft");
const { forgetKeptPictures } = await import("../hooks/chat/useAttachments");
const { act, renderHook, waitFor } = await import("@testing-library/react");

describe("holding the chosen mode", () => {
  /// The chip must not move ahead of the backend. Showing "Analyst" over a turn
  /// that is still armed is worse than showing the old mode for a moment.
  test("the mode only changes once the backend has agreed", async () => {
    refuse = true;
    const { result } = renderHook(() => useBackendSetting(setConversationMode, "agent"));

    let failed: string | null = null;
    await act(async () => {
      failed = await result.current.pick("analyst");
    });

    expect(failed).toBeTruthy();
    expect(result.current.value).toBe("agent");
  });

  test("a change the backend accepted is kept", async () => {
    const { result } = renderHook(() => useBackendSetting(setConversationMode, "agent"));

    await act(async () => {
      expect(await result.current.pick("analyst")).toBeNull();
    });

    expect(result.current.value).toBe("analyst");
    expect(calls).toEqual([{ command: "chat_set_mode", args: { mode: "analyst" } }]);
  });

  /// Remembered by the backend, which says so once the control is up.
  test("the mode picked last comes back", async () => {
    const { result } = renderHook(() => useBackendSetting(setConversationMode, "agent", async () => "analyst"));
    expect(result.current.value).toBe("agent");
    await waitFor(() => expect(result.current.value).toBe("analyst"));
  });

  test("a mode that cannot be read stays where it started", async () => {
    let asked = 0;
    const { result } = renderHook(() =>
      useBackendSetting(setConversationMode, "agent", () => {
        asked++;
        return Promise.reject(new Error("no backend"));
      }),
    );
    await act(async () => {});
    expect(asked).toBe(1);
    expect(result.current.value).toBe("agent");
  });

  /// The answer was asked before the pick and says what is no longer true.
  test("an answer that lands after a pick does not undo it", async () => {
    let answer: (mode: "agent" | "analyst") => void = () => {};
    const stored = new Promise<"agent" | "analyst">((resolve) => (answer = resolve));
    const { result } = renderHook(() => useBackendSetting(setConversationMode, "agent", () => stored));
    await act(async () => {
      await result.current.pick("analyst");
    });
    await act(async () => {
      answer("agent");
      await stored;
    });
    expect(result.current.value).toBe("analyst");
  });

  /// A refused pick changed nothing, so what the backend says still holds.
  test("a refused pick does not drop the answer", async () => {
    let answer: (mode: "agent" | "analyst") => void = () => {};
    const stored = new Promise<"agent" | "analyst">((resolve) => (answer = resolve));
    const { result } = renderHook(() => useBackendSetting(setConversationMode, "agent", () => stored));
    refuse = true;
    await act(async () => {
      await result.current.pick("analyst");
    });
    await act(async () => {
      answer("analyst");
      await stored;
    });
    expect(result.current.value).toBe("analyst");
  });

  /// The chip the prototype drew and nobody connected. The command existed on
  /// the backend for two stages with no way to reach it.
  test("the permission chip reaches the policy that enforces it", async () => {
    const { setApprovalMode } = await import("../lib/chat/chat");
    await setApprovalMode("full", "c1");
    expect(calls).toEqual([
      { command: "approval_set_mode", args: { mode: "full", chatId: "c1", folderless: false } },
    ]);
  });
});

describe("text handed to the box", () => {
  const withDraft = (
    draft: { text: string; seq: number; images?: ImagePart[] } | null,
    quote: { text: string; seq: number; images?: ImagePart[] } | null = null,
    imagesEnabled = true,
  ) => (
    <Composer
      draftKey="draft"
      onSend={() => {}}
      onStop={() => {}}
      running={false}
      imagesEnabled={imagesEnabled}
      conversation="agent"
      onConversation={() => {}}
      approvalMode="ask"
      onApprovalMode={() => {}} folderOpen
      draft={draft}
      quote={quote}
      models={{ choices: [], current: null }}
      onModel={() => {}}
      onEffort={() => {}}
      onLoadModels={() => {}}
      context={null}
      usage={null}
      onCompact={() => {}}
    />
  );

  /// A draft put back into a chat that already holds its pictures puts them
  /// back rather than adding a second copy — the draft stays as it is, so it
  /// arrives again each time the chat is opened.
  test("a draft's pictures land once, however often it arrives", () => {
    const picture: ImagePart = { mediaType: "image/png", data: "PNG", width: 10, height: 5 };
    const { rerender } = render(withDraft(null));
    rerender(withDraft({ text: "look", seq: 1, images: [picture] }));
    expect(screen.getAllByRole("img")).toHaveLength(1);

    rerender(withDraft({ text: "look", seq: 2, images: [picture] }));
    expect(screen.getAllByRole("img")).toHaveLength(1);
  });

  /// A chat keeps the draft it was given, so opening it again hands the same
  /// one over: what was typed and attached in it since stays.
  test("a draft handed again when the chat reopens lands only once", () => {
    const picture: ImagePart = { mediaType: "image/png", data: "PNG", width: 10, height: 5 };
    const draft = { text: "try this", seq: 1, images: [picture] };
    const { rerender } = render(withDraft(null));
    rerender(withDraft(draft));
    const box = screen.getByRole("textbox") as HTMLTextAreaElement;
    expect(box.value).toBe("try this");
    expect(screen.getAllByRole("img")).toHaveLength(1);

    fireEvent.change(box, { target: { value: "edited" } });
    fireEvent.click(screen.getByRole("button", { name: "Remove image 1" }));
    expect(screen.queryAllByRole("img")).toHaveLength(0);

    rerender(withDraft(null));
    rerender(withDraft(draft));
    expect(box.value).toBe("edited");
    expect(screen.queryAllByRole("img")).toHaveLength(0);
  });

  /// A draft is the whole of what was there, pictures included: one without
  /// any does not leave the box's behind to ride with its message.
  test("a draft without pictures empties the box", () => {
    const picture: ImagePart = { mediaType: "image/png", data: "PNG", width: 4, height: 3 };
    const { rerender } = render(withDraft(null));
    rerender(withDraft(null, { text: "look", seq: 1, images: [picture] }));
    expect(screen.getAllByRole("img")).toHaveLength(1);

    rerender(withDraft({ text: "try again", seq: 2 }));
    expect(screen.queryAllByRole("img")).toHaveLength(0);
  });

  /// A note taken out of a running turn comes home with its picture: the
  /// words were never sent, so neither were the pixels.
  test("pictures come back with the text a note was taken back with", () => {
    const picture: ImagePart = { mediaType: "image/png", data: "PNG", width: 10, height: 5 };
    const { rerender } = render(withDraft(null));
    rerender(withDraft(null, { text: "look at this", seq: 1, images: [picture] }));
    expect(screen.getByAltText("Image 1, 10×5")).toBeTruthy();
  });

  /// The box takes no pictures from a model set to text only, and a note
  /// coming back is no exception: it says where to turn them on instead.
  test("pictures handed back to a text-only model are refused, with the reason", () => {
    const picture: ImagePart = { mediaType: "image/png", data: "PNG", width: 10, height: 5 };
    const { rerender } = render(withDraft(null));
    rerender(withDraft(null, { text: "", seq: 1, images: [picture] }, false));
    expect(screen.getByRole("alert").textContent).toContain("Settings → Models");
    expect(screen.queryAllByRole("img")).toHaveLength(0);
  });

  /// The box holds what one message can carry. What comes back over that is
  /// said — the message it came from has already been cleared, so it cannot
  /// be left out in silence.
  test("pictures that do not fit are said, not dropped without a word", () => {
    const ten: ImagePart[] = Array.from({ length: 10 }, (_, n) => ({ mediaType: "image/png", data: `P${n}`, width: 1, height: 1 }));
    const two: ImagePart[] = Array.from({ length: 2 }, (_, n) => ({ mediaType: "image/png", data: `Q${n}`, width: 1, height: 1 }));
    const { rerender } = render(withDraft(null));
    rerender(withDraft(null, { text: "", seq: 1, images: ten }));
    expect(screen.getAllByRole("img")).toHaveLength(10);

    rerender(withDraft(null, { text: "", seq: 2, images: two }));
    expect(screen.getAllByRole("img")).toHaveLength(10);
    expect(screen.getByRole("alert").textContent).toContain("2 pictures did not fit");
  });

  /// A branch gives its message back; the same text twice is two branches.
  test("replaces what was typed, each time it is handed", () => {
    const { rerender } = render(withDraft(null));
    rerender(withDraft({ text: "try this", seq: 1 }));
    const box = screen.getByRole("textbox") as HTMLTextAreaElement;
    expect(box.value).toBe("try this");

    fireEvent.change(box, { target: { value: "edited" } });
    rerender(withDraft({ text: "try this", seq: 2 }));
    expect(box.value).toBe("try this");
  });

  /// The box is drawn anew when the mode changes. What was handed before is
  /// not applied again — the user may have typed over it since — and what it
  /// was left holding is the draft it comes back with.
  test("a box drawn anew keeps what was left in it, not the text handed before", () => {
    const draft = { text: "try this", seq: 1 };
    const quote = { text: "1 failed", seq: 1 };
    const first = render(withDraft(null));
    first.rerender(withDraft(draft, quote));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "edited" } });
    first.unmount();

    render(withDraft(draft, quote));
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("edited");
  });

  /// A terminal selection is added to the message, not put in its place.
  test("a quote goes after what was typed, each time it is handed", () => {
    const { rerender } = render(withDraft(null));
    rerender(withDraft(null, { text: "```\n1 failed\n```", seq: 1 }));
    const box = screen.getByRole("textbox") as HTMLTextAreaElement;
    expect(box.value).toBe("```\n1 failed\n```");

    fireEvent.change(box, { target: { value: "why did this fail?  " } });
    rerender(withDraft(null, { text: "```\n1 failed\n```", seq: 2 }));
    expect(box.value).toBe("why did this fail?\n\n```\n1 failed\n```");
  });
});

describe("the model row", () => {
  const settings = {
    providers: [
      { id: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", model: "Anthropic/Claude-Sonnet-5", hasApiKey: true },
      { id: "local", baseUrl: "http://127.0.0.1:1234/v1", hasApiKey: false },
    ],
    activeProviderId: "OpenRouter",
    debugLogging: false,
  };

  test("offers provider/model in lower case, the pinned one current, auto for none pinned", () => {
    const { choices, current } = modelChoices(settings, { OpenRouter: ["Anthropic/Claude-Sonnet-5", "openai/gpt-5"] });
    expect(choices.map((c) => c.label)).toEqual([
      "openrouter/anthropic/claude-sonnet-5",
      "openrouter/openai/gpt-5",
      "local/auto",
    ]);
    expect(current?.label).toBe("openrouter/anthropic/claude-sonnet-5");
  });

  /// Adding a provider probes its models, so the list is known right away:
  /// auto must stay the current choice and name the model it would send.
  test("auto with the list known names the model it would send, and stays the current choice", () => {
    const models = modelChoices({ ...settings, activeProviderId: "local" }, { local: ["qwen", "llama"] });
    expect(models.current).toEqual({ providerId: "local", model: null, label: "local/qwen (auto)" });
    expect(models.choices.map((c) => c.label)).toEqual([
      "openrouter/anthropic/claude-sonnet-5",
      "local/qwen (auto)",
      "local/qwen",
      "local/llama",
    ]);
    render(
      <Composer
        draftKey="draft"
        onSend={() => {}}
        onStop={() => {}}
        running={false}
        conversation="agent"
        onConversation={() => {}}
        approvalMode="ask"
        onApprovalMode={() => {}} folderOpen
        models={models}
        onModel={() => {}}
        onEffort={() => {}}
        onLoadModels={() => {}}
        context={null}
        usage={null}
        onCompact={() => {}}
      />,
    );
    expect(document.querySelector(".composer-settings-shrink")?.textContent).toBe("qwen (auto)");
  });

  test("shows the current one, asks for the list on open, and reports the pick", () => {
    const models = modelChoices(settings, { OpenRouter: ["openai/gpt-5"] });
    const picked: string[] = [];
    let loads = 0;
    render(
      <Composer
        draftKey="draft"
        onSend={() => {}}
        onStop={() => {}}
        running={false}
        conversation="agent"
        onConversation={() => {}}
        approvalMode="ask"
        onApprovalMode={() => {}} folderOpen
        models={models}
        onModel={(c) => picked.push(`${c.providerId}|${c.model}`)}
        onEffort={() => {}}
        onLoadModels={() => loads++}
        context={{ instructions: 1_000, tools: 3_000, conversation: 4_000, total: 8_000, limit: 200_000, compactsAt: null }}
        usage={null}
        onCompact={() => {}}
      />,
    );

    openSettings();
    expect(screen.getByTitle("Model").textContent).toContain("openrouter/anthropic/claude-sonnet-5");
    fireEvent.click(screen.getByTitle("Model"));
    expect(loads).toBe(1);
    // Read by provider: the name once, its models under it, the provider no
    // longer repeated on every row.
    const groups = () => [...document.querySelectorAll(".dropdown-group")].map((el) => el.textContent);
    expect(groups()).toEqual(["OpenRouter", "local"]);
    expect(screen.getAllByRole("option").map((option) => option.querySelector(".dropdown-item-label")?.textContent)).toEqual([
      "anthropic/claude-sonnet-5",
      "openai/gpt-5",
      "auto",
    ]);
    press(screen.getByRole("option", { name: /openai\/gpt-5/ }));
    expect(picked).toEqual(["OpenRouter|openai/gpt-5"]);
  });

  /// A level typed by hand in Settings is still the one in force: the stepper
  /// stands on it past High, with the next arrow at its end.
  test("the thinking row steps back from a level typed by hand", () => {
    const models = modelChoices(
      { ...settings, providers: settings.providers.map((p) => ({ ...p, reasoningEffort: "max" })) },
      {},
    );
    const picked: (string | null)[] = [];
    render(
      <Composer
        draftKey="draft"
        onSend={() => {}}
        onStop={() => {}}
        running={false}
        conversation="agent"
        onConversation={() => {}}
        approvalMode="ask"
        onApprovalMode={() => {}} folderOpen
        models={models}
        onModel={() => {}}
        onEffort={(e) => picked.push(e)}
        onLoadModels={() => {}}
        context={null}
        usage={null}
        onCompact={() => {}}
      />,
    );

    openSettings();
    const group = screen.getByRole("group", { name: "Thinking level" });
    expect(group.querySelector(".composer-settings-step-value")?.textContent).toBe("max");
    expect(document.querySelector(".composer-settings-effort")?.getAttribute("data-level")).toBe("other");
    expect(screen.getByRole("button", { name: "Next thinking level" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: "Previous thinking level" }).hasAttribute("disabled")).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Previous thinking level" }));
    expect(picked).toEqual(["high"]);
  });

  /// The folder's index is the panel's first row: it is what a new chat waits
  /// on, while the model and its level are set once.
  test("the index row stands first in the panel", () => {
    render(
      <Composer
        draftKey="draft"
        onSend={() => {}}
        onStop={() => {}}
        running={false}
        conversation="agent"
        onConversation={() => {}}
        approvalMode="ask"
        onApprovalMode={() => {}} folderOpen
        models={modelChoices(settings, {})}
        onModel={() => {}}
        onEffort={() => {}}
        onLoadModels={() => {}}
        index={{ phase: "ready", done: 0, total: 0, embedded: 0, skipped: 0, embeddingError: null, error: null }}
        context={null}
        usage={null}
        onCompact={() => {}}
      />,
    );
    openSettings();
    const first = document.querySelector(".composer-settings-panel")?.firstElementChild;
    expect(first?.className).toContain("composer-settings-status");
    expect(first?.textContent).toContain("Index");
  });

  /// One row ‹ Low ›: steps one level per press, stops at Default, and Default
  /// sends nothing.
  test("the thinking level is a ‹ level › stepper with disabled ends", () => {
    const picked: (string | null)[] = [];
    const at = (effort: string | null) => {
      const m = modelChoices(settings, {});
      return (
        <Composer
          draftKey="draft"
          onSend={() => {}}
          onStop={() => {}}
          running={false}
          conversation="agent"
          onConversation={() => {}}
          approvalMode="ask"
          onApprovalMode={() => {}} folderOpen
          models={{ ...m, effort }}
          onModel={() => {}}
          onEffort={(e) => picked.push(e)}
          onLoadModels={() => {}}
          context={null}
          usage={null}
          onCompact={() => {}}
        />
      );
    };
    const view = render(at(null));
    openSettings();
    expect(screen.getByText("Thinking")).toBeTruthy();
    expect(document.querySelector('[role="slider"]')).toBeNull();
    const group = screen.getByRole("group", { name: "Thinking level" });
    const value = group.querySelector(".composer-settings-step-value");
    const prev = () => screen.getByRole("button", { name: "Previous thinking level" });
    const next = () => screen.getByRole("button", { name: "Next thinking level" });

    expect(value?.textContent).toBe("Default");
    const effortBox = group.closest(".composer-settings-effort")!;
    expect(effortBox.getAttribute("data-level")).toBe("default");
    expect(prev().hasAttribute("disabled")).toBe(true);
    fireEvent.click(prev());
    expect(picked).toEqual([]);

    expect(next().hasAttribute("disabled")).toBe(false);
    fireEvent.click(next());
    expect(picked).toEqual(["low"]);

    // Stepping back from Low returns to Default — and sends nothing.
    view.rerender(at("low"));
    expect(value?.textContent).toBe("Low");
    fireEvent.click(prev());
    expect(picked).toEqual(["low", null]);

    // Each named level carries its own tone for the colour rule.
    for (const level of ["low", "medium", "high"]) {
      view.rerender(at(level));
      expect(effortBox.getAttribute("data-level")).toBe(level);
    }
  });

  /// A fresh chat's row is already four controls: a ring reading zero is one
  /// glyph that tells nothing, and the empty chat's parts are read in Overview.
  test("a ring at zero is not drawn, one with something spent is", () => {
    const { rerender } = render(
      <Composer
        draftKey="draft"
        onSend={() => {}}
        onStop={() => {}}
        running={false}
        conversation="agent"
        onConversation={() => {}}
        approvalMode="ask"
        onApprovalMode={() => {}} folderOpen
        models={{ choices: [], current: null }}
        onModel={() => {}}
        onEffort={() => {}}
        onLoadModels={() => {}}
        context={{ instructions: 0, tools: 0, conversation: 0, total: 0, limit: 200_000, compactsAt: null }}
        usage={null}
        onCompact={() => {}}
      />,
    );
    expect(document.querySelector(".composer-meter")).toBeNull();

    rerender(
      <Composer
        draftKey="draft"
        onSend={() => {}}
        onStop={() => {}}
        running={false}
        conversation="agent"
        onConversation={() => {}}
        approvalMode="ask"
        onApprovalMode={() => {}} folderOpen
        models={{ choices: [], current: null }}
        onModel={() => {}}
        onEffort={() => {}}
        onLoadModels={() => {}}
        context={{ instructions: 1_000, tools: 3_000, conversation: 4_000, total: 8_000, limit: 200_000, compactsAt: null }}
        usage={null}
        onCompact={() => {}}
      />,
    );
    expect(document.querySelector(".composer-meter")).toBeTruthy();
  });

  /// The ring is a number about the turn, so it stands with the other numbers of
  /// it — the model, its thinking — and not among the controls that
  /// write and send.
  test("the context ring sits on the line under the box, beside the model", () => {
    render(
      <Composer
        draftKey="draft"
        onSend={() => {}}
        onStop={() => {}}
        running={false}
        conversation="agent"
        onConversation={() => {}}
        approvalMode="ask"
        onApprovalMode={() => {}} folderOpen
        models={{ choices: [], current: null }}
        onModel={() => {}}
        onEffort={() => {}}
        onLoadModels={() => {}}
        context={{ instructions: 1_000, tools: 3_000, conversation: 4_000, total: 8_000, limit: 200_000, compactsAt: null }}
        usage={null}
        onCompact={() => {}}
      />,
    );
    const ring = screen.getByRole("button", { name: "Context usage: 4%" });
    const meter = ring.closest(".composer-meter");
    expect(meter?.parentElement?.className).toContain("composer-strip");
    expect(document.querySelector(".composer-bar .composer-meter")).toBeNull();
  });

  /// The microphone is the control next to send: the hand is already there for
  /// the button, and the state chips sit to their left.
  test("the microphone stands beside the send button", () => {
    render(
      <Composer
        draftKey="draft"
        onSend={() => {}}
        onStop={() => {}}
        running={false}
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
        dictate
      />,
    );
    const bar = document.querySelector(".composer-bar");
    const mic = bar?.querySelector(".dictate");
    expect(mic).toBeTruthy();
    expect(mic?.nextElementSibling).toBe(bar?.querySelector(".send"));
    expect(bar?.querySelector(".composer-approve")?.compareDocumentPosition(mic!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe("slash commands", () => {
  function withCommands(unavailable?: string, withArguments = false, pending?: string, blocked = false) {
    const ran: string[] = [];
    const sent: string[] = [];
    const commands = [
      { name: "compact", hint: "Fold older history", run: (args: string) => ran.push(`compact:${args}`) },
      { name: "fork", hint: "Copy the chat", unavailable, run: (args: string) => ran.push(`fork:${args}`) },
      ...(withArguments
        ? [{ name: "compare", hint: "Compare two files", argumentHint: "<old> <new>", run: (args: string) => ran.push(`compare:${args}`) }]
        : []),
    ];
    render(
      <Composer
        draftKey="draft"
        onSend={(text) => sent.push(text)}
        onStop={() => {}}
        running={false}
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
        blocked={blocked}
        commands={commands}
        pendingCommands={pending}
      />,
    );
    const box = screen.getByRole("textbox") as HTMLTextAreaElement;
    const type = (text: string) => fireEvent.change(box, { target: { value: text } });
    const key = (code: string, k = code) => fireEvent.keyDown(box, { code, key: k });
    return { ran, sent, box, type, key };
  }

  test("a slash offers every command, and typing narrows them", () => {
    const { type } = withCommands();
    type("/");
    expect(screen.getAllByRole("option").map((o) => o.querySelector(".slash-name")?.textContent)).toEqual([
      "/compact",
      "/fork",
    ]);
    type("/f");
    expect(screen.getAllByRole("option").map((o) => o.querySelector(".slash-name")?.textContent)).toEqual(["/fork"]);
    type("/f ");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  /// A pass folding the history takes the menu too: Enter runs nothing, and
  /// the name stays in the box for after it.
  test("the menu runs nothing while the history is folded", () => {
    const { ran, box, type, key } = withCommands(undefined, false, undefined, true);
    type("/f");
    key("Enter");
    expect(ran).toEqual([]);
    expect(box.value).toBe("/f");

    // A click on the row is the same nothing.
    fireEvent.click(screen.getByRole("option", { name: /fork/ }));
    expect(ran).toEqual([]);
    expect(box.value).toBe("/f");
  });

  test("Enter runs the highlighted command instead of sending it, and the arrows move", () => {
    const { ran, sent, box, type, key } = withCommands();
    type("/");
    key("ArrowDown");
    key("Enter");
    expect(ran).toEqual(["fork:"]);
    expect(sent).toEqual([]);
    expect(box.value).toBe("");
  });

  test("a typed command with arguments runs with them", () => {
    const { ran, type, key } = withCommands();
    type("/compact keep the plan");
    key("Enter");
    expect(ran).toEqual(["compact:keep the plan"]);
  });

  test("a click on a command runs it", () => {
    const { ran, type } = withCommands();
    type("/");
    fireEvent.click(screen.getByRole("option", { name: /compact/ }));
    expect(ran).toEqual(["compact:"]);
  });

  /// Run bare, a command that wants arguments would send its placeholders:
  /// Enter or a click puts it in the box, and Enter then runs what was typed.
  test("a command that takes arguments is put in the box, not run", () => {
    const { ran, box, type, key } = withCommands(undefined, true);
    type("/compar");
    expect(document.querySelector(".slash-keys")?.textContent).toBe("Tab or Enter to fill it in, then type the arguments");
    key("Enter");
    expect(box.value).toBe("/compare ");
    expect(ran).toEqual([]);

    type("/compare a.ts b.ts");
    key("Enter");
    expect(ran).toEqual(["compare:a.ts b.ts"]);

    type("/");
    fireEvent.click(screen.getByRole("option", { name: /compare/ }));
    expect(box.value).toBe("/compare ");
    expect(ran).toEqual(["compare:a.ts b.ts"]);
  });

  test("the menu says what the keys do with the highlighted command", () => {
    const { type, key } = withCommands(undefined, true);
    type("/");
    expect(document.querySelector(".slash-keys")?.textContent).toBe("Enter to run · Tab to fill it in");
    key("ArrowUp");
    expect(document.querySelector(".slash-keys")?.textContent).toBe("Tab or Enter to fill it in, then type the arguments");
  });

  test("Tab completes the name and leaves room for arguments", () => {
    const { ran, box, type, key } = withCommands();
    type("/co");
    key("Tab");
    expect(box.value).toBe("/compact ");
    expect(ran).toEqual([]);
  });

  /// `/tmp is full` is a message about a folder, not a command nobody wrote.
  test("text with a slash but no such command is sent as it is", () => {
    const { ran, sent, type, key } = withCommands();
    type("/tmp is full");
    key("Enter");
    expect(sent).toEqual(["/tmp is full"]);
    expect(ran).toEqual([]);
  });

  test("Escape closes the menu, and Enter then sends what is typed", () => {
    const { ran, sent, type, key } = withCommands();
    type("/x");
    expect(screen.queryByRole("listbox")).toBeNull();
    type("/");
    key("Escape");
    expect(screen.queryByRole("listbox")).toBeNull();
    type("/compact");
    expect(screen.getByRole("listbox")).toBeTruthy();
    key("Escape");
    key("Enter");
    // A command's name is still a command with the menu closed.
    expect(ran).toEqual(["compact:"]);
    expect(sent).toEqual([]);
  });

  test("Enter sends nothing while an IME composes, or with a modifier held", () => {
    const { sent, box, type } = withCommands();
    type("こんにちは");
    fireEvent.keyDown(box, { code: "Enter", key: "Enter", isComposing: true });
    fireEvent.keyDown(box, { code: "Enter", key: "Enter", metaKey: true });
    fireEvent.keyDown(box, { code: "Enter", key: "Enter", ctrlKey: true });
    expect(sent).toEqual([]);
    fireEvent.keyDown(box, { code: "Enter", key: "Enter" });
    expect(sent).toEqual(["こんにちは"]);
  });

  /// Command files are edited outside the app: the list is asked for again
  /// each time the menu opens, not once at start-up.
  test("opening the menu asks for the list again, and shows what to type after a name", () => {
    let asked = 0;
    render(
      <Composer
        draftKey="draft"
        onSend={() => {}}
        onStop={() => {}}
        running={false}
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
        commands={[{ name: "review", hint: "Review a file", argumentHint: "<file>", run: () => {} }]}
        onCommandsOpen={() => asked++}
      />,
    );
    const box = screen.getByRole("textbox");
    fireEvent.change(box, { target: { value: "/" } });
    fireEvent.change(box, { target: { value: "/re" } });
    expect(asked).toBe(1);
    expect(screen.getByRole("option").textContent).toContain("/review <file>");

    // Picked, the arguments still to type show in grey after the text, and
    // go as they are typed.
    fireEvent.change(box, { target: { value: "/review " } });
    expect(document.querySelector(".composer-ghost-hint")?.textContent).toBe("<file>");
    fireEvent.change(box, { target: { value: "/review src/a.ts" } });
    expect(document.querySelector(".composer-ghost")).toBeNull();

    fireEvent.change(box, { target: { value: "" } });
    fireEvent.change(box, { target: { value: "/" } });
    expect(asked).toBe(2);
  });

  /// It stays in the box, and the menu says why, rather than vanishing.
  test("a command that cannot run now says why and keeps the text", () => {
    const { ran, box, type, key } = withCommands("Nothing to fork yet");
    type("/fork");
    expect(screen.getByRole("option").textContent).toContain("Nothing to fork yet");
    key("Enter");
    expect(ran).toEqual([]);
    expect(box.value).toBe("/fork");
  });

  /// The servers' prompts are on their way: the menu says so under what it
  /// has, and stays open for a name none of those matches — it may be one of
  /// the prompts.
  test("while more commands are coming the menu says so, and stays open for a name nothing matches yet", () => {
    const { type } = withCommands(undefined, false, "Loading MCP prompts…");
    type("/");
    expect(screen.getByRole("status").textContent).toBe("Loading MCP prompts…");
    expect(screen.getAllByRole("option")).toHaveLength(2);

    type("/gre");
    expect(screen.queryAllByRole("option")).toEqual([]);
    expect(screen.getByRole("status").textContent).toBe("Loading MCP prompts…");

    type("/gre who");
    expect(screen.queryByRole("status")).toBeNull();
  });

  test("with nothing coming, a name nothing matches closes the menu", () => {
    const { type } = withCommands();
    type("/gre");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  /// Nothing to pick while only the line is shown: the keys do what they do
  /// with the menu closed.
  test("Enter with only the waiting line sends the text, and the arrows move nothing", () => {
    const { type, key, sent, ran } = withCommands(undefined, false, "Loading MCP prompts…");
    type("/gre");
    key("ArrowDown");
    key("Tab");
    key("Enter");
    expect(sent).toEqual(["/gre"]);
    expect(ran).toEqual([]);
  });
});

describe("the box's focus", () => {
  const withFocus = (focus: number) => (
    <Composer
      draftKey="draft"
      onSend={() => {}}
      onStop={() => {}}
      running={false}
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
      focus={focus}
    />
  );

  /// ⌘L and a new chat put the cursor in the box, from wherever it was.
  test("is taken each time it is asked for, and not before", () => {
    const { rerender } = render(withFocus(0));
    const box = screen.getByRole("textbox");
    expect(document.activeElement).not.toBe(box);

    rerender(withFocus(1));
    expect(document.activeElement).toBe(box);

    box.blur();
    rerender(withFocus(2));
    expect(document.activeElement).toBe(box);
  });
});

describe("the queue", () => {
  function queueing(
    running: boolean,
    queued: { id: number; text: string; images?: ImagePart[] }[] = [],
  ) {
    const sent: string[] = [];
    const held: string[] = [];
    const heldPictures: ImagePart[][] = [];
    const taken: number[] = [];
    const ran: string[] = [];
    // The box's whole state, so a test can hand it a picture the way a
    // taken-back note does — through `quote`, which only new values apply.
    const build = (quote: { text: string; seq: number; images?: ImagePart[] } | null = null) => (
      <Composer
        draftKey="draft"
        onSend={(text) => sent.push(text)}
        onQueue={(text, images) => {
          held.push(text);
          heldPictures.push(images);
        }}
        queued={queued}
        onUnqueue={(id) => taken.push(id)}
        onStop={() => {}}
        running={running}
        imagesEnabled
        quote={quote}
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
        commands={[{ name: "compact", hint: "Fold", run: (args: string) => ran.push(args) }]}
      />
    );
    const view = render(build());
    const box = screen.getByRole("textbox") as HTMLTextAreaElement;
    const altEnter = (text: string) => {
      fireEvent.change(box, { target: { value: text } });
      fireEvent.keyDown(box, { code: "Enter", key: "Enter", altKey: true });
    };
    return { ...view, build, sent, held, heldPictures, taken, ran, box, altEnter };
  }

  /// A message held for after the turn carries its pictures too: left in the
  /// box they would ride along with whatever is typed next.
  test("a held message takes its pictures with it", () => {
    const picture: ImagePart = { mediaType: "image/png", data: "PNG", width: 4, height: 3 };
    const { build, rerender, held, heldPictures, altEnter } = queueing(true);
    rerender(build({ text: "", seq: 1, images: [picture] }));
    expect(screen.getByAltText("Image 1, 4×3")).toBeTruthy();

    altEnter("look at this");
    expect(held).toEqual(["look at this"]);
    expect(heldPictures).toEqual([[picture]]);
    expect(screen.queryAllByRole("img")).toHaveLength(0);
  });

  /// With nothing typed around it, the held message is the picture.
  test("a picture alone can be held for after the turn", () => {
    const picture: ImagePart = { mediaType: "image/png", data: "PNG", width: 4, height: 3 };
    const { build, rerender, held, heldPictures, altEnter } = queueing(true);
    rerender(build({ text: "", seq: 1, images: [picture] }));

    altEnter("");
    expect(held).toEqual([""]);
    expect(heldPictures).toEqual([[picture]]);
  });

  test("Alt+Enter during a turn holds the message instead of steering with it", () => {
    const { sent, held, box, altEnter } = queueing(true);
    altEnter("then update the docs");
    expect(held).toEqual(["then update the docs"]);
    expect(sent).toEqual([]);
    expect(box.value).toBe("");
  });

  test("with nothing running there is nothing to wait for: it is sent", () => {
    const { sent, held, altEnter } = queueing(false);
    altEnter("hello");
    expect(sent).toEqual(["hello"]);
    expect(held).toEqual([]);
  });

  test("a command is run, not queued", () => {
    const { held, ran, altEnter } = queueing(true);
    altEnter("/compact now");
    expect(ran).toEqual(["now"]);
    expect(held).toEqual([]);
  });

  test("what waits is listed, and a row can be taken back", () => {
    const { taken } = queueing(true, [
      { id: 1, text: "first" },
      { id: 2, text: "second" },
    ]);
    const list = screen.getByRole("list", { name: "Queued messages" });
    expect([...list.querySelectorAll(".composer-queue-text")].map((el) => el.textContent)).toEqual(["first", "second"]);
    fireEvent.click(screen.getAllByRole("button", { name: "Back to the message box" })[1]);
    expect(taken).toEqual([2]);
  });

  /// A message can be a picture with nothing typed around it: the row has to
  /// say something, and what it says is that it is a picture.
  test("a message that is only a picture is listed as one", () => {
    const picture: ImagePart = { mediaType: "image/png", data: "PNG", width: 4, height: 3 };
    queueing(true, [{ id: 1, text: "", images: [picture] }]);
    expect(screen.getByRole("button", { name: "1 picture" })).toBeTruthy();
  });

  test("a message of several pictures says how many", () => {
    const picture: ImagePart = { mediaType: "image/png", data: "PNG", width: 4, height: 3 };
    const two: ImagePart = { mediaType: "image/png", data: "PNG", width: 5, height: 3 };
    queueing(true, [{ id: 1, text: "", images: [picture, two] }]);
    expect(screen.getByRole("button", { name: "2 pictures" })).toBeTruthy();
  });

  /// What was typed stays first and the picture is said after it, in a note
  /// and in a held message alike.
  test("a row with words says it carries a picture too", () => {
    const picture: ImagePart = { mediaType: "image/png", data: "PNG", width: 4, height: 3 };
    queueing(true, [{ id: 1, text: "then the docs", images: [picture] }]);
    expect(screen.getByRole("button", { name: "then the docs · 1 picture" })).toBeTruthy();
  });

  /// What a row is and when it is read is said on it, not in a tooltip; a long
  /// one opens whole on a click, one at a time.
  test("a row says what it is and when it is read, and opens whole on a click", () => {
    queueing(true, [
      { id: 1, text: "use the helper" },
      { id: 2, text: "then the docs" },
    ]);
    const list = screen.getByRole("list", { name: "Queued messages" });
    expect([...list.querySelectorAll(".composer-queue-kind")].map((el) => el.textContent)).toEqual(["Queued", "Queued"]);
    expect([...list.querySelectorAll(".composer-queue-when")].map((el) => el.textContent)).toEqual(["After this turn", "After this turn"]);

    const [note, queued] = [screen.getByRole("button", { name: "use the helper" }), screen.getByRole("button", { name: "then the docs" })];
    fireEvent.click(note);
    expect(note.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(queued);
    expect([note.getAttribute("aria-expanded"), queued.getAttribute("aria-expanded")]).toEqual(["false", "true"]);
    fireEvent.click(queued);
    expect(queued.getAttribute("aria-expanded")).toBe("false");
  });
});

describe("the draft a chat keeps", () => {
  const boxFor = (key: string, onSend: (text: string) => void = () => {}) => (
    <Composer
      draftKey={key}
      onSend={onSend}
      onStop={() => {}}
      running={false}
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
  const type = (text: string) => fireEvent.change(screen.getByRole("textbox"), { target: { value: text } });
  const value = () => (screen.getByRole("textbox") as HTMLTextAreaElement).value;

  /// The box belongs to a chat, not to the window: what was typed in one waits
  /// there, and the next chat starts with its own text — nothing or its own.
  test("each chat finds its own text, and only its own", () => {
    const a = chatDraftKey("agent", "a");
    const b = chatDraftKey("agent", "b");
    const { rerender } = render(boxFor(a));

    type("про первый");
    rerender(boxFor(b));
    expect(value()).toBe("");

    type("про второй");
    rerender(boxFor(a));
    expect(value()).toBe("про первый");
    rerender(boxFor(b));
    expect(value()).toBe("про второй");
  });

  /// A chat not saved yet is one slot per mode: what was typed in a new chat is
  /// in the next new one, and not in a chat opened from the list.
  test("a chat opened from the list does not take the new chat's text", () => {
    const { rerender } = render(boxFor(chatDraftKey("agent", null)));
    type("новый чат");
    rerender(boxFor(chatDraftKey("agent", "a")));
    expect(value()).toBe("");
    rerender(boxFor(chatDraftKey("agent", null)));
    expect(value()).toBe("новый чат");
  });

  /// Sent, the text is the turn's: nothing is kept for the next visit.
  test("a message sent leaves no draft behind", () => {
    const sent: string[] = [];
    const key = chatDraftKey("agent", "a");
    const { rerender } = render(boxFor(key, (text) => sent.push(text)));
    type("сделай");
    expect(readChatDraft(key)).toBe("сделай");
    fireEvent.keyDown(screen.getByRole("textbox"), { code: "Enter", key: "Enter" });
    expect(sent).toEqual(["сделай"]);
    expect(readChatDraft(key)).toBe("");

    rerender(boxFor(chatDraftKey("agent", "b")));
    rerender(boxFor(key));
    expect(value()).toBe("");
  });

  /// A draft is not being typed: one that starts like a command opens no menu
  /// where the box appears, and asks for no list of commands, until a key is
  /// pressed — the same as a menu closed with Escape.
  test("a restored draft does not open the command menu by itself", () => {
    let asked = 0;
    const key = chatDraftKey("agent", "a");
    localStorage.setItem(key, "/rev");
    render(
      <Composer
        draftKey={key}
        onSend={() => {}}
        onStop={() => {}}
        running={false}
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
        commands={[{ name: "review", hint: "Review a file", run: () => {} }]}
        onCommandsOpen={() => asked++}
      />,
    );
    expect(value()).toBe("/rev");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(asked).toBe(0);

    type("/revi");
    expect(screen.getByRole("listbox")).toBeTruthy();
    expect(asked).toBe(1);
  });

  /// A command can start another chat — `/fork` does. What was in the box
  /// belongs to the chat it was typed in, and the box it moves to is not that
  /// one, so the draft goes with the message the command sent.
  test("a command that starts another chat leaves no draft behind", () => {
    const first = chatDraftKey("agent", "a");
    function Forking() {
      const [key, setKey] = useState(first);
      return (
        <Composer
          draftKey={key}
          onSend={() => {}}
          onStop={() => {}}
          running={false}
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
          commands={[{ name: "fork", hint: "Copy the chat", run: () => setKey(chatDraftKey("agent", null)) }]}
        />
      );
    }
    render(<Forking />);
    type("/fork");
    expect(readChatDraft(first)).toBe("/fork");

    fireEvent.keyDown(screen.getByRole("textbox"), { code: "Enter", key: "Enter" });
    expect(readChatDraft(first)).toBe("");
    expect(value()).toBe("");
  });
});

describe("a box whose history is being folded", () => {
  const box = (blocked: boolean, sent: string[]) => (
    <Composer
      draftKey="folding"
      onSend={(text) => sent.push(text)}
      onStop={() => {}}
      running={false}
      blocked={blocked}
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

  /// The pass is the box's: Enter and the button do nothing for as long as it
  /// runs, and what was typed stays there rather than going out with the
  /// history the fold is rewriting.
  test("a message typed then stays in the box, and the button says why", () => {
    const sent: string[] = [];
    render(box(true, sent));
    const area = screen.getByRole("textbox") as HTMLTextAreaElement;
    fireEvent.change(area, { target: { value: "hold this" } });

    fireEvent.keyDown(area, { code: "Enter", key: "Enter" });
    expect(sent).toEqual([]);
    expect(area.value).toBe("hold this");

    const button = document.querySelector(".send") as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.getAttribute("title")).toBe("Folding the history into a summary — sending waits for it");
    press(button);
    expect(sent).toEqual([]);
    expect(area.value).toBe("hold this");
  });

  test("and it goes once the pass has ended", () => {
    const sent: string[] = [];
    const view = render(box(true, sent));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "hold this" } });

    view.rerender(box(false, sent));
    fireEvent.keyDown(screen.getByRole("textbox"), { code: "Enter", key: "Enter" });
    expect(sent).toEqual(["hold this"]);
  });
});

describe("what the empty box asks for", () => {
  const box = (props: { placeholder?: string; running?: boolean } = {}) =>
    render(
      <Composer
        draftKey="draft"
        onSend={() => {}}
        onStop={() => {}}
        running={props.running ?? false}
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
        placeholder={props.placeholder}
      />,
    );

  test("its own line by default, and the one it is given on a start screen", () => {
    const { unmount } = box();
    expect(screen.getByRole("textbox").getAttribute("placeholder")).toBe("Describe your task…");
    unmount();
    box({ placeholder: "Ask anything, or describe a task…" });
    expect(screen.getByRole("textbox").getAttribute("placeholder")).toBe("Ask anything, or describe a task…");
  });

  /// A turn under way is about adding to it, whatever the screen was asking.
  test("a running turn says how to add to it, start screen or not", () => {
    box({ placeholder: "Ask anything, or describe a task…", running: true });
    expect(screen.getByRole("textbox").getAttribute("placeholder")).toMatch(/^Add something — /);
  });
});

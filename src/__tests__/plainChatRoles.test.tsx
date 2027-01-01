import { afterAll, describe, expect, mock, test } from "bun:test";
import { fireEvent, render, screen } from "@testing-library/react";
import { t } from "../lib/ui/i18n";

// Who the model is in Chat mode: the same menu the agent picks its folder with,
// at the left of the card's top row. One role per chat — what was said was said
// to it — so once the chat has started its role is shown and locked.

mock.module("@tauri-apps/api/core", () => ({
  invoke: () => Promise.resolve(null),
  transformCallback: (callback: unknown) => callback,
}));
mock.module("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ onDragDropEvent: () => Promise.resolve(() => {}) }),
}));
mock.module("@tauri-apps/api/event", () => ({ listen: () => Promise.resolve(() => {}) }));

(window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
afterAll(() => {
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});

const { PlainChat } = await import("../components/chat/PlainChat");
const { emptyTurn } = await import("../lib/chatTurnReducer");

type Chat = Parameters<typeof PlainChat>[0]["chat"];
type Kube = Parameters<typeof PlainChat>[0]["kube"];

const ROLES = [
  { id: "assistant" as const, name: "Assistant", description: "Answers in text" },
  { id: "kubernetes" as const, name: "Kubernetes", description: "Reads the cluster" },
  { id: "prototype" as const, name: "Prototype", description: "Builds a page" },
];

const screenWith = (started: boolean, picked: string[] = []) => {
  const chat = {
    chatId: "c1",
    role: "assistant" as const,
    roles: ROLES,
    turn: { ...emptyTurn(), status: "done" as const, blocks: started ? [{ kind: "user" as const, id: "u0", text: "hi" }] : [] },
    busy: false,
    draft: null,
    preview: null,
    branchable: null,
    error: null,
    kube: null,
    context: null,
    spent: null,
    send: () => {},
    decide: () => {},
    stop: () => {},
    setRole: (id: string) => picked.push(id),
    setPin: () => {},
  };
  render(
    <PlainChat
      chat={chat as unknown as Chat}
      focus={0}
      models={{ choices: [], current: null }}
      onModel={() => {}}
      onEffort={() => {}}
      onLoadModels={() => {}}
      kube={{ configs: [], pick: () => {} } as unknown as Kube}
      onSetUpKube={() => {}}
      onCompact={() => {}}
    />,
  );
  return picked;
};

const trigger = () => document.querySelector(".plain-tab .chip") as HTMLButtonElement;

describe("the role menu in Chat mode's card", () => {
  test("picks the role before the first message, and says what each is for", () => {
    const picked = screenWith(false);
    expect(trigger().textContent).toBe("Assistant");
    expect(trigger().getAttribute("title")).toBe(t("ui.role.assistant.detail"));

    fireEvent.click(trigger());
    const list = screen.getByRole("listbox", { name: "Role" });
    expect([...list.querySelectorAll(".dropdown-item-label")].map((el) => el.textContent)).toEqual(["Assistant", "Kubernetes", "Prototype"]);
    // Each says what the role is for: the catalog's line by the role's id, the
    // backend's own words only for a role this build has no text for.
    expect(list.querySelector(".dropdown-item .hint")?.textContent).toBe(t("ui.role.assistant.detail"));

    fireEvent.click(screen.getByRole("option", { name: /Prototype/ }));
    expect(picked).toEqual(["prototype"]);
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  test("a chat under way keeps its own role: one name, and the menu does not open", () => {
    const picked = screenWith(true);
    expect(trigger().textContent).toBe("Assistant");
    expect(trigger().getAttribute("aria-disabled")).toBe("true");
    expect(trigger().getAttribute("title")).toContain("start a new chat");
    fireEvent.click(trigger());
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(picked).toEqual([]);
  });

  /// Where the folder stands in the agent's box: inside the card's top row,
  /// first before the model — not a row of chips under the card.
  test("stands in the card's top row, with no chips under the card", () => {
    screenWith(false);
    const tab = document.querySelector(".plain-composer > .plain-tab")!;
    expect(tab.firstElementChild?.className).toBe("dropdown-wrap");
    expect(document.querySelector(".plain-roles")).toBeNull();
    expect(document.querySelectorAll(".plain-role").length).toBe(0);
  });
});

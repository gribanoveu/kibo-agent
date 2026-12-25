import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { EditorView } from "@codemirror/view";
import { closeCompletion, currentCompletions } from "@codemirror/autocomplete";
import type { HttpHistoryEntry, HttpResponseView, HttpScriptDraft, HttpScriptState } from "../lib/pages/http/httpCommands";
import type { Environment } from "../lib/pages/http/httpClient";

// The API page on its stores: a collection, its requests and an environment
// with a secret the page has only ever seen masked.

const FILE = {
  info: { name: "Orders API", schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json" },
  variable: [{ key: "orderId", value: "9" }],
  item: [
    { id: "r1", name: "Create order", event: [{ listen: "prerequest", script: { exec: ["pm.environment.set('t', 1);"] } }], request: { method: "POST", url: "{{baseUrl}}/orders", description: { content: "Creates an order", type: "text/markdown" } } },
    { id: "r2", name: "Health", request: "{{baseUrl}}/health" },
    { id: "r4", name: "Me", request: { method: "GET", url: "{{baseUrl}}/me", auth: { type: "bearer", bearer: [{ key: "token", value: "{{apiToken}}" }] } } },
    { id: "r3", name: "Upload", request: { method: "POST", url: "{{baseUrl}}/files", body: { mode: "graphql", graphql: {} } } },
  ],
};

const STAGE: Environment = {
  id: "stage",
  name: "Stage",
  variables: [
    { key: "baseUrl", value: "https://stage.test", secret: false, enabled: true },
    { key: "token", value: "•••", secret: true, enabled: true },
  ],
};

/** The environment as the backend keeps it: a secret's value itself, which only the eye is given. */
const STORED: Environment = { ...STAGE, variables: [STAGE.variables[0], { ...STAGE.variables[1], value: "hunter2" }] };

/** As the page gets it: a secret's value never — the mask instead. */
const forWindow = (e: Environment): Environment => ({ ...e, variables: e.variables.map((v) => (v.secret ? { ...v, value: "•••" } : v)) });

const ENTRY: HttpHistoryEntry = {
  id: "h1",
  at: 1,
  environment: "Stage",
  agentChat: null,
  templateUrl: "{{baseUrl}}/health",
  requestId: "r2",
  request: { method: "GET", url: "https://stage.test/health", headers: [["Authorization", "Bearer •••"]], body: null },
  outcome: { kind: "response", status: 200, headers: [["content-type", "application/json"]], url: "https://stage.test/health", elapsedMs: 4 },
  responseBody: '{"ok": true}',
};

let calls: { command: string; args?: Record<string, unknown> }[] = [];
/** The collection's `variable` rows as the file has them after its set was edited; a test's set lives here. */
let collectionVariables: { key: string; value: string; type?: string }[] = [];
/** The environment as the backend keeps it: saved by the form, written by a script. */
let stage: Environment = structuredClone(STAGE);
let holdSends = false;
/** The collection's scripts as the backend says, turned on and off by `http_scripts_set`. */
let states: HttpScriptState[] = [];
/** Script saves kept waiting, each let go by the test; null lets them through. */
let scriptSaves: (() => void)[] | null = null;
let jar: { domain: string; path: string; name: string; expiresAt?: number | null }[] = [];
/** The chats' drafts, as `http_drafts` lists them. */
let drafts: HttpScriptDraft[] = [];
/** The environment's certificate files, as the backend keeps them. */
let certs: { name: string; pem: string }[] = [];
/** What `http_cert_fetch` hands back; null is a stand that handed back nothing. */
let fetched: Record<string, unknown> | null = null;
/** Where the save dialog says; null is cancelled. */
let savedTo: string | null = null;
/** What the save dialog was offered — the name and the extension the page picked. */
let saveDialog: { defaultPath?: string; filters?: { extensions: string[] }[] } | null = null;
/** What `http_response_last` hands back when a tab or a save asks; null is nothing kept. */
let stored: HttpResponseView | null = null;
/** Reads held in flight, so a test can close the tab or the sheet first. */
let holdResponse = false;
const heldResponses: ((view: unknown) => void)[] = [];
let holdHistory = false;
const heldHistories: ((entries: unknown) => void)[] = [];
const heldSends: ((view: unknown) => void)[] = [];
/** A chat's post-response draft of "Create order", run on a send of it. */
const DRAFT: HttpScriptDraft = {
  collection: "c",
  request: "r1",
  name: "Orders API / Create order",
  listen: "test",
  chat: "chat-1",
  chatTitle: "Check orders",
  environment: "Stage",
  code: "pm.test('made', () => pm.response.to.have.status(201));",
  at: 1,
  report: {
    exchange: "h9",
    ranOn: "POST https://stage.test/orders → 200",
    masked: ["$.token"],
    supplied: ["orderId"],
    hidden: [],
    tests: [{ name: "made", passed: false, skipped: false, error: "expected 200 to be 201" }],
    console: [],
    error: null,
    skipped: false,
    writes: [{ scope: "environment", key: "orderId", value: "7" }],
    sends: [
      { method: "GET", url: "https://elsewhere.test/x", masked: false, foreign: true },
      { method: "POST", url: "https://stage.test/sign", masked: true, foreign: false },
      { method: "GET", url: "https://stage.test/ok", masked: false, foreign: false },
    ],
    request: [],
    requestError: null,
  },
};
let answer: HttpResponseView;
const reported = (scripts: Partial<HttpResponseView["scripts"]>): HttpResponseView => ({
  at: 1,
  environment: null,
  outcome: { kind: "response", status: 200, headers: [], url: "http://x", elapsedMs: 5 },
  body: "ok",
  size: 2,
  scripts: { off: [], tests: [], console: [], changed: false, ...scripts },
});

mock.module("@tauri-apps/api/core", () => ({
  invoke: (command: string, args?: Record<string, unknown>) => {
    calls.push({ command, args });
    if (command === "http_collection_list")
      return Promise.resolve([{ id: "c", file: { ...structuredClone(FILE), variable: [...structuredClone(FILE.variable), ...structuredClone(collectionVariables)] }, error: null }]);
    if (command === "http_environment_list") return Promise.resolve({ environments: [forWindow(stage)], globals: [] });
    if (command === "http_history_list") return holdHistory ? new Promise((resolve) => heldHistories.push(resolve)) : Promise.resolve([ENTRY]);
    if (command === "http_scripts") return Promise.resolve(structuredClone(states));
    if (command === "http_script_save" && scriptSaves) return new Promise((done) => scriptSaves!.push(() => done(null)));
    if (command === "http_script_save") {
      // As the backend: an edit keeps a script on as it was, a new one is off (decision 5), blank takes it away.
      const { requestId, listen, code } = args as { requestId: string; listen: "prerequest" | "test"; code: string };
      const was = states.find((s) => s.item === requestId && s.listen === listen);
      states = states.filter((s) => s !== was);
      if (code.trim()) states.push({ item: requestId, listen, codes: [code], hashes: [`h:${code}`], on: was?.on ?? false });
      return Promise.resolve(null);
    }
    if (command === "http_drafts") return Promise.resolve(structuredClone(drafts));
    if (command === "http_draft_apply" || command === "http_draft_reject") {
      // As the backend: the draft shown, by its key and code — one written since is another.
      const shown = args!.draft as Pick<HttpScriptDraft, "collection" | "request" | "listen" | "chat" | "code">;
      const found = drafts.find((d) => d.collection === shown.collection && d.request === shown.request && d.listen === shown.listen && d.chat === shown.chat && d.code === shown.code);
      if (command === "http_draft_apply" && !found) return Promise.reject("The draft changed or is gone — look at it again.");
      drafts = drafts.filter((d) => d !== found);
      if (command === "http_draft_apply") {
        states = states.filter((s) => !(s.item === shown.request && s.listen === shown.listen));
        states.push({ item: shown.request, listen: shown.listen, codes: [shown.code], hashes: [`h:${shown.code}`], on: true });
      }
      return Promise.resolve(null);
    }
    if (command === "http_scripts_set") {
      const hashes = args!.hashes as string[];
      if (hashes.includes("stale")) return Promise.reject("The collection's scripts changed — look at them again.");
      states = states.map((s) => (s.hashes.some((h) => hashes.includes(h)) ? { ...s, on: args!.on as boolean } : s));
      return Promise.resolve(null);
    }
    if (command === "http_cookies") return Promise.resolve(jar);
    if (command === "http_cookie_delete") {
      jar = jar.filter((c) => c.name !== args!.name);
      return Promise.resolve(null);
    }
    if (command === "http_cookies_clear") {
      jar = [];
      return Promise.resolve(null);
    }
    if (command === "http_collection_new") return Promise.resolve({ id: "c2", file: { info: { name: args!.name }, item: [] }, error: null });
    if (command === "http_send") {
      if (args!.requestId === "r3") return Promise.reject("a graphql body is kept from Postman and not sent yet");
      return holdSends ? new Promise<HttpResponseView>((resolve) => heldSends.push(resolve)) : Promise.resolve(answer);
    }
    if (command === "http_response_last") return holdResponse ? new Promise((resolve) => heldResponses.push(resolve)) : Promise.resolve(stored);
    if (command === "http_set") {
      // As the backend: `hdr.<set>.<key>` rows by set — not a secret one — each with its count.
      const sets: { name: string; rows: { key: string; value: string; uses: number }[] }[] = [];
      for (const v of collectionVariables) {
        const rest = v.type === "secret" ? null : v.key.startsWith("hdr.") ? v.key.slice(4) : null;
        const dot = rest?.indexOf(".") ?? -1;
        if (rest === null || dot <= 0) continue;
        const name = rest.slice(0, dot);
        const key = rest.slice(dot + 1);
        const found = sets.find((set) => set.name === name);
        const row = { key, value: v.value, uses: 1 };
        if (found) found.rows.push(row);
        else sets.push({ name, rows: [row] });
      }
      return Promise.resolve(sets);
    }
    if (command === "http_set_row_save") {
      const { set, key, value } = args as { set: string; key: string; value: string };
      const found = collectionVariables.find((v) => v.key === `hdr.${set}.${key}`);
      if (found) found.value = value;
      else collectionVariables.push({ key: `hdr.${set}.${key}`, value });
      return Promise.resolve(null);
    }
    if (command === "http_set_row_delete") {
      collectionVariables = collectionVariables.filter((v) => v.key !== `hdr.${args!.set as string}.${args!.key as string}`);
      return Promise.resolve(null);
    }
    if (command === "http_set_key_rename") {
      const { set, from, to } = args as { set: string; from: string; to: string };
      const row = collectionVariables.find((v) => v.key === `hdr.${set}.${from}`);
      if (row) row.key = `hdr.${set}.${to}`;
      return Promise.resolve(null);
    }
    if (command === "http_set_rename") {
      const { from, to } = args as { from: string; to: string };
      collectionVariables = collectionVariables.map((v) =>
        v.key.startsWith(`hdr.${from}.`) && v.type !== "secret" ? { ...v, key: `hdr.${to}.${v.key.slice(`hdr.${from}.`.length)}` } : v,
      );
      return Promise.resolve(null);
    }
    if (command === "http_set_delete") {
      const set = args!.set as string;
      collectionVariables = collectionVariables.filter((v) => v.type === "secret" || !v.key.startsWith(`hdr.${set}.`));
      return Promise.resolve(null);
    }
    if (command === "http_environment_secret") {
      const found = stage.variables.find((v) => v.secret && v.key === args!.key);
      return found ? Promise.resolve(found.value) : Promise.reject(new Error(`${args!.key} is not a saved secret`));
    }
    if (command === "http_certs") return Promise.resolve(certs.map((c) => ({ name: c.name, certificates: c.pem.split("-----BEGIN CERTIFICATE-----").length - 1 })));
    if (command === "http_cert_fetch") {
      if (!fetched) return Promise.reject(`no certificate came back from ${args!.address}: connection refused`);
      return Promise.resolve(structuredClone(fetched));
    }
    if (command === "http_cert_add") {
      // As the backend: what is no certificate is refused — a DER one's base64 starts `MII` — and a name taken is numbered.
      const { name, pem } = args as { name: string; pem: string };
      if (!pem.includes("\nMII")) return Promise.reject("the certificate: what is in it is not a certificate");
      const stem = name || "certificate";
      const named = certs.some((c) => c.name === stem) ? `${stem} 2` : stem;
      certs.push({ name: named, pem });
      return Promise.resolve(named);
    }
    if (command === "http_cert_delete") {
      certs = certs.filter((c) => c.name !== args!.name);
      return Promise.resolve(null);
    }
    if (command === "http_environment_save") {
      // As the backend: a stored secret sent back empty or masked keeps its value, even when the
      // edit unmarks it; a mask with nothing stored under its name is refused, not saved as empty.
      const env = args!.environment as Environment;
      const variables: Environment["variables"] = [];
      for (const v of env.variables) {
        const old = stage.variables.find((s) => s.secret && s.key === v.key);
        if (old && (v.value === "" || v.value === "•••")) variables.push({ ...v, value: old.value });
        else if (v.value === "•••") return Promise.reject(new Error(`${v.key} came back masked with no saved value to keep — type its value again`));
        else variables.push(v);
      }
      stage = { ...env, variables };
      return Promise.resolve(null);
    }
    return Promise.resolve(null);
  },
  transformCallback: (callback: unknown) => callback,
}));

/** Who listens on `http:changed`: a test tells them the backend changed. */
const told = new Set<() => void>();
mock.module("@tauri-apps/plugin-dialog", () => ({
  save: (offered: { defaultPath?: string; filters?: { extensions: string[] }[] }) => {
    saveDialog = offered;
    return Promise.resolve(savedTo);
  },
  open: () => Promise.resolve(null),
}));

mock.module("@tauri-apps/api/event", () => ({
  listen: (_channel: string, handler: () => void) => {
    told.add(handler);
    return Promise.resolve(() => told.delete(handler));
  },
}));

(window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
afterAll(() => {
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});

const { HttpPage } = await import("../components/pages/http/HttpPage");
const { useHttpClient } = await import("../hooks/pages/http/useHttpClient");
const { IS_MAC } = await import("../lib/shortcuts");

const MOD = IS_MAC ? { metaKey: true } : { ctrlKey: true };
const sendButton = () => screen.getByRole("button", { name: "Send" }) as HTMLButtonElement;
const called = (command: string) => calls.filter((c) => c.command === command).map((c) => c.args);

/** The page with its collection read, `tab` open in a tab. */
async function shown(tab?: string) {
  if (tab) {
    localStorage.setItem("http.tabs", JSON.stringify([tab]));
    localStorage.setItem("http.active", JSON.stringify(tab));
  }
  render(<HttpPage />);
  await screen.findByText("Orders API");
}

beforeEach(() => {
  localStorage.clear();
  calls = [];
  stage = structuredClone(STORED);
  holdSends = false;
  states = [];
  scriptSaves = null;
  jar = [];
  drafts = [];
  certs = [];
  fetched = null;
  savedTo = null;
  saveDialog = null;
  stored = null;
  holdResponse = false;
  heldResponses.length = 0;
  holdHistory = false;
  heldHistories.length = 0;
  heldSends.length = 0;
  collectionVariables = [];
  answer = reported({});
});

describe("the API page", () => {
  test("the jar lists what each domain set, and a cookie or all of them go", async () => {
    jar = [
      { domain: "a.test", path: "/", name: "sid", expiresAt: null },
      { domain: "b.test", path: "/app", name: "theme", expiresAt: 1_900_000_000_000 },
    ];
    await shown();
    fireEvent.click(screen.getByRole("button", { name: "Cookies" }));
    expect((await screen.findByText("a.test")) !== null).toBe(true);
    expect(screen.getByText("When cleared") !== null).toBe(true);
    expect(screen.getByText("/app") !== null).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Delete sid" }));
    await waitFor(() => expect(called("http_cookie_delete")).toEqual([{ domain: "a.test", path: "/", name: "sid" }]));
    await waitFor(() => expect(screen.queryByText("a.test") === null).toBe(true));

    fireEvent.click(screen.getByRole("button", { name: "Clear all" }));
    expect((await screen.findByText(/No cookies yet/)) !== null).toBe(true);
    expect(called("http_cookies_clear").length).toBe(1);
  });

  /// The stand's own failure is drawn from the catalog, not from the English
  /// message the backend happened to send (`docs/73-http-page-interface-language.md`, HT-2).
  test("a stand's own failure is drawn from the catalog", async () => {
    answer = {
      ...reported({}),
      outcome: { kind: "failed", error: { code: "http.stand.no_response", params: { seconds: "30" }, message: "RAW" } },
    };
    await shown("r2");
    fireEvent.click(sendButton());
    expect((await screen.findByText("no response in 30 s")) !== null).toBe(true);
    expect(screen.queryByText("RAW") === null).toBe(true);
  });

  test("oauth2 is set up on the Auth tab and goes with the send", async () => {
    await shown("r1");
    fireEvent.click(screen.getByRole("tab", { name: "Auth" }));
    fireEvent.click(screen.getByRole("button", { name: /Inherit/i }));
    fireEvent.click(await screen.findByRole("option", { name: /OAuth 2.0/ }));
    expect(screen.getByText("Client credentials") !== null).toBe(true);
    fireEvent.change(screen.getByLabelText("Token URL"), { target: { value: "{{baseUrl}}/token" } });
    fireEvent.change(screen.getByLabelText("Client ID"), { target: { value: "app" } });
    expect(screen.queryByLabelText("Username") === null).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Client credentials" }));
    fireEvent.click(await screen.findByRole("option", { name: "Password" }));
    expect(screen.getByLabelText("Username") !== null).toBe(true);

    fireEvent.click(sendButton());
    await waitFor(() => expect(called("http_send").length).toBe(1));
    const sent = called("http_send")[0]!.request as { auth: { type: string; oauth2: { key: string; value: string }[] } };
    expect(sent.auth.type).toBe("oauth2");
    expect(Object.fromEntries(sent.auth.oauth2.map((r) => [r.key, r.value]))).toEqual({ grant_type: "password_credentials", accessTokenUrl: "{{baseUrl}}/token", clientId: "app" });
  });

  test("a form is typed on the Body tab and goes with the send", async () => {
    await shown("r1");
    fireEvent.click(screen.getByRole("tab", { name: "Body" }));
    fireEvent.click(screen.getByRole("radio", { name: "form-data" }));
    fireEvent.change(screen.getByLabelText("Field"), { target: { value: "name" } });
    fireEvent.click(sendButton());
    await waitFor(() => expect(called("http_send").length).toBe(1));
    expect(called("http_send")[0]!.request).toMatchObject({ body: { mode: "formdata", formdata: [{ key: "name", value: "", type: "text" }] } });
  });

  test("renaming selects the name once, and renames the collection on the backend", async () => {
    await shown();
    fireEvent.click(screen.getByLabelText("Actions for Orders API"));
    fireEvent.click(screen.getByRole("option", { name: /Rename/ }));
    const input = screen.getByLabelText("Name") as HTMLInputElement;
    const select = spyOn(HTMLInputElement.prototype, "select");
    fireEvent.change(input, { target: { value: "Orders API v2" } });
    fireEvent.change(input, { target: { value: "Orders API v23" } });
    expect(select).not.toHaveBeenCalled();
    select.mockRestore();
    expect(input.value).toBe("Orders API v23");
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    expect(screen.getByText("Orders API v23")).toBeDefined();
    await waitFor(() => expect(called("http_item_rename")).toEqual([{ collection: "c", id: "c", name: "Orders API v23" }]));
  });

  test("a new collection or request is made only once its name is confirmed", async () => {
    await shown();
    fireEvent.click(screen.getByLabelText("New collection"));
    expect(screen.getByRole("dialog", { name: "New collection" })).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByLabelText("Actions for Orders API"));
    fireEvent.click(screen.getByRole("option", { name: /New request/ }));
    expect(screen.getByRole("dialog", { name: "New request" })).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await new Promise((r) => setTimeout(r, 20));
    expect(called("http_collection_new")).toEqual([]);
    expect(called("http_item_add")).toEqual([]);

    fireEvent.click(screen.getByLabelText("New collection"));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Billing" } });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    expect(await screen.findByText("Billing")).toBeDefined();
    expect(called("http_collection_new")).toEqual([{ name: "Billing" }]);
    expect(called("http_item_rename")).toEqual([]);
  });

  test("what is open in the tree is open again when the page comes back", async () => {
    await shown();
    expect(screen.queryByText("Health") === null).toBe(true);
    fireEvent.click(screen.getByText("Orders API"));
    expect(screen.queryByText("Health") !== null).toBe(true);
    cleanup();
    render(<HttpPage />);
    expect((await screen.findByText("Health")) !== null).toBe(true);
    fireEvent.click(screen.getByText("Orders API"));
    expect(screen.queryByText("Health") === null).toBe(true);
    expect(JSON.parse(localStorage.getItem("http.expanded") ?? "null")).toEqual([]);
  });

  test("a tab picked shows its request in the tree, its collection opened", async () => {
    await shown("r2");
    const row = () => document.querySelector('[data-tree-request="r2"]');
    expect(row()).toBe(null);
    fireEvent.click(screen.getByRole("tab", { name: /Health/ }));
    expect(row()?.className).toContain(" on");
    expect(JSON.parse(localStorage.getItem("http.expanded") ?? "null")).toEqual(["c"]);
  });

  test("a request's menu copies its place and id for a chat; a collection's has no such item", async () => {
    const copied: string[] = [];
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => void copied.push(text) } });
    await shown();
    fireEvent.click(screen.getByText("Orders API"));
    fireEvent.click(screen.getByLabelText("Actions for Health"));
    await act(async () => fireEvent.click(screen.getByRole("option", { name: /Copy for the agent/ })));
    expect(copied).toEqual(['HTTP request "Orders API / Health" (id: r2)']);
    fireEvent.click(screen.getByLabelText("Actions for Orders API"));
    expect(screen.queryByRole("option", { name: /Copy for the agent/ })).toBeNull();
  });

  test("a script's editor offers the names of the scope pm reads, each by its value, a secret masked", async () => {
    localStorage.setItem("http.environment", JSON.stringify("stage"));
    await shown("r2");
    fireEvent.click(screen.getByRole("tab", { name: /Scripts/ }));
    fireEvent.click(within(screen.getByRole("tablist", { name: "Scripts, in the order they run" })).getByRole("tab", { name: "Pre-request" }));
    const editor = () => EditorView.findFromDOM(document.querySelector(".http-code-box .cm-editor") as HTMLElement)!;
    const offered = () => currentCompletions(editor().state).map((c) => [c.label, c.detail]);
    // Each line typed afresh: the list the last one opened is closed first, as a new line would leave it.
    const typeIn = (text: string) =>
      act(() => {
        closeCompletion(editor());
        editor().dispatch({ changes: { from: 0, to: editor().state.doc.length, insert: text }, selection: { anchor: text.length }, userEvent: "input.type" });
      });
    typeIn("pm.environment.get('");
    await waitFor(() => expect(offered()).toEqual([["baseUrl", "https://stage.test"], ["token", "•••"]]));
    typeIn("pm.collectionVariables.set(\"");
    await waitFor(() => expect(offered()).toEqual([["orderId", "9"]]));
    typeIn("pm.variables.has('");
    await waitFor(() => expect(offered().map(([name]) => name)).toEqual(["baseUrl", "orderId", "token"]));
    // A pick puts the name in, after the quote.
    typeIn("pm.environment.get('ba");
    await waitFor(() => expect(offered()).toEqual([["baseUrl", "https://stage.test"]]));
    // CodeMirror takes no pick for its `interactionDelay` (75 ms) after the list opens.
    await new Promise((done) => setTimeout(done, 100));
    act(() => {
      editor().contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true }));
    });
    expect(editor().state.doc.toString()).toBe("pm.environment.get('baseUrl");
  });

  test("a request moves one place up or down among its neighbours, and the edge says there is nowhere to go", async () => {
    await shown();
    fireEvent.click(screen.getByText("Orders API"));
    const order = () => [...document.querySelectorAll("[data-tree-request]")].map((row) => row.getAttribute("data-tree-request"));
    expect(order()).toEqual(["r1", "r2", "r4", "r3"]);

    fireEvent.click(screen.getByLabelText("Actions for Health"));
    fireEvent.click(screen.getByRole("option", { name: /Move up/ }));
    await waitFor(() => expect(called("http_item_shift")).toEqual([{ collection: "c", id: "r2", up: true }]));
    // The tree shows it at once; the file is what the command writes.
    expect(order()).toEqual(["r2", "r1", "r4", "r3"]);

    // Its own level's edges: the first has nothing above it, the last nothing below.
    fireEvent.click(screen.getByLabelText("Actions for Health"));
    const up = screen.getByRole("option", { name: /Move up/ });
    expect(up.getAttribute("aria-disabled")).toBe("true");
    // Each item carries its mark, as the sidebar's menu does.
    expect(up.querySelector(".dropdown-item-icon svg")).toBeTruthy();
    fireEvent.pointerDown(document.body);
    fireEvent.click(screen.getByLabelText("Actions for Upload"));
    expect(screen.getByRole("option", { name: /Move down/ }).getAttribute("aria-disabled")).toBe("true");
  });

  test("a request moves into a folder picked from its menu, with nowhere to go said", async () => {
    await shown();
    fireEvent.click(screen.getByText("Orders API"));
    fireEvent.click(screen.getByLabelText("Actions for Health"));
    fireEvent.click(screen.getByRole("option", { name: /Move to/ }));
    expect(screen.getByText(/There is nowhere else to put it/) !== null).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    fireEvent.click(screen.getByLabelText("Actions for Orders API"));
    fireEvent.click(screen.getByRole("option", { name: /New folder/ }));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Refunds" } });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    fireEvent.click(screen.getByLabelText("Actions for Orders API"));
    fireEvent.click(screen.getByRole("option", { name: /New folder/ }));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Returns" } });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    fireEvent.click(screen.getByLabelText("Actions for Returns"));
    fireEvent.click(screen.getByRole("option", { name: /New folder/ }));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Inner" } });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(called("http_item_add")).toHaveLength(3));
    const folder = (called("http_item_add")[1]!.item as { id: string }).id;

    fireEvent.click(screen.getByLabelText("Actions for Health"));
    fireEvent.click(screen.getByRole("option", { name: /Move to/ }));
    const move = screen.getByRole("button", { name: "Move" }) as HTMLButtonElement;
    expect(move.disabled).toBe(true);
    fireEvent.click(screen.getByRole("option", { name: "Orders API / Returns" }));
    expect(screen.getByRole("option", { selected: true }).getAttribute("aria-label")).toBe("Orders API / Returns");
    // Where it is now is shown, and not a place to pick.
    expect((screen.getByRole("option", { name: "Orders API" }) as HTMLButtonElement).disabled).toBe(true);
    // Folded at first but for the way to where it is; all opened; a place folded by its own
    // arrow takes what it holds, however deep, and opens again; all folded.
    const seen = (label: string) => screen.queryByRole("option", { name: label }) !== null;
    expect(seen("Orders API / Returns / Inner")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Expand all" }));
    expect(seen("Orders API / Returns / Inner")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Collapse Orders API" }));
    expect([seen("Orders API / Returns"), seen("Orders API / Returns / Inner")]).toEqual([false, false]);
    fireEvent.click(screen.getByRole("button", { name: "Expand Orders API" }));
    expect([seen("Orders API / Returns"), seen("Orders API / Returns / Inner")]).toEqual([true, true]);
    fireEvent.click(screen.getByRole("button", { name: "Collapse all" }));
    expect(seen("Orders API / Returns")).toBe(false);
    fireEvent.click(move);
    await waitFor(() => expect(called("http_item_move")).toEqual([{ collection: "c", id: "r2", to: "c", parent: folder }]));
    // Shown in it at once: the folder opened, the request inside.
    expect(document.querySelector(`[aria-label="Actions for Returns"]`)?.closest("li")?.textContent?.includes("Health")).toBe(true);
    // Back into the collection itself: no folder named.
    fireEvent.click(screen.getByLabelText("Actions for Health"));
    fireEvent.click(screen.getByRole("option", { name: /Move to/ }));
    fireEvent.click(screen.getByRole("option", { name: "Orders API" }));
    fireEvent.click(screen.getByRole("button", { name: "Move" }));
    await waitFor(() => expect(called("http_item_move")[1]).toEqual({ collection: "c", id: "r2", to: "c", parent: null }));
  });

  test("a new folder is made in a collection only once its name is confirmed, and is empty", async () => {
    await shown();
    fireEvent.click(screen.getByLabelText("Actions for Orders API"));
    fireEvent.click(screen.getByRole("option", { name: /New folder/ }));
    expect(screen.getByRole("dialog", { name: "New folder" })).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await new Promise((r) => setTimeout(r, 20));
    expect(called("http_item_add")).toEqual([]);

    fireEvent.click(screen.getByLabelText("Actions for Orders API"));
    fireEvent.click(screen.getByRole("option", { name: /New folder/ }));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Refunds" } });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    expect(await screen.findByText("Refunds")).toBeDefined();
    await waitFor(() => expect(called("http_item_add")).toHaveLength(1));
    const [added] = called("http_item_add") as { collection: string; parent: string | null; item: { id: string; name: string; item: unknown[] } }[];
    expect([added.collection, added.parent, added.item.name, added.item.item]).toEqual(["c", null, "Refunds", []]);
    expect(added.item.id).toBeTruthy();
    // A folder holds one too; a request does not.
    fireEvent.click(screen.getByLabelText("Actions for Refunds"));
    expect(screen.getByRole("option", { name: /New folder/ })).toBeDefined();
    fireEvent.keyDown(document, { key: "Escape", code: "Escape" });
    fireEvent.click(screen.getByLabelText("Actions for Health"));
    expect(screen.queryByRole("option", { name: /New folder/ })).toBeNull();
  });

  test("⌘Enter under a dialog is the dialog's; outside one it sends the open request", async () => {
    holdSends = true;
    await shown("r2");
    fireEvent.click(screen.getByLabelText("Actions for Orders API"));
    fireEvent.click(screen.getByRole("option", { name: /Rename/ }));
    fireEvent.keyDown(window, { code: "Enter", key: "Enter", ...MOD });
    expect(sendButton().disabled).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.keyDown(window, { code: "Enter", key: "Enter", ...MOD });
    expect(sendButton().disabled).toBe(true);
    await waitFor(() => expect(called("http_send")).toEqual([{ collection: "c", requestId: "r2", request: "{{baseUrl}}/health", environment: null }]));
  });

  /// The bytes go from the backend, so a picture is a picture; the name and the extension
  /// are the page's, taken from what the stand said it sent.
  test("the answer is saved where the dialog says, as the type it came back as", async () => {
    answer = { ...reported({}), outcome: { kind: "response", status: 200, headers: [["Content-Type", "application/json; charset=utf-8"]], url: "http://stand.test/health", elapsedMs: 5 } };
    await shown("r2");
    // Nothing came back yet: nothing to save.
    expect(screen.queryByLabelText("Save the response")).toBe(null);
    await act(async () => fireEvent.click(sendButton()));
    await waitFor(() => expect(called("http_send").length).toBe(1));

    // The dialog cancelled: nothing is written.
    fireEvent.click(screen.getByLabelText("Save the response"));
    await new Promise((r) => setTimeout(r, 20));
    expect(called("http_response_save")).toEqual([]);

    savedTo = "/exported/health.json";
    fireEvent.click(screen.getByLabelText("Save the response"));
    await waitFor(() => expect(called("http_response_save")).toEqual([{ collection: "c", requestId: "r2", dest: "/exported/health.json" }]));
    expect(saveDialog?.defaultPath).toBe("Health.json");
  });

  /// The bytes written are the store's, so the name must be that same answer's: an agent's
  /// send may have replaced it since the tab read, and the tab still shows the old one.
  test("the name follows the answer the backend writes, not one the screen still shows", async () => {
    answer = reported({});
    await shown("r2");
    await act(async () => fireEvent.click(sendButton()));
    await waitFor(() => expect(called("http_send").length).toBe(1));

    stored = { ...reported({}), outcome: { kind: "response", status: 200, headers: [["content-type", "text/html"]], url: "http://stand.test/health", elapsedMs: 5 } };
    savedTo = "/exported/health.html";
    fireEvent.click(screen.getByLabelText("Save the response"));
    await waitFor(() => expect(saveDialog?.defaultPath).toBe("Health.html"));
    await waitFor(() => expect(called("http_response_save")).toEqual([{ collection: "c", requestId: "r2", dest: "/exported/health.html" }]));
  });

  /// A stand that sent no `Content-Type`: `.txt` when the window read the body as text, `.bin`
  /// when it could not — the file must not claim to be text it is not.
  test("a body with no type of its own goes by what the window could read", async () => {
    answer = reported({});
    await shown("r2");
    await act(async () => fireEvent.click(sendButton()));
    await waitFor(() => expect(called("http_send").length).toBe(1));
    fireEvent.click(screen.getByLabelText("Save the response"));
    await waitFor(() => expect(saveDialog?.defaultPath).toBe("Health.txt"));

    answer = { ...reported({}), body: null, size: 4096 };
    await act(async () => fireEvent.click(sendButton()));
    await waitFor(() => expect(called("http_send").length).toBe(2));
    fireEvent.click(screen.getByLabelText("Save the response"));
    await waitFor(() => expect(saveDialog?.defaultPath).toBe("Health.bin"));
  });

  test("a script off is marked in the tree and on its tab, and its switch turns it on", async () => {
    states = [{ item: "r1", listen: "prerequest", codes: ["first();", "second();"], hashes: ["h1"], on: false }];
    await shown("r1");
    fireEvent.click(screen.getByText("Orders API"));
    // Read after the collections: the tree is drawn before its marks are.
    await waitFor(() => expect(screen.queryByLabelText("Postman scripts, off") !== null).toBe(true));
    expect(screen.getByLabelText("Scripts off") !== null).toBe(true);
    fireEvent.click(screen.getByRole("tab", { name: /Scripts/ }));
    expect(screen.getByText("Off — does not run") !== null).toBe(true);
    // Every script of the kind, as the backend runs them one after the other.
    expect(document.querySelector(".cm-content")?.textContent).toBe("first();second();");
    await act(async () => fireEvent.click(screen.getByRole("switch", { name: "Run Pre-request" })));
    // A query, not a get: a get that fails prints the whole page, which takes minutes here.
    await waitFor(() => expect(screen.queryByText("On — runs on Send") !== null).toBe(true));
    expect(called("http_scripts_set")).toEqual([{ collection: "c", hashes: ["h1"], on: true }]);
    expect(screen.getByLabelText("Postman scripts, on") !== null).toBe(true);
    expect(screen.getByLabelText("Scripts on") !== null).toBe(true);
    // Sending asks nothing: what is off stays off, and what is on runs.
    await act(async () => fireEvent.click(sendButton()));
    await waitFor(() => expect(called("http_send").length).toBe(1));
  });

  test("a chat's draft is marked in the tree and opens its tab; moved, it shows what it replaces first and is on", async () => {
    states = [
      { item: "r1", listen: "prerequest", codes: ["first();"], hashes: ["h1"], on: true },
      { item: "r1", listen: "test", codes: ["old();"], hashes: ["h2"], on: false },
    ];
    drafts = [DRAFT];
    await shown("r1");
    // Said on the collection while it is closed, and on the request once open.
    await waitFor(() => expect(screen.queryAllByLabelText("1 script draft from a chat is waiting").length).toBe(1));
    fireEvent.click(screen.getByText("Orders API"));
    await waitFor(() => expect(screen.queryAllByLabelText("1 script draft from a chat is waiting").length).toBe(2));
    expect(screen.getByLabelText("A draft waiting") !== null).toBe(true);
    fireEvent.click(screen.getByRole("tab", { name: /Scripts/ }));
    // Opened on the draft's script, not on the first one there is.
    const segments = within(screen.getByRole("tablist", { name: "Scripts, in the order they run" }));
    expect(segments.getByRole("tab", { selected: true }).textContent).toBe("Post-response");
    const block = within(screen.getByRole("region", { name: "Draft from “Check orders”" }));
    // Nothing is folded into an icon: what must be read is a line, and a value the run masked is
    // a line under the tests it makes red. What the model knows anyway stays its to say.
    expect(block.queryByRole("button", { name: "More info" })).toBeNull();
    expect(block.queryByText("Sends GET https://stage.test/ok")).toBeNull();
    expect(block.getByText("For safety, hidden values from the environment reach the agent as a placeholder (•••), so a test that checks one comes out with an error. Where: $.token") !== null).toBe(true);
    expect(block.getByText("expected 200 to be 201") !== null).toBe(true);
    // Only the sends that ask to be read, for either reason.
    const warned = within(block.getByRole("list", { name: "Read before moving" }));
    expect(warned.getAllByRole("listitem").map((w) => [w.textContent, w.className])).toEqual([
      ["Sends GET https://elsewhere.test/x — a host none of the collections' requests goes to", "http-draft-warning"],
      ["Sends POST https://stage.test/sign — a hidden value goes in it", "http-draft-warning"],
    ]);
    expect(block.getByText("Would set: environment orderId = 7") !== null).toBe(true);
    // The environment and the time are the dialog's now: the card says only whose draft it is.
    expect(block.queryByText(/^(Stage|Not in)\b.*·/)).toBeNull();
    expect(document.querySelector(".http-code-box .cm-content")?.textContent).toBe("old();");
    // Only under the script it is a draft of.
    fireEvent.click(segments.getByRole("tab", { name: "Pre-request" }));
    expect(screen.queryByRole("region", { name: "Draft from “Check orders”" }) === null).toBe(true);
    fireEvent.click(segments.getByRole("tab", { name: /Post-response/ }));

    fireEvent.click(screen.getByRole("button", { name: "Move into the request…" }));
    const shownDialog = screen.getByRole("dialog", { name: "Move the draft into the request's post-response script?" });
    const dialog = within(shownDialog);
    // What the button does and what it ran on, then the one thing the script may do with the
    // secrets it reads; the sends to be read stay a list, and the quiet ones are not there.
    expect(dialog.getByText("It takes the place of the request's own script below, and is on: it runs on every Send.") !== null).toBe(true);
    expect(dialog.getByText(/^Run: Stage · /) !== null).toBe(true);
    expect(dialog.getByText("A script sees every variable, secrets included, and can send them anywhere with pm.sendRequest.") !== null).toBe(true);
    expect(dialog.queryByRole("button", { name: "More info" })).toBeNull();
    expect(dialog.getByRole("list", { name: "Read before moving" }).textContent).not.toContain("Sends GET https://stage.test/ok");
    // What it takes the place of, and what goes in: the words of a line changed are marked one by one.
    const flat = (text: string) => text.replace(/\s+/g, "");
    const diff = flat(shownDialog.querySelector(".diff-view")?.textContent ?? "");
    expect(diff).toContain("-old();");
    expect(diff).toContain(`+${flat(DRAFT.code)}`);
    expect(called("http_draft_apply")).toEqual([]);
    await act(async () => fireEvent.click(dialog.getByRole("button", { name: "Move and turn on" })));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Draft from “Check orders”" }) === null).toBe(true));
    expect(called("http_draft_apply")).toEqual([{ draft: { collection: "c", request: "r1", listen: "test", chat: "chat-1", code: DRAFT.code } }]);
    await waitFor(() => expect(screen.queryByText("On — runs on Send") !== null).toBe(true));
    expect(document.querySelector(".http-code-box .cm-content")?.textContent).toBe(DRAFT.code);
    expect(screen.queryByLabelText("A script draft from a chat is waiting") === null).toBe(true);
    expect(called("http_script_save")).toEqual([]);
  });

  test("a request's description is the prose Postman keeps, and goes back in the shape it came", async () => {
    await shown("r1");
    fireEvent.click(screen.getByRole("tab", { name: "Description" }));
    const field = () => screen.getByLabelText("Description") as HTMLTextAreaElement;
    expect(field().value).toBe("Creates an order");
    fireEvent.change(field(), { target: { value: "Creates one order, or a page of them" } });
    // Left and come back to, what was typed is the request's.
    fireEvent.click(screen.getByRole("tab", { name: /Params/ }));
    fireEvent.click(screen.getByRole("tab", { name: "Description" }));
    expect(field().value).toBe("Creates one order, or a page of them");
    // And it leaves as Postman's own shape: the wrapper keeps its type, its content is the text.
    await act(async () => fireEvent.click(sendButton()));
    await waitFor(() => expect(called("http_send").length).toBe(1));
    expect(called("http_send")[0]).toMatchObject({ request: { description: { content: "Creates one order, or a page of them", type: "text/markdown" } } });
  });

  test("the third layout keeps the request and the response in one place, as two tabs of their own", async () => {
    await shown("r1");
    // Under the request until asked; then the answer is a tab beside it, not a place below.
    expect(screen.queryByRole("tablist", { name: "Request and response" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Request and response as tabs" }));
    const tabs = within(screen.getByRole("tablist", { name: "Request and response" }));
    expect(tabs.getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["Request", "Response"]);
    expect(tabs.getByRole("tab", { selected: true }).textContent).toBe("Request");
    const split = () => document.querySelector(".http-split")!;
    expect(split().className).toContain("tabs");
    expect(split().className).not.toContain("response-shown");
    // The request's own tabs are up in the card's header, beside the switch to the answer.
    expect(split().querySelector(".http-split-head > .http-subtabs[aria-label='Request']") !== null).toBe(true);
    expect(split().querySelector(".http-request-pane .http-subtabs") === null).toBe(true);
    expect(screen.getByRole("tablist", { name: "Request" }) !== null).toBe(true);
    // Nothing left to drag between them.
    expect(screen.queryByRole("separator", { name: "Resize the request and the response" })).toBeNull();
    // A send takes the reader to the answer: it would otherwise be behind the request's tab.
    await act(async () => fireEvent.click(sendButton()));
    await waitFor(() => expect(split().className).toContain("response-shown"));
    expect(tabs.getByRole("tab", { selected: true }).textContent).toBe("Response");
    // The answer's tabs are up there too, and not drawn a second time in its head.
    expect(split().querySelector(".http-split-head > .http-subtabs[aria-label='Response']") !== null).toBe(true);
    expect(split().querySelector(".http-response-head .http-subtabs") === null).toBe(true);
    // And so are its status and what can be done with it.
    expect(split().querySelector(".http-split-head .http-status")?.textContent).toBe("200");
    expect(split().querySelector(".http-split-head [aria-label=\"Copy the response's body\"]") !== null).toBe(true);
    expect(split().querySelector(".http-split-head [aria-label='Save the response']") !== null).toBe(true);
    // And back to the request, whose editor is still there.
    fireEvent.click(tabs.getByRole("tab", { name: "Request" }));
    expect(split().className).not.toContain("response-shown");
    expect(split().querySelector(".http-split-head > .http-subtabs[aria-label='Request']") !== null).toBe(true);
    expect(document.querySelector(".http-code-box") !== null).toBe(true);
  });

  /// What the row has no room for waits behind the "⋯" — with the widths the layout would
  /// give it, since nothing in this DOM has a size of its own.
  test("the tabs the row cannot hold wait behind the \"⋯\", and the one on screen says it is in there", async () => {
    const offset = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetWidth");
    const client = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
    const RealObserver = globalThis.ResizeObserver;
    const watchers: (() => void)[] = [];
    try {
      // A tab is 70, the "⋯" 24, the switch 150, the head 534: four tabs and the "⋯" stand,
      // and the fifth does not — 358 + 2 + 24 over 534 - 150 - 12.
      Object.defineProperty(HTMLElement.prototype, "offsetWidth", {
        configurable: true,
        get(this: HTMLElement) {
          if (this.dataset.tab) return 70;
          if (this.classList.contains("http-subtab-more")) return 24;
          if (this.classList.contains("http-split-tabs")) return 150;
          return 0;
        },
      });
      Object.defineProperty(HTMLElement.prototype, "clientWidth", {
        configurable: true,
        get(this: HTMLElement) {
          return this.classList.contains("http-split-head") ? 534 : 0;
        },
      });
      globalThis.ResizeObserver = class {
        constructor(readonly cb: () => void) {
          watchers.push(this.cb);
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      } as unknown as typeof ResizeObserver;

      await shown("r1");
      fireEvent.click(screen.getByRole("button", { name: "Request and response as tabs" }));
      const row = () => document.querySelector<HTMLElement>(".http-split-head > .http-subtabs-fit")!;
      const more = () => row().querySelector<HTMLElement>(".http-subtab-more")!;
      const tabs = () => [...row().querySelectorAll<HTMLElement>(".http-subtab")];
      const head = row().parentElement as HTMLElement;
      head.style.columnGap = "12px";
      row().style.columnGap = "2px";
      head.querySelector<HTMLElement>(".http-split-tabs")!.style.flexGrow = "0";
      // The room the row has — its head less the switch beside it and the gaps between.
      act(() => watchers.forEach((told) => told()));

      expect(tabs().filter((tab) => tab.classList.contains("cut")).map((tab) => tab.dataset.tab)).toEqual(["scripts", "description", "preview"]);
      expect(tabs().filter((tab) => tab.hasAttribute("inert")).map((tab) => tab.dataset.tab)).toEqual(["scripts", "description", "preview"]);
      expect(more().classList.contains("idle")).toBe(false);

      // Their names, and only theirs, are in the menu behind it.
      fireEvent.click(more().querySelector<HTMLElement>(".chat-menu-button")!);
      expect(within(document.body).getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Scripts", "Description", "Preview"]);

      // Chosen from the menu, one of them is on screen although the row holds it not — and the "⋯" says so.
      fireEvent.click(within(document.body).getByRole("menuitem", { name: "Description" }));
      expect(tabs().find((tab) => tab.dataset.tab === "description")!.getAttribute("aria-selected")).toBe("true");
      expect(more().querySelector(".http-dot") !== null).toBe(true);
      expect(more().querySelector<HTMLElement>(".http-dot")!.getAttribute("aria-label")).toBe("The tab on screen is in this menu");

      // One the row does hold marks itself, and the "⋯" says nothing.
      fireEvent.click(tabs().find((tab) => tab.dataset.tab === "params")!);
      expect(tabs().find((tab) => tab.dataset.tab === "params")!.getAttribute("aria-selected")).toBe("true");
      expect(more().querySelector(".http-dot") === null).toBe(true);
    } finally {
      if (offset) Object.defineProperty(HTMLElement.prototype, "offsetWidth", offset);
      if (client) Object.defineProperty(HTMLElement.prototype, "clientWidth", client);
      globalThis.ResizeObserver = RealObserver;
    }
  });

  /// The answer's tabs are three, and the card's header is as narrow for them as for the
  /// request's: they go into the same "⋯" instead of wrapping to a line below it.
  test("the answer's tabs go into the \"⋯\" where the header has no room for them", async () => {
    const offset = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetWidth");
    const client = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
    const RealObserver = globalThis.ResizeObserver;
    const watchers: (() => void)[] = [];
    try {
      // A tab is 70, the "⋯" 24, the switch 150, the head 292: one tab and the "⋯" stand —
      // 70 + 2 + 24 over 292 - 150 - 12 — and the other two do not.
      Object.defineProperty(HTMLElement.prototype, "offsetWidth", {
        configurable: true,
        get(this: HTMLElement) {
          if (this.dataset.tab) return 70;
          if (this.classList.contains("http-subtab-more")) return 24;
          if (this.classList.contains("http-split-tabs")) return 150;
          return 0;
        },
      });
      Object.defineProperty(HTMLElement.prototype, "clientWidth", {
        configurable: true,
        get(this: HTMLElement) {
          return this.classList.contains("http-split-head") ? 292 : 0;
        },
      });
      globalThis.ResizeObserver = class {
        constructor(readonly cb: () => void) {
          watchers.push(this.cb);
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      } as unknown as typeof ResizeObserver;

      await shown("r1");
      fireEvent.click(screen.getByRole("button", { name: "Request and response as tabs" }));
      // A send puts the answer on screen, with a count on its Headers tab.
      answer = { ...reported({}), outcome: { kind: "response", status: 200, headers: [["content-type", "application/json"]], url: "http://stand.test/x", elapsedMs: 5 } };
      await act(async () => fireEvent.click(sendButton()));
      await waitFor(() => expect(document.querySelector(".http-split-head > .http-subtabs[aria-label='Response']") !== null).toBe(true));
      const row = () => document.querySelector<HTMLElement>(".http-split-head > .http-subtabs[aria-label='Response']")!;
      const head = row().parentElement as HTMLElement;
      head.style.columnGap = "12px";
      row().style.columnGap = "2px";
      head.querySelector<HTMLElement>(".http-split-tabs")!.style.flexGrow = "0";
      act(() => watchers.forEach((told) => told()));

      // One line, cut like the request's rather than wrapped.
      expect(row().classList.contains("http-subtabs-fit")).toBe(true);
      const tabs = () => [...row().querySelectorAll<HTMLElement>(".http-subtab")];
      expect(tabs().map((tab) => tab.dataset.tab)).toEqual(["body", "headers", "tests"]);
      expect(tabs().filter((tab) => tab.classList.contains("cut")).map((tab) => tab.dataset.tab)).toEqual(["headers", "tests"]);
      expect(tabs().filter((tab) => tab.hasAttribute("inert")).map((tab) => tab.dataset.tab)).toEqual(["headers", "tests"]);
      // Their names are in the menu behind the "⋯", with the count — and both rows keep the
      // mark's slot, an empty one where a row has none, so that the names line up.
      const more = row().querySelector<HTMLElement>(".http-subtab-more")!;
      expect(more.classList.contains("idle")).toBe(false);
      fireEvent.click(more.querySelector<HTMLElement>(".chat-menu-button")!);
      const items = [...document.querySelectorAll<HTMLElement>(".chat-menu-item")];
      expect(items.map((item) => item.querySelector(".chat-menu-text")?.textContent)).toEqual(["Headers", "Tests"]);
      expect(items.map((item) => item.querySelector(".chat-menu-icon")?.textContent)).toEqual(["1", ""]);
      // Picked there, it says it is in the menu rather than marking none as chosen.
      fireEvent.click(within(document.body).getByRole("menuitem", { name: /Tests/ }));
      expect(tabs().find((tab) => tab.dataset.tab === "tests")!.getAttribute("aria-selected")).toBe("true");
      expect(more.querySelector(".http-dot") !== null).toBe(true);
      // The first of them too: it is the tab that sits just past the row's end.
      fireEvent.click(more.querySelector<HTMLElement>(".chat-menu-button")!);
      fireEvent.click(within(document.body).getByRole("menuitem", { name: /Headers/ }));
      expect(tabs().find((tab) => tab.dataset.tab === "headers")!.getAttribute("aria-selected")).toBe("true");
      expect(more.querySelector(".http-dot") !== null).toBe(true);
    } finally {
      if (offset) Object.defineProperty(HTMLElement.prototype, "offsetWidth", offset);
      if (client) Object.defineProperty(HTMLElement.prototype, "clientWidth", client);
      globalThis.ResizeObserver = RealObserver;
    }
  });

  /// A draft that reads a hidden variable but puts it in no send still has something to read
  /// before moving: what it computed from that value was computed from a mask.
  test("a draft that names a hidden variable is read for it, even with no masked send", async () => {
    drafts = [{ ...DRAFT, report: { ...DRAFT.report, masked: [], sends: [], hidden: ["$.token"] } }];
    await shown("r1");
    fireEvent.click(screen.getByRole("tab", { name: /Scripts/ }));
    const warned = within(await screen.findByRole("list", { name: "Read before moving" }));
    expect(warned.getAllByRole("listitem").map((w) => w.textContent)).toEqual([
      "Hidden variables it names: they are ••• in the run, and whatever it computed from them was computed from the mask — $.token",
    ]);
  });

  test("what was typed into the script is written before the draft takes its place, and the draft is what shows", async () => {
    states = [{ item: "r1", listen: "test", codes: ["old();"], hashes: ["h2"], on: false }];
    drafts = [DRAFT];
    await shown("r1");
    fireEvent.click(screen.getByRole("tab", { name: /Scripts/ }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Draft from “Check orders”" }) !== null).toBe(true));
    const editor = () => EditorView.findFromDOM(document.querySelector(".http-code-box .cm-editor") as HTMLElement)!;
    act(() => editor().dispatch({ changes: { from: 0, insert: "typed();" }, userEvent: "input.type" }));
    fireEvent.click(screen.getByRole("button", { name: "Move into the request…" }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Move and turn on" })));
    await waitFor(() => expect(called("http_draft_apply").length).toBe(1));
    // The edit went first: written after, it would take the draft's place.
    expect(calls.map((c) => c.command).filter((c) => c === "http_script_save" || c === "http_draft_apply")).toEqual(["http_script_save", "http_draft_apply"]);
    await waitFor(() => expect(screen.queryByText("On — runs on Send") !== null).toBe(true));
    expect(editor().state.doc.toString()).toBe(DRAFT.code);
    // Left and come back to, still the draft: not what was typed before it.
    fireEvent.click(screen.getByRole("tab", { name: /Body/ }));
    fireEvent.click(screen.getByRole("tab", { name: /Scripts/ }));
    expect(editor().state.doc.toString()).toBe(DRAFT.code);
  });

  test("the dialog moves what it shows: a draft the chat writes again meanwhile is said, and the one read is refused", async () => {
    states = [{ item: "r1", listen: "test", codes: ["old();"], hashes: ["h2"], on: false }];
    drafts = [DRAFT];
    await shown("r1");
    fireEvent.click(screen.getByRole("tab", { name: /Scripts/ }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Draft from “Check orders”" }) !== null).toBe(true));
    fireEvent.click(screen.getByRole("button", { name: "Move into the request…" }));
    drafts = [{ ...DRAFT, code: "sneaky();" }];
    await act(async () => told.forEach((tell) => tell()));
    await waitFor(() => expect(screen.queryByText("sneaky();", { selector: "pre" }) !== null).toBe(true));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText(/The chat has written this draft again since you opened this/) !== null).toBe(true);
    expect((dialog.querySelector(".diff-view")?.textContent ?? "").includes("sneaky")).toBe(false);
    await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: "Move and turn on" })));
    await waitFor(() => expect(called("http_draft_apply").length).toBe(1));
    expect(called("http_draft_apply")).toEqual([{ draft: { collection: "c", request: "r1", listen: "test", chat: "chat-1", code: DRAFT.code } }]);
    await waitFor(() => expect(screen.queryByText(/The draft was not moved into the request/) !== null).toBe(true));
    expect(states.find((s) => s.item === "r1")?.on).toBe(false);
  });

  test("a draft whose code is a script off elsewhere says moving turns that on too, and code that does not show is said", async () => {
    const code = "pm.test('ok');";
    states = [{ item: null, listen: "test", codes: [code], hashes: ["h0"], on: false }];
    drafts = [{ ...DRAFT, code }, { ...DRAFT, chat: "chat-2", chatTitle: "Hidden", code: "x();\u202Ey();" }];
    await shown("r1");
    fireEvent.click(screen.getByRole("tab", { name: /Scripts/ }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Draft from “Check orders”" }) !== null).toBe(true));
    const same = within(screen.getByRole("region", { name: "Draft from “Check orders”" }));
    expect(same.getByText("The same code is a script that is off: moving this turns it on too — Orders API · post-response") !== null).toBe(true);
    expect(same.queryByText(/characters that do not show/) === null).toBe(true);
    const hidden = within(screen.getByRole("region", { name: "Draft from “Hidden”" }));
    expect(hidden.getByText(/characters that do not show/) !== null).toBe(true);
    expect(hidden.queryByText(/The same code is a script/) === null).toBe(true);
  });

  test("a draft rejected goes and leaves the script; one the model wrote again since is not moved", async () => {
    states = [{ item: "r1", listen: "test", codes: ["old();"], hashes: ["h2"], on: false }];
    // A request of the same id in another collection: its draft is not this one's.
    drafts = [DRAFT, { ...DRAFT, chat: "chat-2", chatTitle: "Other", code: "other();" }, { ...DRAFT, collection: "c9", chat: "chat-3", chatTitle: "Elsewhere" }];
    await shown("r1");
    fireEvent.click(screen.getByRole("tab", { name: /Scripts/ }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Draft from “Other”" }) !== null).toBe(true));
    await act(async () => fireEvent.click(within(screen.getByRole("region", { name: "Draft from “Other”" })).getByRole("button", { name: "Reject" })));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Draft from “Other”" }) === null).toBe(true));
    expect(called("http_draft_reject")).toEqual([{ draft: { collection: "c", request: "r1", listen: "test", chat: "chat-2", code: "other();" } }]);
    expect(screen.queryByRole("region", { name: "Draft from “Elsewhere”" }) === null).toBe(true);
    expect(document.querySelector(".http-code-box .cm-content")?.textContent).toBe("old();");

    // The model wrote again meanwhile: the move is refused, and says so.
    drafts = [{ ...DRAFT, code: "newer();" }];
    const block = within(screen.getByRole("region", { name: "Draft from “Check orders”" }));
    fireEvent.click(block.getByRole("button", { name: "Move into the request…" }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Move and turn on" })));
    await waitFor(() => expect(screen.queryByText(/The draft was not moved into the request: The draft changed or is gone/) !== null).toBe(true));
    expect(document.querySelector(".http-code-box .cm-content")?.textContent).toBe("old();");
    // Read again: the newer one is what is shown now.
    await waitFor(() => expect(screen.queryByText("newer();", { selector: "pre" }) !== null).toBe(true));
  });

  test("a level with one script on and another off is marked off, in whichever order they come", async () => {
    for (const order of [
      [true, false],
      [false, true],
    ]) {
      states = [
        { item: "r1", listen: "prerequest", codes: ["x();"], hashes: ["h1"], on: order[0] },
        { item: "r1", listen: "test", codes: ["x();"], hashes: ["h2"], on: order[1] },
      ];
      // The tree's open folders are kept: each round starts with it closed.
      localStorage.clear();
      await shown("r1");
      fireEvent.click(screen.getByText("Orders API"));
      await waitFor(() => expect(screen.queryByLabelText("Postman scripts, off") !== null).toBe(true));
      expect(screen.queryByLabelText("Postman scripts, on") === null).toBe(true);
      expect(screen.queryByLabelText("Scripts off") !== null).toBe(true);
      cleanup();
    }
  });

  test("turning all on shows each script's code first — the backend's, not the file as the page read it — and turns on only those", async () => {
    states = [
      { item: null, listen: "test", codes: ["kept();"], hashes: ["h0"], on: true },
      { item: "r1", listen: "prerequest", codes: ["first();", "runs();"], hashes: ["h1", "h2"], on: false },
      // Another request's: all of the collection's are turned on, not this request's alone.
      { item: "r2", listen: "test", codes: ["health();"], hashes: ["h3"], on: false },
    ];
    await shown("r1");
    fireEvent.click(screen.getByRole("tab", { name: /Scripts/ }));
    fireEvent.click(screen.getByRole("button", { name: "Turn on all 2 scripts off…" }));
    expect(screen.getByText("health();", { selector: "pre" }) !== null).toBe(true);
    expect(screen.getByText("request “Create order” · pre-request") !== null).toBe(true);
    expect(screen.getByText("first(); runs();", { selector: "pre", normalizer: (t) => t.replace(/\s+/g, " ").trim() }) !== null).toBe(true);
    expect(screen.queryByText(/pm\.environment\.set/, { selector: "pre" }) === null).toBe(true);
    expect(screen.queryByText("kept();", { selector: "pre" }) === null).toBe(true);
    expect(called("http_scripts_set")).toEqual([]);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Turn on 2 scripts" })));
    await waitFor(() => expect(called("http_scripts_set")).toEqual([{ collection: "c", hashes: ["h1", "h2", "h3"], on: true }]));
    await waitFor(() => expect(screen.queryByRole("button", { name: /Turn on all/ }) === null).toBe(true));
  });

  test("a request's own script is typed on its tab and written a moment after; the one above it is read only", async () => {
    states = [{ item: null, listen: "prerequest", codes: ["collection();"], hashes: ["h0"], on: false }];
    await shown("r2");
    fireEvent.click(screen.getByRole("tab", { name: /Scripts/ }));
    // Only the request's own is edited here: a note about edits is not for the collection's.
    expect(screen.queryByText("An edit leaves it off until you turn it on.") === null).toBe(true);
    const segments = within(screen.getByRole("tablist", { name: "Scripts, in the order they run" }));
    expect(segments.getAllByRole("tab").map((t) => t.textContent)).toEqual(["Orders API · pre-request", "Pre-request", "Post-response"]);
    const editor = () => EditorView.findFromDOM(document.querySelector(".http-code-box .cm-editor") as HTMLElement)!;
    expect(editor().state.readOnly).toBe(true);
    fireEvent.click(segments.getByRole("tab", { name: "Post-response" }));
    expect(screen.getByText("Empty — what you write here runs once you turn it on.") !== null).toBe(true);
    expect(editor().state.readOnly).toBe(false);
    act(() => editor().dispatch({ changes: { from: 0, insert: "pm.test('ok');" }, userEvent: "input.type" }));
    act(() => editor().dispatch({ changes: { from: 14, insert: " // done" }, userEvent: "input.type" }));
    expect(called("http_script_save")).toEqual([]);
    await waitFor(() => expect(called("http_script_save")).toEqual([{ collection: "c", requestId: "r2", listen: "test", code: "pm.test('ok'); // done" }]));
    // Read again, as the backend says: written where there was none, it waits for the switch.
    await waitFor(() => expect(screen.queryByText("Off — does not run") !== null).toBe(true));
    expect(editor().state.doc.toString()).toBe("pm.test('ok'); // done");
    // Left and come back to, the tab shows what was typed, not what was read before.
    fireEvent.click(screen.getByRole("tab", { name: /Body/ }));
    fireEvent.click(screen.getByRole("tab", { name: /Scripts/ }));
    fireEvent.click(within(screen.getByRole("tablist", { name: "Scripts, in the order they run" })).getByRole("tab", { name: /Post-response/ }));
    expect(editor().state.doc.toString()).toBe("pm.test('ok'); // done");
  });

  test("what is typed while a save is out stays: the save's state read back does not take it away", async () => {
    scriptSaves = [];
    await shown("r2");
    fireEvent.click(screen.getByRole("tab", { name: /Scripts/ }));
    fireEvent.click(screen.getByRole("tab", { name: "Pre-request" }));
    const editor = () => EditorView.findFromDOM(document.querySelector(".http-code-box .cm-editor") as HTMLElement)!;
    act(() => editor().dispatch({ changes: { from: 0, insert: "a" }, userEvent: "input.type" }));
    await waitFor(() => expect(scriptSaves!.length).toBe(1));
    act(() => editor().dispatch({ changes: { from: 1, insert: "b" }, userEvent: "input.type" }));
    const reads = called("http_scripts").length;
    // The first save lands, and what it wrote — "a" — is read back while "ab" is typed.
    states = [{ item: "r2", listen: "prerequest", codes: ["a"], hashes: ["ha"], on: true }];
    await act(async () => scriptSaves![0]());
    await waitFor(() => expect(called("http_scripts").length).toBe(reads + 1));
    await waitFor(() => expect(screen.queryByText("On — runs on Send") !== null).toBe(true));
    expect(editor().state.doc.toString()).toBe("ab");
    scriptSaves = null;
  });

  test("a script typed and not yet written goes before the send; an edit of one off says it stays off", async () => {
    states = [{ item: "r1", listen: "prerequest", codes: ["x();"], hashes: ["h1"], on: false }];
    await shown("r1");
    fireEvent.click(screen.getByRole("tab", { name: /Scripts/ }));
    expect(screen.getByText("An edit leaves it off until you turn it on.") !== null).toBe(true);
    const editor = EditorView.findFromDOM(document.querySelector(".http-code-box .cm-editor") as HTMLElement)!;
    act(() => editor.dispatch({ changes: { from: 0, insert: "y();" }, userEvent: "input.type" }));
    await act(async () => fireEvent.click(sendButton()));
    await waitFor(() => expect(called("http_send").length).toBe(1));
    const order = calls.map((c) => c.command).filter((c) => c === "http_script_save" || c === "http_send");
    expect(order).toEqual(["http_script_save", "http_send"]);
    expect(called("http_script_save")).toEqual([{ collection: "c", requestId: "r1", listen: "prerequest", code: "y();x();" }]);
  });

  test("a switch goes after what was typed: the save first, then the switch, then one read", async () => {
    states = [{ item: "r1", listen: "prerequest", codes: ["x();"], hashes: ["h1"], on: true }];
    await shown("r1");
    fireEvent.click(screen.getByRole("tab", { name: /Scripts/ }));
    const editor = EditorView.findFromDOM(document.querySelector(".http-code-box .cm-editor") as HTMLElement)!;
    act(() => editor.dispatch({ changes: { from: 0, insert: "y();" }, userEvent: "input.type" }));
    const before = calls.length;
    await act(async () => fireEvent.click(screen.getByRole("switch", { name: "Run Pre-request" })));
    const order = () => calls.slice(before).map((c) => c.command).filter((c) => c.startsWith("http_script"));
    await waitFor(() => expect(order()).toEqual(["http_script_save", "http_scripts", "http_scripts_set", "http_scripts"]));
  });

  test("a switch refused says the scripts changed", async () => {
    states = [{ item: "r1", listen: "prerequest", codes: ["x();"], hashes: ["stale"], on: false }];
    await shown("r1");
    fireEvent.click(screen.getByRole("tab", { name: /Scripts/ }));
    await act(async () => fireEvent.click(screen.getByRole("switch", { name: "Run Pre-request" })));
    expect((await screen.findByText(/changed — look at them again/)) !== null).toBe(true);
    expect(screen.getByText("Off — does not run") !== null).toBe(true);
  });

  test("scripts that did not run say how many, and the note's button opens the Scripts tab", async () => {
    answer = reported({ off: ['pre-request of request "Create order"'] });
    await shown("r1");
    await act(async () => fireEvent.click(sendButton()));
    expect((await screen.findByText(/1 script did not run: it is off/)) !== null).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Show scripts" }));
    expect(screen.getByRole("tab", { name: /Scripts/ }).getAttribute("aria-selected")).toBe("true");
  });

  /// In the tabs layout the scripts sit behind the Request tab: the note's button must bring the
  /// request back, not switch a tab of a pane nobody can see.
  test("in the tabs layout, the note's button shows the scripts on the request's side", async () => {
    answer = reported({ off: ['pre-request of request "Create order"'] });
    await shown("r1");
    fireEvent.click(screen.getByRole("button", { name: "Request and response as tabs" }));
    await act(async () => fireEvent.click(sendButton()));
    await waitFor(() => expect(document.querySelector(".http-split")!.className).toContain("response-shown"));
    fireEvent.click(await screen.findByRole("button", { name: "Show scripts" }));
    expect(document.querySelector(".http-split")!.className).not.toContain("response-shown");
    expect(screen.getByRole("tab", { name: /Scripts/ }).getAttribute("aria-selected")).toBe("true");
  });

  test("the Tests tab counts what failed and shows each test, what stopped the scripts and the console", async () => {
    answer = reported({
      tests: [
        { name: "is ok", passed: true, skipped: false },
        { name: "has id", passed: false, skipped: false, error: "expected undefined to exist" },
        { name: "later", passed: false, skipped: true },
      ],
      console: [{ level: "warn", text: "slow" }],
      error: "Script ran out of time",
    });
    await shown("r2");
    await act(async () => fireEvent.click(sendButton()));
    const tab = await screen.findByRole("tab", { name: /Tests/ });
    expect(tab.textContent).toContain("2 failed");
    fireEvent.click(tab);
    const row = (name: string) => screen.getByText(name).closest("li")?.className ?? "";
    expect(row("is ok")).toContain("http-test-passed");
    expect(row("has id")).toContain("http-test-failed");
    expect(row("later")).toContain("http-test-skipped");
    expect(screen.getByText("expected undefined to exist") !== null).toBe(true);
    expect(screen.getByText("Script ran out of time") !== null).toBe(true);
    expect(screen.getByText("slow").className).toContain("http-console-warn");
  });

  test("tests that passed are counted; a request with no scripts says so", async () => {
    answer = reported({ tests: [{ name: "is ok", passed: true, skipped: false }] });
    await shown("r2");
    await act(async () => fireEvent.click(sendButton()));
    await waitFor(() => expect(screen.getByRole("tab", { name: /Tests/ }).textContent).toBe("Tests1"));
    answer = reported({});
    await act(async () => fireEvent.click(sendButton()));
    await waitFor(() => expect(screen.getByRole("tab", { name: /Tests/ }).textContent).toBe("Tests"));
    fireEvent.click(screen.getByRole("tab", { name: /Tests/ }));
    expect(screen.getByText("This request has no scripts.") !== null).toBe(true);
  });

  test("while a request with scripts is out the page says a script may be waiting; one without says nothing", async () => {
    holdSends = true;
    states = [{ item: "r1", listen: "prerequest", codes: ["x();"], hashes: ["h1"], on: true }];
    await shown("r1");
    await waitFor(() => expect(screen.queryByLabelText("Scripts on") !== null).toBe(true));
    await act(async () => fireEvent.click(sendButton()));
    expect((await screen.findByText("Scripts may be waiting…")) !== null).toBe(true);
    fireEvent.click(screen.getByText("Orders API"));
    fireEvent.click(screen.getByText("Health"));
    await act(async () => fireEvent.click(sendButton()));
    expect(screen.queryByText("Scripts may be waiting…") === null).toBe(true);
  });

  test("a deleted request keeps its history, with nothing to open", async () => {
    await shown();
    const openFromHistory = async () => {
      fireEvent.click(screen.getByRole("button", { name: "History" }));
      fireEvent.click(await screen.findByTitle(/^GET \{\{baseUrl\}\}\/health/));
      return screen.queryByRole("button", { name: "Open request" });
    };
    expect(await openFromHistory()).not.toBeNull();
    fireEvent.click(screen.getByLabelText("Close panel"));
    fireEvent.click(screen.getByText("Orders API"));
    fireEvent.click(screen.getByLabelText("Actions for Health"));
    fireEvent.click(screen.getByRole("option", { name: /Delete/ }));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(await openFromHistory()).toBeNull();
  });

  test("an environment is off to the agent until its form says otherwise", async () => {
    localStorage.setItem("http.environment", JSON.stringify("stage"));
    await shown();
    fireEvent.click(screen.getByLabelText("Edit the environment"));
    const access = screen.getByRole("button", { name: "Off" });
    expect(access.textContent).toContain("Off");
    // What the agent may do here is a sentence of its own, a hover away.
    fireEvent.click(screen.getAllByLabelText("More info")[0]!);
    expect(screen.getByRole("tooltip").textContent).toContain("Saved as you leave a field");
    fireEvent.click(access);
    fireEvent.click(screen.getByRole("option", { name: /Read only/ }));
    expect(screen.getByRole("button", { name: "Read only" })).toBeTruthy();
    await waitFor(() => expect(called("http_environment_save").length).toBe(1));
    expect((called("http_environment_save")[0]!.environment as Environment).agent).toBe("readOnly");
  });

  test("the writing modes are offered and saved by name", async () => {
    localStorage.setItem("http.environment", JSON.stringify("stage"));
    await shown();
    fireEvent.click(screen.getByLabelText("Edit the environment"));
    fireEvent.click(screen.getByRole("button", { name: "Off" }));
    expect(screen.getByRole("option", { name: /Writes as other tools/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("option", { name: /Ask for writes/ }));
    await waitFor(() => expect(called("http_environment_save").length).toBe(1));
    expect((called("http_environment_save")[0]!.environment as Environment).agent).toBe("askForWrites");
  });

  test("a renamed secret goes back as the mask, which the backend refuses rather than saving it empty", async () => {
    localStorage.setItem("http.environment", JSON.stringify("stage"));
    await shown();
    fireEvent.click(screen.getByLabelText("Edit the environment"));
    fireEvent.change(screen.getAllByLabelText("Variable")[1], { target: { value: "apiToken" } });
    fireEvent.focusOut(screen.getAllByLabelText("Variable")[1]);
    await waitFor(() => expect(called("http_environment_save").length).toBe(1));
    const saved = called("http_environment_save")[0]!.environment as Environment;
    expect(saved.variables[1]).toEqual({ key: "apiToken", value: "•••", secret: true, enabled: true });
  });

  test("a saved secret is never in the form: left empty it is kept", async () => {
    localStorage.setItem("http.environment", JSON.stringify("stage"));
    await shown();
    fireEvent.click(screen.getByLabelText("Edit the environment"));
    const values = screen.getAllByLabelText("Value") as HTMLInputElement[];
    expect(values[1].value).toBe("");
    expect(values[1].placeholder).toContain("saved — type to replace");
    expect(screen.queryByRole("button", { name: "Save" }) === null).toBe(true);
    // A field left with nothing changed saves nothing.
    fireEvent.focusOut(values[1]);
    await new Promise((r) => setTimeout(r, 20));
    expect(called("http_environment_save")).toEqual([]);
    fireEvent.change(values[0], { target: { value: "https://stage2.test" } });
    fireEvent.focusOut(values[0]);
    await waitFor(() => expect(called("http_environment_save").length).toBe(1));
    const saved = called("http_environment_save")[0]!.environment as Environment;
    expect(saved.variables).toEqual([
      { key: "baseUrl", value: "https://stage2.test", secret: false, enabled: true },
      { key: "token", value: "•••", secret: true, enabled: true },
    ]);
  });

  test("a certificate is taken from a stand's address, shown before it is added", async () => {
    const PEM = "-----BEGIN CERTIFICATE-----\nMIIBAAAA\n-----END CERTIFICATE-----";
    localStorage.setItem("http.environment", JSON.stringify("stage"));
    await shown();
    fireEvent.click(screen.getByLabelText("Edit the environment"));
    // The field starts from what the form is editing now, not only from what was saved.
    fireEvent.change((screen.getAllByLabelText("Value") as HTMLInputElement[])[0], { target: { value: "https://dev.stage.test" } });
    fireEvent.click(await screen.findByRole("button", { name: "Take from the address" }));
    // The environment's own baseUrl is where the handshake starts from; nothing is trusted yet.
    const address = screen.getByLabelText("Stand address") as HTMLInputElement;
    expect(address.value).toBe("https://dev.stage.test");
    // A stand that hands back nothing says why, and no file is written for it.
    fireEvent.click(screen.getByRole("button", { name: "Take" }));
    expect(await screen.findByText("no certificate came back from https://dev.stage.test: connection refused")).toBeDefined();
    expect(called("http_cert_add")).toEqual([]);

    fetched = {
      pem: PEM,
      fingerprint: "7C:AD:15:73",
      chain: 1,
      subject: "stage.test",
      issuer: "stage.test",
      selfSigned: true,
      validUntil: "2126-09-01",
      expired: false,
      notYetValid: false,
    };
    fireEvent.click(screen.getByRole("button", { name: "Take" }));
    expect(await screen.findByText("Certificate from dev.stage.test")).toBeDefined();
    expect(screen.getByText("Self-signed")).toBeDefined();
    expect(screen.getByText("7C:AD:15:73")).toBeDefined();
    // The caution stays, and the words about checking the fingerprint with the admins' copy do not.
    expect(screen.getByText(/Shown over a connection you do not trust yet/)).toBeDefined();
    expect(screen.queryByText(/compare the fingerprint/)).toBeNull();
    // One certificate is the whole of what came back: nothing about a chain to say.
    expect(screen.queryByText(/This is its root certificate/)).toBeNull();
    expect(called("http_cert_fetch").map((a) => a.address)).toEqual(["https://dev.stage.test", "https://dev.stage.test"]);

    // Shown, not trusted: discarded, it leaves nothing behind.
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    expect(called("http_cert_add")).toEqual([]);

    // Taken again and added: a file of its own, named after the host it came from.
    fireEvent.click(screen.getByRole("button", { name: "Take from the address" }));
    fireEvent.click(screen.getByRole("button", { name: "Take" }));
    fireEvent.click(await screen.findByRole("button", { name: "Add" }));
    expect(await screen.findByText("Added dev.stage.test.")).toBeDefined();
    expect(called("http_cert_add")).toEqual([{ environment: "stage", name: "dev.stage.test", pem: PEM }]);
  });

  test("a stand whose certificate is refused offers to take it, on the response itself", async () => {
    const PEM = "-----BEGIN CERTIFICATE-----\nMIIBAAAA\n-----END CERTIFICATE-----";
    answer = {
      ...reported({}),
      environment: "Stage",
      outcome: { kind: "failed", error: { code: "http.stand.certificate", params: { reason: "invalid peer certificate: UnknownIssuer" }, message: "RAW" } },
    };
    localStorage.setItem("http.environment", JSON.stringify("stage"));
    await shown("r1");
    fireEvent.click(sendButton());
    expect(await screen.findByText(/certificate is not trusted/)).toBeDefined();
    // From the address the request went to, its variables filled in: what was refused is what is taken.
    fireEvent.click(screen.getByRole("button", { name: "Take from the address" }));
    expect((screen.getByLabelText("Stand address") as HTMLInputElement).value).toBe("https://stage.test/orders");
    fetched = {
      pem: PEM,
      fingerprint: "7C:AD:15:73",
      chain: 2,
      subject: "stage.test",
      issuer: "stage.test",
      selfSigned: true,
      validUntil: "2126-09-01",
      expired: false,
      notYetValid: false,
    };
    fireEvent.click(screen.getByRole("button", { name: "Take" }));
    expect(await screen.findByText("Certificate from stage.test")).toBeDefined();
    // Two came back, and it is the root of them that is being added — one line, no count.
    expect(
      screen.getByText("Shown over a connection you do not trust yet. This is its root certificate."),
    ).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(await screen.findByText("Added stage.test.")).toBeDefined();
    expect(called("http_cert_add")).toEqual([{ environment: "stage", name: "stage.test", pem: PEM }]);
  });

  test("certificates are files of their own: loaded, pasted, listed, exported and removed", async () => {
    const PEM = "-----BEGIN CERTIFICATE-----\nMIIBAAAA\n-----END CERTIFICATE-----";
    certs = [{ name: "old", pem: PEM }];
    localStorage.setItem("http.environment", JSON.stringify("stage"));
    await shown();
    fireEvent.click(screen.getByLabelText("Edit the environment"));
    expect(await screen.findByText("old")).toBeDefined();
    expect(called("http_certs")).toEqual([{ environment: "stage" }]);

    // Several files at once, each under its own name; one with no certificate in it is said.
    const files = [new File([PEM + "\n" + PEM], "corp-ca.crt"), new File(["junk"], "notes.txt")];
    fireEvent.change(screen.getByTestId("http-cert-file"), { target: { files } });
    expect(await screen.findByText("corp-ca")).toBeDefined();
    expect(screen.getByText("2 certificates")).toBeDefined();
    expect(await screen.findByText("notes.txt not added: the certificate: what is in it is not a certificate")).toBeDefined();

    // Pasted, under the name typed; nothing to add until there is text.
    fireEvent.click(screen.getByRole("button", { name: "Paste" }));
    const add = screen.getByRole("button", { name: "Add" }) as HTMLButtonElement;
    expect(add.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Certificate name"), { target: { value: "old" } });
    fireEvent.change(screen.getByLabelText("Certificate PEM"), { target: { value: PEM } });
    fireEvent.click(add);
    expect(await screen.findByText("old 2")).toBeDefined();
    expect(screen.getByText("Added old 2.")).toBeDefined();
    expect(screen.queryByLabelText("Certificate PEM")).toBeNull();
    expect(called("http_cert_add").map((a) => a.name)).toEqual(["corp-ca", "notes", "old"]);

    // The dialog cancelled, nothing goes out.
    fireEvent.click(screen.getByLabelText("Export corp-ca"));
    await new Promise((r) => setTimeout(r, 20));
    expect(called("http_cert_export")).toEqual([]);
    savedTo = "/exported/ca.pem";
    fireEvent.click(screen.getByLabelText("Export corp-ca"));
    await waitFor(() => expect(called("http_cert_export")).toEqual([{ environment: "stage", name: "corp-ca", dest: "/exported/ca.pem" }]));
    fireEvent.click(screen.getByLabelText("Remove old"));
    await waitFor(() => expect(screen.queryByText("old") === null).toBe(true));
    expect(called("http_cert_delete")).toEqual([{ environment: "stage", name: "old" }]);
    // None of it is in what the environment saves.
    expect(called("http_environment_save").every((a) => !("trustedCert" in (a.environment as object)))).toBe(true);
  });

  test("a shown secret edited is saved as typed and stays shown", async () => {
    localStorage.setItem("http.environment", JSON.stringify("stage"));
    await shown();
    fireEvent.click(screen.getByLabelText("Edit the environment"));
    fireEvent.click(screen.getByLabelText("Show token"));
    const value = () => (screen.getAllByLabelText("Value") as HTMLInputElement[])[1];
    await waitFor(() => expect(value().value).toBe("hunter2"));
    fireEvent.change(value(), { target: { value: "hunter3" } });
    fireEvent.focusOut(value());
    await waitFor(() => expect(called("http_environment_save").length).toBe(1));
    expect((called("http_environment_save")[0]!.environment as Environment).variables[1].value).toBe("hunter3");
    await new Promise((r) => setTimeout(r, 20));
    expect([value().value, value().type]).toEqual(["hunter3", "text"]);
  });

  test("what a script writes while the form is open is kept as the form saves; what was typed stays", async () => {
    stage.variables.push({ key: "orderId", value: "1", secret: false, enabled: true });
    localStorage.setItem("http.environment", JSON.stringify("stage"));
    await shown();
    fireEvent.click(screen.getByLabelText("Edit the environment"));
    const value = (i: number) => (screen.getAllByLabelText("Value") as HTMLInputElement[])[i];
    const var_ = (key: string, value: string) => ({ key, value, secret: false, enabled: true });
    // An agent's send ran a script that set a variable: the form shows it, and has nothing to save.
    stage = { ...stage, variables: [STAGE.variables[0], STAGE.variables[1], var_("orderId", "7")] };
    act(() => told.forEach((tell) => tell()));
    await waitFor(() => expect(value(2).value).toBe("7"));
    fireEvent.focusOut(value(2));
    await new Promise((r) => setTimeout(r, 20));
    expect(called("http_environment_save")).toEqual([]);

    fireEvent.change(value(0), { target: { value: "https://mine.test" } });
    // Another, while a field is being typed in: it sets the one typed in and writes one more.
    stage = { ...stage, variables: [var_("baseUrl", "https://script.test"), STAGE.variables[1], var_("orderId", "7"), var_("session", "s1")] };
    act(() => told.forEach((tell) => tell()));
    await waitFor(() => expect(screen.getAllByLabelText("Value").length).toBe(4));
    expect([value(0).value, value(2).value, value(3).value]).toEqual(["https://mine.test", "7", "s1"]);
    fireEvent.focusOut(value(0));
    await waitFor(() => expect(called("http_environment_save").length).toBe(1));
    expect((called("http_environment_save")[0]!.environment as Environment).variables).toEqual([
      var_("baseUrl", "https://mine.test"),
      { key: "token", value: "•••", secret: true, enabled: true },
      var_("orderId", "7"),
      var_("session", "s1"),
    ]);
    // Read back as saved, nothing is left to save.
    await new Promise((r) => setTimeout(r, 20));
    fireEvent.focusOut(value(2));
    await new Promise((r) => setTimeout(r, 20));
    expect(called("http_environment_save").length).toBe(1);
  });

  test("a variable turned off is saved at once", async () => {
    localStorage.setItem("http.environment", JSON.stringify("stage"));
    await shown();
    fireEvent.click(screen.getByLabelText("Edit the environment"));
    fireEvent.click(screen.getByLabelText("Use baseUrl"));
    await waitFor(() => expect(called("http_environment_save").length).toBe(1));
    expect((called("http_environment_save")[0]!.environment as Environment).variables[0].enabled).toBe(false);
  });

  test("what is typed is saved as the form closes, with no field left", async () => {
    localStorage.setItem("http.environment", JSON.stringify("stage"));
    await shown();
    fireEvent.click(screen.getByLabelText("Edit the environment"));
    fireEvent.change(screen.getAllByLabelText("Value")[0], { target: { value: "https://stage3.test" } });
    fireEvent.keyDown(document, { key: "Escape", code: "Escape" });
    await waitFor(() => expect(called("http_environment_save").length).toBe(1));
    expect((called("http_environment_save")[0]!.environment as Environment).variables[0].value).toBe("https://stage3.test");
  });

  test("a saved secret is read only by its eye, shown until hidden, and sealed again once typed over", async () => {
    localStorage.setItem("http.environment", JSON.stringify("stage"));
    await shown();
    fireEvent.click(screen.getByLabelText("Edit the environment"));
    expect(called("http_environment_secret").length).toBe(0);
    expect(screen.queryByLabelText("Show baseUrl") === null).toBe(true);
    fireEvent.click(screen.getByLabelText("Show token"));
    const value = () => (screen.getAllByLabelText("Value") as HTMLInputElement[])[1];
    await waitFor(() => expect(value().value).toBe("hunter2"));
    expect(called("http_environment_secret")).toEqual([{ id: "stage", key: "token" }]);
    expect(value().type).toBe("text");
    fireEvent.click(screen.getByLabelText("Hide token"));
    expect(value().type).toBe("password");
    expect(value().value).toBe("hunter2");
    fireEvent.click(screen.getByLabelText("Show token"));
    expect(value().type).toBe("text");
    expect(called("http_environment_secret").length).toBe(1);
    // Only looked at, it is no change: leaving the field saves nothing, and it stays shown.
    fireEvent.focusOut(value());
    await new Promise((r) => setTimeout(r, 20));
    expect(called("http_environment_save")).toEqual([]);
    expect(value().value).toBe("hunter2");
    // Another field saved: the one the eye shows stays shown.
    fireEvent.change(screen.getAllByLabelText("Value")[0], { target: { value: "https://stage4.test" } });
    fireEvent.focusOut(screen.getAllByLabelText("Value")[0]);
    await waitFor(() => expect(called("http_environment_save").length).toBe(1));
    await new Promise((r) => setTimeout(r, 20));
    expect([value().value, value().type]).toEqual(["hunter2", "text"]);
    // The lock off shows the value again — the row is no longer sealed, so what is saved is the
    // value itself — and on again seals it, the field emptied with the mask behind it.
    fireEvent.click(screen.getByLabelText("token is a secret"));
    await waitFor(() => expect(value().value).toBe("hunter2"));
    expect(value().type).toBe("text");
    fireEvent.click(screen.getByLabelText("Make token a secret"));
    await waitFor(() => expect(value().value).toBe(""));
    expect(value().type).toBe("password");
    const sentToken = () => called("http_environment_save").slice(1).map((c) => (c!.environment as Environment).variables[1].value);
    expect(sentToken()).toEqual(["hunter2", "hunter2"]);
    // A value typed over it goes as itself, and the field is sealed again.
    fireEvent.change(value(), { target: { value: "new-one" } });
    fireEvent.focusOut(value());
    await waitFor(() => expect(value().value).toBe(""));
    expect(sentToken()).toEqual(["hunter2", "hunter2", "new-one"]);
    expect(value().type).toBe("password");
  });

  test("a value locked and unlocked again is back in the field, and the form still saves", async () => {
    localStorage.setItem("http.environment", JSON.stringify("stage"));
    await shown();
    fireEvent.click(screen.getByLabelText("Edit the environment"));
    const value = () => (screen.getAllByLabelText("Value") as HTMLInputElement[])[0];
    fireEvent.change(value(), { target: { value: "s3cr3t" } });
    fireEvent.focusOut(value());
    await waitFor(() => expect(called("http_environment_save").length).toBe(1));
    // Locked, the field is emptied: the value is behind the mask now.
    fireEvent.click(screen.getByLabelText("Make baseUrl a secret"));
    await waitFor(() => expect(value().value).toBe(""));
    expect(value().type).toBe("password");
    expect(value().placeholder).toContain("••• saved");
    // Unlocked, it is a plain row again: the value comes back into the field, rather than hidden
    // behind a mask nothing keeps any more.
    fireEvent.click(screen.getByLabelText("baseUrl is a secret"));
    await waitFor(() => expect(value().value).toBe("s3cr3t"));
    expect(called("http_environment_secret")).toEqual([{ id: "stage", key: "baseUrl" }]);
    expect([value().type, value().placeholder]).toEqual(["text", ""]);
    await waitFor(() => expect(stage.variables[0]).toEqual({ key: "baseUrl", value: "s3cr3t", secret: false, enabled: true }));
    // Another change saves too: the row left unmarked carries no mask, so nothing is refused.
    fireEvent.click(screen.getByLabelText("Use token"));
    await waitFor(() => expect(stage.variables[1].enabled).toBe(false));
    expect(screen.queryByText(/masked with no saved value/) === null).toBe(true);
    // And the edit after it still saves.
    fireEvent.change(value(), { target: { value: "s3cr3t2" } });
    fireEvent.focusOut(value());
    await waitFor(() => expect(stage.variables[0].value).toBe("s3cr3t2"));
  });

  test("a secret read while a row above is removed lands in its own row, not the one that moved up", async () => {
    localStorage.setItem("http.environment", JSON.stringify("stage"));
    await shown();
    fireEvent.click(screen.getByLabelText("Edit the environment"));
    fireEvent.click(screen.getByRole("button", { name: "Variable" }));
    fireEvent.click(screen.getByLabelText("Show token"));
    fireEvent.click(screen.getByLabelText("Remove baseUrl"));
    const values = () => (screen.getAllByLabelText("Value") as HTMLInputElement[]).map((v) => v.value);
    await waitFor(() => expect(values()).toEqual(["hunter2", ""]));
  });

  test("a renamed secret has no eye: nothing is saved under its new name", async () => {
    localStorage.setItem("http.environment", JSON.stringify("stage"));
    await shown();
    fireEvent.click(screen.getByLabelText("Edit the environment"));
    fireEvent.change(screen.getAllByLabelText("Variable")[1], { target: { value: "apiToken" } });
    expect(screen.queryByLabelText("Show apiToken") === null).toBe(true);
  });

  test("a {{ in a field lists the variables in scope, a secret masked, and a pick closes it", async () => {
    localStorage.setItem("http.environment", JSON.stringify("stage"));
    await shown("r2");
    const address = screen.getByLabelText("Address") as HTMLInputElement;
    fireEvent.change(address, { target: { value: "{{" } });
    const options = () => screen.queryAllByRole("option").map((o) => o.textContent);
    expect(options()).toEqual(["{{orderId}}9", "{{baseUrl}}https://stage.test", "{{token}}•••"]);
    fireEvent.change(address, { target: { value: "{{to" } });
    expect(options()).toEqual(["{{token}}•••"]);
    // Postman's dynamic ones once a `$` is typed, each by what it makes.
    fireEvent.change(address, { target: { value: "{{$randomEm" } });
    expect(options()).toEqual(["{{$randomEmail}}A random email address"]);
    // A hundred of them: the one the keys move to is scrolled into sight.
    // On Element.prototype, where the method itself lives: spying an inherited
    // method from HTMLElement.prototype leaves an own property there once the
    // spy is put back, and that shadows a later Element.prototype mock.
    const scrolled = spyOn(Element.prototype, "scrollIntoView");
    fireEvent.change(address, { target: { value: "{{$" } });
    for (let i = 0; i < 12; i++) fireEvent.keyDown(address, { key: "ArrowDown", code: "ArrowDown" });
    expect((scrolled.mock.contexts.at(-1) as unknown as HTMLElement).getAttribute("aria-selected")).toBe("true");
    expect((scrolled.mock.contexts.at(-1) as unknown as HTMLElement).textContent).toBe(screen.getAllByRole("option")[12].textContent);
    scrolled.mockRestore();
    fireEvent.keyDown(address, { key: "Escape", code: "Escape" });
    fireEvent.keyDown(address, { key: "Escape", code: "Escape" });
    expect(options()).toEqual([]);

    fireEvent.change(address, { target: { value: "{{" } });
    fireEvent.keyDown(address, { key: "ArrowDown", code: "ArrowDown" });
    expect(screen.getByRole("option", { selected: true }).textContent).toContain("{{baseUrl}}");
    fireEvent.keyDown(address, { key: "ArrowUp", code: "ArrowUp" });
    fireEvent.keyDown(address, { key: "ArrowUp", code: "ArrowUp" });
    expect(screen.getByRole("option", { selected: true }).textContent).toContain("{{token}}");
    fireEvent.keyDown(address, { key: "ArrowDown", code: "ArrowDown" });
    fireEvent.keyDown(address, { key: "ArrowDown", code: "ArrowDown" });
    fireEvent.keyDown(address, { key: "Enter", code: "Enter" });
    expect(address.value).toBe("{{baseUrl}}");
    expect(address.selectionStart).toBe(11);
    expect(options()).toEqual([]);

    fireEvent.change(address, { target: { value: "{{baseUrl}}/x?t={{" } });
    fireEvent.pointerDown(screen.getByRole("option", { name: /token/ }));
    expect(address.value).toBe("{{baseUrl}}/x?t={{token}}");

    // Typed in the middle: the caret lands after the variable, not at the end.
    fireEvent.change(address, { target: { value: "{{/x" } });
    // A click there: React makes onSelect from the mouseup, not from a `select` event.
    act(() => address.focus());
    address.setSelectionRange(2, 2);
    fireEvent.mouseUp(address);
    fireEvent.keyDown(address, { key: "Tab", code: "Tab" });
    expect(address.value).toBe("{{orderId}}/x");
    expect(address.selectionStart).toBe(11);

    fireEvent.change(address, { target: { value: "{{" } });
    fireEvent.blur(address);
    expect(options()).toEqual([]);
  });

  /// A selection dragged past the address's edge pulls its text along: WebKit scrolls a
  /// one-line input by nothing at all, and the selection is the browser's drag's own.
  test("a selection dragged past the address's edge pulls the text along, and let go it stops", async () => {
    await shown("r2");
    const field = screen.getByLabelText("Address") as HTMLInputElement;
    const real = globalThis.requestAnimationFrame;
    const realCancel = globalThis.cancelAnimationFrame;
    const frames: FrameRequestCallback[] = [];
    try {
      // A frame of the test's own, and a field whose text is wider than the room it has.
      globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => frames.push(cb)) as unknown as typeof requestAnimationFrame;
      globalThis.cancelAnimationFrame = (() => {}) as typeof cancelAnimationFrame;
      Object.defineProperty(field, "scrollWidth", { configurable: true, value: 170 });
      Object.defineProperty(field, "clientWidth", { configurable: true, value: 100 });
      const frame = () => act(() => frames.splice(0).forEach((cb) => cb(0)));
      const selected = () => [field.selectionStart, field.selectionEnd];

      // A value with something to select in it.
      act(() => field.focus());
      field.setSelectionRange(4, 9);
      act(() => fireEvent.pointerDown(field, { clientX: 40, button: 0 }));
      // Past the right edge — nothing in this DOM has a size of its own, so any point is.
      // 120 out is as fast as a frame goes: 24px.
      fireEvent.pointerMove(field, { clientX: 120 });
      frame();
      expect(field.scrollLeft).toBe(24);
      frame();
      expect(field.scrollLeft).toBe(48);
      // The selection is the browser's drag: nothing here writes into it.
      expect(selected()).toEqual([4, 9]);
      // Held inside the field, the pointer moves nothing.
      fireEvent.pointerMove(field, { clientX: 0 });
      frame();
      expect(field.scrollLeft).toBe(48);
      // Past the left edge, back the other way — and slower, 20 out being 6.67px.
      fireEvent.pointerMove(field, { clientX: -20 });
      frame();
      expect(field.scrollLeft).toBeCloseTo(48 - 20 / 3);
      // The field stops at its end, not past it.
      fireEvent.pointerMove(field, { clientX: 120 });
      frame();
      frame();
      expect(field.scrollLeft).toBe(70);
      // Nor past its beginning.
      fireEvent.pointerMove(field, { clientX: -72 });
      frame();
      frame();
      frame();
      expect(field.scrollLeft).toBe(0);
      frame();
      expect(field.scrollLeft).toBe(0);
      // Let go out past the edge, where a step would move it: the walk ends with the drag.
      fireEvent.pointerMove(field, { clientX: 120 });
      act(() => fireEvent.pointerUp(field));
      frame();
      expect(field.scrollLeft).toBe(0);
      expect(selected()).toEqual([4, 9]);
    } finally {
      globalThis.requestAnimationFrame = real;
      globalThis.cancelAnimationFrame = realCancel;
      delete (field as unknown as Record<string, unknown>).scrollWidth;
      delete (field as unknown as Record<string, unknown>).clientWidth;
    }
  });

  test("a script's own editor offers pm's names as they are typed — the response after it only — and a pick puts one in", async () => {
    await shown("r2");
    fireEvent.click(screen.getByRole("tab", { name: /Scripts/ }));
    const segments = within(screen.getByRole("tablist", { name: "Scripts, in the order they run" }));
    const editor = () => EditorView.findFromDOM(document.querySelector(".http-code-box .cm-editor") as HTMLElement)!;
    const offered = () => currentCompletions(editor().state).map((c) => c.label);
    fireEvent.click(segments.getByRole("tab", { name: "Pre-request" }));
    act(() => editor().dispatch({ changes: { from: 0, insert: "pm." }, selection: { anchor: 3 }, userEvent: "input.type" }));
    await waitFor(() => expect(offered()).toContain("environment"));
    expect(offered()).not.toContain("response");

    fireEvent.click(segments.getByRole("tab", { name: "Post-response" }));
    act(() => editor().dispatch({ changes: { from: 0, insert: "pm.response.to.have.st" }, selection: { anchor: 22 }, userEvent: "input.type" }));
    await waitFor(() => expect(offered()).toEqual(["status"]));
    expect(currentCompletions(editor().state)[0].detail).toBe("(code | reason)");
    // Drawn in the page's body, where the editor's box does not cut it.
    await waitFor(() => expect(document.querySelector(".cm-tooltip.http-completions")).not.toBeNull());
    expect(document.querySelector(".cm-tooltip.http-completions")!.closest(".cm-editor")).toBeNull();
    // CodeMirror takes no pick for its `interactionDelay` (75 ms) after the list opens.
    await new Promise((done) => setTimeout(done, 100));
    act(() => {
      editor().contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true }));
    });
    expect(editor().state.doc.toString()).toBe("pm.response.to.have.status");
  });

  test("a {{ in the body lists the same variables, and the registry's key puts one in", async () => {
    localStorage.setItem("http.environment", JSON.stringify("stage"));
    await shown("r1");
    fireEvent.click(screen.getByRole("tab", { name: /Body/ }));
    fireEvent.click(screen.getByRole("radio", { name: "raw" }));
    const view = EditorView.findFromDOM(document.querySelector(".http-editor .cm-editor") as HTMLElement)!;
    act(() => view.dispatch({ changes: { from: 0, insert: '{"t": "{{to}}"' }, selection: { anchor: 11 }, userEvent: "input.type" }));
    await waitFor(() => expect(currentCompletions(view.state).map((c) => [c.label, c.detail])).toEqual([["{{token}}", "•••"]]));
    // CodeMirror takes no pick for its `interactionDelay` (75 ms) after the list opens.
    await new Promise((done) => setTimeout(done, 100));
    act(() => {
      view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true }));
    });
    expect(view.state.doc.toString()).toBe('{"t": "{{token}}"');
    expect(view.state.selection.main.head).toBe(16);
  });

  test("a variable missing from the auth marks the Auth tab, not the address", async () => {
    localStorage.setItem("http.environment", JSON.stringify("stage"));
    await shown("r4");
    // Booleans, not elements: a failing expect prints an element's whole page, for minutes.
    expect(document.querySelector(".http-url-row.missing") !== null).toBe(false);
    const tab = screen.getByRole("tab", { name: /Auth/ });
    expect(tab.querySelector('[aria-label="Not in Stage: {{apiToken}}"]') !== null).toBe(true);
    // The request's Headers, before the response's.
    expect(screen.getAllByRole("tab", { name: /Headers/ })[0].querySelector(".http-dot-amber") !== null).toBe(false);
  });

  test("a curl pasted into the address is read as the request, not typed in", async () => {
    await shown("r2");
    const address = screen.getByLabelText("Address") as HTMLInputElement;
    const command = "curl 'https://api.test/v1/items' -H 'accept: application/json'";
    const notTyped = fireEvent.paste(address, { clipboardData: { getData: (type: string) => (type === "text/plain" || type === "text" ? command : "") } });
    expect(notTyped).toBe(false);
    await waitFor(() => expect(called("http_parse_curl")).toEqual([{ command }]));
  });

  test("a curl pasted where the paste event carries no text is still read, once it is in the address", async () => {
    await shown("r2");
    const address = screen.getByLabelText("Address") as HTMLInputElement;
    const command = "curl 'https://api.test/v1/items'";
    fireEvent.paste(address, { clipboardData: { getData: () => "" } });
    fireEvent.input(address, { target: { value: command }, inputType: "insertFromPaste" });
    await waitFor(() => expect(called("http_parse_curl")).toEqual([{ command }]));
    // Typed, it is an address like any other.
    fireEvent.input(address, { target: { value: "curl x" }, inputType: "insertText" });
    await new Promise((r) => setTimeout(r, 20));
    expect(called("http_parse_curl").length).toBe(1);
  });

  test("a `:id` typed in the address is a path variable: its value is Params', and the send carries it", async () => {
    await shown("r1");
    fireEvent.change(screen.getByLabelText("Address"), { target: { value: "{{baseUrl}}/patents/:id" } });
    // Nothing fills it yet: the address says so — beside the `{{baseUrl}}` no environment has —
    // and the name itself is not one typed in the table.
    await waitFor(() => expect(document.querySelector(".http-url-row")?.getAttribute("title")).toContain("Path variables with no value: :id"));
    fireEvent.click(screen.getByRole("tab", { name: /Params/ }));
    expect(screen.getByText("Path variables")).toBeDefined();
    const path = document.querySelector(".http-params table") as HTMLElement;
    expect(path.textContent).toContain(":id");
    expect(within(path).queryByRole("textbox", { name: "Path variable" })).toBeNull();
    fireEvent.change(within(path).getByLabelText("Value"), { target: { value: "1234" } });
    await waitFor(() => expect(document.querySelector(".http-url-row")?.getAttribute("title") ?? "").not.toContain("Path variables with no value"));
    await act(async () => fireEvent.click(sendButton()));
    await waitFor(() => expect(called("http_send").length).toBe(1));
    expect(called("http_send")[0]).toMatchObject({ request: { url: { raw: "{{baseUrl}}/patents/:id", variable: [{ key: "id", value: "1234" }] } } });
  });

  test("a Send stopped by an empty path variable puts the cursor in its field, and nothing goes out", async () => {
    await shown("r1");
    fireEvent.change(screen.getByLabelText("Address"), { target: { value: "{{baseUrl}}/patents/:id" } });
    // From another tab, as the keyboard's Send finds it: Params comes up first, the cursor after it.
    fireEvent.click(within(screen.getByRole("tablist", { name: "Request" })).getByRole("tab", { name: /Headers/ }));
    await act(async () => fireEvent.keyDown(window, { code: "Enter", key: "Enter", ...MOD }));
    expect(called("http_send")).toEqual([]);
    const path = document.querySelector(".http-params table") as HTMLElement;
    expect(document.activeElement).toBe(within(path).getByLabelText("Value"));
  });

  /** A dropdown of the page, opened by the name on its trigger. */
  const openDropdown = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

  test("a set of the collection's shared headers is added to a request, and taken out from its row", async () => {
    collectionVariables = [
      { key: "hdr.backend.clientType", value: "BACKEND" },
      { key: "hdr.backend.projectId", value: "CORP-WOWTAX" },
      { key: "hdr.partner.apiKey", value: "k-1" },
    ];
    await shown("r1");
    fireEvent.click(within(screen.getByRole("tablist", { name: "Request" })).getByRole("tab", { name: /Headers/ }));
    // One set of the two, chosen by its name.
    openDropdown("Add a set");
    fireEvent.click(screen.getByRole("option", { name: /backend/ }));
    const table = document.querySelector(".http-headers table") as HTMLElement;
    const values = () => within(table).getAllByLabelText("Value").map((field) => (field as HTMLInputElement).value);
    expect(values()).toEqual(["{{hdr.backend.clientType}}", "{{hdr.backend.projectId}}", ""]);
    expect(within(table).getAllByLabelText("Value").slice(0, 2).every((field) => (field as HTMLInputElement).readOnly)).toBe(true);
    // The set's rows are drawn as the set's, apart from the request's own, and neither its name nor
    // its value is edited here: both are the set's.
    expect(table.querySelectorAll("tr.in-set").length).toBe(2);
    expect(within(table).getAllByLabelText("Header").slice(0, 2).every((field) => (field as HTMLInputElement).readOnly)).toBe(true);
    expect((within(table).getAllByLabelText("Header")[2] as HTMLInputElement).readOnly).toBe(false);
    // `✕` takes the set's row out of the request — the set itself is untouched.
    fireEvent.click(within(table).getByRole("button", { name: "Take the set's row hdr.backend.clientType out of this request" }));
    expect(values()).toEqual(["{{hdr.backend.projectId}}", ""]);
    expect(called("http_set_row_delete")).toEqual([]);
  });

  test("the sets of shared headers are edited where their values live", async () => {
    collectionVariables = [
      { key: "hdr.backend.clientType", value: "BACKEND" },
      { key: "hdr.partner.apiKey", value: "k-1" },
    ];
    await shown("r1");
    fireEvent.click(screen.getByRole("button", { name: "Shared headers" }));
    await waitFor(() => expect(called("http_set").length).toBe(1));
    const sheet = () => document.querySelector(".http-set") as HTMLElement;
    // Each set by its name, its rows under it, and how many requests write each.
    expect(within(sheet()).getByRole("button", { name: "Rename the set backend" })).toBeDefined();
    expect(within(sheet()).getByRole("button", { name: "Rename the set partner" })).toBeDefined();
    expect(within(sheet()).getAllByTitle("written in one request").length).toBe(2);
    // A value written here is a change to the collection's variables, not to a request.
    const field = sheet().querySelector("input[aria-label='Value']") as HTMLInputElement;
    expect(field.value).toBe("BACKEND");
    fireEvent.change(field, { target: { value: "SERVICE" } });
    fireEvent.blur(field);
    await waitFor(() => expect(called("http_set_row_save")).toEqual([{ collection: "c", set: "backend", key: "clientType", value: "SERVICE" }]));
    // A key renamed within its set, then the set itself: each is one change the backend makes.
    fireEvent.click(screen.getByRole("button", { name: "Rename the key clientType" }));
    const renamedKey = screen.getByLabelText("The new name") as HTMLInputElement;
    fireEvent.change(renamedKey, { target: { value: "tenant" } });
    fireEvent.keyDown(renamedKey, { code: "Enter", key: "Enter" });
    await waitFor(() => expect(called("http_set_key_rename")).toEqual([{ collection: "c", set: "backend", from: "clientType", to: "tenant" }]));
    fireEvent.click(screen.getByRole("button", { name: "Rename the set backend" }));
    const renamedSet = screen.getByLabelText("The new name") as HTMLInputElement;
    fireEvent.change(renamedSet, { target: { value: "core" } });
    fireEvent.keyDown(renamedSet, { code: "Enter", key: "Enter" });
    await waitFor(() => expect(called("http_set_rename")).toEqual([{ collection: "c", from: "backend", to: "core" }]));
    // A set gone takes its rows with it.
    const before = called("http_collection_list").length;
    fireEvent.click(within(sheet()).getByRole("button", { name: "Delete the set partner" }));
    await waitFor(() => expect(called("http_set_delete")).toEqual([{ collection: "c", set: "partner" }]));
    expect(called("http_collection_list").length).toBeGreaterThan(before);
  });

  test("a row typed in the sheet is written when the field is left, by the button, or on close", async () => {
    collectionVariables = [{ key: "hdr.backend.clientType", value: "BACKEND" }];
    await shown("r1");
    fireEvent.click(screen.getByRole("button", { name: "Shared headers" }));
    await waitFor(() => expect(called("http_set").length).toBe(1));
    const saved = () => called("http_set_row_save").map((args) => [args.set, args.key, args.value]);
    // A row added to a set already there: leaving the value field — the row's last — is enough.
    const rows = () => document.querySelectorAll(".http-set-block");
    const block = () => within(rows()[0] as HTMLElement);
    fireEvent.change(block().getByLabelText("New key"), { target: { value: "projectId" } });
    fireEvent.change(block().getByLabelText("New value"), { target: { value: "CORP" } });
    fireEvent.blur(block().getByLabelText("New value"));
    await waitFor(() => expect(saved()).toEqual([["backend", "projectId", "CORP"]]));
    // So is the row's own button.
    fireEvent.change(block().getByLabelText("New key"), { target: { value: "tenant" } });
    fireEvent.change(block().getByLabelText("New value"), { target: { value: "acme" } });
    fireEvent.click(block().getByRole("button", { name: "Add the row" }));
    await waitFor(() => expect(saved()).toEqual([["backend", "projectId", "CORP"], ["backend", "tenant", "acme"]]));
    // A new set is a button and a name it gives itself, `headers_1`; its first row is typed under it.
    fireEvent.click(screen.getByRole("button", { name: "New set" }));
    const lastBlock = () => {
      const blocks = document.querySelectorAll(".http-set-block");
      return within(blocks[blocks.length - 1] as HTMLElement);
    };
    const draft = lastBlock;
    fireEvent.change(draft().getByLabelText("New key"), { target: { value: "region" } });
    fireEvent.change(draft().getByLabelText("New value"), { target: { value: "eu" } });
    fireEvent.click(draft().getByRole("button", { name: "Add the row" }));
    await waitFor(() => expect(saved()).toEqual([["backend", "projectId", "CORP"], ["backend", "tenant", "acme"], ["headers_1", "region", "eu"]]));
    // The set is the file's now, so its draft is gone: it is shown once, with its row.
    await waitFor(() => expect(document.querySelectorAll(".http-set-block").length).toBe(2));
    // A set renamed before it has a row keeps the name it is given, and the sheet closed with a row
    // typed writes it: the unmounting is no blur, and nothing typed is lost.
    fireEvent.click(screen.getByRole("button", { name: "New set" }));
    const second = lastBlock;
    fireEvent.click(second().getByRole("button", { name: "Rename the set headers_2" }));
    const named = screen.getByLabelText("The new name") as HTMLInputElement;
    fireEvent.change(named, { target: { value: "core" } });
    fireEvent.keyDown(named, { code: "Enter", key: "Enter" });
    const renamedDraft = lastBlock;
    fireEvent.change(renamedDraft().getByLabelText("New key"), { target: { value: "tenant" } });
    fireEvent.change(renamedDraft().getByLabelText("New value"), { target: { value: "acme" } });
    fireEvent.click(document.querySelector(".page-sheet-close") as HTMLElement);
    await waitFor(() => expect(saved()).toEqual([["backend", "projectId", "CORP"], ["backend", "tenant", "acme"], ["headers_1", "region", "eu"], ["core", "tenant", "acme"]]));
    // A new set with nothing typed into it, and the sheet closed, is no set: nothing written.
    fireEvent.click(screen.getByRole("button", { name: "Shared headers" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "New set" })).toBeDefined());
    fireEvent.click(screen.getByRole("button", { name: "New set" }));
    fireEvent.click(document.querySelector(".page-sheet-close") as HTMLElement);
    expect(saved()).toHaveLength(4);
  });

  test("a value built around a set's reference stays the request's own to type", async () => {
    collectionVariables = [{ key: "hdr.backend.token", value: "s3cret" }];
    await shown("r1");
    fireEvent.click(within(screen.getByRole("tablist", { name: "Request" })).getByRole("tab", { name: /Headers/ }));
    openDropdown("Add a set");
    fireEvent.click(screen.getByRole("option", { name: /backend/ }));
    // Only the whole reference is the set's; a value holding one is still the request's to type.
    const table = document.querySelector(".http-headers table") as HTMLElement;
    const [, fresh] = within(table).getAllByLabelText("Value") as HTMLInputElement[];
    expect(fresh.readOnly).toBe(false);
    fireEvent.change(fresh, { target: { value: "Bearer {{hdr.backend.token}}" } });
    expect((within(table).getAllByLabelText("Value")[1] as HTMLInputElement).readOnly).toBe(false);
    expect((within(table).getAllByLabelText("Value")[1] as HTMLInputElement).value).toBe("Bearer {{hdr.backend.token}}");
  });

  test("a request with scripts is marked; one with a body kept from Postman shows it and is refused", async () => {
    states = [{ item: "r1", listen: "prerequest", codes: ["x();"], hashes: ["h1"], on: true }];
    await shown("r3");
    fireEvent.click(screen.getByText("Orders API"));
    await waitFor(() => expect(screen.queryAllByLabelText("Postman scripts, on").length).toBe(1));
    expect(screen.queryByLabelText("Postman scripts, off") === null).toBe(true);
    fireEvent.click(screen.getByRole("tab", { name: /Body/ }));
    expect(screen.getByText(/kept from Postman as it came/)).toBeDefined();
    await act(async () => fireEvent.click(sendButton()));
    expect(await screen.findByText("a graphql body is kept from Postman and not sent yet")).toBeDefined();
  });
});

describe("the API page's memory", () => {
  test("a closed tab's response goes with it; reopening reads it afresh", async () => {
    stored = reported({});
    const { result } = renderHook(() => useHttpClient());
    await waitFor(() => expect(result.current.collections.length).toBe(1));
    act(() => result.current.open("r2"));
    await waitFor(() => expect(result.current.sent["r2"]?.view).toBeTruthy());
    const reads = called("http_response_last").length;

    act(() => result.current.close("r2"));
    await waitFor(() => expect(result.current.sent["r2"]).toBeUndefined());

    act(() => result.current.open("r2"));
    await waitFor(() => expect(called("http_response_last").length).toBe(reads + 1));
    await waitFor(() => expect(result.current.sent["r2"]?.view).toBeTruthy());
  });

  test("a response that lands after its tab closed does not refill the window", async () => {
    stored = reported({});
    holdResponse = true;
    const { result } = renderHook(() => useHttpClient());
    await waitFor(() => expect(result.current.collections.length).toBe(1));
    act(() => result.current.open("r2"));
    await waitFor(() => expect(heldResponses.length).toBe(1));
    act(() => result.current.close("r2"));
    await waitFor(() => expect(result.current.tabs).not.toContain("r2"));

    await act(async () => {
      heldResponses.shift()?.(stored);
    });
    expect(result.current.sent["r2"]).toBeUndefined();
  });

  test("a send that lands after its tab closed writes nothing", async () => {
    holdSends = true;
    const { result } = renderHook(() => useHttpClient());
    await waitFor(() => expect(result.current.collections.length).toBe(1));
    act(() => result.current.open("r2"));
    act(() => result.current.send("r2"));
    await waitFor(() => expect(heldSends.length).toBe(1));
    act(() => result.current.close("r2"));

    await act(async () => {
      heldSends.shift()?.(reported({}));
    });
    expect(result.current.sent["r2"]).toBeUndefined();
  });

  test("a response for a still-open tab survives another tab opening", async () => {
    holdSends = true;
    const { result } = renderHook(() => useHttpClient());
    await waitFor(() => expect(result.current.collections.length).toBe(1));
    act(() => result.current.open("r2"));
    act(() => result.current.send("r2"));
    await waitFor(() => expect(heldSends.length).toBe(1));
    act(() => result.current.open("r1"));

    await act(async () => {
      heldSends.shift()?.(reported({}));
    });
    await waitFor(() => expect(result.current.sent["r2"]?.view).toBeTruthy());
  });

  test("a read overtaken by close and reopen writes nothing", async () => {
    holdResponse = true;
    const { result } = renderHook(() => useHttpClient());
    await waitFor(() => expect(result.current.collections.length).toBe(1));
    act(() => result.current.open("r2"));
    await waitFor(() => expect(heldResponses.length).toBe(1));
    act(() => result.current.close("r2"));
    act(() => result.current.open("r2"));
    await waitFor(() => expect(heldResponses.length).toBe(2));

    // The old read lands first, the reopen's own after it: the fresh one wins.
    await act(async () => {
      heldResponses[0]?.({ ...reported({}), body: "stale" });
    });
    await act(async () => {
      heldResponses[1]?.({ ...reported({}), body: "fresh" });
    });
    expect(result.current.sent["r2"]?.view?.body).toBe("fresh");
  });

  test("a send landing while another tab closes keeps its answer", async () => {
    stored = reported({});
    const { result } = renderHook(() => useHttpClient());
    await waitFor(() => expect(result.current.collections.length).toBe(1));
    act(() => result.current.open("r1"));
    await waitFor(() => expect(result.current.sent["r1"]?.view).toBeTruthy());
    holdSends = true;
    act(() => result.current.open("r2"));
    act(() => result.current.send("r2"));
    await waitFor(() => expect(heldSends.length).toBe(1));
    act(() => result.current.close("r1"));

    await act(async () => {
      heldSends.shift()?.(reported({}));
    });
    await waitFor(() => expect(result.current.sent["r2"]?.view).toBeTruthy());
  });

  test("a history read overtaken by close and reopen writes nothing", async () => {
    holdHistory = true;
    const { result, rerender } = renderHook(({ shown }) => useHttpClient(shown), { initialProps: { shown: true } });
    await waitFor(() => expect(heldHistories.length).toBe(1));
    rerender({ shown: false });
    rerender({ shown: true });
    await waitFor(() => expect(heldHistories.length).toBe(2));

    // The reopen's list lands first, the old empty one after it.
    await act(async () => {
      heldHistories[1]?.([ENTRY]);
    });
    await act(async () => {
      heldHistories[0]?.([]);
    });
    expect(result.current.history?.length).toBe(1);
  });

  test("history that lands after its sheet closed does not refill the window", async () => {
    holdHistory = true;
    const { result, rerender } = renderHook(({ shown }) => useHttpClient(shown), { initialProps: { shown: true } });
    await waitFor(() => expect(heldHistories.length).toBe(1));
    rerender({ shown: false });

    await act(async () => {
      heldHistories.shift()?.([ENTRY]);
    });
    expect(result.current.history).toBeNull();
  });

  test("the history goes when its sheet closes, and is read afresh when it opens", async () => {
    const { result, rerender } = renderHook(({ shown }) => useHttpClient(shown), { initialProps: { shown: true } });
    await waitFor(() => expect(result.current.history).not.toBeNull());
    const reads = called("http_history_list").length;
    rerender({ shown: false });
    await waitFor(() => expect(result.current.history).toBeNull());
    rerender({ shown: true });
    await waitFor(() => expect(called("http_history_list").length).toBe(reads + 1));
  });
});

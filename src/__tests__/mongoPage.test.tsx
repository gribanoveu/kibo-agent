import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { MongoConnection } from "../lib/pages/mongo/mongo";

// The MongoDB page: a connection added with its connection string — which the
// page never gets back, only the address masked — its databases and
// collections in a tree, a collection's documents found, edited and deleted.

let connections: MongoConnection[];
let calls: { command: string; args?: Record<string, unknown> }[] = [];
let refusals: Record<string, string> = {};
let findNext: number | null = 7;
// What a find returns; `held` keeps the next one waiting until it is let go.
let findDocs: unknown[];
/** A queue of pages for `mongo_find_more`; null is the one Bob page. */
let morePages: { documents: unknown[]; next: number | null }[] | null = null;
let held: (() => void) | null = null;
let holdNext = false;
let heldCount: (() => void) | null = null;
let holding = new Set<string>();
let holds: Record<string, () => void> = {};
let inserted: { count: number; refused: string | null; rest: string | null };
let holdCount = false;
const ID_INDEX = { name: "_id_", keys: "{ _id: 1 }", unique: false, sparse: false, ttlSeconds: null, partial: null };
let indexList: unknown[] = [];
/** The databases the server lists; a test with two of them owns a refresh across both. */
let databases: { name: string; sizeOnDisk: number }[] = [];

const value = (text: string, bson: string) => ({ kind: "value", text, bson }) as const;
const DOC = {
  id: JSON.stringify({ $oid: "65f0a1b2c3d4e5f6a7b8c9d0" }),
  text: '{\n  _id: ObjectId("65f0a1b2c3d4e5f6a7b8c9d0"),\n  name: "Ann"\n}',
  fields: [
    ["_id", value('ObjectId("65f0a1b2c3d4e5f6a7b8c9d0")', "ObjectId")],
    ["name", value('"Ann"', "String")],
    ["tags", { kind: "array", items: [value('"vip"', "String"), { kind: "object", fields: [["n", value("NumberLong(5)", "Int64")]] }] }],
  ],
};

const BOB = { id: JSON.stringify({ $oid: "65f0a1b2c3d4e5f6a7b8c9d1" }), text: '{ name: "Bob" }', fields: [["name", value('"Bob"', "String")]] };

/** Documents of one shape: their texts as long as each other's. */
const named = (n: number, name: string) => ({ id: JSON.stringify({ $numberInt: String(n) }), text: `{ _id: ${n}, name: "${name}" }`, fields: [["_id", value(String(n), "Int32")], ["name", value(`"${name}"`, "String")]] });
const [ONE, TWO, SIX] = [named(1, "one"), named(2, "two"), named(6, "six")];

mock.module("@tauri-apps/api/core", () => ({
  invoke: (command: string, args?: Record<string, unknown>) => {
    calls.push({ command, args });
    // A command held answers once let go, as it would then.
    if (holding.delete(command)) return new Promise((resolve) => (holds[command] = () => resolve(answer(command, args))));
    return answer(command, args);
  },
  transformCallback: (callback: unknown) => callback,
}));

function answer(command: string, args?: Record<string, unknown>): Promise<unknown> {
  if (refusals[command]) return Promise.reject(refusals[command]);
  switch (command) {
    case "mongo_connections":
      return Promise.resolve(structuredClone(connections));
    case "mongo_connection_save": {
      const draft = args!.draft as { id?: string; name: string; uri?: string };
      if (draft.id) connections = connections.map((c) => (c.id === draft.id ? { ...c, name: draft.name } : c));
      else connections = [...connections, { id: `c${connections.length + 1}`, name: draft.name, address: draft.uri!.replace(/:[^:@/]+@/, ":•••@") }];
      return Promise.resolve(structuredClone(connections));
    }
    case "mongo_connection_delete":
      connections = connections.filter((c) => c.id !== args!.id);
      return Promise.resolve(structuredClone(connections));
    case "mongo_connection_test":
      return Promise.resolve("8.0.4");
    case "mongo_disconnect":
      return Promise.resolve(null);
    case "mongo_connection_string":
      return Promise.resolve("mongodb://root:secret@localhost:27017");
    case "mongo_databases":
      return Promise.resolve(structuredClone(databases));
    case "mongo_collections":
      return Promise.resolve([
        { name: "orders", kind: "collection" },
        { name: "big_orders", kind: "view" },
      ]);
    case "mongo_find": {
      const page = { documents: structuredClone(findDocs), next: findNext };
      if (!holdNext) return Promise.resolve(page);
      holdNext = false;
      return new Promise((resolve) => (held = () => resolve(page)));
    }
    case "mongo_find_more":
      if (morePages) return Promise.resolve(structuredClone(morePages.shift() ?? { documents: [], next: null }));
      return Promise.resolve({ documents: [BOB], next: null });
    case "mongo_count":
      if (!holdCount) return Promise.resolve(41);
      holdCount = false;
      return new Promise((resolve) => (heldCount = () => resolve(41)));
    case "mongo_filter_add": {
      const { filter, path, text, exclude } = args as { filter: string; path: string[]; text: string; exclude: boolean };
      return Promise.resolve(`${filter || "{}"} + ${path.join(".")}${exclude ? " != " : " = "}${text}`);
    }
    case "mongo_indexes":
      return Promise.resolve(structuredClone(indexList));
    case "mongo_aggregate": {
      const { pipeline, writes } = args as { pipeline: string; writes: boolean };
      const stage = ["$out", "$merge"].find((s) => pipeline.includes(s));
      if (stage && !writes) return Promise.resolve({ documents: [], writes: stage });
      return Promise.resolve({ documents: stage ? [] : structuredClone(findDocs), writes: null });
    }
    case "mongo_index_create":
      return Promise.resolve((args as { name: string | null }).name ?? "made_1");
    case "mongo_insert":
      return Promise.resolve(inserted);
    default:
      return Promise.resolve(null);
  }
}

mock.module("@tauri-apps/api/event", () => ({ listen: () => Promise.resolve(() => {}) }));

(window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
afterAll(() => {
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});

const { MongoPage } = await import("../components/pages/mongo/MongoPage");
const { forgetHistory, isHistory, pageRange, ranAgo, remember, withoutId } = await import("../lib/pages/mongo/mongo");
const { IS_MAC } = await import("../lib/shortcuts");
const MOD = IS_MAC ? { metaKey: true } : { ctrlKey: true };
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));
const page = () =>
  render(<MongoPage openPane={() => {}} openPage={() => {}} openChat={() => {}} removeChat={() => Promise.resolve(true)} chats={[]} />);
const sent = (command: string) => calls.filter((c) => c.command === command).map((c) => c.args);
const dialog = () => within(screen.getByRole("dialog"));

beforeEach(() => {
  localStorage.clear();
  calls = [];
  refusals = {};
  findNext = 7;
  findDocs = [DOC];
  morePages = null;
  held = null;
  holdNext = false;
  heldCount = null;
  holdCount = false;
  holding = new Set();
  indexList = [ID_INDEX];
  databases = [{ name: "shop", sizeOnDisk: 2_621_440 }];
  holds = {};
  inserted = { count: 1, refused: null, rest: null };
  connections = [{ id: "c1", name: "Local", address: "mongodb://root:•••@localhost:27017", agent: true }];
});

const openOrders = async () => {
  page();
  await settle();
  await expandConnection();
  fireEvent.click(screen.getByRole("button", { name: /^shop/ }));
  await settle();
  fireEvent.click(screen.getByRole("button", { name: "orders" }));
  await settle();
};

/** A connection's row: the first expand is what joins the server (docs/68). */
const expandConnection = async (name = "Local") => {
  fireEvent.click(within(screen.getByRole("group", { name })).getByRole("button", { name }));
  await settle();
};

/** The row's menu: Edit lives there now, not in the header. */
const editConnection = (name = "Local") => {
  fireEvent.click(within(screen.getByRole("group", { name })).getByRole("button", { name: "Connection actions" }));
  fireEvent.click(screen.getByRole("option", { name: "Edit" }));
};

describe("connections", () => {
  test("none yet: a connection added from the welcome, its string sent once and shown masked", async () => {
    connections = [];
    page();
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Add connection" }));
    fireEvent.change(dialog().getByLabelText("Name"), { target: { value: "Prod" } });
    fireEvent.change(dialog().getByLabelText(/Connection string/), { target: { value: "mongodb://admin:secret@db:27017" } });
    fireEvent.click(dialog().getByRole("button", { name: "Test" }));
    await settle();
    expect(dialog().getByText("Connected — MongoDB 8.0.4")).toBeTruthy();
    fireEvent.click(dialog().getByRole("button", { name: "Save" }));
    await settle();

    expect(sent("mongo_connection_save")).toEqual([{ draft: { id: undefined, name: "Prod", uri: "mongodb://admin:secret@db:27017", agent: false } }]);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByTitle("mongodb://admin:•••@db:27017")).toBeTruthy();
    // Asleep until its row is expanded: saving alone costs no handshake.
    expect(sent("mongo_databases")).toEqual([]);
    await expandConnection("Prod");
    expect(sent("mongo_databases")).toContainEqual({ connection: "c1" });
  });

  test("a connection saved twice before the first is back is saved once", async () => {
    connections = [];
    page();
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Add connection" }));
    fireEvent.change(dialog().getByLabelText("Name"), { target: { value: "Prod" } });
    const uri = dialog().getByLabelText(/Connection string/);
    fireEvent.change(uri, { target: { value: "mongodb://db" } });
    // Refused, it can be saved again.
    refusals.mongo_connection_save = "the vault is locked";
    fireEvent.click(dialog().getByRole("button", { name: "Save" }));
    await settle();
    delete refusals.mongo_connection_save;
    holding.add("mongo_connection_save");
    fireEvent.click(dialog().getByRole("button", { name: "Save" }));
    fireEvent.keyDown(uri, { key: "Enter", code: "Enter" });
    await settle();
    expect(sent("mongo_connection_save")).toHaveLength(2);
    holds.mongo_connection_save();
    await settle();
    expect(screen.queryByRole("dialog") === null).toBe(true);
    expect(connections).toHaveLength(1);
  });

  test("an edit with the string left empty keeps the saved one: no uri is sent", async () => {
    page();
    await settle();
    editConnection();
    expect((dialog().getByLabelText(/leave empty to keep/) as HTMLInputElement).placeholder).toBe("mongodb://root:•••@localhost:27017");
    fireEvent.change(dialog().getByLabelText("Name"), { target: { value: "Laptop" } });
    fireEvent.click(dialog().getByRole("button", { name: "Save" }));
    await settle();
    expect(sent("mongo_connection_save")).toEqual([{ draft: { id: "c1", name: "Laptop", uri: undefined, agent: true } }]);
  });

  test("the agent switch shows what was saved, and its change is sent", async () => {
    page();
    await settle();
    editConnection();
    const open = dialog().getByRole("switch", { name: "Open to the agent" });
    expect(open.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(open);
    fireEvent.click(dialog().getByRole("button", { name: "Save" }));
    await settle();
    expect(sent("mongo_connection_save")).toEqual([{ draft: { id: "c1", name: "Local", uri: undefined, agent: false } }]);
  });

  test("deleting one asks first", async () => {
    page();
    await settle();
    editConnection();
    fireEvent.click(dialog().getByRole("button", { name: "Delete" }));
    expect(screen.getByRole("dialog", { name: "Delete “Local”?" })).toBeTruthy();
    fireEvent.click(within(screen.getByRole("dialog", { name: "Delete “Local”?" })).getByRole("button", { name: "Delete" }));
    await settle();
    expect(sent("mongo_connection_delete")).toEqual([{ id: "c1" }]);
    expect(screen.getByRole("button", { name: "Add connection" })).toBeTruthy();
  });
});

describe("a collection", () => {
  test("its databases, then its collections, then its first page of documents", async () => {
    await openOrders();
    expect(screen.getByText("2.5 MB")).toBeTruthy();
    expect(screen.getByText("view")).toBeTruthy();
    expect(sent("mongo_find")).toEqual([{ target: { connection: "c1", database: "shop", collection: "orders" }, request: { filter: "", projection: "", sort: "", skip: 0, limit: 20 } }]);
    expect(within(screen.getByText('"Ann"').closest("li")!).getByText("String")).toBeTruthy();
    // No total until asked: on a view, counting runs its whole pipeline.
    expect(screen.getByText("1–1")).toBeTruthy();
    expect(sent("mongo_count")).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Count" }));
    await settle();
    expect(sent("mongo_count")).toEqual([{ target: { connection: "c1", database: "shop", collection: "orders" }, filter: "" }]);
    expect(screen.getByText("1–1 of 41")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Count" })).toBeNull();
  });

  test("a document's fields are a line each, what nests closed until opened or all expanded", async () => {
    await openOrders();
    const tags = screen.getByRole("button", { name: /tags.*Array \(2\)/ });
    expect(tags.getAttribute("aria-expanded")).toBe("false");
    // The key and the type are text the user can select; only the chevron toggles the row.
    expect(screen.getByText("tags").closest("button")).toBeNull();
    expect(screen.getByText("Array (2)").closest("button")).toBeNull();
    expect(screen.queryByText('"vip"')).toBeNull();
    fireEvent.click(tags);
    expect(screen.getByText('"vip"')).toBeTruthy();
    fireEvent.click(tags);
    expect(screen.queryByText('"vip"')).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Expand all" }));
    expect(screen.getByText('"vip"')).toBeTruthy();
    expect(screen.getByText("NumberLong(5)")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Collapse all" }));
    expect(screen.queryByText('"vip"')).toBeNull();
  });

  test("a field double-clicked puts the card in edit mode; Save sends what changed, all at once", async () => {
    await openOrders();
    fireEvent.doubleClick(screen.getByText('ObjectId("65f0a1b2c3d4e5f6a7b8c9d0")'));
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();

    fireEvent.doubleClick(screen.getByText('"Ann"'));
    const name = screen.getByRole("textbox", { name: "Edit name" }) as HTMLInputElement;
    expect(name.value).toBe('"Ann"');
    expect(screen.getByText("Double-click a value to change it; + on an object or array adds to it")).toBeTruthy();
    fireEvent.change(name, { target: { value: '"Bea"' } });

    // Opened under a toggle that "Expand all" remounts: the draft above stays.
    fireEvent.click(screen.getByRole("button", { name: "Expand all" }));
    expect((screen.getByRole("textbox", { name: "Edit name" }) as HTMLInputElement).value).toBe('"Bea"');
    fireEvent.doubleClick(screen.getByText("NumberLong(5)"));
    fireEvent.change(screen.getByRole("textbox", { name: "Edit tags.1.n" }), { target: { value: "NumberLong(6)" } });
    fireEvent.doubleClick(screen.getByText('"vip"'));
    expect(screen.getByText("2 fields changed")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await settle();
    expect(sent("mongo_set_fields")).toEqual([
      {
        target: { connection: "c1", database: "shop", collection: "orders" },
        id: DOC.id,
        changes: [
          { path: ["tags", "1", "n"], text: "NumberLong(6)" },
          { path: ["name"], text: '"Bea"' },
        ],
      },
    ]);
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(sent("mongo_find")).toHaveLength(2);
  });

  test("fields and items added go out with the changes: a new name, or the index after the array's last", async () => {
    await openOrders();
    // Adding is editing: outside it a value's + is the filter's, and nothing adds.
    expect(screen.queryByRole("button", { name: "Add item to tags" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Add field" })).toBeNull();
    fireEvent.doubleClick(screen.getByText('"Ann"'));
    expect(screen.queryByRole("button", { name: "Filter by name" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Add item to tags" }));
    fireEvent.change(screen.getByRole("textbox", { name: "New item of tags" }), { target: { value: '"x"' } });
    fireEvent.click(screen.getByRole("button", { name: "Add item to tags" }));
    const items = screen.getAllByRole("textbox", { name: "New item of tags" });
    expect(items.map((item) => item.closest("li")!.querySelector(".mongo-entry-key")!.textContent)).toEqual(["2", "3"]);
    fireEvent.change(items[1], { target: { value: "7" } });
    // A removed one leaves no gap: the next takes its index.
    fireEvent.click(screen.getAllByRole("button", { name: "Remove the new item of tags" })[0]);
    expect(screen.getByRole("textbox", { name: "New item of tags" }).closest("li")!.querySelector(".mongo-entry-key")!.textContent).toBe("2");

    fireEvent.click(screen.getByRole("button", { name: "Add field to tags.1" }));
    fireEvent.change(screen.getByRole("textbox", { name: "New field name in tags.1" }), { target: { value: "m" } });
    fireEvent.change(screen.getByRole("textbox", { name: "New field value in tags.1" }), { target: { value: "1" } });
    fireEvent.click(screen.getByRole("button", { name: "Add field" }));
    fireEvent.change(screen.getByRole("textbox", { name: "New field name in the document" }), { target: { value: "note" } });
    const note = screen.getByRole("textbox", { name: "New field value in the document" });
    fireEvent.change(note, { target: { value: '"hi"' } });
    expect(screen.getByText("3 fields changed")).toBeTruthy();
    fireEvent.keyDown(note, { code: "Enter" });
    await settle();
    expect(sent("mongo_set_fields")[0]!.changes).toEqual([
      { path: ["tags", "2"], text: "7" },
      { path: ["tags", "1", "m"], text: "1" },
      { path: ["note"], text: '"hi"' },
    ]);
    expect(screen.queryByRole("textbox", { name: "New item of tags" })).toBeNull();
  });

  test("Cancel or Escape leaves edit mode with nothing sent, and Enter saves", async () => {
    await openOrders();
    fireEvent.doubleClick(screen.getByText('"Ann"'));
    fireEvent.change(screen.getByRole("textbox", { name: "Edit name" }), { target: { value: '"Bea"' } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("textbox", { name: "Edit name" })).toBeNull();
    expect(screen.getByText('"Ann"')).toBeTruthy();

    fireEvent.doubleClick(screen.getByText('"Ann"'));
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Edit name" }), { code: "Escape" });
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(sent("mongo_set_fields")).toEqual([]);

    fireEvent.doubleClick(screen.getByText('"Ann"'));
    const name = screen.getByRole("textbox", { name: "Edit name" });
    fireEvent.change(name, { target: { value: '"Cy"' } });
    fireEvent.keyDown(name, { code: "Enter" });
    await settle();
    expect(sent("mongo_set_fields")).toHaveLength(1);
  });

  test("a save the server refuses stays in edit mode with the reason on the card", async () => {
    refusals.mongo_set_fields = "name: line 1, column 1: expected a value";
    await openOrders();
    fireEvent.doubleClick(screen.getByText('"Ann"'));
    fireEvent.change(screen.getByRole("textbox", { name: "Edit name" }), { target: { value: "Bea" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await settle();
    expect(screen.getByRole("textbox", { name: "Edit name" }).closest("article")!.textContent).toContain("name: line 1, column 1: expected a value");
    expect(screen.getByRole("button", { name: "Save" })).toBeTruthy();
  });

  test("a field's + and − add its condition to the filter, which is found only once Find is pressed", async () => {
    await openOrders();
    const filter = screen.getByRole("combobox", { name: "Filter" }) as HTMLInputElement;
    fireEvent.change(filter, { target: { value: "{ a: 1 }" } });
    fireEvent.click(screen.getByRole("button", { name: "Filter by name" }));
    await settle();
    expect(filter.value).toBe('{ a: 1 } + name = "Ann"');

    fireEvent.click(screen.getByRole("button", { name: "Expand all" }));
    // An array's item by the array's name: any of its items matches.
    fireEvent.click(screen.getByRole("button", { name: "Filter out tags.n" }));
    await settle();
    expect(sent("mongo_filter_add")[1]).toEqual({ filter: '{ a: 1 } + name = "Ann"', path: ["tags", "n"], text: "NumberLong(5)", exclude: true });
    expect(filter.value).toBe('{ a: 1 } + name = "Ann" + tags.n != NumberLong(5)');
    expect(sent("mongo_find")).toHaveLength(1);

    refusals.mongo_filter_add = "the filter: line 1, column 3: expected ':'";
    fireEvent.click(screen.getByRole("button", { name: "Filter by tags" }));
    await settle();
    expect(screen.getByText("the filter: line 1, column 3: expected ':'")).toBeTruthy();
    expect(filter.value).toBe('{ a: 1 } + name = "Ann" + tags.n != NumberLong(5)');
  });

  test("a value copies as it would be pasted — a string without its quotes", async () => {
    const copied: string[] = [];
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => void copied.push(text) } });
    await openOrders();
    expect(screen.getByText("3 fields")).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Copy name" })));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Copy _id" })));
    expect(copied).toEqual(["Ann", 'ObjectId("65f0a1b2c3d4e5f6a7b8c9d0")']);
  });

  test("the filter helps: brackets close, the documents' fields are suggested, Tab or Enter takes one", async () => {
    await openOrders();
    const filter = screen.getByRole("combobox", { name: "Filter" }) as HTMLInputElement;
    filter.focus();
    fireEvent.keyDown(filter, { key: "{", code: "BracketLeft" });
    expect(filter.value).toBe("{}");
    expect(filter.selectionStart).toBe(1);
    fireEvent.keyDown(filter, { key: "Backspace", code: "Backspace" });
    expect(filter.value).toBe("");

    fireEvent.change(filter, { target: { value: "{ na" } });
    const list = screen.getByRole("listbox", { name: "Suggestions for the filter" });
    expect(within(list).getAllByRole("option").map((o) => o.textContent)).toEqual(["nameStringTab"]);
    expect(filter.getAttribute("aria-expanded")).toBe("true");
    fireEvent.keyDown(filter, { key: "Tab", code: "Tab" });
    expect(filter.value).toBe('{ name: ""');
    expect(filter.selectionStart).toBe(9);
    expect(screen.queryByRole("listbox", { name: "Suggestions for the filter" })).toBeNull();

    // Escape closes the list; Enter then finds instead of picking.
    fireEvent.change(filter, { target: { value: "{ ta" } });
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["tagsArrayTab", "tags.nInt64"]);
    fireEvent.keyDown(filter, { key: "Escape", code: "Escape" });
    expect(screen.queryByRole("listbox", { name: "Suggestions for the filter" })).toBeNull();
    fireEvent.keyDown(filter, { key: "Enter", code: "Enter" });
    await settle();
    expect(sent("mongo_find").at(-1)).toMatchObject({ request: { filter: "{ ta" } });

    // With the list open, Enter takes the suggestion and finds nothing.
    fireEvent.change(filter, { target: { value: "{ $exi" } });
    fireEvent.keyDown(filter, { key: "Enter", code: "Enter" });
    expect(filter.value).toBe("{ $exists: true");
    expect(sent("mongo_find")).toHaveLength(2);
  });

  test("an example picked replaces the filter, its field selected to type over", async () => {
    await openOrders();
    const filter = screen.getByRole("combobox", { name: "Filter" }) as HTMLInputElement;
    fireEvent.click(screen.getAllByRole("button", { name: "Examples" })[0]);
    fireEvent.click(screen.getByRole("option", { name: /Not equal to/ }));
    expect(filter.value).toBe('{ field: { $ne: "value" } }');
    expect([filter.selectionStart, filter.selectionEnd]).toEqual([2, 7]);
  });

  test("a query run is kept in the collection's history, and picked from it runs again", async () => {
    await openOrders();
    fireEvent.click(screen.getByRole("button", { name: "History" }));
    expect(screen.getByText("No queries run yet")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "History" }));

    const filter = screen.getByRole("combobox", { name: "Filter" }) as HTMLInputElement;
    fireEvent.change(filter, { target: { value: "{ name: 'Ann' }" } });
    fireEvent.keyDown(filter, { code: "Enter" });
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Reset" }));
    expect(filter.value).toBe("");

    fireEvent.click(screen.getByRole("button", { name: "History" }));
    // Under the query, when it ran, counted as the menu opened.
    fireEvent.click(screen.getByRole("option", { name: "{ name: 'Ann' } now" }));
    await settle();
    expect(filter.value).toBe("{ name: 'Ann' }");
    expect(sent("mongo_find")).toHaveLength(3);
    expect(sent("mongo_find").at(-1)).toMatchObject({ request: { filter: "{ name: 'Ann' }", skip: 0 } });
  });

  test("a filter is found with Enter, and the next page skips what was shown", async () => {
    await openOrders();
    const filter = screen.getByLabelText("Filter");
    fireEvent.change(filter, { target: { value: "{ name: /^A/ }" } });
    fireEvent.keyDown(filter, { code: "Enter" });
    await settle();
    expect(sent("mongo_find").at(-1)).toMatchObject({ request: { filter: "{ name: /^A/ }", skip: 0 } });
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    await settle();
    // The next page goes on from the find left open, not from a new one.
    expect(sent("mongo_find_more")).toEqual([{ next: 7 }]);
    expect(sent("mongo_find")).toHaveLength(2);
    expect(screen.getByText('"Bob"')).toBeTruthy();
    expect(screen.getByText("21–21")).toBeTruthy();
    const next = screen.getByRole("button", { name: "Next page" }) as HTMLButtonElement;
    expect(next.disabled).toBe(true);

    // Back and forth over what was read asks for nothing.
    fireEvent.click(screen.getByRole("button", { name: "Previous page" }));
    expect(screen.getByText('"Ann"')).toBeTruthy();
    expect((screen.getByRole("button", { name: "Previous page" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(next);
    await settle();
    expect(screen.getByText('"Bob"')).toBeTruthy();
    expect(sent("mongo_find_more")).toHaveLength(1);
    expect(sent("mongo_find")).toHaveLength(2);
  });

  /// The kept pages are a window, not the whole find: past ten the oldest go,
  /// and going back past them reads afresh from where they began.
  test("pages past the kept window go, and going back past them reads afresh", async () => {
    morePages = Array.from({ length: 12 }, (_, i) => ({ documents: [named(100 + i, `p${i}`)], next: 8 + i }));
    await openOrders();
    for (let i = 0; i < 12; i++) {
      fireEvent.click(screen.getByRole("button", { name: "Next page" }));
      await settle();
    }
    expect(sent("mongo_find_more")).toHaveLength(12);
    expect(screen.getByText("241–241")).toBeTruthy();

    // Back among the kept ten asks for nothing.
    const finds = sent("mongo_find").length;
    for (let i = 0; i < 9; i++) fireEvent.click(screen.getByRole("button", { name: "Previous page" }));
    expect(screen.getByText("61–61")).toBeTruthy();
    expect(sent("mongo_find")).toHaveLength(finds);
    expect(sent("mongo_find_more")).toHaveLength(12);

    // One more back is past the window: a find of its own from there.
    fireEvent.click(screen.getByRole("button", { name: "Previous page" }));
    await settle();
    expect(sent("mongo_find").at(-1)).toMatchObject({ request: { skip: 40 } });
    expect(screen.getByText("41–41")).toBeTruthy();
  });

  test("a find left open is closed when another replaces it or the tab closes", async () => {
    await openOrders();
    expect(sent("mongo_find_close")).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Find" }));
    await settle();
    expect(sent("mongo_find_close")).toEqual([{ next: 7 }]);
    fireEvent.click(screen.getByRole("button", { name: "Close shop.orders" }));
    await settle();
    expect(sent("mongo_find_close")).toEqual([{ next: 7 }, { next: 7 }]);
  });

  test("the last page has no next, and the page waits under a spinner while it is read", async () => {
    findNext = null;
    page();
    await settle();
    await expandConnection();
    fireEvent.click(screen.getByRole("button", { name: /^shop/ }));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "orders" }));
    expect(screen.getByRole("status").textContent).toContain("Loading documents");
    await settle();
    expect(screen.queryByRole("status")).toBeNull();
    expect((screen.getByRole("button", { name: "Next page" }) as HTMLButtonElement).disabled).toBe(true);
  });

  test("the backend's word on a bad query is shown as it is", async () => {
    await openOrders();
    refusals.mongo_find = "the filter: line 1, column 9: expected ':'";
    fireEvent.click(screen.getByRole("button", { name: "Find" }));
    await settle();
    expect(screen.getByText("the filter: line 1, column 9: expected ':'")).toBeTruthy();
  });

  test("a document edited is replaced by its _id, and found again", async () => {
    await openOrders();
    fireEvent.click(screen.getByRole("button", { name: "Edit document" }));
    const editor = dialog().getByRole("textbox");
    expect((editor as HTMLTextAreaElement).value).toBe(DOC.text);
    // A document being replaced keeps its own _id in the text: no new-id field.
    expect(dialog().queryByRole("button", { name: "Regenerate _id" })).toBeNull();
    fireEvent.change(editor, { target: { value: DOC.text.replace("Ann", "Bea") } });
    fireEvent.keyDown(editor, { code: "Enter", ...MOD });
    await settle();
    expect(sent("mongo_replace")).toEqual([{ target: { connection: "c1", database: "shop", collection: "orders" }, id: DOC.id, text: DOC.text.replace("Ann", "Bea") }]);
    expect(sent("mongo_find")).toHaveLength(2);
  });

  test("a refused edit stays open with the reason", async () => {
    await openOrders();
    refusals.mongo_replace = "the _id cannot change — insert a copy and delete this one instead";
    fireEvent.click(screen.getByRole("button", { name: "Edit document" }));
    fireEvent.click(dialog().getByRole("button", { name: "Replace" }));
    await settle();
    expect(dialog().getByText(/the _id cannot change/)).toBeTruthy();
  });

  /// The new document's _id stands in a field of its own above the editor:
  /// the editor starts empty, and each dialog makes a fresh id.
  test("an insert starts from an empty document, with a new _id shown above it, fresh each time", async () => {
    await openOrders();
    fireEvent.click(screen.getByRole("button", { name: "Insert document" }));
    expect((dialog().getByRole("textbox") as HTMLTextAreaElement).value).toBe("{\n  \n}");
    const id = dialog().getByText(/^[0-9a-f]{24}$/).textContent!;
    expect(Math.abs(parseInt(id.slice(0, 8), 16) - Date.now() / 1000)).toBeLessThan(5);
    fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "Insert document" }));
    expect(dialog().getByText(/^[0-9a-f]{24}$/).textContent).not.toBe(id);
  });

  test("the new _id can be made again or copied on its own, the editor left as it was", async () => {
    const copied: string[] = [];
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => void copied.push(text) } });
    await openOrders();
    fireEvent.click(screen.getByRole("button", { name: "Insert document" }));
    const before = dialog().getByText(/^[0-9a-f]{24}$/).textContent!;
    fireEvent.click(dialog().getByRole("button", { name: "Regenerate _id" }));
    const after = dialog().getByText(/^[0-9a-f]{24}$/).textContent!;
    expect(after).not.toBe(before);
    await act(async () => fireEvent.click(dialog().getByRole("button", { name: "Copy _id" })));
    expect(copied).toEqual([after]);
    expect((dialog().getByRole("textbox") as HTMLTextAreaElement).value).toBe("{\n  \n}");
  });

  test("the _id shown beside the editor is the one the new document is inserted with", async () => {
    await openOrders();
    fireEvent.click(screen.getByRole("button", { name: "Insert document" }));
    const id = dialog().getByText(/^[0-9a-f]{24}$/).textContent!;
    fireEvent.change(dialog().getByRole("textbox"), { target: { value: "{ name: 'a' }" } });
    fireEvent.click(dialog().getByRole("button", { name: "Insert" }));
    await settle();
    expect(sent("mongo_insert")).toEqual([{ target: { connection: "c1", database: "shop", collection: "orders" }, text: "{ name: 'a' }", id }]);
  });

  test("a refused insert says why in the dialog, closed with its ×, and leaves with the dialog", async () => {
    refusals.mongo_insert = "E11000 duplicate key error (DuplicateKey)";
    await openOrders();
    fireEvent.click(screen.getByRole("button", { name: "Insert document" }));
    fireEvent.click(dialog().getByRole("button", { name: "Insert" }));
    await settle();
    expect(dialog().getByRole("alert").textContent).toContain("E11000 duplicate key error");
    fireEvent.click(within(dialog().getByRole("alert")).getByRole("button", { name: "Close" }));
    expect(dialog().queryByRole("alert")).toBeNull();

    fireEvent.click(dialog().getByRole("button", { name: "Insert" }));
    await settle();
    fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("a clone starts without the _id, its new one shown above, and is inserted with it", async () => {
    await openOrders();
    fireEvent.click(screen.getByRole("button", { name: "Clone document" }));
    expect((dialog().getByRole("textbox") as HTMLTextAreaElement).value).toBe('{\n  name: "Ann"\n}');
    const id = dialog().getByText(/^[0-9a-f]{24}$/).textContent!;
    fireEvent.click(dialog().getByRole("button", { name: "Insert" }));
    await settle();
    expect(sent("mongo_insert")).toEqual([{ target: { connection: "c1", database: "shop", collection: "orders" }, text: '{\n  name: "Ann"\n}', id }]);
  });

  test("a document is deleted only after asking", async () => {
    await openOrders();
    fireEvent.click(screen.getByRole("button", { name: "Delete document" }));
    expect(sent("mongo_delete")).toEqual([]);
    fireEvent.click(dialog().getByRole("button", { name: "Delete" }));
    await settle();
    expect(sent("mongo_delete")).toEqual([{ target: { connection: "c1", database: "shop", collection: "orders" }, id: DOC.id }]);
  });

  test("two collections open in tabs, each keeping its own query", async () => {
    await openOrders();
    // The other tab's query bar is there too, hidden.
    const filter = () => screen.getAllByLabelText("Filter").find((el) => !el.closest("[hidden]")) as HTMLInputElement;
    fireEvent.change(filter(), { target: { value: "{ a: 1 }" } });
    fireEvent.click(screen.getByRole("button", { name: /big_orders/ }));
    await settle();
    expect(screen.getAllByRole("tab", { name: /orders/ }).map((t) => t.textContent)).toEqual(["orders", "big_orders"]);
    expect(filter().value).toBe("");
    expect(sent("mongo_find").at(-1)).toMatchObject({ target: { collection: "big_orders" } });

    fireEvent.click(screen.getByRole("tab", { name: "orders" }));
    expect(filter().value).toBe("{ a: 1 }");
    fireEvent.click(screen.getByRole("button", { name: "Close shop.orders" }));
    expect(screen.getAllByRole("tab", { name: /orders/ }).map((t) => t.textContent)).toEqual(["big_orders"]);
    expect(screen.getByRole("tab", { name: "big_orders" }).getAttribute("aria-selected")).toBe("true");
  });

  test("a find with a projection shows parts of documents: nothing that writes by what is shown", async () => {
    await openOrders();
    expect(screen.getByRole("button", { name: "Edit document" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Options" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Project" }), { target: { value: "{ name: 1 }" } });
    fireEvent.click(screen.getByRole("button", { name: "Find" }));
    await settle();
    expect(screen.queryByRole("button", { name: "Edit document" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Clone document" })).toBeNull();
    // Nor Delete: a projection can compute the _id too, `{ _id: "$parentId" }`.
    expect(screen.queryByRole("button", { name: "Delete document" })).toBeNull();
    // Nor a field changed alone: a projection reshapes what is shown — `$slice`, `$elemMatch`,
    // a computed field — so a path on the card is not the one in the document.
    fireEvent.doubleClick(screen.getByText('"Ann"'));
    expect(screen.queryByRole("textbox", { name: "Edit name" })).toBeNull();
  });

  test("an edit begun stays with its document when the list is found again around it", async () => {
    findDocs = [ONE, TWO, SIX];
    await openOrders();
    fireEvent.doubleClick(screen.getByText('"two"'));
    fireEvent.change(screen.getByRole("textbox", { name: "Edit name" }), { target: { value: '"2"' } });
    // The first one deleted: the rest move up a place.
    findDocs = [TWO, SIX];
    fireEvent.click(screen.getAllByRole("button", { name: "Delete document" })[0]);
    fireEvent.click(dialog().getByRole("button", { name: "Delete" }));
    await settle();
    expect(sent("mongo_delete").map((a) => a!.id)).toEqual([ONE.id]);
    const editing = screen.getByRole("textbox", { name: "Edit name" }).closest("article")!;
    expect(within(editing).queryByText('"six"')).toBeNull();
    fireEvent.click(within(editing).getByRole("button", { name: "Save" }));
    await settle();
    expect(sent("mongo_set_fields").map((a) => a!.id)).toEqual([TWO.id]);
  });

  test("a query typed and not run stays typed while the list is found again, and the page size stays chosen", async () => {
    await openOrders();
    fireEvent.click(screen.getByRole("button", { name: "20 per page" }));
    fireEvent.click(screen.getByRole("option", { name: "50 per page" }));
    await settle();
    const filter = screen.getByRole("combobox", { name: "Filter" }) as HTMLInputElement;
    fireEvent.change(filter, { target: { value: "{ name: 'A' }" } });
    fireEvent.click(screen.getByRole("button", { name: "Find again" }));
    await settle();
    expect(filter.value).toBe("{ name: 'A' }");
    expect(sent("mongo_find").at(-1)).toMatchObject({ request: { filter: "", limit: 50 } });
    fireEvent.click(screen.getByRole("button", { name: "Find" }));
    await settle();
    expect(sent("mongo_find").at(-1)).toMatchObject({ request: { filter: "{ name: 'A' }", limit: 50 } });
  });

  test("a refused find leaves the last one in place: what is shown is found again, and counted, by its own filter", async () => {
    await openOrders();
    const filter = screen.getByRole("combobox", { name: "Filter" }) as HTMLInputElement;
    fireEvent.change(filter, { target: { value: "{ a: }" } });
    refusals.mongo_find = "the filter: line 1, column 6: expected a value";
    fireEvent.click(screen.getByRole("button", { name: "Find" }));
    await settle();
    expect(filter.value).toBe("{ a: }");
    delete refusals.mongo_find;
    fireEvent.click(screen.getByRole("button", { name: "Count" }));
    await settle();
    expect(sent("mongo_count").at(-1)).toMatchObject({ filter: "" });
    fireEvent.click(screen.getByRole("button", { name: "Delete document" }));
    fireEvent.click(dialog().getByRole("button", { name: "Delete" }));
    await settle();
    expect(sent("mongo_find").at(-1)).toMatchObject({ request: { filter: "", skip: 0 } });
  });

  test("a find that comes back after its tab closed, or after another find, has its cursor closed", async () => {
    await openOrders();
    holdNext = true;
    findNext = 8;
    fireEvent.click(screen.getByRole("button", { name: "Find" }));
    await settle();
    // Another find while it waits — Enter is not held back by the busy buttons: the waiting one is stale when it comes.
    findNext = 9;
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Filter" }), { code: "Enter" });
    await settle();
    expect(sent("mongo_find_close")).toEqual([{ next: 7 }]);
    held!();
    await settle();
    expect(sent("mongo_find_close")).toEqual([{ next: 7 }, { next: 8 }]);

    holdNext = true;
    findNext = 10;
    fireEvent.click(screen.getByRole("button", { name: "Find" }));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Close shop.orders" }));
    await settle();
    held!();
    await settle();
    expect(sent("mongo_find_close")).toEqual([{ next: 7 }, { next: 8 }, { next: 9 }, { next: 10 }]);
  });

  test("a saved connection given a new URI is another server: its tabs close and its databases are read again on expand", async () => {
    await openOrders();
    editConnection();
    fireEvent.change(dialog().getByLabelText(/Connection string/), { target: { value: "mongodb://elsewhere" } });
    fireEvent.click(dialog().getByRole("button", { name: "Save" }));
    await settle();
    expect(screen.queryByRole("tab", { name: "orders" })).toBeNull();
    expect(sent("mongo_find_close")).toEqual([{ next: 7 }]);
    // A new URI sleeps the tree: the next expand is what reads the new server.
    expect(sent("mongo_databases")).toHaveLength(1);
    await expandConnection();
    expect(sent("mongo_databases")).toHaveLength(2);

    // A new name alone is the same server: nothing is read again.
    fireEvent.click(screen.getByRole("button", { name: /^shop/ }));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "orders" }));
    await settle();
    editConnection();
    fireEvent.change(dialog().getByLabelText("Name"), { target: { value: "Laptop" } });
    fireEvent.click(dialog().getByRole("button", { name: "Save" }));
    await settle();
    expect(screen.getByRole("tab", { name: "orders" })).toBeTruthy();
    expect(sent("mongo_databases")).toHaveLength(2);
  });

  test("a view's document seen twice on a page is two cards, kept apart", async () => {
    findDocs = [ONE, ONE, TWO];
    const errors = spyOn(console, "error");
    await openOrders();
    findDocs = [ONE, TWO, ONE];
    fireEvent.click(screen.getByRole("button", { name: "Find again" }));
    await settle();
    expect(screen.getAllByText('"one"')).toHaveLength(2);
    expect(errors.mock.calls.filter((call) => String(call[0]).includes("same key"))).toEqual([]);
    errors.mockRestore();
  });

  test("an insert refused part way reads the list again, and leaves in the editor only what did not go in", async () => {
    await openOrders();
    inserted = { count: 1, refused: "1 of 2 went in before one was refused, and stay in: E11000 duplicate key error (code 11000)", rest: '{\n  name: "b"\n}' };
    fireEvent.click(screen.getByRole("button", { name: "Insert document" }));
    fireEvent.change(dialog().getByRole("textbox"), { target: { value: "[{ name: 'a' }, { name: 'b' }]" } });
    fireEvent.click(dialog().getByRole("button", { name: "Insert" }));
    await settle();
    expect(sent("mongo_find")).toHaveLength(2);
    expect(dialog().getByRole("alert").textContent).toContain("1 of 2 went in");
    expect((dialog().getByRole("textbox") as HTMLTextAreaElement).value).toBe('{\n  name: "b"\n}');

    // Refused whole: the text stays as it was, the list read again all the same.
    inserted = { count: 1, refused: null, rest: null };
    refusals.mongo_insert = "E11000 duplicate key error (code 11000)";
    fireEvent.click(dialog().getByRole("button", { name: "Insert" }));
    await settle();
    expect((dialog().getByRole("textbox") as HTMLTextAreaElement).value).toBe('{\n  name: "b"\n}');
    expect(sent("mongo_find")).toHaveLength(3);
  });

  test("a write that returns after a newer find, or after its tab closed, does not find again", async () => {
    await openOrders();
    holding.add("mongo_delete");
    fireEvent.click(screen.getByRole("button", { name: "Delete document" }));
    fireEvent.click(dialog().getByRole("button", { name: "Delete" }));
    await settle();
    const filter = screen.getByRole("combobox", { name: "Filter" });
    fireEvent.change(filter, { target: { value: "{ name: 'B' }" } });
    fireEvent.keyDown(filter, { code: "Enter" });
    await settle();
    holds.mongo_delete();
    await settle();
    expect(sent("mongo_find").map((a) => (a!.request as { filter: string }).filter)).toEqual(["", "{ name: 'B' }"]);

    holding.add("mongo_delete");
    fireEvent.click(screen.getByRole("button", { name: "Delete document" }));
    fireEvent.click(dialog().getByRole("button", { name: "Delete" }));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Close shop.orders" }));
    await settle();
    holds.mongo_delete();
    await settle();
    expect(sent("mongo_find")).toHaveLength(2);
  });

  test("an insert pressed again before the first is back goes out once", async () => {
    await openOrders();
    fireEvent.click(screen.getByRole("button", { name: "Insert document" }));
    const editor = dialog().getByRole("textbox");
    fireEvent.change(editor, { target: { value: "{ name: 'a' }" } });
    holding.add("mongo_insert");
    fireEvent.keyDown(editor, { code: "Enter", ...MOD });
    await settle();
    fireEvent.keyDown(editor, { code: "Enter", ...MOD, repeat: true });
    fireEvent.click(dialog().getByRole("button", { name: "Insert" }));
    await settle();
    expect(sent("mongo_insert")).toHaveLength(1);
    holds.mongo_insert();
    await settle();
    expect(screen.queryByRole("dialog") === null).toBe(true);
    // Back, it can be pressed again.
    fireEvent.click(screen.getByRole("button", { name: "Insert document" }));
    fireEvent.keyDown(dialog().getByRole("textbox"), { code: "Enter", ...MOD });
    await settle();
    expect(sent("mongo_insert")).toHaveLength(2);
  });

  test("an embedded _id goes back as the text it came in, its keys in their order", async () => {
    const id = '{"2":{"$numberInt":"1"},"1":{"$numberInt":"2"}}';
    findDocs = [{ ...DOC, id }];
    await openOrders();
    fireEvent.click(screen.getByRole("button", { name: "Delete document" }));
    fireEvent.click(dialog().getByRole("button", { name: "Delete" }));
    await settle();
    expect(sent("mongo_delete").map((a) => a!.id)).toEqual([id]);
  });

  test("two writes in flight each find again", async () => {
    await openOrders();
    holding.add("mongo_delete");
    fireEvent.click(screen.getAllByRole("button", { name: "Delete document" })[0]);
    fireEvent.click(dialog().getByRole("button", { name: "Delete" }));
    await settle();
    const first = holds.mongo_delete;
    holding.add("mongo_delete");
    fireEvent.click(screen.getAllByRole("button", { name: "Delete document" })[0]);
    fireEvent.click(dialog().getByRole("button", { name: "Delete" }));
    await settle();
    first();
    await settle();
    // The first one's find again is not one the user ran: the second, which returns after it, finds again too.
    holds.mongo_delete();
    await settle();
    expect(sent("mongo_find")).toHaveLength(3);
  });

  test("an insert all in but not confirmed closes the editor and says so", async () => {
    await openOrders();
    inserted = { count: 2, refused: "2 went in, but the write concern was not met — they may not be on every member yet: w", rest: null };
    fireEvent.click(screen.getByRole("button", { name: "Insert document" }));
    fireEvent.change(dialog().getByRole("textbox"), { target: { value: "[{ name: 'a' }, { name: 'b' }]" } });
    fireEvent.click(dialog().getByRole("button", { name: "Insert" }));
    await settle();
    expect(screen.queryByRole("dialog") === null).toBe(true);
    expect(screen.queryByRole("alert")?.textContent).toContain("2 went in, but");
  });

  test("a connection deleted takes its query histories with it, and only its own", async () => {
    connections = [...connections, { id: "c2", name: "Other", address: "mongodb://other" }];
    localStorage.setItem("mongo.history.c1.shop.orders", "[]");
    localStorage.setItem("mongo.history.c2.shop.orders", "[]");
    page();
    await settle();
    editConnection();
    fireEvent.click(dialog().getByRole("button", { name: "Delete" }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "Delete “Local”?" })).getByRole("button", { name: "Delete" }));
    await settle();
    expect(localStorage.getItem("mongo.history.c1.shop.orders")).toBeNull();
    expect(localStorage.getItem("mongo.history.c2.shop.orders")).toBe("[]");
    forgetHistory();
    expect(localStorage.getItem("mongo.history.c2.shop.orders")).toBeNull();
  });

  test("a count that lands after another find is not that find's total", async () => {
    await openOrders();
    holdCount = true;
    fireEvent.click(screen.getByRole("button", { name: "Count" }));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Find" }));
    await settle();
    heldCount!();
    await settle();
    expect(screen.queryByText(/of 41/)).toBeNull();
    expect(screen.getByRole("button", { name: "Count" })).toBeTruthy();
  });

  test("a query refused is not kept in the history", async () => {
    await openOrders();
    refusals.mongo_find = "the filter: line 1, column 6: expected a value";
    const filter = screen.getByRole("combobox", { name: "Filter" });
    fireEvent.change(filter, { target: { value: "{ a: }" } });
    fireEvent.keyDown(filter, { code: "Enter" });
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "History" }));
    expect(screen.getByText("No queries run yet")).toBeTruthy();
  });

  test("another connection's row reads its own server, and the last one's tabs stay until its own open", async () => {
    connections = [...connections, { id: "c2", name: "Other", address: "mongodb://other" }];
    const theirs = [{ filter: "{ b: 2 }", projection: "", sort: "", at: 1 }];
    localStorage.setItem("mongo.history.c2.shop.orders", JSON.stringify(theirs));
    await openOrders();
    await expandConnection("Other");
    const toOther = calls.filter((c) => (c.args?.target as { connection?: string } | undefined)?.connection === "c2");
    expect(toOther).toEqual([]);
    expect(JSON.parse(localStorage.getItem("mongo.history.c2.shop.orders")!)).toEqual(theirs);
    expect(screen.getByRole("tab", { name: "orders" }).getAttribute("aria-selected")).toBe("true");
    // Opening its collection is what moves the tabs to it.
    const other = within(screen.getByRole("group", { name: "Other" }));
    fireEvent.click(other.getByRole("button", { name: /^shop/ }));
    await settle();
    fireEvent.click(other.getByRole("button", { name: "orders" }));
    await settle();
    expect(sent("mongo_find").at(-1)?.target).toEqual({ connection: "c2", database: "shop", collection: "orders" });
  });

  test("indexes are read when their tab opens, and _id_ cannot be dropped", async () => {
    await openOrders();
    expect(sent("mongo_indexes")).toEqual([]);
    fireEvent.click(screen.getByRole("tab", { name: "Indexes" }));
    await settle();
    expect(sent("mongo_indexes")).toHaveLength(1);
    expect(screen.getByText("{ _id: 1 }")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Drop index _id_" })).toBeNull();
  });

  test("a pipeline runs on the collection and shows what it returned; a refused one says why", async () => {
    await openOrders();
    fireEvent.click(screen.getByRole("tab", { name: "Aggregations" }));
    fireEvent.change(screen.getByLabelText(/Pipeline/), { target: { value: "[{ $match: { a: 1 } }]" } });
    fireEvent.click(screen.getByRole("button", { name: "Run" }));
    await settle();
    expect(sent("mongo_aggregate")).toEqual([{ target: { connection: "c1", database: "shop", collection: "orders" }, pipeline: "[{ $match: { a: 1 } }]", writes: false }]);
    expect(screen.getByText("1 result")).toBeTruthy();
    refusals.mongo_aggregate = "the pipeline must be an array of stages";
    fireEvent.click(screen.getByRole("button", { name: "Run" }));
    await settle();
    expect(screen.getByText("the pipeline must be an array of stages")).toBeTruthy();
  });

  test("a pipeline overtaken by a later run is not shown, nor asked about", async () => {
    await openOrders();
    fireEvent.click(screen.getByRole("tab", { name: "Aggregations" }));
    const text = screen.getByLabelText(/Pipeline/);
    // A slow $merge, confirmed, then a quick read run while it goes on.
    fireEvent.change(text, { target: { value: "[{ $merge: 'copy' }]" } });
    fireEvent.click(screen.getByRole("button", { name: "Run" }));
    await settle();
    holding.add("mongo_aggregate");
    fireEvent.click(dialog().getByRole("button", { name: "Run" }));
    await settle();
    const merge = holds.mongo_aggregate;
    fireEvent.change(text, { target: { value: "[{ $match: {} }]" } });
    fireEvent.keyDown(text, { code: "Enter", ...MOD });
    await settle();
    expect(screen.queryByText("1 result")?.textContent).toBe("1 result");
    merge();
    await settle();
    expect(screen.queryByText("1 result")?.textContent).toBe("1 result");

    // A held $out overtaken: no question about it.
    holding.add("mongo_aggregate");
    fireEvent.change(text, { target: { value: "[{ $out: 'copy' }]" } });
    fireEvent.click(screen.getByRole("button", { name: "Run" }));
    await settle();
    const out = holds.mongo_aggregate;
    fireEvent.change(text, { target: { value: "[{ $match: {} }]" } });
    fireEvent.keyDown(text, { code: "Enter", ...MOD });
    await settle();
    out();
    await settle();
    expect(screen.queryByRole("dialog") === null).toBe(true);
  });

  test("a pipeline that writes into a collection runs only after asking, the one asked about", async () => {
    await openOrders();
    fireEvent.click(screen.getByRole("tab", { name: "Aggregations" }));
    const text = screen.getByLabelText(/Pipeline/);
    fireEvent.click(screen.getByRole("button", { name: "Run" }));
    await settle();
    expect(screen.queryByText("1 result")?.textContent).toBe("1 result");
    fireEvent.change(text, { target: { value: "[{ $out: 'copy' }]" } });
    fireEvent.click(screen.getByRole("button", { name: "Run" }));
    await settle();
    expect(dialog().getByText("Run a pipeline with $out?")).toBeTruthy();
    // Held, not run: the last pipeline's results are not this one's.
    expect(screen.queryByText("1 result") === null && screen.queryAllByRole("article").length === 0).toBe(true);
    expect(dialog().getByText(/replaces the whole collection/)).toBeTruthy();
    fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
    await settle();
    expect(sent("mongo_aggregate").map((a) => a!.writes)).toEqual([false, false]);

    fireEvent.click(screen.getByRole("button", { name: "Run" }));
    await settle();
    fireEvent.change(text, { target: { value: "[{ $merge: 'other' }]" } });
    fireEvent.click(dialog().getByRole("button", { name: "Run" }));
    await settle();
    expect(sent("mongo_aggregate").at(-1)).toMatchObject({ pipeline: "[{ $out: 'copy' }]", writes: true });
    expect(screen.getByText("0 results")).toBeTruthy();
  });

  test("an index is made with its keys, name and uniqueness; a refused one keeps the dialog with the reason", async () => {
    await openOrders();
    fireEvent.click(screen.getByRole("tab", { name: "Indexes" }));
    await settle();
    const make = (keys: string, name: string) => {
      fireEvent.click(screen.getByRole("button", { name: "Create index" }));
      fireEvent.change(dialog().getByLabelText(/Keys/), { target: { value: keys } });
      fireEvent.change(dialog().getByLabelText(/Name/), { target: { value: name } });
    };
    make("{ name: 1 }", " by_name ");
    fireEvent.click(dialog().getByRole("switch", { name: "Unique" }));
    fireEvent.click(dialog().getByRole("button", { name: "Create" }));
    await settle();
    const orders = { connection: "c1", database: "shop", collection: "orders" };
    expect(sent("mongo_index_create")).toEqual([{ target: orders, keys: "{ name: 1 }", unique: true, name: "by_name" }]);
    expect(screen.queryByRole("dialog") === null).toBe(true);
    expect(sent("mongo_indexes")).toHaveLength(2);

    refusals.mongo_index_create = "Index already exists with a different name";
    make("{ age: -1 }", "  ");
    fireEvent.click(dialog().getByRole("button", { name: "Create" }));
    await settle();
    expect(sent("mongo_index_create").at(-1)).toEqual({ target: orders, keys: "{ age: -1 }", unique: false, name: null });
    expect(dialog().getByText("Index already exists with a different name")).toBeTruthy();
    expect(sent("mongo_indexes")).toHaveLength(2);
  });

  test("a new collection is made where it is named, trimmed, and opens in a tab; a refused one keeps the dialog", async () => {
    await openOrders();
    const databasesRead = sent("mongo_databases").length;
    const make = (database: string, collection: string) => {
      // Opened from a database's own row; the dialog's database is then typed over.
      fireEvent.click(screen.getByRole("button", { name: "New collection in shop" }));
      fireEvent.change(dialog().getByLabelText(/Database/), { target: { value: database } });
      fireEvent.change(dialog().getByLabelText("Collection"), { target: { value: collection } });
    };
    make("shop", " ");
    expect((dialog().getByRole("button", { name: "Create" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));

    make(" archive ", " items ");
    fireEvent.click(dialog().getByRole("button", { name: "Create" }));
    await settle();
    expect(sent("mongo_collection_create")).toEqual([{ target: { connection: "c1", database: "archive", collection: "items" } }]);
    expect(screen.queryByRole("dialog") === null).toBe(true);
    expect(screen.getByRole("tab", { name: "items" }).getAttribute("aria-selected")).toBe("true");
    expect(sent("mongo_databases").length).toBe(databasesRead + 1);

    // Enter pressed again before the first is back: made once.
    holding.add("mongo_collection_create");
    make("archive", "logs");
    const name = dialog().getByLabelText("Collection");
    fireEvent.keyDown(name, { key: "Enter", code: "Enter" });
    await settle();
    fireEvent.keyDown(name, { key: "Enter", code: "Enter" });
    await settle();
    holds.mongo_collection_create();
    await settle();
    expect(sent("mongo_collection_create")).toHaveLength(2);
    expect(screen.queryByRole("dialog") === null).toBe(true);

    refusals.mongo_collection_create = "Collection archive.items already exists";
    make("archive", "items");
    fireEvent.click(dialog().getByRole("button", { name: "Create" }));
    await settle();
    expect(dialog().getByText("Collection archive.items already exists")).toBeTruthy();
    expect(screen.getAllByRole("tab", { name: "items" })).toHaveLength(1);
  });

  test("a new collection opened from a database's row names that database, not the first one listed", async () => {
    databases = [
      { name: "shop", sizeOnDisk: 2_621_440 },
      { name: "archive", sizeOnDisk: 1024 },
    ];
    page();
    await settle();
    await expandConnection();
    fireEvent.click(within(screen.getByRole("group", { name: "Local" })).getByRole("button", { name: "New collection in archive" }));
    expect(dialog().getByLabelText(/Database/).value).toBe("archive");
    fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
  });

  test("an index is dropped only after asking, the one asked about, and the list read again", async () => {
    const plain = { unique: false, sparse: false, ttlSeconds: null, partial: null };
    indexList = [ID_INDEX, { ...plain, name: "name_1", keys: "{ name: 1 }", unique: true }, { ...plain, name: "age_1", keys: "{ age: 1 }" }];
    await openOrders();
    fireEvent.click(screen.getByRole("tab", { name: "Indexes" }));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Drop index name_1" }));
    expect(dialog().getByText(/duplicates are no longer refused/)).toBeTruthy();
    fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
    await settle();
    expect(sent("mongo_index_drop")).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Drop index name_1" }));
    fireEvent.click(dialog().getByRole("button", { name: "Drop" }));
    await settle();
    expect(sent("mongo_index_drop")).toEqual([{ target: { connection: "c1", database: "shop", collection: "orders" }, name: "name_1" }]);
    expect(sent("mongo_indexes")).toHaveLength(2);
  });

  test("a collection is dropped only after asking, on the connection it was asked about, and its tab closes", async () => {
    connections = [...connections, { id: "c2", name: "Other", address: "mongodb://other" }];
    await openOrders();
    const drop = () => {
      fireEvent.click(screen.getByRole("button", { name: "Collection actions" }));
      fireEvent.click(screen.getByRole("option", { name: /Drop collection/ }));
    };
    drop();
    expect(dialog().getByText("Drop shop.orders?")).toBeTruthy();
    fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
    await settle();
    expect(sent("mongo_collection_drop")).toEqual([]);

    drop();
    const databasesRead = sent("mongo_databases").length;
    fireEvent.click(dialog().getByRole("button", { name: "Drop" }));
    await settle();
    expect(sent("mongo_collection_drop")).toEqual([{ target: { connection: "c1", database: "shop", collection: "orders" } }]);
    expect(screen.queryByRole("tab", { name: "orders" }) === null).toBe(true);
    expect(sent("mongo_databases").length).toBe(databasesRead + 1);
  });

  test("a drop confirmed after another connection's collection opened drops on the one asked about", async () => {
    connections = [...connections, { id: "c2", name: "Other", address: "mongodb://other" }];
    await openOrders();
    fireEvent.click(screen.getByRole("button", { name: "Collection actions" }));
    fireEvent.click(screen.getByRole("option", { name: /Drop collection/ }));
    const confirm = dialog().getByRole("button", { name: "Drop" });
    await expandConnection("Other");
    const other = within(screen.getByRole("group", { name: "Other" }));
    fireEvent.click(other.getByRole("button", { name: /^shop/ }));
    await settle();
    fireEvent.click(other.getByRole("button", { name: "orders" }));
    await settle();
    const databasesRead = sent("mongo_databases").length;
    fireEvent.click(confirm);
    await settle();
    expect(sent("mongo_collection_drop")).toEqual([{ target: { connection: "c1", database: "shop", collection: "orders" } }]);
    // The dropped connection's tree is read again; the shown one's tabs stay.
    expect(sent("mongo_databases").length).toBe(databasesRead + 1);
    expect(screen.getByRole("tab", { name: "orders" }).getAttribute("aria-selected")).toBe("true");
  });
});

describe("the connection row", () => {
  test("asleep until expanded: the first expand reads once, re-expanding does not reconnect", async () => {
    page();
    await settle();
    expect(sent("mongo_databases")).toEqual([]);
    expect(screen.queryByRole("button", { name: /^shop/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Read the databases again" })).toBeNull();
    await expandConnection();
    expect(sent("mongo_databases")).toEqual([{ connection: "c1" }]);
    expect(screen.getByRole("button", { name: /^shop/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Read the databases again" }).hasAttribute("disabled")).toBe(false);
    // Folded and opened again: already joined, no second handshake.
    await expandConnection();
    await expandConnection();
    expect(sent("mongo_databases")).toHaveLength(1);
  });

  test("disconnect closes the connection's tabs and sleeps the tree; the next expand joins again", async () => {
    await openOrders();
    expect(screen.getByRole("tab", { name: "orders" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Connection actions" }));
    fireEvent.click(screen.getByRole("option", { name: "Disconnect" }));
    await settle();
    expect(sent("mongo_disconnect")).toEqual([{ connection: "c1" }]);
    expect(screen.queryByRole("tab", { name: "orders" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^shop/ })).toBeNull();
    await expandConnection();
    expect(sent("mongo_databases")).toHaveLength(2);
  });

  test("the string is read as the menu opens, and the copy writes to the clipboard inside the click", async () => {
    const copied: string[] = [];
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => void copied.push(text) } });
    page();
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Connection actions" }));
    // Read while the menu opens: WKWebView refuses a clipboard write after the await of a click.
    await settle();
    expect(sent("mongo_connection_string")).toEqual([{ connection: "c1" }]);
    fireEvent.click(screen.getByRole("option", { name: "Copy connection string" }));
    // Already on the clipboard before the click handler returns: no await before writeText.
    expect(copied).toEqual(["mongodb://root:secret@localhost:27017"]);
    await settle();
    expect(sent("mongo_connection_string")).toEqual([{ connection: "c1" }]);
    expect(screen.queryByText(/secret/)).toBeNull();
    // Said under the row, since nothing on screen holds the string.
    expect(screen.getByText("Copied to the clipboard")).toBeTruthy();
  });

  test("a closed menu lets the saved string go: opening again reads it afresh", async () => {
    page();
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Connection actions" }));
    await settle();
    fireEvent.keyDown(document, { code: "Escape", key: "Escape" });
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Connection actions" }));
    await settle();
    expect(sent("mongo_connection_string")).toHaveLength(2);
  });

  test("a clipboard that refuses the string says so under the row", async () => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: () => Promise.reject(new Error("NotAllowedError")) },
    });
    page();
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Connection actions" }));
    await settle();
    fireEvent.click(screen.getByRole("option", { name: "Copy connection string" }));
    await settle();
    expect(sent("mongo_connection_string")).toEqual([{ connection: "c1" }]);
    expect(screen.getByText("The clipboard did not take the connection string")).toBeTruthy();
    expect(screen.queryByText("Copied to the clipboard")).toBeNull();
  });

  test("a disconnect while the first read is in flight is not undone by its late answer", async () => {
    page();
    await settle();
    holding.add("mongo_databases");
    await expandConnection();
    fireEvent.click(screen.getByRole("button", { name: "Connection actions" }));
    fireEvent.click(screen.getByRole("option", { name: "Disconnect" }));
    await settle();
    holds["mongo_databases"]!();
    await settle();
    expect(sent("mongo_disconnect")).toEqual([{ connection: "c1" }]);
    expect(screen.queryByRole("button", { name: /^shop/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Read the databases again" })).toBeNull();
    expect(sent("mongo_databases")).toHaveLength(1);
    // The next expand joins again: the late answer left nothing "connected".
    await expandConnection();
    expect(sent("mongo_databases")).toHaveLength(2);
    expect(screen.getByRole("button", { name: /^shop/ })).toBeTruthy();
  });

  test("folding and opening again while the first read is in flight asks once", async () => {
    page();
    await settle();
    holding.add("mongo_databases");
    await expandConnection();
    await expandConnection();
    await expandConnection();
    expect(sent("mongo_databases")).toHaveLength(1);
    holds["mongo_databases"]!();
    await settle();
    expect(screen.getByRole("button", { name: /^shop/ })).toBeTruthy();
  });

  test("a disconnect in the middle of a refresh stops the rest of it, and the next expand reads afresh", async () => {
    databases = [
      { name: "shop", sizeOnDisk: 2_621_440 },
      { name: "archive", sizeOnDisk: 1024 },
    ];
    page();
    await settle();
    await expandConnection();
    const tree = () => within(screen.getByRole("group", { name: "Local" }));
    fireEvent.click(tree().getByRole("button", { name: /^shop/ }));
    await settle();
    fireEvent.click(tree().getByRole("button", { name: /^archive/ }));
    await settle();
    expect(sent("mongo_collections")).toHaveLength(2);

    // A refresh with its first collection read held, so the disconnect lands between the two.
    holding.add("mongo_collections");
    fireEvent.click(tree().getByRole("button", { name: "Read the databases again" }));
    await settle();
    fireEvent.click(tree().getByRole("button", { name: "Connection actions" }));
    fireEvent.click(screen.getByRole("option", { name: "Disconnect" }));
    await settle();
    holds.mongo_collections();
    await settle();
    // The second database of the loop is not asked for: its reading ended with the connection.
    expect(sent("mongo_collections")).toHaveLength(3);

    // Nothing read after the disconnect is kept: expanding again reads the list afresh.
    await expandConnection();
    expect(sent("mongo_databases")).toHaveLength(3);
    fireEvent.click(tree().getByRole("button", { name: /^archive/ }));
    await settle();
    expect(sent("mongo_collections")).toHaveLength(4);
    expect(tree().getByRole("button", { name: "orders" })).toBeTruthy();
  });

  test("two connections expand at once; disconnecting one leaves the other's tree and tabs", async () => {
    connections = [...connections, { id: "c2", name: "Other", address: "mongodb://other" }];
    await openOrders();
    await expandConnection("Other");
    const local = within(screen.getByRole("group", { name: "Local" }));
    const other = within(screen.getByRole("group", { name: "Other" }));
    expect(local.getByRole("button", { name: /^shop/ })).toBeTruthy();
    expect(other.getByRole("button", { name: /^shop/ })).toBeTruthy();
    // A new collection is named by the row it is opened from: Other's own
    // shop, not the database Local has open in a tab.
    fireEvent.click(other.getByRole("button", { name: "New collection in shop" }));
    expect(dialog().getByLabelText(/Database/).value).toBe("shop");
    fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
    fireEvent.click(other.getByRole("button", { name: "Connection actions" }));
    fireEvent.click(screen.getByRole("option", { name: "Disconnect" }));
    await settle();
    expect(sent("mongo_disconnect")).toEqual([{ connection: "c2" }]);
    expect(other.queryByRole("button", { name: /^shop/ })).toBeNull();
    expect(local.getByRole("button", { name: /^shop/ })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "orders" }).getAttribute("aria-selected")).toBe("true");
  });

  test("a refused copy says why on the list, and copies nothing", async () => {
    const copied: string[] = [];
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => void copied.push(text) } });
    refusals.mongo_connection_string = "the sealed store cannot be read";
    page();
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Connection actions" }));
    await settle();
    // The read on opening was refused and swallowed; the copy asks again and says why.
    fireEvent.click(screen.getByRole("option", { name: "Copy connection string" }));
    await settle();
    expect(screen.getByText("the sealed store cannot be read")).toBeTruthy();
    expect(copied).toEqual([]);
  });
});

describe("the search", () => {
  const find = (text: string) => fireEvent.change(screen.getByLabelText("Find a database or collection"), { target: { value: text } });

  test("a collection is found in a database nobody opened, and only it is drawn", async () => {
    page();
    await settle();
    await expandConnection();
    // A database's collections are read only when something asks for them.
    expect(sent("mongo_collections")).toEqual([]);

    find("big");
    // The read goes out because of the query, and the row is drawn once it lands.
    await waitFor(() => expect(screen.getByRole("button", { name: /big_orders/ })).toBeTruthy());
    expect(sent("mongo_collections")).toEqual([{ connection: "c1", database: "shop" }]);
    // Drawn open by being found; the rest of its database is not drawn.
    expect(screen.queryByRole("button", { name: "orders" })).toBeNull();
  });

  test("a database found by its name is drawn with everything it holds", async () => {
    page();
    await settle();
    await expandConnection();
    find("sho");
    await waitFor(() => expect(screen.getByRole("button", { name: "orders" })).toBeTruthy());
    expect(screen.getByRole("button", { name: /^shop/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /big_orders/ })).toBeTruthy();
  });

  test("clearing the search puts the tree back as it was, and reads nothing again", async () => {
    page();
    await settle();
    await expandConnection();
    find("order");
    await waitFor(() => expect(screen.getByRole("button", { name: "orders" })).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: "Clear the search" }));
    await settle();
    // Its database was never opened: the row is a closed database again.
    expect(screen.queryByRole("button", { name: "orders" })).toBeNull();
    expect(sent("mongo_collections")).toHaveLength(1);
  });

  test("nothing matching says so", async () => {
    page();
    await settle();
    await expandConnection();
    find("zzz");
    await waitFor(() => expect(screen.getByText("Nothing found")).toBeTruthy());
  });

  test("a connection folded during a search stands in the tree, and says it was not searched", async () => {
    connections = [...connections, { id: "c2", name: "Other", address: "mongodb://other" }];
    page();
    await settle();
    await expandConnection();
    find("zzz");
    await waitFor(() => expect(screen.getByText(/were not searched/)).toBeTruthy());
    // The row it names is there to open: nothing was read from it.
    expect(within(screen.getByRole("group", { name: "Other" })).getByRole("button", { name: "Other" })).toBeTruthy();
    expect(sent("mongo_databases")).toHaveLength(1);
  });

  test("a connection found by its name is drawn whole", async () => {
    page();
    await settle();
    await expandConnection();
    find("local");
    await waitFor(() => expect(screen.getByRole("button", { name: "orders" })).toBeTruthy());
    expect(screen.getByRole("button", { name: /^shop/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /big_orders/ })).toBeTruthy();
  });

  test("a database's row does not fold while a search is on: folding would hide the find", async () => {
    page();
    await settle();
    await expandConnection();
    find("order");
    await waitFor(() => expect(screen.getByRole("button", { name: "orders" })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: /^shop/ }));
    fireEvent.click(screen.getByRole("button", { name: "Clear the search" }));
    await settle();
    // Its database was never opened: the click changed nothing behind the search.
    expect(screen.queryByRole("button", { name: "orders" })).toBeNull();
  });
});

describe("helpers", () => {
  test("sizes, ranges and a clone's text", () => {
    expect(pageRange(20, 20, 1234)).toBe("21–40 of 1,234");
    expect(pageRange(0, 0, 0)).toBe("0 of 0");
    expect(pageRange(20, 20, null)).toBe("21–40");
    expect(pageRange(0, 0, null)).toBe("0");
    expect(withoutId('{\n  _id: 1,\n  a: 2\n}')).toBe("{\n  a: 2\n}");
    expect(withoutId('{\n  a: 2,\n  _id: 1\n}')).toBe("{\n  a: 2\n}");
    // An `_id` that is a document of its own is left for the user to change.
    expect(withoutId('{\n  _id: {\n    k: 1\n  },\n  a: 2\n}')).toBe('{\n  _id: {\n    k: 1\n  },\n  a: 2\n}');
  });

  test("a query history: newest on top with when it ran, no repeats, nothing empty, ten at most", () => {
    const q = (filter: string, sort = "", at = 1) => ({ filter, projection: "", sort, at });
    expect(remember([], q("  "), 5)).toEqual([]);
    expect(remember([q("{ a: 1 }")], q(" { b: 1 } "), 5)).toEqual([q("{ b: 1 }", "", 5), q("{ a: 1 }")]);
    // Run again, it moves up with its new time.
    expect(remember([q("{ b: 1 }"), q("{ a: 1 }")], q("{ a: 1 }"), 7)).toEqual([q("{ a: 1 }", "", 7), q("{ b: 1 }")]);
    // A sort alone is a query; the same filter with another sort is another one.
    expect(remember([q("{ a: 1 }")], q("{ a: 1 }", "{ a: -1 }"))).toHaveLength(2);
    const full = Array.from({ length: 10 }, (_, i) => q(`{ n: ${i} }`));
    const next = remember(full, q("{ n: 99 }"), 1);
    expect(next).toHaveLength(10);
    expect(next[0]).toEqual(q("{ n: 99 }"));
    expect(next[9]).toEqual(q("{ n: 8 }"));
    expect(isHistory([q("x")])).toBe(true);
    // Kept by a build that did not note the time: not read.
    expect(isHistory([{ filter: "x", projection: "", sort: "" }])).toBe(false);
    expect(isHistory("x")).toBe(false);
  });

  test("when a query ran, said as people say it", () => {
    const now = 1_000_000_000;
    expect(ranAgo(now, now)).toBe("now");
    expect(ranAgo(now + 500, now)).toBe("now");
    expect(ranAgo(now - 30_000, now)).toBe("30 seconds ago");
    expect(ranAgo(now - 59_000, now)).toBe("59 seconds ago");
    expect(ranAgo(now - 60_000, now)).toBe("1 minute ago");
    expect(ranAgo(now - 5 * 60_000, now)).toBe("5 minutes ago");
    expect(ranAgo(now - 2 * 3_600_000, now)).toBe("2 hours ago");
    expect(ranAgo(now - 86_400_000, now)).toBe("yesterday");
    expect(ranAgo(now - 3 * 86_400_000, now)).toBe("3 days ago");
  });
});

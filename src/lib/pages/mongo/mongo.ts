import { locale, t, type UiError } from "../../ui/i18n";
import { invoke } from "@tauri-apps/api/core";
import { inTauri, requireBackend } from "../../ui/backend";

// The MongoDB page (docs/44-mongodb.md): saved connections, and what is in
// their servers. Mirrors `domain::pages::mongo` and `services::pages::mongo`. Query text is
// mongosh's — `{ age: { $gt: 30 } }`, `ObjectId('…')` — read by the backend.

/** A saved connection: never its URI, only where it goes, the password masked. `agent`: open to the agent's `mongo` tool. */
export type MongoConnection = { id: string; name: string; address: string; agent: boolean };

/** What the form sends. No `uri` on an edit keeps the saved one. */
export type ConnectionDraft = { id?: string; name: string; uri?: string; agent: boolean };

export type DatabaseInfo = { name: string; sizeOnDisk: number };

export type CollectionInfo = { name: string; kind: "collection" | "view" | "timeseries" };

/** A collection, by the connection it is reached through. */
export type MongoTarget = { connection: string; database: string; collection: string };

export type FindRequest = { filter: string; projection: string; sort: string; skip: number; limit: number };

/** A value as the card draws it: what nests folds, the rest is its mongosh text and BSON type (`domain::pages::mongo::Shown`). */
export type Shown =
  | { kind: "object"; fields: [string, Shown][] }
  | { kind: "array"; items: Shown[] }
  | { kind: "value"; text: string; bson: string };

/**
 * A document as mongosh shows it, and field by field; `id` is its `_id` as Extended JSON text,
 * sent back as it came: text keeps an embedded `_id`'s key order.
 */
export type MongoDocument = { id: string | null; text: string; fields: [string, Shown][] };

/** A page of a find; `next` is where the page after it is read from, `null` after the last. */
export type FindPage = { documents: MongoDocument[]; next: number | null };

export type IndexView = { name: string; keys: string; unique: boolean; sparse: boolean; ttlSeconds: number | null; partial: string | null };

export const EMPTY_FIND: FindRequest = { filter: "", projection: "", sort: "", skip: 0, limit: 20 };

export async function mongoConnections(): Promise<MongoConnection[]> {
  if (!inTauri()) return [];
  return invoke<MongoConnection[]>("mongo_connections");
}

/** The list after it. */
export async function mongoConnectionSave(draft: ConnectionDraft): Promise<MongoConnection[]> {
  requireBackend();
  return invoke<MongoConnection[]>("mongo_connection_save", { draft });
}

export async function mongoConnectionDelete(id: string): Promise<MongoConnection[]> {
  requireBackend();
  return invoke<MongoConnection[]>("mongo_connection_delete", { id });
}

/** A connection let go without deleting it: its client and open finds dropped. */
export async function mongoDisconnect(connection: string): Promise<void> {
  requireBackend();
  return invoke<void>("mongo_disconnect", { connection });
}

/** The saved connection string, for the explicit copy action only — never shown. */
export async function mongoConnectionString(connection: string): Promise<string> {
  requireBackend();
  return invoke<string>("mongo_connection_string", { connection });
}

/** The server's version. With no `uri`, the saved connection's. */
export async function mongoConnectionTest(draft: ConnectionDraft): Promise<string> {
  requireBackend();
  return invoke<string>("mongo_connection_test", { draft });
}

export async function mongoDatabases(connection: string): Promise<DatabaseInfo[]> {
  requireBackend();
  return invoke<DatabaseInfo[]>("mongo_databases", { connection });
}

export async function mongoCollections(connection: string, database: string): Promise<CollectionInfo[]> {
  requireBackend();
  return invoke<CollectionInfo[]>("mongo_collections", { connection, database });
}

export async function mongoFind(target: MongoTarget, request: FindRequest): Promise<FindPage> {
  requireBackend();
  return invoke<FindPage>("mongo_find", { target, request });
}

/** The page after the one `next` came with: the find goes on where it stopped. */
export async function mongoFindMore(next: number): Promise<FindPage> {
  requireBackend();
  return invoke<FindPage>("mongo_find_more", { next });
}

/** A find no longer read: its cursor closed on the server. */
export async function mongoFindClose(next: number): Promise<void> {
  requireBackend();
  return invoke<void>("mongo_find_close", { next });
}

/** Every document the filter matches — asked for, since on a view it runs the whole pipeline. */
export async function mongoCount(target: MongoTarget, filter: string): Promise<number> {
  requireBackend();
  return invoke<number>("mongo_count", { target, filter });
}

/** `writes` is the stage that would write into a collection, when it was not run for that. */
export type Aggregated = { documents: MongoDocument[]; writes: string | null };

/** `writes`: run it even when a stage writes into a collection — the user was asked. */
export async function mongoAggregate(target: MongoTarget, pipeline: string, writes: boolean): Promise<Aggregated> {
  requireBackend();
  return invoke<Aggregated>("mongo_aggregate", { target, pipeline, writes });
}

/** What an insert did; refused part way, why — as a code the window translates — and the documents still to go, as text. */
export type Inserted = { count: number; refused: UiError | null; rest: string | null };

/** `text` is a document or an array of them; `id` the ObjectId shown beside a new
 * single document, given to it when it has none of its own. */
export async function mongoInsert(target: MongoTarget, text: string, id: string | null = null): Promise<Inserted> {
  requireBackend();
  return invoke<Inserted>("mongo_insert", { target, text, id });
}

export async function mongoReplace(target: MongoTarget, id: string, text: string): Promise<void> {
  requireBackend();
  return invoke<void>("mongo_replace", { target, id, text });
}

/** One field changed: `path` its keys from the document down, an array's item by its index; `text` written as in mongosh. */
export type FieldChange = { path: string[]; text: string };

/** Sets the fields changed on a card, all in one update. */
export async function mongoSetFields(target: MongoTarget, id: string, changes: FieldChange[]): Promise<void> {
  requireBackend();
  return invoke<void>("mongo_set_fields", { target, id, changes });
}

/** `filter` with one more condition: `path` equal to `text`, or with `exclude` not equal; the same field's other value joins it under `$and`. */
export async function mongoFilterAdd(filter: string, path: string[], text: string, exclude: boolean): Promise<string> {
  requireBackend();
  return invoke<string>("mongo_filter_add", { filter, path, text, exclude });
}

export async function mongoDelete(target: MongoTarget, id: string): Promise<void> {
  requireBackend();
  return invoke<void>("mongo_delete", { target, id });
}

export async function mongoIndexes(target: MongoTarget): Promise<IndexView[]> {
  requireBackend();
  return invoke<IndexView[]>("mongo_indexes", { target });
}

/** The new index's name. */
export async function mongoIndexCreate(target: MongoTarget, keys: string, unique: boolean, name: string | null): Promise<string> {
  requireBackend();
  return invoke<string>("mongo_index_create", { target, keys, unique, name });
}

export async function mongoIndexDrop(target: MongoTarget, name: string): Promise<void> {
  requireBackend();
  return invoke<void>("mongo_index_drop", { target, name });
}

/** In a database not there yet, it makes that too. */
export async function mongoCollectionCreate(target: MongoTarget): Promise<void> {
  requireBackend();
  return invoke<void>("mongo_collection_create", { target });
}

export async function mongoCollectionDrop(target: MongoTarget): Promise<void> {
  requireBackend();
  return invoke<void>("mongo_collection_drop", { target });
}

/** `21–40 of 1,234`: where a page of a find is; without a total, only the range. */
export function pageRange(skip: number, shown: number, total: number | null): string {
  const n = (value: number) => value.toLocaleString(locale());
  const from = n(skip + 1);
  const to = n(skip + shown);
  if (shown === 0) return total === null ? "0" : t("ui.mongo.range_zero", { total: n(total) });
  return total === null ? `${from}–${to}` : t("ui.mongo.range", { from, to, total: n(total) });
}

/** A find as the query bar ran it. */
export type QueryRun = Pick<FindRequest, "filter" | "projection" | "sort">;

/** What the history keeps: the query and when it last ran, in ms. */
export type QueryRan = QueryRun & { at: number };

const HISTORY = 10;

/** Where a collection's history is kept in this window's storage. */
export const historyKey = (target: MongoTarget) => `mongo.history.${target.connection}.${target.database}.${target.collection}`;

/** The histories of a connection deleted, or of every one — filters can hold the values searched for. */
export function forgetHistory(connection?: string) {
  const prefix = connection === undefined ? "mongo.history." : `mongo.history.${connection}.`;
  try {
    const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i));
    for (const key of keys) if (key?.startsWith(prefix)) localStorage.removeItem(key);
  } catch {
    // Storage refused: there is nothing it could have kept either.
  }
}

/** `history` with `run` on top: the same one again moves up rather than repeating, an empty one is not kept, the oldest past 10 goes. */
export function remember(history: QueryRan[], run: QueryRun, at = Date.now()): QueryRan[] {
  const query: QueryRan = { filter: run.filter.trim(), projection: run.projection.trim(), sort: run.sort.trim(), at };
  if (!query.filter && !query.projection && !query.sort) return history;
  const same = (one: QueryRan) => one.filter === query.filter && one.projection === query.projection && one.sort === query.sort;
  return [query, ...history.filter((one) => !same(one))].slice(0, HISTORY);
}

/** What storage gave back, if it is a history this build reads. */
export const isHistory = (value: unknown): value is QueryRan[] =>
  Array.isArray(value) &&
  value.every((one) => typeof one === "object" && one !== null && ["filter", "projection", "sort"].every((key) => typeof (one as Record<string, unknown>)[key] === "string") && typeof (one as Record<string, unknown>).at === "number");

const relative = () => new Intl.RelativeTimeFormat(locale(), { numeric: "auto" });

/** `30 seconds ago`, `5 minutes ago`, `yesterday`: how long before `now` a query ran. */
export function ranAgo(at: number, now: number): string {
  const seconds = Math.round((at - now) / 1000);
  if (seconds > -60) return relative().format(Math.min(seconds, 0), "second");
  if (seconds > -3600) return relative().format(Math.round(seconds / 60), "minute");
  if (seconds > -86400) return relative().format(Math.round(seconds / 3600), "hour");
  return relative().format(Math.round(seconds / 86400), "day");
}

/** A new ObjectId's hex, as the server makes one: the time in seconds, then eight random bytes. */
export function newObjectId(now = Date.now()): string {
  const time = Math.floor(now / 1000).toString(16).padStart(8, "0");
  const random = Array.from(crypto.getRandomValues(new Uint8Array(8)), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return time + random;
}

/** What "Insert document" starts from: an empty document, with a line for the first field. */
export const newDocument = () => "{\n  \n}";

/** A document's text without its `_id` line: what "Clone" starts from, so the copy gets an `_id` of its own. */
export function withoutId(text: string): string {
  return text
    .split("\n")
    // One line only: an `_id` that is a document of its own spans several, and stays.
    .filter((line) => !/^ {2}_id: .*[^[{]$/.test(line))
    .join("\n")
    .replace(/,(\n\})$/, "$1");
}

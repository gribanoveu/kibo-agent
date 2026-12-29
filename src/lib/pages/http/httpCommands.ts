import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { inTauri, requireBackend } from "../../ui/backend";
import type { Environment, EnvVariable } from "./httpClient";
import type { UiError } from "../../ui/i18n";
// The handshake's answer has one shape, whoever asks for it: the Bitbucket form's button
// and the API page's read `domain::workspace::code_host::FetchedCert`.
import type { FetchedCert } from "../../workspace/pullRequests";

// The API page's commands (docs/45-http-client.md). Mirrors `services::pages::http_client`.

export const HTTP_EVENT = "http:changed";

/** The agent sent a request: history has one more. */
export async function onHttpChanged(handler: () => void): Promise<UnlistenFn> {
  if (!inTauri()) return () => {};
  return listen(HTTP_EVENT, () => handler());
}

/** What came back: a response, 4xx and 5xx too, or why none did. */
export type HttpOutcome =
  | {
      kind: "response";
      status: number;
      headers: [string, string][];
      /** Where it came from, after any redirects. */
      url: string;
      /** The addresses redirected through, the first the request's own; absent when none. */
      redirects?: string[];
      elapsedMs: number;
    }
  | { kind: "failed"; error: UiError };

/** `pm.test` and `tests[…]`, as the Tests tab shows them. */
export interface HttpTestResult {
  name: string;
  passed: boolean;
  skipped: boolean;
  error?: string;
}

/** What a send's scripts said, kept with the response. */
export interface HttpScriptReport {
  /** The scripts that did not run because they are off, each named by its level: `pre-request of folder "Orders"`. */
  off: string[];
  tests: HttpTestResult[];
  console: { level: string; text: string }[];
  /** A test script that threw or ran out of time. The response stands. */
  error?: string;
  /** A variable was written, by this send: the page reads them again. */
  changed: boolean;
}

/** A level's scripts of one kind and whether they run: `item` is the folder's or request's id, null for the collection's own. */
export interface HttpScriptState {
  item: string | null;
  listen: "prerequest" | "test";
  /** The code as the send runs it: what the page shows, so that what is read is what is turned on. */
  codes: string[];
  /** Of each code — what the switch turns on. */
  hashes: string[];
  on: boolean;
}

/** A request's response as the page shows it. `body` is null when it is not text; `size` is its bytes either way. */
export interface HttpResponseView {
  /** Unix milliseconds. */
  at: number;
  /** The environment's name it was sent into. */
  environment: string | null;
  outcome: HttpOutcome;
  body: string | null;
  size: number;
  scripts: HttpScriptReport;
}

/** A collection's Postman file as stored, or why it does not read. */
export interface HttpCollectionView {
  id: string;
  file: unknown | null;
  error: string | null;
  /** What scripts wrote to its variables, which lie over the file's. */
  current: EnvVariable[];
}

/** One send in the log: the request as it left, a secret masked, and what came back — a body cut at 256 KB. */
export interface HttpHistoryEntry {
  id: string;
  at: number;
  environment: string | null;
  /** The chat whose agent sent it; null when the page did. */
  agentChat: string | null;
  /** The address before its variables were filled in. */
  templateUrl: string;
  /** The collection's request it was, which the entry opens. */
  requestId?: string;
  request: { method: string; url: string; headers: [string, string][]; body: string | null };
  outcome: HttpOutcome;
  responseBody: string | null;
}

export type HttpImported = { kind: "collection"; id: string; name: string } | { kind: "environment"; id: string; name: string } | { kind: "globals"; count: number };

/**
 * Sends a collection's request. `request` is the page's unsaved Postman `request`
 * object, sent in place of the stored one. Rejects before anything is sent when a
 * variable is found nowhere; a stand that does not answer resolves as `failed`.
 */
export async function sendHttpRequest(collection: string, requestId: string, request: unknown, environment: string | null): Promise<HttpResponseView> {
  requireBackend();
  return invoke<HttpResponseView>("http_send", { collection, requestId, request, environment });
}

/** The request's last response, kept from its last send; null before the first. */
export async function lastHttpResponse(collection: string, requestId: string): Promise<HttpResponseView | null> {
  requireBackend();
  return invoke<HttpResponseView | null>("http_response_last", { collection, requestId });
}

/** The request's last response's body, as it came, written at `dest` — a path from the save dialog. */
export async function saveHttpResponse(collection: string, requestId: string, dest: string): Promise<void> {
  requireBackend();
  return invoke<void>("http_response_save", { collection, requestId, dest });
}

/** Every collection; opening the page this way also drops the responses of requests gone. */
export async function listHttpCollections(): Promise<HttpCollectionView[]> {
  requireBackend();
  return invoke<HttpCollectionView[]>("http_collection_list");
}

export async function newHttpCollection(name: string): Promise<HttpCollectionView> {
  requireBackend();
  return invoke<HttpCollectionView>("http_collection_new", { name });
}

export async function deleteHttpCollection(id: string): Promise<void> {
  requireBackend();
  return invoke("http_collection_delete", { id });
}

/** A request's Postman `request` object written over the stored one; the rest of its item stays. */
export async function saveHttpRequest(collection: string, requestId: string, request: unknown): Promise<void> {
  requireBackend();
  return invoke("http_request_save", { collection, requestId, request });
}

/** The request's own script of one kind, as typed on its Scripts tab; blank takes it away. */
export async function saveHttpScript(collection: string, requestId: string, listen: "prerequest" | "test", code: string): Promise<void> {
  requireBackend();
  await invoke("http_script_save", { collection, requestId, listen, code });
}

/** A Postman item added last in the folder `parent`, or in the collection when it is null. */
export async function addHttpItem(collection: string, parent: string | null, item: unknown): Promise<void> {
  requireBackend();
  return invoke("http_item_add", { collection, parent, item });
}

/** `id` is a folder's or request's — or the collection's own, to rename it. */
export async function renameHttpItem(collection: string, id: string, name: string): Promise<void> {
  requireBackend();
  return invoke("http_item_rename", { collection, id, name });
}

/** A folder or request moved last into the folder `parent` of `to`, or into `to` itself when null. */
export async function moveHttpItem(collection: string, id: string, to: string, parent: string | null): Promise<void> {
  requireBackend();
  return invoke("http_item_move", { collection, id, to, parent });
}

/** A folder or request one place up or down among its neighbours in its own level; `false` at the edge. */
export async function shiftHttpItem(collection: string, id: string, up: boolean): Promise<boolean> {
  requireBackend();
  return invoke("http_item_shift", { collection, id, up });
}

export async function deleteHttpItem(collection: string, id: string): Promise<void> {
  requireBackend();
  return invoke("http_item_delete", { collection, id });
}

/** A row of a set of shared headers (`docs/78`): its key, its value, and the number of requests that write it. */
export type HttpSetRow = { key: string; value: string; uses: number };

/** A set of a collection's shared headers, as the file keeps it: `hdr.<name>.<key>` variables. */
export type HttpSet = { name: string; rows: HttpSetRow[] };

/** The collection's shared headers: its sets by name, keys without `hdr.<set>.`. */
export async function listHttpSet(collection: string): Promise<HttpSet[]> {
  requireBackend();
  return invoke<HttpSet[]>("http_set", { collection });
}

/** A row added to its set, or its value changed; a name the collection holds as a secret variable is refused. */
export async function saveHttpSetRow(collection: string, set: string, key: string, value: string): Promise<void> {
  requireBackend();
  return invoke("http_set_row_save", { collection, set, key, value });
}

/** A row gone; one the set does not own is left as it is. */
export async function deleteHttpSetRow(collection: string, set: string, key: string): Promise<void> {
  requireBackend();
  return invoke("http_set_row_delete", { collection, set, key });
}

/** A key renamed within its set, with every `{{hdr.<set>.old}}` in the collection written as the new name. */
export async function renameHttpSetKey(collection: string, set: string, from: string, to: string): Promise<void> {
  requireBackend();
  return invoke("http_set_key_rename", { collection, set, from, to });
}

/** A set renamed, its keys keeping their names, and every reference to its rows rewritten. */
export async function renameHttpSet(collection: string, from: string, to: string): Promise<void> {
  requireBackend();
  return invoke("http_set_rename", { collection, from, to });
}

/** A set gone, its rows with it; references to them stay, and the send names them. */
export async function deleteHttpSet(collection: string, set: string): Promise<void> {
  requireBackend();
  return invoke("http_set_delete", { collection, set });
}

/** A Postman collection, environment or globals file, by its path from the open dialog. */
export async function importHttpFile(path: string): Promise<HttpImported> {
  requireBackend();
  return invoke<HttpImported>("http_import", { path });
}

/** The stored collection at `dest`, a `.json` path from the save dialog. */
export async function exportHttpCollection(id: string, dest: string): Promise<void> {
  requireBackend();
  return invoke("http_export_collection", { id, dest });
}

/** The environment as a Postman environment file at `dest`, its secrets empty. */
export async function exportHttpEnvironment(id: string, dest: string): Promise<void> {
  requireBackend();
  return invoke("http_export_environment", { id, dest });
}

/** The environments and globals, a secret's value never — `•••` in its place. */
export async function listHttpEnvironments(): Promise<{ environments: Environment[]; globals: EnvVariable[] }> {
  requireBackend();
  return invoke("http_environment_list");
}

/** The form saved: a secret left `•••` or empty keeps its value; a new id is a new environment. */
export async function saveHttpEnvironment(environment: Environment): Promise<void> {
  requireBackend();
  return invoke("http_environment_save", { environment });
}

/** One of an environment's certificate files: its name, and how many certificates are in it. */
export type TrustedCert = { name: string; certificates: number };

/** The environment's certificate files, by name. All of them are trusted, instead of the public roots. */
export async function listHttpCerts(environment: string): Promise<TrustedCert[]> {
  requireBackend();
  return invoke("http_certs", { environment });
}

/** A file read or text pasted, kept as a file of its own — its certificates only; the name it got. */
export async function addHttpCert(environment: string, name: string, pem: string): Promise<string> {
  requireBackend();
  return invoke("http_cert_add", { environment, name, pem });
}

export async function deleteHttpCert(environment: string, name: string): Promise<void> {
  requireBackend();
  return invoke("http_cert_delete", { environment, name });
}

/** The certificate file at `dest`, a `.pem` path from the save dialog. */
export async function exportHttpCert(environment: string, name: string, dest: string): Promise<void> {
  requireBackend();
  return invoke("http_cert_export", { environment, name, dest });
}

/**
 * The certificate the address presents, taken by a handshake alone — no request, so nothing
 * is sent while it is in doubt. Not trusted: the form shows it and the user adds it to the
 * environment's certificates.
 */
export async function fetchHttpCert(address: string): Promise<FetchedCert> {
  requireBackend();
  return invoke<FetchedCert>("http_cert_fetch", { address });
}

/** One saved secret's value, for the form's eye button — the lists keep `•••`. */
export async function httpEnvironmentSecret(id: string, key: string): Promise<string> {
  requireBackend();
  return invoke("http_environment_secret", { id, key });
}

export async function deleteHttpEnvironment(id: string): Promise<void> {
  requireBackend();
  return invoke("http_environment_delete", { id });
}

/** Every send kept, the oldest first. */
export async function listHttpHistory(): Promise<HttpHistoryEntry[]> {
  requireBackend();
  return invoke<HttpHistoryEntry[]>("http_history_list");
}

/** A cookie in the jar. Its value stays in the backend. */
export interface HttpCookie {
  domain: string;
  path: string;
  name: string;
  /** Unix milliseconds; absent for one that lasts until it is cleared. */
  expiresAt?: number | null;
}

export async function listHttpCookies(): Promise<HttpCookie[]> {
  requireBackend();
  return invoke<HttpCookie[]>("http_cookies");
}

export async function deleteHttpCookie(cookie: Pick<HttpCookie, "domain" | "path" | "name">): Promise<void> {
  requireBackend();
  await invoke("http_cookie_delete", { domain: cookie.domain, path: cookie.path, name: cookie.name });
}

export async function clearHttpCookies(): Promise<void> {
  requireBackend();
  await invoke("http_cookies_clear");
}

/** Every script of the collection, level by level, and whether it runs. */
export async function httpScripts(collection: string): Promise<HttpScriptState[]> {
  requireBackend();
  return invoke<HttpScriptState[]>("http_scripts", { collection });
}

/** Turns the scripts `hashes` name on or off; rejects when they have changed since they were read. */
export async function setHttpScripts(collection: string, hashes: string[], on: boolean): Promise<void> {
  requireBackend();
  await invoke("http_scripts_set", { collection, hashes, on });
}

/** What a model's draft did when run with nothing sent (HC-11c). */
export interface HttpDraftReport {
  /** A post-response's send, by id; absent for a pre-request. */
  exchange?: string | null;
  /** What it ran on: `GET url → 200`, or the saved request. */
  ranOn: string;
  /** Where that send has `•••`: a test of it fails though the API is right. */
  masked: string[];
  /** Variables the model gave values to for the run. */
  supplied: string[];
  /** Hidden variables the code names: `•••` in the run. */
  hidden: string[];
  tests: HttpTestResult[];
  console: { level: string; text: string }[];
  error?: string | null;
  /** `pm.execution.skipRequest()`: the request would not go. */
  skipped: boolean;
  writes: { scope: string; key: string; value: string | null }[];
  /** `pm.sendRequest` it would make: `masked`, a hidden value in it; `foreign`, to a host none of the collection's requests goes to. */
  sends: { method: string; url: string; masked: boolean; foreign: boolean }[];
  /** A pre-request's: the request after it against the saved one. */
  request: { part: string; before: string | null; after: string | null }[];
  requestError?: string | null;
}

/** A chat's last draft of a request's script, waiting for the user. */
export interface HttpScriptDraft {
  collection: string;
  request: string;
  /** `Collection / Request`. */
  name: string;
  listen: "prerequest" | "test";
  chat: string;
  chatTitle: string;
  environment: string;
  code: string;
  /** Unix milliseconds. */
  at: number;
  report: HttpDraftReport;
}

/** The model's drafts, oldest first. */
export async function httpDrafts(): Promise<HttpScriptDraft[]> {
  requireBackend();
  return invoke<HttpScriptDraft[]>("http_drafts");
}

const shown = ({ collection, request, listen, chat, code }: HttpScriptDraft) => ({ collection, request, listen, chat, code });

/** The draft as shown moved into its request and turned on; rejects when the model wrote another since. */
export async function applyHttpDraft(draft: HttpScriptDraft): Promise<void> {
  requireBackend();
  await invoke("http_draft_apply", { draft: shown(draft) });
}

export async function rejectHttpDraft(draft: HttpScriptDraft): Promise<void> {
  requireBackend();
  await invoke("http_draft_reject", { draft: shown(draft) });
}

/** A pasted `curl …` as a Postman `request` object; rejects with what it could not read. */
export async function parseCurl(command: string): Promise<unknown> {
  requireBackend();
  return invoke("http_parse_curl", { command });
}

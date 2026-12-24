import { describe, expect, test } from "bun:test";
import {
  addItem,
  addRequest,
  asHttpText,
  collectionFrom,
  contentTypeOf,
  levelOf,
  scriptsFor,
  effectiveAuth,
  findRequest,
  moveNode,
  moveTargets,
  ownerOf,
  pretty,
  responseLanguage,
  preview,
  putVariable,
  variableAt,
  variableHints,
  agentReference,
  queryOf,
  pathNamesIn,
  pathVarsOf,
  withPathValues,
  withPathVars,
  setsIn,
  setName,
  setRef,
  setNamesOf,
  addSetRows,
  withoutSetRow,
  removeNode,
  renameNode,
  requestsUnder,
  resolveRequest,
  scope,
  shownValues,
  requestFrom,
  requestToPostman,
  responseExtension,
  toCurl,
  variableParts,
  variableValue,
  variablesIn,
  withParams,
  paramsOf,
  withQuery,
  authParam,
  fetchesToken,
  withAuthParam,
  type Auth,
  type Body,
  type Collection,
  type Item,
  type Environment,
  type HttpRequest,
} from "../lib/pages/http/httpClient";

const env: Environment = {
  id: "t",
  name: "test",
  variables: [
    { key: "baseUrl", value: "https://api.test", secret: false, enabled: true },
    { key: "token", value: "s3cret", secret: true, enabled: true },
    { key: "old", value: "x", secret: false, enabled: false },
  ],
};

const collection: Collection = {
  id: "c",
  name: "API",
  auth: { type: "bearer", token: "{{token}}" },
  variables: [
    { key: "baseUrl", value: "http://collection" },
    { key: "id", value: "42" },
  ],
  scripts: {},
  items: [
    {
      kind: "folder",
      id: "f",
      name: "Keys",
      auth: { type: "apikey", key: "X-Api-Key", value: "{{key}}", in: "header" },
      items: [{ kind: "request", id: "r1", name: "a", method: "GET", url: "", headers: [], auth: { type: "inherit" }, body: { mode: "none" }, scripts: {} }],
    },
    { kind: "request", id: "r2", name: "b", method: "GET", url: "", headers: [], auth: { type: "inherit" }, body: { mode: "none" }, scripts: {} },
    { kind: "request", id: "r3", name: "c", method: "GET", url: "", headers: [], auth: { type: "noauth" }, body: { mode: "none" }, scripts: {} },
  ],
};

describe("a folder or request moved", () => {
  const req = (id: string) => ({ kind: "request" as const, id, name: id.toUpperCase(), method: "GET" as const, url: "", headers: [], body: { mode: "none" as const }, auth: { type: "inherit" as const } });
  const folder = (id: string, items: Item[]) => ({ kind: "folder" as const, id, name: id.toUpperCase(), auth: { type: "inherit" as const }, items });
  const tree = (): Collection[] => [
    { id: "a", name: "A", auth: { type: "none" }, variables: [], scripts: {}, items: [folder("f", [req("r1"), folder("g", [])]), req("r2")] },
    { id: "b", name: "B", auth: { type: "none" }, variables: [], scripts: {}, items: [folder("h", [])] },
    { id: "x", name: "X", auth: { type: "none" }, variables: [], scripts: {}, items: [], error: "does not read" },
  ];

  test("goes anywhere but itself and what it holds, where it is marked, a file that does not read left out", () => {
    const places = (id: string) => moveTargets(tree(), id).map((t) => [t.label, t.here]);
    expect(places("f")).toEqual([["A", true], ["B", false], ["B / H", false]]);
    expect(places("r1")).toEqual([["A", false], ["A / F", true], ["A / F / G", false], ["B", false], ["B / H", false]]);
    expect(moveTargets(tree(), "r1").map((t) => [t.id, t.name, t.parents])).toEqual([
      ["a", "A", []],
      ["f", "F", ["a"]],
      ["g", "G", ["a", "f"]],
      ["b", "B", []],
      ["h", "H", ["b"]],
    ]);
  });

  test("goes last into its place with all it holds, and leaves where it was", () => {
    const moved = moveNode(tree(), "f", "h");
    expect(moved[0].items.map((i) => i.id)).toEqual(["r2"]);
    expect(JSON.stringify(moved[1].items[0])).toBe(JSON.stringify(folder("h", [folder("f", [req("r1"), folder("g", [])])])));
    expect(moveNode(tree(), "r2", "f")[0].items).toEqual([folder("f", [req("r1"), folder("g", []), req("r2")])]);
    const nested = moveNode(tree(), "r1", "b");
    expect([nested[0].items[0].kind === "folder" && nested[0].items[0].items.map((i) => i.id), nested[1].items.map((i) => i.id)]).toEqual([["g"], ["h", "r1"]]);
    expect(moveNode(tree(), "nope", "h")).toEqual(tree());
  });
});

describe("the list a {{ opens", () => {
  test("opens on a {{ before the caret, with what of the name is typed", () => {
    expect(variableAt("{{baseUrl}}/x?id={{or", 21)).toEqual({ from: 17, typed: "or" });
    expect(variableAt("a {{ ", 5)).toEqual({ from: 2, typed: "" });
    expect(variableAt("{{baseUrl}}/x", 13)).toBe(null);
    expect(variableAt("{{baseUrl}}", 11)).toBe(null);
    expect(variableAt("{{base", 4)).toEqual({ from: 0, typed: "ba" });
    expect(variableAt("{ {x", 4)).toBe(null);
  });

  test("names that start with what is typed come first, then those that hold it, case aside", () => {
    const values = new Map([["userId", "7"], ["id", "1"], ["orderId", "9"], ["token", "•••"]]);
    expect(variableHints(values, "id").map((h) => h.name)).toEqual(["id", "userId", "orderId"]);
    expect(variableHints(values, "ID").map((h) => h.name)).toEqual(["id", "userId", "orderId"]);
    expect(variableHints(values, "")).toHaveLength(4);
    // A `$` typed lists Postman's dynamic ones instead, by what each makes.
    const all = variableHints(values, "$");
    expect(all.length).toBeGreaterThan(100);
    expect(all.every((h) => h.name.startsWith("$"))).toBe(true);
    expect(all).toContainEqual({ name: "$randomEmail", value: "A random email address" });
    expect(variableHints(values, "$randomUU")).toEqual([{ name: "$randomUUID", value: "A random 36-character UUID" }]);
    expect(variableHints(values, "$uuid").map((h) => h.name)).toEqual(["$randomUUID"]);
    // Typed with a `$`, only those; typed without, only the scope's.
    expect(variableHints(new Map([["randomSeed", "4"]]), "$random").every((h) => h.name.startsWith("$"))).toBe(true);
    expect(variableHints(values, "email")).toEqual([]);
    expect(variableHints(values, "tok")).toEqual([{ name: "token", value: "•••" }]);
    expect(variableHints(new Map([["xorder", "1"], ["Order", "2"]]), "or").map((h) => h.name)).toEqual(["Order", "xorder"]);
  });

  test("a pick closes the variable, replacing the rest of a name and a closer already there", () => {
    expect(putVariable("{{ba/x", 0, 4, "baseUrl")).toEqual({ text: "{{baseUrl}}/x", caret: 11 });
    expect(putVariable("{{ba}}/x", 0, 4, "baseUrl")).toEqual({ text: "{{baseUrl}}/x", caret: 11 });
    expect(putVariable("{{baXX}}/x", 0, 4, "baseUrl")).toEqual({ text: "{{baseUrl}}/x", caret: 11 });
    expect(putVariable("a {{t b}}", 2, 5, "token")).toEqual({ text: "a {{token}} b}}", caret: 11 });
    expect(putVariable('{"id":"{{"}}', 7, 9, "userId")).toEqual({ text: '{"id":"{{userId}}"}}', caret: 17 });
  });
});

describe("http client rules", () => {
  test("the environment wins over the collection, a secret is masked, a missing one is named", () => {
    const vars = scope(collection, env);
    expect(preview("{{baseUrl}}/o/{{id}}?t={{token}}&x={{old}}&g={{$guid}}", vars)).toEqual({
      text: "https://api.test/o/42?t=•••&x={{old}}&g={{$guid}}",
      missing: ["old"],
    });
  });

  test("variables are listed once each, dynamic ones left out", () => {
    expect(variablesIn("{{a}}/{{ b }}/{{a}}/{{$timestamp}}")).toEqual(["a", "b"]);
  });

  test("auth comes from the nearest folder, then the collection; a request's own wins", () => {
    expect(effectiveAuth(collection, "r1")?.from).toBe("Keys");
    expect(effectiveAuth(collection, "r2")).toEqual({ auth: collection.auth, from: "API" });
    expect(effectiveAuth(collection, "r3")?.auth).toEqual({ type: "noauth" });
  });

  test("a request leaves with its folder's auth, the implied Content-Type and a disabled header left out", () => {
    const request = {
      id: "r1",
      name: "a",
      method: "POST" as const,
      url: "{{baseUrl}}/o/{{id}}",
      headers: [{ key: "X-Debug", value: "1", disabled: true }, { key: "Accept", value: "application/json" }],
      auth: { type: "inherit" as const },
      body: { mode: "raw" as const, language: "json" as const, raw: '{"t":"{{token}}"}' },
      scripts: {},
    };
    const env2 = { ...env, variables: [...env.variables, { key: "key", value: "k-1", secret: false, enabled: true }] };
    expect(resolveRequest(collection, request, env2)).toEqual({
      method: "POST",
      url: "https://api.test/o/42",
      headers: [
        { key: "Accept", value: "application/json" },
        { key: "X-Api-Key", value: "k-1" },
        { key: "Content-Type", value: "application/json" },
      ],
      body: '{"t":"•••"}',
      form: null,
      missing: [],
      missingIn: { url: [], headers: [], auth: [], body: [] },
      pathMissing: [],
      notes: [],
    });
  });

  const base = { id: "r", name: "R", method: "POST", url: "http://a.test/x", headers: [], auth: { type: "inherit" } as Auth, body: { mode: "none" } as Body, scripts: {} };
  const bare: Collection = { id: "c", name: "C", auth: { type: "noauth" }, variables: [], items: [], scripts: {} };
  const row = (key: string, value: string) => ({ key, value, type: "string" });
  const oauth = (...params: Record<string, unknown>[]): Auth => ({ type: "oauth2", params });
  const seen = (auth: Auth, env: Environment | null = null) => resolveRequest(bare, { ...base, auth }, env);

  test("a saved token shows as it goes: prefix, none, or in the address; nothing without one", () => {
    expect(seen(oauth(row("accessToken", "t"))).headers).toEqual([{ key: "Authorization", value: "Bearer t" }]);
    expect(seen(oauth(row("accessToken", "t"), row("headerPrefix", "Token"))).headers).toEqual([{ key: "Authorization", value: "Token t" }]);
    expect(seen(oauth(row("accessToken", "t"), row("headerPrefix", ""))).headers).toEqual([{ key: "Authorization", value: "t" }]);
    const query = seen(oauth(row("accessToken", "t"), row("addTokenTo", "queryParams")));
    expect([query.url, query.headers]).toEqual(["http://a.test/x?access_token=t", []]);
    expect(seen(oauth()).headers).toEqual([]);
    expect(seen(oauth(row("accessToken", "{{nowhere}}"))).missingIn.auth).toEqual(["nowhere"]);
  });

  test("a grant Kibo can fetch by says so, and its settings count as variables", () => {
    const auth = oauth(row("grant_type", "client_credentials"), row("accessTokenUrl", "{{base}}/t"), row("clientSecret", "{{secret}}"), row("accessToken", "{{old}}"));
    const r = seen(auth);
    expect(r.headers).toEqual([]);
    expect(r.missingIn.auth).toEqual(["base", "secret"]);
    expect(r.notes).toEqual(["the OAuth 2.0 token is got or renewed as the request goes, and kept sealed"]);
    expect(seen(oauth(row("grant_type", "authorization_code"))).notes).toEqual(["Kibo cannot get a token by authorization_code: put one into Access token"]);
    expect(seen(oauth(row("grant_type", "client_credentials"))).notes).toEqual(["client_credentials needs a Token URL, or a token in Access token"]);
    expect(fetchesToken({ params: [row("grant_type", "client_credentials")] })).toBe(false);
    expect(fetchesToken({ params: [row("grant_type", "password_credentials"), row("accessTokenUrl", "u")] })).toBe(true);
    expect(fetchesToken({ params: [row("grant_type", "authorization_code"), row("accessTokenUrl", "u")] })).toBe(false);
  });

  test("digest is said, and its variables count", () => {
    const r = seen({ type: "digest", params: [row("username", "{{u}}"), row("password", "p")] });
    expect(r.missingIn.auth).toEqual(["u"]);
    expect(r.notes).toEqual(["digest auth answers the server's challenge, after a first request without it"]);
    const written = resolveRequest(bare, { ...base, headers: [{ key: "authorization", value: "x" }], auth: { type: "digest", params: [] } }, null);
    expect(written.notes).toEqual([]);
  });

  test("a form shows its fields, a file as one, and a cURL names them", () => {
    const body: Body = {
      mode: "formdata",
      fields: [
        { key: "a", value: "{{v}}" },
        { key: "off", value: "1", disabled: true },
        { key: "", value: "x" },
        { key: "f", value: "", file: "" },
      ],
    };
    const env = { id: "e", name: "E", variables: [{ key: "v", value: "@one", secret: false, enabled: true }] };
    const r = resolveRequest(bare, { ...base, body }, env);
    expect(r.body).toBe("a: @one\nf: <file >");
    expect(r.headers).toEqual([{ key: "Content-Type", value: "multipart/form-data" }]);
    expect(r.notes).toEqual([]);
    expect(toCurl(r)).toBe("curl 'http://a.test/x' \\\n  --form-string 'a=@one' \\\n  --form-string 'f='");
    expect(toCurl(resolveRequest(bare, { ...base, method: "POST", body: { mode: "formdata", fields: [] } }, null))).toBe("curl -X POST 'http://a.test/x'");

    const kept = resolveRequest(bare, { ...base, method: "PUT", body: { mode: "formdata", fields: [{ key: "f", value: "", file: "/tmp/a.bin" }] } }, null);
    expect(kept.notes).toEqual(["a file in a form is kept from Postman and not sent yet"]);
    expect(toCurl(kept)).toBe("curl -X PUT 'http://a.test/x' \\\n  -F 'f=@/tmp/a.bin'");
    const typed = resolveRequest(bare, { ...base, headers: [{ key: "content-type", value: "multipart/form-data" }], body: { mode: "formdata", fields: [] } }, null);
    expect(typed.headers.length).toBe(1);
  });

  test("a missing variable is said where it is written: the address, a header, the auth or the body", () => {
    const request = {
      id: "r1",
      name: "a",
      method: "POST" as const,
      url: "{{host}}/o/{{id}}",
      headers: [{ key: "X-Trace", value: "{{trace}}" }],
      auth: { type: "bearer" as const, token: "{{apiToken}}" },
      body: { mode: "raw" as const, language: "text" as const, raw: "{{payload}} {{host}}" },
      scripts: {},
    };
    const resolved = resolveRequest(collection, request, env);
    expect(resolved.missingIn).toEqual({ url: ["host"], headers: ["trace"], auth: ["apiToken"], body: ["payload", "host"] });
    expect(resolved.missing).toEqual(["host", "trace", "apiToken", "payload"]);
  });

  test("a JSON body leaves without its comments, and a variable in one is not missing; a text body keeps them", () => {
    const raw = '{\n  // "debug": {{debug}},\n  "url": "http://x/{{id}}" /* why */\n}';
    const request = {
      id: "r2",
      name: "b",
      method: "POST" as const,
      url: "{{baseUrl}}/o",
      headers: [],
      auth: { type: "noauth" as const },
      body: { mode: "raw" as const, language: "json" as const, raw },
      scripts: {},
    };
    const json = resolveRequest(collection, request, env);
    expect(json.body).toBe('{\n  "url": "http://x/42" \n}');
    expect(json.missing).toEqual([]);
    const text = resolveRequest(collection, { ...request, body: { ...request.body, language: "text" as const } }, env);
    expect(text.body).toContain("// ");
    expect(text.missing).toEqual(["debug"]);
  });

  test("a text is cut at its variables, each found in scope, made when sent, or set nowhere", () => {
    const values = shownValues(scope(collection, env));
    expect(values.get("token")).toBe("•••");
    expect(values.get("baseUrl")).toBe("https://api.test");
    expect(variableParts("{{baseUrl}}/o/{{ id }}?t={{$guid}}&x={{nope}}!", values)).toEqual([
      { text: "{{baseUrl}}", variable: { name: "baseUrl", value: "https://api.test" } },
      { text: "/o/" },
      { text: "{{ id }}", variable: { name: "id", value: "42" } },
      { text: "?t=" },
      { text: "{{$guid}}", variable: { name: "$guid", value: "A v4 style guid" } },
      { text: "&x=" },
      { text: "{{nope}}", variable: { name: "nope", value: null } },
      { text: "!" },
    ]);
    expect(variableParts("no variables {here}", values)).toEqual([{ text: "no variables {here}" }]);
    expect(variableParts("", values)).toEqual([]);
    expect(variableValue("old", values)).toBeNull();
    // A dynamic one Postman does not have is found nowhere: the send refuses it by name.
    expect(variableValue("$randomNothing", values)).toBeNull();
  });

  test("a response keeps every digit; XML is indented, text left as it came", () => {
    expect(pretty('{"amount":1250.00,"id":12345678901234567890}', "application/json")).toBe('{\n  "amount": 1250.00,\n  "id": 12345678901234567890\n}');
    expect(pretty("<a><b>1</b></a>", "application/xml; charset=utf-8")).toBe("<a>\n  <b>1</b>\n</a>");
    expect(pretty("{ a }", "text/plain")).toBe("{ a }");
  });

  test("the cURL names a secret instead of carrying it, and quotes what the shell would split", () => {
    const request = {
      id: "r2",
      name: "b",
      method: "GET" as const,
      url: "{{baseUrl}}/o?q=it's",
      headers: [],
      auth: { type: "inherit" as const },
      body: { mode: "none" as const },
      scripts: {},
    };
    const curl = toCurl(resolveRequest(collection, request, env, "name"));
    expect(curl).toBe("curl 'https://api.test/o?q=it'\\''s' \\\n  -H 'Authorization: Bearer {{token}}'");
    expect(curl).not.toContain("s3cret");
    const post = toCurl(resolveRequest(collection, { ...request, method: "DELETE", body: { mode: "raw", language: "text", raw: "x" } }, env, "name"));
    expect(post.startsWith("curl -X DELETE ")).toBe(true);
    expect(post).toContain("--data-raw 'x'");
  });

  test("a variable nowhere and a body kept from Postman are said, not sent silently", () => {
    const request = {
      id: "r3",
      name: "c",
      method: "POST" as const,
      url: "{{baseUrl}}/{{nowhere}}",
      headers: [],
      auth: { type: "noauth" as const },
      body: { mode: "other" as const, name: "formdata" },
      scripts: {},
    };
    const r = resolveRequest(collection, request, env);
    expect(r.missing).toEqual(["nowhere"]);
    expect(r.notes).toEqual(["a formdata body is kept from Postman and not sent yet"]);
  });

  test("a message reads as HTTP writes it: a blank line before the body, none without one", () => {
    const headers = [{ key: "Accept", value: "*/*" }];
    expect(asHttpText("GET /a", headers, null)).toBe("GET /a\nAccept: */*");
    expect(asHttpText("HTTP/1.1 200 OK", headers, "{}")).toBe("HTTP/1.1 200 OK\nAccept: */*\n\n{}");
  });

  test("the Params tab and the address stay in step; a disabled row leaves the address", () => {
    const url = "{{baseUrl}}/o?status=paid&flag";
    expect(queryOf(url)).toEqual([
      { key: "status", value: "paid" },
      { key: "flag", value: "" },
    ]);
    expect(withQuery(url, [{ key: "status", value: "new" }, { key: "flag", value: "", disabled: true }])).toBe("{{baseUrl}}/o?status=new");
    expect(withQuery(url, [])).toBe("{{baseUrl}}/o");
  });

  test("a parameter turned off stays in Params, out of the address, and comes back when turned on", () => {
    const request: HttpRequest = { id: "p", name: "p", method: "GET", url: "/o?a=1&b=2", headers: [], auth: { type: "noauth" }, body: { mode: "none" }, scripts: {} };
    const off = withParams(request, [{ key: "a", value: "1" }, { key: "b", value: "2", disabled: true }]);
    expect(off.url).toBe("/o?a=1");
    expect(paramsOf(off)).toEqual([{ key: "a", value: "1" }, { key: "b", value: "2", disabled: true }]);
    const on = withParams(off, [{ key: "a", value: "1" }, { key: "b", value: "2" }]);
    expect(on.url).toBe("/o?a=1&b=2");
    expect(on.paramsOff).toBeUndefined();
    expect(withQuery("/o", [{ key: "", value: "x" }])).toBe("/o?=x");
  });

  test("the cURL keeps the method curl would change, and Basic with a named secret goes as -u", () => {
    const base = { id: "c", name: "c", url: "/o", headers: [], auth: { type: "noauth" as const }, scripts: {} };
    const get = toCurl(resolveRequest(collection, { ...base, method: "GET", body: { mode: "raw", language: "json", raw: "{}" } }, env, "name"));
    expect(get.startsWith("curl -X GET ")).toBe(true);
    const post = toCurl(resolveRequest(collection, { ...base, method: "POST", body: { mode: "raw", language: "json", raw: "{}" } }, env, "name"));
    expect(post.startsWith("curl '")).toBe(true);
    expect(toCurl(resolveRequest(collection, { ...base, method: "HEAD", body: { mode: "none" } }, env, "name")).startsWith("curl -I ")).toBe(true);
    const basic = toCurl(resolveRequest(collection, { ...base, method: "GET", auth: { type: "basic", username: "me", password: "{{token}}" }, body: { mode: "none" } }, env, "name"));
    expect(basic).toContain("-u 'me:{{token}}'");
    expect(basic).not.toContain("Authorization");
  });

  test("a request handed to a chat is its place and its id, and nothing of its address", () => {
    const name = findRequest([collection], "r1")!.request.name;
    expect(agentReference([collection], "r1")).toBe(`HTTP request "API / Keys / ${name}" (id: r1)`);
    expect(agentReference([collection], "nope")).toBeNull();
  });

  test("a node is renamed, added to or removed at any depth, with what it holds", () => {
    const fresh: HttpRequest = { id: "n", name: "New", method: "GET", url: "", headers: [], auth: { type: "inherit" }, body: { mode: "none" }, scripts: {} };
    const tree = [collection, { ...collection, id: "c2", name: "Other", items: [] }];
    expect(renameNode(tree, "c", "Renamed")[0].name).toBe("Renamed");
    expect(findRequest(renameNode(tree, "r1", "deep"), "r1")?.request.name).toBe("deep");
    expect(findRequest(renameNode(tree, "f", "Folder"), "r1")?.path).toEqual(["API", "Folder"]);
    expect(findRequest(addRequest(tree, "f", fresh), "n")?.path).toEqual(["API", "Keys"]);
    expect(findRequest(addRequest(tree, "c2", fresh), "n")?.collection.id).toBe("c2");
    // A folder goes in the same way, and a request then goes into it.
    const folded = addItem(tree, "f", { kind: "folder", id: "g", name: "Refunds", auth: { type: "inherit" }, items: [] });
    expect(findRequest(addRequest(folded, "g", fresh), "n")?.path).toEqual(["API", "Keys", "Refunds"]);
    expect(findRequest(addRequest(folded, "g", fresh), "n")?.ids).toEqual(["c", "f", "g"]);
    expect(addRequest(tree, "r2", fresh)).toEqual(tree);
    expect(requestsUnder(tree, "c")).toEqual(["r1", "r2", "r3"]);
    expect(requestsUnder(tree, "f")).toEqual(["r1"]);
    expect(requestsUnder(tree, "r3")).toEqual(["r3"]);
    expect(requestsUnder(tree, "c2")).toEqual([]);
    expect(findRequest(removeNode(tree, "f"), "r1")).toBeNull();
    expect(findRequest(removeNode(tree, "f"), "r2")).not.toBeNull();
    expect(removeNode(tree, "c").map((c) => c.id)).toEqual(["c2"]);
  });

  test("globals are under the collection, which is under the environment", () => {
    const globals = [
      { key: "id", value: "from-globals", secret: false, enabled: true },
      { key: "only", value: "g", secret: true, enabled: true },
      { key: "off", value: "x", secret: false, enabled: false },
    ];
    const vars = scope(collection, env, globals);
    expect(vars.get("id")?.value).toBe("42");
    expect(vars.get("baseUrl")?.value).toBe("https://api.test");
    expect(shownValues(vars).get("only")).toBe("•••");
    expect(vars.has("off")).toBe(false);
  });

  test("the collection that holds a node is found at any depth, and a collection holds itself", () => {
    const tree = [collection, { ...collection, id: "c2", items: [] }];
    expect(ownerOf(tree, "r1")?.id).toBe("c");
    expect(ownerOf(tree, "f")?.id).toBe("c");
    expect(ownerOf(tree, "c2")?.id).toBe("c2");
    expect(ownerOf(tree, "nowhere")).toBeNull();
  });
});

describe("a Postman file read and written back", () => {
  const SOURCE = {
    method: "POST",
    header: [
      { key: "Accept", value: "application/json", type: "text", description: "what comes back" },
      { key: "X-Off", value: "1", disabled: true },
    ],
    body: { mode: "raw", raw: '{"a": 1}', options: { raw: { language: "json", headerFamily: "json" } } },
    url: {
      raw: "{{baseUrl}}/orders/:id?page=2",
      host: ["{{baseUrl}}"],
      path: ["orders", ":id"],
      query: [
        { key: "page", value: "2" },
        { key: "debug", value: "1", disabled: true },
      ],
      variable: [{ key: "id", value: "7" }],
    },
    description: "made in Postman",
  };
  const FILE = {
    info: { _postman_id: "x", name: "Shop", schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json" },
    auth: { type: "bearer", bearer: [{ key: "token", value: "{{token}}", type: "string" }] },
    event: [{ listen: "prerequest", script: { type: "text/javascript", exec: ["a();", "b();"] } }],
    variable: [{ key: "page", value: "1" }],
    item: [
      {
        id: "f",
        name: "Orders",
        auth: { type: "oauth2", oauth2: [] },
        item: [{ id: "r", name: "Create", event: [{ listen: "test", script: { exec: "pm.test();" } }], request: SOURCE, response: [{ code: 201 }] }],
      },
      { id: "s", name: "Ping", request: "{{baseUrl}}/ping" },
      { id: "g", name: "GraphQL", request: { method: "post", url: "/g", body: { mode: "graphql", graphql: {} }, auth: { type: "digest" } } },
    ],
  };
  const read = () => collectionFrom({ id: "c", file: structuredClone(FILE), error: null });
  const request = (id: string) => findRequest([read()], id)!.request;

  test("oauth2 and digest settings change one by one, Postman's other rows staying", () => {
    const source = { auth: { type: "oauth2", oauth2: [{ key: "tokenName", value: "mine", type: "string" }, { key: "refreshRequestParams", value: [], type: "any" }, { key: "clientId", value: "a", type: "string" }] } };
    const read = requestFrom("o", "O", source);
    const auth = read.auth as Extract<Auth, { params: unknown }>;
    expect(authParam(auth, "clientId")).toBe("a");
    expect(authParam(auth, "nothing")).toBe("");
    const changed = withAuthParam(withAuthParam(auth, "clientId", "b"), "scope", "read");
    const out = requestToPostman({ ...read, auth: changed }) as { auth: { oauth2: unknown[] } };
    expect(out.auth).toEqual({
      type: "oauth2",
      oauth2: [{ key: "tokenName", value: "mine", type: "string" }, { key: "refreshRequestParams", value: [], type: "any" }, { key: "clientId", value: "b", type: "string" }, { key: "scope", value: "read", type: "string" }],
    });
    expect(requestToPostman({ ...read, auth: { type: "digest", params: [{ key: "username", value: "u" }] } })).toMatchObject({ auth: { type: "digest", digest: [{ key: "username", value: "u" }] } });
  });

  test("a form is read with its file fields and written back with their paths", () => {
    const source = {
      method: "POST",
      url: "http://a.test/",
      body: { mode: "formdata", formdata: [{ key: "t", type: "text", value: "1", description: "kept" }, { key: "f", type: "file", src: "/a.bin" }, { key: "m", type: "file", src: ["/b", "/c"] }, { key: "e", type: "file", value: "" }] },
    };
    const read = requestFrom("f", "F", source);
    expect(read.body).toEqual({
      mode: "formdata",
      fields: [
        { key: "t", value: "1" },
        { key: "f", value: "", file: "/a.bin" },
        { key: "m", value: "", file: "/b, /c" },
        { key: "e", value: "", file: "" },
      ],
    });
    const fields = [{ key: "t", value: "2" }, { key: "f", value: "", file: "/a.bin" }, { key: "new", value: "3" }];
    const out = requestToPostman({ ...read, body: { mode: "formdata", fields } }) as { body: { formdata: unknown[] } };
    expect(out.body.formdata).toEqual([{ key: "t", type: "text", value: "2", description: "kept" }, { key: "f", type: "file", src: "/a.bin", value: "" }, { key: "new", value: "3", type: "text" }]);
    const renamed = requestToPostman({ ...read, body: { mode: "formdata", fields: [{ key: "g", value: "", file: "/a.bin" }, { key: "h", value: "", file: "" }] } }) as { body: { formdata: unknown[] } };
    expect(renamed.body.formdata).toEqual([{ key: "g", value: "", type: "file", src: "/a.bin" }, { key: "h", value: "", type: "file" }]);
  });

  test("what the page edits is read out of the file, the rest named and kept", () => {
    const c = read();
    expect(c.name).toBe("Shop");
    expect(c.auth).toEqual({ type: "bearer", token: "{{token}}" });
    expect(c.scripts).toEqual({ prerequest: "a();\nb();" });
    expect(c.variables).toEqual([{ key: "page", value: "1" }]);
    expect(c.items[0]).toMatchObject({ kind: "folder", name: "Orders", auth: { type: "oauth2", params: [] } });
    const r = request("r");
    expect(r).toMatchObject({
      method: "POST",
      url: "{{baseUrl}}/orders/:id?page=2",
      paramsOff: [{ key: "debug", value: "1" }],
      headers: [
        { key: "Accept", value: "application/json" },
        { key: "X-Off", value: "1", disabled: true },
      ],
      auth: { type: "inherit" },
      body: { mode: "raw", language: "json", raw: '{"a": 1}' },
      scripts: { test: "pm.test();" },
    });
    expect(request("s")).toMatchObject({ method: "GET", url: "{{baseUrl}}/ping", body: { mode: "none" } });
    expect(request("g")).toMatchObject({ method: "POST", auth: { type: "digest", params: [] }, body: { mode: "other", name: "graphql" } });
    expect(requestFrom("h", "H", { auth: { type: "hawk", hawk: [] } }).auth).toEqual({ type: "other", name: "hawk" });
    const apikey = (where: string) => ({ type: "apikey", apikey: [{ key: "key", value: "k" }, { key: "value", value: "v" }, { key: "in", value: where }] });
    expect(requestFrom("a", "A", { auth: apikey("query") }).auth).toEqual({ type: "apikey", key: "k", value: "v", in: "query" });
    expect(requestFrom("a", "A", { auth: apikey("header") }).auth).toMatchObject({ in: "header" });
    expect(collectionFrom({ id: "bad", file: null, error: "not JSON" })).toMatchObject({ name: "bad", items: [], error: "not JSON" });
  });

  test("what scripts wrote lies over the file's variables, a secret staying one", () => {
    const file = { info: { name: "C" }, variable: [{ key: "a", value: "file" }, { key: "b", value: "kept" }, { key: "off", value: "x", disabled: true }] };
    const row = (key: string, value: string, secret = false) => ({ key, value, secret, enabled: true });
    const { variables } = collectionFrom({ id: "c", file, error: null, current: [row("a", "script"), row("off", "on"), row("t", "•••", true)] });
    expect(variables).toEqual([{ key: "b", value: "kept" }, { key: "a", value: "script" }, { key: "off", value: "on" }, { key: "t", value: "•••", secret: true }]);
  });

  test("a request not edited goes back as it came, to the byte", () => {
    for (const id of ["r", "s", "g"]) expect(requestToPostman(request(id))).toEqual(findSource(id));
    // A method written in lower case reads as upper, and is still not an edit.
    expect(JSON.stringify(requestToPostman(request("g")))).toBe(JSON.stringify(FILE.item[2].request));
  });

  test("a description is read as prose however it is written, and goes back in the shape it came", () => {
    const plain = requestFrom("d", "D", { method: "GET", url: "/x", description: "Why it is here" });
    expect(plain.description).toBe("Why it is here");
    expect(requestToPostman(plain)).toEqual({ method: "GET", url: "/x", description: "Why it is here" });
    expect(requestToPostman({ ...plain, description: "Why it is here still" })).toEqual({ method: "GET", url: "/x", description: "Why it is here still" });

    // Postman's other shape: the prose in `content`, and the type it is written in, which an edit keeps.
    const wrapped = { method: "GET", url: "/x", description: { content: "Why", type: "text/markdown" } };
    const doc = requestFrom("d", "D", wrapped);
    expect(doc.description).toBe("Why");
    expect(requestToPostman(doc)).toEqual(wrapped);
    expect(requestToPostman({ ...doc, description: "Why not" })).toEqual({ method: "GET", url: "/x", description: { content: "Why not", type: "text/markdown" } });

    // Emptied, it is not there at all, and one with no text reads as none.
    expect("description" in (requestToPostman({ ...doc, description: undefined }) as Record<string, unknown>)).toBe(false);
    expect(requestFrom("d", "D", { method: "GET", url: "/x", description: { type: "text/markdown" } }).description).toBeUndefined();

    // A request made on the page takes one too.
    const made = requestFrom("n", "N", undefined);
    expect(requestToPostman({ ...made, source: undefined, description: "New" })).toEqual({ method: "GET", url: "", header: [], description: "New" });
  });

  test("an edit is written over what it changes, and the rest keeps its place and its extras", () => {
    const r = request("r");
    const out = requestToPostman({ ...r, url: "{{baseUrl}}/orders/:id?page=3&sort=asc" }) as Record<string, unknown>;
    expect(Object.keys(out)).toEqual(Object.keys(SOURCE));
    expect(out.header).toEqual(SOURCE.header);
    expect(out.body).toEqual(SOURCE.body);
    expect(out.url).toEqual({
      raw: "{{baseUrl}}/orders/:id?page=3&sort=asc",
      host: ["{{baseUrl}}"],
      path: ["orders", ":id"],
      query: [
        { key: "page", value: "3" },
        { key: "sort", value: "asc" },
        { key: "debug", value: "1", disabled: true },
      ],
      variable: [{ key: "id", value: "7" }],
    });

    const headers = requestToPostman({ ...r, headers: [{ key: "Accept", value: "text/xml" }, { key: "X-New", value: "2" }] }) as { header: unknown };
    expect(headers.header).toEqual([
      { key: "Accept", value: "text/xml", type: "text", description: "what comes back" },
      { key: "X-New", value: "2" },
    ]);
    const on = requestToPostman({ ...r, headers: r.headers.map((h) => ({ key: h.key, value: h.value })) }) as { header: unknown[] };
    expect(on.header[1]).toEqual({ key: "X-Off", value: "1" });
    const body = requestToPostman({ ...r, body: { mode: "raw", language: "xml", raw: "<a/>" } }) as { body: unknown };
    expect(body.body).toEqual({ mode: "raw", raw: "<a/>", options: { raw: { language: "xml", headerFamily: "json" } } });
    const none = requestToPostman({ ...r, body: { mode: "none" }, auth: { type: "noauth" } }) as Record<string, unknown>;
    expect("body" in none).toBe(false);
    expect(none.auth).toEqual({ type: "noauth" });
    const inherit = requestToPostman({ ...request("g"), auth: { type: "inherit" } }) as Record<string, unknown>;
    expect("auth" in inherit).toBe(false);
    expect(inherit.body).toEqual({ mode: "graphql", graphql: {} });
  });

  test("an address that was text stays text, until a parameter is turned off", () => {
    const s = request("s");
    expect(requestToPostman({ ...s, url: "https://api.test:8443/v1/ping" })).toEqual({ url: "https://api.test:8443/v1/ping", method: "GET" });
    const off = requestToPostman(withParams({ ...s, url: "https://api.test:8443/v1/ping?a=1" }, [{ key: "a", value: "1", disabled: true }])) as { url: unknown };
    expect(off.url).toEqual({ raw: "https://api.test:8443/v1/ping", protocol: "https", host: ["api", "test"], port: "8443", path: ["v1", "ping"], query: [{ key: "a", value: "1", disabled: true }] });
  });

  test("a request made on the page is written whole", () => {
    const fresh = requestFrom("n", "New", undefined);
    expect(requestToPostman({ ...fresh, source: undefined })).toEqual({ method: "GET", url: "", header: [] });
    const made: HttpRequest = { ...fresh, source: undefined, method: "PUT", url: "/x", auth: { type: "basic", username: "u", password: "{{p}}" }, body: { mode: "urlencoded", fields: [{ key: "a", value: "1" }] } };
    expect(requestToPostman(made)).toEqual({
      method: "PUT",
      url: "/x",
      header: [],
      auth: { type: "basic", basic: [{ key: "username", value: "u", type: "string" }, { key: "password", value: "{{p}}", type: "string" }] },
      body: { mode: "urlencoded", urlencoded: [{ key: "a", value: "1" }] },
    });
  });

  test("a row keeps its extras by its key, not its place, and an address keeps what is not its parts", () => {
    const source = {
      method: "GET",
      header: [
        { key: "A", value: "1", description: "first" },
        { key: "B", value: "2", type: "text", description: "second" },
      ],
      body: { mode: "urlencoded", urlencoded: [{ key: "x", value: "1", description: "gone" }, { key: "y", value: "2", description: "kept" }] },
      url: { raw: "https://h.test/p?page=1", protocol: "https", host: ["h", "test"], path: ["p"], query: [{ key: "page", value: "1", description: "page" }], hash: "top" },
    };
    const r = requestFrom("r", "R", source);
    const out = requestToPostman({
      ...r,
      url: "{{baseUrl}}/q?page=2",
      headers: r.headers.slice(1),
      body: { mode: "urlencoded", fields: [{ key: "y", value: "3" }] },
    }) as { header: unknown; body: { urlencoded: unknown }; url: unknown };
    expect(out.header).toEqual([{ key: "B", value: "2", type: "text", description: "second" }]);
    expect(out.body.urlencoded).toEqual([{ key: "y", value: "3", description: "kept" }]);
    expect(out.url).toEqual({ raw: "{{baseUrl}}/q?page=2", host: ["{{baseUrl}}"], path: ["q"], query: [{ key: "page", value: "2", description: "page" }], hash: "top" });
  });

  test("a body in a language the page reads as text keeps its language", () => {
    const r = requestFrom("r", "R", { method: "POST", url: "/", body: { mode: "raw", raw: "<p/>", options: { raw: { language: "html" } } } });
    expect(r.body).toMatchObject({ language: "text" });
    const out = requestToPostman({ ...r, body: { mode: "raw", language: "text", raw: "<b/>" } }) as { body: unknown };
    expect(out.body).toEqual({ mode: "raw", raw: "<b/>", options: { raw: { language: "html" } } });
    const json = requestToPostman({ ...r, body: { mode: "raw", language: "json", raw: "{}" } }) as { body: unknown };
    expect(json.body).toEqual({ mode: "raw", raw: "{}", options: { raw: { language: "json" } } });
  });

  test("a collection's secret variable is masked in Preview and named in cURL", () => {
    const c = collectionFrom({
      id: "c",
      file: { info: { name: "S" }, variable: [{ key: "token", value: "pm-hunter2", type: "secret" }, { key: "id", value: "1" }], item: [{ id: "r", name: "R", request: { method: "GET", url: "/x/{{id}}", header: [{ key: "T", value: "{{token}}" }] } }] },
      error: null,
    });
    const r = findRequest([c], "r")!.request;
    expect(resolveRequest(c, r, null).headers).toContainEqual({ key: "T", value: "•••" });
    const curl = toCurl(resolveRequest(c, r, null, "name"));
    expect(curl).toContain("{{token}}");
    expect(curl).toContain("/x/1");
    expect(curl).not.toContain("pm-hunter2");
  });

  function findSource(id: string): unknown {
    const walk = (items: unknown[]): unknown =>
      items.map((i) => i as { id: string; request?: unknown; item?: unknown[] }).reduce<unknown>((hit, i) => hit ?? (i.id === id ? i.request : i.item ? walk(i.item) : undefined), undefined);
    return walk(FILE.item);
  }
});

describe("a collection's scripts", () => {
  const pre = (code: string, disabled?: boolean) => ({ listen: "prerequest", script: { exec: code.split("\n") }, ...(disabled ? { disabled } : {}) });
  const tree = collectionFrom({
    id: "c",
    error: null,
    file: {
      info: { name: "API" },
      event: [pre("a();"), { listen: "test", script: { exec: "t();" } }],
      item: [
        {
          id: "f",
          name: "Orders",
          event: [pre("b();"), pre("c();")],
          item: [
            { id: "g", name: "Empty", item: [{ id: "r1", name: "Deep", event: [pre("d();")], request: "x" }] },
            { id: "r2", name: "Plain", request: "x" },
          ],
        },
        { id: "h", name: "Other", event: [pre("e();")], item: [{ id: "r3", name: "Off", event: [pre("off();", true), pre("  ")], request: "x" }] },
      ],
    },
  });

  const listed = [null, "f", "r1", "h"].map((item) => ({ item }));

  test("a request's are the collection's, each folder's down and its own — not a sibling folder's", () => {
    expect(scriptsFor(tree, "r1", listed).map((s) => s.item)).toEqual([null, "f", "r1"]);
    expect(scriptsFor(tree, "r2", listed).map((s) => s.item)).toEqual([null, "f"]);
    expect(scriptsFor(tree, "r3", listed).map((s) => s.item)).toEqual([null, "h"]);
    expect(scriptsFor(tree, "missing", listed)).toEqual([]);
  });

  test("a level is named by its id, the collection by null", () => {
    expect([null, "f", "g", "r1", "nowhere"].map((id) => levelOf(tree, id))).toEqual([
      { kind: "collection", name: "API" },
      { kind: "folder", name: "Orders" },
      { kind: "folder", name: "Empty" },
      { kind: "request", name: "Deep" },
      null,
    ]);
  });
});

describe("the file an answer is saved as", () => {
  test("its own type says what it is, a charset and a vendor prefix aside", () => {
    expect(responseExtension("application/json; charset=utf-8", true)).toBe("json");
    expect(responseExtension("application/vnd.api+json", true)).toBe("json");
    expect(responseExtension("text/xml", true)).toBe("xml");
    expect(responseExtension("application/geo+json", false)).toBe("json");
    // A page, whatever `xml` the type carries after its `+`: the whole type is known.
    expect(responseExtension("application/xhtml+xml", true)).toBe("html");
    expect(responseExtension("TEXT/HTML", true)).toBe("html");
    expect(responseExtension("image/jpeg", false)).toBe("jpg");
    // A picture that happens to be XML: its own type knows it is a picture, the `+` does not.
    expect(responseExtension("image/svg+xml", true)).toBe("svg");
    expect(responseExtension("image/x-icon", false)).toBe("ico");
    expect(responseExtension("application/pdf", false)).toBe("pdf");
  });

  test("a type the table does not name goes by what the window read: text, or bytes", () => {
    expect(responseExtension("text/calendar", true)).toBe("txt");
    expect(responseExtension("", true)).toBe("txt");
    expect(responseExtension("application/x-sqlite3", false)).toBe("bin");
    expect(responseExtension("", false)).toBe("bin");
    // A stand decides its own `Content-Type`: a name `Object.prototype` has comes back as
    // neither of them, and not as a function the dialog would choke on either.
    expect(responseExtension("constructor", true)).toBe("txt");
    expect(responseExtension("__proto__/toString", false)).toBe("bin");
  });

  test("the content type is read whatever the case of its name", () => {
    expect(contentTypeOf([["Content-Type", "application/json"]] as [string, string][])).toBe("application/json");
    expect(contentTypeOf([["accept", "*/*"]] as [string, string][])).toBe("");
  });
});

describe("the collection's shared headers", () => {
  const variables = [
    { key: "hdr.backend.clientType", value: "BACKEND" },
    { key: "hdr.backend.projectId", value: "CORP-WOWTAX" },
    { key: "hdr.partner.apiKey", value: "k-1" },
    { key: "hdr.token", value: "no-set-at-all" },
    { key: "plain", value: "1" },
    { key: "hdr.backend.secret", value: "s3cret", secret: true },
  ];
  const request: HttpRequest = { id: "r", name: "R", method: "GET", url: "http://a.test/x", headers: [], auth: { type: "noauth" }, body: { mode: "none" }, scripts: {} };

  test("the sets are the `hdr.<set>.<key>` variables, by name, keys without either", () => {
    expect(setsIn(variables)).toEqual([
      {
        name: "backend",
        rows: [
          { key: "clientType", value: "BACKEND" },
          { key: "projectId", value: "CORP-WOWTAX" },
        ],
      },
      { name: "partner", rows: [{ key: "apiKey", value: "k-1" }] },
    ]);
    // `hdr.token` names no set, and a secret row is in none.
    expect(setName("backend", "clientType")).toBe("hdr.backend.clientType");
    expect(setRef("hdr.backend.clientType")).toBe("{{hdr.backend.clientType}}");
    expect(setNamesOf(setsIn(variables))).toEqual(["hdr.backend.clientType", "hdr.backend.projectId", "hdr.partner.apiKey"]);
  });

  test("adding a set writes its references, one per key, and never over a row of the request's own", () => {
    const [backend, partner] = setsIn(variables);
    const own: HttpRequest = { ...request, headers: [{ key: "Accept", value: "application/json" }, { key: "clientType", value: "x" }] };
    const added = addSetRows(own, backend);
    expect(added.headers).toEqual([
      { key: "Accept", value: "application/json" },
      { key: "clientType", value: "x" },
      { key: "projectId", value: "{{hdr.backend.projectId}}" },
    ]);
    // Adding it again adds nothing: the key is already written.
    expect(addSetRows(added, backend).headers).toEqual(added.headers);
    // Another set is another set of rows.
    expect(addSetRows(added, partner).headers).toEqual([...added.headers, { key: "apiKey", value: "{{hdr.partner.apiKey}}" }]);
    // A row writing the key under another name is kept as it is, and it is the set's row.
    const spelled = { ...request, headers: [{ key: "Client-Type", value: "{{hdr.backend.clientType}}" }] };
    expect(addSetRows(spelled, backend).headers).toEqual([
      { key: "Client-Type", value: "{{hdr.backend.clientType}}" },
      { key: "projectId", value: "{{hdr.backend.projectId}}" },
    ]);
    expect(withoutSetRow(spelled, "hdr.backend.clientType")).toEqual({ ...spelled, headers: [] });
    // A text of the request's own writing the key is the set's too — `✕` takes the whole row.
    const bearer = { ...request, headers: [{ key: "Authorization", value: "Bearer {{hdr.partner.apiKey}}" }] };
    expect(withoutSetRow(bearer, "hdr.partner.apiKey")).toEqual({ ...bearer, headers: [] });
    expect(withoutSetRow(bearer, "hdr.backend.clientType")).toEqual(bearer);
  });
});

describe("the address's path variables", () => {
  test("a `:name` is a path variable, and its value is Postman's `url.variable`", () => {
    const r = requestFrom("r", "One", { url: { raw: "{{baseUrl}}/patents/:id", variable: [{ key: "id", value: 7, type: "number" }] } });
    expect(r.url).toBe("{{baseUrl}}/patents/:id");
    expect(r.pathVars).toEqual([{ key: "id", value: "7" }]);
    expect(pathVarsOf(r)).toEqual([{ key: "id", value: "7" }]);
    // The query is no path, as the backend reads it (HC-0); a colon inside a segment is a path.
    expect(pathNamesIn("{{baseUrl}}/a/:id/b?x=:id&y=1")).toEqual(["id"]);
    expect(pathNamesIn("{{baseUrl}}/documents:batchGet")).toEqual([]);
    expect(pathNamesIn("{{baseUrl}}/a/::/")).toEqual([]);
    expect(pathNamesIn("{{baseUrl}}/a/:id-b/:9")).toEqual(["id-b", "9"]);
    expect(pathNamesIn("{{baseUrl}}/a/:id/:id")).toEqual(["id"]);
    // A name is the whole segment, as the backend reads it: `:id.b` and `:id:verb` are paths.
    expect(pathNamesIn("{{baseUrl}}/a/:id.b/:id:verb")).toEqual([]);
  });

  test("a value fills the path and not the query, and one left empty is said in the address", () => {
    const r = requestFrom("r", "One", { url: { raw: "{{baseUrl}}/a/:id?x=:id", variable: [{ key: "id", value: "7" }] } });
    const sent = resolveRequest(collection, r, env);
    expect([sent.url, sent.pathMissing]).toEqual(["https://api.test/a/7?x=:id", []]);
    // A value may be a variable of its own: the path's are filled before `{{…}}` is.
    const nested = requestFrom("r", "One", { url: { raw: "{{baseUrl}}/a/:key", variable: [{ key: "key", value: "{{id}}" }] } });
    expect(resolveRequest(collection, nested, env).url).toBe("https://api.test/a/42");
    // Nothing in Params: the segment stays as written, and the address says what is missing.
    const empty = requestFrom("r", "One", { url: { raw: "{{baseUrl}}/a/:id" } });
    expect(resolveRequest(collection, empty, env)).toMatchObject({ url: "https://api.test/a/:id", pathMissing: ["id"] });
    expect(withPathValues("{{baseUrl}}/a/:id?x=:id", [{ key: "id", value: "7" }])).toBe("{{baseUrl}}/a/7?x=:id");
    // Two rows of one name: the first is the one, as the backend finds it (`iter().find`).
    const repeated = [{ key: "id", value: "" }, { key: "id", value: "7" }];
    expect(pathVarsOf({ ...empty, pathVars: repeated })).toEqual([{ key: "id", value: "" }]);
    expect(withPathValues("{{baseUrl}}/a/:id", repeated)).toBe("{{baseUrl}}/a/:id");
  });

  test("a value goes back into `url.variable`, and a name taken out of the address keeps its own", () => {
    const r = requestFrom("r", "One", { method: "GET", url: { raw: "{{baseUrl}}/patents/:id", variable: [{ key: "id", value: 7, type: "number" }] } });
    const filled = withPathVars(r, pathVarsOf(r).map((row) => ({ ...row, value: "1234" })));
    expect((requestToPostman(filled) as { url: { raw: string; variable: unknown[] } }).url).toMatchObject({
      raw: "{{baseUrl}}/patents/:id",
      variable: [{ key: "id", value: "1234", type: "number" }],
    });
    // `:id` taken out of the address: the row leaves the tab, but not the file.
    const dropped = withPathVars({ ...filled, url: "{{baseUrl}}/patents" }, []);
    expect(pathVarsOf(dropped)).toEqual([]);
    expect(dropped.pathVars).toEqual([{ key: "id", value: "1234" }]);
    expect((requestToPostman(dropped) as { url: { variable: unknown[] } }).url.variable).toEqual([{ key: "id", value: "1234", type: "number" }]);
    // Never edited and never filled in, it goes back exactly as it came.
    const untouched = { url: { raw: "{{baseUrl}}/a/:id", variable: [{ key: "id", value: "7" }] } };
    expect(requestToPostman(requestFrom("r", "One", untouched))).toEqual(untouched);
  });

  test("a path variable is drawn as a part of its own, and the query's `:id` is not", () => {
    const values = new Map([["baseUrl", "https://api.test"]]);
    const paths = new Map([["id", "7"]]);
    expect(variableParts("{{baseUrl}}/p/:id/:order?x=:id", values, paths)).toEqual([
      { text: "{{baseUrl}}", variable: { name: "baseUrl", value: "https://api.test" } },
      { text: "/p/" },
      { text: ":id", path: { name: "id", value: "7" } },
      { text: "/" },
      { text: ":order", path: { name: "order", value: null } },
      { text: "?x=:id" },
    ]);
    // Without path values nothing is cut: a header's `:x` is the header's own text.
    expect(variableParts(":id", values)).toEqual([{ text: ":id" }]);
    // Only a segment that is exactly `:name`, as the backend reads it — not a prefix of one.
    expect(variableParts("{{baseUrl}}/a/:id.b/:id:verb", values, paths).some((part) => part.path)).toBe(false);
  });
});

test("JSON responses without a JSON media type still get colours", () => {
  expect(responseLanguage('{"id":1}', "text/plain; charset=utf-8")).toBe("json");
  expect(responseLanguage(" [1,2]", "")).toBe("json");
  expect(responseLanguage("[info] ready", "text/plain")).toBe("text");
  expect(responseLanguage("<a/>", "application/xml")).toBe("xml");
});

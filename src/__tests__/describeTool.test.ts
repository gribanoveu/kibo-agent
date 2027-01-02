import { describe, expect, test } from "bun:test";
import { collapseRedraws, describeActive, describeRun, describeTool, diffStatOf, unsuccessfulAttempt } from "../lib/chat/describeTool";
import type { Block } from "../lib/chatTurnReducer";
import { briefTitle } from "../lib/agents/agents";

// What a tool call looks like in the transcript. Rendering, so the tests are
// about what reads well — and about not falling over on arguments that are
// still half-written.

const tool = (over: Partial<Extract<Block, { kind: "tool" }>>): Extract<Block, { kind: "tool" }> => ({
  kind: "tool",
  id: "T1",
  round: 1,
  name: "readFile",
  arguments: "{}",
  status: "done",
  output: "",
  ...over,
});

describe("what each call shows", () => {
  test("a send shows what the call changed, the request it went from, its status and what came back", () => {
    const done = tool({ name: "httpSend", arguments: '{"request":"r1","method":"post","path":"/orders/2","query":"?a=1","environment":"Stage"}', result: { summary: "201 · 12 ms", text: "POST /orders/2 → 201" } });
    expect(describeTool(done)).toMatchObject({ name: "HTTP", arg: "POST /orders/2?a=1 from r1 on Stage", meta: "201 · 12 ms", detail: "POST /orders/2 → 201" });
    expect(describeTool(tool({ name: "httpSend", arguments: '{"request":"r1"}' })).arg).toBe("r1");
    expect(describeTool(tool({ name: "httpSend", arguments: '{"request":"r1","path":"/x"}' })).arg).toBe("/x from r1");
    expect(describeTool(tool({ name: "httpSend", arguments: '{"request":"r1","method":" head "}' })).arg).toBe("HEAD from r1");
  });

  test("a Kafka record sent names where it goes, its key and the start of its value — the card a send asks on", () => {
    const args = JSON.stringify({ connection: "Local", topic: "orders", partition: 1, key: "user-1", value: "hello" });
    expect(describeTool(tool({ name: "kafkaProduce", arguments: args, status: "running" }))).toMatchObject({
      name: "Send a Kafka message",
      arg: 'orders on Local partition 1 key "user-1" · 5 B: hello',
    });
    // A long value is cut at forty characters and its size counted in UTF-8 bytes.
    const long = JSON.stringify({ topic: "orders", value: "ж".repeat(60) });
    const shown = describeTool(tool({ name: "kafkaProduce", arguments: long, status: "running" })).arg;
    expect(shown).toBe(`orders · 120 B: ${"ж".repeat(40)}…`);
    // Once it landed, the row names where the record went and unfolding says what to read.
    const done = describeTool(
      tool({
        name: "kafkaProduce",
        arguments: args,
        result: { summary: "partition 0 · offset 812", text: "Sent one record to \"orders\" on Local: partition 0, offset 812." },
      }),
    );
    expect(done).toMatchObject({ meta: "partition 0 · offset 812", detail: "Sent one record to \"orders\" on Local: partition 0, offset 812." });
  });

  test("an environment described shows its name", () => {
    expect(describeTool(tool({ name: "httpEnvironment", arguments: '{"environment":"Stage"}', result: { summary: "Stage · 3 requests", text: "Environment" } }))).toMatchObject({ name: "HTTP environment", arg: "Stage", meta: "Stage · 3 requests" });
    expect(describeTool(tool({ name: "httpEnvironment", arguments: "{}" })).arg).toBe("the environment");
  });

  test("a saved request read shows where it is once read, and its id until then", () => {
    const done = tool({ name: "httpReadRequest", arguments: '{"request":"r1","environment":"Stage"}', result: { summary: "Shop / Get one", text: "Request \"Shop / Get one\"" } });
    expect(describeTool(done)).toMatchObject({ name: "HTTP request", arg: "Shop / Get one in Stage", detail: 'Request "Shop / Get one"' });
    expect(describeTool(tool({ name: "httpReadRequest", arguments: '{"request":" r1 "}', status: "running" })).arg).toBe("r1");
  });

  test("a case kept shows its name, and where it went once saved", () => {
    const done = tool({ name: "httpSaveRequest", arguments: '{"from":"r1","name":" No auth ","folder":"Cases"}', result: { summary: "Shop / Cases", text: "Saved" } });
    expect(describeTool(done)).toMatchObject({ name: "Save HTTP case", arg: '"No auth" in Shop / Cases', detail: "Saved" });
    expect(describeTool(tool({ name: "httpSaveRequest", arguments: '{"from":" r1 ","name":"No auth"}', status: "running" })).arg).toBe('"No auth" from r1');
  });

  test("a script draft shows its kind and request, how its tests went, and its code until it ran", () => {
    const done = tool({ name: "httpDraftScript", arguments: '{"request":" r1 ","listen":"test","code":"pm.test()"}', result: { summary: "post-response · 2 passed", text: "Draft post-response" } });
    expect(describeTool(done)).toMatchObject({ name: "HTTP script draft", arg: "post-response for r1", meta: "post-response · 2 passed", detail: "Draft post-response" });
    const running = describeTool(tool({ name: "httpDraftScript", arguments: '{"request":"r1","listen":"prerequest","code":"pm.request"}', status: "running" }));
    expect(running).toMatchObject({ arg: "pre-request for r1", detail: "pm.request" });
  });

  test("a presented page shows its name and the version kept, and its title while it runs", () => {
    const running = describeTool(tool({ name: "present", arguments: '{"path":"index.html","title":"Coffee shop"}', status: "running" }));
    expect(running).toMatchObject({ name: "Prototype", arg: "Coffee shop", detail: "index.html" });
    const done = describeTool(
      tool({
        name: "present",
        arguments: '{"path":"./index.html","title":"  Coffee shop  "}',
        result: { result: "presented", path: "index.html", title: "Coffee shop", version: 3 },
      }),
    );
    expect(done).toMatchObject({ name: "Prototype", arg: "Coffee shop", meta: "version 3", detail: "index.html" });
  });

  test("a pull request read names its branch; one created shows its number, branches and link", () => {
    const read = (args: string) => describeTool(tool({ name: "pullRequestStatus", arguments: args, result: { result: "pullRequest", text: "Pull request #153", summary: "#153 blocked" } }));
    expect(read('{"branch":"release/1.2"}')).toMatchObject({ name: "Pull request", arg: "release/1.2", meta: "#153 blocked", detail: "Pull request #153" });
    expect(read('{"branch":"  "}')).toMatchObject({ arg: "current branch" });
    expect(read("{}")).toMatchObject({ arg: "current branch" });

    const asked = describeTool(tool({ name: "pullRequestCreate", arguments: '{"title":"Fix it","draft":true}', status: "running" }));
    expect(asked).toMatchObject({ name: "Create pull request", arg: "Fix it", meta: "draft" });
    const made = describeTool(
      tool({
        name: "pullRequestCreate",
        arguments: '{"title":"Fix it"}',
        result: { result: "pullRequestCreated", id: 154, title: "Fix it", from: "feature/x", to: "master", url: "https://git/pr/154", draft: false },
      }),
    );
    expect(made).toMatchObject({ name: "Create pull request", arg: "Fix it", meta: "#154", detail: "feature/x → master\nhttps://git/pr/154" });
  });

  test("a board call names the card it is about, and an edit shows the note it wrote", () => {
    const board = (args: string) => describeTool(tool({ name: "board", arguments: args, result: { cards: [{}, {}] } }));
    expect(board('{"op":"add","title":"Renew cert"}')).toMatchObject({ name: "Board", arg: "Renew cert", meta: "2 cards" });
    expect(board('{"op":"move","id":"T1","column":"done"}')).toMatchObject({ arg: "T1 → done" });
    expect(board('{"op":"edit","id":"T1","title":null,"note":"wlbuh, 1 Nov"}')).toMatchObject({ arg: "T1", detail: "wlbuh, 1 Nov" });
    expect(board('{"op":"edit","id":"T1","title":"Renew the cert"}')).toMatchObject({ arg: "T1 Renew the cert" });
    expect(board('{"op":"edit","id":"T1","due":"2026-11-01"}')).toMatchObject({ arg: "T1", detail: "due 2026-11-01" });
    expect(board('{"op":"add","title":"Renew cert","note":"wlbuh","due":"2026-11-01"}')).toMatchObject({ detail: "wlbuh\ndue 2026-11-01" });
    expect(board('{"op":"list"}')).toMatchObject({ arg: "list", detail: "" });
  });

  test("a review reads as the step it is on, not as a bare icon, while it runs", () => {
    const starting = describeTool(tool({ name: "review", arguments: "{}", status: "running" }));
    expect(starting).toMatchObject({ name: "Review", arg: "Reading the change…", meta: undefined, detail: "" });
    const reading = describeTool(
      tool({ name: "review", arguments: "{}", status: "running", output: "readFile src/lib/x.ts\ngrep TODO\n" }),
    );
    expect(reading).toMatchObject({ name: "Review", arg: "Searching TODO", meta: "2 steps" });
    expect(reading.detail).toBe("Reading src/lib/x.ts\nSearching TODO");
    // One step is a step, not "1 steps" — and the row already says it.
    const one = describeTool(tool({ name: "review", arguments: "{}", status: "running", output: "runCommand cargo test" }));
    expect(one).toMatchObject({ arg: "Running cargo test", meta: undefined });
    // A step with nothing to name (`todo`) is still the row's text.
    const bare = describeTool(tool({ name: "review", arguments: "{}", status: "running", output: "todo" }));
    expect(bare).toMatchObject({ arg: "Updating the checklist", meta: undefined });
  });

  test("a read of several files names them and opens on each under its header", () => {
    const running = describeTool(tool({ arguments: '{"paths":["a.rs","b.rs"]}', status: "running" }));
    expect(running).toMatchObject({ name: "Read", arg: "a.rs, b.rs", meta: "2 files" });
    const done = describeTool(
      tool({
        arguments: '{"paths":["a.rs","b.rs"]}',
        result: {
          result: "files",
          files: [
            { path: "a.rs", content: "fn a() {}\n", endLine: 1, totalLines: 1 },
            { path: "b.rs", content: "", endLine: 0, totalLines: 0, error: "not found: b.rs" },
          ],
        },
      }),
    );
    expect(done).toMatchObject({ arg: "a.rs, b.rs", meta: "2 files" });
    expect(done.detail).toBe("==> a.rs <==\nfn a() {}\n\n==> b.rs: not found: b.rs <==\n");
  });

  test("a background start shows its number, not an exit code", () => {
    const waiting = describeTool(tool({ name: "runCommand", arguments: '{"command":"npm run dev","background":true}', status: "running" }));
    expect(waiting).toMatchObject({ name: "Bash", arg: "npm run dev", meta: "background" });
    const started = describeTool(
      tool({
        name: "runCommand",
        arguments: '{"command":"npm run dev","background":true}',
        result: { result: "processStarted", id: 3, command: "npm run dev", cwd: ".", state: { state: "running" } },
      }),
    );
    expect(started.meta).toBe("background #3");
  });

  test("a command moved to the background at its timeout shows its number and what it wrote till then", () => {
    const moved = describeTool(
      tool({
        name: "runCommand",
        arguments: '{"command":"cargo test"}',
        output: "Compiling kibo\n",
        result: { result: "commandMoved", id: 4, command: "cargo test", cwd: ".", state: { state: "running" }, afterMs: 120000 },
      }),
    );
    expect(moved).toMatchObject({ name: "Bash", arg: "cargo test", detail: "Compiling kibo\n", process: 4 });
    expect(moved.meta).toStartWith("moved to background #4 · ");
  });

  test("reading a process shows what it wrote and how it stands", () => {
    const read = describeTool(
      tool({
        name: "readOutput",
        arguments: '{"id":3}',
        result: { id: 3, command: "npm run dev", cwd: ".", state: { state: "exited", code: 1 }, output: "EADDRINUSE", missed: true, truncated: false },
      }),
    );
    expect(read).toMatchObject({ name: "Output", arg: "#3 npm run dev", meta: "exit 1 · some output lost", detail: "EADDRINUSE" });
    const stopped = describeTool(
      tool({ name: "stopProcess", arguments: '{"id":3}', result: { id: 3, command: "npm run dev", cwd: ".", state: { state: "stopped" } } }),
    );
    expect(stopped).toMatchObject({ name: "Stop", arg: "#3 npm run dev", meta: "stopped" });
    const killed = describeTool(
      tool({ name: "readOutput", arguments: '{"id":4}', result: { id: 4, command: "x", cwd: ".", state: { state: "exited", code: null }, output: "" } }),
    );
    expect(killed.meta).toBe("killed by a signal");
  });

  test("a helper's research shows its question, its steps while it runs, then its answer", () => {
    const args = '{"task":"Where is the token refreshed?\\nReport paths and lines."}';
    const running = describeTool(tool({ name: "explore", arguments: args, status: "running", output: "grep refresh\nreadFile src/auth.rs\n" }));
    expect(running).toMatchObject({ name: "Explore", arg: "Where is the token refreshed?", meta: "2 steps", detail: "grep refresh\nreadFile src/auth.rs\n" });
    const done = describeTool(
      tool({
        name: "explore",
        arguments: args,
        output: "grep refresh\n",
        result: { text: "src/auth.rs:42", agent: 3, tokens: { prompt: 12000, cached: 9000, completion: 400 } },
      }),
    );
    expect(done).toMatchObject({ meta: "1 step · 12k tokens · 75% cached · agent #3", detail: "src/auth.rs:42" });
    expect(done.agent).toEqual({ id: 3, task: "Where is the token refreshed?\nReport paths and lines." });
    expect(running.agent).toBeUndefined();
    const failed = describeTool(tool({ name: "explore", arguments: args, error: "explore: stopped before it answered" }));
    expect(failed).toMatchObject({ arg: "Where is the token refreshed?", meta: "failed" });
  });

  test("a brief that opens with context is named by its goal", () => {
    const task = "Repository: /Users/me/repos/tax-api (Spring Boot).\n\nGoal: the Thrift API under /tapi.\nReport files and lines.";
    expect(describeTool(tool({ name: "explore", arguments: JSON.stringify({ task }), status: "running" })).arg).toBe("the Thrift API under /tapi.");
    expect(briefTitle("Контекст: сервис налогов\nВопрос: где считается сальдо?")).toBe("где считается сальдо?");
    expect(briefTitle("\n  Where is X?  \nGoals: none")).toBe("Where is X?");
    expect(briefTitle("")).toBe("");
  });

  test("a review brief is named by its first line, not a `task:` line of code in its diff", () => {
    const task =
      'Review the change in this repository.\nRange: HEAD → working tree, 2 files.\n\n<changes>\n=== src-tauri/src/infra/run_store.rs (modified) ===\n@@ -120,4 +120,4 @@\n     fn agent(id: u32) {\n         task: format!("t{id}"),\n</changes>';
    expect(briefTitle(task)).toBe("Review the change in this repository.");
    // The rule is the line's start, not a marker: an indented snippet in any
    // brief is material too, and a `+` line of a diff is not a label either.
    expect(briefTitle('Where is the retry?\nSnippet:\n    task: format!("t{id}"),')).toBe("Where is the retry?");
    expect(briefTitle("What changed?\n+task: run the tests")).toBe("What changed?");
  });

  test("a review with a focus is named by the focus, without the template's dot", () => {
    const task =
      "Review the change in this repository.\nRange: HEAD → working tree, 2 files.\nThe one asking for this review asks to pay particular attention to: error handling in the loader.\n\n<changes>\n@@ -1 +1 @@\n-a\n+b\n</changes>";
    expect(briefTitle(task)).toBe("error handling in the loader");
  });

  test("a note to memory shows the note, and says when it was there already", () => {
    const args = '{"fact":"bench needs --release"}';
    expect(describeTool(tool({ name: "remember", arguments: args, result: { result: "remembered", already: false } }))).toMatchObject({
      name: "Memory",
      arg: "bench needs --release",
      meta: undefined,
      detail: "",
    });
    expect(describeTool(tool({ name: "remember", arguments: args, result: { result: "remembered", already: true } })).meta).toBe("already saved");
  });

  /// An offer names its kind, the branch a worktree starts from when it names
  /// one, and the reason the card also shows.
  test("an offer shows its kind, the base when it names one, and its reason", () => {
    const offer = (args: string) => describeTool(tool({ name: "offer", arguments: args, result: { result: "offered", kind: "worktree" } }));
    expect(offer('{"kind":"worktree","reason":"own place","base":" main "}')).toMatchObject({ name: "Offer", arg: "worktree", meta: "main", detail: "own place" });
    expect(offer('{"kind":"worktree","reason":"own place","base":"   "}')).toMatchObject({ meta: undefined });
    expect(offer('{"kind":"review","reason":"the lock"}')).toMatchObject({ arg: "review", meta: undefined, detail: "the lock" });
  });

  test("the user's terminal: which one and what it showed; a typed line and where it went", () => {
    const read = describeTool(
      tool({
        name: "readTerminal",
        arguments: "{}",
        result: { id: 2, shell: "zsh", state: { state: "running" }, alternate: false, output: "$ npm test\n1 failed" },
      }),
    );
    expect(read).toMatchObject({ name: "Screen", arg: "#2 zsh", meta: "2 lines", detail: "$ npm test\n1 failed" });
    const blank = describeTool(
      tool({ name: "readTerminal", arguments: "{}", result: { id: 2, shell: "zsh", state: { state: "running" }, output: "" } }),
    );
    expect(blank.meta).toBeUndefined();
    const typed = describeTool(
      tool({
        name: "runInTerminal",
        arguments: '{"command":"npm run dev"}',
        result: { terminal: { id: 2, shell: "zsh", state: { state: "running" } }, command: "npm run dev" },
      }),
    );
    expect(typed).toMatchObject({ name: "Terminal", arg: "npm run dev", meta: "terminal #2", detail: "" });
  });

  test("a read names the file and the lines it actually returned", () => {
    const shown = describeTool(
      tool({
        name: "readFile",
        arguments: '{"path":"TaxService.java","startLine":119}',
        result: { content: "line\n", startLine: 119, endLine: 124, totalLines: 400 },
      }),
    );

    expect(shown).toMatchObject({ name: "Read", arg: "TaxService.java", meta: "lines 119-124" });
    expect(shown.detail).toBe("line\n");
  });

  test("an outline lists what the file declares, not its text", () => {
    const shown = describeTool(
      tool({
        name: "readFile",
        arguments: '{"path":"lib.rs","outline":true}',
        result: {
          path: "lib.rs",
          entries: [
            { name: "Store", startLine: 5, endLine: 9 },
            { name: "Store.open", startLine: 6, endLine: 6 },
          ],
          totalLines: 9,
        },
      }),
    );

    expect(shown).toMatchObject({ name: "Read", arg: "lib.rs", meta: "outline · 2 entries · 9 lines" });
    expect(shown.detail).toBe("5-9  Store\n6-6  Store.open");
  });

  test("a search counts hits and the files they are in", () => {
    const shown = describeTool(
      tool({
        name: "grep",
        arguments: '{"pattern":"getIncome("}',
        result: {
          matches: [
            { path: "a.java", line: 1, text: "getIncome()" },
            { path: "a.java", line: 9, text: "getIncome()", before: ["// why", "// because"], after: ["}"] },
            { path: "b.java", line: 4, text: "getIncome()" },
          ],
          truncated: false,
        },
      }),
    );

    expect(shown.meta).toBe("3 matches · 2 files");
    const cut = (totalIsFloor: boolean) =>
      describeTool(
        tool({
          name: "grep",
          arguments: '{"pattern":"x"}',
          result: { matches: [{ path: "a.java", line: 1, text: "x" }], truncated: true, total: 347, totalFiles: 58, totalIsFloor },
        }),
      ).meta;
    expect(cut(false)).toBe("1 of 347 matches · 58 files");
    expect(cut(true)).toBe("1 of 347+ matches · 58 files");
    // filesOnly: one line per file, so files are what is counted.
    const files = (truncated: boolean) =>
      describeTool(
        tool({
          name: "grep",
          arguments: '{"pattern":"x","filesOnly":true}',
          result: { matches: [{ path: "a.java", line: 1, text: "x" }], truncated, total: 347, totalFiles: 58 },
        }),
      ).meta;
    expect(files(false)).toBe("1 file");
    expect(files(true)).toBe("1 of 58 files");
    // Grouped by file, as grep prints it, with the lines around a hit.
    expect(shown.detail).toBe("a.java\n1: getIncome()\n--\n7- // why\n8- // because\n9: getIncome()\n10- }\n\nb.java\n4: getIncome()");
  });

  test("overlapping context is shown once, and a line that is a hit shows as one", () => {
    const shown = describeTool(
      tool({
        name: "grep",
        arguments: '{"pattern":"retry"}',
        result: {
          matches: [
            { path: "t.java", line: 118, text: "retry()", before: ["a"], after: ["c", "retry()"] },
            { path: "t.java", line: 120, text: "retry()", before: ["c"], after: ["d"] },
            { path: "t.java", line: 130, text: "retry()" },
          ],
          truncated: false,
        },
      }),
    );
    expect(shown.detail).toBe("t.java\n117- a\n118: retry()\n119- c\n120: retry()\n121- d\n--\n130: retry()");
  });

  /// A capped search that reads as exhaustive is the one thing grep must not
  /// do — the backend says so, and the row has to pass it on.
  test("a capped search says there are more", () => {
    const shown = describeTool(
      tool({
        name: "grep",
        result: { matches: [{ path: "a", line: 1, text: "x" }], truncated: true },
      }),
    );
    expect(shown.meta).toContain("+");
  });

  test("a search shows where each match is and passes the hint on", () => {
    const shown = describeTool(
      tool({
        name: "semanticSearch",
        arguments: '{"query":"where the index syncs"}',
        result: {
          matches: [
            { path: "src/index_sync.rs", startLine: 112, endLine: 130, name: "RepoIndexer.sync", source: "symbol" },
            { path: "docs/plan.md", startLine: 4, endLine: 9, name: null, source: "lexical" },
          ],
          meta: { tiersUsed: ["symbol", "lexical"], weak: true, hint: "Name a function." },
        },
      }),
    );

    expect(shown).toMatchObject({ name: "Search", arg: "where the index syncs", meta: "2 matches" });
    expect(shown.detail.split("\n")).toEqual([
      "src/index_sync.rs:112-130  RepoIndexer.sync",
      "docs/plan.md:4-9",
      "",
      "Name a function.",
    ]);

    const reworded = describeTool(
      tool({
        name: "semanticSearch",
        arguments: '{"query":"где синхронизируется индекс","queries":["where the index syncs"]}',
        result: { matches: [{ path: "a.rs", startLine: 1, endLine: 2, name: null }], meta: {} },
      }),
    );
    expect(reworded.detail.split("\n")).toEqual(["also: where the index syncs", "", "a.rs:1-2"]);
  });

  test("a web search shows its query, how many pages, and each page as the model got it", () => {
    const running = tool({ name: "webSearch", arguments: '{"query":"tokio 2 release"}', result: undefined });
    expect(describeTool(running)).toMatchObject({ name: "Web", arg: "tokio 2 release", meta: undefined, detail: "" });
    expect(describeActive(running)).toBe("Searching the web for tokio 2 release");

    const shown = describeTool(
      tool({
        name: "webSearch",
        arguments: '{"query":"tokio 2 release"}',
        result: {
          result: "webResults",
          hits: [
            { title: "Tokio 2.0", url: "https://tokio.rs/blog", content: "Out in March." },
            { title: "Changelog", url: "https://github.com/tokio-rs/tokio", content: "2.0.0" },
          ],
        },
      }),
    );
    expect(shown).toMatchObject({ name: "Web", arg: "tokio 2 release", meta: "2 pages" });
    expect(shown.detail).toBe(
      "[1] Tokio 2.0\nhttps://tokio.rs/blog\nOut in March.\n\n[2] Changelog\nhttps://github.com/tokio-rs/tokio\n2.0.0",
    );
  });

  test("a page read shows its address, whether it was cut, and the text the model got", () => {
    const running = tool({ name: "webFetch", arguments: '{"url":"https://tokio.rs/blog"}', result: undefined });
    expect(describeTool(running)).toMatchObject({ name: "Page", arg: "https://tokio.rs/blog", meta: undefined, detail: "" });
    expect(describeActive(running)).toBe("Reading https://tokio.rs/blog");

    const page = (truncated: boolean) =>
      describeTool(
        tool({
          name: "webFetch",
          arguments: '{"url":"https://tokio.rs/blog"}',
          result: { result: "webPage", page: { title: "Blog", url: "https://tokio.rs/blog/", content: "Out in March.", truncated } },
        }),
      );
    expect(page(true)).toMatchObject({ meta: "part of the page", detail: "Blog\nhttps://tokio.rs/blog/\n\nOut in March." });
    expect(page(false).meta).toBeUndefined();
  });

  test("DeepSeek's search and page read are shown as the web's, under their own names", () => {
    const search = tool({
      name: "deepseekSearch",
      arguments: '{"query":"v4 site:github.com"}',
      result: { result: "webResults", hits: [{ title: "V4", url: "https://github.com/deepseek-ai", content: "Released." }] },
    });
    expect(describeTool(search)).toMatchObject({
      name: "DeepSeek web",
      arg: "v4 site:github.com",
      meta: "1 page",
      detail: "[1] V4\nhttps://github.com/deepseek-ai\nReleased.",
    });
    const reading = tool({ name: "deepseekFetch", arguments: '{"url":"https://github.com/deepseek-ai"}', result: undefined });
    expect(describeActive(reading)).toBe("Reading with DeepSeek https://github.com/deepseek-ai");
  });

  test("a tool search shows its query and the tools it declared, by server", () => {
    const running = tool({ name: "toolSearch", arguments: '{"query":"create issue"}', result: undefined });
    expect(describeTool(running)).toMatchObject({ name: "Find tools", arg: "create issue", meta: undefined });
    expect(describeActive(running)).toBe("Finding tools for create issue");

    const shown = describeTool(
      tool({
        name: "toolSearch",
        arguments: '{"query":"create issue"}',
        result: { result: "toolsFound", tools: [{ name: "mcp__gh__create_issue", server: "gh", description: "Opens an issue" }] },
      }),
    );
    expect(shown).toMatchObject({ meta: "1 tool", detail: "gh · create_issue — Opens an issue" });
  });

  test("a loaded skill shows its instructions and the files beside them", () => {
    const shown = describeTool(
      tool({
        name: "skill",
        arguments: '{"name":"release"}',
        result: { name: "release", instructions: "Bump the version.\n", files: ["checklist.md"] },
      }),
    );

    expect(shown).toMatchObject({ name: "Skill", arg: "release", meta: "1 file" });
    expect(shown.detail).toBe("Bump the version.\n\n· checklist.md");
  });

  test("a skill's file is shown by the skill and its path", () => {
    const shown = describeTool(
      tool({
        name: "skill",
        arguments: '{"name":"release","path":"checklist.md"}',
        result: { name: "release", path: "checklist.md", content: "1. tag" },
      }),
    );

    expect(shown).toMatchObject({ name: "Skill", arg: "release/checklist.md", detail: "1. tag" });
    expect(shown.meta).toBeUndefined();
  });

  test("a failed search still shows what was asked", () => {
    const shown = describeTool(
      tool({ name: "semanticSearch", arguments: '{"query":"x"}', error: "search is unavailable" }),
    );
    expect(shown).toMatchObject({ name: "Search", arg: "x", meta: "failed" });
  });

  test("a write shows the size of the change and the diff itself", () => {
    const shown = describeTool(
      tool({
        name: "editFile",
        arguments: '{"path":"Mapper.java"}',
        result: { path: "Mapper.java", diff: { linesAdded: 4, linesRemoved: 1, unifiedDiff: "-a\n+b\n" } },
      }),
    );

    expect(shown).toMatchObject({ name: "Edit", arg: "Mapper.java", meta: "+4 -1", diff: true });
    expect(shown.detail).toContain("+b");
  });

  test("a git diff is drawn as a diff, like a write", () => {
    const shown = describeTool(
      tool({
        name: "gitDiff",
        arguments: '{"path":"AGENTS.md"}',
        result: { path: "AGENTS.md", label: "index → working tree", isBinary: false, diff: { linesAdded: 3, linesRemoved: 3, unifiedDiff: "-a\n+b\n" } },
      }),
    );
    expect(shown).toMatchObject({ name: "Diff", arg: "AGENTS.md", meta: "+3 -3", detail: "-a\n+b\n", diff: true });

    const binary = describeTool(
      tool({ name: "gitDiff", arguments: '{"path":"logo.png"}', result: { path: "logo.png", label: "x", isBinary: true, diff: {} } }),
    );
    expect(binary.meta).toBe("binary");
  });

  test("git status names the branch, counts the changes and groups them", () => {
    const shown = describeTool(
      tool({
        name: "gitStatus",
        arguments: "{}",
        result: {
          branch: "main",
          staged: [{ path: "b.rs", status: "A" }],
          unstaged: [{ path: "a.rs", status: "M" }],
          conflicted: [],
          truncated: false,
        },
      }),
    );
    expect(shown).toMatchObject({ name: "Status", arg: "main", meta: "2 changed", detail: "Staged:\n  A b.rs\nNot staged:\n  M a.rs" });

    const clean = describeTool(
      tool({ name: "gitStatus", arguments: "{}", result: { branch: "main", staged: [], unstaged: [], conflicted: [], truncated: false } }),
    );
    expect(clean.meta).toBe("clean");

    const ahead = describeTool(
      tool({
        name: "gitStatus",
        arguments: "{}",
        result: { branch: "main", upstream: { name: "origin/main", ahead: 2, behind: 0 }, staged: [], unstaged: [], conflicted: [], truncated: false },
      }),
    );
    expect(ahead.meta).toBe("clean · ↑2 ↓0");
    const even = describeTool(
      tool({
        name: "gitStatus",
        arguments: "{}",
        result: { branch: "main", upstream: { name: "origin/main", ahead: 0, behind: 0 }, staged: [], unstaged: [], conflicted: [], truncated: false },
      }),
    );
    expect(even.meta).toBe("clean");
  });

  test("a log is one line per commit, with what it was narrowed by", () => {
    const shown = describeTool(
      tool({
        name: "gitLog",
        arguments: '{"path":"src","query":"fix"}',
        result: {
          path: "src",
          commits: [{ commit: "abc12345", date: "2026-09-01", author: "Ann", summary: "fix it", files: 2 }],
          truncated: true,
        },
      }),
    );
    expect(shown).toMatchObject({ name: "Log", arg: 'src "fix"', meta: "1+ commits", detail: "abc12345  2026-09-01  Ann  fix it" });
    const whole = describeTool(tool({ name: "gitLog", arguments: "{}", result: { path: ".", commits: [], truncated: false } }));
    expect(whole).toMatchObject({ arg: "", meta: "0 commits", detail: "" });
  });

  test("blame is one line per run of lines, not JSON", () => {
    const shown = describeTool(
      tool({
        name: "gitBlame",
        arguments: '{"path":"a.rs"}',
        result: {
          path: "a.rs",
          hunks: [{ startLine: 3, lineCount: 2, commit: "abc1234", author: "Ann", date: "2026-09-01", summary: "fix" }],
          truncated: true,
        },
      }),
    );
    expect(shown).toMatchObject({ arg: "a.rs", meta: "1+ hunks", detail: "3-4  abc1234  2026-09-01  Ann  fix" });
  });

  test("a delete draws a file as its diff and a folder as its path", () => {
    const file = describeTool(
      tool({ name: "delete", arguments: '{"path":"a.rs"}', result: { path: "a.rs", diff: { linesAdded: 0, linesRemoved: 2, unifiedDiff: "-a\n-b\n" } } }),
    );
    expect(file).toMatchObject({ name: "Delete", arg: "a.rs", meta: "+0 -2", diff: true });
    const folder = describeTool(tool({ name: "delete", arguments: '{"path":"build","recursive":true}', result: { path: "build", files: 4, listed: [] } }));
    expect(folder).toMatchObject({ name: "Delete", arg: "build", detail: "" });
    expect(folder.diff).toBeUndefined();
  });

  test("a folder made or removed shows its path and nothing to open", () => {
    const shown = describeTool(tool({ name: "createDirectory", arguments: '{"path":"src/new"}', result: { path: "src/new" } }));
    expect(shown).toMatchObject({ name: "Mkdir", arg: "src/new", detail: "" });
  });

  test("a directory diff counts its files and draws each under a header", () => {
    const shown = describeTool(
      tool({
        name: "gitDiff",
        arguments: '{"path":"src"}',
        result: {
          path: "src",
          label: "index → working tree",
          truncated: false,
          files: [
            { path: "src/a.rs", isBinary: false, diff: { linesAdded: 1, linesRemoved: 1, unifiedDiff: "@@ -1 +1 @@\n-a\n+b\n" } },
            { path: "src/logo.png", isBinary: true, diff: { linesAdded: 0, linesRemoved: 0, unifiedDiff: "" } },
            { path: "src/c.rs", isBinary: false, diff: { linesAdded: 2, linesRemoved: 0, unifiedDiff: "@@ -0,0 +1,2 @@\n+x\n+y\n" } },
          ],
        },
      }),
    );
    expect(shown).toMatchObject({ name: "Diff", arg: "src", meta: "3 files +3 -1", diff: true });
    expect(shown.detail).toBe("--- a/src/a.rs\n+++ b/src/a.rs\n@@ -1 +1 @@\n-a\n+b\n--- a/src/c.rs\n+++ b/src/c.rs\n@@ -0,0 +1,2 @@\n+x\n+y\n");
  });

  test("a command's description is its note, in every shape the row takes", () => {
    const described = (args: string, over: Partial<Extract<Block, { kind: "tool" }>> = {}) =>
      describeTool(tool({ name: "runCommand", arguments: args, ...over })).note;
    const finished = { result: { stdout: "", stderr: "", exitCode: 0, timedOut: false } };
    expect(described('{"command":"python fix.py --apply","description":"Rewrites imports in place"}', finished)).toBe("Rewrites imports in place");
    expect(described('{"command":"npm run dev","background":true,"description":"Dev server"}')).toBe("Dev server");
    expect(
      described('{"command":"cargo test","description":"The whole suite"}', {
        result: { result: "commandMoved", id: 4, command: "cargo test", cwd: ".", state: { state: "running" }, afterMs: 120000 },
      }),
    ).toBe("The whole suite");
    // Nothing said, or an empty string: no note under the row.
    expect(described('{"command":"make"}', finished)).toBeUndefined();
    expect(described('{"command":"make","description":null}', finished)).toBeUndefined();
    expect(described('{"command":"make","description":""}', finished)).toBeUndefined();
  });

  test("a command says how long it took next to how it ended", () => {
    const ran = (durationMs: number) =>
      describeTool(tool({ name: "runCommand", arguments: '{"command":"make"}', result: { stdout: "", stderr: "", exitCode: 0, timedOut: false, durationMs } })).meta;
    expect(ran(2345)).toBe("exit 0 · 2.3 s");
    expect(ran(40)).toBe("exit 0 · 40 ms");
    expect(ran(0)).toBe("exit 0");
  });

  test("a command shows its exit code", () => {
    const shown = describeTool(
      tool({
        name: "runCommand",
        arguments: '{"command":"./gradlew test"}',
        result: { stdout: "BUILD SUCCESSFUL\n", stderr: "", exitCode: 0, timedOut: false },
      }),
    );

    expect(shown).toMatchObject({ name: "Bash", arg: "./gradlew test", meta: "exit 0" });
    expect(shown.detail).toContain("BUILD SUCCESSFUL");
  });

  /// A killed command has no exit code at all, and "exit 0" would read as
  /// success.
  test("a command killed by its timeout says that instead", () => {
    const shown = describeTool(
      tool({
        name: "runCommand",
        arguments: '{"command":"sleep 300"}',
        result: { stdout: "", stderr: "", exitCode: null, timedOut: true },
      }),
    );

    expect(shown.meta).toBe("timed out");
  });

  test("a command killed by Stop says that", () => {
    const shown = describeTool(
      tool({
        name: "runCommand",
        arguments: '{"command":"gradle build"}',
        result: { stdout: "", stderr: "", exitCode: null, timedOut: false, stopped: true },
      }),
    );

    expect(shown.meta).toBe("stopped");
  });

  test("a running command shows what has streamed so far", () => {
    const shown = describeTool(
      tool({
        name: "runCommand",
        arguments: '{"command":"cargo test"}',
        status: "running",
        result: undefined,
        output: "Compiling…\n",
      }),
    );

    expect(shown.detail).toBe("Compiling…\n");
    expect(shown.meta).toBeUndefined();
  });

  test("a failed call shows the same message the model was given", () => {
    const shown = describeTool(
      tool({
        name: "writeFile",
        arguments: '{"path":"a.rs"}',
        status: "failed",
        error: "Error: read a.rs before writing to it",
      }),
    );

    expect(shown.meta).toBe("failed");
    expect(shown.detail).toContain("before writing");
  });

  test("a move names both ends", () => {
    const shown = describeTool(
      tool({ name: "move", arguments: '{"path":"old.rs","newPath":"new.rs"}' }),
    );
    expect(shown.arg).toBe("old.rs → new.rs");
  });
});

describe("a connected server's tool", () => {
  test("is named by its server and tool, and shows the text it answered", () => {
    const shown = describeTool(
      tool({ name: "mcp__tracker__find_issues", arguments: '{"query":"crash"}', result: { result: "mcp", text: "2 issues" } }),
    );
    expect(shown).toMatchObject({ name: "tracker · find_issues", arg: '{"query":"crash"}', detail: "2 issues" });
  });

  test("a failure says so under the same name", () => {
    const shown = describeTool(tool({ name: "mcp__tracker__find", error: "the tool reported an error: no access" }));
    expect(shown).toMatchObject({ name: "tracker · find", meta: "failed" });
  });
});

describe("the Kubernetes role's reads", () => {
  test("show what they read, where, the backend's summary and its text", () => {
    const shown = describeTool(
      tool({
        name: "kubeLogs",
        arguments: '{"kind":"Deployment","name":"api","namespace":"orders","grep":"error"}',
        result: { result: "kube", text: "Logs of Deployment/api: 2 pods", summary: "12 lines · 2 pods" },
      }),
    );
    expect(shown).toEqual({
      name: "Logs",
      arg: "Deployment api -n orders",
      meta: "12 lines · 2 pods",
      detail: "Logs of Deployment/api: 2 pods",
    });
    expect(describeTool(tool({ name: "kubeList", arguments: '{"kind":"pods","labelSelector":"app=api"}' })).arg).toBe(
      "pods app=api",
    );
    expect(describeRun([tool({ name: "kubeGet" }), tool({ name: "kubeGet" }), tool({ name: "kubeEvents" })])).toBe(
      "Read 2 objects, read events",
    );
    expect(describeTool(tool({ name: "kubeScale", arguments: '{"kind":"Deployment","name":"api","replicas":0}' }))).toMatchObject({
      name: "Scale",
      arg: "Deployment api → 0",
    });
    expect(describeTool(tool({ name: "kubeSuspend", arguments: '{"kind":"CronJob","name":"report","suspend":true}' }))).toMatchObject({
      name: "Suspend",
      arg: "CronJob report → suspended",
    });
    expect(describeTool(tool({ name: "kubeSuspend", arguments: '{"kind":"Job","name":"report","suspend":false}' })).arg).toBe("Job report → active");
    expect(describeTool(tool({ name: "kubeRolloutUndo", arguments: '{"kind":"Deployment","name":"api","toRevision":3}' }))).toMatchObject({
      name: "Roll back",
      arg: "Deployment api → revision 3",
    });
    expect(describeTool(tool({ name: "kubeRolloutRestart", arguments: '{"kind":"Deployment","name":"api"}' }))).toMatchObject({
      name: "Restart",
      arg: "Deployment api",
    });
    const manifest = "apiVersion: v1\nkind: ConfigMap\nmetadata: {name: flags}\n---\napiVersion: apps/v1\nkind: Deployment\nmetadata: {name: api}\n";
    expect(describeTool(tool({ name: "kubeApply", arguments: JSON.stringify({ manifest }) }))).toMatchObject({
      name: "Apply",
      arg: "ConfigMap, Deployment",
    });
    expect(describeTool(tool({ name: "kubeDelete", arguments: '{"kind":"ConfigMap","name":"flags"}' }))).toMatchObject({
      name: "Delete object",
      arg: "ConfigMap flags",
    });
    expect(describeTool(tool({ name: "kubeUndo", arguments: '{"changeId":"kc-1a2b3c4d"}' }))).toMatchObject({ name: "Undo", arg: "kc-1a2b3c4d" });
    const diagnosed = describeTool(
      tool({ name: "kubeDiagnose", arguments: '{"kind":"Deployment","name":"api"}', result: { result: "kube", text: "…", summary: "2 pods, 1 with problems" } }),
    );
    expect(diagnosed).toMatchObject({ name: "Diagnose", arg: "Deployment api", meta: "2 pods, 1 with problems" });
    const waited = describeTool(tool({ name: "kubeWaitRollout", arguments: '{"kind":"Deployment","name":"api"}', result: { result: "kube", text: "…", summary: "stuck" } }));
    expect(waited).toMatchObject({ name: "Wait for rollout", arg: "Deployment api", meta: "stuck" });
    const probed = describeTool(
      tool({ name: "kubeProbe", arguments: '{"kind":"Deployment","name":"api","target":"db:5432"}', result: { result: "kube", text: "…", summary: "refused" } }),
    );
    expect(probed).toMatchObject({ name: "Probe", arg: "Deployment api → db:5432", meta: "refused" });
    const read = describeTool(tool({ name: "kubeRunbook", arguments: '{"name":"oom-killed"}', result: { result: "note", text: "…", summary: "built in" } }));
    expect(read).toMatchObject({ name: "Runbook", arg: "oom-killed", meta: "built in" });
    const guide = describeTool(tool({ name: "styleGuide", arguments: '{"name":"landing"}', result: { result: "note", text: "…", summary: "the user's" } }));
    expect(guide).toMatchObject({ name: "Style guide", arg: "landing", meta: "the user's", detail: "…" });
  });
});

describe("arguments that are not finished yet", () => {
  /// The normal case while the model is still writing the call: the row has to
  /// draw something rather than throw.
  test("half-written JSON draws an empty argument, not an exception", () => {
    const shown = describeTool(tool({ name: "writeFile", arguments: '{"path":"a.r', status: "running" }));
    expect(shown.name).toBe("Write");
    expect(shown.arg).toBe("");
  });

  test("a tool this build has never heard of is shown by its own name", () => {
    const shown = describeTool(tool({ name: "summonDragon", arguments: "{}" }));
    expect(shown.name).toBe("summonDragon");
  });
});

describe("a run of calls in one line", () => {
  test("counts each kind in the order it first happened", () => {
    const run = [
      tool({ name: "readFile" }),
      tool({ name: "grep" }),
      tool({ name: "readFile" }),
      tool({ name: "runCommand" }),
    ];
    expect(describeRun(run)).toBe("Read 2 files, searched for a match, ran a command");
  });

  // Two names for one tool: `deleteFile` and `deleteDirectory` are what older
  // chats saved, and they answer with the same verb and phrase as the new name.
  test("an old name answers as the tool it is", () => {
    expect(describeRun([tool({ name: "deleteFile" }), tool({ name: "delete" })])).toBe("Deleted 2 entries");
    expect(describeRun([tool({ name: "deleteDirectory" })])).toBe("Deleted an entry");
    expect(describeActive(tool({ name: "deleteFile", arguments: '{"path":"a.rs"}' }))).toBe("Deleting a.rs");
  });

  test("a tool without a phrase is counted under its own name", () => {
    expect(describeRun([tool({ name: "mcp__jira__search" }), tool({ name: "mcp__jira__search" })])).toBe(
      "Jira · search ×2",
    );
  });

  /// `fileEdit` is what the Agent sees while the model writes the call, and
  /// `fileChange` the name older chats and refusals carry; the backend unfolds
  /// either into editFile/writeFile/delete/move before it runs, so one neutral
  /// line is enough here, whatever operation it carries.
  test("a fileEdit reads as one line — editing the path", () => {
    for (const wrapper of ["fileEdit", "fileChange"]) {
      const edit = tool({
        name: wrapper,
        arguments: '{"path":"src/a.ts","edits":[{"old":"a","new":"b"}]}',
        result: { result: "fileEdited", path: "src/a.ts", diff: { linesAdded: 2, linesRemoved: 1, unifiedDiff: "-a\n+b" } },
      });
      expect(describeTool(edit)).toMatchObject({ name: "Change", arg: "src/a.ts", meta: "+2 -1", detail: "-a\n+b", diff: true });
      expect(describeActive(edit)).toBe("Editing src/a.ts");
      expect(diffStatOf(edit)).toEqual({ added: 2, removed: 1 });

      const move = tool({ name: wrapper, arguments: '{"path":"a.ts","op":"move","newPath":"b.ts"}', result: { result: "moved", from: "a.ts", to: "b.ts" } });
      expect(describeTool(move)).toMatchObject({ name: "Change", arg: "a.ts → b.ts", meta: undefined, detail: "" });
      expect(describeActive(move)).toBe("Editing a.ts → b.ts");

      // Half-written arguments draw the same neutral line, with no op parsing.
      const streaming = describeTool(tool({ name: wrapper, arguments: '{"op":"write","path":"a.t', status: "running" }));
      expect(streaming).toMatchObject({ name: "Change", arg: "" });
      expect(describeRun([edit, edit])).toBe("Changed 2 files");
    }
  });

  /// A `callTool` reaches the transcript as the tool it named, except in a
  /// refusal and in a history that kept the wrapper as written: that row says
  /// which tool it tried to call.
  test("a callTool that never unfolded names the tool it wrapped", () => {
    const refused = tool({ name: "callTool", arguments: '{"name":"writePlan","arguments":{"plan":"p"}}', error: "no tool called writePlan" });
    expect(describeTool(refused)).toEqual({ name: "Tool call", arg: "writePlan", meta: "failed", detail: "no tool called writePlan" });

    const running = tool({ name: "callTool", arguments: '{"name":"writePlan"}', status: "running" });
    expect(describeActive(running)).toBe("Calling writePlan");
    expect(describeTool(tool({ name: "callTool", arguments: "not json" })).arg).toBe("");
    expect(describeRun([refused, refused])).toBe("Tool call ×2");
  });
});

describe("a call under way, in words", () => {
  test("says what it is doing to what", () => {
    expect(describeActive(tool({ name: "readFile", arguments: '{"path":"a.rs"}' }))).toBe("Reading a.rs");
    expect(describeActive(tool({ name: "runCommand", arguments: '{"command":"cargo test"}' }))).toMatch(/^Running cargo test/);
  });

  test("a command described by the line's own words shows them, not the command", () => {
    const described = tool({ name: "runCommand", arguments: '{"command":"bun test","description":"Run the frontend tests"}' });
    expect(describeActive(described)).toBe("Run the frontend tests");
    // Background and moved-to-background are the same call, said the same way.
    const background = tool({ name: "runCommand", arguments: '{"command":"bun run tauri dev","description":"Start the dev server","background":true}' });
    expect(describeActive(background)).toBe("Start the dev server");
    // An empty description is none: the command line stays.
    expect(describeActive(tool({ name: "runCommand", arguments: '{"command":"cargo test","description":""}' }))).toMatch(/^Running cargo test/);
  });
});

describe("collapseRedraws", () => {
  test("a carriage return writes over the line, as a terminal would", () => {
    expect(collapseRedraws("\rleft: 60 s\rleft: 59 s\rleft:  9 s")).toBe("left:  9 s");
    expect(collapseRedraws("50% done\r75%")).toBe("75% done");
    expect(collapseRedraws("step 1\n42%\r")).toBe("step 1\n42%");
    expect(collapseRedraws("a\r\nb\r\n")).toBe("a\nb\n");
    expect(collapseRedraws("plain")).toBe("plain");
  });

  test("a running command's live output shows the last redraw", () => {
    const running = tool({ name: "runCommand", arguments: '{"command":"timer"}', status: "running", output: "go\n\rleft: 60\rleft: 59" });
    expect(describeTool(running).detail).toBe("go\nleft: 59");
  });
});


describe("unsuccessful attempts in the chat summary", () => {
  const command = (result: object) => unsuccessfulAttempt(tool({ name: "runCommand", result }));
  test("counts a failed tool or command once, including a timeout", () => {
    expect(unsuccessfulAttempt(tool({ status: "failed" }))).toBe(true);
    expect(command({ exitCode: 1 })).toBe(true);
    expect(command({ timedOut: true, exitCode: null })).toBe(true);
  });

  test("does not count stops, background work or an absent exit code", () => {
    expect(command({ exitCode: 0 })).toBe(false);
    expect(command({ stopped: true, exitCode: 130 })).toBe(false);
    expect(command({ result: "commandMoved", id: 2 })).toBe(false);
    expect(command({ exitCode: null })).toBe(false);
    expect(unsuccessfulAttempt(tool({ name: "runCommand", status: "running" }))).toBe(false);
    expect(unsuccessfulAttempt(tool({ result: { exitCode: 1 } }))).toBe(false);
  });
});

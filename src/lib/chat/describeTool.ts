import type { Block } from "../chatTurnReducer";
import { t, type MessageKey, type PluralBase } from "../ui/i18n";
import { type AgentTokens, briefTitle, tokensSpent } from "../agents/agents";
import { type ProcessState, processStatus } from "../agents/processes";

// One tool call, as a row in the transcript: what it did, to what, and the
// body you get when you expand it.
//
// Rendering, not logic — which is why it lives on this side. The backend sends
// the call's raw arguments and its typed result; turning `{"path":"a.rs",
// "startLine":119}` into `a.rs · lines 119-124` is a question about what reads
// well in a list, and the answer changes without the protocol changing.
//
// Everything here is defensive: arguments arrive a character at a time while
// the model is still writing them, so half of them are not valid JSON yet.

export type ToolDisplay = {
  /** Short label, as the prototype spells it: Read, Grep, Edit, Bash. */
  name: string;
  /** What it acted on — the path, the pattern, the command line. */
  arg: string;
  originalCommand?: string;
  /** The secondary fact: a line range, a match count, a diff size, an exit code. */
  meta?: string;
  /** The model's own few words about the call, under the row — runCommand's description. */
  note?: string;
  /** The expandable body. Empty means there is nothing to expand. */
  detail: string;
  /** `detail` is a unified diff, to be drawn as one rather than as text. */
  diff?: boolean;
  /** A background process this call started: the row opens it in the Terminal tab. */
  process?: number;
  /** The helper run an `explore` call was: the open row offers it in the Agents tab. */
  agent?: AgentFocus;
};

/** A helper run to show in the sheet over the chat. The task as well as the number:
 * numbers start again when the app does, and an old chat's #3 is not today's. */
export type AgentFocus = { id: number; task: string };

/** How many characters of a produced record's value its card shows. */
const VALUE_HEAD = 40;

export const LABELS: Record<string, MessageKey> = {
  readFile: "ui.tool.readFile",
  grep: "ui.tool.grep",
  listFiles: "ui.tool.listFiles",
  writeFile: "ui.tool.writeFile",
  editFile: "ui.tool.editFile",
  createDirectory: "ui.tool.createDirectory",
  delete: "ui.tool.delete",
  move: "ui.tool.move",
  fileEdit: "ui.tool.fileEdit",
  // Names older chats saved, drawn as they were.
  deleteFile: "ui.tool.deleteFile",
  deleteDirectory: "ui.tool.deleteDirectory",
  fileChange: "ui.tool.fileChange",
  todo: "ui.tool.todo",
  gitStatus: "ui.tool.gitStatus",
  gitDiff: "ui.tool.gitDiff",
  gitBlame: "ui.tool.gitBlame",
  gitLog: "ui.tool.gitLog",
  runCommand: "ui.tool.runCommand",
  semanticSearch: "ui.tool.semanticSearch",
  skill: "ui.tool.skill",
  writePlan: "ui.tool.writePlan",
  readOutput: "ui.tool.readOutput",
  stopProcess: "ui.tool.stopProcess",
  readTerminal: "ui.tool.readTerminal",
  runInTerminal: "ui.tool.runInTerminal",
  reportFinding: "ui.tool.reportFinding",
  offer: "ui.tool.offer",
  review: "ui.tool.review",
  explore: "ui.tool.explore",
  remember: "ui.tool.remember",
  kubeList: "ui.tool.kubeList",
  kubeGet: "ui.tool.kubeGet",
  kubeEvents: "ui.tool.kubeEvents",
  kubeLogs: "ui.tool.kubeLogs",
  kubeTop: "ui.tool.kubeTop",
  kubeFieldHistory: "ui.tool.kubeFieldHistory",
  kubeDiagnose: "ui.tool.kubeDiagnose",
  kubeWaitRollout: "ui.tool.kubeWaitRollout",
  kubeProbe: "ui.tool.kubeProbe",
  kubeRunbook: "ui.tool.kubeRunbook",
  styleGuide: "ui.tool.styleGuide",
  kubeScale: "ui.tool.kubeScale",
  kubeUndo: "ui.tool.kubeUndo",
  kubeSuspend: "ui.tool.kubeSuspend",
  kubeRolloutRestart: "ui.tool.kubeRolloutRestart",
  kubeRolloutUndo: "ui.tool.kubeRolloutUndo",
  kubeApply: "ui.tool.kubeApply",
  kubeDelete: "ui.tool.kubeDelete",
  webSearch: "ui.tool.webSearch",
  webFetch: "ui.tool.webFetch",
  deepseekSearch: "ui.tool.deepseekSearch",
  deepseekFetch: "ui.tool.deepseekFetch",
  board: "ui.tool.board",
  mongo: "ui.tool.mongo",
  kafka: "ui.tool.kafka",
  kafkaProduce: "ui.tool.kafkaProduce",
  httpEnvironment: "ui.tool.httpEnvironment",
  httpSend: "ui.tool.httpSend",
  httpReadRequest: "ui.tool.httpReadRequest",
  httpSaveRequest: "ui.tool.httpSaveRequest",
  httpDraftScript: "ui.tool.httpDraftScript",
  pullRequestStatus: "ui.tool.pullRequestStatus",
  pullRequestCreate: "ui.tool.pullRequestCreate",
  present: "ui.tool.present",
  toolSearch: "ui.tool.toolSearch",
  // The wrapper itself: a row reaches the transcript as the inner tool it
  // named, except a refusal and a history that kept the wrapper as written.
  callTool: "ui.tool.callTool",
};

/** `mcp__<server>__<tool>` as `server · tool`; `null` for any other name. */
export function mcpParts(wireName: string): { server: string; tool: string } | null {
  if (!wireName.startsWith("mcp__")) return null;
  const rest = wireName.slice("mcp__".length);
  const cut = rest.indexOf("__");
  return cut < 0 ? { server: rest, tool: "" } : { server: rest.slice(0, cut), tool: rest.slice(cut + 2) };
}

/** A tool this build does not know is shown by its wire name rather than hidden. */
export const toolLabel = (wireName: string) => {
  const mcp = mcpParts(wireName);
  if (mcp) return `${mcp.server} · ${mcp.tool}`;
  const key = LABELS[wireName];
  return key ? t(key) : wireName;
};

type Json = Record<string, unknown>;

const asObject = (value: unknown): Json => (value && typeof value === "object" ? (value as Json) : {});

/** Partial JSON is the normal case while a call is still being written. */
function parseArguments(raw: string): Json {
  try {
    return asObject(JSON.parse(raw));
  } catch {
    return {};
  }
}

const str = (value: unknown) => (typeof value === "string" ? value : undefined);
const num = (value: unknown) => (typeof value === "number" ? value : undefined);

/**
 * Output as a terminal would leave it: a carriage return goes back to the
 * start of the line and what follows writes over it — a countdown shows its
 * last value. The backend does the same to what it settles
 * (`domain::chat::command_exec::collapse_redraws`); this is for the live stream.
 */
export function collapseRedraws(text: string): string {
  if (!text.includes("\r")) return text;
  return text
    .split("\n")
    .map((line) =>
      line.split("\r").reduce((shown, part) => [...part].concat([...shown].slice([...part].length)).join(""), ""),
    )
    .join("\n");
}

export function describeTool(block: Extract<Block, { kind: "tool" }>): ToolDisplay {
  const args = parseArguments(block.arguments);
  const result = asObject(block.result);
  const name = toolLabel(block.name);

  if (block.error) {
    return { name, arg: primaryArgument(block.name, args), meta: t("ui.tool.failed"), detail: block.error };
  }

  // A connected server's tool. Its arguments are shown whole: nothing here
  // knows which of a foreign tool's fields matters, and the approval card
  // shows this line — agreeing to a call must not mean agreeing blind.
  if (mcpParts(block.name)) {
    return { name, arg: Object.keys(args).length ? JSON.stringify(args) : "", detail: str(result.text) ?? "" };
  }

  // The Kubernetes role's reads, and a style guide the Prototype role reads:
  // what they read, and the backend's own text for it — a table, YAML, a log,
  // a note — shaped there for the model.
  if ((block.name.startsWith("kube") || block.name === "styleGuide") && block.name in LABELS) {
    const replicas = num(args.replicas);
    // What the change sets, where its arguments say: replicas, a revision, on or off.
    const revision = num(args.toRevision);
    const to =
      replicas !== undefined
        ? `→ ${replicas}`
        : revision !== undefined
          ? `→ revision ${revision}`
          : typeof args.suspend === "boolean"
            ? `→ ${args.suspend ? t("ui.tool.suspended") : t("ui.tool.active_state")}`
            : str(args.target)
              ? `→ ${str(args.target)}`
              : null;
    // A manifest is named by the kinds in it: `Deployment, Service`.
    const kinds = [...(str(args.manifest) ?? "").matchAll(/^kind:\s*(\S+)/gm)].map((found) => found[1]).join(", ");
    const target = [str(args.kind) ?? kinds, str(args.name) ?? str(args.pod) ?? str(args.labelSelector) ?? str(args.changeId), to]
      .filter(Boolean)
      .join(" ");
    const namespace = str(args.namespace);
    return {
      name,
      arg: namespace ? `${target} -n ${namespace}` : target,
      meta: str(result.summary),
      detail: str(result.text) ?? "",
    };
  }

  // A folder's `delete` has no diff: drawn as `deleteDirectory` was.
  if (block.name === "delete" && block.result !== undefined && result.diff === undefined) {
    return { name, arg: str(args.path) ?? "", detail: "" };
  }

  switch (block.name) {
    case "readFile": {
      // Several files: named in the row, each under its own header when opened.
      const paths = [str(args.path), ...(Array.isArray(args.paths) ? args.paths.map(str) : [str(args.paths)])].filter(
        (path): path is string => !!path,
      );
      if (Array.isArray(result.files) || Array.isArray(args.paths)) {
        const files = Array.isArray(result.files) ? (result.files as Json[]) : [];
        const count = files.length || paths.length;
        return {
          name,
          arg: paths.join(", "),
          meta: t("ui.tool.files", { count, mark: "" }),
          detail: files.map((f) => `==> ${str(f.path)}${f.error ? `: ${str(f.error)}` : ""} <==\n${str(f.content) ?? ""}`).join("\n"),
        };
      }
      if (Array.isArray(result.entries)) {
        const entries = result.entries as Json[];
        return {
          name,
          arg: str(args.path) ?? "",
          meta: t("ui.tool.outline", { entries: entries.length, lines: num(result.totalLines) ?? 0 }),
          detail: entries.map((e) => `${num(e.startLine)}-${num(e.endLine)}  ${str(e.name)}`).join("\n"),
        };
      }
      const from = num(result.startLine) ?? num(args.startLine);
      const to = num(result.endLine) ?? num(args.endLine);
      return {
        name,
        arg: str(args.path) ?? "",
        meta: from && to ? t("ui.tool.lines", { from, to }) : undefined,
        detail: str(result.content) ?? "",
      };
    }

    case "grep": {
      const matches = Array.isArray(result.matches) ? (result.matches as Json[]) : [];
      const files = new Set(matches.map((m) => str(m.path)).filter(Boolean));
      return {
        name,
        arg: str(args.pattern) ?? "",
        // "5 of 347" when the backend counted past the cap; "5+" for results
        // saved before it did.
        meta: matches.length
          ? args.filesOnly
            ? result.truncated
              ? t("ui.tool.of_files", { count: matches.length, total: num(result.totalFiles) ?? 0 })
              : t("ui.tool.files", { count: matches.length, mark: "" })
            : result.truncated && num(result.total)
              ? `${t("ui.tool.of_matches", { count: matches.length, total: `${num(result.total) ?? 0}${result.totalIsFloor ? "+" : ""}` })} · ${t("ui.tool.files", { count: num(result.totalFiles) ?? files.size, mark: "" })}`
              : `${t("ui.tool.matches", { count: matches.length, mark: result.truncated ? "+" : "" })} · ${t("ui.tool.files", { count: files.size, mark: "" })}`
          : undefined,
        detail: grepDetail(matches),
      };
    }

    case "semanticSearch": {
      const matches = Array.isArray(result.matches) ? (result.matches as Json[]) : [];
      const meta = asObject(result.meta);
      const lines = matches.map((m) => {
        const name = str(m.name);
        return `${str(m.path)}:${num(m.startLine)}-${num(m.endLine)}${name ? `  ${name}` : ""}`;
      });
      // The hint is what the model was told to do next; the reader should see it too.
      const hint = str(meta.hint);
      // The other wordings searched with it: without them the matches can
      // look unrelated to the one query shown.
      const also = (Array.isArray(args.queries) ? args.queries : []).filter((q): q is string => typeof q === "string");
      return {
        name,
        arg: str(args.query) ?? "",
        meta: block.result === undefined ? undefined : t("ui.tool.matches", { count: matches.length, mark: "" }),
        detail: [...also.map((q) => `also: ${q}`), ...(also.length ? [""] : []), ...lines, ...(hint ? ["", hint] : [])].join("\n"),
      };
    }

    // The pages as the model got them: title, address, the passages.
    case "webSearch":
    case "deepseekSearch": {
      const hits = Array.isArray(result.hits) ? (result.hits as Json[]) : [];
      return {
        name,
        arg: str(args.query) ?? "",
        meta: block.result === undefined ? undefined : t("ui.tool.pages", { count: hits.length }),
        detail: hits.map((h, i) => `[${i + 1}] ${str(h.title) ?? ""}\n${str(h.url) ?? ""}\n${str(h.content) ?? ""}`).join("\n\n"),
      };
    }

    // The page as the model got it: where it ended up, and its text.
    case "webFetch":
    case "deepseekFetch": {
      const page = asObject(result.page);
      const cut = page.truncated === true;
      return {
        name,
        arg: str(args.url) ?? "",
        meta: block.result === undefined ? undefined : cut ? t("ui.tool.part_of_page") : undefined,
        detail: page.url === undefined ? "" : `${str(page.title) ?? ""}\n${str(page.url) ?? ""}\n\n${str(page.content) ?? ""}`,
      };
    }

    // The card the call was about; the board itself is on its page.
    case "board": {
      const cards = Array.isArray(result.cards) ? result.cards.length : undefined;
      const op = str(args.op);
      return {
        name,
        arg:
          op === "add"
            ? (str(args.title) ?? "")
            : op === "move"
              ? `${str(args.id) ?? ""} → ${str(args.column) ?? ""}`
              : op === "edit"
                ? `${str(args.id) ?? ""} ${str(args.title) ?? ""}`.trim()
                : t("ui.tool.list"),
        meta: cards === undefined ? undefined : t("ui.tool.cards", { count: cards }),
        detail: [str(args.note), str(args.due) && `due ${str(args.due)}`].filter(Boolean).join("\n"),
      };
    }

    // The environment described: its name, and how many requests it has.
    case "httpEnvironment":
      return { name, arg: str(args.environment)?.trim() || "the environment", meta: str(result.summary), detail: str(result.text) ?? "" };

    // `POST /orders/2 from r1 on Stage`: what the call changed, and the saved request it went from.
    case "httpSend": {
      const method = str(args.method)?.trim().toUpperCase();
      const query = str(args.query)?.trim().replace(/^\?/, "");
      const changed = [method, (str(args.path)?.trim() ?? "") + (query ? `?${query}` : "")].filter(Boolean).join(" ");
      const environment = str(args.environment);
      const from = str(args.request)?.trim() ?? "";
      return {
        name,
        arg: [changed && `${changed} from`, from, environment && `on ${environment}`].filter(Boolean).join(" "),
        meta: str(result.summary),
        detail: str(result.text) ?? "",
      };
    }

    // A saved request read: where it is once read (`Shop / Orders / Get one`), its id until then.
    case "httpReadRequest": {
      const environment = str(args.environment);
      return {
        name,
        arg: [str(result.summary) ?? str(args.request)?.trim() ?? "", environment && `in ${environment}`].filter(Boolean).join(" "),
        detail: str(result.text) ?? "",
      };
    }

    // A case kept: its name and where it went once saved, its name and the request it starts from until then.
    case "httpSaveRequest": {
      const named = str(args.name)?.trim() ?? "";
      const from = str(args.from)?.trim();
      return {
        name,
        arg: [named && `"${named}"`, str(result.summary) ? `in ${str(result.summary)}` : from && `from ${from}`].filter(Boolean).join(" "),
        detail: str(result.text) ?? "",
      };
    }

    // A script drafted: its kind and request, and how its tests went once run.
    case "httpDraftScript": {
      const kind = str(args.listen) === "prerequest" ? "pre-request" : "post-response";
      return {
        name,
        arg: [kind, `for ${str(args.request)?.trim() ?? ""}`].join(" "),
        meta: str(result.summary),
        detail: str(result.text) ?? str(args.code) ?? "",
      };
    }

    // What was read, and where: `find shop.orders on Local { paid: true }`.
    case "mongo": {
      const collection = [str(args.database), str(args.collection)].filter(Boolean).join(".");
      const where = [collection, str(args.connection) && `on ${str(args.connection)}`, str(args.name) && `"${str(args.name)}"`].filter(Boolean).join(" ");
      return {
        name,
        arg: [str(args.op) ?? "collections", where, str(args.filter) ?? str(args.pipeline)].filter(Boolean).join(" "),
        meta: str(result.summary),
        detail: str(result.text) ?? "",
      };
    }

    // A topic found or read: `read orders on Local key "user-1"`.
    case "kafka": {
      const topic = str(args.topic) ?? str(args.name);
      const where = [topic, str(args.id) && `#${str(args.id)}`, str(args.connection) && `on ${str(args.connection)}`, str(args.key) && `key "${str(args.key)}"`].filter(Boolean).join(" ");
      return {
        name,
        arg: [str(args.op) ?? "topic", where, num(args.from) !== undefined && `from ${num(args.from)}`].filter(Boolean).join(" "),
        meta: str(result.summary),
        detail: str(result.text) ?? "",
      };
    }

    // One record sent into a topic: `orders on Local partition 1 key "user-1" · 12 B: hello`
    // — the card a send asks on names the value by its size and its beginning.
    case "kafkaProduce": {
      const value = str(args.value) ?? "";
      const chars = Array.from(value);
      const head = chars.slice(0, VALUE_HEAD).join("");
      const where = [
        str(args.topic),
        str(args.connection) && `on ${str(args.connection)}`,
        num(args.partition) !== undefined && `partition ${num(args.partition)}`,
        str(args.key) && `key "${str(args.key)}"`,
      ]
        .filter(Boolean)
        .join(" ");
      return {
        name,
        arg: [where, `${new TextEncoder().encode(value).length} B: ${head}${chars.length > VALUE_HEAD ? "…" : ""}`].filter(Boolean).join(" · "),
        meta: str(result.summary),
        detail: str(result.text) ?? "",
      };
    }

    // Which branch, and what the server said of it: `feature/x · #153 blocked`.
    case "pullRequestStatus":
      return {
        name,
        arg: str(args.branch)?.trim() || t("ui.tool.current_branch"),
        meta: str(result.summary),
        detail: str(result.text) ?? "",
      };

    // The title asked for; once made, its number and where it went.
    case "pullRequestCreate": {
      const id = num(result.id);
      return {
        name,
        arg: str(result.title) ?? str(args.title) ?? "",
        meta:
          id === undefined
            ? args.draft === true
              ? t("ui.tool.draft")
              : undefined
            : `#${id}${result.draft === true ? ` · ${t("ui.tool.draft")}` : ""}`,
        detail: [str(result.from) && str(result.to) && `${str(result.from)} → ${str(result.to)}`, str(result.url)].filter(Boolean).join("\n"),
      };
    }

    // A page put in front of the user: its name, and the version kept.
    case "present": {
      const version = num(result.version);
      return {
        name,
        arg: str(result.title) ?? str(args.title) ?? "",
        meta: version === undefined ? undefined : t("ui.tool.version", { version }),
        detail: str(result.path) ?? str(args.path) ?? "",
      };
    }

    // Which MCP tools were declared from here on, by their server's name for them.
    case "toolSearch": {
      const tools = Array.isArray(result.tools) ? (result.tools as Json[]) : [];
      return {
        name,
        arg: str(args.query) ?? "",
        meta: block.result === undefined ? undefined : t("ui.tool.tools", { count: tools.length }),
        detail: tools.map((t) => `${toolLabel(str(t.name) ?? "")} — ${str(t.description) ?? ""}`).join("\n"),
      };
    }

    case "listFiles": {
      const entries = Array.isArray(result.entries) ? (result.entries as Json[]) : [];
      return {
        name,
        arg: str(args.path) ?? ".",
        meta:
          entries.length
            ? t("ui.tool.entries", { count: entries.length, mark: result.truncated ? "+" : "" })
            : undefined,
        detail: entries.map((e) => str(e.path) ?? "").join("\n"),
      };
    }

    case "delete":
    case "writeFile":
    case "editFile":
    case "deleteFile":
    // The wrapper around those four while the model is still writing the
    // call, and in a refusal: one line, whatever operation it carries — before
    // execution the backend unfolds it and the row reads as the tool it is.
    case "fileEdit":
    // Older chats and refusals carry the name it had before the rename.
    case "fileChange": {
      const diff = asObject(result.diff);
      const added = num(diff.linesAdded);
      const removed = num(diff.linesRemoved);
      return {
        name,
        arg: [str(args.path), str(args.newPath)].filter(Boolean).join(" → "),
        meta: added === undefined ? undefined : `+${added} -${removed ?? 0}`,
        detail: str(diff.unifiedDiff) ?? "",
        diff: true,
      };
    }

    case "gitDiff": {
      // A directory: every changed file, each under its own header.
      if (Array.isArray(result.files)) {
        const files = result.files as Json[];
        const added = files.reduce((n, f) => n + (num(asObject(f.diff).linesAdded) ?? 0), 0);
        const removed = files.reduce((n, f) => n + (num(asObject(f.diff).linesRemoved) ?? 0), 0);
        return {
          name,
          arg: str(args.path) ?? str(result.path) ?? "",
          meta: `${t("ui.tool.files", { count: files.length, mark: result.truncated ? "+" : "" })} +${added} -${removed}`,
          detail: files
            .map((f) => [str(f.path) ?? "", str(asObject(f.diff).unifiedDiff) ?? ""] as const)
            .filter(([, unified]) => unified)
            .map(([path, unified]) => `--- a/${path}\n+++ b/${path}\n${unified}`)
            .join(""),
          diff: true,
        };
      }
      const diff = asObject(result.diff);
      const added = num(diff.linesAdded);
      return {
        name,
        arg: str(args.path) ?? str(result.path) ?? "",
        meta:
          result.isBinary === true
            ? t("ui.tool.binary")
            : added === undefined
              ? str(result.label)
              : `+${added} -${num(diff.linesRemoved) ?? 0}`,
        detail: str(diff.unifiedDiff) ?? "",
        diff: true,
      };
    }

    // `createDirectory` is no longer offered (`writeFile` makes the folders a
    // file needs); kept so older chats still read.
    case "createDirectory":
    case "deleteDirectory":
      return { name, arg: str(args.path) ?? "", detail: "" };

    case "gitStatus": {
      const groups: [string, unknown][] = [
        [t("ui.tool.git.conflicted"), result.conflicted],
        [t("ui.tool.git.staged"), result.staged],
        [t("ui.tool.git.unstaged"), result.unstaged],
      ];
      const lists = groups.map(([title, files]) => [title, Array.isArray(files) ? (files as Json[]) : []] as const);
      const changed = lists.reduce((n, [, files]) => n + files.length, 0);
      const up = (result.upstream ?? {}) as Json;
      // Only when apart: "↑0 ↓0" on every status is noise.
      const apart = Number(up.ahead) || Number(up.behind) ? ` · ↑${up.ahead} ↓${up.behind}` : "";
      return {
        name,
        arg: str(result.branch) ?? "",
        meta:
          block.result === undefined
            ? undefined
            : (changed ? t("ui.tool.changed", { count: changed, mark: result.truncated ? "+" : "" }) : t("ui.tool.clean")) +
              apart,
        detail: lists
          .filter(([, files]) => files.length)
          .map(([title, files]) => [`${title}:`, ...files.map((f) => `  ${str(f.status)} ${str(f.path)}`)].join("\n"))
          .join("\n"),
      };
    }

    case "gitLog": {
      const commits = Array.isArray(result.commits) ? (result.commits as Json[]) : [];
      return {
        name,
        arg: [str(args.path), str(args.query) && `"${str(args.query)}"`].filter(Boolean).join(" "),
        meta:
          block.result === undefined
            ? undefined
            : t("ui.tool.commits", { count: commits.length, mark: result.truncated ? "+" : "" }),
        detail: commits
          .map((c) => `${str(c.commit)}  ${str(c.date)}  ${str(c.author)}  ${str(c.summary)}`)
          .join("\n"),
      };
    }

    case "gitBlame": {
      const hunks = Array.isArray(result.hunks) ? (result.hunks as Json[]) : [];
      return {
        name,
        arg: str(args.path) ?? "",
        meta: hunks.length ? t("ui.tool.hunks", { count: hunks.length, mark: result.truncated ? "+" : "" }) : undefined,
        detail: hunks
          .map((h) => {
            const start = num(h.startLine) ?? 0;
            const last = start + Math.max(0, (num(h.lineCount) ?? 1) - 1);
            return `${start}-${last}  ${str(h.commit)}  ${str(h.date)}  ${str(h.author)}  ${str(h.summary)}`;
          })
          .join("\n"),
      };
    }

    case "move":
      return {
        name,
        arg: `${str(args.path) ?? ""} → ${str(args.newPath) ?? ""}`,
        detail: "",
      };

    case "runCommand": {
      // What the model said the line does, under the row in every shape —
      // the schema promises it beside the command in the transcript.
      const originalCommand = str(args.originalCommand);
      const note = str(args.description) || undefined;
      // Started to run on: the answer is a number, not an exit code.
      if (args.background === true) {
        const id = num(result.id);
        return {
          name,
          originalCommand,
          arg: str(args.command) ?? "",
          meta: id === undefined ? "background" : `background #${id}`,
          note,
          detail: "",
          process: id,
        };
      }
      const streamed = block.output;
      // Still running at its timeout, it went on in the background: what
      // streamed in so far is all the call saw.
      if (result.result === "commandMoved") {
        const id = num(result.id);
        return {
          name,
          originalCommand,
          arg: str(args.command) ?? "",
          meta: [id === undefined ? "background" : `moved to background #${id}`, took(num(result.afterMs))].filter(Boolean).join(" · "),
          note,
          detail: collapseRedraws(streamed),
          process: id,
        };
      }
      const settled = `${str(result.stdout) ?? ""}${str(result.stderr) ?? ""}`;
      const code = num(result.exitCode);
      return {
        name,
        originalCommand,
        arg: str(args.command) ?? "",
        // Two different facts, and a reader needs to tell them apart: a killed
        // command has no exit code at all, and calling that "exit 0" would read
        // as success.
        meta: [
          result.stopped
            ? t("ui.tool.stopped")
            : result.timedOut
              ? t("ui.tool.timed_out")
              : code === undefined
                ? undefined
                : t("ui.tool.exit", { code }),
          took(num(result.durationMs)),
        ]
          .filter(Boolean)
          .join(" · ") || undefined,
        note,
        // While it runs there is only what has streamed in; once it settles the
        // captured output is authoritative — and shorter, being truncated in
        // the middle rather than cut off wherever the turn ended.
        detail: settled || collapseRedraws(streamed),
      };
    }

    case "readOutput":
    case "stopProcess": {
      const state = asObject(result.state);
      return {
        name,
        arg: [num(args.id) === undefined ? "" : `#${num(args.id)}`, str(result.command) ?? ""].filter(Boolean).join(" "),
        meta: state.state === undefined ? undefined : [processStatus(state as ProcessState), result.missed ? "some output lost" : ""].filter(Boolean).join(" · "),
        detail: str(result.output) ?? "",
      };
    }

    // The user's own terminal: which one, and what it showed.
    case "readTerminal": {
      const id = num(result.id);
      const output = str(result.output) ?? "";
      return {
        name,
        arg: id === undefined ? "" : `#${id} ${str(result.shell) ?? ""}`.trim(),
        meta: output ? `${output.split("\n").length} lines` : undefined,
        detail: output,
      };
    }

    // Typed, not run to the end: the terminal is where it goes on. No longer
    // offered; kept so older chats still read.
    case "runInTerminal": {
      const id = num(asObject(result.terminal).id);
      return { name, arg: str(args.command) ?? "", meta: id === undefined ? undefined : `terminal #${id}`, detail: "" };
    }

    case "writePlan": {
      // The text is in the arguments; the result only counts its lines.
      const content = str(args.content) ?? "";
      const title = content.split("\n").find((line) => line.trim())?.replace(/^#+\s*/, "") ?? "";
      return {
        name,
        arg: title,
        meta: num(result.lines) === undefined ? undefined : `${num(result.lines)} lines`,
        detail: content,
      };
    }

    // A helper's research: the brief, what it looked at while it ran, and
    // then its answer.
    case "explore": {
      const steps = block.output.split("\n").filter(Boolean).length;
      const spent = result.tokens ? tokensSpent(result.tokens as AgentTokens) : "";
      const agent = num(result.agent);
      return {
        // A helper left running outlives the call: the row says it was started.
        name: args.background === true ? t("ui.tool.exploreBackground") : name,
        arg: primaryArgument(block.name, args),
        meta:
          [
            steps ? t("ui.tool.steps", { count: steps }) : "",
            spent,
            agent === undefined ? "" : t("ui.tool.agent", { id: agent }),
          ]
            .filter(Boolean)
            .join(" · ") || undefined,
        detail: str(result.text) ?? block.output,
        agent: agent === undefined ? undefined : { id: agent, task: str(args.task) ?? "" },
      };
    }

    // A review's helper reads the change in the same steps a call is made of:
    // the one under way is what the row says, and every step taken unfolds.
    // A settled review is a card of its own (`lib/chat/finding.ts`), so this is the
    // row while it runs; a failed one takes the branch above, with its error.
    case "review": {
      const steps = block.output.split("\n").filter(Boolean).map(describeHelperStep);
      const under = steps[steps.length - 1];
      return {
        name,
        arg: under ?? (block.status === "running" ? "Reading the change…" : ""),
        meta: steps.length > 1 ? `${steps.length} steps` : undefined,
        detail: steps.join("\n"),
      };
    }

    // The note is the whole call; a refused one says why in the error.
    case "remember":
      return { name, arg: str(args.fact) ?? "", meta: result.already ? t("ui.tool.already_saved") : undefined, detail: "" };

    // A review's finding: the one refused is what shows here, a kept one
    // stands on its own card (`lib/chat/finding.ts`).
    case "reportFinding":
      return { name, arg: str(args.title) ?? "", meta: str(args.path), detail: str(args.body) ?? "" };

    // Likewise an offer: a refused one shows here, a kept one under the answer.
    case "offer":
      return { name, arg: str(args.kind) ?? "", meta: str(args.base)?.trim() || undefined, detail: str(args.reason) ?? "" };

    case "skill": {
      // A skill's files are listed after its instructions, as the model got them.
      const files = Array.isArray(result.files) ? (result.files as string[]) : [];
      const path = str(args.path);
      return {
        name,
        arg: [str(args.name) ?? "", path].filter(Boolean).join("/"),
        meta: files.length ? t("ui.count.files" as PluralBase, { count: files.length }) : undefined,
        detail: [(str(result.instructions) ?? str(result.content) ?? "").trimEnd(), files.map((f) => `· ${f}`).join("\n")]
          .filter(Boolean)
          .join("\n\n"),
      };
    }

    case "todo": {
      const tasks = Array.isArray(result.tasks) ? (result.tasks as Json[]) : [];
      const done = tasks.filter((t) => str(t.status) === "completed").length;
      // The operation is the app's word, not the model's: `write` and `update`
      // are what the wire carries, and the row reads in the window's language.
      const op = str(args.op);
      return {
        name,
        arg: op === "write" ? t("ui.tool.todo.op.write") : op === "update" ? t("ui.tool.todo.op.update") : (op ?? ""),
        meta: tasks.length ? t("ui.tool.done_of", { done, total: tasks.length }) : undefined,
        detail: tasks.map((t) => `${statusMark(str(t.status))} ${str(t.title) ?? ""}`).join("\n"),
      };
    }

    default:
      return {
        name,
        arg: primaryArgument(block.name, args),
        detail: block.result === undefined ? "" : JSON.stringify(block.result, null, 2),
      };
  }
}

/**
 * A file's name once, then `line:` for a hit and `line-` for the lines around
 * it, `--` between groups that do not touch. Each line once: overlapping
 * context is shared, and a line that is a hit shows as one.
 */
function grepDetail(matches: Json[]): string {
  const files: [string, Map<number, [boolean, string]>][] = [];
  for (const m of matches) {
    const path = str(m.path) ?? "";
    if (files[files.length - 1]?.[0] !== path) files.push([path, new Map()]);
    const lines = files[files.length - 1][1];
    const line = num(m.line) ?? 0;
    const before = Array.isArray(m.before) ? (m.before as string[]) : [];
    const after = Array.isArray(m.after) ? (m.after as string[]) : [];
    before.forEach((text, k) => {
      const n = line - before.length + k;
      if (!lines.has(n)) lines.set(n, [false, text]);
    });
    lines.set(line, [true, str(m.text) ?? ""]);
    after.forEach((text, k) => {
      if (!lines.has(line + 1 + k)) lines.set(line + 1 + k, [false, text]);
    });
  }
  return files
    .map(([path, lines]) => {
      const out = [path];
      let previous: number | undefined;
      for (const n of [...lines.keys()].sort((a, b) => a - b)) {
        if (previous !== undefined && n > previous + 1) out.push("--");
        const [hit, text] = lines.get(n)!;
        out.push(`${n}${hit ? ":" : "-"} ${text}`);
        previous = n;
      }
      return out.join("\n");
    })
    .join("\n\n");
}

/** `2.3 s`, `40 ms`; nothing when the time is not known. */
function took(ms: number | undefined): string | undefined {
  if (!ms) return undefined;
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;
}

function primaryArgument(wireName: string, args: Json): string {
  return (
    str(args.path) ??
    str(args.command) ??
    str(args.pattern) ??
    str(args.query) ??
    // `callTool`'s wrapped name — the row of a wrapper that never unfolded
    // says which tool it tried to call.
    (wireName === "callTool" ? str(args.name) : undefined) ??
    // `explore`'s brief, by its question.
    (typeof args.task === "string" ? briefTitle(args.task) : undefined) ??
    (wireName === "gitStatus" ? "" : "")
  );
}

function statusMark(status: string | undefined) {
  if (status === "completed") return "✓";
  if (status === "cancelled") return "✗";
  if (status === "inProgress") return "→";
  return "·";
}

// What a call is doing while it runs, for the folded line: "Reading a.rs",
// "Running cargo test". A label without a verb here keeps its own name.
const ACTIVE_VERBS: Record<string, MessageKey> = {
  readFile: "ui.tool.act.readFile",
  grep: "ui.tool.act.grep",
  semanticSearch: "ui.tool.act.semanticSearch",
  webSearch: "ui.tool.act.webSearch",
  webFetch: "ui.tool.act.webFetch",
  deepseekSearch: "ui.tool.act.deepseekSearch",
  deepseekFetch: "ui.tool.act.deepseekFetch",
  toolSearch: "ui.tool.act.toolSearch",
  callTool: "ui.tool.act.callTool",
  listFiles: "ui.tool.act.listFiles",
  writeFile: "ui.tool.act.writeFile",
  editFile: "ui.tool.act.editFile",
  delete: "ui.tool.act.delete",
  deleteFile: "ui.tool.act.delete",
  deleteDirectory: "ui.tool.act.delete",
  createDirectory: "ui.tool.act.createDirectory",
  move: "ui.tool.act.move",
  runCommand: "ui.tool.act.runCommand",
  todo: "ui.tool.act.todo",
  writePlan: "ui.tool.act.writePlan",
  reportFinding: "ui.tool.act.reportFinding",
  gitStatus: "ui.tool.act.gitStatus",
  gitDiff: "ui.tool.act.gitDiff",
  gitBlame: "ui.tool.act.gitBlame",
  fileEdit: "ui.tool.act.fileEdit",
  // Older chats and refusals carry the name it had before the rename.
  fileChange: "ui.tool.act.fileChange",
  readOutput: "ui.tool.act.readOutput",
  stopProcess: "ui.tool.act.stopProcess",
  explore: "ui.tool.act.explore",
  remember: "ui.tool.act.remember",
};

/** A verb for the tool, or its own name when this build has none. */
const activeVerb = (wireName: string) => {
  const key = ACTIVE_VERBS[wireName];
  return key ? t(key) : toolLabel(wireName);
};

export function describeActive(block: Extract<Block, { kind: "tool" }>): string {
  const { arg, note } = describeTool(block);
  // A command's own description, when the model gave one, says what it is
  // doing better than the line itself; without it, the line as before.
  if (block.name === "runCommand" && note) return note;
  return [activeVerb(block.name), arg].filter(Boolean).join(" ");
}

/** A helper's step as the folded line says a call: `readFile src/a.rs` → `Reading src/a.rs`. */
export function describeHelperStep(line: string): string {
  const gap = line.indexOf(" ");
  const wireName = gap < 0 ? line : line.slice(0, gap);
  return [activeVerb(wireName), gap < 0 ? "" : line.slice(gap + 1)].filter(Boolean).join(" ");
}

// A run of calls folded into one line, the way a person would say it: "Read 3
// files, searched 2 patterns, ran a command". Each verb takes the count; a
// label without a phrase here is counted under its own name.
const RUN_PHRASES: Record<string, PluralBase> = {
  readFile: "ui.tool.ran.readFile",
  grep: "ui.tool.ran.grep",
  semanticSearch: "ui.tool.ran.semanticSearch",
  webSearch: "ui.tool.ran.webSearch",
  webFetch: "ui.tool.ran.webFetch",
  deepseekSearch: "ui.tool.ran.deepseekSearch",
  deepseekFetch: "ui.tool.ran.deepseekFetch",
  listFiles: "ui.tool.ran.listFiles",
  writeFile: "ui.tool.ran.writeFile",
  editFile: "ui.tool.ran.editFile",
  delete: "ui.tool.ran.delete",
  deleteFile: "ui.tool.ran.delete",
  deleteDirectory: "ui.tool.ran.delete",
  createDirectory: "ui.tool.ran.createDirectory",
  move: "ui.tool.ran.move",
  fileEdit: "ui.tool.ran.fileEdit",
  // Older chats and refusals carry the name it had before the rename.
  fileChange: "ui.tool.ran.fileChange",
  runCommand: "ui.tool.ran.runCommand",
  todo: "ui.tool.ran.todo",
  writePlan: "ui.tool.ran.writePlan",
  reportFinding: "ui.tool.ran.reportFinding",
  explore: "ui.tool.ran.explore",
  kubeList: "ui.tool.ran.kubeList",
  kubeGet: "ui.tool.ran.kubeGet",
  kubeEvents: "ui.tool.ran.kubeEvents",
  kubeLogs: "ui.tool.ran.kubeLogs",
  kubeScale: "ui.tool.ran.kubeScale",
  kubeDiagnose: "ui.tool.ran.kubeDiagnose",
};

/** A run's phrase for the tool: `read 2 files`, in the window's language. */
const runPhrase = (wireName: string, n: number) => {
  const key = RUN_PHRASES[wireName];
  return key ? t(key, { count: n }) : `${toolLabel(wireName)}${n === 1 ? "" : ` ×${n}`}`;
};

/** The calls that change the tree, as `touchedFiles` counts them: a read-only
 * diff (`gitDiff`) is not a change, and summing it would double the lines of
 * an edit the agent then checked. */
const CHANGES = new Set(["editFile", "writeFile", "deleteFile", "delete", "fileEdit", "fileChange"]);

/** The tool can deliver a command result successfully even if the command
 * itself failed. A stop request or a move to the background isn't a failure. */
export function unsuccessfulAttempt(block: Extract<Block, { kind: "tool" }>): boolean {
  if (block.status === "failed") return true;
  if (block.status !== "done" || block.name !== "runCommand") return false;
  const result = asObject(block.result);
  if (result.stopped || result.result === "commandMoved") return false;
  return result.timedOut === true || (num(result.exitCode) ?? 0) !== 0;
}

/** A call's diff arithmetic from its result, not from the row's wording: the
 * added and removed lines, or `null` when the call carries no diff. Summing
 * this keeps the group's stat honest however the row's meta is phrased. */
export function diffStatOf(block: Extract<Block, { kind: "tool" }>): { added: number; removed: number } | null {
  if (!CHANGES.has(block.name)) return null;
  const result = asObject(block.result);
  const diff = asObject(result.diff);
  const added = num(diff.linesAdded);
  if (added !== undefined) return { added, removed: num(diff.linesRemoved) ?? 0 };
  if (Array.isArray(result.files)) {
    const files = result.files as Json[];
    return {
      added: files.reduce((n, f) => n + (num(asObject(f.diff).linesAdded) ?? 0), 0),
      removed: files.reduce((n, f) => n + (num(asObject(f.diff).linesRemoved) ?? 0), 0),
    };
  }
  return null;
}

export function describeRun(tools: Extract<Block, { kind: "tool" }>[]): string {
  const counts = new Map<string, number>();
  for (const tool of tools) {
    // Counted by the phrase, not the name: `delete` and the older `deleteFile`
    // are one line, and a tool without a phrase keeps its own name.
    const key = RUN_PHRASES[tool.name] ?? tool.name;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const parts = [...counts].map(([key, n]) => (key.startsWith("ui.tool.ran.") ? t(key as PluralBase, { count: n }) : runPhrase(key, n)));
  const text = parts.join(", ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

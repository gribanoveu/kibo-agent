import { t, type PluralBase } from "./ui/i18n";
import type { Block } from "./chatTurnReducer";
import type { FileChange, FileRewind } from "./chat/chat";

// Tools whose effect on files is recorded, or that have none. Anything else
// that ran — a command, the terminal, an MCP server's tool — may have written
// files a rewind cannot see. Decided per tool by `ToolName::rewind_sees` on the
// backend; a test there (`architecture.rs`) keeps this copy equal to it.
const ACCOUNTED = new Set([
  "writeFile",
  "editFile",
  "delete",
  // Names older chats saved.
  "deleteFile",
  "deleteDirectory",
  "createDirectory",
  "move",
  "readFile",
  "grep",
  "listFiles",
  "todo",
  "gitStatus",
  "gitDiff",
  "gitBlame",
  "gitLog",
  "semanticSearch",
  "webSearch",
  "webFetch",
  "deepseekSearch",
  "deepseekFetch",
  "toolSearch",
  // The app's own board, not the folder.
  "board",
  "calendarDay",
  "mailInbox",
  "mailRead",
  // MongoDB, read.
  "mongo",
  // Kafka, read: no group is made and nothing is committed.
  "kafka",
  // An HTTP environment and a saved request, read; nothing sent.
  "httpEnvironment",
  "httpReadRequest",
  // A draft beside the request: nothing sent, nothing of the user's written.
  "httpDraftScript",
  // The branch's pull request on the code host, read.
  "pullRequestStatus",
  // A version kept beside a Prototype chat's folder: history, which stays.
  "present",
  // A guide's text, read: the Prototype chat's folder is untouched.
  "styleGuide",
  "skill",
  "writePlan",
  // A button under the answer.
  "offer",
  "readOutput",
  "stopProcess",
  "readTerminal",
  // Reads only, in a turn of its own.
  "explore",
]);

/**
 * What rewinding to before `bubbleId` has to undo: the file changes of every
 * call from that message on, oldest first — and how many calls ran whose
 * changes nobody recorded, which the rewind leaves as they are.
 */
export function changesFrom(blocks: Block[], bubbleId: string): { changes: FileChange[]; unrecorded: number } {
  const at = blocks.findIndex((block) => block.id === bubbleId);
  const after = at < 0 ? [] : blocks.slice(at);
  const changes: FileChange[] = [];
  let unrecorded = 0;
  for (const block of after) {
    if (block.kind !== "tool") continue;
    changes.push(...(block.changes ?? []));
    if (block.status === "done" && !ACCOUNTED.has(block.name)) unrecorded++;
  }
  return { changes, unrecorded };
}

/** What the transcript says where a rewind cut it. */
export function rewoundNotice(files: FileRewind[], summarized = false): string {
  const back = files.filter((file) => file.skip === null).length;
  const left = files.length - back;
  const counted = (n: number) => t("ui.count.files" as PluralBase, { count: n });
  const said =
    files.length === 0
      ? t("ui.rewind.notice.none")
      : left === 0
        ? t("ui.rewind.notice.back", { files: counted(back) })
        : t(left === 1 ? "ui.rewind.notice.some_one" : "ui.rewind.notice.some", { files: counted(back), left: counted(left) });
  return summarized ? `${said}${t("ui.rewind.notice.summary")}` : said;
}

import type { ImagePart } from "../chat/images";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";

export type MailMessage = {
  searchFolder?: string | null;
  canReply?: boolean;
  invitation?: Invitation;
  id: string;
  conversation?: string;
  conversationIndex?: string;
  sender: string;
  recipient?: string;
  cc?: string;
  bcc?: string;
  editableDraft?: boolean;
  replyTo?: string;
  attachments?: MailAttachment[];
  subject: string;
  received: number | null;
  read: boolean;
  flagged?: boolean;
  text: string;
  truncated: boolean;
};

export type InboxSnapshot = { recovery?: LocalDraft; recoveryFailed?: boolean; cachedAt?: number; cacheFailed?: boolean; session: string; folder: string; folders: MailFolder[]; messages: MailMessage[]; partial: boolean };

export type ReadMode = "manual" | "immediate" | "delayed";
export type MailSignal = { changed: boolean; notify: boolean };
export const mailUnread = () => invoke<number | null>("mail_unread");
export const onMailChanged = (changed: (signal: MailSignal) => void) =>
  listen<MailSignal>("mail:changed", (event) => changed(event.payload));

export type MailSettings = { favorites?: import("./mailCompose").Person[]; modelAccess: boolean; modelAllFolders: boolean; offline: boolean; background: boolean; notifications: boolean; readMode: ReadMode; period: Period; signature: string };
export const mailSettings = () => invoke<MailSettings | null>("mail_settings");
export const saveMailSettings = (session: string, settings: MailSettings) =>
  invoke<void>("mail_settings_save", { session, settings });

export type MailFolder = { id: string; name: string; kind: number; parent: string | null };
export type Period = "week" | "month" | "all";
export type FolderEdit =
  | { kind: "create"; parent: string | null; name: string }
  | { kind: "rename"; id: string; name: string }
  | { kind: "delete"; id: string };

export const mailEditFolder = (session: string, edit: FolderEdit) =>
  invoke<string | null>("mail_edit_folder", { session, edit });

export type MailRequest =
  | { kind: "open"; folder: string | null; period: Period }
  | { kind: "move"; session: string; ids: string[]; destination: string }
  | { kind: "addresses"; session: string }
  | { kind: "more"; session: string }
  | { kind: "setMany"; session: string; ids: string[]; change: { read: boolean } | { flag: boolean } }
  | { kind: "setFlag"; session: string; id: string; flagged: boolean }
  | { kind: "setRead"; session: string; id: string; read: boolean }
  | { kind: "html"; session: string; id: string }
  | { kind: "inline"; session: string; id: string; attachment: string }
  | { kind: "body"; session: string; id: string };

export type MailBatch = Omit<InboxSnapshot, "messages"> & {
  messages: (Partial<MailMessage> & { id: string })[];
  removed: string[];
  addresses?: string[];
  html?: string;
  image?: ImagePart;
};

export const mailCached = () => invoke<MailBatch | null>("mail_cached");
export const mailInbox = (request: MailRequest) => invoke<MailBatch>("mail_inbox", { request });

export function normalizeMail(patch: MailBatch["messages"][number], prior?: MailMessage): MailMessage {
  return { sender: "", subject: "", text: "", read: false, received: null, truncated: false, ...prior, ...patch };
}

/** A Sync change can carry just one field, e.g. a read flag from the phone. */
export function mergeMail(previous: InboxSnapshot | undefined, batch: MailBatch): InboxSnapshot {
  const prior = previous?.session === batch.session ? previous : undefined;
  const messages = new Map(prior?.messages.map((m) => [m.id, m]));
  for (const id of batch.removed) messages.delete(id);
  for (const patch of batch.messages) {
    messages.set(patch.id, normalizeMail(patch, messages.get(patch.id)));
  }
  return {
    recovery: batch.recovery, recoveryFailed: batch.recoveryFailed,
    cachedAt: batch.cachedAt, cacheFailed: batch.cacheFailed,
    session: batch.session, folder: batch.folder, partial: batch.partial,
    folders: prior?.folders ?? batch.folders,
    messages: [...messages.values()].sort((a, b) => (b.received ?? 0) - (a.received ?? 0) || a.id.localeCompare(b.id)),
  };
}

export function senderParts(sender: string) {
  const parts = sender.match(/^\s*"?(.+?)"?\s*<([^<>]+)>\s*$/);
  return parts ? { name: parts[1].trim(), address: parts[2] } : { name: sender, address: "" };
}

/** A separate Fetch must never overwrite the selected Sync row's headers or plain body. */
export function matchesMailFetch(message: MailMessage, fetched: MailBatch["messages"][number]) {
  const address = (sender: string) => senderParts(sender).address.toLowerCase();
  return fetched.id === message.id &&
    (fetched.received == null || message.received == null || fetched.received === message.received) &&
    (!fetched.conversation || !message.conversation || fetched.conversation === message.conversation) &&
    (fetched.subject === undefined || fetched.subject.trim() === message.subject.trim()) &&
    (!fetched.sender || !message.sender || address(fetched.sender) === address(message.sender));
}

const order = [2, 5, 3, 6, 4, 12, 1];

export function folderOptions(folders: MailFolder[]) {
  const byId = new Map(folders.map((f) => [f.id, f]));
  return [...folders].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || a.name.localeCompare(b.name))
    .map((folder) => {
      const names = [folder.name];
      const seen = new Set([folder.id]);
      let parent = folder.parent;
      while (parent && !seen.has(parent)) {
        const node = byId.get(parent);
        if (!node) break;
        names.unshift(node.name);
        seen.add(parent);
        parent = node.parent;
      }
      return { value: folder.id, label: names.join(" / "), kind: folder.kind };
    });
}

export type MailAttachment = { contentId?: string; id: string; name: string; size: number | null; oversized: boolean };
export const mailSaveAttachment = (session: string, message: string, attachment: string) =>
  invoke<boolean>("mail_save_attachment", { request: { session, message, attachment } });

export function attachmentSize(bytes: number, language: string) {
  const scale = bytes >= 1_000_000 ? 1_000_000 : bytes >= 1000 ? 1000 : 1;
  return new Intl.NumberFormat(language, {
    style: "unit", unit: scale === 1 ? "byte" : scale === 1000 ? "kilobyte" : "megabyte", maximumFractionDigits: 1,
  }).format(bytes / scale);
}

export type Outgoing = {
  markdown?: boolean;
  session: string;
  clientId: string;
  source: { reply: string } | { forward: string } | null;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  body: string;
  files: { name: string; data: string }[];
};

export type LocalDraft = Pick<Outgoing, "markdown" | "source" | "subject" | "body" | "files"> & {
  mode: import("./mailCompose").Mode;
  people: import("./mailCompose").People;
  input: Record<import("./mailCompose").Field, string>;
  unknownSelf: boolean;
  serverId?: string | null;
  attempt?: string | null;
  saveAttempt?: string | null;
};

export const mailAutosave = (session: string, draft: LocalDraft | null) =>
  invoke<void>("mail_autosave", { session, draft });

export type ServerDraft = Omit<Outgoing, "source" | "files" | "markdown"> & { id: string | null };
export const mailSaveDraft = (request: ServerDraft) => invoke<void>("mail_save_draft", { request });
export const mailPreview = (body: string) => invoke<string>("mail_preview", { body });
export const mailSend = (request: Outgoing) => invoke<void>("mail_send", { request });

/** Group only messages Exchange identified, keeping the newest visible row first. */
export function mailThreads(rows: MailMessage[], group: boolean) {
  const threads = new Map<string, MailMessage[]>();
  for (const row of rows) {
    const key = group && row.conversation ? "thread:" + row.conversation : "message:" + row.id;
    const existing = threads.get(key);
    if (existing) existing.push(row);
    else threads.set(key, [row]);
  }
  return Array.from(threads, ([key, messages]) => ({
    key, messages, tree: messages.length > 1 ? conversationTree(messages) : undefined,
  }));
}

export type ConversationRow = {
  message: MailMessage;
  parent?: MailMessage;
  guides: boolean[];
  fork: boolean;
  continues: boolean;
};

/** MS-ASCON adds five bytes to the parent index for each reply or forward.
 * Only link an exact, unique parent in this conversation and visible subset. */
function conversationTree(messages: MailMessage[]) {
  const paths = new Map<string, MailMessage | null>();
  for (const message of messages) {
    const path = message.conversationIndex;
    if (!path || path.length > 2560 || path.length % 10 || !/^[0-9a-f]+$/.test(path)) continue;
    paths.set(path, paths.has(path) ? null : message);
  }
  const roots: MailMessage[] = [];
  const children = new Map<MailMessage, MailMessage[]>();
  for (const message of messages) {
    const path = message.conversationIndex;
    const parent = path && paths.get(path) === message && paths.get(path.slice(0, -10));
    if (!parent) {
      roots.push(message);
      continue;
    }
    const replies = children.get(parent) ?? [];
    replies.push(message);
    children.set(parent, replies);
  }
  if (!children.size) return undefined;

  const rows: ConversationRow[] = [];
  function visit(message: MailMessage, guides: boolean[], parent?: MailMessage, fork = false): void {
    const replies = children.get(message);
    rows.push({ message, parent, guides, fork, continues: !!replies });
    // Straight replies stay in one lane. Open a lane at a split only.
    if (!replies) return;
    if (replies.length === 1) return visit(replies[0], guides, message);
    replies.forEach((reply, i) => visit(reply, [...guides, i < replies.length - 1].slice(-4), message, true));
  }
  for (const root of roots) visit(root, []);
  return rows;
}

export type MailContact = import("./mailCompose").Person & {
  title?: string;
  company?: string;
  office?: string;
  phone?: string;
  mobile?: string;
};

export type MailHits = {
  messages: MailBatch["messages"];
  contacts: MailContact[];
  next: number | null;
};

export const mailGroupMembers = (session: string, address: string) =>
  invoke<MailContact[]>("mail_group_members", { session, address });

export const mailSearch = (session: string, query: string, directory: boolean, offset = 0) =>
  invoke<MailHits>("mail_search", { request: { session, query, directory, offset } });

export type Invitation = {
  cancelled?: boolean;
  removable?: boolean;
  start: number;
  end: number;
  organizer: string;
  location: string;
  series: boolean;
  allDay: boolean;
  occurrence: boolean;
  responseRequested: boolean;
};
export type Attendance = "accept" | "tentative" | "decline";
export type MeetingReply = { session: string; id: string; attendance: Attendance; notify: boolean };
export type Removal = "removed" | "missing" | "unmatched";
export const mailRemoveCancelled = (session: string, id: string) =>
  invoke<Removal>("mail_remove_cancelled", { session, id });
export const mailRespond = (request: MeetingReply) => invoke<void>("mail_respond", { request });

export type NewMeeting = {
  repeat?: { frequency: "daily" | "weekly"; count: number };
  session: string;
  subject: string;
  location: string;
  body: string;
  start: number;
  end: number;
  attendees: string[];
};
export type MeetingDelivery = "personal" | "sent" | "unconfirmed";
export const meetingCalendarEdit = (revision: string) =>
  invoke<NewMeeting>("meeting_calendar_edit", { revision });
export const meetingCalendarRevise = (request: NewMeeting, cancel: boolean) =>
  invoke<MeetingDelivery>("meeting_calendar_revise", { request, cancel });
export const mailCreateMeeting = (request: NewMeeting) =>
  invoke<MeetingDelivery>("mail_create_meeting", { request });

export type MailReadingAction = "summary" | "reply" | "replyAll" | "task" | "meeting";
export type MailWritingAction = "correct" | "shorten" | "formal" | "friendly";
export type MailAssistRequest = { action: MailReadingAction; id: string } | { action: MailWritingAction; text: string };
export const mailAssist = (session: string, request: MailAssistRequest) =>
  invoke<string>("mail_assist", { session, request });

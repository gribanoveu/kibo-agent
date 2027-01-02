import { afterEach, expect, mock, test } from "bun:test";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import type { FolderEdit, Invitation, InboxSnapshot, LocalDraft, MailRequest, MailSettings } from "../lib/pages/mail";

const defaults: MailSettings = { modelAccess: false, modelAllFolders: false, offline: false, background: false, notifications: false, readMode: "manual", period: "week", signature: "" };
let settings = defaults;
let connected = false;
let settingsUnavailable = false;
let branched = false;
let threaded = false;
let htmlAvailable = false;
let wrongHtml = false;
let reads = 0;
let cacheReads = 0;
let denied = false;
type SearchRequest = { session: string; query: string; directory: boolean; offset: number };
const searches: SearchRequest[] = [];
const folderEdits: { session: string; edit: FolderEdit }[] = [];
let customFolder: InboxSnapshot["folders"][number] | undefined;
const saved: unknown[] = [];
const submissions: unknown[] = [];
const assists: unknown[] = [];
const tasks: unknown[] = [];
let recent = false;
let assistGate: Promise<string> | undefined;
const drafts: unknown[] = [];
const meetings: unknown[] = [];
const replies: unknown[] = [];
const removals: unknown[] = [];
const invite: Invitation = { start: 1800000000000, end: 1800003600000, organizer: "Alex <alex@org.com>",
  location: "Room 41", allDay: false, responseRequested: true, occurrence: false, series: false };
let invitation: Invitation | undefined;
let replyFailure = "";
let serverDraft = false;
let autosaveFailed = false;
let localDraft: LocalDraft | null = null;
const requests: MailRequest[] = [];
const opened: string[] = [];
let fail = false;
let htmlGate: Promise<void> | undefined;
let badge: number | null = null;
type MailEvent = { payload: { changed: boolean; notify: boolean } };
const mailListeners = new Set<(event: MailEvent) => void>();
function signal(changed: boolean, notify = false) {
  act(() => mailListeners.forEach((handler) => handler({ payload: { changed, notify } })));
}
const notifyInBackground = mock(async (_title: string, _body: string) => {});
mock.module("../lib/window/attention", () => ({ notifyInBackground }));
const listeners = new Set<() => void>();
const snapshot: InboxSnapshot = {
  partial: true,
  session: "test", folder: "in", folders: [{ id: "in", name: "Inbox", kind: 2, parent: null }, { id: "trash", name: "Deleted Items", kind: 4, parent: null }, { id: "out", name: "Outbox", kind: 6, parent: null }, { id: "sent", name: "Sent", kind: 5, parent: null }],
  messages: [
    { id: "1", subject: "Planning", attachments: [
      { id: "a1", name: "notes.pdf", size: 800, oversized: false },
      { id: "a2", name: "video.mp4", size: 40000000, oversized: true },
    ], sender: '"Alex" <alex@org.com>', replyTo: "reply@org.com",
      recipient: '"Иванов Иван Иванович" <ivan@org.com>, me@org.com', cc: "Ann <ann@org.com>, Ivan@org.com", text: "<img src='https://invalid.test'>", read: false, truncated: true, received: 123000 },
    { id: "2", subject: "Invoice", sender: "Sam", text: "EUR", read: true, truncated: false, received: null },
  ],
};

mock.module("@tauri-apps/api/core", () => ({
  invoke: async (name: string, args: { request: MailRequest; settings: MailSettings }) => {
    if (name === "mail_group_members") {
      if ((args as unknown as { address: string }).address !== "alex@org.com") throw new Error("404");
      return [{ name: "Group member", address: "member@org.com" }];
    }
    if (name === "features_list") return [{ id: "board", on: true }, { id: "mail", on: true, toolsOn: true }];
    if (name === "board_change") { tasks.push(args); return []; }
    if (name === "mail_assist") {
      assists.push(args);
      if (fail) throw { code: "mail.assistant" };
      return assistGate ?? "Review the plan\nCheck the dates";
    }
    if (name === "plugin:opener|open_url") {
      opened.push((args as unknown as { url: string }).url);
      return null;
    }
    if (name === "mail_edit_folder") {
      const request = args as unknown as { session: string; edit: FolderEdit };
      folderEdits.push(request);
      if (fail) throw { code: "mail.folderUnconfirmed" };
      const { edit } = request;
      customFolder = edit.kind === "delete" ? undefined : {
        id: "custom", name: edit.name, parent: edit.kind === "create" ? edit.parent : customFolder!.parent, kind: 12,
      };
      return customFolder?.id ?? null;
    }
    if (name === "mail_preview") {
      const { body } = args as unknown as { body: string };
      if (body !== "**Plan**") throw { code: "mail.formatting" };
      return "<p><strong>Plan</strong></p>";
    }
    if (name === "mail_autosave") {
      if (autosaveFailed) throw { code: "mail.store" };
      localDraft = structuredClone((args as unknown as { draft: LocalDraft | null }).draft);
      return;
    }
    if (name === "mail_create_meeting") {
      meetings.push(args.request);
      return fail ? "unconfirmed" : "personal";
    }
    if (name === "mail_remove_cancelled") {
      removals.push(args);
      if (replyFailure) throw { code: replyFailure };
      return "removed";
    }
    if (name === "mail_respond") {
      replies.push(args.request);
      if (replyFailure) throw { code: replyFailure };
      return;
    }
    if (name === "mail_search") {
      const search = args.request as unknown as SearchRequest;
      searches.push(search);
      if (fail) throw { code: "mail.search" };
      return search.directory
        ? { contacts: [{ name: "Петров Иван", address: search.query === "ivan@org.com" ? "IVAN@org.com" : "ivan@example.org", title: "Engineer", office: "401" }], messages: [], next: null }
        : { contacts: [], messages: [{ id: "hit" + search.offset, subject: search.offset ? "Earlier" : "Archive",
            text: "Server result", sender: "alex@org.com", read: false, truncated: true,
            searchFolder: "sent", received: 123000, canReply: !search.offset,
            attachments: [{ id: "file", name: "archive.pdf", size: 12, oversized: false }] }], next: search.offset ? null : 1 };
    }
    if (name === "mail_cached") {
      cacheReads++;
      return { cachedAt: 123000, session: "cached", folder: "in", partial: false, folders: [], removed: [],
        messages: [{ id: "1", subject: "Cached agenda", sender: "Alex <alex@org.com>", text: "Offline body", read: false }] };
    }
    if (name === "mail_unread") return badge;
    if (name === "mail_save_draft") {
      drafts.push(args.request);
      if (fail) throw { code: "mail.draftVersion" };
      return;
    }
    if (name === "mail_send") {
      submissions.push(args.request);
      if (fail) throw { code: "mail.unconfirmed" };
      return;
    }
    if (name === "mail_settings" && settingsUnavailable) throw { code: "mail.network" };
    if (name === "mail_settings") return connected ? settings : null;
    if (name === "mail_settings_save") {
      if (fail) throw { code: "mail.store" };
      settings = args.settings;
      return;
    }
    if (name === "mail_save_attachment") { saved.push(args.request); return true; }
    if (name !== "mail_inbox") throw new Error(name);
    const req = args.request;
    reads++;
    requests.push(req);
    if (req.kind === "move") {
      if (fail) throw { code: "mail.moveFailed" };
      return { ...snapshot, session: req.session, folder: req.session === "trash-session" ? "trash" : "in",
        messages: [], removed: req.ids.slice(0, 1) };
    }
    if (req.kind === "html") {
      if (fail || !htmlAvailable) throw { code: "mail.html" };
      if (htmlGate) await htmlGate;
      if (req.id === "2" || wrongHtml) return { ...snapshot, session: req.session, removed: [],
        messages: [{ id: req.id, subject: req.id === "2" ? "Invoice" : "Planning", attachments: [] }],
        html: "<p>EUR</p>" };
      return { ...snapshot, removed: [], messages: [{ id: "1", attachments: [
        ...snapshot.messages[0].attachments!, { id: "picture", contentId: "pic@org", name: "photo.png" },
      ] }], html: '<style>global</style><script>exec()</script><p id="bad" class="modal" style="color:red" onclick="x()">&lt;img src=&quot;https://invalid.test&quot;&gt; Hi <b>team</b></p>' +
        '<iframe src="https://invalid.test"></iframe><a href="javascript:x()">link</a><svg><image href="https://invalid.test"/></svg>' +
        '<img src="https://invalid.test/tracker"><img src="data:image/svg+xml,bad"><img src="cid:pic%40org" alt="Photo" srcset="https://invalid.test">' +
        '<table><tr><td>Report</td></tr></table>' };
    }
    if (req.kind === "inline") return { image: { mediaType: "image/png", data: "YWJj", width: 1, height: 1 } };
    if (req.kind === "addresses") return { addresses: ["me@org.com"] };
    if (req.kind === "setMany") {
      const patch = "read" in req.change ? req.change : { flagged: req.change.flag };
      const ids = fail ? req.ids.slice(0, 1) : req.ids;
      return { ...snapshot, removed: [], messages: ids.map((id) => ({ id, ...patch })) };
    }
    if (req.kind === "setFlag") {
      if (fail) throw { code: "mail.flagFailed" };
      return { ...snapshot, removed: [], messages: [{ id: req.id, flagged: req.flagged }] };
    }
    if (req.kind === "setRead") {
      if (fail) throw { code: "mail.readStatus" };
      return { ...snapshot, removed: [], messages: [{ id: req.id, read: req.read }] };
    }
    if (req.kind === "body") return { ...snapshot, removed: [], messages: [{ id: req.id, text: "Full message", truncated: false }] };
    if (req.kind === "more") return { ...snapshot, partial: false, removed: ["2"], messages: [{ id: "1", read: true }, { id: "3", subject: "Older" }] };
    if (branched) {
      const root = "0102030405", a = "0000000001", b = "0000000002";
      const base = { ...snapshot.messages[0], conversation: "abc", read: true };
      return { ...snapshot, removed: [], messages: [
        { ...base, subject: "Start", received: 1000, conversationIndex: root },
        { ...base, id: "2", subject: "Reply A", received: 3000, conversationIndex: root + a },
        { ...base, id: "3", subject: "Reply B", received: 2000, conversationIndex: root + b },
        { ...base, id: "4", subject: "Follow up", received: 4000, conversationIndex: root + a + b },
      ] };
    }
    if (threaded) return { ...snapshot, removed: [], messages: [
      { ...snapshot.messages[0], conversation: "abc" }, { ...snapshot.messages[1], conversation: "abc" },
      { ...snapshot.messages[1], id: "other", subject: "Planning" },
    ] };
    if (invitation) return { ...snapshot, removed: [], messages: [{ ...snapshot.messages[0], invitation }, snapshot.messages[1]] };
    if (serverDraft) return { ...snapshot, session: "drafts-" + reads, folder: "drafts",
      folders: [...snapshot.folders, { id: "drafts", kind: 3, name: "Drafts", parent: null }],
      messages: [{ id: "draft-1", editableDraft: true, subject: "Unfinished", recipient: "alex@org.com",
        cc: "cc@org.com", bcc: "private@org.com", text: "Draft body" }], removed: [] };
    if (customFolder) return { ...snapshot, session: "folders-" + reads, folder: req.folder ?? "in",
      folders: [...snapshot.folders, customFolder], removed: [] };
    if (req.folder === "trash") return { ...snapshot, folder: "trash", session: "trash-session", removed: [] };
    if (req.folder === "sent" && req.period === "all") {
      const row = { received: 123000, sender: "alex@org.com", subject: "Archive" };
      return { ...snapshot, session: "new", folder: "sent", removed: [], messages: [
        { ...row, id: "s1" }, { ...row, id: "s2" }, { ...row, id: "s3", subject: "Earlier" },
      ] };
    }
    if (req.folder === "sent") return { ...snapshot, recovery: localDraft, session: "new", folder: "sent", removed: [], messages: [
      { id: "1", sender: "Me", recipient: '"Ann" <ann@example.org>', subject: "Sent item" },
    ] };
    if (denied) throw { code: "mail.access" };
    if (fail) throw { code: "mail.network" };
    if (recent) return { ...snapshot, removed: [], messages: [{ ...snapshot.messages[0], received: Date.now() }, snapshot.messages[1]] };
    return { ...structuredClone(snapshot), recovery: localDraft, session: reads === 1 ? "test" : `test-${reads}`, removed: [] };
  },
}));
mock.module("@tauri-apps/api/event", () => ({
  listen: async (name: string, handler: () => void) => {
    if (name === "features:changed") return () => {};
    if (name === "mail:changed") {
      mailListeners.add(handler);
      return () => mailListeners.delete(handler);
    }
    expect(name).toBe("meeting-calendar:changed");
    listeners.add(handler);
    return () => listeners.delete(handler);
  },
}));
const { MailPage } = await import("../components/pages/mail/MailPage");
const { pendingDraftWrites } = await import("../hooks/pages/useMailAutosave");
async function openMessage(subject: string) {
  fireEvent.click(await screen.findByText(subject));
  await screen.findByRole("button", { name: htmlAvailable ? "Plain text" : "Formatted view" });
}

afterEach(async () => {
  settingsUnavailable = false;
  cleanup();
  await pendingDraftWrites();
  autosaveFailed = false;
  localDraft = null;
  connected = false;
  settings = defaults;
  branched = false;
  threaded = false;
  htmlAvailable = false;
  htmlGate = undefined;
  wrongHtml = false;
  reads = 0;
  cacheReads = 0;
  denied = false;
  saved.length = 0;
  searches.length = 0;
  folderEdits.length = 0;
  customFolder = undefined;
  submissions.length = 0;
  recent = false;
  assistGate = undefined;
  assists.length = 0;
  tasks.length = 0;
  drafts.length = 0;
  replies.length = 0;
  removals.length = 0;
  meetings.length = 0;
  invitation = undefined;
  replyFailure = "";
  serverDraft = false;
  requests.length = 0;
  fail = false;
});

test("without an account, Mail opens Meetings and never requests messages", async () => {
  const open = mock(() => {});
  render(<MailPage openPage={open} />);
  fireEvent.click(await screen.findByRole("button", { name: "Open Meetings" }));
  expect(open).toHaveBeenCalledWith("meetings");
  expect(reads).toBe(0);
});

test("inbox search is local and plain text stays inert when opened", async () => {
  connected = true;
  render(<MailPage openPage={() => {}} />);
  await screen.findByText("Planning");
  expect(screen.getByText("Load more")).toBeTruthy();
  expect(screen.getAllByRole("heading", { level: 3 })).toHaveLength(1);
  expect(screen.getByRole("tab", { name: "All" }).getAttribute("aria-selected")).toBe("true");
  const search = screen.getByRole("textbox");
  fireEvent.change(search, { target: { value: "eur" } });
  expect(screen.queryByText("Planning")).toBeNull();
  expect(screen.getByText("Invoice")).toBeTruthy();
  fireEvent.change(search, { target: { value: "" } });
  fireEvent.click(screen.getByRole("tab", { name: "Unread" }));
  expect(screen.queryByText("Invoice")).toBeNull();
  fireEvent.click(screen.getByText("Planning"));
  await waitFor(() => expect(screen.getByRole("complementary").textContent).toContain("<img"));
  expect(document.querySelector("img")).toBeNull();
  expect(screen.getByText(/only the beginning/i)).toBeTruthy();
  expect(screen.getByLabelText("Unread message")).toBeTruthy();
  await act(async () => listeners.forEach((f) => f()));
  expect(requests.map((r) => r.kind)).toEqual(["open", "html"]);
  connected = false;
  settings = defaults;
  branched = false;
  threaded = false;
  await act(async () => listeners.forEach((f) => f()));
  await screen.findByText("Open Meetings");
  expect(screen.queryByText("Planning")).toBeNull();
  expect(screen.queryByRole("complementary")).toBeNull();
});

test("a failed request can be retried", async () => {
  connected = true;
  fail = true;
  render(<MailPage openPage={() => {}} />);
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Could not reach Exchange"));
  expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  fail = false;
  fireEvent.click(screen.getByRole("button", { name: "Refresh folder" }));
  await screen.findByText("Planning");
  expect(reads).toBe(2);
});

test("more merges changes and removals, full text stays with its message, switching folders resets the list", async () => {
  connected = true;
  render(<MailPage openPage={() => {}} />);
  await openMessage("Planning");
  fireEvent.click(screen.getByText("Load full message"));
  await waitFor(() => expect(screen.getByRole("complementary").textContent).toContain("Full message"));
  expect(requests.at(-1)).toEqual({ kind: "body", session: "test", id: "1" });
  fireEvent.click(screen.getByText("Load more"));
  await screen.findByText("Older");
  expect(screen.queryByText("Invoice")).toBeNull();
  expect(screen.queryByText("Load more")).toBeNull();
  expect(screen.getByRole("complementary").textContent).toContain("Full message");
  fireEvent.click(screen.getByTitle("Folders"));
  fireEvent.click(await screen.findByRole("option", { name: "Sent" }));
  await screen.findByText("Sent item");
  expect(screen.getByText("Ann")).toBeTruthy();
  expect(screen.queryByText("Older")).toBeNull();
  expect(screen.queryByRole("complementary")).toBeNull();
  expect(requests.at(-1)).toEqual({ kind: "open", folder: "sent", period: "week" });
  fireEvent.click(screen.getByText("Last 7 days"));
  fireEvent.click(await screen.findByText("All time"));
  await waitFor(() => expect(requests.at(-1)).toEqual({ kind: "open", folder: "sent", period: "all" }));
});

async function manageFolders() {
  fireEvent.click(screen.getByTitle("Folders"));
  fireEvent.click(await screen.findByText("Manage folders"));
}

test("nested folder changes reopen confirmed destinations and deletion needs a separate confirmation", async () => {
  connected = true;
  render(<MailPage openPage={() => {}} />);
  await screen.findByText("Planning");
  await manageFolders();
  expect(screen.getByRole("complementary", { name: "Create folder" })).toBeTruthy();
  fireEvent.click(screen.getByTitle("Parent folder"));
  fireEvent.click(await screen.findByRole("option", { name: "Inbox" }));
  fireEvent.change(screen.getByLabelText("Folder name"), { target: { value: "  Plans  " } });
  fireEvent.click(screen.getByRole("button", { name: "Create folder" }));
  await screen.findByText("Inbox / Plans");
  expect(folderEdits[0]).toEqual({ session: "test", edit: { kind: "create", parent: "in", name: "Plans" } });
  expect(requests.at(-1)).toMatchObject({ kind: "open", folder: "custom" });

  await manageFolders();
  expect(screen.queryByLabelText("Delete Inbox")).toBeNull();
  fireEvent.click(screen.getByLabelText("Rename Inbox / Plans"));
  fireEvent.click(screen.getByText("Back to list"));
  expect(folderEdits).toHaveLength(1);
  fireEvent.click(screen.getByLabelText("Rename Inbox / Plans"));
  fireEvent.change(screen.getByLabelText("Folder name"), { target: { value: "Projects" } });
  fireEvent.click(screen.getByRole("button", { name: "Rename folder" }));
  await screen.findByText("Inbox / Projects");
  expect(folderEdits[1].edit).toEqual({ kind: "rename", id: "custom", name: "Projects" });

  await manageFolders();
  fireEvent.click(screen.getByLabelText("Delete Inbox / Projects"));
  expect(screen.getByText(/messages and subfolders/)).toBeTruthy();
  fireEvent.click(screen.getByText("Cancel"));
  expect(folderEdits).toHaveLength(2);
  await manageFolders();
  fireEvent.click(screen.getByLabelText("Delete Inbox / Projects"));
  fireEvent.click(screen.getByRole("button", { name: "Delete folder" }));
  await screen.findByText("Folder deleted");
  await waitFor(() => expect(requests.at(-1)).toMatchObject({ kind: "open", folder: null }));
  expect(folderEdits[2].edit).toEqual({ kind: "delete", id: "custom" });
});

test("a lost folder response offers a refresh without replaying the change", async () => {
  connected = true;
  render(<MailPage openPage={() => {}} />);
  await screen.findByText("Planning");
  await manageFolders();
  fireEvent.change(screen.getByLabelText("Folder name"), { target: { value: "Projects" } });
  fail = true;
  fireEvent.click(screen.getByRole("button", { name: "Create folder" }));
  await screen.findByRole("alert");
  expect(screen.queryByRole("button", { name: "Create folder" })).toBeNull();
  fail = false;
  fireEvent.click(screen.getByText("Refresh folder"));
  await waitFor(() => expect(reads).toBe(2));
  expect(folderEdits).toHaveLength(1);
});

test("only the chosen attachment is saved and only after a click", async () => {
  connected = true;
  render(<MailPage openPage={() => {}} />);
  await openMessage("Planning");
  expect(saved).toHaveLength(0);
  expect((screen.getByRole("button", { name: "Save video.mp4" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Save notes.pdf" }));
  await screen.findByText("Saved");
  expect(saved).toEqual([{ session: "test", message: "1", attachment: "a1" }]);
});

test("only explicit, confirmed changes update the read flag and unread filter", async () => {
  connected = true;
  render(<MailPage openPage={() => {}} />);
  await openMessage("Planning");
  expect(requests.map((r) => r.kind)).toEqual(["open", "html"]);
  fail = true;
  fireEvent.click(screen.getByLabelText("Mark as read"));
  await screen.findByRole("alert");
  expect(screen.getByLabelText("Unread message")).toBeTruthy();
  fail = false;
  fireEvent.click(screen.getByLabelText("Mark as read"));
  await screen.findByLabelText("Mark as unread");
  expect(requests.at(-1)).toEqual({ kind: "setRead", session: "test", id: "1", read: true });
  expect(screen.queryByLabelText("Unread message")).toBeNull();
  fireEvent.click(screen.getByLabelText("Mark as unread"));
  await screen.findByLabelText("Unread message");
  expect(requests.at(-1)).toEqual({ kind: "setRead", session: "test", id: "1", read: false });
  fireEvent.click(screen.getByRole("tab", { name: "Unread" }));
  fireEvent.click(screen.getByLabelText("Mark as read"));
  await waitFor(() => expect(screen.queryByText("Planning")).toBeNull());
  expect(screen.queryByRole("complementary")).toBeNull();
});

async function askAssistant(label: string) {
  fireEvent.click(await screen.findByTitle("Assistant"));
  fireEvent.click(await screen.findByRole("option", { name: label }));
}

test("mail summaries render Markdown without loading images from the message", async () => {
  connected = recent = true;
  settings = { ...defaults, modelAccess: true };
  assistGate = Promise.resolve("**Decisions**\n\n- Send notes\n- Confirm dates\n\n![pixel](https://example.org/pixel)");
  render(<MailPage openPage={() => {}} />);
  await openMessage("Planning");
  await askAssistant("Summarize");
  expect((await screen.findByText("Decisions")).tagName).toBe("STRONG");
  expect(document.querySelectorAll(".mail-assist li")).toHaveLength(2);
  expect(document.querySelector(".mail-assist img")).toBeNull();
  expect(document.querySelector(".mail-assist .kibo-puff-top")).toBeNull();
});

test("the assistant requires opt-in and drops a summary after switching messages", async () => {
  connected = recent = true;
  render(<MailPage openPage={() => {}} />);
  await openMessage("Planning");
  expect(screen.queryByTitle("Assistant")).toBeNull();
  fireEvent.click(screen.getByTitle("Mail settings"));
  fireEvent.click(screen.getByLabelText("Allow the model to read the inbox"));
  fireEvent.click(screen.getByText("Save"));
  let finish!: (value: string) => void;
  assistGate = new Promise((resolve) => { finish = resolve; });
  await askAssistant("Summarize");
  expect(document.querySelector(".mail-assist .kibo-puff-top")).toBeTruthy();
  expect(assists).toEqual([{ session: "test", request: { action: "summary", id: "1" } }]);
  await openMessage("Invoice");
  await act(async () => { finish("Old result"); await assistGate; });
  expect(screen.queryByText("Old result")).toBeNull();
  expect(screen.queryByTitle("Assistant")).toBeNull();
});

test("suggestions use the normal reply-all and edit flows without sending or silently replacing text", async () => {
  connected = recent = true;
  settings = { ...defaults, modelAccess: true, signature: "Regards" };
  render(<MailPage openPage={() => {}} />);
  await openMessage("Planning");
  await askAssistant("Draft a reply to all");
  fireEvent.click(await screen.findByText("Open draft"));
  const body = await screen.findByLabelText("Message") as HTMLTextAreaElement;
  expect(body.value).toBe("Review the plan\nCheck the dates\n\nRegards");
  expect(screen.getByTitle("reply@org.com")).toBeTruthy();
  fireEvent.change(body, { target: { value: "Please look at the plan" } });
  await askAssistant("Shorten");
  const apply = await screen.findByText("Replace text");
  expect(assists.at(-1)).toEqual({ session: "test", request: { action: "shorten", text: "Please look at the plan" } });
  expect(body.value).toBe("Please look at the plan");
  fireEvent.click(apply);
  expect(body.value).toBe("Review the plan\nCheck the dates");
  fireEvent.click(screen.getByText("Review message"));
  expect(submissions).toHaveLength(0);
});

test("a late rewrite cannot replace new typing and provider errors leave the draft editable", async () => {
  connected = true;
  settings = { ...defaults, modelAccess: true };
  render(<MailPage openPage={() => {}} />);
  await screen.findByText("Planning");
  fireEvent.click(screen.getByText("New message"));
  const body = await screen.findByLabelText("Message") as HTMLTextAreaElement;
  fireEvent.change(body, { target: { value: "Before" } });
  let finish!: (value: string) => void;
  assistGate = new Promise((resolve) => { finish = resolve; });
  await askAssistant("Proofread");
  fireEvent.change(body, { target: { value: "After" } });
  await act(async () => { finish("Old edit"); await assistGate; });
  expect(screen.queryByText("Replace text")).toBeNull();
  expect(body.value).toBe("After");
  fail = true;
  await askAssistant("Make more formal");
  await screen.findByRole("alert");
  expect(body.value).toBe("After");
  expect(submissions).toHaveLength(0);
});

test("an agenda goes into the meeting form without submitting an invitation", async () => {
  connected = recent = true;
  settings = { ...defaults, modelAccess: true };
  render(<MailPage openPage={() => {}} />);
  await openMessage("Planning");
  await askAssistant("Plan a meeting");
  fireEvent.click(await screen.findByText("Open meeting form"));
  expect((screen.getByLabelText("Description") as HTMLTextAreaElement).value).toContain("Check the dates");
  expect(meetings).toHaveLength(0);
});

test("a task needs review and an explicit board action", async () => {
  connected = recent = true;
  settings = { ...defaults, modelAccess: true };
  const old = Object.getOwnPropertyDescriptor(window, "__TAURI_INTERNALS__");
  Object.defineProperty(window, "__TAURI_INTERNALS__", { value: {}, configurable: true });
  try {
    render(<MailPage openPage={() => {}} />);
    await openMessage("Planning");
    await askAssistant("Draft a task");
    fireEvent.change(await screen.findByLabelText("Task title"), { target: { value: "Review" } });
    expect(tasks).toHaveLength(0);
    fireEvent.click(screen.getByText("Add to board"));
    await screen.findByText("Task added to the board");
    expect(tasks).toEqual([{ change: { op: "add", title: "Review", note: "Check the dates" } }]);
  } finally {
    if (old) Object.defineProperty(window, "__TAURI_INTERNALS__", old);
    else Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
  }
});

test("the contact sheet enriches only an exact address and starts a separate message", async () => {
  connected = true;
  render(<MailPage openPage={() => {}} />);
  await openMessage("Planning");
  fireEvent.click(screen.getByTitle("ann@org.com"));
  await waitFor(() => expect(searches).toHaveLength(1));
  expect(screen.queryByText("Engineer")).toBeNull();
  fireEvent.click(screen.getByTitle("ivan@org.com"));
  await screen.findByText("Engineer");
  expect(screen.getByText("401")).toBeTruthy();
  fireEvent.click(screen.getByText("New email"));
  expect((screen.getByLabelText("Subject") as HTMLInputElement).value).toBe("");
  fireEvent.click(screen.getByText("Review message"));
  expect(submissions).toHaveLength(0);
  fireEvent.click(screen.getByText("Send"));
  await screen.findByText("Message sent");
  expect(submissions[0]).toMatchObject({ to: ["ivan@org.com"], cc: [], bcc: [], source: null });
});

test("the address book adds multiple contacts and group members to Cc without replacing the draft", async () => {
  connected = true;
  render(<MailPage openPage={() => {}} />);
  await screen.findByText("Planning");
  fireEvent.click(screen.getByLabelText("New message"));
  fireEvent.change(screen.getByLabelText("Message"), { target: { value: "Draft body" } });
  fireEvent.click(screen.getByLabelText("Contacts · Cc"));
  const picker = within(screen.getByRole("dialog", { name: "Contacts · Cc" }));
  fireEvent.click(picker.getByLabelText("Add ann@org.com"));
  fireEvent.click(picker.getByText("Alex"));
  const members = picker.getByText("Distribution list members").closest("button")!;
  await waitFor(() => expect(members.disabled).toBe(false));
  fireEvent.click(members);
  fireEvent.click(await picker.findByLabelText("Add member@org.com"));
  fireEvent.click(picker.getByText("Done"));
  const cc = within(screen.getByRole("group", { name: "Cc" }));
  expect(cc.getByText("Ann")).toBeTruthy();
  expect(cc.getByText("Group member")).toBeTruthy();
  expect((screen.getByLabelText("Message") as HTMLTextAreaElement).value).toBe("Draft body");
  fireEvent.click(screen.getByLabelText("Contacts · Bcc"));
  expect(screen.queryByLabelText("Add ann@org.com")).toBeNull();
  fireEvent.click(screen.getByText("Done"));
});

test("a missing EWS endpoint leaves the group address usable", async () => {
  connected = true;
  render(<MailPage openPage={() => {}} />);
  await screen.findByText("Planning");
  fireEvent.click(screen.getByLabelText("New message"));
  fireEvent.click(screen.getByLabelText("Contacts · To"));
  const picker = within(screen.getByRole("dialog", { name: "Contacts · To" }));
  fireEvent.click(picker.getByText("Ann"));
  const members = picker.getByText("Distribution list members").closest("button")!;
  await waitFor(() => expect(members.disabled).toBe(false));
  fireEvent.click(members);
  await picker.findByText(/Members unavailable/);
  fireEvent.click(picker.getByLabelText("Add ann@org.com"));
  fireEvent.click(picker.getByText("Done"));
  expect(within(screen.getByRole("group", { name: "To" })).getByText("Ann")).toBeTruthy();
});

test("directory contacts can be starred and reopened without storing profile details", async () => {
  connected = true;
  render(<MailPage openPage={() => {}} />);
  await screen.findByText("Planning");
  fireEvent.click(screen.getByTitle("Contacts"));
  expect(screen.getByText("From messages in this folder")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Name or email address"), { target: { value: "Пет" } });
  fireEvent.click(await screen.findByText("Петров Иван"));
  fireEvent.click(screen.getByLabelText("Add to favorites"));
  await screen.findByLabelText("Remove from favorites");
  expect(settings).toEqual({ ...defaults, favorites: [{ name: "Петров Иван", address: "ivan@example.org" }] });
  fireEvent.click(screen.getByText("Back to list"));
  expect(screen.getByText("Favorites")).toBeTruthy();
  fireEvent.click(screen.getByText("Петров Иван"));
  fireEvent.click(screen.getByLabelText("Remove from favorites"));
  await waitFor(() => expect(settings.favorites).toEqual([]));
});

test("writing from an expanded recipient keeps an existing draft until confirmed", async () => {
  connected = true;
  render(<MailPage openPage={() => {}} />);
  await openMessage("Planning");
  fireEvent.click(screen.getByLabelText("New message"));
  fireEvent.change(screen.getByLabelText("Message"), { target: { value: "Keep me" } });
  fireEvent.click(screen.getByLabelText("Close"));
  fireEvent.click(screen.getByText("Cc"));
  fireEvent.click(screen.getByText("ann@org.com"));
  fireEvent.click(screen.getByText("New email"));
  fireEvent.click(screen.getByText("Continue writing"));
  expect(screen.getByDisplayValue("Keep me")).toBeTruthy();
  expect(submissions).toHaveLength(0);
});

test("reply to one recipient from Cc and review without submitting", async () => {
  connected = true;
  render(<MailPage openPage={() => {}} />);
  await openMessage("Planning");
  expect(screen.getByTitle("ivan@org.com").textContent).toBe("Иванов Иван Иванович");
  fireEvent.click(screen.getByTitle("ann@org.com"));
  fireEvent.click(screen.getByLabelText("Reply to ann@org.com"));
  fireEvent.click(screen.getByRole("button", { name: "Review message" }));
  expect(submissions).toHaveLength(0);
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await screen.findByText("Message sent");
  expect(submissions[0]).toMatchObject({ to: ["ann@org.com"], cc: [], bcc: [], source: { reply: "1" } });
});

test("reply all uses Reply-To, removes own addresses and duplicates, retries with the same id", async () => {
  connected = true;
  render(<MailPage openPage={() => {}} />);
  await openMessage("Planning");
  fireEvent.click(screen.getByText("Reply all"));
  fireEvent.click(await screen.findByRole("button", { name: "Review message" }));
  fail = true;
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await screen.findByRole("alert");
  fail = false;
  fireEvent.click(screen.getByText("Retry sending"));
  await screen.findByText("Message sent");
  expect(submissions).toHaveLength(2);
  expect(submissions[0]).toMatchObject({ to: ["reply@org.com", "ivan@org.com"], cc: ["ann@org.com"], subject: "Re: Planning" });
  expect(submissions[1]).toEqual(submissions[0]);
});

test("list formatting stops at the last selected line and converts or clears prefixes", async () => {
  const { formatSelection } = await import("../lib/pages/mailFormat");
  const body = "А\nБ\nВ";
  const numbered = formatSelection(body, 0, 4, "numbers");
  expect(numbered.body).toBe("1. А\n2. Б\nВ");
  const bullets = formatSelection(numbered.body, 0, numbered.end, "bullets");
  expect(bullets.body).toBe("- А\n- Б\nВ");
  expect(formatSelection(bullets.body, 0, bullets.end, "bullets").body).toBe(body);
  const link = formatSelection("Пример", 0, 6, "insertLink");
  expect(link.body.slice(link.start, link.end)).toBe("https://");
  const italic = formatSelection("Пример", 0, 6, "italic");
  expect(formatSelection(italic.body, italic.start, italic.end, "italic").body).toBe("Пример");
});

test("formatting selected text survives autosave and sends only after reviewing the rendered body", async () => {
  connected = true;
  const page = render(<MailPage openPage={() => {}} />);
  await openMessage("Planning");
  fireEvent.click(screen.getByText("Reply"));
  const body = screen.getByLabelText("Message") as HTMLTextAreaElement;
  fireEvent.change(body, { target: { value: "Plan" } });
  body.setSelectionRange(0, 4);
  fireEvent.click(screen.getByLabelText("Bold"));
  expect(body.value).toBe("**Plan**");
  fireEvent.click(screen.getByLabelText("Close"));
  await waitFor(() => expect(localDraft?.markdown).toBe(true));
  page.unmount();
  render(<MailPage openPage={() => {}} />);
  fireEvent.click(await screen.findByText("Continue writing"));
  fireEvent.click(screen.getByText("Review message"));
  expect((await screen.findByText("Plan")).tagName).toBe("STRONG");
  expect(submissions).toHaveLength(0);
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await screen.findByText("Message sent");
  expect(submissions[0]).toMatchObject({ body: "**Plan**", markdown: true, source: { reply: "1" } });
});

test("a rejected link blocks sending until the user edits the draft", async () => {
  connected = true;
  render(<MailPage openPage={() => {}} />);
  await openMessage("Planning");
  fireEvent.click(screen.getByText("Reply"));
  fireEvent.click(screen.getByLabelText("Insert link"));
  expect((screen.getByLabelText("Message") as HTMLTextAreaElement).value).toBe("[Link text](https://)");
  fireEvent.click(screen.getByText("Review message"));
  await screen.findByRole("alert");
  expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(true);
  expect(submissions).toHaveLength(0);
});

test("autosave restores an unfinished reply and attachments without sending, then clears on discard", async () => {
  connected = true;
  const page = render(<MailPage openPage={() => {}} />);
  await openMessage("Planning");
  fireEvent.click(screen.getByText("Reply"));
  fireEvent.change(screen.getByLabelText("Message"), { target: { value: "Not finished" } });
  fireEvent.change(screen.getByRole("textbox", { name: "Cc" }), { target: { value: "unfinished@" } });
  const input = document.querySelector<HTMLInputElement>('.mail-compose input[type="file"]')!;
  fireEvent.change(input, { target: { files: [new File(["abc"], "local.txt")] } });
  fireEvent.click(screen.getByLabelText("Close"));
  await waitFor(() => expect(localDraft?.body).toBe("Not finished"));
  expect(localDraft?.source).toEqual({ reply: "1" });
  expect(localDraft?.files).toEqual([{ name: "local.txt", data: "YWJj" }]);
  page.unmount();
  render(<MailPage openPage={() => {}} />);
  fireEvent.click(await screen.findByText("Continue writing"));
  expect(screen.getByDisplayValue("unfinished@")).toBeTruthy();
  expect(screen.getByDisplayValue("Not finished")).toBeTruthy();
  expect(screen.getByText("local.txt")).toBeTruthy();
  expect(submissions).toHaveLength(0);
  expect(drafts).toHaveLength(0);
  fireEvent.click(screen.getByText("Discard draft"));
  await waitFor(() => expect(localDraft).toBeNull());
});

test("forward autosaves while editing and a restored uncertain send reuses the same client ID", async () => {
  connected = true;
  const page = render(<MailPage openPage={() => {}} />);
  await openMessage("Planning");
  fireEvent.click(screen.getByText("Forward"));
  fireEvent.change(screen.getByRole("textbox", { name: "To" }), { target: { value: "team@org.com" } });
  await screen.findByText("Draft saved on this device", {}, { timeout: 5000 });
  expect(localDraft?.source).toEqual({ forward: "1" });
  fireEvent.click(screen.getByText("Review message"));
  fail = true;
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await screen.findByText("Retry sending");
  page.unmount();
  fail = false;
  render(<MailPage openPage={() => {}} />);
  fireEvent.click(await screen.findByText("Continue writing"));
  expect(submissions).toHaveLength(1);
  fireEvent.click(screen.getByText("Retry sending"));
  await screen.findByText("Message sent");
  expect(submissions[1]).toMatchObject({ clientId: (submissions[0] as { clientId: string }).clientId });
  expect(localDraft).toBeNull();
});

test("closing an untouched editor leaves the inbox ready for a reply", async () => {
  connected = true;
  render(<MailPage openPage={() => {}} />);
  await openMessage("Planning");
  fireEvent.click(screen.getByLabelText("New message"));
  fireEvent.click(screen.getByLabelText("Close"));
  expect(screen.queryByLabelText("Draft")).toBeNull();
  fireEvent.click(screen.getByText("Reply"));
  expect(screen.getByRole("dialog")).toBeTruthy();
  expect(localDraft).toBeNull();
});

test("switching folders after closing a reply keeps the text and its original source", async () => {
  connected = true;
  render(<MailPage openPage={() => {}} />);
  await openMessage("Planning");
  fireEvent.click(screen.getByText("Reply"));
  fireEvent.change(screen.getByLabelText("Message"), { target: { value: "Keep my reply" } });
  fireEvent.click(screen.getByLabelText("Close"));
  const folders = screen.getByTitle("Folders");
  await waitFor(() => expect(folders.hasAttribute("aria-disabled")).toBe(false));
  fireEvent.click(folders);
  fireEvent.click(await screen.findByRole("option", { name: "Sent" }));
  await screen.findByText("Sent item");
  expect(screen.queryByText("Local draft restored")).toBeNull();
  fireEvent.click(screen.getByLabelText("Draft"));
  expect(screen.getByDisplayValue("Keep my reply")).toBeTruthy();
  expect(localDraft?.source).toEqual({ reply: "1" });
});

test("a failed autosave protects the draft across reads and retries on close", async () => {
  connected = true;
  autosaveFailed = true;
  render(<MailPage openPage={() => {}} />);
  await screen.findByText("Planning");
  fireEvent.click(screen.getByLabelText("New message"));
  fireEvent.change(screen.getByLabelText("Message"), { target: { value: "Try again" } });
  fireEvent.click(screen.getByLabelText("Close"));
  await screen.findByText(/Draft not saved/);
  const refresh = screen.getByTitle("Refresh folder") as HTMLButtonElement;
  expect(refresh.disabled).toBe(true);
  await openMessage("Invoice");
  expect(screen.getByRole("complementary").getAttribute("aria-label")).toBe("Invoice");
  fireEvent.click(screen.getByLabelText("Draft"));
  expect(screen.getByDisplayValue("Try again")).toBeTruthy();
  autosaveFailed = false;
  fireEvent.click(screen.getByRole("dialog").querySelector(".modal-close")!);
  await waitFor(() => expect(refresh.disabled).toBe(false));
  expect(localDraft?.body).toBe("Try again");
});

test("a closed draft survives refresh and deletion, and replacement requires a choice", async () => {
  connected = true;
  render(<MailPage openPage={() => {}} />);
  await screen.findByText("Planning");
  fireEvent.click(screen.getByLabelText("New message"));
  fireEvent.change(screen.getByLabelText("Message"), { target: { value: "Keep me" } });
  fireEvent.click(screen.getByLabelText("Close"));
  const refresh = screen.getByTitle("Refresh folder") as HTMLButtonElement;
  await waitFor(() => expect(refresh.disabled).toBe(false));
  fireEvent.click(refresh);
  await waitFor(() => expect(reads).toBe(2));
  await openMessage("Invoice");
  fireEvent.click(screen.getByLabelText("Move to Deleted Items"));
  await screen.findByText("Moved to Deleted Items — 1 of 1");
  await openMessage("Planning");
  fireEvent.click(screen.getByText("Reply"));
  fireEvent.click(screen.getByText("Continue writing"));
  expect(screen.getByDisplayValue("Keep me")).toBeTruthy();
  fireEvent.click(screen.getByRole("dialog").querySelector(".modal-close")!);
  fireEvent.click(screen.getByText("Reply"));
  fireEvent.click(screen.getByText("Discard and start new"));
  expect(screen.queryByDisplayValue("Keep me")).toBeNull();
  expect(screen.getByRole("dialog", { name: "Reply" })).toBeTruthy();
  await waitFor(() => expect(localDraft).toBeNull());
});

test("new mail keeps a draft and collapses large pasted lists with searchable names", async () => {
  connected = true;
  render(<MailPage openPage={() => {}} />);
  await screen.findByText("Planning");
  fireEvent.click(screen.getByLabelText("New message"));
  const value = Array.from({ length: 1000 }, (_, i) => '"Family, Person ' + i + '" <p' + i + '@org.com>').join("; ");
  fireEvent.paste(screen.getByRole("textbox", { name: "To" }), { clipboardData: { getData: () => value } });
  expect(screen.getByText("Family, Person 7")).toBeTruthy();
  expect(screen.queryByText("Family, Person 8")).toBeNull();
  expect(screen.queryByText("Family, Person 999")).toBeNull();
  fireEvent.click(screen.getByText("+992 more"));
  fireEvent.change(screen.getByLabelText("Find by name or address"), { target: { value: "p999@" } });
  expect(screen.getByText("Family, Person 999")).toBeTruthy();
  fireEvent.click(screen.getByLabelText("Close"));
  fireEvent.click(screen.getByLabelText("Draft"));
  expect(screen.getByText("+992 more")).toBeTruthy();
  expect(submissions).toHaveLength(0);
});

test("Reply uses Reply-To only, while clicking the author targets their actual address", async () => {
  connected = true;
  render(<MailPage openPage={() => {}} />);
  await openMessage("Planning");
  for (const [label, address] of [["Reply", "reply@org.com"], ["Reply to alex@org.com", "alex@org.com"]]) {
    if (address === "alex@org.com") fireEvent.click(screen.getByLabelText("Open contact alex@org.com"));
    fireEvent.click(screen.getByRole("button", { name: label }));
    fireEvent.click(screen.getByRole("button", { name: "Review message" }));
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByText("Message sent");
    expect(submissions.at(-1)).toMatchObject({ to: [address], cc: [], bcc: [] });
  }
});

test("forward starts empty, blocks invalid recipients, and preserves blind copies and files", async () => {
  connected = true;
  const { container } = render(<MailPage openPage={() => {}} />);
  await openMessage("Planning");
  fireEvent.click(screen.getByText("Forward"));
  fireEvent.click(screen.getByRole("button", { name: "Review message" }));
  expect(screen.getByRole("alert")).toBeTruthy();
  fireEvent.change(screen.getByRole("textbox", { name: "To" }), { target: { value: "test@org.com" } });
  fireEvent.change(screen.getByRole("textbox", { name: "Bcc" }), { target: { value: "other@org.com" } });
  fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: [new File(["abc"], "test.txt")] } });
  fireEvent.click(screen.getByRole("button", { name: "Review message" }));
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await screen.findByText("Message sent");
  expect(submissions[0]).toMatchObject({ to: ["test@org.com"], cc: [], bcc: ["other@org.com"], source: { forward: "1" },
    files: [{ name: "test.txt", data: "YWJj" }] });
});

test("the plain part naming an image by its alt still matches the html", async () => {
  const { mailHtml, matchesPreview } = await import("../lib/pages/mailHtml");
  const tree = mailHtml('<img src="cid:logo" alt="Corporate Wowtax"><p>feat(WOWTAX-8554): add tests</p>')!;
  expect(matchesPreview("        [Corporate Wowtax]\r\nfeat(WOWTAX-8554): add tests", tree)).toBe(true);
  expect(matchesPreview("Other project\r\nfeat(WOWTAX-8554): add tests", tree)).toBe(false);
});

test("after deleting the lower row a mismatched HTML body cannot replace the upper row or its attachments", async () => {
  connected = true;
  htmlAvailable = true;
  render(<MailPage openPage={() => {}} />);
  await openMessage("Invoice");
  expect(document.querySelector(".mail-html")?.textContent).toBe("EUR");
  fireEvent.click(screen.getByLabelText("Move to Deleted Items"));
  await screen.findByText("Moved to Deleted Items — 1 of 1");
  wrongHtml = true;
  fireEvent.click(screen.getByText("Planning"));
  const retry = await screen.findByRole("button", { name: "Formatted view" });
  expect(requests.at(-1)).toEqual({ kind: "html", session: "test", id: "1" });
  expect(screen.getByRole("complementary").getAttribute("aria-label")).toBe("Planning");
  expect(document.querySelector(".mail-text")?.textContent).toBe(snapshot.messages[0].text);
  expect(document.querySelector(".mail-html")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Save notes.pdf" }));
  await screen.findByText("Saved");
  expect(saved).toEqual([{ session: "test", message: "1", attachment: "a1" }]);
  expect(screen.queryByText("Invoice")).toBeNull();
  wrongHtml = false;
  fireEvent.click(retry);
  await screen.findByText("Report");
  expect(document.querySelector(".mail-html")?.textContent).not.toContain("EUR");
});

test("matching the message body tolerates HTML markup and link destinations, but not a quoted copy", async () => {
  const { mailHtml, matchesPreview } = await import("../lib/pages/mailHtml");
  const tree = mailHtml('<p>Добрый <b>день!</b></p><a href="https://example.org">Отчёт</a><p>Готов</p>')!;
  expect(matchesPreview("Добрый день!\r\nОтчёт <https://example.org> Готов", tree)).toBe(true);
  expect(matchesPreview("Добрый день! Отч", tree)).toBe(true);
  expect(matchesPreview("Отчёт готов", tree)).toBe(false);
  const withBox = mailHtml('<p>Report</p><img src="https://x/a.png" alt="Jenkins Git Pr User marked the pull request as APPROVED" width="20" height="20">')!;
  expect(matchesPreview("Report [Jenkins Git Pr User marked the pull request as APPROVED]", withBox)).toBe(true);
  const mention = mailHtml('<p>Запускает @Кузьмин Кирилл Сергеевич</p><p>10 января</p>')!;
  expect(matchesPreview("Запускает @Кузьмин Кирилл Сергеевич<mailto:KSKuzmin@alfabank.ru>\r\n\r\n10 января", mention)).toBe(true);
  const { matchesMailFetch } = await import("../lib/pages/mail");
  const row = snapshot.messages[0];
  expect(matchesMailFetch(row, { id: row.id })).toBe(true);
  expect(matchesMailFetch(row, { id: "2" })).toBe(false);
  expect(matchesMailFetch(row, { id: row.id, subject: "Invoice" })).toBe(false);
  expect(matchesMailFetch(row, { id: row.id, received: 456000 })).toBe(false);
});

test("trash moves on confirmation, keeps a rejected message, and offers a way back", async () => {
  connected = true;
  render(<MailPage openPage={() => {}} />);
  await openMessage("Planning");
  fail = true;
  fireEvent.click(screen.getByLabelText("Move to Deleted Items"));
  await screen.findByRole("alert");
  expect(screen.getByRole("complementary")).toBeTruthy();
  fail = false;
  fireEvent.click(screen.getByLabelText("Move to Deleted Items"));
  fireEvent.click(await screen.findByText("Open folder"));
  expect(requests.at(-2)).toEqual({ kind: "move", session: "test", ids: ["1"], destination: "trash" });
  await openMessage("Planning");
  expect(screen.queryByLabelText("Move to Deleted Items")).toBeNull();
  fireEvent.click(screen.getByTitle("Move to folder"));
  expect(screen.queryByRole("option", { name: "Outbox" })).toBeNull();
  fireEvent.click(await screen.findByRole("option", { name: "Inbox" }));
  await screen.findByText("Moved to Inbox — 1 of 1");
  expect(requests.at(-1)).toEqual({ kind: "move", session: "trash-session", ids: ["1"], destination: "in" });
});

test("bulk marking skips unchanged mail and keeps only rejected rows selected for retry", async () => {
  connected = true;
  render(<MailPage openPage={() => {}} />);
  await screen.findByText("Planning");
  async function mark(name: string) {
    fireEvent.click(screen.getByText("Mark"));
    fireEvent.click(await screen.findByRole("option", { name }));
  }
  fireEvent.click(screen.getByLabelText("Select messages"));
  fireEvent.click(screen.getByText("Select all"));
  await mark("Mark as read");
  await waitFor(() => expect(screen.queryByRole("checkbox")).toBeNull());
  expect(requests.at(-1)).toEqual({ kind: "setMany", session: "test", ids: ["1"], change: { read: true } });

  fireEvent.click(screen.getByLabelText("Select messages"));
  fireEvent.click(screen.getByText("Select all"));
  fail = true;
  await mark("Flag message");
  await screen.findByRole("alert");
  expect(requests.at(-1)).toEqual({ kind: "setMany", session: "test", ids: ["1", "2"], change: { flag: true } });
  expect(screen.getByRole("checkbox", { name: /Planning/ }).getAttribute("aria-checked")).toBe("false");
  expect(screen.getByRole("checkbox", { name: /Invoice/ }).getAttribute("aria-checked")).toBe("true");
  fail = false;
  await mark("Flag message");
  await waitFor(() => expect(screen.queryByRole("checkbox")).toBeNull());
  expect(requests.at(-1)).toEqual({ kind: "setMany", session: "test", ids: ["2"], change: { flag: true } });
  expect(screen.getAllByLabelText("Flagged")).toHaveLength(2);
});

test("a partial bulk move only removes confirmed messages and keeps the rest checked", async () => {
  connected = true;
  render(<MailPage openPage={() => {}} />);
  await screen.findByText("Planning");
  fireEvent.click(screen.getByLabelText("Select messages"));
  fireEvent.click(screen.getByText("Planning"));
  fireEvent.click(screen.getByText("Invoice"));
  fireEvent.click(screen.getByLabelText("Move to Deleted Items"));
  await screen.findByText("Moved to Deleted Items — 1 of 2");
  expect(requests.at(-1)).toEqual({ kind: "move", session: "test", ids: ["1", "2"], destination: "trash" });
  expect(screen.queryByText("Planning")).toBeNull();
  expect(screen.getByRole("checkbox", { name: /Invoice/ }).getAttribute("aria-checked")).toBe("true");
  fireEvent.click(screen.getByLabelText("Stop selecting"));
  expect(screen.queryByRole("checkbox")).toBeNull();
});

test("follow-up flags combine with unread filtering and only change on confirmation", async () => {
  connected = true;
  render(<MailPage openPage={() => {}} />);
  await openMessage("Planning");
  fail = true;
  fireEvent.click(screen.getByLabelText("Flag message"));
  await screen.findByRole("alert");
  expect(screen.queryByLabelText("Flagged")).toBeNull();
  fail = false;
  fireEvent.click(screen.getByLabelText("Flag message"));
  await screen.findByLabelText("Flagged");
  expect(requests.at(-1)).toEqual({ kind: "setFlag", session: "test", id: "1", flagged: true });
  fireEvent.click(screen.getByLabelText("Flagged only"));
  expect(screen.queryByText("Invoice")).toBeNull();
  fireEvent.click(screen.getByText("Unread"));
  expect(screen.getByLabelText("Unread message")).toBeTruthy();
  fireEvent.click(screen.getByLabelText("Remove flag"));
  await waitFor(() => expect(screen.queryByText("Planning")).toBeNull());
  expect(requests.at(-1)).toEqual({ kind: "setFlag", session: "test", id: "1", flagged: false });
});

test("plain text stays readable without an alert when automatic formatting fails, and manual retry works", async () => {
  connected = true;
  render(<MailPage openPage={() => {}} />);
  await openMessage("Planning");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByRole("complementary").textContent).toContain("<img");
  fireEvent.click(screen.getByRole("button", { name: "Formatted view" }));
  await screen.findByRole("alert");
  htmlAvailable = true;
  fireEvent.click(screen.getByRole("button", { name: "Formatted view" }));
  await screen.findByText("Report");
  fireEvent.click(screen.getByRole("button", { name: "Plain text" }));
  expect(requests.filter((r) => r.kind === "html")).toHaveLength(3);
  fireEvent.click(screen.getByRole("button", { name: "Back to list" }));
  await openMessage("Planning");
  expect(screen.getByText("Report")).toBeTruthy();
});

test("formatted mail preserves tables, strips active content and loads only a selected CID", async () => {
  connected = true;
  render(<MailPage openPage={() => {}} />);
  htmlAvailable = true;
  await openMessage("Planning");
  expect(requests.at(-1)).toEqual({ kind: "html", session: "test", id: "1" });
  await screen.findByText("Report");
  expect(screen.getByText("team").tagName).toBe("B");
  const content = document.querySelector(".mail-html")!;
  expect(content.querySelector("script,iframe,svg image,img,a,[class=modal],[onclick],[srcset],#bad")).toBeNull();
  expect(content.querySelector("style")).toBeNull();
  expect((content.querySelector("p") as HTMLElement).style.color).toBe("red");
  expect(content.querySelectorAll("svg").length).toBe(content.querySelectorAll("button svg").length);
  expect(content.querySelector("td")?.textContent).toBe("Report");
  expect(requests.some((r) => r.kind === "inline")).toBe(false);
  fireEvent.click(screen.getByText("Show image Photo"));
  const image = await screen.findByAltText("Photo");
  expect(image.getAttribute("src")).toBe("data:image/png;base64,YWJj");
  expect(requests.at(-1)).toEqual({ kind: "inline", session: "test", id: "1", attachment: "picture" });
  fireEvent.click(screen.getByRole("button", { name: "Plain text" }));
  expect(document.querySelector("img")).toBeNull();
  expect(screen.getByRole("complementary").textContent).toContain("<img");
  expect(screen.getByLabelText("Unread message")).toBeTruthy();
});

test("a click opens a message behind a spinner and plain text takes over after five seconds", async () => {
  connected = true;
  htmlAvailable = true;
  const start = window.setTimeout;
  const cancel = window.clearTimeout;
  const clock = new Map<number, () => void>();
  let next = -1;
  window.setTimeout = ((fn, ms, ...args) => {
    if (ms !== 5000) return start.call(window, fn, ms, ...args);
    clock.set(--next, fn);
    return next;
  }) as typeof window.setTimeout;
  window.clearTimeout = (id) => {
    if (id !== undefined && clock.delete(id)) return;
    cancel.call(window, id);
  };
  let release: () => void = () => {};
  htmlGate = new Promise<void>((resolve) => { release = resolve; });
  try {
    render(<MailPage openPage={() => {}} />);
    await screen.findByText("Planning");
    fireEvent.click(screen.getByText("Planning"));
    expect(screen.getByRole("status").getAttribute("aria-label")).toBe("Loading message…");
    expect(document.querySelector(".mail-text")).toBeNull();
    await waitFor(() => expect(clock.size).toBe(1));
    await act(async () => { for (const tick of clock.values()) tick(); });
    await waitFor(() => expect(document.querySelector(".mail-text")?.textContent).toContain("<img"));
    expect(screen.queryByRole("status")).toBeNull();
    expect(document.querySelector(".mail-html")).toBeNull();
    release();
    htmlGate = undefined;
    await screen.findByText("Report");
    expect(document.querySelector(".mail-text")).toBeNull();
  } finally {
    window.setTimeout = start;
    window.clearTimeout = cancel;
    htmlGate = undefined;
  }
});

test("a fork keeps each reply with its descendants and links to the direct parent", async () => {
  connected = true;
  branched = true;
  render(<MailPage openPage={() => {}} />);
  fireEvent.click(await screen.findByText("Messages in thread — 4"));
  expect(Array.from(document.querySelectorAll(".mail-branch .mail-subject"), e => e.textContent))
    .toEqual(["Start", "Reply A", "Follow up", "Reply B"]);
  expect(document.querySelectorAll(".mail-lane.elbow")).toHaveLength(2);
  expect(document.querySelectorAll(".mail-node.from")).toHaveLength(1);
  await openMessage("Reply A");
  fireEvent.click(screen.getByText("Messages in thread — 4"));
  fireEvent.click(screen.getByText("View parent message from Alex"));
  await waitFor(() => expect(screen.getByRole("complementary").getAttribute("aria-label")).toBe("Start"));
  expect(document.querySelectorAll(".mail-branch")).toHaveLength(4);
});

test("missing and ambiguous conversation levels never imply a parent", async () => {
  const { mailThreads, normalizeMail } = await import("../lib/pages/mail");
  const path = "0000000001";
  for (const paths of [[path, path.repeat(3)], [path, path, path.repeat(2)], [path, path + "00"]]) {
    const rows = paths.map((conversationIndex, i) =>
      normalizeMail({ id: String(i), conversation: "thread", conversationIndex }));
    expect(mailThreads(rows, true)[0].tree).toBeUndefined();
  }
});

test("threads use server ids, expand older rows and flatten for filtering and selection", async () => {
  connected = true;
  threaded = true;
  render(<MailPage openPage={() => {}} />);
  const button = await screen.findByText("Messages in thread — 2");
  expect(screen.getAllByText("Planning")).toHaveLength(2);
  expect(screen.queryByText("Invoice")).toBeNull();
  fireEvent.click(button);
  expect(screen.getByText("Invoice")).toBeTruthy();
  fireEvent.click(button);
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "EUR" } });
  expect(screen.getByText("Invoice")).toBeTruthy();
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "" } });
  fireEvent.click(screen.getByLabelText("Select messages"));
  expect(screen.getAllByRole("checkbox")).toHaveLength(3);
  expect(reads).toBe(1);
});

test("the reader trims Outlook spacers without reformatting tables, code or the compose preview", async () => {
  const { MailHtml } = await import("../components/pages/mail/MailHtml");
  const { mailHtml } = await import("../lib/pages/mailHtml");
  const tree = mailHtml(`<div><br><p>&nbsp;</p><p><br></p><p>Hi<br><br> <br>Team</p>
    <div>&nbsp;</div><p>Regards<br>Alex</p><pre>  code\n\n</pre><table><tr><td>&nbsp;</td></tr></table></div>`)!;
  const { container, rerender } = render(<MailHtml tree={tree} separateQuotes />);
  expect(container.querySelectorAll("p")).toHaveLength(2);
  expect(container.querySelectorAll("br")).toHaveLength(3);
  expect(container.querySelector("pre")?.textContent).toBe("  code\n\n");
  expect(container.querySelector("td")?.textContent).toBe("\u00a0");
  rerender(<MailHtml tree={tree} />);
  expect(container.querySelectorAll("br")).toHaveLength(6);
});

test("Outlook history separates nested headers without hiding the signature or merging replies", async () => {
  const { MailHtml } = await import("../components/pages/mail/MailHtml");
  const { mailHtml } = await import("../lib/pages/mailHtml");
  const tree = mailHtml(`<div><p>My signature</p><hr><div><b>От:</b> Анна<br>
    <strong>Отправлено:</strong>&nbsp;вчера<br>Кому: Борис</div>
    <p>First quote</p><table><tr><td>Report</td></tr></table><img src="cid:test" alt="Photo">
    <div><p>From: Bob</p><p>Sent: Monday</p><p>To: Anna</p><p>Second quote</p></div></div>`)!;
  const { rerender } = render(<MailHtml tree={tree} separateQuotes />);
  const buttons = screen.getAllByRole("button", { name: "Previous message" });
  expect(buttons).toHaveLength(2);
  expect(screen.getByText("My signature").closest(".mail-quote")).toBeNull();
  expect(document.querySelector(".mail-html hr")).toBeNull();
  expect(buttons[0].getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByText("First quote")).toBeNull();
  expect(screen.queryByText("Report")).toBeNull();
  fireEvent.click(buttons[0]);
  expect(buttons[0].getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByText("First quote")).toBeTruthy();
  expect(screen.getByText("Report").closest("table")).toBeTruthy();
  expect(screen.getByText("Photo")).toBeTruthy();
  expect(screen.queryByText("Second quote")).toBeNull();
  fireEvent.click(buttons[1]);
  expect(screen.getByText("Second quote")).toBeTruthy();
  fireEvent.click(buttons[0]);
  expect(screen.queryByText("First quote")).toBeNull();
  rerender(<MailHtml tree={tree} />);
  expect(document.querySelector(".mail-quote")).toBeNull();
  expect(document.querySelector(".mail-html hr")).toBeTruthy();
});

test("plain text history respects CRLF and leaves incomplete or unrelated headers alone", async () => {
  const { textSections, htmlSections } = await import("../lib/pages/mailQuotes");
  const { mailHtml } = await import("../lib/pages/mailHtml");
  const quote = "От: Анна\r\nОтправлено: вчера\r\nКому: Иван\r\nТекст";
  expect(textSections("Ответ\r\n\r\n" + quote)).toEqual(["Ответ", quote]);
  const ordinary = "From: London\nTo: Paris\nSent: yesterday";
  expect(textSections(ordinary)).toEqual([ordinary]);
  const tree = mailHtml("<hr>From: London<br>To: Paris<pre>From: A<br>Sent: B<br>To: C</pre>")!;
  expect(htmlSections(tree)).toEqual([tree]);
  const styled = mailHtml("<p>Ответ</p><style>.note{color:red}</style>От: Анна<br>Отправлено: вчера<br>Кому: Иван")!;
  const parts = htmlSections(styled);
  expect(parts).toHaveLength(2);
  expect(JSON.stringify(parts[1])).toContain("От: Анна");
});

test("empty, active-only and over-complex formatted bodies fall back to text", async () => {
  const { mailHtml } = await import("../lib/pages/mailHtml");
  expect(mailHtml('<div><script>alert(1)</script><img src="https://invalid.test/a"></div>')).toBeNull();
  expect(mailHtml("<div>".repeat(100) + "deep")).toBeNull();
  expect(mailHtml("x".repeat(1_048_577))).toBeNull();
  expect(mailHtml('<a href="https://example.org">Read</a>')).toEqual([
    { tag: "a", children: ["Read"], attrs: { href: "https://example.org" } }]);
  expect(mailHtml('<a href="javascript:alert(1)">Read</a>')).toEqual(["Read"]);
  expect(mailHtml('<img src="https://x/logo.png" alt="Corporate Wowtax" width="48" height="48">')).toEqual([{ missing: "Corporate Wowtax", width: 48, height: 48 }]);
  expect(mailHtml('<img src="https://x/a.png" alt="Jenkins Git Pr User marked the pull request as APPROVED" width="20" height="20">')).toEqual([
    { missing: "Jenkins Git Pr User marked the pull request as APPROVED", width: 20, height: 20 }]);
  expect(mailHtml('<img src="https://x/i.png" width="20" height="20">')).toEqual([{ missing: "", width: 20, height: 20 }]);
  expect(mailHtml('<img src="https://x/t.png">')).toBeNull();
});

test("a link of a letter opens outside the window and a remote image keeps its size as a box", async () => {
  const { mailHtml } = await import("../lib/pages/mailHtml");
  const { MailHtml } = await import("../components/pages/mail/MailHtml");
  const tree = mailHtml('<p><a href="https://example.org/pr/1">View pull request</a></p>'
    + '<img src="https://x/a.png" alt="Jenkins Git Pr User marked the pull request as APPROVED" width="20" height="20">')!;
  const { container } = render(<MailHtml tree={tree} />);
  const link = container.querySelector("a")!;
  expect(link.textContent).toBe("View pull request");
  expect(link.getAttribute("href")).toBe("https://example.org/pr/1");
  expect(link.getAttribute("title")).toBe("https://example.org/pr/1");
  fireEvent.click(link);
  await waitFor(() => expect(opened).toContain("https://example.org/pr/1"));
  const box = container.querySelector(".mail-image-box")!;
  expect(box.textContent).toBe("");
  expect(box.getAttribute("title")).toBe("Jenkins Git Pr User marked the pull request as APPROVED");
  expect(box.querySelector("svg")).toBeTruthy();
  expect((box as HTMLElement).style.width).toBe("20px");
});

test("a picture too small for an icon keeps its box alone", async () => {
  const { mailHtml } = await import("../lib/pages/mailHtml");
  const { MailHtml } = await import("../components/pages/mail/MailHtml");
  const tree = mailHtml('<img src="https://x/pixel.png" alt="tracker" width="1" height="1">')!;
  const { container } = render(<MailHtml tree={tree} />);
  const box = container.querySelector(".mail-image-box")!;
  expect(box).toBeTruthy();
  expect(box.querySelector("svg")).toBeNull();
});

test("table layout attributes survive while styles and unknown values are dropped", async () => {
  const { mailHtml } = await import("../lib/pages/mailHtml");
  const { MailHtml } = await import("../components/pages/mail/MailHtml");
  const tree = mailHtml('<table width="600" height="30" cellpadding="0" cellspacing="0" bgcolor="url(x)" style="width:600px; position: fixed">'
    + '<tr><td width="40" colspan="2" valign="middle" onclick="x()">Corporate</td></tr></table>')!;
  const { container } = render(<MailHtml tree={tree} />);
  const table = container.querySelector("table")!;
  expect(table.getAttribute("width")).toBe("600");
  expect(table.getAttribute("height")).toBe("30");
  expect(table.getAttribute("cellpadding")).toBe("0");
  expect(table.getAttribute("cellspacing")).toBe("0");
  expect(table.getAttribute("bgcolor")).toBeNull();
  expect(table.style.width).toBe("600px");
  expect(table.style.position).toBe("");
  const cell = container.querySelector("td")!;
  expect(cell.getAttribute("width")).toBe("40");
  expect(cell.getAttribute("colspan")).toBe("2");
  expect(cell.getAttribute("valign")).toBe("middle");
  expect(cell.getAttribute("onclick")).toBeNull();
});

test("mail CSS keeps the letter's own look and refuses what reaches past it", async () => {
  const { sanitizeStylesheet, sanitizeStyle, styleObject } = await import("../lib/pages/mailCss");
  const sheet = sanitizeStylesheet(`
    body { color: red; background: url(https://track.example/x.png) }
    .card { position: fixed; inset: 0; z-index: 9999; padding: 8px; font: 14px Arial }
    .bad::before { content: "x" }
    .escape { background: \\75 rl(https://evil.example/a.png) }
    .look { color: var(--accent) }
    .old { width: expression(alert(1)) }
    .hack { color: red !ie }
    :root { color: red }
    @import url(https://evil.example/x.css);
    @font-face { font-family: x; src: url(https://evil.example/f.woff) }
    @keyframes fade { from { opacity: 0 } }
    @media (max-width: 600px) { .card { width: 100% } }
  `);
  expect(sheet).toContain(".mail-html body{color:red}");
  expect(sheet).toContain(".mail-html .x-card{padding:8px;font:14px Arial}");
  expect(sheet).toContain("@media (max-width:600px){.mail-html .x-card{width:100%}}");
  for (const refused of ["url(", "var(", "expression", "@import", "@font-face", "@keyframes", "position", "z-index", "content", ":root", ".bad", ".escape", ".look", ".old", ".hack"]) {
    expect(sheet).not.toContain(refused);
  }
  expect(sanitizeStyle("color: red; position: fixed; background: url(//evil); font-size: 14px")).toBe("color:red;font-size:14px");
  expect(sanitizeStyle("color: red !ie")).toBe("");
  expect(styleObject("color: red; background-color: #fff; -webkit-transform: none; z-index: 2")).toEqual({ color: "red", backgroundColor: "#fff" });
  expect(styleObject("position: fixed; background: url(//evil)")).toBeUndefined();
});

test("a letter's stylesheet is scoped to the letter and its classes are renamed", async () => {
  const { mailHtml } = await import("../lib/pages/mailHtml");
  const { MailHtml } = await import("../components/pages/mail/MailHtml");
  const tree = mailHtml('<html><head><style>body{background:url(//evil/x)} .note{color:red;position:fixed}</style></head>'
    + '<body><p class="note btn" style="font-size:14px; z-index:9">Hi</p></body></html>')!;
  const { container } = render(<MailHtml tree={tree} />);
  const style = container.querySelector("style")!;
  expect(style.textContent).toContain(".mail-html .x-note{color:red}");
  expect(style.textContent).not.toContain("url(");
  expect(style.textContent).not.toContain("position");
  const note = container.querySelector("p")!;
  expect(note.getAttribute("class")).toBe("x-note x-btn");
  expect(note.style.fontSize).toBe("14px");
  expect(note.style.zIndex).toBe("");
});

test("settings use a sheet with optional hints and Escape leaves the reader open", async () => {
  connected = true;
  render(<MailPage openPage={() => {}} />);
  await openMessage("Planning");
  fireEvent.click(screen.getByTitle("Mail settings"));
  const panel = screen.getByRole("complementary", { name: "Mail settings" });
  expect(screen.queryByText(/The model provider may receive/)).toBeNull();
  fireEvent.click(panel.querySelectorAll(".info-tip-btn")[2]);
  expect(screen.getByRole("tooltip").textContent).toContain("The model provider may receive");
  fireEvent.keyDown(document, { key: "Escape", code: "Escape" });
  expect(screen.queryByRole("tooltip")).toBeNull();
  expect(panel.isConnected).toBe(true);
  fireEvent.keyDown(document, { key: "Escape", code: "Escape" });
  expect(panel.isConnected).toBe(false);
  expect(screen.getByRole("complementary", { name: "Planning" })).toBeTruthy();
});

test("reading inbox mail with the model is opt-in and requires saving", async () => {
  connected = true;
  render(<MailPage openPage={() => {}} />);
  await screen.findByText("Planning");
  const open = () => fireEvent.click(screen.getByLabelText("Mail settings"));
  const grant = () => screen.getByLabelText("Allow the model to read the inbox");
  const search = () => screen.getByLabelText("Allow the model to search all folders") as HTMLButtonElement;
  open();
  expect(grant().getAttribute("aria-checked")).toBe("false");
  expect(search().disabled).toBe(true);
  fireEvent.click(grant());
  fireEvent.click(screen.getByText("Cancel"));
  expect(settings.modelAccess).toBe(false);
  open();
  fireEvent.click(grant());
  fireEvent.click(screen.getByText("Save"));
  await waitFor(() => expect(settings).toEqual({ ...defaults, modelAccess: true }));
  await waitFor(() => expect(screen.queryByRole("complementary", { name: "Mail settings" })).toBeNull());
  open();
  expect(grant().getAttribute("aria-checked")).toBe("true");
  expect(search().getAttribute("aria-checked")).toBe("false");
  fireEvent.click(search());
  fireEvent.click(screen.getByText("Cancel"));
  expect(settings.modelAllFolders).toBe(false);
  open();
  fireEvent.click(search());
  fireEvent.click(screen.getByText("Save"));
  await waitFor(() => expect(settings.modelAllFolders).toBe(true));
  await waitFor(() => expect(screen.queryByRole("complementary", { name: "Mail settings" })).toBeNull());
  open();
  expect(search().getAttribute("aria-checked")).toBe("true");
  fireEvent.click(grant());
  expect(search().getAttribute("aria-checked")).toBe("false");
  expect(search().disabled).toBe(true);
  fireEvent.click(screen.getByText("Save"));
  await waitFor(() => expect(settings).toEqual(defaults));
});

test("mail settings persist after save, apply the initial period on next open and sign drafts once", async () => {
  connected = true;
  const page = render(<MailPage openPage={() => {}} />);
  await screen.findByText("Planning");
  fireEvent.click(screen.getByLabelText("Mail settings"));
  fireEvent.click(screen.getByTitle("Mark as read"));
  fireEvent.click(await screen.findByRole("option", { name: "After 3 seconds" }));
  fireEvent.click(screen.getByTitle("Initial time range"));
  fireEvent.click(await screen.findByRole("option", { name: "Last month" }));
  fireEvent.change(screen.getByLabelText("Signature"), { target: { value: "Regards,\nAlex" } });
  fail = true;
  fireEvent.click(screen.getByText("Save"));
  await screen.findByRole("alert");
  expect(settings).toEqual(defaults);
  fail = false;
  fireEvent.click(screen.getByText("Save"));
  await waitFor(() => expect(screen.queryByRole("complementary", { name: "Mail settings" })).toBeNull());
  expect(settings).toEqual({ ...defaults, readMode: "delayed", period: "month", signature: "Regards,\nAlex" });
  expect(reads).toBe(1);
  fireEvent.click(screen.getByLabelText("New message"));
  expect((screen.getByLabelText("Message") as HTMLTextAreaElement).value).toBe("\n\nRegards,\nAlex");
  fireEvent.click(screen.getByLabelText("Close"));
  fireEvent.click(screen.getByLabelText("New message"));
  expect((screen.getByLabelText("Message") as HTMLTextAreaElement).value).toBe("\n\nRegards,\nAlex");
  page.unmount();
  render(<MailPage openPage={() => {}} />);
  await screen.findByText("Planning");
  expect(requests.at(-1)).toEqual({ kind: "open", folder: null, period: "month" });
});

test("immediate marking keeps the unread reader open and respects a manual reversal", async () => {
  connected = true;
  settings = { ...defaults, readMode: "immediate" };
  const focus = document.hasFocus;
  document.hasFocus = () => true;
  try {
    render(<MailPage openPage={() => {}} />);
    await screen.findByText("Planning");
    fireEvent.click(screen.getByRole("tab", { name: "Unread" }));
    fireEvent.click(screen.getByText("Planning"));
    fireEvent.click(await screen.findByLabelText("Mark as unread"));
    await screen.findByLabelText("Mark as read");
    expect(screen.getByLabelText("Unread message")).toBeTruthy();
    expect(requests.filter((r) => r.kind === "setRead").map((r) => r.read)).toEqual([true, false]);
  } finally {
    document.hasFocus = focus;
  }
});

test("three-second marking requires uninterrupted foreground viewing of the same unread message", async () => {
  connected = true;
  settings = { ...defaults, readMode: "delayed" };
  const focus = document.hasFocus;
  const start = window.setTimeout;
  const cancel = window.clearTimeout;
  const clock = new Map<number, () => void>();
  let next = -1;
  document.hasFocus = () => true;
  window.setTimeout = ((fn, ms, ...args) => {
    if (ms !== 3000) return start.call(window, fn, ms, ...args);
    clock.set(--next, fn);
    return next;
  }) as typeof window.setTimeout;
  window.clearTimeout = (id) => {
    if (id !== undefined && clock.delete(id)) return;
    cancel.call(window, id);
  };
  try {
    const page = render(<MailPage openPage={() => {}} />);
    await openMessage("Planning");
    await waitFor(() => expect(clock.size).toBe(1));
    fireEvent.click(screen.getByText("Invoice"));
    expect(clock.size).toBe(0);
    await openMessage("Planning");
    await waitFor(() => expect(clock.size).toBe(1));
    fireEvent.blur(window);
    expect(clock.size).toBe(0);
    fireEvent.focus(window);
    expect(clock.size).toBe(1);
    page.rerender(<MailPage visible={false} openPage={() => {}} />);
    expect(clock.size).toBe(0);
    page.rerender(<MailPage visible openPage={() => {}} />);
    expect(clock.size).toBe(1);
    expect(requests.map((r) => r.kind)).toEqual(["open", "html", "html", "html"]);
    fireEvent.click(screen.getByTitle("ann@org.com"));
    await act(async () => { for (const tick of clock.values()) tick(); });
    await screen.findByLabelText("Mark as unread");
    expect((screen.getByLabelText("Reply to ann@org.com") as HTMLButtonElement).disabled).toBe(false);
    expect(requests.at(-1)).toEqual({ kind: "setRead", session: "test", id: "1", read: true });
    expect(clock.size).toBe(0);
  } finally {
    window.setTimeout = start;
    window.clearTimeout = cancel;
    document.hasFocus = focus;
  }
});

test("background updates refresh an idle inbox and preserve the open reader", async () => {
  connected = true;
  render(<MailPage openPage={() => {}} />);
  await screen.findByText("Planning");
  fireEvent.click(screen.getByLabelText("Mail settings"));
  const alerts = screen.getByLabelText("System notifications") as HTMLButtonElement;
  expect(alerts.disabled).toBe(true);
  fireEvent.click(screen.getByLabelText("Check inbox in the background"));
  fireEvent.click(alerts);
  fireEvent.click(screen.getByText("Save"));
  await waitFor(() => expect(mailListeners.size).toBe(1));
  expect(settings).toEqual({ ...defaults, background: true, notifications: true });
  signal(true);
  await waitFor(() => expect(reads).toBe(2));
  await openMessage("Planning");
  signal(true);
  await screen.findByLabelText("Inbox changed. Refresh");
  expect(screen.getAllByText("Planning")).toHaveLength(2);
  expect(requests.map((r) => r.kind)).toEqual(["open", "open", "html"]);
});

test("the badge re-reads on signals and only alerts for new mail", async () => {
  const { useMailBadge } = await import("../hooks/pages/useMailBadge");
  badge = 3;
  const hook = renderHook((on: boolean) => useMailBadge(on), { initialProps: true });
  await waitFor(() => expect(hook.result.current).toBe(3));
  badge = 1;
  signal(false);
  await waitFor(() => expect(hook.result.current).toBe(1));
  expect(notifyInBackground).not.toHaveBeenCalled();
  signal(true, true);
  expect(notifyInBackground.mock.calls).toEqual([["Mail", "New mail in your inbox"]]);
  hook.rerender(false);
  expect(hook.result.current).toBeNull();
  expect(mailListeners.size).toBe(0);
});

test("an inbox update keeps additional pages even with fewer than 100 messages", async () => {
  connected = true;
  settings = { ...defaults, background: true };
  render(<MailPage openPage={() => {}} />);
  fireEvent.click(await screen.findByText("Load more"));
  await screen.findByText("Older");
  signal(true);
  fireEvent.click(await screen.findByLabelText("Inbox changed. Refresh"));
  await waitFor(() => expect(screen.queryByText("Older")).toBeNull());
  expect(requests.map((request) => request.kind)).toEqual(["open", "more", "open"]);
});

test("offline inbox is opt-in and read-only until a successful refresh", async () => {
  connected = true;
  const page = render(<MailPage openPage={() => {}} />);
  await screen.findByText("Planning");
  expect(cacheReads).toBe(0);
  fireEvent.click(screen.getByLabelText("Mail settings"));
  fireEvent.click(screen.getByLabelText("Read inbox offline"));
  fireEvent.click(screen.getByText("Save"));
  await waitFor(() => expect(settings.offline).toBe(true));
  page.unmount();

  fail = true;
  render(<MailPage openPage={() => {}} />);
  await screen.findByRole("alert");
  fireEvent.click(await screen.findByText("Cached agenda"));
  expect(screen.getAllByText("Offline body")).toHaveLength(2);
  expect(screen.getByTitle(/Inbox copy from/)).toBeTruthy();
  for (const name of ["Mark as read", "New message", "Select messages", "Formatted view"]) {
    expect((screen.getByRole("button", { name }) as HTMLButtonElement).disabled).toBe(true);
  }
  expect(requests.some((r) => r.kind === "html")).toBe(false);
  expect(cacheReads).toBe(1);
  fireEvent.click(screen.getByLabelText("Open contact alex@org.com"));
  expect((screen.getByText("New email") as HTMLButtonElement).disabled).toBe(true);
  expect(screen.queryByText("Searching directory…")).toBeNull();
  fireEvent.click(screen.getByLabelText("Copy email address"));
  await screen.findByTitle("Copied");
  expect(searches).toHaveLength(0);
  fireEvent.click(document.querySelector(".page-sheet-close")!);
  fireEvent.click(screen.getByTitle("Refresh folder"));
  await waitFor(() => expect(reads).toBe(3));
  expect(screen.getAllByText("Offline body")).toHaveLength(2);
  fail = false;
  fireEvent.click(screen.getByTitle("Refresh folder"));
  await waitFor(() => expect(screen.queryAllByText("Offline body")).toHaveLength(0));
  expect(screen.queryByTitle(/Inbox copy from/)).toBeNull();
  expect(screen.getAllByText("Planning").length).toBeGreaterThan(0);
});

test("access denial removes the offline preview", async () => {
  connected = true;
  settings = { ...defaults, offline: true };
  denied = true;
  render(<MailPage openPage={() => {}} />);
  await screen.findByRole("alert");
  expect(cacheReads).toBe(1);
  expect(screen.queryAllByText("Cached agenda")).toHaveLength(0);
});

test("turning off local storage while offline removes the preview", async () => {
  connected = true;
  settings = { ...defaults, offline: true };
  fail = true;
  render(<MailPage openPage={() => {}} />);
  await screen.findByRole("alert");
  await screen.findByText("Cached agenda");
  fireEvent.click(screen.getByLabelText("Mail settings"));
  fireEvent.click(screen.getByLabelText("Read inbox offline"));
  fail = false;
  fireEvent.click(screen.getByText("Save"));
  await waitFor(() => expect(screen.queryAllByText("Cached agenda")).toHaveLength(0));
  expect(settings.offline).toBe(false);
  expect(reads).toBe(1);
});

test("server search is explicit, pages separately and leaves the folder intact", async () => {
  connected = true;
  settings = { ...defaults, readMode: "immediate" };
  render(<MailPage openPage={() => {}} />);
  await screen.findByText("Planning");
  const input = screen.getByLabelText("Search loaded messages");
  fireEvent.change(input, { target: { value: "Plan" } });
  expect(searches).toHaveLength(0);
  fireEvent.click(screen.getByLabelText("Search all Exchange folders"));
  fireEvent.click(await screen.findByText("Archive"));
  expect(searches[0]).toEqual({ session: "test", query: "Plan", directory: false, offset: 0 });
  expect(screen.queryByLabelText("Mark as read")).toBeNull();
  expect(screen.getByText("Reply all")).toBeTruthy();
  fireEvent.click(screen.getByText("Load more"));
  await screen.findByText("Earlier");
  expect(searches[1].offset).toBe(1);
  expect(screen.queryByText("Load more")).toBeNull();
  fireEvent.click(screen.getByLabelText("Back to loaded messages"));
  expect(screen.getByText("Planning")).toBeTruthy();
  expect(screen.queryByText("Invoice")).toBeNull();
  fireEvent.click(screen.getByLabelText("Clear search"));
  expect(screen.getByText("Invoice")).toBeTruthy();
  expect(requests.map((r) => r.kind)).toEqual(["open"]);
});

test("search attachments and replies use the search handle, never the active folder message", async () => {
  connected = true;
  render(<MailPage openPage={() => {}} />);
  await screen.findByText("Planning");
  fireEvent.change(screen.getByLabelText("Search loaded messages"), { target: { value: "Plan" } });
  fireEvent.click(screen.getByLabelText("Search all Exchange folders"));
  fireEvent.click(await screen.findByText("Archive"));
  fireEvent.click(screen.getByLabelText("Save archive.pdf"));
  await screen.findByText("Saved");
  expect(saved.at(-1)).toEqual({ session: "test", message: "hit0", attachment: "file" });
  fireEvent.click(screen.getByText("Reply"));
  fireEvent.click(screen.getByText("Review message"));
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await screen.findByText("Message sent");
  expect(submissions[0]).toMatchObject({ to: ["alex@org.com"], source: { reply: "hit0" } });
});

test("opening a search result filters the real folder before a move", async () => {
  connected = true;
  render(<MailPage openPage={() => {}} />);
  await screen.findByText("Planning");
  fireEvent.change(screen.getByLabelText("Search loaded messages"), { target: { value: "Plan" } });
  fireEvent.click(screen.getByLabelText("Search all Exchange folders"));
  fireEvent.click(await screen.findByText("Archive"));
  fireEvent.click(screen.getByText("Open in Sent"));
  await screen.findByDisplayValue("Archive");
  await waitFor(() => expect(!!screen.queryByLabelText("Back to loaded messages")).toBe(false));
  expect(requests.at(-1)).toEqual({ kind: "open", folder: "sent", period: "all" });
  expect((screen.getByLabelText("Search loaded messages") as HTMLInputElement).value).toBe("Archive");
  expect(screen.getAllByText("Archive")).toHaveLength(2);
  expect(screen.queryByLabelText("Move to Deleted Items")).toBeNull();
  fireEvent.click(screen.getAllByText("Archive")[1]);
  await screen.findByRole("button", { name: "Formatted view" });
  fireEvent.click(screen.getByLabelText("Move to Deleted Items"));
  await screen.findByText("Moved to Deleted Items — 1 of 1");
  expect(requests.at(-1)).toEqual({ kind: "move", session: "new", ids: ["s2"], destination: "trash" });
});

test("directory suggestions add only the chosen address and exclude it from other fields", async () => {
  connected = true;
  render(<MailPage openPage={() => {}} />);
  await screen.findByText("Planning");
  fireEvent.click(screen.getByLabelText("New message"));
  const to = screen.getByRole("textbox", { name: "To" });
  fireEvent.focus(to);
  fireEvent.change(to, { target: { value: "Пе" } });
  expect(screen.queryByLabelText("Exchange directory")).toBeNull();
  fireEvent.change(to, { target: { value: "Пет" } });
  fireEvent.click(await screen.findByText("Петров Иван"));
  expect(searches[0]).toEqual({ session: "test", query: "Пет", directory: true, offset: 0 });
  expect(screen.getByTitle("ivan@example.org").textContent).toBe("Петров Иван");
  const cc = screen.getByRole("textbox", { name: "Cc" });
  fireEvent.focus(cc);
  fireEvent.change(cc, { target: { value: "Иван" } });
  await screen.findByText("No matches in the directory");
  fireEvent.change(cc, { target: { value: "" } });
  fireEvent.click(screen.getByText("Review message"));
  expect(submissions).toHaveLength(0);
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await screen.findByText("Message sent");
  expect(submissions[0]).toMatchObject({ to: ["ivan@example.org"], cc: [], bcc: [] });
});

test("failed server search leaves the local filter and folder usable", async () => {
  connected = true;
  render(<MailPage openPage={() => {}} />);
  await screen.findByText("Planning");
  fail = true;
  fireEvent.change(screen.getByLabelText("Search loaded messages"), { target: { value: "Plan" } });
  fireEvent.click(screen.getByLabelText("Search all Exchange folders"));
  await screen.findByRole("alert");
  fireEvent.click(screen.getByLabelText("Back to loaded messages"));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByText("Planning")).toBeTruthy();
  expect(reads).toBe(1);
});

test("directory failure leaves manual Bcc entry usable", async () => {
  connected = true;
  render(<MailPage openPage={() => {}} />);
  await screen.findByText("Planning");
  fireEvent.click(screen.getByLabelText("New message"));
  const bcc = screen.getByRole("textbox", { name: "Bcc" });
  fireEvent.focus(bcc);
  fail = true;
  fireEvent.change(bcc, { target: { value: "manual@example.org" } });
  await screen.findByText("Directory unavailable. Enter the address manually.");
  expect((bcc as HTMLInputElement).value).toBe("manual@example.org");
  fireEvent.click(screen.getByText("Review message"));
  expect(screen.getByText("manual@example.org")).toBeTruthy();
  expect(submissions).toHaveLength(0);
});

test("saving to Exchange accepts a recipient-free draft and preserves text on unsupported servers", async () => {
  connected = true;
  render(<MailPage openPage={() => {}} />);
  await screen.findByText("Planning");
  fireEvent.click(screen.getByLabelText("New message"));
  const body = screen.getByLabelText("Message") as HTMLTextAreaElement;
  fireEvent.change(body, { target: { value: "Only a draft" } });
  fail = true;
  fireEvent.click(screen.getByText("Save to Exchange"));
  await screen.findByRole("alert");
  expect(body.value).toBe("Only a draft");
  expect(drafts[0]).toMatchObject({ id: null, session: "test", body: "Only a draft", to: [], cc: [], bcc: [] });
  fail = false;
  fireEvent.click(screen.getByText("Save to Exchange"));
  await screen.findByText("Draft saved to Exchange");
  expect(drafts[1]).toEqual(drafts[0]);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(submissions).toHaveLength(0);
});

test("resuming a server draft preserves all recipients and updates the same item without sending", async () => {
  connected = true;
  serverDraft = true;
  settings = { ...defaults, signature: "No second signature" };
  render(<MailPage openPage={() => {}} />);
  await openMessage("Unfinished");
  fireEvent.click(screen.getByText("Edit draft"));
  const body = screen.getByLabelText("Message") as HTMLTextAreaElement;
  expect(body.value).toBe("Draft body");
  fireEvent.change(body, { target: { value: "Updated" } });
  fireEvent.click(screen.getByText("Save to Exchange"));
  await waitFor(() => expect(requests.map((r) => r.kind)).toEqual(["open", "html", "open"]));
  expect(drafts[0]).toMatchObject({ session: "drafts-1", id: "draft-1", to: ["alex@org.com"],
    cc: ["cc@org.com"], bcc: ["private@org.com"], subject: "Unfinished", body: "Updated" });
  expect(submissions).toHaveLength(0);
});

test("reply and forward drafts cannot silently lose their server source", async () => {
  connected = true;
  render(<MailPage openPage={() => {}} />);
  await openMessage("Planning");
  fireEvent.click(screen.getByText("Reply"));
  expect(screen.queryByText("Save to Exchange")).toBeNull();
});

test("accepting defaults to a calendar-only update even when the organizer requested mail", async () => {
  connected = true;
  invitation = invite;
  render(<MailPage openPage={() => {}} />);
  await openMessage("Planning");
  fireEvent.click(screen.getByText("Accept"));
  expect(screen.getByRole("switch", { name: "Notify organizer" }).getAttribute("aria-checked")).toBe("false");
  fireEvent.click(screen.getByText("Update calendar"));
  await screen.findByText(/Meeting accepted/);
  expect(replies).toEqual([{ session: "test", id: "1", attendance: "accept", notify: false }]);
});

test("cancelled meetings need confirmation and never send a meeting response", async () => {
  connected = true;
  invitation = { ...invite, cancelled: true, removable: true };
  render(<MailPage openPage={() => {}} />);
  await openMessage("Planning");
  expect(screen.queryByText("Accept")).toBeNull();
  fireEvent.click(screen.getByText("Remove from calendar"));
  fireEvent.click(screen.getByText("Cancel"));
  expect(removals).toHaveLength(0);
  fireEvent.click(screen.getByText("Remove from calendar"));
  fireEvent.click(screen.getByRole("dialog").querySelector(".mail-invite-delete")!);
  await screen.findByText("Removed from calendar");
  expect(removals).toEqual([{ session: "test", id: "1" }]);
  expect(replies).toHaveLength(0);
  expect(screen.queryByText("Remove from calendar")).toBeNull();
});

test("a cancelled exception cannot delete the master or respond to the invitation", async () => {
  connected = true;
  invitation = { ...invite, cancelled: true, occurrence: true, series: true };
  render(<MailPage openPage={() => {}} />);
  await openMessage("Planning");
  expect(screen.getByText(/One occurrence was cancelled/)).toBeTruthy();
  expect(screen.queryByText("Remove entire series from calendar")).toBeNull();
  expect(screen.queryByText("Decline")).toBeNull();
});

test("meeting responses require confirmation and the organizer is notified only when selected", async () => {
  connected = true;
  invitation = { ...invite, series: true };
  render(<MailPage openPage={() => {}} />);
  await openMessage("Planning");
  expect(screen.getByText("Room 41")).toBeTruthy();
  expect(screen.getByText("This response applies to the whole series")).toBeTruthy();
  fireEvent.click(screen.getByText("Decline"));
  fireEvent.click(screen.getByText("Cancel"));
  expect(replies).toHaveLength(0);
  fireEvent.click(screen.getByText("Accept"));
  fireEvent.click(screen.getByRole("switch", { name: "Notify organizer" }));
  fireEvent.click(screen.getByText("Send response"));
  await screen.findByText(/Meeting accepted/);
  expect(replies).toEqual([{ session: "test", id: "1", attendance: "accept", notify: true }]);
  await openMessage("Invoice");
  fireEvent.change(screen.getByLabelText("Search loaded messages"), { target: { value: "Plan" } });
  fireEvent.click(screen.getByLabelText("Search all Exchange folders"));
  await screen.findByText("Archive");
  fireEvent.click(screen.getByLabelText("Back to loaded messages"));
  fireEvent.click(screen.getByText("Planning"));
  expect(screen.getByText(/Meeting accepted/)).toBeTruthy();
  expect(screen.queryByText("Accept")).toBeNull();
  expect(submissions).toHaveLength(0);
});

test("no silent fallback if the server cannot send the response", async () => {
  connected = true;
  invitation = invite;
  replyFailure = "mail.notifyUnavailable";
  render(<MailPage openPage={() => {}} />);
  await openMessage("Planning");
  fireEvent.click(screen.getByText("Tentative"));
  fireEvent.click(screen.getByText("Send response"));
  await screen.findByRole("alert");
  expect(replies).toHaveLength(1);
  fireEvent.click(screen.getByRole("switch", { name: "Notify organizer" }));
  replyFailure = "";
  fireEvent.click(screen.getByText("Update calendar"));
  await screen.findByText(/Tentatively accepted/);
  expect(replies[1]).toEqual({ session: "test", id: "1", attendance: "tentative", notify: false });
});

test("an uncertain calendar-only decline cannot be sent twice before refresh", async () => {
  connected = true;
  invitation = { ...invite, responseRequested: false };
  replyFailure = "mail.replyUnconfirmed";
  render(<MailPage openPage={() => {}} />);
  await openMessage("Planning");
  fireEvent.click(screen.getByText("Decline"));
  expect(screen.queryByText("Send response")).toBeNull();
  fireEvent.click(screen.getByText("Update calendar"));
  await screen.findByRole("alert");
  expect(screen.queryByText("Decline")).toBeNull();
  expect(replies).toEqual([{ session: "test", id: "1", attendance: "decline", notify: false }]);
});

test("a single occurrence cannot accidentally answer for the entire series", async () => {
  connected = true;
  invitation = { ...invite, occurrence: true };
  render(<MailPage openPage={() => {}} />);
  await openMessage("Planning");
  expect(screen.getByText("Respond to this occurrence in your Exchange calendar.")).toBeTruthy();
  expect(screen.queryByText("Accept")).toBeNull();
});

test("meeting preview validates local dates and addresses and a partial send cannot repeat Add", async () => {
  connected = true;
  render(<MailPage openPage={() => {}} />);
  await screen.findByText("Planning");
  fireEvent.click(screen.getByLabelText("New meeting"));
  const fill = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } });
  const review = () => fireEvent.click(screen.getByRole("button", { name: "Review meeting" }));
  fill("Subject", "Planning session");
  fill("Date (DD.MM.YYYY)", "31.02.2098");
  fill("Start (HH:MM)", "23:45");
  review();
  expect(screen.getByRole("alert")).toBeTruthy();
  fill("Date (DD.MM.YYYY)", "28.02.2098");
  fill("Attendees", "Alex <alex@org.com>; ALEX@org.com");
  review();
  expect(screen.getByRole("alert")).toBeTruthy();
  fill("Attendees", "Alex <alex@org.com>");
  review();
  expect(meetings).toHaveLength(0);
  fail = true;
  fireEvent.click(screen.getByText("Create and send invitations"));
  await screen.findByText(/Meeting created. Exchange did not confirm/);
  expect(screen.queryByText("Create and send invitations")).toBeNull();
  expect(meetings).toEqual([{ session: "test", subject: "Planning session", attendees: ["alex@org.com"],
    body: "", location: "", start: new Date(2098, 1, 28, 23, 45).getTime(), end: new Date(2098, 2, 1, 0, 15).getTime() }]);
});

test("weekly meetings require a bounded count and a review before creating the series", async () => {
  connected = true;
  render(<MailPage openPage={() => {}} />);
  await screen.findByText("Planning");
  fireEvent.click(screen.getByLabelText("New meeting"));
  const fill = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } });
  fill("Subject", "Weekly demo");
  fill("Date (DD.MM.YYYY)", "15.03.2098");
  fireEvent.click(screen.getByTitle("Repeat"));
  fireEvent.click(await screen.findByRole("option", { name: "Weekly" }));
  fill("Total events (2–52)", "53");
  fireEvent.click(screen.getByRole("button", { name: "Review meeting" }));
  expect(screen.getByRole("alert")).toBeTruthy();
  fill("Total events (2–52)", "8");
  fireEvent.click(screen.getByRole("button", { name: "Review meeting" }));
  expect(screen.getByText(/Total events — 8/)).toBeTruthy();
  expect(meetings).toHaveLength(0);
  fireEvent.click(screen.getByRole("button", { name: "Add to calendar" }));
  await waitFor(() => expect(meetings).toHaveLength(1));
  expect(meetings[0]).toMatchObject({ repeat: { frequency: "weekly", count: 8 } });
});

test("an initial settings error can be retried without reopening Mail", async () => {
  connected = true;
  settingsUnavailable = true;
  render(<MailPage openPage={() => {}} />);
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("Could not reach Exchange");
  expect(screen.queryByText("Select a message to read")).toBeNull();
  settingsUnavailable = false;
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByText("Planning");
  expect(screen.queryByRole("alert")).toBeNull();
});

test("a failed refresh keeps the list and its error can be dismissed", async () => {
  connected = true;
  render(<MailPage openPage={() => {}} />);
  await screen.findByText("Planning");
  fail = true;
  fireEvent.click(screen.getByTitle("Refresh folder"));
  const alert = await screen.findByRole("alert");
  fireEvent.click(alert.querySelector("button")!);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByText("Planning")).toBeTruthy();
  expect(reads).toBe(2);
});

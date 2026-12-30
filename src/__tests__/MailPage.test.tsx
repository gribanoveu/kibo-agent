import { afterEach, expect, mock, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { InboxSnapshot, MailRequest } from "../lib/pages/mail";

let connected = false;
let reads = 0;
const saved: unknown[] = [];
const requests: MailRequest[] = [];
let fail = false;
const listeners = new Set<() => void>();
const snapshot: InboxSnapshot = {
  partial: true,
  session: "test", folder: "in", folders: [{ id: "in", name: "Inbox", kind: 2, parent: null }, { id: "sent", name: "Sent", kind: 5, parent: null }],
  messages: [
    { id: "1", subject: "Planning", attachments: [
      { id: "a1", name: "notes.pdf", size: 800, oversized: false },
      { id: "a2", name: "video.mp4", size: 40000000, oversized: true },
    ], sender: "Alex", text: "<img src='https://invalid.test'>", read: false, truncated: true, received: 123000 },
    { id: "2", subject: "Invoice", sender: "Sam", text: "EUR", read: true, truncated: false, received: null },
  ],
};

mock.module("@tauri-apps/api/core", () => ({
  invoke: async (name: string, args: { request: MailRequest }) => {
    if (name === "mail_connected") return connected;
    if (name === "mail_save_attachment") { saved.push(args.request); return true; }
    if (name !== "mail_inbox") throw new Error(name);
    reads++;
    const req = args.request;
    requests.push(req);
    if (req.kind === "setRead") {
      if (fail) throw { code: "mail.readStatus" };
      return { ...snapshot, removed: [], messages: [{ id: req.id, read: req.read }] };
    }
    if (req.kind === "body") return { ...snapshot, removed: [], messages: [{ id: req.id, text: "Full message", truncated: false }] };
    if (req.kind === "more") return { ...snapshot, partial: false, removed: ["2"], messages: [{ id: "1", read: true }, { id: "3", subject: "Older" }] };
    if (req.folder === "sent") return { ...snapshot, session: "new", folder: "sent", removed: [], messages: [
      { id: "1", sender: "Me", recipient: '"Ann" <ann@example.org>', subject: "Sent item" },
    ] };
    if (fail) throw { code: "mail.network" };
    return { ...structuredClone(snapshot), removed: [] };
  },
}));
mock.module("@tauri-apps/api/event", () => ({
  listen: async (name: string, handler: () => void) => {
    expect(name).toBe("meeting-calendar:changed");
    listeners.add(handler);
    return () => listeners.delete(handler);
  },
}));
const { MailPage } = await import("../components/pages/mail/MailPage");
afterEach(() => {
  cleanup();
  connected = false;
  reads = 0;
  saved.length = 0;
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
  const search = screen.getByRole("textbox");
  fireEvent.change(search, { target: { value: "eur" } });
  expect(screen.queryByText("Planning")).toBeNull();
  expect(screen.getByText("Invoice")).toBeTruthy();
  fireEvent.change(search, { target: { value: "" } });
  fireEvent.click(screen.getByRole("button", { name: "Unread" }));
  expect(screen.queryByText("Invoice")).toBeNull();
  fireEvent.click(screen.getByText("Planning"));
  expect(screen.getByRole("complementary").textContent).toContain("<img");
  expect(document.querySelector("img")).toBeNull();
  expect(screen.getByText(/only the beginning/)).toBeTruthy();
  expect(screen.getByLabelText("Unread message")).toBeTruthy();
  await act(async () => listeners.forEach((f) => f()));
  expect(reads).toBe(1);
  connected = false;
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
  fail = false;
  fireEvent.click(screen.getByRole("button", { name: "Refresh folder" }));
  await screen.findByText("Planning");
  expect(reads).toBe(2);
});

test("more merges changes and removals, full text stays with its message, switching folders resets the list", async () => {
  connected = true;
  render(<MailPage openPage={() => {}} />);
  fireEvent.click(await screen.findByText("Planning"));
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

test("only the chosen attachment is saved and only after a click", async () => {
  connected = true;
  render(<MailPage openPage={() => {}} />);
  fireEvent.click(await screen.findByText("Planning"));
  expect(saved).toHaveLength(0);
  expect((screen.getByRole("button", { name: "Save video.mp4" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Save notes.pdf" }));
  await screen.findByText("Saved");
  expect(saved).toEqual([{ session: "test", message: "1", attachment: "a1" }]);
});

test("only explicit, confirmed changes update the read flag and unread filter", async () => {
  connected = true;
  render(<MailPage openPage={() => {}} />);
  fireEvent.click(await screen.findByText("Planning"));
  expect(requests).toHaveLength(1);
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
  fireEvent.click(screen.getByRole("button", { name: "Unread" }));
  fireEvent.click(screen.getByLabelText("Mark as read"));
  await waitFor(() => expect(screen.queryByText("Planning")).toBeNull());
  expect(screen.queryByRole("complementary")).toBeNull();
});

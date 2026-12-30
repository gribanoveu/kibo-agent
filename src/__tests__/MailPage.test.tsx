import { afterEach, expect, mock, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { InboxSnapshot } from "../lib/pages/mail";

let connected = false;
let reads = 0;
let fail = false;
const listeners = new Set<() => void>();
const snapshot: InboxSnapshot = {
  partial: true,
  messages: [
    { id: "1", subject: "Planning", sender: "Alex", text: "<img src='https://invalid.test'>", read: false, truncated: true, received: 123000 },
    { id: "2", subject: "Invoice", sender: "Sam", text: "EUR", read: true, truncated: false, received: null },
  ],
};

mock.module("@tauri-apps/api/core", () => ({
  invoke: async (name: string) => {
    if (name === "mail_connected") return connected;
    if (name !== "mail_inbox") throw new Error(name);
    reads++;
    if (fail) throw { code: "mail.network" };
    return structuredClone(snapshot);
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
  expect(screen.getByText(/Only part/)).toBeTruthy();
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
  fireEvent.click(screen.getByRole("button", { name: "Refresh inbox" }));
  await screen.findByText("Planning");
  expect(reads).toBe(2);
});

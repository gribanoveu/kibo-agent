import { afterEach, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { CalendarDay } from "../lib/pages/meetings/calendar";

let day: CalendarDay;
const calls: string[] = [];
const listeners = new Set<() => void>();
const empty = (): CalendarDay => ({ delayMinutes: 15, marked: [], connected: false, updated: null, events: [], issue: null, syncing: false, incomplete: false });
mock.module("@tauri-apps/api/core", () => ({
  invoke: async (name: string, args?: { consent: boolean; minutes: number }) => {
    calls.push(name);
    if (name === "meeting_calendar_day") return structuredClone(day);
    if (name === "meeting_calendar_connect") {
      expect(args?.consent).toBe(true);
      day = { ...empty(), connected: true, updated: Date.now() };
    }
    if (name === "meeting_schedule_delay") day = { ...day, delayMinutes: args!.minutes };
    if (name === "meeting_calendar_disconnect") day = empty();
    listeners.forEach((f) => f());
  },
}));
mock.module("@tauri-apps/api/event", () => ({
  listen: async (name: string, handler: () => void) => {
    expect(name).toBe("meeting-calendar:changed");
    listeners.add(handler);
    return () => listeners.delete(handler);
  },
}));

const { MeetingCalendar } = await import("../components/pages/meetings/MeetingCalendar");
afterEach(() => {
  cleanup();
  calls.length = 0;
});

test("calendar connects only with explicit consent and clears the password on close", async () => {
  day = empty();
  render(<MeetingCalendar />);
  expect(calls).toHaveLength(0);
  fireEvent.click(screen.getByRole("button", { name: "Calendar" }));
  await screen.findByLabelText("Exchange server");
  for (const [label, value] of [["Exchange server", "owa.example.org"], ["Domain", "CORP"], ["Username", "me"], ["Password", "example"]]) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  }
  const connect = screen.getByRole("button", { name: "Connect calendar" }) as HTMLButtonElement;
  expect(connect.disabled).toBe(true);
  fireEvent.click(screen.getByRole("switch"));
  expect(connect.disabled).toBe(false);
  fireEvent.click(connect);
  await screen.findByText("No events today.");
  expect(calls.filter((c) => c === "meeting_calendar_connect")).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
  expect(calls).not.toContain("meeting_calendar_disconnect");
  fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
  await waitFor(() => expect((screen.getByLabelText("Password") as HTMLInputElement).value).toBe(""));
  expect(calls).toContain("meeting_calendar_disconnect");
});

test("last saved events remain visible offline and only a change signal triggers another read", async () => {
  day = { ...empty(), connected: true, updated: Date.now(), issue: "calendar.network",
    events: [{ id: "slot", subject: "Standup", start: 10000, end: 20000, allDay: false, recurring: true, version: "a", meeting: true, eligible: true, excluded: false }] };
  const page = render(<MeetingCalendar />);
  fireEvent.click(screen.getByRole("button", { name: "Calendar" }));
  await screen.findByText("Standup");
  expect(screen.getByRole("alert").textContent).toContain("Cannot reach Exchange");
  day = { ...day, issue: null, events: [] };
  listeners.forEach((f) => f());
  await screen.findByText("No events today.");
  expect(screen.queryByText("Standup")).toBeNull();
  page.unmount();
  await waitFor(() => expect(listeners.size).toBe(0));
});

test("the auto-recording delay accepts whole minutes only and survives reopening", async () => {
  day = { ...empty(), connected: true };
  const page = render(<MeetingCalendar />);
  fireEvent.click(screen.getByRole("button", { name: "Calendar" }));
  const input = await screen.findByLabelText(/Keep recording after/) as HTMLInputElement;
  const save = screen.getByRole("button", { name: "Save" }) as HTMLButtonElement;
  expect(input.value).toBe("15");
  for (const value of ["", "-1", "121", "1.5"]) {
    fireEvent.change(input, { target: { value } });
    expect(save.disabled).toBe(true);
    expect(screen.getByRole("alert").textContent).toContain("120");
    expect(day.delayMinutes).toBe(15);
  }
  fireEvent.click(screen.getByRole("button", { name: "0" }));
  fireEvent.click(save);
  await waitFor(() => expect(day.delayMinutes).toBe(0));
  await waitFor(() => expect(input.disabled).toBe(false));
  fireEvent.change(input, { target: { value: "120" } });
  fireEvent.click(save);
  await waitFor(() => expect(day.delayMinutes).toBe(120));
  page.unmount();
  render(<MeetingCalendar />);
  fireEvent.click(screen.getByRole("button", { name: "Calendar" }));
  expect((await screen.findByLabelText(/Keep recording after/) as HTMLInputElement).value).toBe("120");
  expect(calls).not.toContain("meeting_record_start");
});

import { afterEach, expect, mock, test } from "bun:test";
import { useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { CalendarDay } from "../lib/pages/meetings/calendar";

let day: CalendarDay;
let permission: [string, boolean] = ["denied", true];
let finishTest: (fail?: string) => void = () => {};
const calls: string[] = [];
const listeners = new Set<() => void>();
const empty = (): CalendarDay => ({ modelAccess: false, automatic: false, active: null, paused: false, delayMinutes: 15, marked: [], connected: false, updated: null, events: [], issue: null, syncing: false, incomplete: false });
mock.module("@tauri-apps/api/core", () => ({
  invoke: async (name: string, args?: { id: string; on: boolean; consent: boolean; minutes: number }) => {
    calls.push(name);
    if (name === "meeting_calendar_day") return structuredClone(day);
    if (name === "meeting_schedule_active") return structuredClone(day.active);
    if (name === "meeting_record_stop") {
      calls.push("stop:" + args?.id);
      day = { ...day, active: null };
    }
    if (name === "meeting_calendar_connect") {
      expect(args?.consent).toBe(true);
      day = { ...empty(), connected: true, updated: Date.now() };
    }
    if (name === "meeting_schedule_permission") return permission;
    if (name === "meeting_schedule_test") return new Promise<void>((resolve, reject) => { finishTest = (fail) => (fail ? reject(fail) : resolve()); });
    if (name === "meeting_schedule_set") day = { ...day, automatic: args!.on };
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

const { MeetingCalendar, CalendarSettings } = await import("../components/pages/meetings/MeetingCalendar");

/** The bar's button and the sheet it opens, as MeetingsPage wires them. */
function CalendarHarness() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <MeetingCalendar onOpen={() => setOpen(true)} />
      {open && <CalendarSettings onClose={() => setOpen(false)} />}
    </>
  );
}
const openCalendar = () => {
  const view = render(<CalendarHarness />);
  fireEvent.click(screen.getByRole("button", { name: "Calendar" }));
  return view;
};
const sheet = () => screen.getByRole("complementary", { name: "Exchange calendar" });
afterEach(() => {
  cleanup();
  calls.length = 0;
  permission = ["denied", true];
});

test("calendar connects only with explicit consent and clears the password on close", async () => {
  day = empty();
  render(<CalendarHarness />);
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
  await screen.findByLabelText(/Keep recording after/);
  expect(calls.filter((c) => c === "meeting_calendar_connect")).toHaveLength(1);
  // The sheet's actions sit in its head, beside the close button.
  const head = sheet().querySelector(".page-sheet-head") as HTMLElement;
  expect(within(head).getByRole("button", { name: "Disconnect calendar" })).toBeTruthy();
  expect(within(head).getByRole("button", { name: "Refresh calendar" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Disconnect calendar" }));
  expect(calls).not.toContain("meeting_calendar_disconnect");
  fireEvent.click(screen.getByRole("button", { name: "Disconnect calendar" }));
  await waitFor(() => expect((screen.getByLabelText("Password") as HTMLInputElement).value).toBe(""));
  expect(calls).toContain("meeting_calendar_disconnect");
});

test("the dialog shows short states and keeps its long notes in info tips", async () => {
  day = empty();
  openCalendar();
  await screen.findByLabelText("Exchange server");
  // The login form opens on the fields: the intro is the title's tip, the policy the consent's.
  expect(screen.queryByText(/ActiveSync 14.1/)).toBeNull();
  expect(screen.queryByText(/register Kibo as a device/)).toBeNull();
  const loginTips = screen.getAllByRole("button", { name: "More info" });
  expect(loginTips).toHaveLength(2);
  fireEvent.click(loginTips[0]);
  expect(screen.getByRole("tooltip").textContent).toContain("ActiveSync 14.1");
  // Escape closes the tip, not the sheet.
  fireEvent.keyDown(document, { key: "Escape", code: "Escape" });
  expect(screen.queryByRole("tooltip")).toBeNull();
  expect(sheet()).toBeTruthy();
  fireEvent.click(loginTips[1]);
  expect(screen.getByRole("tooltip").textContent).toContain("register Kibo as a device");
  cleanup();

  day = { ...empty(), connected: true };
  openCalendar();
  await screen.findByText("Blocked");
  expect(screen.queryByText(/Watch the recording indicator/)).toBeNull();
  expect(screen.queryByText(/even when you have not joined/)).toBeNull();
  const tips = screen.getAllByRole("button", { name: "More info" });
  expect(tips).toHaveLength(3);
  fireEvent.click(tips[0]);
  expect(screen.getByRole("tooltip").textContent).toBe("Notifications are blocked. Watch the recording indicator in Kibo.");
});

test("a test notification asks the OS, and the sheet then reads what it answered", async () => {
  day = { ...empty(), connected: true };
  permission = ["notAsked", true];
  openCalendar();
  await screen.findByText("Not asked");
  const reads = calls.filter((c) => c === "meeting_schedule_permission").length;
  fireEvent.click(screen.getByRole("button", { name: "Test notifications" }));
  const button = screen.getByRole("button", { name: "Test notifications" }) as HTMLButtonElement;
  await waitFor(() => expect(button.disabled).toBe(true));
  // The prompt was answered while the test notification was on its way.
  permission = ["granted", true];
  await act(async () => finishTest());
  await waitFor(() => expect(screen.getByText("Allowed")).toBeTruthy());
  expect(calls.filter((c) => c === "meeting_schedule_permission").length).toBeGreaterThan(reads);
});

test("the OS's answer about notifications reads as its own state: not asked, allowed, unknown", async () => {
  day = { ...empty(), connected: true };
  permission = ["notAsked", true];
  openCalendar();
  const asked = await screen.findByText("Not asked");
  expect(asked.className).toContain("warn");
  fireEvent.click(screen.getAllByRole("button", { name: "More info" })[0]);
  expect(screen.getByRole("tooltip").textContent).toContain("Kibo asks when auto-recording is turned on");
  cleanup();

  permission = ["granted", true];
  openCalendar();
  expect((await screen.findByText("Allowed")).className).toContain("ok");
  const heading = screen.getByText("Notifications").closest(".meeting-calendar-heading")!;
  expect(within(heading as HTMLElement).queryByRole("button")).toBeNull();
  cleanup();

  permission = ["unknown", true];
  openCalendar();
  const unknown = await screen.findByText("Unknown");
  expect(unknown.className).not.toContain("warn");
  expect(unknown.className).not.toContain("ok");
  fireEvent.click(screen.getAllByRole("button", { name: "More info" })[0]);
  expect(screen.getByRole("tooltip").textContent).toContain("Test notification delivery");
});

test("a network failure shows an alert in the dialog and a change signal clears it", async () => {
  day = { ...empty(), connected: true, updated: Date.now(), issue: "calendar.network" };
  const page = openCalendar();
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Cannot reach Exchange"));
  day = { ...day, issue: null };
  listeners.forEach((f) => f());
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  page.unmount();
  await waitFor(() => expect(listeners.size).toBe(0));
});

test("the auto-recording delay accepts whole minutes only and survives reopening", async () => {
  day = { ...empty(), connected: true };
  const page = openCalendar();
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
  openCalendar();
  expect((await screen.findByLabelText(/Keep recording after/) as HTMLInputElement).value).toBe("120");
  expect(calls).not.toContain("meeting_record_start");
});

test("sending a test notification leaves the dialog as it was, and a refusal says so", async () => {
  day = { ...empty(), connected: true };
  openCalendar();
  const button = await screen.findByRole("button", { name: "Test notifications" }) as HTMLButtonElement;
  await screen.findByText("Blocked");
  const dialog = sheet();
  const text = dialog.textContent;
  const reads = calls.filter((c) => c === "meeting_calendar_day").length;

  fireEvent.click(button);
  await waitFor(() => expect(button.disabled).toBe(true));
  expect(screen.queryByRole("status")).toBeNull();
  expect(dialog.textContent).toBe(text);
  await act(async () => finishTest());
  await waitFor(() => expect(button.disabled).toBe(false));
  expect(dialog.textContent).toBe(text);
  expect(calls.filter((c) => c === "meeting_calendar_day")).toHaveLength(reads);
  expect(calls.filter((c) => c === "meeting_schedule_test")).toHaveLength(1);

  fireEvent.click(button);
  await act(async () => finishTest("notification unavailable"));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Notifications are blocked"));
});

test("the window can stop the displayed automatic recording without opening Meetings", async () => {
  const { ScheduledStop } = await import("../components/pages/meetings/ScheduledStop");
  const host = window as unknown as Record<string, unknown>;
  host.__TAURI_INTERNALS__ = {};
  try {
    day = { ...empty(), automatic: true, connected: true };
    const view = render(<ScheduledStop onError={mock()} />);
    await waitFor(() => expect(calls).toContain("meeting_schedule_active"));
    day.active = { id: "run1", occurrence: "a", end: 10000, deadline: 20000 };
    listeners.forEach((f) => f());
    fireEvent.click(await screen.findByRole("button", { name: /Stop/ }));
    await waitFor(() => expect(screen.queryByRole("button")).toBeNull());
    expect(calls).toContain("stop:run1");
    view.unmount();
    expect(listeners.size).toBe(0);
  } finally {
    delete host.__TAURI_INTERNALS__;
  }
});

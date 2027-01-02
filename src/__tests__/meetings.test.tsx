import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { withoutTopics, monthDays, type Meeting, type MeetingEvent } from "../lib/pages/meetings/meeting";
import { freeSlots, weekBlocks } from "../lib/pages/meetings/weekLayout";
import { calendarWeek, type CalendarEvent } from "../lib/pages/meetings/calendar";
import { localDay } from "../lib/pages/board/board";

// The Meetings page (docs/36): a recording in, its notes and transcript out.
// The backend's job reports on `meeting:event`, each event naming its meeting;
// the page follows the one it started and ignores the rest.

let stored: Meeting[];
let fragments: string[] = [];
let inProgress = false;
let managed = false;
const opened: string[] = [];
mock.module("@tauri-apps/plugin-opener", () => ({
  openUrl: async (url: string) => { opened.push(url); },
}));
let scheduledDate: string | null = null;
let modelAccess = false;
let overlap = false;
let autoRecord = false;
const calendarListeners = new Set<() => void>();
let calls: { command: string; args?: Record<string, unknown> }[] = [];
let finishProcess: (result: { id?: string; error?: string }) => void = () => {};
let voiceMemoryOn = false;
let voices: { id: string; name: string; meetings: number }[] = [];
let running: unknown = null;
let recordings: { id: string; created: string; seconds: number }[] = [];
let recordingNow: { mode: "both" | "systemOnly"; id: string; seconds: number; muted: boolean } | null = null;
let delayedRecording: Promise<typeof recordingNow> | undefined;
let autoOn = false;
let denoiseOn = true;
let microphone: string | null = null;
let microphones = [
  { id: "coreaudio:built-in", name: "MacBook Microphone" },
  { id: "coreaudio:usb", name: "USB Headset" },
];
let finishRecording: (result: { id?: string; error?: string }) => void = () => {};
let finishDocument: () => void = () => {};
let access: Record<string, string> = { microphone: "granted", call: "granted" };

const info = (m: Meeting) => ({
  id: m.id,
  name: m.name,
  title: m.title,
  created: m.created,
  seconds: m.seconds,
  speakers: new Set(m.utterances.map((u) => u.speaker)).size,
  summarized: m.summary !== undefined,
  bytes: m.id === "m1" ? 24_200_000 : 0,
});

mock.module("@tauri-apps/api/core", () => ({
  invoke: (command: string, args?: Record<string, unknown>) => {
    calls.push({ command, args });
    if (command === "features_list") return Promise.resolve(managed ? [{ id: "mail", on: true }] : voiceMemoryOn ? [{ id: "voice-memory", on: true }] : []);
    if (command === "meeting_voices") return Promise.resolve(structuredClone(voices));
    if (command === "meeting_voice_delete") {
      voices = voices.filter((v) => v.id !== args!.id);
      return Promise.resolve(structuredClone(voices));
    }
    if (command === "meeting_job") return Promise.resolve(running);
    if (command === "meeting_recording") return delayedRecording ?? Promise.resolve(recordingNow);
    if (command === "meeting_recording_access") return Promise.resolve({ ...access });
    if (command === "meeting_recording_access_request") {
      access[String(args!.source)] = "granted";
      return Promise.resolve("granted");
    }
    if (command === "meeting_recordings") return Promise.resolve(structuredClone(recordings));
    if (command === "meeting_auto_process_get") return Promise.resolve(autoOn);
    if (command === "meeting_denoise_get") return Promise.resolve(denoiseOn);
    if (command === "meeting_denoise_set") {
      denoiseOn = Boolean(args!.on);
      return Promise.resolve(null);
    }
    if (command === "meeting_microphones") return Promise.resolve(structuredClone(microphones));
    if (command === "meeting_microphone_get") return Promise.resolve(microphone);
    if (command === "meeting_microphone_set") {
      microphone = (args!.id as string | null) ?? null;
      return Promise.resolve(null);
    }
    if (command === "meeting_auto_process_set") {
      autoOn = Boolean(args!.on);
      return Promise.resolve(null);
    }
    if (command === "meeting_record_mute") {
      if (!recordingNow || recordingNow.id !== args?.id) return Promise.reject("nothing is being recorded");
      if (!args.on && access.microphone === "denied") return Promise.reject("meeting.mic_access");
      recordingNow.muted = Boolean(args!.on);
      return Promise.resolve(null);
    }
    if (command === "meeting_record_start") {
      const mode = args?.mode === "systemOnly" ? "systemOnly" : "both";
      recordingNow = { id: "r1", seconds: 0, mode, muted: mode === "systemOnly" };
      return Promise.resolve("r1");
    }
    if (command === "meeting_record_stop") {
      const id = recordingNow?.id;
      recordingNow = null;
      if (!id) return Promise.reject("nothing is being recorded");
      recordings = [{ id, created: "2026-10-21T10:00:00Z", seconds: 95 }, ...recordings];
      // The backend tells the page the recording ended, as Stop does.
      emit({ kind: "recordingEnded", id, error: null });
      return Promise.resolve(id);
    }
    if (command === "meeting_recording_delete") {
      recordings = recordings.filter((r) => r.id !== args!.id);
      return Promise.resolve(null);
    }
    if (command === "meeting_process_recording") {
      return new Promise((resolve, reject) => {
        finishRecording = ({ id, error }) => {
          if (!error) recordings = recordings.filter((r) => r.id !== args!.id);
          return error ? reject(error) : resolve(id);
        };
      });
    }
    if (command === "meeting_write_document") return new Promise((resolve) => (finishDocument = () => resolve(null)));
    if (command === "meeting_delete_document") {
      const m = stored.find((x) => x.id === args!.id)!;
      m.documents = (m.documents ?? []).filter((d) => d.topic !== args!.topic);
      return Promise.resolve(structuredClone(m));
    }
    if (command === "mail_create_meeting") return Promise.resolve("personal");
    if (command === "meeting_calendar_edit") return Promise.resolve({
      subject: "Workshop 0", session: args?.revision, start: Date.parse(at(1, 15)),
      end: Date.parse(at(1, 15)) + 3600000, attendees: ["guest@org.com"], body: "", location: "",
      repeat: { frequency: "weekly", count: 6 },
    });
    if (command === "meeting_calendar_revise") return Promise.resolve("sent");
    if (command === "meeting_calendar_day") {
      const start = inProgress ? Date.now() - 60000 : Date.parse(at(1, 15));
      return Promise.resolve({
        createSession: managed ? "calendar-session" : undefined,
        managed: managed ? { "0": "revision" } : {},
        archive: { "0": { fragments, skipped: null } },
        connected: !!scheduledDate, marked: scheduledDate ? [scheduledDate] : [],
        issue: scheduledDate ? "calendar.network" : null, updated: scheduledDate ? Date.now() : null,
        modelAccess, automatic: autoRecord, active: null, paused: false, delayMinutes: 15, syncing: false, incomplete: false,
        events: args?.date === scheduledDate ? Array.from({ length: 5 }, (_, i) => ({
          joinUrl: i === 0 ? "https://corp.ktalk.ru/team" : null,
          allDay: inProgress && i === 2,
          recurring: managed, id: String(i), subject: "Workshop " + i, start, end: start + 3600000, eligible: i === 0 || (overlap && i === 1),
          excluded: calls.some((c) => c.command === "meeting_calendar_exclude" && c.args?.id === String(i)),
        })) : [],
      });
    }
    if (command === "meeting_calendar_model_access") {
      modelAccess = Boolean(args!.on);
      calendarListeners.forEach((f) => f());
      return Promise.resolve(null);
    }
    if (command === "meeting_schedule_set") {
      autoRecord = Boolean(args!.on);
      calendarListeners.forEach((f) => f());
      return Promise.resolve(null);
    }
    if (command === "meeting_schedule_permission") return Promise.resolve(["denied", true]);
    if (command === "meeting_calendar_exclude") calendarListeners.forEach((f) => f());
    if (command === "meeting_list") return Promise.resolve(stored.map(info));
    if (command === "meeting_get") return Promise.resolve(structuredClone(stored.find((m) => m.id === args!.id)));
    if (command === "meeting_delete") {
      stored = stored.filter((m) => m.id !== args!.id);
      return Promise.resolve(null);
    }
    if (command === "meeting_rename_speaker") {
      const m = stored.find((x) => x.id === args!.id)!;
      const name = String(args!.name).trim();
      m.names = { ...m.names };
      if (name) m.names[String(args!.speaker)] = name;
      else delete m.names[String(args!.speaker)];
      return Promise.resolve(structuredClone(m));
    }
    if (command === "meeting_process") {
      return new Promise((resolve, reject) => {
        finishProcess = ({ id, error }) => (error ? reject(error) : resolve(id));
      });
    }
    return Promise.resolve(null);
  },
  transformCallback: (callback: unknown) => callback,
}));

const listeners = new Set<(event: { payload: MeetingEvent }) => void>();
mock.module("@tauri-apps/api/event", () => ({
  listen: (channel: string, handler: (event: { payload: MeetingEvent }) => void) => {
    if (channel === "meeting-calendar:changed") {
      const changed = () => handler({ payload: {} as MeetingEvent });
      calendarListeners.add(changed);
      return Promise.resolve(() => calendarListeners.delete(changed));
    }
    if (channel === "meeting:event") listeners.add(handler);
    return Promise.resolve(() => listeners.delete(handler));
  },
}));

mock.module("@tauri-apps/plugin-dialog", () => ({
  open: () => Promise.resolve("/calls/standup.m4a"),
  save: () => Promise.resolve(null),
}));

(window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
afterAll(() => {
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});

const { MeetingsPage, clock, day } = await import("../components/pages/meetings/MeetingsPage");
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));
const emit = (payload: MeetingEvent) => act(() => listeners.forEach((l) => l({ payload })));

const call: Meeting = {
  id: "m1",
  name: "planning.wav",
  created: "2026-10-19T09:00:00Z",
  seconds: 754,
  utterances: [
    { speaker: 0, start: 3, end: 5, text: "Выпускаем в пятницу." },
    { speaker: 1, start: 65, end: 67, text: "Я подготовлю релиз." },
  ],
  summary: "## Decisions\n- Release on Friday.",
};

// Noon of the day `day` in the month `months` from now, in the user's own time.
const at = (months: number, day: number) => {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth() + months, day, 12).toISOString();
};
const monthNamed = (months: number) => {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth() + months, 1).toLocaleDateString("en-US", { month: "long", year: "numeric" });
};
const dayNamed = (months: number, day: number) => {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth() + months, day).toLocaleDateString("en-US", { day: "numeric", month: "long", year: "numeric" });
};
// Half past midnight of the day `day` this month, written in a zone two hours behind the user's: the same moment, a date the day before — whatever zone the runner is in.
const late = (day: number) => {
  const now = new Date();
  const moment = new Date(now.getFullYear(), now.getMonth(), day, 0, 30);
  const offset = -moment.getTimezoneOffset() - 120;
  const wall = new Date(moment.getTime() + offset * 60_000).toISOString().slice(0, 19);
  return `${wall}${offset < 0 ? "-" : "+"}${String(Math.floor(Math.abs(offset) / 60)).padStart(2, "0")}:${String(Math.abs(offset) % 60).padStart(2, "0")}`;
};

beforeEach(() => {
  inProgress = false;
  managed = false;
  opened.length = 0;
  scheduledDate = null;
  modelAccess = false;
  overlap = false;
  autoRecord = false;
  fragments = [];
  calls = [];
  stored = [structuredClone(call)];
  voiceMemoryOn = false;
  voices = [];
  running = null;
  recordings = [];
  recordingNow = null;
  delayedRecording = undefined;
  autoOn = false;
  denoiseOn = true;
  microphone = null;
  microphones = [
    { id: "coreaudio:built-in", name: "MacBook Microphone" },
    { id: "coreaudio:usb", name: "USB Headset" },
  ];
  access = { microphone: "granted", call: "granted" };
});

test("the hourly layout clips overnight events and releases lanes at adjacent boundaries", () => {
  const day = new Date(2027, 0, 4);
  const event = (start: number, end: number) => ({
    start: new Date(day).setHours(start), end: new Date(day).setHours(end),
  } as CalendarEvent);
  const blocks = weekBlocks(day, [event(-1, 2), event(1, 3), event(3, 5), event(23, 25)]);
  expect(blocks.map((b) => [b.column, b.columns])).toEqual([[0, 2], [1, 2], [0, 1], [0, 1]]);
  expect(blocks[0].start).toBe(0);
  expect(blocks[3].end).toBe(1440);
});

test("free half hours exclude elapsed and occupied time, including overnight appointments", () => {
  const day = new Date(2027, 0, 4);
  const event = (start: number, end: number) => ({
    start: new Date(day).setMinutes(start), end: new Date(day).setMinutes(end),
  } as CalendarEvent);
  const slots = freeSlots(day, [event(-60, 30), event(60, 75)], +day - 1000);
  expect(slots.slice(0, 2).map((s) => s.minute)).toEqual([30, 90]);
  expect(freeSlots(day, [], +day)[0].minute).toBe(30);
  expect(freeSlots(day, [], new Date(day).setHours(24))).toHaveLength(0);
});

test("the week crosses New Year and clips navigation to the calendar window", () => {
  const week = calendarWeek("2027-01-02", "2026-12-15");
  expect(week.days[0].key).toBe("2026-12-28");
  expect(week.days[6].key).toBe("2027-01-03");
  expect(week.days.every((d) => d.allowed)).toBe(true);
  expect(calendarWeek("2027-01-31", "2026-12-15").next.allowed).toBe(false);
  const first = calendarWeek("2026-11-01", "2026-12-15");
  expect(first.previous.allowed).toBe(false);
  expect(first.days.filter((d) => d.allowed).map((d) => d.key)).toEqual(["2026-11-01"]);
});

describe("the meetings page", () => {
  test("opens on the meeting another page asked for", async () => {
    render(<MeetingsPage openPane={() => {}} item="m1" />);
    await settle();
    expect(calls).toContainEqual({ command: "meeting_get", args: { id: "m1" } });
    expect(within(screen.getByRole("region", { name: "Notes" })).getByText("Release on Friday.")).toBeTruthy();
  });

  /// The fact line counts the voices as a speaker count is counted: one speaker
  /// is one speaker, not "1 speakers".
  test("a meeting says how many speakers it has, in the singular too", async () => {
    stored[0].utterances = [{ speaker: 0, start: 3, end: 5, text: "Выпускаем в пятницу." }];
    render(<MeetingsPage openPane={() => {}} />);
    await settle();
    fireEvent.click(screen.getByText("planning.wav"));
    await settle();
    expect(screen.getByTitle("Speakers").textContent).toContain("1 speaker");
    expect(screen.getByTitle("Speakers").textContent).not.toContain("1 speakers");
  });

  test("lists the meetings; one opens to its notes over its transcript", async () => {
    stored[0].utterances.push({ speaker: 1, start: 70, end: 72, text: "И напишу клиентам." });
    render(<MeetingsPage openPane={() => {}} />);
    await settle();
    fireEvent.click(screen.getByText("planning.wav"));
    await settle();
    expect(screen.getByTitle("Size of the recording").textContent).toBe("23.1 MB");
    const notes = within(screen.getByRole("region", { name: "Notes" }));
    expect(notes.getByText("Release on Friday.")).toBeTruthy();
    const transcript = within(screen.getByRole("region", { name: "Transcript" }));
    expect(screen.queryByText("Import recording")).toBeNull();
    expect(transcript.getAllByText("Speaker 2").length).toBe(2); // its chip and its one turn of two lines
    expect(transcript.getByText("И напишу клиентам.")).toBeTruthy();
    expect(transcript.getByText("1:05")).toBeTruthy();
    expect(transcript.getByText("Я подготовлю релиз.")).toBeTruthy();

    fireEvent.click(screen.getByText("All meetings"));
    await settle();
    expect(screen.getByTitle("Speakers").textContent).toBe("2");
    expect(screen.getByTitle("Duration").textContent).toBe("12:34");
    expect(screen.queryByTitle("Size of the recording")).toBeNull();
  });

  test("a subject the notes found is written up as a document of its own, again or deleted", async () => {
    stored[0].topics = ["Как устроен релиз", "Лицензии"];
    render(<MeetingsPage openPane={() => {}} />);
    await settle();
    fireEvent.click(screen.getByText("planning.wav"));
    await settle();
    fireEvent.click(within(screen.getByLabelText("Worth a document")).getByText("Как устроен релиз"));
    await settle();
    expect(calls.at(-1)).toEqual({ command: "meeting_write_document", args: { id: "m1", topic: "Как устроен релиз" } });
    expect(screen.getByRole("status").textContent).toContain("Writing up “Как устроен релиз”");
    const suggested = within(screen.getByLabelText("Worth a document"));
    expect(suggested.queryByText("Как устроен релиз")).toBeNull();
    expect((suggested.getByText("Лицензии") as HTMLButtonElement).disabled).toBe(true); // one job at a time
    expect(within(screen.getByRole("region", { name: "Как устроен релиз" })).getByText("Writing…")).toBeTruthy();

    await emit({ kind: "documentDelta", id: "m1", topic: "Лицензии", text: "not this one" });
    await emit({ kind: "documentDelta", id: "m1", topic: "Как устроен релиз", text: "## Шаги\n\nСобрать сборку." });
    expect(screen.getByRole("region", { name: "Как устроен релиз" }).textContent).toContain("Собрать сборку.");
    expect(screen.getByRole("region", { name: "Как устроен релиз" }).textContent).not.toContain("not this one");
    expect(screen.getByRole("region", { name: "Notes" }).textContent).not.toContain("Собрать");

    stored[0].documents = [{ topic: "Как устроен релиз", text: "Собрать сборку и выпустить." }];
    await act(async () => finishDocument());
    await settle();
    const written = within(screen.getByRole("region", { name: "Как устроен релиз" }));
    expect(written.getByText("Собрать сборку и выпустить.")).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();

    fireEvent.click(written.getByText("Write again"));
    await settle();
    expect(calls.at(-1)).toEqual({ command: "meeting_write_document", args: { id: "m1", topic: "Как устроен релиз" } });
    await act(async () => finishDocument());
    await settle();

    fireEvent.click(screen.getByLabelText("Delete Как устроен релиз"));
    await settle();
    expect(calls.at(-1)).toEqual({ command: "meeting_delete_document", args: { id: "m1", topic: "Как устроен релиз" } });
    expect(screen.queryByRole("region", { name: "Как устроен релиз" })).toBeNull();
    expect(within(screen.getByLabelText("Worth a document")).getByText("Как устроен релиз")).toBeTruthy();
  });

  test("notes streaming in do not show the section their subjects come from", () => {
    expect(withoutTopics("## Итоги\nДа.\n\n## Documents\n- Релиз\n- Лицензии")).toBe("## Итоги\nДа.");
    expect(withoutTopics("## Итоги\n\n## documents\n- Релиз\n\n## Вопросы\n- Когда?")).toBe("## Итоги\n\n\n## Вопросы\n- Когда?");
    expect(withoutTopics("## Итоги\n- Documents")).toBe("## Итоги\n- Documents");
  });

  test("the notes, a document and the transcript each fold to their title, their actions kept", async () => {
    stored[0].documents = [{ topic: "Как устроен релиз", text: "Собрать сборку." }];
    render(<MeetingsPage openPane={() => {}} />);
    await settle();
    fireEvent.click(screen.getByText("planning.wav"));
    await settle();
    for (const [card, inside] of [
      ["Notes", "Release on Friday."],
      ["Как устроен релиз", "Собрать сборку."],
      ["Transcript", "Я подготовлю релиз."],
    ]) {
      const region = within(screen.getByRole("region", { name: card }));
      const fold = region.getByRole("button", { name: card });
      expect(fold.getAttribute("aria-expanded")).toBe("true");
      fireEvent.click(fold);
      expect(fold.getAttribute("aria-expanded")).toBe("false");
      expect(region.queryByText(inside)).toBeNull();
      if (card !== "Transcript") expect(region.getByText("Write again")).toBeTruthy();
    }
    expect(within(screen.getByRole("region", { name: "Transcript" })).queryByLabelText("Speakers")).toBeNull(); // they fold with it
    fireEvent.click(within(screen.getByRole("region", { name: "Notes" })).getByRole("button", { name: "Notes" }));
    expect(within(screen.getByRole("region", { name: "Notes" })).getByText("Release on Friday.")).toBeTruthy();
  });

  test("a meeting whose recording is gone shows no size", async () => {
    stored = [{ ...structuredClone(call), id: "m9" }];
    render(<MeetingsPage openPane={() => {}} />);
    await settle();
    fireEvent.click(screen.getByText("planning.wav"));
    await settle();
    expect(screen.getByTitle("Duration").textContent).toBe("12:34");
    expect(screen.queryByTitle("Size of the recording")).toBeNull();
  });

  test("a day's meetings are under its heading", () => {
    const now = new Date(2026, 9, 20, 18, 0);
    expect(day(new Date(2026, 9, 20, 0, 5).toISOString(), now)).toBe("Today");
    expect(day(new Date(2026, 9, 19, 23, 55).toISOString(), now)).toBe("Yesterday");
    expect(day(new Date(2026, 9, 17, 12).toISOString(), now)).not.toMatch(/2026/);
    expect(day(new Date(2025, 9, 17, 12).toISOString(), now)).toMatch(/2025/);
  });

  test("a turn plays the recording from where it starts; a meeting without one says so", async () => {
    render(<MeetingsPage openPane={() => {}} />);
    await settle();
    fireEvent.click(screen.getByText("planning.wav"));
    await settle();
    const audio = document.querySelector("audio")!;
    expect(audio.getAttribute("src")).toBe("meeting://localhost/m1");
    let played = 0;
    audio.play = () => {
      played++;
      return Promise.resolve();
    };
    fireEvent.click(screen.getByLabelText("Play from 1:05"));
    expect(audio.currentTime).toBe(65);
    expect(played).toBe(1);
    expect((screen.getByLabelText("Position") as HTMLInputElement).value).toBe("65");

    fireEvent.error(audio);
    expect(screen.getByText("No recording kept for this meeting")).toBeTruthy();
    expect((screen.getByLabelText("Play from 1:05") as HTMLButtonElement).disabled).toBe(true);
  });

  test("each meeting says whether it has notes; the job's stage and share are on its card", async () => {
    stored.push({ ...structuredClone(call), id: "m0", name: "raw.wav", created: "2026-10-18T09:00:00Z", summary: undefined });
    render(<MeetingsPage openPane={() => {}} />);
    await settle();
    expect(screen.getByText("Notes")).toBeTruthy();
    expect(screen.getByText("Transcript only")).toBeTruthy();

    fireEvent.click(screen.getByText("Import recording"));
    await settle();
    await emit({ kind: "progress", id: "m2", name: "standup.m4a", stage: "speakers", done: 30, total: 60 });
    const card = screen.getByRole("status");
    expect(card.textContent).toContain("standup.m4a");
    expect(card.textContent).toContain("Step 3 of 4");
    expect(card.textContent).toContain("Telling the voices apart… 50%");
    await emit({ kind: "progress", id: "m2", name: "standup.m4a", stage: "speakers", done: 60, total: 60 });
    expect(screen.getByRole("status").textContent).toContain("Grouping the voices…");
    expect(screen.getByRole("status").textContent).not.toContain("%");
  });

  test("a meeting is listed by the title its notes gave it", async () => {
    stored[0].title = "Выпуск в пятницу";
    render(<MeetingsPage openPane={() => {}} />);
    await settle();
    expect(screen.queryByText("planning.wav")).toBeNull();
    fireEvent.click(screen.getByText("Выпуск в пятницу"));
    await settle();
    expect(screen.getByRole("heading", { name: "Выпуск в пятницу" })).toBeTruthy();
  });

  test("a background transcription leaves another open meeting on screen", async () => {
    render(<MeetingsPage openPane={() => {}} />);
    fireEvent.click(await screen.findByText("planning.wav"));
    await screen.findByRole("article", { name: "planning.wav" });
    await emit({ kind: "progress", id: "m2", name: "Daily", stage: "speech", done: 1, total: 4 });
    stored.push({ ...structuredClone(call), id: "m2", name: "Daily" });
    await emit({ kind: "transcribed", id: "m2" });
    await emit({ kind: "ended" });
    expect(screen.getByRole("article", { name: "planning.wav" })).toBeTruthy();
    expect(calls.some((c) => c.command === "meeting_get" && c.args?.id === "m2")).toBe(false);
  });

  test("a recording added shows its stage, opens on its transcript, and streams only its own notes", async () => {
    render(<MeetingsPage openPane={() => {}} />);
    await settle();
    fireEvent.click(screen.getByText("Import recording"));
    await settle();
    expect(calls.at(-1)).toEqual({ command: "meeting_process", args: { path: "/calls/standup.m4a" } });
    expect((screen.getByText("Import recording").closest("button") as HTMLButtonElement).disabled).toBe(true);

    await emit({ kind: "progress", id: "m2", name: "standup.m4a", stage: "speech", done: 1, total: 4 });
    expect(screen.getByRole("status").textContent).toContain("Recognizing speech… 25%");

    stored.unshift({ id: "m2", name: "standup.m4a", created: "2026-10-20T09:00:00Z", seconds: 30, utterances: [{ speaker: 0, start: 0, end: 1, text: "Привет." }] });
    await emit({ kind: "transcribed", id: "m2" });
    await settle();
    expect(screen.getByRole("article", { name: "standup.m4a" })).toBeTruthy();
    expect(screen.getByRole("status").textContent).toContain("Writing the notes");

    await emit({ kind: "summaryDelta", id: "m1", text: "someone else's" });
    await emit({ kind: "summaryDelta", id: "m2", text: "# Greet" });
    expect(screen.getByRole("region", { name: "Notes" }).textContent).not.toContain("Greet");
    await emit({ kind: "summaryDelta", id: "m2", text: "ings\n\nSaid hello." });
    // Streamed text is split into word spans: read the region's text.
    const notes = screen.getByRole("region", { name: "Notes" }).textContent;
    expect(notes).not.toContain("someone else's");
    expect(notes).toContain("Said hello.");

    stored[0].summary = "Said hello.";
    stored[0].title = "Greetings";
    await act(async () => finishProcess({ id: "m2" }));
    await settle();
    expect(screen.getByRole("heading", { name: "Greetings" })).toBeTruthy();
    expect(screen.getByTitle("Imported from").textContent).toBe("standup.m4a");
    expect(screen.queryByRole("status")).toBeNull();
    expect(within(screen.getByRole("region", { name: "Notes" })).getByText("Write again")).toBeTruthy();
  });

  test("a stop is not reported as a failure, a real failure is", async () => {
    render(<MeetingsPage openPane={() => {}} />);
    await settle();
    fireEvent.click(screen.getByText("Import recording"));
    await settle();
    fireEvent.click(screen.getByText("Stop"));
    expect(calls.at(-1)?.command).toBe("meeting_stop");
    await act(async () => finishProcess({ error: "stopped" }));
    await settle();
    expect(screen.queryByText("stopped")).toBeNull();

    fireEvent.click(screen.getByText("Import recording"));
    await settle();
    await act(async () => finishProcess({ error: "this recording cannot be read: no audio track" }));
    await settle();
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("this recording cannot be read: no audio track");
    fireEvent.click(within(alert).getByLabelText("Close"));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("a page opened while a job runs shows it, can stop it, and lets go when it ends", async () => {
    running = { kind: "process", id: "m2", name: "standup.m4a", stage: "speech", done: 1, total: 4 };
    render(<MeetingsPage openPane={() => {}} />);
    await settle();
    expect(screen.getByRole("status").textContent).toContain("Recognizing speech… 25%");
    expect((screen.getByText("Import recording").closest("button") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByText("Stop"));
    expect(calls.at(-1)?.command).toBe("meeting_stop");

    running = null;
    await emit({ kind: "ended" });
    await settle();
    expect(screen.queryByRole("status")).toBeNull();
    expect((screen.getByText("Import recording").closest("button") as HTMLButtonElement).disabled).toBe(false);
  });

  test("a call turned away as busy leaves the job that runs on its card", async () => {
    render(<MeetingsPage openPane={() => {}} />);
    await settle();
    fireEvent.click(screen.getByText("Import recording"));
    await settle();
    // Another job held the slot all along.
    running = { kind: "summary", id: "m1", stage: "notes", done: 0, total: 0 };
    await act(async () => finishProcess({ error: "a recording is already being processed — wait for it or stop it" }));
    await settle();
    expect(screen.getByText("a recording is already being processed — wait for it or stop it")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toContain("Writing the notes");
  });

  test("one Record button starts muted without microphone permission and denial leaves the call running", async () => {
    access = { microphone: "denied", call: "granted" };
    render(<MeetingsPage openPane={() => {}} />);
    expect(screen.queryByRole("button", { name: "System audio only" })).toBeNull();
    const record = screen.getByRole("button", { name: "Record" }) as HTMLButtonElement;
    await waitFor(() => expect(record.disabled).toBe(false));
    fireEvent.click(record);
    const card = within(await screen.findByRole("status", { name: "Recording" }));
    expect(calls.find((c) => c.command === "meeting_record_start")?.args).toEqual({ mode: "systemOnly" });
    expect(calls.some((c) => ["meeting_recording_access_request", "meeting_microphones", "meeting_record_mute"].includes(c.command))).toBe(false);
    fireEvent.click(card.getByText("Unmute"));
    await waitFor(() => expect(calls.some((c) => c.command === "meeting_record_mute")).toBe(true));
    expect(card.getByText("Muted")).toBeTruthy();
    expect(card.getByRole("meter", { name: "Call" })).toBeTruthy();
    expect(calls.some((c) => c.command === "meeting_record_stop")).toBe(false);
    fireEvent.click(card.getByText("Stop"));
    await waitFor(() => expect(screen.queryByRole("status", { name: "Recording" })).toBeNull());
  });

  test("a scheduled session can enable and mute the microphone in the same file after reopening", async () => {
    recordingNow = { id: "scheduled", mode: "systemOnly", muted: true, seconds: 30 };
    render(<MeetingsPage openPane={() => {}} />);
    const card = within(await screen.findByRole("status", { name: "Recording" }));
    expect(card.getByText("Muted")).toBeTruthy();
    fireEvent.click(card.getByText("Unmute"));
    await card.findByText("Mute");
    await emit({ kind: "recording", mode: "systemOnly", id: "scheduled", seconds: 31, mic: 0.3, call: 0.4, muted: false });
    expect(card.getByRole("meter", { name: "You" }).getAttribute("aria-valuenow")).toBe("0.3");
    fireEvent.click(card.getByText("Mute"));
    await card.findByText("Unmute");
    expect(calls.filter((c) => c.command === "meeting_record_mute").map((c) => c.args)).toEqual([
      { id: "scheduled", on: false }, { id: "scheduled", on: true },
    ]);
    expect(calls.some((c) => ["meeting_record_start", "meeting_record_stop"].includes(c.command))).toBe(false);
  });

  test("a call recorded shows its length and both sides' levels, and once stopped waits in the list", async () => {
    render(<MeetingsPage openPane={() => {}} />);
    await settle();
    fireEvent.click(screen.getByText("Record"));
    await settle();
    expect(calls.some((c) => c.command === "meeting_record_start")).toBe(true);
    const card = () => screen.getByRole("status", { name: "Recording" });
    expect((screen.getByText("Record").closest("button") as HTMLButtonElement).disabled).toBe(true);

    await emit({ kind: "recording", id: "r1", seconds: 65, mic: 0.25, call: 0.04 });
    expect(card().textContent).toContain("1:05");
    expect(within(card()).getByRole("meter", { name: "You" }).getAttribute("aria-valuenow")).toBe("0.25");
    expect(within(card()).getByRole("meter", { name: "Call" }).getAttribute("aria-valuenow")).toBe("0.04");

    fireEvent.click(within(card()).getByText("Stop"));
    await settle();
    // The recorder's last moment, told after the stop: late, not a new recording.
    await emit({ kind: "recording", id: "r1", seconds: 95, mic: 0.1, call: 0.1 });
    expect(screen.queryByRole("status", { name: "Recording" })).toBeNull();
    expect(screen.getByText("Not transcribed")).toBeTruthy();
    expect(screen.getByText("Recorded call")).toBeTruthy();
    expect(screen.getByText("1:35")).toBeTruthy();
    expect(calls.some((c) => c.command === "meeting_process_recording")).toBe(false);
  });

  test("a second click on Record or Stop while the first is on its way is not a second call", async () => {
    render(<MeetingsPage openPane={() => {}} />);
    await settle();
    fireEvent.click(screen.getByText("Record"));
    fireEvent.click(screen.getByText("Record"));
    await settle();
    expect(calls.filter((c) => c.command === "meeting_record_start").length).toBe(1);

    const stop = within(screen.getByRole("status", { name: "Recording" })).getByText("Stop");
    fireEvent.click(stop);
    fireEvent.click(stop);
    await settle();
    expect(calls.filter((c) => c.command === "meeting_record_stop").length).toBe(1);
    expect(screen.queryByText("nothing is being recorded")).toBeNull();
    expect((screen.getByText("Record").closest("button") as HTMLButtonElement).disabled).toBe(false);
  });

  test("a recording that ends by itself says why and waits in the list", async () => {
    render(<MeetingsPage openPane={() => {}} />);
    await settle();
    fireEvent.click(screen.getByText("Record"));
    await settle();
    expect(screen.getByRole("status", { name: "Recording" })).toBeTruthy();

    recordingNow = null;
    recordings = [{ id: "r1", created: "2026-10-21T10:00:00Z", seconds: 40 }];
    // The window reads the code and its params, not the message beside them.
    await emit({ kind: "recordingEnded", id: "r1", error: { code: "meeting.store", params: { reason: "No space left on device" }, message: "saving failed" } });
    await settle();
    expect(screen.queryByRole("status", { name: "Recording" })).toBeNull();
    expect(screen.getByText("meeting notes: No space left on device")).toBeTruthy();
    expect(screen.getByText("Recorded call")).toBeTruthy();
    // Its last level, told late, does not bring it back.
    await emit({ kind: "recording", id: "r1", seconds: 40, mic: 0.1, call: 0.1 });
    expect(screen.queryByRole("status", { name: "Recording" })).toBeNull();
  });

  test("an old recording snapshot cannot resurrect a call stopped from the tray", async () => {
    let finish!: (value: typeof recordingNow) => void;
    delayedRecording = new Promise((resolve) => { finish = resolve; });
    render(<MeetingsPage openPane={() => {}} />);
    await waitFor(() => expect(calls.some((c) => c.command === "meeting_recording")).toBe(true));
    await emit({ kind: "recordingEnded", id: "old", error: null });
    await act(async () => finish({ id: "old", mode: "systemOnly", seconds: 21, muted: true }));
    expect(screen.queryByRole("status", { name: "Recording" })).toBeNull();
  });

  test("focus restores a missed handoff and a missed stop without polling", async () => {
    recordingNow = { id: "old", mode: "systemOnly", seconds: 62, muted: true };
    render(<MeetingsPage openPane={() => {}} />);
    await screen.findByText("1:02");
    recordingNow = { id: "next", mode: "systemOnly", seconds: 3, muted: true };
    await act(async () => void window.dispatchEvent(new Event("focus")));
    await screen.findByText("0:03");
    await emit({ kind: "recordingEnded", id: "old", error: null });
    expect(screen.getByText("0:03")).toBeTruthy();
    recordingNow = null;
    recordings = [{ id: "next", created: at(0, 15), seconds: 45 }];
    await act(async () => void window.dispatchEvent(new Event("focus")));
    await screen.findByText("Recorded call");
    expect(screen.queryByRole("status", { name: "Recording" })).toBeNull();
    expect(calls.filter((c) => c.command === "meeting_recording")).toHaveLength(3);
  });

  test("a recording stopped from the menu bar leaves the page and its file is listed", async () => {
    render(<MeetingsPage openPane={() => {}} />);
    await settle();
    fireEvent.click(screen.getByText("Record"));
    await settle();
    expect(screen.getByRole("status", { name: "Recording" })).toBeTruthy();

    recordings = [{ id: "r1", created: "2026-10-21T10:00:00Z", seconds: 12 }];
    await emit({ kind: "recordingEnded", id: "r1", error: null });
    await settle();
    expect(screen.queryByRole("status", { name: "Recording" })).toBeNull();
    expect(screen.getByText("Recorded call")).toBeTruthy();
  });

  test("your microphone is muted and heard again while the call records; a page opened later knows", async () => {
    render(<MeetingsPage openPane={() => {}} />);
    await settle();
    fireEvent.click(screen.getByText("Record"));
    await settle();
    const card = () => screen.getByRole("status", { name: "Recording" });
    expect(card().textContent).not.toContain("Muted");
    fireEvent.click(within(card()).getByText("Mute"));
    await settle();
    expect(calls.some((c) => c.command === "meeting_record_mute" && c.args?.on === true)).toBe(true);
    expect(card().textContent).toContain("Muted");
    // A level event keeps it so.
    await emit({ kind: "recording", id: "r1", seconds: 3, mic: 0, call: 0.2 });
    expect(within(card()).getByText("Unmute").closest("button")!.getAttribute("aria-pressed")).toBe("true");

    cleanup();
    render(<MeetingsPage openPane={() => {}} />);
    await settle();
    expect(card().textContent).toContain("Muted");
    fireEvent.click(within(card()).getByText("Unmute"));
    await settle();
    expect(recordingNow!.muted).toBe(false);
    expect(card().textContent).not.toContain("Muted");
  });

  test("a microphone muted from the menu bar shows muted on the page, and heard again", async () => {
    render(<MeetingsPage openPane={() => {}} />);
    await settle();
    fireEvent.click(screen.getByText("Record"));
    await settle();
    const card = () => screen.getByRole("status", { name: "Recording" });
    await emit({ kind: "recording", id: "r1", seconds: 5, mic: 0, call: 0.1, muted: true });
    expect(within(card()).getByText("Unmute").closest("button")!.getAttribute("aria-pressed")).toBe("true");
    expect(card().textContent).toContain("Muted");
    await emit({ kind: "recording", id: "r1", seconds: 6, mic: 0, call: 0.1, muted: false });
    expect(within(card()).getByText("Mute").closest("button")!.getAttribute("aria-pressed")).toBe("false");
  });

  test("Transcribe makes a recording a meeting; one asked for while a job runs waits for it", async () => {
    recordings = [
      { id: "r1", created: "2026-10-21T10:00:00Z", seconds: 60 },
      { id: "r2", created: "2026-10-21T09:00:00Z", seconds: 30 },
    ];
    render(<MeetingsPage openPane={() => {}} />);
    await settle();
    const [first, second] = screen.getAllByText("Transcribe");
    fireEvent.click(first);
    await settle();
    expect(calls.filter((c) => c.command === "meeting_process_recording").map((c) => c.args?.id)).toEqual(["r1"]);
    expect(screen.getByRole("status").textContent).toContain("Starting");
    // The one being transcribed is neither asked for again nor deleted under the job.
    expect(screen.getByText("Transcribing")).toBeTruthy();
    expect(screen.getAllByText("Transcribe")).toHaveLength(1);
    expect((screen.getAllByLabelText(/^Delete Recorded call/)[0] as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(second);
    await settle();
    expect(screen.getByText("Waiting")).toBeTruthy();
    const waiting = screen.getAllByLabelText(/^Delete Recorded call/)[1] as HTMLButtonElement;
    expect(waiting.disabled).toBe(true); // it is about to be read
    expect(calls.filter((c) => c.command === "meeting_process_recording")).toHaveLength(1);

    await act(async () => finishRecording({ id: "m9" }));
    await settle();
    expect(calls.filter((c) => c.command === "meeting_process_recording").map((c) => c.args?.id)).toEqual(["r1", "r2"]);
    await act(async () => finishRecording({ id: "m10" }));
    await settle();
    expect(screen.queryByText("Not transcribed")).toBeNull();
  });

  test("with Auto-transcribe on, a Stop delegates transcription to the backend", async () => {
    render(<MeetingsPage openPane={() => {}} />);
    await settle();
    expect(screen.queryByRole("switch")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Recording settings" }));
    const toggle = screen.getByRole("switch", { name: "Transcribe when a recording stops" });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(toggle);
    await settle();
    expect(autoOn).toBe(true);
    expect(toggle.getAttribute("aria-checked")).toBe("true");

    fireEvent.click(screen.getByText("Record"));
    await settle();
    fireEvent.click(within(screen.getByRole("status", { name: "Recording" })).getByText("Stop"));
    await settle();
    expect(calls.filter((c) => c.command === "meeting_process_recording").map((c) => c.args?.id)).toEqual([]);
  });

  test("with Auto-transcribe on, the menu bar event never duplicates the backend job", async () => {
    autoOn = true;
    render(<MeetingsPage openPane={() => {}} />);
    await settle();
    fireEvent.click(screen.getByText("Record"));
    await settle();
    await emit({ kind: "recording", id: "r1", seconds: 5, mic: 0.1, call: 0.1, muted: false });
    // One that ended by itself names a failure, not a Stop: nothing to transcribe.
    await emit({ kind: "recordingEnded", id: "r2", error: { code: "meeting.store", params: { reason: "No space left on device" }, message: "meeting notes: No space left on device" } });
    await settle();
    expect(calls.some((c) => c.command === "meeting_process_recording")).toBe(false);
    await emit({ kind: "recordingEnded", id: "r1", error: null });
    await settle();
    expect(calls.filter((c) => c.command === "meeting_process_recording").map((c) => c.args?.id)).toEqual([]);
  });

  test("noise reduction on the microphone is on until turned off, and stays as set", async () => {
    render(<MeetingsPage openPane={() => {}} />);
    await settle();
    const toggle = () => screen.getByRole("switch", { name: "Reduce noise on your side before transcribing" });
    const gear = () => screen.getByRole("button", { name: "Recording settings" });
    fireEvent.click(gear());
    await settle();
    expect(toggle().getAttribute("aria-checked")).toBe("true");
    fireEvent.click(toggle());
    await settle();
    expect(denoiseOn).toBe(false);
    expect(toggle().getAttribute("aria-checked")).toBe("false");

    // A click inside keeps it open; Escape and a click outside close it.
    expect(gear().getAttribute("aria-expanded")).toBe("true");
    fireEvent.keyDown(document, { key: "Escape", code: "Escape" });
    expect(screen.queryByRole("switch")).toBeNull();
    fireEvent.click(gear());
    await settle();
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("switch")).toBeNull();

    cleanup();
    render(<MeetingsPage openPane={() => {}} />);
    await settle();
    fireEvent.click(gear());
    await settle();
    expect(toggle().getAttribute("aria-checked")).toBe("false");
  });

  test("model access is independent of auto-recording and can be revoked", async () => {
    scheduledDate = localDay();
    render(<MeetingsPage openPane={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Recording settings" }));
    const toggle = screen.getByRole("switch", { name: "Model access to calendar" }) as HTMLButtonElement;
    await waitFor(() => expect(toggle.disabled).toBe(false));
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    for (const on of [true, false]) {
      fireEvent.click(toggle);
      await waitFor(() => {
        expect(toggle.disabled).toBe(false);
        expect(toggle.getAttribute("aria-checked")).toBe(String(on));
      });
    }
    expect(calls.some((c) => c.command === "meeting_schedule_set")).toBe(false);
  });

  test("auto-recording sits in the recording settings: off without a calendar, confirmed once when turned on", async () => {
    render(<MeetingsPage openPane={() => {}} />);
    await settle();
    const gear = () => screen.getByRole("button", { name: "Recording settings" });
    fireEvent.click(gear());
    const off = screen.getByRole("switch", { name: "Record meetings automatically" }) as HTMLButtonElement;
    expect(off.disabled).toBe(true);
    expect(screen.getByText("Add an Exchange calendar to enable auto-recording and model access")).toBeTruthy();
    expect((screen.getByRole("switch", { name: "Model access to calendar" }) as HTMLButtonElement).disabled).toBe(true);
    cleanup();

    scheduledDate = localDay();
    render(<MeetingsPage openPane={() => {}} />);
    await settle();
    fireEvent.click(gear());
    const toggle = screen.getByRole("switch", { name: "Record meetings automatically" }) as HTMLButtonElement;
    await waitFor(() => expect(toggle.disabled).toBe(false));
    fireEvent.click(toggle);
    expect(screen.getByText(/even when you have not joined/)).toBeTruthy();
    // The confirmation is the short one, as a list of three points; the full note stays in the sheet's tip.
    const mic = screen.getByText(/you have to do that yourself/);
    expect(mic.tagName).toBe("LI");
    expect(mic.parentElement?.children).toHaveLength(3);
    expect(screen.queryByText(/Check your organization/)).toBeNull();
    expect(calls.some((c) => c.command === "meeting_schedule_set")).toBe(false);
    fireEvent.click(screen.getByText("Cancel"));
    expect(autoRecord).toBe(false);
    fireEvent.click(toggle);
    fireEvent.click(screen.getByText("Enable auto-recording"));
    await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("true"));
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("false"));
    expect(calls.filter((c) => c.command === "meeting_schedule_set")).toHaveLength(2);
    expect(calls.some((c) => c.command === "meeting_recording_access_request")).toBe(false);
  });

  test("the microphone recorded from is chosen in the settings and kept; one unplugged says so", async () => {
    render(<MeetingsPage openPane={() => {}} />);
    await settle();
    const gear = () => screen.getByRole("button", { name: "Recording settings" });
    fireEvent.click(gear());
    await settle();
    fireEvent.click(screen.getByRole("button", { name: /System default microphone/ }));
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["System default", "MacBook Microphone", "USB Headset"]);
    fireEvent.click(screen.getByRole("option", { name: /USB Headset/ }));
    await settle();
    expect(microphone).toBe("coreaudio:usb");
    expect(screen.getByRole("button", { name: /USB Headset/ })).toBeTruthy();

    // Unplugged, it stays chosen and says so; the default is a pick away.
    cleanup();
    microphones = microphones.filter((m) => m.id !== "coreaudio:usb");
    render(<MeetingsPage openPane={() => {}} />);
    await settle();
    fireEvent.click(gear());
    await settle();
    fireEvent.click(screen.getByRole("button", { name: /not plugged in/ }));
    fireEvent.click(screen.getByRole("option", { name: /System default/ }));
    await settle();
    expect(microphone).toBeNull();
  });

  test("a page opened while a call is recorded shows it; a silent call says to check the permission", async () => {
    recordingNow = { mode: "both", id: "r7", seconds: 30, muted: false };
    render(<MeetingsPage openPane={() => {}} />);
    await settle();
    const card = () => screen.getByRole("status", { name: "Recording" });
    expect(card().textContent).toContain("0:30");
    await emit({ kind: "recording", id: "r7", seconds: 200, mic: 0, call: 0 });
    expect(card().textContent).not.toContain("No sound from the call"); // nobody spoke at all
    await emit({ kind: "recording", id: "r7", seconds: 201, mic: 0, call: 0.2 });
    await emit({ kind: "recording", id: "r7", seconds: 300, mic: 0.3, call: 0 });
    expect(card().textContent).not.toContain("No sound from the call"); // not two minutes since the call was last heard
    await emit({ kind: "recording", id: "r7", seconds: 330, mic: 0.3, call: 0 });
    expect(card().textContent).toContain("No sound from the call");
    await emit({ kind: "recording", id: "r7", seconds: 331, mic: 0.3, call: 0.2 });
    expect(card().textContent).not.toContain("No sound from the call");
  });

  test("each side the system has not allowed has its own note, with its way to allow it", async () => {
    access = { microphone: "notAsked", call: "denied" };
    render(<MeetingsPage openPane={() => {}} />);
    await settle();
    const mic = () => screen.queryByRole("note", { name: "Microphone permission" });
    const call = () => screen.queryByRole("note", { name: "System audio permission" });
    const record = () => screen.getByText("Record").closest("button") as HTMLButtonElement;
    expect(record().disabled).toBe(true); // a recording would ask past the notes
    expect(screen.queryByRole("button", { name: "System audio only" })).toBeNull();
    expect(mic()!.textContent).toContain("macOS asks once");
    expect(call()!.textContent).toContain("Turned off in System Settings");

    fireEvent.click(within(mic()!).getByText("Allow"));
    await settle();
    expect(calls.some((c) => c.command === "meeting_recording_access_request" && c.args?.source === "microphone")).toBe(true);
    expect(mic()).toBeNull();
    expect(call()).not.toBeNull();
    expect(record().disabled).toBe(true); // one is still missing

    fireEvent.click(within(call()!).getByText("Open System Settings"));
    await settle();
    expect(calls.some((c) => c.command === "meeting_recording_access_settings" && c.args?.source === "call")).toBe(true);
    expect(calls.some((c) => c.command === "meeting_recording_access_request" && c.args?.source === "call")).toBe(false);

    // Turned on in System Settings, then back to the app.
    access.call = "granted";
    await act(async () => void window.dispatchEvent(new Event("focus")));
    await settle();
    expect(call()).toBeNull();
    expect(record().disabled).toBe(false);
  });

  test("nothing is said where the system does not say", async () => {
    access = { microphone: "unknown", call: "unknown" };
    render(<MeetingsPage openPane={() => {}} />);
    await settle();
    expect(screen.queryAllByRole("note")).toHaveLength(0);
    expect((screen.getByText("Record").closest("button") as HTMLButtonElement).disabled).toBe(false);
  });

  test("a recording is deleted only after it is confirmed", async () => {
    recordings = [{ id: "r1", created: "2026-10-21T10:00:00Z", seconds: 60 }];
    render(<MeetingsPage openPane={() => {}} />);
    await settle();
    fireEvent.click(screen.getByLabelText(/^Delete Recorded call/));
    expect(screen.getByText("The recording goes, and with it the only copy of this call.")).toBeTruthy();
    fireEvent.click(screen.getByText("Delete"));
    await settle();
    expect(calls.some((c) => c.command === "meeting_recording_delete" && c.args?.id === "r1")).toBe(true);
    expect(screen.queryByText("Recorded call")).toBeNull();
  });

  test("a meeting is deleted only after it is confirmed", async () => {
    render(<MeetingsPage openPane={() => {}} />);
    await settle();
    fireEvent.click(screen.getByLabelText("Delete planning.wav"));
    expect(calls.some((c) => c.command === "meeting_delete")).toBe(false);
    fireEvent.click(within(screen.getByRole("dialog")).getByText("Delete"));
    await settle();
    expect(calls.some((c) => c.command === "meeting_delete" && c.args?.id === "m1")).toBe(true);
    expect(screen.getByText(/No meetings yet/)).toBeTruthy();
  });

  test("a speaker renamed in place is called so in the transcript; Escape keeps the name", async () => {
    render(<MeetingsPage openPane={() => {}} />);
    await settle();
    fireEvent.click(screen.getByText("planning.wav"));
    await settle();
    const speakers = within(screen.getByLabelText("Speakers"));
    fireEvent.click(speakers.getByText("Speaker 2"));
    const field = screen.getByLabelText("Name of speaker 2");
    fireEvent.change(field, { target: { value: "Илья" } });
    fireEvent.keyDown(field, { key: "Enter", code: "Enter" });
    await settle();
    expect(calls.at(-1)).toEqual({ command: "meeting_rename_speaker", args: { id: "m1", speaker: 1, name: "Илья" } });
    const transcript = within(screen.getByRole("region", { name: "Transcript" }));
    expect(transcript.getAllByText("Илья").length).toBe(2);
    expect(transcript.queryByText("Speaker 2")).toBeNull();

    const before = calls.length;
    fireEvent.click(speakers.getByText("Speaker 1"));
    fireEvent.change(screen.getByLabelText("Name of speaker 1"), { target: { value: "x" } });
    fireEvent.keyDown(screen.getByLabelText("Name of speaker 1"), { key: "Escape", code: "Escape" });
    await settle();
    expect(calls.length).toBe(before);
    expect(speakers.getByText("Speaker 1")).toBeTruthy();
  });

  test("a name typed is saved by clicking away or by ✓, unchanged it is not; × clears it", async () => {
    render(<MeetingsPage openPane={() => {}} />);
    await settle();
    fireEvent.click(screen.getByText("planning.wav"));
    await settle();
    const speakers = within(screen.getByLabelText("Speakers"));
    const renames = () => calls.filter((c) => c.command === "meeting_rename_speaker");

    fireEvent.click(speakers.getByText("Speaker 1"));
    fireEvent.blur(screen.getByLabelText("Name of speaker 1"));
    await settle();
    expect(renames()).toEqual([]);

    fireEvent.click(speakers.getByText("Speaker 1"));
    fireEvent.change(screen.getByLabelText("Name of speaker 1"), { target: { value: "Оксана" } });
    fireEvent.blur(screen.getByLabelText("Name of speaker 1"));
    await settle();
    expect(renames().at(-1)?.args).toEqual({ id: "m1", speaker: 0, name: "Оксана" });

    fireEvent.click(speakers.getByText("Оксана"));
    fireEvent.click(screen.getByLabelText("Clear"));
    expect((screen.getByLabelText("Name of speaker 1") as HTMLInputElement).value).toBe("");
    fireEvent.click(screen.getByLabelText("Save name"));
    await settle();
    expect(renames().at(-1)?.args).toEqual({ id: "m1", speaker: 0, name: "" });
    expect(renames().length).toBe(2);
    expect(speakers.getByText("Speaker 1")).toBeTruthy();
  });

  test("a long meeting's notes say which part is being read", async () => {
    render(<MeetingsPage openPane={() => {}} />);
    await settle();
    fireEvent.click(screen.getByText("Import recording"));
    await settle();
    await emit({ kind: "progress", id: "m3", name: "long.m4a", stage: "notes", done: 1, total: 4 });
    expect(screen.getByRole("status").textContent).toContain("Writing the notes… part 2 of 4");
    await emit({ kind: "progress", id: "m3", name: "long.m4a", stage: "notes", done: 4, total: 4 });
    expect(screen.getByRole("status").textContent).not.toContain("part");
    await act(async () => finishProcess({ id: "m3" }));
  });

  test("voices are listed only while the voice memory is on, and one is forgotten once confirmed", async () => {
    render(<MeetingsPage openPane={() => {}} />);
    await settle();
    expect(screen.queryByText("Voices")).toBeNull();
    cleanup();

    voiceMemoryOn = true;
    voices = [{ id: "v1", name: "Альбина", meetings: 2 }];
    render(<MeetingsPage openPane={() => {}} />);
    await settle();
    fireEvent.click(screen.getByText("Voices"));
    await settle();
    const panel = within(screen.getByRole("complementary", { name: "Voices" }));
    expect(panel.getByText("Альбина")).toBeTruthy();
    expect(panel.getByText("2 meetings")).toBeTruthy();
    fireEvent.click(panel.getByLabelText("Forget Альбина"));
    expect(calls.some((c) => c.command === "meeting_voice_delete")).toBe(false);
    fireEvent.click(within(screen.getByRole("dialog")).getByText("Forget"));
    await settle();
    expect(calls.at(-1)).toEqual({ command: "meeting_voice_delete", args: { id: "v1" } });
    expect(panel.getByText(/No voices yet/)).toBeTruthy();
  });

  test("a name the voice memory gave says so on its speaker", async () => {
    stored[0].names = { "1": "Илья" };
    stored[0].guessed = [1];
    render(<MeetingsPage openPane={() => {}} />);
    await settle();
    fireEvent.click(screen.getByText("planning.wav"));
    await settle();
    const speakers = within(screen.getByLabelText("Speakers"));
    expect(speakers.getByText("Илья").getAttribute("title")).toContain("Recognized by voice");
    expect(speakers.getByText("Speaker 1").getAttribute("title")).toBe("Rename");

    // Kept as it is with ✓: the guess becomes the user's.
    fireEvent.click(speakers.getByText("Илья"));
    fireEvent.click(screen.getByLabelText("Save name"));
    await settle();
    expect(calls.at(-1)).toEqual({ command: "meeting_rename_speaker", args: { id: "m1", speaker: 1, name: "Илья" } });
  });

  test("times read as minutes, and hours past an hour", () => {
    expect([clock(5.4), clock(754), clock(3725)]).toEqual(["0:05", "12:34", "1:02:05"]);
  });

  test("a day picked in the calendar leaves that day's meetings and recordings; pressed again, it shows all", async () => {
    stored = [
      // Half past midnight, written in another zone: the day is the user's own, not the string's.
      { ...structuredClone(call), id: "m1", created: late(10) },
      { ...structuredClone(call), id: "m2", name: "retro.wav", created: at(0, 12) },
    ];
    recordings = [{ id: "r1", created: at(0, 10), seconds: 60 }];
    render(<MeetingsPage openPane={() => {}} />);
    await settle();
    const calendar = () => within(screen.getByRole("group", { name: "Calendar" }));
    expect(calendar().getByLabelText(`${dayNamed(0, 10)}, 2 meetings`)).toBeTruthy();
    expect(calendar().getByText("10").className).toContain("has");
    expect(calendar().getByText("11").className).not.toContain("has");

    fireEvent.click(calendar().getByText("10"));
    expect(calendar().getByText("10").getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText("planning.wav")).toBeTruthy();
    expect(screen.getByText("Recorded call")).toBeTruthy();
    expect(screen.queryByText("retro.wav")).toBeNull();

    fireEvent.click(calendar().getByText("10"));
    expect(calendar().getByText("10").getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByText("retro.wav")).toBeTruthy();

    // And the list's own way back.
    fireEvent.click(calendar().getByText("10"));
    fireEvent.click(screen.getByText("All meetings"));
    expect(screen.getByText("retro.wav")).toBeTruthy();
  });

  test("a day with nothing on it says so, under its own heading", async () => {
    render(<MeetingsPage openPane={() => {}} />);
    await settle();
    fireEvent.click(within(screen.getByRole("group", { name: "Calendar" })).getByText("11"));
    const now = new Date();
    expect(screen.getByRole("heading", { level: 3 }).textContent).toBe(day(new Date(now.getFullYear(), now.getMonth(), 11, 12)));
    expect(screen.getByText("No meetings on this day")).toBeTruthy();
    expect(screen.queryByText("planning.wav")).toBeNull();

    fireEvent.click(screen.getByText("All meetings"));
    expect(screen.getByText("planning.wav")).toBeTruthy();
  });

  test("ongoing calls are highlighted and only a click opens a room", async () => {
    scheduledDate = localDay();
    inProgress = true;
    render(<MeetingsPage openPane={() => {}} />);
    const button = await screen.findByRole("button", { name: "Join" });
    expect(opened).toEqual([]);
    for (const i of [0, 1, 2]) {
      const row = screen.getByText("Workshop " + i).closest("article")!;
      expect(row.classList.contains("current")).toBe(i !== 2);
      expect(!!within(row).queryByText("Now")).toBe(i !== 2);
    }
    fireEvent.click(button);
    await waitFor(() => expect(opened).toEqual(["https://corp.ktalk.ru/team"]));
    expect(calls.some((c) => c.command === "meeting_record_start")).toBe(false);
  });

  test("the agenda opens the available fragments and ignores deleted results", async () => {
    scheduledDate = localDay();
    fragments = ["r1", "m1", "gone"];
    recordings = [{ id: "r1", created: at(0, 15), seconds: 40 }];
    stored = [{ ...structuredClone(call), id: "m1" }];
    render(<MeetingsPage openPane={() => {}} />);
    fireEvent.click(await screen.findByText(/Listen ·/));
    const dialog = screen.getByRole("dialog");
    expect(dialog.querySelector("audio")?.getAttribute("src")).toContain("/recordings/r1");
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    fireEvent.click(screen.getByText(/Open transcript ·/));
    await waitFor(() => expect(calls.some((c) => c.command === "meeting_get" && c.args?.id === "m1")).toBe(true));
    expect(calls.some((c) => c.args?.id === "gone")).toBe(false);
  });

  test("the calendar prefills a free slot and waits for confirmation without opening mail", async () => {
    scheduledDate = localDay(new Date(at(1, 15)));
    managed = true;
    render(<MeetingsPage openPane={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Next month" }));
    fireEvent.click(await screen.findByLabelText(/15.*Exchange events/));
    fireEvent.click(await screen.findByText("Workshop 0"));
    const sheet = within(await screen.findByRole("complementary", { name: "Meeting schedule" }));
    const time = () => (screen.getByLabelText("Start (HH:MM)") as HTMLInputElement).value;
    fireEvent.click(await sheet.findByLabelText("New meeting"));
    expect(time()).toBe("09:00");
    fireEvent.click(screen.getByText("Cancel"));
    fireEvent.click(sheet.getByText("Hourly grid"));
    const slot = sheet.getByLabelText(/New meeting · [^·]*15[^·]* · 0?1:30 PM/);
    expect(sheet.queryByLabelText(/New meeting · [^·]*15[^·]* · 12:30 PM/)).toBeNull();
    fireEvent.click(slot);
    expect(time()).toBe("13:30");
    fireEvent.change(screen.getByLabelText("Subject"), { target: { value: "Free slot" } });
    fireEvent.click(screen.getByText("Review meeting"));
    expect(calls.some((c) => c.command === "mail_create_meeting")).toBe(false);
    fireEvent.click(screen.getByText("Add to calendar"));
    await screen.findByText("Personal event added to your calendar.");
    expect(calls.find((c) => c.command === "mail_create_meeting")?.args).toMatchObject({
      request: { session: "calendar-session", subject: "Free slot", start: new Date(at(1, 15)).setHours(13, 30) },
    });
    expect(calls.some((c) => c.command === "mail_inbox")).toBe(false);
  });

  test("an organizer explicitly reviews changes and cancellations of a whole series", async () => {
    scheduledDate = localDay(new Date(at(1, 15)));
    managed = true;
    render(<MeetingsPage openPane={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Next month" }));
    fireEvent.click(await screen.findByLabelText(/15.*Exchange events/));
    fireEvent.click(await screen.findByText("Workshop 0"));
    const writes = () => calls.filter((c) => c.command === "meeting_calendar_revise");
    fireEvent.click(await screen.findByRole("button", { name: "Cancel entire series" }));
    fireEvent.click(await screen.findByText("Keep meeting"));
    expect(writes()).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Edit entire series" }));
    const time = await screen.findByLabelText("Start (HH:MM)");
    fireEvent.click(screen.getByText("Review meeting"));
    expect(screen.getByText(/meeting has not changed/)).toBeTruthy();
    fireEvent.change(time, { target: { value: "16:30" } });
    expect((screen.getByLabelText("Attendees") as HTMLTextAreaElement).readOnly).toBe(true);
    fireEvent.click(screen.getByText("Review meeting"));
    expect(writes()).toHaveLength(0);
    fireEvent.click(screen.getByText("Save and notify"));
    await screen.findByText(/Calendar updated/);
    expect(writes()[0].args).toMatchObject({ cancel: false, request: {
      session: "revision", start: new Date(at(1, 15)).setHours(16, 30), repeat: { frequency: "weekly", count: 6 },
    } });
    fireEvent.click(within(screen.getByRole("dialog")).getByText("Close"));
    fireEvent.click(screen.getByRole("button", { name: "Cancel entire series" }));
    fireEvent.click(await screen.findByText("Cancel and notify"));
    await screen.findByText(/Meeting cancelled/);
    expect(writes()).toHaveLength(2);
    expect(writes()[1].args).toMatchObject({ cancel: true, request: { session: "revision" } });
  });

  test("the week opens one event, resolves overlapping recordings and navigates without a network sync", async () => {
    scheduledDate = localDay(new Date(at(1, 15)));
    autoRecord = overlap = true;
    render(<MeetingsPage openPane={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Next month" }));
    fireEvent.click(await screen.findByLabelText(/15.*Exchange events/));
    fireEvent.click(await screen.findByText("Workshop 0"));
    const sheet = within(await screen.findByRole("complementary", { name: "Meeting schedule" }));
    await sheet.findByText("Workshop 0");
    expect(sheet.queryByText("Workshop 1")).toBeNull();
    fireEvent.click(sheet.getByText("Hourly grid"));
    fireEvent.click(sheet.getByText("Workshop 0"));
    expect(sheet.queryByText("Workshop 1")).toBeNull();
    expect(sheet.getByText("Auto-recording scheduled")).toBeTruthy();
    expect(sheet.getByText(/Overlaps another/)).toBeTruthy();
    fireEvent.click(sheet.getByRole("button", { name: "Skip auto-recording" }));
    await sheet.findByText("Skipped in auto-recording");
    fireEvent.click(sheet.getByText("All events for this day"));
    expect(sheet.getByText("Workshop 4")).toBeTruthy();
    expect(sheet.queryByText(/Overlaps another/)).toBeNull();
    expect(sheet.getByText("Auto-recording scheduled")).toBeTruthy();
    fireEvent.click(sheet.getByLabelText("Next week"));
    expect(sheet.queryByText("Workshop 0")).toBeNull();
    fireEvent.click(sheet.getByLabelText("Previous week"));
    fireEvent.click(await sheet.findByLabelText(/15.*Exchange events/));
    expect(sheet.getByText("Workshop 0")).toBeTruthy();
    expect(calls.some((c) => c.command === "meeting_calendar_sync")).toBe(false);
  });

  test("an empty archive still shows the selected offline schedule and excludes only one slot", async () => {
    stored = [];
    scheduledDate = localDay(new Date(at(1, 15)));
    render(<MeetingsPage openPane={() => {}} />);
    const calendar = within(screen.getByRole("group", { name: "Calendar" }));
    fireEvent.click(calendar.getByRole("button", { name: "Next month" }));
    const date = await calendar.findByLabelText(/15.*Exchange events/);
    expect(screen.queryByText("Workshop 0")).toBeNull();
    fireEvent.click(date);
    await screen.findByText("Workshop 0");
    expect(screen.getByRole("alert").textContent).toContain("Cannot reach Exchange");
    expect(screen.queryByText("Workshop 4")).toBeNull();
    fireEvent.click(screen.getByText("Show all"));
    expect(screen.getByText("Workshop 4")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Skip auto-recording" }));
    expect(await screen.findByText("Skipped in auto-recording")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Undo exclusion" }).getAttribute("aria-pressed")).toBe("true");
    expect(calls.find((c) => c.command === "meeting_calendar_exclude")?.args).toEqual({
      date: scheduledDate, id: "0", excluded: true,
    });
    fireEvent.click(date);
    await waitFor(() => expect(calls.filter((c) => c.command === "meeting_calendar_day").at(-1)?.args?.date).toBe(localDay()));
    expect(screen.queryByText("Workshop 0")).toBeNull();
  });

  test("the calendar shows the previous, the current or the next month, and keeps the day picked", async () => {
    stored = [
      { ...structuredClone(call), id: "m1", created: at(0, 10) },
      { ...structuredClone(call), id: "m0", name: "last.wav", created: at(-1, 15) },
    ];
    render(<MeetingsPage openPane={() => {}} />);
    await settle();
    const calendar = () => within(screen.getByRole("group", { name: "Calendar" }));
    const prev = () => screen.getByRole("button", { name: "Previous month" }) as HTMLButtonElement;
    const next = () => screen.getByRole("button", { name: "Next month" }) as HTMLButtonElement;
    expect(calendar().getByText(monthNamed(0))).toBeTruthy();
    expect(prev().disabled).toBe(false);
    expect(next().disabled).toBe(false);

    fireEvent.click(prev());
    expect(calendar().getByText(monthNamed(-1))).toBeTruthy();
    expect(prev().disabled).toBe(true);
    fireEvent.click(calendar().getByText("15"));
    expect(screen.getByText("last.wav")).toBeTruthy();
    expect(screen.queryByText("planning.wav")).toBeNull();

    // Moving on keeps the day picked, until it is cleared.
    fireEvent.click(next());
    fireEvent.click(next());
    expect(calendar().getByText(monthNamed(1))).toBeTruthy();
    expect(next().disabled).toBe(true);
    expect(screen.getByText("last.wav")).toBeTruthy();
    expect(screen.queryByText("planning.wav")).toBeNull();
    fireEvent.click(screen.getByText("All meetings"));
    expect(screen.getByText("planning.wav")).toBeTruthy();
  });

  test("the calendar is not shown while a meeting is open, and the day picked waits for the way back", async () => {
    stored = [
      { ...structuredClone(call), id: "m1", created: at(0, 10) },
      { ...structuredClone(call), id: "m2", name: "retro.wav", created: at(0, 12) },
    ];
    render(<MeetingsPage openPane={() => {}} />);
    await settle();
    fireEvent.click(within(screen.getByRole("group", { name: "Calendar" })).getByText("10"));
    fireEvent.click(screen.getByText("planning.wav"));
    await settle();
    expect(screen.queryByRole("group", { name: "Calendar" })).toBeNull();
    fireEvent.click(screen.getByText("All meetings"));
    await settle();
    expect(screen.queryByText("retro.wav")).toBeNull();
    expect(within(screen.getByRole("group", { name: "Calendar" })).getByText("10").getAttribute("aria-pressed")).toBe("true");

    // The schedule stays available even before the first recording.
    cleanup();
    stored = [];
    render(<MeetingsPage openPane={() => {}} />);
    await settle();
    expect(screen.getByText(/No meetings yet/)).toBeTruthy();
    expect(screen.getByRole("group", { name: "Calendar" })).toBeTruthy();
    expect(await screen.findByText("Connect calendar")).toBeTruthy();
  });

  test("the calendar's settings open as a sheet from the bar, swapping with the voices sheet", async () => {
    voiceMemoryOn = true;
    render(<MeetingsPage openPane={() => {}} />);
    await settle();
    const calendarSheet = () => screen.queryByRole("complementary", { name: "Exchange calendar" });
    fireEvent.click(screen.getByRole("button", { name: "Calendar" }));
    expect(await screen.findByRole("complementary", { name: "Exchange calendar" })).toBeTruthy();

    fireEvent.click(screen.getByText("Voices"));
    expect(await screen.findByRole("complementary", { name: "Voices" })).toBeTruthy();
    expect(calendarSheet()).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Calendar" }));
    expect(await screen.findByRole("complementary", { name: "Exchange calendar" })).toBeTruthy();
    expect(screen.queryByRole("complementary", { name: "Voices" })).toBeNull();

    // The same button closes it again; the empty agenda's connect button opens it too.
    fireEvent.click(screen.getByRole("button", { name: "Calendar" }));
    await waitFor(() => expect(calendarSheet()).toBeNull());
    fireEvent.click(screen.getByText("Connect calendar"));
    expect(await screen.findByRole("complementary", { name: "Exchange calendar" })).toBeTruthy();
  });

  test("a call stopped while a past day is picked is there to see", async () => {
    render(<MeetingsPage openPane={() => {}} />);
    await settle();
    fireEvent.click(within(screen.getByRole("group", { name: "Calendar" })).getByText("11"));
    expect(screen.queryByText("planning.wav")).toBeNull();

    fireEvent.click(screen.getByText("Record"));
    await settle();
    fireEvent.click(within(screen.getByRole("status", { name: "Recording" })).getByText("Stop"));
    await settle();
    expect(screen.getByText("Recorded call")).toBeTruthy();
    expect(screen.getByText("planning.wav")).toBeTruthy();
  });

  test("the first of the month stands under its own weekday", async () => {
    render(<MeetingsPage openPane={() => {}} />);
    await settle();
    const now = new Date();
    const calendar = () => screen.getByRole("group", { name: "Calendar" });
    // Three months in a row cannot all start on a Monday: one of them has places before its first day.
    let shown = 0;
    for (const months of [-1, 0, 1]) {
      if (months < shown) fireEvent.click(screen.getByRole("button", { name: "Previous month" }));
      if (months > shown) fireEvent.click(screen.getByRole("button", { name: "Next month" }));
      shown = months;
      const first = new Date(now.getFullYear(), now.getMonth() + months, 1);
      const lead = (first.getDay() + 6) % 7;
      const cells = Array.from(calendar().querySelector(".meetings-calendar-days")!.children);
      expect(cells.slice(0, lead).map((cell) => cell.textContent)).toEqual(Array(lead).fill(""));
      expect(cells[lead].textContent).toBe("1");
      const weekdays = Array.from(calendar().querySelector(".meetings-calendar-week")!.children);
      expect(weekdays[lead].textContent).toBe(first.toLocaleDateString("en-US", { weekday: "short" }));
    }
  });

  test("Today returns to the current month and picks its day, putting the focus there", async () => {
    render(<MeetingsPage openPane={() => {}} />);
    await settle();
    const group = () => within(screen.getByRole("group", { name: "Calendar" }));
    const today = () => screen.getByRole("button", { name: "Today" }) as HTMLButtonElement;
    const pickedDay = () => screen.getByRole("group", { name: "Calendar" }).querySelector('[aria-pressed="true"]') as HTMLButtonElement | null;
    expect(pickedDay()).toBeNull();

    fireEvent.click(today());
    await settle();
    expect(pickedDay()?.textContent).toBe(String(new Date().getDate()));
    expect(document.activeElement).toBe(pickedDay());
    expect(today().disabled).toBe(true);

    fireEvent.click(group().getByRole("button", { name: "Next month" }));
    await settle();
    expect(today().disabled).toBe(false);
    fireEvent.click(today());
    await settle();
    expect(pickedDay()?.textContent).toBe(String(new Date().getDate()));
    expect(document.activeElement).toBe(pickedDay());
    expect(today().disabled).toBe(true);
  });

  test("a month is laid out from Monday, with its own days only", () => {
    // October 2026 starts on a Thursday; June 2026 on a Monday.
    const october = monthDays(new Date(2026, 9, 1));
    expect(october.slice(0, 3)).toEqual([null, null, null]);
    expect(localDay(october[3]!)).toBe("2026-10-01");
    expect(october.filter((date) => date !== null)).toHaveLength(31);
    expect(localDay(october.at(-1)!)).toBe("2026-10-31");
    expect(localDay(monthDays(new Date(2026, 5, 1))[0]!)).toBe("2026-06-01");
    expect(monthDays(new Date(2026, 1, 1)).filter((date) => date !== null)).toHaveLength(28);
  });
});

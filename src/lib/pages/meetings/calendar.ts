import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { localDay } from "../board/board";
import type { Access } from "./meeting";
import type { MessageKey } from "../../ui/i18n";

export type CalendarLogin = { server: string; domain: string; login: string; password: string };
export type CalendarEvent = {
  id: string;
  version: string;
  start: number;
  end: number;
  subject: string;
  joinUrl: string | null;
  meeting: boolean;
  eligible: boolean;
  excluded: boolean;
  allDay: boolean;
  recurring: boolean;
};
export type ActiveRecording = { id: string; occurrence: string; end: number; deadline: number };
export type CalendarDay = {
  createSession?: string;
  managed?: Record<string, string>;
  archive?: Record<string, {
    fragments: string[];
    skipped: "manualRecording" | "conflict" | "missed" | "failed" | null;
  }>;
  automatic: boolean;
  paused: boolean;
  active: ActiveRecording | null;
  modelAccess: boolean;
  delayMinutes: number;
  marked: string[];
  connected: boolean;
  updated: number | null;
  events: CalendarEvent[];
  syncing: boolean;
  issue: MessageKey | null;
  incomplete: boolean;
};

export const meetingCalendarDay = (date?: string, month?: string) =>
  invoke<CalendarDay>("meeting_calendar_day", { date: date ?? null, month: month ?? null });
export const meetingCalendarExclude = (date: string, id: string, excluded: boolean) =>
  invoke<void>("meeting_calendar_exclude", { date, id, excluded });
export const meetingCalendarModelAccess = (on: boolean) =>
  invoke<void>("meeting_calendar_model_access", { on });
export const meetingScheduleDelay = (minutes: number) =>
  invoke<void>("meeting_schedule_delay", { minutes });
export const meetingCalendarConnect = (login: CalendarLogin, consent: boolean) =>
  invoke<void>("meeting_calendar_connect", { login, consent });
export const meetingCalendarSync = () => invoke<void>("meeting_calendar_sync");
export const meetingCalendarDisconnect = () => invoke<void>("meeting_calendar_disconnect");
export const onCalendarChanged = (changed: () => void) => listen("meeting-calendar:changed", changed);
export const meetingCalendarResume = (online: boolean) => invoke<void>("meeting_calendar_resume", { online });

export const meetingScheduleSet = (on: boolean) => invoke<void>("meeting_schedule_set", { on });
export const meetingScheduleActive = () => invoke<ActiveRecording | null>("meeting_schedule_active");
export const meetingScheduleTest = () => invoke<void>("meeting_schedule_test");
export const meetingScheduleSettings = () => invoke<void>("meeting_schedule_settings");
export const meetingSchedulePermission = () => invoke<[Access, boolean]>("meeting_schedule_permission");

// Use local noon across daylight saving transitions. Match the calendar's three-month window.
export function calendarWeek(date: string, today: string) {
  const selected = new Date(date + "T12:00:00");
  const now = new Date(today + "T12:00:00");
  const monday = selected.getDate() - (selected.getDay() + 6) % 7;
  const slot = (offset: number) => {
    const day = new Date(selected.getFullYear(), selected.getMonth(), monday + offset, 12);
    const delta = 12 * (day.getFullYear() - now.getFullYear()) + day.getMonth() - now.getMonth();
    return { day, key: localDay(day), allowed: Math.abs(delta) <= 1 };
  };
  return {
    days: Array.from({ length: 7 }, (_, i) => slot(i)),
    previous: slot(-1), next: slot(7),
  };
}

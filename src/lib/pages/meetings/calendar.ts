import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { MessageKey } from "../../ui/i18n";

export type CalendarLogin = { server: string; domain: string; login: string; password: string };
export type CalendarEvent = {
  id: string;
  version: string;
  start: number;
  end: number;
  subject: string;
  meeting: boolean;
  eligible: boolean;
  excluded: boolean;
  allDay: boolean;
  recurring: boolean;
};
export type CalendarDay = {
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
export const meetingScheduleDelay = (minutes: number) =>
  invoke<void>("meeting_schedule_delay", { minutes });
export const meetingCalendarConnect = (login: CalendarLogin, consent: boolean) =>
  invoke<void>("meeting_calendar_connect", { login, consent });
export const meetingCalendarSync = () => invoke<void>("meeting_calendar_sync");
export const meetingCalendarDisconnect = () => invoke<void>("meeting_calendar_disconnect");
export const onCalendarChanged = (changed: () => void) => listen("meeting-calendar:changed", changed);
export const meetingCalendarResume = (online: boolean) => invoke<void>("meeting_calendar_resume", { online });

import { useEffect, useState } from "react";
import {
  meetingCalendarConnect, meetingCalendarDay, meetingCalendarDisconnect, meetingCalendarSync,
  meetingScheduleSet, meetingSchedulePermission, meetingScheduleTest, meetingScheduleSettings,
  meetingCalendarResume, meetingCalendarModelAccess, meetingScheduleDelay, onCalendarChanged, type CalendarDay, type CalendarLogin,
} from "../../../lib/pages/meetings/calendar";
import type { Access } from "../../../lib/pages/meetings/meeting";
import { errorText, t } from "../../../lib/ui/i18n";
import { useLiveRead } from "../../ui/useLiveRead";

const empty: CalendarLogin = { server: "", domain: "", login: "", password: "" };

export function useMeetingCalendar() {
  const { value: day, error, setValue, setError } =
    useLiveRead<CalendarDay | null>(meetingCalendarDay, onCalendarChanged, null);
  const [login, setLogin] = useState(empty);
  const [consent, setConsent] = useState(false);
  const [pending, setPending] = useState(false);
  const [testing, setTesting] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const [confirmAuto, setConfirmAuto] = useState(false);
  const [permission, setPermission] = useState<[Access, boolean]>(["unknown", false]);
  // Sent to the OS afresh after a test notification: it asked the permission
  // if it never had, and the sheet should show what the answer was.
  const [permissionReads, setPermissionReads] = useState(0);
  useEffect(() => {
    if (!day?.connected) return;
    let live = true;
    const read = () => void meetingSchedulePermission().then(
      (value) => { if (live) setPermission(value); },
      () => { if (live) setPermission(["unknown", false]); },
    );
    read();
    window.addEventListener("focus", read);
    return () => { live = false; window.removeEventListener("focus", read); };
  }, [day?.connected, permissionReads]);
  const [removing, setRemoving] = useState(false);

  useEffect(() => {
    if (!day?.connected) { setDraft(null); setConfirmAuto(false); }
  }, [day?.connected]);

  function edit(field: keyof CalendarLogin, value: string) {
    setLogin((prior) => ({ ...prior, [field]: value }));
    if (field !== "password") setConsent(false);
  }

  async function run(action: () => Promise<void>) {
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      await action();
      setLogin(empty);
      setRemoving(false);
      setValue(await meetingCalendarDay());
    } catch (e) {
      setError(errorText(e));
    } finally {
      setPending(false);
    }
  }

  const busy = pending || !!day?.syncing;
  const canConnect = !busy && consent && !!login.password && !!login.login.trim() &&
    !!login.domain.trim() && !!login.server.trim();
  function connect() {
    if (!canConnect) return;
    setLogin({ ...login, password: "" });
    setConsent(false);
    void run(() => meetingCalendarConnect({
      server: login.server.trim(), login: login.login.trim(), domain: login.domain.trim(), password: login.password,
    }, consent));
  }

  const delay = draft ?? String(day?.delayMinutes ?? 15);
  const invalidDelay = !/^\d+$/.test(delay) || Number(delay) > 120;
  const canSaveDelay = !pending && !!day?.connected && !invalidDelay && Number(delay) !== day.delayMinutes;
  function saveDelay() {
    if (!canSaveDelay) return;
    void run(async () => {
      await meetingScheduleDelay(Number(delay));
      setDraft(null);
    });
  }

  // A test notification only sends a banner: it does not take the calendar's busy
  // state nor read the day again, so the dialog does not shift while it goes out.
  async function testNotice() {
    if (testing) return;
    setTesting(true);
    setError(null);
    try {
      await meetingScheduleTest();
    } catch {
      setError(t("ui.calendar.blocked"));
    } finally {
      setTesting(false);
      setPermissionReads((n) => n + 1);
    }
  }

  return {
    permission: permission[0], hasSettings: permission[1],
    testNotice, testing, openSettings: () => run(meetingScheduleSettings),
    confirmAuto, cancelAuto: () => setConfirmAuto(false),
    toggleModelAccess: (on: boolean) => {
      if (day?.connected) void run(() => meetingCalendarModelAccess(on));
    },
    toggleAuto: (on: boolean) => {
      if (pending) return;
      if (on) setConfirmAuto(true);
      else void run(() => meetingScheduleSet(false));
    },
    enableAuto: () => run(async () => {
      await meetingScheduleSet(true);
      setConfirmAuto(false);
    }),
    delay, editDelay: setDraft, invalidDelay, canSaveDelay, saveDelay,
    day, error, login, edit, consent, setConsent, busy, pending, canConnect, connect,
    removing, setRemoving, sync: () => run(meetingCalendarSync), disconnect: () => run(meetingCalendarDisconnect),
  };
}

// These are lifecycle signals only. The backend owns all deadlines and retries.
export function useCalendarResume(enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    const online = () => void meetingCalendarResume(true).catch(() => undefined);
    const focus = () => void meetingCalendarResume(false).catch(() => undefined);
    window.addEventListener("online", online);
    window.addEventListener("focus", focus);
    window.addEventListener("pageshow", focus);
    return () => {
      window.removeEventListener("online", online);
      window.removeEventListener("focus", focus);
      window.removeEventListener("pageshow", focus);
    };
  }, [enabled]);
}

import { useEffect, useRef, useState } from "react";
import { matches } from "../../../lib/shortcuts";
import { windowsFrame } from "../../../lib/window/window";
import { AudioLines, Calendar, Volume2, Check, ChevronLeft, ChevronRight, Clock, Copy, FileAudio, FilePlus, FileText, HardDrive, Hourglass, LoaderCircle, MessageSquareText, Mic, MicOff, Pause, Play, Plus, RefreshCw, Settings2, Sparkles, Square, Trash2, Users, X } from "../../icons";
import { Page, PageEmpty, PageSheet } from "../../ui/Page";
import { Markdown } from "../../ui/Markdown";
import { ErrorNote } from "../../ui/ErrorNote";
import { Modal } from "../../ui/Modal";
import { Switch } from "../../ui/Switch";
import { Dropdown } from "../../ui/Dropdown";
import { MeetingAgenda } from "./MeetingAgenda";
import { useMeetingAgenda } from "../../../hooks/pages/meetings/useMeetingAgenda";
import { useMeetingCalendar } from "../../../hooks/pages/meetings/useMeetingCalendar";
import { MeetingCalendar, CalendarSettings } from "./MeetingCalendar";
import { useMeetings, type Job } from "../../../hooks/pages/meetings/useMeetings";
import { sizeLabel } from "../../../lib/pages/artifacts/prototype";
import { localDay } from "../../../lib/pages/board/board";
import { useCopied } from "../../../hooks/ui/useCopied";
import { useFeatures } from "../../../hooks/pages/catalog/useFeatures";
import { useVoices } from "../../../hooks/pages/meetings/useVoices";
import { usePlayer, type Player } from "../../../hooks/pages/meetings/usePlayer";
import { useRecordingAccess } from "../../../hooks/pages/meetings/useRecordingAccess";
import {
  audioUrl,
  recordingUrl,
  callSilent,
  meetingTitle,
  monthDays,
  speakerCount,
  speakerName,
  withoutTitle,
  withoutTopics,
  type Meeting,
  type MeetingDocument,
  type MeetingInfo,
  DEFAULT_MIC,
  micLabel,
  micOptions,
  type Microphone,
  type Recording,
  type RecordingAccess,
  type RecordingInfo,
  type Source,
  type Stage,
  type VoiceInfo,
} from "../../../lib/pages/meetings/meeting";
import type { PageContext } from "../../pages";
import { t, useT, type MessageKey, type PluralBase, locale } from "../../../lib/ui/i18n";
import "./MeetingsPage.css";

const STAGES: Record<Stage, MessageKey> = {
  decode: "ui.meet.stage.decode",
  speech: "ui.meet.stage.speech",
  speakers: "ui.meet.stage.speakers",
  notes: "ui.meet.stage.notes",
};
/** In the order they run: the progress card's segments. */
const STEPS: Stage[] = ["decode", "speech", "speakers", "notes"];

/** A speaker's colour class: six, then round again. */
const tone = (speaker: number) => `speaker-${speaker % 6}`;

/** `m:ss`, or `h:mm:ss` past an hour. */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const mm = String(Math.floor(s / 60) % 60).padStart(s >= 3600 ? 2 : 1, "0");
  const ss = String(s % 60).padStart(2, "0");
  return s >= 3600 ? `${Math.floor(s / 3600)}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** The list's heading for the day `created` falls on: Today, Yesterday, or the date. */
export function day(created: string | Date, now = new Date()): string {
  const date = new Date(created);
  const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const ago = Math.round((midnight(now) - midnight(date)) / 86_400_000);
  if (ago === 0) return t("ui.meet.today");
  if (ago === 1) return t("ui.meet.yesterday");
  const year = date.getFullYear() === now.getFullYear() ? undefined : "numeric";
  return date.toLocaleDateString(locale(), { weekday: "short", day: "numeric", month: "long", year });
}

const time = (created: string) => new Date(created).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" });

const when = (created: string) =>
  new Date(created).toLocaleString(locale(), { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** A month as its heading names it: "December 2026". */
const monthName = (date: Date) => date.toLocaleDateString(locale(), { month: "long", year: "numeric" });

/** A call's recording in, its notes out: the summary first, the transcript
    with speakers and times under it. Recognition runs on this computer; the
    notes are written by the model chosen in Settings. */
export function MeetingsPage({ item }: PageContext) {
  useT();
  const meetings = useMeetings(item);
  const { job, meeting, openId } = meetings;
  // A meeting, or a recording not yet transcribed — the only copy of its call.
  const [deleting, setDeleting] = useState<{ id: string; title: string; recording: boolean } | null>(null);
  const remembering = useFeatures().isOn("voice-memory");
  const [voicesOpen, setVoicesOpen] = useState(false);
  const [calendarOpen, setCalendarOpen] = useState(false);
  // The month the calendar shows — the previous, the current or the next — and the day picked in it, if any.
  const [shift, setShift] = useState(0);
  const [picked, setPicked] = useState<string | null>(null);
  const player = usePlayer(openId && audioUrl(openId));
  const [previewId, preview] = useState<string | null>(null);
  const wav = meetings.recordings.find((r) => r.id === previewId);
  const previewPlayer = usePlayer(wav ? recordingUrl(wav.id) : null);
  const access = useRecordingAccess();

  const bar = (
    <div className="meetings-head">
      <div className="meetings-bar">
        {openId && (
          <button type="button" className="btn btn-ghost" onClick={() => meetings.open(null)}>
            <ChevronLeft size={14} />
            {t("ui.meet.all")}
          </button>
        )}
        {!openId && (
          <button
            type="button"
            className="btn btn-primary meetings-record"
            disabled={meetings.recording !== null || meetings.switching || !access.ready}
            title={t(!access.ready ? "ui.meet.record.hint.blocked" : access.startMuted ? "ui.meet.record.hint.muted" : "ui.meet.record.hint")}
            onClick={() => void meetings.record(access.startMuted ? "systemOnly" : "both")}
          >
            <Mic size={14} />
            {t("ui.meet.record")}
          </button>
        )}
        {!openId && (
          <RecordingOptions
            autoProcess={meetings.autoProcess}
            denoise={meetings.denoise}
            microphone={meetings.microphone}
            microphones={meetings.microphones}
            onAutoProcess={() => void meetings.toggleAutoProcess()}
            onDenoise={() => void meetings.toggleDenoise()}
            onOpen={meetings.readMicrophones}
            onMicrophone={(id) => void meetings.pickMicrophone(id)}
          />
        )}
        {!openId && (
          <button type="button" className="btn btn-ghost" disabled={job !== null} onClick={() => void meetings.importRecording()}>
            <Plus size={14} />
            {t("ui.meet.import")}
          </button>
        )}
        {!openId && <MeetingCalendar onOpen={() => { setCalendarOpen(!calendarOpen); setVoicesOpen(false); }} />}
        {meeting && <PlayerBar player={player} seconds={meeting.seconds} />}
        {remembering && (
          <button type="button" className="btn btn-ghost meetings-voices-toggle" data-sheet-opener aria-pressed={voicesOpen} onClick={() => { setVoicesOpen(!voicesOpen); setCalendarOpen(false); }}>
            <Users size={14} />
            {t("ui.meet.voices.toggle")}
          </button>
        )}
      </div>
    </div>
  );

  // Voices change when a speaker is named (the meeting is read again) or a meeting is deleted (the list is).
  // One sheet at a time: the calendar's settings or the voices.
  const panel = calendarOpen ? (
    <CalendarSettings onClose={() => setCalendarOpen(false)} />
  ) : remembering && voicesOpen ? (
    <VoicesPanel changed={meeting ?? meetings.list} onClose={() => setVoicesOpen(false)} />
  ) : undefined;

  return (
    <Page title={t("ui.meet.title")} bar={bar} sheet={panel}>
      <div className={openId === null ? "meetings-body listing" : "meetings-body"}>
        {openId && <audio {...player.audio} />}
        {!openId && access.access && <AccessNotes access={access.access} onAllow={(source) => void access.allow(source)} />}
        {access.error && <ErrorNote className="meetings-error" message={access.error} onClose={access.clearError} />}
        {meetings.recording && (
          <RecorderCard
            recording={meetings.recording}
            stopping={meetings.switching}
            changingMic={meetings.changingMic}
            onMute={(on) => void meetings.mute(on)}
            onStop={() => {
              // The call just recorded is today's: a day picked in the past would hide it.
              setPicked(null);
              void meetings.stopRecording();
            }}
          />
        )}
        {job && <JobCard job={job} title={titleOf(job, meetings.list)} onStop={meetings.stop} />}
        {meetings.error && <ErrorNote className="meetings-error" message={meetings.error} onClose={meetings.clearError} />}
        {openId === null ? (
          <div className="meetings-layout">
            <MeetingList
              list={meetings.list}
              recordings={meetings.recordings}
              queued={meetings.queued}
              transcribing={meetings.transcribing}
              onOpen={meetings.open}
              onDelete={(m) => setDeleting({ id: m.id, title: meetingTitle(m), recording: false })}
              onTranscribe={meetings.transcribe}
              onDeleteRecording={(r) => setDeleting({ id: r.id, title: "", recording: true })}
              job={job}
              picked={picked}
              onPick={setPicked}
            />
            <MeetingsCalendar
              list={meetings.list}
              recordings={meetings.recordings}
              onOpen={meetings.open}
              onListen={preview}
              onOpenCalendar={() => { setCalendarOpen(true); setVoicesOpen(false); }}
              shift={shift}
              picked={picked}
              onShift={(by) => setShift(shift + by)}
              onPick={setPicked}
            />
          </div>
        ) : (
          meeting && (
            <MeetingView
              meeting={meeting}
              draft={meetings.draft}
              writing={job?.id === meeting.id && job.stage === "notes" ? (job.kind === "document" ? (job.topic ?? null) : NOTES) : null}
              busy={job !== null}
              onSummarize={() => void meetings.summarize(meeting.id)}
              onWriteDocument={(topic) => void meetings.writeDocument(meeting.id, topic)}
              onDeleteDocument={(topic) => void meetings.deleteDocument(topic)}
              onRename={(speaker, name) => void meetings.rename(speaker, name)}
              player={player}
              bytes={meetings.list.find((m) => m.id === meeting.id)?.bytes ?? 0}
            />
          )
        )}
      </div>
      {wav && (
        <Modal open title={wav.title || recordedTitle()} onClose={() => preview(null)}
          footer={
            <button type="button" className="btn btn-primary"
              disabled={meetings.queued.includes(wav.id) || meetings.transcribing === wav.id}
              onClick={() => { preview(null); meetings.transcribe(wav.id); }}>
              {t("ui.meet.transcribe")}
            </button>
          }>
          <audio {...previewPlayer.audio} />
          <PlayerBar player={previewPlayer} seconds={wav.seconds} />
        </Modal>
      )}
      <Modal
        title={t("ui.meet.delete.title", {
          name: deleting?.recording ? recordedTitle() : (deleting?.title ?? ""),
        })}
        open={deleting !== null}
        onClose={() => setDeleting(null)}
        footer={
          <>
            <button type="button" className="btn btn-ghost" onClick={() => setDeleting(null)}>
              {t("ui.common.cancel")}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                if (deleting?.recording) void meetings.removeRecording(deleting.id);
                else if (deleting) void meetings.remove(deleting.id);
                setDeleting(null);
              }}
            >
              {t("ui.meet.delete")}
            </button>
          </>
        }
      >
        <p className="meetings-confirm">
          {deleting?.recording
            ? t("ui.meet.delete.recording")
            : t("ui.meet.delete.other")}
        </p>
      </Modal>
    </Page>
  );
}

const SOURCES: Source[] = ["microphone", "call"];
const SOURCE_TEXT: Record<Source, { name: MessageKey; title: MessageKey; why: MessageKey }> = {
  microphone: {
    name: "ui.meet.source.mic",
    title: "ui.meet.source.mic.title",
    why: "ui.meet.source.mic.why",
  },
  call: {
    name: "ui.meet.source.call",
    title: "ui.meet.source.call.title",
    why: "ui.meet.source.call.why",
  },
};

/** A note for each side the system has not let the app record yet: nothing when both
    are allowed, or where it does not say. */
function AccessNotes({ access, onAllow }: { access: RecordingAccess; onAllow: (source: Source) => void }) {
  const missing = SOURCES.filter((s) => access[s] === "denied" || access[s] === "notAsked");
  return missing.map((source) => <AccessNote key={source} source={source} denied={access[source] === "denied"} onAllow={() => onAllow(source)} />);
}

/** Where a refused side is turned on. Windows refuses only the microphone, and asks a
    desktop app nothing: its notes are always that one, refused. */
const SETTINGS: { name: MessageKey; how: MessageKey } = windowsFrame
  ? { name: "ui.meet.settings.windows", how: "ui.meet.settings.windows.how" }
  : { name: "ui.meet.settings.mac", how: "ui.meet.settings.mac.how" };

/** One side not allowed, and the way to allow it: the system's prompt, or its settings
    for one refused — no prompt asks that again. */
function AccessNote({ source, denied, onAllow }: { source: Source; denied: boolean; onAllow: () => void }) {
  const text = SOURCE_TEXT[source];
  return (
    <div className="meetings-access" role="note" aria-label={t("ui.meet.access.of", { name: t(text.name) })}>
      <span className="meetings-access-icon" aria-hidden>
        {source === "microphone" ? <Mic size={16} /> : <Volume2 size={16} />}
      </span>
      <div className="meetings-access-body">
        <p className="meetings-access-title">{t(text.title)}</p>
        <p className="meetings-access-state">{t(denied ? SETTINGS.how : text.why)}</p>
      </div>
      <button type="button" className="btn btn-ghost" onClick={onAllow}>
        {denied ? t("ui.meet.open_settings", { name: t(SETTINGS.name) }) : t("ui.meet.allow")}
      </button>
    </div>
  );
}

/** The recording's settings, set once and left: behind a gear beside Record, not on the page. */
function RecordingOptions({
  autoProcess,
  denoise,
  microphone,
  microphones,
  onAutoProcess,
  onDenoise,
  onOpen,
  onMicrophone,
}: {
  autoProcess: boolean;
  denoise: boolean;
  microphone: string | null;
  microphones: Microphone[] | null;
  onAutoProcess: () => void;
  onDenoise: () => void;
  onOpen: () => void;
  onMicrophone: (id: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const calendar = useMeetingCalendar();
  const connected = !!calendar.day?.connected;

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => matches(e, "close") && setOpen(false);
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div className="meetings-settings" ref={wrap}>
      <button
        type="button"
        className="btn btn-ghost meetings-settings-toggle"
        aria-label={t("ui.meet.rec.settings")}
        title={t("ui.meet.rec.settings")}
        aria-expanded={open}
        onClick={() => {
          if (!open) onOpen();
          setOpen(!open);
        }}
      >
        <Settings2 size={14} />
      </button>
      {open && (
        <div className="meetings-options" role="dialog" aria-label={t("ui.meet.rec.settings")}>
          <div className="meetings-mic" title={t("ui.meet.mic.side.hint")}>
            <Mic size={14} />
            <Dropdown
              below
              label={micLabel(microphone, microphones)}
              heading={t("ui.meet.rec.from")}
              value={microphone ?? DEFAULT_MIC}
              onPick={(id) => onMicrophone(id === DEFAULT_MIC ? null : id)}
              options={micOptions(microphone, microphones)}
            />
          </div>
          <label className="meetings-auto" title={t("ui.meet.rec.auto.hint")}>
            <Switch label={t("ui.meet.rec.auto")} on={autoProcess} onChange={onAutoProcess} />
            {t("ui.meet.rec.auto")}
          </label>
          <label className="meetings-auto" title={t("ui.meet.rec.denoise.hint")}>
            <Switch label={t("ui.meet.rec.denoise")} on={denoise} onChange={onDenoise} />
            {t("ui.meet.rec.denoise")}
          </label>
          <label className={`meetings-auto${connected ? "" : " off"}`} title={connected ? undefined : t("ui.meet.auto.calendar")}>
            <Switch label={t("ui.calendar.auto")} on={!!calendar.day?.automatic} disabled={!connected}
              onChange={calendar.toggleAuto} />
            {t("ui.calendar.auto")}
          </label>
          {connected && calendar.day?.automatic && <small className="meetings-options-hint">{t("ui.meet.startMuted")}</small>}
          {calendar.confirmAuto && !calendar.day?.automatic && (
            <>
              <ul className="meetings-options-note">
                <li>{t("ui.calendar.autoConfirm.audio")}</li>
                <li>{t("ui.calendar.autoConfirm.mic")}</li>
                <li>{t("ui.calendar.autoConfirm.next")}</li>
              </ul>
              <div className="meetings-options-actions">
                <button type="button" className="btn btn-ghost" disabled={calendar.pending} onClick={calendar.cancelAuto}>
                  {t("ui.common.cancel")}
                </button>
                <button type="button" className="btn btn-primary" disabled={calendar.busy} onClick={calendar.enableAuto}>
                  {t("ui.calendar.enable")}
                </button>
              </div>
            </>
          )}
          <label className={`meetings-auto${connected ? "" : " off"}`} title={t(connected ? "ui.calendar.modelHint" : "ui.meet.auto.calendar")}>
            <Switch label={t("ui.calendar.modelAccess")} on={connected && !!calendar.day?.modelAccess}
              disabled={!connected || calendar.pending} onChange={calendar.toggleModelAccess} />
            {t("ui.calendar.modelAccess")}
          </label>
          <small className="meetings-options-hint">{t(connected ? "ui.calendar.modelHint" : "ui.meet.auto.calendar")}</small>
          {calendar.error && <p className="meetings-options-hint" role="alert">{calendar.error}</p>}
        </div>
      )}
    </div>
  );
}

/** What a recording not yet transcribed is called in the list. */
const recordedTitle = () => t("ui.meet.recorded");

/** The call being recorded: how long, how loud each side is, your microphone's Mute, and Stop. */
function RecorderCard({
  recording,
  stopping,
  changingMic,
  onMute,
  onStop,
}: {
  recording: Recording;
  stopping: boolean;
  changingMic: boolean;
  onMute: (on: boolean) => void;
  onStop: () => void;
}) {
  return (
    <div className="meetings-recorder" role="status" aria-label={t("ui.meet.player.label")}>
      <span className="meetings-recorder-dot" aria-hidden />
      <div className="meetings-recorder-body">
        <div className="meetings-job-head">
          <span className="meetings-job-title">{t("ui.meet.recording")}</span>
          <span className="meetings-recorder-time">{clock(recording.seconds)}</span>
        </div>
        <div className="meetings-meters">
          <Meter label={t("ui.meet.meter.you")} level={recording.mic} muted={recording.muted} />
          <Meter label={t("ui.meet.meter.call")} level={recording.call} />
        </div>
        {/* Windows' loopback asks no leave: a call silent there is a quiet one. */}
        {!windowsFrame && callSilent(recording) && (
          <p className="meetings-recorder-hint">{t("ui.meet.call.silent")}</p>
        )}
      </div>
      <button
        type="button"
        className="btn btn-ghost meetings-mute"
        disabled={stopping || changingMic}
        aria-pressed={recording.muted}
        title={t(recording.muted ? "ui.meet.mute.hint" : "ui.meet.unmute.hint")}
        onClick={() => onMute(!recording.muted)}
      >
        {recording.muted ? <MicOff size={12} /> : <Mic size={12} />}
        {t(recording.muted ? "ui.meet.unmute" : "ui.meet.mute")}
      </button>
      <button type="button" className="btn btn-ghost" disabled={stopping} onClick={onStop}>
        <Square size={12} />
        {t("ui.meet.stop_recording")}
      </button>
    </div>
  );
}

/** One side's level, 0 to 1; `muted` says so instead. */
function Meter({ label, level, muted = false }: { label: string; level: number; muted?: boolean }) {
  return (
    <div className="meetings-meter">
      <span className="meetings-meter-label">
        {label}
        {muted && <span className="meetings-meter-muted">{t("ui.meet.meter.muted")}</span>}
      </span>
      <span className="meetings-meter-track" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={1} aria-valuenow={level}>
        {/* A square root: speech peaks low, and a meter that barely moves says nothing. */}
        <span className="meetings-meter-fill" style={{ width: `${Math.round(100 * Math.sqrt(Math.min(1, level)))}%` }} />
      </span>
    </div>
  );
}

/** The open meeting's recording: play or pause, where it is, and a scale to move along. */
function PlayerBar({ player, seconds }: { player: Player; seconds: number }) {
  if (player.missing) return <span className="meetings-player-missing">{t("ui.meet.player.missing")}</span>;
  const length = player.duration || seconds;
  return (
    <div className="meetings-player" aria-label={t("ui.meet.player.label")}>
      <button type="button" className="meetings-player-play" aria-label={player.playing ? t("ui.meet.player.pause") : t("ui.meet.player.play")} onClick={player.toggle}>
        {player.playing ? <Pause size={14} /> : <Play size={14} />}
      </button>
      <span className="meetings-player-time">{clock(player.time)}</span>
      <input
        type="range"
        aria-label={t("ui.meet.player.position")}
        min={0}
        max={length}
        step={0.1}
        value={Math.min(player.time, length)}
        style={{ "--fill": `${length ? (100 * player.time) / length : 0}%` } as React.CSSProperties}
        onChange={(e) => player.seek(Number(e.currentTarget.value))}
      />
      <span className="meetings-player-time">{clock(length)}</span>
    </div>
  );
}

/** What the job is about: the meeting's title once it is listed, else the recording's file. */
const titleOf = (job: Job, list: MeetingInfo[]) => {
  const listed = list.find((m) => m.id === job.id);
  return listed ? meetingTitle(listed) : (job.name ?? t("ui.meet.recording_name"));
};

/** How far one stage is, 0 to 1, or `null` when it cannot say. */
function share({ stage, done = 0, total = 0 }: Job): number | null {
  if (!total || stage === "decode") return null;
  // The notes of a long meeting's parts count; the notes of the whole are one stream.
  if (stage === "notes" && done >= total) return null;
  return Math.min(1, done / total);
}

/** The job running now: what it works on, the stage and how far along, one
    segment a stage, and Stop. */
function JobCard({ job, title, onStop }: { job: Job; title: string; onStop: () => void }) {
  const { stage, done = 0, total = 0 } = job;
  const at = stage ? STEPS.indexOf(stage) : -1;
  // Every voice embedded, the clustering runs and says nothing until done.
  const grouping = stage === "speakers" && total > 0 && done >= total;
  const part = grouping ? null : share(job);
  const label = grouping
    ? t("ui.meet.job.grouping")
    : job.topic
      ? t("ui.meet.job.writing", { topic: job.topic })
      : stage
        ? t(STAGES[stage])
        : t("ui.meet.job.starting");
  const detail =
    part === null
      ? ""
      : stage === "notes"
        ? t("ui.meet.job.part", { done: done + 1, total })
        : t("ui.meet.job.percent", { percent: Math.round(100 * part) });
  return (
    <div className="meetings-job" role="status">
      <span className="meetings-job-icon" aria-hidden>
        <LoaderCircle size={16} />
      </span>
      <div className="meetings-job-body">
        <div className="meetings-job-head">
          <span className="meetings-job-title">{title}</span>
          {at >= 0 && (
            <span className="meetings-job-step">
              {t("ui.meet.job.step", { at: at + 1, of: STEPS.length })}
            </span>
          )}
        </div>
        <div className="meetings-job-stage">
          {label}…{detail}
        </div>
        <div className="meetings-job-track">
          {STEPS.map((step, i) => (
            <span key={step} className="meetings-job-segment" title={t(STAGES[step])}>
              <span
                className={`meetings-job-fill${i === at && part === null ? " busy" : ""}`}
                style={{ width: `${i < at ? 100 : i === at ? 100 * (part ?? 1) : 0}%` }}
              />
            </span>
          ))}
        </div>
      </div>
      <button type="button" className="btn btn-ghost" onClick={onStop}>
        <Square size={12} />
        {t("ui.meet.job.stop")}
      </button>
    </div>
  );
}

/** Whether a meeting is done: notes written, only its transcript, or notes being written now. */
function MeetingState({ summarized, writing }: { summarized: boolean; writing: boolean }) {
  if (writing)
    return (
      <span className="meetings-state writing">
        <LoaderCircle size={11} />
        {t("ui.meet.state.writing_notes")}
      </span>
    );
  return summarized ? (
    <span className="meetings-state done">
      <Sparkles size={11} />
      {t("ui.meet.state.notes")}
    </span>
  ) : (
    <span className="meetings-state">
      <FileText size={11} />
      {t("ui.meet.state.transcript_only")}
    </span>
  );
}

/** One of the three months around today: its days laid out from Monday, the
    ones with a meeting or a recording marked, and the day picked. */
function MeetingsCalendar({
  list, recordings, onOpen, onListen, onOpenCalendar,
  shift,
  picked,
  onShift,
  onPick,
}: {
  list: MeetingInfo[];
  recordings: RecordingInfo[];
  onOpen: (id: string) => void;
  onListen: (id: string) => void;
  onOpenCalendar: () => void;
  /** Which of the three months is shown: -1, 0 or 1. */
  shift: number;
  picked: string | null;
  onShift: (by: number) => void;
  onPick: (day: string | null) => void;
}) {
  const agenda = useMeetingAgenda(picked, shift, list, recordings);
  const created = [...list, ...recordings].map((row) => row.created);
  const counts = new Map<string, number>();
  for (const at of created) {
    const key = localDay(new Date(at));
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const today = localDay();
  const todayRef = useRef<HTMLButtonElement>(null);
  // «Сегодня» puts the focus on today's day once the month and the pick have been applied.
  const focusToday = useRef(false);
  useEffect(() => {
    if (!focusToday.current) return;
    focusToday.current = false;
    todayRef.current?.focus();
  }, [shift, picked]);
  return (
    <aside className="meetings-sidebar">
      <div className="meetings-calendar" role="group" aria-label={t("ui.meet.calendar")}>
        <div className="meetings-calendar-head">
          <button type="button" className="iconbtn" disabled={shift <= -1} aria-label={t("ui.meet.calendar.prev")} onClick={() => onShift(-1)}>
            <ChevronLeft size={14} />
          </button>
          <span className="meetings-calendar-month">{monthName(agenda.month)}</span>
          <button type="button" className="iconbtn" disabled={shift >= 1} aria-label={t("ui.meet.calendar.next")} onClick={() => onShift(1)}>
            <ChevronRight size={14} />
          </button>
        </div>
        <div className="meetings-calendar-week" aria-hidden>
          {/* A Monday, and the six days after it. */}
          {Array.from({ length: 7 }, (_, i) => (
            <span key={i}>{new Date(2024, 0, 1 + i).toLocaleDateString(locale(), { weekday: "short" })}</span>
          ))}
        </div>
        <div className="meetings-calendar-days">
          {monthDays(agenda.month).map((date, i) => {
            // A place before the first day of the month, so that day stands under its weekday.
            if (date === null) return <span key={`lead${i}`} />;
            const key = localDay(date);
            const count = counts.get(key) ?? 0;
            const scheduled = agenda.day?.marked.includes(key);
            return (
              <button
                key={key}
                ref={key === today ? todayRef : undefined}
                type="button"
                className={`meetings-calendar-day${count > 0 ? " has" : ""}${scheduled ? " scheduled" : ""}`}
                aria-pressed={picked === key}
                aria-label={`${date.toLocaleDateString(locale(), { day: "numeric", month: "long", year: "numeric" })}, ${t("ui.meet.meetings" as PluralBase, { count })}${scheduled ? ", " + t("ui.calendar.marked") : ""}`}
                onClick={() => onPick(picked === key ? null : key)}
              >
                {date.getDate()}
              </button>
            );
          })}
        </div>
        <button
          type="button"
          className="meetings-calendar-today"
          disabled={shift === 0 && picked === today}
          onClick={() => {
            focusToday.current = true;
            onShift(-shift);
            onPick(today);
          }}
        >
          {t("ui.meet.today")}
        </button>
      </div>
      <MeetingAgenda key={agenda.date} agenda={agenda} onOpen={onOpen} onListen={onListen} onOpenCalendar={onOpenCalendar} />
    </aside>
  );
}

function MeetingList({
  list,
  recordings,
  queued,
  transcribing,
  onOpen,
  onDelete,
  onTranscribe,
  onDeleteRecording,
  job,
  picked,
  onPick,
}: {
  list: MeetingInfo[];
  recordings: RecordingInfo[];
  queued: string[];
  transcribing: string | null;
  onOpen: (id: string) => void;
  onDelete: (m: MeetingInfo) => void;
  onTranscribe: (id: string) => void;
  onDeleteRecording: (r: RecordingInfo) => void;
  job: Job | null;
  /** The day the list is filtered to, `YYYY-MM-DD`; `null` shows every day. */
  picked: string | null;
  onPick: (day: string | null) => void;
}) {
  const busy = job !== null;
  if (list.length === 0 && recordings.length === 0) {
    return (
      <PageEmpty icon={AudioLines}>
        {t("ui.meet.none")}
      </PageEmpty>
    );
  }
  // Both newest first, merged: a day's rows are together. A day picked keeps its own.
  const rows: { created: string; meeting?: MeetingInfo; recording?: RecordingInfo }[] = [
    ...list.map((m) => ({ created: m.created, meeting: m })),
    ...recordings.map((r) => ({ created: r.created, recording: r })),
  ]
    .sort((a, b) => Date.parse(b.created) - Date.parse(a.created))
    .filter((row) => picked === null || localDay(new Date(row.created)) === picked);
  const days: [string, typeof rows][] = [];
  for (const row of rows) {
    const label = day(row.created);
    const last = days[days.length - 1];
    if (last?.[0] === label) last[1].push(row);
    else days.push([label, [row]]);
  }
  // A day picked that has nothing still gets its heading, and the way back.
  if (days.length === 0 && picked !== null) days.push([day(new Date(`${picked}T12:00:00`)), []]);
  return (
    <div className="meetings-days">
      {days.map(([label, rows]) => (
        <section key={label} className="meetings-day" aria-label={label}>
          <div className="meetings-day-top">
            <h3 className="meetings-day-head">{label}</h3>
            {picked !== null && (
              <button type="button" className="link-btn" onClick={() => onPick(null)}>
                {t("ui.meet.all")}
              </button>
            )}
          </div>
          {rows.length === 0 ? (
            <p className="meetings-empty">{t("ui.meet.none.day")}</p>
          ) : (
            <ul className="meetings-list">
              {rows.map((row) =>
                row.meeting ? (
                  <MeetingRow key={row.meeting.id} m={row.meeting} job={job} busy={busy} onOpen={onOpen} onDelete={onDelete} />
                ) : (
                  row.recording && (
                    <RecordingRow
                      key={row.recording.id}
                      r={row.recording}
                      queued={queued.includes(row.recording.id)}
                      transcribing={row.recording.id === transcribing}
                      onTranscribe={onTranscribe}
                      onDelete={onDeleteRecording}
                    />
                  )
                ),
              )}
            </ul>
          )}
        </section>
      ))}
    </div>
  );
}

function MeetingRow({ m, job, busy, onOpen, onDelete }: { m: MeetingInfo; job: Job | null; busy: boolean; onOpen: (id: string) => void; onDelete: (m: MeetingInfo) => void }) {
  return (
    <li className="meetings-row">
      <button type="button" className="meetings-row-open" onClick={() => onOpen(m.id)}>
        <span className="meetings-row-icon" aria-hidden>
          <AudioLines size={16} />
        </span>
        <span className="meetings-row-body">
          <span className="meetings-row-name">{meetingTitle(m)}</span>
          <span className="meetings-row-meta">
            <span>{time(m.created)}</span>
            <span title={t("ui.meet.duration")}>
              <Clock size={11} />
              {clock(m.seconds)}
            </span>
            <span title={t("ui.meet.speakers")}>
              <Users size={11} />
              {m.speakers}
            </span>
          </span>
        </span>
        <MeetingState summarized={m.summarized} writing={job?.id === m.id && job.stage === "notes"} />
      </button>
      <button type="button" className="meetings-row-delete" title={t("ui.meet.delete")} aria-label={t("ui.meet.delete.meeting", { name: meetingTitle(m) })}
        disabled={busy}
        onClick={() => onDelete(m)}
      >
        <Trash2 size={14} />
      </button>
    </li>
  );
}

/** A call recorded and not yet transcribed: Transcribe makes it a meeting, or waits for the job running now. Being transcribed, or waiting, it is not deleted. */
function RecordingRow({
  r,
  queued,
  transcribing,
  onTranscribe,
  onDelete,
}: {
  r: RecordingInfo;
  queued: boolean;
  transcribing: boolean;
  onTranscribe: (id: string) => void;
  onDelete: (r: RecordingInfo) => void;
}) {
  return (
    <li className="meetings-row">
      <div className="meetings-row-open meetings-row-recording">
        <span className="meetings-row-icon" aria-hidden>
          <Mic size={16} />
        </span>
        <span className="meetings-row-body">
          <span className="meetings-row-name">{r.title || recordedTitle()}</span>
          <span className="meetings-row-meta">
            <span>{time(r.created)}</span>
            <span title={t("ui.meet.duration")}>
              <Clock size={11} />
              {clock(r.seconds)}
            </span>
          </span>
        </span>
        {transcribing ? (
          <span className="meetings-state writing">
            <LoaderCircle size={11} />
            {t("ui.meet.state.transcribing")}
          </span>
        ) : queued ? (
          <span className="meetings-state">
            <Hourglass size={11} />
            {t("ui.meet.state.waiting")}
          </span>
        ) : (
          <>
            <span className="meetings-state">
              <FileText size={11} />
              {t("ui.meet.state.not_transcribed")}
            </span>
            <button type="button" className="btn btn-ghost" onClick={() => onTranscribe(r.id)}>
              <Sparkles size={12} />
              {t("ui.meet.transcribe")}
            </button>
          </>
        )}
      </div>
      <button type="button" className="meetings-row-delete" title={t("ui.meet.delete")} aria-label={t("ui.meet.delete.recorded", { name: recordedTitle(), time: time(r.created) })}
        disabled={queued || transcribing}
        onClick={() => onDelete(r)}
      >
        <Trash2 size={14} />
      </button>
    </li>
  );
}

/** What `writing` names when the notes are being written, not a document. */
const NOTES = Symbol("notes");

function MeetingView({
  meeting,
  draft,
  writing: what,
  busy,
  onSummarize,
  onWriteDocument,
  onDeleteDocument,
  onRename,
  player,
  bytes,
}: {
  meeting: Meeting;
  /** What is streaming in: the notes (`topic` null) or a document. */
  draft: { topic: string | null; text: string } | null;
  /** What is being written now: the notes, the document on a subject, or nothing. */
  writing: typeof NOTES | string | null;
  busy: boolean;
  onSummarize: () => void;
  onWriteDocument: (topic: string) => void;
  onDeleteDocument: (topic: string) => void;
  onRename: (speaker: number, name: string) => void;
  player: Player;
  /** Its kept recording's size on disk, from the list; 0 when it has none. */
  bytes: number;
}) {
  const { copied, copy } = useCopied();
  const writing = what === NOTES;
  const notes = writing ? withoutTopics(withoutTitle(draft?.topic === null ? draft.text : "")) : meeting.summary;
  // The documents, and the one being written first time after them.
  const written = meeting.documents ?? [];
  const documents = typeof what === "string" && !written.some((d) => d.topic === what) ? [...written, { topic: what, text: "" }] : written;
  const suggested = (meeting.topics ?? []).filter((t) => !documents.some((d) => d.topic === t));
  const speakers = speakerCount(meeting);
  return (
    <article className="meeting" aria-label={meetingTitle(meeting)}>
      <header className="meeting-head">
        <h2>{meetingTitle(meeting)}</h2>
        <div className="meeting-facts">
          <span title={t("ui.meet.recognized")}>
            <Calendar size={13} />
            {when(meeting.created)}
          </span>
          <span title={t("ui.meet.duration")}>
            <Clock size={13} />
            {clock(meeting.seconds)}
          </span>
          <span title={t("ui.meet.speakers")}>
            <Users size={13} />
            {t("ui.meet.speakers" as PluralBase, { count: speakers })}
          </span>
          {bytes > 0 && (
            <span title={t("ui.meet.recording_size")}>
              <HardDrive size={13} />
              {sizeLabel(bytes)}
            </span>
          )}
          {meeting.title && (
            <span title={t("ui.meet.imported_from")}>
              <FileAudio size={13} />
              {meeting.name}
            </span>
          )}
        </div>
      </header>

      <div className="meeting-cap" aria-hidden />
      <MeetingCard
        title={t("ui.meet.notes")}
        icon={<Sparkles size={14} className="meeting-card-icon" />}
        actions={
          <>
            {notes && !writing && (
              <button type="button" className="btn btn-ghost" onClick={() => copy(notes)}>
                <Copy size={12} />
                {copied ? t("ui.meet.copied") : t("ui.meet.copy")}
              </button>
            )}
            <button type="button" className="btn btn-ghost" disabled={busy} onClick={onSummarize}>
              <RefreshCw size={12} />
              {meeting.summary ? t("ui.meet.write_again") : t("ui.meet.write_notes")}
            </button>
          </>
        }
      >
        <div className="meeting-notes text-scale">
          {notes ? (
            <Markdown text={notes} streaming={writing} />
          ) : (
            <p className="meetings-empty">{writing ? t("ui.meet.writing") : t("ui.meet.no_notes")}</p>
          )}
        </div>
        {suggested.length > 0 && !writing && (
          <div className="meeting-topics" aria-label={t("ui.meet.worth_document")}>
            <span className="meeting-topics-label">
              <FilePlus size={13} />
              {t("ui.meet.write_up")}
            </span>
            {suggested.map((topic) => (
              <button key={topic} type="button" className="meeting-topic" disabled={busy} title={t("ui.meet.write_up.hint")} onClick={() => onWriteDocument(topic)}>
                {topic}
              </button>
            ))}
          </div>
        )}
      </MeetingCard>

      {documents.map((d) => (
        <DocumentCard
          key={d.topic}
          document={d}
          draft={what === d.topic ? (draft?.topic === d.topic ? draft.text : "") : null}
          busy={busy}
          onWrite={() => onWriteDocument(d.topic)}
          onDelete={() => onDeleteDocument(d.topic)}
        />
      ))}

      <MeetingCard title={t("ui.meet.transcript")} icon={<MessageSquareText size={14} className="meeting-card-icon" />}>
        <Speakers meeting={meeting} onRename={onRename} />
        <div className="meeting-transcript text-scale">
          {turns(meeting).map((turn, i, all) => {
            // The turn the player is in, once it has started.
            const now = player.time > 0 && player.time >= turn.start && player.time < (all[i + 1]?.start ?? Infinity);
            return (
              <div key={turn.start} className={`meeting-turn${now ? " now" : ""}`}>
                <button
                  type="button"
                  className={`meeting-avatar ${tone(turn.speaker)}`}
                  aria-label={t("ui.meet.play_from", { time: clock(turn.start) })}
                  title={t("ui.meet.play_from", { time: clock(turn.start) })}
                  disabled={player.missing}
                  onClick={() => (now && player.playing ? player.toggle() : player.playFrom(turn.start))}
                >
                  <span className="meeting-avatar-letter">{initial(meeting, turn.speaker)}</span>
                  {now && player.playing ? <Pause size={12} className="meeting-avatar-icon" /> : <Play size={12} className="meeting-avatar-icon" />}
                </button>
                <div className="meeting-turn-body">
                  <div className="meeting-turn-head">
                    <span className={`meeting-speaker ${tone(turn.speaker)}`}>{speakerName(meeting, turn.speaker)}</span>
                    <span className="meeting-time">{clock(turn.start)}</span>
                  </div>
                  {turn.texts.map((text, i) => (
                    <p key={i} className="meeting-text">
                      {text}
                    </p>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      </MeetingCard>
    </article>
  );
}

/** A document written from the meeting, shown as its notes are; `draft` is its text streaming in while it is written. */
function DocumentCard({
  document,
  draft,
  busy,
  onWrite,
  onDelete,
}: {
  document: MeetingDocument;
  draft: string | null;
  busy: boolean;
  onWrite: () => void;
  onDelete: () => void;
}) {
  const { copied, copy } = useCopied();
  const writing = draft !== null;
  const text = writing ? draft : document.text;
  return (
    <MeetingCard
      title={document.topic}
      icon={<FileText size={14} className="meeting-card-icon" />}
      actions={
        <>
          {text && !writing && (
            <button type="button" className="btn btn-ghost" onClick={() => copy(text)}>
              <Copy size={12} />
              {copied ? t("ui.meet.copied") : t("ui.meet.copy")}
            </button>
          )}
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={onWrite}>
            <RefreshCw size={12} />
            {t("ui.meet.write_again")}
          </button>
          <button type="button" className="btn btn-ghost" aria-label={t("ui.meet.delete.meeting", { name: document.topic })} title={t("ui.meet.delete")} disabled={busy} onClick={onDelete}>
            <Trash2 size={12} />
          </button>
        </>
      }
    >
      <div className="meeting-notes text-scale">{text ? <Markdown text={text} streaming={writing} /> : <p className="meetings-empty">{t("ui.meet.writing")}</p>}</div>
    </MeetingCard>
  );
}

/** A card of the open meeting: its title folds it to that one line, its actions stay beside it. */
function MeetingCard({ title, icon, actions, children }: { title: string; icon: React.ReactNode; actions?: React.ReactNode; children: React.ReactNode }) {
  const [open, setOpen] = useState(true);
  return (
    <section className="meeting-card" aria-label={title}>
      <div className="meeting-card-head">
        <h3>
          <button type="button" className="meeting-card-fold" aria-expanded={open} title={open ? t("ui.meet.fold") : t("ui.meet.unfold")} onClick={() => setOpen(!open)}>
            <ChevronRight size={13} className="meeting-card-chev" />
            {icon}
            {title}
          </button>
        </h3>
        {actions}
      </div>
      {open && children}
    </section>
  );
}

/** The transcript as turns: one speaker's utterances in a row are one turn. */
function turns(meeting: Meeting): { speaker: number; start: number; texts: string[] }[] {
  const out: { speaker: number; start: number; texts: string[] }[] = [];
  for (const u of meeting.utterances) {
    const last = out[out.length - 1];
    if (last?.speaker === u.speaker) last.texts.push(u.text);
    else out.push({ speaker: u.speaker, start: u.start, texts: [u.text] });
  }
  return out;
}

/** A named speaker's first letter, an unnamed one's number. */
const initial = (meeting: Meeting, speaker: number) => meeting.names?.[speaker]?.trim().charAt(0).toUpperCase() || String(speaker + 1);

/** Who spoke, each renamed in place: the name goes into the transcript and the
    notes. Two given one name are one person the recognition split in two. */
function Speakers({ meeting, onRename }: { meeting: Meeting; onRename: (speaker: number, name: string) => void }) {
  const [editing, setEditing] = useState<number | null>(null);
  return (
    <div className="meeting-speakers" aria-label={t("ui.meet.speakers")} title={t("ui.meet.rename_speaker.hint")}>
      {Array.from({ length: speakerCount(meeting) }, (_, speaker) =>
        editing === speaker ? (
          <NameEditor
            key={speaker}
            speaker={speaker}
            name={meeting.names?.[speaker] ?? ""}
            onSave={(name) => {
              onRename(speaker, name);
              setEditing(null);
            }}
            onClose={() => setEditing(null)}
          />
        ) : (
          <button
            key={speaker}
            type="button"
            className={`meeting-speaker-chip ${tone(speaker)}${meeting.guessed?.includes(speaker) ? " guessed" : ""}`}
            title={meeting.guessed?.includes(speaker) ? t("ui.meet.rename.guessed") : t("ui.meet.rename")}
            onClick={() => setEditing(speaker)}
          >
            {speakerName(meeting, speaker)}
          </button>
        ),
      )}
    </div>
  );
}

/** A speaker's name being typed. Enter or ✓ saves it — a name the voice memory
    guessed is kept so, unchanged; clicking away saves it only if it changed;
    Escape leaves it as it was. × empties the field: saved empty, the speaker
    is its number again. */
function NameEditor({ speaker, name, onSave, onClose }: { speaker: number; name: string; onSave: (name: string) => void; onClose: () => void }) {
  const [value, setValue] = useState(name);
  // Enter, ✓ and Escape each end the edit, and the blur that follows must not end it again.
  const ended = useRef(false);
  const end = (save: boolean) => {
    if (ended.current) return;
    ended.current = true;
    if (save) onSave(value);
    else onClose();
  };
  // The buttons take no focus: the field keeps it, and its blur is not a click away.
  const keepFocus = (e: React.MouseEvent) => e.preventDefault();
  return (
    <span className="meeting-speaker-edit">
      <input
        className="meeting-speaker-input"
        aria-label={t("ui.meet.speaker.name", { number: speaker + 1 })}
        placeholder={t("ui.meet.speaker.placeholder", { number: speaker + 1 })}
        value={value}
        maxLength={60}
        autoFocus
        onChange={(e) => setValue(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (matches(e.nativeEvent, "accept")) end(true);
          else if (matches(e.nativeEvent, "close")) end(false);
        }}
        onBlur={() => end(value.trim() !== name.trim())}
      />
      {value && (
        <button type="button" className="meeting-speaker-tool" aria-label={t("ui.meet.clear")} title={t("ui.meet.clear")} onMouseDown={keepFocus} onClick={() => setValue("")}>
          <X size={12} />
        </button>
      )}
      <button type="button" className="meeting-speaker-tool accept" aria-label={t("ui.meet.save_name")} title={t("ui.meet.save")} onMouseDown={keepFocus} onClick={() => end(true)}>
        <Check size={12} />
      </button>
    </span>
  );
}

/** The voice memory's voices, each one forgotten on request — its every sample
    goes; the names already given in meetings stay as text. */
function VoicesPanel({ changed, onClose }: { changed: unknown; onClose: () => void }) {
  const { voices, error, clearError, remove } = useVoices(changed);
  const [forgetting, setForgetting] = useState<VoiceInfo | null>(null);
  return (
    <PageSheet icon={Users} title={t("ui.meet.voices")} label={t("ui.meet.voices")} onClose={onClose}>
      {error && <ErrorNote className="meetings-error" message={error} onClose={clearError} />}
      {voices.length === 0 ? (
        <p className="meetings-empty">
          {t("ui.meet.voices.none")}
        </p>
      ) : (
        <ul className="meetings-voices">
          {voices.map((v) => (
            <li key={v.id} className="meetings-voice">
              <span className="meetings-row-name">{v.name}</span>
              <span className="meetings-row-meta">
                {t("ui.meet.meetings" as PluralBase, { count: v.meetings })}
              </span>
              <button type="button" className="meetings-row-delete" title={t("ui.meet.forget")} aria-label={t("ui.meet.forget.name", { name: v.name })} onClick={() => setForgetting(v)}>
                <Trash2 size={14} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <Modal
        title={t("ui.meet.forget.title", { name: forgetting?.name ?? "" })}
        open={forgetting !== null}
        onClose={() => setForgetting(null)}
        footer={
          <>
            <button type="button" className="btn btn-ghost" onClick={() => setForgetting(null)}>
              {t("ui.common.cancel")}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                if (forgetting) void remove(forgetting.id);
                setForgetting(null);
              }}
            >
              {t("ui.meet.forget")}
            </button>
          </>
        }
      >
        <p className="meetings-confirm text-scale">{t("ui.meet.forget.confirm")}</p>
      </Modal>
    </PageSheet>
  );
}

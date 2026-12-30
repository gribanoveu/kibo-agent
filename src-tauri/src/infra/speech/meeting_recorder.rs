//! Recording a call: the microphone chosen, else the default, and the default output's sound —
//! cpal's loopback, a Core Audio process tap on macOS 14.6+ and WASAPI loopback
//! on Windows — into one stereo WAV, L the microphone and R the call, 16 kHz
//! (`domain::pages::recording`, `docs/36-meeting-notes-research.md`).
//!
//! The streams live on a thread of their own, which also writes: a tenth of a
//! second at a time, each track brought to 16 kHz and the two put side by
//! side, and how loud each was told to whoever started it. Each device's
//! sound goes where it was captured, so one that gives nothing for a while —
//! Windows' loopback while nothing plays — or is opened again after the
//! system's default moved leaves silence there, not a shift. The header
//! says 0 until the recording stops; a file left so by a crash is sized by
//! [`repair`].

use std::fs::{File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::Path;
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread::JoinHandle;
use std::time::Duration;

use crate::domain::pages::meeting::MeetingError;
use crate::domain::pages::recording::{self, Access, CaptureMode, Levels, RecordingState, Source, CHANNELS, HEADER_BYTES, RATE};
use crate::infra::speech::microphone::{parse_chosen, Input, CHECK};

/// How often what the devices gave is written, and its levels told: ten a
/// second at most, the throttle of a source that changes fast (AGENTS.md).
const TICK: Duration = Duration::from_millis(100);
/// A track whose sound ended this long before the other's is taken as silent (`recording::frames_ready`).
const MAX_LAG: usize = RATE as usize;

/// The recording under way, if one is. One at a time: there is one microphone.
#[derive(Default)]
pub struct Recorder(Mutex<Slot>);

/// What a recording tells as it goes.
pub type LevelSink = Box<dyn Fn(Levels) + Send>;
/// Told once when a recording ends without a Stop — the disk failed, or the
/// file holds no more — and why. Its file is whole as far as it was written.
pub type EndSink = Box<dyn FnOnce(MeetingError) + Send>;

#[derive(Default)]
enum Slot {
    #[default]
    Free,
    /// Its devices opening, off the lock: the window's own reads of the
    /// recording take it on the main thread. `true` once a stop came meanwhile
    /// — Meeting notes turned off — and it is not to begin.
    Starting(bool),
    Recording(Session),
    /// Stopped, its file being finished: still this recording's, not one to list.
    Stopping(String),
}

struct EnableMicrophone {
    chosen: Option<cpal::DeviceId>,
    muted: Arc<AtomicBool>,
    reply: mpsc::Sender<Result<(), MeetingError>>,
}

struct Session {
    enable: mpsc::Sender<EnableMicrophone>,
    mode: CaptureMode,
    id: String,
    stop: mpsc::Sender<()>,
    thread: JoinHandle<Result<(), MeetingError>>,
    /// Frames written by now.
    frames: Arc<AtomicU64>,
    /// The microphone written as silence while set.
    muted: Arc<AtomicBool>,
    /// Set once it ended by itself, before that is told: no recording any more.
    done: Arc<AtomicBool>,
}

impl Recorder {
    /// Records into `path` as `id`. Only dual capture uses the selected
    /// `microphone` while it is plugged in and the
    /// default otherwise; how loud each side is goes to `levels` as it
    /// records, and an end without [`stop`](Self::stop) to `ended`.
    pub fn start(&self, id: &str, path: &Path, mode: CaptureMode, microphone: Option<&str>, levels: LevelSink, ended: EndSink) -> Result<(), MeetingError> {
        {
            let mut slot = self.slot();
            if !matches!(*slot, Slot::Free) {
                return Err(MeetingError::AlreadyRecording);
            }
            *slot = Slot::Starting(false);
        }
        let (stop, stopped) = mpsc::channel();
        let (enable, requests) = mpsc::channel();
        let (ready, opened) = mpsc::sync_channel(1);
        let (path, path_kept) = (path.to_path_buf(), path.to_path_buf());
        let chosen = match mode {
            CaptureMode::Both => parse_chosen(microphone),
            CaptureMode::SystemOnly => None,
        };
        let (frames, muted, done) = (Arc::new(AtomicU64::new(0)), Arc::new(AtomicBool::new(mode == CaptureMode::SystemOnly)), Arc::new(AtomicBool::new(false)));
        let (written, silent, over) = (frames.clone(), muted.clone(), done.clone());
        let thread = std::thread::spawn(move || {
            let host = cpal::default_host();
            let (file, mic, call) = match open_all(&path, mode, chosen, silent, super::recording_access::call_status, |input| input.connect(&host)) {
                Ok(opened) => opened,
                Err(e) => {
                    let _ = ready.send(Err(e));
                    return Ok(());
                }
            };
            let _ = ready.send(Ok(()));
            match record(&host, file, mic, call, &stopped, &requests, &written, &*levels) {
                Ended::Asked(result) => result,
                Ended::ByItself(e) => {
                    over.store(true, Ordering::Release);
                    ended(e);
                    Ok(())
                }
            }
        });
        let opened = opened.recv();
        let mut slot = self.slot();
        match opened {
            Ok(Ok(())) if matches!(*slot, Slot::Starting(true)) => {
                *slot = Slot::Free;
                drop(slot);
                let _ = stop.send(());
                let _ = thread.join();
                let _ = std::fs::remove_file(&path_kept);
                Err(MeetingError::Cancelled)
            }
            Ok(Ok(())) => {
                *slot = Slot::Recording(Session { enable, mode, id: id.to_string(), stop, thread, frames, muted, done });
                Ok(())
            }
            Ok(Err(e)) => {
                *slot = Slot::Free;
                Err(e)
            }
            Err(_) => {
                *slot = Slot::Free;
                Err(MeetingError::Device("the recording thread ended before it began".into()))
            }
        }
    }

    /// The recording ended and its file whole; its id.
    pub fn stop(&self) -> Result<String, MeetingError> {
        self.stop_owned(None)
    }

    /// Ownership and the transition to Stopping share the slot lock. An old
    /// timer must not even cancel a new session still opening its devices.
    pub(crate) fn stop_owned(&self, expected: Option<&str>) -> Result<String, MeetingError> {
        let session = {
            let mut slot = self.slot();
            if let Some(id) = expected {
                if !matches!(&*slot, Slot::Recording(s) if s.id == id) {
                    return Err(MeetingError::NotRecording);
                }
            }
            match std::mem::take(&mut *slot) {
                Slot::Recording(session) => {
                    *slot = Slot::Stopping(session.id.clone());
                    session
                }
                Slot::Starting(_) => {
                    *slot = Slot::Starting(true);
                    return Err(MeetingError::NotRecording);
                }
                other => {
                    *slot = other;
                    return Err(MeetingError::NotRecording);
                }
            }
        };
        let _ = session.stop.send(());
        let result = session.thread.join().map_err(|_| MeetingError::Device("the recording thread failed".into())).and_then(|r| r);
        *self.slot() = Slot::Free;
        result.map(|()| session.id)
    }

    /// The slot, a recording that ended by itself let go — `ended` was told.
    fn slot(&self) -> MutexGuard<'_, Slot> {
        let mut slot = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if matches!(&*slot, Slot::Recording(s) if s.done.load(Ordering::Acquire)) {
            *slot = Slot::Free;
        }
        slot
    }

    /// A recording under way as `id`, with no devices behind it — for the
    /// tests of what must leave the one being recorded alone.
    #[cfg(test)]
    pub(crate) fn pretend(&self, id: &str) {
        self.pretend_with(id, |_| Ok(()));
    }

    /// The same, its thread `thread` given the stop's receiver.
    #[cfg(test)]
    fn pretend_with(&self, id: &str, thread: impl FnOnce(Receiver<()>) -> Result<(), MeetingError> + Send + 'static) -> Arc<AtomicBool> {
        let (stop, stopped) = mpsc::channel();
        let done = Arc::new(AtomicBool::new(false));
        let session = Session {
            enable: mpsc::channel().0,
            mode: CaptureMode::Both,
            id: id.to_string(),
            stop,
            thread: std::thread::spawn(move || thread(stopped)),
            frames: Arc::new(AtomicU64::new(RATE as u64 * 3)),
            muted: Arc::default(),
            done: done.clone(),
        };
        *self.0.lock().unwrap() = Slot::Recording(session);
        done
    }

    /// The recording under way, how long it is by now, and whether the microphone is muted.
    pub fn current(&self) -> Option<RecordingState> {
        match &*self.slot() {
            Slot::Recording(s) => Some(RecordingState {
                mode: s.mode,
                id: s.id.clone(),
                seconds: s.frames.load(Ordering::Relaxed) as f32 / RATE as f32,
                muted: s.muted.load(Ordering::Relaxed),
            }),
            _ => None,
        }
    }

    /// Whether `id`'s file is still being written — recorded now, or its
    /// stop finishing it — and so not to be read, listed or removed.
    pub fn holds(&self, id: &str) -> bool {
        match &*self.slot() {
            Slot::Recording(s) => s.id == id,
            Slot::Stopping(stopping) => stopping == id,
            Slot::Free | Slot::Starting(_) => false,
        }
    }

    /// Never wait for the capture thread while holding the session lock.
    /// A permission prompt can outlive the session that requested it.
    pub fn mute(&self, id: &str, on: bool, microphone: Option<&str>) -> Result<(), MeetingError> {
        let (reply, result) = mpsc::channel();
        {
            let slot = self.slot();
            let Slot::Recording(s) = &*slot else { return Err(MeetingError::NotRecording) };
            if s.id != id { return Err(MeetingError::NotRecording); }
            if on || s.mode == CaptureMode::Both {
                s.muted.store(on, Ordering::Relaxed);
                return Ok(());
            }
            s.enable.send(EnableMicrophone {
                chosen: parse_chosen(microphone),
                muted: s.muted.clone(),
                reply,
            }).map_err(|_| MeetingError::NotRecording)?;
        }
        result.recv().map_err(|_| MeetingError::NotRecording)?
    }
}

/// The new track joins at the WAV's current position. Otherwise its first
/// timestamp would insert the entire elapsed recording as a second gap.
fn enable_microphone(
    mic: &mut Option<Input>,
    written: u64,
    muted: Arc<AtomicBool>,
    chosen: Option<cpal::DeviceId>,
    connect: impl FnOnce(&mut Input) -> Result<(), MeetingError>,
) -> Result<(), MeetingError> {
    if mic.is_none() {
        let mut input = Input::new(Source::Microphone, muted.clone())?;
        input.chosen = chosen;
        input.track.take(written as usize);
        connect(&mut input)?;
        *mic = Some(input);
    }
    muted.store(false, Ordering::Relaxed);
    Ok(())
}

fn open_all(
    path: &Path,
    mode: CaptureMode,
    chosen: Option<cpal::DeviceId>,
    muted: Arc<AtomicBool>,
    call_access: impl FnOnce() -> Access,
    mut connect: impl FnMut(&mut Input) -> Result<(), MeetingError>,
) -> Result<(WavWriter, Option<Input>, Input), MeetingError> {
    let mut call = Input::new(Source::Call, Arc::default())?;
    let mic = match mode {
        CaptureMode::Both => {
            let mut mic = Input::new(Source::Microphone, muted)?;
            mic.chosen = chosen;
            either(connect(&mut mic), connect(&mut call))?;
            Some(mic)
        }
        CaptureMode::SystemOnly => {
            if matches!(call_access(), Access::Denied | Access::NotAsked) {
                return Err(MeetingError::CallAccess);
            }
            connect(&mut call)?;
            None
        }
    };
    Ok((WavWriter::create(path)?, mic, call))
}

/// Opening both sides as one: neither open is a failure, one is enough.
fn either(mic: Result<(), MeetingError>, call: Result<(), MeetingError>) -> Result<(), MeetingError> {
    match (mic, call) {
        (Err(e), Err(_)) => Err(e),
        (Err(e), Ok(())) | (Ok(()), Err(e)) => {
            eprintln!("meeting recorder: recording one side, the other tried again each second: {e}");
            Ok(())
        }
        (Ok(()), Ok(())) => Ok(()),
    }
}

/// How [`record`] came to an end.
enum Ended {
    /// Stopped: the file finished, or why it could not be.
    Asked(Result<(), MeetingError>),
    /// Without a Stop: why.
    ByItself(MeetingError),
}

/// The recording thread, its devices open: a write and its `levels` each
/// [`TICK`] until `stop`, then the rest and the header's sizes. Each [`CHECK`]
/// a side whose device went away, or whose system default moved (headphones
/// plugged in), is opened again on the default; its sound picks up where it is
/// heard, the time between silence.
fn record(
    host: &cpal::Host,
    mut file: WavWriter,
    mut mic: Option<Input>,
    mut call: Input,
    stop: &Receiver<()>,
    requests: &Receiver<EnableMicrophone>,
    frames_written: &AtomicU64,
    levels: &dyn Fn(Levels),
) -> Ended {
    let system_start = mic.is_none();
    let mut origin = None;
    let started = std::time::Instant::now();
    let mut ticks = 0u32;
    loop {
        let flush = !matches!(stop.recv_timeout(TICK), Err(RecvTimeoutError::Timeout));
        ticks += 1;
        if flush {
            // Closed first: nothing arrives after what is flushed.
            if let Some(m) = &mut mic {
                m.stream = None;
            }
            call.stream = None;
        } else {
            if let Ok(request) = requests.try_recv() {
                let result = enable_microphone(&mut mic, file.frames(), request.muted, request.chosen, |input| input.connect(host));
                let _ = request.reply.send(result);
            }
            if ticks % CHECK == 0 {
                if let Some(m) = &mut mic {
                    m.follow(host, &mut origin);
                }
                if system_start {
                    if let Err(e) = call.try_follow(host, &mut origin) {
                        return file.output_lost(&call.track.pending, e);
                    }
                } else {
                    call.follow(host, &mut origin);
                }
            }
        }
        if origin.is_none() {
            // Either track may be the first to deliver after a silent start.
            let first = mic.as_ref().and_then(|m| m.track.first_at()).into_iter().chain(call.track.first_at()).min();
            origin = first.map(|at| at.checked_sub(Duration::from_secs_f64(file.frames() as f64 / RATE as f64)).unwrap_or(at));
        }
        let call_level = call.track.pull(&mut origin, flush);
        let c = &mut call.track;
        let (mic_level, muted, result) = match &mut mic {
            Some(input) => {
                let muted = input.is_muted();
                let m = &mut input.track;
                let mic_level = m.pull(&mut origin, flush);
                let frames = recording::frames_ready((m.pending.len(), m.end), (c.pending.len(), c.end), MAX_LAG, flush);
                let result = file.append(&recording::interleave(&m.pending, &c.pending, frames));
                m.take(frames);
                c.take(frames);
                (mic_level, muted, result)
            }
            None => {
                let slack = if flush { Duration::ZERO } else { TICK };
                let frames = recording::system_frames(started.elapsed(), file.frames(), c.pending.len(), slack);
                let result = file.append_system(&c.pending, frames);
                c.take(frames);
                (0.0, true, result)
            }
        };
        let full = match result {
            Ok(full) => full,
            Err(e) if flush => return Ended::Asked(Err(e)),
            Err(e) => return Ended::ByItself(e),
        };
        let written = file.frames();
        frames_written.store(written, Ordering::Relaxed);
        levels(Levels { seconds: written as f32 / RATE as f32, mic: mic_level, call: call_level, muted });
        if flush {
            return Ended::Asked(file.finish());
        }
        if full {
            return Ended::ByItself(file.finish().err().unwrap_or(MeetingError::RecordingFull));
        }
    }
}

/// The recording's file: a header saying 0, then frames as they come.
struct WavWriter {
    file: File,
    written: u32,
}

impl WavWriter {
    fn create(path: &Path) -> Result<Self, MeetingError> {
        let mut file = File::create_new(path).map_err(store)?;
        file.write_all(&recording::wav_header(CHANNELS, 0)).map_err(store)?;
        Ok(WavWriter { file, written: 0 })
    }

    /// `bytes` appended, as far as a WAV holds; `true` once it holds no more.
    fn append(&mut self, bytes: &[u8]) -> Result<bool, MeetingError> {
        let room = (recording::max_data_bytes(CHANNELS) - self.written) as usize;
        let bytes = &bytes[..bytes.len().min(room)];
        self.file.write_all(bytes).map_err(store)?;
        self.written += bytes.len() as u32;
        Ok(bytes.len() == room)
    }

    fn output_lost(mut self, pending: &[f32], error: MeetingError) -> Ended {
        let saved = self.append_system(pending, pending.len()).and_then(|_| self.finish());
        Ended::ByItself(saved.err().unwrap_or(error))
    }

    // Bound the allocation even after a long gap with no callbacks.
    fn append_system(&mut self, mut call: &[f32], mut frames: usize) -> Result<bool, MeetingError> {
        while frames > 0 {
            let count = frames.min(RATE as usize);
            if self.append(&recording::interleave(&[], call, count))? {
                return Ok(true);
            }
            frames -= count;
            call = &call[count.min(call.len())..];
        }
        Ok(false)
    }

    fn frames(&self) -> u64 {
        self.written as u64 / (CHANNELS as u64 * 2)
    }

    /// The header's sizes put in: the file is whole.
    fn finish(mut self) -> Result<(), MeetingError> {
        self.file.flush().map_err(store)?;
        write_sizes(&mut self.file, self.written)
    }
}

/// A recording's header sized by the file's length, if it says otherwise —
/// one left by a crash says 0 and would read as nothing. `true` when it was.
pub fn repair(path: &Path) -> Result<bool, MeetingError> {
    let mut file = OpenOptions::new().read(true).write(true).open(path).map_err(store)?;
    let mut header = [0u8; HEADER_BYTES as usize];
    file.read_exact(&mut header).map_err(store)?;
    let channels = u16::from_le_bytes([header[22], header[23]]);
    if &header[0..4] != b"RIFF" || &header[8..12] != b"WAVE" || &header[36..40] != b"data" || channels != CHANNELS {
        return Err(MeetingError::Unreadable(format!("{} is not a recording of this app's", path.display())));
    }
    let len = file.metadata().map_err(store)?.len();
    let data = recording::data_bytes_of(len, channels);
    if header[40..44] == data.to_le_bytes() {
        return Ok(false);
    }
    write_sizes(&mut file, data)?;
    Ok(true)
}

fn write_sizes(file: &mut File, data: u32) -> Result<(), MeetingError> {
    let header = recording::wav_header(CHANNELS, data);
    file.seek(SeekFrom::Start(4)).and_then(|_| file.write_all(&header[4..8])).map_err(store)?;
    file.seek(SeekFrom::Start(40)).and_then(|_| file.write_all(&header[40..44])).map_err(store)?;
    file.sync_all().map_err(store)
}

fn store(e: impl std::fmt::Display) -> MeetingError {
    MeetingError::Store(e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::infra::speech::microphone::{give, microphones};
    use std::path::PathBuf;

    fn temp(label: &str) -> PathBuf {
        crate::testing::temp_dir(label).join("call.wav")
    }

    /// A recording of `mic` and `call` as the recorder leaves one when stopped.
    fn written(path: PathBuf, mic: &[f32], call: &[f32]) -> PathBuf {
        let mut file = WavWriter::create(&path).unwrap();
        file.append(&recording::interleave(mic, call, mic.len().max(call.len()))).unwrap();
        file.finish().unwrap();
        path
    }

    #[test]
    fn a_finished_recording_reads_as_both_tracks() {
        let mic: Vec<f32> = (0..RATE).map(|i| (i as f32 / 30.0).sin() * 0.4).collect();
        let call: Vec<f32> = (0..RATE / 2).map(|i| (i as f32 / 11.0).sin() * 0.4).collect();
        let path = written(temp("recorder-whole"), &mic, &call);
        let bytes = std::fs::read(&path).unwrap();
        assert_eq!(bytes.len() as u64, HEADER_BYTES + 4 * RATE as u64);
        assert_eq!(bytes[40..44], (4 * RATE).to_le_bytes(), "the size is put in once it stops");
        assert!(!repair(&path).unwrap(), "a whole file needs nothing");

        // Read as the recognition reads it: its channels averaged.
        let (heard, rate) = crate::infra::speech::speech::decode(&path).unwrap();
        assert_eq!((rate, heard.len()), (RATE, RATE as usize));
        let expected = |i: usize| (mic[i] + call.get(i).copied().unwrap_or(0.0)) / 2.0;
        let worst = (0..heard.len()).map(|i| (heard[i] - expected(i)).abs()).fold(0.0, f32::max);
        assert!(worst < 1e-3, "{worst}");
    }

    #[test]
    fn a_recording_cut_off_reads_as_what_was_written() {
        let path = temp("recorder-cut");
        let mut file = WavWriter::create(&path).unwrap();
        file.append(&recording::interleave(&[0.5; 1000], &[0.25; 1000], 1000)).unwrap();
        file.file.write_all(&[1, 2, 3]).unwrap(); // a frame cut off midway
        drop(file); // the app crashed: no sizes
        assert!(crate::infra::speech::speech::decode(&path).is_err(), "unreadable as it was left");

        assert!(repair(&path).unwrap());
        let bytes = std::fs::read(&path).unwrap();
        assert_eq!((&bytes[4..8], &bytes[40..44]), (4036u32.to_le_bytes().as_slice(), 4000u32.to_le_bytes().as_slice()));
        let (heard, _) = crate::infra::speech::speech::decode(&path).unwrap();
        assert_eq!(heard.len(), 1000);
        assert!(!repair(&path).unwrap(), "once is enough");

        std::fs::write(&path, b"not a wav file, but long enough to have a header").unwrap();
        assert!(matches!(repair(&path), Err(MeetingError::Unreadable(_))));
        // A header of ours in shape but with no channels: not ours, and no division by its frames.
        std::fs::write(&path, [recording::wav_header(0, 0).as_slice(), &[0; 8]].concat()).unwrap();
        assert!(matches!(repair(&path), Err(MeetingError::Unreadable(_))));
    }

    #[test]
    fn a_full_file_takes_no_more() {
        let path = temp("recorder-full");
        let mut file = WavWriter::create(&path).unwrap();
        file.written = recording::max_data_bytes(CHANNELS) - 8;
        assert!(!file.append(&[0; 4]).unwrap());
        assert!(file.append(&[0; 12]).unwrap(), "past what it holds is cut off, and the file is full");
        assert_eq!(file.written, recording::max_data_bytes(CHANNELS));
        assert_eq!(std::fs::metadata(&path).unwrap().len(), HEADER_BYTES + 8);
    }

    /// The real microphone and output for a few seconds, a voice playing:
    /// `cargo test record_live -- --ignored --nocapture`. Run from a terminal,
    /// macOS asks for the microphone for the terminal, and the call's track is
    /// likely silence — System Audio Recording is given to an app whose
    /// `Info.plist` asks for it, so the call's sound is checked from the `.app`.
    #[test]
    #[ignore]
    fn record_live() {
        let path = temp("recorder-live");
        let recorder = Recorder::default();
        let loudest = Arc::new(Mutex::new(Levels { seconds: 0.0, mic: 0.0, call: 0.0, muted: false }));
        let told = loudest.clone();
        // The first microphone listed, chosen by its id: the way the settings open one.
        let first = microphones().unwrap().into_iter().next().expect("a microphone");
        recorder
            .start(
                "live",
                &path,
                CaptureMode::Both,
                Some(&first.id),
                Box::new(move |l| {
                    let mut m = told.lock().unwrap();
                    *m = Levels { seconds: l.seconds, mic: m.mic.max(l.mic), call: m.call.max(l.call), muted: l.muted };
                }),
                Box::new(|e| panic!("ended by itself: {e}")),
            )
            .unwrap();
        assert_eq!(recorder.start("again", &path, CaptureMode::Both, None, Box::new(|_| {}), Box::new(|_| {})), Err(MeetingError::AlreadyRecording));
        let _ = std::process::Command::new("say").args(["-v", "Milena", "Проверка записи созвона, раз, два, три"]).status();
        std::thread::sleep(Duration::from_millis(300));
        // Muted, the microphone's side is silence however loud it is around it.
        recorder.mute("live", true, None).unwrap();
        std::thread::sleep(Duration::from_millis(300)); // what arrived before the mute is written first
        let muted_from = recorder.current().unwrap().seconds;
        let _ = std::process::Command::new("say").args(["-v", "Milena", "Этого не слышно"]).status();
        let now = recorder.current().unwrap();
        assert!(now.muted);
        assert_eq!(now.id, "live");
        assert_eq!(recorder.stop().unwrap(), "live");
        assert_eq!(recorder.current(), None);
        assert!(!repair(&path).unwrap(), "stopped, its sizes are in");

        let bytes = std::fs::read(&path).unwrap();
        let samples: Vec<i16> = bytes[HEADER_BYTES as usize..].chunks(2).map(|b| i16::from_le_bytes([b[0], b[1]])).collect();
        let peak = |channel: usize| samples.iter().skip(channel).step_by(2).map(|s| s.unsigned_abs()).max().unwrap_or(0) as f32 / i16::MAX as f32;
        let seconds = samples.len() as f32 / 2.0 / RATE as f32;
        let told = *loudest.lock().unwrap();
        eprintln!("{seconds:.1} s, peak: microphone {:.3}, call {:.3}; told {told:?}; {:.1} s while running — {}", peak(0), peak(1), now.seconds, path.display());
        assert!(seconds > 1.0, "{seconds}");
        assert!(now.seconds > 1.0 && now.seconds <= seconds, "{} of {seconds}", now.seconds);
        assert!((told.seconds - seconds).abs() < 0.2, "the last told is the whole: {told:?}");
        assert!((told.mic - peak(0)).abs() < 0.05, "the meter saw what was written: {told:?}");
        let muted_tail = samples[(muted_from * RATE as f32) as usize * 2..].iter().step_by(2).map(|s| s.unsigned_abs()).max().unwrap_or(0);
        assert_eq!(muted_tail, 0, "from {muted_from:.1} s the microphone is silence");
        assert_eq!(crate::infra::speech::speech::decode(&path).unwrap().1, RATE);
    }

    /// A side whose stream broke is opened again on the default, and its
    /// track goes on where the time is — run with `record_live`.
    #[test]
    #[ignore]
    fn record_live_reopened() {
        let host = cpal::default_host();
        let mut origin = None;
        let mut mic = Input::open(&host, Source::Microphone).unwrap();
        let begun = std::time::Instant::now();
        std::thread::sleep(Duration::from_millis(1500));
        mic.track.pull(&mut origin, false);
        let before = mic.track.pending.len();
        mic.broken.store(true, Ordering::Relaxed);
        mic.follow(&host, &mut origin);
        assert!(mic.stream.is_some() && !mic.broken.load(Ordering::Relaxed), "open again");
        mic.follow(&host, &mut origin);
        std::thread::sleep(Duration::from_millis(1500));
        mic.track.pull(&mut origin, true);
        let (frames, elapsed) = (mic.track.pending.len(), begun.elapsed().as_secs_f32());
        eprintln!("{before} frames before, {frames} after, {elapsed:.2} s");
        assert!(frames > before + RATE as usize, "it gave sound again");
        // Its first sound came some way into the wait: the track ends where the time is, not short of it.
        assert!((frames as f32 / RATE as f32 - elapsed).abs() < 0.5, "{frames} frames in {elapsed} s");
    }

    /// The recording thread over `mic` and `call` with no devices, into
    /// `file`; stopped first when `stopped`. How it ended.
    fn run(file: WavWriter, mic: Input, call: Input, stopped: bool) -> Ended {
        let (stop, asked) = mpsc::channel();
        if stopped {
            stop.send(()).unwrap();
        }
        record(&cpal::default_host(), file, Some(mic), call, &asked, &mpsc::channel().1, &AtomicU64::new(0), &|_| {})
    }

    fn sides() -> (Input, Input) {
        (Input::new(Source::Microphone, Arc::default()).unwrap(), Input::new(Source::Call, Arc::default()).unwrap())
    }

    #[test]
    fn system_only_opens_just_loopback_and_writes_silence_on_the_left() {
        let path = temp("system-only");
        let mut opened = Vec::new();
        let (file, mic, call) = open_all(&path, CaptureMode::SystemOnly, None, Arc::default(), || Access::Granted, |input| {
            opened.push(input.source());
            Ok(())
        }).unwrap();
        assert_eq!(opened, [Source::Call]);
        assert!(mic.is_none());
        give(&call.track, 0, std::iter::repeat_n(0.5, 160));
        give(&call.track, 200, std::iter::repeat_n(-0.5, 160));
        let (stop, asked) = mpsc::channel();
        stop.send(()).unwrap();
        let ended = record(&cpal::default_host(), file, mic, call, &asked, &mpsc::channel().1, &AtomicU64::new(0), &|l| {
            assert!(l.muted && l.mic == 0.0 && l.call == 0.5);
        });
        assert!(matches!(ended, Ended::Asked(Ok(()))));
        let wav = std::fs::read(path).unwrap();
        let frames: Vec<_> = wav[HEADER_BYTES as usize..].chunks_exact(4).collect();
        assert!(frames.iter().all(|f| f[..2] == [0, 0]));
        let right = |i: usize| i16::from_le_bytes([frames[i][2], frames[i][3]]);
        assert!(right(0) > 0 && right(1600) == 0 && right(3200) < 0);
    }

    #[test]
    fn system_only_fails_without_output_and_a_late_unmute_cannot_affect_another_call() {
        let path = temp("system-denied");
        for access in [Access::Denied, Access::NotAsked] {
            let denied = open_all(&path, CaptureMode::SystemOnly, None, Arc::default(), || access, |_| panic!("device opened"));
            assert!(matches!(denied, Err(MeetingError::CallAccess)));
        }
        let result = open_all(&path, CaptureMode::SystemOnly, None, Arc::default(), || Access::Granted, |input| {
            assert_eq!(input.source(), Source::Call);
            Err(MeetingError::CallAccess)
        });
        assert!(matches!(result, Err(MeetingError::CallAccess)));
        assert!(!path.exists());
        let recorder = Recorder::default();
        recorder.pretend("r");
        if let Slot::Recording(session) = &mut *recorder.slot() {
            session.mode = CaptureMode::SystemOnly;
            session.muted.store(true, Ordering::Relaxed);
        }
        assert_eq!(recorder.mute("previous", false, None), Err(MeetingError::NotRecording));
        assert!(recorder.current().unwrap().muted);
        recorder.stop().unwrap();
    }

    #[test]
    fn joining_a_microphone_keeps_the_existing_timeline_and_can_retry() {
        let muted = Arc::new(AtomicBool::new(true));
        let mut mic = None;
        let path = temp("late-microphone");
        let mut file = WavWriter::create(&path).unwrap();
        let (_, call) = sides();
        give(&call.track, 0, std::iter::repeat_n(0.5, RATE as usize));
        let mut origin = call.track.first_at();
        let mut call = call;
        call.track.pull(&mut origin, false);
        file.append_system(&call.track.pending, RATE as usize).unwrap();
        call.track.take(RATE as usize);
        let denied = enable_microphone(&mut mic, file.frames(), muted.clone(), None, |_| Err(MeetingError::MicAccess));
        assert_eq!(denied, Err(MeetingError::MicAccess));
        assert!(mic.is_none() && muted.load(Ordering::Relaxed));
        enable_microphone(&mut mic, file.frames(), muted.clone(), None, |_| Ok(())).unwrap();
        enable_microphone(&mut mic, file.frames(), muted.clone(), None, |_| panic!("already connected")).unwrap();
        assert!(!muted.load(Ordering::Relaxed));
        let mut input = mic.unwrap();
        give(&input.track, 1000, std::iter::repeat_n(0.25, 160));
        give(&call.track, 1000, std::iter::repeat_n(0.5, 160));
        input.track.pull(&mut origin, true);
        call.track.pull(&mut origin, true);
        assert_eq!(input.track.pending.len(), 160);
        file.append(&recording::interleave(&input.track.pending, &call.track.pending, 160)).unwrap();
        file.finish().unwrap();
        let wav = std::fs::read(path).unwrap();
        let frames = &wav[HEADER_BYTES as usize..];
        assert_eq!(frames.len(), (RATE as usize + 160) * 4);
        for (i, frame) in frames.chunks_exact(4).enumerate() {
            assert_eq!(frame[..2] == [0, 0], i < RATE as usize);
            assert_ne!(frame[2..], [0, 0]);
        }
    }

    #[test]
    fn output_loss_finishes_the_last_buffer_and_reports_failure() {
        let path = temp("output-lost");
        let mut file = WavWriter::create(&path).unwrap();
        file.append_system(&[0.5], 1).unwrap();
        let ended = file.output_lost(&[-0.5], MeetingError::NoDevice("sound output"));
        assert!(matches!(ended, Ended::ByItself(MeetingError::NoDevice(_))));
        let wav = std::fs::read(path).unwrap();
        assert_eq!(wav[..44], recording::wav_header(2, 8));
        assert_eq!(wav[44..], recording::interleave(&[], &[0.5, -0.5], 2));
    }

    #[test]
    fn silent_loopback_keeps_time_and_flushes_the_last_tick() {
        let path = temp("system-silence");
        let mut file = WavWriter::create(&path).unwrap();
        let elapsed = Duration::from_secs(3);
        let due = recording::system_frames(elapsed, 0, 0, TICK);
        assert_eq!(due, 46400);
        file.append_system(&[], due).unwrap();
        let rest = recording::system_frames(elapsed, file.frames(), 0, Duration::ZERO);
        file.append_system(&[], rest).unwrap();
        file.finish().unwrap();
        let wav = std::fs::read(path).unwrap();
        assert_eq!(wav[..44], recording::wav_header(2, 48000 * 4));
        assert!(wav[44..].iter().all(|&b| b == 0));
    }

    #[test]
    fn each_side_starts_where_it_was_heard_from_the_first_sound_of_either() {
        let path = temp("recorder-origin");
        let (mic, call) = sides();
        // The call heard 60 ms before the microphone, though the microphone is pulled first.
        give(&mic.track, 60, std::iter::repeat_n(0.5, 160));
        give(&call.track, 0, std::iter::repeat_n(0.25, 160));
        assert!(matches!(run(WavWriter::create(&path).unwrap(), mic, call, true), Ended::Asked(Ok(()))));
        let bytes = std::fs::read(&path).unwrap();
        let samples: Vec<i16> = bytes[HEADER_BYTES as usize..].chunks(2).map(|b| i16::from_le_bytes([b[0], b[1]])).collect();
        let first = |channel: usize| samples.iter().skip(channel).step_by(2).position(|&s| s != 0);
        assert_eq!((first(0), first(1)), (Some(960), Some(0)), "the microphone 60 ms in, the call at the start");
    }

    #[test]
    fn a_recording_that_ends_without_a_stop_says_why() {
        // Full: the file finished, and that is the reason.
        let path = temp("recorder-self-full");
        let mut file = WavWriter::create(&path).unwrap();
        file.written = recording::max_data_bytes(CHANNELS) - 8;
        let (mic, call) = sides();
        give(&mic.track, 0, std::iter::repeat_n(0.5, 16));
        give(&call.track, 0, std::iter::repeat_n(0.5, 16));
        assert!(matches!(run(file, mic, call, false), Ended::ByItself(MeetingError::RecordingFull)));

        // A write that fails: by itself while it records, the Stop's own when stopping.
        let path = temp("recorder-self-failed");
        WavWriter::create(&path).unwrap();
        let unwritable = || WavWriter { file: File::open(&path).unwrap(), written: 0 };
        let with_sound = || {
            let (mic, call) = sides();
            give(&mic.track, 0, [0.5; 16]);
            give(&call.track, 0, [0.5; 16]);
            (mic, call)
        };
        let (mic, call) = with_sound();
        assert!(matches!(run(unwritable(), mic, call, false), Ended::ByItself(MeetingError::Store(_))));
        let (mic, call) = with_sound();
        assert!(matches!(run(unwritable(), mic, call, true), Ended::Asked(Err(MeetingError::Store(_)))));
    }

    #[test]
    fn one_side_open_is_a_recording_and_neither_is_not() {
        let no = |what| Err(MeetingError::NoDevice(what));
        assert_eq!(either(Ok(()), Ok(())), Ok(()));
        assert_eq!(either(no("microphone"), Ok(())), Ok(()), "a call with no microphone is still recorded");
        assert_eq!(either(Ok(()), no("sound output")), Ok(()));
        assert_eq!(either(no("microphone"), no("sound output")), Err(MeetingError::NoDevice("microphone")));
    }

    #[test]
    fn while_its_devices_open_the_recording_is_not_yet_anyones() {
        let recorder = Recorder::default();
        *recorder.0.lock().unwrap() = Slot::Starting(false);
        assert_eq!(recorder.current(), None);
        assert!(!recorder.holds("r"));
        assert_eq!(recorder.mute("r", true, None), Err(MeetingError::NotRecording));
        assert_eq!(recorder.start("again", &temp("recorder-starting"), CaptureMode::Both, None, Box::new(|_| {}), Box::new(|_| {})), Err(MeetingError::AlreadyRecording));
        // Turned off meanwhile: it is not to begin.
        assert_eq!(recorder.stop(), Err(MeetingError::NotRecording));
        assert!(matches!(*recorder.0.lock().unwrap(), Slot::Starting(true)));
    }

    #[test]
    fn a_stopping_recordings_file_is_still_its_own_until_finished() {
        let recorder = Arc::new(Recorder::default());
        let (finishing, finished) = mpsc::channel::<()>();
        recorder.pretend_with("r", move |stop| {
            stop.recv().unwrap();
            finished.recv().unwrap(); // the file being finished
            Ok(())
        });
        let stopping = {
            let recorder = recorder.clone();
            std::thread::spawn(move || recorder.stop())
        };
        let waited = std::time::Instant::now();
        while !matches!(*recorder.0.lock().unwrap(), Slot::Stopping(_)) {
            assert!(waited.elapsed() < Duration::from_secs(5), "the stop never said it was finishing");
            std::thread::yield_now();
        }
        assert!(recorder.holds("r"), "not listed, read or removed half-written");
        assert!(!recorder.holds("other"));
        assert_eq!(recorder.current(), None, "no longer recording");
        assert_eq!(recorder.stop(), Err(MeetingError::NotRecording), "one stop");
        finishing.send(()).unwrap();
        assert_eq!(stopping.join().unwrap(), Ok("r".to_string()));
        assert!(!recorder.holds("r"));
        assert!(matches!(*recorder.0.lock().unwrap(), Slot::Free));
    }

    #[test]
    fn a_recording_that_ended_by_itself_is_let_go() {
        let recorder = Recorder::default();
        let done = recorder.pretend_with("r", |_| Ok(()));
        assert!(recorder.holds("r"));
        done.store(true, Ordering::Release);
        assert_eq!(recorder.current(), None);
        assert!(!recorder.holds("r"), "its file is listed to transcribe");
        assert_eq!(recorder.mute("r", true, None), Err(MeetingError::NotRecording));
        assert_eq!(recorder.stop(), Err(MeetingError::NotRecording));
    }

    #[test]
    fn stopping_with_nothing_recorded_says_so() {
        assert_eq!(Recorder::default().stop(), Err(MeetingError::NotRecording));
        assert_eq!(Recorder::default().current(), None);
        assert_eq!(Recorder::default().mute("r", true, None), Err(MeetingError::NotRecording));
    }

    #[test]
    fn old_deadline_cannot_stop_a_different_recording_or_replace_a_fragment() {
        let recorder = Recorder::default();
        recorder.pretend("manual");
        assert_eq!(recorder.stop_owned(Some("previous")), Err(MeetingError::NotRecording));
        assert_eq!(recorder.stop().unwrap(), "manual");
        let path = written(temp("no-overwrite"), &[], &[0.5]);
        let before = std::fs::read(&path).unwrap();
        assert!(WavWriter::create(&path).is_err());
        assert_eq!(std::fs::read(&path).unwrap(), before);
    }

    #[test]
    fn a_mute_is_the_recordings_until_undone() {
        let recorder = Recorder::default();
        recorder.pretend("r");
        assert_eq!(recorder.current().map(|r| r.muted), Some(false));
        recorder.mute("r", true, None).unwrap();
        assert_eq!(recorder.current().map(|r| r.muted), Some(true));
        recorder.mute("r", false, None).unwrap();
        assert_eq!(recorder.current().map(|r| r.muted), Some(false));
    }

    /// The microphone's mute travels with every level event, so a page and a
    /// menu bar item follow a mute switched elsewhere.
    #[test]
    fn a_muted_microphone_says_so_on_the_levels() {
        let path = temp("recorder-muted-levels");
        let mic = Input::new(Source::Microphone, Arc::new(AtomicBool::new(true))).unwrap();
        let call = Input::new(Source::Call, Arc::default()).unwrap();
        give(&mic.track, 0, std::iter::repeat_n(0.5, 16));
        let told = Arc::new(Mutex::new(None));
        let heard = told.clone();
        let (stop, asked) = mpsc::channel();
        stop.send(()).unwrap();
        let file = WavWriter::create(&path).unwrap();
        let ended = record(&cpal::default_host(), file, Some(mic), call, &asked, &mpsc::channel().1, &AtomicU64::new(0), &|l: Levels| {
            *heard.lock().unwrap() = Some(l.muted);
        });
        assert!(matches!(ended, Ended::Asked(Ok(()))));
        assert_eq!(*told.lock().unwrap(), Some(true));
    }
}

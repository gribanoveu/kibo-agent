//! The dictation process: this same exe, started as `<exe> --dictation-sidecar
//! <models>`. `main.rs` comes here before any window or Tauri is up.
//!
//! A process for what `meeting_sidecar` is one for: a crash in the native
//! speech library costs a dictation, and the memory goes back when it exits.
//! This one stays between dictations, which is why `finish` and `cancel` both
//! end in `done`. Sound comes in as [`Frame`]s, read on a thread of their own
//! from the start, so what is said while the models load waits in the queue.
//!
//! tinyasr streams (`docs/93-tinyasr-dictation.md`): tinylid names the language
//! of the first words, then a session commits phrases and updates the open one
//! itself. Until the language is decided the sound is buffered and fed to the
//! session once it opens, so the first word is not lost.

use std::io::{ErrorKind, Read, Write};
use std::path::Path;
use std::sync::mpsc::{self, Receiver, Sender};

pub use crate::domain::chat::dictation::SIDECAR_FLAG as FLAG;
use crate::domain::chat::dictation::{spoken, DictationError, DictationLine, Frame, Heard, Language, Streaming, DETECT_STEP, DETECT_WINDOW};
use crate::domain::chat::dictation_terms;
use crate::infra::speech::tinyasr;

/// The app closed stdin: quit, crashed or killed.
const APP_GONE: i32 = 3;

type Line<'a> = &'a mut dyn FnMut(DictationLine);

/// The process's exit code.
pub fn main(args: &[String]) -> i32 {
    let [models] = args else {
        emit(DictationLine::Error { message: format!("usage: {FLAG} <models>") });
        return 2;
    };
    let (sender, frames) = mpsc::channel();
    std::thread::spawn(move || read_frames(std::io::stdin().lock(), &sender));
    let loaded = match tinyasr::load(Path::new(models)) {
        Ok(found) => found,
        Err(e) => {
            emit(DictationLine::Error { message: e.to_string() });
            return 1;
        }
    };
    emit(DictationLine::Ready);
    let terms = dictation_terms::terms();
    let language = tinyasr::Lid(&loaded.lid);
    let make = |lang: &str| tinyasr::ear(&loaded.asr, lang, terms);
    run(&mut Listener::new(language, make), &frames, &mut emit)
}

fn emit(line: DictationLine) {
    let Ok(text) = serde_json::to_string(&line) else { return };
    let mut out = std::io::stdout().lock();
    // A closed pipe means the app is gone; stdin's end says so too.
    let _ = writeln!(out, "{text}").and_then(|()| out.flush());
}

/// `input`'s frames onto `frames` until it ends, or until it cannot be trusted.
fn read_frames(mut input: impl Read, frames: &Sender<Result<Frame, DictationError>>) {
    let (mut stream, mut chunk) = (Vec::new(), [0u8; 8192]);
    loop {
        match input.read(&mut chunk) {
            Ok(0) => return,
            Ok(n) => stream.extend_from_slice(&chunk[..n]),
            Err(e) if e.kind() == ErrorKind::Interrupted => continue,
            Err(_) => return,
        }
        loop {
            match Frame::take(&mut stream) {
                Ok(None) => break,
                Ok(Some(frame)) => {
                    if frames.send(Ok(frame)).is_err() {
                        return;
                    }
                }
                Err(e) => {
                    let _ = frames.send(Err(e));
                    return;
                }
            }
        }
    }
}

/// Frames in, lines out, until the frames end. The session reports partials as
/// the sound comes, so there is no separate pass to schedule.
fn run<L: Language, S: Streaming, F: FnMut(&str) -> Result<S, DictationError>>(listener: &mut Listener<L, S, F>, frames: &Receiver<Result<Frame, DictationError>>, say: Line) -> i32 {
    loop {
        let Ok(first) = frames.recv() else { return APP_GONE };
        for frame in std::iter::once(first).chain(frames.try_iter()) {
            match frame {
                Ok(frame) => listener.take(frame, say),
                Err(e) => {
                    say(DictationLine::Error { message: e.to_string() });
                    return 1;
                }
            }
        }
    }
}

/// One dictation at a time, from its sound to its lines. The language is decided
/// once per dictation; cancel forgets it along with the sound.
struct Listener<L, S, F> {
    language: L,
    make: F,
    /// The session, once the language is decided.
    open: Option<S>,
    /// Sound heard before the language was decided, fed to the session once it opens.
    buffer: Vec<f32>,
    /// Sound accumulated since the last attempt to name the language.
    since_detect: usize,
    /// The window shows a `partial`, which only a line can take away.
    shown: bool,
}

impl<L: Language, S: Streaming, F: FnMut(&str) -> Result<S, DictationError>> Listener<L, S, F> {
    fn new(language: L, make: F) -> Self {
        Listener { language, make, open: None, buffer: Vec::new(), since_detect: 0, shown: false }
    }

    fn take(&mut self, frame: Frame, say: Line) {
        match frame {
            Frame::Audio(samples) => self.hear(&samples, say),
            Frame::Finish => {
                self.flush(say);
                self.forget();
                say(DictationLine::Done);
            }
            Frame::Cancel => {
                self.forget();
                say(DictationLine::Done);
            }
        }
    }

    fn hear(&mut self, samples: &[f32], say: Line) {
        if let Some(session) = &mut self.open {
            let heard = session.push(samples);
            self.say_heard(heard, say);
            return;
        }
        self.buffer.extend_from_slice(samples);
        self.since_detect += samples.len();
        if self.since_detect >= DETECT_STEP {
            self.since_detect = 0;
            self.decide(say);
        }
    }

    /// Name the language of the sound so far; once named, open a session in it
    /// and feed it everything buffered, so the first word is not lost.
    fn decide(&mut self, say: Line) {
        // Hear at most the window: re-hearing a growing buffer every step is
        // quadratic on a dictation that stays silent (TD-2).
        let window = &self.buffer[self.buffer.len().saturating_sub(DETECT_WINDOW)..];
        let Some(lang) = self.language.detect(window) else { return };
        match (self.make)(&lang) {
            Ok(mut session) => {
                let buffered = std::mem::take(&mut self.buffer);
                let heard = session.push(&buffered);
                self.open = Some(session);
                self.say_heard(heard, say);
            }
            Err(e) => say(DictationLine::Error { message: e.to_string() }),
        }
    }

    /// The dictation is over: a short phrase may not have reached the step, so
    /// try the language once more, then let the session say its tail.
    fn flush(&mut self, say: Line) {
        if self.open.is_none() {
            self.decide(say);
        }
        if let Some(session) = &mut self.open {
            let heard = session.finish();
            self.say_heard(heard, say);
        }
    }

    fn say_heard(&mut self, heard: Vec<Heard>, say: Line) {
        for heard in heard {
            let (text, phrase) = match heard {
                Heard::Phrase(text) => (text, true),
                Heard::Partial(text) => (text, false),
            };
            match spoken(&text) {
                Some(text) => {
                    say(if phrase { DictationLine::Phrase { text: text.to_string() } } else { DictationLine::Partial { text: text.to_string() } });
                    self.shown = !phrase;
                }
                None => self.clear_shown(say),
            }
        }
    }

    /// Nothing worth saying ended the open phrase, so nothing is to stay grey.
    fn clear_shown(&mut self, say: Line) {
        if std::mem::take(&mut self.shown) {
            say(DictationLine::Partial { text: String::new() });
        }
    }

    fn forget(&mut self) {
        self.open = None;
        self.buffer.clear();
        self.since_detect = 0;
        self.shown = false;
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::cell::{Cell, RefCell};
    use std::collections::VecDeque;
    use std::rc::Rc;

    const SECOND: usize = crate::domain::pages::recording::RATE as usize;

    /// Names the language once `after` samples have accumulated, `lang` it says.
    struct Tongue {
        after: usize,
        lang: Option<String>,
        calls: Rc<Cell<usize>>,
        max: Rc<Cell<usize>>,
    }

    impl Language for Tongue {
        fn detect(&self, samples: &[f32]) -> Option<String> {
            self.calls.set(self.calls.get() + 1);
            self.max.set(self.max.get().max(samples.len()));
            (samples.len() >= self.after).then(|| self.lang.clone()).flatten()
        }
    }

    /// Text saying how much it heard; punctuation alone when `noise` or silent.
    /// `extra` are events scripted to come out on the next push or finish.
    struct Echo {
        heard: usize,
        noise: Rc<Cell<bool>>,
        extra: Rc<RefCell<VecDeque<Heard>>>,
    }

    impl Echo {
        fn text(&self) -> String {
            match self.noise.get() || self.heard == 0 {
                true => " . ".into(),
                false => format!("слова {}", self.heard),
            }
        }
    }

    impl Streaming for Echo {
        fn push(&mut self, samples: &[f32]) -> Vec<Heard> {
            self.heard += samples.len();
            let mut out: Vec<Heard> = self.extra.borrow_mut().drain(..).collect();
            out.push(Heard::Partial(self.text()));
            out
        }

        fn finish(&mut self) -> Vec<Heard> {
            let mut out: Vec<Heard> = self.extra.borrow_mut().drain(..).collect();
            out.push(Heard::Phrase(self.text()));
            out
        }
    }

    struct Rig {
        listener: Listener<Tongue, Echo, Box<dyn FnMut(&str) -> Result<Echo, DictationError>>>,
        lines: Vec<DictationLine>,
        noise: Rc<Cell<bool>>,
        calls: Rc<Cell<usize>>,
        max: Rc<Cell<usize>>,
        langs: Rc<RefCell<Vec<String>>>,
        extra: Rc<RefCell<VecDeque<Heard>>>,
    }

    fn rig(after: usize, lang: Option<&str>) -> Rig {
        let (noise, calls, max, langs, extra) = (Rc::new(Cell::new(false)), Rc::new(Cell::new(0)), Rc::new(Cell::new(0)), Rc::new(RefCell::new(Vec::new())), Rc::new(RefCell::new(VecDeque::new())));
        let tongue = Tongue { after, lang: lang.map(String::from), calls: calls.clone(), max: max.clone() };
        let (n, l, e) = (noise.clone(), langs.clone(), extra.clone());
        let make = Box::new(move |lang: &str| {
            l.borrow_mut().push(lang.to_string());
            Ok(Echo { heard: 0, noise: n.clone(), extra: e.clone() })
        });
        Rig { listener: Listener::new(tongue, make), lines: Vec::new(), noise, calls, max, langs, extra }
    }

    impl Rig {
        fn take(&mut self, frame: Frame) {
            let lines = &mut self.lines;
            self.listener.take(frame, &mut |l| lines.push(l));
        }

        /// `n` samples of `level`, in tenths of a second.
        fn say(&mut self, level: f32, n: usize) {
            for piece in vec![level; n].chunks(SECOND / 10) {
                self.take(Frame::Audio(piece.to_vec()));
            }
        }

        fn inject(&mut self, heard: Heard) {
            self.extra.borrow_mut().push_back(heard);
        }

        fn phrases(&self) -> Vec<&str> {
            self.lines.iter().filter_map(|l| if let DictationLine::Phrase { text } = l { Some(text.as_str()) } else { None }).collect()
        }

        fn partials(&self) -> Vec<&str> {
            self.lines.iter().filter_map(|l| if let DictationLine::Partial { text } = l { Some(text.as_str()) } else { None }).collect()
        }
    }

    #[test]
    fn sound_before_the_language_is_decided_is_not_lost() {
        let mut r = rig(SECOND, Some("ru"));
        r.say(0.5, SECOND);
        assert_eq!(r.partials().first(), Some(&"слова 16000"), "the whole buffer fed to the session once it opened");
        assert_eq!(*r.langs.borrow(), ["ru"], "the session opened in the language named");
    }

    #[test]
    fn no_language_no_phrases() {
        let mut r = rig(0, None);
        r.say(0.5, 2 * SECOND);
        r.take(Frame::Finish);
        assert_eq!(r.lines, [DictationLine::Done]);
        assert!(r.calls.get() > 0, "it tried to name the language");
    }

    #[test]
    fn detection_is_throttled_to_the_step() {
        let mut r = rig(usize::MAX, None);
        r.say(0.5, 5 * SECOND);
        // 50 tenths of a second, an attempt every half second of sound.
        assert!((9..=11).contains(&r.calls.get()), "{}", r.calls.get());
    }

    #[test]
    fn finish_says_the_tail_then_done_and_the_next_dictation_starts_clean() {
        let mut r = rig(0, Some("ru"));
        r.say(0.5, SECOND);
        r.take(Frame::Finish);
        let tail = DictationLine::Phrase { text: format!("слова {SECOND}") };
        assert_eq!(r.lines[r.lines.len() - 2..], [tail, DictationLine::Done]);

        r.lines.clear();
        r.say(0.5, SECOND);
        assert_eq!(r.partials().first(), Some(&"слова 8000"), "from its own start, nothing of the last one");
    }

    #[test]
    fn cancel_says_only_done_and_forgets_what_was_open() {
        let mut r = rig(0, Some("ru"));
        r.say(0.5, 3 * SECOND);
        r.lines.clear();
        r.take(Frame::Cancel);
        assert_eq!(r.lines, [DictationLine::Done]);

        r.lines.clear();
        r.say(0.5, SECOND);
        assert_eq!(r.partials().first(), Some(&"слова 8000"), "a shorter phrase than the one thrown away still shows");
        r.take(Frame::Finish);
        assert_eq!(r.phrases(), [format!("слова {SECOND}")], "nothing of the old sound in it");
    }

    #[test]
    fn finish_decides_the_language_for_a_short_phrase() {
        // Too little sound for a detection attempt while it plays, but enough to
        // name the language at the end: the tail is still recognized.
        let mut r = rig(SECOND / 10, Some("ru"));
        r.say(0.5, SECOND / 5);
        assert!(r.phrases().is_empty(), "nothing decided while it played");
        r.take(Frame::Finish);
        assert_eq!(r.phrases(), [format!("слова {}", SECOND / 5)]);
    }

    #[test]
    fn cancel_decides_the_language_again() {
        let mut r = rig(0, Some("ru"));
        r.say(0.5, SECOND);
        r.take(Frame::Cancel);
        r.say(0.5, SECOND);
        assert_eq!(r.langs.borrow().len(), 2, "the next dictation names its own language");
    }

    #[test]
    fn a_language_attempt_hears_at_most_the_window() {
        let mut r = rig(usize::MAX, None);
        r.say(0.0, 40 * SECOND);
        assert!(r.max.get() > 0, "it tried");
        assert!(r.max.get() <= DETECT_WINDOW, "a silent dictation re-hears at most the window, got {}", r.max.get());
    }

    #[test]
    fn a_session_that_will_not_open_says_so() {
        let tongue = Tongue { after: 0, lang: Some("ru".into()), calls: Rc::new(Cell::new(0)), max: Rc::new(Cell::new(0)) };
        let make = |_lang: &str| -> Result<Echo, DictationError> { Err(DictationError::ModelFailed("tinyasr")) };
        let mut listener = Listener::new(tongue, make);
        let mut lines = Vec::new();
        listener.take(Frame::Audio(vec![0.5; SECOND]), &mut |l| lines.push(l));
        assert!(lines.iter().any(|l| matches!(l, DictationLine::Error { .. })), "{lines:?}");
    }

    #[test]
    fn a_phrase_of_no_words_takes_its_grey_text_away() {
        let mut r = rig(0, Some("ru"));
        r.say(0.5, SECOND);
        assert!(!r.partials().is_empty(), "it looked like words");
        r.lines.clear();
        r.inject(Heard::Phrase(" . ".into()));
        r.say(0.5, SECOND / 10);
        assert_eq!(r.partials().first(), Some(&""), "the grey text taken away");
    }

    #[test]
    fn noise_that_never_showed_leaves_nothing_to_take_away() {
        let mut r = rig(0, Some("ru"));
        r.noise.set(true);
        r.say(0.5, SECOND);
        r.take(Frame::Finish);
        assert_eq!(r.lines, [DictationLine::Done]);
    }

    #[test]
    fn finish_on_a_phrase_of_no_words_clears_it_before_done() {
        let mut r = rig(0, Some("ru"));
        r.say(0.5, SECOND);
        r.lines.clear();
        r.noise.set(true);
        r.take(Frame::Finish);
        assert_eq!(r.lines, [DictationLine::Partial { text: String::new() }, DictationLine::Done]);
    }

    #[test]
    fn the_open_phrase_shows_as_sound_comes_through_the_loop() {
        let (sender, frames) = mpsc::channel();
        sender.send(Ok(Frame::Audio(vec![0.5; SECOND]))).unwrap();
        drop(sender);
        let mut r = rig(0, Some("ru"));
        let lines = &mut r.lines;
        run(&mut r.listener, &frames, &mut |l| lines.push(l));
        assert_eq!(r.partials(), [format!("слова {SECOND}")]);
    }

    /// What arrives a few bytes at a time, as a pipe gives it.
    struct Dripping(Vec<u8>);

    impl Read for Dripping {
        fn read(&mut self, into: &mut [u8]) -> std::io::Result<usize> {
            let n = self.0.len().min(3).min(into.len());
            into[..n].copy_from_slice(&self.0[..n]);
            self.0.drain(..n);
            Ok(n)
        }
    }

    #[test]
    fn frames_are_put_together_however_the_pipe_cuts_them() {
        let bytes = [Frame::Audio(vec![0.0; 5]), Frame::Finish].iter().flat_map(Frame::encode).collect();
        let (sender, frames) = mpsc::channel();
        read_frames(Dripping(bytes), &sender);
        drop(sender);
        assert_eq!(frames.iter().collect::<Vec<_>>(), [Ok(Frame::Audio(vec![0.0; 5])), Ok(Frame::Finish)]);
    }

    #[test]
    fn a_stream_out_of_step_ends_the_process_saying_why() {
        let mut bytes = Frame::Finish.encode();
        bytes.extend([9, 0, 0, 0, 0]);
        let (sender, frames) = mpsc::channel();
        read_frames(bytes.as_slice(), &sender);
        let mut r = rig(0, Some("ru"));
        let lines = &mut r.lines;
        assert_eq!(run(&mut r.listener, &frames, &mut |l| lines.push(l)), 1);
        assert_eq!(r.lines, [DictationLine::Done, DictationLine::Error { message: DictationError::UnknownFrame(9).to_string() }]);
    }

    #[test]
    fn stdin_ending_is_the_app_gone_after_what_it_sent() {
        let (sender, frames) = mpsc::channel();
        sender.send(Ok(Frame::Cancel)).unwrap();
        drop(sender);
        let mut r = rig(0, Some("ru"));
        let lines = &mut r.lines;
        assert_eq!(run(&mut r.listener, &frames, &mut |l| lines.push(l)), APP_GONE);
        assert_eq!(r.lines, [DictationLine::Done]);
    }

    #[test]
    fn it_takes_one_path_and_says_so_otherwise() {
        assert_eq!(main(&[]), 2);
        assert_eq!(main(&["a".into(), "b".into()]), 2);
    }

    fn models() -> std::path::PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR")).join("models").join("tinyasr")
    }

    /// `sound` heard in tenths of a second, as the microphone gives it. The
    /// session's clock is the sound's own time (TD-2), so the pieces need not be
    /// paced in real time for the re-decodes to land where they should.
    fn hear_all<L: Language, S: Streaming, F: FnMut(&str) -> Result<S, DictationError>>(listener: &mut Listener<L, S, F>, sound: &[f32], lines: &mut Vec<DictationLine>) {
        for piece in sound.chunks(SECOND / 10) {
            listener.take(Frame::Audio(piece.to_vec()), &mut |l| lines.push(l));
        }
    }

    /// A phrase, a pause and a phrase in a macOS voice.
    pub(crate) fn voice(label: &str) -> Vec<f32> {
        voice_saying(label, "Привет, это проверка голосового ввода. [[slnc 1000]] Сегодня хорошая погода.")
    }

    /// `text` said in a macOS voice, read as 16 kHz mono samples.
    fn voice_saying(label: &str, text: &str) -> Vec<f32> {
        let dir = std::env::temp_dir().join(format!("kibo-dictation-live-{label}-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let wav = dir.join("phrase.wav");
        let said = std::process::Command::new("say")
            .args(["-v", "Milena", "--data-format=LEI16@16000", "--file-format=WAVE", "-o"])
            .arg(&wav)
            .arg(text)
            .status()
            .unwrap();
        assert!(said.success());
        let samples = sherpa_onnx::Wave::read(wav.to_str().unwrap()).unwrap().samples().to_vec();
        let _ = std::fs::remove_dir_all(&dir);
        samples
    }

    fn phrases_of(lines: &[DictationLine]) -> Vec<&str> {
        lines.iter().filter_map(|l| if let DictationLine::Phrase { text } = l { Some(text.as_str()) } else { None }).collect()
    }

    /// Through tinyasr and tinylid: `cargo test dictation_live -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn dictation_live() {
        let loaded = tinyasr::load(&models()).expect("the models: bun scripts/fetch-meeting-models.ts");
        let terms = dictation_terms::terms();
        let mut listener = Listener::new(tinyasr::Lid(&loaded.lid), |lang| tinyasr::ear(&loaded.asr, lang, terms));
        let mut lines = Vec::new();
        hear_all(&mut listener, &voice("phrases"), &mut lines);
        listener.take(Frame::Finish, &mut |l| lines.push(l));
        lines.iter().for_each(|l| println!("{l:?}"));
        let phrases = phrases_of(&lines);
        assert_eq!(phrases.len(), 2, "cut at the pause: {phrases:?}");
        assert!(phrases[0].contains("проверка") && phrases[1].contains("погода"), "{phrases:?}");
        assert_eq!(lines.last(), Some(&DictationLine::Done));
    }

    /// However the sound comes in pieces, the phrases are the same.
    #[test]
    #[ignore]
    fn dictation_live_one_frame() {
        let loaded = tinyasr::load(&models()).expect("the models");
        let terms = dictation_terms::terms();
        let mut listener = Listener::new(tinyasr::Lid(&loaded.lid), |lang| tinyasr::ear(&loaded.asr, lang, terms));
        let mut lines = Vec::new();
        listener.take(Frame::Audio(voice("frame")), &mut |l| lines.push(l));
        listener.take(Frame::Finish, &mut |l| lines.push(l));
        let phrases = phrases_of(&lines);
        assert_eq!(phrases.len(), 2, "{phrases:?}");
        assert!(phrases[0].starts_with("Привет"), "{phrases:?}");
    }

    /// The tone that says "heard" plays as the key comes up, with the microphone
    /// on for a moment more: right after the words it must add none.
    #[test]
    #[ignore]
    fn dictation_live_stop_tone() {
        let tone: Vec<f32> = (0..SECOND / 10)
            .map(|i| {
                let at = i as f32 / (SECOND / 10) as f32;
                let phase = (990.0 - 165.0 * at) * i as f32 / SECOND as f32;
                (phase * std::f32::consts::TAU).sin() * 0.3
            })
            .collect();
        let sound = [voice("stop-tone"), tone].concat();
        let loaded = tinyasr::load(&models()).expect("the models");
        let terms = dictation_terms::terms();
        let mut listener = Listener::new(tinyasr::Lid(&loaded.lid), |lang| tinyasr::ear(&loaded.asr, lang, terms));
        let mut lines = Vec::new();
        hear_all(&mut listener, &sound, &mut lines);
        listener.take(Frame::Finish, &mut |l| lines.push(l));
        let phrases = phrases_of(&lines);
        eprintln!("{phrases:?}");
        assert_eq!(phrases.last().map(|p| p.trim_end_matches('.')), Some("Сегодня хорошая погода"), "{phrases:?}");
    }

    /// What was open when a dictation was thrown away is not in the next one.
    #[test]
    #[ignore]
    fn dictation_live_cancelled() {
        let sound = voice("cancelled");
        let loaded = tinyasr::load(&models()).expect("the models");
        let terms = dictation_terms::terms();
        let mut listener = Listener::new(tinyasr::Lid(&loaded.lid), |lang| tinyasr::ear(&loaded.asr, lang, terms));
        let mut lines = Vec::new();
        hear_all(&mut listener, &sound[..SECOND], &mut lines);
        listener.take(Frame::Cancel, &mut |l| lines.push(l));
        lines.clear();
        hear_all(&mut listener, &sound, &mut lines);
        listener.take(Frame::Finish, &mut |l| lines.push(l));
        let phrases = phrases_of(&lines);
        assert_eq!(phrases.len(), 2, "{phrases:?}");
        assert_eq!(phrases[0].matches("Привет").count(), 1, "{phrases:?}");
    }

    /// The sound that says "speak" opens no phrase, heard as it is played.
    #[test]
    #[ignore]
    fn dictation_live_tone() {
        let tone: Vec<f32> = (0..SECOND / 10).map(|i| (i as f32 * 880.0 * std::f32::consts::TAU / SECOND as f32).sin() * 0.5).collect();
        let sound = [tone, vec![0.0; 2 * SECOND]].concat();
        let loaded = tinyasr::load(&models()).expect("the models");
        let terms = dictation_terms::terms();
        let mut listener = Listener::new(tinyasr::Lid(&loaded.lid), |lang| tinyasr::ear(&loaded.asr, lang, terms));
        let mut lines = Vec::new();
        hear_all(&mut listener, &sound, &mut lines);
        listener.take(Frame::Finish, &mut |l| lines.push(l));
        assert_eq!(lines, [DictationLine::Done]);
    }

    /// The Russian IT anglicisms are spelled, not guessed (decision 9): the hot
    /// words reach the session and bias it toward the Russianized forms. Without
    /// them a borrowed term drifts to a look-alike Russian word (TD-0: «Kafka» →
    /// «Кавка»).
    #[test]
    #[ignore]
    fn dictation_live_terms() {
        let sound = voice_saying("terms", "Нужно пофиксить баг и задеплоить хотфикс на прод.");
        let loaded = tinyasr::load(&models()).expect("the models");
        let terms = dictation_terms::terms();
        let mut listener = Listener::new(tinyasr::Lid(&loaded.lid), |lang| tinyasr::ear(&loaded.asr, lang, terms));
        let mut lines = Vec::new();
        hear_all(&mut listener, &sound, &mut lines);
        listener.take(Frame::Finish, &mut |l| lines.push(l));
        let text = phrases_of(&lines).join(" ").to_lowercase();
        eprintln!("{text}");
        // The verb forms and «баг» are distinctly Russian and stay Cyrillic; a
        // bare noun like «прод» the en-ru-uk model may still render in Latin.
        assert!(text.contains("пофиксить") && text.contains("задеплоить") && text.contains("баг"), "the anglicisms spelled: {text}");
    }
}

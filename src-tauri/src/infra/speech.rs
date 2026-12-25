//! A recording into utterances: symphonia reads the sound, GigaAM v4 CTC (through
//! sherpa-onnx) recognizes it, campplus embeds the voice, and
//! `domain::pages::meeting` does the rest. Runs only inside the recognition process
//! (`meeting_sidecar`) — a native crash here must not take the window with it.

use std::fs::File;
use std::path::{Path, PathBuf};

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;

use sherpa_onnx::{
    FastClusteringConfig, LinearResampler, OfflineRecognizer, OfflineRecognizerConfig, OfflineSpeechDenoiser, OfflineSpeechDenoiserConfig,
    OfflineSpeakerDiarization, OfflineSpeakerDiarizationConfig, OfflineSpeakerSegmentationModelConfig,
    OfflineSpeakerSegmentationPyannoteModelConfig, SileroVadModelConfig, SpeakerEmbeddingExtractor, SpeakerEmbeddingExtractorConfig,
    VadModelConfig, VoiceActivityDetector,
};
use symphonia::core::codecs::audio::AudioDecoderOptions;
use symphonia::core::errors::Error as AudioError;
use symphonia::core::formats::probe::Hint;
use symphonia::core::formats::{FormatOptions, TrackType};
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;

use crate::domain::chat::dictation::{DictationError, PhraseDetector, PhraseRecognizer};
use crate::domain::pages::meeting::{self, MeetingError, Recognized, Segment, Sound, Stage, Word};
use crate::domain::pages::recording;
use crate::infra::app_dir;

const SAMPLE_RATE: u32 = recording::RATE;
/// The whole recording goes through GigaAM in windows this long, each starting
/// [`OVERLAP_SECONDS`] before the last one ends. Cutting it by speaker turns
/// instead tripled WER: short pieces lose context and the turn edges clip words.
const WINDOW_SECONDS: f32 = 24.0;
/// A word in the overlap belongs to the window it is further inside of: the cut
/// is the overlap's middle, so each side has 2 s of context past it.
const OVERLAP_SECONDS: f32 = 4.0;
/// More is slower on an M4: the rest are efficiency cores (docs/36).
const MAX_THREADS: usize = 4;
/// How far DPDFNet may take the noise down. Unlimited, its artifacts cost
/// GigaAM more words than the noise did: on loud renovation noise 37 % WER
/// against 23 % untouched; limited, 18 % — and on a quiet call no change (docs/36).
const DENOISE_LIMIT_DB: f32 = 12.0;
/// The microphone is denoised in pieces this long, on every thread at once,
/// each started [`DENOISE_PREROLL_SECONDS`] early so it begins warm.
const DENOISE_CHUNK_SECONDS: usize = 60;
const DENOISE_PREROLL_SECONDS: usize = 1;

/// GigaAM v4 CTC with punctuation, the voice model, the denoiser — the files
/// `scripts/fetch-meeting-models.ts` puts in `models/meeting/`.
pub const MODEL_FILES: [&str; 4] = ["gigaam.int8.onnx", "tokens.txt", "campplus.onnx", "dpdfnet2.onnx"];

/// The segmentation that says when each voice speaks, beside the models above.
/// Without it the voices are grouped by their embeddings alone
/// ([`meeting::spectral`]) — the app works, it just confuses short replies.
pub const DIARIZATION_MODEL: &str = "pyannote_segmentation.onnx";

/// How unlike two voices have to sound to be two people, for campplus: on
/// 20 minutes of one real call 0.5 found 41 voices, 0.9 five — as many as the
/// words found — and 1.1 one, so 0.9 sits on a cliff. One recording's number:
/// past it the threshold is tuned per meeting, or the count passed instead when
/// it is known (a call has two sides, not two people).
const DIARIZATION_THRESHOLD: f32 = 0.9;

/// The bundled models, or the source tree's in a dev build. A release has
/// only its bundle: a path on the machine that built it is no one's here, and
/// a bundle without the models says so rather than finding them elsewhere.
pub fn models_dir(resource_dir: Option<&Path>) -> PathBuf {
    let bundled = resource_dir.map(|dir| dir.join("models").join("meeting"));
    #[cfg(debug_assertions)]
    let bundled = bundled.filter(|dir| has_models(dir)).or_else(|| Some(Path::new(env!("CARGO_MANIFEST_DIR")).join("models").join("meeting")));
    bundled.unwrap_or_default()
}

pub fn has_models(dir: &Path) -> bool {
    MODEL_FILES.iter().all(|f| dir.join(f).is_file())
}

/// What dictation loads of them: GigaAM, and Silero to find the phrases.
/// A list of its own, or a build older than Silero would lose Meeting notes.
pub const DICTATION_FILES: [&str; 3] = [MODEL_FILES[0], MODEL_FILES[1], "silero_vad.onnx"];
/// A pause this long ends a phrase (`docs/52-voice-input.md`, decision 3).
const PHRASE_PAUSE_SECONDS: f32 = 0.6;
/// Past this Silero takes any short pause for the end. It does not cut speech
/// with no dip in it: `dictation_sidecar` does that, a little later.
const LONGEST_PHRASE_SECONDS: f32 = 20.0;
/// Shorter sound opens no phrase: the tone that says "speak" is shorter.
const SHORTEST_SPEECH_SECONDS: f32 = 0.25;
/// Silero's window, in samples.
const VAD_WINDOW: i32 = 512;
/// The sound of an open phrase Silero can hold, in seconds: past what is ever open.
const VAD_BUFFER_SECONDS: f32 = 60.0;

/// GigaAM over one phrase at a time.
pub struct Phrases(OfflineRecognizer);

impl PhraseRecognizer for Phrases {
    fn recognize(&self, samples: &[f32]) -> String {
        // A few samples abort the process inside onnxruntime.
        if samples.len() < VAD_WINDOW as usize {
            return String::new();
        }
        let stream = self.0.create_stream();
        stream.accept_waveform(SAMPLE_RATE as i32, samples);
        self.0.decode(&stream);
        stream.get_result().map(|r| r.text).unwrap_or_default()
    }
}

/// Silero VAD.
pub struct Silero(VoiceActivityDetector);

impl PhraseDetector for Silero {
    /// A window at a time: a call decides once, whatever its length, so
    /// sound given in larger pieces loses the starts of phrases and glues them.
    /// The short piece at the end is not lost: sherpa keeps it for the next call.
    fn accept(&self, samples: &[f32]) {
        samples.chunks(VAD_WINDOW as usize).for_each(|window| self.0.accept_waveform(window));
    }

    fn speaking(&self) -> bool {
        self.0.detected()
    }

    fn next_phrase(&self) -> Option<Vec<f32>> {
        let phrase = self.0.front()?.samples().to_vec();
        self.0.pop();
        Some(phrase)
    }

    fn flush(&self) {
        self.0.flush();
    }

    fn reset(&self) {
        self.0.reset();
    }
}

/// Dictation's two models, from `models`.
pub fn dictation_models(models: &Path) -> Result<(Phrases, Silero), DictationError> {
    if !DICTATION_FILES.iter().all(|f| models.join(f).is_file()) {
        return Err(DictationError::ModelsMissing);
    }
    let recognizer = recognizer(models, threads()).map_err(|_| DictationError::ModelFailed("speech"))?;
    let config = VadModelConfig {
        silero_vad: SileroVadModelConfig {
            model: path(models, DICTATION_FILES[2]),
            threshold: 0.5,
            min_silence_duration: PHRASE_PAUSE_SECONDS,
            min_speech_duration: SHORTEST_SPEECH_SECONDS,
            window_size: VAD_WINDOW,
            max_speech_duration: LONGEST_PHRASE_SECONDS,
        },
        sample_rate: SAMPLE_RATE as i32,
        num_threads: 1,
        ..Default::default()
    };
    let detector = VoiceActivityDetector::create(&config, VAD_BUFFER_SECONDS).ok_or(DictationError::ModelFailed("voice activity"))?;
    Ok((Phrases(recognizer), Silero(detector)))
}

fn threads() -> i32 {
    std::thread::available_parallelism().map_or(1, |n| n.get()).min(MAX_THREADS) as i32
}

/// Every utterance of `audio`, speakers numbered by who spoke first, and their
/// voices. The sound the models heard is written to `keep` — the meeting's own
/// copy, so the original file is not needed after. A [`Sound::Call`] has its
/// microphone denoised when asked before the two sides are put together, and
/// is recognized as one sound like any other; then what was said into the
/// microphone is one speaker, and only the call's side is told apart by voice,
/// from its own track.
pub fn recognize(audio: &Path, models: &Path, keep: &Path, sound: Sound, progress: &mut dyn FnMut(Stage, usize, usize)) -> Result<Recognized, MeetingError> {
    if !has_models(models) {
        return Err(MeetingError::ModelsMissing);
    }
    let threads = threads();
    progress(Stage::Decode, 0, 1);
    let (tracks, rate) = decode_tracks(audio, sound != Sound::Import)?;
    let tracks = tracks.into_iter().map(|t| to_16k(t, rate)).collect::<Result<Vec<_>, _>>()?;
    let tracks = heard(tracks, sound, |mic| denoise(models, mic, threads as usize))?;
    let samples = mixed(&tracks);
    app_dir::write_private(keep, &wav(&samples)?).map_err(MeetingError::Store)?;
    progress(Stage::Decode, 1, 1);

    let words = transcribe(&recognizer(models, threads)?, &samples, progress);
    let extractor = SpeakerEmbeddingExtractor::create(&SpeakerEmbeddingExtractorConfig { model: path(models, MODEL_FILES[2]), num_threads: threads, ..Default::default() })
        .ok_or(MeetingError::ModelFailed("voice"))?;
    let (utterances, voices) = match tracks.as_slice() {
        [mic, call] if sound != Sound::Import => {
            let here = meeting::said_here(&words, mic, call, SAMPLE_RATE);
            let side = |yours: bool| meeting::windows_over(&words.iter().zip(&here).filter(|(_, h)| **h == yours).map(|(w, _)| w.clone()).collect::<Vec<_>>());
            let (yours, theirs) = (side(true), side(false));
            let (before, total) = (yours.len(), yours.len() + theirs.len());
            let (_, own) = embed(&extractor, mic, yours, (0, total), progress);
            let (windows, heard) = embed(&extractor, call, theirs, (before, total), progress);
            let labels = labels_by_diarization(models, call, &windows, threads).unwrap_or_else(|| meeting::spectral(&heard));
            // Yours one voice, speaker 0; none when nothing was said here — no speaker then.
            let mut voices = meeting::centroids(&own, &vec![0; own.len()]);
            voices.resize(1, Vec::new());
            voices.extend(meeting::centroids(&heard, &labels));
            (meeting::call_utterances(&words, &here, &segments_of(windows, labels)), voices)
        }
        _ => {
            let windows = meeting::windows_over(&words);
            let total = windows.len();
            let (windows, embeddings) = embed(&extractor, &samples, windows, (0, total), progress);
            let labels = voices_told_apart(labels_by_diarization(models, &samples, &windows, threads))
                .unwrap_or_else(|| meeting::spectral(&embeddings));
            let voices = meeting::centroids(&embeddings, &labels);
            (meeting::utterances(&words, &segments_of(windows, labels)), voices)
        }
    };
    let (utterances, voices) = meeting::by_first_word(utterances, voices);
    Ok(Recognized { utterances, seconds: samples.len() as f32 / SAMPLE_RATE as f32, voices })
}

/// The whole file as mono f32 at its own rate — what the tests read back.
#[cfg(test)]
pub(crate) fn decode(path: &Path) -> Result<(Vec<f32>, u32), MeetingError> {
    let (mut tracks, rate) = decode_tracks(path, false)?;
    Ok((tracks.swap_remove(0), rate))
}

/// The whole file at its own rate: each channel on its own when `split`, else
/// one, their mean.
fn decode_tracks(path: &Path, split: bool) -> Result<(Vec<Vec<f32>>, u32), MeetingError> {
    let unreadable = |e: String| MeetingError::Unreadable(e);
    let file = File::open(path).map_err(|e| unreadable(format!("{}: {e}", path.display())))?;
    let mss = MediaSourceStream::new(Box::new(file), Default::default());
    let mut hint = Hint::new();
    if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
        hint.with_extension(ext);
    }
    let mut format = symphonia::default::get_probe()
        .probe(&hint, mss, FormatOptions::default(), MetadataOptions::default())
        .map_err(|e| unreadable(e.to_string()))?;
    let track = format.default_track(TrackType::Audio).ok_or_else(|| unreadable("no audio track".into()))?;
    let params = track.codec_params.as_ref().and_then(|p| p.audio()).ok_or_else(|| unreadable("no audio parameters".into()))?;
    let mut decoder = symphonia::default::get_codecs()
        .make_audio_decoder(params, &AudioDecoderOptions::default())
        .map_err(|e| unreadable(format!("no decoder for this codec: {e}")))?;
    let track_id = track.id;

    let mut tracks: Vec<Vec<f32>> = vec![Vec::new()];
    let mut interleaved: Vec<f32> = Vec::new();
    let mut rate = 0;
    let mut damaged = None;
    loop {
        let packet = match format.next_packet() {
            Ok(Some(packet)) => packet,
            Ok(None) => break,
            // A recording cut off mid-write — the recorder crashed, the disk filled —
            // is still the part that was written.
            Err(AudioError::IoError(e)) if e.kind() == std::io::ErrorKind::UnexpectedEof => break,
            Err(e) => return Err(unreadable(e.to_string())),
        };
        if packet.track_id != track_id {
            continue;
        }
        let buf = match decoder.decode(&packet) {
            Ok(buf) => buf,
            // A damaged packet costs its few milliseconds, not the recording. If every
            // packet fails, the last reason is what is reported.
            Err(e) => {
                damaged = Some(e);
                continue;
            }
        };
        rate = buf.spec().rate();
        let channels = buf.spec().channels().count().max(1);
        interleaved.resize(buf.samples_interleaved(), 0.0);
        buf.copy_to_slice_interleaved(&mut interleaved);
        if split {
            tracks.resize_with(tracks.len().max(channels), Vec::new);
            for frame in interleaved.chunks(channels) {
                frame.iter().zip(tracks.iter_mut()).for_each(|(s, track)| track.push(*s));
            }
        } else {
            tracks[0].extend(recording::mono(&interleaved, channels));
        }
    }
    match (tracks[0].is_empty(), damaged) {
        (true, Some(e)) => Err(unreadable(e.to_string())),
        (true, None) => Err(MeetingError::Silent),
        (false, _) => Ok((tracks, rate)),
    }
}

/// The tracks as the models hear them: the microphone's — a recording's first
/// of two — through `denoise` first when the sound asks for it.
fn heard(
    mut tracks: Vec<Vec<f32>>,
    sound: Sound,
    denoise: impl FnOnce(&[f32]) -> Result<Vec<f32>, MeetingError>,
) -> Result<Vec<Vec<f32>>, MeetingError> {
    if sound == (Sound::Call { denoise_mic: true }) && tracks.len() == recording::CHANNELS as usize {
        tracks[0] = denoise(&tracks[0])?;
    }
    Ok(tracks)
}

/// The tracks as one: their mean, the longest's length. One track is itself.
// ponytail: a call's two sides are copied into a third, ~230 MB an hour of f32; mixed
// in place into the longer if memory is ever short.
fn mixed(tracks: &[Vec<f32>]) -> Vec<f32> {
    if let [one] = tracks {
        return one.clone();
    }
    let len = tracks.iter().map(Vec::len).max().unwrap_or(0);
    let n = tracks.len().max(1) as f32;
    (0..len).map(|i| tracks.iter().map(|t| t.get(i).copied().unwrap_or(0.0)).sum::<f32>() / n).collect()
}

/// `mic` at 16 kHz with its noise taken down by DPDFNet-2, as far as
/// [`DENOISE_LIMIT_DB`]; the same length.
fn denoise(models: &Path, mic: &[f32], threads: usize) -> Result<Vec<f32>, MeetingError> {
    let mut config = OfflineSpeechDenoiserConfig::default();
    config.model.dpdfnet.model = path(models, MODEL_FILES[3]);
    config.model.dpdfnet.attenuation_limit_db = DENOISE_LIMIT_DB;
    config.model.num_threads = 1;
    let rate = SAMPLE_RATE as usize;
    in_chunks(
        mic,
        (DENOISE_CHUNK_SECONDS * rate, DENOISE_PREROLL_SECONDS * rate),
        threads,
        || OfflineSpeechDenoiser::create(&config),
        |denoiser, piece| denoiser.run(piece, SAMPLE_RATE as i32).samples,
    )
    .ok_or(MeetingError::ModelFailed("denoiser"))
}

/// `samples` through `run` a `chunk` at a time, each begun `preroll` early and
/// that part dropped, on `threads` workers with one `make()` each; the pieces
/// back in order, as long as `samples` — a piece that came back short is
/// silence past its end. `None` if a worker could not `make` its own.
fn in_chunks<W>(
    samples: &[f32],
    (chunk, preroll): (usize, usize),
    threads: usize,
    make: impl Fn() -> Option<W> + Sync,
    run: impl Fn(&W, &[f32]) -> Vec<f32> + Sync,
) -> Option<Vec<f32>> {
    let starts: Vec<usize> = (0..samples.len()).step_by(chunk.max(1)).collect();
    let pieces: Mutex<Vec<Option<Vec<f32>>>> = Mutex::new(vec![None; starts.len()]);
    let next = AtomicUsize::new(0);
    let made = std::thread::scope(|scope| {
        let workers: Vec<_> = (0..threads.clamp(1, starts.len().max(1)))
            .map(|_| {
                scope.spawn(|| {
                    let worker = make()?;
                    while let Some(&start) = starts.get(next.fetch_add(1, Ordering::Relaxed)) {
                        let (from, end) = (start.saturating_sub(preroll), (start + chunk).min(samples.len()));
                        let out = run(&worker, &samples[from..end]);
                        let mut own: Vec<f32> = out.get(start - from..).unwrap_or_default().iter().copied().take(end - start).collect();
                        own.resize(end - start, 0.0);
                        pieces.lock().unwrap_or_else(|e| e.into_inner())[start / chunk.max(1)] = Some(own);
                    }
                    Some(())
                })
            })
            .collect();
        workers.into_iter().all(|w| w.join().ok().flatten().is_some())
    });
    made.then(|| pieces.into_inner().unwrap_or_else(|e| e.into_inner()).into_iter().flatten().flatten().collect())
}

/// `samples` at 16 kHz; already there, the same ones, not a copy of an hour.
fn to_16k(samples: Vec<f32>, rate: u32) -> Result<Vec<f32>, MeetingError> {
    if rate == SAMPLE_RATE {
        return Ok(samples);
    }
    let resampler = LinearResampler::create(rate as i32, SAMPLE_RATE as i32).ok_or(MeetingError::ModelFailed("resampler"))?;
    Ok(resampler.resample(&samples, true))
}

/// 16 kHz mono 16-bit PCM WAV: 32 KB a second, 115 MB an hour.
fn wav(samples: &[f32]) -> Result<Vec<u8>, MeetingError> {
    let data = u32::try_from(samples.len() * 2)
        .ok()
        .filter(|data| *data <= recording::max_data_bytes(1))
        .ok_or_else(|| MeetingError::Unreadable("longer than a WAV file holds".into()))?;
    let mut out = Vec::with_capacity(44 + data as usize);
    out.extend_from_slice(&recording::wav_header(1, data));
    for s in samples {
        // Past ±1 is clipped: `as` saturates.
        out.extend_from_slice(&((s * i16::MAX as f32) as i16).to_le_bytes());
    }
    Ok(out)
}

fn path(dir: &Path, name: &str) -> Option<String> {
    Some(dir.join(name).to_string_lossy().into_owned())
}

fn recognizer_config(models: &Path, threads: i32) -> OfflineRecognizerConfig {
    let mut config = OfflineRecognizerConfig::default();
    config.model_config.nemo_ctc.model = path(models, MODEL_FILES[0]);
    config.model_config.tokens = path(models, MODEL_FILES[1]);
    config.model_config.model_type = Some("nemo_ctc".into());
    config.model_config.num_threads = threads;
    config
}

fn recognizer(models: &Path, threads: i32) -> Result<OfflineRecognizer, MeetingError> {
    OfflineRecognizer::create(&recognizer_config(models, threads)).ok_or(MeetingError::ModelFailed("speech"))
}

/// Every word of the recording, in order, with where it is.
fn transcribe(recognizer: &OfflineRecognizer, samples: &[f32], progress: &mut dyn FnMut(Stage, usize, usize)) -> Vec<Word> {
    let window = (WINDOW_SECONDS * SAMPLE_RATE as f32) as usize;
    let hop = ((WINDOW_SECONDS - OVERLAP_SECONDS) * SAMPLE_RATE as f32) as usize;
    let windows = if samples.len() <= window { 1 } else { (samples.len() - window).div_ceil(hop) + 1 };
    let mut words = Vec::new();
    let mut kept_from = f32::NEG_INFINITY;
    for i in 0..windows {
        progress(Stage::Speech, i, windows);
        let from = i * hop;
        let to = (from + window).min(samples.len());
        let offset = from as f32 / SAMPLE_RATE as f32;
        let cut = if i + 1 == windows { f32::INFINITY } else { offset + WINDOW_SECONDS - OVERLAP_SECONDS / 2.0 };
        let stream = recognizer.create_stream();
        stream.accept_waveform(SAMPLE_RATE as i32, &samples[from..to]);
        recognizer.decode(&stream);
        let Some(result) = stream.get_result() else { continue };
        let found = result.timestamps.as_ref().map(|times| meeting::words_of(&result.tokens, times, result.durations.as_deref(), offset));
        words.extend(own_words(found, &result.text, (offset, to as f32 / SAMPLE_RATE as f32), kept_from, cut));
        kept_from = cut;
    }
    progress(Stage::Speech, windows, windows);
    words
}

/// The words of a window that are its own: starting where the last window's
/// ended and before this one's `cut`. Without timestamps the window is one
/// "word", its speaker the window's, from where the last one's ended.
fn own_words(found: Option<Vec<Word>>, text: &str, (from, to): (f32, f32), kept_from: f32, cut: f32) -> Vec<Word> {
    let found = found.unwrap_or_else(|| vec![Word { start: from.max(kept_from), end: to, text: text.trim().into() }]);
    found.into_iter().filter(|w| w.start >= kept_from && w.start < cut && !w.text.is_empty()).collect()
}

/// One voice embedding for each of `windows` of `samples` long enough to
/// have one, and the windows that did; progress told as `done` of `total`
/// from `before`, the last of them once all are — when every window is, the
/// page says the voices are being grouped, which tells nothing as it runs.
fn embed(
    extractor: &SpeakerEmbeddingExtractor,
    samples: &[f32],
    windows: Vec<(f32, f32)>,
    (before, total): (usize, usize),
    progress: &mut dyn FnMut(Stage, usize, usize),
) -> (Vec<(f32, f32)>, Vec<Vec<f32>>) {
    // An hour is thousands of windows: told a hundredth at a time, not each.
    let step = (total / 100).max(1);
    let mut kept = Vec::new();
    let mut embeddings = Vec::new();
    let count = windows.len();
    for (i, (start, end)) in windows.into_iter().enumerate() {
        if (before + i) % step == 0 {
            progress(Stage::Speakers, before + i, total);
        }
        let from = (start * SAMPLE_RATE as f32) as usize;
        let to = ((end * SAMPLE_RATE as f32) as usize).min(samples.len());
        let Some(stream) = extractor.create_stream() else { continue };
        stream.accept_waveform(SAMPLE_RATE as i32, &samples[from.min(to)..to]);
        stream.input_finished();
        if !extractor.is_ready(&stream) {
            continue;
        }
        if let Some(e) = extractor.compute(&stream) {
            kept.push((start, end));
            embeddings.push(e);
        }
    }
    progress(Stage::Speakers, before + count, total);
    (kept, embeddings)
}

fn segments_of(windows: Vec<(f32, f32)>, labels: Vec<usize>) -> Vec<Segment> {
    windows.into_iter().zip(labels).map(|((start, end), speaker)| Segment { start, end, speaker }).collect()
}

/// The voices as pyannote's segmentation and campplus hear them, over the same
/// windows the words were cut into: the segmentation says when each voice
/// speaks, campplus and sherpa's clustering say which of them are one person.
/// `None` — the segmentation model is not bundled, or it will not load — leaves
/// [`meeting::spectral`] to cluster the windows by their embeddings alone.
fn labels_by_diarization(models: &Path, samples: &[f32], windows: &[(f32, f32)], threads: i32) -> Option<Vec<usize>> {
    let model = diarization_model(models)?;
    // Under a second there is nothing to hear twice, and sherpa aborts on it.
    if samples.len() < SAMPLE_RATE as usize {
        return None;
    }
    let config = OfflineSpeakerDiarizationConfig {
        segmentation: OfflineSpeakerSegmentationModelConfig {
            pyannote: OfflineSpeakerSegmentationPyannoteModelConfig { model: Some(model.to_string_lossy().into_owned()), ..Default::default() },
            num_threads: threads,
            ..Default::default()
        },
        embedding: SpeakerEmbeddingExtractorConfig { model: path(models, MODEL_FILES[2]), num_threads: threads, ..Default::default() },
        clustering: FastClusteringConfig { threshold: DIARIZATION_THRESHOLD, ..Default::default() },
        min_duration_on: 0.3,
        min_duration_off: 0.5,
    };
    let diarizer = OfflineSpeakerDiarization::create(&config)?;
    if diarizer.sample_rate() != SAMPLE_RATE as i32 {
        return None;
    }
    let result = diarizer.process(samples)?;
    let segments: Vec<(f32, f32, usize)> = result
        .sort_by_start_time()
        .iter()
        .map(|s| (s.start, s.end, usize::try_from(s.speaker).unwrap_or(0)))
        .collect();
    Some(meeting::labels_over(windows, &segments))
}

/// A diarization that heard one voice where a meeting cannot have one is a
/// threshold that fell over the cliff `DIARIZATION_THRESHOLD` sits on, so the
/// words' clustering answers instead (`None`). One person is no sign of trouble
/// on a call: its second track is regularly one other voice.
fn voices_told_apart(labels: Option<Vec<usize>>) -> Option<Vec<usize>> {
    let labels = labels?;
    labels.iter().any(|&label| label > 0).then_some(labels)
}

/// The segmentation model, when the bundle carries it: a build without it
/// groups the voices by their embeddings, which `domain::pages::meeting` does. Its
/// absence is answered here, before sherpa is asked to load a file that is
/// not there.
fn diarization_model(models: &Path) -> Option<PathBuf> {
    let model = models.join(DIARIZATION_MODEL);
    model.is_file().then_some(model)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Without the segmentation model meeting notes still tell voices apart —
    /// by the words' embeddings, as they did before it existed.
    #[test]
    fn without_the_segmentation_model_the_domain_clusters_the_voices() {
        let dir = crate::testing::temp_dir("speech-no-segmentation");
        std::fs::create_dir_all(&dir).unwrap();
        MODEL_FILES.iter().for_each(|f| std::fs::write(dir.join(f), "").unwrap());
        let windows = vec![(0.0, 1.0), (1.0, 2.0), (2.0, 3.0)];
        let samples = vec![0.0; SAMPLE_RATE as usize];
        assert_eq!(labels_by_diarization(&dir, &samples, &windows, 1), None, "the words' clustering takes it");
    }

    /// The names the fetch script puts in the bundle, pinned: a rename on one
    /// side without the other is a build that finds no models.
    #[test]
    fn the_bundle_names_are_what_the_fetch_script_puts() {
        assert_eq!(MODEL_FILES, ["gigaam.int8.onnx", "tokens.txt", "campplus.onnx", "dpdfnet2.onnx"]);
        assert_eq!(DICTATION_FILES, ["gigaam.int8.onnx", "tokens.txt", "silero_vad.onnx"]);
    }

    /// Every file counts: a bundle missing one is not a bundle, or a release
    /// would look for the rest on the machine that built it.
    #[test]
    fn a_bundle_missing_a_file_is_not_a_bundle() {
        let dir = crate::testing::temp_dir("speech-partial");
        std::fs::create_dir_all(&dir).unwrap();
        MODEL_FILES[..MODEL_FILES.len() - 1].iter().for_each(|f| std::fs::write(dir.join(f), "").unwrap());
        assert!(!has_models(&dir));
    }

    #[test]
    fn the_recognizer_reads_gigaam_ctc_from_the_bundle() {
        let dir = Path::new("models");
        let config = recognizer_config(dir, 2);
        assert_eq!(config.model_config.nemo_ctc.model, path(dir, "gigaam.int8.onnx"));
        assert_eq!(config.model_config.tokens, path(dir, "tokens.txt"));
        assert_eq!(config.model_config.model_type.as_deref(), Some("nemo_ctc"));
        assert_eq!(config.model_config.num_threads, 2);
    }

    #[test]
    fn the_segmentation_model_is_read_from_the_bundle_when_it_is_there() {
        let dir = crate::testing::temp_dir("speech-diarization-model");
        std::fs::create_dir_all(&dir).unwrap();
        assert_eq!(diarization_model(&dir), None, "a bundle without it has no diarization");
        std::fs::write(dir.join(DIARIZATION_MODEL), "").unwrap();
        assert_eq!(diarization_model(&dir), Some(dir.join(DIARIZATION_MODEL)));
    }

    /// A meeting is not a monologue: one voice there means the threshold fell
    /// over, and the words cluster the voices as they did before.
    #[test]
    fn a_recording_of_a_room_with_one_voice_is_clustered_by_the_words() {
        assert_eq!(voices_told_apart(Some(vec![0, 0, 0])), None);
        assert_eq!(voices_told_apart(None), None, "no diarization stays none");
    }

    #[test]
    fn voices_the_diarization_did_hear_are_kept() {
        assert_eq!(voices_told_apart(Some(vec![0, 1, 1, 0])), Some(vec![0, 1, 1, 0]));
    }

    #[test]
    fn the_bundle_is_where_the_models_are_and_only_a_dev_build_looks_further() {
        let bundle = crate::testing::temp_dir("speech-bundle");
        let models = bundle.join("models").join("meeting");
        std::fs::create_dir_all(&models).unwrap();
        MODEL_FILES.iter().for_each(|f| std::fs::write(models.join(f), "").unwrap());
        assert_eq!(models_dir(Some(&bundle)), models, "the bundle's, when it has them");
        let empty = crate::testing::temp_dir("speech-bundle-empty");
        let source = Path::new(env!("CARGO_MANIFEST_DIR")).join("models").join("meeting");
        let fallback = if cfg!(debug_assertions) { source } else { empty.join("models").join("meeting") };
        assert_eq!(models_dir(Some(&empty)), fallback);
    }

    #[test]
    fn each_window_keeps_its_own_words_with_or_without_timestamps() {
        let word = |start: f32, text: &str| Word { start, end: start + 0.5, text: text.into() };
        // The second window, 20–40 s: the first kept up to 22 s, this one to 42 s.
        let timed = own_words(Some(vec![word(21.0, "уже"), word(30.0, "своё"), word(43.0, "дальше")]), "", (20.0, 44.0), 22.0, 42.0);
        assert_eq!(timed, [word(30.0, "своё")]);
        let untimed = own_words(None, " всё окно ", (20.0, 44.0), 22.0, 42.0);
        assert_eq!(untimed, [Word { start: 22.0, end: 44.0, text: "всё окно".into() }], "not dropped for starting in the overlap");
        assert_eq!(own_words(None, "", (20.0, 44.0), 22.0, 42.0), []);
        assert_eq!(own_words(None, "начало", (0.0, 24.0), f32::NEG_INFINITY, 22.0)[0].start, 0.0);
    }

    #[test]
    fn a_track_in_pieces_comes_back_whole_and_in_order() {
        let samples: Vec<f32> = (0..1000).map(|i| i as f32).collect();
        // Each piece marked by its worker's run: what is kept is the piece's own part.
        let doubled = in_chunks(&samples, (300, 50), 3, || Some(()), |_, piece| piece.iter().map(|s| s * 2.0).collect()).unwrap();
        assert_eq!(doubled, samples.iter().map(|s| s * 2.0).collect::<Vec<_>>(), "the preroll is dropped, nothing doubled or lost");

        // A piece begun early starts at its preroll: what `run` saw first is that.
        let firsts = Mutex::new(Vec::new());
        in_chunks(&samples, (300, 50), 2, || Some(()), |_, piece| {
            firsts.lock().unwrap().push((piece[0], piece.len()));
            piece.to_vec()
        })
        .unwrap();
        let mut firsts = firsts.into_inner().unwrap();
        firsts.sort_by(|a, b| a.0.total_cmp(&b.0));
        assert_eq!(firsts, [(0.0, 300), (250.0, 350), (550.0, 350), (850.0, 150)]);

        let short = in_chunks(&samples, (300, 0), 2, || Some(()), |_, piece| piece[..piece.len() / 2].to_vec()).unwrap();
        assert_eq!(short.len(), 1000, "a piece back short is silence past its end");
        assert_eq!((short[149], short[150], short[300]), (149.0, 0.0, 300.0));
        assert!(in_chunks(&samples, (300, 0), 2, || None::<()>, |_, p| p.to_vec()).is_none(), "no worker, no result");
        assert_eq!(in_chunks(&[], (300, 0), 4, || Some(()), |_, p| p.to_vec()), Some(vec![]));
    }

    #[test]
    fn a_recordings_channels_read_apart_and_put_together() {
        let path = crate::testing::temp_dir("speech-split").join("call.wav");
        let mut bytes = recording::wav_header(2, 4 * 3).to_vec();
        bytes.extend(recording::interleave(&[0.5, 0.25, 0.0], &[-0.5, 0.25, 1.0], 3));
        std::fs::write(&path, bytes).unwrap();
        let (tracks, rate) = decode_tracks(&path, true).unwrap();
        let near = |a: &[f32], b: &[f32]| a.len() == b.len() && a.iter().zip(b).all(|(x, y)| (x - y).abs() < 1e-3);
        assert_eq!((tracks.len(), rate), (2, SAMPLE_RATE));
        assert!(near(&tracks[0], &[0.5, 0.25, 0.0]) && near(&tracks[1], &[-0.5, 0.25, 1.0]), "{tracks:?}");
        let (one, _) = decode_tracks(&path, false).unwrap();
        assert!(one.len() == 1 && near(&one[0], &[0.0, 0.25, 0.5]), "{one:?}");
        assert!(near(&mixed(&tracks), &one[0]), "put together as unsplit");
        assert_eq!(mixed(&[vec![1.0, 1.0], vec![0.0]]), [0.5, 0.5], "the shorter is silence past its end");

        let louder = |mic: &[f32]| Ok(mic.iter().map(|s| s * 3.0).collect());
        let denoised = Sound::Call { denoise_mic: true };
        let two = || vec![vec![0.2], vec![0.4]];
        assert_eq!(heard(two(), denoised, louder).unwrap(), [[0.6f32], [0.4]], "the microphone, and only it, goes through");
        assert_eq!(heard(two(), Sound::Call { denoise_mic: false }, louder).unwrap(), two(), "not asked: as it is");
        assert_eq!(heard(two(), Sound::Import, louder).unwrap(), two(), "an import is not ours");
        assert_eq!(heard(vec![vec![0.2]], denoised, louder).unwrap(), [[0.2]], "one track is no recording of ours");
        assert!(heard(two(), denoised, |_| Err(MeetingError::ModelFailed("denoiser"))).is_err());
    }

    /// The bundled denoiser on speech under noise: `cargo test denoise_live -- --ignored`.
    /// A tone stands in for a voice, white noise for the room; with the model's
    /// files in `models/meeting/` (`bun scripts/fetch-meeting-models.ts`).
    #[test]
    #[ignore]
    fn denoise_live() {
        let models = Path::new(env!("CARGO_MANIFEST_DIR")).join("models").join("meeting");
        let seconds = 130; // three pieces, one short
        let mut seed = 1u32;
        let mut noise = || {
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            (seed >> 8) as f32 / (1 << 24) as f32 - 0.5
        };
        let noisy: Vec<f32> = (0..seconds * SAMPLE_RATE as usize).map(|i| 0.3 * (i as f32 / 16.0).sin() * ((i / 8000) % 2) as f32 + 0.2 * noise()).collect();
        let started = std::time::Instant::now();
        let clean = denoise(&models, &noisy, MAX_THREADS).unwrap();
        let rms = |s: &[f32]| (s.iter().map(|x| x * x).sum::<f32>() / s.len() as f32).sqrt();
        // The gaps between "words" — every other half second, the first one left
        // out while the model warms up: noise only, before and after.
        let gaps = |s: &[f32]| s.chunks(8000).step_by(2).skip(1).flatten().copied().collect::<Vec<_>>();
        eprintln!("{seconds} s in {:.1} s; noise in the gaps {:.4} → {:.4}", started.elapsed().as_secs_f32(), rms(&gaps(&noisy)), rms(&gaps(&clean)));
        assert_eq!(clean.len(), noisy.len());
        assert!(rms(&gaps(&clean)) < rms(&gaps(&noisy)) / 2.0, "the noise is taken down");
        assert!(rms(&gaps(&clean)) > rms(&gaps(&noisy)) / 8.0, "but not out: 12 dB is a quarter");
    }

    #[test]
    fn the_kept_copy_reads_back_as_the_sound_the_models_heard() {
        let samples: Vec<f32> = (0..SAMPLE_RATE).map(|i| (i as f32 / 20.0).sin() * 0.5).chain([2.0, -2.0]).collect();
        let path = crate::testing::temp_dir("speech-wav").join("audio.wav");
        let bytes = wav(&samples).unwrap();
        assert_eq!(bytes.len(), 44 + 2 * samples.len());
        // What symphonia does not read and a player may: 32000 bytes a second, 2 a frame.
        assert_eq!(bytes[28..34], [0x00, 0x7d, 0, 0, 2, 0]);
        std::fs::write(&path, bytes).unwrap();

        let (back, rate) = decode(&path).unwrap();
        assert_eq!((rate, back.len()), (SAMPLE_RATE, samples.len()));
        let worst = samples.iter().zip(&back).map(|(a, b)| (a.clamp(-1.0, 1.0) - b).abs()).fold(0.0, f32::max);
        assert!(worst < 1e-3, "{worst}");
    }
}

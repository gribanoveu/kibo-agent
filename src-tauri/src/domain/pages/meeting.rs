//! Meeting notes (`docs/36-meeting-notes-research.md`): a recording becomes
//! who said what when, and that becomes a summary.
//!
//! The rules live here: recognized tokens into words, words to speakers,
//! speakers found by spectral clustering of voice embeddings. The sound, the
//! models and the process they run in are `infra::speech::speech` and
//! `meeting_sidecar`.

use std::collections::BTreeMap;
use std::sync::Arc;

use nalgebra::{DMatrix, SymmetricEigen};
use serde::{Deserialize, Serialize};
use thiserror::Error;

use crate::domain::ui::ui_error::UiError;
use crate::domain::ui::ui_text::UiText;

use crate::domain::chat::chat_record;
use crate::domain::chat::compaction;
use crate::domain::chat::voices::{Speech, MIN_PHRASE_WORDS};

/// The first argument that makes the app's exe the recognition process.
pub const SIDECAR_FLAG: &str = "--meeting-sidecar";
/// After its paths: the recording is a call this app recorded ([`Sound::Call`]).
pub const CALL_FLAG: &str = "--call";
/// The same, its microphone denoised first.
pub const DENOISED_CALL_FLAG: &str = "--call-denoised";

/// What the recognition is given.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Sound {
    /// A file imported: whatever channels it has are one sound, its speakers
    /// told apart by voice alone.
    Import,
    /// A call this app recorded: its left channel the microphone, the right the
    /// call (`domain::pages::recording`). What is said into the microphone is yours;
    /// only the call's side is told apart by voice ([`said_here`]).
    Call { denoise_mic: bool },
}

impl Sound {
    /// The recognition process's argument for it.
    pub fn flag(self) -> Option<&'static str> {
        match self {
            Sound::Import => None,
            Sound::Call { denoise_mic: false } => Some(CALL_FLAG),
            Sound::Call { denoise_mic: true } => Some(DENOISED_CALL_FLAG),
        }
    }

    /// Back from the process's arguments after its paths.
    pub fn of_flags(flags: &[String]) -> Self {
        match flags.iter().find_map(|f| [CALL_FLAG, DENOISED_CALL_FLAG].into_iter().position(|known| known == f)) {
            Some(0) => Sound::Call { denoise_mic: false },
            Some(_) => Sound::Call { denoise_mic: true },
            None => Sound::Import,
        }
    }
}

/// How long a token lasts when the model gives only where it starts: one GigaAM
/// frame is 40 ms, a token rarely less than two.
const TOKEN_SECONDS: f32 = 0.08;
/// The same speaker again after a pause shorter than this is one utterance.
const JOIN_GAP_SECONDS: f32 = 1.5;
/// One speaker embedding per window this long, every [`EMBED_HOP_SECONDS`],
/// over where the words are; shorter speech gets one window of its own length.
const EMBED_WINDOW_SECONDS: f32 = 1.5;
const EMBED_HOP_SECONDS: f32 = 0.75;
/// The eigengap is looked for among this many speakers at most.
const MAX_SPEAKERS: usize = 10;
/// K-means tries this many starts beside the farthest rows, each moved along
/// the recording by [`KMEANS_STRIDE`] rows: a prime, so that no two repeat.
const KMEANS_STARTS: usize = 20;
const KMEANS_STRIDE: usize = 97;

#[derive(Debug, Clone, PartialEq)]
pub struct Word {
    pub start: f32,
    pub end: f32,
    pub text: String,
}

/// A stretch of the recording and whose voice it is.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Segment {
    pub start: f32,
    pub end: f32,
    pub speaker: usize,
}

/// One speaker's words with no long pause between them. Speakers are numbered
/// from 0 by who spoke first.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Utterance {
    pub speaker: usize,
    pub start: f32,
    pub end: f32,
    pub text: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Stage {
    Decode,
    Speech,
    Speakers,
    /// The notes of a long meeting's parts, before the notes of the whole.
    Notes,
}

/// A recording recognized.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Recognized {
    pub utterances: Vec<Utterance>,
    pub seconds: f32,
    /// Each speaker's mean voice embedding, unit length, by number — what
    /// `domain::chat::voices` knows a person again by. Kept only while it is on.
    #[serde(default)]
    pub voices: Vec<Vec<f32>>,
}

/// What the recognition process writes to stdout, one JSON object a line.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum SidecarLine {
    Progress { stage: Stage, done: usize, total: usize },
    Result(Recognized),
    Error { message: String },
}

#[derive(Debug, Error, PartialEq)]
pub enum MeetingError {
    #[error("this build has no speech models in it — run `bun scripts/fetch-meeting-models.ts` and build again")]
    ModelsMissing,
    #[error("this recording cannot be read: {0}")]
    Unreadable(String),
    #[error("the recording has no sound in it")]
    Silent,
    #[error("the {0} model did not load")]
    ModelFailed(&'static str),
    #[error("recognition failed: {0}")]
    Recognition(String),
    #[error("no speech was found in the recording")]
    NoSpeech,
    #[error("stopped")]
    Cancelled,
    #[error("a recording is already being processed — wait for it or stop it")]
    Busy,
    /// A job works on this meeting now: deleting it would leave the job
    /// writing into a meeting that is no more.
    #[error("this meeting is being worked on — wait for it or stop it")]
    InUse,
    /// Meeting notes were turned off while it ran: nothing is kept.
    #[error("meeting notes were turned off")]
    Off,
    #[error("no meeting {0}")]
    NotFound(String),
    #[error("meeting notes: {0}")]
    Store(String),
    /// Even the notes of a long meeting's parts do not fit one request.
    #[error("the meeting is about {tokens} tokens even in notes, more than the model's window takes ({limit}) — pick a model with a larger one")]
    TooLong { tokens: usize, limit: usize },
    #[error("the summary failed: {0}")]
    Summary(String),
    #[error("there is no speaker {0} in this meeting")]
    NoSpeaker(usize),
    #[error("a name is at most {0} characters")]
    NameTooLong(usize),
    #[error("a document's subject is 1 to {0} characters")]
    BadTopic(usize),
    /// The microphone or the output the call plays through.
    #[error("no {0} to record from")]
    NoDevice(&'static str),
    #[error("recording failed: {0}")]
    Device(String),
    #[error("a call is already being recorded")]
    AlreadyRecording,
    #[error("nothing is being recorded")]
    NotRecording,
    #[error("Allow Kibo to access the microphone in system settings to turn it on.")]
    MicAccess,
    #[error("Allow system audio capture before recording.")]
    CallAccess,
    #[error("this call is still being recorded — stop it first")]
    StillRecording,
    #[error("the recording stopped: one file holds no more")]
    RecordingFull,
    /// System Settings has no page for the access asked about: the OS has
    /// nothing to open.
    #[error("this system has no such setting")]
    NoSystemSetting,
}

impl UiText for MeetingError {
    fn code(&self) -> &'static str {
        match self {
            Self::ModelsMissing => "meeting.models_missing",
            Self::Unreadable(_) => "meeting.unreadable",
            Self::Silent => "meeting.silent",
            Self::ModelFailed(_) => "meeting.model_failed",
            Self::Recognition(_) => "meeting.recognition",
            Self::NoSpeech => "meeting.no_speech",
            Self::Cancelled => "meeting.cancelled",
            Self::Busy => "meeting.busy",
            Self::InUse => "meeting.in_use",
            Self::Off => "meeting.off",
            Self::NotFound(_) => "meeting.not_found",
            Self::Store(_) => "meeting.store",
            Self::TooLong { .. } => "meeting.too_long",
            Self::Summary(_) => "meeting.summary",
            Self::NoSpeaker(_) => "meeting.no_speaker",
            Self::NameTooLong(_) => "meeting.name_too_long",
            Self::BadTopic(_) => "meeting.bad_topic",
            Self::NoDevice(_) => "meeting.no_device",
            Self::Device(_) => "meeting.device",
            Self::AlreadyRecording => "meeting.already_recording",
            Self::MicAccess => "meeting.mic_access",
            Self::CallAccess => "meeting.call_access",
            Self::NotRecording => "meeting.not_recording",
            Self::StillRecording => "meeting.still_recording",
            Self::RecordingFull => "meeting.recording_full",
            Self::NoSystemSetting => "meeting.no_setting",
        }
    }

    fn params(&self) -> Vec<(&'static str, String)> {
        match self {
            Self::Unreadable(reason) => vec![("reason", reason.clone())],
            Self::ModelFailed(model) => vec![("model", (*model).to_string())],
            Self::Recognition(reason) | Self::Summary(reason) => vec![("reason", reason.clone())],
            Self::NotFound(id) => vec![("id", id.clone())],
            Self::Store(reason) | Self::Device(reason) => vec![("reason", reason.clone())],
            Self::TooLong { tokens, limit } => vec![("tokens", tokens.to_string()), ("limit", limit.to_string())],
            Self::NoSpeaker(speaker) => vec![("speaker", speaker.to_string())],
            Self::NameTooLong(max) | Self::BadTopic(max) => vec![("max", max.to_string())],
            Self::NoDevice(device) => vec![("device", (*device).to_string())],
            Self::ModelsMissing
            | Self::Silent
            | Self::NoSpeech
            | Self::Cancelled
            | Self::Busy
            | Self::InUse
            | Self::Off
            | Self::AlreadyRecording
            | Self::MicAccess
            | Self::CallAccess
            | Self::NotRecording
            | Self::StillRecording
            | Self::RecordingFull
            | Self::NoSystemSetting => Vec::new(),
        }
    }
}

#[cfg(test)]
impl MeetingError {
    /// One per variant — the catalog test checks each, `architecture.rs`
    /// holds the list complete.
    pub fn ui_samples() -> Vec<Self> {
        vec![
            Self::ModelsMissing,
            Self::Unreadable("not a WAV".into()),
            Self::Silent,
            Self::ModelFailed("GigaAM"),
            Self::Recognition("out of memory".into()),
            Self::NoSpeech,
            Self::Cancelled,
            Self::Busy,
            Self::InUse,
            Self::Off,
            Self::NotFound("m1".into()),
            Self::Store("disk full".into()),
            Self::TooLong { tokens: 900_000, limit: 64_000 },
            Self::Summary("the model refused".into()),
            Self::NoSpeaker(2),
            Self::NameTooLong(40),
            Self::BadTopic(120),
            Self::NoDevice("microphone"),
            Self::Device("the stream ended".into()),
            Self::AlreadyRecording,
            Self::MicAccess,
            Self::CallAccess,
            Self::NotRecording,
            Self::StillRecording,
            Self::RecordingFull,
            Self::NoSystemSetting,
        ]
    }
}

/// A recording made into notes. Its sound is kept beside it (`infra::speech::meeting_store`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Meeting {
    pub id: String,
    /// The recording's file name.
    pub name: String,
    /// A few words on what it was about, written with the notes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    /// The title is the user's: notes written again keep it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub title_by_user: bool,
    /// When it was recognized, RFC 3339.
    pub created: String,
    pub seconds: f32,
    pub utterances: Vec<Utterance>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    /// What the user called a speaker, by number. Two speakers given one name
    /// are one person the clustering split.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub names: BTreeMap<usize, String>,
    /// The speakers whose name the voice memory gave, not the user.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub guessed: Vec<usize>,
    /// What the notes found the meeting explained at length — worth a document of its own.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub topics: Vec<String>,
    /// The documents written from the meeting, one per subject, in the order asked for.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub documents: Vec<MeetingDocument>,
}

/// Everything the meeting said on one subject, as the model wrote it up.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MeetingDocument {
    pub topic: String,
    pub text: String,
}

/// A row of the list: the meeting without its text.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MeetingInfo {
    pub id: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    pub created: String,
    pub seconds: f32,
    pub speakers: usize,
    pub summarized: bool,
    /// Its kept recording's size on disk; 0 when it has none.
    pub bytes: u64,
}

/// A speaker's name, past which it is not one.
pub const MAX_NAME_CHARS: usize = 60;
/// A document's subject, past which it is not one.
pub const MAX_TOPIC_CHARS: usize = 120;
/// How many subjects the notes may suggest.
const MAX_TOPICS: usize = 8;

/// `topic` as a document's subject: its spaces collapsed, 1 to [`MAX_TOPIC_CHARS`] long.
pub fn clean_topic(topic: &str) -> Result<String, MeetingError> {
    let topic = topic.split_whitespace().collect::<Vec<_>>().join(" ");
    if topic.is_empty() || topic.chars().count() > MAX_TOPIC_CHARS {
        return Err(MeetingError::BadTopic(MAX_TOPIC_CHARS));
    }
    Ok(topic)
}

impl Meeting {
    pub fn speakers(&self) -> usize {
        self.utterances.iter().map(|u| u.speaker + 1).max().unwrap_or(0)
    }

    /// How much each speaker said, by number.
    pub fn speech(&self) -> Vec<Speech> {
        let mut out = vec![Speech { seconds: 0.0, words: 0 }; self.speakers()];
        for u in &self.utterances {
            out[u.speaker].seconds += (u.end - u.start).max(0.0);
            let words = u.text.split_whitespace().count();
            if words >= MIN_PHRASE_WORDS {
                out[u.speaker].words += words;
            }
        }
        out
    }

    /// Names recognized by voice, for speakers the user has not named.
    pub fn guess(&mut self, names: Vec<(usize, String)>) {
        for (speaker, name) in names {
            if !self.names.contains_key(&speaker) {
                self.names.insert(speaker, name);
                self.guessed.push(speaker);
            }
        }
    }

    /// The user's name for `speaker`, or `Speaker N` from 1 — as the transcript
    /// the model reads has it, and so as the notes name whoever is not named.
    pub fn speaker_name(&self, speaker: usize) -> String {
        name_in(&self.names, speaker)
    }

    /// `speaker` called `name`, or back to its number when `name` is blank.
    /// The notes follow: what they called the speaker becomes the new name,
    /// with no new request to the model.
    pub fn rename(&mut self, speaker: usize, name: &str) -> Result<(), MeetingError> {
        if speaker >= self.speakers() {
            return Err(MeetingError::NoSpeaker(speaker + 1));
        }
        let name = name.split_whitespace().collect::<Vec<_>>().join(" ");
        if name.chars().count() > MAX_NAME_CHARS {
            return Err(MeetingError::NameTooLong(MAX_NAME_CHARS));
        }
        let before = self.names.clone();
        if name.is_empty() {
            self.names.remove(&speaker);
        } else {
            self.names.insert(speaker, name);
        }
        self.guessed.retain(|g| *g != speaker);
        let speakers = self.speakers();
        if let Some(summary) = &self.summary {
            self.summary = Some(renamed(summary, speakers, &before, &self.names));
        }
        for document in &mut self.documents {
            document.text = renamed(&document.text, speakers, &before, &self.names);
        }
        Ok(())
    }

    /// `notes` as the model wrote them while the meeting was `written`: their
    /// title line is its title — the one it had stays when they have none, or
    /// when the user gave it — their `## Documents` its topics, and a speaker
    /// renamed since is called by the new name. The documents written stay.
    pub fn take_notes(&mut self, notes: &str, written: &Meeting) {
        let (title, notes) = split_title(notes);
        if !self.title_by_user {
            self.title = title.or(self.title.take());
        }
        let (topics, notes) = split_topics(&notes);
        self.topics = topics;
        self.summary = Some(renamed_since(&notes, written, self));
    }

    /// The document on `topic`, as the model wrote it while the meeting was
    /// `written`: in place of the one it had, or after the others.
    pub fn take_document(&mut self, topic: &str, text: &str, written: &Meeting) {
        let text = renamed_since(text, written, self);
        match self.documents.iter_mut().find(|d| d.topic == topic) {
            Some(document) => document.text = text,
            None => self.documents.push(MeetingDocument { topic: topic.to_string(), text }),
        }
    }

    pub fn info(&self) -> MeetingInfo {
        MeetingInfo {
            id: self.id.clone(),
            name: self.name.clone(),
            title: self.title.clone(),
            created: self.created.clone(),
            seconds: self.seconds,
            speakers: self.speakers(),
            summarized: self.summary.is_some(),
            // The file is the store's to measure.
            bytes: 0,
        }
    }
}

/// What processing a meeting reports, each naming the meeting it is about.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum MeetingEvent {
    AutoFailed { id: String },
    QueueChanged { id: String },
    Progress { id: String, name: String, stage: Stage, done: usize, total: usize },
    /// The transcript is saved: read the meeting again.
    Transcribed { id: String },
    /// A piece of the summary as the model writes it.
    SummaryDelta { id: String, text: String },
    /// A piece of the document on `topic` as the model writes it.
    DocumentDelta { id: String, topic: String, text: String },
    /// The job ended, however it ended: read the list and the meeting again.
    Ended,
    /// A call being recorded: how long by now and how loud each side is — at
    /// most ten a second — and whether the microphone is written as silence
    /// right now, so a page follows a mute switched elsewhere.
    Recording { id: String, mode: super::recording::CaptureMode, seconds: f32, mic: f32, call: f32, muted: bool },
    /// The call stopped being recorded: asked for with a Stop (`None`), or
    /// by itself and why (`Some`) — its file is kept as far as it was written.
    /// The reason is a code the window translates, as every failure on the wire.
    RecordingEnded { id: String, error: Option<UiError> },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum JobKind {
    /// A recording recognized, then its notes written.
    Process,
    /// A meeting's notes written again.
    Summary,
    /// A document on one of a meeting's subjects written.
    Document,
}

/// The job running now, as far as its events have told: what a page opened
/// mid-job shows until the next event.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JobState {
    pub kind: JobKind,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stage: Option<Stage>,
    pub done: usize,
    pub total: usize,
    /// The subject of the document being written.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub topic: Option<String>,
}

impl JobState {
    pub fn new(kind: JobKind, id: Option<String>) -> Self {
        let stage = (kind != JobKind::Process).then_some(Stage::Notes);
        JobState { kind, id, name: None, stage, done: 0, total: 0, topic: None }
    }

    /// The job as `event` leaves it — the page's `useMeetings` reads events the same way.
    pub fn hear(&mut self, event: &MeetingEvent) {
        match event {
            MeetingEvent::Progress { id, name, stage, done, total } => {
                (self.id, self.name, self.stage) = (Some(id.clone()), Some(name.clone()), Some(*stage));
                (self.done, self.total) = (*done, *total);
            }
            MeetingEvent::Transcribed { .. } => (self.stage, self.done, self.total) = (Some(Stage::Notes), 0, 0),
            MeetingEvent::QueueChanged { .. } | MeetingEvent::AutoFailed { .. } | MeetingEvent::SummaryDelta { .. } | MeetingEvent::DocumentDelta { .. } | MeetingEvent::Ended | MeetingEvent::Recording { .. } | MeetingEvent::RecordingEnded { .. } => {}
        }
    }
}

pub type MeetingEventSink = Arc<dyn Fn(MeetingEvent) + Send + Sync>;

/// What the summarizer is told. The transcript follows as the user's message.
pub const SUMMARY_INSTRUCTIONS: &str = "You write the notes of a meeting from its transcript. The transcript was made by \
speech recognition: words may be misheard and a line may be given to the wrong speaker, so read for what was meant. \
Speakers are numbered; when the conversation shows who someone is (\"Albina, can you…\"), call them by name. \
Anyone not named stays exactly as the transcript has them — \"Speaker 3\", in English whatever the notes' language — \
so the reader can find them in it.

Begin with one line: `# ` and a name for the meeting by what it was about, 3 to 6 words, no quotes, no trailing period.
Then Markdown with these sections, the headings in the language of the notes:
## Summary — what the meeting was about and where it ended, in a few sentences.
## Decisions — only what was plainly agreed, one bullet each. A proposal, a \"maybe\" or \"one of the options\" \
is not a decision: it goes to Open questions.
## Action items — who does what, and by when if it was said, one bullet each.
## Open questions — what was raised and left unresolved.
## Documents — this heading in English whatever the notes' language: it is taken off the notes. The subjects the \
meeting explained at length — how something works or is meant to work, a process, a design, rules, a setup — that \
deserve a document of their own beyond the notes; at most 5, one bullet each, named in 3 to 8 words in the language \
of the notes.

Leave out a section that has nothing in it. Do not invent names, dates or numbers that are not in the transcript. \
Reply with the notes only.";

/// What the instructions add about the language to write in.
pub fn summary_instructions(reply_language: Option<&str>) -> String {
    match reply_language {
        Some(language) => format!("{SUMMARY_INSTRUCTIONS}\n\nWrite the notes in {language}."),
        None => format!("{SUMMARY_INSTRUCTIONS}\n\nWrite the notes in the language the meeting was held in."),
    }
}

/// The notes' first line, `# <title>`, taken off them as the meeting's title;
/// the notes as they are when they do not start with one.
pub fn split_title(notes: &str) -> (Option<String>, String) {
    let Some(rest) = notes.trim_start().strip_prefix('#').filter(|rest| !rest.starts_with('#')) else {
        return (None, notes.to_string());
    };
    let (line, body) = rest.split_once('\n').unwrap_or((rest, ""));
    (chat_record::clean_title(line), body.trim().to_string())
}

/// The notes' `## Documents` section taken off them as the subjects it lists,
/// one per bullet; the notes as they are when they have none.
pub fn split_topics(notes: &str) -> (Vec<String>, String) {
    let lines: Vec<&str> = notes.lines().collect();
    let Some(at) = lines.iter().position(|l| l.trim().eq_ignore_ascii_case("## documents")) else {
        return (Vec::new(), notes.to_string());
    };
    let end = lines[at + 1..].iter().position(|l| l.trim_start().starts_with('#')).map_or(lines.len(), |n| at + 1 + n);
    let topics = lines[at + 1..end]
        .iter()
        .filter_map(|l| l.trim().strip_prefix(['-', '*']))
        .filter_map(|t| clean_topic(t.trim().trim_matches('*')).ok())
        .take(MAX_TOPICS)
        .collect();
    let rest = [&lines[..at], &lines[end..]].concat().join("\n");
    (topics, rest.trim().to_string())
}

/// What the writer of a document on `topic` is told. The transcript follows as the user's message.
pub fn document_instructions(topic: &str, reply_language: Option<&str>) -> String {
    let language = match reply_language {
        Some(language) => format!("Write it in {language}."),
        None => "Write it in the language the meeting was held in.".to_string(),
    };
    format!(
        "You write a document on one subject from a meeting's transcript: {topic}\n\n\
The transcript was made by speech recognition: words may be misheard and a line may be given to the wrong speaker, \
so read for what was meant. Gather everything the meeting said on the subject, wherever in it it was said, and write \
it up for someone who was not there: how it works or is meant to work, the steps, rules, numbers, examples and \
exceptions, what is still unsettled. Keep the details — this document is where they are kept, not the notes. \
Name people as the transcript does, and only where who said it matters.\n\n\
Markdown with headings of your choosing, `##` and below; no title line. Do not invent what the transcript does not \
say: where it is unclear or contradicts itself, say so. Reply with the document only. {language}"
    )
}

/// What the model is told for one part of a meeting too long to read at once, when the document is on `topic`.
pub fn document_part_instructions(topic: &str) -> String {
    format!(
        "You read one part of a long meeting's transcript for everything said on one subject: {topic}\n\n\
A document on it is written afterwards from what every part gave, from yours alone. The transcript was made by \
speech recognition, so read for what was meant. Keep every detail on the subject — how it works, steps, rules, \
numbers, examples, doubts — as bullets with the time of each. Nothing else. When this part says nothing on it, \
reply with exactly: Nothing."
    )
}

/// What comes before the parts' extracts when they stand in for the transcript of a document.
pub const DOCUMENT_PARTS_PREFACE: &str = "The meeting was too long to read at once. Instead of its transcript, here is \
what each of its parts said on the subject, in order. A point made in one part may be corrected in a later one.";

/// One line per utterance, `[mm:ss] Name: text` — `Speaker N` for whoever has no name.
pub fn render_transcript(meeting: &Meeting) -> Vec<String> {
    meeting.utterances.iter().map(|u| format!("[{}] {}: {}\n", clock(u.start), meeting.speaker_name(u.speaker), u.text)).collect()
}

fn name_in(names: &BTreeMap<usize, String>, speaker: usize) -> String {
    names.get(&speaker).cloned().unwrap_or_else(|| format!("Speaker {}", speaker + 1))
}

/// `notes` written while the speakers were named as in `written`, with each
/// renamed since called as in `now`.
pub fn renamed_since(notes: &str, written: &Meeting, now: &Meeting) -> String {
    renamed(notes, written.speakers().max(now.speakers()), &written.names, &now.names)
}

/// `notes` with each of `speakers` named as in `was` called as in `is`, all at
/// once — a swap stays a swap. A name two speakers had changes only when both
/// now have the same one: otherwise the notes do not say whose it was, and it stays.
fn renamed(notes: &str, speakers: usize, was: &BTreeMap<usize, String>, is: &BTreeMap<usize, String>) -> String {
    let pairs: Vec<(String, String)> = (0..speakers).map(|s| (name_in(was, s), name_in(is, s))).collect();
    let changes: Vec<&(String, String)> =
        pairs.iter().filter(|(from, to)| from != to && pairs.iter().all(|(f, t)| f != from || t == to)).collect();
    replace_words(notes, &changes)
}

/// Each `from` as a whole word in `text` given its `to`, in one pass, the
/// longest that fits first — `Speaker 1` is not inside `Speaker 12`.
fn replace_words(text: &str, changes: &[&(String, String)]) -> String {
    let word = |c: Option<char>| c.is_some_and(char::is_alphanumeric);
    let mut out = String::with_capacity(text.len());
    let mut at = 0;
    while let Some(c) = text[at..].chars().next() {
        let rest = &text[at..];
        let here = changes
            .iter()
            .filter(|(from, _)| !from.is_empty() && rest.starts_with(from.as_str()))
            .filter(|(from, _)| !word(text[..at].chars().next_back()) && !word(rest[from.len()..].chars().next()))
            .max_by_key(|(from, _)| from.len());
        match here {
            Some((from, to)) => {
                out.push_str(to);
                at += from.len();
            }
            None => {
                out.push(c);
                at += c.len_utf8();
            }
        }
    }
    out
}

fn clock(seconds: f32) -> String {
    let s = seconds.max(0.0) as u64;
    match s / 3600 {
        0 => format!("{:02}:{:02}", s / 60, s % 60),
        h => format!("{h}:{:02}:{:02}", s / 60 % 60, s % 60),
    }
}

/// The share of the window a request's input may take; the rest is the notes.
const INPUT_PERCENT: u64 = 75;

/// How many tokens of transcript one request may carry.
pub fn budget(context_limit: Option<u32>) -> usize {
    compaction::share_of_window(context_limit, INPUT_PERCENT)
}

/// `text` fits one request, or how far it does not.
pub fn fits(text: &str, context_limit: Option<u32>) -> Result<(), MeetingError> {
    let tokens = compaction::estimate_text_tokens(text);
    let limit = budget(context_limit);
    if tokens > limit {
        return Err(MeetingError::TooLong { tokens, limit });
    }
    Ok(())
}

/// The transcript's lines in parts of at most `budget` tokens, in order. A
/// line longer than that is a part of its own: it cannot be cut, only tried.
pub fn parts(lines: &[String], budget: usize) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut tokens = 0;
    for line in lines {
        let cost = compaction::estimate_text_tokens(line);
        match out.last_mut() {
            Some(part) if tokens + cost <= budget => {
                part.push_str(line);
                tokens += cost;
            }
            _ => {
                out.push(line.clone());
                tokens = cost;
            }
        }
    }
    out
}

/// What the model is told for one part of a meeting too long to read at once.
pub const PART_INSTRUCTIONS: &str = "You take notes on one part of a long meeting's transcript; the notes of every part \
are put together into the meeting's notes afterwards, from yours alone. The transcript was made by speech recognition: \
words may be misheard and a line may be given to the wrong speaker, so read for what was meant.

Keep everything that reader needs, as bullets: what was discussed, what was agreed, who takes on what and by when, \
what was raised and left open. Name people as the transcript does and give the time of each point. Do not invent \
names, dates or numbers. Reply with the notes only.";

/// What comes before the parts' notes when they stand in for the transcript.
pub const PARTS_PREFACE: &str = "The meeting was too long to read at once. Instead of its transcript, here are notes \
of its parts, in order, taken from it. A point raised in one part may be settled in a later one.";

/// SentencePiece tokens joined into words: `▁` starts one — on the token, or
/// as a token of its own before it — and a token of only punctuation stays
/// with the word before it.
pub fn words_of(tokens: &[String], times: &[f32], durations: Option<&[f32]>, offset: f32) -> Vec<Word> {
    let mut words: Vec<Word> = Vec::new();
    let mut mark = false;
    for (i, (token, &at)) in tokens.iter().zip(times).enumerate() {
        let starts = mark || token.starts_with('▁') || token.starts_with(' ');
        let piece = token.trim_start_matches(['▁', ' ']);
        if piece.is_empty() {
            mark = true;
            continue;
        }
        mark = false;
        let end = offset + at + durations.and_then(|d| d.get(i)).copied().filter(|d| *d > 0.0).unwrap_or(TOKEN_SECONDS);
        let punctuation = !piece.chars().any(char::is_alphanumeric);
        match words.last_mut() {
            Some(last) if !starts || punctuation => {
                last.text.push_str(piece);
                last.end = end;
            }
            _ => words.push(Word { start: offset + at, end, text: piece.to_string() }),
        }
    }
    words
}

/// Speech is where words are, pauses under half a second closed; each stretch
/// is cut into overlapping windows, one voice embedding each.
pub fn windows_over(words: &[Word]) -> Vec<(f32, f32)> {
    let mut stretches: Vec<(f32, f32)> = Vec::new();
    for w in words {
        match stretches.last_mut() {
            Some(last) if w.start - last.1 < 0.5 => last.1 = last.1.max(w.end),
            _ => stretches.push((w.start, w.end)),
        }
    }
    let mut out = Vec::new();
    for (start, end) in stretches {
        let mut at = start;
        loop {
            let to = (at + EMBED_WINDOW_SECONDS).min(end);
            out.push((at, to));
            if to >= end {
                break;
            }
            at += EMBED_HOP_SECONDS;
        }
    }
    out
}

/// Each window's speaker as a diarization heard it: the segment it overlaps
/// most, and for a window no segment covers — an interjection too short for the
/// segmentation to keep — the nearest segment in time. Speakers come back dense,
/// numbered by first appearance, as [`spectral`] numbers them.
pub fn labels_over(windows: &[(f32, f32)], segments: &[(f32, f32, usize)]) -> Vec<usize> {
    let labels: Vec<usize> = windows
        .iter()
        .map(|&(start, end)| {
            let mut best: Option<(f32, f32, usize)> = None;
            for &(from, to, speaker) in segments {
                let overlap = (end.min(to) - start.max(from)).max(0.0);
                // A window touching a segment's edge overlaps it by nothing and
                // is as near as it gets; further away, the distance decides.
                let gap = (start - to).max(from - end).max(0.0);
                let better = match best {
                    None => true,
                    Some((was_overlap, was_gap, _)) => overlap > was_overlap || (overlap == was_overlap && gap < was_gap),
                };
                if better {
                    best = Some((overlap, gap, speaker));
                }
            }
            best.map_or(0, |(_, _, speaker)| speaker)
        })
        .collect();
    first_seen_order(&labels)
}

/// Spectral clustering of embeddings: cosine affinity, each row pruned to its
/// `p` nearest, the speaker count the largest gap among the Laplacian's
/// smallest eigenvalues, k-means on that many eigenvectors. `p` is the one that
/// makes the gap clearest (NME-SC, Park et al. 2019). Labels by first appearance.
// ponytail: dense eigen-decomposition, O(n³) — 66 min, ~3200 windows: 203 s on an M4, 40 % of the run; Lanczos or fewer windows if calls get longer.
pub fn spectral(embeddings: &[Vec<f32>]) -> Vec<usize> {
    let n = embeddings.len();
    if n < 3 {
        return vec![0; n];
    }
    let unit: Vec<Vec<f64>> = embeddings.iter().map(|e| unit_length(e.iter().map(|x| *x as f64).collect())).collect();
    let cosine = DMatrix::from_fn(n, n, |i, j| unit[i].iter().zip(&unit[j]).map(|(a, b)| a * b).sum::<f64>());
    let max_k = MAX_SPEAKERS.min(n - 1);
    let mut best: Option<(f64, usize, DMatrix<f64>)> = None;
    for frac in [0.02, 0.04, 0.06, 0.08, 0.1, 0.15, 0.2, 0.25] {
        let p = ((n as f64 * frac).round() as usize).clamp(2, n - 1);
        let mut pruned = DMatrix::<f64>::zeros(n, n);
        for i in 0..n {
            let mut row: Vec<(usize, f64)> = (0..n).map(|j| (j, cosine[(i, j)])).collect();
            row.sort_by(|a, b| b.1.total_cmp(&a.1));
            for &(j, _) in row.iter().take(p) {
                pruned[(i, j)] = 1.0;
            }
        }
        let affinity = (&pruned + pruned.transpose()) * 0.5;
        let degree = DMatrix::from_diagonal(&affinity.column_sum());
        let eigen: SymmetricEigen<f64, nalgebra::Dyn> = SymmetricEigen::new(degree - &affinity);
        let mut order: Vec<usize> = (0..n).collect();
        order.sort_by(|&a, &b| eigen.eigenvalues[a].total_cmp(&eigen.eigenvalues[b]));
        let values: Vec<f64> = order.iter().map(|&i| eigen.eigenvalues[i]).collect();
        let (k, gap) = (1..=max_k).map(|k| (k, values[k] - values[k - 1])).max_by(|a, b| a.1.total_cmp(&b.1)).unwrap_or((1, 0.0));
        let ratio = (p as f64 / n as f64) / (gap / values[n - 1].max(1e-9) + 1e-10);
        if best.as_ref().is_none_or(|(r, _, _)| ratio < *r) {
            let vectors = DMatrix::from_fn(n, k, |i, c| eigen.eigenvectors[(i, order[c])]);
            best = Some((ratio, k, vectors));
        }
    }
    let Some((_, k, vectors)) = best else { return vec![0; n] };
    first_seen_order(&merge_same_voices(&unit, kmeans(&vectors, k)))
}

/// Each label's mean embedding, unit length, labels from 0 — a label with no
/// window is all zeros.
pub fn centroids(embeddings: &[Vec<f32>], labels: &[usize]) -> Vec<Vec<f32>> {
    let unit: Vec<Vec<f64>> = embeddings.iter().map(|e| unit_length(e.iter().map(|x| *x as f64).collect())).collect();
    let count = labels.iter().max().map_or(0, |m| m + 1);
    (0..count).map(|c| mean_of(&unit, labels, c).into_iter().map(|x| x as f32).collect()).collect()
}

/// `v` scaled to unit length; all zeros stays so.
fn unit_length(v: Vec<f64>) -> Vec<f64> {
    let norm = v.iter().map(|x| x * x).sum::<f64>().sqrt().max(1e-9);
    v.into_iter().map(|x| x / norm).collect()
}

/// The unit mean of the rows labeled `label`.
fn mean_of(unit: &[Vec<f64>], labels: &[usize], label: usize) -> Vec<f64> {
    let mut sum = vec![0.0; unit.first().map_or(0, Vec::len)];
    for (row, _) in unit.iter().zip(labels).filter(|(_, l)| **l == label) {
        sum.iter_mut().zip(row).for_each(|(s, x)| *s += x);
    }
    unit_length(sum)
}

/// Clusters whose mean voices are this alike are one person. The eigengap
/// over-splits a short stretch: on 45 s of three people it found five, two of
/// them 0.79 alike; different people of two real calls were 0.56 at most.
const SAME_VOICE: f64 = 0.7;

/// The two most alike clusters joined, again, while any pair reaches [`SAME_VOICE`].
fn merge_same_voices(unit: &[Vec<f64>], mut labels: Vec<usize>) -> Vec<usize> {
    loop {
        let mut ids: Vec<usize> = labels.clone();
        ids.sort_unstable();
        ids.dedup();
        let centers: Vec<Vec<f64>> = ids.iter().map(|&c| mean_of(unit, &labels, c)).collect();
        let cosine = |a: usize, b: usize| centers[a].iter().zip(&centers[b]).map(|(x, y)| x * y).sum::<f64>();
        let closest = (0..ids.len())
            .flat_map(|a| (a + 1..ids.len()).map(move |b| (a, b)))
            .max_by(|&(a, b), &(c, d)| cosine(a, b).total_cmp(&cosine(c, d)));
        match closest {
            Some((a, b)) if cosine(a, b) >= SAME_VOICE => labels.iter_mut().filter(|l| **l == ids[b]).for_each(|l| *l = ids[a]),
            _ => return labels,
        }
    }
}

/// K-means started from the farthest-apart rows and from rows spread over the
/// recording, the tightest grouping kept. The farthest rows alone are outliers:
/// a few windows of noise take a center, and two people share one (docs/36).
/// The same input gives the same labels.
fn kmeans(rows: &DMatrix<f64>, k: usize) -> Vec<usize> {
    let n = rows.nrows();
    let row = |i: usize| (0..rows.ncols()).map(|d| rows[(i, d)]).collect::<Vec<f64>>();
    let spread = (0..KMEANS_STARTS).map(|t| (0..k).map(|c| row((c * n / k + t * KMEANS_STRIDE) % n)).collect::<Vec<_>>());
    std::iter::once(farthest_rows(rows, k))
        .chain(spread)
        .map(|centers| lloyd(rows, centers))
        .min_by(|a, b| a.1.total_cmp(&b.1))
        .map_or_else(|| vec![0; n], |(labels, _)| labels)
}

/// Row 0, then each time the row farthest from those taken.
fn farthest_rows(rows: &DMatrix<f64>, k: usize) -> Vec<Vec<f64>> {
    let row = |i: usize| (0..rows.ncols()).map(|d| rows[(i, d)]).collect::<Vec<f64>>();
    let mut centers = vec![row(0)];
    while centers.len() < k {
        let far = (0..rows.nrows())
            .max_by(|&a, &b| {
                let da = centers.iter().map(|c| distance(rows, a, c)).fold(f64::MAX, f64::min);
                let db = centers.iter().map(|c| distance(rows, b, c)).fold(f64::MAX, f64::min);
                da.total_cmp(&db)
            })
            .unwrap_or(0);
        centers.push(row(far));
    }
    centers
}

/// Row `i`'s squared distance from `center`.
fn distance(rows: &DMatrix<f64>, i: usize, center: &[f64]) -> f64 {
    (0..rows.ncols()).map(|d| (rows[(i, d)] - center[d]).powi(2)).sum()
}

/// Lloyd's iterations from `centers`: each row's label, and how far the rows
/// are from their centers, all together.
fn lloyd(rows: &DMatrix<f64>, mut centers: Vec<Vec<f64>>) -> (Vec<usize>, f64) {
    let n = rows.nrows();
    let k = centers.len();
    let mut labels = vec![0; n];
    for _ in 0..50 {
        let next: Vec<usize> = (0..n)
            .map(|i| (0..k).min_by(|&a, &b| distance(rows, i, &centers[a]).total_cmp(&distance(rows, i, &centers[b]))).unwrap_or(0))
            .collect();
        let settled = next == labels;
        labels = next;
        for (c, center) in centers.iter_mut().enumerate() {
            let members: Vec<usize> = (0..n).filter(|&i| labels[i] == c).collect();
            if !members.is_empty() {
                *center = (0..rows.ncols()).map(|d| members.iter().map(|&i| rows[(i, d)]).sum::<f64>() / members.len() as f64).collect();
            }
        }
        if settled {
            break;
        }
    }
    let spread = (0..n).map(|i| distance(rows, i, &centers[labels[i]])).sum();
    (labels, spread)
}

/// Labels renumbered by first appearance, so speaker 0 is whoever spoke first.
fn first_seen_order(labels: &[usize]) -> Vec<usize> {
    let mut seen: Vec<usize> = Vec::new();
    labels
        .iter()
        .map(|l| match seen.iter().position(|s| s == l) {
            Some(i) => i,
            None => {
                seen.push(*l);
                seen.len() - 1
            }
        })
        .collect()
}

/// Each word goes to the speaker whose segment it overlaps most — outside
/// every segment the overlap is minus the gap, so that is the nearest one;
/// consecutive words of one speaker, with no long pause between, are one utterance.
pub fn utterances(words: &[Word], segments: &[Segment]) -> Vec<Utterance> {
    joined(words.iter().map(|w| (w, speaker_of(w, segments))))
}

/// A recorded call's utterances: a word [`said_here`] is speaker 0, the
/// microphone's; the rest are the call's `segments`' speakers, from 1.
// ponytail: a voice is never moved across sides — a call cluster as alike as yours is
// not folded into you: on one room's mic two people were 0.83–0.87 alike, as alike as one;
// fold it if real recordings show your words reaching the call's side.
pub fn call_utterances(words: &[Word], here: &[bool], segments: &[Segment]) -> Vec<Utterance> {
    joined(words.iter().zip(here).map(|(w, &here)| (w, if here { 0 } else { 1 + speaker_of(w, segments) })))
}

/// Consecutive words of one speaker, with no long pause between, as one utterance.
fn joined<'a>(words: impl Iterator<Item = (&'a Word, usize)>) -> Vec<Utterance> {
    let mut out: Vec<Utterance> = Vec::new();
    for (w, speaker) in words {
        match out.last_mut() {
            Some(last) if last.speaker == speaker && w.start - last.end < JOIN_GAP_SECONDS => {
                last.text.push(' ');
                last.text.push_str(&w.text);
                last.end = w.end;
            }
            _ => out.push(Utterance { speaker, start: w.start, end: w.end, text: w.text.clone() }),
        }
    }
    out
}

/// Speakers numbered again by who speaks first in `utterances`, and `voices`
/// (by the old numbers) put in the new order: a cluster that won no word is
/// no speaker, and leaves no gap in the numbers.
pub fn by_first_word(mut utterances: Vec<Utterance>, voices: Vec<Vec<f32>>) -> (Vec<Utterance>, Vec<Vec<f32>>) {
    let old: Vec<usize> = utterances.iter().map(|u| u.speaker).collect();
    let new = first_seen_order(&old);
    let mut from = vec![0; new.iter().max().map_or(0, |m| m + 1)];
    for (&o, &n) in old.iter().zip(&new) {
        from[n] = o;
    }
    utterances.iter_mut().zip(&new).for_each(|(u, &n)| u.speaker = n);
    // A speaker with no voice keeps an empty one: the rest stay on their own speakers.
    let voices = if voices.is_empty() { voices } else { from.iter().map(|&o| voices.get(o).cloned().unwrap_or_default()).collect() };
    (utterances, voices)
}

fn speaker_of(w: &Word, segments: &[Segment]) -> usize {
    let overlap = |s: &Segment| w.end.min(s.end) - w.start.max(s.start);
    segments.iter().max_by(|a, b| overlap(a).total_cmp(&overlap(b))).map_or(0, |s| s.speaker)
}

/// What a track's loudness is read over to tell whose a word is.
const LEVEL_FRAME_SECONDS: f32 = 0.1;
/// Quieter than this the call's side is not speaking, however quiet it is all along (−60 dBFS).
const CALL_FLOOR: f32 = 1e-3;
/// …nor this far under its own loud speech (−20 dB).
const CALL_QUIET: f32 = 0.1;
/// A word is the microphone's when it is louder than the call would make it
/// by this much (+6 dB): heard from the speakers, plus the room.
const HERE_MARGIN: f32 = 2.0;

/// Which of `words` were said into the microphone, not heard from the call. A
/// recorded call has each side on its own track, at `rate`: a word is the
/// call's where the call speaks and the microphone is no louder than the call
/// would make it — without headphones the microphone hears the speakers too.
/// Where the call is quiet the word is the louder track's: a word is there, so
/// a quiet "и" in someone's sentence is theirs while the microphone is quieter still.
/// How much it hears them is the recording's own: the microphone's level over
/// its quiet, as a share of the call's, the median of everywhere the call speaks.
pub fn said_here(words: &[Word], mic: &[f32], call: &[f32], rate: u32) -> Vec<bool> {
    // A silent left channel cannot own words, even at quiet boundaries.
    if !mic.is_empty() && mic.iter().all(|&sample| sample == 0.0) {
        return vec![false; words.len()];
    }
    let frame = ((LEVEL_FRAME_SECONDS * rate as f32) as usize).max(1);
    let (mic, call) = (levels(mic, frame), levels(call, frame));
    let floor = CALL_FLOOR.max(CALL_QUIET * quantile(&call, 0.9));
    let room = quantile(&mic, 0.1);
    let speaks = |i: usize| call.get(i).is_some_and(|c| *c > floor);
    let shares: Vec<f32> = (0..mic.len()).filter(|&i| speaks(i)).map(|i| (mic[i] - room).max(0.0) / call[i]).collect();
    let echo = quantile(&shares, 0.5);
    let mean = |track: &[f32], w: &Word| {
        let from = ((w.start / LEVEL_FRAME_SECONDS) as usize).min(track.len());
        let to = ((w.end / LEVEL_FRAME_SECONDS).ceil() as usize).clamp(from + 1, track.len().max(from + 1));
        track.get(from..to).map_or(0.0, |f| f.iter().sum::<f32>() / f.len().max(1) as f32)
    };
    words
        .iter()
        .map(|w| {
            let (m, c) = (mean(&mic, w), mean(&call, w));
            if c <= floor {
                m >= c
            } else {
                m > HERE_MARGIN * (echo * c + room)
            }
        })
        .collect()
}

/// Each `frame` of `track`'s RMS.
fn levels(track: &[f32], frame: usize) -> Vec<f32> {
    track.chunks(frame).map(|f| (f.iter().map(|s| s * s).sum::<f32>() / f.len() as f32).sqrt()).collect()
}

/// The `q`th quantile of `values`, 0 to 1; none is 0.
fn quantile(values: &[f32], q: f32) -> f32 {
    let mut sorted = values.to_vec();
    sorted.sort_by(f32::total_cmp);
    sorted.get(((sorted.len() as f32 * q) as usize).min(sorted.len().saturating_sub(1))).copied().unwrap_or(0.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn seg(speaker: usize, start: f32, end: f32) -> Segment {
        Segment { start, end, speaker }
    }

    fn word(start: f32, end: f32, text: &str) -> Word {
        Word { start, end, text: text.into() }
    }

    fn tokens(t: &[&str]) -> Vec<String> {
        t.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn a_speaker_without_words_leaves_no_gap() {
        let said = |speaker, start: f32| Utterance { speaker, start, end: start + 1.0, text: "да".into() };
        let voices = vec![vec![0.0], vec![1.0], vec![2.0], vec![3.0]];
        // Label 1 won no word; label 3 spoke before label 2.
        let (utterances, voices) = by_first_word(vec![said(0, 0.0), said(3, 2.0), said(2, 4.0), said(0, 6.0)], voices);
        assert_eq!(utterances.iter().map(|u| u.speaker).collect::<Vec<_>>(), [0, 1, 2, 0]);
        assert_eq!(voices, [vec![0.0], vec![3.0], vec![2.0]], "each voice follows its speaker");
        let (_, none) = by_first_word(vec![said(0, 0.0)], Vec::new());
        assert_eq!(none, Vec::<Vec<f32>>::new(), "no voices stays none");
        // Speaker 1 spoke first but has no voice — on a call, the other side's words all too short for one.
        let (_, voices) = by_first_word(vec![said(1, 0.0), said(0, 2.0)], vec![vec![0.5]]);
        assert_eq!(voices, [vec![], vec![0.5]], "yours stays yours, not moved onto them");
    }

    #[test]
    fn spectral_finds_three_speakers_without_being_told() {
        // Three directions in 8 dimensions, ten noisy windows each, interleaved.
        let mut embeddings = Vec::new();
        for i in 0..30 {
            let mut e = vec![0.0f32; 8];
            e[i % 3] = 1.0;
            e[3 + i % 5] = 0.15;
            embeddings.push(e);
        }
        let labels = spectral(&embeddings);
        assert_eq!(labels.iter().max(), Some(&2));
        assert!((0..30).all(|i| labels[i] == labels[i % 3]), "{labels:?}");
        assert_eq!(&labels[..3], [0, 1, 2], "numbered by who spoke first");
    }

    #[test]
    fn a_stray_window_does_not_cost_two_people_their_own_cluster() {
        // Three people one after another, a window of noise between the first
        // two. The farthest rows take the noise, and so does the first spread
        // start: from those alone two of the people share a center.
        let (a, b, c, noise) = ([0.0, 0.0], [1.0, 0.0], [0.0, 1.0], [-1.2, -1.2]);
        let rows: Vec<[f64; 2]> = [vec![a; 10], vec![noise], vec![b; 10], vec![c; 10]].concat();
        let m = DMatrix::from_fn(rows.len(), 2, |i, d| rows[i][d]);
        let people = |l: &[usize]| [l[0], l[11], l[21]];
        let (alone, _) = lloyd(&m, farthest_rows(&m, 3));
        let [x, y, z] = people(&alone);
        assert!(x == y || x == z || y == z, "the case this test is for: {alone:?}");

        let labels = kmeans(&m, 3);
        let [x, y, z] = people(&labels);
        assert!(x != y && x != z && y != z, "{labels:?}");
        assert!((0..10).all(|i| labels[i] == x && labels[11 + i] == y && labels[21 + i] == z), "{labels:?}");
    }

    #[test]
    fn a_speakers_voice_is_the_unit_mean_of_its_windows() {
        let got = centroids(&[vec![2.0, 0.0], vec![0.0, 1.0], vec![0.0, 3.0]], &[0, 0, 2]);
        let s = std::f32::consts::FRAC_1_SQRT_2;
        assert_eq!(got, [vec![s, s], vec![0.0, 0.0], vec![0.0, 1.0]]);
        assert!(centroids(&[], &[]).is_empty());
    }

    #[test]
    fn one_voice_is_one_speaker() {
        // One direction, a little noise on each window: the eigengap alone splits
        // this into several clusters, all alike.
        let embeddings: Vec<Vec<f32>> = (0..40)
            .map(|i| {
                let i = i as f32;
                vec![1.0, 0.05 * (i * 1.7).sin(), 0.05 * (i * 2.3).cos(), 0.05 * (i * 0.9).sin()]
            })
            .collect();
        let labels = spectral(&embeddings);
        assert!(labels.iter().all(|&l| l == 0), "{labels:?}");
        assert_eq!(spectral(&[vec![1.0], vec![0.0]]), [0, 0], "too few windows to tell");
    }

    #[test]
    fn speech_stretches_are_cut_into_overlapping_windows() {
        let words = [word(0.0, 1.0, "а"), word(1.2, 3.0, "б"), word(10.0, 10.4, "в")];
        assert_eq!(windows_over(&words), [(0.0, 1.5), (0.75, 2.25), (1.5, 3.0), (10.0, 10.4)]);
    }

    #[test]
    fn tokens_join_into_words_at_the_word_mark() {
        let got = words_of(&tokens(&["▁При", "вет", ",", "▁мир", "▁..."]), &[0.0, 0.2, 0.4, 1.0, 1.4], None, 10.0);
        assert_eq!(got, [word(10.0, 10.48, "Привет,"), word(11.0, 11.48, "мир...")]);
    }

    #[test]
    fn a_word_mark_of_its_own_starts_the_next_word() {
        let times = [0.0, 0.25, 0.25, 0.5, 1.0, 1.0];
        let got = words_of(&tokens(&["▁У", "▁", "лу", "ком", "▁", "дуб"]), &times, Some(&[0.25; 6]), 0.0);
        assert_eq!(got, [word(0.0, 0.25, "У"), word(0.25, 0.75, "луком"), word(1.0, 1.25, "дуб")]);
    }

    #[test]
    fn a_tokens_duration_is_its_end_when_the_model_gives_one() {
        let got = words_of(&tokens(&["▁да"]), &[1.0], Some(&[0.3]), 0.0);
        assert_eq!(got, [word(1.0, 1.3, "да")]);
    }

    #[test]
    fn a_word_goes_to_the_speaker_it_overlaps_most() {
        let segments = [seg(0, 0.0, 1.2), seg(1, 1.0, 3.0)];
        assert_eq!(speaker_of(&word(0.9, 1.5, "x"), &segments), 1);
        assert_eq!(speaker_of(&word(0.1, 1.1, "x"), &segments), 0);
    }

    #[test]
    fn a_word_outside_every_segment_goes_to_the_nearest() {
        let segments = [seg(0, 0.0, 1.0), seg(1, 5.0, 6.0)];
        assert_eq!(speaker_of(&word(4.0, 4.5, "x"), &segments), 1);
        assert_eq!(speaker_of(&word(1.2, 1.5, "x"), &segments), 0);
        assert_eq!(speaker_of(&word(1.2, 1.5, "x"), &[]), 0);
    }

    #[test]
    fn one_speakers_words_join_until_a_long_pause_or_another_speaker() {
        let segments = [seg(0, 0.0, 10.0), seg(1, 10.0, 12.0)];
        let words = [word(0.0, 0.5, "а"), word(1.0, 1.5, "б"), word(5.0, 5.5, "в"), word(10.5, 11.0, "г")];
        let got: Vec<_> = utterances(&words, &segments).into_iter().map(|u| (u.speaker, u.start, u.end, u.text)).collect();
        assert_eq!(got, [(0, 0.0, 1.5, "а б".to_string()), (0, 5.0, 5.5, "в".to_string()), (1, 10.5, 11.0, "г".to_string())]);
    }

    fn said(speaker: usize, start: f32, text: &str) -> Utterance {
        Utterance { speaker, start, end: start + 1.0, text: text.into() }
    }

    fn meeting_of(utterances: Vec<Utterance>) -> Meeting {
        Meeting {
            id: "m".into(),
            name: "call.wav".into(),
            created: "2026-10-20T10:00:00Z".into(),
            seconds: 60.0,
            utterances,
            summary: None,
            names: BTreeMap::new(),
            guessed: Vec::new(),
            title: None,
            title_by_user: false,
            topics: Vec::new(),
            documents: Vec::new(),
        }
    }

    #[test]
    fn the_transcript_is_a_line_per_utterance_with_its_time_and_speaker() {
        let mut meeting = meeting_of(vec![said(0, 5.4, "Привет."), said(1, 65.0, "Да."), said(0, 3725.0, "Итак.")]);
        assert_eq!(
            render_transcript(&meeting).concat(),
            "[00:05] Speaker 1: Привет.\n[01:05] Speaker 2: Да.\n[1:02:05] Speaker 1: Итак.\n"
        );
        meeting.rename(1, "Альбина").unwrap();
        assert_eq!(render_transcript(&meeting)[1], "[01:05] Альбина: Да.\n");
    }

    #[test]
    fn a_window_takes_the_voice_of_the_segment_it_sits_in() {
        let labels = labels_over(&[(1.0, 2.0), (6.0, 7.0), (2.0, 3.0)], &[(0.0, 5.0, 0), (5.0, 9.0, 1)]);
        assert_eq!(labels[0], labels[2], "two windows of one segment are one voice");
        assert_ne!(labels[1], labels[0], "and another segment is another voice");
    }

    #[test]
    fn a_window_between_two_segments_takes_the_one_it_overlaps_further() {
        // 4.0–7.0 lies a second in the first segment and two in the second.
        let labels = labels_over(&[(4.0, 7.0), (1.0, 2.0)], &[(0.0, 5.0, 0), (5.0, 9.0, 1)]);
        assert_ne!(labels[0], labels[1], "two seconds in the second segment beat one in the first");
    }

    #[test]
    fn a_window_no_segment_covers_takes_the_nearest_voice() {
        // Two words the segmentation left out: one just after the first voice,
        // one just before the second.
        let labels = labels_over(&[(10.5, 11.0), (17.0, 17.5)], &[(10.0, 12.0, 0), (18.0, 19.5, 1)]);
        assert_ne!(labels[0], labels[1], "each joins the voice it is nearer to");
        let same = labels_over(&[(10.5, 11.0), (13.0, 13.5)], &[(10.0, 12.0, 0), (18.0, 19.5, 1)]);
        assert_eq!(same[0], same[1], "both nearer the first");
    }

    #[test]
    fn a_window_two_overlapping_segments_both_hold_goes_to_the_first() {
        // Segmentation does not emit turns that overlap; were it to, the window
        // between them must not flicker: the segment that starts first has it.
        let labels = labels_over(&[(6.0, 9.0), (1.0, 2.0)], &[(0.0, 10.0, 0), (4.0, 20.0, 1)]);
        assert_eq!(labels, [0, 0]);
    }

    #[test]
    fn speakers_come_back_dense_in_the_order_they_first_speak() {
        assert_eq!(labels_over(&[(1.0, 2.0), (6.0, 7.0)], &[(0.0, 5.0, 3), (5.0, 9.0, 9)]), [0, 1]);
    }

    #[test]
    fn a_diarization_that_heard_nothing_apart_is_one_voice() {
        assert_eq!(labels_over(&[(0.0, 1.0), (2.0, 3.0)], &[]), [0, 0]);
    }

    #[test]
    fn a_rename_reaches_the_notes_and_a_blank_name_takes_it_back() {
        let mut meeting = meeting_of(vec![said(0, 0.0, "а"), said(11, 1.0, "б")]);
        meeting.summary = Some("- Speaker 1 sends it; Speaker 12 checks. Speaker 1's draft.".into());
        meeting.rename(0, "  Женя   К. ").unwrap();
        assert_eq!(meeting.speaker_name(0), "Женя К.");
        assert_eq!(meeting.summary.as_deref(), Some("- Женя К. sends it; Speaker 12 checks. Женя К.'s draft."));
        meeting.rename(0, "Евгений").unwrap();
        assert_eq!(meeting.summary.as_deref(), Some("- Евгений sends it; Speaker 12 checks. Евгений's draft."));
        meeting.rename(0, " ").unwrap();
        assert_eq!(meeting.names, BTreeMap::new());
        assert_eq!(meeting.summary.as_deref(), Some("- Speaker 1 sends it; Speaker 12 checks. Speaker 1's draft."));
    }

    #[test]
    fn notes_written_before_a_rename_take_the_new_name() {
        let written = meeting_of(vec![said(0, 0.0, "а"), said(1, 1.0, "б")]);
        let mut now = written.clone();
        now.rename(1, "Илья").unwrap();
        assert_eq!(renamed_since("Speaker 1 asks Speaker 2.", &written, &now), "Speaker 1 asks Илья.");
        assert_eq!(renamed_since("Speaker 2.", &written, &written), "Speaker 2.");

        // Two names swapped while the notes were written stay swapped.
        let mut swapped = written.clone();
        swapped.names = BTreeMap::from([(0, "Speaker 2".into()), (1, "Speaker 1".into())]);
        assert_eq!(renamed_since("Speaker 1 asks Speaker 2.", &written, &swapped), "Speaker 2 asks Speaker 1.");

        // One name the start of another: the longer is the one meant.
        let mut before = written.clone();
        before.names = BTreeMap::from([(0, "Анна".into()), (1, "Анна К.".into())]);
        let mut after = written.clone();
        after.names = BTreeMap::from([(0, "Оля".into()), (1, "Катя".into())]);
        assert_eq!(renamed_since("Анна К. asks Анна.", &before, &after), "Катя asks Оля.");
    }

    #[test]
    fn a_name_two_speakers_share_is_not_changed_for_one_of_them() {
        let mut meeting = meeting_of(vec![said(0, 0.0, "а"), said(1, 1.0, "б"), said(2, 2.0, "в")]);
        meeting.names = BTreeMap::from([(0, "Анна".into()), (2, "Анна".into())]);
        meeting.summary = Some("Анна asks Speaker 2.".into());
        meeting.rename(2, "Борис").unwrap();
        assert_eq!(meeting.summary.as_deref(), Some("Анна asks Speaker 2."), "whose Анна it was, the notes do not say");
        meeting.rename(0, "Борис").unwrap();
        assert_eq!(meeting.summary.as_deref(), Some("Борис asks Speaker 2."), "one Анна left: hers");
    }

    #[test]
    fn a_guessed_name_fills_only_an_unnamed_speaker_and_a_rename_makes_it_the_users() {
        let mut meeting = meeting_of(vec![said(0, 0.0, "а"), said(1, 1.0, "б"), said(0, 2.0, "в")]);
        meeting.rename(0, "Оксана").unwrap();
        meeting.guess(vec![(0, "Альбина".into()), (1, "Илья".into())]);
        assert_eq!((meeting.speaker_name(0), meeting.speaker_name(1)), ("Оксана".into(), "Илья".into()));
        assert_eq!(meeting.guessed, [1]);
        meeting.rename(1, "Илья").unwrap();
        assert!(meeting.guessed.is_empty());
        assert_eq!(meeting.speech(), [Speech { seconds: 2.0, words: 0 }, Speech { seconds: 1.0, words: 0 }], "one word at a time is no phrase");
        meeting.utterances.push(said(1, 3.0, "я подготовлю релиз"));
        meeting.utterances.push(said(1, 4.0, "ну да"));
        assert_eq!(meeting.speech()[1], Speech { seconds: 3.0, words: 3 });
    }

    #[test]
    fn only_a_speaker_of_the_meeting_is_renamed_and_only_to_a_short_name() {
        let mut meeting = meeting_of(vec![said(0, 0.0, "а"), said(1, 1.0, "б")]);
        assert_eq!(meeting.rename(2, "Илья"), Err(MeetingError::NoSpeaker(3)));
        assert_eq!(meeting.rename(1, &"я".repeat(61)), Err(MeetingError::NameTooLong(60)));
        assert!(meeting.rename(1, &"я".repeat(60)).is_ok());
    }

    #[test]
    fn a_long_transcript_is_cut_between_lines_into_parts_that_fit() {
        // Four characters a token: each line is 2 tokens, one is 5.
        let lines: Vec<String> = ["aaaaaaa\n", "bbbbbbb\n", "ccccccc\n", &"d".repeat(19), "e\n"].map(String::from).to_vec();
        assert_eq!(parts(&lines, 4), ["aaaaaaa\nbbbbbbb\n", "ccccccc\n", &"d".repeat(19), "e\n"]);
        assert_eq!(parts(&lines, 100).len(), 1);
        assert!(parts(&[], 4).is_empty());
    }

    #[test]
    fn the_notes_are_in_the_chosen_language_or_the_meetings() {
        assert!(summary_instructions(Some("Russian")).ends_with("Write the notes in Russian."));
        assert!(summary_instructions(None).ends_with("the language the meeting was held in."));
        assert!(summary_instructions(None).starts_with(SUMMARY_INSTRUCTIONS));
    }

    #[test]
    fn notes_taken_give_the_meeting_their_title_or_leave_it_its_own() {
        let written = meeting_of(vec![Utterance { speaker: 0, start: 0.0, end: 1.0, text: "да".into() }]);
        let mut now = written.clone();
        now.names.insert(0, "Оксана".into());
        now.take_notes("# Выпуск\n\nSpeaker 1 решила.", &written);
        assert_eq!((now.title.as_deref(), now.summary.as_deref()), (Some("Выпуск"), Some("Оксана решила.")));
        assert_eq!(now.info().title.as_deref(), Some("Выпуск"), "the list has it too");
        now.take_notes("## Итоги", &now.clone());
        assert_eq!((now.title.as_deref(), now.summary.as_deref()), (Some("Выпуск"), Some("## Итоги")));

        now.title = Some("Планёрка".into());
        now.title_by_user = true;
        now.take_notes("# Релиз\n\n## Итоги", &now.clone());
        assert_eq!((now.title.as_deref(), now.summary.as_deref()), (Some("Планёрка"), Some("## Итоги")), "the user's title outlasts new notes");
    }

    #[test]
    fn the_notes_documents_section_is_their_topics_and_is_taken_off_them() {
        let notes = "## Итоги\nВыпуск.\n\n## documents\n- Как устроена выгрузка в ЕНС\n* **Лицензии по Калуге**\n-   \nне пункт\n\n## Открытые вопросы\n- Когда?";
        let (topics, rest) = split_topics(notes);
        assert_eq!(topics, ["Как устроена выгрузка в ЕНС", "Лицензии по Калуге"]);
        assert_eq!(rest, "## Итоги\nВыпуск.\n\n## Открытые вопросы\n- Когда?", "the sections around it stay");

        let many = format!("## Documents\n{}", (1..=10).map(|i| format!("- Тема {i}\n")).collect::<String>());
        assert_eq!(split_topics(&many), ((1..=8).map(|i| format!("Тема {i}")).collect::<Vec<_>>(), String::new()), "at most eight, the last section");
        assert_eq!(split_topics("## Итоги\n- Документы"), (Vec::new(), "## Итоги\n- Документы".to_string()), "no section, no topics");
    }

    #[test]
    fn notes_taken_again_give_new_topics_and_keep_the_documents() {
        let mut meeting = meeting_of(vec![said(0, 0.0, "да")]);
        meeting.documents.push(MeetingDocument { topic: "Старое".into(), text: "текст".into() });
        meeting.take_notes("# Выпуск\n\n## Итоги\nДа.\n\n## Documents\n- Выгрузка", &meeting.clone());
        assert_eq!((meeting.topics.as_slice(), meeting.summary.as_deref()), (&["Выгрузка".to_string()][..], Some("## Итоги\nДа.")));
        assert_eq!(meeting.documents.len(), 1);
        meeting.take_notes("## Итоги", &meeting.clone());
        assert!(meeting.topics.is_empty(), "notes without the section suggest nothing");
    }

    #[test]
    fn a_document_written_again_takes_the_place_of_its_own_and_follows_renames() {
        let written = meeting_of(vec![said(0, 0.0, "да"), said(1, 1.0, "нет")]);
        let mut now = written.clone();
        now.take_document("Выгрузка", "Speaker 1 объяснила.", &written);
        now.take_document("Лицензии", "Speaker 2 спросил.", &written);
        now.names.insert(0, "Альбина".into());
        now.take_document("Выгрузка", "Speaker 1 поправила.", &written);
        let docs: Vec<_> = now.documents.iter().map(|d| (d.topic.as_str(), d.text.as_str())).collect();
        assert_eq!(docs, [("Выгрузка", "Альбина поправила."), ("Лицензии", "Speaker 2 спросил.")]);

        now.rename(1, "Вася").unwrap();
        assert_eq!(now.documents[1].text, "Вася спросил.", "a rename reaches the documents too");
    }

    #[test]
    fn a_documents_subject_is_one_short_line() {
        assert_eq!(clean_topic("  Как   устроена\nвыгрузка "), Ok("Как устроена выгрузка".into()));
        assert_eq!(clean_topic("   "), Err(MeetingError::BadTopic(MAX_TOPIC_CHARS)));
        assert!(clean_topic(&"я".repeat(MAX_TOPIC_CHARS)).is_ok());
        assert_eq!(clean_topic(&"я".repeat(MAX_TOPIC_CHARS + 1)), Err(MeetingError::BadTopic(MAX_TOPIC_CHARS)));
        assert!(document_instructions("Выгрузка", Some("Russian")).contains("Выгрузка") && document_instructions("x", Some("Russian")).ends_with("Write it in Russian."));
    }

    #[test]
    fn a_title_the_user_gave_is_kept_on_disk_and_absent_from_older_files() {
        let mut meeting = meeting_of(vec![]);
        let json = serde_json::to_value(&meeting).unwrap();
        assert!(json.get("titleByUser").is_none(), "not written while false");
        assert_eq!(serde_json::from_value::<Meeting>(json).unwrap(), meeting, "a file without it reads");
        meeting.title_by_user = true;
        let json = serde_json::to_value(&meeting).unwrap();
        assert_eq!(json["titleByUser"], true);
        assert_eq!(serde_json::from_value::<Meeting>(json).unwrap(), meeting);
    }

    #[test]
    fn the_title_line_is_taken_off_the_notes() {
        assert_eq!(split_title("# Выпуск в пятницу.\n\n## Итоги\n- да"), (Some("Выпуск в пятницу".into()), "## Итоги\n- да".into()));
        assert_eq!(split_title("## Итоги\n- да"), (None, "## Итоги\n- да".into()), "a section is not a title");
        assert_eq!(split_title(&format!("# {}\n## Итоги", "слово ".repeat(20))), (None, "## Итоги".into()), "too long is no title, still not notes");
    }

    #[test]
    fn a_text_past_its_share_of_the_window_is_too_long() {
        // 75 % of 1000 tokens, at four characters a token.
        assert_eq!(fits(&"a".repeat(3000), Some(1000)), Ok(()));
        assert_eq!(fits(&"a".repeat(3004), Some(1000)), Err(MeetingError::TooLong { tokens: 751, limit: 750 }));
    }

    #[test]
    fn a_meetings_row_counts_its_speakers_and_says_if_it_has_notes() {
        let meeting = meeting_of(vec![said(0, 0.0, "а"), said(2, 1.0, "б")]);
        let info = meeting.info();
        assert_eq!((info.speakers, info.summarized), (3, false));
        assert_eq!(Meeting { summary: Some("x".into()), utterances: vec![], ..meeting }.info().speakers, 0);
    }

    #[test]
    fn an_event_names_its_kind_and_meeting() {
        let event = MeetingEvent::SummaryDelta { id: "m".into(), text: "x".into() };
        assert_eq!(serde_json::to_string(&event).unwrap(), r#"{"kind":"summaryDelta","id":"m","text":"x"}"#);
        assert_eq!(serde_json::to_string(&MeetingEvent::Ended).unwrap(), r#"{"kind":"ended"}"#);
    }

    #[test]
    fn a_job_is_what_its_events_said() {
        let mut job = JobState::new(JobKind::Process, None);
        assert_eq!(serde_json::to_string(&job).unwrap(), r#"{"kind":"process","done":0,"total":0}"#);
        job.hear(&MeetingEvent::Progress { id: "m".into(), name: "call.wav".into(), stage: Stage::Speech, done: 2, total: 9 });
        assert_eq!((job.id.as_deref(), job.name.as_deref(), job.stage, job.done, job.total), (Some("m"), Some("call.wav"), Some(Stage::Speech), 2, 9));
        job.hear(&MeetingEvent::SummaryDelta { id: "m".into(), text: "x".into() });
        job.hear(&MeetingEvent::Transcribed { id: "m".into() });
        assert_eq!((job.stage, job.done, job.total), (Some(Stage::Notes), 0, 0));
        assert_eq!(JobState::new(JobKind::Summary, Some("m".into())).stage, Some(Stage::Notes));
        assert_eq!(JobState::new(JobKind::Document, Some("m".into())).stage, Some(Stage::Notes));
        let document = MeetingEvent::DocumentDelta { id: "m".into(), topic: "t".into(), text: "x".into() };
        assert_eq!(serde_json::to_string(&document).unwrap(), r#"{"kind":"documentDelta","id":"m","topic":"t","text":"x"}"#);
    }

    #[test]
    fn a_sidecar_line_reads_back_as_written() {
        let lines = [
            SidecarLine::Progress { stage: Stage::Speech, done: 2, total: 9 },
            SidecarLine::Result(Recognized {
                utterances: vec![Utterance { speaker: 1, start: 0.5, end: 1.0, text: "да".into() }],
                seconds: 3.0,
                voices: vec![vec![0.6, 0.8]],
            }),
            SidecarLine::Error { message: "x".into() },
        ];
        for line in lines {
            let text = serde_json::to_string(&line).unwrap();
            assert_eq!(serde_json::from_str::<SidecarLine>(&text).unwrap(), line, "{text}");
        }
        let wire = r#"{"type":"progress","stage":"speakers","done":0,"total":1}"#;
        assert_eq!(serde_json::from_str::<SidecarLine>(wire).unwrap(), SidecarLine::Progress { stage: Stage::Speakers, done: 0, total: 1 });
    }

    /// Tracks at 10 Hz, a frame a sample: `(mic, call, frames)` stretches of constant level.
    fn tracks(parts: &[(f32, f32, usize)]) -> (Vec<f32>, Vec<f32>) {
        parts.iter().flat_map(|&(m, c, n)| std::iter::repeat_n((m, c), n)).unzip()
    }

    #[test]
    fn a_word_is_yours_where_the_call_is_quiet_or_you_are_louder_than_its_echo() {
        // You alone; the others, heard back a quarter as loud over the room; both at once; quiet.
        let (mic, call) = tracks(&[(0.5, 0.0, 10), (0.11, 0.4, 20), (0.61, 0.4, 10), (0.01, 0.0, 10)]);
        let words = [word(0.2, 0.6, "я"), word(1.2, 1.6, "они"), word(3.2, 3.6, "оба"), word(4.2, 4.6, "тишина")];
        assert_eq!(said_here(&words, &mic, &call, 10), [true, false, true, true]);

        // Headphones: the microphone hears only the room while they speak.
        let (mic, call) = tracks(&[(0.5, 0.0, 10), (0.01, 0.4, 30)]);
        assert_eq!(said_here(&words[..2], &mic, &call, 10), [true, false]);
        // Their voice turned down low is still their voice.
        let (mic, call) = tracks(&[(0.5, 0.0, 10), (0.01, 0.004, 30)]);
        assert_eq!(said_here(&words[..2], &mic, &call, 10), [true, false]);
        assert_eq!(said_here(&words, &[0.0; 50], &[0.0; 50], 10), [false; 4]);
        // Muted, every word is theirs; no call at all, every word is yours.
        let (mic, call) = tracks(&[(0.0, 0.4, 40)]);
        assert_eq!(said_here(&words[..2], &mic, &call, 10), [false, false]);
        let (mic, call) = tracks(&[(0.3, 0.0, 40)]);
        assert_eq!(said_here(&words[..2], &mic, &call, 10), [true, true]);
        // A word past the end of the sound reads as silence, not a panic.
        assert_eq!(said_here(&[word(9.0, 9.5, "после")], &mic, &call, 10), [true]);
        assert_eq!(said_here(&words[..1], &[], &[], 10), [true]);
    }

    #[test]
    fn a_quiet_word_of_the_call_stays_the_calls_while_the_microphone_is_quieter() {
        // They speak, drop to a word far under their loud speech with you silent, and then you speak.
        let (mic, call) = tracks(&[(0.0, 0.4, 20), (0.001, 0.01, 10), (0.5, 0.0, 10)]);
        let words = [word(2.2, 2.6, "и"), word(3.2, 3.6, "я")];
        assert_eq!(said_here(&words, &mic, &call, 10), [false, true]);
        // The same quiet call under a word of yours as quiet: the louder track has it.
        let (mic, call) = tracks(&[(0.0, 0.4, 20), (0.02, 0.01, 10)]);
        assert_eq!(said_here(&words[..1], &mic, &call, 10), [true]);
    }

    #[test]
    fn what_the_call_would_make_of_the_microphone_is_its_echo_its_room_and_a_margin() {
        let yours = |parts: &[(f32, f32, usize)], at: f32| {
            let (mic, call) = tracks(parts);
            said_here(&[word(at, at + 0.3, "слово")], &mic, &call, 10)[0]
        };
        // Their echo louder for a moment, still under 6 dB over what it usually is: theirs.
        assert!(!yours(&[(0.5, 0.0, 10), (0.11, 0.4, 20), (0.16, 0.4, 5), (0.61, 0.4, 10), (0.01, 0.0, 10)], 3.1));
        // The call's hiss between its words is not it speaking: the echo is read where it speaks.
        assert!(!yours(&[(0.5, 0.01, 10), (0.11, 0.4, 10), (0.01, 0.01, 30)], 1.1));
        // A call that is only digital quiet never speaks: a word over the room alone is yours.
        assert!(yours(&[(0.5, 0.0005, 10), (0.01, 0.0005, 30)], 2.1));
        // Headphones, the call loud then soft: the room is not a share of the call.
        assert!(!yours(&[(0.5, 0.0, 10), (0.01, 0.4, 20), (0.01, 0.05, 10), (0.01, 0.0, 10)], 3.1));
        // A loud room is not echo: over it and their echo, you talking over them is yours.
        assert!(yours(&[(0.5, 0.0, 10), (0.15, 0.4, 20), (0.35, 0.4, 5), (0.05, 0.0, 10)], 3.1));
    }

    #[test]
    fn on_a_recorded_call_your_words_are_one_speaker_and_theirs_their_voices() {
        let words = [word(0.0, 0.5, "привет"), word(1.0, 1.5, "здравствуйте"), word(2.0, 2.5, "коллеги"), word(3.0, 3.5, "да")];
        let segments = [seg(0, 0.8, 2.6), seg(1, 2.8, 4.0)];
        let got = call_utterances(&words, &[true, false, false, true], &segments);
        let said: Vec<(usize, &str)> = got.iter().map(|u| (u.speaker, u.text.as_str())).collect();
        assert_eq!(said, [(0, "привет"), (1, "здравствуйте коллеги"), (0, "да")], "yours 0 though the call's segment there is another's");
        let theirs = call_utterances(&words[3..], &[false], &segments);
        assert_eq!(theirs[0].speaker, 2, "the call's speakers from 1");
        assert_eq!(utterances(&words[..2], &segments).iter().map(|u| u.speaker).collect::<Vec<_>>(), [0], "an import by voice alone");
    }
}

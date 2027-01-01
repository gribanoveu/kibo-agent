//! An incomplete editor state can include unfinished addresses. Only submission
//! applies the stricter Outgoing validation.
use super::{
    outgoing::{File, Source},
    MailCursor, MailError,
};
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Mode {
    Compose,
    Reply,
    ReplyAll,
    Forward,
}

#[derive(Serialize, Deserialize)]
pub struct Person {
    name: String,
    address: String,
}

#[derive(Serialize, Deserialize)]
pub struct Fields<T> {
    to: T,
    cc: T,
    bcc: T,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Editor {
    #[serde(default)]
    markdown: bool,
    mode: Mode,
    pub source: Option<Source>,
    people: Fields<Vec<Person>>,
    input: Fields<String>,
    subject: String,
    body: String,
    files: Vec<File>,
    unknown_self: bool,
    server_id: Option<String>,
    pub attempt: Option<String>,
    save_attempt: Option<String>,
}

#[derive(Clone, Serialize, Deserialize)]
pub enum Origin {
    Folder { folder: String, id: String },
    Search(String),
}

#[derive(Serialize, Deserialize)]
pub struct Recovery {
    pub device: String,
    pub editor: Editor,
    pub origin: Option<Origin>,
}

impl MailCursor {
    pub fn origin(&self, id: &str) -> Result<Origin, MailError> {
        if let Some((handle, origin)) = &self.recovered {
            if handle == id {
                return Ok(origin.clone());
            }
        }
        if self.ids.contains(id) {
            return Ok(Origin::Folder {
                folder: self.folder.clone(),
                id: id.into(),
            });
        }
        self.search_hits
            .get(id)
            .and_then(|hit| hit.long_id.clone())
            .map(Origin::Search)
            .ok_or(MailError::Detached)
    }

    pub fn recover(&mut self, mut copy: Recovery) -> Editor {
        if let (Some(Source::Forward(id) | Source::Reply(id)), Some(origin)) =
            (&mut copy.editor.source, copy.origin)
        {
            *id = uuid::Uuid::new_v4().to_string();
            self.recovered = Some((id.clone(), origin));
        }
        copy.editor
    }

    pub fn checkpoint(&self, device: String, editor: Editor) -> Result<Recovery, MailError> {
        if editor.body.len() > 1_048_576
            || editor.subject.len() > 2048
            || editor.files.len() > 25
            || editor.files.iter().map(|f| f.data.len()).sum::<usize>() > 35_000_000
        {
            return Err(MailError::InvalidDraft);
        }
        let origin = match (&editor.mode, &editor.source) {
            (Mode::Compose, None) => None,
            (Mode::Forward, Some(Source::Forward(id)))
            | (Mode::Reply | Mode::ReplyAll, Some(Source::Reply(id))) => Some(self.origin(id)?),
            _ => return Err(MailError::InvalidDraft),
        };
        Ok(Recovery {
            device,
            editor,
            origin,
        })
    }
}

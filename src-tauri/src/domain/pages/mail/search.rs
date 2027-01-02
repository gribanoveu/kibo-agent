use super::{outgoing::valid_address, Attachment, MailError, Message};
use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
pub struct Search {
    pub session: String,
    pub query: String,
    pub directory: bool,
    pub offset: u32,
}

impl Search {
    pub fn group(session: String, address: String) -> Result<Self, MailError> {
        if !valid_address(&address) { return Err(MailError::Search); }
        Ok(Self { session, query: address, directory: true, offset: 0 })
    }

    pub fn validate(&self) -> Result<(), MailError> {
        let minimum = if self.directory { 3 } else { 2 };
        if !(minimum..=256).contains(&self.query.trim().chars().count())
            || self.query.chars().any(char::is_control)
            || self.offset > 9999
            || (self.directory && self.offset != 0)
        {
            return Err(MailError::Search);
        }
        Ok(())
    }
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Favorite {
    pub name: String,
    pub address: String,
}

#[derive(Default, Serialize)]
pub struct Contact {
    pub name: String,
    pub address: String,
    pub title: String,
    pub company: String,
    pub office: String,
    pub phone: String,
    pub mobile: String,
}

impl Contact {
    pub fn new(name: &str, address: &str) -> Option<Self> {
        let address = address.trim();
        if !valid_address(address) {
            return None;
        }
        let name = name.trim();
        Some(Self {
            name: if name.is_empty() || name.chars().any(char::is_control) {
                address
            } else {
                name
            }
            .into(),
            address: address.into(),
            ..Default::default()
        })
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Hit {
    #[serde(flatten)]
    pub message: Message,
    pub search_folder: Option<String>,
    pub can_reply: bool,
    #[serde(skip)]
    pub long_id: Option<String>,
}

#[derive(Clone)]
pub struct SearchSource {
    pub long_id: Option<String>,
    pub files: Vec<Attachment>,
}

#[derive(Default, Serialize)]
pub struct Hits {
    pub messages: Vec<Hit>,
    pub contacts: Vec<Contact>,
    pub next: Option<u32>,
}

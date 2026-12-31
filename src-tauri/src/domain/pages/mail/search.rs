use super::{outgoing::valid_address, MailError, Message};
use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
pub struct Search {
    pub session: String,
    pub query: String,
    pub directory: bool,
    pub offset: u32,
}

impl Search {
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

#[derive(Serialize)]
pub struct Contact {
    pub name: String,
    pub address: String,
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
        })
    }
}

#[derive(Default, Serialize)]
pub struct Hits {
    pub messages: Vec<Message>,
    pub contacts: Vec<Contact>,
    pub next: Option<u32>,
}

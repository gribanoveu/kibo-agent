use super::MailError;
use serde::Deserialize;
use std::collections::HashSet;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Source {
    Reply(String),
    Forward(String),
}

#[derive(Deserialize)]
pub struct File {
    pub name: String,
    pub data: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Outgoing {
    pub session: String,
    pub client_id: String,
    pub source: Option<Source>,
    pub to: Vec<String>,
    pub cc: Vec<String>,
    pub bcc: Vec<String>,
    pub subject: String,
    pub body: String,
    pub files: Vec<File>,
}

// Display names are never interpreted as addresses or copied into MIME headers.
pub(super) fn valid_address(address: &str) -> bool {
    let Some((local, domain)) = address.split_once('@') else {
        return false;
    };
    address.len() <= 254
        && !local.is_empty()
        && local.len() <= 64
        && !local.starts_with('.')
        && !local.ends_with('.')
        && !local.contains("..")
        && local
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b".!#$%&'*+-/=?^_`{|}~".contains(&c))
        && domain.split('.').all(|label| {
            !label.is_empty()
                && label.len() <= 63
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || c == b'-')
        })
}

impl Outgoing {
    pub fn validate(&self) -> Result<(), MailError> {
        let mut seen = HashSet::new();
        if self
            .to
            .iter()
            .chain(&self.cc)
            .chain(&self.bcc)
            .any(|a| !valid_address(a) || !seen.insert(a.to_ascii_lowercase()))
            || seen.is_empty()
            || seen.len() > 1000
            || self.client_id.len() != 36
            || uuid::Uuid::parse_str(&self.client_id).is_err()
            || self.subject.contains(char::is_control)
            || self.subject.len() > 2048
            || self.body.len() > 1_048_576
            || self.files.len() > 25
            || self.files.iter().any(|f| {
                f.name.is_empty()
                    || f.name.len() > 255
                    || f.name.contains(['/', '\\'])
                    || f.name.contains(char::is_control)
            })
            || self.files.iter().map(|f| f.data.len()).sum::<usize>() > 35_000_000
        {
            return Err(MailError::InvalidDraft);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_single_addresses_can_enter_headers() {
        assert!(valid_address("hello+test@sub.example.com"));
        for bad in [
            "a@b\r\nBcc:x@y",
            "a@b,c@d",
            "a..b@c",
            "a@-b",
            "x@y@z",
            "A <b@c>",
        ] {
            assert!(!valid_address(bad));
        }
    }
}

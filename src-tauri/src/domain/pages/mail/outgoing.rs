use super::MailError;
use serde::Deserialize;
use std::collections::HashSet;

#[derive(Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Source {
    Reply(String),
    Forward(String),
}

#[derive(Deserialize, serde::Serialize)]
pub struct File {
    pub name: String,
    pub data: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerDraft {
    pub session: String,
    pub id: Option<String>,
    pub client_id: String,
    pub to: Vec<String>,
    pub cc: Vec<String>,
    pub bcc: Vec<String>,
    pub subject: String,
    pub body: String,
}

impl ServerDraft {
    pub fn validate(&self) -> Result<(), MailError> {
        let count = validate_fields(
            [&self.to, &self.cc, &self.bcc],
            &self.client_id,
            &self.subject,
            &self.body,
        )?;
        if self.body.contains('\0')
            || (count == 0 && self.subject.trim().is_empty() && self.body.trim().is_empty())
        {
            return Err(MailError::InvalidDraft);
        }
        Ok(())
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Outgoing {
    #[serde(default)]
    pub markdown: bool,
    pub session: String,
    pub client_id: String,
    pub source: Option<Source>,
    #[serde(skip)]
    pub long_id: Option<String>,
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

fn validate_fields(
    lists: [&[String]; 3],
    client_id: &str,
    subject: &str,
    body: &str,
) -> Result<usize, MailError> {
    let mut seen = HashSet::new();
    if lists
        .into_iter()
        .flatten()
        .any(|a| !valid_address(a) || !seen.insert(a.to_ascii_lowercase()))
        || seen.len() > 1000
        || client_id.len() != 36
        || uuid::Uuid::parse_str(client_id).is_err()
        || subject.contains(char::is_control)
        || subject.len() > 2048
        || body.len() > 1_048_576
    {
        return Err(MailError::InvalidDraft);
    }
    Ok(seen.len())
}

impl Outgoing {
    pub fn validate(&self) -> Result<(), MailError> {
        let count = validate_fields(
            [&self.to, &self.cc, &self.bcc],
            &self.client_id,
            &self.subject,
            &self.body,
        )?;
        if count == 0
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

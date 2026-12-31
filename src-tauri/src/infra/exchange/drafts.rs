//! Draft-only ActiveSync 16.x Sync. Never include Email2:Send, even for
//! an existing message. Delivery is a separate, reviewed operation.
use super::{client, collection, field, versioned_transport, wbxml, HEADER};
use crate::domain::pages::{
    calendar::{Account, CalendarError},
    mail::{outgoing::ServerDraft, MailCursor, MailError},
};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

fn supported(versions: &str) -> Option<&'static str> {
    ["16.1", "16.0"]
        .into_iter()
        .find(|v| versions.split(',').any(|value| value.trim() == *v))
}

pub(super) fn version(
    account: &Account,
    cancel: &AtomicBool,
) -> Result<Option<&'static str>, CalendarError> {
    if cancel.load(Ordering::Acquire) {
        return Err(CalendarError::Detached);
    }
    let login = &account.credentials;
    let (agent, _, auth) = client(login)?;
    let url = format!("https://{}/Microsoft-Server-ActiveSync", login.server);
    let response = agent
        .options(&url)
        .header("User-Agent", "Kibo/0.1")
        .header("Authorization", auth.as_str())
        .config()
        .timeout_global(Some(Duration::from_secs(15)))
        .build()
        .call()
        .map_err(|_| CalendarError::Network)?;
    match response.status().as_u16() {
        200 => Ok(response
            .headers()
            .get("MS-ASProtocolVersions")
            .and_then(|v| v.to_str().ok())
            .and_then(supported)),
        401 => Err(CalendarError::Auth),
        403 => Err(CalendarError::Denied),
        500..=599 => Err(CalendarError::Network),
        _ => Ok(None),
    }
}

fn write(folder: &str, key: &str, draft: &ServerDraft) -> Vec<u8> {
    let mut b = HEADER.to_vec();
    b.extend([0x45, 0x5c, 0x4f]);
    field(&mut b, 11, key);
    field(&mut b, 18, folder);
    field(&mut b, 19, "0");
    b.push(0x56);
    if let Some(id) = &draft.id {
        b.push(0x48); // Change. Default conflict resolution keeps the server version.
        field(&mut b, 13, id);
    } else {
        b.push(0x47); // Add
        field(&mut b, 12, &draft.client_id);
    }
    b.extend([0x5d, 0, 2]);
    for (tag, values) in [(0x16, &draft.to), (0x17, &draft.cc)] {
        field(&mut b, tag, &values.join(", "));
    }
    field(&mut b, 0x14, &draft.subject);
    b.extend([0, 22]);
    field(&mut b, 0x16, &draft.bcc.join(", "));
    b.extend([0, 17, 0x4a]);
    field(&mut b, 6, "1");
    field(&mut b, 11, &draft.body);
    b.extend([1; 7]);
    b
}

fn confirm(bytes: &[u8], folder: &str, draft: &ServerDraft) -> Result<String, MailError> {
    let uncertain = |_| MailError::DraftUnconfirmed;
    let root = wbxml::decode(bytes).map_err(uncertain)?;
    let c = collection(&root, folder).map_err(uncertain)?;
    let items = c.get(6).map(|r| r.children.as_slice()).unwrap_or_default();
    match (draft.id.as_deref(), items) {
        (None, [add])
            if add.tag == 7
                && add.value(12) == Ok(draft.client_id.as_str())
                && add.value(14) == Ok("1")
                && add.value(13).is_ok() =>
        {
            ()
        }
        (Some(_), []) => (),
        (Some(id), [change]) if change.tag == 8 && change.value(13) == Ok(id) => {
            if change.value(14) != Ok("1") {
                return Err(MailError::DraftConflict);
            }
        }
        _ => return Err(MailError::DraftUnconfirmed),
    }
    Ok(c.value(11).map_err(uncertain)?.to_owned())
}

pub fn save(
    account: &Account,
    cancel: &AtomicBool,
    cursor: &mut MailCursor,
    draft: &ServerDraft,
) -> Result<(), MailError> {
    if account.policy_key.is_empty() {
        return Err(MailError::Access);
    }
    let folder = cursor.drafts.as_deref().ok_or(MailError::DraftVersion)?;
    let current = folder == cursor.folder;
    let protocol = if current {
        cursor.draft_version
    } else {
        version(account, cancel)?
    }
    .ok_or(MailError::DraftVersion)?;
    let post = versioned_transport(
        &account.credentials,
        &account.device,
        cancel,
        1_048_576,
        protocol,
    )?;
    let key = if current {
        cursor.key.clone()
    } else {
        let bytes = post("Sync", &super::request(folder, "0"), &account.policy_key)?;
        let root = wbxml::decode(&bytes)?;
        collection(&root, folder)?.value(11)?.to_owned()
    };
    let bytes =
        post("Sync", &write(folder, &key, draft), &account.policy_key).map_err(|e| match e {
            CalendarError::Network | CalendarError::Protocol => MailError::DraftUnconfirmed,
            other => other.into(),
        })?;
    let next = confirm(&bytes, folder, draft)?;
    if current {
        cursor.key = next;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn draft() -> ServerDraft {
        ServerDraft {
            session: "s".into(),
            id: None,
            client_id: uuid::Uuid::new_v4().to_string(),
            to: vec![],
            cc: vec![],
            bcc: vec!["private@example.org".into()],
            subject: "План".into(),
            body: "Текст".into(),
        }
    }

    #[test]
    fn only_draft_capable_versions_and_no_send_tag() {
        assert_eq!(supported("12.0,14.1"), None);
        assert_eq!(supported("14.1, 16.0,16.1"), Some("16.1"));
        assert_eq!(supported("16.0"), Some("16.0"));
        let mut d = draft();
        for id in [None, Some("m".to_owned())] {
            d.id = id;
            d.validate().unwrap();
            let root = wbxml::decode(&write("drafts", "k", &d)).unwrap();
            let c = root.require(28).unwrap().require(15).unwrap();
            assert_eq!(c.value(18), Ok("drafts"));
            let op = c
                .require(22)
                .unwrap()
                .require(if d.id.is_some() { 8 } else { 7 })
                .unwrap();
            let data = op.require(29).unwrap();
            assert!(op.get(0x1617).is_none() && data.get(0x1617).is_none());
            assert_eq!(data.value(0x1616), Ok("private@example.org"));
            assert_eq!(data.value(0x214), Ok("План"));
            assert_eq!(data.require(0x110a).unwrap().value(0x110b), Ok("Текст"));
        }
        d.bcc.clear();
        d.validate().unwrap();
        d.subject.push('\0');
        assert!(d.validate().is_err());
    }

    #[test]
    fn add_requires_matching_confirmation_and_conflicts_are_not_success() {
        let mut d = draft();
        let mut b = HEADER.to_vec();
        b.extend([0x45, 0x5c, 0x4f]);
        field(&mut b, 11, "next");
        field(&mut b, 18, "drafts");
        field(&mut b, 14, "1");
        let mut add = b.clone();
        add.extend([0x46, 0x47]);
        field(&mut add, 12, &d.client_id);
        field(&mut add, 13, "m");
        field(&mut add, 14, "1");
        add.extend([1; 5]);
        assert_eq!(confirm(&add, "drafts", &d).unwrap(), "next");
        assert!(confirm(&add, "wrong", &d).is_err());
        assert!(confirm(&add, "drafts", &draft()).is_err());
        d.id = Some("m".into());
        b.extend([0x46, 0x48]);
        field(&mut b, 13, "m");
        field(&mut b, 14, "7");
        b.extend([1; 5]);
        assert!(matches!(
            confirm(&b, "drafts", &d),
            Err(MailError::DraftConflict)
        ));
    }
}

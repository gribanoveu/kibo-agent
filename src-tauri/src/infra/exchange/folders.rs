//! FolderHierarchy uses its own SyncKey, independent of message Sync.
use super::{field, transport, wbxml, HEADER};
use crate::domain::pages::{
    calendar::Account,
    mail::{folders::FolderChange, MailError},
};
use std::sync::atomic::AtomicBool;

fn request(key: &str, change: &FolderChange) -> (&'static str, Vec<u8>) {
    let (cmd, tag) = match change {
        FolderChange::Create { .. } => ("FolderCreate", 0x53),
        FolderChange::Rename { .. } => ("FolderUpdate", 0x55),
        FolderChange::Delete { .. } => ("FolderDelete", 0x54),
    };
    let mut b = HEADER.to_vec();
    b.extend([0, 7, tag]);
    field(&mut b, 0x12, key);
    match change {
        FolderChange::Create { parent, name } => {
            field(&mut b, 9, parent);
            field(&mut b, 7, name);
            field(&mut b, 10, "12");
        }
        FolderChange::Rename { id, parent, name } => {
            field(&mut b, 8, id);
            field(&mut b, 9, parent);
            field(&mut b, 7, name);
        }
        FolderChange::Delete { id } => field(&mut b, 8, id),
    }
    b.push(1);
    (cmd, b)
}

fn confirm(bytes: &[u8], change: &FolderChange) -> Result<Option<String>, MailError> {
    let root = wbxml::decode(bytes).map_err(|_| MailError::FolderUnconfirmed)?;
    let tag = match change {
        FolderChange::Create { .. } => 0x713,
        FolderChange::Rename { .. } => 0x715,
        FolderChange::Delete { .. } => 0x714,
    };
    if root.tag != tag {
        return Err(MailError::FolderUnconfirmed);
    }
    match root.value(0x70c) {
        Ok("1") => {}
        Ok("2")
            if matches!(
                change,
                FolderChange::Create { .. } | FolderChange::Rename { .. }
            ) =>
        {
            return Err(MailError::FolderExists)
        }
        Ok("140" | "141" | "142" | "143" | "144" | "145") => return Err(MailError::Access),
        Ok(_) => return Err(MailError::FolderChanged),
        Err(_) => return Err(MailError::FolderUnconfirmed),
    }
    if !matches!(root.value(0x712), Ok(key) if key != "0") {
        return Err(MailError::FolderUnconfirmed);
    }
    // The window starts a new FolderSync and opens the confirmed destination.
    match change {
        FolderChange::Create { .. } => match root.value(0x708) {
            Ok(id) if id != "0" => Ok(Some(id.into())),
            _ => Err(MailError::FolderUnconfirmed),
        },
        FolderChange::Rename { id, .. } => Ok(Some(id.clone())),
        FolderChange::Delete { .. } => Ok(None),
    }
}

pub fn edit(
    account: &Account,
    token: &AtomicBool,
    key: &str,
    change: &FolderChange,
) -> Result<Option<String>, MailError> {
    if account.policy_key.is_empty() {
        return Err(MailError::Access);
    }
    let post = transport(&account.credentials, &account.device, token, 65_536)?;
    let (cmd, bytes) = request(key, change);
    let response =
        post(cmd, &bytes, &account.policy_key).map_err(|err| match MailError::from(err) {
            MailError::Network | MailError::Protocol => MailError::FolderUnconfirmed,
            other => other,
        })?;
    confirm(&response, change)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn hierarchy_commands_use_their_own_key_and_require_a_matching_confirmation() {
        let create = FolderChange::Create {
            parent: "0".into(),
            name: "Архив".into(),
        };
        let rename = FolderChange::Rename {
            id: "a".into(),
            parent: "in".into(),
            name: "Q1".into(),
        };
        let delete = FolderChange::Delete { id: "a".into() };
        for (change, cmd, tag) in [
            (&create, "FolderCreate", 0x53),
            (&rename, "FolderUpdate", 0x55),
            (&delete, "FolderDelete", 0x54),
        ] {
            let (operation, bytes) = request("tree", change);
            assert_eq!(operation, cmd);
            let root = wbxml::decode(&bytes).unwrap();
            assert_eq!(root.tag, 0x700 + u16::from(tag - 0x40));
            assert_eq!(root.value(0x712), Ok("tree"));
            if tag == 0x53 {
                assert_eq!(root.value(0x70a), Ok("12"));
                assert_eq!(root.value(0x709), Ok("0"));
            } else {
                assert_eq!(root.value(0x708), Ok("a"));
            }
            if tag == 0x55 {
                assert_eq!(root.value(0x709), Ok("in"));
            }
            if tag == 0x54 {
                assert_eq!(root.children.len(), 2);
            }
            let mut response = HEADER.to_vec();
            response.extend([0, 7, tag]);
            field(&mut response, 12, "1");
            field(&mut response, 18, "next");
            if tag == 0x53 {
                field(&mut response, 8, "a");
            }
            response.push(1);
            assert_eq!(
                confirm(&response, change).unwrap(),
                (tag != 0x54).then(|| "a".into())
            );
            response[6] = 0x56;
            assert!(matches!(
                confirm(&response, change),
                Err(MailError::FolderUnconfirmed)
            ));
        }
    }
}

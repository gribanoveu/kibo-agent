//! A bounded read-only Inbox snapshot. A fresh SyncKey belongs only to this
//! request. No client Commands, read receipts, MIME, attachments or HTML.
use super::{
    collection, field, folder_id, folder_request, transport, wbxml, ActiveSync, Node, Result, BAD,
    HEADER,
};
use crate::domain::pages::{
    calendar::{Account, CalendarError},
    mail::{Inbox, MailSource, Message},
};
use std::{collections::HashMap, sync::atomic::AtomicBool};

impl MailSource for ActiveSync {
    fn inbox(&self, account: &Account, cancel: &AtomicBool) -> Result<Inbox> {
        if account.policy_key.is_empty() {
            return Err(CalendarError::Policy);
        }
        let post = transport(&account.credentials, &account.device, cancel)?;
        read(|cmd, bytes| post(cmd, bytes, &account.policy_key))
    }
}

fn request(folder: &str, key: &str) -> Vec<u8> {
    let mut b = HEADER.to_vec();
    b.extend([0x45, 0x5c, 0x4f]);
    field(&mut b, 0x0b, key);
    field(&mut b, 0x12, folder);
    if key != "0" {
        field(&mut b, 0x13, "1");
        field(&mut b, 0x15, "50");
        b.push(0x57);
        field(&mut b, 0x18, "3"); // one week
        b.extend([0, 17, 0x45]);
        field(&mut b, 6, "1"); // AirSyncBase plain text
        field(&mut b, 7, "32768");
        b.extend([1, 0, 0, 1]);
    }
    b.extend([1, 1, 1]);
    b
}

fn update(message: &mut Message, data: &Node) -> Result<()> {
    if let Some(sender) = data.get(0x218) {
        message.sender.clone_from(&sender.text);
    }
    if let Some(subject) = data.get(0x214) {
        message.subject.clone_from(&subject.text);
    }
    if let Some(received) = data.get(0x20f) {
        message.received = chrono::DateTime::parse_from_rfc3339(&received.text)
            .ok()
            .map(|t| t.timestamp_millis());
    }
    if let Some(read) = data.get(0x215) {
        message.read = read.text == "1";
    }
    if let Some(body) = data.get(0x110a) {
        message.text.clear();
        message.truncated = body.get(0x110d).is_some_and(|n| n.text == "1");
        if body.value(0x1106)? == "1" {
            if let Some(text) = body.get(0x110b) {
                message.text = text.text.chars().take(32768).collect();
                message.truncated |= message.text.len() < text.text.len();
            }
        }
    }
    Ok(())
}

pub(super) fn read(mut send: impl FnMut(&str, &[u8]) -> Result<Vec<u8>>) -> Result<Inbox> {
    let folder = folder_id(&send("FolderSync", &folder_request())?, "2")?;
    let mut key = String::from("0");
    let mut rows = HashMap::<String, Message>::new();
    let mut partial = false;
    // Initial key exchange, then at most two windows. Exchange can send fewer
    // than requested, so MoreAvailable, not the row count, decides completeness.
    for _ in 0..3 {
        let initial = key == "0";
        let bytes = send("Sync", &request(&folder, &key))?;
        if bytes.is_empty() && !initial {
            partial = false;
            break;
        }
        let root = wbxml::decode(&bytes)?;
        let c = collection(&root, &folder)?;
        let next = c.value(0x0b)?;
        partial = c.get(0x14).is_some();
        if partial && next == key {
            return Err(BAD);
        }
        if let Some(commands) = c.get(0x16) {
            for op in &commands.children {
                let id = op.value(0x0d)?;
                match op.tag {
                    7 => {
                        let mut message = Message {
                            id: id.into(),
                            ..Default::default()
                        };
                        update(&mut message, op.require(0x1d)?)?;
                        rows.insert(id.into(), message);
                    }
                    8 => {
                        if let Some(message) = rows.get_mut(id) {
                            update(message, op.require(0x1d)?)?;
                        }
                    }
                    9 | 0x21 => {
                        rows.remove(id);
                    }
                    _ => return Err(BAD),
                }
            }
        }
        key = next.to_owned();
        if !initial && !partial {
            break;
        }
    }
    let mut messages: Vec<_> = rows.into_values().collect();
    messages.sort_by(|a, b| b.received.cmp(&a.received).then_with(|| a.id.cmp(&b.id)));
    partial |= messages.len() > 100;
    messages.truncate(100);
    Ok(Inbox { messages, partial })
}

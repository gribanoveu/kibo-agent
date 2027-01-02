//! Mail Sync uses plain text. Formatted bodies and inline images are separate requests.
use super::{
    collection, field, folder_changes, folder_request, versioned_transport, wbxml, ActiveSync, Node, Result,
    BAD, HEADER,
};
use crate::domain::pages::{
    calendar::{Account, CalendarError},
    mail::{Inbox, MailChange as Change, MailCursor, MailFolder, MailRequest, MailSource, Message, Period},
};
use std::{collections::HashMap, sync::atomic::AtomicBool};

impl MailSource for ActiveSync {
    fn execute(
        &self,
        account: &Account,
        cancel: &AtomicBool,
        cursor: &mut MailCursor,
        request: &MailRequest,
    ) -> Result<Inbox> {
        if account.policy_key.is_empty() {
            return Err(CalendarError::Policy);
        }
        if matches!(request, MailRequest::Open { .. }) && cursor.drafts.as_ref() == Some(&cursor.folder) {
            cursor.draft_version = super::version_16(account, cancel)?;
        }
        let post = versioned_transport(&account.credentials, &account.device, cancel, 8_388_608,
            cursor.draft_version.unwrap_or("14.1"))?;
        let send = |cmd: &str, bytes: &[u8]| post(cmd, bytes, &account.policy_key);
        match request {
            MailRequest::Move {
                ids, destination, ..
            } => move_items(&cursor.folder, destination, ids, send),
            MailRequest::Addresses { .. } => {
                let batch = Inbox { addresses: addresses(send)?, ..Default::default() };
                Ok(batch)
            }
            MailRequest::SetMany { ids, change, .. } => changes(cursor, ids, *change, send),
            MailRequest::SetRead { id, read, .. } => change(cursor, id, Change::Read(*read), send),
            MailRequest::SetFlag { id, flagged, .. } => {
                change(cursor, id, Change::Flag(*flagged), send)
            }
            MailRequest::Html { id, .. } => {
                let bytes = send("ItemOperations", &fetch(&cursor.folder, id, "2"))?;
                formatted(&bytes, &cursor.folder, id)
            }
            MailRequest::Inline { id, attachment, .. } => {
                let file = cursor.inline(id, attachment).ok_or(BAD)?;
                Ok(Inbox {
                    inline_bytes: Some(super::attachment::inline(file, send)?),
                    ..Default::default()
                })
            }
            MailRequest::Body { id, .. } => read(cursor, Some(id), send),
            MailRequest::More { .. } | MailRequest::Open { .. } => read(cursor, None, send),
        }
    }
}

fn move_items(
    folder: &str,
    destination: &str,
    ids: &[String],
    send: impl FnOnce(&str, &[u8]) -> Result<Vec<u8>>,
) -> Result<Inbox> {
    let mut b = HEADER.to_vec();
    b.extend([0, 5, 0x45]); // Move:MoveItems
    for id in ids {
        b.push(0x46);
        field(&mut b, 7, id);
        field(&mut b, 8, folder);
        field(&mut b, 9, destination);
        b.push(1);
    }
    b.push(1);
    let root = wbxml::decode(&send("MoveItems", &b)?)?;
    if root.tag != 0x505 {
        return Err(BAD);
    }
    let mut batch = Inbox::default();
    // Results can arrive out of order. Only status 3 confirms a move.
    for id in ids {
        let mut responses = root
            .children
            .iter()
            .filter(|n| n.tag == 0x50a && n.value(0x507).ok() == Some(id.as_str()));
        if let Some(item) = responses.next() {
            if responses.next().is_none()
                && item.value(0x50b).ok() == Some("3")
                && item.value(0x50c).is_ok()
            {
                batch.removed.push(id.clone());
            }
        }
    }
    if batch.removed.is_empty() {
        return Err(BAD);
    }
    Ok(batch)
}

pub(super) fn addresses(send: impl FnOnce(&str, &[u8]) -> Result<Vec<u8>>) -> Result<Vec<String>> {
    let mut b = HEADER.to_vec();
    b.extend([0, 18, 0x45, 0x5d, 7, 1, 1]); // Settings/UserInformation/Get
    let root = wbxml::decode(&send("Settings", &b)?)?;
    let mut addresses = Vec::new();
    collect_addresses(root.require(0x121d)?.require(0x1207)?, &mut addresses);
    Ok(addresses)
}

fn collect_addresses(node: &Node, addresses: &mut Vec<String>) {
    if matches!(node.tag, 0x121f | 0x1223) && node.text.contains('@') {
        let address = node.text.trim().to_owned();
        if node.tag == 0x1223 { addresses.insert(0, address); } else { addresses.push(address); }
    }
    for child in &node.children {
        collect_addresses(child, addresses);
    }
}

fn write_change(b: &mut Vec<u8>, id: &str, change: Change) -> Message {
    b.push(0x48); // AirSync:Change
    field(b, 0x0d, id);
    b.extend([0x5d, 0, 2]); // ApplicationData / Email
    let mut patch = Message {
        id: id.into(),
        ..Default::default()
    };
    match change {
        Change::Read(read) => {
            field(b, 0x15, if read { "1" } else { "0" });
            patch.read = Some(read);
        }
        Change::Flag(flagged) => {
            if flagged {
                b.push(0x7a); // Email:Flag
                field(b, 0x3b, "2");
                field(b, 0x3d, "Follow up");
                b.push(1);
            } else {
                b.push(0x3a); // Empty Flag clears follow-up.
            }
            patch.flagged = Some(flagged);
        }
    }
    b.extend([1, 1, 0, 0]); // Close ApplicationData and Change, restore AirSync.
    patch
}

fn change(
    cursor: &mut MailCursor,
    id: &str,
    change: Change,
    send: impl FnOnce(&str, &[u8]) -> Result<Vec<u8>>,
) -> Result<Inbox> {
    let key = cursor.key.clone();
    let batch = changes(cursor, &[id.to_owned()], change, send)?;
    if batch.messages.is_empty() {
        cursor.key = key;
        return Err(BAD);
    }
    Ok(batch)
}

fn changes(
    cursor: &mut MailCursor,
    ids: &[String],
    change: Change,
    send: impl FnOnce(&str, &[u8]) -> Result<Vec<u8>>,
) -> Result<Inbox> {
    let mut b = HEADER.to_vec();
    b.extend([0x45, 0x5c, 0x4f]);
    field(&mut b, 0x0b, &cursor.key);
    field(&mut b, 0x12, &cursor.folder);
    field(&mut b, 0x13, "0"); // GetChanges off: preserve the pending page.
    b.push(0x56); // Commands
    let mut messages: Vec<_> = ids.iter().map(|id| write_change(&mut b, id, change)).collect();
    b.extend([1; 4]);

    let root = wbxml::decode(&send("Sync", &b)?)?;
    let c = collection(&root, &cursor.folder)?;
    // Sync normally omits successful changes. Only explicit failures are excluded.
    let mut seen = std::collections::HashSet::new();
    if let Some(responses) = c.get(6) {
        for item in &responses.children {
            let id = item.value(13)?;
            if item.tag != 8 || !ids.iter().any(|sent| sent == id) || !seen.insert(id) {
                return Err(BAD);
            }
            if item.value(14)? != "1" {
                messages.retain(|message| message.id != id);
            }
        }
    }
    if c.get(0x16)
        .is_some_and(|commands| !commands.children.is_empty())
    {
        return Err(BAD);
    }
    cursor.key = c.value(0x0b)?.to_owned();
    Ok(Inbox {
        messages,
        ..Default::default()
    })
}

fn request(cursor: &MailCursor) -> Vec<u8> {
    let folder = &cursor.folder;
    let key = cursor.key.as_str();
    let period = cursor.period;
    let mut b = HEADER.to_vec();
    b.extend([0x45, 0x5c, 0x4f]);
    field(&mut b, 0x0b, key);
    field(&mut b, 0x12, folder);
    if key != "0" {
        field(&mut b, 0x13, "1");
        field(&mut b, 0x15, "50");
        b.push(0x57);
        field(
            &mut b,
            0x18,
            match period {
                Period::Week => "3",
                Period::Month => "5",
                Period::All => "0",
            },
        );
        b.extend([0, 17, 0x45]);
        field(&mut b, 6, "1"); // AirSyncBase plain text
        field(&mut b, 7, if cursor.metadata_only { "0" } else { "32768" });
        b.extend([1, 0, 0, 1]);
    }
    b.extend([1, 1, 1]);
    b
}

pub(super) fn update(message: &mut Message, data: &Node) -> Result<()> {
    if let Ok(conversation) = data.value(0x1609) {
        message.conversation = Some(conversation.to_owned());
    }
    if let Some(index) = data.get(0x160a).filter(|n| n.opaque && !n.text.is_empty()) {
        message.conversation_index = Some(index.text.clone());
    }
    if let Some(sender) = data.get(0x218) {
        message.sender = Some(sender.text.clone());
    }
    if let Some(recipient) = data.get(0x216).or_else(|| data.get(0x211)) {
        message.recipient = Some(recipient.text.clone());
    }
    if let Some(cc) = data.get(0x217) {
        message.cc = Some(cc.text.clone());
    }
    if let Some(reply) = data.get(0x219) {
        message.reply_to = Some(reply.text.clone());
    }
    if let Some(subject) = data.get(0x214) {
        message.subject = Some(subject.text.clone());
    }
    if let Some(received) = data.get(0x20f) {
        message.received = chrono::DateTime::parse_from_rfc3339(&received.text)
            .ok()
            .map(|t| t.timestamp_millis());
    }
    if let Some(flag) = data.get(0x23a) {
        message.flagged = Some(flag.value(0x23b).ok() == Some("2"));
    }
    if let Some(read) = data.get(0x215) {
        message.read = Some(read.text == "1");
    }
    if let Some(files) = data.get(0x110e) {
        message.attachments = Some(super::attachment::list(files));
    }
    if let Some(body) = data.get(0x110a) {
        message.truncated = Some(body.get(0x110d).is_some_and(|n| n.text == "1"));
        message.text = Some(if body.value(0x1106)? == "1" {
            body.get(0x110b).map(|n| n.text.clone()).unwrap_or_default()
        } else {
            String::new()
        });
    }
    Ok(())
}

fn folders(root: &Node) -> Result<Vec<MailFolder>> {
    let mut list = Vec::new();
    for f in &root.require(0x70e)?.children {
        if f.tag != 0x70f {
            continue;
        }
        let kind = match f.value(0x70a)?.parse::<u8>() {
            Ok(k @ (1..=6 | 12)) => k,
            _ => continue,
        };
        let id = f.value(0x708)?.to_owned();
        list.push(MailFolder {
            name: f
                .get(0x707)
                .map(|n| n.text.clone())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| id.clone()),
            parent: f.get(0x709).map(|n| n.text.clone()).filter(|v| v != "0"),
            id,
            kind,
        });
    }
    Ok(list)
}

pub(super) fn fetch(folder: &str, id: &str, kind: &str) -> Vec<u8> {
    let mut b = HEADER.to_vec();
    b.extend([0, 20, 0x45, 0x46]); // ItemOperations / Fetch
    field(&mut b, 7, "Mailbox");
    b.extend([0, 0]);
    field(&mut b, 0x12, folder);
    field(&mut b, 0x0d, id);
    b.extend([0, 20, 0x48, 0, 17, 0x45]); // Options / BodyPreference
    field(&mut b, 6, kind);
    b.extend([1, 1, 1, 1]);
    b
}

pub(super) fn properties<'a>(root: &'a Node, folder: &str, id: &str) -> Result<&'a Node> {
    if root.tag != 0x1405 || root.value(0x140d)? != "1" {
        return Err(BAD);
    }
    let item = root.require(0x140e)?.require(0x1406)?;
    if item.value(0x140d)? != "1" || item.value(0x12)? != folder || item.value(0x0d)? != id {
        return Err(BAD);
    }
    item.require(0x140b)
}

fn formatted(bytes: &[u8], folder: &str, id: &str) -> Result<Inbox> {
    let root = wbxml::decode(bytes)?;
    let props = properties(&root, folder, id)?;
    let body = props.require(0x110a)?;
    if body.value(0x1106)? != "2" || body.value(0x110d) == Ok("1") {
        return Err(BAD);
    }
    let html = body.value(0x110b)?;
    if html.len() > 1_048_576 {
        return Err(BAD);
    }
    // Keep the Fetch identity even when there are no attachments. The reader
    // compares it with Sync before displaying HTML or applying the file list.
    let mut fetched = Message {
        id: id.into(),
        ..Default::default()
    };
    update(&mut fetched, props)?;
    Ok(Inbox {
        html: Some(html.to_owned()),
        messages: vec![Message {
            id: fetched.id,
            conversation: fetched.conversation,
            sender: fetched.sender,
            subject: fetched.subject,
            received: fetched.received,
            attachments: fetched.attachments,
            ..Default::default()
        }],
        ..Default::default()
    })
}

fn full_message(bytes: &[u8], folder: &str, id: &str) -> Result<Message> {
    let root = wbxml::decode(bytes)?;
    let mut message = Message {
        id: id.into(),
        ..Default::default()
    };
    update(&mut message, properties(&root, folder, id)?)?;
    if message.text.as_deref().is_none_or(str::is_empty) || message.truncated == Some(true) {
        return Err(BAD);
    }
    Ok(message)
}

pub(super) fn read(
    cursor: &mut MailCursor,
    body: Option<&str>,
    mut send: impl FnMut(&str, &[u8]) -> Result<Vec<u8>>,
) -> Result<Inbox> {
    let mut batch = Inbox::default();
    if let Some(id) = body {
        let bytes = send("ItemOperations", &fetch(&cursor.folder, id, "1"))?;
        batch
            .messages
            .push(full_message(&bytes, &cursor.folder, id)?);
        return Ok(batch);
    }
    if cursor.key.is_empty() {
        let tree = folder_changes(&send("FolderSync", &folder_request())?)?;
        cursor.hierarchy_key = tree.value(0x712).ok().filter(|key| *key != "0").map(str::to_owned);
        batch.folders = folders(&tree)?;
        let folder = batch
            .folders
            .iter()
            .find(|f| {
                if cursor.folder.is_empty() {
                    f.kind == 2
                } else {
                    f.id == cursor.folder
                }
            })
            .ok_or(CalendarError::Denied)?;
        if cursor.draft_version.is_some() && folder.kind != 3 {
            return Err(CalendarError::Detached);
        }
        cursor.folder.clone_from(&folder.id);
        cursor.key = "0".into();
    }
    let mut rows = HashMap::<String, Message>::new();
    let mut removed = std::collections::HashSet::new();
    // Two windows per click, plus the initial handshake only on Open.
    let pages = if cursor.key == "0" { 3 } else { 2 };
    for _ in 0..pages {
        let initial = cursor.key == "0";
        let bytes = send("Sync", &request(cursor))?;
        if bytes.is_empty() && !initial {
            cursor.more = false;
            break;
        }
        let root = wbxml::decode(&bytes)?;
        let c = collection(&root, &cursor.folder)?;
        let next = c.value(0x0b)?;
        cursor.more = c.get(0x14).is_some();
        if cursor.more && next == cursor.key {
            return Err(BAD);
        }
        if let Some(commands) = c.get(0x16) {
            for op in &commands.children {
                let id = op.value(0x0d)?;
                match op.tag {
                    7 | 8 => {
                        if op.tag == 7 {
                            cursor.ids.insert(id.into());
                            removed.remove(id);
                        }
                        if cursor.ids.contains(id) {
                            let message = rows.entry(id.into()).or_insert_with(|| Message {
                                id: id.into(),
                                ..Default::default()
                            });
                            let data = op.require(0x1d)?;
                            if cursor.metadata_only {
                                message.read = data.get(0x215).map(|n| n.text == "1");
                                if let Some(date) = data.get(0x20f) {
                                    message.received =
                                        chrono::DateTime::parse_from_rfc3339(&date.text)
                                            .ok()
                                            .map(|d| d.timestamp_millis());
                                }
                            } else {
                                update(message, data)?;
                                if op.tag == 7 {
                                    message.invitation = super::invitations::parse(data);
                                }
                                if cursor.draft_version.is_some() {
                                    message.bcc = data.get(0x1616).map(|n| n.text.clone());
                                    message.editable_draft = Some(
                                        op.tag == 7 && data.value(0x1615) == Ok("1")
                                        && data.get(0x1116).is_none_or(|n| n.text == "1")
                                        && data.get(0x110e).is_none()
                                        && data.get(0x110a).is_some_and(|body| body.value(0x1106) == Ok("1"))
                                        && message.truncated != Some(true)
                                    );
                                }
                            }
                        }
                    }
                    9 | 0x21 => {
                        cursor.ids.remove(id);
                        rows.remove(id);
                        removed.insert(id.to_owned());
                    }
                    _ => return Err(BAD),
                }
            }
        }
        cursor.key = next.to_owned();
        if !initial && !cursor.more {
            break;
        }
    }
    batch.messages = rows.into_values().collect();
    batch.removed = removed.into_iter().collect();
    Ok(batch)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bulk_sync_restores_the_air_sync_page_and_keeps_only_successes() {
        let mut cursor = MailCursor { folder: "box".into(), key: "a".into(), more: true, ..Default::default() };
        let ids = ["one".into(), "two".into()];
        let batch = changes(&mut cursor, &ids, Change::Flag(true), |_, bytes| {
            let root = wbxml::decode(bytes)?;
            let commands = root.require(0x1c)?.require(15)?.require(0x16)?;
            assert_eq!(commands.children.len(), 2);
            for (item, id) in commands.children.iter().zip(&ids) {
                assert_eq!(item.tag, 8);
                assert_eq!(item.value(13)?, id);
                assert_eq!(item.require(0x1d)?.require(0x23a)?.value(0x23b)?, "2");
            }
            let mut b = HEADER.to_vec();
            b.extend([0x45, 0x5c, 0x4f]);
            field(&mut b, 11, "b");
            field(&mut b, 18, "box");
            field(&mut b, 14, "1");
            b.extend([0x46, 0x48]);
            field(&mut b, 13, "two");
            field(&mut b, 14, "8");
            b.extend([1; 5]);
            Ok(b)
        }).unwrap();
        assert_eq!(batch.messages.len(), 1);
        assert_eq!(batch.messages[0].id, "one");
        assert_eq!(batch.messages[0].flagged, Some(true));
        assert_eq!(cursor.key, "b");
        assert!(cursor.more);
    }

    #[test]
    fn drafts_require_complete_plain_text_and_preserve_bcc() {
        for (native, truncated, expected) in [("1","0",true),("2","0",false),("1","1",false)] {
            let mut cursor = MailCursor { folder: "drafts".into(), key: "key".into(),
                draft_version: Some("16.1"), ..Default::default() };
            let batch = read(&mut cursor, None, |_, _| {
                let mut b = HEADER.to_vec();
                b.extend([0x45,0x5c,0x4f]);
                field(&mut b,11,"next");
                field(&mut b,18,"drafts");
                field(&mut b,14,"1");
                b.extend([0x56,0x47]);
                field(&mut b,13,"m");
                b.extend([0x5d,0,22]);
                field(&mut b,21,"1");
                field(&mut b,22,"hidden@example.org");
                b.extend([0,17]);
                field(&mut b,22,native);
                b.push(0x4a);
                field(&mut b,6,"1");
                field(&mut b,11,"Body");
                field(&mut b,13,truncated);
                b.extend([1;7]);
                Ok(b)
            }).unwrap();
            assert_eq!(batch.messages[0].editable_draft,Some(expected));
            assert_eq!(batch.messages[0].bcc.as_deref(),Some("hidden@example.org"));
        }
    }

    #[test]
    fn background_sync_does_not_request_body_text() {
        let c = MailCursor {
            key: "k".into(),
            folder: "in".into(),
            metadata_only: true,
            ..Default::default()
        };
        let root = wbxml::decode(&request(&c)).unwrap();
        let options = root
            .require(28)
            .unwrap()
            .require(15)
            .unwrap()
            .require(23)
            .unwrap();
        assert_eq!(options.value(24), Ok("3"));
        assert_eq!(options.require(0x1105).unwrap().value(0x1107), Ok("0"));
    }

    #[test]
    fn move_only_removes_confirmed_source_ids() {
        let ids = ["a".to_string(), "b".to_string(), "c".to_string()];
        let result = move_items("in", "trash", &ids, |cmd, bytes| {
            assert_eq!(cmd, "MoveItems");
            let root = wbxml::decode(bytes)?;
            assert_eq!(root.tag, 0x505);
            assert_eq!(root.children.len(), 3);
            for (item, id) in root.children.iter().zip(&ids) {
                assert_eq!(item.tag, 0x506);
                assert_eq!(item.value(0x507)?, id);
                assert_eq!(item.value(0x508)?, "in");
                assert_eq!(item.value(0x509)?, "trash");
            }
            let mut b = HEADER.to_vec();
            b.extend([0, 5, 0x45]);
            for (id, status) in [("b", "1"), ("other", "3"), ("a", "3")] {
                b.push(0x4a);
                field(&mut b, 7, id);
                field(&mut b, 11, status);
                field(&mut b, 12, "new-id");
                b.push(1);
            }
            b.push(1);
            Ok(b)
        })
        .unwrap();
        assert_eq!(result.removed, ["a"]);
        assert!(move_items("in", "trash", &ids, |_, _| Ok(vec![])).is_err());
    }

    #[test]
    fn recipient_fields_and_account_aliases_stay_separate() {
        let mut b = HEADER.to_vec();
        b.extend([0, 2, 0x45]);
        field(&mut b, 0x16, "to@example.com");
        field(&mut b, 0x17, "copy@example.com");
        field(&mut b, 0x19, "reply@example.com");
        b.push(1);
        let mut m = Message::default();
        update(&mut m, &wbxml::decode(&b).unwrap()).unwrap();
        assert_eq!(m.recipient.as_deref(), Some("to@example.com"));
        assert_eq!(m.cc.as_deref(), Some("copy@example.com"));
        assert_eq!(m.reply_to.as_deref(), Some("reply@example.com"));
        let mut b = HEADER.to_vec();
        b.extend([0, 18, 0x47, 0x5e]);
        field(&mut b, 0x23, "me@example.com");
        field(&mut b, 0x1f, "alias@example.com");
        b.extend([1, 1]);
        let mut addresses = vec![];
        collect_addresses(&wbxml::decode(&b).unwrap(), &mut addresses);
        assert_eq!(addresses, ["me@example.com", "alias@example.com"]);
    }

    #[test]
    fn follow_up_round_trips_without_changing_read_state() {
        let mut cursor = MailCursor {
            key: "1".into(),
            folder: "in".into(),
            ..Default::default()
        };
        for flagged in [true, false] {
            let result = change(&mut cursor, "m", Change::Flag(flagged), |cmd, bytes| {
                assert_eq!(cmd, "Sync");
                let root = wbxml::decode(bytes)?;
                let data = root
                    .require(28)?
                    .require(15)?
                    .require(22)?
                    .require(8)?
                    .require(29)?;
                assert_eq!(data.children.len(), 1);
                let flag = data.require(0x23a)?;
                if flagged {
                    assert_eq!(flag.value(0x23b)?, "2");
                    assert_eq!(flag.value(0x23d)?, "Follow up");
                } else {
                    assert!(flag.children.is_empty());
                }
                let mut m = Message {
                    read: Some(false),
                    ..Default::default()
                };
                update(&mut m, data)?;
                assert_eq!(m.flagged, Some(flagged));
                assert_eq!(m.read, Some(false));
                let mut b = HEADER.to_vec();
                b.extend([0x45, 0x5c, 0x4f]);
                field(&mut b, 11, if flagged { "2" } else { "3" });
                field(&mut b, 18, "in");
                field(&mut b, 14, "1");
                b.extend([1; 3]);
                Ok(b)
            })
            .unwrap();
            assert_eq!(result.messages[0].flagged, Some(flagged));
            assert_eq!(result.messages[0].read, None);
        }
    }

    #[test]
    fn read_flag_only_advances_the_key_on_success_and_preserves_paging() {
        let mut cursor = MailCursor {
            key: "a".into(),
            folder: "box".into(),
            more: true,
            ..Default::default()
        };
        for (flag, failed) in [(true, true), (true, false), (false, false)] {
            let previous = cursor.key.clone();
            let next = if flag { "b" } else { "c" };
            let result = change(&mut cursor, "m", Change::Read(flag), |cmd, bytes| {
                assert_eq!(cmd, "Sync");
                let root = wbxml::decode(bytes)?;
                let c = root.require(0x1c)?.require(15)?;
                assert_eq!(c.value(11)?, previous);
                assert_eq!(c.value(18)?, "box");
                assert_eq!(c.value(19)?, "0");
                let change = c.require(0x16)?.require(8)?;
                assert_eq!(change.value(13)?, "m");
                let data = change.require(0x1d)?;
                assert_eq!(data.children.len(), 1);
                assert_eq!(data.value(0x215)?, if flag { "1" } else { "0" });
                let mut b = HEADER.to_vec();
                b.extend([0x45, 0x5c, 0x4f]);
                field(&mut b, 11, next);
                field(&mut b, 18, "box");
                field(&mut b, 14, "1");
                if failed {
                    b.extend([0x46, 0x48]);
                    field(&mut b, 13, "m");
                    field(&mut b, 14, "8");
                    b.extend([1, 1]);
                }
                b.extend([1; 3]);
                Ok(b)
            });
            assert!(cursor.more);
            if failed {
                assert!(result.is_err());
                assert_eq!(cursor.key, previous);
            } else {
                assert_eq!(result.unwrap().messages[0].read, Some(flag));
                assert_eq!(cursor.key, next);
            }
        }
    }

    #[test]
    fn formatted_fetch_checks_message_and_keeps_plain_preview_separate() {
        let req = wbxml::decode(&fetch("in", "m", "2")).unwrap();
        assert_eq!(
            req.require(0x1406)
                .unwrap()
                .require(0x1408)
                .unwrap()
                .require(0x1105)
                .unwrap()
                .value(0x1106),
            Ok("2")
        );
        let mut b = HEADER.to_vec();
        b.extend([0, 20, 0x45]);
        field(&mut b, 13, "1");
        b.extend([0x4e, 0x46]);
        field(&mut b, 13, "1");
        b.extend([0, 0]);
        field(&mut b, 18, "in");
        field(&mut b, 13, "m");
        b.extend([0, 20, 0x4b, 0, 2]);
        field(&mut b, 0x14, "Subject");
        field(&mut b, 0x18, "Alex");
        field(&mut b, 0x0f, "2026-12-31T12:00:00Z");
        b.extend([0, 17, 0x4a]);
        field(&mut b, 6, "2");
        field(&mut b, 11, "<b>hi</b>");
        b.extend([1; 5]);
        assert!(formatted(&b, "in", "other").is_err());
        assert!(full_message(&b, "in", "m").is_err());
        let result = formatted(&b, "in", "m").unwrap();
        assert_eq!(result.html.as_deref(), Some("<b>hi</b>"));
        assert!(formatted(&b, "other-folder", "m").is_err());
        assert_eq!(result.messages.len(), 1);
        let fetched = &result.messages[0];
        assert_eq!(fetched.id, "m");
        assert_eq!(fetched.subject.as_deref(), Some("Subject"));
        assert_eq!(fetched.sender.as_deref(), Some("Alex"));
        assert!(fetched.received.is_some());
        assert!(fetched.text.is_none());
        assert!(fetched.attachments.is_none());
    }

    #[test]
    fn binary_conversations_do_not_depend_on_utf8() {
        let mut b = HEADER.to_vec();
        b.extend([0x5d, 0, 22, 0x49, 0xc3, 16]);
        b.extend([255; 16]);
        b.extend([1, 1]);
        let mut m = Message::default();
        update(&mut m, &wbxml::decode(&b).unwrap()).unwrap();
        assert_eq!(m.conversation.as_deref(), Some("/////////////////////w=="));
    }

    #[test]
    fn conversation_paths_preserve_binary_reply_levels_and_ignore_partial_levels() {
        for (len, expected) in [(5, Some("01ff000204")), (10, Some("01ff0002040001020304")), (9, None)] {
            let mut b = HEADER.to_vec();
            b.extend([0x5d, 0, 22, 0x4a, 0xc3, len]);
            b.extend(&[1, 255, 0, 2, 4, 0, 1, 2, 3, 4][..usize::from(len)]);
            b.extend([1, 1]);
            let mut message = Message::default();
            update(&mut message, &wbxml::decode(&b).unwrap()).unwrap();
            assert_eq!(message.conversation_index.as_deref(), expected);
            let json = serde_json::to_value(&message).unwrap();
            assert_eq!(json["conversationIndex"].as_str(), expected);
        }
    }

    #[test]
    fn fetch_is_bound_to_the_requested_message_and_plain_text() {
        let request = wbxml::decode(&fetch("box", "m", "1")).unwrap();
        let item = request.require(0x1406).unwrap();
        assert_eq!(item.value(0x12), Ok("box"));
        assert_eq!(item.value(0x0d), Ok("m"));
        assert_eq!(
            item.require(0x1408)
                .unwrap()
                .require(0x1105)
                .unwrap()
                .value(0x1106),
            Ok("1")
        );
        let mut b = HEADER.to_vec();
        b.extend([0, 20, 0x45]);
        field(&mut b, 13, "1");
        b.extend([0x4e, 0x46]);
        field(&mut b, 13, "1");
        b.extend([0, 0]);
        field(&mut b, 0x12, "box");
        field(&mut b, 13, "m");
        b.extend([0, 20, 0x4b, 0, 17, 0x4a]);
        field(&mut b, 6, "1");
        field(&mut b, 11, "Complete");
        b.extend([1, 1, 1, 1, 1]);
        assert_eq!(
            full_message(&b, "box", "m").unwrap().text.as_deref(),
            Some("Complete")
        );
        assert!(full_message(&b, "box", "other").is_err());
    }
}

//! ActiveSync 14.1 Search. Search LongId is not a Sync ServerId. Never
//! register these results in the live folder's cursor or attachment map.
use super::{check, field, mail, transport, wbxml, Result, BAD, HEADER};
use crate::domain::pages::{
    calendar::{Account, CalendarError},
    mail::{
        search::{Contact, Hit, Hits, Search},
        Message,
    },
};
use std::sync::atomic::AtomicBool;

pub fn execute(account: &Account, cancel: &AtomicBool, search: &Search) -> Result<Hits> {
    if account.policy_key.is_empty() {
        return Err(CalendarError::Policy);
    }
    let post = transport(&account.credentials, &account.device, cancel, 8_388_608)?;
    let bytes = post("Search", &request(search), &account.policy_key)?;
    response(&bytes, search)
}

fn request(search: &Search) -> Vec<u8> {
    let mut b = HEADER.to_vec();
    b.extend([0, 15, 0x45, 0x47]); // Search / Store
    if search.directory {
        field(&mut b, 8, "GAL");
        field(&mut b, 9, search.query.trim());
        b.push(0x4a);
        field(&mut b, 11, "0-7");
    } else {
        field(&mut b, 8, "Mailbox");
        b.extend([0x49, 0x53, 0, 0]); // Query / And / AirSync
        field(&mut b, 0x10, "Email");
        b.extend([0, 15]);
        field(&mut b, 0x15, search.query.trim());
        b.extend([1, 1, 0x4a]);
        if search.offset == 0 {
            b.push(0x19);
        } // RebuildResults
        b.push(0x17); // DeepTraversal without CollectionId covers the mailbox
        field(
            &mut b,
            11,
            &format!("{}-{}", search.offset, search.offset + 24),
        );
        b.extend([0, 17, 0x45]);
        field(&mut b, 6, "1");
        field(&mut b, 7, "32768");
        b.push(1);
    }
    b.extend([1, 1, 1]);
    b
}

fn response(bytes: &[u8], search: &Search) -> Result<Hits> {
    let root = wbxml::decode(bytes)?;
    if root.tag != 0xf05 {
        return Err(BAD);
    }
    check(root.value(0xf0c)?)?;
    let store = root.require(0xf0d)?.require(0xf07)?;
    check(store.value(0xf0c)?)?;
    let mut hits = Hits::default();
    let results = store.children.iter().filter(|n| n.tag == 0xf0e);
    for result in results {
        let props = result.require(0xf0f)?;
        if search.directory {
            let Some(mut contact) = Contact::new(
                props.value(0x1005).unwrap_or_default(),
                props.value(0x100f).unwrap_or_default(),
            ) else {
                continue;
            };
            if !hits
                .contacts
                .iter()
                .any(|c| c.address.eq_ignore_ascii_case(&contact.address))
            {
                // GAL code page 16. Optional details vary by directory and account.
                let detail = |token| props.value(token).unwrap_or_default().trim().to_owned();
                contact.phone = detail(0x1006);
                contact.office = detail(0x1007);
                contact.title = detail(0x1008);
                contact.company = detail(0x1009);
                contact.mobile = detail(0x100e);
                hits.contacts.push(contact);
            }
            if hits.contacts.len() == 8 {
                break;
            }
        } else {
            let mut message = Message {
                id: uuid::Uuid::new_v4().to_string(),
                ..Default::default()
            };
            mail::update(&mut message, props)?;
            let long_id = result.value(0xf18).ok().map(str::to_owned);
            hits.messages.push(Hit {
                message,
                search_folder: result.value(0x12).ok().map(str::to_owned),
                can_reply: long_id.is_some(),
                long_id,
            });
            if hits.messages.len() == 25 {
                break;
            }
        }
    }
    if !hits.messages.is_empty() {
        let next = search.offset + hits.messages.len() as u32;
        let total = store.value(0xf10).ok().and_then(|v| v.parse::<u32>().ok());
        if next <= 9999 && total.is_some_and(|n| n > next) {
            hits.next = Some(next);
        }
    }
    Ok(hits)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn query(directory: bool) -> Search {
        Search {
            directory,
            offset: 0,
            session: "s".into(),
            query: "План".into(),
        }
    }

    #[test]
    fn search_scopes_and_paging() {
        let mut q = query(false);
        let root = wbxml::decode(&request(&q)).unwrap();
        let store = root.require(0xf07).unwrap();
        assert_eq!(store.value(0xf08), Ok("Mailbox"));
        let and = store.require(0xf09).unwrap().require(0xf13).unwrap();
        assert_eq!(and.value(0x10), Ok("Email"));
        assert_eq!(and.value(0xf15), Ok("План"));
        let options = store.require(0xf0a).unwrap();
        assert!(options.get(0xf17).is_some() && options.get(0xf19).is_some());
        assert_eq!(options.require(0x1105).unwrap().value(0x1106), Ok("1"));
        q.offset = 25;
        let root = wbxml::decode(&request(&q)).unwrap();
        let options = root.require(0xf07).unwrap().require(0xf0a).unwrap();
        assert_eq!(options.value(0xf0b), Ok("25-49"));
        assert!(options.get(0xf19).is_none());
        let root = wbxml::decode(&request(&query(true))).unwrap();
        let store = root.require(0xf07).unwrap();
        assert_eq!(store.value(0xf08), Ok("GAL"));
        assert_eq!(store.value(0xf09), Ok("План"));
    }

    fn envelope(status: &str) -> Vec<u8> {
        let mut b = HEADER.to_vec();
        b.extend([0, 15, 0x45]);
        field(&mut b, 12, "1");
        b.extend([0x4d, 0x47]);
        field(&mut b, 12, status);
        b
    }

    #[test]
    fn directory_rejects_bad_addresses_and_duplicates() {
        let mut b = envelope("1");
        for email in ["a@example.org", "A@example.org", "x", "a@b\r\nTo: other"] {
            b.extend([0x4e, 0x4f, 0, 16]);
            field(&mut b, 5, "Петров Иван");
            field(&mut b, 6, "101");
            field(&mut b, 7, " 401 ");
            field(&mut b, 8, "Developer");
            field(&mut b, 9, "Company");
            field(&mut b, 14, "+123");
            field(&mut b, 15, email);
            b.extend([1, 1, 0, 15]);
        }
        b.extend([1, 1, 1]);
        let hits = response(&b, &query(true)).unwrap();
        assert_eq!(hits.contacts.len(), 1);
        assert_eq!(hits.contacts[0].name, "Петров Иван");
        let person = &hits.contacts[0];
        assert_eq!(person.title, "Developer");
        assert_eq!(person.company, "Company");
        assert_eq!(person.office, "401");
        assert_eq!(person.phone, "101");
        assert_eq!(person.mobile, "+123");
        assert!(hits.messages.is_empty());
    }

    #[test]
    fn mailbox_reads_plain_text_without_exposing_long_ids() {
        let mut b = envelope("1");
        b.push(0x4e);
        field(&mut b, 0x18, "server-token");
        b.extend([0, 0]);
        field(&mut b, 0x12, "archive");
        b.extend([0, 15, 0x4f, 0, 2]);
        field(&mut b, 0x14, "Тема");
        b.extend([0, 17, 0x4a]);
        field(&mut b, 6, "1");
        field(&mut b, 11, "Привет");
        b.extend([1, 0x4e, 0x4f]);
        field(&mut b, 0x10, "report.pdf");
        field(&mut b, 0x11, "file-token");
        b.extend([1, 1, 1, 1, 0, 15]);
        field(&mut b, 16, "3");
        b.extend([1, 1, 1]);
        let hits = response(&b, &query(false)).unwrap();
        assert_eq!(hits.messages[0].message.text.as_deref(), Some("Привет"));
        let hit = &hits.messages[0];
        assert_eq!(hit.long_id.as_deref(), Some("server-token"));
        assert_eq!(hit.search_folder.as_deref(), Some("archive"));
        let json = serde_json::to_string(&hits).unwrap();
        assert!(json.contains("report.pdf") && json.contains("canReply"));
        assert!(!json.contains("server-token") && !json.contains("file-token"));
        assert_eq!(hits.next, Some(1));
        let mut denied = envelope("5");
        denied.extend([1, 1, 1]);
        assert!(response(&denied, &query(false)).is_err());
    }
}

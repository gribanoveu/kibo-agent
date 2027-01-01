//! ActiveSync 14.1 requires a separate SendMail after a successful calendar Add.
use super::{collection, field, items, mail, outgoing, transport, wbxml, HEADER, STANDARD};
use crate::domain::pages::{
    calendar::{Account, Result as CalendarResult},
    mail::{
        meeting::{Created, Delivery, Meeting},
        MailError,
    },
};
use base64::Engine;
use chrono::{DateTime, Utc};
use std::sync::atomic::AtomicBool;

fn line(out: &mut String, mut text: &str) {
    let mut width = 75;
    while text.len() > width {
        while !text.is_char_boundary(width) {
            width -= 1;
        }
        out.push_str(&text[..width]);
        out.push_str("\r\n ");
        text = &text[width..];
        width = 74;
    }
    out.push_str(text);
    out.push_str("\r\n");
}

fn escape(s: &str) -> String {
    s.replace('\\', "\\\\")
        .replace("\r\n", "\n")
        .replace(['\r', '\n'], "\\n")
        .replace(';', "\\;")
        .replace(',', "\\,")
}

fn address(s: &str) -> String {
    url::form_urlencoded::byte_serialize(s.as_bytes())
        .collect::<String>()
        .replace("%40", "@")
}

struct Event<'a> {
    draft: &'a Meeting,
    uid: String,
    stamp: String,
    start: String,
    end: String,
}

impl Event<'_> {
    fn invitation(&self, organizer: &str) -> Vec<u8> {
        let d = self.draft;
        let mut ics = String::from("BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Kibo//Mail//EN\r\nMETHOD:REQUEST\r\nBEGIN:VEVENT\r\nSEQUENCE:0\r\n");
        for (key, value) in [
            ("UID", &self.uid),
            ("DTSTAMP", &self.stamp),
            ("DTSTART", &self.start),
            ("DTEND", &self.end),
        ] {
            line(&mut ics, &format!("{key}:{value}"));
        }
        for (key, value) in [
            ("SUMMARY", &d.subject),
            ("LOCATION", &d.location),
            ("DESCRIPTION", &d.body),
        ] {
            line(&mut ics, &format!("{key}:{}", escape(value)));
        }
        line(
            &mut ics,
            &format!("ORGANIZER:mailto:{}", address(organizer)),
        );
        for guest in &d.attendees {
            line(
                &mut ics,
                &format!(
                    "ATTENDEE;ROLE=REQ-PARTICIPANT;RSVP=TRUE:mailto:{}",
                    address(guest)
                ),
            );
        }
        ics.push_str("END:VEVENT\r\nEND:VCALENDAR\r\n");
        let mut mime = format!("To: {}\r\n", d.attendees.join(",\r\n "));
        outgoing::subject_header(&mut mime, &d.subject);
        mime.push_str("Content-Type: text/calendar; charset=UTF-8; method=REQUEST\r\nContent-Transfer-Encoding: base64\r\n\r\n");
        outgoing::encoded_lines(&mut mime, &STANDARD.encode(ics));
        let mut b = HEADER.to_vec();
        b.extend([0, 21, 0x45]);
        field(&mut b, 17, &self.uid);
        b.push(8);
        outgoing::append_mime(&mut b, &mime);
        b
    }

    fn add(&self, folder: &str, key: &str) -> Vec<u8> {
        let d = self.draft;
        let mut b = HEADER.to_vec();
        b.extend([0x45, 0x5c, 0x4f]);
        field(&mut b, 11, key);
        field(&mut b, 18, folder);
        field(&mut b, 19, "0");
        b.extend([0x56, 0x47]);
        field(&mut b, 12, &self.uid);
        b.extend([0x5d, 0, 4]);
        field(&mut b, 5, &STANDARD.encode([0u8; 172]));
        field(&mut b, 6, "0");
        if !d.attendees.is_empty() {
            b.push(0x47);
            for guest in &d.attendees {
                b.push(0x48);
                field(&mut b, 9, guest);
                field(&mut b, 10, guest);
                field(&mut b, 0x2a, "1");
                b.push(1);
            }
            b.push(1);
        }
        field(&mut b, 13, "2");
        field(&mut b, 0x11, &self.stamp);
        field(&mut b, 0x12, &self.end);
        if !d.location.is_empty() {
            field(&mut b, 0x17, &d.location);
        }
        field(&mut b, 0x18, if d.attendees.is_empty() { "0" } else { "1" });
        field(&mut b, 0x26, &d.subject);
        field(&mut b, 0x27, &self.start);
        field(&mut b, 0x28, &self.uid);
        b.extend([0, 17, 0x4a]);
        field(&mut b, 6, "1");
        field(&mut b, 11, &d.body);
        b.extend([1; 7]);
        b
    }
}

fn submit(
    draft: &Meeting,
    folder: &str,
    key: &str,
    mut post: impl FnMut(&str, &[u8]) -> CalendarResult<Vec<u8>>,
) -> Result<Created, MailError> {
    if folder.is_empty() || key.is_empty() || key == "0" {
        return Err(MailError::MeetingBusy);
    }
    let time = |ms| {
        DateTime::<Utc>::from_timestamp_millis(ms)
            .map(|t| t.format("%Y%m%dT%H%M%SZ").to_string())
            .ok_or(MailError::MeetingInput)
    };
    let event = Event {
        draft,
        uid: uuid::Uuid::new_v4().simple().to_string(),
        stamp: time(Utc::now().timestamp_millis())?,
        start: time(draft.start)?,
        end: time(draft.end)?,
    };
    let invitation = if draft.attendees.is_empty() {
        None
    } else {
        let addresses = mail::addresses(&mut post)?;
        Some(event.invitation(draft.organizer(&addresses)?))
    };
    let add = event.add(folder, key);
    let root = wbxml::decode(&add)?;
    let entry = items::entry(
        root.require(28)?
            .require(15)?
            .require(22)?
            .require(7)?
            .require(29)?,
    )?;
    let mut confirmed = || -> CalendarResult<_> {
        let response = wbxml::decode(&post("Sync", &add)?)?;
        let c = collection(&response, folder)?;
        let [item] = c.require(6)?.children.as_slice() else {
            return Err(super::BAD);
        };
        if item.tag != 7 || item.value(12)? != event.uid || item.value(14)? != "1" {
            return Err(super::BAD);
        }
        Ok((c.value(11)?.to_owned(), item.value(13)?.to_owned()))
    };
    let (cursor, id) = (confirmed)().map_err(|_| MailError::MeetingUnconfirmed)?;
    let delivery = match invitation {
        None => Delivery::Personal,
        Some(bytes) => match post("SendMail", &bytes) {
            Ok(reply) if outgoing::confirm(&reply, 0x1505).is_ok() => Delivery::Sent,
            _ => Delivery::Unconfirmed,
        },
    };
    Ok(Created {
        cursor,
        id,
        entry,
        delivery,
    })
}

pub fn create(
    account: &Account,
    token: &AtomicBool,
    draft: &Meeting,
) -> Result<Created, MailError> {
    if account.policy_key.is_empty() {
        return Err(MailError::Access);
    }
    let post = transport(&account.credentials, &account.device, token, 65536)?;
    submit(
        draft,
        &account.cache.folder,
        &account.cache.cursor,
        |cmd, data| post(cmd, data, &account.policy_key),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    fn draft() -> Meeting {
        Meeting {
            session: "test".into(),
            subject: "Тема".repeat(32),
            location: "Room 1".into(),
            body: "a,b;\nATTENDEE:bad".into(),
            start: 1893456000000,
            end: 1893457800000,
            attendees: vec!["a@example.org".into()],
        }
    }
    fn simulate(d: &Meeting, mismatch: bool, fail: bool) -> Result<Created, MailError> {
        let mut uid = String::new();
        let mut sends = 0;
        let result = submit(d, "cal", "1", |cmd, data| {
            let root = wbxml::decode(data)?;
            let mut b = HEADER.to_vec();
            match cmd {
                "Settings" => {
                    assert!(!d.attendees.is_empty());
                    b.extend([0, 18, 0x45, 0x5d, 0x47]);
                    field(&mut b, 0x1f, "owner@example.org");
                    b.extend([1; 3]);
                }
                "Sync" => {
                    let add = root.require(28)?.require(15)?.require(22)?.require(7)?;
                    let event = add.require(29)?;
                    uid = event.value(0x428)?.to_owned();
                    assert_eq!(event.value(0x427)?, "20300101T000000Z");
                    assert_eq!(event.get(0x407).is_some(), !d.attendees.is_empty());
                    b.extend([0x45, 0x5c, 0x4f]);
                    field(&mut b, 11, "2");
                    field(&mut b, 18, "cal");
                    field(&mut b, 14, "1");
                    b.extend([0x46, 0x47]);
                    field(&mut b, 12, if mismatch { "other" } else { add.value(12)? });
                    field(&mut b, 13, "new");
                    field(&mut b, 14, "1");
                    b.extend([1; 5]);
                }
                "SendMail" => {
                    sends += 1;
                    let mime = root.value(0x1510)?;
                    let encoded = mime.split_once("\r\n\r\n").unwrap().1.replace("\r\n", "");
                    let ics = String::from_utf8(STANDARD.decode(encoded).unwrap()).unwrap();
                    assert!(ics.lines().all(|l| l.len() <= 75));
                    let ics = ics.replace("\r\n ", "");
                    assert!(ics.contains(&format!("UID:{uid}\r\n")));
                    assert!(ics
                        .contains("ATTENDEE;ROLE=REQ-PARTICIPANT;RSVP=TRUE:mailto:a@example.org"));
                    assert!(ics.contains(r"DESCRIPTION:a\,b\;\nATTENDEE:bad"));
                    if fail {
                        return Err(super::super::BAD);
                    }
                    return Ok(vec![]);
                }
                _ => panic!(),
            }
            Ok(b)
        });
        assert_eq!(sends, usize::from(!mismatch && !d.attendees.is_empty()));
        result
    }
    #[test]
    fn only_a_matching_add_can_send_one_invitation() {
        let mut d = draft();
        assert!(matches!(
            simulate(&d, true, false),
            Err(MailError::MeetingUnconfirmed)
        ));
        assert_eq!(
            simulate(&d, false, true).unwrap().delivery,
            Delivery::Unconfirmed
        );
        assert_eq!(simulate(&d, false, false).unwrap().delivery, Delivery::Sent);
        d.attendees.clear();
        assert_eq!(
            simulate(&d, false, false).unwrap().delivery,
            Delivery::Personal
        );
    }
    #[test]
    fn rejects_self_duplicates_and_injection() {
        let mut d = draft();
        d.validate(0).unwrap();
        assert!(d.organizer(&["A@example.org".into()]).is_err());
        d.attendees.push("A@example.org".into());
        assert!(d.validate(0).is_err());
        d.attendees.clear();
        d.subject.push_str("\r\nBcc: other@example.org");
        assert!(d.validate(0).is_err());
    }
}

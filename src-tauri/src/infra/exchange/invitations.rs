//! An invitation is an Email meeting request, never a guess based on a
//! subject or an .ics attachment. RequestId belongs to the synced inbox.
use super::{field, version_16, versioned_transport, wbxml, Node, HEADER};
use crate::domain::pages::{
    calendar::{Account, CalendarError},
    mail::{meeting::Cancellation, Attendance, Invitation, MailError, MeetingReply},
};
use base64::Engine;
use std::sync::atomic::AtomicBool;

// MS-ASEMAIL 4.3. Never normalize an exception's identifier into its master.
fn cancellation_uid(meeting: &Node) -> Option<String> {
    if let Ok(value) = meeting.value(0x234) {
        if value.len() > 4096 {
            return None;
        }
        let bytes = super::STANDARD.decode(value).ok()?;
        if bytes.get(..16)?
            != [
                4, 0, 0, 0, 130, 0, 224, 0, 116, 197, 183, 16, 26, 130, 224, 8,
            ]
            || bytes.get(16..20)? != [0; 4]
        {
            return None;
        }
        let size = u32::from_le_bytes(bytes.get(36..40)?.try_into().ok()?) as usize;
        let data = bytes.get(40..)?;
        if data.len() != size || data.is_empty() {
            return None;
        }
        if data.starts_with(b"vCal-Uid") {
            let uid = data
                .strip_prefix(b"vCal-Uid\x01\0\0\0")?
                .strip_suffix(&[0])?;
            let uid = std::str::from_utf8(uid).ok()?;
            return (!uid.is_empty() && !uid.chars().any(char::is_control)).then(|| uid.to_owned());
        }
        use std::fmt::Write;
        let mut uid = String::new();
        for byte in bytes {
            write!(uid, "{byte:02X}").ok()?;
        }
        return Some(uid);
    }
    meeting.value(0x428).ok().map(str::to_owned)
}

pub(super) fn parse(data: &Node) -> Option<Invitation> {
    let class = data.value(0x213).ok()?;
    let cancelled = class.eq_ignore_ascii_case("IPM.Schedule.Meeting.Canceled");
    if !cancelled && !class.eq_ignore_ascii_case("IPM.Schedule.Meeting.Request") {
        return None;
    }
    let meeting = data.get(0x222)?;
    let timestamp = |tag| {
        chrono::DateTime::parse_from_rfc3339(meeting.value(tag).ok()?)
            .ok()
            .map(|d| d.timestamp_millis())
    };
    let start = timestamp(0x231)?;
    let end = timestamp(0x21e)?;
    if end <= start {
        return None;
    }
    let instance = meeting.get(0x21f).map(|n| n.text.as_str()).unwrap_or("0");
    let series = instance == "1" || meeting.get(0x227).is_some();
    let occurrence = !matches!(instance, "0" | "1") || meeting.get(0x224).is_some();
    let cancellation = if cancelled && !occurrence && (!series || instance == "1") {
        cancellation_uid(meeting).map(|uid| Cancellation { uid, start, series })
    } else {
        None
    };
    Some(Invitation {
        cancelled,
        removable: cancellation.is_some(),
        cancellation,
        start,
        end,
        organizer: meeting.value(0x223).unwrap_or_default().into(),
        location: meeting.value(0x221).unwrap_or_default().into(),
        response_requested: meeting.get(0x226).is_none_or(|n| n.text == "1"),
        all_day: meeting.value(0x21a) == Ok("1"),
        series,
        // Never answer for an entire series when the request describes an exception.
        occurrence,
    })
}

fn request(folder: &str, reply: &MeetingReply) -> Vec<u8> {
    let mut b = HEADER.to_vec();
    b.extend([0, 8, 0x47, 0x49]); // MeetingResponse / Request
    field(
        &mut b,
        12,
        match reply.attendance {
            Attendance::Accept => "1",
            Attendance::Tentative => "2",
            Attendance::Decline => "3",
        },
    );
    field(&mut b, 6, folder);
    field(&mut b, 8, &reply.id);
    if reply.notify {
        b.push(0x12);
    } // SendResponse
    b.extend([1, 1]);
    b
}

fn confirm(bytes: &[u8], id: &str) -> Result<(), MailError> {
    let root = wbxml::decode(bytes).map_err(|_| MailError::ReplyUnconfirmed)?;
    let [result] = root.children.as_slice() else {
        return Err(MailError::ReplyUnconfirmed);
    };
    if root.tag != 0x807 || result.tag != 0x80a || result.value(0x808) != Ok(id) {
        return Err(MailError::ReplyUnconfirmed);
    }
    match result.value(0x80b) {
        Ok("1") => Ok(()),
        Ok("2") => Err(MailError::Invitation),
        _ => Err(MailError::ReplyUnconfirmed),
    }
}

pub fn respond(
    account: &Account,
    token: &AtomicBool,
    folder: &str,
    reply: &MeetingReply,
) -> Result<(), MailError> {
    if account.policy_key.is_empty() {
        return Err(MailError::Access);
    }
    let version = if reply.notify {
        version_16(account, token)?.ok_or(MailError::NotifyUnavailable)?
    } else {
        "14.1"
    };
    let post = versioned_transport(
        &account.credentials,
        &account.device,
        token,
        65_536,
        version,
    )?;
    let bytes = post(
        "MeetingResponse",
        &request(folder, reply),
        &account.policy_key,
    )
    .map_err(|error| match error {
        CalendarError::Network | CalendarError::Protocol => MailError::ReplyUnconfirmed,
        other => other.into(),
    })?;
    confirm(&bytes, &reply.id)
}

pub(super) fn delete_request(folder: &str, key: &str, id: &str) -> Vec<u8> {
    let mut b = HEADER.to_vec();
    b.extend([0x45, 0x5c, 0x4f]);
    field(&mut b, 11, key);
    field(&mut b, 18, folder);
    field(&mut b, 19, "0");
    b.extend([0x56, 0x49]); // Commands / Delete
    field(&mut b, 13, id);
    b.extend([1, 1, 1, 1, 1]);
    b
}

pub(super) fn deleted(bytes: &[u8], folder: &str, key: &str) -> super::Result<String> {
    let root = wbxml::decode(bytes)?;
    let c = super::collection(&root, folder)?;
    let next = c.value(11)?;
    // MS-ASCMD 2.2.3.42.2: only failed deletions appear under Responses.
    if next == key || c.get(6).is_some_and(|r| !r.children.is_empty()) || c.get(22).is_some() {
        return Err(super::BAD);
    }
    Ok(next.to_owned())
}

pub fn remove_cancelled(
    account: &Account,
    token: &AtomicBool,
    id: &str,
) -> Result<String, MailError> {
    let cache = &account.cache;
    if account.policy_key.is_empty()
        || cache.folder.is_empty()
        || cache.cursor.is_empty()
        || cache.cursor == "0"
        || id.is_empty()
    {
        return Err(MailError::Detached);
    }
    let post = super::transport(&account.credentials, &account.device, token, 65536)?;
    let bytes = delete_request(&cache.folder, &cache.cursor, id);
    post("Sync", &bytes, &account.policy_key)
        .and_then(|bytes| deleted(&bytes, &cache.folder, &cache.cursor))
        .map_err(|_| MailError::RemovalUnconfirmed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_structured_meeting_requests_offer_a_response() {
        let mut b = HEADER.to_vec();
        b.extend([0x5d, 0, 2]);
        field(&mut b, 0x13, "IPM.Schedule.Meeting.Request");
        b.push(0x62);
        field(&mut b, 0x31, "2026-12-31T10:00:00.000Z");
        field(&mut b, 0x1e, "2026-12-31T11:00:00.000Z");
        field(&mut b, 0x21, "Room 2");
        field(&mut b, 0x23, "Alex <alex@example.org>");
        field(&mut b, 0x26, "0");
        field(&mut b, 0x1f, "1");
        b.extend([1, 1]);
        let mut data = wbxml::decode(&b).unwrap();
        let invite = parse(&data).unwrap();
        assert_eq!(invite.end - invite.start, 3_600_000);
        assert!(invite.series && !invite.occurrence && !invite.response_requested);
        assert_eq!(invite.location, "Room 2");
        data.children[1].children.push(Node {
            tag: 0x224,
            ..Default::default()
        });
        assert!(parse(&data).unwrap().occurrence);
        data.children[0].text = "IPM.Schedule.Meeting.Canceled".into();
        let cancel = parse(&data).unwrap();
        assert!(cancel.cancelled && cancel.occurrence && !cancel.removable);
        for class in ["IPM.Note", "IPM.Schedule.Meeting.Resp.Pos"] {
            data.children[0].text = class.into();
            assert!(parse(&data).is_none());
        }
    }

    #[test]
    fn cancellation_ids_preserve_vcal_case_and_reject_individual_exceptions() {
        let mut bytes = vec![
            4, 0, 0, 0, 130, 0, 224, 0, 116, 197, 183, 16, 26, 130, 224, 8,
        ];
        bytes.resize(36, 0);
        let data = b"vCal-Uid\x01\0\0\0Event-ABC\0";
        bytes.extend((data.len() as u32).to_le_bytes());
        bytes.extend(data);
        let uid = |b: &[u8]| {
            cancellation_uid(&Node {
                children: vec![Node {
                    tag: 0x234,
                    text: super::super::STANDARD.encode(b),
                    ..Default::default()
                }],
                ..Default::default()
            })
        };
        assert_eq!(uid(&bytes).as_deref(), Some("Event-ABC"));
        bytes[16] = 7;
        assert!(uid(&bytes).is_none());
        bytes[16] = 0;
        bytes[40] = 42;
        assert!(uid(&bytes)
            .unwrap()
            .starts_with("040000008200E00074C5B7101A82E008"));
        bytes.pop();
        assert!(uid(&bytes).is_none());
    }

    #[test]
    fn sync_delete_needs_a_new_key_and_no_failed_deletes() {
        let request = wbxml::decode(&delete_request("calendar", "key", "calendar-item")).unwrap();
        let c = request.require(28).unwrap().require(15).unwrap();
        assert_eq!(c.value(18), Ok("calendar"));
        assert_eq!(
            c.require(22).unwrap().require(9).unwrap().value(13),
            Ok("calendar-item")
        );
        let mut b = HEADER.to_vec();
        b.extend([0x45, 0x5c, 0x4f]);
        field(&mut b, 11, "next");
        field(&mut b, 18, "calendar");
        field(&mut b, 14, "1");
        let mut good = b.clone();
        good.extend([1, 1, 1]);
        assert_eq!(deleted(&good, "calendar", "key").unwrap(), "next");
        assert!(deleted(&good, "calendar", "next").is_err());
        assert!(deleted(&good, "other", "key").is_err());
        b.extend([0x46, 0x49]);
        field(&mut b, 14, "8");
        b.extend([1, 1, 1, 1, 1]);
        assert!(deleted(&b, "calendar", "key").is_err());
    }

    #[test]
    fn reply_identity_status_and_notification_are_explicit() {
        for (attendance, code) in [
            (Attendance::Accept, "1"),
            (Attendance::Tentative, "2"),
            (Attendance::Decline, "3"),
        ] {
            for notify in [false, true] {
                let reply = MeetingReply {
                    session: "s".into(),
                    id: "m".into(),
                    attendance,
                    notify,
                };
                let root = wbxml::decode(&request("in", &reply)).unwrap();
                assert_eq!(root.tag, 0x807);
                let r = root.require(0x809).unwrap();
                assert_eq!(r.value(0x80c), Ok(code));
                assert_eq!(r.value(0x806), Ok("in"));
                assert_eq!(r.value(0x808), Ok("m"));
                assert_eq!(r.get(0x812).is_some(), notify);
            }
        }
        for status in ["1", "2", "3"] {
            let mut b = HEADER.to_vec();
            b.extend([0, 8, 0x47, 0x4a]);
            field(&mut b, 8, "m");
            field(&mut b, 11, status);
            b.extend([1, 1]);
            assert_eq!(confirm(&b, "m").is_ok(), status == "1");
            assert!(confirm(&b, "other").is_err());
        }
        assert!(confirm(&[], "m").is_err());
    }
}

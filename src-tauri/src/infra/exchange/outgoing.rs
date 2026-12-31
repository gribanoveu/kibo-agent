//! ActiveSync 14.1 ComposeMail. Exchange supplies From for the signed-in account.
use super::{field, transport, wbxml, HEADER, STANDARD};
use crate::domain::pages::{
    calendar::{Account, CalendarError},
    mail::{
        outgoing::{Outgoing, Source},
        MailError, MAX_ATTACHMENT,
    },
};
use base64::Engine;
use std::sync::atomic::AtomicBool;

pub(super) fn encoded_lines(out: &mut String, mut data: &str) {
    while !data.is_empty() {
        let (line, rest) = data.split_at(data.len().min(76));
        out.push_str(line);
        out.push_str("\r\n");
        data = rest;
    }
}

fn text_part(out: &mut String, subtype: &str, body: &str) {
    out.push_str(&format!("Content-Type: text/{subtype}; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n"));
    let text = body.replace("\r\n", "\n").replace('\r', "\n").replace('\n', "\r\n");
    encoded_lines(out, &STANDARD.encode(text));
}

fn mime(draft: &Outgoing) -> Result<String, MailError> {
    let mut out = String::new();
    for (name, addresses) in [("To", &draft.to), ("Cc", &draft.cc), ("Bcc", &draft.bcc)] {
        if !addresses.is_empty() {
            out.push_str(&format!("{name}: {}\r\n", addresses.join(",\r\n ")));
        }
    }
    subject_header(&mut out, &draft.subject);
    let boundary = &draft.client_id;

    if !draft.files.is_empty() {
        out.push_str(&format!(
            "Content-Type: multipart/mixed; boundary=\"{boundary}\"\r\n\r\n--{boundary}\r\n"
        ));
    }
    if draft.markdown {
        let mail = crate::domain::pages::mail::format::render(&draft.body)?;
        let alternative = format!("body-{boundary}");
        out.push_str(&format!("Content-Type: multipart/alternative; boundary=\"{alternative}\"\r\n\r\n--{alternative}\r\n"));
        text_part(&mut out, "plain", &mail.plain);
        out.push_str(&format!("--{alternative}\r\n"));
        text_part(&mut out, "html", &mail.html);
        out.push_str(&format!("--{alternative}--\r\n"));
    } else {
        text_part(&mut out, "plain", &draft.body);
    }
    let mut total = 0;
    for file in &draft.files {
        total += STANDARD
            .decode(&file.data)
            .map_err(|_| MailError::InvalidDraft)?
            .len();
        if total > MAX_ATTACHMENT {
            return Err(MailError::TooLarge);
        }
        let name = url::form_urlencoded::byte_serialize(file.name.as_bytes())
            .collect::<String>()
            .replace('+', "%20");
        out.push_str(&format!("--{boundary}\r\nContent-Type: application/octet-stream\r\nContent-Disposition: attachment; filename*=UTF-8''{name}\r\nContent-Transfer-Encoding: base64\r\n\r\n"));
        encoded_lines(&mut out, &file.data);
    }
    if !draft.files.is_empty() {
        out.push_str(&format!("--{boundary}--\r\n"));
    }
    Ok(out)
}


pub(super) fn subject_header(out: &mut String, mut subject: &str) {
    out.push_str("Subject:");
    // Fold RFC 2047 words only between UTF-8 characters.
    while !subject.is_empty() {
        let mut end = subject.len().min(42);
        while !subject.is_char_boundary(end) {
            end -= 1;
        }
        let (word, rest) = subject.split_at(end);
        out.push_str(&format!(" =?UTF-8?B?{}?=", STANDARD.encode(word)));
        if !rest.is_empty() {
            out.push_str("\r\n");
        }
        subject = rest;
    }
    out.push_str("\r\nMIME-Version: 1.0\r\n");
}

fn request(folder: &str, draft: &Outgoing) -> Result<(&'static str, Vec<u8>), MailError> {
    let (cmd, tag, source) = match &draft.source {
        None => ("SendMail", 0x45, None),
        Some(Source::Forward(id)) => ("SmartForward", 0x46, Some(id)),
        Some(Source::Reply(id)) => ("SmartReply", 0x47, Some(id)),
    };
    let mut b = HEADER.to_vec();
    b.extend([0, 21, tag]);
    field(&mut b, 0x11, &draft.client_id);
    b.push(8); // SaveInSentItems
    if let Some(id) = source {
        b.push(0x4b);
        if let Some(long_id) = &draft.long_id {
            field(&mut b, 14, long_id);
        } else {
            field(&mut b, 12, folder);
            field(&mut b, 13, id);
        }
        b.push(1);
    }
    append_mime(&mut b, &mime(draft)?);
    Ok((cmd, b))
}

pub(super) fn append_mime(b: &mut Vec<u8>, data: &str) {
    b.extend([0x50, 0xc3]); // MIME, opaque with a WBXML mb_u_int32 length.
    for shift in [28, 21, 14, 7, 0] {
        let n = data.len() >> shift;
        if n != 0 || shift == 0 {
            b.push((n & 127) as u8 | if shift == 0 { 0 } else { 128 });
        }
    }
    b.extend(data.as_bytes());
    b.extend([1, 1]);
}

pub(super) fn confirm(response: &[u8], tag: u16) -> Result<(), MailError> {
    if response.is_empty() {
        return Ok(());
    }
    let root = wbxml::decode(response).map_err(|_| MailError::Unconfirmed)?;
    if root.tag != tag {
        return Err(MailError::Unconfirmed);
    }
    match root.value(0x1512) {
        Ok("118") => Ok(()), // Previously sent with this ClientId.
        Ok(_) => Err(MailError::SendFailed),
        Err(_) => Err(MailError::Unconfirmed),
    }
}

pub fn submit(
    account: &Account,
    token: &AtomicBool,
    folder: &str,
    draft: &Outgoing,
) -> Result<(), MailError> {
    if account.policy_key.is_empty() {
        return Err(MailError::Access);
    }
    let post = transport(&account.credentials, &account.device, token, 65536)?;
    let (cmd, bytes) = request(folder, draft)?;
    let response = post(cmd, &bytes, &account.policy_key).map_err(|e| match e {
        CalendarError::Network | CalendarError::Protocol => MailError::Unconfirmed,
        other => other.into(),
    })?;
    confirm(&response, 0x1500 | u16::from(bytes[6] & 63))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn submit_has_fixed_recipients_source_and_binary_attachment() {
        let mut d: Outgoing = serde_json::from_value(serde_json::json!({
            "session":"s", "clientId": uuid::Uuid::new_v4().to_string(), "source":null,
            "to":["a@b.ru"],"cc":["c@d.ru"],"bcc":["secret@example.com"],
            "subject":"Привет".repeat(12),"body":"Да", "files":[{"name":"счёт.pdf","data":"AP8="}]
        }))
        .unwrap();
        d.validate().unwrap();
        for (src, cmd, tag) in [
            (None, "SendMail", 0x1505),
            (Some(Source::Reply("m".into())), "SmartReply", 0x1507),
            (Some(Source::Forward("m".into())), "SmartForward", 0x1506),
        ] {
            d.source = src;
            let (name, bytes) = request("folder", &d).unwrap();
            assert_eq!(name, cmd);
            let root = wbxml::decode(&bytes).unwrap();
            assert_eq!(root.tag, tag);
            assert_eq!(root.value(0x1511).unwrap(), d.client_id);
            assert!(root.get(0x1508).is_some());
            if d.source.is_some() {
                let s = root.require(0x150b).unwrap();
                assert_eq!(s.value(0x150c), Ok("folder"));
                assert_eq!(s.value(0x150d), Ok("m"));
            }
            let data = root.require(0x1510).unwrap();
            assert!(data.opaque);
            assert!(data.text.starts_with(
                "To: a@b.ru\r\nCc: c@d.ru\r\nBcc: secret@example.com\r\nSubject: =?UTF-8?B?"
            ));
            assert!(data.text.contains("\r\nAP8=\r\n"));
        }
        assert!(!mime(&d).unwrap().contains("multipart/alternative"));
        d.markdown = true;
        d.body = "**Да**".into();
        let data = mime(&d).unwrap();
        assert!(data.contains("multipart/mixed"));
        assert!(data.contains("multipart/alternative"));
        assert!(data.contains(&STANDARD.encode("<p><strong>Да</strong></p>")));
        assert!(data.contains(&STANDARD.encode("Да\r\n\r\n")));
        assert!(data.contains(&format!("--body-{}--\r\n--{}\r\nContent-Type: application", d.client_id, d.client_id)));
        d.long_id = Some("search-token".into());
        let (_, bytes) = request("folder", &d).unwrap();
        let root = wbxml::decode(&bytes).unwrap();
        let source = root.require(0x150b).unwrap();
        assert_eq!(source.children.len(), 1);
        assert_eq!(source.value(0x150e), Ok("search-token"));
        d.subject.push_str("\r\nCc: injected@a");
        assert!(d.validate().is_err());
    }
    #[test]
    fn only_success_or_a_previously_sent_request_is_confirmed() {
        assert!(confirm(&[], 0x1505).is_ok());
        assert!(confirm(b"?", 0x1505).is_err());
        for status in ["118", "115"] {
            let mut b = HEADER.to_vec();
            b.extend([0, 21, 0x45]);
            field(&mut b, 18, status);
            b.push(1);
            assert_eq!(confirm(&b, 0x1505).is_ok(), status == "118");
            assert!(confirm(&b, 0x1507).is_err());
        }
    }
}

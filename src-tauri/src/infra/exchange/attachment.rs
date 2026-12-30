//! ActiveSync 14.1 attachment metadata and a single non-multipart Fetch.
use super::{field, transport, wbxml, Node, HEADER};
use crate::domain::pages::{
    calendar::{Account, CalendarError},
    mail::{Attachment, MailError, MAX_ATTACHMENT},
};
use base64::{engine::general_purpose::STANDARD, Engine};
use std::{io::Write, path::Path, sync::atomic::AtomicBool};

pub(super) fn list(files: &Node) -> Vec<Attachment> {
    files
        .children
        .iter()
        .filter(|n| n.tag == 0x110f)
        .filter_map(|file| {
            let reference = file.value(0x1111).ok()?;
            let name = file.value(0x1110).unwrap_or("attachment");
            let size = file.value(0x110c).ok().and_then(|n| n.parse().ok());
            let mut item = Attachment::new(name, reference, size);
            if file.value(0x1115) == Ok("1") {
                let cid = file.value(0x1113).ok()?.trim().trim_matches(['<', '>']);
                if cid.is_empty() {
                    return None;
                }
                item.content_id = Some(cid.to_owned());
            }
            Some(item)
        })
        .collect()
}

fn request(reference: &str) -> Vec<u8> {
    let mut b = HEADER.to_vec();
    b.extend([0, 20, 0x45, 0x46]);
    field(&mut b, 7, "Mailbox");
    b.extend([0, 17]);
    field(&mut b, 0x11, reference);
    b.extend([1, 1]);
    b
}

fn decode(bytes: &[u8], file: &Attachment) -> Result<Vec<u8>, MailError> {
    let root = wbxml::decode(bytes).map_err(|_| MailError::Download)?;
    let item = root
        .get(0x140e)
        .and_then(|n| n.get(0x1406))
        .ok_or(MailError::Download)?;
    if root.tag != 0x1405
        || root.value(0x140d) != Ok("1")
        || item.value(0x140d) != Ok("1")
        || item.value(0x1111) != Ok(file.reference.as_str())
    {
        return Err(MailError::Download);
    }
    let data = item
        .get(0x140b)
        .and_then(|p| p.get(0x140c))
        .ok_or(MailError::Download)?;
    if data.text.is_empty() && (data.opaque || file.size != Some(0)) {
        return Err(MailError::Download);
    }
    let mut encoded = data.text.as_bytes().to_vec();
    encoded.retain(|c| !c.is_ascii_whitespace());
    if encoded.len() > MAX_ATTACHMENT.div_ceil(3) * 4 {
        return Err(MailError::TooLarge);
    }
    let bytes = STANDARD.decode(encoded).map_err(|_| MailError::Download)?;
    if bytes.len() > MAX_ATTACHMENT {
        return Err(MailError::TooLarge);
    }
    Ok(bytes)
}

const MAX_INLINE: usize = 4 * 1024 * 1024;

pub(super) fn inline(
    file: &Attachment,
    send: impl FnOnce(&str, &[u8]) -> super::Result<Vec<u8>>,
) -> super::Result<Vec<u8>> {
    if file.content_id.is_none() || file.size.is_some_and(|s| s > MAX_INLINE as u64) {
        return Err(super::BAD);
    }
    let bytes = send("ItemOperations", &request(&file.reference))?;
    let data = decode(&bytes, file).map_err(|_| super::BAD)?;
    if data.len() > MAX_INLINE {
        return Err(super::BAD);
    }
    Ok(data)
}

pub fn download(
    account: &Account,
    cancel: &AtomicBool,
    file: &Attachment,
) -> Result<Vec<u8>, MailError> {
    if account.policy_key.is_empty() {
        return Err(MailError::Access);
    }
    // Base64 expansion plus the WBXML envelope. Other requests keep their 8 MiB limit.
    let post = transport(
        &account.credentials,
        &account.device,
        cancel,
        36 * 1024 * 1024,
    )?;
    let bytes = post(
        "ItemOperations",
        &request(&file.reference),
        &account.policy_key,
    )
    .map_err(|e| match e {
        CalendarError::Protocol => MailError::Download,
        other => other.into(),
    })?;
    decode(&bytes, file)
}

pub fn save(path: &Path, bytes: &[u8]) -> Result<(), MailError> {
    let parent = path
        .parent()
        .filter(|_| path.is_absolute())
        .ok_or(MailError::Save)?;
    let mut tmp = tempfile::NamedTempFile::new_in(parent).map_err(|_| MailError::Save)?;
    tmp.write_all(bytes).map_err(|_| MailError::Save)?;
    tmp.persist(path).map_err(|_| MailError::Save)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_a_safe_leaf_name_and_metadata_cross_ipc() {
        let mut b = HEADER.to_vec();
        b.extend([0, 17, 0x4e]);
        for inline in ["0", "1"] {
            b.push(0x4f);
            field(&mut b, 0x10, "../dir\\2026\u{202e}.pdf");
            field(&mut b, 0x11, "private:token");
            field(&mut b, 0xc, "42");
            field(&mut b, 0x15, inline);
            b.push(1);
        }
        b.push(1);
        let files = list(&wbxml::decode(&b).unwrap());
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].name, "2026.pdf");
        assert_eq!(files[0].size, Some(42));
        assert!(!serde_json::to_string(&files).unwrap().contains("private"));
        assert!(Attachment::new("big", "r", Some(MAX_ATTACHMENT as u64 + 1)).oversized);
    }

    #[test]
    fn inline_content_needs_a_cid_and_respects_the_preview_limit() {
        let mut b = HEADER.to_vec();
        b.extend([0, 17, 0x4e, 0x4f]);
        field(&mut b, 17, "private");
        field(&mut b, 19, "<pic@example>");
        field(&mut b, 21, "1");
        b.extend([1, 1]);
        let files = list(&wbxml::decode(&b).unwrap());
        assert_eq!(files[0].content_id.as_deref(), Some("pic@example"));
        let mut large = files[0].clone();
        large.size = Some(MAX_INLINE as u64 + 1);
        assert!(inline(&large, |_, _| panic!("oversized file fetched")).is_err());
    }

    #[test]
    fn fetch_checks_the_reference_and_preserves_binary_bytes() {
        let file = Attachment::new("a.pdf", "a", Some(3));
        let req = wbxml::decode(&request(&file.reference)).unwrap();
        assert_eq!(req.require(0x1406).unwrap().value(0x1111), Ok("a"));
        let mut b = HEADER.to_vec();
        b.extend([0, 20, 0x45]);
        field(&mut b, 13, "1");
        b.extend([0x4e, 0x46]);
        field(&mut b, 13, "1");
        b.extend([0, 17]);
        field(&mut b, 0x11, "a");
        b.extend([0, 20, 0x4b]);
        field(&mut b, 0xc, "AP8B");
        b.extend([1, 1, 1, 1]);
        assert!(decode(&b, &Attachment::new("x", "other", None)).is_err());
        let bytes = decode(&b, &file).unwrap();
        assert_eq!(bytes, [0, 255, 1]);
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("chosen");
        save(&path, &bytes).unwrap();
        assert_eq!(std::fs::read(path).unwrap(), bytes);
        assert!(save(Path::new("../relative"), &bytes).is_err());
    }
}

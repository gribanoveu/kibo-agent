//! ActiveSync calendar and mail adapter. Writes require explicit user actions.
pub mod meeting;
pub mod folders;
pub mod outgoing;
pub mod drafts;
pub mod invitations;
pub mod attachment;
mod items;
mod mail;
pub mod search;
pub mod groups;
mod policy;
mod store;
mod timezone;
mod wbxml;
use crate::domain::pages::calendar::{Account, Cache, CalendarError, CalendarSource, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use std::{
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};
pub use store::EncryptedCalendar;
use ureq::tls::{RootCerts, TlsConfig};
use wbxml::{field, Node, HEADER};
use zeroize::Zeroizing;

const BAD: CalendarError = CalendarError::Protocol;
pub struct ActiveSync;

fn transport<'a>(
    login: &'a crate::domain::pages::calendar::Login,
    device: &'a str,
    cancel: &'a AtomicBool,
    response_limit: u64,
) -> Result<impl Fn(&str, &[u8], &str) -> Result<Vec<u8>> + 'a> {
    versioned_transport(login, device, cancel, response_limit, "14.1")
}

fn client(login: &crate::domain::pages::calendar::Login) -> Result<(ureq::Agent, String, Zeroizing<String>)> {
    login.validate()?;
    let user = format!("{}\\{}", login.domain, login.login);
    let credentials = Zeroizing::new(format!("{user}:{}", login.password));
    let mut auth = Zeroizing::new(String::from("Basic "));
    STANDARD.encode_string(credentials.as_bytes(), &mut auth);
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .https_only(true)
        .max_redirects(0)
        .http_status_as_error(false)
        .tls_config(
            TlsConfig::builder()
                .root_certs(RootCerts::PlatformVerifier)
                .build(),
        )
        .build()
        .into();
    Ok((agent, user, auth))
}

fn supported(versions: &str) -> Option<&'static str> {
    ["16.1", "16.0"]
        .into_iter()
        .find(|v| versions.split(',').any(|value| value.trim() == *v))
}

fn version_16(
    account: &Account,
    cancel: &AtomicBool,
) -> Result<Option<&'static str>> {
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

fn versioned_transport<'a>(
    login: &'a crate::domain::pages::calendar::Login,
    device: &'a str,
    cancel: &'a AtomicBool,
    response_limit: u64,
    version: &'static str,
) -> Result<impl Fn(&str, &[u8], &str) -> Result<Vec<u8>> + 'a> {
    let (agent, user, auth) = client(login)?;
    let deadline = Instant::now() + Duration::from_secs(90);
    Ok(move |command: &str, body: &[u8], key: &str| {
        if cancel.load(Ordering::Acquire) {
            return Err(CalendarError::Detached);
        }
        let remaining = deadline
            .checked_duration_since(Instant::now())
            .ok_or(CalendarError::Network)?;
        let query = url::form_urlencoded::Serializer::new(String::new())
            .append_pair("Cmd", command)
            .append_pair("User", &user)
            .append_pair("DeviceId", device)
            .append_pair("DeviceType", "Kibo")
            .finish();
        let url = format!(
            "https://{}/Microsoft-Server-ActiveSync?{query}",
            login.server
        );
        let mut response = agent
            .post(&url)
            .header("User-Agent", "Kibo/0.1")
            .header("Authorization", auth.as_str())
            .header("MS-ASProtocolVersion", version)
            .header("X-MS-PolicyKey", key)
            .header("Content-Type", "application/vnd.ms-sync.wbxml")
            .config()
            .timeout_global(Some(remaining.min(Duration::from_secs(30))))
            .build()
            .send(body)
            .map_err(|_| CalendarError::Network)?;
        match response.status().as_u16() {
            200 => (),
            401 => return Err(CalendarError::Auth),
            403 => return Err(CalendarError::Denied),
            449 => return Err(CalendarError::Policy),
            500..=599 => return Err(CalendarError::Network),
            _ => return Err(BAD),
        }
        response
            .body_mut()
            .with_config()
            .limit(response_limit)
            .read_to_vec()
            .map_err(|_| BAD)
    })
}

impl CalendarSource for ActiveSync {
    fn refresh(&self, account: &mut Account, cancel: &AtomicBool) -> Result<()> {
        let post = transport(&account.credentials, &account.device, cancel, 8_388_608)?;
        // Only a new, explicitly approved connection negotiates policy.
        if account.policy_key.is_empty() {
            account.policy_key = policy::negotiate(&post)?;
        }
        let mut send = |cmd: &str, b: &[u8]| post(cmd, b, &account.policy_key);
        // Rebuild older snapshots once, including unchanged recurring invitations.
        // The service restores local settings and exclusions before publication.
        if !account.cache.links_loaded || !account.cache.uids_loaded {
            account.cache = Cache::default();
        }
        refresh_cache(&mut account.cache, &mut send)?;
        let cache = &mut account.cache;
        cache.owned.retain(|id, marker| cache.entries.get(id).is_some_and(|e|
            e.participation.uid.as_ref() == Some(&marker.uid)));
        account.cache.links_loaded = true;
        account.cache.uids_loaded = true;
        Ok(())
    }
}

fn refresh_cache(
    cache: &mut Cache,
    send: &mut impl FnMut(&str, &[u8]) -> Result<Vec<u8>>,
) -> Result<()> {
    match pull(cache, send) {
        Err(CalendarError::Cursor) => {
            let mut rebuilt = Cache::default();
            pull(&mut rebuilt, send)?;
            *cache = rebuilt;
            Ok(())
        }
        other => other,
    }
}

fn check(status: &str) -> Result<()> {
    match status {
        "1" => Ok(()),
        "3" | "12" | "132" | "133" | "134" | "136" => Err(CalendarError::Cursor),
        "140" => Err(CalendarError::Wipe),
        "141" | "142" | "143" | "144" | "145" => Err(CalendarError::Policy),
        "126" | "127" | "128" | "129" | "130" => Err(CalendarError::Denied),
        _ => Err(BAD),
    }
}
fn folder_request() -> Vec<u8> {
    let mut folders = HEADER.to_vec();
    folders.extend([0, 7, 0x56]);
    field(&mut folders, 0x12, "0");
    folders.push(1);
    folders
}

fn folder_changes(body: &[u8]) -> Result<Node> {
    let root = wbxml::decode(body)?;
    if root.tag != 0x716 {
        return Err(BAD);
    }
    check(root.value(0x70c)?)?;
    Ok(root)
}

fn folder_id(body: &[u8], kind: &str) -> Result<String> {
    let root = folder_changes(body)?;
    let folder = root
        .require(0x70e)?
        .children
        .iter()
        .find(|f| f.tag == 0x70f && f.value(0x70a) == Ok(kind))
        .ok_or(CalendarError::Denied)?;
    Ok(folder.value(0x708)?.to_owned())
}

fn request(id: &str, key: &str) -> Vec<u8> {
    let mut bytes = HEADER.to_vec();
    bytes.extend([0x45, 0x5c, 0x4f]); // Sync / Collections / Collection
    field(&mut bytes, 0x0b, key);
    field(&mut bytes, 0x12, id);
    if key != "0" {
        field(&mut bytes, 0x13, "1"); // GetChanges
        field(&mut bytes, 0x15, "100"); // WindowSize
        bytes.push(0x57); // Options
        field(&mut bytes, 0x18, "6"); // three months of history and future events
        // AirSyncBase:BodyPreference. HTML keeps the destination behind "Join".
        bytes.extend([0, 17, 0x45]);
        field(&mut bytes, 6, "2");
        field(&mut bytes, 7, "32768");
        bytes.extend([1, 0, 0, 1]);
    }
    bytes.extend([1, 1, 1]);
    bytes
}

fn collection<'a>(root: &'a Node, id: &str) -> Result<&'a Node> {
    if root.tag != 5 {
        return Err(BAD);
    }
    if root.get(14).is_some() {
        check(root.value(14)?)?;
    }
    let c = root.require(0x1c)?.require(0x0f)?;
    check(c.value(14)?)?;
    if c.value(0x12)? != id || c.value(0x0b)? == "0" {
        return Err(BAD);
    }
    Ok(c)
}

fn pull(cache: &mut Cache, post: &mut impl FnMut(&str, &[u8]) -> Result<Vec<u8>>) -> Result<()> {
    if cache.cursor.is_empty() {
        cache.folder = folder_id(&post("FolderSync", &folder_request())?, "8")?;
        cache.cursor = "0".into();
    }
    // A cap is a failed refresh, never a partial calendar.
    for _ in 0..101 {
        let initial = cache.cursor == "0";
        let bytes = post("Sync", &request(&cache.folder, &cache.cursor))?;
        if bytes.is_empty() && !initial {
            return Ok(());
        }
        let tree = wbxml::decode(&bytes)?;
        let c = collection(&tree, &cache.folder)?;
        let next = c.value(0x0b)?;
        let more = c.get(0x14).is_some();
        if more && next == cache.cursor {
            return Err(BAD);
        }
        if let Some(commands) = c.get(0x16) {
            for op in &commands.children {
                let id = op.value(0x0d)?;
                match op.tag {
                    7 | 8 => {
                        cache
                            .entries
                            .insert(id.to_owned(), items::entry(op.require(0x1d)?)?);
                    }
                    9 | 0x21 => {
                        cache.entries.remove(id);
                    }
                    _ => return Err(BAD),
                }
            }
        }
        cache.cursor = next.to_owned();
        if !initial && !more {
            return Ok(());
        }
    }
    Err(BAD)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn folders(status: &str) -> Vec<u8> {
        let mut b = vec![3, 1, 106, 0, 0, 7, 0x56];
        field(&mut b, 12, status);
        b.push(0x4e);
        for (id, kind) in [("inbox", "2"), ("calendar", "8")] {
            b.push(0x4f);
            field(&mut b, 8, id);
            field(&mut b, 10, kind);
            b.push(1);
        }
        b.extend([1, 1]);
        b
    }
    fn page(key: &str, changes: &[u8], more: bool) -> Vec<u8> {
        folder_page("calendar", key, changes, more)
    }
    fn folder_page(folder: &str, key: &str, changes: &[u8], more: bool) -> Vec<u8> {
        let mut b = vec![3, 1, 106, 0, 0x45, 0x5c, 0x4f];
        field(&mut b, 11, key);
        field(&mut b, 18, folder);
        field(&mut b, 14, "1");
        if more {
            b.push(0x14);
        }
        if !changes.is_empty() {
            b.push(0x56);
            b.extend(changes);
            b.push(1);
        }
        b.extend([1, 1, 1]);
        b
    }
    #[test]
    fn mail_reads_only_inbox_with_an_independent_key_and_bounded_plain_text() {
        let mut add = vec![0x47];
        field(&mut add, 13, "one");
        add.extend([0x5d, 0, 2]);
        field(&mut add, 0x18, "Ann");
        field(&mut add, 0x14, "Tomorrow");
        field(&mut add, 0x15, "0");
        field(&mut add, 0x0f, "2026-12-30T09:30:00.000Z");
        add.extend([0, 17, 0x4a]);
        field(&mut add, 6, "1");
        field(&mut add, 11, "hello");
        field(&mut add, 13, "1");
        add.extend([1, 1, 1, 0, 0]);
        let mut change = vec![0x48];
        field(&mut change, 13, "one");
        change.extend([0x5d, 0, 2]);
        field(&mut change, 0x15, "1");
        change.extend([1, 1, 0, 0]);
        let mut pages = [
            ("0", folder_page("inbox", "1", &[], false)),
            ("1", folder_page("inbox", "2", &add, true)),
            ("2", folder_page("inbox", "3", &change, true)),
        ].into_iter();
        let mut cursor = crate::domain::pages::mail::MailCursor::default();
        let inbox = mail::read(&mut cursor, None, |cmd, bytes| {
            if cmd == "FolderSync" { return Ok(folders("1")); }
            assert_eq!(cmd, "Sync");
            let (key, response) = pages.next().unwrap();
            let root = wbxml::decode(bytes)?;
            let c = root.require(0x1c)?.require(0x0f)?;
            assert_eq!(c.value(0x12)?, "inbox");
            assert_eq!(c.value(0x0b)?, key);
            assert!(c.get(0x16).is_none());
            if key != "0" {
                assert_eq!(c.require(0x17)?.value(0x18)?, "3");
                assert_eq!(c.require(0x17)?.require(0x1105)?.value(0x1106)?, "1");
            }
            Ok(response)
        }).unwrap();
        assert!(cursor.more);
        assert_eq!(inbox.messages.len(), 1);
        let m = &inbox.messages[0];
        assert_eq!((m.sender.as_deref(), m.subject.as_deref(), m.text.as_deref()), (Some("Ann"), Some("Tomorrow"), Some("hello")));
        assert!(m.received.is_some() && m.read == Some(true) && m.truncated == Some(true));
        assert_eq!(inbox.folders.len(), 1);
        assert!(cursor.ids.contains("one"));
        let mut delete = vec![0x49];
        field(&mut delete, 13, "one");
        delete.push(1);
        let next = mail::read(&mut cursor, None, |cmd, bytes| {
            assert_eq!(cmd, "Sync");
            let root = wbxml::decode(bytes)?;
            assert_eq!(root.require(0x1c)?.require(0x0f)?.value(0x0b)?, "3");
            Ok(folder_page("inbox", "4", &delete, false))
        }).unwrap();
        assert_eq!(next.removed, ["one"]);
        assert!(cursor.ids.is_empty() && !cursor.more);
    }

    #[test]
    fn mail_only_opens_a_mail_folder_from_the_hierarchy() {
        use crate::domain::pages::mail::{MailCursor, Period};
        let mut cursor = MailCursor { folder: "calendar".into(), ..Default::default() };
        assert!(mail::read(&mut cursor, None, |cmd, _| {
            assert_eq!(cmd, "FolderSync");
            Ok(folders("1"))
        }).is_err());

        let mut cursor = MailCursor { folder: "sent".into(), period: Period::Month, ..Default::default() };
        let batch = mail::read(&mut cursor, None, |cmd, bytes| {
            if cmd == "FolderSync" {
                let mut tree = folders("1");
                tree.truncate(tree.len()-2);
                tree.push(0x4f);
                field(&mut tree, 8, "sent");
                field(&mut tree, 7, "Sent Items");
                field(&mut tree, 10, "5");
                tree.extend([1,1,1]);
                return Ok(tree);
            }
            let root = wbxml::decode(bytes)?;
            let c = root.require(0x1c)?.require(0x0f)?;
            assert_eq!(c.value(0x12)?, "sent");
            if c.value(0x0b)? == "0" {
                return Ok(folder_page("sent", "1", &[], false));
            }
            assert_eq!(c.require(0x17)?.value(0x18)?, "5");
            Ok(vec![])
        }).unwrap();
        assert_eq!(batch.folders[1].name, "Sent Items");
    }

    fn add(id: &str, title: &str) -> Vec<u8> {
        let mut b = vec![0x47];
        field(&mut b, 13, id);
        b.extend([0x5d, 0, 4]);
        field(&mut b, 0x26, title);
        field(&mut b, 0x27, "20261229T100000Z");
        field(&mut b, 0x12, "20261229T110000Z");
        b.extend([1, 1, 0, 0]);
        b
    }
    #[test]
    fn cursor_is_reused_and_loss_rebuilds_without_keeping_ghosts() {
        let mut cache = Cache::default();
        let mut pages = [
            folders("1"),
            page("1", &[], false),
            page("2", &add("A", "meeting"), true),
            page("3", &add("B", "other"), false),
        ]
        .into_iter();
        refresh_cache(&mut cache, &mut |_, _| Ok(pages.next().unwrap())).unwrap();
        assert_eq!(cache.cursor, "3");
        assert_eq!(cache.entries.len(), 2);
        let mut delta = add("A", "new title");
        delta[0] = 0x48;
        delta.push(0x49);
        field(&mut delta, 13, "B");
        delta.push(1);
        refresh_cache(&mut cache, &mut |cmd, b| {
            assert_eq!(cmd, "Sync");
            let root = wbxml::decode(b)?;
            let c = root.require(28)?.require(15)?;
            assert_eq!(c.value(11)?, "3");
            assert_eq!(c.require(23)?.value(24)?, "6");
            assert!(c.get(22).is_none());
            Ok(page("4", &delta, false))
        })
        .unwrap();
        assert_eq!(cache.entries.len(), 1);
        assert_eq!(cache.entries["A"].subject, "new title");
        let expired = vec![3, 1, 106, 0, 0x45, 0x4e, 3, b'3', 0, 1, 1];
        let mut pages = [
            expired,
            folders("1"),
            page("5", &[], false),
            page("6", &[], false),
        ]
        .into_iter();
        refresh_cache(&mut cache, &mut |_, _| Ok(pages.next().unwrap())).unwrap();
        assert_eq!(cache.cursor, "6");
        assert!(cache.entries.is_empty());
    }
    #[test]
    fn non_public_subject_is_never_an_archive_name() {
        let mut bytes = add("A", "secret");
        bytes.truncate(bytes.len() - 4);
        field(&mut bytes, 0x25, "2");
        field(&mut bytes, 0x17, "https://zoom.us/j/secret");
        bytes.extend([1, 1, 0, 0]);
        let mut cache = Cache::default();
        let mut pages = [folders("1"), page("1", &[], false), page("2", &bytes, false)].into_iter();
        refresh_cache(&mut cache, &mut |_, _| Ok(pages.next().unwrap())).unwrap();
        assert!(cache.entries["A"].subject.is_empty());
        assert!(cache.entries["A"].participation.join_url.is_none());
    }
    #[test]
    fn sync_requests_bounded_html_only_after_the_initial_handshake() {
        let tree = wbxml::decode(&request("calendar", "key")).unwrap();
        let options = tree.get(0x1c).unwrap().get(0x0f).unwrap().get(0x17).unwrap();
        let preference = options.get(0x1105).unwrap();
        assert_eq!(preference.value(0x1106).unwrap(), "2");
        assert_eq!(preference.value(0x1107).unwrap(), "32768");
        let tree = wbxml::decode(&request("calendar", "0")).unwrap();
        assert!(tree.get(0x1c).unwrap().get(0x0f).unwrap().get(0x17).is_none());
    }
    #[test]
    fn no_people_or_invitation_body_in_cache() {
        let mut bytes = add("A", "meeting");
        bytes.truncate(bytes.len() - 4);
        field(&mut bytes, 0x19, "private@example.org");
        field(&mut bytes, 0x18, "1");
        field(&mut bytes, 0x36, "1");
        bytes.extend([0x47, 0x48]);
        field(&mut bytes, 0x09, "private-attendee@example.org");
        bytes.extend([1, 1]);
        bytes.extend([0, 17, 0x4a]);
        field(&mut bytes, 0xb, r#"private body <a href="https://corp.ktalk.ru/room">Join</a>"#);
        bytes.extend([1, 1, 1, 0, 0]);
        let mut cache = Cache::default();
        let mut pages = [
            folders("1"),
            page("1", &[], false),
            page("2", &bytes, false),
        ]
        .into_iter();
        refresh_cache(&mut cache, &mut |_, _| Ok(pages.next().unwrap())).unwrap();
        let event = &cache.entries["A"];
        assert_eq!(event.participation.join_url.as_deref(), Some("https://corp.ktalk.ru/room"));
        assert_eq!(event.participation.response, Some(1));
        assert_eq!(event.participation.attendees, Some(true));
        let saved = serde_json::to_string(&cache).unwrap();
        assert!(!saved.contains("private"));
        assert!(saved.contains("meeting"));
    }
}

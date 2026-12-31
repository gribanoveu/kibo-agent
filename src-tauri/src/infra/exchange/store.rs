use crate::domain::pages::calendar::{Account, CalendarError::Store, CalendarStore, Result};
use crate::domain::pages::mail::{offline::OfflineInbox, recovery::Recovery};
use crate::infra::{
    app_dir,
    speech::meeting_store,
    stores::{
        master_key,
        secret_store::{self, SecretPurpose},
    },
};
use std::path::PathBuf;
use zeroize::Zeroizing;

const PURPOSE: SecretPurpose = SecretPurpose::MeetingCalendar;

pub struct EncryptedCalendar;
fn path() -> Result<PathBuf> {
    Ok(app_dir::dir()
        .map_err(|_| Store)?
        .join(meeting_store::DIR)
        .join("calendar.enc"))
}

fn mail_path() -> Result<PathBuf> {
    Ok(path()?.with_file_name("inbox.enc"))
}

impl CalendarStore for EncryptedCalendar {
    fn load_recovery(&self) -> Result<Option<Recovery>> {
        let bytes = match std::fs::read(path()?.with_file_name("draft.enc")) {
            Ok(data) => data,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err(Store),
        };
        let key = master_key::resolve().map_err(|_| Store)?;
        let plain = secret_store::open(&key, SecretPurpose::ExchangeDraft, &bytes).map_err(|_| Store)?;
        serde_json::from_slice(&plain).map(Some).map_err(|_| Store)
    }

    fn write_recovery(&self, draft: Option<&Recovery>) -> Result<()> {
        let file = path()?.with_file_name("draft.enc");
        let Some(draft) = draft else {
            return match std::fs::remove_file(file) {
                Ok(()) => Ok(()),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
                Err(_) => Err(Store),
            };
        };
        let plain = Zeroizing::new(serde_json::to_vec(draft).map_err(|_| Store)?);
        let key = master_key::resolve().map_err(|_| Store)?;
        let sealed = secret_store::seal(&key, SecretPurpose::ExchangeDraft, &plain).map_err(|_| Store)?;
        app_dir::write_private(&file, &sealed).map_err(|_| Store)
    }

    fn load_mail(&self) -> Result<Option<OfflineInbox>> {
        let bytes = match std::fs::read(mail_path()?) {
            Ok(data) => data,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err(Store),
        };
        let key = master_key::resolve().map_err(|_| Store)?;
        let plain =
            secret_store::open(&key, SecretPurpose::ExchangeInbox, &bytes).map_err(|_| Store)?;
        serde_json::from_slice(&plain).map(Some).map_err(|_| Store)
    }

    fn save_mail(&self, mail: &OfflineInbox) -> Result<()> {
        let plain = Zeroizing::new(serde_json::to_vec(mail).map_err(|_| Store)?);
        let key = master_key::resolve().map_err(|_| Store)?;
        let sealed =
            secret_store::seal(&key, SecretPurpose::ExchangeInbox, &plain).map_err(|_| Store)?;
        app_dir::write_private(&mail_path()?, &sealed).map_err(|_| Store)
    }

    fn clear_mail(&self) -> Result<()> {
        match std::fs::remove_file(mail_path()?) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(_) => Err(Store),
        }
    }

    fn load(&self) -> Result<Option<Account>> {
        let bytes = match std::fs::read(path()?) {
            Ok(data) => data,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err(Store),
        };
        let key = master_key::resolve().map_err(|_| Store)?;
        let plain = secret_store::open(&key, PURPOSE, &bytes).map_err(|_| Store)?;
        serde_json::from_slice(&plain).map(Some).map_err(|_| Store)
    }
    fn save(&self, account: &Account) -> Result<()> {
        let plain = Zeroizing::new(serde_json::to_vec(account).map_err(|_| Store)?);
        let key = master_key::resolve().map_err(|_| Store)?;
        let sealed = secret_store::seal(&key, PURPOSE, &plain).map_err(|_| Store)?;
        app_dir::ensure().map_err(|_| Store)?;
        app_dir::write_private(&path()?, &sealed).map_err(|_| Store)
    }
    fn clear(&self) -> Result<()> {
        match std::fs::remove_file(path()?) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(_) => Err(Store),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::pages::calendar::{Cache, Login};
    #[test]
    fn encrypted_roundtrip_and_disconnect_leave_the_archive_alone() {
        crate::testing::with_app_dir("calendar-store", || {
            let store = EncryptedCalendar;
            assert!(store.load().unwrap().is_none());
            let mut account = Account {
                credentials: Login {
                    server: "owa.example".into(),
                    domain: "example".into(),
                    login: "me".into(),
                    password: "only-in-memory".into(),
                },
                device: "device".into(),
                policy_key: "813756".into(),
                cache: Cache::default(),
            };
            account.cache.cursor = "opaque-cursor".into();
            store.save(&account).unwrap();
            let file = path().unwrap();
            let bytes = std::fs::read(&file).unwrap();
            let archive = file.with_file_name("recording.wav");
            std::fs::write(&archive, b"recording").unwrap();
            for text in ["only-in-memory", "opaque-cursor", "owa.example"] {
                assert!(!bytes.windows(text.len()).any(|s| s == text.as_bytes()));
            }
            assert!(secret_store::open(
                &master_key::resolve().unwrap(),
                SecretPurpose::ProviderApiKey,
                &bytes
            )
            .is_err());
            store
                .save_mail(&OfflineInbox {
                    device: "device".into(),
                    folder: "in".into(),
                    saved: 1,
                    messages: vec![crate::domain::pages::mail::Message {
                        text: Some("private-mail".into()),
                        ..Default::default()
                    }],
                })
                .unwrap();
            let mail = std::fs::read(mail_path().unwrap()).unwrap();
            assert!(!mail.windows(12).any(|s| s == b"private-mail"));
            assert!(secret_store::open(&master_key::resolve().unwrap(), PURPOSE, &mail).is_err());
            assert_eq!(
                store.load_mail().unwrap().unwrap().messages[0]
                    .text
                    .as_deref(),
                Some("private-mail")
            );
            std::fs::write(mail_path().unwrap(), b"broken").unwrap();
            assert!(matches!(store.load_mail(), Err(Store)));
            store.clear_mail().unwrap();
            assert!(store.load_mail().unwrap().is_none());
            let loaded = store.load().unwrap().unwrap();
            assert_eq!(loaded.cache.cursor, "opaque-cursor");
            assert_eq!(loaded.credentials.password, "only-in-memory");
            std::fs::write(file, b"corrupt").unwrap();
            assert!(matches!(store.load(), Err(Store)));
            store.clear().unwrap();
            assert!(store.load().unwrap().is_none());
            assert!(archive.exists());
        });
    }
}

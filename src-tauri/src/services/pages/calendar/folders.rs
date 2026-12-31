use super::{revoked, Calendar};
use crate::domain::pages::{
    calendar::Account,
    mail::{
        folders::{FolderChange, FolderEdit},
        MailError,
    },
};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};

impl Calendar {
    pub fn edit_mail_folder(
        &self,
        enabled: bool,
        session: &str,
        edit: FolderEdit,
        submit: impl FnOnce(
            &Account,
            &AtomicBool,
            &str,
            &FolderChange,
        ) -> Result<Option<String>, MailError>,
    ) -> Result<Option<String>, MailError> {
        if !enabled {
            return Err(MailError::Disabled);
        }
        let token = Arc::new(AtomicBool::new(false));
        let (device, key, change) = {
            let mut state = self.lock();
            if revoked(state.issue) {
                return Err(MailError::Access);
            }
            let device = state
                .snapshot
                .as_ref()
                .ok_or(MailError::Detached)?
                .0
                .clone();
            let cursor = state
                .mail_cursor
                .as_ref()
                .filter(|c| c.session == session && state.mail_request.is_none())
                .ok_or(MailError::Detached)?;
            let key = cursor
                .hierarchy_key
                .clone()
                .ok_or(MailError::FolderChanged)?;
            let change = cursor.folder_change(edit)?;
            state.mail_request = Some(token.clone());
            (device, key, change)
        };
        let result = (|| {
            let account = self.store.load()?.ok_or(MailError::Detached)?;
            if token.load(Ordering::Acquire) || account.device != device {
                return Err(MailError::Detached);
            }
            submit(&account, &token, &key, &change)
        })();
        let mut state = self.lock();
        if token.load(Ordering::Acquire) {
            return Err(MailError::Detached);
        }
        state.mail_request = None;
        if revoked(state.issue) {
            return Err(MailError::Access);
        }
        // A confirmed change invalidates all cached destinations. After a lost
        // response require a fresh hierarchy before allowing another edit.
        match &result {
            Ok(_) | Err(MailError::Access) => state.mail_cursor = None,
            Err(MailError::FolderUnconfirmed | MailError::FolderChanged) => {
                if let Some(cursor) = &mut state.mail_cursor {
                    cursor.hierarchy_key = None;
                }
            }
            _ => {}
        }
        result
    }
}

#[cfg(test)]
mod tests {
    use super::super::tests::{calendar, login, Memory};
    use super::*;
    use crate::domain::pages::mail::{MailCursor, MailFolder};
    #[test]
    fn lost_folder_response_requires_refresh_and_rejects_repeated_deletion() {
        let c = calendar(Arc::new(Memory::default()), |_| Ok(()));
        c.connect(login(), true).unwrap();
        c.lock().mail_cursor = Some(MailCursor {
            session: "s".into(),
            key: "messages".into(),
            hierarchy_key: Some("tree".into()),
            folders: vec![MailFolder {
                id: "a".into(),
                name: "A".into(),
                kind: 12,
                parent: None,
            }]
            .into(),
            ..Default::default()
        });
        let delete = || FolderEdit::Delete { id: "a".into() };
        assert!(c
            .edit_mail_folder(true, "old", delete(), |_, _, _, _| panic!())
            .is_err());
        let lost = c.edit_mail_folder(true, "s", delete(), |_, _, key, _| {
            assert_eq!(key, "tree");
            Err(MailError::FolderUnconfirmed)
        });
        assert!(matches!(lost, Err(MailError::FolderUnconfirmed)));
        assert!(matches!(
            c.edit_mail_folder(true, "s", delete(), |_, _, _, _| panic!()),
            Err(MailError::FolderChanged)
        ));
    }
}

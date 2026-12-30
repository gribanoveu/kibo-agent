//! Mail borrows the connection, never the calendar's SyncKey or scheduler.
use super::{revoked, Calendar, State};
use crate::domain::pages::mail::{Inbox, MailCursor, MailError, MailRequest, MailSource};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};

impl State {
    pub(super) fn cancel_mail(&mut self) {
        if let Some(token) = self.mail_request.take() {
            token.store(true, Ordering::Release);
        }
    }
}

impl Calendar {
    pub fn mail_connected(&self) -> bool {
        self.lock().snapshot.is_some()
    }

    pub fn cancel_mail(&self) {
        let mut state = self.lock();
        state.cancel_mail();
        state.mail_cursor = None;
    }

    pub fn mail_inbox(
        &self,
        source: &dyn MailSource,
        enabled: bool,
        request: MailRequest,
    ) -> Result<Inbox, MailError> {
        if !enabled {
            return Err(MailError::Disabled);
        }
        let token = Arc::new(AtomicBool::new(false));
        let (device, mut cursor, body) = {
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
            let (cursor, body) = match request {
                MailRequest::Open { folder, period } => (
                    MailCursor {
                        folder: folder.unwrap_or_default(),
                        period,
                        session: uuid::Uuid::new_v4().to_string(),
                        ..Default::default()
                    },
                    None,
                ),
                MailRequest::More { session } => {
                    let cursor = state
                        .mail_cursor
                        .as_ref()
                        .filter(|c| c.session == session && c.more)
                        .ok_or(MailError::Detached)?;
                    (cursor.clone(), None)
                }
                MailRequest::Body { session, id } => {
                    let cursor = state
                        .mail_cursor
                        .as_ref()
                        .filter(|c| c.session == session && c.ids.contains(&id))
                        .ok_or(MailError::Detached)?;
                    (cursor.clone(), Some(id))
                }
            };
            state.cancel_mail();
            state.mail_request = Some(token.clone());
            (device, cursor, body)
        };
        // Do not block recording deadlines while the keychain or Exchange answers.
        let result = (|| {
            let account = self.store.load()?.ok_or(MailError::Detached)?;
            if token.load(Ordering::Acquire) || account.device != device {
                return Err(MailError::Detached);
            }
            source
                .read(&account, &token, &mut cursor, body.as_deref())
                .map_err(MailError::from)
        })();
        let mut state = self.lock();
        if token.load(Ordering::Acquire) {
            return Err(MailError::Detached);
        }
        state.mail_request = None;
        if revoked(state.issue) {
            return Err(MailError::Access);
        }
        let mut batch = result?;
        batch.session.clone_from(&cursor.session);
        batch.folder.clone_from(&cursor.folder);
        batch.partial = cursor.more;
        state.mail_cursor = Some(cursor);
        Ok(batch)
    }
}

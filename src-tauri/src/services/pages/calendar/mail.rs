//! Mail borrows the connection, never the calendar's SyncKey or scheduler.
use super::{revoked, Calendar, State};
use crate::domain::pages::mail::{Inbox, MailError, MailSource};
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
        self.lock().cancel_mail();
    }

    pub fn mail_inbox(&self, source: &dyn MailSource, enabled: bool) -> Result<Inbox, MailError> {
        if !enabled {
            return Err(MailError::Disabled);
        }
        let token = Arc::new(AtomicBool::new(false));
        let device = {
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
            state.cancel_mail();
            state.mail_request = Some(token.clone());
            device
        };
        // Do not block recording deadlines while the keychain or Exchange answers.
        let result = (|| {
            let account = self.store.load()?.ok_or(MailError::Detached)?;
            if token.load(Ordering::Acquire) || account.device != device {
                return Err(MailError::Detached);
            }
            source.inbox(&account, &token).map_err(MailError::from)
        })();
        let mut state = self.lock();
        if token.load(Ordering::Acquire) {
            return Err(MailError::Detached);
        }
        state.mail_request = None;
        if revoked(state.issue) {
            return Err(MailError::Access);
        }
        result
    }
}

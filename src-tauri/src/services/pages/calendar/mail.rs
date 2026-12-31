//! Mail borrows the connection, never the calendar's SyncKey or scheduler.
use super::{revoked, Calendar, State};
use crate::domain::pages::mail::{
    Inbox, MailCursor, MailError, MailRequest, MailSettings, MailSource,
};
use crate::domain::pages::{
    calendar::Account,
    mail::{Attachment, SaveAttachment, MAX_ATTACHMENT},
};
use std::path::{Path, PathBuf};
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
    pub fn mail_settings(&self, enabled: bool) -> Option<MailSettings> {
        if !enabled {
            return None;
        }
        self.lock()
            .snapshot
            .as_ref()
            .map(|(_, cache)| cache.mail.clone())
    }

    pub fn save_mail_settings(
        &self,
        enabled: bool,
        session: &str,
        settings: MailSettings,
    ) -> Result<(), MailError> {
        if !enabled {
            return Err(MailError::Disabled);
        }
        settings.validate()?;
        let mut state = self.lock();
        if state
            .mail_cursor
            .as_ref()
            .is_none_or(|cursor| cursor.session != session)
        {
            return Err(MailError::Detached);
        }
        let (device, cache) = state.snapshot.as_ref().ok_or(MailError::Detached)?;
        if cache.mail == settings {
            return Ok(());
        }
        let mut account = self.store.load()?.ok_or(MailError::Detached)?;
        if *device != account.device {
            return Err(MailError::Detached);
        }
        let stop = !settings.background;
        account.cache.mail = settings;
        self.store.save(&account)?;
        if stop { state.watch.stop(); }
        state.snapshot = Some((
            account.device.clone(),
            Arc::new(std::mem::take(&mut account.cache)),
        ));
        drop(state);
        self.changed();
        Ok(())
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
        let (device, mut cursor) = {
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
            let cursor = match &request {
                MailRequest::Open { folder, period } => MailCursor {
                    folder: folder.clone().unwrap_or_default(),
                    period: *period,
                    session: uuid::Uuid::new_v4().to_string(),
                    ..Default::default()
                },
                MailRequest::Move {
                    session,
                    ids,
                    destination,
                } => state
                    .mail_cursor
                    .as_ref()
                    .filter(|c| &c.session == session && c.can_move(ids, destination))
                    .cloned()
                    .ok_or(MailError::MoveFailed)?,
                MailRequest::Addresses { session } => state
                    .mail_cursor
                    .as_ref()
                    .filter(|c| &c.session == session)
                    .cloned()
                    .ok_or(MailError::Detached)?,
                MailRequest::More { session } => {
                    let cursor = state
                        .mail_cursor
                        .as_ref()
                        .filter(|c| &c.session == session && c.more)
                        .ok_or(MailError::Detached)?;
                    cursor.clone()
                }
                MailRequest::Inline {
                    session,
                    id,
                    attachment,
                } => state
                    .mail_cursor
                    .as_ref()
                    .filter(|c| {
                        &c.session == session
                            && c.ids.contains(id)
                            && c.inline(id, attachment).is_some()
                    })
                    .cloned()
                    .ok_or(MailError::Image)?,
                MailRequest::Html { session, id }
                | MailRequest::Body { session, id }
                | MailRequest::SetFlag { session, id, .. }
                | MailRequest::SetRead { session, id, .. } => {
                    let cursor = state
                        .mail_cursor
                        .as_ref()
                        .filter(|c| &c.session == session && c.ids.contains(id))
                        .ok_or(MailError::Detached)?;
                    cursor.clone()
                }
            };
            state.cancel_mail();
            state.mail_request = Some(token.clone());
            (device, cursor)
        };
        // Do not block recording deadlines while the keychain or Exchange answers.
        let result = (|| {
            let account = self.store.load()?.ok_or(MailError::Detached)?;
            if token.load(Ordering::Acquire) || account.device != device {
                return Err(MailError::Detached);
            }
            let mut batch = source
                .execute(&account, &token, &mut cursor, &request)
                .map_err(|error| match (&request, MailError::from(error)) {
                    (MailRequest::Html { .. }, MailError::Protocol) => MailError::Html,
                    (MailRequest::Inline { .. }, MailError::Protocol) => MailError::Image,
                    (MailRequest::Move { .. }, MailError::Protocol | MailError::Network) => {
                        MailError::MoveFailed
                    }
                    (MailRequest::SetFlag { .. }, MailError::Protocol | MailError::Network) => {
                        MailError::FlagFailed
                    }
                    (MailRequest::SetRead { .. }, MailError::Protocol | MailError::Network) => {
                        MailError::ReadStatus
                    }
                    (_, error) => error,
                })?;
            if matches!(request, MailRequest::Inline { .. }) {
                let bytes = batch.inline_bytes.take().ok_or(MailError::Image)?;
                batch.image = Some(
                    crate::services::chat::image_sanitize::sanitize(&bytes)
                        .map_err(|_| MailError::Image)?,
                );
            }
            Ok(batch)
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
        if matches!(request, MailRequest::Open { .. }) {
            // Moving into Outbox could queue a delivery.
            cursor.destinations = batch
                .folders
                .iter()
                .filter(|f| f.id != cursor.folder && f.kind != 6)
                .map(|f| f.id.clone())
                .collect();
        }
        for id in &batch.removed {
            cursor.ids.remove(id);
            cursor.attachments.remove(id);
        }
        for message in &batch.messages {
            if let Some(files) = &message.attachments {
                cursor.attachments.insert(message.id.clone(), files.clone());
            }
        }
        batch.session.clone_from(&cursor.session);
        batch.folder.clone_from(&cursor.folder);
        batch.partial = cursor.more;
        if matches!(request, MailRequest::SetRead { .. } | MailRequest::Move { .. }) {
            state.watch.local_change(&cursor.folder, &batch);
            self.wake_inbox();
        }
        state.mail_cursor = Some(cursor);
        Ok(batch)
    }

    pub fn save_attachment(
        &self,
        enabled: bool,
        request: SaveAttachment,
        choose: impl FnOnce(&str) -> Result<Option<PathBuf>, MailError>,
        download: impl FnOnce(&Account, &AtomicBool, &Attachment) -> Result<Vec<u8>, MailError>,
        save: impl FnOnce(&Path, &[u8]) -> Result<(), MailError>,
    ) -> Result<bool, MailError> {
        if !enabled {
            return Err(MailError::Disabled);
        }
        let token = Arc::new(AtomicBool::new(false));
        let (device, file) = {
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
            let file = state
                .mail_cursor
                .as_ref()
                .filter(|c| c.session == request.session && c.ids.contains(&request.message))
                .and_then(|c| c.attachments.get(&request.message))
                .and_then(|files| files.iter().find(|f| f.id == request.attachment))
                .cloned()
                .ok_or(MailError::Detached)?;
            if file.oversized {
                return Err(MailError::TooLarge);
            }
            state.cancel_mail();
            state.mail_request = Some(token.clone());
            (device, file)
        };
        let result: Result<_, MailError> = (|| {
            let Some(path) = choose(&file.name)? else {
                return Ok(None);
            };
            if token.load(Ordering::Acquire) {
                return Err(MailError::Detached);
            }
            let account = self.store.load()?.ok_or(MailError::Detached)?;
            if account.device != device {
                return Err(MailError::Detached);
            }
            let bytes = download(&account, &token, &file)?;
            if bytes.len() > MAX_ATTACHMENT {
                return Err(MailError::TooLarge);
            }
            Ok(Some((path, bytes)))
        })();
        {
            let mut state = self.lock();
            if token.load(Ordering::Acquire) {
                return Err(MailError::Detached);
            }
            state.mail_request = None;
            if revoked(state.issue) {
                return Err(MailError::Access);
            }
        }
        let Some((path, bytes)) = result? else {
            return Ok(false);
        };
        save(&path, &bytes)?;
        Ok(true)
    }
}

use crate::domain::pages::mail::outgoing::{Outgoing, Source};

impl Calendar {
    pub fn send_mail(
        &self,
        enabled: bool,
        request: Outgoing,
        submit: impl FnOnce(&Account, &AtomicBool, &str, &Outgoing) -> Result<(), MailError>,
    ) -> Result<(), MailError> {
        if !enabled {
            return Err(MailError::Disabled);
        }
        request.validate()?;
        let token = Arc::new(AtomicBool::new(false));
        let (device, folder) = {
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
                .filter(|c| c.session == request.session)
                .ok_or(MailError::Detached)?;
            if let Some(Source::Forward(id) | Source::Reply(id)) = &request.source {
                if !cursor.ids.contains(id) {
                    return Err(MailError::Detached);
                }
            }
            if state.mail_request.is_some() {
                return Err(MailError::Detached);
            }
            let folder = cursor.folder.clone();
            state.mail_request = Some(token.clone());
            (device, folder)
        };
        let result = (|| {
            let account = self.store.load()?.ok_or(MailError::Detached)?;
            if account.device != device || token.load(Ordering::Acquire) {
                return Err(MailError::Detached);
            }
            submit(&account, &token, &folder, &request)
        })();
        if !token.load(Ordering::Acquire) {
            let mut state = self.lock();
            if state
                .mail_request
                .as_ref()
                .is_some_and(|active| Arc::ptr_eq(active, &token))
            {
                state.mail_request = None;
            }
        }
        result
    }
}

//! Mail borrows the connection, never the calendar's SyncKey or scheduler.
use super::{revoked, Calendar, State};
use crate::domain::pages::mail::{
    Inbox, MailChange, MailCursor, MailError, MailRequest, MailSettings, MailSource,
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
        if let Some(token) = self.mail_search.take() {
            token.store(true, Ordering::Release);
        }
        if let Some(token) = self.mail_request.take() {
            token.store(true, Ordering::Release);
        }
    }
}

impl Calendar {
    // Take this before the state lock. Disconnect and opt-out wait for a
    // pending file write, while calendar scheduling can proceed independently.
    pub(super) fn lock_offline(&self) -> std::sync::MutexGuard<'_, ()> {
        self.offline_io.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    pub fn save_recovery(
        &self, enabled: bool, session: &str, editor: Option<crate::domain::pages::mail::recovery::Editor>,
    ) -> Result<(), MailError> {
        if !enabled {
            return Err(MailError::Disabled);
        }
        let _io = self.lock_offline();
        let state = self.lock();
        if revoked(state.issue) {
            return Err(MailError::Access);
        }
        let cursor = state.mail_cursor.as_ref().filter(|c| c.session == session)
            .ok_or(MailError::Detached)?;
        let device = state.snapshot.as_ref().ok_or(MailError::Detached)?.0.clone();
        let copy = editor.map(|value| cursor.checkpoint(device, value)).transpose()?;
        drop(state);
        self.store.write_recovery(copy.as_ref())?;
        Ok(())
    }

    pub fn clear_offline_mail(&self) -> Result<(), MailError> {
        let _io = self.lock_offline();
        self.lock().offline_session = None;
        self.store.write_recovery(None)?;
        self.store.clear_mail()?;
        Ok(())
    }

    pub fn mail_cached(&self, enabled: bool) -> Result<Option<Inbox>, MailError> {
        if !enabled {
            return Err(MailError::Disabled);
        }
        let _io = self.lock_offline();
        let state = self.lock();
        if revoked(state.issue) {
            return Err(MailError::Access);
        }
        let (device, cache) = state.snapshot.as_ref().ok_or(MailError::Detached)?;
        if !cache.mail.offline {
            return Ok(None);
        }
        let device = device.clone();
        drop(state);
        let Some(mut copy) = self.store.load_mail()? else { return Ok(None) };
        let before = copy.messages.len();
        copy.prune(chrono::Utc::now().timestamp_millis());
        if copy.device != device || copy.messages.is_empty() {
            self.store.clear_mail()?;
            return Ok(None);
        }
        if before != copy.messages.len() {
            self.store.save_mail(&copy)?;
        }
        // Only settings can use this token. It never grants a server cursor.
        let session = uuid::Uuid::new_v4().to_string();
        let mut state = self.lock();
        if revoked(state.issue) || state.snapshot.as_ref().is_none_or(|(id, _)| id != &device) {
            return Err(MailError::Access);
        }
        state.offline_session = Some(session.clone());
        Ok(Some(Inbox {
            cached_at: Some(copy.saved),
            session,
            folder: copy.folder,
            messages: copy.messages,
            ..Default::default()
        }))
    }

    fn update_offline(&self, device: &str, request: &MailRequest, batch: &Inbox) -> Result<(), MailError> {
        use crate::domain::pages::mail::offline::OfflineInbox;
        let now = chrono::Utc::now().timestamp_millis();
        let copy = match request {
            MailRequest::Open { .. } if batch.folders.iter().any(|f| f.kind == 2 && f.id == batch.folder) => {
                OfflineInbox::capture(device, batch, now)
            }
            MailRequest::SetRead { .. } | MailRequest::SetFlag { .. } | MailRequest::SetMany { .. } | MailRequest::Move { .. } => {
                let Some(mut copy) = self.store.load_mail()? else { return Ok(()) };
                if copy.device != device || copy.folder != batch.folder {
                    return Ok(());
                }
                copy.prune(now);
                copy.apply(batch);
                copy
            }
            _ => return Ok(()),
        };
        if copy.messages.is_empty() {
            self.store.clear_mail()?;
        } else {
            self.store.save_mail(&copy)?;
        }
        Ok(())
    }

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
        mut settings: MailSettings,
    ) -> Result<(), MailError> {
        if !enabled {
            return Err(MailError::Disabled);
        }
        settings.model_all_folders &= settings.model_access;
        settings.validate()?;
        let _io = self.lock_offline();
        let mut state = self.lock();
        if state.offline_session.as_deref() != Some(session) && state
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
        if !settings.offline && cache.mail.offline {
            self.store.clear_mail()?;
        }
        let stop = !settings.background;
        let scope_changed = cache.mail.model_all_folders != settings.model_all_folders;
        account.cache.mail = settings;
        self.store.save(&account)?;
        if stop { state.watch.stop(); }
        if !account.cache.mail.model_access || scope_changed { state.revoke_mail_grant(); }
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
        state.offline_session = None;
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
                    drafts: state.mail_cursor.as_ref().and_then(|c| c.drafts.clone()),
                    folder: folder.clone().unwrap_or_default(),
                    period: *period,
                    session: uuid::Uuid::new_v4().to_string(),
                    ..Default::default()
                },
                MailRequest::SetMany { session, ids, .. } => state
                    .mail_cursor
                    .as_ref()
                    .filter(|c| &c.session == session && c.valid_selection(ids))
                    .cloned()
                    .ok_or(MailError::Detached)?,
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
                    (MailRequest::SetFlag { .. } | MailRequest::SetMany { change: MailChange::Flag(_), .. }, MailError::Protocol | MailError::Network) => {
                        MailError::FlagFailed
                    }
                    (MailRequest::SetRead { .. } | MailRequest::SetMany { change: MailChange::Read(_), .. }, MailError::Protocol | MailError::Network) => {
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
        let _io = self.lock_offline();
        let recovery = if matches!(request, MailRequest::Open { .. }) && result.is_ok() {
            self.store.load_recovery()
        } else {
            Ok(None)
        };
        let mut state = self.lock();
        if token.load(Ordering::Acquire) {
            return Err(MailError::Detached);
        }
        state.mail_request = None;
        if revoked(state.issue) || matches!(result, Err(MailError::Access)) {
            state.offline_session = None;
            state.mail_cursor = None;
            drop(state);
            self.store.clear_mail()?;
            return Err(MailError::Access);
        }
        let mut batch = result?;
        match recovery {
            Ok(Some(copy)) if copy.device == device => batch.recovery = Some(cursor.recover(copy)),
            Err(_) => batch.recovery_failed = true,
            _ => {}
        }
        if matches!(request, MailRequest::Open { .. }) {
            cursor.folders = batch.folders.clone().into();
            cursor.inbox = batch.folders.iter().any(|f| f.kind == 2 && f.id == cursor.folder);
            cursor.drafts = batch.folders.iter().find(|f| f.kind == 3).map(|f| f.id.clone());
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
            cursor.assistant.remove(id);
            cursor.attachments.remove(id);
            cursor.editable_drafts.remove(id);
            cursor.invitations.remove(id);
            cursor.cancellations.remove(id);
        }
        let now = chrono::Utc::now().timestamp_millis();
        for message in &mut batch.messages {
            if matches!(request, MailRequest::Open { .. } | MailRequest::More { .. } | MailRequest::Body { .. }) {
                cursor.remember_for_assistant(message, now);
            }
            if !cursor.inbox {
                message.invitation = None;
            }
            if let Some(invite) = &message.invitation {
                cursor.invitations.remove(&message.id);
                cursor.cancellations.remove(&message.id);
                if let Some(cancel) = &invite.cancellation {
                    cursor.cancellations.insert(message.id.clone(), cancel.clone());
                } else if !invite.cancelled && !invite.occurrence && cursor.ids.contains(&message.id) {
                    cursor.invitations.insert(message.id.clone(), invite.response_requested);
                }
            }
            if let Some(editable) = message.editable_draft {
                if editable && cursor.draft_version.is_some() && cursor.drafts.as_ref() == Some(&cursor.folder) {
                    cursor.editable_drafts.insert(message.id.clone());
                } else {
                    cursor.editable_drafts.remove(&message.id);
                }
            }
            if let Some(files) = &mut message.attachments {
                if matches!(request, MailRequest::Html { .. }) {
                    // HTML is optional. Only its CID images need fresh handles.
                    // Keep the Sync download handles even when the reader rejects HTML.
                    files.retain(|file| file.content_id.is_some());
                    let known = cursor.attachments.entry(message.id.clone()).or_default();
                    known.retain(|file| file.content_id.is_none());
                    known.extend(files.iter().cloned());
                } else {
                    cursor.attachments.insert(message.id.clone(), files.clone());
                }
            }
        }
        batch.session.clone_from(&cursor.session);
        batch.folder.clone_from(&cursor.folder);
        batch.partial = cursor.more;
        if matches!(request, MailRequest::SetRead { .. } | MailRequest::Move { .. }
            | MailRequest::SetMany { change: MailChange::Read(_), .. }) {
            state.watch.local_change(&cursor.folder, &batch);
            self.wake_inbox();
        }
        state.offline_session = None;
        let offline = state.snapshot.as_ref().is_some_and(|(_, c)| c.mail.offline);
        state.mail_cursor = Some(cursor);
        drop(state);
        if offline {
            // A cache failure must not turn a confirmed move into a retry.
            batch.cache_failed = self.update_offline(&device, &request, &batch).is_err();
        }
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
                .filter(|c| c.session == request.session)
                .and_then(|c| {
                    if c.ids.contains(&request.message) {
                        c.attachments.get(&request.message)
                    } else {
                        c.search_hits.get(&request.message).map(|hit| &hit.files)
                    }
                })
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
        mut request: Outgoing,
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
            let mut folder = cursor.folder.clone();
            if let Some(Source::Forward(id) | Source::Reply(id)) = &mut request.source {
                use crate::domain::pages::mail::recovery::Origin;
                match cursor.origin(id)? {
                    Origin::Folder { folder: original, id: item } => {
                        folder = original;
                        *id = item;
                    }
                    Origin::Search(long_id) => request.long_id = Some(long_id),
                }
            }
            if state.mail_request.is_some() {
                return Err(MailError::Detached);
            }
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

use crate::domain::pages::mail::search::{Hits, Search};

impl Calendar {
    pub fn search_mail(
        &self,
        enabled: bool,
        request: Search,
        search: impl FnOnce(&Account, &AtomicBool, &Search) -> crate::domain::pages::calendar::Result<Hits>,
    ) -> Result<Hits, MailError> {
        if !enabled {
            return Err(MailError::Disabled);
        }
        request.validate()?;
        let token = Arc::new(AtomicBool::new(false));
        let device = {
            let mut state = self.lock();
            if revoked(state.issue) {
                return Err(MailError::Access);
            }
            if state.mail_cursor.as_ref().is_none_or(|c| c.session != request.session) {
                return Err(MailError::Detached);
            }
            let device = state.snapshot.as_ref().ok_or(MailError::Detached)?.0.clone();
            // A newer query supersedes the last one, never an in-flight send or move.
            if let Some(previous) = state.mail_search.replace(token.clone()) {
                previous.store(true, Ordering::Release);
            }
            device
        };
        let result = (|| {
            let account = self.store.load()?.ok_or(MailError::Detached)?;
            if token.load(Ordering::Acquire) || account.device != device {
                return Err(MailError::Detached);
            }
            search(&account, &token, &request).map_err(|e| match MailError::from(e) {
                MailError::Protocol => MailError::Search,
                error => error,
            })
        })();
        let mut state = self.lock();
        if token.load(Ordering::Acquire) {
            return Err(MailError::Detached);
        }
        state.mail_search = None;
        if revoked(state.issue) {
            return Err(MailError::Access);
        }
        let hits = result?;
        if !request.directory {
            let cursor = state.mail_cursor.as_mut()
                .filter(|cursor| cursor.session == request.session)
                .ok_or(MailError::Detached)?;
            let sources = Arc::make_mut(&mut cursor.search_hits);
            if request.offset == 0 {
                sources.clear();
            }
            if sources.len() + hits.messages.len() > 10_024 {
                return Err(MailError::Search);
            }
            for hit in &hits.messages {
                sources.insert(hit.message.id.clone(), crate::domain::pages::mail::search::SearchSource {
                    long_id: hit.long_id.clone(),
                    files: hit.message.attachments.clone().unwrap_or_default(),
                });
            }
        }
        Ok(hits)
    }
}

use crate::domain::pages::mail::outgoing::ServerDraft;

impl Calendar {
    pub fn save_mail_draft(
        &self,
        enabled: bool,
        draft: ServerDraft,
        save: impl FnOnce(&Account, &AtomicBool, &mut MailCursor, &ServerDraft) -> Result<(), MailError>,
    ) -> Result<(), MailError> {
        if !enabled {
            return Err(MailError::Disabled);
        }
        draft.validate()?;
        let token = Arc::new(AtomicBool::new(false));
        let (device, mut cursor) = {
            let mut state = self.lock();
            if revoked(state.issue) {
                return Err(MailError::Access);
            }
            let device = state.snapshot.as_ref().ok_or(MailError::Detached)?.0.clone();
            let cursor = state.mail_cursor.as_ref()
                .filter(|c| c.session == draft.session && state.mail_request.is_none())
                .ok_or(MailError::Detached)?;
            let folder = cursor.drafts.as_ref().ok_or(MailError::DraftVersion)?;
            if let Some(id) = &draft.id {
                if folder != &cursor.folder || !cursor.ids.contains(id)
                    || !cursor.editable_drafts.contains(id) {
                    return Err(MailError::DraftConflict);
                }
            }
            let cursor = cursor.clone();
            state.mail_request = Some(token.clone());
            (device, cursor)
        };
        let result = (|| {
            let account = self.store.load()?.ok_or(MailError::Detached)?;
            if account.device != device || token.load(Ordering::Acquire) {
                return Err(MailError::Detached);
            }
            save(&account, &token, &mut cursor, &draft)
        })();
        let mut state = self.lock();
        if token.load(Ordering::Acquire) {
            return Err(MailError::Detached);
        }
        state.mail_request = None;
        if revoked(state.issue) {
            return Err(MailError::Access);
        }
        result?;
        state.mail_cursor = Some(cursor);
        Ok(())
    }
}

use crate::domain::pages::mail::MeetingReply;

impl Calendar {
    pub fn respond_to_invitation(
        &self,
        enabled: bool,
        reply: MeetingReply,
        respond: impl FnOnce(&Account, &AtomicBool, &str, &MeetingReply) -> Result<(), MailError>,
    ) -> Result<(), MailError> {
        if !enabled {
            return Err(MailError::Disabled);
        }
        let token = Arc::new(AtomicBool::new(false));
        let (device, folder) = {
            let mut state = self.lock();
            if revoked(state.issue) {
                return Err(MailError::Access);
            }
            let device = state.snapshot.as_ref().ok_or(MailError::Detached)?.0.clone();
            let cursor = state.mail_cursor.as_ref()
                .filter(|c| c.session == reply.session && c.inbox && c.ids.contains(&reply.id))
                .ok_or(MailError::Invitation)?;
            let requested = cursor.invitations.get(&reply.id).ok_or(MailError::Invitation)?;
            if (reply.notify && !requested) || state.mail_request.is_some() {
                return Err(MailError::Invitation);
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
            respond(&account, &token, &folder, &reply)
        })();
        let mut state = self.lock();
        if token.load(Ordering::Acquire) {
            return Err(MailError::Detached);
        }
        state.mail_request = None;
        // A timeout may happen after Exchange already processed the reply.
        // Require a fresh sync before another attempt in that case.
        if matches!(result, Ok(()) | Err(MailError::ReplyUnconfirmed | MailError::Invitation)) {
            if let Some(cursor) = &mut state.mail_cursor {
                cursor.invitations.remove(&reply.id);
            }
            if state.active.is_some() {
                state.refresh_after_sync = true;
            } else {
                state.next = 0;
            }
            drop(state);
            let _ = self.wake.try_send(());
        }
        result
    }
}

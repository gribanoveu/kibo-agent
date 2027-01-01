//! A turn owns a private inbox snapshot. Never borrow or advance the UI cursor.
use super::{revoked, Calendar, State};
use crate::domain::ui::features::Features;
use crate::domain::pages::mail::{
    MailCursor, MailError, MailRequest, MailSource, ModelInbox, ModelMailReader, ModelMessage,
    Period,
};
use std::sync::{atomic::Ordering, Arc, Mutex};

impl State {
    pub(super) fn revoke_mail_grant(&mut self) {
        std::mem::take(&mut self.mail_grant).store(true, Ordering::Release);
    }

    fn mail_device(&self) -> Option<&str> {
        let (device, cache) = self.snapshot.as_ref()?;
        (self.enabled && cache.mail.model_access && !revoked(self.issue)).then_some(device)
    }
}

impl Calendar {
    pub fn assist_mail(
        &self, features: Features, session: &str, action: crate::domain::pages::mail::assistant::Assist,
    ) -> Result<String, MailError> {
        use crate::services::chat::llm_session;
        let (input, token) = {
            let state = self.lock();
            let access = features.with_mail_access(state.mail_device().is_some());
            if !self.mail_enabled.load(Ordering::Acquire) || !access.offers(crate::domain::chat::tools::ToolName::MailRead) {
                return Err(MailError::Disabled);
            }
            let cursor = state.mail_cursor.as_ref().filter(|c| c.session == session).ok_or(MailError::Detached)?;
            (action.input(cursor, chrono::Utc::now().timestamp_millis())?, state.mail_grant.clone())
        };
        let cancelled = || token.load(Ordering::Acquire) || !self.mail_enabled.load(Ordering::Acquire);
        let model = llm_session::resolve(None).map_err(|_| MailError::Assistant)?;
        let request = action.request(input, model.model.clone(), model.reply_language);
        if cancelled() { return Err(MailError::Disabled); }
        let response = model.provider.chat_stream(request, &|_| {}, &cancelled);
        if cancelled() { return Err(MailError::Disabled); }
        let answer = response.map_err(|_| MailError::Assistant)?.text;
        if answer.trim().is_empty() { return Err(MailError::Assistant); }
        Ok(answer.trim().to_owned())
    }

    pub fn model_mail_reader(
        self: &Arc<Self>,
        source: impl MailSource + Send + Sync + 'static,
    ) -> Option<ModelMailReader> {
        if !self.mail_enabled.load(Ordering::Acquire) {
            return None;
        }
        let (device, token) = {
            let state = self.lock();
            (state.mail_device()?.to_owned(), state.mail_grant.clone())
        };
        let calendar = self.clone();
        let snapshot = Mutex::new(None::<Arc<ModelInbox>>);
        Some(Arc::new(move || {
            let check = || {
                if token.load(Ordering::Acquire)
                    || !calendar.mail_enabled.load(Ordering::Acquire)
                    || calendar.lock().mail_device() != Some(device.as_str())
                {
                    return Err(MailError::Disabled);
                }
                Ok(())
            };
            let mut slot = snapshot.lock().map_err(|_| MailError::Detached)?;
            check()?;
            if let Some(inbox) = slot.as_ref() {
                return Ok(inbox.clone());
            }
            let account = calendar.store.load()?.ok_or(MailError::Detached)?;
            if account.device != device {
                return Err(MailError::Detached);
            }
            let mut cursor = MailCursor::default();
            let batch = source.execute(
                &account,
                &token,
                &mut cursor,
                &MailRequest::Open {
                    folder: None,
                    period: Period::Week,
                },
            )?;
            let cutoff = (chrono::Utc::now() - chrono::Duration::days(7)).timestamp_millis();
            let mut partial = cursor.more || batch.partial;
            let mut messages = Vec::new();
            for item in batch.messages {
                let Some(received) = item.received else {
                    partial = true;
                    continue;
                };
                if received < cutoff {
                    continue;
                }
                let text = item.text.unwrap_or_default();
                messages.push(ModelMessage {
                    id: uuid::Uuid::new_v4().to_string(),
                    received,
                    read: item.read,
                    subject: item.subject.unwrap_or_default().chars().take(256).collect(),
                    sender: item.sender.unwrap_or_default().chars().take(256).collect(),
                    truncated: item.truncated.unwrap_or(false) || text.chars().nth(8000).is_some(),
                    text: text.chars().take(8000).collect(),
                });
            }
            messages.sort_by_key(|m| std::cmp::Reverse(m.received));
            let inbox = Arc::new(ModelInbox { messages, partial });
            check()?;
            *slot = Some(inbox.clone());
            Ok(inbox)
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::super::tests::{calendar, login, Memory};
    use super::*;
    use crate::domain::pages::{
        calendar::{Account, Result},
        mail::{Inbox, MailSettings, Message},
    };
    use std::sync::atomic::AtomicBool;

    struct Source(Box<dyn Fn() + Send + Sync>);
    impl MailSource for Source {
        fn execute(
            &self,
            _: &Account,
            _: &AtomicBool,
            cursor: &mut MailCursor,
            request: &MailRequest,
        ) -> Result<Inbox> {
            assert!(matches!(
                request,
                MailRequest::Open {
                    folder: None,
                    period: Period::Week
                }
            ));
            assert!(cursor.key.is_empty());
            (self.0)();
            cursor.more = true;
            Ok(Inbox {
                messages: vec![
                    Message {
                        id: "server-id".into(),
                        received: Some(chrono::Utc::now().timestamp_millis()),
                        text: Some("я".repeat(9000)),
                        ..Default::default()
                    },
                    Message {
                        id: "old".into(),
                        received: Some(1),
                        ..Default::default()
                    },
                ],
                ..Default::default()
            })
        }
    }

    #[test]
    fn a_private_inbox_expires_even_if_permission_is_immediately_restored() {
        let c = calendar(Arc::new(Memory::default()), |_| Ok(()));
        c.connect(login(), true).unwrap();
        c.set_mail_enabled(true);
        c.lock().mail_cursor = Some(MailCursor {
            session: "ui".into(),
            key: "current".into(),
            ..Default::default()
        });
        let grant = |model_access| {
            c.save_mail_settings(
                true,
                "ui",
                MailSettings {
                    model_access,
                    ..Default::default()
                },
            )
            .unwrap()
        };
        assert!(c.model_mail_reader(Source(Box::new(|| panic!()))).is_none());
        let edit = || crate::domain::pages::mail::assistant::Assist::Correct { text: "draft".into() };
        assert!(matches!(c.assist_mail(Features::all(), "ui", edit()), Err(MailError::Disabled)));
        grant(true);
        assert!(matches!(c.assist_mail(Features::default(), "ui", edit()), Err(MailError::Disabled)));
        assert!(matches!(c.assist_mail(Features::all(), "expired", edit()), Err(MailError::Detached)));
        let reader = c.model_mail_reader(Source(Box::new(|| {}))).unwrap();
        let data = reader().unwrap();
        assert!(Arc::ptr_eq(&data, &reader().unwrap()));
        assert!(data.partial);
        assert_eq!(data.messages.len(), 1);
        assert_ne!(data.messages[0].id, "server-id");
        assert_eq!(data.messages[0].text.chars().count(), 8000);
        assert!(data.messages[0].truncated);
        assert_eq!(c.lock().mail_cursor.as_ref().unwrap().key, "current");
        grant(false);
        grant(true);
        assert!(reader().is_err());
        let target = c.clone();
        let reader = c
            .model_mail_reader(Source(Box::new(move || target.set_mail_enabled(false))))
            .unwrap();
        assert!(reader().is_err());
        assert!(c.model_mail_reader(Source(Box::new(|| panic!()))).is_none());
    }
}

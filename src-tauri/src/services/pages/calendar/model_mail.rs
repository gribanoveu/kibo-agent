//! A turn owns private inbox and search snapshots. Never borrow or advance the UI cursor.
use super::{revoked, Calendar, State};
use crate::domain::pages::calendar::{Account, Result as ExchangeResult};
use crate::domain::pages::mail::{
    search::{Hits, Search},
    MailCursor, MailError, MailRequest, MailSource, Message, ModelInbox, ModelMailQuery,
    ModelMailReader, ModelMessage, Period,
};
use crate::domain::ui::features::Features;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};

#[derive(Default)]
struct TurnMail {
    inbox: Option<Arc<ModelInbox>>,
    // A turn is bounded even when the model keeps changing its query.
    searches: Vec<(String, Arc<ModelInbox>)>,
}

impl TurnMail {
    fn listed(&self, id: &str) -> Option<Arc<ModelInbox>> {
        self.inbox
            .iter()
            .chain(self.searches.iter().map(|(_, data)| data))
            .find(|data| data.messages.iter().any(|message| message.id == id))
            .cloned()
    }
}

fn snapshot(
    rows: impl IntoIterator<Item = Message>,
    mut partial: bool,
    cutoff: Option<i64>,
) -> Arc<ModelInbox> {
    let mut messages = Vec::new();
    for item in rows {
        let Some(received) = item.received else {
            partial = true;
            continue;
        };
        if cutoff.is_some_and(|minimum| received < minimum) {
            continue;
        }
        let text = item.text.unwrap_or_default();
        messages.push(ModelMessage {
            id: uuid::Uuid::new_v4().to_string(),
            conversation: item.conversation.filter(|id| !id.is_empty()),
            received,
            read: item.read,
            subject: item.subject.unwrap_or_default().chars().take(256).collect(),
            sender: item.sender.unwrap_or_default().chars().take(256).collect(),
            truncated: item.truncated.unwrap_or(false) || text.chars().nth(8000).is_some(),
            text: text.chars().take(8000).collect(),
        });
    }
    messages.sort_by_key(|m| std::cmp::Reverse(m.received));
    Arc::new(ModelInbox { messages, partial })
}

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
        &self,
        features: Features,
        session: &str,
        action: crate::domain::pages::mail::assistant::Assist,
    ) -> Result<String, MailError> {
        use crate::services::chat::llm_session;
        let (input, token) = {
            let state = self.lock();
            let access = features.with_mail_access(state.mail_device().is_some());
            if !self.mail_enabled.load(Ordering::Acquire)
                || !access.offers(crate::domain::chat::tools::ToolName::MailRead)
            {
                return Err(MailError::Disabled);
            }
            let cursor = state
                .mail_cursor
                .as_ref()
                .filter(|c| c.session == session)
                .ok_or(MailError::Detached)?;
            (
                action.input(cursor, chrono::Utc::now().timestamp_millis())?,
                state.mail_grant.clone(),
            )
        };
        let cancelled =
            || token.load(Ordering::Acquire) || !self.mail_enabled.load(Ordering::Acquire);
        let model = llm_session::resolve(None).map_err(|_| MailError::Assistant)?;
        let request = action.request(input, model.model.clone(), model.reply_language);
        if cancelled() {
            return Err(MailError::Disabled);
        }
        let response = model.provider.chat_stream(request, &|_| {}, &cancelled);
        if cancelled() {
            return Err(MailError::Disabled);
        }
        let answer = response.map_err(|_| MailError::Assistant)?.text;
        if answer.trim().is_empty() {
            return Err(MailError::Assistant);
        }
        Ok(answer.trim().to_owned())
    }

    pub fn model_mail_reader(
        self: &Arc<Self>,
        source: impl MailSource + Send + Sync + 'static,
        search: impl Fn(&Account, &AtomicBool, &Search) -> ExchangeResult<Hits> + Send + Sync + 'static,
    ) -> Option<ModelMailReader> {
        if !self.mail_enabled.load(Ordering::Acquire) {
            return None;
        }
        let (device, token, all_folders) = {
            let state = self.lock();
            (
                state.mail_device()?.to_owned(),
                state.mail_grant.clone(),
                state.snapshot.as_ref()?.1.mail.model_all_folders,
            )
        };
        let calendar = self.clone();
        let cache = Mutex::new(TurnMail::default());
        Some(Arc::new(move |query| {
            let check = || {
                if token.load(Ordering::Acquire)
                    || !calendar.mail_enabled.load(Ordering::Acquire)
                    || calendar.lock().mail_device() != Some(device.as_str())
                {
                    return Err(MailError::Detached);
                }
                Ok(())
            };
            let mut turn = cache.lock().map_err(|_| MailError::Detached)?;
            check()?;
            let request = match query {
                ModelMailQuery::Listed(id) => return Ok(turn.listed(&id).unwrap_or_default()),
                ModelMailQuery::Inbox => {
                    if let Some(data) = &turn.inbox {
                        return Ok(data.clone());
                    }
                    None
                }
                ModelMailQuery::Search(query) => {
                    if !all_folders {
                        return Err(MailError::Disabled);
                    }
                    let request = Search {
                        session: String::new(),
                        directory: false,
                        offset: 0,
                        query,
                    };
                    request.validate()?;
                    if let Some((_, data)) = turn.searches.iter().find(|(q, _)| *q == request.query)
                    {
                        return Ok(data.clone());
                    }
                    if turn.searches.len() >= 8 {
                        return Err(MailError::Search);
                    }
                    Some(request)
                }
            };
            let account = calendar.store.load()?.ok_or(MailError::Detached)?;
            if account.device != device {
                return Err(MailError::Detached);
            }
            check()?;
            if let Some(request) = request {
                let hits = search(&account, &token, &request)?;
                check()?;
                let data = snapshot(
                    hits.messages.into_iter().map(|h| h.message),
                    hits.next.is_some(),
                    None,
                );
                turn.searches.push((request.query, data.clone()));
                return Ok(data);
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
            check()?;
            let cutoff = (chrono::Utc::now() - chrono::Duration::days(7)).timestamp_millis();
            let data = snapshot(batch.messages, cursor.more || batch.partial, Some(cutoff));
            turn.inbox = Some(data.clone());
            Ok(data)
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
    fn no_search(_: &Account, _: &AtomicBool, _: &Search) -> ExchangeResult<Hits> {
        panic!("no mailbox search expected")
    }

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
    fn search_is_explicit_private_bounded_and_revoked_with_the_setting() {
        use crate::domain::pages::mail::search::Hit;
        let c = calendar(Arc::new(Memory::default()), |_| Ok(()));
        c.connect(login(), true).unwrap();
        c.set_mail_enabled(true);
        c.lock().mail_cursor = Some(MailCursor {
            session: "ui".into(),
            ..Default::default()
        });
        let save = |model_access, model_all_folders| {
            c.save_mail_settings(
                true,
                "ui",
                MailSettings {
                    model_access,
                    model_all_folders,
                    ..Default::default()
                },
            )
            .unwrap()
        };
        let query = || ModelMailQuery::Search("project".into());
        let source = || Source(Box::new(|| panic!("must not sync inbox")));
        save(true, false);
        let limited = c.model_mail_reader(source(), no_search).unwrap();
        assert!(matches!(limited(query()), Err(MailError::Disabled)));
        save(true, true);
        assert!(limited(query()).is_err());
        let reader = c
            .model_mail_reader(source(), |_, _, request| {
                assert!(!request.directory);
                assert_eq!(request.offset, 0);
                Ok(Hits {
                    next: Some(25),
                    messages: vec![Hit {
                        message: Message {
                            id: "server".into(),
                            received: Some(1),
                            subject: Some("Other title".into()),
                            text: Some(request.query.clone()),
                            ..Default::default()
                        },
                        search_folder: Some("other-folder".into()),
                        can_reply: true,
                        long_id: Some("long".into()),
                    }],
                    ..Default::default()
                })
            })
            .unwrap();
        assert!(reader(ModelMailQuery::Search(" ".into())).is_err());
        let data = reader(query()).unwrap();
        assert!(data.partial);
        assert_eq!(data.messages[0].text, "project");
        assert!(Arc::ptr_eq(&data, &reader(query()).unwrap()));
        let read = || ModelMailQuery::Listed(data.messages[0].id.clone());
        assert!(Arc::ptr_eq(&data, &reader(read()).unwrap()));
        assert!(reader(ModelMailQuery::Listed("server".into()))
            .unwrap()
            .messages
            .is_empty());
        for i in 1..8 {
            assert!(reader(ModelMailQuery::Search(format!("term{i}"))).is_ok());
        }
        assert!(reader(ModelMailQuery::Search("ninth".into())).is_err());
        assert!(Arc::ptr_eq(&data, &reader(read()).unwrap()));
        assert!(c
            .lock()
            .mail_cursor
            .as_ref()
            .unwrap()
            .search_hits
            .is_empty());
        save(true, false);
        assert!(reader(read()).is_err());
        save(false, true);
        assert!(!c.mail_settings(true).unwrap().model_all_folders);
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
        assert!(c
            .model_mail_reader(Source(Box::new(|| panic!())), no_search)
            .is_none());
        let edit = || crate::domain::pages::mail::assistant::Assist::Correct {
            text: "draft".into(),
        };
        assert!(matches!(
            c.assist_mail(Features::all(), "ui", edit()),
            Err(MailError::Disabled)
        ));
        grant(true);
        assert!(matches!(
            c.assist_mail(Features::default(), "ui", edit()),
            Err(MailError::Disabled)
        ));
        assert!(matches!(
            c.assist_mail(Features::all(), "expired", edit()),
            Err(MailError::Detached)
        ));
        let reader = c
            .model_mail_reader(Source(Box::new(|| {})), no_search)
            .unwrap();
        let data = reader(ModelMailQuery::Inbox).unwrap();
        assert!(Arc::ptr_eq(&data, &reader(ModelMailQuery::Inbox).unwrap()));
        assert!(data.partial);
        assert_eq!(data.messages.len(), 1);
        assert_ne!(data.messages[0].id, "server-id");
        assert_eq!(data.messages[0].text.chars().count(), 8000);
        assert!(data.messages[0].truncated);
        assert_eq!(c.lock().mail_cursor.as_ref().unwrap().key, "current");
        grant(false);
        grant(true);
        assert!(reader(ModelMailQuery::Inbox).is_err());
        let target = c.clone();
        let reader = c
            .model_mail_reader(
                Source(Box::new(move || target.set_mail_enabled(false))),
                no_search,
            )
            .unwrap();
        assert!(reader(ModelMailQuery::Inbox).is_err());
        assert!(c
            .model_mail_reader(Source(Box::new(|| panic!())), no_search)
            .is_none());
    }
}

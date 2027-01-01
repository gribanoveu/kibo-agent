//! A read-only preview. Never persist an Exchange session, file handles or HTML.
use super::{Inbox, Message};

#[derive(serde::Serialize, serde::Deserialize)]
pub struct OfflineInbox {
    pub device: String,
    pub folder: String,
    pub saved: i64,
    pub messages: Vec<Message>,
}

impl OfflineInbox {
    pub fn capture(device: &str, inbox: &Inbox, now: i64) -> Self {
        let mut copy = Self {
            device: device.into(),
            folder: inbox.folder.clone(),
            saved: now,
            messages: inbox.messages.clone(),
        };
        copy.prune(now);
        copy.messages.sort_by_key(|m| std::cmp::Reverse(m.received));
        copy.messages.truncate(100);
        for m in &mut copy.messages {
            m.attachments = None;
            m.invitation = None;
        }
        copy
    }

    pub fn prune(&mut self, now: i64) {
        let week = now.saturating_sub(7 * 86_400_000)..=now;
        self.messages
            .retain(|m| m.received.is_some_and(|date| week.contains(&date)));
    }

    pub fn apply(&mut self, delta: &Inbox) {
        self.messages.retain(|m| !delta.removed.contains(&m.id));
        for change in &delta.messages {
            if let Some(m) = self.messages.iter_mut().find(|m| m.id == change.id) {
                m.read = change.read.or(m.read);
                m.flagged = change.flagged.or(m.flagged);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::pages::mail::Attachment;

    #[test]
    fn only_recent_text_survives_and_confirmed_changes_are_applied() {
        let now = 900_000_000;
        let mut batch = Inbox::default();
        for n in 0..110 {
            batch.messages.push(Message {
                id: n.to_string(),
                received: Some(now - n),
                attachments: Some(vec![Attachment::new("hidden.pdf", "secret", None)]),
                ..Default::default()
            });
        }
        batch.messages.reverse();
        let mut copy = OfflineInbox::capture("d", &batch, now);
        assert_eq!(copy.messages.len(), 100);
        assert_eq!(copy.messages[0].id, "0");
        assert!(copy.messages.iter().all(|m| m.attachments.is_none()));
        copy.apply(&Inbox {
            removed: vec!["0".into()],
            messages: vec![Message {
                id: "1".into(),
                read: Some(true),
                ..Default::default()
            }],
            ..Default::default()
        });
        assert_eq!(copy.messages[0].read, Some(true));
        copy.prune(now + 7 * 86_400_000);
        assert!(copy.messages.is_empty());
    }
}

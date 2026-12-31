use super::{MailCursor, MailError};

#[derive(serde::Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum FolderEdit {
    Create {
        parent: Option<String>,
        name: String,
    },
    Rename {
        id: String,
        name: String,
    },
    Delete {
        id: String,
    },
}

// Only the current hierarchy can supply a rename's parent or a deletion target.
pub enum FolderChange {
    Create {
        parent: String,
        name: String,
    },
    Rename {
        id: String,
        parent: String,
        name: String,
    },
    Delete {
        id: String,
    },
}

impl MailCursor {
    pub fn folder_change(&self, edit: FolderEdit) -> Result<FolderChange, MailError> {
        let custom = |id: &str| {
            self.folders
                .iter()
                .find(|f| f.id == id && f.kind == 12 && f.id != "0")
                .ok_or(MailError::FolderChanged)
        };
        let name_for = |name: String, parent: Option<&str>, except: Option<&str>| {
            let name = name.trim();
            if name.is_empty()
                || name.encode_utf16().count() > 255
                || name.chars().any(char::is_control)
            {
                return Err(MailError::FolderName);
            }
            if self.folders.iter().any(|f| {
                f.parent.as_deref() == parent
                    && Some(f.id.as_str()) != except
                    && f.name.to_lowercase() == name.to_lowercase()
            }) {
                return Err(MailError::FolderExists);
            }
            Ok(name.to_owned())
        };
        match edit {
            FolderEdit::Create { parent, name } => {
                if let Some(id) = &parent {
                    if !self
                        .folders
                        .iter()
                        .any(|f| &f.id == id && f.kind != 6 && id != "0")
                    {
                        return Err(MailError::FolderChanged);
                    }
                }
                let name = name_for(name, parent.as_deref(), None)?;
                Ok(FolderChange::Create {
                    name,
                    parent: parent.unwrap_or_else(|| "0".into()),
                })
            }
            FolderEdit::Rename { id, name } => {
                let folder = custom(&id)?;
                let name = name_for(name, folder.parent.as_deref(), Some(&id))?;
                if name == folder.name {
                    return Err(MailError::FolderName);
                }
                Ok(FolderChange::Rename {
                    id,
                    name,
                    parent: folder.parent.clone().unwrap_or_else(|| "0".into()),
                })
            }
            FolderEdit::Delete { id } => {
                custom(&id)?;
                Ok(FolderChange::Delete { id })
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::pages::mail::MailFolder;

    #[test]
    fn only_custom_mail_folders_are_mutable_and_names_are_unique_per_parent() {
        let cursor = MailCursor {
            folders: vec![
                MailFolder {
                    id: "in".into(),
                    name: "Inbox".into(),
                    kind: 2,
                    parent: None,
                },
                MailFolder {
                    id: "a".into(),
                    name: "Архив".into(),
                    kind: 12,
                    parent: Some("in".into()),
                },
            ]
            .into(),
            ..Default::default()
        };
        for id in ["in", "other"] {
            assert!(cursor
                .folder_change(FolderEdit::Delete { id: id.into() })
                .is_err());
            assert!(cursor
                .folder_change(FolderEdit::Rename {
                    id: id.into(),
                    name: "x".into()
                })
                .is_err());
        }
        let create = |parent, name: &str| {
            cursor.folder_change(FolderEdit::Create {
                parent,
                name: name.into(),
            })
        };
        assert!(matches!(
            create(Some("in".into()), " архив "),
            Err(MailError::FolderExists)
        ));
        assert!(create(Some("other".into()), "x").is_err());
        assert!(create(None, "   ").is_err());
        assert!(create(None, "Архив").is_ok());
        let rename = cursor.folder_change(FolderEdit::Rename {
            id: "a".into(),
            name: " 2026 ".into(),
        });
        assert!(
            matches!(rename, Ok(FolderChange::Rename {parent, name, ..}) if parent == "in" && name == "2026")
        );
    }
}

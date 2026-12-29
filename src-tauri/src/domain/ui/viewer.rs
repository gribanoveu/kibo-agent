//! What the Markdown window refuses: the window a file was opened in and the
//! file itself. Codas rather than sentences, so the window says it in the
//! interface language (`docs/65-interface-language.md`).

use crate::domain::ui::ui_text::UiText;

/// The Markdown viewer's refusals.
#[derive(Debug, thiserror::Error)]
pub enum ViewerError {
    /// The window asked for its file, and none was ever given to it — a viewer
    /// opened without one, or after the process that made it lost the record.
    #[error("this window has no file")]
    NoFile,
}

impl UiText for ViewerError {
    fn code(&self) -> &'static str {
        match self {
            Self::NoFile => "viewer.no_file",
        }
    }

    fn params(&self) -> Vec<(&'static str, String)> {
        match self {
            Self::NoFile => Vec::new(),
        }
    }
}

#[cfg(test)]
impl ViewerError {
    /// One per variant — the catalog test checks each, `architecture.rs`
    /// holds the list complete.
    pub fn ui_samples() -> Vec<Self> {
        vec![Self::NoFile]
    }
}

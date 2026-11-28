//! The transition: an area whose errors have no catalog codes yet.
//!
//! Six areas got codes with the backend base (`docs/65-interface-language.md`,
//! LC-2); the rest get theirs with the stage that translates the screen
//! showing them (LC-8, LC-9). Until then a command still returns their error,
//! and `?` needs a road into [`UiError`]: the error's own English text, as
//! `raw`, which the window shows untranslated rather than not at all.
//!
//! Each row below is deleted the moment its area can say `impl UiText` — the
//! blanket `From<E: UiText>` then takes over, and the two cannot coexist.
//! They live here, not beside the types, so that the whole list is one page
//! and the boundary is the only layer that knows about the shortcut.

use crate::domain::artifacts::ArtifactError;
use crate::domain::board::BoardError;
use crate::domain::catalog::CatalogError;
use crate::domain::code_host::CodeHostError;
use crate::domain::dictation::DictationError;
use crate::domain::git_branches::GitBranchError;
use crate::domain::git_changes::GitChangesError;
use crate::domain::meeting::MeetingError;
use crate::domain::mongo::MongoError;
use crate::domain::prototype::PrototypeError;
use crate::domain::ui_error::UiError;
use crate::infra::daily_metrics::DailyMetricsError;
use crate::infra::tool_call_log::ToolCallLogError;

macro_rules! untranslated {
    ($($error:ty),+ $(,)?) => {
        $(
            impl From<$error> for UiError {
                fn from(error: $error) -> Self {
                    Self::raw(error)
                }
            }
        )+
    };
}

untranslated!(
    ArtifactError,
    BoardError,
    CatalogError,
    CodeHostError,
    DailyMetricsError,
    DictationError,
    GitBranchError,
    GitChangesError,
    MeetingError,
    MongoError,
    PrototypeError,
    ToolCallLogError,
);

//! A user-facing error's translation code and the parameters its text takes
//! (`docs/65-interface-language.md`, LC-2). Pure: no serde, no framework —
//! the catalog (`src/locales/en.json`) holds the text for each code, and a
//! test holds the two in step. The boundary turns this into `UiError` in
//! LC-5; until then commands keep returning the `#[error]` string.

/// The code is `<area>.<variant>`, stable across releases: the catalog key.
/// Implemented with an exhaustive `match`, so a new variant without a code
/// does not compile.
pub trait UiText {
    fn code(&self) -> &'static str;
    /// The values the text's `{name}` placeholders take. An OS reason or a
    /// provider's own words go here untranslated — they are not the app's text.
    fn params(&self) -> Vec<(&'static str, String)> {
        Vec::new()
    }
}

/// One `reason` parameter — the common shape of a wrapped cause.
pub fn reason(value: impl ToString) -> Vec<(&'static str, String)> {
    vec![("reason", value.to_string())]
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    fn catalog() -> serde_json::Map<String, serde_json::Value> {
        serde_json::from_str(include_str!("../../../../src/locales/en.json")).unwrap()
    }

    /// The `{name}` placeholders of a catalog text, in order.
    fn placeholders(text: &str) -> Vec<&str> {
        let mut out = Vec::new();
        let mut rest = text;
        while let Some(start) = rest.find('{') {
            let after = &rest[start + 1..];
            let end = after.find('}').expect("a catalog placeholder is closed");
            out.push(&after[..end]);
            rest = &after[end + 1..];
        }
        out
    }

    /// Every sample's code is a catalog key, its parameters are exactly the
    /// text's placeholders, and the text filled with them is the error's own
    /// `Display` — so a code swapped between variants of the same shape (both
    /// `{id}`) shows the wrong text and fails here. `internal` re-frames a
    /// non-user failure on purpose and is exempt.
    fn check<E: UiText + std::fmt::Display>(samples: Vec<E>, codes: &mut HashSet<&'static str>) {
        let catalog = catalog();
        for sample in samples {
            let code = sample.code();
            let text = catalog.get(code).unwrap_or_else(|| panic!("{code} is not in en.json"));
            let text = text.as_str().unwrap_or_else(|| panic!("{code} is not a string"));
            let params = sample.params();
            let mut asked: Vec<&str> = params.iter().map(|(name, _)| *name).collect();
            let mut written = placeholders(text);
            asked.sort_unstable();
            written.sort_unstable();
            assert_eq!(asked, written, "{code}: parameters and placeholders differ");
            if code != "internal" {
                let mut rendered = text.to_string();
                for (name, value) in &params {
                    rendered = rendered.replace(&format!("{{{name}}}"), value);
                }
                assert_eq!(rendered, sample.to_string(), "{code}: the catalog text is not the error's own");
            }
            codes.insert(code);
        }
    }

    /// A parse's sentence is its own words with where it stopped, and the
    /// Russian for that prefix is Russian too: a new kind copied from `en.json`
    /// leaves an English "line 1, column 6" inside a Russian sentence, which
    /// no parity test can see.
    #[test]
    fn a_parse_sentence_says_where_it_stopped_in_its_own_language() {
        let ru: serde_json::Map<String, serde_json::Value> =
            serde_json::from_str(include_str!("../../../../src/locales/ru.json")).unwrap();
        for kind in crate::domain::pages::mongo::ParseKind::ui_samples() {
            let code = kind.code();
            let text = ru.get(code).and_then(|v| v.as_str()).unwrap_or_else(|| panic!("{code} is not in ru.json"));
            assert!(text.starts_with("строка {line}, столбец {column}: "), "{code}: {text}");
        }
    }

    /// All codes the domain produces, one sample per variant (`ui_samples`
    /// beside each enum; `architecture.rs` holds the samples complete).
    fn all_codes() -> HashSet<&'static str> {
        let mut codes = HashSet::new();
        check(crate::domain::ui::settings::AppDirError::ui_samples(), &mut codes);
        check(crate::domain::ui::settings::CredentialsError::ui_samples(), &mut codes);
        check(crate::domain::ui::settings::SettingsError::ui_samples(), &mut codes);
        check(crate::domain::ui::settings::RecentFoldersError::ui_samples(), &mut codes);
        check(crate::domain::workspace::workspace::WorkspaceError::ui_samples(), &mut codes);
        check(crate::domain::llm::llm::LlmError::ui_samples(), &mut codes);
        check(crate::domain::agents::mcp::McpConfigError::ui_samples(), &mut codes);
        check(crate::domain::agents::mcp::McpError::ui_samples(), &mut codes);
        check(crate::infra::stores::index_store::IndexStoreError::ui_samples(), &mut codes);
        check(crate::services::index::repo_index::RepoSyncError::ui_samples(), &mut codes);
        check(crate::services::index::workspace_index::WorkspaceIndexError::ui_samples(), &mut codes);
        check(crate::domain::chat::turn::DecisionError::ui_samples(), &mut codes);
        check(crate::services::chat::llm_chat::TurnError::ui_samples(), &mut codes);
        check(crate::services::chat::turn_setup::TurnSetupError::ui_samples(), &mut codes);
        check(crate::domain::chat::chat_record::ChatError::ui_samples(), &mut codes);
        check(crate::domain::workspace::git_branches::WorktreeError::ui_samples(), &mut codes);
        check(crate::domain::chat::turn::TurnBusy::ui_samples(), &mut codes);
        check(crate::domain::ui::viewer::ViewerError::ui_samples(), &mut codes);
        check(crate::domain::workspace::git_branches::GitBranchError::ui_samples(), &mut codes);
        check(crate::domain::workspace::git_changes::GitChangesError::ui_samples(), &mut codes);
        check(crate::domain::pages::board::BoardError::ui_samples(), &mut codes);
        check(crate::domain::ui::catalog::CatalogError::ui_samples(), &mut codes);
        check(crate::domain::pages::mongo::MongoError::ui_samples(), &mut codes);
        check(crate::domain::pages::kafka::KafkaError::ui_samples(), &mut codes);
        check(crate::domain::pages::mongo::ParseError::ui_samples(), &mut codes);
        check(crate::domain::pages::mongo::Shape::ui_samples(), &mut codes);
        check(crate::domain::pages::prototype::PrototypeError::ui_samples(), &mut codes);
        check(crate::domain::pages::mail::MailError::ui_samples(), &mut codes);
        check(crate::domain::pages::calendar::CalendarError::ui_samples(), &mut codes);
        check(crate::domain::pages::meeting::MeetingError::ui_samples(), &mut codes);
        check(crate::domain::pages::artifacts::ArtifactError::ui_samples(), &mut codes);
        check(crate::domain::chat::dictation::DictationError::ui_samples(), &mut codes);
        check(crate::domain::workspace::code_host::CodeHostError::ui_samples(), &mut codes);
        check(crate::domain::pages::http_client::HttpError::ui_samples(), &mut codes);
        check(crate::domain::pages::http_client::StandFailure::ui_samples(), &mut codes);
        check(crate::domain::ui::updates::UpdateError::ui_samples(), &mut codes);
        check(crate::infra::stores::daily_metrics::DailyMetricsError::ui_samples(), &mut codes);
        check(crate::infra::stores::tool_call_log::ToolCallLogError::ui_samples(), &mut codes);
        check(crate::domain::pages::kube::KubeError::ui_samples(), &mut codes);
        check(crate::domain::pages::kube_page::KubePageError::ui_samples(), &mut codes);
        check(crate::domain::pages::web_search::WebSearchError::ui_samples(), &mut codes);
        check(crate::domain::agents::skills::SkillError::ui_samples(), &mut codes);
        check(crate::domain::workspace::file_tree::FileTreeError::ui_samples(), &mut codes);
        check(crate::domain::agents::hooks::HooksConfigError::ui_samples(), &mut codes);
        codes
    }

    #[test]
    fn every_code_is_in_the_catalog_with_matching_parameters() {
        all_codes();
    }

    /// Parameters carry the data they wrap — including the pre-rendered
    /// fragments (the exit code, the HTTP hint), which no placeholder-name
    /// check would catch emptied.
    #[test]
    fn parameters_carry_the_data_they_wrap() {
        let e = crate::domain::workspace::workspace::WorkspaceError::CannotOpen { path: "/x".into(), reason: "gone".into() };
        assert_eq!(e.params(), vec![("path", "/x".to_string()), ("reason", "gone".to_string())]);
        let m = crate::domain::agents::mcp::McpError::Exited { code: Some(3), stderr: "boom".into() };
        let params = m.params();
        assert_eq!(params[0], ("code", " with code 3".to_string()));
        assert!(params[1].1.contains("boom"), "{:?}", params[1]);
        let h = crate::domain::agents::mcp::McpError::Http { status: 401, body: String::new() };
        assert!(h.params().iter().any(|(k, v)| *k == "hint" && v.contains("OAuth")), "{:?}", h.params());
    }

    /// A key no error produces is a leftover — the catalog and the domain
    /// say the same thing. `menu.*` is the menu bar's, held by `menu.rs`;
    /// `raw` is what a command builds with no domain error behind it, held by
    /// `ui_error.rs`; `ui.*` are the window's own texts, held by the
    /// interface's catalog test (`src/__tests__/i18n.test.ts`).
    #[test]
    fn the_catalog_has_no_orphan_keys() {
        let produced = all_codes();
        let catalog = catalog();
        let orphans: Vec<&String> = catalog
            .keys()
            .filter(|key| {
                !key.starts_with("menu.") && !key.starts_with("ui.") && key.as_str() != "raw" && !produced.contains(key.as_str())
            })
            .collect();
        assert!(orphans.is_empty(), "catalog keys no UiText produces: {orphans:?}");
    }
}

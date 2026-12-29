//! The features the Catalog page turns on and off (`docs/33-features.md`):
//! the choice in `settings.json`, what each one adds as its card says it, and
//! its data removed on request.

use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::domain::chat::chat_role::ChatRole;
use crate::domain::chat::conversation_mode::{self, PickedMode};
use crate::domain::ui::features::{Feature, FeatureError, Features};
use crate::domain::ui::settings::AppSettings;
use crate::infra::app_dir;
use crate::infra::stores::settings_store;
use crate::infra::speech::voices_store;
use crate::services::agents::ai_tools::tools::tool_definitions;

/// One feature as its Catalog card shows it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FeatureView {
    pub id: String,
    pub name: String,
    pub description: String,
    /// One line for the card and the top of the sheet; `description` is the long text.
    pub summary: String,
    pub on: bool,
    /// What the build says it should be until the user chooses — the manifest's
    /// `enabled_by_default`, shown in the sheet so a feature that came on is not a mystery.
    pub default_on: bool,
    /// On for everyone, whatever the settings say: the Catalog shows no card
    /// for it, and has nothing to choose.
    pub always_on: bool,
    /// What the model is given, as it is told.
    pub tools: Vec<FeatureTool>,
    /// Whether the model gets them while the feature is on.
    pub tools_on: bool,
    /// Whether Fix also selects the corrected text's dominant system keyboard layout.
    pub layout_switch_on: bool,
    /// The native switch exists on macOS and Windows; the Catalog hides it elsewhere.
    pub layout_switch_supported: bool,
    /// Where the model is given them: a chat's role, a mode in a folder.
    pub places: Vec<String>,
    /// Its file, as a path under the home folder reads; `None` for a feature with none.
    pub data: Option<String>,
    pub has_data: bool,
    /// The feature whose panel carries this one as a switch; `None` for a card of its own.
    pub within: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct FeatureTool {
    pub name: String,
    pub description: String,
}

/// What a turn reads once: an unreadable settings file is the defaults, as for
/// every setting a turn reads. DeepSeek's two tools are offered only while a
/// provider on DeepSeek's address has a key to pay for them: without one they
/// could only tell the model so, and their schemas cost every request.
pub fn enabled() -> Features {
    let settings = settings_store::load().unwrap_or_default();
    let features = Features::from_settings(&settings.features).without_tools_of(&settings.feature_tools);
    if crate::services::pages::web_search::deepseek_ready(&features) {
        features
    } else {
        features.without_tools_of_feature(Feature::DeepseekApi)
    }
}

pub fn list() -> Vec<FeatureView> {
    let settings = settings_store::load().unwrap_or_default();
    views(&settings, app_dir::dir().ok().as_deref())
}

pub fn set(id: &str, on: bool) -> Result<(), FeatureError> {
    let feature = Feature::from_id(id).ok_or_else(|| FeatureError::Unknown(id.to_string()))?;
    if feature.manifest().always_on {
        return Err(FeatureError::AlwaysOn(feature.manifest().name.to_string()));
    }
    settings_store::update(|s| s.features.insert(feature.manifest().id.to_string(), on))?;
    Ok(())
}

/// Whether the model gets the feature's tools; the feature stays as it is.
pub fn set_tools(id: &str, on: bool) -> Result<(), FeatureError> {
    let feature = Feature::from_id(id).ok_or_else(|| FeatureError::Unknown(id.to_string()))?;
    if feature.manifest().always_on {
        return Err(FeatureError::AlwaysOn(feature.manifest().name.to_string()));
    }
    settings_store::update(|s| s.feature_tools.set_enabled(feature.manifest().id, on))?;
    Ok(())
}

/// Whether Fix also selects the corrected text's dominant system keyboard layout.
pub fn set_layout_switch(on: bool) -> Result<(), FeatureError> {
    settings_store::update(|s| s.layout_correction_switch_off = !on)?;
    Ok(())
}

/// Removes the feature's file or folder. Only while it is off: the model could be
/// writing to it.
pub fn delete_data(id: &str) -> Result<(), String> {
    let feature = Feature::from_id(id).ok_or_else(|| format!("no feature \"{id}\""))?;
    if enabled().is_on(feature) {
        return Err(format!("turn {} off before deleting its data", feature.manifest().name));
    }
    // Deleting a meeting forgets its voices with Voice memory off too: the
    // book's own lock keeps that from writing it back.
    if feature == Feature::VoiceMemory {
        return voices_store::delete().map_err(|e| e.to_string());
    }
    // A database is more than its one file, and a board kept before it may lie beside it.
    if feature == Feature::Board {
        return app_dir::dir().map_or(Ok(()), |dir| crate::infra::stores::board_store::delete(&dir).map_err(|e| e.to_string()));
    }
    let Some(path) = data_path(feature, app_dir::dir().ok().as_deref()) else {
        return Ok(());
    };
    let removed = if path.is_dir() { std::fs::remove_dir_all(&path) } else { std::fs::remove_file(&path) };
    match removed {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("could not delete {}: {e}", path.display())),
    }
}

fn data_path(feature: Feature, app_dir: Option<&Path>) -> Option<PathBuf> {
    Some(app_dir?.join(feature.manifest().data?))
}

fn views(settings: &AppSettings, app_dir: Option<&Path>) -> Vec<FeatureView> {
    let on = Features::from_settings(&settings.features);
    let definitions = tool_definitions();
    Feature::ALL
        .iter()
        .map(|&feature| {
            let manifest = feature.manifest();
            let tools = manifest
                .tools
                .iter()
                .filter_map(|tool| definitions.iter().find(|d| d.name == tool.wire_name()))
                .map(|d| FeatureTool { name: d.name.clone(), description: d.description.clone() })
                .collect();
            FeatureView {
                id: manifest.id.to_string(),
                name: manifest.name.to_string(),
                description: manifest.description.to_string(),
                summary: manifest.summary.to_string(),
                on: on.is_on(feature),
                default_on: manifest.enabled_by_default,
                always_on: manifest.always_on,
                tools,
                tools_on: manifest.always_on || settings.feature_tools.is_enabled(manifest.id),
                layout_switch_on: settings.layout_correction_switch(),
                layout_switch_supported: crate::infra::keyboard_layout::SUPPORTED,
                places: places(manifest.tools),
                data: manifest.data.map(|file| format!("~/.kibo/{file}")),
                within: manifest.within.map(str::to_string),
                has_data: match (feature, app_dir) {
                    // A board.json not yet taken in is data too: the database comes with the first read.
                    (Feature::Board, Some(dir)) => crate::infra::stores::board_store::has_data(dir),
                    _ => data_path(feature, app_dir).is_some_and(|path| path.exists()),
                },
            }
        })
        .collect()
}

/// "Assistant chat", then the user's modes in a folder that list any of `tools`.
fn places(tools: &[crate::domain::chat::tools::ToolName]) -> Vec<String> {
    let roles = ChatRole::ALL
        .iter()
        .filter(|role| tools.iter().any(|tool| role.tools().contains(tool)))
        .map(|role| format!("{} chat", role.name()));
    let modes = PickedMode::ALL
        .iter()
        .filter(|&&mode| tools.iter().any(|&tool| conversation_mode::offers(mode.into(), tool)))
        .map(|mode| mode.name().to_string());
    roles.chain(modes).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::temp_dir;

    #[test]
    fn the_board_card_says_what_it_adds_and_where() {
        let dir = temp_dir("features-views");
        // No choice stored: a feature is what its manifest says it is.
        let plain = views(&AppSettings::default(), Some(&dir));
        let board = &plain[0];
        assert_eq!((board.id.as_str(), board.on, board.has_data), ("board", true, false));
        // The default is the manifest's, and what a feature with no choice stored is.
        assert_eq!(board.default_on, Feature::Board.manifest().enabled_by_default);
        assert!(Feature::ALL.iter().zip(plain.iter()).all(|(feature, view)| view.default_on == feature.manifest().enabled_by_default));
        assert_eq!(board.tools.iter().map(|t| t.name.as_str()).collect::<Vec<_>>(), ["board"]);
        assert!(board.summary.len() < board.description.len(), "the card reads a line, not the whole text");
        assert!(board.tools[0].description.contains("remind"), "{}", board.tools[0].description);
        assert_eq!(board.places, ["Assistant chat", "Agent", "Analyst"]);
        assert_eq!(board.data.as_deref(), Some("~/.kibo/board.db"));

        std::fs::write(dir.join("board.json"), "[]").unwrap();
        let mut settings = AppSettings::default();
        settings.features.insert("board".into(), true);
        let on = views(&settings, Some(&dir));
        assert!(on[0].on && on[0].has_data);
    }

    /// Meeting notes is always on and has no card, so Remember voices is a card of its own.
    #[test]
    fn voice_memory_has_its_own_card() {
        let plain = views(&AppSettings::default(), None);
        let view = |id: &str| plain.iter().find(|v| v.id == id).unwrap();
        assert_eq!(view("voice-memory").within, None);
        assert!(!view("voice-memory").default_on && !view("voice-memory").on, "still off until chosen");
        assert!(plain.iter().all(|v| v.within.is_none()), "no switch left inside a panel without a card");
    }

    /// The features of the app's own are on for everyone, and a choice to turn
    /// one off is refused — with its tools, which have no switch either: the
    /// Catalog shows no card for them.
    #[test]
    fn the_always_on_features_are_on_and_refuse_a_choice() {
        crate::testing::with_app_dir("features-always-on", || {
            for id in ["board", "deepseek-api", "meeting-notes", "voice-input", "layout-correction", "pull-requests", "opencode-go"] {
                assert!(set(id, false).unwrap_err().to_string().contains("always on"), "{id}");
                assert!(set_tools(id, false).unwrap_err().to_string().contains("always on"), "{id}");
                let one = list().into_iter().find(|f| f.id == id).unwrap();
                assert!(one.always_on && one.on && one.tools_on, "{id}");
            }
            assert!(!list().iter().find(|f| f.id == "mongodb").unwrap().always_on);
            // A kept-tools choice stored before is not honoured and reads as on.
            use crate::domain::chat::tools::ToolName;
            use crate::domain::ui::settings::ProviderConfig;
            settings_store::update(|s| {
                s.feature_tools.set_enabled("board", false);
                s.feature_tools.set_enabled("pull-requests", false);
                s.feature_tools.set_enabled("deepseek-api", false);
                s.llm.providers = vec![ProviderConfig { id: "deepseek".into(), base_url: "https://api.deepseek.com".into(), ..Default::default() }];
            })
            .unwrap();
            crate::infra::llm::llm_credentials_store::save_api_key("deepseek", "sk-ds").unwrap();
            assert!(enabled().offers(ToolName::Board), "the stored opt-out does not keep its tools");
            assert!(enabled().offers(ToolName::PullRequestStatus), "the stored opt-out does not keep its tools");
            assert!(enabled().offers(ToolName::DeepseekSearch), "the stored opt-out does not keep its tools");
            let kept = list();
            assert!(kept.iter().filter(|f| ["board", "meeting-notes", "voice-input", "layout-correction", "pull-requests", "deepseek-api", "opencode-go"].contains(&f.id.as_str())).all(|f| f.tools_on));
        });
    }

    /// DeepSeek's two tools are offered only while a provider on DeepSeek's
    /// address has a key; the feature itself stays on, so its balance row does.
    #[test]
    fn deepseeks_tools_need_a_deepseek_provider_and_its_key() {
        use crate::domain::chat::tools::ToolName;
        use crate::domain::ui::settings::ProviderConfig;
        crate::testing::with_app_dir("features-deepseek-tools", || {
            assert!(!enabled().offers(ToolName::DeepseekSearch), "no provider, no tools");
            assert!(enabled().is_on(Feature::DeepseekApi), "the feature stays on");
            settings_store::update(|s| {
                s.llm.providers = vec![
                    ProviderConfig { id: "gateway".into(), base_url: "https://gateway.example/v1".into(), ..Default::default() },
                    ProviderConfig { id: "deepseek".into(), base_url: "https://api.deepseek.com".into(), ..Default::default() },
                ]
            })
            .unwrap();
            assert!(!enabled().offers(ToolName::DeepseekSearch), "a provider without a key cannot pay");
            crate::infra::llm::llm_credentials_store::save_api_key("gateway", "sk-gw").unwrap();
            assert!(!enabled().offers(ToolName::DeepseekSearch), "another host's key is not DeepSeek's");
            crate::infra::llm::llm_credentials_store::save_api_key("deepseek", "sk-ds").unwrap();
            assert!(enabled().offers(ToolName::DeepseekSearch) && enabled().offers(ToolName::DeepseekFetch));
        });
    }

    /// A mode is named only when it lists one of the tools: `runCommand`
    /// is the agent's alone, and no chat role has it.
    #[test]
    fn the_places_are_where_the_tools_are_listed() {
        use crate::domain::chat::tools::ToolName;
        assert_eq!(places(&[ToolName::RunCommand]), ["Agent"]);
        assert_eq!(places(&[ToolName::KubeList]), ["Kubernetes chat"]);
        assert_eq!(places(&[ToolName::HttpSend]), ["API chat", "Agent"], "not the Assistant's");
    }

    #[test]
    fn the_tools_are_kept_from_the_model_and_the_feature_stays_on() {
        use crate::domain::chat::tools::ToolName;
        crate::testing::with_app_dir("features-tools", || {
            set("mongodb", true).unwrap();
            assert!(enabled().offers(ToolName::Mongo));

            set_tools("mongodb", false).unwrap();
            assert!(enabled().is_on(Feature::Mongodb) && !enabled().offers(ToolName::Mongo));
            let mongo = list().into_iter().find(|f| f.id == "mongodb").unwrap();
            assert!(mongo.on && !mongo.tools_on);
            assert!(list().iter().filter(|f| f.id != "mongodb").all(|f| f.tools_on), "the others keep theirs");

            set_tools("mongodb", true).unwrap();
            assert!(enabled().offers(ToolName::Mongo));
            assert!(set_tools("nope", false).is_err());
        });
    }

    #[test]
    fn command_compression_defaults_on_and_follows_the_saved_catalog_choice() {
        crate::testing::with_app_dir("features-compression", || {
            let id = "command-compression";
            let card = list().into_iter().find(|f| f.id == id).unwrap();
            assert!(card.default_on && card.on && !card.always_on);
            assert!(card.tools.is_empty());
            for on in [false, true] {
                set(id, on).unwrap();
                assert_eq!(enabled().is_on(Feature::CommandCompression), on);
            }
        });
    }

    #[test]
    fn the_layout_switch_is_on_until_chosen_and_its_choice_is_saved() {
        crate::testing::with_app_dir("features-layout-switch", || {
            let current = || list().into_iter().find(|f| f.id == "layout-correction").unwrap();
            assert!(current().layout_switch_on, "on until chosen");
            set_layout_switch(false).unwrap();
            assert!(!current().layout_switch_on);
            set_layout_switch(true).unwrap();
            assert!(current().layout_switch_on);
        });
    }

    #[test]
    fn a_choice_is_saved_and_its_data_deleted_only_while_off() {
        crate::testing::with_app_dir("features-set", || {
            let dir = app_dir::dir().unwrap();
            // Off until chosen: its data is deleted only after turning it off.
            set("mongodb", false).unwrap();
            assert!(!enabled().is_on(Feature::Mongodb));
            set("mongodb", true).unwrap();
            assert!(enabled().is_on(Feature::Mongodb));

            let files = ["mongo_connections.enc"];
            for file in files {
                std::fs::write(dir.join(file), "").unwrap();
            }
            assert!(delete_data("mongodb").unwrap_err().contains("turn MongoDB off"));
            assert!(dir.join("mongo_connections.enc").exists());

            set("mongodb", false).unwrap();
            delete_data("mongodb").unwrap();
            assert!(files.iter().all(|file| !dir.join(file).exists()), "the connections file goes");
            // Nothing there is nothing to delete, not a failure.
            delete_data("mongodb").unwrap();
            assert!(set("nope", true).is_err());
            // The board is always on: no choice turns it off, and its data is not deleted through the Catalog.
            assert!(set("board", false).unwrap_err().to_string().contains("always on"));
            assert!(delete_data("board").unwrap_err().contains("turn Board off"), "always on, so nothing is deleted through the Catalog");

            std::fs::create_dir_all(dir.join("http")).unwrap();
            std::fs::write(dir.join("http").join("a.json"), "{}").unwrap();
            delete_data("http-client").unwrap();
            assert!(!dir.join("http").exists(), "a folder goes with what is in it");
            // Meeting notes is always on: its data is not deleted through the Catalog either.
            std::fs::create_dir_all(dir.join("meetings")).unwrap();
            assert!(delete_data("meeting-notes").unwrap_err().contains("turn Meeting notes off"));
            assert!(dir.join("meetings").exists());
            std::fs::remove_dir_all(dir.join("meetings")).unwrap();

            // Through the book's lock: not while a change to it is under way.
            std::fs::write(dir.join("voices.json"), "{}").unwrap();
            let held = voices_store::held();
            let deleting = std::thread::spawn(|| delete_data("voice-memory"));
            std::thread::sleep(std::time::Duration::from_millis(100));
            assert!(dir.join("voices.json").exists());
            drop(held);
            deleting.join().unwrap().unwrap();
            assert!(!dir.join("voices.json").exists());
        });
    }
}

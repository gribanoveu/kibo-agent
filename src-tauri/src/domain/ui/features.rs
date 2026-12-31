//! Features the user turns on from the Catalog page (`docs/33-features.md`):
//! code built into the app that stays out of the model's sight and the
//! window's until chosen. A feature owns tools — the roles and modes list them
//! as usual, and this filters them out while it is off — and the window's
//! pages carry its id.
//!
//! Adding one is a variant here, a row in [`Feature::manifest`], and
//! `feature: "<id>"` on its page in `components/pages.tsx`.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::domain::ui::settings::{OptOut, SettingsError};
use crate::domain::chat::tools::ToolName;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Feature {
    Board,
    DeepseekApi,
    MeetingNotes,
    VoiceMemory,
    Mail,
    Mongodb,
    Kafka,
    HttpClient,
    VoiceInput,
    LayoutCorrection,
    CommandCompression,
    PullRequests,
    Kubernetes,
    OpencodeGo,
}

/// Why a choice on the Catalog was not saved.
#[derive(Debug, thiserror::Error)]
pub enum FeatureError {
    #[error("no feature \"{0}\"")]
    Unknown(String),
    #[error("{0} is always on")]
    AlwaysOn(String),
    #[error(transparent)]
    Settings(#[from] SettingsError),
}

/// What a feature is and what it adds, for the filters and the Catalog's card.
pub struct Manifest {
    /// `[a-z0-9-]`: its key in `settings.json` and in the window.
    pub id: &'static str,
    pub name: &'static str,
    /// One line for the card and the top of its sheet: what it is, in a breath.
    /// The long text is `description`, read behind "More".
    pub summary: &'static str,
    pub description: &'static str,
    pub enabled_by_default: bool,
    /// On for everyone, whatever the choices in `settings.json` say — the
    /// Catalog shows no card for it: there is nothing to choose.
    pub always_on: bool,
    pub tools: &'static [ToolName],
    /// Its file or folder under the app directory, which "Delete data" removes.
    pub data: Option<&'static str>,
    /// Id of the feature whose panel carries this one as a switch: not a
    /// card of its own in the Catalog. `None` for a feature of its own.
    pub within: Option<&'static str>,
    /// Ids this feature had or absorbed before: when its own id is not chosen,
    /// a `true` under one of these turns it on — a choice survives a merge.
    pub legacy_ids: &'static [&'static str],
}

impl Feature {
    pub const ALL: &'static [Feature] = &[Feature::Board, Feature::DeepseekApi, Feature::MeetingNotes, Feature::VoiceMemory, Feature::Mail, Feature::Mongodb, Feature::Kafka, Feature::HttpClient, Feature::VoiceInput, Feature::LayoutCorrection, Feature::CommandCompression, Feature::PullRequests, Feature::Kubernetes, Feature::OpencodeGo];

    pub fn manifest(self) -> Manifest {
        match self {
            Feature::Board => Manifest {
                id: "board",
                name: "Board",
                summary: "Cards for later, written by the model when you ask it to remind you.",
                description: "Cards for later: ask the model to remind you of something and it lands on the Board page, \
                    in To do, Doing and Done.",
                enabled_by_default: true,
                always_on: true,
                tools: &[ToolName::Board],
                data: Some("board.db"),
                within: None,
                legacy_ids: &[],
            },
            Feature::DeepseekApi => Manifest {
                id: "deepseek-api",
                name: "DeepSeek API",
                summary: "What is left on the DeepSeek account, and DeepSeek's own web search and page reader.",
                description: "For the provider on api.deepseek.com: what is left on the account, in the model panel beside the model, \
                    read again after each answer — and two tools for the model, deepseekSearch and deepseekFetch, DeepSeek's own \
                    web search and page reader, paid from the DeepSeek account set up in Settings → Models. Apart from the web \
                    search chosen in Settings.",
                enabled_by_default: true,
                always_on: true,
                tools: &[ToolName::DeepseekSearch, ToolName::DeepseekFetch],
                data: None,
                within: None,
                legacy_ids: &["provider-balance", "deepseek-search"],
            },
            Feature::MeetingNotes => Manifest {
                id: "meeting-notes",
                name: "Meeting notes",
                summary: "A Meetings page: a call's recording becomes notes, the speech recognized here.",
                description: "A Meetings page: add a call's recording and get its notes — summary, decisions, action items — \
                    written by the model from a transcript with speakers and times. The speech is recognized on this computer; \
                    only the transcript goes to the model chosen in Settings. Each meeting keeps its own copy of the sound \
                    (16 kHz mono, about 115 MB an hour), not the file it came from.",
                enabled_by_default: true,
                always_on: true,
                tools: &[],
                data: Some("meetings"),
                within: None,
                legacy_ids: &[],
            },
            Feature::VoiceMemory => Manifest {
                id: "voice-memory",
                name: "Remember voices",
                summary: "A speaker you name once is named by voice in the next meeting.",
                description: "A speaker you name on the Meetings page is named by voice in the next meeting. \
                    It keeps a voice print of each speaker who said 20 seconds and 20 words or more in phrases in a meeting — \
                    biometric data about the people on your calls, so have their consent. Kept on this computer only; \
                    Delete data removes every print.",
                enabled_by_default: false,
                always_on: false,
                tools: &[],
                data: Some("voices.json"),
                within: None,
                legacy_ids: &[],
            },
            Feature::Mail => Manifest {
                id: "mail",
                name: "Exchange Mail",
                summary: "Read this week’s inbox using the Exchange account connected in Meetings.",
                description: "Read and send Exchange mail. Optionally keep an encrypted offline copy of recent inbox messages. In Mail settings you can allow the model to read recent inbox messages.",
                enabled_by_default: false,
                always_on: false,
                tools: &[],
                data: None,
                within: None,
                legacy_ids: &[],
            },
            Feature::Mongodb => Manifest {
                id: "mongodb",
                name: "MongoDB",
                summary: "A MongoDB page: your connections, their documents, queries and indexes.",
                description: "A MongoDB page in the spirit of Compass: your connections, their databases and collections; \
                    documents found with a filter, a sort and a projection, edited, added and deleted; aggregations; indexes. \
                    Connection strings are sealed on this computer as the API keys are; the window sees only a masked \
                    address, and the full string reaches it only for the explicit copy-connection-string action. \
                    The agent reads the connections you open to it — finds a collection by its name, looks at its fields, \
                    finds, counts and aggregates — and writes nothing.",
                enabled_by_default: false,
                always_on: false,
                tools: &[ToolName::Mongo],
                data: Some("mongo_connections.enc"),
                within: None,
                legacy_ids: &[],
            },
            Feature::Kafka => Manifest {
                id: "kafka",
                name: "Kafka",
                summary: "A Kafka page: your clusters' topics, their partitions and watermarks, and a topic's messages.",
                description: "A Kafka page in the spirit of Kafka UI: your clusters' topics with their partitions, replicas, \
                    in-sync copies, watermarks and the configs that matter. Connection passwords are sealed on this \
                    computer as the API keys are, and the window never sees one. The agent reads the connections you \
                    open to it — finds a topic by part of its name, reads its messages, waits for a new one — and \
                    sends a single UTF-8 record through the approval card; a connection marked read-only refuses it, \
                    and it creates or deletes no topics.",
                enabled_by_default: false,
                always_on: false,
                tools: &[ToolName::Kafka, ToolName::KafkaProduce],
                data: Some("kafka_connections.enc"),
                within: None,
                legacy_ids: &[],
            },
            Feature::HttpClient => Manifest {
                id: "http-client",
                name: "API client",
                summary: "Requests to an API in Postman collections, with environments, responses and history.",
                description: "An API client: requests in collections kept in the Postman format, \
                    imported from and exported to Postman, environments with sealed secrets, the response beside the \
                    request and kept with it, every send in History. A collection's scripts run once you turn each on, having read it. \
                    An environment you open to the agent it sends your saved requests into, its secrets kept from the model, \
                    and the cases you ask it to keep it adds beside them.",
                enabled_by_default: false,
                always_on: false,
                tools: &[ToolName::HttpEnvironment, ToolName::HttpSend, ToolName::HttpReadRequest, ToolName::HttpSaveRequest, ToolName::HttpDraftScript],
                data: Some("http"),
                within: None,
                legacy_ids: &[],
            },
            Feature::VoiceInput => Manifest {
                id: "voice-input",
                name: "Voice input",
                summary: "Dictate into the message box in Russian or English; the speech is recognized here.",
                description: "Dictate into the message box: the microphone button beside Send, or hold the right Option or Alt key. \
                    Russian and English, picked automatically. The speech is recognized on this computer and no sound is kept; the text goes nowhere until you send it.",
                enabled_by_default: true,
                always_on: true,
                tools: &[],
                data: None,
                within: None,
                legacy_ids: &[],
            },
            Feature::LayoutCorrection => Manifest {
                id: "layout-correction",
                name: "Keyboard layout correction",
                summary: "The message boxes notice text typed in the wrong layout and offer the fix.",
                description: "The message boxes notice Russian or English typed in the other keyboard layout, including the wrong words in mixed prose, and offer the likely text. \
                    Nothing changes until you click Fix or press Cmd/Ctrl+F; ordinary Undo restores what you typed. On macOS and Windows, an optional switch also selects the corrected text's dominant installed layout.",
                enabled_by_default: true,
                always_on: true,
                tools: &[],
                data: None,
                within: None,
                legacy_ids: &[],
            },
            Feature::CommandCompression => Manifest {
                id: "command-compression",
                name: "Command output compression",
                summary: "Send shorter command results to the model and keep the full log.",
                description: "For direct commands, Kibo may add --reporter=dot to vitest run or --no-color to eslint before approval. On Linux and macOS, Kibo can remove a final numeric tail from supported builds and tests so the model receives the actual exit code. Both command lines are shown. The full log contains the actual output. Use raw: true to skip both preparation and compression.",
                enabled_by_default: true,
                always_on: false,
                tools: &[],
                data: None,
                within: None,
                legacy_ids: &[],
            },
            Feature::PullRequests => Manifest {
                id: "pull-requests",
                name: "Bitbucket",
                summary: "The pull request of your branch in Overview, from your Bitbucket Data Center.",
                description: "Pull requests of the branch you are on, in Overview under it, from your Bitbucket Data Center — \
                    its reviewers and their decisions, the builds of its last commit, and whether it can be merged and why not. \
                    Create (as a draft too), Mark ready, Approve, Merge and Open from there. You add the server and its HTTP access token here, once it is on, or from the folder; the token is sealed \
                    on this computer as the API keys are, and goes to that server only. Read every 30 seconds while Overview is \
                    on screen, every 10 while a build runs. The agent reads the same — the pull request, its reviewers, builds \
                    and why it cannot merge — and opens a pull request from the branch once you approve it on its card; \
                    merging and approving stay yours.",
                enabled_by_default: true,
                always_on: true,
                tools: &[ToolName::PullRequestStatus, ToolName::PullRequestCreate],
                data: Some("code_hosts.enc"),
                within: None,
                legacy_ids: &[],
            },
            Feature::OpencodeGo => Manifest {
                id: "opencode-go",
                name: "OpenCode Go",
                summary: "How much of OpenCode Go's allowance is used, in the model panel.",
                description: "For the provider on OpenCode Go's gateway (opencode.ai/inference/go): how much of the subscription's \
                    three allowance windows — the five hours, the week's and the month's — is used and when each resets, \
                    in the model panel beside the model, read again after each answer with the provider's own key.",
                enabled_by_default: true,
                always_on: true,
                tools: &[],
                data: None,
                within: None,
                legacy_ids: &[],
            },
            Feature::Kubernetes => Manifest {
                id: "kubernetes",
                name: "Kubernetes",
                summary: "A Kubernetes page: pods, deployments, a pod's logs, and a deployment's restart and YAML.",
                description: "A Kubernetes page for a cluster kubeconfig in Settings → Kubernetes: the pods and deployments of one namespace, a pod's state and its logs, and a deployment restarted or edited as YAML and saved to roll out. \
                    Every change is confirmed first, backed up, and listed in Settings → Kubernetes. \
                    The Kubernetes role of Chat mode keeps its own tools whether this page is on or not.",
                enabled_by_default: false,
                always_on: false,
                tools: &[],
                data: None,
                within: None,
                legacy_ids: &[],
            },
        }
    }

    pub fn from_id(id: &str) -> Option<Feature> {
        Feature::ALL.iter().copied().find(|f| f.manifest().id == id)
    }

    /// The feature `tool` belongs to; `None` for a tool that is always there.
    pub fn owning(tool: ToolName) -> Option<Feature> {
        Feature::ALL.iter().copied().find(|f| f.manifest().tools.contains(&tool))
    }
}

/// Which features are on — read once a turn, as skills and MCP servers are.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Features {
    calendar_access: bool,
    mail_access: bool,
    on: Vec<Feature>,
    /// On, but with their tools kept from the model.
    tools_off: Vec<Feature>,
}

impl Features {
    /// The user's choices, by id; a feature not chosen is its default. An id
    /// this build does not know is skipped — and kept in the file, so a newer
    /// build's choice outlives a run of this one.
    pub fn from_settings(chosen: &BTreeMap<String, bool>) -> Self {
        let on = Feature::ALL
            .iter()
            .copied()
            .filter(|f| {
                let manifest = f.manifest();
                // Some features are the app's own surface now: on for everyone,
                // and besides, with no card in the Catalog there is nothing to choose.
                if manifest.always_on {
                    return true;
                }
                chosen.get(manifest.id).copied().unwrap_or_else(|| {
                    // A choice made under an id the feature used to have still counts.
                    manifest.legacy_ids.iter().any(|id| chosen.get(*id) == Some(&true)) || manifest.enabled_by_default
                })
            })
            .collect();
        Self { mail_access: false, calendar_access: false, on, tools_off: Vec::new() }
    }

    /// Keeps the tools of the features in `kept`, by id, from the model; each
    /// stays on, with its page. Per feature, not per tool: the prompt names a
    /// feature's tools together, and one of them gone would leave it promising it.
    /// An always-on feature has no such choice: its tools stay with it.
    pub fn without_tools_of(mut self, kept: &OptOut) -> Self {
        self.tools_off = Feature::ALL
            .iter()
            .copied()
            .filter(|f| !f.manifest().always_on && !kept.is_enabled(f.manifest().id))
            .collect();
        self
    }

    /// Keeps one feature's tools from the model, leaving the rest as they are:
    /// the feature stays on, only its tools go.
    pub fn without_tools_of_feature(mut self, feature: Feature) -> Self {
        if !self.tools_off.contains(&feature) {
            self.tools_off.push(feature);
        }
        self
    }

    #[cfg(test)]
    pub(crate) fn only(feature: Feature) -> Self {
        Self { mail_access: false, calendar_access: false, on: vec![feature], tools_off: Vec::new() }
    }

    pub fn all() -> Self {
        Self { mail_access: true, calendar_access: true, on: Feature::ALL.to_vec(), tools_off: Vec::new() }
    }

    /// Per connection, controlled in recording settings outside the Catalog.
    pub fn with_calendar_access(mut self, allowed: bool) -> Self {
        self.calendar_access = allowed;
        self
    }

    pub fn with_mail_access(mut self, allowed: bool) -> Self {
        self.mail_access = allowed;
        self
    }

    pub fn is_on(&self, feature: Feature) -> bool {
        self.on.contains(&feature)
    }

    /// Whether `tool` may be offered: always, unless a feature owns it that is
    /// off or has its tools kept from the model.
    pub fn offers(&self, tool: ToolName) -> bool {
        if matches!(tool, ToolName::MailInbox | ToolName::MailRead) {
            return self.mail_access && self.is_on(Feature::Mail) && !self.tools_off.contains(&Feature::Mail);
        }
        if tool == ToolName::CalendarDay { return self.calendar_access; }
        Feature::owning(tool).is_none_or(|f| self.is_on(f) && !self.tools_off.contains(&f))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_are_unique_and_found_again() {
        for &feature in Feature::ALL {
            let id = feature.manifest().id;
            assert!(id.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-'), "{id}");
            assert_eq!(Feature::from_id(id), Some(feature));
        }
        assert_eq!(Feature::from_id("nope"), None);
    }

    /// `src/lib/pages/catalog/features.ts` names them by these ids.
    #[test]
    fn the_ids_are_the_ones_the_window_knows() {
        let ids: Vec<&str> = Feature::ALL.iter().map(|f| f.manifest().id).collect();
        assert_eq!(ids, ["board", "deepseek-api", "meeting-notes", "voice-memory", "mail", "mongodb", "kafka", "http-client", "voice-input", "layout-correction", "command-compression", "pull-requests", "kubernetes", "opencode-go"]);
    }

    /// A feature that is a setting of another names one that is a card itself:
    /// a parent that is always on has no card to put the switch in.
    #[test]
    fn a_nested_feature_names_a_top_level_feature() {
        for &feature in Feature::ALL {
            let m = feature.manifest();
            if let Some(parent) = m.within {
                let parent = Feature::from_id(parent).unwrap_or_else(|| panic!("{}: no feature {parent}", m.id)).manifest();
                assert!(parent.within.is_none(), "{}: {} is nested itself", m.id, parent.id);
                assert!(!parent.always_on, "{}: {} has no card in the Catalog", m.id, parent.id);
            }
        }
        // Meeting notes is always on and has no card, so Remember voices is a card of its own.
        assert_eq!(Feature::VoiceMemory.manifest().within, None);
    }

    #[test]
    fn a_tool_belongs_to_one_feature_at_most() {
        for &tool in ToolName::ALL {
            let owners = Feature::ALL.iter().filter(|f| f.manifest().tools.contains(&tool)).count();
            assert!(owners <= 1, "{tool:?}");
        }
    }

    /// The card and the top of the sheet read one line; the long text is behind "More".
    #[test]
    fn the_summary_is_one_line_and_the_description_is_the_long_text() {
        for &feature in Feature::ALL {
            let m = feature.manifest();
            assert!(!m.summary.is_empty(), "{}", m.id);
            assert!(!m.summary.contains('\n'), "{}", m.id);
            assert!(m.summary.len() <= 120, "{}: {} characters", m.id, m.summary.len());
            assert!(m.summary.len() < m.description.len(), "{}", m.id);
        }
    }

    #[test]
    fn a_feature_not_chosen_is_its_default_and_a_choice_wins_either_way() {
        let chosen = |pairs: &[(&str, bool)]| pairs.iter().map(|(k, v)| (k.to_string(), *v)).collect::<BTreeMap<_, _>>();
        // On until the user says otherwise, decided 2026-11-24.
        assert!(Features::from_settings(&chosen(&[])).is_on(Feature::Board), "the board is on until chosen");
        assert!(!Features::from_settings(&chosen(&[])).is_on(Feature::VoiceMemory), "voice prints, off until chosen");
        assert!(!Features::from_settings(&chosen(&[])).is_on(Feature::Mongodb), "a network client, off until chosen");
        assert!(!Features::from_settings(&chosen(&[])).is_on(Feature::Kafka), "a network client, off until chosen");
        assert!(Features::from_settings(&chosen(&[])).is_on(Feature::CommandCompression));
        assert!(!Features::from_settings(&chosen(&[])).is_on(Feature::Kubernetes), "a page over a user's cluster, off until chosen");
        // A choice to turn it off wins over a default that is on.
        assert!(!Features::from_settings(&chosen(&[("command-compression", false)])).is_on(Feature::CommandCompression));
        // An id from another build changes nothing here: no more than no choice at all.
        assert_eq!(Features::from_settings(&chosen(&[("timer", true)])), Features::from_settings(&chosen(&[])));
    }

    /// Board, Bitbucket, DeepSeek API, OpenCode Go, Meeting notes, Voice input
    /// and Keyboard layout correction are the app's own surface: on for
    /// everyone, whatever the settings say, and with no card in the Catalog —
    /// there is nothing to choose.
    #[test]
    fn the_always_on_features_ignore_the_choice_and_have_no_card() {
        let chosen = |pairs: &[(&str, bool)]| pairs.iter().map(|(k, v)| (k.to_string(), *v)).collect::<BTreeMap<_, _>>();
        let ids: Vec<&str> = Feature::ALL.iter().filter(|f| f.manifest().always_on).map(|f| f.manifest().id).collect();
        assert_eq!(ids, ["board", "deepseek-api", "meeting-notes", "voice-input", "layout-correction", "pull-requests", "opencode-go"]);
        for id in &ids {
            let feature = Feature::from_id(id).unwrap();
            assert!(feature.manifest().enabled_by_default, "{id}: always on is on by default too");
            assert!(Features::from_settings(&chosen(&[])).is_on(feature), "{id}");
            assert!(Features::from_settings(&chosen(&[(id, false)])).is_on(feature), "{id}: a choice does not turn it off");
        }
        // A choice under a retired id, or under its own, makes no difference either.
        assert!(Features::from_settings(&chosen(&[("provider-balance", false), ("deepseek-search", false)])).is_on(Feature::DeepseekApi));
        assert!(Features::from_settings(&chosen(&[("deepseek-search", true), ("deepseek-api", false)])).is_on(Feature::DeepseekApi));
    }

    #[test]
    fn a_tool_of_a_feature_that_is_off_is_not_offered_and_every_other_tool_is() {
        let off = Features::default();
        let on = Features::all();
        for &tool in ToolName::ALL {
            let owned = Feature::owning(tool).is_some() || matches!(tool, ToolName::CalendarDay | ToolName::MailInbox | ToolName::MailRead);
            assert_eq!(off.offers(tool), !owned, "{tool:?}");
            assert!(on.offers(tool), "{tool:?}");
        }
        assert!(!off.offers(ToolName::Board));
        assert_eq!(Feature::owning(ToolName::HttpReadRequest), Some(Feature::HttpClient), "a saved request is the HTTP client's");
    }

    #[test]
    fn a_feature_with_its_tools_kept_stays_on_and_only_its_tools_go() {
        let kept = OptOut { disabled: vec!["mongodb".to_string(), "timer".to_string()] };
        let features = Features::all().without_tools_of(&kept);
        assert!(features.is_on(Feature::Mongodb), "its page stays");
        assert!(!features.offers(ToolName::Mongo));
        assert!(features.offers(ToolName::Board), "another feature's tool");
        assert!(features.offers(ToolName::ReadFile), "a tool no feature owns");
        assert!(Features::all().without_tools_of(&OptOut::default()).offers(ToolName::Mongo));
        // An always-on feature has no tools switch: a stored opt-out leaves its tools offered.
        let kept = OptOut { disabled: vec!["pull-requests".to_string(), "deepseek-api".to_string()] };
        let always_on = Features::all().without_tools_of(&kept);
        assert!(always_on.offers(ToolName::PullRequestStatus) && always_on.offers(ToolName::DeepseekSearch));
    }
}

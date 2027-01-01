//! What the app persists between runs, and the errors that reading it can
//! produce.
//!
//! One file, `settings.json`, under `infra::app_dir`. Never any secret: an
//! API key lives sealed in `infra::llm::llm_credentials_store`, keyed by the
//! provider id stored here. The split is what makes `settings.json` safe to
//! read, diff, back up and paste into a bug report.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use thiserror::Error;

use crate::domain::ui::ui_text::{reason, UiText};

/// The context window assumed for a provider that never set one — large
/// enough for today's frontier models, so compaction runs rather than
/// staying off until someone looks for the setting.
pub const DEFAULT_CONTEXT_LIMIT: u32 = 260_000;

/// AlfaGen's gateway, the bank's own. Known by the host, as DeepSeek is
/// (`domain::llm::provider_balance::is_deepseek`), not by the provider's name,
/// which is the user's.
pub const ALFAGEN_HOST: &str = "alfagen.moscow.alfaintra.net";
/// The window AlfaGen's gateway carries — wider than the default a provider we
/// know nothing of gets, and the gateway does not tell it over the wire.
pub const ALFAGEN_CONTEXT_LIMIT: u32 = 400_000;

/// The window assumed for the provider at `base_url` that never set one:
/// AlfaGen's own on its gateway, `DEFAULT_CONTEXT_LIMIT` for anything else.
pub fn default_context_limit(base_url: &str) -> u32 {
    let alfa = url::Url::parse(base_url.trim()).is_ok_and(|url| url.host_str() == Some(ALFAGEN_HOST));
    if alfa {
        ALFAGEN_CONTEXT_LIMIT
    } else {
        DEFAULT_CONTEXT_LIMIT
    }
}

/// One configured LLM provider.
///
/// Unlike its counterpart in Alfa Atlas, every entry here is a complete
/// definition rather than an override of a compiled-in preset — this build
/// ships no presets, so `base_url` is a
/// plain `String` and a half-filled entry simply does not exist yet.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderConfig {
    pub id: String,
    /// Which wire protocol the endpoint speaks. Absent in every file written
    /// before Anthropic's was supported, and those were all OpenAI-compatible.
    #[serde(default)]
    pub kind: ProviderKind,
    pub base_url: String,
    /// Where the model list is asked for. `None` is `{base_url}/models`; set
    /// for an endpoint that lists them elsewhere — DeepSeek's Anthropic one
    /// answers `/messages` but lists its models only at the host's `/models`.
    #[serde(default)]
    pub models_url: Option<String>,
    /// The model to send. `None` means "whichever the provider lists first",
    /// resolved once and then written back here — see
    /// `services::chat::llm_session::effective_model`.
    #[serde(default)]
    pub model: Option<String>,
    /// A certificate authority to trust *instead of* the public roots, for a
    /// gateway that sits behind a corporate CA. Without this the app is
    /// unusable in exactly the environment it was built for.
    #[serde(default)]
    pub trusted_cert_pem: Option<String>,
    /// Extra headers on every request to this provider — a gateway's own
    /// tracing or routing headers. Two placeholders are replaced per request
    /// (see `infra::llm::llm_providers::openai_compatible`): `$uuid`, which stands
    /// for the whole value, and `$appVersion`, which is replaced where it stands
    /// so that `Kibo-Agent/$appVersion` names the client and its version — the
    /// version of the build that sends it, not of the day the settings were
    /// written.
    ///
    /// Not needed for the User-Agent the app sends anyway
    /// (`infra::http::http_agent::USER_AGENT`), nor for `x-opencode-session`, which
    /// carries the chat's id on every provider request
    /// (`infra::llm::llm_providers::SESSION_HEADER`): a header written here under
    /// either name replaces what the app would have sent.
    #[serde(default)]
    pub request_headers: HashMap<String, String>,
    /// `None` sends the parameter not at all, which is the only safe default
    /// for an endpoint we know nothing about: some reasoning models reject
    /// any temperature but their own, and a gateway that has never heard of
    /// `reasoning_effort` rejects the whole request rather than ignoring the
    /// field.
    #[serde(default)]
    pub temperature: Option<f32>,
    /// Nucleus sampling. `None` sends nothing, as with `temperature` — and
    /// several Anthropic models refuse a request that sets both.
    #[serde(default)]
    pub top_p: Option<f32>,
    #[serde(default)]
    pub max_tokens: Option<u32>,
    /// How big this model's context window is, in tokens. `None` means it
    /// was never set, and the session then assumes `default_context_limit` for
    /// the provider's address (see `services::chat::llm_session::resolve`).
    #[serde(default)]
    pub context_limit: Option<u32>,
    /// How hard a reasoning model should think — `"low"`/`"medium"`/`"high"`
    /// as that gateway spells it. A free string on purpose: gateways disagree
    /// on the vocabulary, and a value this app has never heard of must still
    /// be sendable without a rebuild.
    #[serde(default)]
    pub reasoning_effort: Option<String>,
    /// Whether the model is sent the pictures the user attaches. Off unless
    /// the user turns it on: a model that cannot see refuses a request with
    /// a picture in it, and every later request of that chat with it. Off,
    /// each picture goes as a line saying it was left out.
    #[serde(default)]
    pub supports_images: bool,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ProviderKind {
    /// `/chat/completions` — OpenAI itself and nearly every gateway.
    #[default]
    OpenAiCompatible,
    /// Anthropic's Messages API, `/messages`.
    Anthropic,
}

/// Built-in instructions for the main Agent.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum AgentPrompt {
    #[default]
    #[serde(rename = "variant-1", alias = "b")]
    Variant1,
    #[serde(rename = "variant-2", alias = "c3", alias = "v3")]
    Variant2,
}

impl AgentPrompt {
    /// The name kept in settings, sent to the window and keyed in the metrics
    /// table. Never change one: a stored value or a written row would stop
    /// being read.
    pub fn as_str(self) -> &'static str {
        match self {
            AgentPrompt::Variant1 => "variant-1",
            AgentPrompt::Variant2 => "variant-2",
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct LlmSettings {
    /// Which provider a turn uses. `None` falls back to the first configured
    /// one, so a single-provider setup needs no choice at all.
    pub active_provider_id: Option<String>,
    /// A `Vec`, not a map, so the file stays diffable and the order the user
    /// sees is the order they wrote. Lookup is linear over a handful of
    /// entries.
    pub providers: Vec<ProviderConfig>,
    /// Off by default: a conversation carries the contents of whatever files
    /// the agent read, and that is not something to write to disk unasked.
    /// See `infra::llm::llm_debug_log`.
    pub debug_logging: bool,
    /// What the model writes its replies in.
    pub reply_language: ReplyLanguage,
    pub agent_prompt: AgentPrompt,
    /// How far one agent turn may run before it stops and asks to continue.
    pub turn_limits: TurnLimits,
}

/// The ceilings of the agent's turns, raised by a user who knows a
/// task needs more — a long refactor, a big review — and lowered to keep a
/// model on a short leash.
///
/// `rounds` and `budget` bound one turn, and the second is not a duplicate
/// of the first: `budget` is counted in `ToolName::loop_weight` units, so
/// sixty cheap reads and sixty repository-wide searches are not the same
/// amount of work, and it is the one that binds in practice. `rounds` is
/// the backstop beside it — a tool whose weight is misconfigured to zero
/// would otherwise make the loop unstoppable. `parallel` bounds the window
/// instead: how many chats' turns may run at once before a start is refused
/// outright.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct TurnLimits {
    /// Model↔tool round trips.
    pub rounds: u32,
    /// Weighted tool calls.
    pub budget: u32,
    /// Chats whose turns may run at once; a start past the limit is refused.
    pub parallel: u32,
}

impl Default for TurnLimits {
    fn default() -> Self {
        // Two weeks of real chats (2026-10-08): half the turns took 5 rounds,
        // the heaviest — documenting a repository — 71 rounds and ~410 budget.
        // 60/250 stopped those mid-work; this keeps a margin over them and
        // still ends a model going round in circles.
        // Parallel: past three the bottleneck is the human reading the
        // answers, not the runtime.
        Self { rounds: 100, budget: 500, parallel: 3 }
    }
}

/// The language the model is told to write in — answers, plans, findings,
/// summaries. `Auto` is the interface language's, said like any other: a reply
/// left to guess answered in Chinese, and `/review` has no words of the user's
/// to go by. A meeting's notes are the one place that reads `Auto` as "the
/// language the recording was in" (`chosen`).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ReplyLanguage {
    #[default]
    Auto,
    English,
    Russian,
}

impl ReplyLanguage {
    /// The language's name as the prompt says it, always one of the two: `Auto`
    /// is the interface language's own. Nothing is left for the model to guess
    /// — a reply left to guess answered in Chinese thirty-four English messages
    /// into a review (`prompt::with_language_reminder`).
    pub fn name(self, interface: UiLanguage) -> &'static str {
        match self {
            ReplyLanguage::Auto => interface.resolve(sys_locale::get_locale().as_deref()).name(),
            ReplyLanguage::English => "English",
            ReplyLanguage::Russian => "Russian",
        }
    }

    /// What the user picked, `Auto` as `None` — the question a meeting's notes
    /// ask, where nothing picked means the recording's own language.
    pub fn chosen(self) -> Option<&'static str> {
        match self {
            ReplyLanguage::Auto => None,
            ReplyLanguage::English => Some("English"),
            ReplyLanguage::Russian => Some("Russian"),
        }
    }
}

/// The language the app writes its own texts in — pages, menus, errors,
/// notifications (`docs/65-interface-language.md`). `Auto` follows the
/// system; a system language that is neither English nor Russian reads as
/// English. Separate from [`ReplyLanguage`]: what the model writes is asked
/// per reply, not per app.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum UiLanguage {
    #[default]
    Auto,
    English,
    Russian,
}

impl UiLanguage {
    /// The language, `auto` included, as the prompt and the menu spell it.
    pub fn name(self) -> &'static str {
        match self {
            Self::Russian => "Russian",
            Self::English | Self::Auto => "English",
        }
    }


    /// The language `auto` follows: the system locale's own language —
    /// Russian for any `ru…`, English for everything else, including no
    /// locale at all. A picked language ignores the system.
    pub fn resolve(self, system_locale: Option<&str>) -> Self {
        match self {
            Self::Auto => match system_locale.and_then(|locale| locale.split(['-', '_']).next()) {
                Some(language) if language.eq_ignore_ascii_case("ru") => Self::Russian,
                _ => Self::English,
            },
            picked => picked,
        }
    }
}

impl LlmSettings {
    pub fn provider(&self, id: &str) -> Option<&ProviderConfig> {
        self.providers.iter().find(|p| p.id == id)
    }

    /// The provider to use when the caller has no opinion: the active one, or
    /// the only sensible default when nothing is pinned.
    pub fn active(&self) -> Option<&ProviderConfig> {
        match &self.active_provider_id {
            // A pin naming a provider that has since been removed resolves to
            // nothing, rather than silently to some other provider — the key,
            // the model and the endpoint would all be someone else's.
            Some(id) => self.provider(id),
            None => self.providers.first(),
        }
    }
}

/// Progress belongs to this data directory, even when the webview is reused.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum OnboardingStatus {
    Started,
    Dismissed,
    Finished,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AppSettings {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub onboarding: Option<OnboardingStatus>,
    pub llm: LlmSettings,
    /// Skills switched off, by name.
    pub skills: OptOut,
    /// Skills folders not read at all, by id: `project`, `app`, `agents`,
    /// `claude` — see `services::agents::skills::SOURCES`. Claude Code's is off by
    /// default (`SkillSources`).
    pub skill_sources: SkillSources,
    /// Project instruction files switched off, by canonical path — per
    /// file rather than per name, so turning off one repository's
    /// `AGENTS.md` leaves every other repository's alone.
    pub rules: OptOut,
    /// Whether to trust each folder the user was asked about: its own skills
    /// and `/` commands are read only once trusted.
    pub folder_trust: FolderTrust,
    /// Before HC-11a: trust in a whole collection, by id — the hash of all its
    /// scripts. Read once to carry it over to `http_scripts_on`, then removed.
    pub http_script_trust: std::collections::BTreeMap<String, String>,
    /// The HTTP page's scripts turned on, by collection id: the hashes of their code
    /// (`postman::script_hash`). Kept here and never in a collection's file, which an
    /// import would bring in turned on.
    pub http_scripts_on: std::collections::BTreeMap<String, std::collections::BTreeSet<String>>,
    pub tool_log: ToolLogSettings,
    pub approval: ApprovalMemory,
    /// Chat mode's Kubernetes role: which kubeconfig files it knows of.
    pub kube: KubeSettings,
    /// Which search a chat's `webSearch` asks. `None` in every file written
    /// before there was a choice — see [`WebSearchBackend::resolve`].
    pub web_search: Option<WebSearchBackend>,
    /// Which search the agent's `webSearch` asks, in a folder; `None` is off —
    /// the agent never searched before the user chose it could.
    pub web_search_agent: Option<WebSearchBackend>,
    /// Where the user's SearXNG answers; `None` is [`DEFAULT_SEARXNG_URL`].
    pub searxng_url: Option<String>,
    /// The shell for commands and the terminal on Windows; `None` is never
    /// chosen — see [`ShellOption::pick`].
    ///
    /// [`ShellOption::pick`]: crate::domain::chat::command_exec::ShellOption::pick
    pub shell: Option<crate::domain::chat::command_exec::ShellKind>,
    /// Catalogs read besides the app's own (`domain::ui::catalog::DEFAULT_SOURCE`),
    /// by base address — `docs/32-catalog.md`.
    pub catalog_sources: Vec<String>,
    /// Features turned on or off from the Catalog, by id; one not here is
    /// its default — `domain::ui::features`, `docs/33-features.md`.
    pub features: std::collections::BTreeMap<String, bool>,
    /// Features whose tools the model is not given, by id. The feature stays
    /// on, with its page: a MongoDB page with no `mongo` in the chat.
    pub feature_tools: OptOut,
    /// After a wrong-layout Fix, do not select the corrected text's dominant
    /// keyboard layout. An opt-out so that the `layoutCorrectionSwitch: false`
    /// older builds wrote by default is ignored, not read as a choice — see
    /// [`AppSettings::layout_correction_switch`].
    pub layout_correction_switch_off: bool,
    /// A call recorded on the Meetings page is transcribed as soon as it is
    /// stopped; off, it waits in the list for Transcribe (`docs/36`).
    pub meeting_auto_process: bool,
    /// A recorded call's microphone is denoised when it is transcribed;
    /// `None` is on — see [`AppSettings::meeting_denoise`].
    pub meeting_denoise: Option<bool>,
    /// The microphone a call is recorded from, by its id
    /// (`domain::pages::recording::Microphone`); `None`, or one not plugged in, is
    /// the system's default.
    pub meeting_microphone: Option<String>,
    /// The language the app's own texts are written in; `Auto` until chosen.
    pub ui_language: UiLanguage,
}

impl AppSettings {
    /// Whether a recorded call's microphone is denoised: on unless turned off.
    pub fn meeting_denoise(&self) -> bool {
        self.meeting_denoise.unwrap_or(true)
    }

    /// Whether Fix also selects the corrected text's dominant keyboard layout:
    /// on unless turned off.
    pub fn layout_correction_switch(&self) -> bool {
        !self.layout_correction_switch_off
    }
}

/// Where the web tools are offered: each has its own search, or none — Tavily
/// in a chat and not to an agent that would search five times a turn on
/// the user's credits, say.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum WebSearchPlace {
    /// Chat mode, with no folder.
    Chat,
    /// A folder, in any mode: the tools only read, so a review has them too.
    Agent,
}

impl AppSettings {
    /// The search `place` asks, as chosen — or, never chosen, what an app
    /// that never asked does there.
    pub fn web_search_in(&self, place: WebSearchPlace, has_tavily_key: bool) -> WebSearchBackend {
        match place {
            WebSearchPlace::Chat => WebSearchBackend::resolve(self.web_search, has_tavily_key),
            WebSearchPlace::Agent => self.web_search_agent.unwrap_or(WebSearchBackend::Off),
        }
    }

    pub fn set_web_search(&mut self, place: WebSearchPlace, backend: WebSearchBackend) {
        match place {
            WebSearchPlace::Chat => self.web_search = Some(backend),
            WebSearchPlace::Agent => self.web_search_agent = Some(backend),
        }
    }
}

/// Where SearXNG's own Docker image listens.
pub const DEFAULT_SEARXNG_URL: &str = "http://localhost:8080/";

/// Where a chat's web search goes (`docs/24-web-search.md`). Off, the model is
/// given neither `webSearch` nor `webFetch`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum WebSearchBackend {
    Off,
    /// The user's own SearXNG, and the pages it finds read here — no key, no
    /// account. `builtin` in files from the days it was DuckDuckGo directly.
    #[serde(alias = "builtin")]
    Searxng,
    /// Tavily, with the user's key.
    Tavily,
}

impl WebSearchBackend {
    /// What an app that never asked does: Tavily for whoever saved a key —
    /// it was the only search there was — and nothing for anyone else: a
    /// SearXNG is one the user has to have, and say where.
    pub fn resolve(saved: Option<Self>, has_tavily_key: bool) -> Self {
        saved.unwrap_or(if has_tavily_key { WebSearchBackend::Tavily } else { WebSearchBackend::Off })
    }

    /// Whether a chat is given the web: a search chosen, and Tavily's with a key.
    pub fn is_on(self, has_tavily_key: bool) -> bool {
        match self {
            WebSearchBackend::Off => false,
            WebSearchBackend::Searxng => true,
            WebSearchBackend::Tavily => has_tavily_key,
        }
    }
}

/// The user's answer per folder, by canonical path. A repository's skills and
/// commands are text its author wrote for the agent — a skill can tell it to
/// run a script of the repository's — so a folder cloned from somewhere is not
/// read until the user says it may be. As pi does,
/// a decision covers the folders inside it.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(transparent)]
pub struct FolderTrust(std::collections::BTreeMap<String, bool>);

impl FolderTrust {
    /// The answer for `folder`: its own, or that of the nearest folder above it
    /// with one. `None` — never asked.
    pub fn decision(&self, folder: &std::path::Path) -> Option<bool> {
        folder.ancestors().find_map(|dir| self.0.get(&dir.display().to_string()).copied())
    }

    pub fn set(&mut self, folder: &std::path::Path, trusted: bool) {
        self.0.insert(folder.display().to_string(), trusted);
    }
}

/// The kubeconfig files the Kubernetes role can be pointed at — by path, never
/// by contents. The file stays where kubectl keeps it, with its credentials and
/// whatever refreshes them, and this file stays free of secrets.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct KubeSettings {
    pub configs: Vec<Kubeconfig>,
    /// The last one picked in a chat's panel, by name — where a new chat
    /// starts. `None` falls back to the first, as the active provider does.
    pub active: Option<String>,
    /// Namespaces typed in a chat's panel, per kubeconfig, newest first: a
    /// namespace the identity may work in but not list is typed once.
    #[serde(default)]
    pub typed_namespaces: std::collections::BTreeMap<String, Vec<String>>,
    /// Where the Kubernetes page looks (`docs/82-kubernetes-page.md`): its
    /// own kubeconfig, context and namespace, apart from any chat's pin. Its
    /// `writes` means nothing here — the page's changes are confirmed one by
    /// one, and none of them is decided by this flag.
    #[serde(default)]
    pub page: Option<crate::domain::pages::kube::KubePin>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Kubeconfig {
    /// What the user calls the cluster: `prod`, `staging`.
    pub name: String,
    pub path: String,
    /// The user's mark that this is a production cluster: every change there
    /// asks, whatever "Always allow" says, and its card says where it lands.
    #[serde(default)]
    pub production: bool,
}

/// How many typed namespaces a kubeconfig remembers.
pub const TYPED_NAMESPACES: usize = 10;

impl KubeSettings {
    /// Puts `namespace` first among `kubeconfig`'s typed ones.
    pub fn remember_namespace(&mut self, kubeconfig: &str, namespace: &str) {
        let typed = self.typed_namespaces.entry(kubeconfig.to_string()).or_default();
        typed.retain(|n| n != namespace);
        typed.insert(0, namespace.to_string());
        typed.truncate(TYPED_NAMESPACES);
    }

    /// The one in use: the picked one, or the first when none is picked. A pick
    /// naming a removed file is none, not some other cluster.
    pub fn active(&self) -> Option<&Kubeconfig> {
        match &self.active {
            Some(name) => self.configs.iter().find(|c| &c.name == name),
            None => self.configs.first(),
        }
    }

    /// Adds `config`, or replaces the one of that name where it stands —
    /// its path; the production mark is kept: a file moved is the same cluster.
    pub fn upsert(&mut self, config: Kubeconfig) {
        match self.configs.iter_mut().find(|c| c.name == config.name) {
            Some(existing) => existing.path = config.path,
            None => self.configs.push(config),
        }
    }

    /// Removes it, and the pick and its typed namespaces with it: the next
    /// falls back to the first. A page looking at it looks at nothing, as a
    /// chat pinned to it does.
    pub fn remove(&mut self, name: &str) {
        self.configs.retain(|c| c.name != name);
        self.typed_namespaces.remove(name);
        if self.active.as_deref() == Some(name) {
            self.active = None;
        }
        if self.page.as_ref().is_some_and(|page| page.kubeconfig == name) {
            self.page = None;
        }
    }
}

/// Where the composer's Ask/Auto is remembered. Auto is what a chat or a
/// folder runs in unless it was left in Ask: a new chat starts in Auto.
/// `ask_unless_auto` turns that around — everything asks unless it was let
/// run in Auto — for the settings of someone whose conversations were left
/// in the retired Analyst mode, which changed nothing.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ApprovalMemory {
    pub remember: RememberScope,
    /// Chats left in Ask, by id. A deleted chat's id costs nothing.
    pub ask_chats: Vec<String>,
    /// Folders every chat of which asks, by the path the chats are saved under.
    pub ask_folders: Vec<String>,
    /// Ask is what everything runs in unless it was let into Auto (see
    /// `auto_chats` and `auto_folders`).
    pub ask_unless_auto: bool,
    /// Chats let run in Auto while `ask_unless_auto` is on, by id.
    pub auto_chats: Vec<String>,
    /// Folders let run in Auto while `ask_unless_auto` is on.
    pub auto_folders: Vec<String>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RememberScope {
    /// Each chat keeps its own; a new chat starts in Auto.
    #[default]
    Chat,
    /// One choice for every chat in the open folder.
    Repository,
}

impl ApprovalMemory {
    /// Whether `chat` in `folder` runs in Auto: everything not left in Ask,
    /// or — while `ask_unless_auto` is on — only what was let into Auto.
    /// A chat not saved yet has no id, and starts in Auto unless everything asks.
    pub fn is_auto(&self, chat: Option<&str>, folder: &str) -> bool {
        if self.ask_unless_auto {
            return match self.remember {
                RememberScope::Chat => chat.is_some_and(|id| self.auto_chats.iter().any(|c| c == id)),
                RememberScope::Repository => self.auto_folders.iter().any(|f| f == folder),
            };
        }
        match self.remember {
            RememberScope::Chat => !chat.is_some_and(|id| self.ask_chats.iter().any(|c| c == id)),
            RememberScope::Repository => !self.ask_folders.iter().any(|f| f == folder),
        }
    }

    /// Records the choice where the scope keeps it: the default of the memory
    /// leaves no trace and its other side is written down. `false` when there
    /// is nowhere yet — a chat with no id — so the caller can record it once
    /// there is.
    pub fn set_auto(&mut self, chat: Option<&str>, folder: &str, auto: bool) -> bool {
        let (list, key, written) = match (self.ask_unless_auto, self.remember, chat) {
            (true, RememberScope::Chat, Some(id)) => (&mut self.auto_chats, id, auto),
            (true, RememberScope::Chat, None) => return false,
            (true, RememberScope::Repository, _) => (&mut self.auto_folders, folder, auto),
            (false, RememberScope::Chat, Some(id)) => (&mut self.ask_chats, id, !auto),
            (false, RememberScope::Chat, None) => return false,
            (false, RememberScope::Repository, _) => (&mut self.ask_folders, folder, !auto),
        };
        list.retain(|k| k != key);
        if written {
            list.push(key.to_string());
        }
        true
    }
}

/// The tool-call log. On unless switched off: it keeps no file content, so
/// there is nothing in it to be careful about by default (CA-12.1).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ToolLogSettings {
    pub enabled: bool,
}

impl Default for ToolLogSettings {
    fn default() -> Self {
        ToolLogSettings { enabled: true }
    }
}

/// Things that are on until the user says otherwise: a skill dropped into
/// the folder, an `AGENTS.md` in a repository. Only the exceptions are
/// stored, and one whose thing is gone costs nothing.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct OptOut {
    pub disabled: Vec<String>,
}

impl OptOut {
    pub fn is_enabled(&self, key: &str) -> bool {
        !self.disabled.iter().any(|k| k == key)
    }

    pub fn set_enabled(&mut self, key: &str, enabled: bool) {
        self.disabled.retain(|k| k != key);
        if !enabled {
            self.disabled.push(key.to_string());
        }
    }
}

/// Claude Code's skills folder (`~/.claude/skills`), as `services::agents::skills`
/// names the source.
pub const CLAUDE_SKILLS_SOURCE: &str = "claude";

/// Which skills folders are read. Claude Code's own is off until the user
/// turns it on — its skills are written for another agent's rules — and it is
/// stored like any other switched-off folder, so turning it on is one choice
/// and stays on.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(transparent)]
pub struct SkillSources(pub OptOut);

impl Default for SkillSources {
    fn default() -> Self {
        Self(OptOut { disabled: vec![CLAUDE_SKILLS_SOURCE.to_string()] })
    }
}

impl SkillSources {
    pub fn is_enabled(&self, key: &str) -> bool {
        self.0.is_enabled(key)
    }

    pub fn set_enabled(&mut self, key: &str, enabled: bool) {
        self.0.set_enabled(key, enabled);
    }
}

/// Why there is no app directory to keep things in (`~/.kibo`).
#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum AppDirError {
    #[error("no home directory")]
    NoHome,
    /// A test that forgot to install a throwaway one: never the real home.
    #[error("no app directory is installed for this test")]
    NotInstalled,
}

/// For the many callers that still report errors as strings (`docs/34`, #7).
impl From<AppDirError> for String {
    fn from(error: AppDirError) -> Self {
        error.to_string()
    }
}

/// Why `recent.json`, the folders opened lately, could not be written. Only
/// the list misses the change: the folder opened stays open.
#[derive(Debug, Clone, PartialEq, Eq, Error)]
#[error("{0}")]
pub struct RecentFoldersError(pub String);

/// Why the saved API keys cannot be read — or the file they are in cannot be
/// written. Not "no key": that one is `Ok(None)`, and reading this as it sent
/// providers a request without a key that came back 401 with nothing to say why.
#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum CredentialsError {
    #[error(transparent)]
    AppDir(#[from] AppDirError),
    #[error("could not read {path}: {reason}")]
    Read { path: String, reason: String },
    #[error("the key the API keys are sealed under is out of reach: {0}")]
    MasterKey(String),
    /// Sealed under another machine's key, or another install's.
    #[error("{0} does not open with this machine's key — save the API keys again")]
    Foreign(String),
    #[error("{0} is damaged — save the API keys again")]
    Damaged(String),
    #[error("could not save the API keys: {0}")]
    Save(String),
}

impl From<CredentialsError> for String {
    fn from(error: CredentialsError) -> Self {
        error.to_string()
    }
}

#[derive(Debug, Error)]
pub enum SettingsError {
    #[error(transparent)]
    AppDir(#[from] AppDirError),
    #[error("failed to read settings: {0}")]
    Read(#[source] std::io::Error),
    #[error("failed to write settings: {0}")]
    Write(String),
    #[error("settings.json is not valid: {0}")]
    Parse(#[source] serde_json::Error),
    #[error("failed to serialize settings: {0}")]
    Serialize(#[source] serde_json::Error),
    /// A rename onto a name another provider already has: two providers of one
    /// name is a list nothing can tell apart, keys included.
    #[error("there is already a provider called {0} — remove it, or give this one another name")]
    NameTaken(String),
    /// The key store a rename asked to move a key in refused: nothing was
    /// renamed, so the user can retry once it is reachable.
    #[error(transparent)]
    Credentials(#[from] CredentialsError),
    #[error("a provider needs a name")]
    ProviderNeedsName,
    #[error("a provider needs a base URL")]
    ProviderNeedsUrl,
    #[error("temperature is between 0 and 2")]
    TemperatureRange,
    #[error("top P is between 0 and 1")]
    TopPRange,
    #[error("turn limits are at least 1")]
    TurnLimit,
    #[error("a kubeconfig needs a name")]
    KubeconfigNeedsName,
    #[error("give the whole path, from / or ~")]
    KubeconfigNeedsPath,
    #[error("there is no file at {path}")]
    KubeconfigMissing { path: String },
    #[error("a namespace needs a name")]
    NamespaceNeedsName,
    #[error("Tavily refused this key — check it and save it again")]
    TavilyKeyRefused,
    #[error("could not ask Tavily what the key has spent: {reason}")]
    TavilyBalance { reason: String },
    #[error("text size {scale} is out of range")]
    TextScale { scale: String },
    /// The PEM the form pasted does not parse: a certificate is the user's
    /// file, so its refusal is the form's, not the app's plumbing.
    #[error("the certificate: {reason}")]
    Certificate { reason: String },
}

impl UiText for AppDirError {
    fn code(&self) -> &'static str {
        match self {
            Self::NoHome => "settings.no_home",
            // A test that forgot its throwaway directory — never a user's.
            Self::NotInstalled => "internal",
        }
    }

    fn params(&self) -> Vec<(&'static str, String)> {
        match self {
            Self::NoHome => Vec::new(),
            Self::NotInstalled => vec![("detail", self.to_string())],
        }
    }
}

impl UiText for CredentialsError {
    fn code(&self) -> &'static str {
        match self {
            Self::AppDir(e) => e.code(),
            Self::Read { .. } => "keys.read",
            Self::MasterKey(_) => "keys.master_key",
            Self::Foreign(_) => "keys.foreign",
            Self::Damaged(_) => "keys.damaged",
            Self::Save(_) => "keys.save",
        }
    }

    fn params(&self) -> Vec<(&'static str, String)> {
        match self {
            Self::AppDir(e) => e.params(),
            Self::Read { path, reason } => vec![("path", path.clone()), ("reason", reason.clone())],
            Self::MasterKey(detail) | Self::Save(detail) => vec![("detail", detail.clone())],
            Self::Foreign(path) | Self::Damaged(path) => vec![("path", path.clone())],
        }
    }
}

impl UiText for SettingsError {
    fn code(&self) -> &'static str {
        match self {
            Self::AppDir(e) => e.code(),
            Self::Read(_) => "settings.read",
            Self::Write(_) => "settings.write",
            Self::Parse(_) => "settings.parse",
            Self::Serialize(_) => "settings.serialize",
            Self::NameTaken(_) => "settings.name_taken",
            Self::Credentials(e) => e.code(),
            Self::ProviderNeedsName => "settings.provider_name",
            Self::ProviderNeedsUrl => "settings.provider_url",
            Self::TemperatureRange => "settings.temperature",
            Self::TopPRange => "settings.top_p",
            Self::TurnLimit => "settings.turn_limit",
            Self::KubeconfigNeedsName => "settings.kubeconfig_name",
            Self::KubeconfigNeedsPath => "settings.kubeconfig_path",
            Self::KubeconfigMissing { .. } => "settings.kubeconfig_missing",
            Self::NamespaceNeedsName => "settings.namespace_name",
            Self::TavilyKeyRefused => "settings.tavily_key",
            Self::TavilyBalance { .. } => "settings.tavily_balance",
            Self::TextScale { .. } => "settings.text_scale",
            Self::Certificate { .. } => "settings.certificate",
        }
    }

    fn params(&self) -> Vec<(&'static str, String)> {
        match self {
            Self::AppDir(e) => e.params(),
            Self::Read(e) => reason(e),
            Self::Write(detail) => vec![("reason", detail.clone())],
            Self::Parse(e) | Self::Serialize(e) => reason(e),
            Self::NameTaken(name) => vec![("name", name.clone())],
            Self::Credentials(e) => e.params(),
            Self::KubeconfigMissing { path } => vec![("path", path.clone())],
            Self::TavilyBalance { reason } => vec![("reason", reason.clone())],
            Self::TextScale { scale } => vec![("scale", scale.clone())],
            Self::Certificate { reason } => vec![("reason", reason.clone())],
            Self::ProviderNeedsName
            | Self::ProviderNeedsUrl
            | Self::TemperatureRange
            | Self::TopPRange
            | Self::TurnLimit
            | Self::KubeconfigNeedsName
            | Self::KubeconfigNeedsPath
            | Self::NamespaceNeedsName
            | Self::TavilyKeyRefused => Vec::new(),
        }
    }
}

impl UiText for RecentFoldersError {
    fn code(&self) -> &'static str {
        "workspace.recent_save"
    }

    fn params(&self) -> Vec<(&'static str, String)> {
        vec![("detail", self.0.clone())]
    }
}

#[cfg(test)]
impl AppDirError {
    pub fn ui_samples() -> Vec<Self> {
        vec![Self::NoHome, Self::NotInstalled]
    }
}

#[cfg(test)]
impl CredentialsError {
    pub fn ui_samples() -> Vec<Self> {
        vec![
            Self::AppDir(AppDirError::NoHome),
            Self::Read { path: "/keys".into(), reason: "locked".into() },
            Self::MasterKey("out of reach".into()),
            Self::Foreign("/keys".into()),
            Self::Damaged("/keys".into()),
            Self::Save("disk full".into()),
        ]
    }
}

#[cfg(test)]
impl SettingsError {
    pub fn ui_samples() -> Vec<Self> {
        vec![
            Self::AppDir(AppDirError::NoHome),
            Self::Read(std::io::Error::new(std::io::ErrorKind::Other, "locked")),
            Self::Write("disk full".into()),
            Self::Parse(serde_json::from_str::<u8>("x").unwrap_err()),
            Self::Serialize(serde_json::from_str::<u8>("x").unwrap_err()),
            Self::NameTaken("local".into()),
            Self::Credentials(CredentialsError::Save("disk full".into())),
            Self::ProviderNeedsName,
            Self::ProviderNeedsUrl,
            Self::TemperatureRange,
            Self::TopPRange,
            Self::TurnLimit,
            Self::KubeconfigNeedsName,
            Self::KubeconfigNeedsPath,
            Self::KubeconfigMissing { path: "/x".into() },
            Self::NamespaceNeedsName,
            Self::TavilyKeyRefused,
            Self::TavilyBalance { reason: "offline".into() },
            Self::TextScale { scale: "9".into() },
            Self::Certificate { reason: "not a PEM".into() },
        ]
    }
}

#[cfg(test)]
impl RecentFoldersError {
    pub fn ui_samples() -> Vec<Self> {
        vec![Self("disk full".into())]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn provider(id: &str) -> ProviderConfig {
        ProviderConfig {
            id: id.to_string(),
            base_url: format!("https://{id}.example/v1"),
            ..Default::default()
        }
    }

    #[test]
    fn auto_is_remembered_per_chat_or_per_folder_and_ask_is_the_exception() {
        let mut memory = ApprovalMemory::default();
        assert!(memory.is_auto(Some("c1"), "/repo"), "nothing chosen runs in Auto");
        assert!(memory.is_auto(None, "/repo"), "a new chat starts in Auto");
        assert!(memory.set_auto(Some("c1"), "/repo", true), "Auto leaves no trace, and is kept");
        assert!(memory.ask_chats.is_empty());

        assert!(!memory.set_auto(None, "/repo", false), "an unsaved chat has nowhere to keep Ask");
        assert!(memory.set_auto(Some("c1"), "/repo", false));
        memory.set_auto(Some("c1"), "/repo", false);
        assert_eq!(memory.ask_chats, ["c1"], "once");
        assert!(!memory.is_auto(Some("c1"), "/repo"), "the chat left in Ask asks");
        assert!(memory.is_auto(Some("c2"), "/repo"), "another chat runs in Auto");
        assert!(memory.is_auto(None, "/repo"), "a new chat starts in Auto");

        memory.remember = RememberScope::Repository;
        assert!(memory.is_auto(Some("c1"), "/repo"), "the chat's choice is not the folder's");
        assert!(memory.set_auto(None, "/repo", false));
        assert!(!memory.is_auto(None, "/repo") && !memory.is_auto(Some("c9"), "/repo"), "the folder asks, and a new chat in it");
        assert!(memory.is_auto(Some("c1"), "/other"), "another folder runs in Auto");

        memory.set_auto(Some("c1"), "/repo", true);
        assert!(memory.ask_folders.is_empty(), "back to Auto leaves no trace");
        memory.remember = RememberScope::Chat;
        assert!(!memory.is_auto(Some("c1"), "/repo"), "each scope keeps its own list");
    }

    /// A memory turned around by the retired Analyst mode: everything asks
    /// until it is let into Auto, and that choice is the one written down.
    #[test]
    fn an_ask_unless_auto_memory_asks_by_default_and_records_auto() {
        let mut memory = ApprovalMemory { ask_unless_auto: true, ..Default::default() };
        assert!(!memory.is_auto(Some("c1"), "/repo"));
        assert!(!memory.is_auto(None, "/repo"), "a new chat asks too");

        assert!(memory.set_auto(Some("c1"), "/repo", true));
        assert_eq!(memory.auto_chats, ["c1"]);
        assert!(memory.ask_chats.is_empty(), "the other list is not touched");
        assert!(memory.is_auto(Some("c1"), "/repo"));
        assert!(!memory.is_auto(Some("c2"), "/repo"), "another chat still asks");

        assert!(memory.set_auto(Some("c1"), "/repo", false));
        assert!(memory.auto_chats.is_empty(), "back to Ask leaves no trace");
        assert!(!memory.is_auto(Some("c1"), "/repo"));

        memory.remember = RememberScope::Repository;
        assert!(memory.set_auto(None, "/repo", true));
        assert!(memory.is_auto(Some("c9"), "/repo") && memory.is_auto(None, "/repo"));
        assert!(!memory.is_auto(Some("c9"), "/other"), "another folder still asks");
    }

    #[test]
    fn the_default_window_is_alfagens_own_on_its_gateway() {
        for base in [
            "https://alfagen.moscow.alfaintra.net/evc-api",
            "https://alfagen.moscow.alfaintra.net/evc-api/",
            " https://ALFAGEN.moscow.alfaintra.net/evc-api ",
        ] {
            assert_eq!(default_context_limit(base), ALFAGEN_CONTEXT_LIMIT, "{base}");
        }
        for base in [
            "https://api.openai.com/v1",
            "https://alfagen.moscow.alfaintra.net.evil.example/v1",
            "https://gateway.example/alfagen.moscow.alfaintra.net/evc-api",
            "not a url",
            "",
        ] {
            assert_eq!(default_context_limit(base), DEFAULT_CONTEXT_LIMIT, "{base}");
        }
    }

    #[test]
    fn a_thing_is_on_until_switched_off_and_back_on_leaves_no_trace() {
        let mut settings = OptOut::default();
        assert!(settings.is_enabled("release"));
        settings.set_enabled("release", false);
        settings.set_enabled("release", false);
        assert!(!settings.is_enabled("release"));
        assert!(settings.is_enabled("review"));
        assert_eq!(settings.disabled, ["release"]);
        settings.set_enabled("release", true);
        assert!(settings.disabled.is_empty());
    }

    /// A default of `false` from `#[derive(Default)]` would switch the log
    /// off for everyone whose settings predate it.
    #[test]
    fn the_tool_log_is_on_when_nothing_says_otherwise() {
        assert!(AppSettings::default().tool_log.enabled);
        let old: AppSettings = serde_json::from_str(r#"{"llm":{},"toolLog":{}}"#).unwrap();
        assert!(old.tool_log.enabled);
    }

    /// Older builds wrote `layoutCorrectionSwitch: false` by default; that field
    /// is gone now, and only the opt-out turns the layout switch off.
    #[test]
    fn the_layout_switch_is_on_unless_its_opt_out_is_set() {
        assert!(AppSettings::default().layout_correction_switch());
        let old: AppSettings = serde_json::from_str(r#"{"llm":{},"layoutCorrectionSwitch":false}"#).unwrap();
        assert!(old.layout_correction_switch(), "an old false was the default, not a choice");
        let off: AppSettings = serde_json::from_str(r#"{"llm":{},"layoutCorrectionSwitchOff":true}"#).unwrap();
        assert!(!off.layout_correction_switch());
    }

    #[test]
    fn an_empty_file_is_valid_settings() {
        let settings: AppSettings = serde_json::from_str("{}").unwrap();
        assert_eq!(settings, AppSettings::default());
        assert!(settings.llm.active().is_none());
    }

    #[test]
    fn a_provider_entry_needs_only_an_id_and_a_url() {
        let settings: AppSettings = serde_json::from_str(
            r#"{"llm":{"providers":[{"id":"local","baseUrl":"http://127.0.0.1:1234/v1"}]}}"#,
        )
        .unwrap();
        let active = settings.llm.active().expect("the only provider is active");
        assert_eq!(active.id, "local");
        assert_eq!(active.model, None);
        assert!(active.request_headers.is_empty());
    }

    #[test]
    fn with_nothing_pinned_the_first_provider_is_active() {
        let settings = LlmSettings {
            providers: vec![provider("one"), provider("two")],
            ..Default::default()
        };
        assert_eq!(settings.active().unwrap().id, "one");
    }

    #[test]
    fn a_pin_wins_over_the_order() {
        let settings = LlmSettings {
            active_provider_id: Some("two".to_string()),
            providers: vec![provider("one"), provider("two")],
            ..Default::default()
        };
        assert_eq!(settings.active().unwrap().id, "two");
    }

    /// Falling back to "the first one" here would send the conversation to a
    /// different endpoint, under a different key, without saying so.
    #[test]
    fn a_pin_naming_a_removed_provider_resolves_to_nothing() {
        let settings = LlmSettings {
            active_provider_id: Some("gone".to_string()),
            providers: vec![provider("one")],
            ..Default::default()
        };
        assert!(settings.active().is_none());
    }

    /// The one thing `settings.json` must never contain.
    #[test]
    fn a_provider_entry_has_nowhere_to_put_an_api_key() {
        let written = serde_json::to_string(&ProviderConfig {
            id: "openai".to_string(),
            base_url: "https://api.openai.com/v1".to_string(),
            ..Default::default()
        })
        .unwrap();
        assert!(!written.to_lowercase().contains("key"), "{written}");
    }

    /// Every settings file written before the field existed.
    #[test]
    fn a_provider_without_a_kind_is_openai_compatible() {
        let config: ProviderConfig =
            serde_json::from_str(r#"{"id":"a","baseUrl":"https://x/v1"}"#).unwrap();
        assert_eq!(config.kind, ProviderKind::OpenAiCompatible);
        let anthropic: ProviderConfig =
            serde_json::from_str(r#"{"id":"a","baseUrl":"https://x/v1","kind":"anthropic"}"#).unwrap();
        assert_eq!(anthropic.kind, ProviderKind::Anthropic);
    }

    fn config(name: &str) -> Kubeconfig {
        Kubeconfig { name: name.to_string(), path: format!("/home/me/.kube/{name}"), production: false }
    }

    #[test]
    fn the_first_kubeconfig_is_in_use_until_another_is_picked() {
        let mut kube = KubeSettings::default();
        assert_eq!(kube.active(), None);
        kube.upsert(config("prod"));
        kube.upsert(config("staging"));
        assert_eq!(kube.active().map(|c| c.name.as_str()), Some("prod"));
        kube.active = Some("staging".to_string());
        assert_eq!(kube.active().map(|c| c.name.as_str()), Some("staging"));
        kube.active = Some("gone".to_string());
        assert_eq!(kube.active(), None, "a pick naming a removed file is not some other cluster");
    }

    #[test]
    fn saving_a_kubeconfig_under_its_name_replaces_it_in_place() {
        let mut kube = KubeSettings { configs: vec![config("prod"), config("staging")], ..Default::default() };
        kube.configs[0].production = true;
        kube.upsert(Kubeconfig { name: "prod".to_string(), path: "/elsewhere".to_string(), production: false });
        assert!(kube.configs[0].production, "the mark stays with the name");
        kube.configs[0].production = false;
        assert_eq!(kube.configs.len(), 2);
        assert_eq!(kube.configs[0].path, "/elsewhere");
    }

    #[test]
    fn removing_the_picked_kubeconfig_drops_the_pick() {
        let mut kube = KubeSettings {
            configs: vec![config("prod"), config("staging")],
            active: Some("staging".to_string()),
            ..Default::default()
        };
        kube.remember_namespace("prod", "payments");
        kube.remove("prod");
        assert_eq!(kube.active.as_deref(), Some("staging"), "another's removal keeps the pick");
        assert!(kube.typed_namespaces.is_empty(), "its typed namespaces outlived it");
        kube.remove("staging");
        assert!(kube.configs.is_empty());
        assert_eq!(kube.active, None);
    }

    /// The page's own place goes with its kubeconfig, and another's removal
    /// leaves it alone.
    #[test]
    fn removing_a_kubeconfig_drops_the_pages_place_only_when_it_is_its_own() {
        let pin = |name: &str| crate::domain::pages::kube::KubePin { kubeconfig: name.to_string(), context: None, namespace: None, writes: false };
        let mut kube = KubeSettings { configs: vec![config("prod"), config("staging")], page: Some(pin("prod")), ..Default::default() };
        kube.remove("staging");
        assert_eq!(kube.page, Some(pin("prod")), "another's removal kept the page's place");
        kube.remove("prod");
        assert_eq!(kube.page, None);
    }

    #[test]
    fn a_typed_namespace_goes_first_once_and_the_oldest_drop_off() {
        let mut kube = KubeSettings::default();
        for n in 0..TYPED_NAMESPACES + 2 {
            kube.remember_namespace("prod", &format!("ns{n}"));
        }
        kube.remember_namespace("prod", "ns5");
        let typed = &kube.typed_namespaces["prod"];
        assert_eq!(typed.len(), TYPED_NAMESPACES);
        assert_eq!(typed[0], "ns5");
        assert_eq!(typed.iter().filter(|n| *n == "ns5").count(), 1);
        assert!(!typed.contains(&"ns0".to_string()), "the oldest stayed");
    }

    #[test]
    fn a_folder_takes_its_own_answer_or_the_nearest_one_above_it() {
        use std::path::Path;
        let mut trust = FolderTrust::default();
        assert_eq!(trust.decision(Path::new("/work/app")), None, "never asked");
        trust.set(Path::new("/work"), true);
        trust.set(Path::new("/work/vendor"), false);
        assert_eq!(trust.decision(Path::new("/work")), Some(true));
        assert_eq!(trust.decision(Path::new("/work/app/src")), Some(true), "inside a trusted one");
        assert_eq!(trust.decision(Path::new("/work/vendor/lib")), Some(false), "the nearest answer wins");
        assert_eq!(trust.decision(Path::new("/elsewhere")), None);
        assert_eq!(trust.decision(Path::new("/workshop")), None, "a sibling with the same prefix is not inside");
        trust.set(Path::new("/work/vendor"), true);
        assert_eq!(trust.decision(Path::new("/work/vendor")), Some(true), "an answer changed is replaced");
    }

    #[test]
    fn the_answers_are_saved_as_a_map_of_paths() {
        let mut settings = AppSettings::default();
        settings.folder_trust.set(std::path::Path::new("/work"), false);
        let json = serde_json::to_value(&settings).unwrap();
        assert_eq!(json["folderTrust"], serde_json::json!({ "/work": false }));
        let back: AppSettings = serde_json::from_value(json).unwrap();
        assert_eq!(back, settings);
    }

    #[test]
    fn each_place_keeps_its_own_search() {
        use WebSearchBackend::*;
        let mut settings = AppSettings::default();
        settings.set_web_search(WebSearchPlace::Chat, Tavily);
        settings.set_web_search(WebSearchPlace::Agent, Searxng);
        assert_eq!(settings.web_search_in(WebSearchPlace::Chat, true), Tavily);
        assert_eq!(settings.web_search_in(WebSearchPlace::Agent, true), Searxng);
        settings.set_web_search(WebSearchPlace::Agent, Off);
        assert_eq!(settings.web_search_in(WebSearchPlace::Agent, true), Off);
        assert_eq!(settings.web_search_in(WebSearchPlace::Chat, true), Tavily, "turning the agent's off leaves the chat's");
        let json = serde_json::to_value(&settings).unwrap();
        assert_eq!((json["webSearch"].as_str(), json["webSearchAgent"].as_str()), (Some("tavily"), Some("off")));
    }

    #[test]
    fn a_web_search_never_chosen_is_tavilys_with_a_key_and_off_without() {
        use WebSearchBackend::*;
        assert_eq!(WebSearchBackend::resolve(None, true), Tavily);
        assert_eq!(WebSearchBackend::resolve(None, false), Off);
        for chosen in [Off, Searxng, Tavily] {
            assert_eq!(WebSearchBackend::resolve(Some(chosen), true), chosen);
            assert_eq!(WebSearchBackend::resolve(Some(chosen), false), chosen);
        }
        assert!(!Off.is_on(true) && Searxng.is_on(false) && Tavily.is_on(true) && !Tavily.is_on(false));
        let old: AppSettings = serde_json::from_str("{}").unwrap();
        assert_eq!(old.web_search, None);
        assert_eq!(old.web_search_in(WebSearchPlace::Agent, true), Off, "the agent never searched before it was chosen");
        assert_eq!(serde_json::to_value(Searxng).unwrap(), "searxng");
        // Saved while it was DuckDuckGo: the keyless search it meant is SearXNG now.
        assert_eq!(serde_json::from_str::<WebSearchBackend>("\"builtin\"").unwrap(), Searxng);
    }

    #[test]
    fn auto_follows_the_system_language_and_everything_else_is_english() {
        for locale in ["ru", "ru-RU", "ru_RU", "RU"] {
            assert_eq!(UiLanguage::Auto.resolve(Some(locale)), UiLanguage::Russian, "{locale}");
        }
        for locale in ["en", "en-US", "fr-FR", "zh-Hans", ""] {
            assert_eq!(UiLanguage::Auto.resolve(Some(locale)), UiLanguage::English, "{locale}");
        }
        assert_eq!(UiLanguage::Auto.resolve(None), UiLanguage::English);
        assert_eq!(UiLanguage::English.resolve(Some("ru-RU")), UiLanguage::English);
        assert_eq!(UiLanguage::Russian.resolve(Some("en-US")), UiLanguage::Russian);
    }

    /// Files written before there was a choice follow the system; a chosen
    /// language survives the round trip under its camelCase name.
    #[test]
    fn the_interface_language_defaults_to_auto_and_round_trips() {
        let old: AppSettings = serde_json::from_str("{}").unwrap();
        assert_eq!(old.ui_language, UiLanguage::Auto);
        for language in [UiLanguage::Auto, UiLanguage::English, UiLanguage::Russian] {
            let wire = serde_json::to_value(language).unwrap();
            assert_eq!(wire, serde_json::json!(match language {
                UiLanguage::Auto => "auto",
                UiLanguage::English => "english",
                UiLanguage::Russian => "russian",
            }));
            let mut settings = AppSettings::default();
            settings.ui_language = language;
            let json = serde_json::to_value(&settings).unwrap();
            assert_eq!(json["uiLanguage"], wire, "the field keeps the wire name older files were written with");
            let back: AppSettings = serde_json::from_value(json).unwrap();
            assert_eq!(back.ui_language, language);
        }
    }
}

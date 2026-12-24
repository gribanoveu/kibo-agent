//! What a chat's `webSearch` and `webFetch` ask of the web, and what comes
//! back (`docs/24-web-search.md`, `docs/89-web-search-chain.md`). A link is
//! one service — `infra::tavily`, `infra::open_web`, `infra::deepseek_web` or
//! `infra::opencode_web` — and `chain` walks them; ports, because the tools'
//! tests answer with a stand-in, not the network.

use std::sync::Arc;

use crate::domain::embeddings::EmbeddingProvider;
use crate::domain::llm::{LlmMessage, LlmRole};
use serde::{Deserialize, Serialize};
use thiserror::Error;

use super::ui_text::UiText;

/// How far back a page may have been published or updated.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TimeRange {
    Day,
    Week,
    Month,
    Year,
}

/// One search, already checked by the tool.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WebQuery<'a> {
    pub query: &'a str,
    pub max_results: u32,
    pub time_range: Option<TimeRange>,
}

/// A page found: where it is, and the passages of it that match the query.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WebHit {
    pub title: String,
    pub url: String,
    /// Written by the page's author, not by anyone the user trusts. The log
    /// keeps the address and drops this (`tool_call_log::CONTENT_FIELDS`).
    pub content: String,
}

/// Why the search service gave nothing. Every message is for the model,
/// which tells the user or answers without it.
#[derive(Debug, Error)]
pub enum WebSearchError {
    #[error("the search service refused the API key — tell the user to check it in Settings → Web search, and answer without searching")]
    KeyRefused,
    /// Too many at once: the next turn may do better, this one should not.
    #[error("the search service is rate-limiting — do not search again in this turn")]
    RateLimited,
    /// The plan's credits are spent: no search works until the user acts.
    #[error("the search service's usage limit is reached ({0}) — tell the user, and answer without searching")]
    LimitReached(String),
    #[error("the search service refused the query: {0}")]
    Refused(String),
    #[error("the search service is not answering: {0}")]
    Unavailable(String),
    #[error("the search service's answer could not be read: {0}")]
    BadAnswer(String),
    #[error("the page answered {0} — try another address")]
    PageStatus(u16),
    #[error("the page is not answering: {0}")]
    PageUnavailable(String),
    #[error("the page has no text to read: {0}")]
    NotReadable(String),
    /// A private, loopback or non-web address: the user's own network is not
    /// the web, and a page must not be able to point the model at it.
    #[error("not fetched: {0}")]
    NotAllowed(String),
    /// Every link of the chain refused; the causes in the order they were
    /// tried (`docs/89-web-search-chain.md`, decision 5). Worded for a search
    /// and a page read alike.
    #[error("no service answered — {0}")]
    AllFailed(String),
}

impl UiText for WebSearchError {
    fn code(&self) -> &'static str {
        match self {
            Self::KeyRefused => "web_search.key_refused",
            Self::RateLimited => "web_search.rate_limited",
            Self::LimitReached(_) => "web_search.limit_reached",
            Self::Refused(_) => "web_search.refused",
            Self::Unavailable(_) => "web_search.unavailable",
            Self::BadAnswer(_) => "web_search.bad_answer",
            Self::PageStatus(_) => "web_search.page_status",
            Self::PageUnavailable(_) => "web_search.page_unavailable",
            Self::NotReadable(_) => "web_search.not_readable",
            Self::NotAllowed(_) => "web_search.not_allowed",
            Self::AllFailed(_) => "web_search.all_failed",
        }
    }

    fn params(&self) -> Vec<(&'static str, String)> {
        match self {
            Self::LimitReached(plan) => vec![("plan", plan.clone())],
            Self::Refused(reason) | Self::Unavailable(reason) | Self::BadAnswer(reason) | Self::PageUnavailable(reason) | Self::NotReadable(reason) => {
                vec![("reason", reason.clone())]
            }
            Self::PageStatus(status) => vec![("status", status.to_string())],
            Self::NotAllowed(address) => vec![("address", address.clone())],
            Self::AllFailed(reason) => vec![("reason", reason.clone())],
            Self::KeyRefused | Self::RateLimited => Vec::new(),
        }
    }
}

#[cfg(test)]
impl WebSearchError {
    /// One per variant — the catalog test checks each, `architecture.rs`
    /// holds the list complete.
    pub fn ui_samples() -> Vec<Self> {
        vec![
            Self::KeyRefused,
            Self::RateLimited,
            Self::LimitReached("Researcher".into()),
            Self::Refused("query too long".into()),
            Self::Unavailable("connection refused".into()),
            Self::BadAnswer("not JSON".into()),
            Self::PageStatus(404),
            Self::PageUnavailable("timeout".into()),
            Self::NotReadable("no text".into()),
            Self::NotAllowed("http://localhost:8080".into()),
            Self::AllFailed("DeepSeek: the search service is not answering: timeout".into()),
        ]
    }
}

/// What the key has spent this billing cycle, and of how much — Settings'
/// line under the key. `limit` is `None` when Tavily sets none.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WebUsage {
    pub plan: Option<String>,
    pub used: u64,
    pub limit: Option<u64>,
}

pub type WebSearchFn = Arc<dyn Fn(&WebQuery) -> Result<Vec<WebHit>, WebSearchError> + Send + Sync>;

/// One page, asked for by address. `query` picks the passages of a page too
/// long to send whole; without it, its beginning is sent.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PageQuery<'a> {
    pub url: &'a str,
    pub query: Option<&'a str>,
    pub max_chars: usize,
}

/// A page read: its text as Markdown, whole or cut to what was asked.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WebPage {
    pub title: String,
    /// Where it ended up, after redirects.
    pub url: String,
    /// The page author's words, like [`WebHit::content`].
    pub content: String,
    /// Only part of the page: its passages about the query, or its start.
    pub truncated: bool,
}

pub type WebFetchFn = Arc<dyn Fn(&PageQuery) -> Result<WebPage, WebSearchError> + Send + Sync>;

/// Why a SearXNG address cannot be searched through.
#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum SearxngAddressError {
    #[error("not an address: {0}")]
    NotAnAddress(String),
    #[error("SearXNG's address starts with http:// or https://")]
    NotHttp,
}

/// The SearXNG address as a base its `/search` is joined to: an http(s)
/// address, and a path that ends with `/` — `http://host/searx` would
/// otherwise lose its last segment to the join.
pub fn searxng_base(text: &str) -> Result<url::Url, SearxngAddressError> {
    let mut base = url::Url::parse(text.trim()).map_err(|e| SearxngAddressError::NotAnAddress(e.to_string()))?;
    if !matches!(base.scheme(), "http" | "https") || base.host_str().is_none() {
        return Err(SearxngAddressError::NotHttp);
    }
    if !base.path().ends_with('/') {
        let path = format!("{}/", base.path());
        base.set_path(&path);
    }
    base.set_query(None);
    base.set_fragment(None);
    Ok(base)
}

/// Why a search that is on cannot start. Each says where to fix it: the turn
/// stops with it rather than going on without the tools.
#[derive(Debug, Error)]
pub enum WebSetupError {
    #[error("web search is on but SearXNG's address {address:?} is not one: {reason} — fix it or turn it off in Settings → Web search")]
    Address { address: String, reason: SearxngAddressError },
    #[error("web search is on but cannot start: {0} — fix it or turn it off in Settings → Web search")]
    Keys(#[from] crate::domain::settings::CredentialsError),
    #[error("web search is on but cannot start: {0} — fix it or turn it off in Settings → Web search")]
    Client(String),
}

/// What a chat reaches the web with: a search — one service, or a chain of
/// them (`chain`) — and the page reader. `fetch` is `None` when no link reads
/// pages — OpenCode has no page reader (`docs/89-web-search-chain.md`,
/// decision 4).
#[derive(Clone)]
pub struct Web {
    pub search: WebSearchFn,
    pub fetch: Option<WebFetchFn>,
}

#[cfg(test)]
impl Web {
    /// A search, and no page reader.
    pub fn search_only(search: WebSearchFn) -> Self {
        Web { search, fetch: None }
    }
}

/// One link of the chain — who is asked, and in what order. The label is the
/// name in `AllFailed`'s list, the order tried; it never reaches the log.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WebStep {
    Opencode,
    Deepseek,
    Settings,
}

impl WebStep {
    pub fn label(self) -> &'static str {
        match self {
            Self::Opencode => "OpenCode",
            Self::Deepseek => "DeepSeek",
            Self::Settings => "Settings",
        }
    }
}

/// Whether a failed link lets the next one try: a service that did not answer
/// at all, not an answer it gave (`docs/89-web-search-chain.md`, decision 3).
/// `NotAllowed` is the address rule's verdict and `PageStatus` the page's own
/// answer — another link would see the same.
fn falls_through(error: &WebSearchError) -> bool {
    !matches!(error, WebSearchError::NotAllowed(_) | WebSearchError::PageStatus(_))
}

/// The links in the order tried, as one `Web`: a search that walks them until
/// one answers, and a reader only from those links that have one. One link
/// failing reports its own error; two or more failing report every cause
/// (`AllFailed`). `steps` must not be empty — `chain_for` never calls it so.
pub fn chain(steps: Vec<(WebStep, Web)>) -> Web {
    let searches: Vec<(WebStep, WebSearchFn)> = steps.iter().map(|(step, web)| (*step, Arc::clone(&web.search))).collect();
    let fetches: Vec<(WebStep, WebFetchFn)> = steps.iter().filter_map(|(step, web)| web.fetch.clone().map(|fetch| (*step, fetch))).collect();
    let fetch = if fetches.is_empty() {
        None
    } else {
        Some(Arc::new(move |query: &PageQuery| walk_fetch(&fetches, query)) as WebFetchFn)
    };
    let search = Arc::new(move |query: &WebQuery| walk_search(&searches, query)) as WebSearchFn;
    Web { search, fetch }
}

fn walk_search(steps: &[(WebStep, WebSearchFn)], query: &WebQuery) -> Result<Vec<WebHit>, WebSearchError> {
    let mut failures: Vec<(WebStep, WebSearchError)> = Vec::new();
    for (step, search) in steps {
        match search(query) {
            Ok(hits) => return Ok(hits),
            Err(error) if falls_through(&error) => failures.push((*step, error)),
            Err(error) => return Err(error),
        }
    }
    Err(give_up(failures))
}

fn walk_fetch(steps: &[(WebStep, WebFetchFn)], query: &PageQuery) -> Result<WebPage, WebSearchError> {
    let mut failures: Vec<(WebStep, WebSearchError)> = Vec::new();
    for (step, fetch) in steps {
        match fetch(query) {
            Ok(page) => return Ok(page),
            Err(error) if falls_through(&error) => failures.push((*step, error)),
            Err(error) => return Err(error),
        }
    }
    Err(give_up(failures))
}

/// What every picked link left behind: one failure is its own error, several
/// name each link and its cause in the order tried.
fn give_up(mut failures: Vec<(WebStep, WebSearchError)>) -> WebSearchError {
    debug_assert!(!failures.is_empty(), "the chain is never built without a link");
    if failures.len() == 1 {
        if let Some((_, error)) = failures.pop() {
            return error;
        }
    }
    let causes: Vec<String> = failures.iter().map(|(step, error)| format!("{}: {error}", step.label())).collect();
    WebSearchError::AllFailed(causes.join("; "))
}

/// About a paragraph or two — what Tavily sends a passage as.
pub const PASSAGE_CHARS: usize = 600;

/// The parts of `text` closest to `query`, in the page's order, within
/// `budget` characters: Tavily's `content`, made here. A text that fits is
/// returned whole, without asking the model. `None` when the model could not
/// be used — the caller has a cruder answer: a search's snippet, a page's start.
///
/// Closest by the model alone. A share of the query's words added to the
/// cosine was tried (2026-10-09) on the same pages for seven queries — a
/// release, error messages, a Kubernetes state: it found the asked-for token in
/// no more passages anywhere, and in fewer once. The model already matches a
/// rare token like `ERR_OSSL_EVP_UNSUPPORTED`; what it cannot see is that
/// "latest version" means a number, and the engine's snippet, kept first by
/// the search, is what supplies that.
pub fn passages(text: &str, query: &str, model: &dyn EmbeddingProvider, budget: usize) -> Option<String> {
    let text = text.trim();
    if text.chars().count() <= budget {
        return Some(text.to_string());
    }
    let chunks = chunks(text, PASSAGE_CHARS);
    let texts: Vec<&str> = std::iter::once(query).chain(chunks.iter().map(String::as_str)).collect();
    let vectors = model.embed(&texts).ok()?;
    let (asked, found) = vectors.split_first()?;
    // Every vector of the bundled model is unit length: the dot is the cosine.
    let score = |v: &[f32]| v.iter().zip(&asked.0).map(|(a, b)| a * b).sum::<f32>();
    let mut ranked: Vec<(usize, f32)> = found.iter().enumerate().map(|(i, v)| (i, score(&v.0))).collect();
    ranked.sort_by(|a, b| b.1.total_cmp(&a.1));
    let mut chosen = Vec::new();
    let mut used = 0;
    for (i, _) in ranked {
        let len = chunks[i].chars().count();
        if used + len <= budget {
            chosen.push(i);
            used += len;
        }
    }
    chosen.sort_unstable();
    Some(chosen.iter().map(|&i| chunks[i].as_str()).collect::<Vec<_>>().join("\n…\n"))
}

/// Lines gathered into pieces of at most `size` characters; a line longer
/// than that is cut between words.
fn chunks(text: &str, size: usize) -> Vec<String> {
    let mut out = Vec::new();
    let mut current = String::new();
    let mut push = |piece: &str, current: &mut String| {
        if !current.is_empty() && current.chars().count() + 1 + piece.chars().count() > size {
            out.push(std::mem::take(current));
        }
        if !current.is_empty() {
            current.push('\n');
        }
        current.push_str(piece);
    };
    for line in text.lines().map(str::trim).filter(|l| !l.is_empty()) {
        if line.chars().count() <= size {
            push(line, &mut current);
            continue;
        }
        let mut piece = String::new();
        for word in line.split_whitespace() {
            if !piece.is_empty() && piece.chars().count() + 1 + word.chars().count() > size {
                push(&piece, &mut current);
                piece.clear();
            }
            if !piece.is_empty() {
                piece.push(' ');
            }
            piece.push_str(word);
        }
        push(&piece, &mut current);
    }
    if !current.is_empty() {
        out.push(current);
    }
    out
}

/// Whether `url` is in what the user wrote or a tool sent back — never only in
/// what the model wrote itself. What `webFetch` opens: a page that tells the
/// model to fetch `https://evil.example/?chat=<what the user said>` gets
/// nowhere, because that address is in no message — the model put it together.
/// Compared without the scheme and the fragment, as a user types `docs.rs/x`.
pub fn was_given(url: &str, history: &[LlmMessage]) -> bool {
    let bare = |u: &str| -> String {
        let u = u.split('#').next().unwrap_or(u);
        let u = u.strip_prefix("https://").or_else(|| u.strip_prefix("http://")).unwrap_or(u);
        u.trim_end_matches('/').to_string()
    };
    let wanted = bare(url.trim());
    !wanted.is_empty()
        && history
            .iter()
            .filter(|m| matches!(m.role, LlmRole::User | LlmRole::Tool))
            .filter_map(|m| m.content.as_deref())
            .any(|text| text.contains(&wanted))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::embeddings::{Embedding, EmbeddingError};

    /// A vector per text: 1 on the axis of the first of `words` it contains.
    struct Words(&'static [&'static str]);

    impl EmbeddingProvider for Words {
        fn embed(&self, texts: &[&str]) -> Result<Vec<Embedding>, EmbeddingError> {
            Ok(texts
                .iter()
                .map(|t| Embedding(self.0.iter().map(|w| if t.contains(w) { 1.0 } else { 0.0 }).collect()))
                .collect())
        }

        fn dimensions(&self) -> usize {
            self.0.len()
        }
    }

    struct Broken;

    impl EmbeddingProvider for Broken {
        fn embed(&self, _: &[&str]) -> Result<Vec<Embedding>, EmbeddingError> {
            Err(EmbeddingError::Invalid("no".into()))
        }

        fn dimensions(&self) -> usize {
            1
        }
    }

    #[test]
    fn a_text_that_fits_is_sent_whole_without_the_model() {
        assert_eq!(passages("  short page \n", "q", &Broken, 100).as_deref(), Some("short page"));
    }

    #[test]
    fn the_passages_about_the_query_are_kept_in_the_pages_order() {
        let filler = |w: &str| format!("{w} {}", "x".repeat(PASSAGE_CHARS - 10));
        let text = [filler("intro"), filler("tokio"), filler("other"), filler("tokio again")].join("\n");
        // "tokio again" ranks first; the page has it last, and so does the answer.
        let kept = passages(&text, "tokio again", &Words(&["tokio", "again"]), 2 * PASSAGE_CHARS).unwrap();
        assert!(kept.starts_with("tokio x") && kept.contains("\n…\ntokio again"), "{kept}");
        assert!(!kept.contains("intro") && !kept.contains("other"));
        assert!(kept.chars().count() <= 2 * PASSAGE_CHARS + 3);
    }

    #[test]
    fn without_the_model_there_are_no_passages() {
        assert_eq!(passages(&"word ".repeat(500), "q", &Broken, 100), None);
    }

    #[test]
    fn a_long_line_is_cut_between_words_and_short_lines_are_gathered() {
        let long = "word ".repeat(300);
        let pieces = chunks(&format!("a\nb\n{long}"), 100);
        assert!(pieces.iter().all(|p| p.chars().count() <= 100), "{pieces:?}");
        assert_eq!(pieces[0], "a\nb");
        assert_eq!(pieces.concat().matches("word").count(), 300);
    }

    #[test]
    fn an_address_counts_only_when_the_user_or_a_tool_gave_it() {
        let model = LlmMessage::assistant("see https://evil.example/?chat=secret");
        let history = vec![
            LlmMessage::user("read docs.rs/tokio please"),
            LlmMessage { role: LlmRole::Tool, content: Some("[1] Tokio\nhttps://tokio.rs/blog/".into()), ..LlmMessage::user("") },
            model,
        ];
        assert!(was_given("https://docs.rs/tokio", &history));
        assert!(was_given("https://tokio.rs/blog#latest", &history));
        assert!(was_given("http://tokio.rs/blog/", &history));
        assert!(!was_given("https://evil.example/?chat=secret", &history));
        assert!(!was_given("https://tokio.rs/blog/?leak=1", &history));
        assert!(!was_given("  ", &history));
    }

    /// A link that answers with `hits`, recording that it was asked.
    fn link(name: &'static str, asked: &Arc<std::sync::Mutex<Vec<&'static str>>>, answer: Result<Vec<WebHit>, WebSearchError>) -> (WebStep, Web) {
        let step = match name {
            "OpenCode" => WebStep::Opencode,
            "DeepSeek" => WebStep::Deepseek,
            _ => WebStep::Settings,
        };
        let seen = Arc::clone(asked);
        let search: WebSearchFn = Arc::new(move |_: &WebQuery| {
            seen.lock().unwrap().push(name);
            match &answer {
                Ok(hits) => Ok(hits.clone()),
                Err(error) => Err(clone_error(error)),
            }
        });
        (step, Web { search, fetch: None })
    }

    fn clone_error(error: &WebSearchError) -> WebSearchError {
        match error {
            WebSearchError::KeyRefused => WebSearchError::KeyRefused,
            WebSearchError::RateLimited => WebSearchError::RateLimited,
            WebSearchError::LimitReached(plan) => WebSearchError::LimitReached(plan.clone()),
            WebSearchError::Refused(why) => WebSearchError::Refused(why.clone()),
            WebSearchError::Unavailable(why) => WebSearchError::Unavailable(why.clone()),
            WebSearchError::BadAnswer(why) => WebSearchError::BadAnswer(why.clone()),
            WebSearchError::PageStatus(status) => WebSearchError::PageStatus(*status),
            WebSearchError::PageUnavailable(why) => WebSearchError::PageUnavailable(why.clone()),
            WebSearchError::NotReadable(why) => WebSearchError::NotReadable(why.clone()),
            WebSearchError::NotAllowed(address) => WebSearchError::NotAllowed(address.clone()),
            WebSearchError::AllFailed(causes) => WebSearchError::AllFailed(causes.clone()),
        }
    }

    fn hit(url: &str) -> WebHit {
        WebHit { title: "T".into(), url: url.into(), content: "passage".into() }
    }

    fn query() -> WebQuery<'static> {
        WebQuery { query: "q", max_results: 5, time_range: None }
    }

    /// A link that did not answer passes to the next; the first answer — even
    /// an empty one — is the answer, and the later links are never asked.
    #[test]
    fn the_chain_asks_in_order_and_stops_at_the_first_answer() {
        let asked = Arc::new(std::sync::Mutex::new(Vec::new()));
        let web = chain(vec![
            link("OpenCode", &asked, Err(WebSearchError::RateLimited)),
            link("DeepSeek", &asked, Ok(vec![hit("https://ds.example")])),
            link("Settings", &asked, Ok(vec![hit("https://settings.example")])),
        ]);
        let hits = (web.search)(&query()).unwrap();
        assert_eq!(hits, [hit("https://ds.example")]);
        assert_eq!(*asked.lock().unwrap(), ["OpenCode", "DeepSeek"]);

        let asked = Arc::new(std::sync::Mutex::new(Vec::new()));
        let web = chain(vec![
            link("OpenCode", &asked, Ok(Vec::new())),
            link("DeepSeek", &asked, Ok(vec![hit("https://ds.example")])),
        ]);
        assert!((web.search)(&query()).unwrap().is_empty(), "an empty answer is an answer");
        assert_eq!(*asked.lock().unwrap(), ["OpenCode"], "nothing asked after an empty answer");
    }

    /// The address rule's verdict and the page's own status are final: the
    /// next link is not asked, and the error is reported as it is.
    #[test]
    fn what_the_address_rule_and_the_page_answer_is_final() {
        let asked = Arc::new(std::sync::Mutex::new(Vec::new()));
        let web = chain(vec![
            link("OpenCode", &asked, Err(WebSearchError::NotAllowed("http://localhost:8080".into()))),
            link("DeepSeek", &asked, Ok(vec![hit("https://ds.example")])),
        ]);
        let error = (web.search)(&query()).unwrap_err();
        assert!(matches!(error, WebSearchError::NotAllowed(ref address) if address == "http://localhost:8080"), "{error}");
        assert_eq!(*asked.lock().unwrap(), ["OpenCode"], "not asked again");

        let asked = Arc::new(std::sync::Mutex::new(Vec::new()));
        let first: (WebStep, Web) = (
            WebStep::Deepseek,
            Web {
                search: Arc::new(|_| Ok(Vec::new())),
                fetch: Some(Arc::new(|_: &PageQuery| Err(WebSearchError::PageStatus(404)))),
            },
        );
        let second_step = link("Settings", &asked, Ok(Vec::new()));
        let second = (
            second_step.0,
            Web {
                search: second_step.1.search,
                fetch: Some(Arc::new(|q: &PageQuery| Ok(WebPage { title: "T".into(), url: q.url.into(), content: "text".into(), truncated: false }))),
            },
        );
        let web = chain(vec![first, second]);
        let error = (web.fetch.as_ref().unwrap())(&PageQuery { url: "https://a.example/gone", query: None, max_chars: 100 }).unwrap_err();
        assert!(matches!(error, WebSearchError::PageStatus(404)), "{error}");
    }

    /// One link failing reports its own error untouched; two or more report
    /// every cause in the order tried.
    #[test]
    fn one_failure_is_its_own_and_many_name_each_link() {
        let asked = Arc::new(std::sync::Mutex::new(Vec::new()));
        let web = chain(vec![link("OpenCode", &asked, Err(WebSearchError::RateLimited))]);
        assert!(matches!((web.search)(&query()).unwrap_err(), WebSearchError::RateLimited));

        let asked = Arc::new(std::sync::Mutex::new(Vec::new()));
        let web = chain(vec![
            link("OpenCode", &asked, Err(WebSearchError::RateLimited)),
            link("DeepSeek", &asked, Err(WebSearchError::LimitReached("balance".into()))),
            link("Settings", &asked, Err(WebSearchError::Unavailable("timeout".into()))),
        ]);
        let error = (web.search)(&query()).unwrap_err();
        let message = error.to_string();
        assert!(
            message.starts_with("no service answered — OpenCode: the search service is rate-limiting"),
            "{message}"
        );
        assert!(message.contains("; DeepSeek: the search service's usage limit is reached (balance)"), "{message}");
        assert!(message.contains("; Settings: the search service is not answering: timeout"), "{message}");
        assert_eq!(*asked.lock().unwrap(), ["OpenCode", "DeepSeek", "Settings"]);
    }

    /// The reader comes only from the links that have one — OpenCode has none
    /// — and none at all means no reader.
    #[test]
    fn the_reader_is_the_first_link_that_has_one() {
        let asked = Arc::new(std::sync::Mutex::new(Vec::new()));
        let failing = link("DeepSeek", &asked, Err(WebSearchError::Unavailable("down".into())));
        let failing = (
            failing.0,
            Web {
                search: failing.1.search,
                fetch: Some(Arc::new(|_: &PageQuery| Err(WebSearchError::PageUnavailable("timeout".into())))),
            },
        );
        let settings = link("Settings", &asked, Ok(Vec::new()));
        let settings = (
            settings.0,
            Web {
                search: settings.1.search,
                fetch: Some(Arc::new(|q: &PageQuery| Ok(WebPage { title: "S".into(), url: q.url.into(), content: "text".into(), truncated: false }))),
            },
        );
        let opencode = link("OpenCode", &asked, Ok(Vec::new()));
        let web = chain(vec![opencode, failing, settings]);
        let page = (web.fetch.as_ref().unwrap())(&PageQuery { url: "https://a.example", query: None, max_chars: 100 }).unwrap();
        assert_eq!(page.title, "S", "OpenCode has no reader; DeepSeek's failed; Settings read it");

        let asked = Arc::new(std::sync::Mutex::new(Vec::new()));
        let web = chain(vec![link("OpenCode", &asked, Ok(Vec::new()))]);
        assert!(web.fetch.is_none(), "a search-only chain has no reader");
    }

    /// A reader that fails hands over — `NotReadable` and `PageUnavailable`
    /// alike — one reader's failure is its own error and two readers' failures
    /// name both, in the order tried.
    #[test]
    fn a_reader_that_fails_hands_over_and_two_failures_name_both() {
        let asked = Arc::new(std::sync::Mutex::new(Vec::new()));
        let web = chain(vec![
            reader("DeepSeek", &asked, Err(WebSearchError::NotReadable("no text".into()))),
            reader("Settings", &asked, Ok(())),
        ]);
        let page = (web.fetch.as_ref().unwrap())(&page_query()).unwrap();
        assert_eq!(page.title, "Settings");
        assert_eq!(*asked.lock().unwrap(), ["DeepSeek", "Settings"]);

        let asked = Arc::new(std::sync::Mutex::new(Vec::new()));
        let web = chain(vec![reader("DeepSeek", &asked, Err(WebSearchError::PageUnavailable("timeout".into())))]);
        let error = (web.fetch.as_ref().unwrap())(&page_query()).unwrap_err();
        assert!(matches!(error, WebSearchError::PageUnavailable(ref why) if why == "timeout"), "{error}");

        let asked = Arc::new(std::sync::Mutex::new(Vec::new()));
        let web = chain(vec![
            reader("DeepSeek", &asked, Err(WebSearchError::PageUnavailable("timeout".into()))),
            reader("Settings", &asked, Err(WebSearchError::NotReadable("no text".into()))),
        ]);
        let message = (web.fetch.as_ref().unwrap())(&page_query()).unwrap_err().to_string();
        assert!(message.starts_with("no service answered — DeepSeek: the page is not answering: timeout"), "{message}");
        assert!(message.ends_with("; Settings: the page has no text to read: no text"), "{message}");
        assert_eq!(*asked.lock().unwrap(), ["DeepSeek", "Settings"]);
    }

    /// A refusal and an unreadable answer pass on to the next link as much as
    /// a rate limit does.
    #[test]
    fn a_refused_or_unreadable_answer_falls_through() {
        for error in [WebSearchError::Refused("query too long".into()), WebSearchError::BadAnswer("not JSON".into()), WebSearchError::KeyRefused] {
            let asked = Arc::new(std::sync::Mutex::new(Vec::new()));
            let web = chain(vec![
                link("OpenCode", &asked, Err(error)),
                link("DeepSeek", &asked, Ok(vec![hit("https://ds.example")])),
            ]);
            assert_eq!((web.search)(&query()).unwrap(), [hit("https://ds.example")]);
            assert_eq!(*asked.lock().unwrap(), ["OpenCode", "DeepSeek"]);
        }
    }

    fn page_query() -> PageQuery<'static> {
        PageQuery { url: "https://a.example", query: None, max_chars: 100 }
    }

    /// A link with a page reader: `Ok(())` reads the page, an error refuses it.
    fn reader(name: &'static str, asked: &Arc<std::sync::Mutex<Vec<&'static str>>>, answer: Result<(), WebSearchError>) -> (WebStep, Web) {
        let step = match name {
            "OpenCode" => WebStep::Opencode,
            "DeepSeek" => WebStep::Deepseek,
            _ => WebStep::Settings,
        };
        let seen = Arc::clone(asked);
        let fetch: WebFetchFn = Arc::new(move |q: &PageQuery| {
            seen.lock().unwrap().push(name);
            match &answer {
                Ok(()) => Ok(WebPage { title: name.into(), url: q.url.into(), content: "text".into(), truncated: false }),
                Err(error) => Err(clone_error(error)),
            }
        });
        (step, Web { search: Arc::new(|_| Ok(Vec::new())), fetch: Some(fetch) })
    }
}

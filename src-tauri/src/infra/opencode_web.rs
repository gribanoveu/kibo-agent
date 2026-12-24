//! OpenCode's Console web search (opencode.ai/docs/console/websearch), as the
//! search `webSearch` falls back to on a chat through OpenCode Go
//! (`docs/89-web-search-chain.md`). The key is the OpenCode provider's; the
//! service only searches — it has no page reader.

use std::sync::Arc;
use std::time::Duration;

use secrecy::{ExposeSecret, SecretString};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::domain::provider_meter::OPENCODE_CONSOLE;
use crate::domain::web_search::{WebHit, WebQuery, WebSearchError, WebSearchFn};
use crate::infra::http_agent::{self, TlsError};

/// The Console API: `POST /console/api/websearch`, a bearer key in the header.
const SEARCH_PATH: &str = "/console/api/websearch";
/// A search answers in a second or two.
const SEARCH_TIMEOUT: Duration = Duration::from_secs(20);
/// Of an error body, what the model is shown.
const ERROR_CHARS: usize = 300;

pub fn search(key: SecretString, trusted_cert_pem: Option<&str>) -> Result<WebSearchFn, TlsError> {
    search_at(OPENCODE_CONSOLE.to_string(), key, trusted_cert_pem)
}

fn search_at(base: String, key: SecretString, trusted_cert_pem: Option<&str>) -> Result<WebSearchFn, TlsError> {
    let agent = http_agent::build_agent(trusted_cert_pem)?;
    Ok(Arc::new(move |query: &WebQuery| {
        // The API knows neither a result count nor a date range — a field it
        // does not know is a 400 — so the query alone goes, and the answer is
        // cut to what was asked here.
        // The API wants no whitespace around the query — a stray space is a 400.
        let text = post(&agent, &format!("{base}{SEARCH_PATH}"), &key, json!({ "query": query.query.trim() }))?;
        let mut hits = parse_hits(&text)?;
        hits.truncate(query.max_results as usize);
        Ok(hits)
    }))
}

fn post(agent: &ureq::Agent, url: &str, key: &SecretString, body: Value) -> Result<String, WebSearchError> {
    let mut response = agent
        .post(url)
        .header("Authorization", format!("Bearer {}", key.expose_secret()).as_str())
        .config()
        .timeout_global(Some(SEARCH_TIMEOUT))
        .build()
        .send_json(body)
        .map_err(|e| WebSearchError::Unavailable(e.to_string()))?;
    let status = response.status().as_u16();
    let text = response.body_mut().read_to_string().map_err(|e| WebSearchError::Unavailable(e.to_string()))?;
    match status {
        200..=299 => Ok(text),
        _ => Err(status_error(status, &text)),
    }
}

#[derive(Deserialize)]
struct Found {
    /// The docs say `title` and `content` may be absent; `Option` reads both
    /// an absent field and an explicit `null` as none.
    title: Option<String>,
    url: String,
    /// The page's passages for the query, up to 16 000 characters; the tool
    /// cuts it to a page's share.
    content: Option<String>,
}

fn parse_hits(text: &str) -> Result<Vec<WebHit>, WebSearchError> {
    #[derive(Deserialize)]
    struct Answer {
        results: Vec<Found>,
    }
    let answer: Answer = serde_json::from_str(text).map_err(|e| WebSearchError::BadAnswer(e.to_string()))?;
    Ok(answer
        .results
        .into_iter()
        .map(|f| WebHit { title: f.title.unwrap_or_default(), url: f.url, content: f.content.unwrap_or_default() })
        .collect())
}

/// What each status means (`opencode.ai/docs/console/websearch`): the model is
/// told what to do next, and where the user fixes it.
fn status_error(status: u16, body: &str) -> WebSearchError {
    let said = said(body);
    match status {
        401 => WebSearchError::Refused(format!(
            "OpenCode refused the API key ({said}) — tell the user to check the OpenCode provider's key in Settings → Models"
        )),
        403 => WebSearchError::Refused(format!(
            "OpenCode's key cannot search ({said}) — it needs the Models › Request permission; tell the user to give it Models only or Full access in OpenCode's Console"
        )),
        404 => WebSearchError::Refused(format!(
            "web search is turned off in this OpenCode workspace ({said}) — tell the user to turn it on in OpenCode's Console"
        )),
        429 => WebSearchError::RateLimited,
        400..=499 => WebSearchError::Refused(format!("{status}: {said}")),
        _ => WebSearchError::Unavailable(format!("{status}: {said}")),
    }
}

/// The body of a failed answer, cut — OpenCode's errors carry no common
/// envelope (`401` answers `{"_tag":"Unauthorized"}`).
fn said(body: &str) -> String {
    let text = body.trim();
    match text.char_indices().nth(ERROR_CHARS) {
        Some((cut, _)) => format!("{}…", &text[..cut]),
        None => text.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::web_search::TimeRange;
    use std::io::{Read, Write};
    use std::net::TcpListener;

    /// Answers one request with `status` and `body`, and hands back the request.
    fn serve(status: &str, body: &str) -> (String, std::thread::JoinHandle<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let answer = format!(
            "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        let handle = std::thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            let mut request = Vec::new();
            let mut buffer = [0u8; 8192];
            while let Ok(n @ 1..) = socket.read(&mut buffer) {
                request.extend_from_slice(&buffer[..n]);
                let text = String::from_utf8_lossy(&request);
                if let Some(end) = text.find("\r\n\r\n") {
                    let length = text[..end]
                        .lines()
                        .find_map(|l| l.to_lowercase().strip_prefix("content-length:").map(|v| v.trim().to_string()))
                        .and_then(|v| v.parse::<usize>().ok())
                        .unwrap_or(0);
                    if request.len() >= end + 4 + length {
                        break;
                    }
                }
            }
            socket.write_all(answer.as_bytes()).unwrap();
            String::from_utf8_lossy(&request).into_owned()
        });
        (format!("http://127.0.0.1:{port}"), handle)
    }

    fn body_of(request: &str) -> Value {
        let (_, body) = request.split_once("\r\n\r\n").expect("a head and a body");
        serde_json::from_str(body).expect("a JSON body")
    }

    fn search_on(base: String) -> WebSearchFn {
        search_at(base, SecretString::from("oc_sk_test"), None).unwrap()
    }

    #[test]
    fn a_search_asks_with_the_key_and_reads_the_results() {
        let (base, server) = serve(
            "200 OK",
            r#"{"providerID":"opencode","results":[
                {"url":"https://bun.sh/blog/bun-v1.3","title":"Bun v1.3","content":"Bun v1.3 adds ...","time":{"published":1760054400000}},
                {"url":"https://a.example/notes","content":"only passages"},
                {"url":"https://c.example/plain","title":"C"},
                {"url":"https://d.example/nulls","title":null,"content":null}]}"#,
        );
        let hits = search_on(base)(&WebQuery { query: "  bun release notes  ", max_results: 5, time_range: Some(TimeRange::Week) })
            .unwrap();
        let sent = server.join().unwrap();
        assert!(sent.starts_with("POST /console/api/websearch HTTP/1.1"), "{sent}");
        assert!(sent.to_lowercase().contains("authorization: bearer oc_sk_test"), "{sent}");
        // Neither the count nor the date range goes: the API refuses a field it does not know.
        assert_eq!(body_of(&sent), json!({ "query": "bun release notes" }));
        assert_eq!(
            hits,
            [
                WebHit { title: "Bun v1.3".into(), url: "https://bun.sh/blog/bun-v1.3".into(), content: "Bun v1.3 adds ...".into() },
                WebHit { title: "".into(), url: "https://a.example/notes".into(), content: "only passages".into() },
                WebHit { title: "C".into(), url: "https://c.example/plain".into(), content: "".into() },
                WebHit { title: "".into(), url: "https://d.example/nulls".into(), content: "".into() },
            ]
        );
    }

    #[test]
    fn the_answer_is_cut_to_the_results_asked() {
        let (base, server) = serve(
            "200 OK",
            r#"{"providerID":"opencode","results":[
                {"url":"https://a.example/1","content":"a"},
                {"url":"https://a.example/2","content":"b"},
                {"url":"https://a.example/3","content":"c"}]}"#,
        );
        let hits = search_on(base)(&WebQuery { query: "q", max_results: 2, time_range: None }).unwrap();
        server.join().unwrap();
        assert_eq!(hits.iter().map(|h| h.url.as_str()).collect::<Vec<_>>(), ["https://a.example/1", "https://a.example/2"]);
    }

    #[test]
    fn an_empty_answer_is_an_answer() {
        let (base, server) = serve("200 OK", r#"{"providerID":"opencode","results":[]}"#);
        let hits = search_on(base)(&WebQuery { query: "q", max_results: 5, time_range: None }).unwrap();
        server.join().unwrap();
        assert!(hits.is_empty());
    }

    #[test]
    fn an_answer_that_is_not_json_or_has_no_results_is_not_read() {
        assert!(matches!(parse_hits("not json"), Err(WebSearchError::BadAnswer(_))));
        assert!(matches!(parse_hits(r#"{"providerID":"opencode"}"#), Err(WebSearchError::BadAnswer(_))), "no results at all");
    }

    #[test]
    fn the_search_goes_to_the_console_api() {
        assert_eq!(format!("{OPENCODE_CONSOLE}{SEARCH_PATH}"), "https://opencode.ai/console/api/websearch");
    }

    #[test]
    fn a_long_error_body_is_cut() {
        let long = format!("{}{}", "x".repeat(ERROR_CHARS), "tail");
        let cut = said(&long);
        assert_eq!(cut.chars().count(), ERROR_CHARS + 1, "{cut}");
        assert!(cut.ends_with('…'), "{cut}");
        let wide = "é".repeat(ERROR_CHARS + 5);
        assert_eq!(said(&wide).chars().count(), ERROR_CHARS + 1, "a multibyte body is cut on a character");
        assert_eq!(said("  short  "), "short");
    }

    #[test]
    fn statuses_say_what_the_model_should_do() {
        assert!(matches!(status_error(401, r#"{"_tag":"Unauthorized"}"#), WebSearchError::Refused(m) if m.contains("Settings → Models") && m.contains("Unauthorized")));
        assert!(matches!(status_error(403, "forbidden"), WebSearchError::Refused(m) if m.contains("Models › Request")));
        assert!(matches!(status_error(404, "off"), WebSearchError::Refused(m) if m.contains("workspace")));
        assert!(matches!(status_error(400, "bad query"), WebSearchError::Refused(m) if m == "400: bad query"));
        assert!(matches!(status_error(429, ""), WebSearchError::RateLimited));
        assert!(matches!(status_error(503, ""), WebSearchError::Unavailable(_)));
    }

    #[test]
    fn a_refusal_reaches_the_caller_with_its_reason() {
        let (base, server) = serve("401 Unauthorized", r#"{"_tag":"Unauthorized"}"#);
        let error = search_on(base)(&WebQuery { query: "q", max_results: 1, time_range: None }).unwrap_err();
        server.join().unwrap();
        assert!(matches!(error, WebSearchError::Refused(ref m) if m.contains("OpenCode refused the API key")), "{error}");
    }
}

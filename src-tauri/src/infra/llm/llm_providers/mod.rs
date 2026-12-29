pub mod anthropic;
pub mod balance;
pub mod go_usage;
pub mod openai_compatible;

use std::io::{BufRead, BufReader};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::time::{Duration, Instant};

use secrecy::SecretString;
use serde_json::Value;

use crate::domain::llm::llm::{ChatRequest, ChatResponse, ChatStreamResult, LlmError, LlmModelInfo, LlmProvider, StreamEvent};
use crate::domain::ui::settings::{ProviderConfig, ProviderKind};
use crate::infra::http::http_agent;

/// The header a conversation's id goes on. OpenCode Go reads it to route a
/// conversation's requests together and to reuse the prompt cache one
/// conversation wrote, so it is sent whether or not anything asked for it.
pub(super) const SESSION_HEADER: &str = "x-opencode-session";

/// Adds the conversation's header to what a provider sends. A header the user
/// configured under that name wins over ours — it is theirs, and it is not sent
/// twice.
pub(super) fn with_session_header(
    mut headers: Vec<(String, String)>,
    configured: &std::collections::HashMap<String, String>,
    session: &str,
) -> Vec<(String, String)> {
    if !configured.keys().any(|name| name.eq_ignore_ascii_case(SESSION_HEADER)) {
        headers.push((SESSION_HEADER.to_string(), session.to_string()));
    }
    headers
}

/// The one place a configuration becomes a client. Callers work against the
/// trait afterwards, never against `OpenAiCompatibleProvider` directly — which
/// is what keeps a second protocol (Anthropic's own, say) to a branch here
/// rather than a change at every call site.
///
/// `session` is the chat the requests belong to. Every request carries its id
/// in [`SESSION_HEADER`]; one that belongs to no chat — a model list, a commit
/// message — gets an id of its own rather than none.
pub fn provider_for(
    config: &ProviderConfig,
    api_key: Option<SecretString>,
    session: Option<&str>,
) -> Result<Box<dyn LlmProvider>, LlmError> {
    let api_key = api_key.ok_or_else(|| {
        LlmError::Message(format!("no API key is stored for provider \"{}\"", config.id))
    })?;
    let session = session
        .map(str::to_string)
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    // A blank one, hand-written into the file, is the default rather than a
    // request to "".
    let models_url = config.models_url.clone().filter(|u| !u.trim().is_empty());
    let agent = http_agent::build_agent(config.trusted_cert_pem.as_deref())
        .map_err(|e| LlmError::Tls(e.0))?;
    let provider: Box<dyn LlmProvider> = match config.kind {
        ProviderKind::OpenAiCompatible => Box::new(openai_compatible::OpenAiCompatibleProvider::new(
            agent,
            config.base_url.clone(),
            api_key,
            config.request_headers.clone(),
            session,
            config.temperature,
            config.top_p,
            config.max_tokens,
            config.reasoning_effort.clone(),
            models_url.clone(),
        )),
        ProviderKind::Anthropic => Box::new(anthropic::AnthropicProvider::new(
            agent,
            config.base_url.clone(),
            api_key,
            config.request_headers.clone(),
            session,
            config.temperature,
            config.top_p,
            config.max_tokens,
            config.reasoning_effort.clone(),
            models_url.clone(),
        )),
    };
    Ok(if config.supports_images { provider } else { Box::new(WithoutImages(provider)) })
}

/// A provider not set to accept pictures. Each one is replaced by a line
/// saying it was left out, so a chat that has some — started on another
/// model — still goes on here. In front of both wires, which then never need
/// to know about the setting.
struct WithoutImages(Box<dyn LlmProvider>);

impl LlmProvider for WithoutImages {
    fn chat(&self, request: ChatRequest) -> Result<ChatResponse, LlmError> {
        self.0.chat(without_images(request))
    }

    fn chat_stream(
        &self,
        request: ChatRequest,
        on_event: &dyn Fn(StreamEvent),
        cancelled: &dyn Fn() -> bool,
    ) -> Result<ChatStreamResult, LlmError> {
        self.0.chat_stream(without_images(request), on_event, cancelled)
    }

    fn list_models(&self) -> Result<Vec<LlmModelInfo>, LlmError> {
        self.0.list_models()
    }
}

fn without_images(mut request: ChatRequest) -> ChatRequest {
    for message in request.messages.iter_mut().filter(|m| !m.images.is_empty()) {
        let mut lines: Vec<String> = message.images.drain(..).map(|image| image.omitted_note()).collect();
        lines.extend(message.content.take().filter(|t| !t.is_empty()));
        message.content = Some(lines.join("\n\n"));
    }
    request
}

/// How soon a stop is seen while the provider says nothing.
const CANCEL_POLL: Duration = Duration::from_millis(100);

/// How long a stream may go without a line before it is taken for dead — a
/// proxy or NAT that dropped the connection without a word sends no FIN, so
/// nothing else would ever end the wait. Anthropic's `ping` events and any
/// other line reset it, so a model thinking for long still gets through.
const STALL: Duration = Duration::from_secs(300);

/// Ends the reader thread a stall left blocked in `read`: headers past this,
/// or a body that took longer than any real answer. A deadline of ureq's,
/// not a silence timer — its body timeout counts from the start.
const READER_HEADERS_LIMIT: Duration = Duration::from_secs(360);
const READER_BODY_LIMIT: Duration = Duration::from_secs(3600);

/// A streamed answer's lines, sent and read on a thread of its own. A model
/// that thinks before its first byte, or a proxy that holds the headers, keeps
/// that thread blocked for as long as it likes — the caller waits on the
/// channel instead, and a stop lands within `CANCEL_POLL`. The thread left
/// behind hangs up at its next line, once nobody takes it, or at ureq's
/// deadlines.
pub(super) struct StreamLines {
    lines: Receiver<Result<String, LlmError>>,
    stall: Duration,
}

impl StreamLines {
    pub(super) fn send(post: ureq::RequestBuilder<ureq::typestate::WithBody>, body: Value) -> Self {
        let (lines, taken) = mpsc::channel();
        let post = post
            .config()
            .timeout_recv_response(Some(READER_HEADERS_LIMIT))
            .timeout_recv_body(Some(READER_BODY_LIMIT))
            .build();
        std::thread::spawn(move || {
            let response = post
                .send_json(&body)
                .map_err(|e| LlmError::Http(e.to_string()))
                .and_then(openai_compatible::ok_or_status_error);
            let response = match response {
                Ok(response) => response,
                Err(e) => {
                    let _ = lines.send(Err(e));
                    return;
                }
            };
            for line in BufReader::new(response.into_body().into_reader()).lines() {
                let line = line.map_err(|e| LlmError::Http(e.to_string()));
                let failed = line.is_err();
                if lines.send(line).is_err() || failed {
                    return;
                }
            }
        });
        Self { lines: taken, stall: STALL }
    }

    /// The next line; `None` at the end of the stream or once `cancelled`.
    /// `Unavailable` after `stall` without one — retried by the turn while
    /// nothing has reached the user yet, reported once something has.
    pub(super) fn next(&self, cancelled: &dyn Fn() -> bool) -> Result<Option<String>, LlmError> {
        let deadline = Instant::now() + self.stall;
        loop {
            if cancelled() {
                return Ok(None);
            }
            if Instant::now() >= deadline {
                return Err(LlmError::Unavailable {
                    retry_after_seconds: None,
                    message: format!("the provider sent nothing for {} s", self.stall.as_secs()),
                });
            }
            match self.lines.recv_timeout(CANCEL_POLL) {
                Ok(line) => return line.map(Some),
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => return Ok(None),
            }
        }
    }
}

/// A provider on this machine for tests: a thread that answers every request
/// with `body` as an event stream, on the port it returns. Here, beside the
/// providers, because it is network code (`data_policy`) — local only.
#[cfg(test)]
pub(crate) fn stub_server(body: String) -> u16 {
    use std::io::Write;
    let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("binds");
    let port = listener.local_addr().expect("addr").port();
    std::thread::spawn(move || {
        for socket in listener.incoming() {
            let Ok(mut socket) = socket else { return };
            read_request(&mut socket);
            let _ = socket.write_all(
                format!("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n{body}").as_bytes(),
            );
        }
    });
    port
}

/// `stub_server` that also hands back each request it read — for a test that
/// checks what a request carried when it was resolved by the app's own code,
/// not by a provider built by hand. Here, beside the providers, because it is
/// network code (`data_policy`) — local only.
#[cfg(test)]
pub(crate) fn capturing_server(body: String) -> (u16, std::sync::mpsc::Receiver<String>) {
    use std::io::Write;
    let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("binds");
    let port = listener.local_addr().expect("addr").port();
    let (sender, captured) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        for socket in listener.incoming() {
            let Ok(mut socket) = socket else { return };
            let request = read_request(&mut socket);
            if sender.send(request).is_err() {
                return;
            }
            let _ = socket.write_all(
                format!("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n{body}").as_bytes(),
            );
        }
    });
    (port, captured)
}

/// The whole request first: answering before the body is read breaks the
/// client's write of it. Handed back as text, since a test may ask what it
/// carried.
#[cfg(test)]
fn read_request(socket: &mut std::net::TcpStream) -> String {
    use std::io::Read;
    let mut request = Vec::new();
    let mut chunk = [0; 8192];
    while let Ok(n @ 1..) = socket.read(&mut chunk) {
        request.extend_from_slice(&chunk[..n]);
        let text = String::from_utf8_lossy(&request);
        let Some(end) = text.find("\r\n\r\n") else { continue };
        let length = text[..end]
            .lines()
            .find_map(|line| line.to_ascii_lowercase().strip_prefix("content-length:").map(|v| v.trim().parse().unwrap_or(0)))
            .unwrap_or(0);
        if request.len() >= end + 4 + length {
            break;
        }
    }
    String::from_utf8_lossy(&request).into_owned()
}

/// A provider for a live test: a thread that passes every request on to the
/// real one at `base_url`, adding `key` — which stays in this process's
/// memory, so a test that runs the app's own turn never writes the key into
/// the app's settings or credential store. Only a request that carries
/// `token` is passed on. Here, beside the providers, because it is network
/// code (`data_policy`) — local only.
#[cfg(test)]
pub(crate) fn forwarding_server(base_url: &str, key: &str, token: &str) -> u16 {
    use std::sync::Arc;
    let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("binds");
    let port = listener.local_addr().expect("addr").port();
    let (base_url, key, token): (Arc<str>, Arc<str>, Arc<str>) = (Arc::from(base_url.trim_end_matches('/')), Arc::from(key), Arc::from(token));
    std::thread::spawn(move || {
        for socket in listener.incoming() {
            let Ok(socket) = socket else { return };
            // The agent and its helper talk at the same time: every request
            // has a thread of its own.
            let (base_url, key, token) = (Arc::clone(&base_url), Arc::clone(&key), Arc::clone(&token));
            std::thread::spawn(move || {
                if let Err(e) = forward(socket, &base_url, &key, &token) {
                    eprintln!("the forwarding provider: {e}");
                }
            });
        }
    });
    port
}

/// One request and its answer, as the app's provider writes and reads them:
/// a line, headers, a body of `Content-Length` bytes; the answer goes back
/// piece by piece as it comes, until the connection is closed.
#[cfg(test)]
fn forward(mut socket: std::net::TcpStream, base_url: &str, key: &str, token: &str) -> std::io::Result<()> {
    use std::io::{Read, Write};
    let mut reader = BufReader::new(socket.try_clone()?);
    let mut line = String::new();
    reader.read_line(&mut line)?;
    let path = line.split_whitespace().nth(1).unwrap_or_default().to_string();
    let mut length = 0usize;
    let mut authorized = false;
    loop {
        line.clear();
        reader.read_line(&mut line)?;
        if line == "\r\n" || line.is_empty() {
            break;
        }
        if let Some((name, value)) = line.split_once(':') {
            match name.trim().to_ascii_lowercase().as_str() {
                "content-length" => length = value.trim().parse().unwrap_or_default(),
                "authorization" => authorized = value.trim() == format!("Bearer {token}"),
                _ => {}
            }
        }
    }
    let mut body = vec![0u8; length];
    reader.read_exact(&mut body)?;
    if !authorized {
        // Only the app of that test run, which holds the token, is passed on.
        return socket.write_all(b"HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
    }

    let agent = http_agent::build_agent(None).expect("agent");
    let url = format!("{base_url}{}", path.strip_prefix("/v1").unwrap_or(&path));
    let sent = agent
        .post(&url)
        .header("Authorization", format!("Bearer {key}").as_str())
        .header("Content-Type", "application/json")
        .send(&body[..]);
    let response = match sent {
        Ok(response) => response,
        Err(e) => {
            let said = e.to_string();
            write!(
                socket,
                "HTTP/1.1 502 Bad Gateway\r\nContent-Type: text/plain\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{said}",
                said.len()
            )?;
            return socket.flush();
        }
    };
    let status = response.status();
    let content_type = response.headers().get("content-type").and_then(|v| v.to_str().ok()).unwrap_or("application/json");
    write!(
        socket,
        "HTTP/1.1 {} {}\r\nContent-Type: {content_type}\r\nConnection: close\r\n\r\n",
        status.as_u16(),
        status.canonical_reason().unwrap_or("OK")
    )?;
    socket.flush()?;
    let mut upstream = response.into_body().into_reader();
    let mut piece = [0u8; 4096];
    loop {
        let read = upstream.read(&mut piece)?;
        if read == 0 {
            break;
        }
        socket.write_all(&piece[..read])?;
        socket.flush()?;
    }
    Ok(())
}

/// A stub server that answers once `gate` opens — or 30 s in, so a failing
/// test never strands the turn it holds — saying through `arrived` as each
/// request comes in. What a test keeps a turn mid-flight with. Each
/// connection gets its own thread: two held turns are both in flight, not
/// queued behind one socket.
#[cfg(test)]
pub(crate) fn gated_server(
    body: String,
    gate: std::sync::Arc<(std::sync::Mutex<bool>, std::sync::Condvar)>,
    arrived: std::sync::mpsc::Sender<()>,
) -> u16 {
    use std::io::Write;
    let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("binds");
    let port = listener.local_addr().expect("addr").port();
    std::thread::spawn(move || {
        for socket in listener.incoming() {
            let Ok(mut socket) = socket else { return };
            let arrived = arrived.clone();
            let gate = std::sync::Arc::clone(&gate);
            let body = body.clone();
            std::thread::spawn(move || {
                read_request(&mut socket);
                let _ = arrived.send(());
                // Past the cap the answer goes out anyway: a test that fails
                // before opening the gate must not hang the suite behind the
                // turn it holds.
                let (lock, cvar) = &*gate;
                let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
                let mut open = lock.lock().unwrap();
                while !*open {
                    let left = deadline.saturating_duration_since(std::time::Instant::now());
                    if left.is_zero() {
                        break;
                    }
                    open = cvar.wait_timeout(open, left).unwrap().0;
                }
                drop(open);
                let _ = socket
                    .write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n{body}").as_bytes());
            });
        }
    });
    port
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The provider has taken the request and says nothing yet — the Stop
    /// button still has to work.
    #[test]
    fn a_stop_lands_while_the_provider_is_still_silent() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("binds");
        let url = format!("http://127.0.0.1:{}", listener.local_addr().expect("addr").port());
        // Silent for 3 s, then gone: a wait that ignores the stop fails the
        // timing check below instead of hanging the run.
        std::thread::spawn(move || {
            let socket = listener.accept();
            std::thread::sleep(Duration::from_secs(3));
            drop(socket);
        });
        let post = http_agent::build_agent(None).expect("agent").post(url);
        let lines = StreamLines::send(post, serde_json::json!({}));

        let started = std::time::Instant::now();
        let stop_after = started + Duration::from_millis(200);
        let next = lines.next(&|| std::time::Instant::now() > stop_after);
        assert!(started.elapsed() < Duration::from_secs(2), "waited for the provider instead");
        assert_eq!(next.expect("a stop is not an error"), None);
    }

    /// A connection that went quiet without closing — a proxy that dropped
    /// it says nothing — ends the wait. Lines spaced closer than the stall
    /// keep it alive, so it is silence that counts, not the stream's length.
    #[test]
    fn a_stream_that_goes_silent_is_given_up_on() {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("binds");
        let url = format!("http://127.0.0.1:{}", listener.local_addr().expect("addr").port());
        std::thread::spawn(move || {
            let (mut socket, _) = listener.accept().expect("accepts");
            let _ = socket.read(&mut [0; 4096]);
            let _ = socket.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\n\r\n");
            for i in 0..4 {
                let _ = socket.write_all(format!("data: {i}\n").as_bytes());
                std::thread::sleep(Duration::from_millis(150));
            }
            // Open and silent, past the test's own timing check.
            std::thread::sleep(Duration::from_secs(5));
        });
        let post = http_agent::build_agent(None).expect("agent").post(url);
        let mut lines = StreamLines::send(post, serde_json::json!({}));
        lines.stall = Duration::from_millis(400);

        let started = Instant::now();
        for i in 0..4 {
            assert_eq!(lines.next(&|| false).expect("a line"), Some(format!("data: {i}")));
        }
        let err = lines.next(&|| false).expect_err("silence is an error");
        assert!(matches!(err, LlmError::Unavailable { retry_after_seconds: None, .. }), "{err:?}");
        assert!(started.elapsed() < Duration::from_secs(3), "waited for the provider instead");
    }

    fn config(trusted_cert_pem: Option<&str>) -> ProviderConfig {
        ProviderConfig {
            id: "local".to_string(),
            base_url: "https://example.internal/v1".to_string(),
            trusted_cert_pem: trusted_cert_pem.map(|s| s.to_string()),
            ..Default::default()
        }
    }

    /// The most common way a provider is "configured but broken", and the
    /// message has to say which of the two halves is missing.
    #[test]
    fn a_provider_without_a_key_says_so() {
        let Err(err) = provider_for(&config(None), None, None) else {
            panic!("expected an error");
        };
        assert!(err.to_string().contains("local"), "{err}");
    }

    #[test]
    fn a_damaged_trust_certificate_is_a_tls_error_not_a_key_error() {
        let Err(err) = provider_for(&config(Some("not a pem")), Some(SecretString::from("k")), None)
        else {
            panic!("expected an error")
        };
        assert!(matches!(err, LlmError::Tls(_)), "{err}");
    }

    /// Where the model list is asked for, as the request line shows it:
    /// `{base_url}/models` unless the provider names another — or names a
    /// blank one, which is the default too.
    #[test]
    fn the_model_list_is_asked_where_the_provider_says() {
        use crate::infra::llm::llm_providers::openai_compatible::tests::serve_capturing;
        let asked = |kind, models_url: Option<&str>| {
            let (url, server) = serve_capturing(r#"{"data":[]}"#.to_string());
            let config = ProviderConfig {
                id: "p".into(),
                kind,
                base_url: format!("{url}/anthropic/"),
                models_url: models_url.map(|u| u.replace("{url}", &url)),
                ..Default::default()
            };
            provider_for(&config, Some(SecretString::from("k")), None).expect("builds").list_models().expect("lists");
            let sent = server.join().expect("served");
            sent.lines().next().unwrap_or_default().to_string()
        };

        assert_eq!(asked(ProviderKind::OpenAiCompatible, None), "GET /anthropic/models HTTP/1.1");
        assert_eq!(asked(ProviderKind::OpenAiCompatible, Some("  ")), "GET /anthropic/models HTTP/1.1");
        assert_eq!(asked(ProviderKind::OpenAiCompatible, Some("{url}/models")), "GET /models HTTP/1.1");
        assert_eq!(asked(ProviderKind::Anthropic, None), "GET /anthropic/models?limit=1000 HTTP/1.1");
        assert_eq!(asked(ProviderKind::Anthropic, Some("{url}/models")), "GET /models?limit=1000 HTTP/1.1");
    }

    fn picture(width: u32) -> crate::domain::chat::image::ImagePart {
        use crate::domain::chat::image::{ImageMediaType, ImagePart};
        ImagePart { media_type: ImageMediaType::Png, data: "PIXELS".into(), width, height: 10 }
    }

    /// The setting decides what reaches the wire, for either protocol: the
    /// picture itself, or a line saying it was left out.
    #[test]
    fn a_provider_sends_pictures_only_when_set_to() {
        use crate::domain::llm::llm::{ChatRequest, LlmMessage};
        use crate::infra::llm::llm_providers::openai_compatible::tests::serve_capturing;
        let sent = |kind, supports_images, stream: bool| {
            let (url, server) = serve_capturing("{}".to_string());
            let config = ProviderConfig { id: "p".into(), kind, base_url: url, supports_images, ..Default::default() };
            let request = ChatRequest {
                messages: vec![LlmMessage::user_with_images("look", vec![picture(20)])],
                tools: vec![],
                model: "m".into(),
            };
            let provider = provider_for(&config, Some(SecretString::from("k")), None).expect("builds");
            if stream {
                let _ = provider.chat_stream(request, &|_| {}, &|| false);
            } else {
                let _ = provider.chat(request);
            }
            server.join().expect("served")
        };
        for (kind, stream) in [
            (ProviderKind::OpenAiCompatible, true),
            (ProviderKind::OpenAiCompatible, false),
            (ProviderKind::Anthropic, true),
        ] {
            let with = sent(kind, true, stream);
            assert!(with.contains("PIXELS") && !with.contains("omitted"), "{kind:?} on: {with}");
            let without = sent(kind, false, stream);
            assert!(!without.contains("PIXELS"), "{kind:?} off: {without}");
            assert!(without.contains("[image 20×10 omitted: this provider is not set to accept images]"), "{kind:?}");
        }
    }

    #[test]
    fn a_left_out_picture_becomes_a_line_before_the_words() {
        use crate::domain::llm::llm::{ChatRequest, LlmMessage};
        let request = ChatRequest {
            messages: vec![
                LlmMessage::user("no picture"),
                LlmMessage::user_with_images("and this?", vec![picture(1), picture(2)]),
                LlmMessage::user_with_images("", vec![picture(3)]),
            ],
            tools: vec![],
            model: "m".into(),
        };
        let messages = without_images(request).messages;
        assert_eq!(messages[0], LlmMessage::user("no picture"), "untouched");
        assert_eq!(
            messages[1],
            LlmMessage::user(
                "[image 1×10 omitted: this provider is not set to accept images]\n\n\
                 [image 2×10 omitted: this provider is not set to accept images]\n\nand this?"
            )
        );
        assert_eq!(messages[2], LlmMessage::user("[image 3×10 omitted: this provider is not set to accept images]"));
    }

    /// The session header comes from the chat, not from the provider's
    /// settings: either protocol sends the id it was given, another chat's
    /// provider sends another, and one built for no chat still sends an id of
    /// its own rather than none.
    #[test]
    fn the_session_header_is_the_chats_id_or_one_of_its_own() {
        use crate::domain::llm::llm::{ChatRequest, LlmMessage};
        use crate::infra::llm::llm_providers::openai_compatible::tests::serve_capturing;
        let sent = |kind, session: Option<&str>| {
            let (url, server) = serve_capturing("{}".to_string());
            let config = ProviderConfig { id: "p".into(), kind, base_url: url, ..Default::default() };
            let request = ChatRequest { messages: vec![LlmMessage::user("hi")], tools: vec![], model: "m".into() };
            let provider = provider_for(&config, Some(SecretString::from("k")), session).expect("builds");
            let _ = provider.chat(request);
            let sent = server.join().expect("served").to_lowercase();
            sent.split("\r\n")
                .find_map(|line| line.strip_prefix("x-opencode-session: ").map(str::to_string))
                .unwrap_or_else(|| panic!("no session header: {sent}"))
        };

        for kind in [ProviderKind::OpenAiCompatible, ProviderKind::Anthropic] {
            assert_eq!(sent(kind, Some("chat-1")), "chat-1", "{kind:?}");
            assert_ne!(sent(kind, Some("chat-1")), sent(kind, Some("chat-2")), "{kind:?}");
        }
        let own = sent(ProviderKind::OpenAiCompatible, None);
        assert!(!own.trim().is_empty(), "a request of no chat sends an empty id");
        assert_ne!(own, sent(ProviderKind::OpenAiCompatible, None), "an id of its own, not one shared");
    }

    #[test]
    fn the_public_trust_store_needs_no_certificate() {
        assert!(provider_for(&config(None), Some(SecretString::from("k")), None).is_ok());
    }
}

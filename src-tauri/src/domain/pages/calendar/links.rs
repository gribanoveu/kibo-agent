//! Only recognized conference destinations can make an event recordable.
use regex::Regex;
use std::sync::LazyLock;
use url::Url;

static CANDIDATE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i)(?:^|[\s<>"'(\[=])((?:https?://|[a-z0-9-]+\.ktalk\.ru\b)[^\s<>"'\])\\]*)"#)
        .expect("static meeting URL pattern")
});
static MEET_CODE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new("^[a-z]{3}-[a-z]{4}-[a-z]{3}$").expect("static Google Meet code"));

// Exchange can name a company-hosted room in an explicit online meeting field.
// Free text below needs a recognized service as well.
pub fn conference_field(raw: &str) -> Option<String> {
    let url = parse(raw.trim())?;
    (url.scheme() == "https").then(|| url.into())
}

fn parse(raw: &str) -> Option<Url> {
    if raw.len() > 4096 || raw.chars().any(char::is_control) {
        return None;
    }
    let url = Url::parse(raw).ok()?;
    if url.domain().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
    {
        return None;
    }
    Some(url)
}

fn destination(raw: &str) -> Option<String> {
    let mut url = if raw.contains("://") {
        parse(raw)?
    } else {
        parse(&format!("https://{raw}"))?
    };
    let host = url.domain()?;
    let path = url.path().trim_end_matches('/');
    let room = |prefix: &str| path.strip_prefix(prefix).is_some_and(|id| !id.is_empty());
    let ktalk = host.ends_with(".ktalk.ru");
    let known = match host {
        "teams.microsoft.com" | "teams.cloud.microsoft" => {
            room("/l/meetup-join/") || room("/meet/")
        }
        "teams.live.com" => room("/meet/"),
        "meet.google.com" => MEET_CODE.is_match(path.trim_start_matches('/')),
        "telemost.yandex.ru" | "telemost.yandex.com" => room("/j/"),
        h if h == "zoom.us" || h.ends_with(".zoom.us") => {
            room("/j/") || room("/my/") || room("/wc/join/")
        }
        h if h.ends_with(".webex.com") => {
            room("/meet/")
                || room("/j/")
                || room("/wc/")
                || url
                    .query_pairs()
                    .any(|(key, value)| key == "MTID" && !value.is_empty())
        }
        _ => ktalk,
    };
    if !known || (url.scheme() != "https" && !ktalk) {
        return None;
    }
    url.set_scheme("https").ok()?;
    Some(url.into())
}

// Titles also become recording names and can reach the model. Keep room
// tokens out of them, including when a link was pasted into the subject.
pub fn title(text: &str, room: Option<&str>) -> String {
    CANDIDATE
        .replace_all(text, |m: &regex::Captures<'_>| {
            if detect(&m[1]).is_none() && !room.is_some_and(|url| m[1].starts_with(url)) {
                return m[0].to_owned();
            }
            let start = m[0].len() - m[1].len();
            m[0][..start].to_owned()
        })
        .trim()
        .to_owned()
}

pub fn detect(text: &str) -> Option<String> {
    let normalized = text.replace(r"\/", "/").replace("&amp;", "&");
    CANDIDATE
        .captures_iter(&normalized)
        .find_map(|m| destination(m[1].trim_end_matches(['.', ',', ';', '!', '»'])))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rooms_in_html_or_plain_text_preserve_join_parameters() {
        assert_eq!(
            detect(r#"<a href="https:\/\/us02web.zoom.us\/j\/123?pwd=x&amp;a=1">Join</a>"#)
                .as_deref(),
            Some("https://us02web.zoom.us/j/123?pwd=x&a=1")
        );
        assert_eq!(
            detect("Room (Corp.ktalk.ru/team).").as_deref(),
            Some("https://corp.ktalk.ru/team")
        );
        for url in [
            "https://teams.microsoft.com/l/meetup-join/19%3aid/0?context=abc",
            "https://teams.live.com/meet/123",
            "https://corp.webex.com/meet/user",
            "https://meet.google.com/abc-defg-hij",
            "https://telemost.yandex.ru/j/123",
        ] {
            assert_eq!(detect(url).as_deref(), Some(url));
        }
    }

    #[test]
    fn enterprise_rooms_must_be_explicit_and_https() {
        let room = "https://meet.company.example/team?token=secret";
        assert!(detect(room).is_none());
        assert_eq!(conference_field(room).as_deref(), Some(room));
        assert!(conference_field("javascript:alert(1)").is_none());
        assert!(conference_field("http://meet.company.example/team").is_none());
        assert_eq!(title(&format!("Standup {room}"), Some(room)), "Standup");
    }

    #[test]
    fn unrelated_links_and_disguised_hosts_are_ignored() {
        for text in [
            "https://zoom.us/help",
            "https://evilzoom.us/j/123",
            "https://corp.ktalk.ru.evil.org/j/123",
            "https://zoom.us@evil.org/j/123",
            "file://zoom.us/j/123",
            "https://meet.google.com/",
            "https://example.org/help",
            "http://zoom.us/j/123",
        ] {
            assert!(detect(text).is_none(), "{text}");
        }
    }
}

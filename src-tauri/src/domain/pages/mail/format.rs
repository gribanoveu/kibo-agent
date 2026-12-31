//! The review screen and MIME writer use the same restricted Markdown renderer.
//! No author-supplied HTML or remote image is emitted as markup.
use super::MailError;
use html_escape::{encode_double_quoted_attribute, encode_text};
use pulldown_cmark::{Event, Parser, Tag, TagEnd};

pub struct Formatted {
    pub html: String,
    pub plain: String,
}

pub fn render(body: &str) -> Result<Formatted, MailError> {
    if body.len() > 1_048_576 || body.contains('\0') {
        return Err(MailError::InvalidDraft);
    }
    let mut html = String::new();
    let mut plain = String::new();
    let mut lists = Vec::new();
    let mut link = None;
    let mut depth = 0;
    for (index, event) in Parser::new(body).enumerate() {
        if index >= 18_000 || depth > 48 || html.len() > 1_048_576 {
            return Err(MailError::Formatting);
        }
        match event {
            Event::Start(tag) => {
                depth += 1;
                let element = match tag {
                    Tag::Strong => "<strong>",
                    Tag::Emphasis => "<em>",
                    Tag::Paragraph | Tag::Heading { .. } => "<p>",
                    Tag::CodeBlock(_) => "<pre><code>",
                    Tag::BlockQuote(_) => "<blockquote>",
                    Tag::HtmlBlock => "<pre>",
                    Tag::List(start) => {
                        lists.push(start.map(|_| 1usize));
                        if start.is_some() {
                            "<ol>"
                        } else {
                            "<ul>"
                        }
                    }
                    Tag::Item => {
                        if !plain.is_empty() && !plain.ends_with('\n') {
                            plain.push('\n');
                        }
                        plain.push_str(&"  ".repeat(lists.len().saturating_sub(1)));
                        if let Some(Some(n)) = lists.last_mut() {
                            plain.push_str(&format!("{n}. "));
                            *n += 1;
                        } else {
                            plain.push_str("- ");
                        }
                        "<li>"
                    }
                    Tag::Link { dest_url, .. } => {
                        let url = url::Url::parse(&dest_url).map_err(|_| MailError::Formatting)?;
                        if !matches!(url.scheme(), "https" | "http")
                            || url.host().is_none()
                            || !url.username().is_empty()
                            || url.password().is_some()
                        {
                            return Err(MailError::Formatting);
                        }
                        html.push_str("<a href=\"");
                        html.push_str(&encode_double_quoted_attribute(url.as_str()));
                        link = Some((url, plain.len()));
                        "\">"
                    }
                    _ => return Err(MailError::Formatting),
                };
                html.push_str(element);
            }
            Event::End(tag) => {
                depth -= 1;
                let element = match tag {
                    TagEnd::Strong => "</strong>",
                    TagEnd::Emphasis => "</em>",
                    TagEnd::Paragraph | TagEnd::Heading(_) => {
                        plain.push_str("\n\n");
                        "</p>"
                    }
                    TagEnd::CodeBlock => "</code></pre>",
                    TagEnd::BlockQuote(_) => "</blockquote>",
                    TagEnd::HtmlBlock => "</pre>",
                    TagEnd::List(ordered) => {
                        lists.pop();
                        if ordered {
                            "</ol>"
                        } else {
                            "</ul>"
                        }
                    }
                    TagEnd::Item => {
                        if !plain.ends_with('\n') {
                            plain.push('\n');
                        }
                        "</li>"
                    }
                    TagEnd::Link => {
                        let (url, start) = link.take().ok_or(MailError::Formatting)?;
                        if plain[start..].trim().is_empty() {
                            return Err(MailError::Formatting);
                        }
                        if &plain[start..] != url.as_str() {
                            plain.push_str(&format!(" ({url})"));
                        }
                        "</a>"
                    }
                    _ => return Err(MailError::Formatting),
                };
                html.push_str(element);
            }
            Event::Text(text) | Event::Html(text) | Event::InlineHtml(text) => {
                html.push_str(&encode_text(&text));
                plain.push_str(&text);
            }
            Event::Code(text) => {
                html.push_str(&format!("<code>{}</code>", encode_text(&text)));
                plain.push_str(&text);
            }
            Event::SoftBreak | Event::HardBreak => {
                html.push_str("<br>");
                plain.push('\n');
            }
            Event::Rule => {
                html.push_str("<hr>");
                plain.push_str("---\n");
            }
            _ => return Err(MailError::Formatting),
        }
    }
    if html.len() > 1_048_576 || (!body.trim().is_empty() && plain.trim().is_empty()) {
        return Err(MailError::Formatting);
    }
    Ok(Formatted { html, plain })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn restricts_markup_and_shows_destinations_in_plain_text() {
        let mail =
            render("**Отчёт**\n_готов_\n\n- [Файл](https://example.org/a?x=1&b=2)\n- <img src=x>")
                .unwrap();
        assert!(mail
            .html
            .contains("<strong>Отчёт</strong><br><em>готов</em>"));
        assert!(mail
            .html
            .contains("<ul><li><a href=\"https://example.org/a?x=1&amp;b=2\">"));
        assert!(!mail.html.contains("<img"));
        assert!(mail
            .plain
            .contains("- Файл (https://example.org/a?x=1&b=2)"));
        for bad in [
            "[go](javascript:alert)",
            "![pic](https://example.org)",
            "[go](file:///a)",
        ] {
            assert!(render(bad).is_err());
        }
    }
}

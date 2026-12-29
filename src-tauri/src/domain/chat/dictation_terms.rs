//! The hot words dictation biases toward (`docs/93-tinyasr-dictation.md`,
//! decision 9): dev terms the recognizer should spell, not guess. A text file
//! beside this module, compiled in — add a line, build, and the next dictation
//! knows the term. TD-0: without them «Kafka» came out «Кавка»; with them the
//! jargon phrase came back word for word.

use std::sync::LazyLock;

/// One term or phrase per line; `#` starts a comment. Compiled in, so editing
/// it takes a build.
const TERMS: &str = include_str!("dictation-terms.txt");

/// The terms, trimmed, comments and blanks dropped, duplicates removed, in
/// file order.
pub fn terms() -> &'static [String] {
    static PARSED: LazyLock<Vec<String>> = LazyLock::new(|| parse(TERMS));
    &PARSED
}

fn parse(text: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for line in text.lines() {
        let term = line.trim();
        if term.is_empty() || term.starts_with('#') {
            continue;
        }
        if !out.iter().any(|t| t == term) {
            out.push(term.to_string());
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn comments_blanks_and_duplicates_are_dropped() {
        assert_eq!(
            parse("# comment\n\n  Kafka \nKafka\npull request\n   # indented comment\n"),
            vec!["Kafka".to_string(), "pull request".to_string()]
        );
    }

    #[test]
    fn a_phrase_of_several_words_is_one_term() {
        assert_eq!(parse("pull request\n"), vec!["pull request".to_string()]);
    }

    #[test]
    fn the_builtin_list_has_the_terms_the_probe_needed() {
        let terms = terms();
        for want in ["Kubernetes", "Kafka", "GitHub", "pull request", "Jira", "Slack"] {
            assert!(terms.iter().any(|t| t == want), "missing {want}");
        }
    }
}

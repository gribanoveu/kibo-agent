//! The one rule the log rows share about their text: cut to a limit, by
//! characters (`~/.kibo/logs.db`, `domain::ui::app_log`).

/// Cut to `limit` characters — characters, not bytes: a message in Russian or
/// one with an emoji in it is not cut inside a symbol. Text at or under the
/// limit comes back as it is; what is over it loses its tail and is marked.
pub fn capped(text: String, limit: usize) -> String {
    if text.chars().count() <= limit {
        return text;
    }
    let mut cut: String = text.chars().take(limit).collect();
    cut.push('…');
    cut
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_at_or_under_the_limit_is_kept_whole() {
        assert_eq!(capped("boom".to_string(), 4), "boom");
        assert_eq!(capped("a".repeat(10), 10), "a".repeat(10));
    }

    /// Cut by characters: a Cyrillic message would be cut inside a letter by a
    /// byte slice, and an emoji would panic it.
    #[test]
    fn text_over_the_limit_loses_its_tail_and_is_marked() {
        let cut = capped("ё".repeat(12), 10);
        assert_eq!(cut.chars().count(), 11);
        assert!(cut.ends_with('…'));
        assert_eq!(cut.trim_end_matches('…').chars().filter(|c| *c == 'ё').count(), 10);
        assert_eq!(capped("😀".repeat(3), 2), "😀😀…");
    }
}

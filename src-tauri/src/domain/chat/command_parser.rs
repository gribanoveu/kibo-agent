//! Bash syntax shared by command preparation and risk assessment.
//! Keep error nodes: the risk walker still inspects recognizable subcommands
//! in incomplete input. A rewrite must instead reject the entire tree.
use tree_sitter::{Node, Parser, Tree};

pub(super) fn parse(source: &str) -> Option<Tree> {
    let mut parser = Parser::new();
    parser
        .set_language(&tree_sitter_bash::LANGUAGE.into())
        .ok()?;
    parser.parse(source, None)
}

/// The value of a word as the shell would pass it, or `None` when part of it
/// is only known at run time.
pub(super) fn literal(src: &str, node: Node) -> Option<String> {
    let text = &src[node.byte_range()];
    match node.kind() {
        "command_name" => node.named_child(0).and_then(|child| literal(src, child)),
        "word" | "number" => Some(unescape(text)),
        "raw_string" => Some(text.trim_matches('\'').to_string()),
        "string" => {
            let mut cursor = node.walk();
            let dynamic = node
                .named_children(&mut cursor)
                .any(|child| child.kind() != "string_content");
            (!dynamic).then(|| unescape(&text[1..text.len().saturating_sub(1).max(1)]))
        }
        "concatenation" => {
            let mut cursor = node.walk();
            let parts: Option<Vec<String>> = node
                .named_children(&mut cursor)
                .map(|child| literal(src, child))
                .collect();
            parts.map(|parts| parts.concat())
        }
        _ => None,
    }
}

fn unescape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars();
    while let Some(c) = chars.next() {
        if c == '\\' {
            if let Some(next) = chars.next() {
                out.push(next);
            }
        } else {
            out.push(c);
        }
    }
    out
}

/// A word the shell would expand: glob metacharacters or a brace alternation
/// (`{a,b}`) in an unquoted part, escapes skipped. Quoted, a glob is a
/// literal — a pattern the program reads, not files the shell picks.
pub(super) fn shell_expands(src: &str, node: Node) -> bool {
    let mut text = String::new();
    unquoted_text(src, node, &mut text);
    expands_word(&text)
}

/// The unquoted parts of a word, in order — braces and their commas may sit
/// in different parts, so they are read together. Quoted parts are literal.
fn unquoted_text(src: &str, node: Node, out: &mut String) {
    match node.kind() {
        "word" | "number" | "brace_expression" => out.push_str(&src[node.byte_range()]),
        "concatenation" => {
            let mut cursor = node.walk();
            for child in node.named_children(&mut cursor) {
                unquoted_text(src, child, out);
            }
        }
        _ => {}
    }
}

/// What the shell turns into more words than written: `*`, `?`, `[`, or a
/// comma inside braces. An escaped metacharacter is a literal.
fn expands_word(text: &str) -> bool {
    let mut chars = text.chars();
    let mut in_brace = false;
    while let Some(c) = chars.next() {
        match c {
            '\\' => {
                chars.next();
            }
            '*' | '?' | '[' => return true,
            '{' => in_brace = true,
            // A sequence range `{a..b}` expands with no comma in it.
            '.' if in_brace && chars.clone().next() == Some('.') => return true,
            ',' if in_brace => return true,
            '}' => in_brace = false,
            _ => {}
        }
    }
    false
}

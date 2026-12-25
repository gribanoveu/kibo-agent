//! Checking a tool call's arguments against its JSON Schema — one lenient
//! check for MCP servers and built-ins alike (`docs/69-tool-call-wrapper.md`,
//! CW-1).
//!
//! Not a JSON Schema implementation: the schemas servers send are sloppy in
//! both directions — stricter than the server accepts (`format` nobody
//! honours), stringified values the server itself tolerates (Claude Code's
//! issue #86933: an array of objects sent as JSON text, rejected by zod) —
//! and the call has to reach the server with what the model meant. So the
//! check understands the keywords that decide a call, skips anything it
//! cannot read, repairs the unambiguous spellings and refuses only where the
//! server would refuse too.
//!
//! Pure: schema and value in, the repaired value with a list of repairs —
//! one line each, for the note at the head of the result — or the list of
//! violations with paths that name the field (`filters.status: expected one
//! of open, closed`), which the caller puts beside the tool's schema.

use serde_json::{Map, Value};
use thiserror::Error;

use crate::domain::chat::flexible_args::{FALSY, NULLISH, TRUTHY};

/// How far a chain of `$ref`s and nested objects may go. A cyclic `$ref` —
/// pydantic and FastMCP produce those for recursive models — is skipped
/// rather than walked forever.
const MAX_DEPTH: usize = 32;

/// How many nodes one pass may visit. A schema comes from a server, so its
/// `anyOf` nesting is unbounded work — two branches per level, each tried
/// whole, is 2^n — while this check runs on the turn's own thread. Past the
/// budget the rest is unread, as a schema we cannot read is (cw-1 review).
const BUDGET: usize = 2000;

/// A value that passed: as the model sent it, or repaired where the schema
/// left no doubt.
#[derive(Debug)]
pub struct Checked {
    pub value: Value,
    /// One line per repair, in the order they were made. Empty when the call
    /// was already right — the common case, and the one that writes nothing.
    pub repairs: Vec<String>,
}

#[derive(Debug, Error)]
pub enum SchemaError {
    #[error("{}", render(&.0))]
    Invalid(Vec<Problem>),
}

#[derive(Debug)]
pub struct Problem {
    /// Where in the arguments: `filters.status`, `ids[2]`; `arguments` at the
    /// root.
    pub path: String,
    /// What the schema expected, or why the value cannot pass.
    pub message: String,
}

fn render(problems: &[Problem]) -> String {
    problems.iter().map(|p| format!("{}: {}", p.path, p.message)).collect::<Vec<_>>().join("; ")
}

/// The arguments of a call, checked against the tool's schema.
///
/// A schema that is not an object, a `$ref` to another document, an unknown
/// keyword, a chain deeper than [`MAX_DEPTH`] — each is skipped, and the call
/// goes on as it did before the check existed.
pub fn check(schema: &Value, value: Value) -> Result<Checked, SchemaError> {
    // A value that fits as the model sent it is never changed: repairs are
    // for what cannot pass otherwise. A branch may accept the string `"007"`
    // that a repair into an integer branch would turn into `7`.
    let mut state = State { root: schema, problems: Vec::new(), repairs: Vec::new(), budget: BUDGET };
    let mut as_sent = value.clone();
    state.walk(schema, &mut as_sent, "", 0, false, false);
    if state.problems.is_empty() {
        return Ok(Checked { value, repairs: Vec::new() });
    }
    state.problems.clear();
    state.budget = BUDGET;
    let mut value = value;
    state.walk(schema, &mut value, "", 0, true, false);
    if !state.problems.is_empty() {
        return Err(SchemaError::Invalid(state.problems));
    }
    Ok(Checked { value, repairs: state.repairs })
}

struct State<'a> {
    root: &'a Value,
    problems: Vec<Problem>,
    repairs: Vec<String>,
    budget: usize,
}

impl<'a> State<'a> {
    /// `optional` is a property the schema does not require: flexible_args
    /// reads it as "not set", so a nullish spelling or null there is that,
    /// not a type error (cw-1 review — built-in schemas write `Option` fields
    /// without `null`).
    fn walk(&mut self, schema: &'a Value, value: &mut Value, path: &str, depth: usize, repairing: bool, optional: bool) {
        if depth > MAX_DEPTH || self.budget == 0 {
            return;
        }
        self.budget -= 1;
        let Some(schema) = follow(schema, self.root) else { return };
        let Some(schema) = schema.as_object() else { return };

        // `anyOf`/`oneOf`: any branch that fits is enough (`oneOf` is not
        // checked for "exactly one" — the distinction matters to a server,
        // not to a call that already fits one branch). The first fitting
        // branch decides, and its repairs are the ones kept.
        if let Some(branches) = branches(schema) {
            // A branch that takes the value as the model sent it wins over
            // any repair — `anyOf: [integer, string]` takes `"007"` as a
            // string whatever else in the call needed mending. Only when no
            // branch fits as sent are repairs tried.
            let mut best: Option<((usize, usize), Vec<Problem>)> = None;
            let fitted = if let Some((trial, _)) = self.try_branches(branches, value, path, depth, false, optional, &mut best) {
                Some(trial)
            } else if repairing {
                self.try_branches(branches, value, path, depth, true, optional, &mut best).map(|(trial, repairs)| {
                    self.repairs.extend(repairs);
                    trial
                })
            } else {
                None
            };
            match fitted {
                Some(trial) => *value = trial,
                None => {
                    match best {
                        Some((_, problems)) => self.problems.extend(problems),
                        None => self.problem(path, "does not match any of the allowed forms"),
                    }
                    return;
                }
            }
            // A union is one condition beside the node's own keywords
            // (`type`, `properties`, `required`): the walk goes on.
        }

        if repairing {
            self.repair(schema, value, path, optional);
        }
        // A nullish spelling became null: for an optional property that is
        // "not set", and the type check does not apply to it.
        if value.is_null() && optional {
            return;
        }

        if let Some(wanted) = schema.get("const") {
            if !same_value(wanted, value) {
                self.problem(path, format!("expected {}", show(wanted)));
                return;
            }
        }
        if let Some(allowed) = schema.get("enum").and_then(Value::as_array) {
            if !allowed.iter().any(|a| same_value(a, value)) {
                self.problem(path, format!("expected one of {}", allowed.iter().map(literal).collect::<Vec<_>>().join(", ")));
                return;
            }
        }
        if let Some(kind) = schema.get("type") {
            if !type_matches(kind, value) {
                self.problem(path, format!("expected {}, got {}", type_words(kind), kind_of(value)));
                return;
            }
        }

        if let Value::Object(map) = value {
            if let Some(required) = schema.get("required").and_then(Value::as_array) {
                for key in required.iter().filter_map(Value::as_str) {
                    if !map.contains_key(key) {
                        self.problem(&child(path, key), "required");
                    }
                }
            }
            let properties = schema.get("properties").and_then(Value::as_object);
            if let Some(properties) = properties {
                for (key, property) in properties {
                    if let Some(inner) = map.get_mut(key) {
                        let optional = !schema
                            .get("required")
                            .and_then(Value::as_array)
                            .is_some_and(|required| required.iter().any(|r| r.as_str() == Some(key.as_str())));
                        self.walk(property, inner, &child(path, key), depth + 1, repairing, optional);
                    }
                }
            }
            // `patternProperties`, `allOf` and `unevaluatedProperties` add
            // fields this check does not read; a closed schema with one of
            // them would refuse what the server accepts, so the closure is
            // not applied there.
            let can_close = !schema.contains_key("patternProperties")
                && !schema.contains_key("allOf")
                && !schema.contains_key("unevaluatedProperties");
            let known = |key: &str| properties.is_some_and(|p| p.contains_key(key));
            if can_close {
                match schema.get("additionalProperties") {
                    Some(Value::Bool(false)) => {
                        for key in map.keys() {
                            if !known(key) {
                                self.problem(&child(path, key), "unexpected field");
                            }
                        }
                    }
                    Some(extra @ Value::Object(_)) => {
                        for (key, inner) in map.iter_mut() {
                            if !known(key) {
                                self.walk(extra, inner, &child(path, key), depth + 1, repairing, true);
                            }
                        }
                    }
                    _ => {}
                }
            }
        }
        if let Value::Array(items) = value {
            if let Some(item_schema @ Value::Object(_)) = schema.get("items") {
                for (i, item) in items.iter_mut().enumerate() {
                    self.walk(item_schema, item, &format!("{}[{i}]", shown(path)), depth + 1, repairing, false);
                }
            }
        }
    }

    fn problem(&mut self, path: &str, message: impl Into<String>) {
        self.problems.push(Problem { path: shown(path).to_string(), message: message.into() });
    }

    /// Tries each branch in order and returns the first that fits, with the
    /// value it fits and the repairs it needed. A branch that does not fit
    /// leaves its problems in `best` when they say more than what is there —
    /// the message the model reads comes from the most informative branch.
    fn try_branches(
        &mut self,
        branches: &'a [Value],
        value: &mut Value,
        path: &str,
        depth: usize,
        repairing: bool,
        optional: bool,
        best: &mut Option<((usize, usize), Vec<Problem>)>,
    ) -> Option<(Value, Vec<String>)> {
        for branch in branches {
            let mut trial = value.clone();
            let (problems, repairs) = (self.problems.len(), self.repairs.len());
            self.walk(branch, &mut trial, path, depth + 1, repairing, optional);
            let branch_problems = self.problems.split_off(problems);
            let branch_repairs = self.repairs.split_off(repairs);
            if branch_problems.is_empty() {
                return Some((trial, branch_repairs));
            }
            let says = informative(&branch_problems);
            if best.as_ref().is_none_or(|(more, problems)| says > *more || (says == *more && branch_problems.len() < problems.len())) {
                *best = Some((says, branch_problems));
            }
        }
        None
    }

    /// The unambiguous spellings, repaired in place: a number sent as a
    /// string where the schema names one non-null type, `"true"` and the
    /// spellings flexible_args already takes for a boolean, JSON text for an
    /// object or an array, an object or array as the text of a string
    /// field, and a text the schema lists in another case. Anything less
    /// certain — a type union, a string that is not whole JSON — is left for
    /// the type check to refuse.
    fn repair(&mut self, schema: &Map<String, Value>, value: &mut Value, path: &str, optional: bool) {
        // A text the schema lists in another case — `post` where the enum says
        // `POST` — is the spelling it lists: a list of values a field takes is
        // guidance about the values, not about typing, and a refusal there
        // costs the model a round for nothing. Two spellings of one name
        // ignoring case (`Low`, `low`) leave it alone: which was meant is a guess.
        if let Value::String(text) = &*value {
            if let Some(allowed) = schema.get("enum").and_then(Value::as_array) {
                let named: Vec<&str> =
                    allowed.iter().filter_map(Value::as_str).filter(|a| a.eq_ignore_ascii_case(text)).collect();
                if let [declared] = named[..] {
                    if declared != text.as_str() {
                        let declared = declared.to_string();
                        self.repairs.push(format!("{}: {} → {} (another case)", shown(path), quote(text), quote(&declared)));
                        *value = Value::String(declared);
                        return;
                    }
                }
            }
        }
        // The spellings of "not set" flexible_args reads for a built-in: a
        // call the app accepts today must not become an error once the check
        // stands in front of it (cw-2). Where the schema allows null, or the
        // property is one the schema does not require.
        // A value the schema takes as it is never becomes "not set": a text
        // field's `""` is a value even where the schema also allows null,
        // and a server reads `null` there as "leave it", not as `""`. Only
        // a field that cannot hold text reads a nullish spelling as unset
        // (`docs/69-tool-call-wrapper.md`, CW-2 review).
        if value.is_string() && single_type(schema) != Some("string") && (allows_null(schema) || optional) {
            let text = value.as_str().unwrap_or_default().to_string();
            if NULLISH.iter().any(|s| s.eq_ignore_ascii_case(text.trim())) {
                self.repairs.push(format!("{}: {} → null (sent as a string)", shown(path), quote(&text)));
                *value = Value::Null;
                return;
            }
        }
        let Some(kind) = single_type(schema) else { return };
        if kind == "boolean" {
            if let Some(n) = value.as_i64() {
                if n == 0 || n == 1 {
                    let flag = n == 1;
                    self.repairs.push(format!("{}: {} → {} (a number for a boolean)", shown(path), n, flag));
                    *value = Value::Bool(flag);
                    return;
                }
            }
        }
        // A structured value where the schema wants text is that text, as
        // flexible_args takes `{"age": 3}` for `"{ age: 3 }"`; numbers and
        // booleans for a text field stay mistakes.
        if kind == "string" && (value.is_object() || value.is_array()) {
            let text = value.to_string();
            self.repairs.push(format!("{}: {} → {} (a text field got its JSON text)", shown(path), kind_of(value), quote(&text)));
            *value = Value::String(text);
            return;
        }
        let Value::String(text) = value else { return };
        let trimmed = text.trim();
        let repaired = match kind {
            "integer" => match trimmed.parse::<i64>() {
                Ok(n) => Value::from(n),
                // `"12.0"` is unambiguously twelve, as flexible_args reads it.
                Err(_) => match trimmed.parse::<f64>() {
                    Ok(f) if f.is_finite() && f.fract() == 0.0 && f >= i64::MIN as f64 && f <= i64::MAX as f64 => Value::from(f as i64),
                    _ => return,
                },
            },
            "number" => match trimmed.parse::<f64>() {
                Ok(f) if f.is_finite() => Value::from(f),
                _ => return,
            },
            "boolean" => {
                let lower = trimmed.to_ascii_lowercase();
                if TRUTHY.contains(&lower.as_str()) {
                    Value::Bool(true)
                } else if FALSY.contains(&lower.as_str()) {
                    Value::Bool(false)
                } else {
                    return;
                }
            }
            "object" => match serde_json::from_str::<Value>(trimmed) {
                Ok(parsed @ Value::Object(_)) => parsed,
                _ => return,
            },
            "array" => match serde_json::from_str::<Value>(trimmed) {
                Ok(parsed @ Value::Array(_)) => parsed,
                // One string is a one-item list when the items are strings,
                // as opt_string_list reads `"fts": "read_source"`.
                _ if schema.get("items").and_then(|i| i.get("type")) == Some(&Value::from("string")) => {
                    Value::Array(vec![Value::String(text.clone())])
                }
                _ => return,
            },
            _ => return,
        };
        self.repairs.push(format!("{}: {} → {} (sent as a string)", shown(path), quote(text), short(&repaired)));
        *value = repaired;
    }
}

/// The schema a `$ref` points at, when the pointer stays inside this document
/// (`#/$defs/…`, `#/definitions/…`). Another document or a chain longer than
/// the limit — a cycle — is not ours to read: `None` skips the check there.
fn follow<'a>(mut schema: &'a Value, root: &'a Value) -> Option<&'a Value> {
    for _ in 0..MAX_DEPTH {
        let object = schema.as_object()?;
        let Some(Value::String(reference)) = object.get("$ref") else { return Some(schema) };
        let pointer = reference.strip_prefix('#')?;
        if !(pointer.starts_with("/$defs/") || pointer.starts_with("/definitions/")) {
            return None;
        }
        schema = root.pointer(pointer)?;
    }
    None
}

fn branches(schema: &Map<String, Value>) -> Option<&[Value]> {
    schema.get("anyOf").or_else(|| schema.get("oneOf"))?.as_array().map(Vec::as_slice)
}

/// How much a branch had to say about the value: whether any problem names
/// a field rather than the whole value, then how deeply the deepest one
/// sits. A bare `{"type": "null"}` names nothing and never wins over a
/// branch that reached `filters.status`.
fn informative(problems: &[Problem]) -> (usize, usize) {
    let named = problems.iter().any(|p| p.path != "arguments") as usize;
    let nesting = problems.iter().map(|p| p.path.matches(['.', '[']).count()).max().unwrap_or(0);
    (named, nesting)
}

/// The one type the schema names, counting "nullable" that zod and pydantic
/// write as a type array: `["integer", "null"]` is an integer. Two real types
/// is a union — a repair into either would be a guess.
fn single_type<'a>(schema: &'a Map<String, Value>) -> Option<&'a str> {
    match schema.get("type")? {
        Value::String(one) => Some(one),
        Value::Array(types) => {
            let named: Vec<&str> = types.iter().filter_map(Value::as_str).filter(|t| *t != "null").collect();
            (named.len() == 1).then(|| named[0])
        }
        _ => None,
    }
}

fn type_matches(kind: &Value, value: &Value) -> bool {
    match kind {
        Value::String(one) => one_type_matches(one, value),
        Value::Array(types) => types.iter().any(|t| t.as_str().is_none_or(|t| one_type_matches(t, value))),
        // A type that cannot be read constrains nothing.
        _ => true,
    }
}

fn one_type_matches(one: &str, value: &Value) -> bool {
    match one {
        "object" => value.is_object(),
        "array" => value.is_array(),
        "string" => value.is_string(),
        "boolean" => value.is_boolean(),
        "number" => value.is_number(),
        "null" => value.is_null(),
        // JSON Schema's integer is a number with no fractional part, however
        // it was written: `7` and `7.0`.
        "integer" => match value {
            Value::Number(n) => n.is_i64() || n.is_u64() || n.as_f64().is_some_and(|f| f.fract() == 0.0),
            _ => false,
        },
        // An unknown type name is not ours to refuse.
        _ => true,
    }
}

fn type_words(kind: &Value) -> String {
    match kind {
        Value::String(one) => one_word(one).to_string(),
        Value::Array(types) => types.iter().filter_map(Value::as_str).map(one_word).collect::<Vec<_>>().join(" or "),
        _ => "a value".to_string(),
    }
}

/// A type name as a message says it: "an object", not "object".
fn one_word(one: &str) -> &'static str {
    match one {
        "object" => "an object",
        "array" => "an array",
        "string" => "a string",
        "boolean" => "a boolean",
        "number" => "a number",
        "integer" => "a whole number",
        "null" => "null",
        _ => "a value",
    }
}

/// Whether the schema's own type lets null through — the type array zod and
/// pydantic write for a nullable field.
fn allows_null(schema: &Map<String, Value>) -> bool {
    match schema.get("type") {
        Some(Value::String(one)) => one == "null",
        Some(Value::Array(types)) => types.iter().any(|t| t.as_str() == Some("null")),
        _ => false,
    }
}

/// Numbers compare by value: `5.0` — written that way, or repaired from
/// `"5"` — is the `5` an enum names.
fn same_value(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => x.as_f64() == y.as_f64(),
        _ => a == b,
    }
}

/// The JSON kind, worded for a model rather than for a Rust reader.
fn kind_of(value: &Value) -> &'static str {
    match value {
        Value::Null => "null",
        Value::Bool(_) => "a boolean",
        Value::Number(_) => "a number",
        Value::String(_) => "a string",
        Value::Array(_) => "an array",
        Value::Object(_) => "an object",
    }
}

/// A value as the message shows it: short, and readable next to its path.
fn show(value: &Value) -> String {
    match value {
        Value::String(s) => quote(s),
        other => short(other),
    }
}

/// An allowed value as a list names it: a string bare, as the plan's own
/// wording has it (`expected one of open, closed`).
fn literal(value: &Value) -> String {
    match value {
        Value::String(s) => s.to_string(),
        other => short(other),
    }
}

fn short(value: &Value) -> String {
    let rendered = value.to_string();
    if rendered.chars().count() <= 60 {
        rendered
    } else if value.is_object() || value.is_array() {
        format!("{} ({} characters)", kind_of(value), rendered.chars().count())
    } else {
        rendered.chars().take(60).collect::<String>() + "…"
    }
}

fn quote(text: &str) -> String {
    let cut: String = text.chars().take(40).collect();
    let shown = if cut.chars().count() < text.chars().count() {
        format!("{cut}…")
    } else {
        cut
    };
    // Escaped, not merely wrapped: a JSON string in the text would otherwise
    // end the quotation early.
    serde_json::to_string(&shown).unwrap_or_else(|_| format!("\"{shown}\""))
}

fn child(path: &str, key: &str) -> String {
    if path.is_empty() {
        key.to_string()
    } else {
        format!("{path}.{key}")
    }
}

fn shown(path: &str) -> &str {
    if path.is_empty() {
        "arguments"
    } else {
        path
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// As a popular server sends it: GitHub's issue tool, generated from the
    /// OpenAPI description, with the fields closed.
    const GITHUB: &str = include_str!("tool_schema/fixtures/github-get-issue.json");
    /// FastMCP: a nested model in `$defs`, reached through `anyOf` and a `$ref`.
    const FASTMCP: &str = include_str!("tool_schema/fixtures/fastmcp-search.json");
    /// zod: nullable written as a type array, an enum, an array of strings.
    const ZOD: &str = include_str!("tool_schema/fixtures/zod-create-event.json");
    /// context7: two required strings.
    const CONTEXT7: &str = include_str!("tool_schema/fixtures/context7-resolve-library-id.json");

    fn fixture(text: &str) -> Value {
        serde_json::from_str(text).unwrap()
    }

    fn problems(schema: &Value, value: Value) -> Vec<Problem> {
        match check(schema, value) {
            Ok(checked) => panic!("accepted: {:?}", checked.value),
            Err(SchemaError::Invalid(problems)) => problems,
        }
    }

    #[test]
    fn a_correct_call_passes_unchanged() {
        let call = json!({ "owner": "octo", "repo": "hello", "issue_number": 7 });
        let checked = check(&fixture(GITHUB), call.clone()).unwrap();
        assert_eq!(checked.value, call);
        assert!(checked.repairs.is_empty());

        let checked = check(&fixture(CONTEXT7), json!({ "libraryName": "react", "query": "hooks" })).unwrap();
        assert!(checked.repairs.is_empty());
    }

    #[test]
    fn a_quoted_integer_is_repaired_when_the_schema_names_one_type() {
        let checked = check(&fixture(GITHUB), json!({ "owner": "o", "repo": "r", "issue_number": "7" })).unwrap();
        assert_eq!(checked.value["issue_number"], json!(7));
        assert_eq!(checked.repairs.len(), 1);
        assert!(checked.repairs[0].contains("issue_number"), "{:?}", checked.repairs);
        assert!(checked.repairs[0].contains('7'), "{:?}", checked.repairs);

        // `12.0` is unambiguously twelve, as flexible_args reads it.
        let checked = check(&fixture(GITHUB), json!({ "owner": "o", "repo": "r", "issue_number": "12.0" })).unwrap();
        assert_eq!(checked.value["issue_number"], json!(12));

        // A real fraction is a mistake about the parameter, not a spelling:
        // rounding it would quietly answer a different question.
        assert!(check(&fixture(GITHUB), json!({ "owner": "o", "repo": "r", "issue_number": "12.5" })).is_err());
        assert!(check(&fixture(GITHUB), json!({ "owner": "o", "repo": "r", "issue_number": "seven" })).is_err());

        // Spaces around a number are a spelling, not a mistake.
        let checked = check(&fixture(GITHUB), json!({ "owner": "o", "repo": "r", "issue_number": " 12 " })).unwrap();
        assert_eq!(checked.value["issue_number"], json!(12));
    }

    /// The two spellings the plan names, and those `flexible_args` already
    /// takes for a built-in — a call the app accepts today must not become an
    /// error once the check stands in front of it.
    #[test]
    fn a_boolean_takes_the_spellings_flexible_args_takes() {
        let schema = json!({ "type": "object", "properties": { "draft": { "type": "boolean" } } });
        for (sent, want) in [
            (json!("true"), json!(true)),
            (json!("TRUE"), json!(true)),
            (json!("false"), json!(false)),
            (json!("yes"), json!(true)),
            (json!("no"), json!(false)),
            (json!("1"), json!(true)),
            (json!("0"), json!(false)),
            (json!(1), json!(true)),
            (json!(0), json!(false)),
        ] {
            assert_eq!(check(&schema, json!({ "draft": sent.clone() })).unwrap().value["draft"], want, "{sent}");
        }
        assert!(check(&schema, json!({ "draft": "maybe" })).is_err());
        assert!(check(&schema, json!({ "draft": 2 })).is_err());
    }

    /// The nullish spellings mean "not set" where the schema allows null, as
    /// `flexible_args` reads them for a built-in; a structured value where the
    /// schema wants text is that text.
    #[test]
    fn the_nullish_and_text_spellings_flexible_args_takes() {
        let nullable = json!({ "type": "object", "properties": { "startLine": { "type": ["integer", "null"] } } });
        for sent in ["", "null", "none", "undefined", " NONE "] {
            let checked = check(&nullable, json!({ "startLine": sent })).unwrap();
            assert!(checked.value["startLine"].is_null(), "{sent}");
        }

        let text = json!({ "type": "object", "properties": { "body": { "type": ["string", "null"] } } });
        let checked = check(&text, json!({ "body": { "age": 3 } })).unwrap();
        assert_eq!(checked.value["body"], json!("{\"age\":3}"));
        // A number is not a text field's value: that stays a mistake.
        assert!(check(&text, json!({ "body": 3 })).is_err());
    }

    /// `5.0` and the `5` a repaired `"5"` becomes are the number the enum
    /// names: comparing serde_json values by representation would refuse it.
    #[test]
    fn a_number_enum_compares_by_value() {
        let schema = json!({ "type": "object", "properties": { "n": { "type": "number", "enum": [5] } } });
        assert!(check(&schema, json!({ "n": 5.0 })).is_ok());
        let checked = check(&schema, json!({ "n": "5" })).unwrap();
        assert!(checked.value["n"].is_number());

        let konst = json!({ "type": "object", "properties": { "n": { "const": 7 } } });
        assert!(check(&konst, json!({ "n": 7.0 })).is_ok());
    }

    /// A union is one condition beside the node's own keywords: `required`
    /// and `properties` of the same node still apply.
    #[test]
    fn a_union_does_not_switch_off_its_siblings() {
        let schema = json!({
            "type": "object",
            "properties": { "a": { "type": "integer" } },
            "required": ["a"],
            "anyOf": [{ "required": ["b"] }, { "required": ["c"] }]
        });
        let found = problems(&schema, json!({ "b": 1 }));
        assert_eq!(found.iter().map(|p| p.path.as_str()).collect::<Vec<_>>(), ["a"]);

        let checked = check(&schema, json!({ "a": "5", "b": 1 })).unwrap();
        assert_eq!(checked.value["a"], json!(5));
    }

    /// A union is a guess: the model may have meant either, so nothing is
    /// changed and the value stands as sent.
    #[test]
    fn a_type_union_is_never_repaired() {
        let schema = json!({ "type": "object", "properties": { "id": { "type": ["integer", "string"] } } });
        let checked = check(&schema, json!({ "id": "7" })).unwrap();
        assert_eq!(checked.value["id"], json!("7"));
        assert!(checked.repairs.is_empty());
    }

    /// Claude Code's issue #86933: an array of objects arrives as JSON text,
    /// and a strict server rejects it with -32602.
    #[test]
    fn json_text_becomes_the_object_or_array_it_describes() {
        let checked = check(&fixture(ZOD), json!({ "title": "t", "start": "s", "attendees": "[\"a\", \"b\"]" })).unwrap();
        assert_eq!(checked.value["attendees"], json!(["a", "b"]));

        let schema = json!({ "type": "object", "properties": { "filter": { "type": "object" } } });
        let checked = check(&schema, json!({ "filter": "{\"age\": 3}" })).unwrap();
        assert_eq!(checked.value["filter"], json!({ "age": 3 }));
        assert_eq!(checked.repairs.len(), 1);
    }

    #[test]
    fn a_string_that_is_not_json_stays_a_type_error() {
        // An object field: text that is not JSON is not the object.
        let schema = json!({ "type": "object", "properties": { "filter": { "type": "object" } } });
        let found = problems(&schema, json!({ "filter": "{not json" }));
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].path, "filter");
        assert!(found[0].message.contains("an object"), "{}", found[0].message);

        // An array of strings: any string is a one-item list, as
        // opt_string_list reads it — even one that only looks like JSON.
        let attendees = check(&fixture(ZOD), json!({ "title": "t", "start": "s", "attendees": "[not json" })).unwrap();
        assert_eq!(attendees.value["attendees"], json!(["[not json"]));
    }

    #[test]
    fn a_missing_required_field_is_named() {
        let found = problems(&fixture(GITHUB), json!({ "owner": "o", "issue_number": 7 }));
        assert_eq!(found.iter().map(|p| p.path.as_str()).collect::<Vec<_>>(), ["repo"]);
        assert_eq!(found[0].message, "required");
    }

    #[test]
    fn additional_properties_false_makes_an_unknown_field_an_error() {
        let found = problems(&fixture(GITHUB), json!({ "owner": "o", "repo": "r", "issue_number": 7, "labels": [] }));
        assert_eq!(found[0].path, "labels");
        assert!(found[0].message.contains("unexpected"), "{}", found[0].message);
    }

    #[test]
    fn an_enum_lists_what_it_accepts() {
        let found = problems(&fixture(FASTMCP), json!({ "query": "q", "filters": { "status": "bogus" } }));
        assert_eq!(found[0].path, "filters.status");
        assert_eq!(found[0].message, "expected one of open, closed, all");
    }

    /// A text the schema lists in another case is repaired to the spelling it
    /// lists — `post` is `POST` — with the repair said to the model. Two
    /// spellings of one name ignoring case leave it to the check: which was
    /// meant is a guess.
    #[test]
    fn an_enum_takes_another_case_and_keeps_its_own_spelling() {
        let schema = json!({
            "type": "object",
            "properties": { "method": { "type": "string", "enum": ["GET", "POST"] } }
        });
        let checked = check(&schema, json!({ "method": "post" })).unwrap();
        assert_eq!(checked.value["method"], json!("POST"));
        assert_eq!(checked.repairs.len(), 1, "{:?}", checked.repairs);
        assert!(checked.repairs[0].contains("another case"), "{:?}", checked.repairs);
        // The spelling the list has is taken as it is: nothing to repair.
        assert!(check(&schema, json!({ "method": "POST" })).unwrap().repairs.is_empty());

        let ambiguous = json!({
            "type": "object",
            "properties": { "x": { "type": "string", "enum": ["Low", "low"] } }
        });
        assert!(check(&ambiguous, json!({ "x": "LOW" })).is_err());
    }

    /// FastMCP reaches the nested model through `anyOf` + `$ref`; a valid
    /// value must walk that path, and an invalid one must be refused inside
    /// the referenced model.
    #[test]
    fn a_local_ref_is_followed_and_checked() {
        let checked = check(&fixture(FASTMCP), json!({ "query": "q", "filters": { "status": "open" } })).unwrap();
        assert_eq!(checked.value["filters"]["status"], json!("open"));

        let found = problems(&fixture(FASTMCP), json!({ "query": "q", "filters": { "status": "open", "unexpected": 1 } }));
        assert_eq!(found[0].path, "filters.unexpected", "{found:?}");
    }

    /// A `$ref` to another document is not ours to read: the value passes.
    #[test]
    fn an_external_ref_is_skipped() {
        let schema = json!({
            "type": "object",
            "properties": { "x": { "$ref": "https://example.com/schema.json#/x" } }
        });
        assert!(check(&schema, json!({ "x": 42 })).is_ok());
    }

    /// pydantic and FastMCP produce recursive models; the check must stop,
    /// not hang.
    #[test]
    fn a_ref_cycle_does_not_hang() {
        let schema = json!({
            "$defs": {
                "a": { "$ref": "#/$defs/b" },
                "b": { "$ref": "#/$defs/a" }
            },
            "type": "object",
            "properties": { "x": { "$ref": "#/$defs/a" } }
        });
        assert!(check(&schema, json!({ "x": 1 })).is_ok());
    }

    #[test]
    fn a_path_points_at_an_array_element() {
        let found = problems(&fixture(FASTMCP), json!({ "query": "q", "filters": { "labels": ["a", 3] } }));
        assert_eq!(found[0].path, "filters.labels[1]");
        assert!(found[0].message.contains("a string"), "{}", found[0].message);
    }

    /// A keyword nobody honours (`format`, `pattern`, …) is skipped, and an
    /// unknown keyword in one `anyOf` branch does not stop another from
    /// fitting.
    #[test]
    fn an_unknown_keyword_does_not_interfere() {
        let schema = json!({
            "type": "object",
            "properties": {
                "when": { "anyOf": [{ "type": "string", "format": "date-time" }, { "type": "null" }] }
            }
        });
        assert!(check(&schema, json!({ "when": "2026-12-03" })).is_ok());
        assert!(check(&schema, json!({ "when": null })).is_ok());
        assert!(check(&schema, json!({ "when": 3 })).is_err());
    }

    #[test]
    fn nullable_accepts_null_and_a_value() {
        let checked = check(&fixture(ZOD), json!({ "title": "t", "start": "s", "end": null })).unwrap();
        assert!(checked.value["end"].is_null());
        let checked = check(&fixture(ZOD), json!({ "title": "t", "start": "s", "end": "e" })).unwrap();
        assert_eq!(checked.value["end"], json!("e"));
    }

    #[test]
    fn const_and_one_of() {
        let schema = json!({ "type": "object", "properties": { "kind": { "const": "note" } } });
        assert!(check(&schema, json!({ "kind": "note" })).is_ok());
        assert_eq!(problems(&schema, json!({ "kind": "task" }))[0].path, "kind");

        let one_of = json!({ "oneOf": [{ "type": "string" }, { "type": "integer" }] });
        assert!(check(&one_of, json!(5)).is_ok());
        assert!(check(&one_of, json!("5")).is_ok());
        assert!(check(&one_of, json!(true)).is_err());
    }

    /// A schema that cannot be read constrains nothing: the call goes on.
    #[test]
    fn an_unreadable_schema_is_skipped() {
        for schema in [json!(true), json!({}), json!(42), json!("string")] {
            assert!(check(&schema, json!({ "anything": 1 })).is_ok(), "{schema}");
        }
    }

    #[test]
    fn the_root_problem_is_called_arguments() {
        let schema = json!({ "type": "object" });
        let found = problems(&schema, json!([1, 2]));
        assert_eq!(found[0].path, "arguments");
        assert!(found[0].message.contains("an object"), "{}", found[0].message);
    }

    /// A value that fits some branch as sent is never changed: a repair into
    /// an integer branch would turn `"007"` into `7` and `"1e5"` into
    /// `100000` — values the model never wrote.
    #[test]
    fn a_value_that_fits_a_branch_as_sent_is_not_repaired() {
        let schema = json!({ "anyOf": [{ "type": "integer" }, { "type": "string" }] });
        for sent in ["007", "1e5"] {
            let checked = check(&schema, json!(sent)).unwrap();
            assert_eq!(checked.value, json!(sent));
            assert!(checked.repairs.is_empty(), "{sent}: {:?}", checked.repairs);
        }
        // With no branch fitting as sent, a repair is the way through.
        let only_repair = json!({ "anyOf": [{ "type": "integer" }, { "type": "object" }] });
        let checked = check(&only_repair, json!("5")).unwrap();
        assert_eq!(checked.value, json!(5));
        assert_eq!(checked.repairs.len(), 1);
    }

    /// A branch that only checks the top-level type says less than one that
    /// reached a field, however many problems each reports.
    #[test]
    fn the_branch_that_says_more_wins_over_a_bare_null() {
        let found = problems(&fixture(FASTMCP), json!({ "query": "q", "filters": { "status": "bogus", "nope": 1 } }));
        assert!(found.iter().any(|p| p.path == "filters.status"), "{found:?}");
        assert!(found.iter().any(|p| p.path == "filters.nope"), "{found:?}");
        assert!(found.iter().all(|p| p.path != "filters"), "{found:?}");
    }

    /// `patternProperties` and `allOf` add fields this check does not read: a
    /// closed schema with one of them must not refuse what the server accepts.
    #[test]
    fn additional_properties_false_is_skipped_where_more_fields_can_come() {
        let pattern = json!({
            "type": "object",
            "properties": { "a": { "type": "integer" } },
            "patternProperties": { "^x-": { "type": "string" } },
            "additionalProperties": false
        });
        assert!(check(&pattern, json!({ "a": 1, "x-trace": "abc" })).is_ok());

        let composed = json!({
            "type": "object",
            "properties": { "a": { "type": "integer" } },
            "allOf": [{ "properties": { "b": { "type": "integer" } } }],
            "additionalProperties": false
        });
        assert!(check(&composed, json!({ "a": 1, "b": 2 })).is_ok());
    }

    #[test]
    fn a_root_array_element_names_the_arguments() {
        let schema = json!({ "type": "array", "items": { "type": "string" } });
        let found = problems(&schema, json!([1]));
        assert_eq!(found[0].path, "arguments[0]");
    }

    /// The note is read by the model, so a quoted string inside the repaired
    /// text must not end the quotation early.
    #[test]
    fn the_note_escapes_quotes_in_the_original_text() {
        let schema = json!({ "type": "object", "properties": { "filter": { "type": "object" } } });
        let checked = check(&schema, json!({ "filter": "{\"age\": 3}" })).unwrap();
        assert!(checked.repairs[0].contains("\\\"age\\\""), "{:?}", checked.repairs);
    }

    /// A field name shorter than `arguments` must not hand the bare branch the
    /// win: what decides is whether the branch named a field at all, not how
    /// long the path is.
    #[test]
    fn a_bare_branch_does_not_win_by_a_short_field_name() {
        let schema = json!({
            "anyOf": [
                { "type": "array" },
                { "type": "object", "properties": { "path": { "type": "string" } }, "required": ["path", "line"] }
            ]
        });
        let found = problems(&schema, json!({ "path": 5 }));
        assert!(found.iter().any(|p| p.path == "path"), "{found:?}");
        assert!(found.iter().any(|p| p.path == "line"), "{found:?}");
        assert!(found.iter().all(|p| p.path != "arguments"), "{found:?}");
    }

    /// When both branches name a field, the one that reached deeper says
    /// more about what the schema wants.
    #[test]
    fn the_deeper_branch_wins_among_equally_named_ones() {
        let schema = json!({
            "anyOf": [
                { "type": "object", "properties": { "a": { "type": "integer" } } },
                { "type": "object", "properties": { "b": { "type": "object", "properties": { "c": { "type": "string" } } } } }
            ]
        });
        let found = problems(&schema, json!({ "a": "x", "b": { "c": 5 } }));
        assert_eq!(found[0].path, "b.c", "{found:?}");
    }

    /// A repair needed elsewhere in the call does not license a branch to
    /// rewrite a value another branch accepted as sent — wherever it sits and
    /// whatever order the branches come in.
    #[test]
    fn a_repair_elsewhere_does_not_reopen_the_branches() {
        for branches in [
            json!([{ "type": "integer" }, { "type": "string" }]),
            json!([{ "type": "string" }, { "type": "integer" }]),
        ] {
            let schema = json!({ "type": "object", "properties": { "code": { "anyOf": branches }, "n": { "type": "integer" } } });
            let checked = check(&schema, json!({ "code": "007", "n": "5" })).unwrap();
            assert_eq!(checked.value["code"], json!("007"), "{checked:?}");
            assert_eq!(checked.value["n"], json!(5));
        }
    }

    /// Built-in schemas write an `Option` field as a plain type — `limit`,
    /// `id`, `namespace` — while flexible_args reads "not set" there; a
    /// non-required property must not become an error because of that.
    #[test]
    fn an_optional_property_takes_the_nullish_spellings_too() {
        let schema = json!({ "type": "object", "properties": { "limit": { "type": "integer" } } });
        let checked = check(&schema, json!({ "limit": "" })).unwrap();
        assert!(checked.value["limit"].is_null());
        assert!(check(&schema, json!({ "limit": null })).is_ok());
        assert_eq!(check(&schema, json!({ "limit": 0 })).unwrap().value["limit"], json!(0));

        // Required is another matter: nothing reads "not set" as right there.
        let required = json!({ "type": "object", "properties": { "limit": { "type": "integer" } }, "required": ["limit"] });
        assert!(check(&required, json!({ "limit": "" })).is_err());
        assert!(check(&required, json!({ "limit": null })).is_err());
    }

    /// `opt_string_list` reads one string as a one-item list
    /// (`"fts": "read_source"`); an array of strings here does the same,
    /// an array of anything else does not.
    #[test]
    fn one_string_is_a_one_item_list_of_strings() {
        let schema = json!({ "type": "object", "properties": { "paths": { "type": ["array", "null"], "items": { "type": "string" } } } });
        let checked = check(&schema, json!({ "paths": "src/a.rs" })).unwrap();
        assert_eq!(checked.value["paths"], json!(["src/a.rs"]));

        let numbers = json!({ "type": "object", "properties": { "ids": { "type": "array", "items": { "type": "integer" } } } });
        assert!(check(&numbers, json!({ "ids": "7" })).is_err());
    }

    /// A schema comes from a server: nested `anyOf` over shared `$ref`s is
    /// 2^n work, and the check must stop rather than hang the turn.
    #[test]
    fn a_branching_schema_is_bounded() {
        let mut defs = serde_json::Map::new();
        defs.insert("l0".into(), json!({ "type": "object", "properties": { "x": { "type": "integer" } }, "required": ["x"] }));
        for level in 1..=24 {
            let lower = format!("#/$defs/l{}", level - 1);
            defs.insert(
                format!("l{level}"),
                json!({ "anyOf": [{ "$ref": lower }, { "$ref": lower }] }),
            );
        }
        defs.insert("top".into(), json!({ "$ref": "#/$defs/l24" }));
        let schema = json!({ "$defs": defs, "$ref": "#/$defs/top" });
        let started = std::time::Instant::now();
        let _ = check(&schema, json!({ "x": "bad" }));
        assert!(started.elapsed() < std::time::Duration::from_secs(5), "{:?}", started.elapsed());
    }

    /// A value the schema takes as sent is never rewritten because another
    /// argument of the same call needed a repair (CW-2 review): an empty
    /// string is a value for a text field, and an MCP tool would get `null`
    /// it never asked for.
    #[test]
    fn an_empty_string_that_fits_a_text_field_stays() {
        let schema = json!({
            "type": "object",
            "properties": {
                "path": { "type": "string" },
                "label": { "type": "string" },
                "startLine": { "type": "integer" }
            },
            "required": ["path"]
        });
        let checked = check(&schema, json!({ "path": "a.txt", "label": "", "startLine": "2" })).expect("checked");
        assert_eq!(checked.value["label"], json!(""), "a valid value was nulled");
        assert_eq!(checked.value["startLine"], json!(2), "the repair that was owed");
        assert!(!checked.repairs.iter().any(|r| r.contains("label")), "{:?}", checked.repairs);
        // A field that cannot hold text still reads a nullish spelling as unset.
        let numbers = json!({
            "type": "object",
            "properties": { "count": { "type": "integer" }, "n": { "type": "integer" } },
            "required": ["n"]
        });
        let checked = check(&numbers, json!({ "count": "", "n": "5" })).expect("checked");
        assert_eq!(checked.value["count"], serde_json::Value::Null);
        // Nor is a nullable text field: `""` and `"none"` are values it
        // holds, and a server reads the `null` it would get instead as
        // "leave it", not as "clear it".
        let nullable = json!({
            "type": "object",
            "properties": {
                "notes": { "type": ["string", "null"] },
                "memo": { "type": ["string", "null"] },
                "n": { "type": "integer" }
            },
            "required": ["n"]
        });
        let checked = check(&nullable, json!({ "notes": "", "memo": "none", "n": "5" })).expect("checked");
        assert_eq!(checked.value["notes"], json!(""), "a valid value was nulled");
        assert_eq!(checked.value["memo"], json!("none"), "a valid value was nulled");
        assert_eq!(checked.value["n"], json!(5));
        // A nullable field that cannot hold text still takes them as unset.
        let nullable_number = json!({
            "type": "object",
            "properties": { "count": { "type": ["integer", "null"] }, "n": { "type": "integer" } },
            "required": ["n"]
        });
        let checked = check(&nullable_number, json!({ "count": "", "n": "5" })).expect("checked");
        assert_eq!(checked.value["count"], serde_json::Value::Null);
    }
}

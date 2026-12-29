//! The MongoDB page (`docs/44-mongodb.md`): what a connection is, what crosses
//! to the window about it, and the query text the user types.
//!
//! The text is mongosh's, not strict JSON: keys unquoted, strings in either
//! quote, `ObjectId('…')`, `ISODate('…')`, `/regex/i`. [`parse`] turns it into
//! MongoDB Extended JSON — a `serde_json::Value` the driver's side reads — and
//! [`to_shell`] writes a document back the same way, from its canonical
//! Extended JSON, so a document opened for editing and saved unchanged keeps
//! its types: an `Int64` reads `NumberLong(5)`, a `Double` `5.0`, an `Int32` `5`.
//!
//! No driver types here: the driver turns Extended JSON into BSON and back.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use thiserror::Error;

use crate::domain::ui::ui_text::UiText;

/// A saved connection, as it is sealed: the URI carries the password.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Connection {
    pub id: String,
    pub name: String,
    pub uri: String,
    /// Open to the agent's `mongo` tool; off until the user ticks it. A file
    /// sealed before the box existed reads as off.
    #[serde(default)]
    pub agent: bool,
}

/// A connection as the window sees it: never the URI, only where it goes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionView {
    pub id: String,
    pub name: String,
    /// The URI with its password and token-like options masked.
    pub address: String,
    pub agent: bool,
}

impl From<&Connection> for ConnectionView {
    fn from(connection: &Connection) -> Self {
        Self { id: connection.id.clone(), name: connection.name.clone(), address: redact_uri(&connection.uri), agent: connection.agent }
    }
}

/// An index as the page lists it, its keys and partial filter as mongosh
/// writes them on one line: `{ name: 1, at: -1 }`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexView {
    pub name: String,
    pub keys: String,
    pub unique: bool,
    pub sparse: bool,
    pub ttl_seconds: Option<u64>,
    pub partial: Option<String>,
}

/// A collection, by the connection it is reached through.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Target {
    pub connection: String,
    pub database: String,
    pub collection: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseInfo {
    pub name: String,
    pub size_on_disk: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct CollectionInfo {
    pub name: String,
    /// `collection`, `view` or `timeseries`.
    pub kind: &'static str,
}

/// A find, its parts already read from the page's text.
#[derive(Debug, Clone, Default)]
pub struct FindSpec {
    pub filter: Map<String, Value>,
    pub projection: Map<String, Value>,
    pub sort: Map<String, Value>,
    pub skip: u64,
    /// A page's size.
    pub limit: usize,
}

/// The servers as the agent's `mongo` tool reads them (`docs/44-mongodb.md`,
/// M-8): saved connections by id, and what is in them. Reads only; which
/// connections the agent may use is the tool's to decide, from `agent`.
/// `services::pages::mongo::Servers` over the app's clients; a test's own in memory.
pub trait MongoServers: Send + Sync {
    fn connections(&self) -> Result<Vec<ConnectionView>, MongoError>;
    fn databases(&self, connection: &str) -> Result<Vec<DatabaseInfo>, MongoError>;
    fn collections(&self, connection: &str, database: &str) -> Result<Vec<CollectionInfo>, MongoError>;
    /// The first `spec.limit` documents, nothing left open after them.
    fn find(&self, target: &Target, spec: FindSpec) -> Result<Vec<Value>, MongoError>;
    fn count(&self, target: &Target, filter: Map<String, Value>) -> Result<u64, MongoError>;
    /// The first `cap` results of a pipeline that writes nowhere.
    fn aggregate(&self, target: &Target, stages: Vec<Map<String, Value>>, cap: usize) -> Result<Vec<Value>, MongoError>;
    fn indexes(&self, target: &Target) -> Result<Vec<IndexView>, MongoError>;
}

/// A document as the model may see it: the value of a field named like a
/// credential (`password`, `apiKey`, `refresh_token`…) is [`REDACTED`],
/// wherever it nests, and in a string a URL's password or a `password=…` too.
/// A wide heuristic, as Kubernetes' is: a `tokens_used` goes as well.
// ponytail: by the field's name, so a query that renames it (`$project: { p: '$password' }`,
// `$objectToArray`) shows the value — the model has to ask for that; redact by value if it does.
pub fn redact_document(value: &mut Value) {
    match value {
        Value::Object(map) => {
            for (key, field) in map.iter_mut() {
                match secret_field(key) {
                    true => *field = Value::String(crate::domain::pages::kube_view::REDACTED.into()),
                    false => redact_document(field),
                }
            }
        }
        Value::Array(items) => items.iter_mut().for_each(redact_document),
        Value::String(text) => *text = crate::domain::pages::kube_view::redact_text(text),
        _ => {}
    }
}

fn secret_field(key: &str) -> bool {
    let key = key.chars().filter(char::is_ascii_alphanumeric).collect::<String>().to_ascii_lowercase();
    ["password", "passwd", "secret", "token", "apikey", "credential", "privatekey"].iter().any(|word| key.contains(word))
}

/// One field of a sample: its path — nested fields with dots, as a filter
/// names them, an array's documents' fields under the array's — and in how
/// many documents each BSON type was found there, most first.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FieldTypes {
    pub path: String,
    pub types: Vec<(&'static str, usize)>,
}

/// The fields of `documents`, in the order they were first met.
pub fn schema(documents: &[Value]) -> Vec<FieldTypes> {
    let mut fields: Vec<FieldTypes> = Vec::new();
    for document in documents {
        let mut seen = Vec::new();
        if let Value::Object(map) = document {
            walk_fields("", map, &mut seen);
        }
        for (path, bson) in seen {
            let at = match fields.iter().position(|f| f.path == path) {
                Some(at) => at,
                None => {
                    fields.push(FieldTypes { path, types: Vec::new() });
                    fields.len() - 1
                }
            };
            match fields[at].types.iter_mut().find(|(name, _)| *name == bson) {
                Some((_, count)) => *count += 1,
                None => fields[at].types.push((bson, 1)),
            }
        }
    }
    for field in &mut fields {
        field.types.sort_by_key(|&(_, count)| std::cmp::Reverse(count));
    }
    fields
}

/// Each path and type in one document, once: an array's documents name the
/// same field many times over.
fn walk_fields(prefix: &str, map: &Map<String, Value>, seen: &mut Vec<(String, &'static str)>) {
    for (key, value) in map {
        let path = if prefix.is_empty() { key.clone() } else { format!("{prefix}.{key}") };
        let found = (path.clone(), bson_type(value));
        if !seen.contains(&found) {
            seen.push(found);
        }
        let nested: Vec<&Map<String, Value>> = match value {
            Value::Object(inner) => vec![inner],
            Value::Array(items) => items.iter().filter_map(Value::as_object).collect(),
            _ => Vec::new(),
        };
        for inner in nested.into_iter().filter(|inner| special(inner).is_none()) {
            walk_fields(&path, inner, seen);
        }
    }
}

/// A value's BSON type, by the name the page shows it with.
fn bson_type(value: &Value) -> &'static str {
    match value {
        Value::Object(map) => special(map).map_or("Object", |(bson, _)| bson),
        Value::Array(_) => "Array",
        Value::Null => "Null",
        Value::Bool(_) => "Boolean",
        Value::Number(_) => "Number",
        Value::String(_) => "String",
    }
}

/// What the form sends. No `uri` on an edit keeps the saved one — the window
/// never had it to send back.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionDraft {
    pub id: Option<String>,
    pub name: String,
    pub uri: Option<String>,
    #[serde(default)]
    pub agent: bool,
}

#[derive(Debug, Error)]
pub enum MongoError {
    #[error("no saved connection \"{0}\" — it was deleted")]
    NoConnection(String),
    #[error("{0}")]
    BadUri(String),
    #[error("a connection needs a name")]
    NoName,
    /// The parser's own sentence, with where it stopped — the box it came
    /// from says what was being typed.
    #[error(transparent)]
    BadInput(ParseError),
    #[error(transparent)]
    WrongShape(Shape),
    /// A value typed for one field of a document: the field is the user's own
    /// key path, and a card sets several at once — the message names which.
    #[error("the value for {field} is not one mongosh reads — line {line}, column {column}")]
    BadValue { field: String, line: usize, column: usize },
    #[error("the _id cannot change — insert a copy and delete this one instead")]
    IdChanged,
    #[error("no document has that _id any more — it was deleted or changed elsewhere")]
    Gone,
    #[error("the server stopped it at its time limit — a narrower filter, or an index for it, is faster")]
    TimedOut,
    #[error("these results are closed — find again")]
    FindClosed,
    #[error("{inserted} of {total} went in before one was refused, and stay in: {reason}")]
    PartlyInserted { inserted: usize, total: usize, reason: String },
    #[error("{inserted} went in, but the write concern was not met — they may not be on every member yet: {reason}")]
    Unconfirmed { inserted: usize, reason: String },
    #[error("{0}")]
    Server(String),
    #[error("{0}")]
    Store(String),
    /// The agent's tool, with no saved connection ticked "Open to the agent".
    #[error("no MongoDB connection is open to the agent — the user opens one on the MongoDB page: edit it and turn on \"Open to the agent\"")]
    NoneOpen,
    #[error("no connection named \"{name}\" is open to the agent — open to it: {open}")]
    NotOpen { name: String, open: String },
    #[error("{count} connections open to the agent are named \"{name}\" — ask the user to rename one on the MongoDB page")]
    SameName { name: String, count: usize },
    #[error("this pipeline writes with {0}, and the agent only reads — leave the stage out")]
    Writes(&'static str),
}

impl UiText for MongoError {
    fn code(&self) -> &'static str {
        match self {
            Self::NoConnection(_) => "mongo.no_connection",
            Self::BadUri(_) => "mongo.bad_uri",
            Self::NoName => "mongo.no_name",
            Self::BadInput(error) => error.code(),
            Self::BadValue { .. } => "mongo.bad_value",
            Self::WrongShape(shape) => shape.code(),
            Self::IdChanged => "mongo.id_changed",
            Self::Gone => "mongo.gone",
            Self::TimedOut => "mongo.timed_out",
            Self::FindClosed => "mongo.find_closed",
            Self::PartlyInserted { .. } => "mongo.partly_inserted",
            Self::Unconfirmed { .. } => "mongo.unconfirmed",
            Self::Server(_) => "mongo.server",
            Self::Store(_) => "mongo.store",
            Self::NoneOpen => "mongo.none_open",
            Self::NotOpen { .. } => "mongo.not_open",
            Self::SameName { .. } => "mongo.same_name",
            Self::Writes(_) => "mongo.writes",
        }
    }

    fn params(&self) -> Vec<(&'static str, String)> {
        match self {
            Self::NoConnection(name) => vec![("name", name.clone())],
            Self::BadUri(reason) => vec![("reason", reason.clone())],
            // The parser's own words, with where they stopped: the frame is ours.
            Self::BadInput(error) => error.params(),
            Self::BadValue { field, line, column } => {
                vec![("field", field.clone()), ("line", line.to_string()), ("column", column.to_string())]
            }
            Self::WrongShape(shape) => shape.params(),
            Self::PartlyInserted { inserted, total, reason } => {
                vec![("inserted", inserted.to_string()), ("total", total.to_string()), ("reason", reason.clone())]
            }
            Self::Unconfirmed { inserted, reason } => vec![("inserted", inserted.to_string()), ("reason", reason.clone())],
            // The server's answer, and the store's: foreign text under our frame.
            Self::Server(reason) | Self::Store(reason) => vec![("reason", reason.clone())],
            Self::NotOpen { name, open } => vec![("name", name.clone()), ("open", open.clone())],
            Self::SameName { name, count } => vec![("name", name.clone()), ("count", count.to_string())],
            Self::Writes(stage) => vec![("stage", (*stage).to_string())],
            Self::NoName | Self::IdChanged | Self::Gone | Self::TimedOut | Self::FindClosed | Self::NoneOpen => Vec::new(),
        }
    }
}

#[cfg(test)]
impl MongoError {
    /// One per variant — the catalog test checks each, `architecture.rs`
    /// holds the list complete.
    pub fn ui_samples() -> Vec<Self> {
        let parse = || ParseError { line: 1, column: 2, kind: ParseKind::AfterValue };
        vec![
            Self::NoConnection("Local".into()),
            Self::BadUri("a connection string starts with mongodb:// or mongodb+srv://".into()),
            Self::NoName,
            Self::BadInput(parse()),
            Self::WrongShape(Shape::AndNeedsConditions),
            Self::BadValue { field: "op.n".into(), line: 1, column: 2 },
            Self::IdChanged,
            Self::Gone,
            Self::TimedOut,
            Self::FindClosed,
            Self::PartlyInserted { inserted: 2, total: 3, reason: "duplicate key".into() },
            Self::Unconfirmed { inserted: 2, reason: "write concern not met".into() },
            Self::Server("connection refused".into()),
            Self::Store("disk full".into()),
            Self::NoneOpen,
            Self::NotOpen { name: "Local".into(), open: "Local, Staging".into() },
            Self::SameName { name: "Local".into(), count: 2 },
            Self::Writes("$out"),
        ]
    }
}

/// A `mongodb://` or `mongodb+srv://` URI with a host. The driver checks the
/// rest when it connects; this is the form's early "that is not a URI".
pub fn validate_uri(uri: &str) -> Result<(), MongoError> {
    let uri = uri.trim();
    let Some(rest) = uri.strip_prefix("mongodb://").or_else(|| uri.strip_prefix("mongodb+srv://")) else {
        return Err(MongoError::BadUri("a connection string starts with mongodb:// or mongodb+srv://".into()));
    };
    let (user, hosts, options) = parts(rest);
    // `admin:2024?Spring@h` is the host `admin:2024` and options `Spring@h` to the driver: an `@` past the `?` is a `?` in the user's part.
    if options.is_some_and(|options| options.contains('@')) {
        return Err(MongoError::BadUri("there is an @ after the ? — a ? in the user name or password must be percent-encoded, %3F".into()));
    }
    // `tlsCertificateKeyFilePassword=pa&ss` would mask only `pa`: an option is a key and a value.
    if options.is_some_and(|options| options.split('&').any(|option| !option.is_empty() && !option.contains('='))) {
        return Err(MongoError::BadUri("an option has no = — an & in an option's value must be percent-encoded, %26".into()));
    }
    let hosts = hosts.split('/').next().unwrap_or_default();
    if hosts.is_empty() {
        return Err(MongoError::BadUri("the connection string names no host".into()));
    }
    // `u:p?ss@h` is the host `u` on the port `p` to the driver too: what looks like a port is a number.
    let mut ports = hosts.split(',').filter_map(|host| host.rsplit_once(':')).map(|(_, port)| port).filter(|port| !port.contains(']'));
    if ports.any(|port| port.is_empty() || !port.chars().all(|c| c.is_ascii_digit())) {
        return Err(MongoError::BadUri("a host's port is not a number — a ? in the password must be percent-encoded, %3F".into()));
    }
    // As the driver reads it: past the user name's first `:`, any of these ends the password early.
    let (name, password) = user.map_or(("", ""), |user| user.split_once(':').unwrap_or((user, "")));
    if name.chars().chain(password.chars()).any(|c| "/?#[]@:".contains(c)) {
        return Err(MongoError::BadUri("the user name or password has / ? # [ ] @ or : in it — percent-encode it, %2F for /".into()));
    }
    Ok(())
}

/// After the scheme, split as the driver splits it: the options from the first
/// `?`, then the user from the last `@` before them — so a password's `/` is
/// still the password's, wherever the hosts are taken to start.
fn parts(rest: &str) -> (Option<&str>, &str, Option<&str>) {
    let (before, options) = rest.split_once('?').map_or((rest, None), |(before, options)| (before, Some(options)));
    let (user, hosts) = before.rsplit_once('@').map_or((None, before), |(user, hosts)| (Some(user), hosts));
    (user, hosts, options)
}

const MASK: &str = "•••";

/// `mongodb://user:secret@host/?authMechanismProperties=AWS_SESSION_TOKEN:x`
/// → `mongodb://user:•••@host/?authMechanismProperties=•••`: the password,
/// and any option whose name says it holds one.
pub fn redact_uri(uri: &str) -> String {
    let (scheme, rest) = match uri.split_once("://") {
        Some((scheme, rest)) => (scheme, rest),
        None => return uri.to_string(),
    };
    let (user, hosts, options) = parts(rest);
    let user = match user {
        Some(user) => match user.split_once(':') {
            Some((name, _)) => format!("{name}:{MASK}@"),
            None => format!("{user}@"),
        },
        None => String::new(),
    };
    let options = match options {
        Some(options) => {
            let options: Vec<String> = options
                .split('&')
                .map(|option| match option.split_once('=') {
                    Some((key, _)) if secret_option(key) => format!("{key}={MASK}"),
                    _ => option.to_string(),
                })
                .collect();
            format!("?{}", options.join("&"))
        }
        None => String::new(),
    };
    format!("{scheme}://{user}{hosts}{options}")
}

fn secret_option(key: &str) -> bool {
    let key = key.to_ascii_lowercase();
    ["password", "token", "secret", "authmechanismproperties"].iter().any(|word| key.contains(word))
}

/// What the parser found wrong, as one of a fixed set of sentences: a code
/// per kind is what lets the window say it in its own language
/// (`docs/65-interface-language.md`, LC-12d).
#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum ParseKind {
    #[error("unexpected text after the value")]
    AfterValue,
    #[error("expected '{want}'")]
    Expected { want: char },
    #[error("nested deeper than {max} levels")]
    TooDeep { max: usize },
    #[error("expected a value")]
    ExpectedValue,
    #[error("unexpected '{found}'")]
    Unexpected { found: char },
    #[error("expected ',' or '{close}'")]
    ListSeparator { close: char },
    #[error("expected a field name")]
    ExpectedFieldName,
    #[error("the string is not closed")]
    StringNotClosed,
    #[error("an octal escape is not read — write \\u0001 for code 1")]
    OctalEscape,
    #[error("expected two hex digits after \\x")]
    TwoHexDigits,
    #[error("expected four hex digits after \\u")]
    FourHexDigits,
    #[error("expected hex digits and a closing brace after \\u")]
    BracedHexDigits,
    #[error("\\u{code:04X} is half of a pair — its other half is missing")]
    HalfOfPair { code: u32 },
    #[error("the character code {code:X} is past the last one, 10FFFF")]
    PastLastChar { code: u32 },
    #[error("the /regex/ is not closed")]
    RegexNotClosed,
    #[error("'{found}' is not a regex option (i, m, s, x)")]
    RegexOption { found: char },
    #[error("expected a number after '-'")]
    NumberAfterMinus,
    #[error("\"{text}\" is not a number")]
    NotANumber { text: String },
    #[error("\"{name}\" is not a value — a string needs quotes")]
    NotAValue { name: String },
    // The constructors' own refusals: what an `ObjectId(…)` or a `Date(…)`
    // takes, said where it is read.
    #[error("{name} takes {what} in quotes")]
    CallWantsQuotes { name: String, what: String },
    #[error("{name} takes a whole number")]
    CallWantsWhole { name: String },
    #[error("ObjectId takes 24 hex digits")]
    ObjectIdHex,
    #[error("{name} takes milliseconds since 1970 as a whole number")]
    DateWantsWhole { name: String },
    #[error("{name} takes a date, '2024-05-01T10:00:00Z'")]
    DateWantsDate { name: String },
    #[error("{name} takes a number that fits 32 bits")]
    Int32 { name: String },
    #[error("Double takes a number")]
    DoubleWantsNumber,
    #[error("UUID takes 32 hex digits, dashes allowed")]
    UuidHex,
    #[error("BinData's subtype is 0–255")]
    BinDataSubtype,
    #[error("BinData takes a subtype and base64 in quotes: BinData(0, 'AQI=')")]
    BinDataArguments,
    #[error("Timestamp takes seconds and an increment, like 1700000000 and 1")]
    TimestampArguments,
    #[error("{name}(…) is not something this can read — ObjectId, ISODate, NumberLong, NumberDecimal, UUID…")]
    UnknownConstructor { name: String },
    #[error("\"{text}\" is not a date — 2024-05-01 or 2024-05-01T10:00:00Z")]
    NotADate { text: String },
}

impl UiText for ParseKind {
    fn code(&self) -> &'static str {
        match self {
            Self::AfterValue => "mongo.parse.after_value",
            Self::Expected { .. } => "mongo.parse.expected",
            Self::TooDeep { .. } => "mongo.parse.too_deep",
            Self::ExpectedValue => "mongo.parse.expected_value",
            Self::Unexpected { .. } => "mongo.parse.unexpected",
            Self::ListSeparator { .. } => "mongo.parse.list_separator",
            Self::ExpectedFieldName => "mongo.parse.field_name",
            Self::StringNotClosed => "mongo.parse.string_not_closed",
            Self::OctalEscape => "mongo.parse.octal_escape",
            Self::TwoHexDigits => "mongo.parse.two_hex_digits",
            Self::FourHexDigits => "mongo.parse.four_hex_digits",
            Self::BracedHexDigits => "mongo.parse.braced_hex_digits",
            Self::HalfOfPair { .. } => "mongo.parse.half_of_pair",
            Self::PastLastChar { .. } => "mongo.parse.past_last_char",
            Self::RegexNotClosed => "mongo.parse.regex_not_closed",
            Self::RegexOption { .. } => "mongo.parse.regex_option",
            Self::NumberAfterMinus => "mongo.parse.number_after_minus",
            Self::NotANumber { .. } => "mongo.parse.not_a_number",
            Self::NotAValue { .. } => "mongo.parse.not_a_value",
            Self::CallWantsQuotes { .. } => "mongo.parse.call_wants_quotes",
            Self::CallWantsWhole { .. } => "mongo.parse.call_wants_whole",
            Self::ObjectIdHex => "mongo.parse.object_id_hex",
            Self::DateWantsWhole { .. } => "mongo.parse.date_wants_whole",
            Self::DateWantsDate { .. } => "mongo.parse.date_wants_date",
            Self::Int32 { .. } => "mongo.parse.int32",
            Self::DoubleWantsNumber => "mongo.parse.double_wants_number",
            Self::UuidHex => "mongo.parse.uuid_hex",
            Self::BinDataSubtype => "mongo.parse.bin_data_subtype",
            Self::BinDataArguments => "mongo.parse.bin_data_arguments",
            Self::TimestampArguments => "mongo.parse.timestamp_arguments",
            Self::UnknownConstructor { .. } => "mongo.parse.unknown_constructor",
            Self::NotADate { .. } => "mongo.parse.not_a_date",
        }
    }

    fn params(&self) -> Vec<(&'static str, String)> {
        match self {
            Self::Expected { want } => vec![("want", want.to_string())],
            Self::TooDeep { max } => vec![("max", max.to_string())],
            Self::Unexpected { found } | Self::RegexOption { found } => vec![("found", found.to_string())],
            Self::ListSeparator { close } => vec![("close", close.to_string())],
            Self::HalfOfPair { code } => vec![("code", format!("{code:04X}"))],
            Self::PastLastChar { code } => vec![("code", format!("{code:X}"))],
            Self::NotANumber { text } | Self::NotADate { text } => vec![("text", text.clone())],
            Self::NotAValue { name } => vec![("name", name.clone())],
            Self::CallWantsQuotes { name, what } => vec![("name", name.clone()), ("what", what.clone())],
            Self::CallWantsWhole { name } | Self::DateWantsWhole { name } | Self::DateWantsDate { name } | Self::Int32 { name } | Self::UnknownConstructor { name } => {
                vec![("name", name.clone())]
            }
            Self::AfterValue
            | Self::ExpectedValue
            | Self::ExpectedFieldName
            | Self::StringNotClosed
            | Self::OctalEscape
            | Self::TwoHexDigits
            | Self::FourHexDigits
            | Self::BracedHexDigits
            | Self::RegexNotClosed
            | Self::NumberAfterMinus
            | Self::ObjectIdHex
            | Self::DoubleWantsNumber
            | Self::UuidHex
            | Self::BinDataSubtype
            | Self::BinDataArguments
            | Self::TimestampArguments => Vec::new(),
        }
    }
}

#[cfg(test)]
impl ParseKind {
    /// One per variant — the catalog test checks each, `architecture.rs`
    /// holds the list complete.
    pub fn ui_samples() -> Vec<Self> {
        vec![
            Self::AfterValue,
            Self::Expected { want: '}' },
            Self::TooDeep { max: MAX_DEPTH },
            Self::ExpectedValue,
            Self::Unexpected { found: '}' },
            Self::ListSeparator { close: ']' },
            Self::ExpectedFieldName,
            Self::StringNotClosed,
            Self::OctalEscape,
            Self::TwoHexDigits,
            Self::FourHexDigits,
            Self::BracedHexDigits,
            Self::HalfOfPair { code: 0xD83D },
            Self::PastLastChar { code: 0x110000 },
            Self::RegexNotClosed,
            Self::RegexOption { found: 'q' },
            Self::NumberAfterMinus,
            Self::NotANumber { text: "1..2".into() },
            Self::NotAValue { name: "nul".into() },
            Self::CallWantsQuotes { name: "ObjectId".into(), what: "24 hex digits".into() },
            Self::CallWantsWhole { name: "NumberLong".into() },
            Self::ObjectIdHex,
            Self::DateWantsWhole { name: "ISODate".into() },
            Self::DateWantsDate { name: "ISODate".into() },
            Self::Int32 { name: "NumberInt".into() },
            Self::DoubleWantsNumber,
            Self::UuidHex,
            Self::BinDataSubtype,
            Self::BinDataArguments,
            Self::TimestampArguments,
            Self::UnknownConstructor { name: "Code".into() },
            Self::NotADate { text: "yesterday".into() },
        ]
    }
}

/// Where a parse stopped, counted from 1 as an editor counts, and what it found.
#[derive(Debug, Clone, PartialEq, Eq, Error)]
#[error("line {line}, column {column}: {kind}")]
pub struct ParseError {
    pub line: usize,
    pub column: usize,
    pub kind: ParseKind,
}

impl UiText for ParseError {
    /// The kind's code: one catalog sentence per kind, the position among its
    /// parameters — `mongo.parse.expected_value` is "line {line}, column
    /// {column}: expected a value".
    fn code(&self) -> &'static str {
        self.kind.code()
    }

    fn params(&self) -> Vec<(&'static str, String)> {
        let mut params = self.kind.params();
        params.push(("line", self.line.to_string()));
        params.push(("column", self.column.to_string()));
        params
    }
}

#[cfg(test)]
impl ParseError {
    /// One per kind — the catalog test checks each code and its text, the
    /// position being part of every sentence.
    pub fn ui_samples() -> Vec<Self> {
        ParseKind::ui_samples().into_iter().map(|kind| Self { line: 1, column: 2, kind }).collect()
    }
}

/// What a value should have been, in the words of the place it came from:
/// one sentence per case, so the code translates whole — a filter's own
/// words around a shape that is the same everywhere.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Error)]
pub enum Shape {
    #[error("a filter must be one document")]
    Filter,
    #[error("a sort must be one document")]
    Sort,
    #[error("a projection must be one document")]
    Projection,
    #[error("an index's keys must be one document")]
    IndexKeys,
    #[error("a document must be one object")]
    Document,
    #[error("documents must be one document or an array of them")]
    Documents,
    #[error("a pipeline must be an array of stages")]
    Pipeline,
    #[error("a change needs at least one field")]
    ChangeNeedsField,
    #[error("a field to edit is named without a dot or a leading $ — edit the whole document")]
    FieldToEdit,
    #[error("a field to search by is named without a dot or a leading $")]
    FieldToSearch,
    #[error("the filter's $and must be an array of conditions")]
    AndNeedsConditions,
    #[error("a replacement document needs at least one field — delete the document to remove it")]
    ReplacementNeedsFields,
    #[error("an index's keys are a field and its order, like name: 1")]
    IndexKeysNeedOrder,
    #[error("a new collection is named, in a named database")]
    NewCollectionNeedsNames,
}

impl UiText for Shape {
    fn code(&self) -> &'static str {
        match self {
            Self::Filter => "mongo.shape.filter",
            Self::Sort => "mongo.shape.sort",
            Self::Projection => "mongo.shape.projection",
            Self::IndexKeys => "mongo.shape.index_keys",
            Self::Document => "mongo.shape.document",
            Self::Documents => "mongo.shape.documents",
            Self::Pipeline => "mongo.shape.pipeline",
            Self::ChangeNeedsField => "mongo.shape.change_needs_field",
            Self::FieldToEdit => "mongo.shape.field_to_edit",
            Self::FieldToSearch => "mongo.shape.field_to_search",
            Self::AndNeedsConditions => "mongo.shape.and_needs_conditions",
            Self::ReplacementNeedsFields => "mongo.shape.replacement_needs_fields",
            Self::IndexKeysNeedOrder => "mongo.shape.index_keys_need_order",
            Self::NewCollectionNeedsNames => "mongo.shape.new_collection_needs_names",
        }
    }

    fn params(&self) -> Vec<(&'static str, String)> {
        Vec::new()
    }
}

#[cfg(test)]
impl Shape {
    /// One per variant — the catalog test checks each, `architecture.rs`
    /// holds the list complete.
    pub fn ui_samples() -> Vec<Self> {
        vec![
            Self::Filter,
            Self::Sort,
            Self::Projection,
            Self::IndexKeys,
            Self::Document,
            Self::Documents,
            Self::Pipeline,
            Self::ChangeNeedsField,
            Self::FieldToEdit,
            Self::FieldToSearch,
            Self::AndNeedsConditions,
            Self::ReplacementNeedsFields,
            Self::IndexKeysNeedOrder,
            Self::NewCollectionNeedsNames,
        ]
    }
}

/// An ObjectId as the driver reads it, from its 24 hex digits; `None` for anything else.
pub fn object_id(hex: &str) -> Option<Value> {
    (hex.len() == 24 && hex.chars().all(|c| c.is_ascii_hexdigit())).then(|| serde_json::json!({ "$oid": hex.to_ascii_lowercase() }))
}

/// A filter, a projection, a sort, an index's keys: one document. Nothing
/// typed is the empty one.
pub fn parse_document(text: &str, shape: Shape) -> Result<Map<String, Value>, MongoError> {
    if text.trim().is_empty() {
        return Ok(Map::new());
    }
    match parse(text).map_err(MongoError::BadInput)? {
        Value::Object(map) => Ok(map),
        _ => Err(MongoError::WrongShape(shape)),
    }
}

/// Documents to insert: one, or an array of them.
pub fn parse_documents(text: &str) -> Result<Vec<Map<String, Value>>, MongoError> {
    parse_documents_as_written(text).map(|(documents, _)| documents)
}

/// Documents to insert, and whether they were written as an array: `{…}` and
/// `[{…}]` parse to the same lone map, so a caller that treats the two
/// differently — a lone one takes the `_id` the window showed — asks here.
pub fn parse_documents_as_written(text: &str) -> Result<(Vec<Map<String, Value>>, bool), MongoError> {
    let (documents, array) = parse_list(text, Shape::Documents)?;
    if documents.is_empty() {
        return Err(MongoError::WrongShape(Shape::Documents));
    }
    Ok((documents, array))
}

/// An aggregation pipeline: an array of stages, or one stage alone. Nothing
/// typed is the empty pipeline, which returns the collection.
pub fn parse_pipeline(text: &str) -> Result<Vec<Map<String, Value>>, MongoError> {
    if text.trim().is_empty() {
        return Ok(Vec::new());
    }
    parse_list(text, Shape::Pipeline).map(|(stages, _)| stages)
}

/// The stage that writes the results into a collection, `$out` or `$merge`:
/// a pipeline with one replaces or changes documents on the server, not only reads them.
pub fn writing_stage(stages: &[Map<String, Value>]) -> Option<&'static str> {
    stages.iter().flat_map(Map::keys).find_map(|key| ["$out", "$merge"].into_iter().find(|stage| stage == key))
}

/// One field changed on a card: `path` is its keys from the document down, an
/// array's item by its index; `text` its new value, as mongosh writes it.
#[derive(Debug, Clone, Deserialize)]
pub struct FieldChange {
    pub path: Vec<String>,
    pub text: String,
}

/// The update that sets every field `changes` names: `{ $set: { "a.0.b": … } }`.
pub fn set_fields(changes: &[FieldChange]) -> Result<Map<String, Value>, MongoError> {
    if changes.is_empty() {
        return Err(MongoError::WrongShape(Shape::ChangeNeedsField));
    }
    let mut set = Map::new();
    for FieldChange { path, text } in changes {
        if path.first().is_some_and(|key| key == "_id") {
            return Err(MongoError::IdChanged);
        }
        let field = dotted(path).ok_or(MongoError::WrongShape(Shape::FieldToEdit))?;
        let value = parse(text).map_err(|error| MongoError::BadValue { field: field.clone(), line: error.line, column: error.column })?;
        set.insert(field, value);
    }
    Ok(Map::from_iter([("$set".to_string(), Value::Object(set))]))
}

/// `filter` with one more condition, from a field on a card: `path` equal to
/// `text`, or with `exclude` not equal. The same field with another value
/// already there stays, the two then under `$and`.
pub fn add_condition(filter: &str, path: &[String], text: &str, exclude: bool) -> Result<String, MongoError> {
    let mut filter = parse_document(filter, Shape::Filter)?;
    let field = dotted(path).ok_or(MongoError::WrongShape(Shape::FieldToSearch))?;
    let value = parse(text).map_err(|error| MongoError::BadValue { field: field.clone(), line: error.line, column: error.column })?;
    let condition = if exclude { Value::Object(Map::from_iter([("$ne".to_string(), value)])) } else { value };
    match filter.get(&field) {
        None => {
            filter.insert(field, condition);
        }
        Some(was) if *was == condition => {}
        Some(_) => {
            let one = Value::Object(Map::from_iter([(field, condition)]));
            match filter.entry("$and").or_insert_with(|| Value::Array(Vec::new())) {
                Value::Array(all) if all.contains(&one) => {}
                Value::Array(all) => all.push(one),
                _ => return Err(MongoError::WrongShape(Shape::AndNeedsConditions)),
            }
        }
    }
    Ok(to_shell_line(&Value::Object(filter)))
}

/// A field's keys as one dotted path — or `None` when a key would read as
/// another path in it: empty, with a dot, or with a leading `$`.
fn dotted(path: &[String]) -> Option<String> {
    (!path.is_empty() && !path.iter().any(|key| key.is_empty() || key.contains('.') || key.starts_with('$'))).then(|| path.join("."))
}

/// One document, or an array of nothing else — and whether it was the array.
fn parse_list(text: &str, shape: Shape) -> Result<(Vec<Map<String, Value>>, bool), MongoError> {
    let bad = || MongoError::WrongShape(shape);
    match parse(text).map_err(MongoError::BadInput)? {
        Value::Object(map) => Ok((vec![map], false)),
        Value::Array(items) => items.into_iter().map(|item| if let Value::Object(map) = item { Ok(map) } else { Err(bad()) }).collect::<Result<Vec<_>, _>>()
            .map(|documents| (documents, true)),
        _ => Err(bad()),
    }
}

/// One value in mongosh's syntax, as Extended JSON.
pub fn parse(text: &str) -> Result<Value, ParseError> {
    let mut parser = Parser { chars: text.chars().collect(), at: 0, depth: 0 };
    let value = parser.value()?;
    parser.skip_space();
    if parser.at < parser.chars.len() {
        return Err(parser.error(ParseKind::AfterValue));
    }
    Ok(value)
}

/// How deep values may nest: the server's own limit for a command. Past it a
/// paste would only run the parser's recursion out of stack — the whole app with it.
const MAX_DEPTH: usize = 200;

struct Parser {
    chars: Vec<char>,
    at: usize,
    /// Values open around the one being read.
    depth: usize,
}

impl Parser {
    fn error(&self, kind: ParseKind) -> ParseError {
        let before = &self.chars[..self.at.min(self.chars.len())];
        let line = before.iter().filter(|&&c| c == '\n').count() + 1;
        let column = before.iter().rev().take_while(|&&c| c != '\n').count() + 1;
        ParseError { line, column, kind }
    }

    fn peek(&self) -> Option<char> {
        self.chars.get(self.at).copied()
    }

    fn skip_space(&mut self) {
        while self.peek().is_some_and(char::is_whitespace) {
            self.at += 1;
        }
    }

    fn expect(&mut self, wanted: char) -> Result<(), ParseError> {
        self.skip_space();
        if self.peek() == Some(wanted) {
            self.at += 1;
            Ok(())
        } else {
            Err(self.error(ParseKind::Expected { want: wanted }))
        }
    }

    fn value(&mut self) -> Result<Value, ParseError> {
        if self.depth == MAX_DEPTH {
            return Err(self.error(ParseKind::TooDeep { max: MAX_DEPTH }));
        }
        self.depth += 1;
        let value = self.one();
        self.depth -= 1;
        value
    }

    fn one(&mut self) -> Result<Value, ParseError> {
        self.skip_space();
        match self.peek() {
            None => Err(self.error(ParseKind::ExpectedValue)),
            Some('{') => self.object(),
            Some('[') => self.array(),
            Some(quote @ ('"' | '\'')) => self.string(quote).map(Value::String),
            Some('/') => self.regex(),
            Some(c) if c == '-' || c == '.' || c.is_ascii_digit() => self.number(),
            Some(c) if c.is_alphabetic() || c == '_' || c == '$' => self.word(),
            Some(c) => Err(self.error(ParseKind::Unexpected { found: c })),
        }
    }

    /// Comma-separated items up to `close`, a trailing comma allowed; the
    /// opening bracket is already behind.
    fn items(&mut self, close: char, mut item: impl FnMut(&mut Self) -> Result<(), ParseError>) -> Result<(), ParseError> {
        loop {
            self.skip_space();
            if self.peek() == Some(close) {
                self.at += 1;
                return Ok(());
            }
            item(self)?;
            self.skip_space();
            match self.peek() {
                Some(',') => self.at += 1,
                Some(c) if c == close => {}
                _ => return Err(self.error(ParseKind::ListSeparator { close })),
            }
        }
    }

    fn object(&mut self) -> Result<Value, ParseError> {
        self.at += 1;
        let mut map = Map::new();
        self.items('}', |p| {
            let key = p.key()?;
            p.expect(':')?;
            map.insert(key, p.value()?);
            Ok(())
        })?;
        Ok(Value::Object(map))
    }

    fn key(&mut self) -> Result<String, ParseError> {
        match self.peek() {
            Some(quote @ ('"' | '\'')) => self.string(quote),
            Some(c) if key_char(c) => {
                let start = self.at;
                while self.peek().is_some_and(key_char) {
                    self.at += 1;
                }
                Ok(self.chars[start..self.at].iter().collect())
            }
            _ => Err(self.error(ParseKind::ExpectedFieldName)),
        }
    }

    fn array(&mut self) -> Result<Value, ParseError> {
        self.at += 1;
        let mut items = Vec::new();
        self.items(']', |p| {
            items.push(p.value()?);
            Ok(())
        })?;
        Ok(Value::Array(items))
    }

    fn string(&mut self, quote: char) -> Result<String, ParseError> {
        self.at += 1;
        let mut out = String::new();
        loop {
            match self.peek() {
                None => return Err(self.error(ParseKind::StringNotClosed)),
                Some(c) if c == quote => {
                    self.at += 1;
                    return Ok(out);
                }
                Some('\\') => {
                    self.at += 1;
                    let escaped = self.peek().ok_or_else(|| self.error(ParseKind::StringNotClosed))?;
                    self.at += 1;
                    match escaped {
                        'n' => out.push('\n'),
                        't' => out.push('\t'),
                        'r' => out.push('\r'),
                        'b' => out.push('\u{8}'),
                        'f' => out.push('\u{c}'),
                        'v' => out.push('\u{b}'),
                        '0' if !self.peek().is_some_and(|c| c.is_ascii_digit()) => out.push('\0'),
                        '0'..='9' => return Err(self.error(ParseKind::OctalEscape)),
                        'x' => {
                            let code = self.hex(2).and_then(char::from_u32).ok_or_else(|| self.error(ParseKind::TwoHexDigits))?;
                            out.push(code);
                        }
                        'u' => out.push(self.unicode()?),
                        // A line ended with a backslash goes on on the next.
                        '\n' => {}
                        '\r' => {
                            if self.peek() == Some('\n') {
                                self.at += 1;
                            }
                        }
                        // As JavaScript reads it: \' \" \\ \/ and any other are the character itself.
                        other => out.push(other),
                    }
                }
                Some(c) => {
                    out.push(c);
                    self.at += 1;
                }
            }
        }
    }

    /// `n` hex digits, taken only when all are there.
    fn hex(&mut self, n: usize) -> Option<u32> {
        let digits: String = self.chars.get(self.at..self.at + n)?.iter().collect();
        let code = digits.chars().all(|c| c.is_ascii_hexdigit()).then(|| u32::from_str_radix(&digits, 16).ok()).flatten()?;
        self.at += n;
        Some(code)
    }

    /// The code after `\u`: four hex digits, or any number of them in braces.
    fn code_point(&mut self) -> Result<u32, ParseError> {
        if self.peek() != Some('{') {
            return self.hex(4).ok_or_else(|| self.error(ParseKind::FourHexDigits));
        }
        self.at += 1;
        let start = self.at;
        while self.peek().is_some_and(|c| c.is_ascii_hexdigit()) {
            self.at += 1;
        }
        let digits: String = self.chars[start..self.at].iter().collect();
        let code = u32::from_str_radix(&digits, 16).ok().filter(|_| self.peek() == Some('}'));
        self.at += 1;
        code.ok_or_else(|| self.error(ParseKind::BracedHexDigits))
    }

    /// After `\u`: a character. A surrogate pair, as JSON writes an emoji,
    /// is the one character, either half written either way.
    fn unicode(&mut self) -> Result<char, ParseError> {
        let code = self.code_point()?;
        if (0xD800..0xDC00).contains(&code) && self.chars.get(self.at..self.at + 2) == Some(&['\\', 'u']) {
            let at = self.at;
            self.at += 2;
            match self.code_point().ok() {
                Some(low @ 0xDC00..0xE000) => return Ok(char::from_u32(0x10000 + ((code - 0xD800) << 10) + (low - 0xDC00)).unwrap_or(char::REPLACEMENT_CHARACTER)),
                _ => self.at = at,
            }
        }
        char::from_u32(code).ok_or_else(|| match code {
            0xD800..0xE000 => self.error(ParseKind::HalfOfPair { code }),
            _ => self.error(ParseKind::PastLastChar { code }),
        })
    }

    fn regex(&mut self) -> Result<Value, ParseError> {
        self.at += 1;
        let mut pattern = String::new();
        loop {
            match self.peek() {
                None | Some('\n') => return Err(self.error(ParseKind::RegexNotClosed)),
                Some('/') => break,
                // An escape is two characters, so `\\` before the closing `/` does not escape it.
                Some('\\') => match self.chars.get(self.at + 1) {
                    None | Some('\n') => return Err(self.error(ParseKind::RegexNotClosed)),
                    Some('/') => {
                        pattern.push('/');
                        self.at += 2;
                    }
                    Some(&escaped) => {
                        pattern.extend(['\\', escaped]);
                        self.at += 2;
                    }
                },
                Some(c) => {
                    pattern.push(c);
                    self.at += 1;
                }
            }
        }
        self.at += 1;
        let mut options: Vec<char> = Vec::new();
        while let Some(c) = self.peek().filter(char::is_ascii_alphabetic) {
            if !"imsxlu".contains(c) {
                return Err(self.error(ParseKind::RegexOption { found: c }));
            }
            options.push(c);
            self.at += 1;
        }
        options.sort_unstable();
        Ok(serde_json::json!({ "$regularExpression": { "pattern": pattern, "options": options.into_iter().collect::<String>() } }))
    }

    fn number(&mut self) -> Result<Value, ParseError> {
        let start = self.at;
        if self.peek() == Some('-') {
            self.at += 1;
            self.skip_space();
            if self.peek().is_some_and(char::is_alphabetic) {
                return match self.word()? {
                    Value::Object(map) if map.get("$numberDouble") == Some(&Value::from("Infinity")) => Ok(serde_json::json!({ "$numberDouble": "-Infinity" })),
                    _ => Err(self.error(ParseKind::NumberAfterMinus)),
                };
            }
        }
        let mut float = false;
        while let Some(c) = self.peek() {
            match c {
                '0'..='9' => {}
                '.' | 'e' | 'E' => float = true,
                '+' | '-' if matches!(self.chars.get(self.at - 1), Some('e' | 'E')) => {}
                _ => break,
            }
            self.at += 1;
        }
        // `- 5` is `-5`, as in mongosh.
        let text: String = self.chars[start..self.at].iter().filter(|c| !c.is_whitespace()).collect();
        let bad = || self.error(ParseKind::NotANumber { text: text.clone() });
        if !float {
            if let Ok(int) = text.parse::<i64>() {
                return Ok(Value::from(int));
            }
        }
        let double: f64 = text.parse().map_err(|_| bad())?;
        serde_json::Number::from_f64(double).map(Value::Number).ok_or_else(bad)
    }

    /// `true`, `null`, `ObjectId('…')`, `new Date('…')`: a bare word, a call.
    fn word(&mut self) -> Result<Value, ParseError> {
        let start = self.at;
        let mut name = self.identifier();
        if name == "new" {
            self.skip_space();
            name = self.identifier();
        }
        match name.as_str() {
            "true" => return Ok(Value::Bool(true)),
            "false" => return Ok(Value::Bool(false)),
            "null" => return Ok(Value::Null),
            "undefined" => return Ok(serde_json::json!({ "$undefined": true })),
            "Infinity" => return Ok(serde_json::json!({ "$numberDouble": "Infinity" })),
            "NaN" => return Ok(serde_json::json!({ "$numberDouble": "NaN" })),
            _ => {}
        }
        self.skip_space();
        if self.peek() != Some('(') {
            self.at = start;
            return Err(self.error(ParseKind::NotAValue { name: name.clone() }));
        }
        self.at += 1;
        let mut args = Vec::new();
        self.items(')', |p| {
            args.push(p.value()?);
            Ok(())
        })?;
        self.call(&name, args).map_err(|Mistake(kind)| {
            self.at = start;
            self.error(kind)
        })
    }

    fn identifier(&mut self) -> String {
        let start = self.at;
        while self.peek().is_some_and(|c| c.is_alphanumeric() || c == '_' || c == '$') {
            self.at += 1;
        }
        self.chars[start..self.at].iter().collect()
    }

    /// What was wrong with the arguments, if anything; [`Parser::word`] adds where.
    fn call(&self, name: &str, args: Vec<Value>) -> Result<Value, Mistake> {
        let one_string = |what: &str| match args.as_slice() {
            [Value::String(s)] => Ok(s.clone()),
            _ => Err(ParseKind::CallWantsQuotes { name: name.to_string(), what: what.to_string() }),
        };
        // A number, or the same in quotes: `NumberLong(5)`, `NumberLong('5')`.
        let one_integer = || match args.as_slice() {
            [Value::String(s)] => s.trim().parse::<i64>().map_err(|_| ParseKind::CallWantsWhole { name: name.to_string() }),
            [Value::Number(n)] => n.as_i64().ok_or_else(|| ParseKind::CallWantsWhole { name: name.to_string() }),
            _ => Err(ParseKind::CallWantsWhole { name: name.to_string() }),
        };
        match name {
            "ObjectId" => Ok(object_id(&one_string("24 hex digits")?).ok_or(ParseKind::ObjectIdHex)?),
            "ISODate" | "Date" => match args.as_slice() {
                [Value::String(s)] => Ok(serde_json::json!({ "$date": { "$numberLong": iso_millis(s)?.to_string() } })),
                [Value::Number(n)] => n
                    .as_i64()
                    .map(|ms| serde_json::json!({ "$date": { "$numberLong": ms.to_string() } }))
                    .ok_or_else(|| ParseKind::DateWantsWhole { name: name.to_string() }.into()),
                _ => Err(ParseKind::DateWantsDate { name: name.to_string() }.into()),
            },
            "NumberLong" | "Long" => Ok(serde_json::json!({ "$numberLong": one_integer()?.to_string() })),
            "NumberInt" | "Int32" => {
                let int = i32::try_from(one_integer()?).map_err(|_| ParseKind::Int32 { name: name.to_string() })?;
                Ok(serde_json::json!({ "$numberInt": int.to_string() }))
            }
            "Double" => match args.as_slice() {
                [Value::Number(n)] => Ok(serde_json::json!({ "$numberDouble": double_text(n.as_f64().unwrap_or_default()) })),
                _ => Err(ParseKind::DoubleWantsNumber.into()),
            },
            "NumberDecimal" | "Decimal128" => {
                let text = match args.as_slice() {
                    [Value::Number(n)] => n.to_string(),
                    _ => one_string("a decimal")?,
                };
                Ok(serde_json::json!({ "$numberDecimal": text }))
            }
            "UUID" => {
                let uuid = one_string("a UUID")?;
                let hex: String = uuid.chars().filter(|c| *c != '-').collect();
                if hex.len() != 32 || !hex.chars().all(|c| c.is_ascii_hexdigit()) {
                    return Err(ParseKind::UuidHex.into());
                }
                Ok(serde_json::json!({ "$uuid": dashed(&hex.to_ascii_lowercase()) }))
            }
            "BinData" => match args.as_slice() {
                [Value::Number(subtype), Value::String(base64)] => {
                    let subtype = subtype.as_u64().filter(|s| *s <= 255).ok_or(ParseKind::BinDataSubtype)?;
                    Ok(serde_json::json!({ "$binary": { "base64": base64, "subType": format!("{subtype:02x}") } }))
                }
                _ => Err(ParseKind::BinDataArguments.into()),
            },
            "Timestamp" => {
                let (t, i) = match args.as_slice() {
                    [Value::Number(t), Value::Number(i)] => (t.as_u64(), i.as_u64()),
                    [Value::Object(map)] => (map.get("t").and_then(Value::as_u64), map.get("i").and_then(Value::as_u64)),
                    _ => (None, None),
                };
                match (t, i) {
                    (Some(t), Some(i)) => Ok(serde_json::json!({ "$timestamp": { "t": t, "i": i } })),
                    _ => Err(ParseKind::TimestampArguments.into()),
                }
            }
            "MinKey" if args.is_empty() => Ok(serde_json::json!({ "$minKey": 1 })),
            "MaxKey" if args.is_empty() => Ok(serde_json::json!({ "$maxKey": 1 })),
            _ => Err(ParseKind::UnknownConstructor { name: name.to_string() }.into()),
        }
    }
}

/// What was wrong with a constructor's arguments; [Parser::word] adds where.
struct Mistake(ParseKind);

impl From<ParseKind> for Mistake {
    fn from(kind: ParseKind) -> Self {
        Self(kind)
    }
}

fn key_char(c: char) -> bool {
    c.is_alphanumeric() || matches!(c, '_' | '$' | '.' | '-')
}

/// `2024-05-01`, `2024-05-01T10:00:00`, `2024-05-01T10:00:00.5+03:00`: what
/// mongosh's `ISODate` takes. Without a zone it is UTC, as there.
fn iso_millis(text: &str) -> Result<i64, Mistake> {
    use chrono::{DateTime, NaiveDate, NaiveDateTime};
    let text = text.trim();
    if let Ok(at) = DateTime::parse_from_rfc3339(text) {
        return Ok(at.timestamp_millis());
    }
    for format in ["%Y-%m-%dT%H:%M:%S%.f", "%Y-%m-%dT%H:%M", "%Y-%m-%d %H:%M:%S%.f"] {
        if let Ok(at) = NaiveDateTime::parse_from_str(text, format) {
            return Ok(at.and_utc().timestamp_millis());
        }
    }
    NaiveDate::parse_from_str(text, "%Y-%m-%d")
        .ok()
        .and_then(|day| day.and_hms_opt(0, 0, 0))
        .map(|at| at.and_utc().timestamp_millis())
        .ok_or_else(|| ParseKind::NotADate { text: text.to_string() }.into())
}

fn double_text(value: f64) -> String {
    if value.is_finite() && value.fract() == 0.0 && value.abs() < 1e16 {
        format!("{value:.1}")
    } else {
        value.to_string()
    }
}

/// A value in canonical Extended JSON, written as mongosh would show it and
/// [`parse`] reads it back: two-space indents, unquoted keys where they can be.
pub fn to_shell(value: &Value) -> String {
    let mut out = String::new();
    write_shell(value, Some(0), &mut out);
    out
}

/// The same on one line — `{ name: 1, at: -1 }` — for an index's keys.
pub fn to_shell_line(value: &Value) -> String {
    let mut out = String::new();
    write_shell(value, None, &mut out);
    out
}

/// `depth` is `None` on one line.
fn write_shell(value: &Value, depth: Option<usize>, out: &mut String) {
    let open = |out: &mut String, bracket: char| {
        out.push(bracket);
        out.push(if depth.is_some() { '\n' } else { ' ' });
    };
    let item_start = |out: &mut String| {
        if let Some(depth) = depth {
            out.push_str(&"  ".repeat(depth + 1));
        }
    };
    let item_end = |out: &mut String, last: bool| match (depth, last) {
        (Some(_), false) => out.push_str(",\n"),
        (Some(_), true) => out.push('\n'),
        (None, false) => out.push_str(", "),
        (None, true) => out.push(' '),
    };
    let close = |out: &mut String, bracket: char| {
        if let Some(depth) = depth {
            out.push_str(&"  ".repeat(depth));
        }
        out.push(bracket);
    };
    let inner = depth.map(|d| d + 1);
    match value {
        Value::Null => out.push_str("null"),
        Value::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        Value::Number(n) => out.push_str(&n.to_string()),
        Value::String(s) => out.push_str(&quoted(s)),
        Value::Array(items) if items.is_empty() => out.push_str("[]"),
        Value::Array(items) => {
            open(out, '[');
            for (i, item) in items.iter().enumerate() {
                item_start(out);
                write_shell(item, inner, out);
                item_end(out, i + 1 == items.len());
            }
            close(out, ']');
        }
        Value::Object(map) => {
            if let Some((_, special)) = special(map) {
                out.push_str(&special);
                return;
            }
            if map.is_empty() {
                out.push_str("{}");
                return;
            }
            open(out, '{');
            for (i, (key, item)) in map.iter().enumerate() {
                item_start(out);
                out.push_str(&shell_key(key));
                out.push_str(": ");
                write_shell(item, inner, out);
                item_end(out, i + 1 == map.len());
            }
            close(out, '}');
        }
    }
}

/// A value as the page draws it, a field to a line: what nests folds, the
/// rest is its mongosh text with its BSON type.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum Shown {
    Object { fields: Vec<(String, Shown)> },
    Array { items: Vec<Shown> },
    Value { text: String, bson: &'static str },
}

/// A document's fields, each as [`Shown`]; an empty object or array is a value, `{}` or `[]`.
pub fn fields(map: &Map<String, Value>) -> Vec<(String, Shown)> {
    map.iter().map(|(key, item)| (key.clone(), shown(item))).collect()
}

fn shown(value: &Value) -> Shown {
    match value {
        Value::Array(items) if !items.is_empty() => Shown::Array { items: items.iter().map(shown).collect() },
        Value::Object(map) if !map.is_empty() => match special(map) {
            Some((bson, text)) => Shown::Value { text, bson },
            None => Shown::Object { fields: fields(map) },
        },
        _ => Shown::Value {
            text: to_shell_line(value),
            bson: match value {
                Value::Null => "Null",
                Value::Bool(_) => "Boolean",
                Value::Number(_) => "Number",
                Value::String(_) => "String",
                Value::Array(_) => "Array",
                Value::Object(_) => "Object",
            },
        },
    }
}

/// A BSON type that Extended JSON wraps in `{ "$…": … }`: its name and its constructor.
fn special(map: &Map<String, Value>) -> Option<(&'static str, String)> {
    if map.len() != 1 {
        return None;
    }
    let (tag, inner) = map.iter().next()?;
    let text = |v: &Value| v.as_str().map(str::to_string);
    Some(match tag.as_str() {
        "$oid" => ("ObjectId", format!("ObjectId({})", quoted(&text(inner)?))),
        "$numberInt" => ("Int32", text(inner)?),
        "$numberLong" => ("Int64", format!("NumberLong({})", text(inner)?)),
        "$numberDouble" => ("Double", text(inner)?),
        "$numberDecimal" => ("Decimal128", format!("NumberDecimal({})", quoted(&text(inner)?))),
        "$date" => {
            let millis: i64 = match inner {
                Value::Object(m) => m.get("$numberLong").and_then(Value::as_str)?.parse().ok()?,
                Value::String(s) => iso_millis(s).ok()?,
                Value::Number(n) => n.as_i64()?,
                _ => return None,
            };
            let text = match chrono::DateTime::from_timestamp_millis(millis) {
                Some(at) => format!("ISODate({})", quoted(&at.format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string())),
                None => format!("Date({millis})"),
            };
            ("Date", text)
        }
        "$binary" => {
            let base64 = inner.get("base64").and_then(Value::as_str)?;
            let subtype = inner.get("subType").and_then(Value::as_str)?;
            match (subtype, uuid_of(base64)) {
                ("04", Some(uuid)) => ("UUID", format!("UUID({})", quoted(&uuid))),
                _ => ("Binary", format!("BinData({}, {})", u8::from_str_radix(subtype, 16).ok()?, quoted(base64))),
            }
        }
        "$regularExpression" => {
            let pattern = inner.get("pattern").and_then(Value::as_str)?;
            let options = inner.get("options").and_then(Value::as_str)?;
            ("RegExp", format!("/{}/{options}", escape_slashes(pattern)))
        }
        "$timestamp" => ("Timestamp", format!("Timestamp({{ t: {}, i: {} }})", inner.get("t")?, inner.get("i")?)),
        "$minKey" => ("MinKey", "MinKey()".into()),
        "$maxKey" => ("MaxKey", "MaxKey()".into()),
        "$undefined" => ("Undefined", "undefined".into()),
        _ => return None,
    })
}

/// A pattern between `/…/`: a `/` escaped unless it already is.
fn escape_slashes(pattern: &str) -> String {
    let mut out = String::with_capacity(pattern.len());
    let mut escaped = false;
    for c in pattern.chars() {
        if c == '/' && !escaped {
            out.push('\\');
        }
        out.push(c);
        escaped = c == '\\' && !escaped;
    }
    out
}

/// Sixteen bytes in base64 as a dashed UUID.
fn uuid_of(base64: &str) -> Option<String> {
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD.decode(base64).ok()?;
    if bytes.len() != 16 {
        return None;
    }
    Some(dashed(&bytes.iter().map(|b| format!("{b:02x}")).collect::<String>()))
}

/// 32 hex digits as `8-4-4-4-12`.
fn dashed(hex: &str) -> String {
    format!("{}-{}-{}-{}-{}", &hex[0..8], &hex[8..12], &hex[12..16], &hex[16..20], &hex[20..32])
}

fn quoted(text: &str) -> String {
    Value::String(text.to_string()).to_string()
}

fn shell_key(key: &str) -> String {
    let mut chars = key.chars();
    let plain = chars.next().is_some_and(|c| c.is_alphabetic() || c == '_' || c == '$') && chars.all(|c| c.is_alphanumeric() || c == '_' || c == '$');
    if plain { key.to_string() } else { quoted(key) }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_uri_is_one_of_the_two_schemes_with_a_host() {
        assert!(validate_uri("mongodb://localhost:27017").is_ok());
        assert!(validate_uri("  mongodb+srv://u:p@cluster0.example.net/db?retryWrites=true ").is_ok());
        assert!(validate_uri("mongodb://u:p@/db").is_err());
        assert!(validate_uri("mongodb://").is_err());
        assert!(validate_uri("postgres://localhost").is_err());
        assert!(validate_uri("localhost:27017").is_err());
        // A reserved character in the password, unencoded: the driver would not read it, and the mask would miss it.
        for uri in ["mongodb://u:pa/ss@h", "mongodb://u:p?ss@h", "mongodb://u:p@ss@h", "mongodb://u:p:ss@h", "mongodb://u/x:p@h", "mongodb://h:", "mongodb://admin:2024?Spring@db.example.com", "mongodb://ad?min:pw@h", "mongodb://h/?tlsCertificateKeyFilePassword=pa&ss"] {
            assert!(matches!(validate_uri(uri), Err(MongoError::BadUri(m)) if m.contains("percent-encode")), "{uri}");
        }
        assert!(validate_uri("mongodb://u:pa%2Fss@h/db?authSource=admin").is_ok());
        assert!(validate_uri("mongodb://[::1]:27017,[::2],h2:27018/?w=1").is_ok());
        assert!(validate_uri("mongodb://u@h").is_ok());
        assert!(validate_uri("mongodb://h/?").is_ok(), "no options at all");
    }

    #[test]
    fn the_password_and_secret_options_are_masked_and_nothing_else() {
        assert_eq!(redact_uri("mongodb://admin:s3cr3t@db1:27017,db2/app?authSource=admin"), "mongodb://admin:•••@db1:27017,db2/app?authSource=admin");
        // An `@` in the password, encoded or not, takes the host from the last one.
        assert_eq!(redact_uri("mongodb://u:p@ss@h"), "mongodb://u:•••@h");
        assert_eq!(redact_uri("mongodb://u@h/?authMechanism=MONGODB-X509"), "mongodb://u@h/?authMechanism=MONGODB-X509");
        assert_eq!(
            redact_uri("mongodb+srv://h/?authMechanismProperties=AWS_SESSION_TOKEN:abc&tlsCertificateKeyFilePassword=x&w=1"),
            "mongodb+srv://h/?authMechanismProperties=•••&tlsCertificateKeyFilePassword=•••&w=1"
        );
        assert_eq!(redact_uri("mongodb://localhost"), "mongodb://localhost");
        assert!(!redact_uri("mongodb://a:hunter2@h?x=1").contains("hunter2"));
        // The user is taken from the last `@` before the options, as the driver takes it: a `/` in the password stays masked.
        assert_eq!(redact_uri("mongodb://u:pa/ss@h/db?w=1"), "mongodb://u:•••@h/db?w=1");
        assert_eq!(redact_uri("mongodb://h/db?w=1&x=@y"), "mongodb://h/db?w=1&x=@y");
    }

    #[test]
    fn mongosh_syntax_reads_as_extended_json() {
        let parsed = parse(r#"{ name: 'Ann', "the age": 42, big: 9007199254740993, ratio: 0.5, tags: ['a', "b",], on: true, gone: null, }"#).unwrap();
        assert_eq!(parsed, json!({ "name": "Ann", "the age": 42, "big": 9007199254740993i64, "ratio": 0.5, "tags": ["a", "b"], "on": true, "gone": null }));
        // Operators and dotted paths are keys as typed.
        assert_eq!(parse("{ $or: [{ 'a.b': { $gte: -3 } }, { a.c: { $exists: false } }] }").unwrap(), json!({ "$or": [{ "a.b": { "$gte": -3 } }, { "a.c": { "$exists": false } }] }));
        assert_eq!(parse("1e3").unwrap(), json!(1000.0));
        assert_eq!(parse(r#""a\"b\né""#).unwrap(), json!("a\"b\né"));
        assert_eq!(parse(r"'it\'s'").unwrap(), json!("it's"));
    }

    #[test]
    fn constructors_read_as_their_wrappers() {
        assert_eq!(parse("ObjectId('65F0A1B2C3D4E5F6A7B8C9D0')").unwrap(), json!({ "$oid": "65f0a1b2c3d4e5f6a7b8c9d0" }));
        assert_eq!(parse("ISODate('2024-05-01T10:00:00Z')").unwrap(), json!({ "$date": { "$numberLong": "1714557600000" } }));
        assert_eq!(parse("new Date('2024-05-01')").unwrap(), json!({ "$date": { "$numberLong": "1714521600000" } }));
        assert_eq!(parse("ISODate('2024-05-01T13:00:00+03:00')").unwrap(), parse("ISODate('2024-05-01T10:00:00')").unwrap());
        assert_eq!(parse("Date(5)").unwrap(), json!({ "$date": { "$numberLong": "5" } }));
        assert_eq!(parse("NumberLong(5)").unwrap(), json!({ "$numberLong": "5" }));
        assert_eq!(parse("Long('-7')").unwrap(), json!({ "$numberLong": "-7" }));
        assert_eq!(parse("NumberInt('5')").unwrap(), json!({ "$numberInt": "5" }));
        assert_eq!(parse("Double(5)").unwrap(), json!({ "$numberDouble": "5.0" }));
        assert_eq!(parse("NumberDecimal('1.10')").unwrap(), json!({ "$numberDecimal": "1.10" }));
        assert_eq!(parse("UUID('0123456789ABCDEF0123456789abcdef')").unwrap(), json!({ "$uuid": "01234567-89ab-cdef-0123-456789abcdef" }));
        assert_eq!(parse("BinData(0, 'AQI=')").unwrap(), json!({ "$binary": { "base64": "AQI=", "subType": "00" } }));
        assert_eq!(parse("Timestamp(1700000000, 2)").unwrap(), json!({ "$timestamp": { "t": 1700000000u64, "i": 2 } }));
        assert_eq!(parse("Timestamp({ t: 1, i: 2 })").unwrap(), json!({ "$timestamp": { "t": 1, "i": 2 } }));
        assert_eq!(parse("/^ann\\/b/mi").unwrap(), json!({ "$regularExpression": { "pattern": "^ann/b", "options": "im" } }));
        assert_eq!(parse(r"/a\\/").unwrap(), json!({ "$regularExpression": { "pattern": r"a\\", "options": "" } }), "an escaped backslash does not escape the closing slash");
        assert_eq!(parse(r"/\d+\./").unwrap(), json!({ "$regularExpression": { "pattern": r"\d+\.", "options": "" } }));
        assert!(parse(r"/a\").is_err());
        assert_eq!(parse("[MinKey(), MaxKey(), undefined, -Infinity, NaN]").unwrap(), json!([{ "$minKey": 1 }, { "$maxKey": 1 }, { "$undefined": true }, { "$numberDouble": "-Infinity" }, { "$numberDouble": "NaN" }]));
    }

    #[test]
    fn a_mistake_says_where_and_what() {
        let error = parse("{\n  a: 1\n  b: 2 }").unwrap_err();
        assert_eq!((error.line, error.column), (3, 3), "{error}");
        assert_eq!(error.kind, ParseKind::ListSeparator { close: '}' }, "{error}");
        assert!(matches!(parse("{ a: Ann }").unwrap_err().kind, ParseKind::NotAValue { .. }));
        assert_eq!(parse("ObjectId('abc')").unwrap_err().kind, ParseKind::ObjectIdHex);
        assert!(matches!(parse("NumberInt(5000000000)").unwrap_err().kind, ParseKind::Int32 { .. }));
        assert!(matches!(parse("ISODate('yesterday')").unwrap_err().kind, ParseKind::NotADate { .. }));
        assert!(matches!(parse("Code('x')").unwrap_err().kind, ParseKind::UnknownConstructor { .. }));
        assert!(matches!(parse("/a/q").unwrap_err().kind, ParseKind::RegexOption { found: 'q' }));
        assert!(parse("{ a: 1 } x").is_err());
        assert!(parse("'open").is_err());
        assert!(parse("").is_err());
    }

    #[test]
    fn the_shapes_each_place_takes() {
        assert!(parse_document("  ", Shape::Filter).unwrap().is_empty());
        assert_eq!(parse_document("{ a: 1 }", Shape::Filter).unwrap()["a"], json!(1));
        // The box the text was typed in says what it was; the refusal says the shape.
        assert!(matches!(parse_document("[1]", Shape::Filter).unwrap_err(), MongoError::WrongShape(Shape::Filter)));
        let bad = parse_document("{ a: }", Shape::Sort).unwrap_err().to_string();
        assert_eq!(bad, "line 1, column 6: unexpected '}'", "{bad}");

        assert_eq!(parse_documents("{ a: 1 }").unwrap().len(), 1);
        assert_eq!(parse_documents("[{ a: 1 }, { a: 2 }]").unwrap().len(), 2);
        assert!(parse_documents("[]").is_err());
        assert!(parse_documents("[{ a: 1 }, 2]").is_err());
        assert!(parse_documents("3").is_err());

        assert!(parse_pipeline("").unwrap().is_empty());
        assert_eq!(parse_pipeline("{ $match: {} }").unwrap().len(), 1);
        assert_eq!(parse_pipeline("[{ $match: {} }, { $limit: 5 }]").unwrap().len(), 2);
        assert!(parse_pipeline("[1]").is_err());
        assert!(parse_pipeline("'x'").is_err());
    }

    #[test]
    fn a_document_is_written_as_mongosh_shows_it() {
        let canonical = json!({
            "_id": { "$oid": "65f0a1b2c3d4e5f6a7b8c9d0" },
            "name": "Ann \"A\"",
            "n32": { "$numberInt": "5" },
            "n64": { "$numberLong": "5" },
            "dbl": { "$numberDouble": "5.0" },
            "dec": { "$numberDecimal": "1.10" },
            "at": { "$date": { "$numberLong": "1714557600000" } },
            "id": { "$binary": { "base64": "ASNFZ4mrze8BI0VniavN7w==", "subType": "04" } },
            "bin": { "$binary": { "base64": "AQI=", "subType": "00" } },
            "re": { "$regularExpression": { "pattern": "a/b", "options": "i" } },
            "ts": { "$timestamp": { "t": 1, "i": 2 } },
            "the key": [],
            "empty": {},
            "list": [{ "$numberInt": "1" }, true, null],
        });
        let text = to_shell(&canonical);
        assert_eq!(
            text,
            r#"{
  _id: ObjectId("65f0a1b2c3d4e5f6a7b8c9d0"),
  name: "Ann \"A\"",
  n32: 5,
  n64: NumberLong(5),
  dbl: 5.0,
  dec: NumberDecimal("1.10"),
  at: ISODate("2024-05-01T10:00:00.000Z"),
  id: UUID("01234567-89ab-cdef-0123-456789abcdef"),
  bin: BinData(0, "AQI="),
  re: /a\/b/i,
  ts: Timestamp({ t: 1, i: 2 }),
  "the key": [],
  empty: {},
  list: [
    1,
    true,
    null
  ]
}"#
        );
    }

    /// What makes editing safe: a document written out and read back is the
    /// same BSON — every wrapper either survives or becomes the one the driver
    /// reads as the same type.
    #[test]
    fn a_written_document_reads_back_as_the_same_types() {
        let back = parse(&to_shell(&json!({
            "n32": { "$numberInt": "5" },
            "n64": { "$numberLong": "5" },
            "dbl": { "$numberDouble": "5.0" },
            "big": { "$numberDouble": "1e+300" },
            "at": { "$date": { "$numberLong": "1714557600123" } },
            "oid": { "$oid": "65f0a1b2c3d4e5f6a7b8c9d0" },
        })))
        .unwrap();
        assert_eq!(back["n32"], json!(5));
        assert!(back["n32"].as_i64().is_some(), "an integer stays an integer");
        assert_eq!(back["n64"], json!({ "$numberLong": "5" }));
        assert!(back["dbl"].is_f64(), "5.0 stays a double: {}", back["dbl"]);
        assert_eq!(back["big"].as_f64(), Some(1e300));
        assert_eq!(back["at"], json!({ "$date": { "$numberLong": "1714557600123" } }));
        assert_eq!(back["oid"], json!({ "$oid": "65f0a1b2c3d4e5f6a7b8c9d0" }));
        // A pattern as the server keeps it, written and read back unchanged: a document holding one can be saved.
        for pattern in ["a/b", r"a\\", r"a\\/b", r"^\d+\.\w", ""] {
            let regex = json!({ "$regularExpression": { "pattern": pattern, "options": "i" } });
            assert_eq!(parse(&to_shell(&regex)).unwrap(), regex, "{pattern}");
        }
        // A slash the server keeps escaped is not escaped again: it reads back as the same regex.
        let kept = json!({ "$regularExpression": { "pattern": r"a\/b", "options": "" } });
        assert_eq!(to_shell(&kept), r"/a\/b/");
        assert!(parse(&to_shell(&kept)).is_ok());
    }

    #[test]
    fn escapes_read_as_javascript_reads_them() {
        let read = |text: &str| parse(text).map(|v| v.as_str().map(String::from)).unwrap_or_else(|e| panic!("{text}: {e}"));
        for (text, wanted) in [
            (r"'\x41\x7e'", "A~"),
            (r"'\v\0x'", "\u{b}\u{0}x"),
            (r"'\u00e9\u{1F600}\u{41}'", "é😀A"),
            // As JSON writes an emoji: a surrogate pair is one character.
            (r#""\ud83d\ude00""#, "😀"),
            (r#""\uD83D\uDE00!""#, "😀!"),
            (r"'\uD83D\u{DE00}'", "😀"),
            (r"'\u{D83D}\u{DE00}'", "😀"),
            (r#"'\'\"\\\/\q'"#, "'\"\\/q"),
            ("'a\\\nb\\\r\nc'", "abc"),
        ] {
            assert_eq!(read(text).as_deref(), Some(wanted), "{text}");
        }
        for (text, why) in [
            (r"'\x4'", "two hex digits after \\x"),
            (r"'\xZZ'", "two hex digits after \\x"),
            (r"'\x+1'", "two hex digits after \\x"),
            (r"'\u+041'", "four hex digits after \\u"),
            (r"'\u12'", "four hex digits after \\u"),
            (r"'\u{}'", "expected hex digits and a closing brace after \\u"),
            (r"'\u{41'", "expected hex digits and a closing brace after \\u"),
            (r"'\u{110000}'", "the character code 110000 is past the last one"),
            (r"'\ud83d'", "\\uD83D is half of a pair"),
            (r"'\ud83d\u0041'", "\\uD83D is half of a pair"),
            (r"'\u{D83D}\u{41}'", "\\uD83D is half of a pair"),
            (r"'\ude00'", "\\uDE00 is half of a pair"),
            (r"'\1'", "an octal escape"),
            (r"'\01'", "an octal escape"),
        ] {
            let refused = parse(text).unwrap_err();
            assert!(refused.kind.to_string().contains(why), "{text}: {refused}");
        }
        // What is written reads back as itself.
        let odd = "\u{0}\u{b}\u{8}é😀\\'\"";
        assert_eq!(parse(&to_shell(&json!(odd))).unwrap(), json!(odd));
    }

    #[test]
    fn values_nest_as_deep_as_the_server_takes_and_no_deeper() {
        let nested = |open: &str, close: &str, n: usize| format!("{}1{}", open.repeat(n), close.repeat(n));
        assert!(parse(&nested("[", "]", MAX_DEPTH - 1)).is_ok());
        assert!(parse(&nested("{ a: ", " }", MAX_DEPTH - 1)).is_ok());
        let deeper = parse(&nested("[", "]", MAX_DEPTH)).unwrap_err();
        assert_eq!((deeper.column, deeper.kind), (MAX_DEPTH + 1, ParseKind::TooDeep { max: MAX_DEPTH }));
        // Through a constructor's arguments too, and a paste far past it is refused, not run out of stack.
        assert!(matches!(parse(&nested("NumberInt(", ")", MAX_DEPTH + 1)).unwrap_err().kind, ParseKind::TooDeep { .. }));
        assert!(matches!(parse(&"[".repeat(1_000_000)).unwrap_err().kind, ParseKind::TooDeep { .. }));
        // Siblings are not depth.
        assert!(parse(&format!("[{}]", vec!["[1]"; 1000].join(","))).is_ok());
    }

    #[test]
    fn a_pipeline_that_writes_is_told_by_its_stage() {
        let stages = |text| parse_pipeline(text).unwrap();
        assert_eq!(writing_stage(&stages("[{ $match: { a: 1 } }, { $out: 'copy' }]")), Some("$out"));
        assert_eq!(writing_stage(&stages("{ $merge: { into: 'copy' } }")), Some("$merge"));
        // A field or a value named so is not a stage.
        assert_eq!(writing_stage(&stages("[{ $match: { $out: 1 } }, { $project: { '$merge': 1 } }, { $set: { s: '$out' } }]")), None);
        assert_eq!(writing_stage(&[]), None);
    }

    #[test]
    fn one_line_for_an_index() {
        assert_eq!(to_shell_line(&json!({ "name": { "$numberInt": "1" }, "at": { "$numberInt": "-1" } })), "{ name: 1, at: -1 }");
        assert_eq!(to_shell_line(&json!({ "a": [1, { "b": "x" }], "e": {} })), "{ a: [ 1, { b: \"x\" } ], e: {} }");
    }

    #[test]
    fn fields_are_set_by_their_paths_with_the_types_they_were_written_in() {
        let one = |keys: &[&str], text: &str| FieldChange { path: keys.iter().map(|key| key.to_string()).collect(), text: text.into() };
        let set = |changes: &[FieldChange]| set_fields(changes).map(Value::Object);
        assert_eq!(set(&[one(&["op", "tags", "0"], "NumberLong(5)"), one(&["name"], "'Bea'")]).unwrap(), json!({ "$set": { "op.tags.0": { "$numberLong": "5" }, "name": "Bea" } }));
        assert!(matches!(set(&[]), Err(MongoError::WrongShape(Shape::ChangeNeedsField))));
        assert!(matches!(set(&[one(&["name"], "1"), one(&["_id"], "1")]), Err(MongoError::IdChanged)));
        assert!(matches!(set(&[one(&["_id", "part"], "1")]), Err(MongoError::IdChanged)));
        for keys in [&[][..], &["a.b"], &["$inc"], &["op", ""]] {
            assert!(matches!(set(&[one(keys, "1")]), Err(MongoError::WrongShape(Shape::FieldToEdit))), "{keys:?}");
        }
        let error = set(&[one(&["name"], "'ok'"), one(&["op", "n"], "Bea")]).unwrap_err();
        assert_eq!(error.to_string(), "the value for op.n is not one mongosh reads — line 1, column 1", "{error}");
    }

    #[test]
    fn a_condition_joins_the_filter_and_a_second_value_of_a_field_goes_under_and() {
        let keys = |keys: &[&str]| keys.iter().map(|key| key.to_string()).collect::<Vec<_>>();
        let add = |filter: &str, path: &[&str], text: &str, exclude: bool| add_condition(filter, &keys(path), text, exclude);
        assert_eq!(add("", &["name"], "\"Ann\"", false).unwrap(), "{ name: \"Ann\" }");
        let both = add("{ name: 'Ann' }", &["tags", "n"], "NumberLong(5)", true).unwrap();
        assert_eq!(both, "{ name: \"Ann\", \"tags.n\": { $ne: NumberLong(5) } }");
        assert_eq!(add(&both, &["name"], "'Ann'", false).unwrap(), both);
        let and = add(&both, &["name"], "'Bea'", true).unwrap();
        assert_eq!(and, "{ name: \"Ann\", \"tags.n\": { $ne: NumberLong(5) }, $and: [ { name: { $ne: \"Bea\" } } ] }");
        assert_eq!(add(&and, &["name"], "'Bea'", true).unwrap(), and);
        assert!(matches!(add("{ name: 1, $and: 2 }", &["name"], "3", false), Err(MongoError::WrongShape(Shape::AndNeedsConditions))));
        assert!(matches!(add("{ name", &["name"], "1", false), Err(MongoError::BadInput(_))));
        assert!(matches!(add("", &["a.b"], "1", false), Err(MongoError::WrongShape(Shape::FieldToSearch))));
        assert!(add("", &["op", "n"], "Bea", false).unwrap_err().to_string().starts_with("the value for op.n is not one"));
    }

    #[test]
    fn fields_fold_what_nests_and_name_the_rest() {
        let doc = json!({
            "_id": { "$oid": "65f0a1b2c3d4e5f6a7b8c9d0" },
            "n": { "$numberLong": "5" },
            "ok": true,
            "tags": ["a", null],
            "op": { "at": { "$date": { "$numberLong": "0" } } },
            "none": [],
            "empty": {},
        });
        let shown = serde_json::to_value(fields(doc.as_object().unwrap())).unwrap();
        let value = |text: &str, bson: &str| json!({ "kind": "value", "text": text, "bson": bson });
        assert_eq!(
            shown,
            json!([
                ["_id", value("ObjectId(\"65f0a1b2c3d4e5f6a7b8c9d0\")", "ObjectId")],
                ["n", value("NumberLong(5)", "Int64")],
                ["ok", value("true", "Boolean")],
                ["tags", { "kind": "array", "items": [value("\"a\"", "String"), value("null", "Null")] }],
                ["op", { "kind": "object", "fields": [["at", value("ISODate(\"1970-01-01T00:00:00.000Z\")", "Date")]] }],
                ["none", value("[]", "Array")],
                ["empty", value("{}", "Object")],
            ])
        );
    }

    #[test]
    fn a_view_carries_no_password() {
        let connection = Connection { id: "c1".into(), name: "Prod".into(), uri: "mongodb://root:pw@h".into(), agent: false };
        let view = ConnectionView::from(&connection);
        assert_eq!(view.address, "mongodb://root:•••@h");
        assert!(!serde_json::to_string(&view).unwrap().contains("pw@"));
    }
}

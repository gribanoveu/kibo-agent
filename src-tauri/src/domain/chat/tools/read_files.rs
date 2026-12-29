//! What the agent has read, so a write is checked against what it saw.

use super::*;

use crate::domain::llm::llm::{LlmMessage, LlmRole};

/// What the agent has read, and what the file looked like when it did.
///
/// One registry answers two questions that would otherwise be separate
/// features. A write to a path with no entry is a write to a file the agent
/// never looked at; a write to a path whose content no longer hashes the same
/// is a write over somebody else's change. Both destroy work, and both are the
/// same lookup.
///
/// Owned by the caller and passed in, so the executor itself stays stateless —
/// the same arrangement the turn's todo list uses. It has to survive an
/// approval pause, or every approved write would come back as "the file
/// changed".
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadFiles {
    /// Keyed by root-relative path, the spelling every tool reports.
    seen: std::collections::HashMap<String, FileRead>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FileRead {
    /// Of the whole file as it was on disk, not of the slice returned.
    /// A string, not a `u64`: the checkpoint crosses the webview during an
    /// approval, and a JSON number there is a JS double — it comes back rounded
    /// and every approved write reads as "changed on disk".
    hash: String,
    /// Whether the agent has seen all of it. A partial read is enough to place
    /// an anchored edit — the anchor's uniqueness and this hash cover the rest
    /// — but not to replace the file wholesale: overwriting 500 lines having
    /// read 50 destroys 450 nobody looked at.
    whole: bool,
}

/// Why a write was refused before it touched the disk.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WriteBlocked {
    NeverRead,
    /// Read, but only in part, where the whole file was needed.
    ReadInPart,
    ChangedSinceRead,
}

impl ReadFiles {
    /// Records what a read saw. `content` is the whole file, whatever slice of
    /// it was returned.
    ///
    /// A slice of a file already read whole, and unchanged since, leaves it
    /// read whole: the agent still knows all of it. Downgrading it stranded a
    /// delete — "read it in full" — behind a full read that repeating would
    /// not show again.
    pub fn record(&mut self, path: &str, content: &str, whole: bool) {
        self.keep(path.to_string(), FileRead { hash: hash(content), whole });
    }

    /// The reads of calls that ran beside each other, each with a record of
    /// its own, taken in the order they were asked — as if they had run one
    /// after another.
    pub fn merge(&mut self, other: ReadFiles) {
        for (path, read) in other.seen {
            self.keep(path, read);
        }
    }

    fn keep(&mut self, path: String, read: FileRead) {
        let known = self.seen.get(&path).is_some_and(|seen| seen.whole && seen.hash == read.hash);
        self.seen.insert(path, FileRead { whole: read.whole || known, ..read });
    }

    /// Whether the agent may write `current` at `path`, or why not.
    ///
    /// `require_whole` is the difference between an anchored edit and a
    /// wholesale replacement. An edit needs no read at all: its anchor has to
    /// match the file exactly and once, so text the agent never saw cannot be
    /// hit — and the read it would have to make first costs a round, most
    /// often after a grep that already showed it the line.
    pub fn check(&self, path: &str, current: &str, require_whole: bool) -> Result<(), WriteBlocked> {
        let Some(seen) = self.seen.get(path) else {
            return if require_whole { Err(WriteBlocked::NeverRead) } else { Ok(()) };
        };
        if seen.hash != hash(current) {
            return Err(WriteBlocked::ChangedSinceRead);
        }
        if require_whole && !seen.whole {
            return Err(WriteBlocked::ReadInPart);
        }
        Ok(())
    }

    /// After a successful write the agent knows what it just put there, so the
    /// next write to the same path must not be refused as stale. `whole` says
    /// whether it now knows the entire file: true after a replacement, and
    /// unchanged after an edit, which taught it nothing about the parts it had
    /// not read.
    pub fn record_write(&mut self, path: &str, content: &str, whole: bool) {
        let whole = whole || self.seen.get(path).is_some_and(|s| s.whole);
        self.record(path, content, whole);
    }

    /// The model no longer has the text in front of it — its read was cleared
    /// from the history to save context — so it no longer knows the whole
    /// file. An anchored edit still checks itself; a wholesale replacement
    /// would be written from memory.
    pub fn forget_whole(&mut self, path: &str) {
        if let Some(read) = self.seen.get_mut(path) {
            read.whole = false;
        }
    }

    /// A move changes where a file is, not what is in it, so what was read
    /// follows it — a file, or everything read under a directory. Otherwise
    /// the file has to be read again at its new path before it can be
    /// changed, which checks nothing.
    pub fn moved(&mut self, from: &str, to: &str) {
        let under = format!("{from}/");
        let paths: Vec<String> = self.seen.keys().filter(|p| *p == from || p.starts_with(&under)).cloned().collect();
        for path in paths {
            if let Some(read) = self.seen.remove(&path) {
                self.seen.insert(format!("{to}{}", &path[from.len()..]), read);
            }
        }
    }
}

/// A file the history shows read whole: the path as the model named it, and
/// the text that read handed over.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WholeRead {
    pub path: String,
    pub content: String,
}

/// Every whole-file read the conversation still carries, oldest first: the
/// last read of each path, where nothing has changed the file since.
///
/// A turn starts its registry from these, so a file read in the turn before
/// counts — the text is still in the history the model sends back, and asking
/// for it again costs a round and teaches it nothing. Only what the model can
/// still see: a result cleared to a stub, folded into a summary or dropped by
/// a rewind is not in the history, and the read it was is not here either.
///
/// A read is the file byte for byte only where it was asked for whole: one
/// with `startLine`/`endLine` — even one that came back with every line — is
/// rejoined from lines with a newline added, and a `paths` block sits under
/// its own header then, while the hash a write is checked against is of the
/// file on disk. Those are left out.
///
/// A change the agent itself wrote after the read takes it back: the history
/// holds the text from before that change, and its own successful write is
/// not somebody else's edit to warn about. A write that did nothing — an
/// error, a refusal — left the file as it was read. `callTool` unfolds to
/// the call inside it, as everywhere the history is read.
pub fn whole_reads(history: &[LlmMessage]) -> Vec<WholeRead> {
    let mut out: Vec<WholeRead> = Vec::new();
    for (index, message) in history.iter().enumerate() {
        if message.role != LlmRole::Tool {
            continue;
        }
        let Some(text) = message.content.as_deref() else { continue };
        let Some(id) = message.tool_call_id.as_deref() else { continue };
        let Some(call) = history[..index].iter().rev().flat_map(|m| &m.tool_calls).find(|c| c.id == id) else {
            continue;
        };
        let call = crate::domain::chat::call_tool::resolved(call);
        let args = serde_json::from_str::<serde_json::Value>(&call.arguments).unwrap_or(serde_json::Value::Null);
        let changed = changed_paths(&call.name, &args);
        if !changed.is_empty() {
            if !did_nothing(text) {
                out.retain(|read| !changed.contains(&read.path));
            }
            continue;
        }
        if call.name != "readFile" || range_asked(&args) {
            continue;
        }
        let Some(content) = whole_content(text) else { continue };
        let Some(path) = args.get("path").and_then(serde_json::Value::as_str).filter(|p| !p.is_empty()) else { continue };
        out.retain(|read| read.path != path);
        out.push(WholeRead { path: path.to_string(), content });
    }
    out
}

/// The paths a call changed, as its arguments name them: `writeFile` and
/// `editFile` replace text, `delete` removes the file, `move` takes it to
/// another path. Anything else changes nothing a read could vouch for.
fn changed_paths(tool: &str, args: &serde_json::Value) -> Vec<String> {
    let named = |key: &str| args.get(key).and_then(serde_json::Value::as_str).map(str::to_string);
    match tool {
        "writeFile" | "editFile" | "delete" => named("path").into_iter().collect(),
        "move" => named("path").into_iter().chain(named("newPath")).collect(),
        _ => Vec::new(),
    }
}

/// Whether the call did nothing at all: it failed, the user refused it, or
/// the turn stopped before it ran.
fn did_nothing(result: &str) -> bool {
    [TOOL_ERROR_PREFIX, TOOL_DENIED_PREFIX, TOOL_NOT_RUN_PREFIX]
        .iter()
        .any(|prefix| result.starts_with(prefix))
}

/// Whether the read asked for a range: its text is what is between them,
/// never the file as it is.
fn range_asked(args: &serde_json::Value) -> bool {
    ["startLine", "endLine"].iter().any(|key| args.get(*key).is_some_and(|value| !value.is_null()))
}

/// The file itself, where the text of a read handed over every line of it:
/// `All N lines:\n<content>`, or the note an empty file leaves. A slice, a
/// read stopped at the limit, an outline, an error and a cleared result all
/// say so in their first line and are not the file.
fn whole_content(text: &str) -> Option<String> {
    if text == "The file is empty." {
        return Some(String::new());
    }
    let (head, body) = text.split_once(":\n")?;
    let count = head.strip_prefix("All ")?.strip_suffix(" lines")?;
    if count.is_empty() || !count.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    Some(body.to_string())
}

/// Not persisted anywhere, so a non-cryptographic hash with no stability
/// guarantee across releases is enough. It detects an edit made behind the
/// agent's back, not a forgery.
fn hash(content: &str) -> String {
    use std::hash::{Hash, Hasher};
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    content.hash(&mut hasher);
    format!("{:016x}", hasher.finish())
}

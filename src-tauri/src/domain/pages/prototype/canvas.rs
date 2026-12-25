//! The model owns canvas.json. An old HTML presentation stays a single web
//! frame until the chat actually supplies a canvas.
use std::collections::{BTreeMap, BTreeSet, HashSet};

use serde::{Deserialize, Serialize};
use thiserror::Error;

use super::Manifest;

#[derive(Debug, Serialize, Deserialize, PartialEq, Eq, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Deck,
    Mobile,
    Web,
}

#[derive(Debug, Serialize, Deserialize, PartialEq, Eq, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub enum StatusBar {
    Light,
    Dark,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct FrameSpec {
    id: String,
    title: String,
    status_bar: Option<StatusBar>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct Document {
    kind: Kind,
    frames: Vec<FrameSpec>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Source {
    Html(String),
    Module(String),
}

#[derive(Debug)]
pub struct Frame {
    pub id: String,
    pub title: String,
    pub status_bar: Option<StatusBar>,
    pub source: Source,
}

#[derive(Debug)]
pub struct Canvas {
    pub kind: Kind,
    pub frames: Vec<Frame>,
}

#[derive(Debug, Error)]
pub enum CanvasError {
    #[error("canvas.json: {0}")]
    Json(#[from] serde_json::Error),
    #[error("canvas.json: add at least one frame")]
    Empty,
    #[error("canvas.json: {0:?} must be a portable file stem using letters A-Z, a-z, digits, '-' or '_'")]
    InvalidId(String),
    #[error("canvas.json: frame id {0:?} is repeated (case insensitive)")]
    Duplicate(String),
    #[error("canvas.json: give frame {0:?} a title")]
    MissingTitle(String),
    #[error("canvas.json: statusBar on {0:?} is only for mobile frames")]
    UnexpectedStatusBar(String),
}

// The .jsx suffix does not make a Windows device name a usable file.
fn valid_id(id: &str) -> bool {
    if id.is_empty()
        || id.len() > 251
        || !id.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
    {
        return false;
    }
    !matches!(
        id.to_ascii_uppercase().as_bytes(),
        b"CON"
            | b"PRN"
            | b"AUX"
            | b"NUL"
            | [b'C', b'O', b'M', b'1'..=b'9']
            | [b'L', b'P', b'T', b'1'..=b'9']
    )
}

impl Canvas {
    pub fn html(page: String, title: String) -> Self {
        Self {
            kind: Kind::Web,
            frames: vec![Frame { id: "index".into(), title, status_bar: None, source: Source::Html(page) }],
        }
    }

    /// None means the file is absent. A broken file must surface its error
    /// even if there is a previous HTML presentation.
    pub fn read(json: Option<&str>, last: Option<&Manifest>) -> Result<Option<Self>, CanvasError> {
        let Some(json) = json else {
            return Ok(last.map(|m| Self::html(m.page.clone(), m.title.clone())));
        };
        let Document { kind, frames } = serde_json::from_str(json)?;
        if frames.is_empty() {
            return Err(CanvasError::Empty);
        }
        let mut ids = HashSet::new();
        let mut checked = Vec::with_capacity(frames.len());
        for FrameSpec { id, title, status_bar } in frames {
            if !valid_id(&id) {
                return Err(CanvasError::InvalidId(id));
            }
            if !ids.insert(id.to_ascii_lowercase()) {
                return Err(CanvasError::Duplicate(id));
            }
            if title.trim().is_empty() {
                return Err(CanvasError::MissingTitle(id));
            }
            if kind != Kind::Mobile && status_bar.is_some() {
                return Err(CanvasError::UnexpectedStatusBar(id));
            }
            checked.push(Frame {
                source: Source::Module(format!("frames/{id}.jsx")),
                id,
                title,
                status_bar,
            });
        }
        Ok(Some(Self { kind, frames: checked }))
    }
}

/// Facts collected by the JSX parser, keyed by slash-separated paths relative
/// to the canvas root. Imports are the specifiers as written in the module.
#[derive(Debug, Default)]
pub struct Module {
    pub imports: Vec<String>,
    pub gotos: Vec<String>,
}

#[derive(Debug, Error, PartialEq, Eq)]
pub enum LinkError {
    #[error("{path}: import {specifier:?} must name a relative .jsx file inside the canvas, a bundled library ({PROVIDED:?}) or the selected style")]
    InvalidImport { path: String, specifier: String },
    #[error("{path}: no module {target}")]
    MissingModule { path: String, target: String },
    #[error("{path}: data-goto refers to unknown frame {target:?}")]
    MissingFrame { path: String, target: String },
}

#[derive(Debug, Serialize, PartialEq, Eq, PartialOrd, Ord)]
pub struct Edge {
    pub from: String,
    pub to: String,
}

impl Kind {
    pub fn size(self) -> (usize, usize) {
        match self {
            Self::Deck => (1920, 1080),
            Self::Mobile => (390, 844),
            Self::Web => (1440, 900),
        }
    }

    /// Initial top-left corner in canvas coordinates, before user overrides.
    pub fn position(self, index: usize) -> (usize, usize) {
        let (width, height) = self.size();
        let (col, row) = match self {
            Self::Deck => (index, 0),
            Self::Mobile | Self::Web => (index % 4, index / 4),
        };
        // The browser bar sits above the 900px page, outside its viewport.
        let bar = if self == Self::Web { 36 } else { 0 };
        (col * (width + 40), row * (height + bar + 40))
    }
}

// Use URL separators on every OS. Reject escapes rather than risk interpreting
// the same specifier differently in the graph and in the browser.
pub(crate) fn relative_module(path: &str, specifier: &str) -> Option<String> {
    if !specifier.starts_with("./") && !specifier.starts_with("../") {
        return None;
    }
    let mut parts: Vec<_> = path.split('/').collect();
    parts.pop();
    for part in specifier.split('/') {
        match part {
            "." => continue,
            ".." => {
                parts.pop()?;
            }
            "" => return None,
            name if name.contains(['\\', '%', '?', '#', ':'])
                || name.chars().any(char::is_control) =>
            {
                return None
            }
            name => parts.push(name),
        }
    }
    let resolved = parts.join("/");
    specifier.ends_with(".jsx").then_some(resolved)
}

/// The bare specifiers a frame may import: the bundler's libraries, each one a
/// key of the frame's import map (`prototype_protocol::IMPORT_MAP`, which a test
/// holds to this list).
pub const PROVIDED: &[&str] = &[
    "react",
    "lucide-react",
    "motion/react-sync",
    "chart.js",
    "chart.js/auto",
    "react-chartjs-2",
];

/// Import validation does not depend on a readable canvas.json.
pub(crate) fn import_graph<'a>(
    modules: &'a BTreeMap<String, Module>,
    style: Option<&str>,
) -> (BTreeMap<&'a String, Vec<String>>, Vec<LinkError>) {
    let mut errors = Vec::new();
    let mut graph = BTreeMap::new();
    for (path, module) in modules {
        let mut imports = Vec::new();
        for specifier in &module.imports {
            if PROVIDED.contains(&specifier.as_str()) || Some(specifier.as_str()) == style {
                continue;
            }
            match relative_module(path, specifier) {
                Some(target) if modules.contains_key(&target) => imports.push(target),
                Some(target) => {
                    errors.push(LinkError::MissingModule { path: path.clone(), target })
                }
                None => errors.push(LinkError::InvalidImport {
                    path: path.clone(),
                    specifier: specifier.clone(),
                }),
            }
        }
        graph.insert(path, imports);
    }
    (graph, errors)
}

#[derive(Debug)]
pub struct Links {
    pub dependencies: BTreeMap<String, BTreeSet<String>>,
    pub edges: Result<BTreeSet<Edge>, Vec<LinkError>>,
}

impl Canvas {
    /// Resolve every import once, including unused components. A shared
    /// component contributes its links independently to each importing frame.
    pub fn links(
        &self,
        modules: &BTreeMap<String, Module>,
        style: Option<&str>,
    ) -> Links {
        let ids: HashSet<_> = self.frames.iter().map(|f| f.id.as_str()).collect();
        let (graph, mut errors) = import_graph(modules, style);
        for (path, module) in modules {
            if self.kind != Kind::Deck {
                for target in &module.gotos {
                    if !ids.contains(target.as_str()) {
                        errors.push(LinkError::MissingFrame {
                            path: path.clone(),
                            target: target.clone(),
                        });
                    }
                }
            }
        }

        let mut edges = BTreeSet::new();
        let mut dependencies = BTreeMap::new();
        for frame in &self.frames {
            let Source::Module(root) = &frame.source else { continue };
            let seen = dependencies.entry(frame.id.clone()).or_insert_with(BTreeSet::new);
            if !modules.contains_key(root) {
                errors.push(LinkError::MissingModule {
                    path: "canvas.json".into(),
                    target: root.clone(),
                });
                continue;
            }
            let mut pending = vec![root];
            while let Some(path) = pending.pop() {
                if !seen.insert(path.clone()) {
                    continue;
                }
                pending.extend(&graph[path]);
                if self.kind == Kind::Deck {
                    continue;
                }
                for target in &modules[path].gotos {
                    edges.insert(Edge { from: frame.id.clone(), to: target.clone() });
                }
            }
        }
        Links { dependencies, edges: if errors.is_empty() { Ok(edges) } else { Err(errors) } }
    }
}

#[derive(Debug, Serialize, Deserialize, Clone, Copy)]
pub struct Position {
    pub x: f64,
    pub y: f64,
}

pub type Layout = BTreeMap<String, Position>;

#[cfg(test)]
mod tests;

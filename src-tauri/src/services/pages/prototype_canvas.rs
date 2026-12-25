//! One inspection for the panel and for present, before keeping a version.
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;
use std::hash::{DefaultHasher, Hash, Hasher};

use serde::{Deserialize, Serialize};

use crate::domain::pages::prototype::canvas::{Canvas, Edge, Kind, Layout, Position, Source, StatusBar};
use crate::domain::pages::prototype::PrototypeError;
use crate::infra::prototype::jsx_modules;
use crate::infra::prototype::prototype_store as store;

#[derive(Deserialize)]
pub struct Legacy {
    path: String,
    title: String,
}

#[derive(Default, Serialize)]
pub struct View {
    kind: Option<Kind>,
    pub frames: Vec<Frame>,
    edges: BTreeSet<Edge>,
    pub errors: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Frame {
    pub id: String,
    title: String,
    status_bar: Option<StatusBar>,
    pub path: String,
    position: Position,
    modules: BTreeSet<String>,
    revision: String,
}

pub fn save(chat_id: &str, layout: &Layout) -> Result<(), PrototypeError> {
    let files = store::existing_files_dir(chat_id)?.ok_or_else(|| PrototypeError::NotAChatFolder(chat_id.into()))?;
    merge_layout(&files, layout)
}

/// Drags arrive one at a time and may come from different versions.
fn merge_layout(files: &Path, changes: &Layout) -> Result<(), PrototypeError> {
    static WRITER: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _guard = WRITER.lock().map_err(|_| PrototypeError::Busy)?;
    let mut saved = store::layout(files)?;
    saved.extend(changes.clone());
    store::save_layout(files, &saved)
}

pub fn read(chat_id: &str, version: Option<u32>, legacy: Option<Legacy>) -> Result<View, PrototypeError> {
    let Some(files) = store::existing_files_dir(chat_id)? else {
        return Ok(View::default());
    };
    view(&files, version, legacy)
}

fn view(files: &Path, version: Option<u32>, legacy: Option<Legacy>) -> Result<View, PrototypeError> {
    let root = store::canvas_root(files, version)?;
    let mut view = match inspect(&root)? {
        Some(view) => view,
        None => {
            // A restore replaces files but leaves the last present in the manifest.
            let canvas = match legacy {
                Some(page) => Some(Canvas::html(page.path, page.title)),
                None if version.is_none() => store::manifest(files)?.map(|m| Canvas::html(m.page, m.title)),
                None => None,
            };
            let Some(canvas) = canvas else {
                return Ok(View::default());
            };
            View::from_canvas(canvas)
        }
    };
    let layout = store::layout(files)?;
    for frame in &mut view.frames {
        if let Some(position) = layout.get(&frame.id) {
            frame.position = *position;
        }
    }
    Ok(view)
}

impl View {
    fn from_canvas(canvas: Canvas) -> Self {
        let kind = canvas.kind;
        let frames = canvas
            .frames
            .into_iter()
            .enumerate()
            .map(|(i, frame)| {
                let (x, y) = kind.position(i);
                Frame {
                    path: match frame.source {
                        Source::Html(page) => page,
                        Source::Module(_) => format!(".kibo-frame-{}", frame.id),
                    },
                    id: frame.id,
                    title: frame.title,
                    status_bar: frame.status_bar,
                    modules: BTreeSet::new(),
                    revision: String::new(),
                    position: Position {
                        x: x as f64,
                        y: y as f64,
                    },
                }
            })
            .collect();
        Self {
            kind: Some(kind),
            frames,
            ..Self::default()
        }
    }
}

/// None only for a folder without canvas.json. Keep checking independent
/// modules after a parse error, even if the document itself is broken.
pub(crate) fn inspect(root: &Path) -> Result<Option<View>, PrototypeError> {
    let Some(mut sources) = store::canvas_sources(root)? else {
        return Ok(None);
    };
    let mut errors = Vec::new();
    let canvas = match sources.remove("canvas.json") {
        Some(Ok(json)) => Canvas::read(Some(&json), None).unwrap_or_else(|e| {
            errors.push(e.to_string());
            None
        }),
        Some(Err(e)) => {
            errors.push(format!("canvas.json: {e}"));
            None
        }
        None => return Err(PrototypeError::NoPage("canvas.json".into())),
    };
    let mut modules = BTreeMap::new();
    let mut without_default = BTreeSet::new();
    let mut revisions = BTreeMap::new();
    for (path, text) in sources {
        // A broken module exists. Avoid a second, misleading "no module".
        let links = modules.entry(path.clone()).or_default();
        let source = match text {
            Ok(source) => source,
            Err(e) => {
                errors.push(format!("{path}: {e}"));
                continue;
            }
        };
        let mut hash = DefaultHasher::new();
        source.hash(&mut hash);
        revisions.insert(path.clone(), hash.finish());
        match jsx_modules::prepare(&path, &source, jsx_modules::Target::Preview) {
            Err(e) => errors.push(e.to_string()),
            Ok(module) => {
                if let Err(e) = module.translate(&path, &source) {
                    errors.push(e.to_string());
                }
                if !module.has_default {
                    without_default.insert(path);
                }
                *links = module.links;
            }
        }
    }
    let Some(canvas) = canvas else {
        let (_, imports) = crate::domain::pages::prototype::canvas::import_graph(&modules, None);
        errors.extend(imports.into_iter().map(|e| e.to_string()));
        return Ok(Some(View {
            errors,
            ..View::default()
        }));
    };
    for frame in &canvas.frames {
        if let Source::Module(path) = &frame.source {
            if without_default.contains(path) {
                errors.push(format!("{path}: export a default component for this frame"));
            }
        }
    }
    let mut links = canvas.links(&modules, None);
    let mut view = View::from_canvas(canvas);
    match links.edges {
        Ok(found) => view.edges = found,
        Err(links) => errors.extend(links.into_iter().map(|e| e.to_string())),
    }
    view.errors = errors;
    for frame in &mut view.frames {
        frame.modules = links.dependencies.remove(&frame.id).unwrap_or_default();
        let mut hash = DefaultHasher::new();
        for path in &frame.modules {
            path.hash(&mut hash);
            revisions.get(path).hash(&mut hash);
        }
        frame.revision = format!("{:x}", hash.finish());
    }
    Ok(Some(view))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::pages::prototype::Manifest;
    use std::fs;

    #[test]
    fn prototype_layout_is_shared_across_versions_but_not_part_of_them() {
        let files = crate::testing::temp_dir("layout").join("prototypes/chat/files");
        fs::create_dir_all(files.join("frames")).unwrap();
        fs::write(files.join("canvas.json"), r#"{"kind":"mobile","frames":[{"id":"a","title":"A","statusBar":"dark"},{"id":"b","title":"B"}]}"#).unwrap();
        fs::write(files.join("frames/a.jsx"), "export default () => <a data-goto='b'/>").unwrap();
        fs::write(files.join("frames/b.jsx"), "export default () => <div/>").unwrap();
        let data = serde_json::to_value(view(&files, None, None).unwrap()).unwrap();
        assert_eq!(data["kind"], "mobile");
        assert_eq!(data["frames"][0]["statusBar"], "dark");
        assert_eq!(data["frames"][1]["position"]["x"], 430.0);
        assert_eq!(data["edges"], serde_json::json!([{"from":"a","to":"b"}]));
        let layout = Layout::from([("a".into(), Position { x: -7.5, y: 80.0 })]);
        store::save_layout(&files, &layout).unwrap();
        assert_eq!(store::kept(&files).unwrap(), 1);
        assert!(!store::version_dir(&files, 1).unwrap().join("layout.json").exists());
        let moved = Layout::from([("a".into(), Position { x: 7.5, y: -82.0 })]);
        store::save_layout(&files, &moved).unwrap();
        assert_eq!(store::kept(&files).unwrap(), 1);
        fs::write(files.join("frames/a.jsx"), "const = ;").unwrap();
        let working = view(&files, None, None).unwrap();
        assert!(!working.errors.is_empty());
        assert_eq!(working.frames[0].position.x, 7.5);
        let saved = view(&files, Some(1), None).unwrap();
        assert!(saved.errors.is_empty());
        assert_eq!(saved.frames[0].position.y, -82.0);
        assert_eq!(saved.frames[1].position.x, 430.0);
    }

    #[test]
    fn prototype_legacy_pages_follow_the_transcript_for_old_versions() {
        let files = crate::testing::temp_dir("legacy").join("prototypes/chat/files");
        fs::create_dir_all(&files).unwrap();
        assert!(view(&files, None, None).unwrap().frames.is_empty());
        fs::write(files.join("old.html"), "old").unwrap();
        store::kept(&files).unwrap();
        store::write_manifest(&files, &Manifest::presented(None, "New", "new.html", 2, "now")).unwrap();
        let current = view(&files, None, None).unwrap();
        assert_eq!(current.kind, Some(Kind::Web));
        assert_eq!(current.frames[0].path, "new.html");
        let page = Legacy { title: "Old".into(), path: "old.html".into() };
        let saved = view(&files, Some(1), Some(page)).unwrap();
        assert_eq!(saved.frames[0].path, "old.html");
        assert_eq!(saved.frames[0].title, "Old");
        fs::write(files.join("canvas.json"), "{}").unwrap();
        store::write_manifest(&files, &Manifest::presented(None, "Canvas", ".kibo-frame-a", 2, "now")).unwrap();
        crate::services::pages::prototype_versions::restore(&files, 1).unwrap();
        let old = || Legacy { title: "Old".into(), path: "old.html".into() };
        assert_eq!(view(&files, None, Some(old())).unwrap().frames[0].path, "old.html");
        fs::remove_file(files.with_file_name("prototype.json")).unwrap();
        assert_eq!(view(&files, None, Some(old())).unwrap().frames[0].path, "old.html");
    }

    #[cfg(unix)]
    #[test]
    fn prototype_links_cannot_supply_a_canvas_or_version_or_layout() {
        use std::os::unix::fs::symlink;
        let base = crate::testing::temp_dir("links");
        let files = base.join("prototypes/chat/files");
        fs::create_dir_all(&files).unwrap();
        fs::write(base.join("outside"), "{}").unwrap();
        symlink(base.join("outside"), files.join("canvas.json")).unwrap();
        assert!(view(&files, None, None).is_err());
        fs::remove_file(files.join("canvas.json")).unwrap();
        fs::create_dir(files.with_file_name("versions")).unwrap();
        symlink(&base, files.with_file_name("versions").join("1")).unwrap();
        assert!(view(&files, Some(1), None).is_err());
        symlink(base.join("outside"), files.with_file_name("layout.json")).unwrap();
        assert!(store::save_layout(&files, &Layout::new()).is_err());
        assert!(store::layout(&files).is_err());
    }

    // macOS refuses a file name that is not UTF-8 (EILSEQ), so the folder this
    // test needs cannot exist there.
    #[cfg(all(unix, not(target_os = "macos")))]
    #[test]
    fn prototype_a_lossy_name_never_resolves_to_another_file() {
        use std::os::unix::{ffi::OsStrExt, fs::symlink};
        let base = crate::testing::temp_dir("lossy");
        let files = base.join("prototypes/chat/files");
        fs::create_dir_all(&files).unwrap();
        fs::write(files.join("canvas.json"), "{}").unwrap();
        fs::write(files.join(std::ffi::OsStr::from_bytes(b"\xff.jsx")), "").unwrap();
        fs::write(base.join("outside"), "const = ;").unwrap();
        symlink(base.join("outside"), files.join("\u{fffd}.jsx")).unwrap();
        assert!(matches!(view(&files, None, None), Err(PrototypeError::Io { .. })));
    }

    #[test]
    fn prototype_deck_reloads_only_transitive_importers_and_keeps_other_positions() {
        let files = crate::testing::temp_dir("deps").join("prototypes/chat/files");
        fs::create_dir_all(files.join("frames")).unwrap();
        fs::write(files.join("canvas.json"), r#"{"kind":"deck","frames":[{"id":"a","title":"A"},{"id":"b","title":"B"}]}"#).unwrap();
        fs::write(files.join("frames/a.jsx"), "import '../menu.jsx'; export default () => null").unwrap();
        fs::write(files.join("menu.jsx"), "import './item.jsx'").unwrap();
        fs::write(files.join("item.jsx"), "import './menu.jsx'").unwrap();
        fs::write(files.join("frames/b.jsx"), "export default () => null").unwrap();
        let before = view(&files, None, None).unwrap();
        assert_eq!(before.frames[0].modules, BTreeSet::from(["frames/a.jsx".into(), "menu.jsx".into(), "item.jsx".into()]));
        fs::write(files.join("item.jsx"), "import './menu.jsx'; export const label = 'new'").unwrap();
        for (id, x) in [("a", 9.), ("b", 20.), ("a", 15.)] {
            merge_layout(&files, &Layout::from([(id.into(), Position { x, y: 1. })])).unwrap();
        }
        let after = view(&files, None, None).unwrap();
        assert!(after.errors.is_empty());
        assert_ne!(before.frames[0].revision, after.frames[0].revision);
        assert_eq!(before.frames[1].revision, after.frames[1].revision);
        assert_eq!(after.frames[0].position.x, 15.);
        assert_eq!(after.frames[1].position.x, 20.);
    }
}

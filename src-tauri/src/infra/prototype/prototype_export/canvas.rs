//! Package the chosen entry points and their transitive imports once. The
//! browser resolves the map, including cycles, in each fresh frame.
use super::{
    data_url, picture, prototype_protocol, unshimmed, with_assets, PrototypeError, Roots, CSP,
    REACT_ALL_NAME,
};
use crate::domain::pages::prototype::canvas::{relative_module, Canvas, Kind, Source, PROVIDED};
use crate::infra::prototype::jsx_modules::prepare;
use crate::infra::prototype::jsx_modules::Target;
use crate::infra::prototype::prototype_store;
use serde_json::json;
use std::collections::{BTreeMap, BTreeSet};
use std::fs;

fn invalid(error: impl std::fmt::Display) -> PrototypeError {
    PrototypeError::Export(error.to_string())
}

pub(super) fn render(
    roots: &Roots,
    base: &[String],
    single: Option<&str>,
) -> Result<String, PrototypeError> {
    let absent = || PrototypeError::NoPage("canvas.json".into());
    let root = prototype_protocol::file(roots, base)
        .filter(|_| base[0] != "lib")
        .ok_or_else(absent)?;
    let mut files = prototype_store::canvas_sources(&root)?.ok_or_else(absent)?;
    let mut read = |path: &str| {
        files
            .remove(path)
            .ok_or_else(|| PrototypeError::NoPage(path.into()))?
            .map_err(|source| PrototypeError::Io {
                path: path.into(),
                source,
            })
    };
    let canvas = Canvas::read(Some(&read("canvas.json")?), None)
        .map_err(invalid)?
        .ok_or_else(absent)?;
    let mut frames = Vec::new();
    let mut entries = BTreeSet::new();
    for frame in &canvas.frames {
        if single.is_some_and(|id| id != frame.id) {
            continue;
        }
        let Source::Module(path) = &frame.source else {
            return Err(absent());
        };
        entries.insert(path.clone());
        frames.push(json!({"id":frame.id, "title":frame.title, "statusBar":frame.status_bar}));
    }
    if frames.is_empty() {
        return Err(PrototypeError::NoPage(single.unwrap_or_default().into()));
    }
    let embed = |text: &str| with_assets(text, |name| picture(roots, base, name));
    let mut imports = BTreeMap::new();
    let mut pending = entries.clone();
    // What the page says, for the bundled families it names: a family the
    // page never mentions stays out of the file.
    let mut sources = String::new();
    while let Some(path) = pending.pop_first() {
        let key = format!("kibo/{path}");
        if imports.contains_key(&key) {
            continue;
        }
        let source = read(&path)?;
        sources.push_str(&source);
        let module = prepare(&path, &source, Target::Export).map_err(invalid)?;
        if entries.contains(&path) && !module.has_default {
            return Err(invalid(format!("{path}: missing default export")));
        }
        for import in &module.links.imports {
            if !PROVIDED.contains(&import.as_str()) {
                pending.insert(
                    relative_module(&path, import)
                        .ok_or_else(|| invalid(format!("{path}: invalid import {import}")))?,
                );
            }
        }
        if single.is_none() && canvas.kind != Kind::Deck {
            for id in &module.links.gotos {
                if !canvas.frames.iter().any(|frame| frame.id == *id) {
                    return Err(invalid(format!("{path}: unknown frame {id}")));
                }
            }
        }
        let code = module.translate(&path, &source).map_err(invalid)?;
        // Identical modules at different paths still have separate state.
        let code = format!("// module {}\n{}", imports.len(), embed(&code));
        imports.insert(key, data_url(code.as_bytes()));
    }

    let lib = |name: &str| {
        let url = format!("/lib/{name}");
        let bytes = prototype_protocol::resolve(roots, &url)
            .and_then(|path| fs::read(path).ok())
            .ok_or_else(|| PrototypeError::NoPage(url))?;
        Ok::<_, PrototypeError>(data_url(&unshimmed(bytes).0))
    };
    // One data URL per file: two specifiers over one library are one module
    // to the browser, as they are in the preview's import map.
    let mut embedded: BTreeMap<&str, String> = BTreeMap::new();
    for (specifier, path) in prototype_protocol::IMPORT_MAP {
        let file = path.trim_start_matches("/lib/");
        let url = match embedded.get(file) {
            Some(url) => url.clone(),
            None => {
                let url = lib(file)?;
                embedded.insert(file, url.clone());
                url
            }
        };
        imports.insert((*specifier).to_string(), url);
    }
    imports.insert(REACT_ALL_NAME.into(), lib("react-all.js")?);
    let tailwind = lib("tailwind.js")?;
    let map = json!({"imports":imports})
        .to_string()
        .replace('<', "\\u003c");
    let theme = match prototype_protocol::file(roots, &[base, &["theme.css".into()]].concat()) {
        Some(file) => fs::read_to_string(&file).map_err(|source| PrototypeError::Io {
            path: "theme.css".into(),
            source,
        })?,
        None => String::new(),
    };
    sources.push_str(&theme);
    let theme = format!("{}{theme}", super::fonts(roots, &sources));
    let theme = json!(embed(&theme)).to_string().replace('<', "\\u003c");
    let (top, bottom) = prototype_protocol::safe_insets(canvas.kind);
    let deck = canvas.kind == Kind::Deck;
    let events = include_str!("../prototype_frame.js");
    let document = format!(
        r#"<head><meta charset="utf-8">
<script type="importmap">{map}</script>
<style>:root{{--safe-top:{top}px;--safe-bottom:{bottom}px}}html,body,#root{{height:100%;margin:0}}</style>
<style id="theme" type="text/tailwindcss"></style>
<script>document.getElementById("theme").textContent={theme}</script>
<script src="{tailwind}"></script></head><body><div id="root"></div>
<script type="module">
import {{ createElement }} from "react";
import {{ createRoot }} from "react-dom/client";
{events}
const onUncaughtError = connectFrame(window, {deck});
import(document.documentElement.dataset.entry).then(({{default: Frame}}) => {{
  createRoot(document.getElementById("root"), {{onUncaughtError}}).render(createElement(Frame));
}}).catch(onUncaughtError);
</script></body></html>"#
    );
    let config = json!({"kind":canvas.kind, "size":canvas.kind.size(), "frames":frames, "document":document});
    // The title, CSS, and module paths may contain a closing script tag.
    let config = config.to_string().replace('<', "\\u003c");
    let shell = include_str!("player.html").replace("{{CSP}}", CSP);
    let player = include_str!("player.js");
    Ok(format!("{shell}<script type=\"module\">\n{player}\nplay(window, {config});\n</script></body></html>"))
}

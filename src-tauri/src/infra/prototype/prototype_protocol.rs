//! `artifact://`: what the Preview panel shows (`docs/31-prototype-role.md`,
//! decision 4) — a Prototype chat's files and its presented versions, and the
//! libraries its pages import. Nothing else: a path resolves under one of
//! those roots or is a 404.
//!
//! ```text
//! /lib/<file>                          the bundled libraries
//! /<chat id>/files/<path>              the chat's working folder
//! /<chat id>/versions/<n>/<path>       a presented version
//! A virtual `.kibo-frame-<id>` beside canvas.json mounts that frame.
//! ```
//!
//! What a page served here may do is [`CSP`], sent with every response, and
//! the panel's `sandbox`. What keeps IPC from it is Tauri's invoke key alone:
//! the scheme is the app's own, so Tauri counts a page on it as local (P-0).

use std::fs;
use std::path::{Path, PathBuf};

use percent_encoding::percent_decode_str;
use tauri::http::Response;

use crate::domain::pages::prototype::canvas::{relative_module, Canvas, Kind, Source};
use crate::infra::prototype::jsx_modules::{self, Target};
use crate::infra::prototype::prototype_store;

pub const SCHEME: &str = "artifact";

/// Its own scheme's files and inline code — Babel compiles the page's JSX into
/// an inline module, which needs no `eval` (checked by the probe) — and no
/// request out: no `fetch`, no image or font from another host, no form sent
/// anywhere — `form-action` and `base-uri` are two that `default-src` does not
/// cover. A navigation away is the window's to stop: its `frame-src`.
/// `http://artifact.localhost` is the scheme's address on Windows.
pub const CSP: &str = "default-src artifact: http://artifact.localhost 'unsafe-inline' data: blob:; connect-src 'none'; \
     form-action 'none'; base-uri 'none'";

/// Where the protocol reads from; a root that is `None` serves nothing.
pub struct Roots {
    /// The app directory, holding `prototypes/<chat id>/`.
    pub app_dir: Option<PathBuf>,
    /// The bundled libraries (`scripts/build-prototype-libs.ts`).
    pub libs: Option<PathBuf>,
}

/// The bundled libraries, in the app's resources. A debug build that has not
/// copied them there, as `tauri dev` may not, reads them beside the sources,
/// where `scripts/build-prototype-libs.ts` writes them; a release build never
/// looks there — that path is the build machine's.
pub fn libs_dir(resource_dir: Option<&Path>) -> Option<PathBuf> {
    let bundled = resource_dir.map(|dir| dir.join(LIBS));
    #[cfg(debug_assertions)]
    let bundled = bundled
        .filter(|dir| dir.join("react.js").is_file())
        .or_else(|| Some(Path::new(env!("CARGO_MANIFEST_DIR")).join(LIBS)));
    bundled
}

const LIBS: &str = "prototype-libs";

/// What a frame's import map resolves: the bare specifiers
/// [`crate::domain::pages::prototype::canvas::PROVIDED`] lets a page import, and the
/// file each one is. Two specifiers over one library name the same file, so
/// the browser instantiates it once.
pub const IMPORT_MAP: &[(&str, &str)] = &[
    ("react", "/lib/react.js"),
    ("react-dom/client", "/lib/react-dom-client.js"),
    ("react/jsx-runtime", "/lib/react-jsx-runtime.js"),
    ("lucide-react", "/lib/lucide-react.js"),
    ("motion/react-sync", "/lib/motion.js"),
    ("chart.js", "/lib/chart.js"),
    ("chart.js/auto", "/lib/chart.js"),
    ("react-chartjs-2", "/lib/react-chartjs-2.js"),
];

/// The map as the page carries it.
fn import_map() -> String {
    let imports: std::collections::BTreeMap<&str, &str> = IMPORT_MAP.iter().copied().collect();
    serde_json::json!({ "imports": imports }).to_string()
}

/// The bundled font faces and their `--font-*` tokens, as
/// `scripts/build-prototype-libs.ts` writes them: a frame puts them in front of
/// the page's own `theme.css`, so `font-unbounded` and the rest work in every
/// frame while the page still overrides any token it sets itself.
pub(crate) fn fonts_css(roots: &Roots) -> String {
    roots
        .libs
        .as_ref()
        .and_then(|libs| fs::read_to_string(libs.join("fonts.css")).ok())
        .unwrap_or_default()
}

/// The response to a request for `path`, the URI's path as it came.
pub fn respond(roots: &Roots, path: &str) -> Response<Vec<u8>> {
    segments(path)
        .and_then(|parts| serve(roots, &parts))
        .unwrap_or_else(|| response(404, "text/plain; charset=utf-8", b"not found".to_vec()))
}

const JS: &str = "text/javascript; charset=utf-8";

fn serve(roots: &Roots, parts: &[String]) -> Option<Response<Vec<u8>>> {
    let (root, relative) = split_root(roots, parts)?;
    let chat = parts.first()?.as_str() != "lib";
    if chat {
        if let [name] = relative {
            if let Some(id) = name.strip_prefix(".kibo-frame-").filter(|id| !id.contains('.')) {
                return frame_page(&root, id, &fonts_css(roots));
            }
            if let Some(id) = name.strip_prefix(".kibo-error-").filter(|id| !id.contains('.')) {
                let (_, module) = frame_module(&root, id)?;
                let reason = serde_json::Value::from(import_error(&root, module));
                return Some(response(200, JS, format!("export default {reason};").into_bytes()));
            }
        }
    }

    let file = inside(&root, relative)?;
    let bytes = fs::read(&file).ok()?;
    if chat && relative.last()?.ends_with(".jsx") {
        let path = relative.join("/");
        let js = match std::str::from_utf8(&bytes) {
            Ok(source) => jsx_modules::prepare(&path, source, Target::Preview)
                .and_then(|module| module.translate(&path, source))
                .unwrap_or_else(|error| error_module(&error.to_string())),
            Err(_) => error_module(&format!("{path}: invalid UTF-8")),
        };
        return Some(response(200, JS, js.into_bytes()));
    }
    let mime = mime(&file);
    let bytes = if mime.starts_with("text/html") { with_panel_scripts(bytes) } else { bytes };
    Some(response(200, mime, bytes))
}

// Keep the default binding so the entry import links before evaluation throws.
fn error_module(message: &str) -> String {
    format!("throw new Error({});\nexport default null;", serde_json::Value::from(message))
}

// A broken named import fails during module linking, before the throwing
// module can run. Only on a failed load, recover its original JSX diagnostic.
fn import_error(root: &Path, entry: String) -> Option<String> {
    let mut pending = vec![entry];
    let mut seen = std::collections::HashSet::new();
    while let Some(path) = pending.pop() {
        if !seen.insert(path.clone()) {
            continue;
        }
        let Some(file) = inside(root, &segments(&path)?) else {
            return Some(format!("{path}: module not found"));
        };
        let Ok(source) = fs::read_to_string(file) else {
            return Some(format!("{path}: cannot read JSX module as UTF-8"));
        };
        let prepared = match jsx_modules::prepare(&path, &source, Target::Preview) {
            Ok(module) => module,
            Err(error) => return Some(error.to_string()),
        };
        if let Err(error) = prepared.translate(&path, &source) {
            return Some(error.to_string());
        }
        pending.extend(prepared.links.imports.iter().filter_map(|s| relative_module(&path, s)));
    }
    None
}

fn frame_module(root: &Path, id: &str) -> Option<(Kind, String)> {
    let json = fs::read_to_string(inside(root, &["canvas.json".into()])?).ok()?;
    let canvas = Canvas::read(Some(&json), None).ok()??;
    let frame = canvas.frames.into_iter().find(|frame| frame.id == id)?;
    let Source::Module(module) = frame.source else { return None };
    // Only the path derived from the validated frame id goes into the import.
    if !inside(root, &segments(&module)?)?.is_file() {
        return None;
    }
    Some((canvas.kind, module))
}

pub(crate) fn safe_insets(kind: Kind) -> (usize, usize) {
    if kind == Kind::Mobile { (47, 34) } else { (0, 0) }
}

fn frame_page(root: &Path, id: &str, fonts: &str) -> Option<Response<Vec<u8>>> {
    let (kind, module) = frame_module(root, id)?;
    let theme = inside(root, &["theme.css".into()])
        .and_then(|file| fs::read_to_string(file).ok())
        .unwrap_or_default();
    // The bundled faces first; the page's own theme comes after and overrides.
    let theme = format!("{fonts}{theme}");
    // CSS is data, even when it contains a closing style or script tag.
    let theme = serde_json::Value::from(theme).to_string().replace('<', "\\u003c");
    let (top, bottom) = safe_insets(kind);
    let deck = kind == Kind::Deck;
    let events = include_str!("prototype_frame.js");
    let importmap = import_map();
    let page = format!(r#"<!doctype html><html><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<script type="importmap">{importmap}</script>
<style>:root{{--safe-top:{top}px;--safe-bottom:{bottom}px}}html{{overscroll-behavior:contain}}html,body,#root{{height:100%;margin:0}}</style>
<style id="theme" type="text/tailwindcss"></style>
<script>document.getElementById("theme").textContent={theme};</script>
<script src="/lib/tailwind.js"></script>
</head><body><div id="root"></div>
<script type="module">
import {{ createElement }} from "react";
import {{ createRoot }} from "react-dom/client";
{events}
const onUncaughtError = connectFrame(window, {deck});
import("./{module}").then(({{default: Frame}}) => {{
  createRoot(document.getElementById("root"), {{ onUncaughtError }}).render(createElement(Frame));
}}, async error => {{
  const reason = await import("./.kibo-error-{id}").then(m => m.default, () => null);
  onUncaughtError(reason || error);
}});
</script></body></html>"#);
    Some(response(200, "text/html; charset=utf-8", with_panel_scripts(page.into_bytes())))
}

/// What the Preview panel adds to a page, both talking only to the window the
/// frame is in. Served, not written: the page on disk, and what "Save as" makes
/// of it, are the model's alone.
///
/// The first tells the panel what went wrong on the page — a script that
/// threw, a promise nobody caught, JSX Babel could not read — so the user sees
/// why it is blank and can hand it to the model. Only the message goes.
///
/// The second is the pointer: asked by the panel (`pick`), it outlines the
/// element under the mouse, and a click names that one — a selector, its HTML
/// and its text, source and click position, so the user can ask for a
/// change to it alone. Escape, or `pick-stop` from the panel, ends it.
const PANEL_SCRIPTS: &str = concat!(
    r#"<script>(()=>{const say=(m)=>parent.postMessage({kibo:"page-error",message:String(m).slice(0,500)},"*");addEventListener("error",(e)=>say(e.error&&e.error.message||e.message));addEventListener("unhandledrejection",(e)=>say(e.reason&&e.reason.message||e.reason));})()</script>"#,
    "<script>",
    include_str!("prototype_pointer.js"),
    "</script>",
);

/// The page with [`PANEL_SCRIPTS`] first in its head, before anything that could
/// fail: after `<head>`, or else after the doctype — never in front of it,
/// which would put the page in quirks mode.
fn with_panel_scripts(page: Vec<u8>) -> Vec<u8> {
    in_head(&String::from_utf8_lossy(&page), PANEL_SCRIPTS).into_bytes()
}

/// `page` with `snippet` first in its head (see [`with_panel_scripts`]).
pub(crate) fn in_head(page: &str, snippet: &str) -> String {
    let lower = page.to_ascii_lowercase();
    // The tag itself, not one that starts like it: `<head` is also how `<header` begins.
    let tag_end = |tag: &str| {
        lower
            .match_indices(tag)
            .find(|(at, _)| lower.as_bytes().get(at + tag.len()).is_some_and(|b| *b == b'>' || b.is_ascii_whitespace()))
            .and_then(|(at, _)| lower[at..].find('>').map(|end| at + end + 1))
    };
    let at = tag_end("<head").or_else(|| tag_end("<!doctype")).unwrap_or(0);
    let mut out = String::with_capacity(page.len() + snippet.len());
    out.push_str(&page[..at]);
    out.push_str(snippet);
    out.push_str(&page[at..]);
    out
}

/// The file `path` names, if it is one under its root.
pub(crate) fn resolve(roots: &Roots, path: &str) -> Option<PathBuf> {
    file(roots, &segments(path)?)
}

/// The file the decoded `segments` of a path name, if it is one under its
/// root: `["lib", name…]` or `[chat id, "files" | "versions", n, name…]`.
pub(crate) fn file(roots: &Roots, segments: &[String]) -> Option<PathBuf> {
    let (root, rest) = split_root(roots, segments)?;
    inside(&root, rest)
}

fn split_root<'a>(roots: &Roots, parts: &'a [String]) -> Option<(PathBuf, &'a [String])> {
    let (first, rest) = parts.split_first()?;
    if first == "lib" {
        return Some((roots.libs.as_ref()?.canonicalize().ok()?, rest));
    }
    let app = roots.app_dir.as_deref()?.canonicalize().ok()?;
    let chat = prototype_store::chat_dir(&app, first)?;
    let (root, rest) = match rest.split_first()? {
        (kind, rest) if kind == "files" => (chat.join("files"), rest),
        (kind, rest) if kind == "versions" => {
            let (n, rest) = rest.split_first()?;
            if !n.bytes().all(|b| b.is_ascii_digit()) || n.parse::<u32>().ok()? == 0 {
                return None;
            }
            (chat.join("versions").join(n), rest)
        }
        _ => return None,
    };
    // A symlink replacing the folder itself must not redefine the allowed root.
    (root.canonicalize().ok()? == root).then_some((root, rest))
}

fn inside(root: &Path, rest: &[String]) -> Option<PathBuf> {
    // Both chat and library roots have already been canonicalized by split_root.
    let mut path = root.to_path_buf();
    for part in rest {
        if matches!(part.as_str(), "" | "." | "..") || part.contains(['/', '\\']) {
            return None;
        }
        path.push(part);
    }
    let file = path.canonicalize().ok()?;
    file.starts_with(root).then_some(file)
}

/// The path's segments, percent-decoded: a page names `my page.html` as
/// `my%20page.html`.
fn segments(path: &str) -> Option<Vec<String>> {
    path.trim_start_matches('/')
        .split('/')
        .map(|raw| percent_decode_str(raw).decode_utf8().ok().map(|segment| segment.into_owned()))
        .collect()
}

pub(crate) fn mime(file: &Path) -> &'static str {
    match file.extension().and_then(|e| e.to_str()).map(str::to_ascii_lowercase).as_deref() {
        Some("html" | "htm") => "text/html; charset=utf-8",
        Some("js" | "mjs") => JS,
        Some("css") => "text/css; charset=utf-8",
        Some("json" | "map") => "application/json",
        Some("txt" | "md") => "text/plain; charset=utf-8",
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("ico") => "image/x-icon",
        Some("woff2") => "font/woff2",
        Some("woff") => "font/woff",
        Some("ttf") => "font/ttf",
        _ => "application/octet-stream",
    }
}

fn response(status: u16, mime: &str, body: Vec<u8>) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header("Content-Type", mime)
        .header("Content-Security-Policy", CSP)
        // A sandboxed page's origin is opaque: its module imports come with
        // `Origin: null`. Nothing here is more than the page already shows.
        .header("Access-Control-Allow-Origin", "*")
        .header("X-Content-Type-Options", "nosniff")
        // The working folder changes under the same URL with every edit.
        .header("Cache-Control", "no-store")
        .body(body)
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::temp_dir;

    const ID: &str = "0b9d6a0e-4f4e-4c8e-9a51-3c2f1d7e8a10";

    /// An app dir with one chat — a page in its folder and in version 1 — and
    /// a library.
    fn roots(label: &str) -> (Roots, PathBuf) {
        let base = temp_dir(label);
        let chat = base.join("prototypes").join(ID);
        fs::create_dir_all(chat.join("files").join("assets")).unwrap();
        fs::write(chat.join("files").join("index.html"), "<h1>now</h1>").unwrap();
        fs::write(chat.join("files").join("assets").join("logo.svg"), "<svg/>").unwrap();
        fs::create_dir_all(chat.join("versions").join("1")).unwrap();
        fs::write(chat.join("versions").join("1").join("index.html"), "<h1>then</h1>").unwrap();
        let libs = base.join("libs");
        fs::create_dir_all(&libs).unwrap();
        fs::write(libs.join("react.js"), "export default 1;").unwrap();
        (Roots { app_dir: Some(base.clone()), libs: Some(libs) }, base)
    }

    fn body(response: &Response<Vec<u8>>) -> &str {
        std::str::from_utf8(response.body()).unwrap()
    }

    /// A page's body as written, the panel's scripts in front of it taken off.
    fn served(response: &Response<Vec<u8>>) -> &str {
        body(response).strip_prefix(PANEL_SCRIPTS).expect("a page starts with the panel's scripts")
    }

    #[test]
    fn a_chats_page_its_version_and_a_library_are_served() {
        let (roots, _) = roots("protocol-served");
        let page = respond(&roots, &format!("/{ID}/files/index.html"));
        assert_eq!((page.status().as_u16(), served(&page)), (200, "<h1>now</h1>"));
        assert_eq!(page.headers()["Content-Type"], "text/html; charset=utf-8");
        let then = respond(&roots, &format!("/{ID}/versions/1/index.html"));
        assert_eq!(served(&then), "<h1>then</h1>");
        let svg = respond(&roots, &format!("/{ID}/files/assets/logo.svg"));
        assert_eq!(svg.headers()["Content-Type"], "image/svg+xml");
        let lib = respond(&roots, "/lib/react.js");
        assert_eq!((lib.status().as_u16(), lib.headers()["Content-Type"].to_str().unwrap()), (200, "text/javascript; charset=utf-8"));
    }

    /// A page is served with the panel's scripts first in its head; a script or a
    /// stylesheet is served as it is.
    #[test]
    fn a_page_reports_its_errors_to_the_panel_and_nothing_else_is_touched() {
        let (roots, base) = roots("protocol-panel-scripts");
        let page = body(&respond(&roots, &format!("/{ID}/files/index.html"))).to_string();
        assert_eq!(page, format!("{PANEL_SCRIPTS}<h1>now</h1>"));
        fs::write(base.join("libs").join("react.js"), "<head>").unwrap();
        assert_eq!(body(&respond(&roots, "/lib/react.js")), "<head>");
    }

    #[test]
    fn the_panel_scripts_go_after_the_head_tag_or_the_doctype_never_before_it() {
        let put = |page: &str| String::from_utf8(with_panel_scripts(page.as_bytes().to_vec())).unwrap();
        assert_eq!(
            put("<!doctype html><html><HEAD lang=\"en\"><title>t</title></head></html>"),
            format!("<!doctype html><html><HEAD lang=\"en\">{PANEL_SCRIPTS}<title>t</title></head></html>")
        );
        assert_eq!(put("<!DOCTYPE html>\n<p>no head</p>"), format!("<!DOCTYPE html>{PANEL_SCRIPTS}\n<p>no head</p>"));
        assert_eq!(put("<p>bare</p>"), format!("{PANEL_SCRIPTS}<p>bare</p>"));
        // A `<header>` is not the head: a page with no head gets them after its doctype.
        assert_eq!(
            put("<!doctype html><body><header class=\"top\">t</header></body>"),
            format!("<!doctype html>{PANEL_SCRIPTS}<body><header class=\"top\">t</header></body>")
        );
        assert_eq!(put("<header>t</header><head>"), format!("<header>t</header><head>{PANEL_SCRIPTS}"));
        // Only to the frame's own window, and only from it.
        assert!(PANEL_SCRIPTS.contains("parent.postMessage") && !PANEL_SCRIPTS.contains("top."));
        assert!(PANEL_SCRIPTS.contains("event.source !== parent"), "the pointer answers the panel alone");
    }

    /// Every response carries the preview's rules — a 404 too, so nothing the
    /// frame loads is without them.
    /// A name is decoded before it is looked for.
    #[test]
    fn an_encoded_name_is_found() {
        let (roots, base) = roots("protocol-encoded");
        fs::write(base.join("prototypes").join(ID).join("files").join("my page.html"), "spaced").unwrap();
        let page = respond(&roots, &format!("/{ID}/files/my%20page.html"));
        assert_eq!((page.status().as_u16(), served(&page)), (200, "spaced"));
    }

    #[test]
    fn every_response_carries_the_csp_and_lets_an_opaque_origin_import() {
        let (roots, _) = roots("protocol-headers");
        for path in [format!("/{ID}/files/index.html"), "/nothing".to_string()] {
            let response = respond(&roots, &path);
            assert_eq!(response.headers()["Content-Security-Policy"], CSP, "{path}");
            assert_eq!(response.headers()["Access-Control-Allow-Origin"], "*", "{path}");
            assert_eq!(response.headers()["Cache-Control"], "no-store", "{path}");
        }
        assert!(CSP.contains("connect-src 'none'"));
        // Neither falls back to `default-src`: without them a form posts anywhere.
        assert!(CSP.contains("form-action 'none'") && CSP.contains("base-uri 'none'"));
        // Babel needs none, and a page that may `eval` may build code from anything it reads.
        assert!(!CSP.contains("'unsafe-eval'"));
    }

    /// The ways out of a root, each a 404 — and so is a root that is fine but
    /// a name it does not have.
    #[test]
    fn a_path_out_of_its_root_or_to_nothing_is_not_found() {
        let (roots, base) = roots("protocol-escape");
        fs::write(base.join("secret.txt"), "key").unwrap();
        fs::write(base.join("prototypes").join(ID).join("outside.txt"), "x").unwrap();
        for path in [
            format!("/{ID}/files/../../../secret.txt"),
            format!("/{ID}/files/%2e%2e/outside.txt"),
            format!("/{ID}/files/%2E%2E/%2E%2E/%2E%2E/secret.txt"),
            format!("/{ID}/files/..%2f..%2foutside.txt"),
            format!("/{ID}/files/assets%5c..%5c..%5coutside.txt"),
            format!("/{ID}/outside.txt"),
            // The chat's folder holds `files/` and `versions/`; nothing else in it is served.
            format!("/{ID}/meta/../outside.txt"),
            format!("/{ID}/x/outside.txt"),
            format!("/{ID}/versions/x/index.html"),
            format!("/{ID}/versions/1"),
            format!("/{ID}/files/"),
            format!("/{ID}/files"),
            "/../secret.txt".to_string(),
            "/lib/../secret.txt".to_string(),
            "/not-a-chat/files/index.html".to_string(),
            "/a%2fb/files/index.html".to_string(),
            "/".to_string(),
            "".to_string(),
        ] {
            assert_eq!(respond(&roots, &path).status().as_u16(), 404, "{path}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_symlink_out_of_the_folder_is_not_followed() {
        let (roots, base) = roots("protocol-symlink");
        fs::write(base.join("secret.txt"), "key").unwrap();
        let files = base.join("prototypes").join(ID).join("files");
        std::os::unix::fs::symlink(base.join("secret.txt"), files.join("link.txt")).unwrap();
        std::os::unix::fs::symlink(&base, files.join("up")).unwrap();
        assert_eq!(respond(&roots, &format!("/{ID}/files/link.txt")).status().as_u16(), 404);
        assert_eq!(respond(&roots, &format!("/{ID}/files/up/secret.txt")).status().as_u16(), 404);
    }

    /// The bundled copy when there is one; a debug build falls back to the
    /// sources' copy.
    #[test]
    fn the_libraries_are_the_bundled_ones_and_a_debug_build_falls_back_to_the_sources() {
        let resources = temp_dir("protocol-libs");
        fs::create_dir_all(resources.join(LIBS)).unwrap();
        fs::write(resources.join(LIBS).join("react.js"), "").unwrap();
        assert_eq!(libs_dir(Some(&resources)), Some(resources.join(LIBS)));
        let sources = Some(Path::new(env!("CARGO_MANIFEST_DIR")).join(LIBS));
        assert_eq!(libs_dir(Some(&temp_dir("protocol-no-libs"))), sources);
        assert_eq!(libs_dir(None), sources);
    }

    #[test]
    fn a_missing_root_serves_nothing() {
        let roots = Roots { app_dir: None, libs: None };
        assert_eq!(respond(&roots, &format!("/{ID}/files/index.html")).status().as_u16(), 404);
        assert_eq!(respond(&roots, "/lib/react.js").status().as_u16(), 404);
    }

    /// P-0 found that only the invoke key keeps a preview page from IPC, and
    /// that holds for the Tauri and wry it ran against. A new one is
    /// unchecked until the probe runs again.
    #[test]
    fn tauri_and_wry_are_the_versions_the_preview_probe_checked() {
        const PROBED: &[(&str, &str)] = &[("tauri", "2.12.7"), ("wry", "0.57.3")];
        let lock = fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("Cargo.lock")).unwrap();
        for (name, probed) in PROBED {
            let version = lock
                .split("[[package]]")
                .find(|package| package.contains(&format!("\nname = \"{name}\"\n")))
                .and_then(|package| package.lines().find_map(|line| line.strip_prefix("version = \"")))
                .map(|rest| rest.trim_end_matches('"'))
                .unwrap_or_else(|| panic!("{name} is not in Cargo.lock"));
            assert_eq!(
                version, *probed,
                "{name} is now {version}: run the preview probe again (scripts/prototype-probe/README.md), \
                 and once its report holds, set PROBED here and the versions in docs/31-prototype-role.md"
            );
        }
    }

    fn canvas(root: &Path, kind: &str, id: &str) {
        fs::create_dir_all(root.join("frames")).unwrap();
        fs::write(root.join("canvas.json"), serde_json::json!({
            "kind":kind, "frames":[{"id":id, "title":"Test"}]
        }).to_string()).unwrap();
        fs::write(root.join("frames").join(format!("{id}.jsx")),
            format!("export default () => <div>{id}</div>")).unwrap();
    }

    #[test]
    fn frame_shell_and_imports_stay_with_the_requested_version() {
        let (roots, base) = roots("frame-version");
        let chat = base.join("prototypes").join(ID);
        canvas(&chat.join("files"), "mobile", "now");
        canvas(&chat.join("versions/1"), "deck", "then");
        fs::write(chat.join("files/theme.css"), "@theme { --color-now: red; }").unwrap();
        fs::write(chat.join("versions/1/theme.css"), "@theme { --color-then: blue; }").unwrap();

        for (dir, id, other, top, bottom, deck) in [
            ("files", "now", "then", 47, 34, false),
            ("versions/1", "then", "now", 0, 0, true),
        ] {
            let at = |name: &str| respond(&roots, &format!("/{ID}/{dir}/{name}"));
            let shell = at(&format!(".kibo-frame-{id}"));
            assert_eq!(shell.status(), 200);
            assert_eq!(shell.headers()["Content-Type"], "text/html; charset=utf-8");
            let html = body(&shell);
            assert!(html.starts_with(&format!("<!doctype html><html><head>{PANEL_SCRIPTS}")));
            assert!(html.contains(&format!("import(\"./frames/{id}.jsx\")")));
            assert!(html.contains(&format!("--safe-top:{top}px;--safe-bottom:{bottom}px")));
            assert!(html.contains("html{overscroll-behavior:contain}"));
            assert!(html.contains(&format!("connectFrame(window, {deck})")));
            assert!(html.contains("onUncaughtError") && html.contains("createElement(Frame)"));
            assert!(html.contains(&format!("--color-{id}")) && !html.contains(&format!("--color-{other}")));
            assert!(html.contains("/lib/tailwind.js") && !html.contains("babel"));
            let map = html.split_once("<script type=\"importmap\">").unwrap().1.split_once("</script>").unwrap().0;
            let map: serde_json::Value = serde_json::from_str(map).unwrap();
            assert_eq!(map["imports"]["react/jsx-runtime"], "/lib/react-jsx-runtime.js");
            assert_eq!(map["imports"]["react-dom/client"], "/lib/react-dom-client.js");
            assert_eq!(map["imports"]["lucide-react"], "/lib/lucide-react.js");
            assert_eq!(map["imports"]["motion/react-sync"], "/lib/motion.js");
            assert_eq!(map["imports"]["react-chartjs-2"], "/lib/react-chartjs-2.js");
            assert_eq!(map["imports"]["chart.js"], map["imports"]["chart.js/auto"]);
            assert_eq!(map["imports"]["react"], "/lib/react.js");
            assert_eq!(at(&format!(".kibo-frame-{other}")).status(), 404);

            let module = at(&format!("frames/{id}.jsx"));
            assert_eq!(module.status(), 200);
            assert_eq!(module.headers()["Content-Type"], "text/javascript; charset=utf-8");
            assert!(body(&module).contains("react/jsx-runtime"));
            assert!(body(&module).contains(&format!("frames/{id}.jsx:1:22")));
            assert!(!body(&module).contains("<div>"));
            for response in [&shell, &module] {
                assert_eq!(response.headers()["Content-Security-Policy"], CSP);
                assert_eq!(response.headers()["Access-Control-Allow-Origin"], "*");
                assert_eq!(response.headers()["X-Content-Type-Options"], "nosniff");
                assert_eq!(response.headers()["Cache-Control"], "no-store");
            }
        }
    }

    #[test]
    fn frame_needs_a_declared_module_and_treats_the_theme_as_data() {
        let (roots, base) = roots("frame-theme");
        let files = base.join("prototypes").join(ID).join("files");
        let at = |id: &str| respond(&roots, &format!("/{ID}/files/.kibo-frame-{id}"));
        assert_eq!(at("home").status(), 404);
        canvas(&files, "web", "home");
        assert_eq!(at("home").status(), 200);
        fs::write(files.join("theme.css"), "/* </script><script>unexpected()</script> */").unwrap();
        let shell = at("home");
        assert_eq!(shell.status(), 200);
        assert!(body(&shell).contains("unexpected()"));
        assert!(!body(&shell).contains("<script>unexpected()"));
        fs::write(files.join("frames/other.jsx"), "export default 0").unwrap();
        assert_eq!(at("other").status(), 404);
        fs::remove_file(files.join("frames/home.jsx")).unwrap();
        assert_eq!(at("home").status(), 404);
        fs::write(files.join("canvas.json"), "{").unwrap();
        assert_eq!(at("other").status(), 404);
    }

    /// What a frame accepts as an import is what its import map resolves,
    /// bar the two specifiers the shell's own module imports: a specifier in
    /// one list only is a page that fails at present or at load.
    #[test]
    fn the_specifiers_a_frame_accepts_are_the_ones_its_import_map_resolves() {
        let provided = crate::domain::pages::prototype::canvas::PROVIDED;
        let mapped: Vec<&str> = IMPORT_MAP.iter().map(|(specifier, _)| *specifier).collect();
        for specifier in provided {
            assert!(mapped.contains(specifier), "{specifier} is accepted but never mapped");
        }
        for specifier in &mapped {
            if matches!(*specifier, "react-dom/client" | "react/jsx-runtime") {
                continue;
            }
            assert!(provided.contains(specifier), "{specifier} is mapped but no page may import it");
        }
        for (specifier, path) in IMPORT_MAP {
            assert!(path.starts_with("/lib/") && !path.contains(".."), "{specifier} → {path}");
        }
    }

    /// The bundled faces and their tokens ride in front of the frame's own
    /// theme, so `font-*` utilities work and a page's theme still overrides.
    #[test]
    fn a_frame_puts_the_bundled_fonts_before_the_pages_own_theme() {
        let (roots, base) = roots("frame-fonts");
        let libs = base.join("libs");
        fs::create_dir_all(libs.join("fonts")).unwrap();
        fs::write(libs.join("fonts/unbounded-latin-wght-normal.woff2"), b"FONT").unwrap();
        fs::write(
            libs.join("fonts.css"),
            "@font-face {\n  font-family: \"Unbounded\";\n}\n@theme {\n  --font-unbounded: \"Unbounded\", sans-serif;\n}\n",
        )
        .unwrap();
        let files = base.join("prototypes").join(ID).join("files");
        canvas(&files, "web", "home");
        fs::write(files.join("theme.css"), "@theme { --font-unbounded: \"Rubik\", sans-serif; }").unwrap();
        let shell = body(&respond(&roots, &format!("/{ID}/files/.kibo-frame-home"))).to_string();
        let bundled = shell.find("--font-unbounded: \\\"Unbounded\\\"").expect("the bundled faces");
        let own = shell.find("--font-unbounded: \\\"Rubik\\\"").expect("the page's own theme");
        assert!(bundled < own, "the page's theme comes after the bundled fonts");
        let font = respond(&roots, "/lib/fonts/unbounded-latin-wght-normal.woff2");
        assert_eq!((font.status().as_u16(), font.headers()["Content-Type"].to_str().unwrap()), (200, "font/woff2"));
    }

    #[test]
    fn a_bad_component_is_a_throwing_module_with_a_relative_diagnostic() {
        let (roots, base) = roots("frame-error");
        let files = base.join("prototypes").join(ID).join("files");
        fs::create_dir(files.join("components")).unwrap();
        let component = files.join("components/card.jsx");
        let get = || respond(&roots, &format!("/{ID}/files/components/card.jsx"));
        for bad in ["const a = ;", "const a = 1; const a = 2;"] {
            fs::write(&component, bad).unwrap();
            let module = get();
            assert_eq!(module.status(), 200);
            assert_eq!(module.headers()["Content-Type"], JS);
            let message = body(&module).strip_prefix("throw new Error(").unwrap()
                .strip_suffix(");\nexport default null;").unwrap();
            let message: String = serde_json::from_str(message).unwrap();
            assert!(message.starts_with("components/card.jsx:1:"), "{message}");
        }
        fs::write(&component, [0xff]).unwrap();
        assert!(body(&get()).contains("invalid UTF-8"));
        fs::write(&component, "export const Card = () => <article/>").unwrap();
        assert!(body(&get()).contains("components/card.jsx:1:"));
        assert!(body(&get()).contains("data-kibo-src"));
        assert!(!body(&get()).contains("throw new Error"));
    }

    #[test]
    fn jsx_and_virtual_frames_cannot_change_roots() {
        let (roots, base) = roots("frame-paths");
        let chat = base.join("prototypes").join(ID);
        canvas(&chat.join("files"), "web", "home");
        canvas(&chat.join("versions/1"), "web", "old");
        for name in ["0", "latest", "+1", "4294967296"] {
            canvas(&chat.join("versions").join(name), "web", "old");
            let path = format!("/{ID}/versions/{name}/.kibo-frame-old");
            assert_eq!(respond(&roots, &path).status(), 404, "{path}");
        }
        fs::write(chat.join("secret.jsx"), "export default 1").unwrap();
        for path in [
            "files/../secret.jsx", "files/%2e%2e%2fsecret.jsx", "files/frames/../frames/home.jsx",
            "versions/1/../../secret.jsx", "versions/%2e%2e/secret.jsx",
            "versions/..%2ffiles/.kibo-frame-home", "versions/1/.kibo-frame-..%2fhome",
            "files/.kibo-frame-home%22", "files/.kibo-frame-home/extra",
        ] {
            assert_eq!(respond(&roots, &format!("/{ID}/{path}")).status(), 404, "{path}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_link_cannot_supply_a_frame_or_its_module_from_outside() {
        use std::os::unix::fs::symlink;
        let (roots, base) = roots("frame-links");
        let chat = base.join("prototypes").join(ID);
        canvas(&chat.join("files"), "web", "home");
        canvas(&chat.join("versions/1"), "web", "home");
        let at = |path: &str| respond(&roots, &format!("/{ID}/{path}"));
        fs::remove_file(chat.join("files/frames/home.jsx")).unwrap();
        symlink(chat.join("versions/1/frames/home.jsx"), chat.join("files/frames/home.jsx")).unwrap();
        assert_eq!(at("files/frames/home.jsx").status(), 404);
        assert_eq!(at("files/.kibo-frame-home").status(), 404);
        symlink(chat.join("versions/1"), chat.join("versions/2")).unwrap();
        assert_eq!(at("versions/2/frames/home.jsx").status(), 404);
        assert_eq!(at("versions/2/.kibo-frame-home").status(), 404);
    }

    #[test]
    fn legacy_html_with_the_frame_prefix_is_still_a_page() {
        let (roots, base) = roots("frame-legacy");
        let files = base.join("prototypes").join(ID).join("files");
        for name in [".kibo-frame-home.html", ".kibo-error-home.htm"] {
            fs::write(files.join(name), "old").unwrap();
            assert_eq!(served(&respond(&roots, &format!("/{ID}/files/{name}"))), "old");
        }
    }

    #[test]
    fn a_named_import_failure_reports_the_original_component_error() {
        let (roots, base) = roots("frame-named-error");
        let files = base.join("prototypes").join(ID).join("files");
        canvas(&files, "web", "home");
        fs::create_dir(files.join("components")).unwrap();
        fs::write(files.join("frames/home.jsx"),
            "import { Card } from '../components/ui.jsx'; export default () => <Card/>;").unwrap();
        fs::write(files.join("components/ui.jsx"), "export {Card} from './card.jsx';").unwrap();
        let card = files.join("components/card.jsx");
        fs::write(&card, "export const Card = ;").unwrap();
        let shell = respond(&roots, &format!("/{ID}/files/.kibo-frame-home"));
        assert!(body(&shell).contains("import(\"./.kibo-error-home\")"));
        let error = || respond(&roots, &format!("/{ID}/files/.kibo-error-home"));
        assert!(body(&error()).contains("components/card.jsx:1:"));
        fs::write(&card, "const x=1; const x=2;").unwrap();
        assert!(body(&error()).contains("components/card.jsx:1:"));
        fs::remove_file(&card).unwrap();
        assert!(body(&error()).contains("components/card.jsx: module not found"));
        fs::write(&card, "import './ui.jsx'; export const Card = () => <b/>").unwrap();
        assert_eq!(body(&error()), "export default null;");
    }
}

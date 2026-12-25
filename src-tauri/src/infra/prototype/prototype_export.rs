//! "Save as…" in the Preview panel (`docs/31-prototype-role.md`, decision 7):
//! a page the panel shows, as one HTML file any browser opens from disk.
//!
//! A browser has no `artifact://`, and loads no module from `file://`, so
//! every `/lib/…` the page names becomes a `data:` URL of that library. The
//! React modules are shims over one `react-all.js` they import relatively,
//! which a `data:` URL cannot do: they import it by a bare name instead, and
//! the page's import map gets that name — one copy, one React. The user's
//! pictures the page names as `assets/<name>` become `data:` URLs too.

mod canvas;

use std::fs;
use std::path::Path;

use base64::Engine as _;

use crate::domain::pages::prototype::{PrototypeError, ASSETS};
use crate::infra::prototype::prototype_protocol::{self, Roots};

/// The preview's rules, carried into the file: nothing the page loads, fetches
/// or posts leaves it — `form-action` and `base-uri` are two that `default-src`
/// does not cover. What no CSP can stop in a file of its own is the page
/// navigating itself away; in the panel the window's `frame-src` stops that.
const CSP: &str = "default-src 'unsafe-inline' data: blob:; connect-src 'none'; form-action 'none'; base-uri 'none'";

/// How a shim names `react-all.js`, as built by `scripts/build-prototype-libs.ts`.
const REACT_ALL: &str = "\"./react-all.js\"";
/// The bare name it is given in the file's import map.
const REACT_ALL_NAME: &str = "kibo-react-all";

/// Writes `page` — of the chat's working folder, or of version `version` —
/// to `dest`, the libraries it names inside it. `dest` comes from the
/// system's save dialog: it is the user's choice, not second-guessed.
pub fn export(roots: &Roots, chat_id: &str, version: Option<u32>, page: &str, dest: &Path) -> Result<(), PrototypeError> {
    let mut segments = vec![chat_id.to_string()];
    match version {
        Some(n) => segments.extend(["versions".to_string(), n.to_string()]),
        None => segments.push("files".to_string()),
    }
    let single = page.strip_prefix(".kibo-frame-").filter(|id| !id.contains('.'));
    if page == "canvas.json" || single.is_some() {
        let html = canvas::render(roots, &segments, single)?;
        return fs::write(dest, html).map_err(|source| PrototypeError::Io { path: dest.display().to_string(), source });
    }
    segments.extend(page.split('/').map(str::to_string));
    let html = prototype_protocol::file(roots, &segments)
        .and_then(|file| fs::read(file).ok())
        .ok_or_else(|| PrototypeError::NoPage(page.to_string()))?;
    let lib = |name: &str| prototype_protocol::resolve(roots, &format!("/lib/{name}")).and_then(|file| fs::read(file).ok());
    // Beside the page, as the preview resolves `assets/…` — through the same
    // check, so a link out of the folder is not followed into the file.
    let beside = &segments[..segments.len() - 1];
    let asset = |name: &str| picture(roots, beside, name);
    let out = with_assets(&inline(&String::from_utf8_lossy(&html), lib), asset);
    fs::write(dest, out).map_err(|source| PrototypeError::Io { path: dest.display().to_string(), source })
}

fn picture(roots: &Roots, beside: &[String], name: &str) -> Option<String> {
    let path: Vec<String> = beside.iter().cloned().chain([ASSETS.to_string(), name.to_string()]).collect();
    let file = prototype_protocol::file(roots, &path)?;
    let bytes = fs::read(&file).ok()?;
    Some(format!("data:{};base64,{}", prototype_protocol::mime(&file), base64::engine::general_purpose::STANDARD.encode(bytes)))
}

/// The bundled `@font-face` rules a page names, their files embedded as
/// `data:` URLs: a saved file loads nothing from beside it, and a family the
/// page never mentions stays out of it. `used` is the page's own text — its
/// modules and `theme.css` — searched for the family by name
/// (`"Playfair Display"`) or as its token (`font-playfair-display`).
pub(crate) fn fonts(roots: &Roots, used: &str) -> String {
    let css = prototype_protocol::fonts_css(roots);
    let hay = used.to_lowercase().replace('_', " ");
    let mut out = String::with_capacity(css.len());
    let mut rest = css.as_str();
    while let Some(at) = rest.find("@font-face") {
        out.push_str(&rest[..at]);
        let Some(end) = rest[at..].find('}') else { out.push_str(&rest[at..]); return out };
        let (block, tail) = rest[at..].split_at(end + 1);
        let family = block
            .split("font-family:")
            .nth(1)
            .and_then(|value| value.split('"').nth(1))
            .unwrap_or_default()
            .to_lowercase();
        let token = format!("font-{}", family.replace(' ', "-"));
        if !family.is_empty() && (hay.contains(&family) || hay.contains(&token)) {
            out.push_str(&embed_font(roots, block));
        }
        rest = tail;
    }
    out.push_str(rest);
    out
}

fn embed_font(roots: &Roots, block: &str) -> String {
    let mut out = String::with_capacity(block.len());
    let mut rest = block;
    while let Some(at) = rest.find("/lib/fonts/") {
        out.push_str(&rest[..at]);
        let end = rest[at..].find(')').map_or(rest.len(), |n| at + n);
        let name = &rest[at + "/lib/fonts/".len()..end];
        match prototype_protocol::resolve(roots, &format!("/lib/fonts/{name}")).and_then(|file| fs::read(&file).ok()) {
            Some(bytes) => out.push_str(&format!(
                "data:{};base64,{}",
                prototype_protocol::mime(Path::new(name)),
                base64::engine::general_purpose::STANDARD.encode(bytes)
            )),
            None => out.push_str(&rest[at..end]),
        }
        rest = &rest[end..];
    }
    out.push_str(rest);
    out
}

/// The page with every quoted `/lib/<name>` it names in place, and the CSP.
fn inline(page: &str, lib: impl Fn(&str) -> Option<Vec<u8>>) -> String {
    let mut out = String::with_capacity(page.len());
    let mut rest = page;
    let mut react_all = false;
    while let Some(at) = rest.find("/lib/") {
        let quote = at.checked_sub(1).map(|q| rest.as_bytes()[q]).filter(|q| matches!(q, b'"' | b'\''));
        let end = quote.and_then(|q| rest[at..].find(q as char).map(|end| at + end));
        match end.and_then(|end| lib(&rest[at + "/lib/".len()..end]).map(|bytes| (end, bytes))) {
            Some((end, bytes)) => {
                let (bytes, shim) = unshimmed(bytes);
                react_all |= shim;
                out.push_str(&rest[..at]);
                out.push_str(&data_url(&bytes));
                rest = &rest[end..];
            }
            None => {
                out.push_str(&rest[..at + "/lib/".len()]);
                rest = &rest[at + "/lib/".len()..];
            }
        }
    }
    out.push_str(rest);
    if react_all {
        if let Some(bytes) = lib("react-all.js") {
            out = with_import(&out, REACT_ALL_NAME, &data_url(&bytes));
        }
    }
    prototype_protocol::in_head(&out, &format!(r#"<meta http-equiv="Content-Security-Policy" content="{CSP}">"#))
}

/// The page with every `assets/<name>` it names — or `./assets/<name>`,
/// after a quote, a parenthesis or a backtick, as `src`, `url()` and JSX
/// write it — in place as the `data:` URL `asset` gives; what it has none
/// for is left as written.
fn with_assets(page: &str, asset: impl Fn(&str) -> Option<String>) -> String {
    const PREFIX: &str = "assets/";
    let opens = |prefix: &str| prefix.ends_with(['"', '\'', '`']) || prefix.trim_end().ends_with('(');
    let mut out = String::with_capacity(page.len());
    let mut rest = page;
    while let Some(at) = rest.find(PREFIX) {
        let before = &rest[..at];
        let start = if before.ends_with("./") && opens(&before[..before.len() - 2]) {
            Some(at - 2)
        } else {
            opens(before).then_some(at)
        };
        let name_at = at + PREFIX.len();
        let name_end = rest[name_at..].find(|c: char| !(c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))).map_or(rest.len(), |n| name_at + n);
        match start.and_then(|start| asset(&rest[name_at..name_end]).map(|url| (start, url))) {
            Some((start, url)) => {
                out.push_str(&rest[..start]);
                out.push_str(&url);
                rest = &rest[name_end..];
            }
            None => {
                out.push_str(&rest[..name_at]);
                rest = &rest[name_at..];
            }
        }
    }
    out.push_str(rest);
    out
}

/// A React shim importing `react-all.js` by its bare name; anything else as it is.
fn unshimmed(bytes: Vec<u8>) -> (Vec<u8>, bool) {
    match std::str::from_utf8(&bytes) {
        Ok(text) if text.contains(REACT_ALL) => (text.replace(REACT_ALL, &format!("\"{REACT_ALL_NAME}\"")).into_bytes(), true),
        _ => (bytes, false),
    }
}

fn data_url(script: &[u8]) -> String {
    format!("data:text/javascript;charset=utf-8;base64,{}", base64::engine::general_purpose::STANDARD.encode(script))
}

/// The page with `name` → `url` added to its import map; as it was when it
/// has none that reads as one.
fn with_import(page: &str, name: &str, url: &str) -> String {
    let lower = page.to_ascii_lowercase();
    let body = lower.find("importmap").and_then(|at| {
        let start = at + lower[at..].find('>')? + 1;
        Some((start, start + lower[start..].find("</script")?))
    });
    let Some((start, end)) = body else { return page.to_string() };
    let Ok(mut map) = serde_json::from_str::<serde_json::Value>(&page[start..end]) else { return page.to_string() };
    let Some(imports) = map.get_mut("imports").and_then(|imports| imports.as_object_mut()) else {
        return page.to_string();
    };
    imports.insert(name.to_string(), url.into());
    format!("{}{map}{}", &page[..start], &page[end..])
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::temp_dir;
    use std::path::PathBuf;

    const ID: &str = "0b9d6a0e-4f4e-4c8e-9a51-3c2f1d7e8a10";

    /// The React page the role's prompt starts from, as far as its libraries go.
    const PAGE: &str = r#"<!doctype html>
<html><head><meta charset="utf-8">
<script type="importmap">
{"imports": {
  "react": "/lib/react.js",
  "lucide-react": "/lib/lucide-react.js"
}}
</script>
<script src="/lib/tailwind.js"></script>
<script src='/lib/babel.min.js'></script>
</head><body><script type="text/babel" data-type="module">import { useState } from "react";</script></body></html>"#;

    fn roots(label: &str) -> (Roots, PathBuf) {
        let base = temp_dir(label);
        let chat = base.join("prototypes").join(ID);
        fs::create_dir_all(chat.join("files")).unwrap();
        fs::write(chat.join("files").join("index.html"), PAGE).unwrap();
        fs::create_dir_all(chat.join("versions").join("1")).unwrap();
        fs::write(chat.join("versions").join("1").join("index.html"), "<head><title>then</title></head>").unwrap();
        let libs = base.join("libs");
        fs::create_dir_all(&libs).unwrap();
        fs::write(libs.join("react.js"), "import { R } from \"./react-all.js\";\nexport default R;").unwrap();
        fs::write(libs.join("react-all.js"), "export const R = 'react';").unwrap();
        fs::write(libs.join("lucide-react.js"), "import \"react\";").unwrap();
        fs::write(libs.join("motion.js"), "import \"react\";").unwrap();
        fs::write(libs.join("chart.js"), "/* chart */").unwrap();
        fs::write(libs.join("react-chartjs-2.js"), "import \"chart.js\";").unwrap();
        fs::write(libs.join("tailwind.js"), "/* tailwind */").unwrap();
        fs::write(libs.join("babel.min.js"), "/* babel */").unwrap();
        fs::write(base.join("secret.txt"), "key").unwrap();
        (Roots { app_dir: Some(base.clone()), libs: Some(libs) }, base)
    }

    fn decoded(url: &str) -> String {
        let data = url.strip_prefix("data:text/javascript;charset=utf-8;base64,").expect("a data URL");
        String::from_utf8(base64::engine::general_purpose::STANDARD.decode(data).unwrap()).unwrap()
    }

    fn exported(roots: &Roots, base: &Path, version: Option<u32>, page: &str) -> Result<String, PrototypeError> {
        let dest = base.join("out.html");
        export(roots, ID, version, page, &dest)?;
        Ok(fs::read_to_string(dest).unwrap())
    }

    fn import_map(page: &str) -> serde_json::Value {
        let start = page.find("importmap\">").unwrap() + "importmap\">".len();
        let end = start + page[start..].find("</script>").unwrap();
        serde_json::from_str(&page[start..end]).unwrap()
    }

    #[test]
    fn every_library_is_in_the_file_and_nothing_points_back_into_the_app() {
        let (roots, base) = roots("export-libs");
        let out = exported(&roots, &base, None, "index.html").unwrap();
        assert!(!out.contains("/lib/") && !out.contains("artifact:"), "{out}");
        let map = import_map(&out);
        let imports = &map["imports"];
        // The shim imports the one copy of React by the name the map gives it.
        assert_eq!(decoded(imports["react"].as_str().unwrap()), "import { R } from \"kibo-react-all\";\nexport default R;");
        assert_eq!(decoded(imports[REACT_ALL_NAME].as_str().unwrap()), "export const R = 'react';");
        assert_eq!(decoded(imports["lucide-react"].as_str().unwrap()), "import \"react\";");
        let script = |quote: char| {
            let at = out.find(&format!("src={quote}data:")).unwrap() + 5;
            decoded(&out[at..at + out[at..].find(quote).unwrap()])
        };
        assert_eq!((script('"'), script('\'')), ("/* tailwind */".to_string(), "/* babel */".to_string()));
        // The preview's rules, first in the head.
        assert!(out.contains(&format!("<head><meta http-equiv=\"Content-Security-Policy\" content=\"{CSP}\"><meta charset")));
        assert!(!CSP.contains("artifact") && CSP.contains("connect-src 'none'"));
        assert!(CSP.contains("form-action 'none'") && CSP.contains("base-uri 'none'"));
    }

    #[test]
    fn a_page_without_libraries_is_saved_as_it_is_but_for_the_csp() {
        let (roots, base) = roots("export-plain");
        let out = exported(&roots, &base, Some(1), "index.html").unwrap();
        assert_eq!(out, format!("<head><meta http-equiv=\"Content-Security-Policy\" content=\"{CSP}\"><title>then</title></head>"));
    }

    /// What is not a library the app bundles — a name out of `/lib/`, one it
    /// does not have, a path that only mentions it — is left as written.
    #[test]
    fn only_a_bundled_library_is_put_in() {
        let (roots, base) = roots("export-escape");
        // `secret.txt` is beside `libs/`: one `..` out.
        let page = r#"<script src="/lib/../secret.txt"></script><script src="/lib/nothing.js"></script><p>see /lib/react.js and</p>"#;
        fs::write(base.join("prototypes").join(ID).join("files").join("index.html"), page).unwrap();
        let out = exported(&roots, &base, None, "index.html").unwrap();
        assert_eq!(out, format!("<meta http-equiv=\"Content-Security-Policy\" content=\"{CSP}\">{page}"));
    }

    /// The pictures a page names beside it go into the file; one it names
    /// that is not there, or a path that only looks like one, stays as written.
    #[test]
    fn the_pictures_a_page_names_are_in_the_file() {
        let (roots, base) = roots("export-assets");
        let files = base.join("prototypes").join(ID).join("files");
        fs::create_dir_all(files.join("assets")).unwrap();
        fs::write(files.join("assets").join("logo.png"), b"PNG").unwrap();
        fs::write(files.join("assets").join("team.jpg"), b"JPG").unwrap();
        fs::write(base.join("secret.png"), b"SECRET").unwrap();
        let page = r#"<img src="assets/logo.png"><img src='./assets/team.jpg'><div style="background:url(assets/logo.png)"></div><img src={`assets/logo.png`}><img src="assets/missing.png"><img src="img/assets/logo.png"><p>assets/logo.png</p><img src="assets/../../../../secret.png"><img src="x./assets/logo.png">"#;
        fs::write(files.join("index.html"), page).unwrap();

        let out = exported(&roots, &base, None, "index.html").unwrap();
        let png = format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(b"PNG"));
        let jpg = format!("data:image/jpeg;base64,{}", base64::engine::general_purpose::STANDARD.encode(b"JPG"));
        let body = &out[out.find("\">").unwrap() + 2..];
        assert_eq!(
            body,
            format!(r#"<img src="{png}"><img src='{jpg}'><div style="background:url({png})"></div><img src={{`{png}`}}><img src="assets/missing.png"><img src="img/assets/logo.png"><p>assets/logo.png</p><img src="assets/../../../../secret.png"><img src="x./assets/logo.png">"#)
        );
    }

    #[test]
    fn a_page_out_of_the_folder_or_not_in_it_is_not_saved() {
        let (roots, base) = roots("export-no-page");
        for (version, page) in [(None, "missing.html"), (Some(2), "index.html"), (None, "../../../secret.txt"), (None, "../versions/1/index.html")] {
            assert!(matches!(exported(&roots, &base, version, page), Err(PrototypeError::NoPage(_))), "{version:?} {page}");
        }
        assert!(!base.join("out.html").exists());
    }

    #[test]
    fn a_destination_that_cannot_be_written_says_where() {
        let (roots, base) = roots("export-dest");
        let dest = base.join("no-such-dir").join("out.html");
        let err = export(&roots, ID, None, "index.html", &dest).unwrap_err();
        assert!(matches!(&err, PrototypeError::Io { path, .. } if path == &dest.display().to_string()), "{err}");
    }

    #[test]
    fn a_map_that_does_not_read_as_one_is_left_alone() {
        assert_eq!(with_import("<p>no map</p>", "a", "b"), "<p>no map</p>");
        let broken = r#"<script type="importmap">{"imports": </script>"#;
        assert_eq!(with_import(broken, "a", "b"), broken);
        let scopes = r#"<script type="importmap">{"scopes": {}}</script>"#;
        assert_eq!(with_import(scopes, "a", "b"), scopes);
        assert_eq!(
            with_import(r#"<script type="importmap">{"imports": {}}</script>"#, "a", "b"),
            r#"<script type="importmap">{"imports":{"a":"b"}}</script>"#
        );
    }

    fn canvas_fixture(label: &str, version: Option<u32>) -> (Roots, PathBuf, PathBuf) {
        let (roots, base) = roots(label);
        let libs = roots.libs.as_ref().unwrap();
        for name in ["react-jsx-runtime.js", "react-dom-client.js"] {
            fs::copy(libs.join("react.js"), libs.join(name)).unwrap();
        }
        let files = base.join("prototypes").join(ID).join(if version.is_some() { "versions/1" } else { "files" });
        for dir in ["frames", "components", "assets"] {
            fs::create_dir_all(files.join(dir)).unwrap();
        }
        fs::write(files.join("canvas.json"), r#"{"kind":"mobile","frames":[
          {"id":"home","title":"</script><script>bad()</script>","statusBar":"light"},
          {"id":"cart","title":"Cart"}]}"#).unwrap();
        fs::write(files.join("frames/home.jsx"), r#"
          import { Logo } from "../components/Menu.jsx";
          export default () => <button data-goto="cart"><Logo/>../components/Menu.jsx</button>"#).unwrap();
        fs::write(files.join("frames/cart.jsx"), "export default () => <div data-goto='home'>CART</div>").unwrap();
        fs::write(files.join("components/Menu.jsx"), r#"export { Logo } from "./Logo.jsx";"#).unwrap();
        fs::write(files.join("components/Logo.jsx"), r#"
          import "./Menu.jsx";
          export const Logo = () => <img src="./assets/logo.png"/>"#).unwrap();
        fs::write(files.join("components/unused.jsx"), "export const secret = 42;").unwrap();
        fs::write(files.join("assets/logo.png"), "PNG").unwrap();
        fs::write(files.join("theme.css"), "p{background:url(assets/logo.png)} /* </script> */").unwrap();
        (roots, base, files)
    }

    fn config(html: &str) -> serde_json::Value {
        let (_, tail) = html.rsplit_once("play(window, ").unwrap();
        serde_json::from_str(tail.strip_suffix(");\n</script></body></html>").unwrap()).unwrap()
    }

    #[test]
    fn canvas_export_css_urls_allow_spaces_in_the_parentheses() {
        let (roots, base, files) = canvas_fixture("canvas-export-css", None);
        fs::write(files.join("theme.css"), "p{background:url( assets/logo.png )} div{background:url(\t./assets/logo.png\n)}").unwrap();
        let data = config(&exported(&roots, &base, None, "canvas.json").unwrap());
        let doc = data["document"].as_str().unwrap();
        assert_eq!(doc.matches("data:image/png;base64,UE5H").count(), 2);
    }

    /// A saved canvas carries the bundled fonts the page names as `data:`
    /// URLs — nothing beside the file — and leaves the others out.
    #[test]
    fn a_saved_canvas_embeds_only_the_fonts_the_page_names() {
        let (roots, base, files) = canvas_fixture("canvas-export-fonts", None);
        let libs = roots.libs.as_ref().unwrap();
        fs::create_dir_all(libs.join("fonts")).unwrap();
        fs::write(libs.join("fonts/unbounded-latin-wght-normal.woff2"), b"FONT").unwrap();
        fs::write(libs.join("fonts/caveat-latin-wght-normal.woff2"), b"CAVEAT").unwrap();
        fs::write(
            libs.join("fonts.css"),
            "@font-face {\n  font-family: \"Unbounded\";\n  src: url(/lib/fonts/unbounded-latin-wght-normal.woff2);\n}\n\
             @font-face {\n  font-family: \"Caveat\";\n  src: url(/lib/fonts/caveat-latin-wght-normal.woff2);\n}\n\
             @theme {\n  --font-unbounded: \"Unbounded\", sans-serif;\n}\n",
        )
        .unwrap();
        fs::write(files.join("frames/cart.jsx"), r#"export default () => <div data-goto="home" className="font-unbounded">CART</div>"#).unwrap();
        let out = exported(&roots, &base, None, "canvas.json").unwrap();
        let font = base64::engine::general_purpose::STANDARD.encode(b"FONT");
        let unused = base64::engine::general_purpose::STANDARD.encode(b"CAVEAT");
        assert!(out.contains(&format!("data:font/woff2;base64,{font}")), "the named family travels in the file");
        assert!(!out.contains(&unused) && !out.contains("Caveat"), "a family the page never names stays out");
        assert!(!out.contains("/lib/fonts/"), "no font points back into the app");
    }

    /// Requires the bundled libraries and a local Chromium executable.
    #[test]
    #[ignore = "set KIBO_CHROMIUM to the browser executable"]
    fn canvas_export_loads_from_disk_in_chromium() {
        let (mut roots, base, files) = canvas_fixture("canvas-browser", None);
        roots.libs = Some(Path::new(env!("CARGO_MANIFEST_DIR")).join("prototype-libs"));
        fs::write(files.join("components/Go.jsx"), r#"
          import { useEffect, useRef } from "react";
          export default function Go() {
            const ref = useRef(null);
            useEffect(() => { ref.current.click() }, []);
            return <button ref={ref} data-goto="cart">Cart</button>;
          }"#).unwrap();
        fs::write(files.join("frames/home.jsx"), "export {default} from '../components/Go.jsx'").unwrap();
        fs::write(files.join("frames/cart.jsx"), r#"
          import { useEffect } from "react";
          export default function Cart() {
            useEffect(() => parent.postMessage({ kibo: "page-error", message: "cart mounted" }, "*"), []);
            return <h1>Cart</h1>;
          }"#).unwrap();
        let path = base.join("out.html");
        export(&roots, ID, None, "canvas.json", &path).unwrap();
        fs::remove_dir_all(files).unwrap();
        let output = std::process::Command::new(std::env::var_os("KIBO_CHROMIUM").expect("KIBO_CHROMIUM"))
            .args(["--headless", "--no-first-run", "--disable-background-networking", "--virtual-time-budget=5000", "--dump-dom"])
            .arg(format!("--user-data-dir={}", base.join("profile").display()))
            .arg(path)
            .output().unwrap();
        let html = String::from_utf8_lossy(&output.stdout);
        assert!(output.status.success() && html.contains("<title>Cart</title>") && html.contains(">cart mounted</aside>"),
            "the offline frame did not mount: {}", String::from_utf8_lossy(&output.stderr));
    }

    #[test]
    fn canvas_export_packs_the_graph_theme_and_libraries_once() {
        let (roots, base, _) = canvas_fixture("canvas-export", None);
        let html = exported(&roots, &base, None, "canvas.json").unwrap();
        assert_eq!(html.matches("</script>").count(), 1);
        assert!(html.contains(CSP) && html.contains("sandbox") && html.contains("function play("));
        let config = config(&html);
        assert_eq!(config["kind"], "mobile");
        assert_eq!(config["size"], serde_json::json!([390,844]));
        assert_eq!(config["frames"][0]["id"], "home");
        assert_eq!(config["frames"][0]["statusBar"], "light");
        assert_eq!(config["frames"][1]["id"], "cart");
        let page = config["document"].as_str().unwrap();
        assert!(page.contains("--safe-top:47px;--safe-bottom:34px"));
        assert!(page.contains("function connectFrame("));
        assert!(page.contains("connectFrame(window, false)") && page.contains("import(document.documentElement.dataset.entry)"));
        assert!(page.contains("background:url(data:image/png;base64,UE5H)"));
        assert!(!page.contains("/lib/") && !page.contains("artifact:") && !page.contains("babel"));
        assert_eq!(page.matches("</script>").count(), 4);
        let map = import_map(page);
        let imports = &map["imports"];
        assert_eq!(imports.as_object().unwrap().len(), 13);
        let code = |name: &str| decoded(imports[name].as_str().unwrap());
        for key in ["react", "react/jsx-runtime", "react-dom/client"] {
            assert!(code(key).contains("kibo-react-all"));
        }
        assert!(code("kibo-react-all").contains("export const R"));
        assert!(code("lucide-react").contains("react"));
        assert!(code("motion/react-sync").contains("react"));
        // React's chart wrapper imports the chart library by bare name, and the
        // two specifiers reach it by one data URL — one module in the file.
        assert!(code("react-chartjs-2").contains("chart.js"));
        assert_eq!(imports["chart.js"], imports["chart.js/auto"]);
        assert!(page.contains(&data_url(b"/* tailwind */")));
        let home = code("kibo/frames/home.jsx");
        assert!(home.contains("from \"kibo/components/Menu.jsx\"") && home.contains("../components/Menu.jsx"));
        assert!(home.contains("data-goto") && !home.contains("data-kibo-src"));
        assert!(code("kibo/components/Menu.jsx").contains("from \"kibo/components/Logo.jsx\""));
        let logo = code("kibo/components/Logo.jsx");
        assert!(logo.contains("import \"kibo/components/Menu.jsx\"") && logo.contains("data:image/png;base64,UE5H"));
        assert!(code("kibo/frames/cart.jsx").contains("CART"));
    }

    #[test]
    fn canvas_export_honors_snapshot_and_single_frame_boundaries() {
        let (roots, base, files) = canvas_fixture("canvas-export-single", Some(1));
        assert!(exported(&roots, &base, None, "canvas.json").is_err());
        assert!(exported(&roots, &base, Some(1), ".kibo-frame-absent").is_err());
        let forced = config(&exported(&roots, &base, Some(1), ".kibo-frame-home").unwrap());
        assert_eq!(forced["frames"].as_array().unwrap().len(), 1);
        let map = import_map(forced["document"].as_str().unwrap());
        assert!(map["imports"]["kibo/frames/cart.jsx"].is_null());
        assert!(map["imports"]["kibo/components/Logo.jsx"].is_string());
        // A standalone screen has no navigation, even while another screen is being edited.
        fs::write(files.join("canvas.json"), r#"{"kind":"web","frames":[{"id":"cart","title":"First"}]}"#).unwrap();
        let cart = config(&exported(&roots, &base, Some(1), ".kibo-frame-cart").unwrap());
        assert_eq!(cart["size"], serde_json::json!([1440,900]));
        assert_eq!(cart["frames"][0]["id"], "cart");
        fs::write(files.join("canvas.json"), r#"{"kind":"deck","frames":[{"id":"cart","title":"First"}]}"#).unwrap();
        fs::remove_file(files.join("theme.css")).unwrap();
        let deck = config(&exported(&roots, &base, Some(1), "canvas.json").unwrap());
        assert_eq!(deck["size"], serde_json::json!([1920,1080]));
        let page = deck["document"].as_str().unwrap();
        assert!(page.contains("connectFrame(window, true)") && page.contains("--safe-top:0px;--safe-bottom:0px"));
        assert!(import_map(page)["imports"]["kibo/components/Menu.jsx"].is_null());
    }

    #[test]
    fn canvas_export_refuses_broken_or_external_dependencies_before_writing() {
        let (roots, base, files) = canvas_fixture("canvas-export-bad", None);
        for source in [
            "export default () => <div data-goto='missing'/>",
            "export const Page = () => null",
            "export default () => <div>",
            "import '../../outside.jsx'; export default () => null",
            "import 'other'; export default () => null",
            "import './gone.jsx'; export default () => null",
        ] {
            fs::write(files.join("frames/cart.jsx"), source).unwrap();
            assert!(exported(&roots, &base, None, "canvas.json").is_err(), "{source}");
        }
        fs::write(files.join("frames/cart.jsx"), "export default () => null").unwrap();
        fs::remove_file(roots.libs.as_ref().unwrap().join("react-all.js")).unwrap();
        assert!(exported(&roots, &base, None, "canvas.json").is_err());
        assert!(!base.join("out.html").exists());
    }
}

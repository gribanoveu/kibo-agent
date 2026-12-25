//! Present a checked canvas or legacy HTML page and keep its version.

use crate::domain::llm::llm::LlmToolDefinition;
use crate::domain::pages::prototype::Manifest;
use crate::domain::chat::tools::{PresentArgs, ToolError, ToolResult, ToolScope};
use crate::infra::prototype::prototype_store;
use crate::services::agents::ai_tools::resolve::{relative_to_root, resolve_existing};

/// A card's name, not a sentence.
const MAX_TITLE_CHARS: usize = 80;

pub fn present(scope: &ToolScope, args: &PresentArgs) -> Result<ToolResult, ToolError> {
    let invalid = |reason: String| ToolError::InvalidArguments { tool: "present".into(), reason };
    let title = args.title.trim();
    if title.is_empty() {
        return Err(invalid("title is empty — name the page in a few words".into()));
    }
    if title.chars().count() > MAX_TITLE_CHARS {
        return Err(invalid(format!("the title is over {MAX_TITLE_CHARS} characters — a few words name the page")));
    }
    let root = prototype_store::canvas_root(scope.root(), None)?;
    let path = if let Some(mut view) = crate::services::pages::prototype_canvas::inspect(&root)? {
        if args.path.is_some() {
            view.errors.push("omit path for a canvas, use id to focus a frame".into());
        }
        let selected = match &args.id {
            None => view.frames.first(),
            Some(id) => view.frames.iter().find(|frame| &frame.id == id),
        };
        if let Some(id) = &args.id {
            if selected.is_none() {
                view.errors.push(format!("unknown frame {id:?}"));
            }
        }
        if !view.errors.is_empty() {
            return Err(invalid(view.errors.join("\n")));
        }
        selected.ok_or_else(|| invalid("canvas.json: add a frame".into()))?.path.clone()
    } else {
        if args.id.is_some() {
            return Err(invalid("id requires canvas.json".into()));
        }
        let path = args.path.as_deref().ok_or_else(|| invalid("provide an HTML path or write canvas.json".into()))?;
        let page = resolve_existing(scope, path)?;
        let html = page.extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case("html") || e.eq_ignore_ascii_case("htm"));
        if !page.is_file() || !html {
            return Err(invalid(format!("{path} is not an HTML page — present the .html file the user should see")));
        }
        relative_to_root(scope, &page)?
    };
    let version = prototype_store::kept(scope.root())?;
    let was = prototype_store::manifest(scope.root())?;
    let at = chrono::Utc::now().to_rfc3339();
    prototype_store::write_manifest(scope.root(), &Manifest::presented(was, title, &path, version, &at))?;
    Ok(ToolResult::Presented { path, title: title.to_string(), version, focus: args.id.clone() })
}

pub(super) fn definition() -> LlmToolDefinition {
    LlmToolDefinition {
        name: "present".to_string(),
        description: "Show the finished canvas beside the chat and keep a numbered version. Call after changes worth seeing. Omit path for canvas.json, optionally focus a frame by id. For legacy HTML without canvas.json supply path.".into(),
        parameters: serde_json::json!({
            "type": "object",
            "properties": {
                "id": { "type": "string", "description": "Optional frame to center on. Omit for the whole canvas." },
                "path": {
                    "type": "string",
                    "description": "The HTML page, relative to the chat's folder, e.g. index.html."
                },
                "title": {
                    "type": "string",
                    "description": "What the page is, in a few words, for its card: \"Coffee shop landing page\"."
                }
            },
            "required": ["title"]
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    const ID: &str = "3c5e7a9b-1d2f-4a6c-8e0b-2d4f6a8c0e1a";

    /// A chat's working folder, as `prototype_store` makes it, with a page.
    fn chat(label: &str) -> (ToolScope, std::path::PathBuf) {
        let files = crate::testing::temp_dir(label).join("prototypes").join(ID).join("files");
        fs::create_dir_all(&files).unwrap();
        fs::write(files.join("index.html"), "<h1>hi</h1>").unwrap();
        (ToolScope::new(&files).unwrap(), files)
    }

    fn args(path: &str, title: &str) -> PresentArgs {
        PresentArgs { path: Some(path.into()), id: None, title: title.into() }
    }

    #[test]
    fn a_page_is_presented_and_its_folder_kept_as_the_next_version() {
        let (scope, files) = chat("present-ok");
        let shown = present(&scope, &args("index.html", "  Coffee shop  ")).unwrap();
        assert_eq!(shown, ToolResult::Presented { path: "index.html".into(), title: "Coffee shop".into(), version: 1, focus: None });
        assert!(files.parent().unwrap().join("versions").join("1").join("index.html").is_file());
        fs::write(files.join("index.html"), "<h1>hello</h1>").unwrap();
        let changed = present(&scope, &args("./index.html", "Coffee shop")).unwrap();
        assert!(matches!(changed, ToolResult::Presented { version: 2, .. }), "{changed:?}");
        // Presented again with nothing changed: the version it already is, not a copy of it.
        let again = present(&scope, &args("index.html", "Coffee shop")).unwrap();
        assert!(matches!(again, ToolResult::Presented { version: 2, .. }), "{again:?}");
        assert!(!files.parent().unwrap().join("versions").join("3").exists());
    }

    #[test]
    fn a_present_writes_the_manifest_and_keeps_the_users_title() {
        let (scope, files) = chat("present-manifest");
        present(&scope, &args("index.html", "Coffee shop")).unwrap();
        let written = prototype_store::manifest(&files).unwrap().unwrap();
        assert_eq!((written.title.as_str(), written.page.as_str(), written.version, written.title_by_user), ("Coffee shop", "index.html", 1, false));
        assert!(chrono::DateTime::parse_from_rfc3339(&written.presented).is_ok(), "{}", written.presented);

        prototype_store::write_manifest(&files, &Manifest { title: "Кофейня".into(), title_by_user: true, ..written }).unwrap();
        fs::write(files.join("menu.html"), "<h1>menu</h1>").unwrap();
        present(&scope, &args("menu.html", "Coffee shop menu")).unwrap();
        let after = prototype_store::manifest(&files).unwrap().unwrap();
        assert_eq!((after.title.as_str(), after.title_by_user), ("Кофейня", true), "the user's title outlasts a present");
        assert_eq!((after.page.as_str(), after.version), ("menu.html", 2));
    }

    /// What could only be a mistake is refused with what to do instead, and
    /// no version is kept for it.
    #[test]
    fn what_is_not_a_page_in_the_folder_is_refused_and_keeps_nothing() {
        let (scope, files) = chat("present-refused");
        fs::write(files.join("notes.md"), "# notes").unwrap();
        fs::create_dir_all(files.join("site.html")).unwrap();
        for (call, said) in [
            (args("notes.md", "Notes"), "not an HTML page"),
            (args("site.html", "A folder"), "not an HTML page"),
            (args("missing.html", "Gone"), "not found"),
            (args("../outside.html", "Out"), "escapes tool root"),
            (args("index.html", "  "), "title is empty"),
            (args("index.html", &"x".repeat(MAX_TITLE_CHARS + 1)), "over 80 characters"),
        ] {
            let refused = present(&scope, &call).unwrap_err().to_string();
            assert!(refused.to_lowercase().contains(&said.to_lowercase()), "{call:?}: {refused}");
        }
        assert!(!files.parent().unwrap().join("versions").exists());
    }

    /// Exercise the files and calls the model actually sees. A sample with
    /// broken imports, an unknown destination or a missing default fails here.
    #[test]
    fn prototype_prompt_example_presents_both_screens_and_keeps_legacy_html() {
        use crate::domain::chat::chat_role::ChatRole;
        let prompt = ChatRole::Prototype.prompt();
        let (scope, files) = chat("prototype-prompt");
        let calls: Vec<PresentArgs> = prompt.split('`')
            .filter(|text| text.starts_with('{') && text.ends_with('}'))
            .map(|text| serde_json::from_str(text).unwrap())
            .collect();
        let [whole, focus, legacy] = calls.as_slice() else { panic!("expected three present examples") };
        assert_eq!(legacy.id, None);
        assert!(matches!(present(&scope, legacy).unwrap(), ToolResult::Presented { path, .. } if path == "index.html"));
        for path in ["canvas.json", "components/Screen.jsx", "frames/menu.jsx", "frames/cart.jsx"] {
            let (_, rest) = prompt.split_once(&format!("`{path}`\n```")).expect(path);
            let (_, code) = rest.split_once('\n').unwrap();
            let (source, _) = code.split_once("\n```").unwrap();
            if path == "components/Screen.jsx" {
                assert!(source.contains(r#"paddingTop: "var(--safe-top)""#));
                assert!(source.contains(r#"paddingBottom: "var(--safe-bottom)""#));
            }
            let file = files.join(path);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(file, source).unwrap();
        }
        assert_eq!(whole.id, None);
        assert_eq!(focus.id.as_deref(), Some("cart"));
        for call in [whole, focus] {
            assert!(matches!(present(&scope, call).unwrap(), ToolResult::Presented { focus, .. } if focus == call.id));
        }
        let view = crate::services::pages::prototype_canvas::inspect(&files).unwrap().unwrap();
        let view = serde_json::to_value(view).unwrap();
        assert_eq!(view["kind"], "mobile");
        assert_eq!(view["edges"], serde_json::json!([
            {"from": "cart", "to": "menu"}, {"from": "menu", "to": "cart"}
        ]));
        for frame in view["frames"].as_array().unwrap() {
            assert!(frame["modules"].as_array().unwrap().iter().any(|name| name == "components/Screen.jsx"));
        }
    }

    #[test]
    fn prototype_canvas_selects_a_frame_only_when_requested() {
        let (scope, files) = chat("canvas-present");
        assert_eq!(definition().parameters["required"], serde_json::json!(["title"]));
        let whole: PresentArgs = serde_json::from_str(r#"{"title":"Site"}"#).unwrap();
        let focus: PresentArgs = serde_json::from_str(r#"{"title":"Site","id":"menu"}"#).unwrap();
        assert!(present(&scope, &whole).is_err());
        assert!(present(&scope, &focus).is_err());
        fs::write(files.join("canvas.json"), r#"{"kind":"web","frames":[{"id":"home","title":"Home"},{"id":"menu","title":"Menu"}]}"#).unwrap();
        fs::create_dir(files.join("frames")).unwrap();
        for name in ["home", "menu"] {
            fs::write(files.join(format!("frames/{name}.jsx")), "export default () => <div/>").unwrap();
        }
        assert!(present(&scope, &args("index.html", "Site")).is_err());
        let unknown = PresentArgs { id: Some("absent".into()), ..whole.clone() };
        assert!(present(&scope, &unknown).unwrap_err().to_string().contains("absent"));
        assert_eq!(prototype_store::latest(&files).unwrap(), None);
        for (call, id) in [(&whole, "home"), (&focus, "menu")] {
            assert_eq!(present(&scope, call).unwrap(), ToolResult::Presented {
                path: format!(".kibo-frame-{id}"), title: "Site".into(), version: 1, focus: call.id.clone(),
            });
        }
        assert_eq!(prototype_store::manifest(&files).unwrap().unwrap().page, ".kibo-frame-menu");
    }

    #[test]
    fn prototype_canvas_reports_all_modules_before_keeping_anything() {
        let (scope, files) = chat("canvas-errors");
        fs::create_dir(files.join("frames")).unwrap();
        fs::write(files.join("canvas.json"), r#"{"kind":"web","frames":[{"id":"a","title":"A"},{"id":"b","title":"B"}]}"#).unwrap();
        fs::write(files.join("frames/a.jsx"), "import 'vue'; import './gone.jsx'; export const A = <a data-goto='oops'/>").unwrap();
        fs::write(files.join("unused.jsx"), "const a=1; const a=2;").unwrap();
        fs::write(files.join("bad.jsx"), "const = ;").unwrap();
        let call = PresentArgs { title: "Site".into(), id: Some("absent".into()), ..Default::default() };
        let reason = present(&scope, &call).unwrap_err().to_string();
        for expected in ["frames/a.jsx: export a default", "frames/b.jsx", "gone.jsx", "oops", "bad.jsx:1:", "unused.jsx:1:18", "absent"] {
            assert!(reason.contains(expected), "{expected} in {reason}");
        }
        fs::write(files.join("canvas.json"), "{").unwrap();
        let reason = present(&scope, &args("index.html", "Site")).unwrap_err().to_string();
        assert!(reason.contains("canvas.json") && reason.contains("bad.jsx:1:"), "{reason}");
        assert!(reason.contains("vue") && reason.contains("gone.jsx"), "{reason}");
        assert_eq!(prototype_store::latest(&files).unwrap(), None);
        assert!(prototype_store::manifest(&files).unwrap().is_none());
    }
}

//! Markdown files opened with the app — a double click in Finder or Explorer,
//! "Open With" — each in a small window of its own (`pages/viewer.html`), not the
//! main one: reading a README should not open a folder, start its index and
//! its MCP servers.
//!
//! The window is given its file here, and the page asks for it by nothing but
//! being that window: a viewer reads the one file it was opened on, never a
//! path the page names.

use crate::domain::ui::settings::UiLanguage;
use crate::sync::lock;
use crate::domain::ui::ui_error::UiError;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Manager, Runtime, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

/// The prefix of every viewer's label; the main window's is `main`.
pub const LABEL: &str = "viewer-";

#[derive(Default)]
struct Inner {
    /// Files that came before the app was set up (macOS sends them before
    /// `Ready`); `None` once it is, and a file opens as it comes.
    early: Option<Vec<PathBuf>>,
    /// Each open viewer's file, by its window's label.
    files: HashMap<String, PathBuf>,
    next: usize,
}

pub struct Viewers(Mutex<Inner>);

impl Default for Viewers {
    fn default() -> Self {
        Self(Mutex::new(Inner { early: Some(Vec::new()), ..Inner::default() }))
    }
}

impl Viewers {
    /// The files that came early, once: after this every file opens as it comes.
    pub fn take_early(&self) -> Vec<PathBuf> {
        lock(&self.0).early.take().unwrap_or_default()
    }

    /// Keeps `files` for later if the app is not set up yet; else hands them back to open now.
    fn hold(&self, files: Vec<PathBuf>) -> Vec<PathBuf> {
        match lock(&self.0).early.as_mut() {
            Some(early) => {
                early.extend(files);
                Vec::new()
            }
            None => files,
        }
    }

    /// A new viewer's label, with its file kept under it.
    fn add(&self, file: PathBuf) -> String {
        let mut inner = lock(&self.0);
        inner.next += 1;
        let label = format!("{LABEL}{}", inner.next);
        inner.files.insert(label.clone(), file);
        label
    }

    fn file(&self, label: &str) -> Option<PathBuf> {
        lock(&self.0).files.get(label).cloned()
    }
}

fn is_markdown(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("md") || e.eq_ignore_ascii_case("markdown"))
}

/// The Markdown files among a launch's arguments, the program itself left out;
/// a relative one is taken from `cwd`, where the launch was made.
pub fn markdown_args(args: impl IntoIterator<Item = OsString>, cwd: &Path) -> Vec<PathBuf> {
    args.into_iter()
        .skip(1)
        .map(|arg| cwd.join(arg))
        .filter(|path| is_markdown(path) && path.is_file())
        .collect()
}

/// The Markdown files among the URLs macOS hands over.
pub fn markdown_urls(urls: &[url::Url]) -> Vec<PathBuf> {
    urls.iter()
        .filter_map(|url| url.to_file_path().ok())
        .filter(|path| is_markdown(path) && path.is_file())
        .collect()
}

/// Opens a viewer on each of `files` — or keeps them, when the app is not set up yet.
pub fn open(app: &AppHandle, files: Vec<PathBuf>) {
    let viewers = app.state::<Arc<Viewers>>();
    for file in viewers.hold(files) {
        if let Err(e) = open_one(app, &viewers, file) {
            eprintln!("the file did not open: {e}");
        }
    }
}

/// The file's name, for the window's title.
fn name_of(path: &Path) -> String {
    path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
}

/// A viewer is framed as the main window is — its config entry, for the
/// platform's: macOS's native traffic lights over the app's own bar, Windows'
/// undecorated window with the app's caption buttons — at a reading size.
fn open_one<R: Runtime>(app: &AppHandle<R>, viewers: &Viewers, file: PathBuf) -> tauri::Result<()> {
    // The document's pictures load through the asset protocol (`docs/91`): its
    // folder, recursively — a README's images live in `docs/` beside it. The
    // scope is not persisted, so every open grants it again; `Image` on the
    // page is the first fence (no escape above the folder, no raw asset: src).
    if let Some(dir) = file.parent() {
        app.asset_protocol_scope().allow_directory(dir, true)?;
    }
    let mut config = app
        .config()
        .app
        .windows
        .iter()
        .find(|w| w.label == "main")
        .cloned()
        .unwrap_or_default();
    config.title = name_of(&file);
    config.label = viewers.add(file);
    config.url = WebviewUrl::App("pages/viewer.html".into());
    config.width = 820.0;
    config.height = 900.0;
    config.min_width = Some(360.0);
    config.min_height = Some(240.0);
    WebviewWindowBuilder::from_config(app, &config)?.build()?.set_focus()
}

#[derive(Debug, Serialize)]
pub struct ViewerFile {
    name: String,
    text: String,
    /// The document's folder, for its relative pictures (`docs/91`); empty when
    /// the file has none (a file at a filesystem root).
    dir: PathBuf,
}

/// The file this viewer was opened on: its name, for the title bar, its text,
/// and its folder — the base its relative image paths resolve against.
#[tauri::command]
pub async fn viewer_file<R: Runtime>(window: WebviewWindow<R>, viewers: State<'_, Arc<Viewers>>) -> Result<ViewerFile, UiError> {
    let path = viewers
        .file(window.label())
        .ok_or(crate::domain::ui::viewer::ViewerError::NoFile)?;
    let dir = match path.parent() {
        Some(parent) => crate::infra::paths::canonicalize_plain(parent).map_err(UiError::raw)?,
        None => PathBuf::new(),
    };
    tauri::async_runtime::spawn_blocking(move || {
        let text = std::fs::read_to_string(&path).map_err(|e| UiError::internal(format!("{}: {e}", path.display())))?;
        Ok(ViewerFile { name: name_of(&path), text, dir })
    })
    .await
    .map_err(UiError::raw)?
}

/// The viewers' text size lives in the app directory, not in the webview's
/// storage: WebKit writes that to disk a moment later, and closing a viewer —
/// often the last window — ends the app before it does.
const SETTINGS: &str = "viewer.json";

/// The sizes a viewer may keep; the page offers 0.7 to 2.
const TEXT_SCALES: std::ops::RangeInclusive<f64> = 0.5..=3.0;

#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ViewerSettings {
    text_scale: Option<f64>,
}

fn settings_path() -> Result<PathBuf, UiError> {
    Ok(crate::infra::app_dir::ensure()?.join(SETTINGS))
}

/// The text size the viewers last had; `None` before any was set, or from a
/// file that does not read.
#[tauri::command]
pub fn viewer_text_scale_get() -> Result<Option<f64>, UiError> {
    let settings = std::fs::read(settings_path()?)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<ViewerSettings>(&bytes).ok())
        .unwrap_or_default();
    Ok(settings.text_scale.filter(|s| TEXT_SCALES.contains(s)))
}

/// The interface language a viewer writes its own texts in: the same setting
/// the main window reads. A settings file that does not read is `auto` — a
/// README must open even with a damaged settings.json.
#[tauri::command]
pub fn viewer_ui_language_get() -> UiLanguage {
    crate::infra::stores::settings_store::load().unwrap_or_default().ui_language
}

#[tauri::command]
pub fn viewer_text_scale_set(scale: f64) -> Result<(), UiError> {
    if !TEXT_SCALES.contains(&scale) {
        return Err(crate::domain::ui::settings::SettingsError::TextScale { scale: scale.to_string() }.into());
    }
    let json = serde_json::to_vec(&ViewerSettings { text_scale: Some(scale) }).map_err(UiError::raw)?;
    let path = settings_path()?;
    std::fs::write(&path, json).map_err(|e| UiError::internal(format!("{}: {e}", path.display())))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("kibo-viewer-{label}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn the_text_size_comes_back_as_it_was_set() {
        crate::testing::with_app_dir("viewer-scale", || {
            assert_eq!(viewer_text_scale_get().unwrap(), None);
            viewer_text_scale_set(1.3).unwrap();
            assert_eq!(viewer_text_scale_get().unwrap(), Some(1.3));
        });
    }

    #[test]
    fn a_text_size_out_of_range_is_refused_and_one_stored_is_ignored() {
        crate::testing::with_app_dir("viewer-scale-range", || {
            assert!(viewer_text_scale_set(0.0).is_err());
            assert!(viewer_text_scale_set(f64::NAN).is_err());
            assert_eq!(viewer_text_scale_get().unwrap(), None);
            std::fs::write(settings_path().unwrap(), br#"{"textScale":40}"#).unwrap();
            assert_eq!(viewer_text_scale_get().unwrap(), None);
            std::fs::write(settings_path().unwrap(), b"not json").unwrap();
            assert_eq!(viewer_text_scale_get().unwrap(), None);
        });
    }

    #[test]
    fn the_viewer_reads_the_interface_language_and_defaults_on_a_broken_file() {
        crate::testing::with_app_dir("viewer-ui-language", || {
            assert_eq!(viewer_ui_language_get(), UiLanguage::Auto);
            crate::infra::stores::settings_store::update(|s| s.ui_language = UiLanguage::Russian).unwrap();
            assert_eq!(viewer_ui_language_get(), UiLanguage::Russian);
            std::fs::write(crate::infra::stores::settings_store::path().unwrap(), b"not json").unwrap();
            assert_eq!(viewer_ui_language_get(), UiLanguage::Auto);
        });
    }

    #[test]
    fn markdown_args_keeps_existing_markdown_files_only() {
        let dir = temp_dir("args");
        for name in ["a.md", "B.MARKDOWN", "README.MD", "c.txt"] {
            std::fs::write(dir.join(name), "x").unwrap();
        }
        std::fs::create_dir(dir.join("folder.md")).unwrap();
        let args = ["/app/kibo", "a.md", "B.MARKDOWN", "README.MD", "c.txt", "missing.md", "folder.md", "--flag"];
        let found = markdown_args(args.map(OsString::from), &dir);
        assert_eq!(found, vec![dir.join("a.md"), dir.join("B.MARKDOWN"), dir.join("README.MD")]);
    }

    #[test]
    fn markdown_args_leaves_out_the_program_itself() {
        let dir = temp_dir("program");
        std::fs::write(dir.join("kibo.md"), "x").unwrap();
        assert!(markdown_args([OsString::from("kibo.md")], &dir).is_empty());
    }

    #[test]
    fn markdown_args_keeps_an_absolute_path_as_it_is() {
        let dir = temp_dir("absolute");
        std::fs::write(dir.join("a.md"), "x").unwrap();
        let found = markdown_args(["kibo".into(), dir.join("a.md").into_os_string()], Path::new("/elsewhere"));
        assert_eq!(found, vec![dir.join("a.md")]);
    }

    #[test]
    fn markdown_urls_keeps_markdown_files_only() {
        let dir = temp_dir("urls");
        std::fs::write(dir.join("a.md"), "x").unwrap();
        std::fs::write(dir.join("b.txt"), "x").unwrap();
        let urls = [
            url::Url::from_file_path(dir.join("a.md")).unwrap(),
            url::Url::from_file_path(dir.join("b.txt")).unwrap(),
            url::Url::parse("https://example.com/c.md").unwrap(),
        ];
        assert_eq!(markdown_urls(&urls), vec![dir.join("a.md")]);
    }

    #[test]
    fn files_before_setup_wait_and_after_it_open_at_once() {
        let viewers = Viewers::default();
        assert!(viewers.hold(vec!["a.md".into()]).is_empty());
        assert!(viewers.hold(vec!["b.md".into()]).is_empty());
        assert_eq!(viewers.take_early(), vec![PathBuf::from("a.md"), PathBuf::from("b.md")]);
        assert_eq!(viewers.hold(vec!["c.md".into()]), vec![PathBuf::from("c.md")]);
        assert!(viewers.take_early().is_empty());
    }

    #[test]
    fn each_viewer_gets_its_own_label_and_reads_only_its_file() {
        let viewers = Viewers::default();
        let a = viewers.add("a.md".into());
        let b = viewers.add("b.md".into());
        assert_ne!(a, b);
        assert!(a.starts_with(LABEL) && b.starts_with(LABEL));
        assert_eq!(viewers.file(&a), Some("a.md".into()));
        assert_eq!(viewers.file(&b), Some("b.md".into()));
        assert_eq!(viewers.file("main"), None);
    }

    #[test]
    fn the_file_answer_carries_the_documents_directory() {
        let dir = temp_dir("file-dir");
        std::fs::write(dir.join("a.md"), "x").unwrap();
        let app = tauri::test::mock_app();
        let viewers = Arc::new(Viewers::default());
        let label = viewers.add(dir.join("a.md"));
        app.manage(Arc::clone(&viewers));
        let window = WebviewWindowBuilder::new(app.handle(), &label, WebviewUrl::App("pages/viewer.html".into()))
            .build()
            .unwrap();
        let file = tauri::async_runtime::block_on(viewer_file(window, app.state())).unwrap();
        assert_eq!(file.name, "a.md");
        assert_eq!(file.dir, crate::infra::paths::canonicalize_plain(&dir).unwrap());
    }

    #[test]
    fn opening_a_viewer_allows_its_folder_recursively_and_no_other() {
        let dir = temp_dir("scope");
        std::fs::create_dir_all(dir.join("docs")).unwrap();
        std::fs::write(dir.join("a.md"), "x").unwrap();
        std::fs::write(dir.join("docs").join("logo.svg"), "<svg/>").unwrap();
        let neighbour = temp_dir("scope-neighbour");
        std::fs::write(neighbour.join("secret.png"), "x").unwrap();
        let app = tauri::test::mock_app();
        let viewers = Viewers::default();
        open_one(app.handle(), &viewers, dir.join("a.md")).unwrap();
        let scope = app.handle().asset_protocol_scope();
        assert!(scope.is_allowed(dir.join("a.md")));
        assert!(scope.is_allowed(dir.join("docs").join("logo.svg")));
        assert!(!scope.is_allowed(neighbour.join("secret.png")));
    }

    #[test]
    fn the_shipped_asset_scope_lets_dot_folders_match_on_unix() {
        // `Scope::new` reads this option from the config; on Unix the default
        // would hide `.github/assets` from the recursive grant (`docs/91`).
        let config: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string("tauri.conf.json").unwrap()).unwrap();
        let protocol = &config["app"]["security"]["assetProtocol"];
        assert_eq!(protocol["enable"], serde_json::json!(true));
        assert_eq!(protocol["scope"]["requireLiteralLeadingDot"], serde_json::json!(false));
        assert_eq!(protocol["scope"]["allow"], serde_json::json!([]));
    }
}

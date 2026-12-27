//! The icon in the macOS menu bar (`docs/93-menu-bar-icon.md`): a click — left
//! or right, the same menu — opens Open and Quit, and the window's close
//! button hides it here instead of quitting. macOS only, like `menu.rs`.
//!
//! The icon is `icons/tray.png`, rendered from `icons/tray.svg` at twice the
//! 18 pt height `tray-icon` gives it:
//! `magick -background none -density 600 icons/tray.svg -resize x36 -depth 8 -define png:color-type=6 PNG32:icons/tray.png`

use std::sync::atomic::{AtomicBool, Ordering};

use tauri::image::Image;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Runtime};

/// The tray icon's id: the one `install` builds and `rebuild` finds again.
pub const ID: &str = "main";

/// The tray menu's Open; its Quit is the app menu's own (`menu::QUIT`), so
/// both go through the one handler in `lib.rs`.
pub const OPEN: &str = "tray-open";

const ICON: Image<'static> = tauri::include_image!("icons/tray.png");

/// Whether Quit asked for the close under way. Closing the main window hides
/// it in the menu bar instead of ending the app, unless Quit asked for it.
#[derive(Default)]
pub struct Quitting(AtomicBool);

impl Quitting {
    /// Marks the close under way as the app's own Quit, not the close button.
    pub fn begin(&self) {
        self.0.store(true, Ordering::Relaxed);
    }
}

/// What a close the window's handler allowed becomes.
#[derive(Debug, PartialEq, Eq)]
pub enum Close {
    /// The window stays open — it kept itself for an edit that could not be
    /// saved, and shows why.
    Stay,
    /// The window goes away into the menu bar.
    Hide,
    /// The window is destroyed; with no windows left the app ends.
    Destroy,
}

/// The close the frontend allowed, after its own draft check: a kept-open
/// window calls off Quit too — a refused Quit must not leave the next close
/// ending the app. Otherwise Quit's request — one close only — destroys the
/// window, and the close button hides it in the menu bar — when the icon is
/// really there; without it the window is destroyed, as on other platforms.
pub fn on_close(quitting: &Quitting, stays: bool, has_icon: bool) -> Close {
    if stays {
        quitting.0.store(false, Ordering::Relaxed);
        return Close::Stay;
    }
    if quitting.0.swap(false, Ordering::Relaxed) || !has_icon {
        Close::Destroy
    } else {
        Close::Hide
    }
}

/// Puts the icon in the menu bar. Called once from `setup`.
pub fn install<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    TrayIconBuilder::with_id(ID)
        .icon(ICON)
        .tooltip(app.package_info().name.clone())
        .menu(&menu(app)?)
        // Both buttons open the menu; a left click hiding the window was
        // surprising in full screen, where macOS keeps the window's Space.
        .show_menu_on_left_click(true)
        .build(app)?;
    Ok(())
}

/// Rebuilds the tray menu in the language just saved; the icon stays.
pub fn rebuild<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    let Some(tray) = app.tray_by_id(ID) else {
        return Ok(());
    };
    tray.set_menu(Some(menu(app)?))
}

/// Open and Quit, in the interface language.
fn menu<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    let name = app.package_info().name.clone();
    let texts = crate::menu::texts(crate::menu::current_language(), &name);
    let t = |key: &str| -> String {
        texts.iter().find(|(k, _)| *k == key).map(|(_, v)| v.clone()).unwrap_or_else(|| key.to_string())
    };
    Menu::with_items(
        app,
        &[
            &MenuItem::with_id(app, OPEN, t("menu.open"), true, None::<&str>)?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, crate::menu::QUIT, t("menu.quit"), true, None::<&str>)?,
        ],
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::ui::settings::UiLanguage;

    /// The close button hides the window; Quit's close ends the app, once.
    #[test]
    fn the_close_button_hides_and_quit_ends_the_app_once() {
        let quitting = Quitting::default();
        assert_eq!(on_close(&quitting, false, true), Close::Hide);
        quitting.begin();
        assert_eq!(on_close(&quitting, false, true), Close::Destroy);
        // One Quit, one close: a later close button hides again.
        assert_eq!(on_close(&quitting, false, true), Close::Hide);
    }

    /// Without an icon in the menu bar a hidden window would have nobody to
    /// bring it back: the close destroys it, as on every other platform.
    #[test]
    fn without_the_icon_the_window_is_destroyed() {
        let quitting = Quitting::default();
        assert_eq!(on_close(&quitting, false, false), Close::Destroy);
        assert_eq!(on_close(&quitting, true, false), Close::Stay);
    }

    /// A close kept open for an edit that could not be saved leaves nothing
    /// behind: Quit is called off, and the next close is the close button's.
    #[test]
    fn a_kept_open_close_calls_quit_off_and_stays() {
        let quitting = Quitting::default();
        assert_eq!(on_close(&quitting, true, true), Close::Stay);
        quitting.begin();
        assert_eq!(on_close(&quitting, true, true), Close::Stay);
        assert_eq!(on_close(&quitting, false, true), Close::Hide);
    }

    /// The tray menu's two labels are the catalog's, the app's name in them.
    #[test]
    fn the_tray_menu_speaks_both_languages() {
        let label = |language, key: &str| -> String {
            crate::menu::texts(language, "Kibo Agent").into_iter().find(|(k, _)| *k == key).unwrap().1
        };
        let en = UiLanguage::English;
        let ru = UiLanguage::Russian;
        assert_eq!(label(en, "menu.open"), "Open Kibo Agent");
        assert_eq!(label(en, "menu.quit"), "Quit Kibo Agent");
        assert_eq!(label(ru, "menu.open"), "Открыть Kibo Agent");
        assert_eq!(label(ru, "menu.quit"), "Завершить Kibo Agent");
    }
}

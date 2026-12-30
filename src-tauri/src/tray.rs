//! The icon in the macOS menu bar (`docs/93-menu-bar-icon.md`): a click — left
//! or right, the same menu — opens Open and Quit, and the window's close
//! button hides it here instead of quitting. macOS only, like `menu.rs`.
//!
//! The icon is `icons/tray.png`, rendered from `icons/tray.svg` at twice the
//! 18 pt height `tray-icon` gives it:
//! `magick -background none -density 600 icons/tray.svg -resize x36 -depth 8 -define png:color-type=6 PNG32:icons/tray.png`

use std::any::Any;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::Duration;

use tauri::image::Image;
use tauri::menu::{IconMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Manager, Runtime};

use crate::domain::ui::features::Feature;
use crate::services::pages::features;
use crate::services::pages::meeting_notes::MeetingNotes;

/// The tray icon's id: the one `install` builds and `rebuild` finds again.
pub const ID: &str = "main";

/// The tray menu's Open and Close — bare words, no app name; Close's id is the
/// app menu's own `menu::QUIT`, so both go through the one handler in
/// `lib.rs`.
pub const OPEN: &str = "tray-open";

/// Starts a meeting recording while nothing is recorded.
pub const RECORD: &str = "tray-record";
/// The recording's length — disabled, its text ticks in place.
pub const RECORDING_STATUS: &str = "tray-recording-status";
/// The microphone's state as its text — on or off; a click switches it.
pub const MICROPHONE: &str = "tray-microphone";
/// Stops the recording under way.
pub const RECORD_STOP: &str = "tray-record-stop";

/// The idle icon: the mark with its white star (`icons/tray.svg`).
const ICON: Image<'static> = tauri::include_image!("icons/tray.png");

/// A turn running: the star in orange (`icons/tray-busy.svg`).
const BUSY_ICON: Image<'static> = tauri::include_image!("icons/tray-busy.png");

/// The status line's item while a meeting records, so its text ticks without
/// rebuilding the menu — a rebuild would close the menu under the cursor.
static STATUS: Mutex<Option<Box<dyn Any + Send + Sync>>> = Mutex::new(None);

fn keep_status<R: Runtime>(item: Option<MenuItem<R>>) {
    if let Ok(mut slot) = STATUS.lock() {
        *slot = item.map(|item| Box::new(item) as Box<dyn Any + Send + Sync>);
    }
}

/// Puts the recording's length into the status line, once per tick.
fn tick_status<R: Runtime>(app: &AppHandle<R>, seconds: f32) {
    // Cloned out and the lock let go before `set_text`: that waits on the
    // main thread, which itself builds the menu (`keep_status`) on a language
    // change — holding the lock across the wait would hang the window.
    let item = STATUS
        .lock()
        .ok()
        .and_then(|slot| slot.as_ref().and_then(|item| item.downcast_ref::<MenuItem<R>>()).cloned());
    let Some(item) = item else {
        return;
    };
    let name = app.package_info().name.clone();
    let texts = crate::menu::texts(crate::menu::current_language(), &name);
    let pattern = texts
        .iter()
        .find(|(key, _)| *key == "menu.recording")
        .map(|(_, text)| text.clone())
        .unwrap_or_default();
    let _ = item.set_text(recording_label(&pattern, seconds));
}

/// Seconds as a recording reads them: 1:50, and 1:05:09 past an hour.
fn format_elapsed(seconds: f32) -> String {
    let total = if seconds > 0.0 { seconds.floor() as u64 } else { 0 };
    let (hours, minutes, secs) = (total / 3600, (total % 3600) / 60, total % 60);
    if hours > 0 {
        format!("{hours}:{minutes:02}:{secs:02}")
    } else {
        format!("{minutes}:{secs:02}")
    }
}

/// The `menu.recording` text with the length filled in.
fn recording_label(pattern: &str, seconds: f32) -> String {
    pattern.replace("{time}", &format_elapsed(seconds))
}

/// A meeting being recorded, the dot lit: a red dot where the star was
/// (`icons/tray-recording.svg`).
const RECORDING_ICON: Image<'static> = tauri::include_image!("icons/tray-recording.png");

/// The recording dot's other half of the blink: the mark without either
/// (`icons/tray-nostar.svg`).
const STARLESS_ICON: Image<'static> = tauri::include_image!("icons/tray-nostar.png");

/// The microphone item's icons, colored so they read on a dark and a light
/// menu alike: the microphone heard, and crossed out while muted.
const MIC_ICON: Image<'static> = tauri::include_image!("icons/mic.png");
const MIC_OFF_ICON: Image<'static> = tauri::include_image!("icons/mic-off.png");

/// How often the recording dot blinks — on, off, on.
const BLINK_EVERY: Duration = Duration::from_millis(500);

/// What the icon shows: the recording dot while a meeting records (it wins
/// over a turn), the orange star while a turn runs, otherwise the idle icon.
#[derive(Debug, PartialEq, Eq)]
enum Look {
    Idle,
    Turn,
    Recording,
}

fn look(running: bool, recording: bool) -> Look {
    if recording {
        Look::Recording
    } else if running {
        Look::Turn
    } else {
        Look::Idle
    }
}

/// How many passes of turns are running across every chat and folder — the
/// agent's and a chat's together.
#[derive(Default)]
struct Running(AtomicUsize);

impl Running {
    fn start(&self) {
        self.0.fetch_add(1, Ordering::Relaxed);
    }

    fn finish(&self) {
        self.0.fetch_sub(1, Ordering::Relaxed);
    }

    fn any(&self) -> bool {
        self.0.load(Ordering::Relaxed) > 0
    }
}

static RUNNING: Running = Running(AtomicUsize::new(0));

/// Whether a meeting is being recorded now.
static RECORDING: AtomicBool = AtomicBool::new(false);

/// Serializes the changes of the icon, so a late refresh cannot overwrite a
/// newer one: the counters are read under this lock.
static REFRESH: Mutex<()> = Mutex::new(());

/// The thread that blinks the recording dot.
struct Blink {
    stop: Sender<()>,
    thread: JoinHandle<()>,
}

impl Blink {
    /// Stops the thread: it wakes at once on the message and is joined.
    fn stop(self) {
        let _ = self.stop.send(());
        let _ = self.thread.join();
    }
}

/// Runs `tick` every `every` until the returned [`Blink`] stops it.
fn spawn_blink<F: FnMut() + Send + 'static>(every: Duration, mut tick: F) -> Blink {
    let (stop, wake) = mpsc::channel::<()>();
    let thread = thread::spawn(move || loop {
        match wake.recv_timeout(every) {
            Ok(()) | Err(RecvTimeoutError::Disconnected) => break,
            Err(RecvTimeoutError::Timeout) => tick(),
        }
    });
    Blink { stop, thread }
}

static BLINK: Mutex<Option<Blink>> = Mutex::new(None);

/// One pass of a turn while it runs. Dropped when the pass ends — finished,
/// paused for an approval, stopped or failed.
pub struct Busy<R: Runtime>(AppHandle<R>);

/// Marks a pass of a turn as running.
pub fn busy<R: Runtime>(app: &AppHandle<R>) -> Busy<R> {
    RUNNING.start();
    refresh(app);
    Busy(app.clone())
}

impl<R: Runtime> Drop for Busy<R> {
    fn drop(&mut self) {
        RUNNING.finish();
        refresh(&self.0);
    }
}

/// A meeting recording started (`on`) or ended: the icon and the menu both
/// follow it.
pub fn recording<R: Runtime>(app: &AppHandle<R>, on: bool) {
    RECORDING.store(on, Ordering::Relaxed);
    let _ = rebuild(app);
    refresh(app);
}

/// Answers the clicks of the items only the tray has; false for any other id.
pub fn menu_clicked<R: Runtime>(app: &AppHandle<R>, id: &str) -> bool {
    if !matches!(id, RECORD | RECORD_STOP | MICROPHONE) {
        return false;
    }
    let target = app.try_state::<Arc<MeetingNotes>>().and_then(|notes| notes.recording());
    let app = app.clone();
    let id = id.to_string();
    tauri::async_runtime::spawn(async move {
        let Some(notes) = app.try_state::<Arc<MeetingNotes>>().map(|notes| notes.inner().clone()) else {
            return;
        };
        match id.as_str() {
            RECORD => {
                if let Err(e) = crate::commands::agents::meeting::record_start(&app, notes, crate::domain::pages::recording::CaptureMode::Both).await {
                    eprintln!("the recording did not start from the menu bar: {e}");
                }
            }
            RECORD_STOP => {
                let Some(recording) = target else { return };
                if let Err(e) = crate::commands::agents::meeting::record_stop(&app, notes, recording.id).await {
                    eprintln!("the recording did not stop from the menu bar: {e}");
                }
            }
            MICROPHONE => {
                let Some(recording) = target else { return };
                if let Err(e) = crate::commands::agents::meeting::record_mute(&app, notes, recording.id, !recording.muted).await {
                    crate::commands::agents::meeting::microphone_failed(&app);
                    eprintln!("the microphone did not switch from the menu bar: {e}");
                }
            }
            _ => {}
        }
    });
    true
}

/// Puts the icon in the state the counters ask for.
fn refresh<R: Runtime>(app: &AppHandle<R>) {
    let Ok(_only_one) = REFRESH.lock() else {
        return;
    };
    match look(RUNNING.any(), RECORDING.load(Ordering::Relaxed)) {
        Look::Recording => start_blink(app),
        Look::Turn => stop_blink(app, BUSY_ICON),
        Look::Idle => stop_blink(app, ICON),
    }
}

/// Starts the recording dot's blink unless it already runs, the dot lit.
fn start_blink<R: Runtime>(app: &AppHandle<R>) {
    let Ok(mut slot) = BLINK.lock() else {
        return;
    };
    if slot.is_some() {
        return;
    }
    set_icon(app, RECORDING_ICON);
    let app = app.clone();
    let mut lit = true;
    let blink = spawn_blink(BLINK_EVERY, move || {
        lit = !lit;
        set_icon(&app, if lit { RECORDING_ICON } else { STARLESS_ICON });
        // The status line moves with the recording, on the same tick.
        let seconds = app
            .try_state::<Arc<MeetingNotes>>()
            .and_then(|notes| notes.recording())
            .map(|recording| recording.seconds);
        if let Some(seconds) = seconds {
            tick_status(&app, seconds);
        }
    });
    *slot = Some(blink);
}

/// Stops the blink — joined, so a late tick cannot overwrite `icon` — and
/// puts `icon` up.
fn stop_blink<R: Runtime>(app: &AppHandle<R>, icon: Image<'static>) {
    if let Ok(mut slot) = BLINK.lock() {
        if let Some(blink) = slot.take() {
            blink.stop();
        }
    }
    set_icon(app, icon);
}

fn set_icon<R: Runtime>(app: &AppHandle<R>, icon: Image<'static>) {
    let Some(tray) = app.tray_by_id(ID) else {
        return;
    };
    if let Err(e) = tray.set_icon(Some(icon)) {
        eprintln!("the menu bar icon did not change: {e}");
    }
}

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

/// Start recording, or the recording's length, microphone and Stop; then
/// Open and Close, in the interface language.
fn menu<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    let name = app.package_info().name.clone();
    let texts = crate::menu::texts(crate::menu::current_language(), &name);
    let t = |key: &str| -> String {
        texts.iter().find(|(k, _)| *k == key).map(|(_, v)| v.clone()).unwrap_or_else(|| key.to_string())
    };
    let open = MenuItem::with_id(app, OPEN, t("menu.open"), true, None::<&str>)?;
    let quit = MenuItem::with_id(app, crate::menu::QUIT, t("menu.close"), true, None::<&str>)?;
    let recording = app.try_state::<Arc<MeetingNotes>>().and_then(|notes| notes.recording());
    match recording {
        Some(state) => {
            let status = MenuItem::with_id(app, RECORDING_STATUS, recording_label(&t("menu.recording"), state.seconds), false, None::<&str>)?;
            let (microphone_key, microphone_icon) = if state.muted {
                ("menu.microphone_off", MIC_OFF_ICON)
            } else {
                ("menu.microphone_on", MIC_ICON)
            };
            let microphone = IconMenuItem::with_id(app, MICROPHONE, t(microphone_key), true, Some(microphone_icon), None::<&str>)?;
            let stop = MenuItem::with_id(app, RECORD_STOP, t("menu.record_stop"), true, None::<&str>)?;
            keep_status(Some(status.clone()));
            let above = PredefinedMenuItem::separator(app)?;
            let below = PredefinedMenuItem::separator(app)?;
            Menu::with_items(app, &[&status, &above, &microphone, &stop, &below, &open, &quit])
        }
        None => {
            keep_status::<R>(None);
            let above = PredefinedMenuItem::separator(app)?;
            let below = PredefinedMenuItem::separator(app)?;
            // No Start recording while Meeting notes is off: starting one
            // would only turn it away.
            if features::enabled().is_on(Feature::MeetingNotes) {
                let record = MenuItem::with_id(app, RECORD, t("menu.record"), true, None::<&str>)?;
                Menu::with_items(app, &[&record, &above, &open, &below, &quit])
            } else {
                Menu::with_items(app, &[&open, &above, &quit])
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::ui::settings::UiLanguage;

    /// Polls a condition with a deadline — a thread's ticks arrive when the
    /// runner gets to them, not when a fixed pause would end.
    fn until(mut ready: impl FnMut() -> bool) -> bool {
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        while std::time::Instant::now() < deadline {
            if ready() {
                return true;
            }
            thread::sleep(Duration::from_millis(5));
        }
        ready()
    }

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

    /// The turns are counted across passes: any pass running is a turn.
    #[test]
    fn turns_are_counted_across_passes() {
        let running = Running::default();
        assert!(!running.any());
        running.start();
        assert!(running.any());
        running.start();
        running.finish();
        assert!(running.any());
        running.finish();
        assert!(!running.any());
    }

    /// A recording wins over a turn; a turn alone shows the orange star.
    #[test]
    fn a_recording_wins_over_a_turn() {
        assert_eq!(look(false, false), Look::Idle);
        assert_eq!(look(true, false), Look::Turn);
        assert_eq!(look(false, true), Look::Recording);
        assert_eq!(look(true, true), Look::Recording);
    }

    /// The blink thread ticks on its own and stops when told to.
    #[test]
    fn the_blink_ticks_until_stopped() {
        let ticks = Arc::new(AtomicUsize::new(0));
        let counter = Arc::clone(&ticks);
        let blink = spawn_blink(Duration::from_millis(10), move || {
            counter.fetch_add(1, Ordering::Relaxed);
        });
        assert!(until(|| ticks.load(Ordering::Relaxed) >= 3));
        blink.stop();
        let seen = ticks.load(Ordering::Relaxed);
        // Nothing to poll for: the thread is joined, so the pause only rules
        // out a stray tick still in flight.
        thread::sleep(Duration::from_millis(40));
        assert_eq!(ticks.load(Ordering::Relaxed), seen);
    }

    /// The recording's length reads as minutes and seconds, and fills the
    /// catalog's line.
    #[test]
    fn a_recording_label_shows_minutes_and_seconds() {
        assert_eq!(format_elapsed(0.0), "0:00");
        assert_eq!(format_elapsed(59.9), "0:59");
        assert_eq!(format_elapsed(110.4), "1:50");
        assert_eq!(format_elapsed(3600.0), "1:00:00");
        assert_eq!(format_elapsed(3725.0), "1:02:05");
        assert_eq!(format_elapsed(-3.0), "0:00");
        assert_eq!(recording_label("Запись — {time}", 110.0), "Запись — 1:50");
        assert_eq!(recording_label("Recording — {time}", 65.0), "Recording — 1:05");
    }

    /// The tray menu's two labels are the catalog's, the app's name in them.
    #[test]
    fn the_tray_menu_speaks_both_languages() {
        let label = |language, key: &str| -> String {
            crate::menu::texts(language, "Kibo Agent").into_iter().find(|(k, _)| *k == key).unwrap().1
        };
        let en = UiLanguage::English;
        let ru = UiLanguage::Russian;
        assert_eq!(label(en, "menu.open"), "Open");
        assert_eq!(label(en, "menu.close"), "Quit");
        assert_eq!(label(ru, "menu.open"), "Открыть");
        assert_eq!(label(ru, "menu.close"), "Выход");
        assert_eq!(label(en, "menu.record"), "Start recording");
        assert_eq!(label(ru, "menu.record"), "Начать запись");
        assert_eq!(label(en, "menu.microphone_on"), "Microphone on");
        assert_eq!(label(en, "menu.microphone_off"), "Microphone off");
        assert_eq!(label(ru, "menu.microphone_on"), "Микрофон включен");
        assert_eq!(label(ru, "menu.microphone_off"), "Микрофон выключен");
        assert_eq!(label(en, "menu.record_stop"), "Stop recording");
        assert_eq!(label(ru, "menu.record_stop"), "Остановить запись");
        // The app menu's own Quit keeps the app's name.
        assert_eq!(label(en, "menu.quit"), "Quit Kibo Agent");
        assert_eq!(label(ru, "menu.quit"), "Завершить Kibo Agent");
    }
}

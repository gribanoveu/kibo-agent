//! System notifications and the permission to show them. On macOS the
//! production app posts through `UNUserNotificationCenter` — the one API whose
//! `authorizationStatus` says what the user chose in System Settings, and the
//! one that asks it with `requestAuthorization` (`docs/90`, the calendar sheet
//! shows that answer). In development the app runs without its bundle and the
//! plugin's desktop path — notify-rust, which posts as Terminal and needs no
//! permission — is what posts; Windows and Linux post through the same plugin.
//! On Windows the switches the user has in Settings are two registry values —
//! the global toast switch and the app's own, keyed by the identifier the
//! plugin posts with — and those are read here.
//!
//! The plugin's desktop `request_permission` answers Granted without asking
//! the OS, so it is not what tells status here: `Unknown` is the honest answer
//! wherever the OS was not asked or read.
use crate::domain::pages::recording::Access;
use crate::domain::ui::notifications::NotificationError;

/// Where in the system's settings the app's notifications are turned on.
pub fn settings_url() -> Option<&'static str> {
    if cfg!(target_os = "macos") {
        Some("x-apple.systempreferences:com.apple.Notifications-Settings.extension")
    } else if cfg!(target_os = "windows") {
        Some("ms-settings:notifications")
    } else {
        None
    }
}

/// Whether this build posts through the OS's own notification center — the
/// macOS release; the command layer falls back to the plugin otherwise.
pub fn system_center() -> bool {
    cfg!(target_os = "macos") && !tauri::is_dev()
}

/// What the OS says about the app's permission to post notifications.
/// `identifier` is the app's (`AppHandle::config().identifier`), the name
/// Windows keys the app's own switch under.
pub fn status(identifier: &str) -> Access {
    let _ = identifier;
    #[cfg(target_os = "macos")]
    if !tauri::is_dev() {
        return imp::status();
    }
    #[cfg(windows)]
    return imp::status(identifier);
    Access::Unknown
}

/// Asks the OS when it has not been asked yet; what access is after. The
/// prompt is the system's and may stay up for as long as the user takes.
/// Windows has no prompt for a desktop app: its registry switches are what
/// there is to read.
pub fn request(identifier: &str) -> Access {
    let _ = identifier;
    #[cfg(target_os = "macos")]
    if !tauri::is_dev() {
        let now = imp::status();
        if now != Access::NotAsked {
            return now;
        }
        imp::request();
        return imp::status();
    }
    #[cfg(windows)]
    return imp::status(identifier);
    Access::Unknown
}

/// One notification shown now, through the OS's notification center: asks the
/// OS first when it never was, and a refused permission is an error, not silence.
pub fn post(identifier: &str, title: &str, body: &str) -> Result<(), NotificationError> {
    if request(identifier) != Access::Granted {
        return Err(NotificationError::NotAllowed);
    }
    #[cfg(target_os = "macos")]
    {
        let _ = identifier;
        return imp::post(title, body);
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (title, body);
        Err(NotificationError::NotAllowed)
    }
}

/// UNNotificationSettings.authorizationStatus: not determined, denied,
/// authorized, provisional, ephemeral.
#[cfg(any(target_os = "macos", test))]
fn access_of(value: isize) -> Access {
    match value {
        0 => Access::NotAsked,
        1 => Access::Denied,
        2 | 3 | 4 => Access::Granted,
        _ => Access::Unknown,
    }
}

/// Windows' two switches, each `Some` only when the registry had the value:
/// the global toast switch (`ToastEnabled`) and this app's own (`Enabled`).
/// Either off is no notifications; a switch never set is Windows' default — on.
#[cfg(any(windows, test))]
fn windows_access(toast: Option<bool>, app: Option<bool>) -> Access {
    match (toast, app) {
        (Some(false), _) | (_, Some(false)) => Access::Denied,
        _ => Access::Granted,
    }
}

#[cfg(windows)]
mod imp {
    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::RegKey;

    use super::windows_access;
    use crate::domain::pages::recording::Access;

    const PUSH: &str = r"Software\Microsoft\Windows\CurrentVersion\PushNotifications";
    const SETTINGS: &str = r"Software\Microsoft\Windows\CurrentVersion\Notifications\Settings";

    /// Windows has no prompt for a desktop app: its switches in Settings are
    /// registry values — the global toast switch, and the app's own under its
    /// identifier (the one the plugin posts with).
    pub(super) fn status(identifier: &str) -> Access {
        windows_access(flag(PUSH, "ToastEnabled"), flag(&format!(r"{SETTINGS}\{identifier}"), "Enabled"))
    }

    fn flag(key: &str, name: &str) -> Option<bool> {
        let value: u32 = RegKey::predef(HKEY_CURRENT_USER).open_subkey(key).ok()?.get_value(name).ok()?;
        Some(value != 0)
    }
}

#[cfg(target_os = "macos")]
mod imp {
    use std::ffi::CString;
    use std::sync::mpsc;
    use std::time::Duration;

    use block2::RcBlock;
    use objc2::runtime::{AnyObject, Bool};
    use objc2::{class, msg_send};

    use super::access_of;
    use crate::domain::pages::recording::Access;
    use crate::domain::ui::notifications::NotificationError;

    #[link(name = "UserNotifications", kind = "framework")]
    extern "C" {}
    #[link(name = "Foundation", kind = "framework")]
    extern "C" {}

    /// A prompt left unanswered this long is taken as no answer.
    const ANSWER: Duration = Duration::from_secs(600);
    /// The answer the OS's own call gives back: faster than a prompt's.
    const READ: Duration = Duration::from_secs(2);
    /// UNAuthorizationOptions: badge | sound | alert.
    const OPTIONS: usize = 1 | 2 | 4;

    /// A bare executable has no bundle to hold a permission: never ask it.
    fn has_bundle() -> bool {
        unsafe {
            let bundle: *mut AnyObject = msg_send![class!(NSBundle), mainBundle];
            let id: *mut AnyObject = msg_send![bundle, bundleIdentifier];
            !id.is_null()
        }
    }

    fn center() -> *mut AnyObject {
        unsafe { msg_send![class!(UNUserNotificationCenter), currentNotificationCenter] }
    }

    pub(super) fn status() -> Access {
        if !has_bundle() {
            return Access::Unknown;
        }
        let (tx, rx) = mpsc::channel();
        let done = RcBlock::new(move |settings: *mut AnyObject| {
            let value: isize = unsafe { msg_send![settings, authorizationStatus] };
            let _ = tx.send(value);
        });
        unsafe {
            let _: () = msg_send![center(), getNotificationSettingsWithCompletionHandler: &*done];
        }
        access_of(rx.recv_timeout(READ).unwrap_or(-1))
    }

    /// Asks; the answer itself is read back through [`status`], as the OS keeps it.
    pub(super) fn request() {
        if !has_bundle() {
            return;
        }
        let (tx, rx) = mpsc::channel();
        let done = RcBlock::new(move |granted: Bool, _error: *mut AnyObject| {
            let _ = tx.send(granted.as_bool());
        });
        unsafe {
            let _: () = msg_send![center(), requestAuthorizationWithOptions: OPTIONS, completionHandler: &*done];
        }
        let _ = rx.recv_timeout(ANSWER);
    }

    /// Posts one notification with no trigger: the OS shows it at once.
    pub(super) fn post(title: &str, body: &str) -> Result<(), NotificationError> {
        if !has_bundle() {
            return Err(NotificationError::Failed("no app bundle to post from".to_string()));
        }
        let title = CString::new(title).map_err(|_| NotificationError::Failed("NUL in the notification's title".to_string()))?;
        let body = CString::new(body).map_err(|_| NotificationError::Failed("NUL in the notification's body".to_string()))?;
        let id = CString::new(format!("kibo-{}", uuid::Uuid::new_v4())).map_err(|e| NotificationError::Failed(e.to_string()))?;
        let (tx, rx) = mpsc::channel();
        let done = RcBlock::new(move |error: *mut AnyObject| {
            let _ = tx.send(!error.is_null());
        });
        unsafe {
            let content: *mut AnyObject = msg_send![class!(UNMutableNotificationContent), alloc];
            let content: *mut AnyObject = msg_send![content, init];
            if content.is_null() {
                return Err(NotificationError::Failed("no notification content".to_string()));
            }
            let ns_title: *mut AnyObject = msg_send![class!(NSString), stringWithUTF8String: title.as_ptr()];
            let ns_body: *mut AnyObject = msg_send![class!(NSString), stringWithUTF8String: body.as_ptr()];
            let _: () = msg_send![content, setTitle: ns_title];
            let _: () = msg_send![content, setBody: ns_body];
            let ns_id: *mut AnyObject = msg_send![class!(NSString), stringWithUTF8String: id.as_ptr()];
            let request: *mut AnyObject = msg_send![class!(UNNotificationRequest), requestWithIdentifier: ns_id, content: content, trigger: std::ptr::null::<AnyObject>()];
            let _: () = msg_send![content, release];
            if request.is_null() {
                return Err(NotificationError::Failed("no notification request".to_string()));
            }
            let _: () = msg_send![center(), addNotificationRequest: request, withCompletionHandler: &*done];
        }
        match rx.recv_timeout(READ) {
            Ok(true) => Err(NotificationError::Failed("the system refused the notification".to_string())),
            _ => Ok(()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_os_status_reads_as_an_access() {
        assert_eq!(access_of(0), Access::NotAsked);
        assert_eq!(access_of(1), Access::Denied);
        assert_eq!(access_of(2), Access::Granted);
        assert_eq!(access_of(3), Access::Granted);
        assert_eq!(access_of(4), Access::Granted);
        assert_eq!(access_of(-1), Access::Unknown);
        assert_eq!(access_of(9), Access::Unknown);
    }

    #[test]
    fn windows_switches_read_as_an_access() {
        assert_eq!(windows_access(Some(true), Some(true)), Access::Granted);
        assert_eq!(windows_access(Some(true), Some(false)), Access::Denied, "the app's own switch off");
        assert_eq!(windows_access(Some(false), Some(true)), Access::Denied, "all toasts off");
        assert_eq!(windows_access(Some(false), None), Access::Denied);
        assert_eq!(windows_access(None, Some(false)), Access::Denied);
        assert_eq!(windows_access(Some(true), None), Access::Granted);
        assert_eq!(windows_access(None, None), Access::Granted, "a switch never set is Windows' default — on");
    }

    #[test]
    fn a_build_that_runs_without_its_bundle_asks_the_os_nothing() {
        // Tests build without the custom protocol, as development does: on
        // macOS there is no bundle to ask; Windows has no prompt to give — it
        // reads the registry switches the user has.
        let now = status("com.kibo.agent.test");
        if cfg!(windows) {
            assert!(matches!(now, Access::Granted | Access::Denied), "the registry answers");
            assert_eq!(request("com.kibo.agent.test"), now);
        } else {
            assert_eq!(now, Access::Unknown);
            assert_eq!(request("com.kibo.agent.test"), Access::Unknown);
        }
    }
}

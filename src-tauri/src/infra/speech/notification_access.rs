//! The desktop notification plugin reports Granted even when OS banners
//! are blocked, and never asks the OS for permission (desktop
//! `request_permission` answers Granted without a prompt). Notifications are
//! posted through notify-rust, which on macOS is the legacy
//! NSUserNotificationCenter; UNUserNotificationCenter's authorizationStatus
//! stays notDetermined for a bundle that never requested it, whatever the user
//! chose in System Settings (checked on macOS 26: the installed bundle
//! answers 0). So the OS is not asked, and Unknown is the honest answer until
//! delivery itself moves to UNUserNotificationCenter.
use crate::domain::pages::recording::Access;

pub fn settings_url() -> Option<&'static str> {
    if cfg!(target_os = "macos") {
        Some("x-apple.systempreferences:com.apple.Notifications-Settings.extension")
    } else if cfg!(target_os = "windows") {
        Some("ms-settings:notifications")
    } else {
        None
    }
}

pub fn status() -> Access {
    Access::Unknown
}

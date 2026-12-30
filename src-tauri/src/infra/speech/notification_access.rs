//! The desktop notification plugin reports Granted even when OS banners
//! are blocked. Only report an authorization state the OS actually gave us.
use crate::domain::pages::recording::Access;

pub fn settings_url() -> Option<&'static str> {
    if cfg!(target_os = "macos") {
        Some("x-apple.systempreferences:com.apple.Notifications-Settings.extension")
    } else if cfg!(windows) {
        Some("ms-settings:notifications")
    } else {
        None
    }
}

#[cfg(not(all(target_os = "macos", not(debug_assertions))))]
pub fn status() -> Access {
    Access::Unknown
}

// In development the plugin posts through another bundle. Never ask for
// the current notification center from a bare command-line executable.
#[cfg(all(target_os = "macos", not(debug_assertions)))]
pub fn status() -> Access {
    use block2::RcBlock;
    use objc2::{class, msg_send, runtime::AnyObject};
    use std::{sync::mpsc, time::Duration};
    #[link(name = "UserNotifications", kind = "framework")]
    extern "C" {}
    let (tx, rx) = mpsc::channel();
    let done = RcBlock::new(move |settings: *mut AnyObject| {
        let value: isize = unsafe { msg_send![settings, authorizationStatus] };
        let _ = tx.send(match value {
            0 => Access::NotAsked,
            1 => Access::Denied,
            2 => Access::Granted,
            _ => Access::Unknown,
        });
    });
    unsafe {
        let bundle: *mut AnyObject = msg_send![class!(NSBundle), mainBundle];
        let id: *mut AnyObject = msg_send![bundle, bundleIdentifier];
        if id.is_null() {
            return Access::Unknown;
        }
        let center: *mut AnyObject =
            msg_send![class!(UNUserNotificationCenter), currentNotificationCenter];
        let _: () = msg_send![center,getNotificationSettingsWithCompletionHandler:&*done];
    }
    rx.recv_timeout(Duration::from_secs(2))
        .unwrap_or(Access::Unknown)
}

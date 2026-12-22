//! The Taptic Engine's tap that says the agent finished a turn
//! (`docs/86-turn-haptics.md`).

/// The "done" rhythm, in milliseconds from the start: the accented
/// `LevelChange` first, then four `Generic` taps at 110, 170, 220 and 260 ms —
/// a thud followed by a quickly fading rattle, chosen from a palette felt on
/// the trackpad (TH-0 of the plan). macOS varies neither amplitude nor feel
/// beyond the three patterns, so the accent is the `LevelChange` and the fade
/// is the shrinking gap (60, 50, 40 ms).
#[cfg(target_os = "macos")]
const DONE_RHYTHM: [(u64, tauri_macos_haptics::haptics::HapticPattern); 5] = [
    (0, tauri_macos_haptics::haptics::HapticPattern::LevelChange),
    (110, tauri_macos_haptics::haptics::HapticPattern::Generic),
    (170, tauri_macos_haptics::haptics::HapticPattern::Generic),
    (220, tauri_macos_haptics::haptics::HapticPattern::Generic),
    (260, tauri_macos_haptics::haptics::HapticPattern::Generic),
];

/// Plays the "done" rhythm on the Taptic Engine. macOS only: elsewhere a
/// no-op, so the window calls it on every platform. Returns at once — the
/// taps land over the next quarter of a second from a thread of their own, as
/// the command runs on the main thread and must not sleep. The system itself
/// skips the taps when no finger is on the trackpad.
#[tauri::command]
pub fn haptic_feedback() {
    #[cfg(target_os = "macos")]
    std::thread::spawn(|| {
        use std::time::Duration;
        use tauri_macos_haptics::haptics::{HapticFeedbackManager, PerformanceTime};
        let mut elapsed = 0;
        for (at, pattern) in DONE_RHYTHM {
            if at > elapsed {
                std::thread::sleep(Duration::from_millis(at - elapsed));
                elapsed = at;
            }
            // The default performer for whatever is the current input device,
            // asked for each tap: the object must not be kept around as the
            // device changes while the app runs.
            HapticFeedbackManager::default_performer().perform(pattern, Some(PerformanceTime::Now));
        }
    });
}

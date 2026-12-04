//! The update's one state, and the three things the window can ask of it:
//! check, download, install (`docs/71-auto-update.md`, AU-1). The endpoint
//! and the installer are a [`UpdateSource`], so these rules are tested with a
//! script instead of a network and a replaced bundle.

use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use crate::domain::ui_error::UiError;
use crate::domain::updates::{AvailableUpdate, UpdateError, UpdateEventSink, UpdateSource, UpdateState, CHECK_EVERY};

/// How often the progress reaches the window: a chunk is a few kilobytes, and
/// the strip asks for a tenth of a second at most — as the background
/// processes' `watch` does (`infra/background.rs`).
const PROGRESS_EVERY: Duration = Duration::from_millis(100);

pub struct AppUpdate {
    source: Arc<dyn UpdateSource>,
    changed: UpdateEventSink,
    /// What the window reads. Replaced whole, never edited: an update's state
    /// is small, and a half-applied one is what a race would look like.
    state: Mutex<UpdateState>,
    /// What the last download left, waiting for the restart's button. Cleared
    /// by the install, so a second press cannot install stale bytes.
    downloaded: Mutex<Option<Downloaded>>,
    /// When the app last asked — on a failure too, or an app left offline
    /// would ask GitHub at every start.
    last_check: Mutex<Option<Instant>>,
    /// A dev build has no release to be newer than, and its product name is
    /// the release's: the endpoint is never asked from it.
    enabled: bool,
    /// Whether the app asks by itself — the window's preference, kept here
    /// because the asking is here.
    auto: Mutex<bool>,
    interval: Duration,
}

struct Downloaded {
    update: AvailableUpdate,
    bytes: Vec<u8>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

impl AppUpdate {
    pub fn new(source: Arc<dyn UpdateSource>, changed: UpdateEventSink, enabled: bool) -> Self {
        Self::with_rules(source, changed, enabled, CHECK_EVERY)
    }

    fn with_rules(source: Arc<dyn UpdateSource>, changed: UpdateEventSink, enabled: bool, interval: Duration) -> Self {
        Self {
            source,
            changed,
            state: Mutex::new(UpdateState::Idle),
            downloaded: Mutex::new(None),
            last_check: Mutex::new(None),
            enabled,
            auto: Mutex::new(true),
            interval,
        }
    }

    pub fn state(&self) -> UpdateState {
        lock(&self.state).clone()
    }

    /// The window's "check automatically" preference: off, the tick below asks
    /// nobody, and neither does a start (the window itself checks first).
    pub fn set_auto(&self, on: bool) {
        *lock(&self.auto) = on;
    }

    /// Asks the endpoint again every interval, for a window left open all day:
    /// the tick lives here because the frontend does not poll the backend
    /// (`architecture.test.ts`), and this is the app's own clock, as the pull
    /// request watcher's is.
    pub fn watch(self: &Arc<Self>) {
        let service = Arc::clone(self);
        std::thread::spawn(move || loop {
            std::thread::sleep(service.interval);
            // `check` refuses a dev build itself; this is the preference's gate.
            if !*lock(&service.auto) {
                continue;
            }
            // Outright, not within the interval: this wake is the interval, and
            // measuring it against a mark the window set a moment after the
            // tick started would skip every first wake.
            service.check(true);
        });
    }

    /// Asks the endpoint, unless the app asked less than the interval ago —
    /// or the window asked for it outright, which "Check now" does.
    /// Everything the check finds or fails at is the state, not an `Err`: the
    /// strip says it, and a start is no place to break the window.
    pub fn check(&self, force: bool) -> UpdateState {
        // The whole decision and the `Checking` it leads to, under one lock:
        // a start's check and "Check now" a second later must not both go to
        // the network, and the one answering last would wipe the other's find.
        {
            let mut state = lock(&self.state);
            if !self.enabled || (!force && !self.due()) || state.busy() || matches!(*state, UpdateState::Checking) {
                return state.clone();
            }
            *lock(&self.last_check) = Some(Instant::now());
            *state = UpdateState::Checking;
        }
        (self.changed)(UpdateState::Checking);
        match self.source.check() {
            Ok(Some(update)) => self.set_state(UpdateState::Available { update }),
            Ok(None) => self.set_state(UpdateState::Idle),
            Err(e) => self.set_state(UpdateState::Failed { update: None, error: UiError::of(&e) }),
        }
        self.state()
    }

    /// Downloads the release the state is about — the button's word, and the
    /// only caller: nothing is fetched without it. A failure keeps the
    /// version, and the next press downloads the same release again.
    pub fn download(&self) -> UpdateState {
        let update = match self.state() {
            UpdateState::Available { update } => update,
            UpdateState::Failed { update: Some(update), .. } => update,
            _ => return self.state(),
        };
        let total = update.size;
        self.set_state(UpdateState::Downloading { update: update.clone(), received: 0, total });
        let mut received = 0u64;
        let mut said = Instant::now() - PROGRESS_EVERY;
        let result = self.source.download(&update, &mut |chunk, total| {
            received += chunk;
            // The last chunk is said whatever the clock says: the bar reaches
            // the whole size before the strip turns to "Restart and update".
            if total == Some(received) || said.elapsed() >= PROGRESS_EVERY {
                said = Instant::now();
                // What the answer said wins; a manifest's size is the claim
                // the button showed before the download started.
                self.set_state(UpdateState::Downloading { update: update.clone(), received, total: total.or(update.size) });
            }
        });
        match result {
            Ok(bytes) => {
                *lock(&self.downloaded) = Some(Downloaded { update: update.clone(), bytes });
                self.set_state(UpdateState::Ready { update });
            }
            Err(e) => self.set_state(UpdateState::Failed { update: Some(update), error: UiError::of(&e) }),
        }
        self.state()
    }

    /// Installs what the download left, and only that. On success the caller
    /// restarts the app; the state stays [`UpdateState::Installing`], because
    /// nothing after this line is the window's to see. The failure is both the
    /// state — for the strip — and the `Err`, for a caller that has something
    /// to decide; `commands/` is where either becomes the window's text.
    pub fn install(&self) -> Result<(), UpdateError> {
        let taken = lock(&self.downloaded).take();
        let Some(Downloaded { update, bytes }) = taken else {
            return Err(UpdateError::NothingDownloaded);
        };
        self.set_state(UpdateState::Installing);
        match self.source.install(&update, bytes) {
            Ok(()) => Ok(()),
            Err(e) => {
                // The bytes went with the failed install: installing half a
                // bundle is not a thing to try again, and the download that
                // follows is the honest way back.
                self.set_state(UpdateState::Failed { update: Some(update), error: UiError::of(&e) });
                Err(e)
            }
        }
    }

    fn due(&self) -> bool {
        match *lock(&self.last_check) {
            None => true,
            Some(when) => when.elapsed() >= self.interval,
        }
    }

    /// Replaces the state and then says so — the lock is not held while the
    /// sink runs, so a listener that reads reads a settled state.
    fn set_state(&self, state: UpdateState) {
        *lock(&self.state) = state.clone();
        (self.changed)(state);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

    /// The endpoint and the installer as a script: what was asked, in order,
    /// and what the answers are.
    struct Scripted {
        checks: AtomicUsize,
        found: Mutex<Option<AvailableUpdate>>,
        check_error: Mutex<Option<String>>,
        download_error: Mutex<Option<String>>,
        install_error: Mutex<Option<String>>,
        /// How long a check pretends to take, so two can overlap.
        check_delay: Mutex<Duration>,
        chunks: AtomicUsize,
        /// Whether the download answer names a total, as a server with no
        /// `Content-Length` does not.
        report_total: AtomicBool,
        bytes: Mutex<Vec<u8>>,
        installed: Mutex<Vec<Vec<u8>>>,
        progress: Mutex<Vec<u64>>,
    }

    impl Scripted {
        fn new(found: Option<AvailableUpdate>) -> Self {
            Self {
                checks: AtomicUsize::new(0),
                found: Mutex::new(found),
                check_error: Mutex::new(None),
                download_error: Mutex::new(None),
                install_error: Mutex::new(None),
                check_delay: Mutex::new(Duration::ZERO),
                chunks: AtomicUsize::new(1),
                report_total: AtomicBool::new(true),
                bytes: Mutex::new(vec![1, 2, 3, 4]),
                installed: Mutex::new(Vec::new()),
                progress: Mutex::new(Vec::new()),
            }
        }

        fn asking(&self) -> usize {
            self.checks.load(Ordering::SeqCst)
        }
    }

    impl UpdateSource for Scripted {
        fn check(&self) -> Result<Option<AvailableUpdate>, UpdateError> {
            self.checks.fetch_add(1, Ordering::SeqCst);
            let delay = *lock(&self.check_delay);
            if !delay.is_zero() {
                std::thread::sleep(delay);
            }
            if let Some(reason) = lock(&self.check_error).clone() {
                return Err(UpdateError::Check(reason));
            }
            Ok(lock(&self.found).clone())
        }

        fn download(&self, _update: &AvailableUpdate, progress: &mut dyn FnMut(u64, Option<u64>)) -> Result<Vec<u8>, UpdateError> {
            if let Some(reason) = lock(&self.download_error).clone() {
                return Err(UpdateError::Download(reason));
            }
            // The size matters: a few hundred bytes are a handful of chunks,
            // and a handful cannot tell a throttle from none.
            let bytes = lock(&self.bytes).clone();
            let chunk = (bytes.len() / self.chunks.load(Ordering::SeqCst).max(1)).max(1);
            let mut sent = 0;
            while sent < bytes.len() {
                let this = chunk.min(bytes.len() - sent);
                sent += this;
                lock(&self.progress).push(this as u64);
                progress(this as u64, self.report_total.load(Ordering::SeqCst).then_some(bytes.len() as u64));
            }
            Ok(bytes)
        }

        fn install(&self, _update: &AvailableUpdate, bytes: Vec<u8>) -> Result<(), UpdateError> {
            if let Some(reason) = lock(&self.install_error).clone() {
                return Err(UpdateError::Install(reason));
            }
            lock(&self.installed).push(bytes);
            Ok(())
        }
    }

    fn update() -> AvailableUpdate {
        AvailableUpdate {
            version: "0.17.0".to_string(),
            notes: Some("- What's new".to_string()),
            notes_ru: Some("- Что нового".to_string()),
            size: Some(4),
            link: None,
        }
    }

    fn sink(log: Arc<Mutex<Vec<UpdateState>>>) -> UpdateEventSink {
        Arc::new(move |state| lock(&log).push(state))
    }

    /// A service over a scripted endpoint, with the log of what the window was
    /// told.
    fn service(found: Option<AvailableUpdate>) -> (AppUpdate, Arc<Scripted>, Arc<Mutex<Vec<UpdateState>>>) {
        service_with(found, true, Duration::from_secs(3600))
    }

    fn service_with(
        found: Option<AvailableUpdate>,
        enabled: bool,
        interval: Duration,
    ) -> (AppUpdate, Arc<Scripted>, Arc<Mutex<Vec<UpdateState>>>) {
        let script = Arc::new(Scripted::new(found));
        let log = Arc::new(Mutex::new(Vec::new()));
        let service = AppUpdate::with_rules(script.clone(), sink(log.clone()), enabled, interval);
        (service, script, log)
    }

    /// A dev build asks nobody: its product name is the release's, and it has
    /// no version of its own to compare with.
    #[test]
    fn a_dev_build_never_asks() {
        let (service, script, log) = service_with(Some(update()), false, Duration::ZERO);
        assert_eq!(service.check(true), UpdateState::Idle);
        assert_eq!(script.asking(), 0);
        assert!(lock(&log).is_empty());
    }

    /// The endpoint is asked once in the interval — "Check now" is the way to
    /// ask again sooner.
    #[test]
    fn the_endpoint_is_asked_once_in_the_interval() {
        let (service, script, _) = service(None);
        service.check(false);
        service.check(false);
        assert_eq!(script.asking(), 1);
        service.check(true);
        assert_eq!(script.asking(), 2);
    }

    /// What the check finds is offered, not fetched: the release's version,
    /// its announcement and its weight reach the state, and the download
    /// waits for the button.
    #[test]
    fn a_found_update_waits_for_the_button() {
        let (service, script, _) = service(Some(update()));
        let state = service.check(true);
        assert_eq!(state, UpdateState::Available { update: update() });
        assert_eq!(state.version(), Some("0.17.0"));
        assert_eq!(lock(&script.installed).len(), 0);
    }

    /// The button downloads, and the strip hears how far it got before it
    /// hears that it is done — the numbers the bar draws.
    #[test]
    fn the_button_downloads_and_says_how_far() {
        let (service, script, log) = service(Some(update()));
        service.check(true);
        lock(&script.progress).clear();
        let state = service.download();
        assert_eq!(state, UpdateState::Ready { update: update() });
        assert_eq!(*lock(&script.installed), Vec::<Vec<u8>>::new());
        let said = lock(&log).clone();
        let progress: Vec<&UpdateState> = said.iter().filter(|state| matches!(state, UpdateState::Downloading { .. })).collect();
        assert_eq!(progress.first(), Some(&&UpdateState::Downloading { update: update(), received: 0, total: Some(4) }));
        assert_eq!(progress.last(), Some(&&UpdateState::Downloading { update: update(), received: 4, total: Some(4) }));
        assert_eq!(said.last(), Some(&UpdateState::Ready { update: update() }));
    }

    /// A manifest that names no size still downloads — and the number the bar
    /// names comes from the answer first, the manifest second.
    #[test]
    fn the_total_comes_from_the_answer_then_the_manifest() {
        // Neither the answer nor the manifest names one: nothing to say.
        let mut without = update();
        without.size = None;
        let (bare, script, log) = service(Some(without));
        script.report_total.store(false, Ordering::SeqCst);
        bare.check(true);
        bare.download();
        assert_eq!(last_progress(&log).1, None);
        // The answer is silent but the manifest named the size: that stands.
        let (named, script, log) = service(Some(update()));
        script.report_total.store(false, Ordering::SeqCst);
        named.check(true);
        named.download();
        assert_eq!(last_progress(&log), (4, Some(4)));
    }

    /// What was received is added up, not replaced: the finish says the whole
    /// size even when no tenth of a second has passed yet.
    #[test]
    fn a_finish_says_the_whole_size() {
        let (service, script, log) = service(Some(update()));
        *lock(&script.bytes) = vec![9u8; 4000];
        script.chunks.store(4, Ordering::SeqCst);
        service.check(true);
        service.download();
        assert_eq!(last_progress(&log), (4000, Some(4000)));
    }

    /// The numbers in the last progress the window heard: what was received,
    /// and the total when there was one to name.
    fn last_progress(log: &Arc<Mutex<Vec<UpdateState>>>) -> (u64, Option<u64>) {
        let said = lock(log).clone();
        said.iter()
            .rev()
            .find_map(|state| match state {
                UpdateState::Downloading { received, total, .. } => Some((*received, *total)),
                _ => None,
            })
            .expect("no progress was told")
    }

    /// A check that is already asking is not asked again: a start's check and
    /// "Check now" a second later must not race for the same answer.
    #[test]
    fn a_check_while_one_runs_asks_nobody() {
        let script = Arc::new(Scripted::new(Some(update())));
        *lock(&script.check_delay) = Duration::from_millis(300);
        let log = Arc::new(Mutex::new(Vec::new()));
        let service = Arc::new(AppUpdate::with_rules(script.clone(), sink(log), true, Duration::from_secs(3600)));
        let running = {
            let service = Arc::clone(&service);
            std::thread::spawn(move || service.check(true))
        };
        std::thread::sleep(Duration::from_millis(100));
        assert_eq!(service.check(true), UpdateState::Checking);
        running.join().expect("the first check finished");
        assert_eq!(script.asking(), 1);
    }

    /// A download that failed keeps the version, so the strip can say which
    /// release it was and the next press asks for the same one.
    #[test]
    fn a_failed_download_keeps_the_version() {
        let (service, script, _) = service(Some(update()));
        service.check(true);
        *lock(&script.download_error) = Some("no route to host".to_string());
        let state = service.download();
        assert_eq!(state.version(), Some("0.17.0"));
        match &state {
            UpdateState::Failed { update: Some(kept), error } => {
                assert_eq!(kept, &update());
                assert_eq!(error.code, "updates.download");
            }
            other => panic!("a failed download is not a failure: {other:?}"),
        }
        *lock(&script.download_error) = None;
        assert_eq!(service.download(), UpdateState::Ready { update: update() });
    }

    /// Nothing downloaded is a refused install, and the install is what the
    /// download gave — byte for byte.
    #[test]
    fn install_takes_what_download_gave() {
        let (service, script, log) = service(Some(update()));
        let refused = service.install().expect_err("nothing downloaded");
        assert_eq!(refused, UpdateError::NothingDownloaded);
        service.check(true);
        service.download();
        service.install().expect("installs");
        assert_eq!(lock(&log).last(), Some(&UpdateState::Installing), "the strip was not told the install began");
        assert_eq!(*lock(&script.installed), vec![vec![1, 2, 3, 4]]);
        // The bytes went with the install: a second press has nothing to give.
        assert_eq!(service.install().expect_err("already installed"), UpdateError::NothingDownloaded);
    }

    /// A failed install says so and keeps the version, and there is nothing
    /// left to install twice.
    #[test]
    fn a_failed_install_says_so() {
        let (service, script, _) = service(Some(update()));
        service.check(true);
        service.download();
        *lock(&script.install_error) = Some("the bundle could not be replaced".to_string());
        let error = service.install().expect_err("the install failed");
        assert_eq!(error, UpdateError::Install("the bundle could not be replaced".to_string()));
        assert_eq!(service.state().version(), Some("0.17.0"));
        assert_eq!(service.install().expect_err("nothing left"), UpdateError::NothingDownloaded);
    }

    /// A check that could not answer is a state the strip says, not a broken
    /// window — and the app asked, so it does not ask again at once.
    #[test]
    fn a_failed_check_is_a_state() {
        let (service, script, _) = service(Some(update()));
        *lock(&script.check_error) = Some("no route to host".to_string());
        match service.check(true) {
            UpdateState::Failed { update: None, error } => assert_eq!(error.code, "updates.check"),
            other => panic!("a failed check is not a failure: {other:?}"),
        }
        service.check(false);
        assert_eq!(script.asking(), 1);
    }

    /// A check while something is downloading, downloaded or installing does
    /// not throw it away.
    #[test]
    fn a_check_does_not_erase_what_the_user_asked_for() {
        let (service, _, _) = service(Some(update()));
        service.check(true);
        service.download();
        assert_eq!(service.check(true), UpdateState::Ready { update: update() });
    }

    /// A window left open asks again on its own clock — and a build told not
    /// to, or a dev build, never does.
    #[test]
    fn the_tick_asks_only_when_the_app_may() {
        let (service, script, _) = service_with(Some(update()), true, Duration::from_millis(20));
        let service = Arc::new(service);
        service.watch();
        std::thread::sleep(Duration::from_millis(70));
        assert!(script.asking() >= 2, "the tick asked {} times", script.asking());

        let (quiet, quiet_script, _) = service_with(Some(update()), true, Duration::from_millis(20));
        quiet.set_auto(false);
        let quiet = Arc::new(quiet);
        quiet.watch();
        std::thread::sleep(Duration::from_millis(70));
        assert_eq!(quiet_script.asking(), 0);

        let (dev, dev_script, _) = service_with(Some(update()), false, Duration::from_millis(20));
        let dev = Arc::new(dev);
        dev.watch();
        std::thread::sleep(Duration::from_millis(70));
        assert_eq!(dev_script.asking(), 0);
    }

    /// The tick's wake is the interval itself, so it asks outright: measured
    /// against a mark the window set a moment after the tick started, the first
    /// wake would be "not yet" and six hours would become twelve.
    #[test]
    fn the_first_wake_is_not_swallowed_by_the_starts_own_check() {
        let (service, script, _) = service_with(Some(update()), true, Duration::from_millis(100));
        let service = Arc::new(service);
        service.watch();
        // The window's start, a moment after the tick began.
        std::thread::sleep(Duration::from_millis(60));
        service.check(false);
        let before = script.asking();
        // Past the first wake, well short of the second.
        std::thread::sleep(Duration::from_millis(90));
        assert!(script.asking() > before, "the first wake asked nobody: {before} before, {} after", script.asking());
    }

    /// Progress is said at most every tenth of a second: a chunk is a few
    /// kilobytes and the strip does not need each.
    #[test]
    fn progress_is_throttled() {
        let (service, script, log) = service(Some(update()));
        // Half a megabyte in five hundred chunks, as a real artifact arrives.
        *lock(&script.bytes) = vec![7u8; 500_000];
        script.chunks.store(500, Ordering::SeqCst);
        service.check(true);
        service.download();
        let progress = lock(&log).iter().filter(|state| matches!(state, UpdateState::Downloading { .. })).count();
        assert!(progress < 500, "each chunk was said: {progress}");
        assert!(progress >= 1, "nothing was said about the progress");
    }
}

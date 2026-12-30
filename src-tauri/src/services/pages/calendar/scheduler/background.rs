//! A single owner serializes deadlines and user actions. The sync worker
//! never waits for the audio device. Re-read the clock after suspend.
use super::{Error, Outcome, ScheduleError, Scheduler, Signal};
use crate::domain::pages::{
    calendar::schedule::ScheduleSink, meeting::MeetingError, recording::Access,
};
use std::sync::{
    mpsc::{self, RecvTimeoutError},
    Arc, Mutex,
};
use std::time::Duration;

struct Owner {
    scheduler: Scheduler,
    recovered: bool,
    shutdown: bool,
}

pub struct Background {
    owner: Mutex<Owner>,
    sink: ScheduleSink,
}

impl Background {
    pub fn launch(scheduler: Scheduler, sink: ScheduleSink) -> Arc<Self> {
        let (tx, rx) = mpsc::sync_channel(1);
        let installed = scheduler.calendar.schedule_wake.set(tx).is_ok();
        assert!(installed, "only one scheduler per calendar");
        let driver = Arc::new(Self {
            owner: Mutex::new(Owner {
                scheduler,
                recovered: false,
                shutdown: false,
            }),
            sink,
        });
        let weak = Arc::downgrade(&driver);
        std::thread::spawn(move || {
            let mut last = None;
            let mut deadline = None;
            let mut changed = true;
            loop {
                let Some(driver) = weak.upgrade() else { break };
                let now = {
                    let owner = driver.lock();
                    if owner.shutdown {
                        break;
                    }
                    (owner.scheduler.clock)()
                };
                // A suspended monotonic timer can resume with time still
                // remaining. Check wall time without polling the calendar.
                let jumped =
                    last.is_some_and(|at: i64| !(0..=6500).contains(&now.saturating_sub(at)));
                if jumped {
                    let owner = driver.lock();
                    let calendar = &owner.scheduler.calendar;
                    calendar.lock().synced = false;
                    calendar.resume(true);
                }
                last = Some(now);
                if changed || jumped || deadline.is_some_and(|at| at <= now) {
                    deadline = driver.tick();
                }
                let idle = deadline.is_none()
                    && driver
                        .lock()
                        .scheduler
                        .calendar
                        .lock()
                        .snapshot
                        .as_ref()
                        .is_none_or(|(_, cache)| cache.schedule.enabled_at.is_none());
                drop(driver);
                if idle {
                    last = None;
                    if rx.recv().is_err() {
                        break;
                    }
                    changed = true;
                    continue;
                }
                let wait = deadline.map_or(3000, |at| at.saturating_sub(now).clamp(1, 3000));
                changed = match rx.recv_timeout(Duration::from_millis(wait as u64)) {
                    Ok(()) => true,
                    Err(RecvTimeoutError::Timeout) => false,
                    Err(RecvTimeoutError::Disconnected) => break,
                };
            }
        });
        driver
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Owner> {
        self.owner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn tick(&self) -> Option<i64> {
        let mut owner = self.lock();
        if owner.shutdown {
            return None;
        }
        let connected = owner.scheduler.calendar.lock().snapshot.is_some();
        if !connected && owner.scheduler.owned.is_none() {
            owner.recovered = false;
            return None;
        }
        if connected && !owner.recovered {
            if owner.scheduler.recover().is_err() {
                drop(owner);
                (self.sink)(Signal::Failed(None));
                return None;
            }
            owner.recovered = true;
        }
        let mut signals = Vec::new();
        let id = owner.scheduler.owned.clone();
        let result = owner.scheduler.advance(|s| signals.push(s));
        if owner.scheduler.owned.is_some()
            && owner.scheduler.owned != owner.scheduler.recorder.current_id()
        {
            owner.scheduler.owned = None;
        }
        if result.is_err() {
            signals.push(Signal::Failed(id.filter(|id| {
                !signals
                    .iter()
                    .any(|s| matches!(s,Signal::Saved(r) if r.recording == *id))
            })));
        }
        drop(owner);
        for signal in signals {
            (self.sink)(signal);
        }
        result.ok().flatten()
    }

    pub fn set(&self, on: bool, access: Access) -> Outcome<()> {
        let mut owner = self.lock();
        if owner.shutdown {
            return Err(Error::Detached.into());
        }
        if on {
            if matches!(access, Access::NotAsked | Access::Denied) {
                return Err(MeetingError::CallAccess.into());
            }
            owner.scheduler.enable()?;
        } else {
            let id = owner.scheduler.owned.clone();
            let saved = owner.scheduler.disable();
            drop(owner);
            self.report_stop(saved, id)?;
        }
        Ok(())
    }

    fn report_stop(
        &self,
        result: Outcome<Option<crate::domain::pages::calendar::schedule::Run>>,
        id: Option<String>,
    ) -> Outcome<bool> {
        match result {
            Ok(Some(run)) => {
                (self.sink)(Signal::Saved(run));
                Ok(true)
            }
            Ok(None) => Ok(false),
            Err(e) => {
                if id.is_some() {
                    (self.sink)(Signal::Failed(id));
                }
                Err(e)
            }
        }
    }

    pub fn stop(&self, id: &str) -> Outcome<bool> {
        let mut owner = self.lock();
        if owner.scheduler.owned.as_deref() != Some(id) {
            return Ok(false);
        }
        let saved = owner.scheduler.manual_stop(id);
        drop(owner);
        self.report_stop(saved, Some(id.into()))
    }

    pub fn disconnect(&self) -> Outcome<()> {
        let mut owner = self.lock();
        let id = owner.scheduler.owned.clone();
        let saved = if id.is_some() {
            owner.scheduler.disable()
        } else {
            Ok(None)
        };
        let cleared = owner.scheduler.calendar.disconnect();
        owner.recovered = false;
        drop(owner);
        self.report_stop(saved, id)?;
        cleared.map_err(ScheduleError::from)
    }

    pub fn shutdown(&self) {
        let mut owner = self.lock();
        owner.shutdown = true;
        owner.scheduler.calendar.wake_scheduler();
    }
}

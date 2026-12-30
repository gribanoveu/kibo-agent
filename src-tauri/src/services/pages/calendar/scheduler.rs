//! One owner drives the scheduler. Calendar publication and reservation share
//! a lock, but device opening, WAV finalization and reporting never hold it.
use super::{revoked, Calendar, Error, Result, State};
use crate::domain::pages::{
    calendar::{
        schedule::{Action, Phase, Reason, Run, Schedule, Window, FRESH_MS},
        Cache,
    },
    meeting::{MeetingError, MeetingEventSink},
};
use chrono::{DateTime, Datelike, Days, Local, Months};
use std::sync::Arc;

pub trait ScheduledRecorder: Send + Sync {
    fn current_id(&self) -> Option<String>;
    fn start_system(
        &self,
        id: &str,
        subject: &str,
        sink: &MeetingEventSink,
    ) -> std::result::Result<(), MeetingError>;
    fn stop_owned(&self, id: &str) -> std::result::Result<(), MeetingError>;
    fn fragment_present(&self, id: &str) -> std::result::Result<bool, MeetingError>;
}

#[derive(Debug, thiserror::Error)]
pub enum ScheduleError {
    #[error(transparent)]
    Calendar(#[from] Error),
    #[error(transparent)]
    Recording(#[from] MeetingError),
}

impl Calendar {
    // The local journal belongs to this device. A sync in flight must merge
    // these edits into the replacement cache, including on a cursor reset.
    fn edit_schedule<T>(
        &self,
        edit: impl FnOnce(&mut Schedule, &Cache, &str, &State) -> Result<T>,
    ) -> Result<T> {
        let mut state = self.lock();
        let (device, cache) = state.snapshot.as_ref().ok_or(Error::Detached)?;
        let mut schedule = cache.schedule.clone();
        let result = edit(&mut schedule, cache, device, &state)?;
        if schedule != cache.schedule {
            let mut account = self.store.load()?.ok_or(Error::Detached)?;
            if account.device != *device {
                return Err(Error::Detached);
            }
            account.cache.schedule = schedule;
            self.store.save(&account)?;
            state.snapshot = Some((
                account.device.clone(),
                Arc::new(std::mem::take(&mut account.cache)),
            ));
            drop(state);
            self.changed();
        }
        Ok(result)
    }

    pub fn set_model_access(&self, on: bool) -> Result<()> {
        self.edit_schedule(|schedule, _, _, _| {
            schedule.model_access = on;
            Ok(())
        })
    }

    pub fn set_delay(&self, minutes: i32) -> Result<()> {
        self.edit_schedule(|s, _, _, _| s.set_delay(minutes))
    }
}

pub struct Scheduler {
    calendar: Arc<Calendar>,
    recorder: Arc<dyn ScheduledRecorder>,
    clock: Arc<dyn Fn() -> i64 + Send + Sync>,
    levels: MeetingEventSink,
    owned: Option<String>,
}

pub use crate::domain::pages::calendar::schedule::Signal;
mod background;
pub use background::Background;

type Outcome<T> = std::result::Result<T, ScheduleError>;

impl Scheduler {
    pub fn new(
        calendar: Arc<Calendar>,
        recorder: Arc<dyn ScheduledRecorder>,
        clock: Arc<dyn Fn() -> i64 + Send + Sync>,
        levels: MeetingEventSink,
    ) -> Self {
        Self {
            calendar,
            recorder,
            clock,
            levels,
            owned: None,
        }
    }

    // Losing the account or the ability to commit a stop must never leave
    // audio running. The recorder compares the ID under its session lock.
    fn checked<T>(&mut self, result: Result<T>) -> Outcome<T> {
        if result.is_err() {
            if let Some(id) = self.owned.take() {
                if self.recorder.current_id().as_deref() == Some(&id) {
                    self.recorder.stop_owned(&id)?;
                }
            }
        }
        Ok(result?)
    }

    /// Called once on process startup before the first fresh calendar.
    pub fn recover(&mut self) -> Outcome<()> {
        let active = self
            .calendar
            .edit_schedule(|s, _, _, _| Ok(s.active().cloned()))?;
        if let Some(run) = active {
            if self.recorder.current_id().as_deref() == Some(&run.recording) {
                self.owned = Some(run.recording);
            } else {
                let found = self.recorder.fragment_present(&run.recording)?;
                self.calendar.edit_schedule(|s, _, _, _| {
                    if s.active() == Some(&run) {
                        s.recover(found);
                    }
                    Ok(())
                })?;
            }
        }
        Ok(())
    }

    pub fn enable(&mut self) -> Result<()> {
        let now = (self.clock)();
        self.calendar.edit_schedule(|s, cache, _, state| {
            if !state.synced
                || state.issue.is_some()
                || !(0..=FRESH_MS).contains(&now.saturating_sub(cache.updated))
            {
                return Err(Error::Cursor);
            }
            s.enabled_at.get_or_insert(now);
            Ok(())
        })
    }

    pub fn disable(&mut self) -> Outcome<Option<Run>> {
        let run = self.calendar.edit_schedule(|s, _, _, _| {
            s.enabled_at = None;
            let id = s.active().map(|r| r.recording.clone());
            Ok(id.and_then(|id| s.stop(&id, Reason::Disabled)))
        });
        self.checked(run)?.map(|r| self.close(r)).transpose()
    }

    pub fn manual_stop(&mut self, id: &str) -> Outcome<Option<Run>> {
        let run = self
            .calendar
            .edit_schedule(|s, _, _, _| Ok(s.stop(id, Reason::Manual)));
        self.checked(run)?.map(|r| self.close(r)).transpose()
    }

    fn close(&mut self, run: Run) -> Outcome<Run> {
        self.owned = None;
        let saved = self.recorder.stop_owned(&run.recording);
        let now = (self.clock)();
        let closed = self.calendar.edit_schedule(|s, _, _, _| {
            s.finish(&run.recording, now, saved.is_ok());
            s.runs
                .last()
                .filter(|r| r.recording == run.recording)
                .cloned()
                .ok_or(Error::Detached)
        })?;
        saved?;
        Ok(closed)
    }

    fn next(&self) -> Result<Action> {
        let now = (self.clock)();
        let current = self.recorder.current_id();
        self.calendar.edit_schedule(|s, cache, device, state| {
            if let Some(id) = &self.owned {
                if current.as_ref() == Some(id) && s.active().is_none_or(|r| &r.recording != id) {
                    return Err(Error::Detached);
                }
            }
            if s.enabled_at.is_none() && s.active().is_none() {
                return Ok(Action::Wait(None));
            }
            let first = DateTime::from_timestamp_millis(now)
                .ok_or(Error::Range)?
                .with_timezone(&Local)
                .date_naive()
                .with_day(1)
                .ok_or(Error::Range)?;
            let from = first
                .checked_sub_months(Months::new(1))
                .ok_or(Error::Range)?;
            let until = first
                .checked_add_months(Months::new(2))
                .and_then(|d| d.checked_sub_days(Days::new(1)))
                .ok_or(Error::Range)?;
            let agenda = cache.agenda(device, from, until);
            let window = Window {
                events: &agenda.events,
                updated: cache.updated,
                complete: state.synced && !agenda.incomplete && state.issue != Some(Error::Store),
                revoked: revoked(state.issue),
            };
            if let Some(run) = s.active() {
                if current.as_deref() != Some(&run.recording) {
                    let id = run.recording.clone();
                    s.finish(&id, now, false);
                }
            }
            if window.fresh(now) {
                let cutoff = from
                    .and_hms_opt(0, 0, 0)
                    .ok_or(Error::Range)?
                    .and_utc()
                    .timestamp_millis()
                    .saturating_sub(86_400_000);
                s.runs.retain(|r| {
                    r.end >= cutoff
                        || matches!(
                            r.phase,
                            Phase::Recording | Phase::Overtime | Phase::Saving(_) | Phase::Starting
                        )
                });
                s.skipped.retain(|_, skip| skip.end >= cutoff);
            }
            Ok(s.advance(now, window, current.is_some(), || {
                uuid::Uuid::new_v4().to_string()
            }))
        })
    }

    fn open(&self, run: Run) -> Outcome<Option<Run>> {
        let now = (self.clock)();
        let subject = self.calendar.edit_schedule(|s, cache, device, state| {
            if s.active() != Some(&run) {
                return Err(Error::Detached);
            }
            let day = DateTime::from_timestamp_millis(now)
                .ok_or(Error::Range)?
                .with_timezone(&Local)
                .date_naive();
            let agenda = cache.day(device, day);
            let window = Window {
                events: &agenda.events,
                updated: cache.updated,
                complete: state.synced && !agenda.incomplete && state.issue != Some(Error::Store),
                revoked: revoked(state.issue),
            };
            let valid = s.enabled_at.is_some() && window.fresh(now);
            let event = window.events.iter().find(|e| {
                valid && {
                    e.id == run.occurrence
                        && e.version == run.version
                        && e.eligible
                        && !e.excluded
                        && e.start <= now
                        && now < e.end
                }
            });
            if event.is_none() {
                s.runs.pop();
            }
            Ok(event.map(|e| e.subject.clone()))
        })?;
        let Some(subject) = subject else {
            return Ok(None);
        };
        let started = self
            .recorder
            .start_system(&run.recording, &subject, &self.levels);
        let at = (self.clock)();
        let committed = self.calendar.edit_schedule(|s, _, _, _| {
            if s.active() != Some(&run) {
                return Err(Error::Detached);
            }
            if started.is_ok() {
                s.started(&run.recording, at);
            } else {
                s.finish(&run.recording, at, false);
            }
            Ok(s.active().cloned())
        });
        started?;
        match committed {
            Ok(active) => Ok(active),
            Err(error) => {
                self.recorder.stop_owned(&run.recording)?;
                Err(error.into())
            }
        }
    }

    /// Return the next absolute deadline. An edit, a resume or a new snapshot
    /// invalidates that deadline. Drain handoffs before going back to sleep.
    pub fn advance(&mut self, mut signal: impl FnMut(Signal)) -> Outcome<Option<i64>> {
        loop {
            let decision = self.next();
            match self.checked(decision)? {
                Action::Wait(at) => return Ok(at),
                Action::Start(run) => {
                    if let Some(active) = self.open(run)? {
                        self.owned = Some(active.recording.clone());
                        signal(Signal::Started(active));
                    }
                }
                Action::Stop(run) => signal(Signal::Saved(self.close(run)?)),
                Action::CalendarEnd(run) => signal(Signal::CalendarEnd(run)),
            }
        }
    }
}

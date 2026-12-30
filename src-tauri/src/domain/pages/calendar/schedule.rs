//! All instants are UTC milliseconds. A wake-up only asks for another decision:
//! it never carries authority to open or stop a particular recording.
use super::{CalendarError, Occurrence, Result};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

const MINUTE: i64 = 60_000;
pub const FRESH_MS: i64 = 10 * MINUTE;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Schedule {
    #[serde(default)]
    pub model_access: bool,
    pub enabled_at: Option<i64>,
    delay: u8,
    pub runs: Vec<Run>,
    pub skipped: BTreeMap<String, Skip>,
}

impl Default for Schedule {
    fn default() -> Self {
        Self {
            model_access: false,
            enabled_at: None,
            delay: 15,
            runs: vec![],
            skipped: BTreeMap::new(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Run {
    pub occurrence: String,
    pub version: String,
    pub recording: String,
    pub start: i64,
    pub end: i64,
    pub delay: u8,
    pub started: Option<i64>,
    pub finished: Option<i64>,
    pub late: bool,
    pub conflict: bool,
    pub phase: Phase,
    pub announced_end: Option<i64>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum Phase {
    Starting,
    Recording,
    Overtime,
    Saving(Reason),
    Saved(Reason),
    Interrupted,
    Failed,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum Reason {
    Deadline,
    NextMeeting,
    Manual,
    Cancelled,
    Moved,
    Disabled,
    AccessLost,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum SkipReason {
    ManualRecording,
    Conflict,
    Missed,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Skip {
    pub start: i64,
    pub end: i64,
    pub reason: SkipReason,
}

#[derive(Default, Serialize)]
pub struct Archive {
    pub fragments: Vec<String>,
    pub skipped: Option<&'static str>,
}

impl Schedule {
    pub fn archive(&self, occurrence: &str) -> Option<Archive> {
        let mut row = Archive::default();
        for run in self.runs.iter().filter(|r| r.occurrence == occurrence) {
            match run.phase {
                Phase::Saved(_) | Phase::Interrupted => row.fragments.push(run.recording.clone()),
                Phase::Failed => {
                    // A device failure can leave a playable fragment. The
                    // archive filters missing and subsequently deleted files.
                    row.fragments.push(run.recording.clone());
                    row.skipped = Some("failed");
                }
                _ => {}
            }
        }
        if let Some(skip) = self.skipped.get(occurrence) {
            row.skipped = Some(match skip.reason {
                SkipReason::ManualRecording => "manualRecording",
                SkipReason::Conflict => "conflict",
                SkipReason::Missed => "missed",
            });
        }
        (!row.fragments.is_empty() || row.skipped.is_some()).then_some(row)
    }
}

impl Run {
    pub fn deadline(&self) -> i64 {
        self.end.saturating_add(i64::from(self.delay) * MINUTE)
    }
    fn active(&self) -> bool {
        matches!(
            self.phase,
            Phase::Starting | Phase::Recording | Phase::Overtime | Phase::Saving(_)
        )
    }
}

pub struct Window<'a> {
    pub events: &'a [Occurrence],
    pub updated: i64,
    pub complete: bool,
    pub revoked: bool,
}

impl Window<'_> {
    pub fn fresh(&self, now: i64) -> bool {
        !self.revoked && self.complete && (0..=FRESH_MS).contains(&now.saturating_sub(self.updated))
    }
}

#[derive(Debug, PartialEq)]
pub enum Action {
    Start(Run),
    Stop(Run),
    CalendarEnd(Run),
    Wait(Option<i64>),
}

impl Schedule {
    pub fn delay(&self) -> u8 {
        self.delay
    }
    pub fn set_delay(&mut self, minutes: i32) -> Result<()> {
        if !(0..=120).contains(&minutes) {
            return Err(CalendarError::Delay);
        }
        self.delay = minutes as u8;
        Ok(())
    }

    pub fn active(&self) -> Option<&Run> {
        self.runs.last().filter(|r| r.active())
    }

    fn matching(&mut self, recording: &str) -> Option<&mut Run> {
        self.runs
            .last_mut()
            .filter(|r| r.recording == recording && r.active())
    }

    pub fn started(&mut self, recording: &str, now: i64) {
        if let Some(run) = self
            .matching(recording)
            .filter(|r| r.phase == Phase::Starting)
        {
            run.phase = Phase::Recording;
            run.started = Some(now);
        }
    }

    pub fn finish(&mut self, recording: &str, now: i64, success: bool) {
        if let Some(run) = self.matching(recording) {
            run.finished = Some(now);
            run.phase = match (success, run.phase) {
                (true, Phase::Saving(reason)) => Phase::Saved(reason),
                _ => Phase::Failed,
            };
        }
    }

    pub fn recover(&mut self, file_present: bool) {
        if let Some(run) = self.runs.last_mut().filter(|r| r.active()) {
            // A file is a fragment, never proof that the planned stop succeeded.
            run.phase = match run.phase {
                Phase::Saving(_) => Phase::Failed,
                _ if file_present => Phase::Interrupted,
                _ => Phase::Failed,
            };
        }
    }

    pub fn stop(&mut self, recording: &str, reason: Reason) -> Option<Run> {
        let run = self.matching(recording)?;
        if matches!(run.phase, Phase::Saving(_)) {
            return None;
        }
        run.phase = Phase::Saving(reason);
        Some(run.clone())
    }

    // A rescheduled occurrence may have multiple fragments. A manual stop,
    // successful completion or device error is terminal even after a refresh.
    fn covered(&self, event: &Occurrence) -> bool {
        self.skipped
            .get(&event.id)
            .is_some_and(|s| s.start == event.start)
            || self.runs.iter().rev().any(|r| {
                r.occurrence == event.id
                    && !matches!(r.phase, Phase::Saved(Reason::Moved) | Phase::Interrupted)
            })
    }

    pub fn advance(
        &mut self,
        now: i64,
        window: Window<'_>,
        busy: bool,
        new_id: impl FnOnce() -> String,
    ) -> Action {
        let enabled = self.enabled_at;
        let fresh = window.fresh(now);
        if let Some(run) = self.runs.last_mut().filter(|r| r.active()) {
            if matches!(run.phase, Phase::Starting | Phase::Saving(_)) {
                return Action::Wait(None);
            }
            let reason = if enabled.is_none() {
                Some(Reason::Disabled)
            } else if window.revoked {
                Some(Reason::AccessLost)
            } else if fresh {
                match window.events.iter().find(|e| e.id == run.occurrence) {
                    Some(e) if e.eligible && !e.excluded => {
                        if e.start > now {
                            Some(Reason::Moved)
                        } else {
                            run.version.clone_from(&e.version);
                            run.end = e.end;
                            None
                        }
                    }
                    _ => Some(Reason::Cancelled),
                }
            } else {
                None
            };
            if let Some(reason) = reason {
                run.phase = Phase::Saving(reason);
                return Action::Stop(run.clone());
            }
        }
        let Some(since) = enabled else {
            return Action::Wait(None);
        };
        let mut next = None;
        let mut due = Vec::new();
        if fresh {
            for event in window.events {
                if !event.eligible || event.excluded || event.start < since || self.covered(event) {
                    continue;
                }
                if event.start > now {
                    next = Some(next.map_or(event.start, |t: i64| t.min(event.start)));
                    continue;
                }
                let skip = if event.end <= now {
                    Some(
                        if self.runs.iter().any(|r| {
                            r.started.is_some_and(|s| s < event.end)
                                && r.finished.unwrap_or(now) > event.start
                        }) {
                            SkipReason::Conflict
                        } else {
                            SkipReason::Missed
                        },
                    )
                } else if busy && self.active().is_none() {
                    Some(SkipReason::ManualRecording)
                } else {
                    None
                };
                if let Some(reason) = skip {
                    self.skipped.insert(
                        event.id.clone(),
                        Skip {
                            start: event.start,
                            end: event.end,
                            reason,
                        },
                    );
                } else {
                    due.push(event);
                }
            }
        }
        due.sort_by_key(|e| (e.start, e.end, &e.id));
        if let Some(run) = self.runs.last_mut().filter(|r| r.active()) {
            let at = if now < run.end {
                run.phase = Phase::Recording;
                run.end
            } else {
                if now >= run.deadline() || !due.is_empty() {
                    run.phase = Phase::Saving(if now >= run.deadline() {
                        Reason::Deadline
                    } else {
                        Reason::NextMeeting
                    });
                    return Action::Stop(run.clone());
                }
                run.phase = Phase::Overtime;
                if run.announced_end != Some(run.end) {
                    run.announced_end = Some(run.end);
                    return Action::CalendarEnd(run.clone());
                }
                run.deadline()
            };
            return Action::Wait(Some(next.map_or(at, |t| t.min(at))));
        }
        let Some(event) = due.first() else {
            return Action::Wait(next);
        };
        let run = Run {
            occurrence: event.id.clone(),
            version: event.version.clone(),
            recording: new_id(),
            start: event.start,
            end: event.end,
            delay: self.delay,
            late: now.saturating_sub(event.start) > 5000,
            conflict: due.len() > 1
                || self
                    .runs
                    .iter()
                    .any(|r| r.finished.is_some_and(|f| f > event.start) && r.start < event.end),
            started: None,
            finished: None,
            phase: Phase::Starting,
            announced_end: None,
        };
        self.runs.push(run.clone());
        Action::Start(run)
    }
}

#[cfg(test)]
mod tests;

/// Signals contain opaque recording IDs and times only. Meeting titles stay
/// out of system notifications.
#[derive(Debug, PartialEq)]
pub enum Signal {
    Started(Run),
    CalendarEnd(Run),
    Saved(Run),
    Failed(Option<String>),
}
pub type ScheduleSink = std::sync::Arc<dyn Fn(Signal) + Send + Sync>;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveRecording {
    pub id: String,
    pub occurrence: String,
    pub end: i64,
    pub deadline: i64,
}

impl Schedule {
    pub fn recording(&self) -> Option<ActiveRecording> {
        self.active()
            .filter(|r| r.started.is_some())
            .map(|r| ActiveRecording {
                id: r.recording.clone(),
                occurrence: r.occurrence.clone(),
                end: r.end,
                deadline: r.deadline(),
            })
    }
}

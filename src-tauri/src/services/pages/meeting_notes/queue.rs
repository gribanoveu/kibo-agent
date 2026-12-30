//! A pending marker belongs to a WAV, so closing the page or restarting
//! cannot lose a waiting job. The job slot serializes manual and queued work.
use super::{
    meeting_store, settings_store, still_on, JobKind, JobState, MeetingError, MeetingEvent,
    MeetingEventSink, MeetingNotes,
};
use crate::domain::pages::calendar::schedule::{ScheduleSink, Signal};
use std::path::{Path, PathBuf};
use std::sync::{mpsc, Arc};

impl MeetingNotes {
    pub fn launch_queue(self: &Arc<Self>, exe: PathBuf, models: PathBuf, sink: MeetingEventSink) {
        let (tx, rx) = mpsc::sync_channel(1);
        if self.wake.set(tx).is_err() {
            return;
        }
        let weak = Arc::downgrade(self);
        std::thread::spawn(move || {
            while rx.recv().is_ok() {
                let Some(notes) = weak.upgrade() else { break };
                notes.drain_queue(&exe, &models, &sink);
            }
        });
        self.wake_queue();
    }

    pub(super) fn wake_queue(&self) {
        if let Some(tx) = self.wake.get() {
            let _ = tx.try_send(());
        }
    }

    pub fn scheduled_events(
        self: &Arc<Self>,
        sink: ScheduleSink,
        events: MeetingEventSink,
    ) -> ScheduleSink {
        let notes = self.clone();
        Arc::new(move |signal| {
            if let Signal::Saved(run) = &signal {
                notes.saved(&run.recording, &events);
            }
            sink(signal);
        })
    }

    pub(super) fn saved(&self, id: &str, sink: &MeetingEventSink) {
        if still_on().is_err() || !settings_store::load().is_ok_and(|s| s.meeting_auto_process) {
            return;
        }
        if meeting_store::enqueue(id).is_err() {
            sink(MeetingEvent::AutoFailed { id: id.into() });
            return;
        }
        self.wake_queue();
    }

    pub(super) fn drain_queue(&self, exe: &Path, models: &Path, sink: &MeetingEventSink) {
        let Ok(pending) = meeting_store::pending() else {
            return;
        };
        for id in pending {
            if still_on().is_err() {
                return;
            }
            let Ok(mut job) = self.begin(JobState::new(JobKind::Process, Some(id.clone())), sink)
            else {
                // A manual job holds the slot. Its guard wakes us after release.
                return;
            };
            // This loop already advances to the next item. Never wake itself
            // on a failed marker deletion (e.g. a read-only disk).
            job.wake_queue = false;
            if self.paused.load(std::sync::atomic::Ordering::Acquire) {
                return;
            }
            if !meeting_store::queued(&id) || self.recorder.holds(&id) {
                continue;
            }
            if let Err(error) = self.process_call(exe, models, &id, job) {
                if self.paused.load(std::sync::atomic::Ordering::Acquire) {
                    return;
                }
                let _ = meeting_store::dequeue(&id);
                if error != MeetingError::Cancelled && meeting_store::get(&id).is_err() {
                    sink(MeetingEvent::AutoFailed { id });
                } else {
                    sink(MeetingEvent::QueueChanged { id });
                }
            }
        }
    }
}

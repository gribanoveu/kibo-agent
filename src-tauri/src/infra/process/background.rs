//! The background processes themselves — see `domain::pages::background`.
//!
//! Each runs in a process group of its own, like a `runCommand` command, so
//! stopping it stops what it started too: `npm run dev` is a tree. Its two
//! streams are read by threads into one buffer, and a third thread notices
//! the exit. A process that exits on its own has its group killed as well,
//! for the same reason `process_runner` does it — something it left behind
//! would otherwise hold the pipes and run on unseen.
//!
//! A chat's processes go to its [`RunLog`] when they start and when they end,
//! with the last of their output, and are listed from there once they are
//! gone from here — after a restart, or pushed out past [`MAX_FINISHED`].
//!
//! A chat's process has its whole output appended to a file as it arrives,
//! and its end is told outward: a wake starts a turn with what it left.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Child, Stdio};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use crate::domain::pages::background::{
    BackgroundError, BackgroundProcesses, Ended, Feed, OutputBuffer, ProcessChanged, ProcessEnded, ProcessEvent, ProcessEventSink, ProcessInfo, ProcessRead,
    ProcessOutput, ProcessState, ProcessView, MAX_FINISHED, MAX_RUNNING, TAIL_BYTES,
};
use crate::domain::chat::runs::{self, NoLog, RunKind, RunLog};
use crate::domain::chat::command_exec::{truncate_output, Shell, MAX_OUTPUT_CHARS};
use crate::sync::lock;

use crate::infra::stores::command_output_store::{self, Stream};
use crate::infra::process::process_runner::{kill_tree, set_process_group, shell_command, Utf8Decoder};

/// How long a finished process's pipes are waited for before the chat is told
/// anyway: a child that left a process of its own outside its group
/// (`setsid`, a daemon) holds them open for as long as that one runs, and
/// the end is not that one's to delay.
const DRAIN_GRACE: Duration = Duration::from_secs(2);

/// How often an exit is looked for — and new output, which is signalled at
/// most this often: a server writing a line per millisecond is one signal a
/// tick, not a thousand.
const POLL: Duration = Duration::from_millis(100);

pub struct Processes {
    registry: Arc<Mutex<Registry>>,
    /// Told of every start, output, end and stop.
    changed: ProcessEventSink,
    log: Arc<dyn RunLog>,
}

/// Nobody listening — tests, and anything built before the window is.
impl Default for Processes {
    fn default() -> Self {
        Self::new(Arc::new(|_| {}))
    }
}

#[derive(Default)]
struct Registry {
    next_id: u32,
    entries: Vec<Entry>,
}

struct Entry {
    info: ProcessInfo,
    /// `Some` while it runs.
    child: Option<Child>,
    buffer: OutputBuffer,
    /// Pipes still being read. Output can arrive after the exit — the pipes
    /// drain once the process is gone — so its watch lasts until this is 0.
    streams: usize,
    /// Where the whole output goes as it arrives; `None` outside a chat, and
    /// when the file could not be opened.
    file: Option<Arc<Mutex<Stream>>>,
    /// The chat whose turn started it; `None` outside one.
    chat: Option<String>,
    /// The folder that chat works in (F-8.3): closing the folder stops it,
    /// and only a turn in that folder sees it. `None` outside a chat.
    workspace: Option<PathBuf>,
}

/// Who starts a process: the chat and its folder, or neither.
#[derive(Clone, Copy)]
struct Owner<'a> {
    chat: Option<&'a str>,
    workspace: Option<&'a Path>,
}

/// Started through `Processes` itself — tests and tool doubles only: every
/// real start goes through a chat's [`ChatProcesses`], which has a folder.
const NOBODY: Owner<'static> = Owner { chat: None, workspace: None };

impl Entry {
    fn view(&self) -> ProcessView {
        ProcessView { info: self.info.clone(), tail: self.buffer.tail(TAIL_BYTES).to_string() }
    }
}

/// Writes process `id` to the log as it stands, if a chat started it.
/// Outside the lock: the log is a database.
fn save(registry: &Mutex<Registry>, log: &Arc<dyn RunLog>, id: u32) {
    let saved = lock(registry).entry(id).ok().and_then(|e| Some((e.chat.clone()?, e.view())));
    if let Some((chat, view)) = saved {
        log.save_process(&chat, &view);
    }
}

impl Registry {
    fn entry(&mut self, id: u32) -> Result<&mut Entry, BackgroundError> {
        self.entries.iter_mut().find(|e| e.info.id == id).ok_or(BackgroundError::NotFound(id))
    }

    /// Process `id`, if it is `workspace`'s: another folder's is not there
    /// for a turn to read or stop — it answers as no such process.
    fn entry_in(&mut self, workspace: &Path, id: u32) -> Result<&mut Entry, BackgroundError> {
        self.entry(id).and_then(|e| match e.workspace.as_deref() == Some(workspace) {
            true => Ok(e),
            false => Err(BackgroundError::NotFound(id)),
        })
    }
}

impl Processes {
    pub fn new(changed: ProcessEventSink) -> Self {
        Self::with_log(changed, Arc::new(NoLog))
    }

    /// Numbered on from the last process `log` holds, and a chat's saved there.
    pub fn with_log(changed: ProcessEventSink, log: Arc<dyn RunLog>) -> Self {
        let registry = Registry { next_id: log.last_id(RunKind::Process), entries: Vec::new() };
        Self { registry: Arc::new(Mutex::new(registry)), changed, log }
    }

    /// Stops one the user asked to stop, from the Terminal tab. Unlike the
    /// model's own `stopProcess`, the chat is woken with a turn that says so.
    pub fn stop_by_user(&self, id: u32) -> Result<ProcessInfo, BackgroundError> {
        self.stop_inner(id, true)
    }

    /// A signal to read the list again.
    fn changed(&self, id: u32) {
        (self.changed)(ProcessEvent::Changed(ProcessChanged { id }));
    }

    /// The last `max_bytes` of a process's output, for the tab — without
    /// moving the model's place.
    pub fn tail(&self, id: u32, max_bytes: usize) -> Result<String, BackgroundError> {
        Ok(lock(&self.registry).entry(id)?.buffer.tail(max_bytes).to_string())
    }

    /// The ones the chat `chat` started, oldest first, with the last of what
    /// each wrote: the tab and Overview show the open chat's, not every
    /// chat's since launch — and its stored ones, from before a restart too.
    pub fn list_for(&self, chat: &str) -> Vec<ProcessView> {
        let live = lock(&self.registry).entries.iter().filter(|e| e.chat.as_deref() == Some(chat)).map(Entry::view).collect();
        runs::merge(self.log.processes(chat), live, |p| p.info.id, runs::process_cut_short)
    }

    /// The ones of `chat` still running, oldest first — the registry's alone:
    /// nothing stored runs.
    pub fn running_for(&self, chat: &str) -> Vec<ProcessInfo> {
        lock(&self.registry)
            .entries
            .iter()
            .filter(|e| e.info.running() && e.chat.as_deref() == Some(chat))
            .map(|e| e.info.clone())
            .collect()
    }

    /// The chat was deleted: what it left running is stopped, as nothing
    /// lists it any more. Not told — there is no conversation to tell.
    pub fn stop_chat(&self, chat: &str) {
        for info in self.running_for(chat) {
            let _ = self.stop_inner(info.id, false);
        }
    }

    /// What a turn of `chat`, working in `workspace`, starts through:
    /// recorded as that chat's and that folder's.
    pub fn for_chat(self: &Arc<Self>, chat: &str, workspace: &Path) -> ChatProcesses {
        ChatProcesses { processes: Arc::clone(self), chat: chat.to_string(), workspace: workspace.to_path_buf() }
    }

    /// The app is quitting. Nothing is reported: there is no conversation
    /// left that these belong to.
    pub fn stop_all(&self) {
        self.stop_where(|_| true);
    }

    /// Every process of `workspace`, kept for reading too — what a turn in it
    /// sees, oldest first. The Terminal tab's list without a chat.
    pub fn list_in(&self, workspace: &Path) -> Vec<ProcessView> {
        lock(&self.registry).entries.iter().filter(|e| e.workspace.as_deref() == Some(workspace)).map(Entry::view).collect()
    }

    /// `workspace` was closed (F-8 invariant 4): what runs in it stops, and
    /// nothing of another folder's. Not reported, as at quitting: its chats
    /// cannot run until the folder is open again.
    pub fn stop_workspace(&self, workspace: &Path) {
        self.stop_where(|entry| entry.workspace.as_deref() == Some(workspace));
    }

    fn stop_where(&self, which: impl Fn(&Entry) -> bool) {
        let mut stopped = Vec::new();
        {
            let mut registry = lock(&self.registry);
            for entry in registry.entries.iter_mut().filter(|entry| which(entry)) {
                if let Some(mut child) = entry.child.take() {
                    end(&mut child);
                    entry.info.state = ProcessState::Stopped;
                    stopped.push(entry.info.id);
                }
            }
        }
        for id in stopped {
            save(&self.registry, &self.log, id);
            self.changed(id);
        }
    }

    /// `by_user` — the Terminal tab's Stop: the chat that started it is told,
    /// as it is when a process ends on its own. Nobody else is: the model's
    /// own `stopProcess` is something it knows, and a closing folder's chats
    /// cannot run.
    fn stop_inner(&self, id: u32, by_user: bool) -> Result<ProcessInfo, BackgroundError> {
        let (info, stopped, ended) = {
            let mut registry = lock(&self.registry);
            let entry = registry.entry(id)?;
            let stopped = match entry.child.take() {
                Some(mut child) => {
                    end(&mut child);
                    entry.info.state = ProcessState::Stopped;
                    true
                }
                None => false,
            };
            // ponytail: the tail of a stopped process may miss what was still in its pipes; the file has it
            let ended = (stopped && by_user).then(|| tell(entry, Ended::StoppedByUser)).flatten();
            (entry.info.clone(), stopped, ended)
        };
        if stopped {
            save(&self.registry, &self.log, id);
            self.changed(id);
        }
        if let Some(ended) = ended {
            (self.changed)(ProcessEvent::Ended(ended));
        }
        Ok(info)
    }
}

/// Refused past [`MAX_RUNNING`] in one folder, naming what runs there: the
/// model can stop only its own folder's, so another's never takes its room.
fn room(registry: &Registry, workspace: Option<&Path>) -> Result<(), BackgroundError> {
    let running: Vec<String> = registry
        .entries
        .iter()
        .filter(|e| e.info.running() && e.workspace.as_deref() == workspace)
        .map(|e| e.info.describe())
        .collect();
    if running.len() >= MAX_RUNNING {
        return Err(BackgroundError::TooMany(running.join("; ")));
    }
    Ok(())
}

impl Processes {
    /// Enters a running child under the next number, with `backlog` unread
    /// and two streams still to drain, and starts watching it. The feeds are
    /// the streams' way in.
    fn register(
        &self,
        registry: &mut Registry,
        child: Child,
        command: &str,
        description: Option<&str>,
        shown_cwd: &str,
        backlog: &str,
        owner: Owner,
        file: Option<Stream>,
    ) -> (ProcessInfo, [Feed; 2]) {
        registry.next_id += 1;
        let id = registry.next_id;
        let info = ProcessInfo {
            id,
            command: command.to_string(),
            description: description.map(str::to_string),
            cwd: shown_cwd.to_string(),
            state: ProcessState::Running,
        };
        let mut buffer = OutputBuffer::default();
        buffer.push(backlog);
        let file = file.map(|mut file| {
            file.write(backlog);
            Arc::new(Mutex::new(file))
        });
        registry.entries.push(Entry { info: info.clone(), child: Some(child), buffer, streams: 2, file, chat: owner.chat.map(str::to_string), workspace: owner.workspace.map(Path::to_path_buf) });
        watch(&self.registry, &self.changed, &self.log, id);

        // Forget the oldest finished ones past the limit.
        let finished = registry.entries.iter().filter(|e| !e.info.running()).count();
        let mut excess = finished.saturating_sub(MAX_FINISHED);
        registry.entries.retain(|e| {
            let drop = excess > 0 && !e.info.running();
            if drop {
                excess -= 1;
            }
            !drop
        });
        (info, [feed(&self.registry, id), feed(&self.registry, id)])
    }
}

impl Drop for Processes {
    fn drop(&mut self) {
        self.stop_all();
    }
}

/// How an entry's process ended, when it ended on its own. A stop is the
/// caller's to name.
fn how_it_ended(state: ProcessState) -> Option<Ended> {
    match state {
        ProcessState::Exited { code } => Some(Ended::Exited(code)),
        ProcessState::Running | ProcessState::Stopped => None,
    }
}

/// What the chat that started an ended process is to be told; `None` for one
/// outside a chat, which has nobody to tell.
fn tell(entry: &Entry, how: Ended) -> Option<ProcessEnded> {
    let chat = entry.chat.clone()?;
    let output_file = entry.file.as_ref().map(|file| lock(file).path().to_path_buf());
    Some(ProcessEnded { chat, info: entry.info.clone(), ended: how, tail: entry.buffer.tail(TAIL_BYTES).to_string(), output_file })
}

fn end(child: &mut Child) {
    kill_tree(child);
    let _ = child.kill();
    let _ = child.wait();
}

impl Processes {
    /// The chat that started `id`, if it belongs to one.
    fn chat_of(&self, id: u32) -> Option<String> {
        lock(&self.registry).entries.iter().find(|e| e.info.id == id).and_then(|e| e.chat.clone())
    }

    fn start_in(&self, owner: Owner, shell: &Shell, command: &str, description: Option<&str>, cwd: &Path, shown_cwd: &str) -> Result<ProcessInfo, BackgroundError> {
        let mut registry = lock(&self.registry);
        room(&registry, owner.workspace)?;

        let mut process = shell_command(shell, command);
        process
            .current_dir(cwd)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        set_process_group(&mut process);
        crate::infra::process::login_path::apply(&mut process);
        let mut child = process.spawn().map_err(|e| BackgroundError::NotStarted(format!("{}: {e}", shell.program)))?;
        // Opened once it runs, so that a refused start leaves no file behind.
        let file = owner.chat.and_then(|_| command_output_store::open());

        let (stdout, stderr) = (child.stdout.take(), child.stderr.take());
        let (info, [out, err]) = self.register(&mut registry, child, command, description, shown_cwd, "", owner, file);
        // Under the lock still: a reader's first chunk waits for the entry.
        read_into(stdout, out);
        read_into(stderr, err);
        drop(registry);
        save(&self.registry, &self.log, info.id);
        self.changed(info.id);
        Ok(info)
    }

    fn adopt_in(
        &self,
        owner: Owner,
        mut child: Child,
        command: &str,
        description: Option<&str>,
        shown_cwd: &str,
        backlog: &str,
    ) -> Result<(ProcessInfo, [Feed; 2]), BackgroundError> {
        let mut registry = lock(&self.registry);
        if let Err(full) = room(&registry, owner.workspace) {
            end(&mut child);
            return Err(full);
        }
        // Opened once it is taken over, so that a refused one leaves no file behind.
        let file = owner.chat.and_then(|_| command_output_store::open());
        let adopted = self.register(&mut registry, child, command, description, shown_cwd, backlog, owner, file);
        drop(registry);
        save(&self.registry, &self.log, adopted.0.id);
        self.changed(adopted.0.id);
        Ok(adopted)
    }
}

impl BackgroundProcesses for Processes {
    fn start(&self, shell: &Shell, command: &str, description: Option<&str>, cwd: &Path, shown_cwd: &str) -> Result<ProcessInfo, BackgroundError> {
        self.start_in(NOBODY, shell, command, description, cwd, shown_cwd)
    }

    fn adopt(&self, child: Child, command: &str, description: Option<&str>, shown_cwd: &str, backlog: &str) -> Result<(ProcessInfo, [Feed; 2]), BackgroundError> {
        self.adopt_in(NOBODY, child, command, description, shown_cwd, backlog)
    }

    fn read(&self, id: u32) -> Result<ProcessOutput, BackgroundError> {
        let mut registry = lock(&self.registry);
        let entry = registry.entry(id)?;
        let (unread, missed) = entry.buffer.take_unread();
        let (output, truncated) = truncate_output(&unread, MAX_OUTPUT_CHARS);
        Ok(ProcessOutput { process: entry.info.clone(), output, missed, truncated })
    }

    fn stop(&self, id: u32) -> Result<ProcessInfo, BackgroundError> {
        self.stop_inner(id, false)
    }

    fn list(&self) -> Vec<ProcessInfo> {
        lock(&self.registry).entries.iter().map(|e| e.info.clone()).collect()
    }
}

/// One chat's way into the processes: what it starts is that chat's, for
/// the tab to list, and its folder's. The model sees and stops every one of
/// its folder — a server one chat started is there for the next — and none
/// of another folder's (F-8.3). An end is told to the chat that started it,
/// which wakes it; another's wakes that chat, where its card opens a process
/// the tab lists.
pub struct ChatProcesses {
    processes: Arc<Processes>,
    chat: String,
    workspace: PathBuf,
}

impl ChatProcesses {
    fn owner(&self) -> Owner<'_> {
        Owner { chat: Some(&self.chat), workspace: Some(&self.workspace) }
    }
}

impl BackgroundProcesses for ChatProcesses {
    fn start(&self, shell: &Shell, command: &str, description: Option<&str>, cwd: &Path, shown_cwd: &str) -> Result<ProcessInfo, BackgroundError> {
        self.processes.start_in(self.owner(), shell, command, description, cwd, shown_cwd)
    }

    fn adopt(&self, child: Child, command: &str, description: Option<&str>, shown_cwd: &str, backlog: &str) -> Result<(ProcessInfo, [Feed; 2]), BackgroundError> {
        self.processes.adopt_in(self.owner(), child, command, description, shown_cwd, backlog)
    }

    fn read(&self, id: u32) -> Result<ProcessOutput, BackgroundError> {
        lock(&self.processes.registry).entry_in(&self.workspace, id)?;
        let output = self.processes.read(id)?;
        // The model's own read of an end it can see: it knows, and a turn
        // that said so would tell it twice.
        if !output.process.running() {
            if let Some(chat) = self.processes.chat_of(id) {
                (self.processes.changed)(ProcessEvent::Read(ProcessRead { chat, id }));
            }
        }
        Ok(output)
    }

    fn stop(&self, id: u32) -> Result<ProcessInfo, BackgroundError> {
        lock(&self.processes.registry).entry_in(&self.workspace, id)?;
        self.processes.stop(id)
    }

    fn list(&self) -> Vec<ProcessInfo> {
        self.processes.list_in(&self.workspace).into_iter().map(|view| view.info).collect()
    }
}

/// Where one stream of process `id` goes: into its buffer, and its close
/// counted. Signalling is `watch`'s, on its tick. A process already
/// forgotten takes nothing.
fn feed(registry: &Arc<Mutex<Registry>>, id: u32) -> Feed {
    let registry = Arc::clone(registry);
    Box::new(move |text| {
        let file = {
            let mut registry = lock(&registry);
            let Ok(entry) = registry.entry(id) else { return };
            match text {
                Some(text) => entry.buffer.push(text),
                None => entry.streams -= 1,
            }
            entry.file.clone()
        };
        // Outside the registry's lock: a disk is slower than a buffer.
        if let (Some(text), Some(file)) = (text, file) {
            lock(&file).write(text);
        }
    })
}

/// Decoded like `process_runner`'s reader: a character split between two
/// reads arrives whole. No pipe is a stream already closed — on its thread
/// even then: `start` calls this holding the registry.
fn read_into(mut pipe: Option<impl Read + Send + 'static>, mut feed: Feed) {
    thread::spawn(move || {
        let mut chunk = [0u8; 8192];
        let mut decoder = Utf8Decoder::default();
        let mut deliver = |text: String| {
            if !text.is_empty() {
                feed(Some(&text));
            }
        };
        while let Some(pipe) = pipe.as_mut() {
            match pipe.read(&mut chunk) {
                Ok(0) | Err(_) => break,
                Ok(n) => deliver(decoder.decode(&chunk[..n])),
            }
        }
        deliver(decoder.finish());
        feed(None);
    });
}

/// Each tick: has it exited, and has it written anything since the last one.
/// Either is one signal. After the exit it keeps ticking until the pipes are
/// drained, so the last of the output is signalled too. A stop ends it
/// without a signal — the stop sends its own. The exit is saved to the log,
/// and again once drained, with the last of the output; then the chat that
/// started it is told — once the pipes are drained, or [`DRAIN_GRACE`] after
/// the exit, whichever comes first.
fn watch(registry: &Arc<Mutex<Registry>>, changed: &ProcessEventSink, log: &Arc<dyn RunLog>, id: u32) {
    let registry = Arc::clone(registry);
    let changed = Arc::clone(changed);
    let log = Arc::clone(log);
    let mut seen = 0;
    let mut exited_at: Option<Instant> = None;
    thread::spawn(move || loop {
        thread::sleep(POLL);
        let (signal, exited, done) = {
            let mut registry = lock(&registry);
            let Ok(entry) = registry.entry(id) else { return };
            if entry.info.state == ProcessState::Stopped {
                return;
            }
            let written = entry.buffer.written();
            let wrote = written != seen;
            seen = written;
            let mut exited = false;
            if let Some(child) = entry.child.as_mut() {
                match child.try_wait() {
                    Ok(None) => {}
                    Ok(Some(status)) => {
                        kill_tree(child);
                        entry.child = None;
                        entry.info.state = ProcessState::Exited { code: status.code() };
                        exited = true;
                    }
                    Err(_) => {
                        entry.child = None;
                        entry.info.state = ProcessState::Exited { code: None };
                        exited = true;
                    }
                }
            }
            (wrote || exited, exited, entry.child.is_none() && entry.streams == 0)
        };
        if exited || done {
            save(&registry, &log, id);
        }
        if exited {
            exited_at = Some(Instant::now());
        }
        if signal {
            (changed)(ProcessEvent::Changed(ProcessChanged { id }));
        }
        let overdue = exited_at.is_some_and(|at| at.elapsed() >= DRAIN_GRACE);
        if done || overdue {
            // Over, or over and its pipes held open by what it left behind.
            // One outside a chat has nobody to tell.
            let ended = {
                let mut registry = lock(&registry);
                registry.entry(id).ok().and_then(|entry| how_it_ended(entry.info.state).and_then(|how| tell(entry, how)))
            };
            if let Some(ended) = ended {
                (changed)(ProcessEvent::Ended(ended));
            }
            return;
        }
    });
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::testing::{temp_dir, with_app_dir};
    use std::time::Instant;

    fn start(processes: &Processes, command: &str) -> ProcessInfo {
        processes.start(&Shell::default(), command, None, &temp_dir("bg"), ".").expect("starts")
    }

    fn until(what: &str, mut done: impl FnMut() -> bool) {
        let deadline = Instant::now() + Duration::from_secs(10);
        while !done() {
            assert!(Instant::now() < deadline, "timed out waiting for {what}");
            thread::sleep(Duration::from_millis(20));
        }
    }

    /// The tab shows the open chat's; the model, every one of its folder.
    #[test]
    fn what_a_chat_starts_is_listed_for_that_chat_only() {
        let (processes, ended) = ending();
        let dir = temp_dir("bg-chat");
        let (mine, theirs) = (processes.for_chat("a", &dir), processes.for_chat("b", &dir));
        mine.start(&Shell::default(), "printf hi; sleep 30", None, &dir, ".").unwrap();
        theirs.start(&Shell::default(), "sleep 30", None, &dir, ".").unwrap();
        start(&processes, "sleep 30");
        let child = std::process::Command::new("sleep").arg("30").spawn().unwrap();
        let _feeds = mine.adopt(child, "sleep 30", None, ".", "so far").unwrap();
        let ids = |chat| processes.list_for(chat).iter().map(|p| p.info.id).collect::<Vec<_>>();
        assert_eq!((ids("a"), ids("b"), ids("c")), (vec![1, 4], vec![2], vec![]));

        assert_eq!(mine.list().iter().map(|p| p.id).collect::<Vec<_>>(), [1, 2, 4], "the folder's, not #3 started outside it");
        assert_eq!(mine.read(4).unwrap().output, "so far");
        processes.stop_by_user(1).unwrap();
        processes.stop_by_user(2).unwrap();
        // Each end names the chat that started the process: that is the chat
        // that is woken, and no other.
        let ends = |chat: &str| ended.lock().unwrap().iter().filter(|e| e.chat == chat).map(|e| (e.info.id, e.ended)).collect::<Vec<_>>();
        assert_eq!((ends("a"), ends("b")), (vec![(1, Ended::StoppedByUser)], vec![(2, Ended::StoppedByUser)]));
        // The model's own stop: it knows, so nothing is told.
        assert_eq!(mine.stop(4).unwrap().state, ProcessState::Stopped);
        assert_eq!(ends("a").len(), 1);
        processes.stop_all();
    }

    /// F-8.3: a turn in B neither sees, reads nor stops A's process — by id
    /// it is no such process — and A's running ones take none of B's room;
    /// closing A stops A's alone.
    #[test]
    fn a_folder_sees_and_stops_only_its_own() {
        let processes = Arc::new(Processes::default());
        let (a, b) = (temp_dir("bg-folder-a"), temp_dir("bg-folder-b"));
        let (in_a, in_b) = (processes.for_chat("ca", &a), processes.for_chat("cb", &b));
        let theirs = in_a.start(&Shell::default(), "sleep 30", None, &a, ".").unwrap();

        assert_eq!(in_b.stop(theirs.id), Err(BackgroundError::NotFound(theirs.id)));
        assert_eq!(in_b.read(theirs.id), Err(BackgroundError::NotFound(theirs.id)));
        assert!(in_b.list().is_empty());
        assert!(processes.list_in(&a)[0].info.running(), "A's still runs");

        for _ in 1..MAX_RUNNING {
            in_a.start(&Shell::default(), "sleep 30", None, &a, ".").unwrap();
        }
        assert!(matches!(in_a.start(&Shell::default(), "sleep 30", None, &a, "."), Err(BackgroundError::TooMany(_))));
        let mine = in_b.start(&Shell::default(), "sleep 30", None, &b, ".").expect("A's full room is not B's");

        // A `runCommand` moved to the background at its timeout is the folder's too.
        let late = std::process::Command::new("sleep").arg("30").spawn().unwrap();
        processes.stop_by_user(theirs.id).unwrap();
        let (adopted, _feeds) = in_a.adopt(late, "sleep 30", None, ".", "").unwrap();
        assert!(in_a.list().iter().any(|p| p.id == adopted.id));

        processes.stop_workspace(&a);
        assert!(processes.list_in(&a).iter().all(|p| p.info.state == ProcessState::Stopped));
        assert!(in_b.read(mine.id).unwrap().process.running(), "B's untouched");
        processes.stop_all();
    }

    /// Saved as each starts and ends, with the last of its output; listed
    /// back after a restart, and numbered on.
    #[test]
    fn a_chats_processes_are_saved_and_listed_back_after_a_restart() {
        use crate::domain::chat::runs::{MemoryLog, RunLog};
        let log = Arc::new(MemoryLog::default());
        let dir = temp_dir("bg-log");
        let states = |chat| log.processes(chat).iter().map(|p| (p.info.id, p.info.state)).collect::<Vec<_>>();
        {
            let before = Arc::new(Processes::with_log(Arc::new(|_| {}), log.clone()));
            let chat = before.for_chat("a", &dir);
            chat.start(&Shell::default(), "echo built; exit 2", None, &dir, ".").unwrap();
            let serving = chat.start(&Shell::default(), "echo serving; sleep 30", None, &dir, ".").unwrap();
            assert_eq!(states("a"), [(1, ProcessState::Running), (2, ProcessState::Running)], "saved as they start");
            start(&before, "sleep 30");
            chat.start(&Shell::default(), "sleep 30", None, &dir, ".").unwrap();
            until("the exit, saved drained", || log.processes("a")[0].tail.contains("built") && !log.processes("a")[0].info.running());
            until("the output", || before.tail(serving.id, 100).unwrap().contains("serving"));
            before.stop_by_user(serving.id).unwrap();
            assert_eq!(log.processes("a")[1].tail, "serving\n");
        }
        // The quit stopped the last one, and saved it so.
        assert_eq!(
            states("a"),
            [(1, ProcessState::Exited { code: Some(2) }), (2, ProcessState::Stopped), (4, ProcessState::Stopped)],
            "the one outside a chat is not saved"
        );

        let ended: Arc<Mutex<Vec<ProcessEnded>>> = Arc::new(Mutex::new(Vec::new()));
        let heard = Arc::clone(&ended);
        let after = Arc::new(Processes::with_log(
            Arc::new(move |event| {
                if let ProcessEvent::Ended(ended) = event {
                    heard.lock().unwrap().push(ended);
                }
            }),
            log.clone(),
        ));
        let next = after.for_chat("a", &dir).start(&Shell::default(), "sleep 30", None, &dir, ".").unwrap();
        after.for_chat("b", &dir).start(&Shell::default(), "sleep 30", None, &dir, ".").unwrap();
        assert_eq!(next.id, 5, "numbered on from the log");
        let listed = after.list_for("a");
        assert_eq!(listed.iter().map(|p| p.info.id).collect::<Vec<_>>(), [1, 2, 4, 5]);
        assert_eq!(listed[0].tail, "built\n");
        assert_eq!(after.running_for("a").iter().map(|p| p.id).collect::<Vec<_>>(), [5]);

        // The chat deleted: what it left running stops, untold.
        after.stop_chat("a");
        assert!(after.running_for("a").is_empty());
        assert_eq!(after.running_for("b").len(), 1);
        assert_eq!(states("a").last(), Some(&(5, ProcessState::Stopped)));
        assert!(ended.lock().unwrap().iter().all(|e| e.info.id != 5), "a chat that cannot run has nobody to tell");
        after.stop_all();
    }

    #[test]
    fn a_process_outlives_its_start_and_is_read_in_pieces() {
        let processes = Processes::default();
        let info = start(&processes, "echo ready; echo oops >&2; sleep 30");
        assert_eq!(info.state, ProcessState::Running);
        let mut seen = String::new();
        until("both streams", || {
            seen.push_str(&processes.read(info.id).unwrap().output);
            seen.contains("ready") && seen.contains("oops")
        });
        assert_eq!(processes.read(info.id).unwrap().output, "", "nothing new");
        assert!(processes.list()[0].running());
    }

    /// See `process_runner`'s test of the same name.
    #[test]
    fn cyrillic_output_longer_than_a_read_arrives_whole() {
        let processes = Processes::default();
        let letters = "д".repeat(10_000);
        let info = start(&processes, &format!("printf 'x{letters}\\320'"));
        let mut seen = String::new();
        until("the exit", || {
            seen.push_str(&processes.read(info.id).unwrap().output);
            !processes.list()[0].running()
        });
        seen.push_str(&processes.read(info.id).unwrap().output);
        assert_eq!(seen, format!("x{letters}\u{FFFD}"));
    }

    #[test]
    fn an_exit_is_told_once_with_how_it_ended() {
        with_app_dir("bg-told", || {
            let (processes, ended) = ending();
            let dir = temp_dir("bg-told");
            let info = processes.for_chat("c", &dir).start(&Shell::default(), "echo boom; exit 3", None, &dir, ".").unwrap();
            until("the exit, told", || ended.lock().unwrap().len() == 1);
            assert_eq!(processes.list()[0].state, ProcessState::Exited { code: Some(3) });
            let told = ended.lock().unwrap();
            assert_eq!((told[0].chat.as_str(), told[0].info.id, told[0].ended), ("c", info.id, Ended::Exited(Some(3))));
            assert_eq!(told[0].tail, "boom\n", "the last of what it wrote goes with the end");
            let path = told[0].output_file.clone().expect("and where the whole of it is");
            drop(told);
            assert_eq!(std::fs::read_to_string(&path).unwrap(), "boom\n", "the whole of it, as it was written");
            thread::sleep(POLL * 3);
            assert_eq!(ended.lock().unwrap().len(), 1, "once");
            assert_eq!(processes.read(info.id).unwrap().process.state, ProcessState::Exited { code: Some(3) });
        });
    }

    /// A command moved to the background at its timeout keeps what it wrote
    /// before the move — in its buffer and in its file.
    #[test]
    fn the_whole_of_a_moved_command_is_in_its_file_too() {
        with_app_dir("bg-adopt-file", || {
            let (processes, ended) = ending();
            let dir = temp_dir("bg-adopt-file");
            let child = std::process::Command::new("sleep").arg("300").spawn().unwrap();
            let (adopted, _feeds) = processes.for_chat("c", &dir).adopt(child, "sleep 300", None, ".", "before the move\n").unwrap();
            let file = {
                let mut registry = lock(&processes.registry);
                registry.entry(adopted.id).unwrap().file.clone().expect("a chat's process has a file")
            };
            assert_eq!(std::fs::read_to_string(lock(&file).path()).unwrap(), "before the move\n");
            assert_eq!(processes.read(adopted.id).unwrap().output, "before the move\n", "and in its buffer");
            processes.stop_all();
            assert!(ended.lock().unwrap().is_empty(), "a stop at quitting tells nobody");
        });
    }

    /// A process that belongs to no chat has nobody to tell — its end is not
    /// somebody's turn.
    #[test]
    fn a_process_outside_a_chat_ends_untold() {
        let (processes, ended) = ending();
        start(&processes, "exit 0");
        until("the exit", || !processes.list()[0].running());
        thread::sleep(POLL * 3);
        assert!(ended.lock().unwrap().is_empty());
    }

    /// A child that left a process of its own outside its group (`setsid`) is
    /// gone while its pipes stay open: the end is told anyway, and not left to
    /// wait for however long that one runs. Two pipes nobody closes are the
    /// same wait.
    #[test]
    fn an_end_is_told_even_while_the_pipes_stay_open() {
        with_app_dir("bg-grace", || {
            let (processes, ended) = ending();
            let dir = temp_dir("bg-grace");
            let child = std::process::Command::new("true").spawn().unwrap();
            let (_adopted, feeds) = processes.for_chat("c", &dir).adopt(child, "true", None, ".", "").unwrap();
            let started = Instant::now();
            until("the end, despite the pipes", || !ended.lock().unwrap().is_empty());
            assert!(started.elapsed() >= DRAIN_GRACE, "the pipes were waited for, then the end told anyway");
            assert_eq!(ended.lock().unwrap()[0].ended, Ended::Exited(Some(0)));
            drop(feeds);
            processes.stop_all();
        });
    }

    /// The model's own read of an end is what the wake must not repeat: a
    /// read of a process still running says nothing.
    #[test]
    fn a_read_of_an_ended_process_says_the_model_knows() {
        let heard = Arc::new(Mutex::new(Vec::new()));
        let sink = Arc::clone(&heard);
        let processes = Arc::new(Processes::new(Arc::new(move |event| sink.lock().unwrap().push(event))));
        let dir = temp_dir("bg-read");
        let chat = processes.for_chat("c", &dir);
        let ended = chat.start(&Shell::default(), "sleep 0.2", None, &dir, ".").unwrap();
        let running = chat.start(&Shell::default(), "sleep 30", None, &dir, ".").unwrap();
        until("the end", || heard.lock().unwrap().iter().any(|event| matches!(event, ProcessEvent::Ended(_))));

        chat.read(ended.id).unwrap();
        assert!(
            heard.lock().unwrap().iter().any(|event| matches!(event, ProcessEvent::Read(read) if read.id == ended.id && read.chat == "c")),
            "a read of the end is the model knowing"
        );
        let before = heard.lock().unwrap().len();
        chat.read(running.id).unwrap();
        assert!(
            heard.lock().unwrap()[before..].iter().all(|event| !matches!(event, ProcessEvent::Read(_))),
            "a process still running has no end to know"
        );
        processes.stop_all();
    }

    /// The model stopped it and knows; the user stopped it and the chat is
    /// woken with a turn that says so.
    #[test]
    fn a_stop_ends_the_whole_tree_and_only_the_users_is_told() {
        let (processes, ended) = ending();
        let dir = temp_dir("bg-tree");
        let pid_file = dir.join("child.pid");
        let chat = processes.for_chat("c", &dir);
        let own = chat
            .start(&Shell::default(), &format!("sleep 300 & echo $! > {}; wait", pid_file.display()), None, &dir, ".")
            .unwrap();
        until("the child", || pid_file.exists() && !std::fs::read_to_string(&pid_file).unwrap().trim().is_empty());
        let pid: i32 = std::fs::read_to_string(&pid_file).unwrap().trim().parse().unwrap();

        assert_eq!(processes.stop(own.id).unwrap().state, ProcessState::Stopped);
        until("the grandchild to die", || unsafe { libc::kill(pid, 0) } != 0);
        assert!(ended.lock().unwrap().is_empty(), "the model asked for it");
        assert_eq!(processes.stop(own.id).unwrap().state, ProcessState::Stopped, "stopping again says how it ended");

        let theirs = chat.start(&Shell::default(), "sleep 30", None, &dir, ".").unwrap();
        processes.stop_by_user(theirs.id).unwrap();
        assert_eq!(ended.lock().unwrap().iter().map(|e| (e.info.id, e.ended)).collect::<Vec<_>>(), [(theirs.id, Ended::StoppedByUser)]);
    }

    #[test]
    fn only_so_many_run_at_once() {
        let processes = Processes::default();
        for _ in 0..MAX_RUNNING {
            start(&processes, "sleep 30");
        }
        let refused = processes.start(&Shell::default(), "sleep 30", None, &temp_dir("bg-full"), ".").unwrap_err();
        assert!(matches!(&refused, BackgroundError::TooMany(list) if list.contains("#1 `sleep 30` is running")), "{refused}");
        processes.stop(1).unwrap();
        start(&processes, "sleep 30");
    }

    /// The oldest finished one goes — never one still running, however old.
    #[test]
    fn finished_ones_are_forgotten_past_the_limit() {
        let processes = Processes::default();
        start(&processes, "sleep 30");
        for _ in 0..=MAX_FINISHED {
            let info = start(&processes, "true");
            processes.stop(info.id).unwrap();
        }
        start(&processes, "sleep 30");
        let ids: Vec<u32> = processes.list().iter().map(|p| p.id).collect();
        assert_eq!(ids.len(), MAX_FINISHED + 2);
        assert_eq!(&ids[..2], [1, 3], "the oldest finished one went, the running one stayed");
        assert_eq!(processes.read(2), Err(BackgroundError::NotFound(2)));
    }

    /// A read carries at most what a tool result may: a chatty server's
    /// backlog is cut in the middle, and the result says so.
    #[test]
    fn a_long_backlog_is_cut_for_the_model() {
        let processes = Processes::default();
        let info = start(&processes, "seq 1 20000; echo done; sleep 30");
        until("the backlog", || processes.tail(info.id, 10).unwrap().contains("done"));
        let read = processes.read(info.id).unwrap();
        assert!(read.truncated);
        assert!(read.output.chars().count() <= MAX_OUTPUT_CHARS + 200, "{}", read.output.len());
        assert!(read.output.starts_with("1\n") && read.output.trim_end().ends_with("done"), "{}", &read.output[read.output.len() - 40..]);
    }

    #[test]
    fn stopping_everything_is_not_told() {
        let (processes, ended) = ending();
        let dir = temp_dir("bg-quit");
        processes.for_chat("c", &dir).start(&Shell::default(), "sleep 30", None, &dir, ".").unwrap();
        processes.stop_all();
        assert_eq!(processes.list()[0].state, ProcessState::Stopped);
        assert!(ended.lock().unwrap().is_empty());
    }

    #[test]
    fn the_tab_reads_the_tail_without_moving_the_models_place() {
        let processes = Processes::default();
        let info = start(&processes, "echo ready; sleep 30");
        until("output", || processes.tail(info.id, 100).unwrap().contains("ready"));
        assert_eq!(processes.tail(info.id, 3).unwrap(), "dy\n");
        assert!(processes.read(info.id).unwrap().output.contains("ready"));
    }

    /// A `Processes` whose signals land in the returned list.
    fn watched() -> (Processes, Arc<Mutex<Vec<u32>>>) {
        let heard = Arc::new(Mutex::new(Vec::new()));
        let sink = Arc::clone(&heard);
        (
            Processes::new(Arc::new(move |event: ProcessEvent| {
                if let ProcessEvent::Changed(changed) = event {
                    sink.lock().unwrap().push(changed.id);
                }
            })),
            heard,
        )
    }

    /// A `Processes` whose ends land in the returned list.
    fn ending() -> (Arc<Processes>, Arc<Mutex<Vec<ProcessEnded>>>) {
        let heard = Arc::new(Mutex::new(Vec::new()));
        let sink = Arc::clone(&heard);
        (
            Arc::new(Processes::new(Arc::new(move |event: ProcessEvent| {
                if let ProcessEvent::Ended(ended) = event {
                    sink.lock().unwrap().push(ended);
                }
            }))),
            heard,
        )
    }

    #[test]
    fn output_after_the_exit_is_signalled_until_the_pipes_are_drained() {
        // An exited process whose stdout is still being read.
        let registry = Arc::new(Mutex::new(Registry::default()));
        lock(&registry).entries.push(Entry {
            info: ProcessInfo { id: 1, command: "x".into(), description: None, cwd: ".".into(), state: ProcessState::Exited { code: Some(0) } },
            child: None,
            buffer: OutputBuffer::default(),
            streams: 1,
            file: None,
            chat: None,
            workspace: None,
        });
        let heard = Arc::new(Mutex::new(0));
        let count = Arc::clone(&heard);
        watch(&registry, &(Arc::new(move |_| *count.lock().unwrap() += 1) as ProcessEventSink), &(Arc::new(NoLog) as Arc<dyn RunLog>), 1);

        thread::sleep(POLL * 2);
        assert_eq!(*heard.lock().unwrap(), 0, "nothing new, nothing said");
        lock(&registry).entry(1).unwrap().buffer.push("late\n");
        until("the late output", || *heard.lock().unwrap() == 1);

        {
            let mut registry = lock(&registry);
            let entry = registry.entry(1).unwrap();
            entry.buffer.push("last\n");
            entry.streams = 0;
        }
        until("the last of it", || *heard.lock().unwrap() == 2);
        lock(&registry).entry(1).unwrap().buffer.push("after the watch\n");
        thread::sleep(POLL * 3);
        assert_eq!(*heard.lock().unwrap(), 2, "drained, the watch is over");
    }

    #[test]
    fn a_silent_exit_is_signalled_and_ends_the_watch() {
        let (processes, heard) = watched();
        let info = start(&processes, "sleep 0.2");
        until("the exit's signal", || heard.lock().unwrap().len() == 2);
        until("the exit", || !processes.list()[0].running());
        // Drained and exited, nobody watches it any more: new text is not news.
        thread::sleep(POLL * 3);
        lock(&processes.registry).entry(info.id).unwrap().buffer.push("x");
        thread::sleep(POLL * 3);
        assert_eq!(heard.lock().unwrap().len(), 2);
    }

    #[test]
    fn a_start_output_and_exit_are_each_signalled() {
        let (processes, heard) = watched();
        let first = start(&processes, "sleep 0.3; echo done");
        assert_eq!(*heard.lock().unwrap(), [first.id], "the start, at once");
        until("the exit", || !processes.list()[0].running());
        until("the output and the exit", || heard.lock().unwrap().len() >= 2);
        assert!(heard.lock().unwrap().iter().all(|&id| id == first.id));
    }

    #[test]
    fn a_chatty_process_is_signalled_per_tick_not_per_line() {
        let (processes, heard) = watched();
        start(&processes, "i=0; while [ $i -lt 20000 ]; do echo line $i; i=$((i+1)); done; sleep 30");
        until("all the output", || processes.tail(1, 64).map(|t| t.contains("19999")).unwrap_or(false));
        thread::sleep(POLL * 3);
        let signals = heard.lock().unwrap().len();
        // One for the start, then at most one a tick while it wrote.
        assert!(signals < 60, "{signals} signals for 20000 lines");
        thread::sleep(POLL * 3);
        assert_eq!(heard.lock().unwrap().len(), signals, "and none once it is quiet");
    }

    #[test]
    fn a_stop_is_signalled_once_and_a_second_stop_not_at_all() {
        let (processes, heard) = watched();
        let info = start(&processes, "sleep 30");
        processes.stop(info.id).unwrap();
        processes.stop(info.id).unwrap();
        thread::sleep(POLL * 3);
        assert_eq!(*heard.lock().unwrap(), [info.id, info.id], "the start and the one stop");
    }

    #[test]
    fn stopping_everything_signals_each_that_ran() {
        let (processes, heard) = watched();
        let a = start(&processes, "sleep 30");
        let b = start(&processes, "sleep 30");
        heard.lock().unwrap().clear();
        processes.stop_all();
        thread::sleep(POLL * 3);
        assert_eq!(*heard.lock().unwrap(), [a.id, b.id]);
    }
}

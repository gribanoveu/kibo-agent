//! The MCP servers the app keeps running.
//!
//! Started for the first Agent or Analyst turn that needs them and kept between turns —
//! a server's start can be a package download. An entry that changes, or is
//! switched off, stops its server. Each open folder has servers of its own,
//! started in it (F-8.4): a turn in one folder neither stops nor uses another's,
//! and closing a folder stops its servers and no others.
//!
//! **Failure**: a server that
//! stops in the middle of a turn fails the call it was on — never retried,
//! the server may have done the thing — and is started again, once per turn,
//! before the next call to it. The tool list the model was given stays as it
//! was for the rest of the turn.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::Value;

use crate::domain::agents::mcp::{
    items, prompt_arguments, ConnectedServer, McpAnswer, McpCallResult, McpChanged, McpClient, McpConfig, McpError,
    McpEventSink, McpPrompt, McpQuestion, McpServerConfig, McpServerState, McpTool, McpToolInfo, McpTools,
};
use crate::sync::lock;

/// How often a turn looks whether a server someone else is starting is up.
const STARTING_POLL: Duration = Duration::from_millis(50);

/// Starts one server in a folder and completes its handshake — the stdio
/// process in the app, a scripted client in tests.
pub type Start =
    Arc<dyn Fn(&McpServerConfig, &Path, &dyn Fn() -> bool) -> Result<Arc<dyn McpClient>, McpError> + Send + Sync>;

pub struct McpServers {
    start: Start,
    /// By the folder the servers run in.
    pools: Mutex<BTreeMap<PathBuf, Pool>>,
    /// Told whenever what `state` reports may have changed.
    changed: McpEventSink,
}

#[derive(Default)]
struct Pool {
    slots: BTreeMap<String, Slot>,
}

struct Slot {
    config: McpServerConfig,
    state: SlotState,
}

enum SlotState {
    Starting,
    Running { server: Arc<Supervised>, tools: Vec<McpTool>, prompts: Vec<McpPrompt> },
    Failed(String),
}

impl McpServers {
    pub fn new(start: Start, changed: McpEventSink) -> Self {
        Self { start, pools: Mutex::default(), changed }
    }

    fn report(&self) {
        (self.changed)(McpChanged);
    }

    /// Brings the running servers in line with `config` and returns their
    /// tools for one turn in `cwd`.
    ///
    /// New servers start side by side, and with the pool unlocked: the tab
    /// asks for their state while they start, and a first `npx` run can take
    /// its whole timeout. One that fails to start gives no tools; one stopped
    /// by the user's Stop is simply tried again next turn.
    pub fn for_turn(&self, config: &McpConfig, cwd: &Path, cancelled: &(dyn Fn() -> bool + Sync)) -> McpTools {
        let (missing, moved) = {
            let mut pools = lock(&self.pools);
            let pool = pools.entry(cwd.to_path_buf()).or_default();
            let before = pool.slots.len();
            let wanted = runnable(config);
            pool.slots.retain(|name, slot| keep(slot, wanted.get(name)));
            let gone = pool.slots.len() != before;
            let missing: Vec<_> = wanted.into_iter().filter(|(name, _)| !pool.slots.contains_key(name)).collect();
            for (name, config) in &missing {
                pool.slots.insert(name.clone(), Slot { config: config.clone(), state: SlotState::Starting });
            }
            let moved = gone || !missing.is_empty();
            (missing, moved)
        };
        if moved {
            self.report();
        }

        let started: Vec<(String, Option<SlotState>)> = std::thread::scope(|scope| {
            let handles: Vec<_> = missing
                .into_iter()
                .map(|(name, config)| {
                    scope.spawn(move || {
                        let state = self.start_one(&config, cwd, cancelled);
                        (name, state)
                    })
                })
                .collect();
            handles.into_iter().filter_map(|handle| handle.join().ok()).collect()
        });

        if !started.is_empty() {
            let mut pools = lock(&self.pools);
            // Switched off or edited while it started, or its folder closed:
            // the slot is gone, and the server just started is dropped —
            // which stops it, and waits for its process, so after the lock.
            let mut orphans = Vec::new();
            for (name, state) in started {
                let slot = pools.get_mut(cwd).and_then(|pool| pool.slots.get_mut(&name));
                match (slot, state) {
                    (Some(slot), Some(state)) => slot.state = state,
                    (Some(_), None) => orphans.extend(pools.get_mut(cwd).and_then(|pool| pool.slots.remove(&name)).map(|slot| slot.state)),
                    (None, state) => orphans.extend(state),
                }
            }
            drop(pools);
            drop(orphans);
            self.report();
        }

        // A server someone else is starting — the `/` menu, the tab, another
        // turn — is waited for: skipped, this turn would run without its
        // tools. Its start is bounded by the server's own timeout.
        // ponytail: polled, not signalled — a Condvar on the pool if the
        // 50 ms ever shows.
        while !cancelled()
            && lock(&self.pools)
                .get(cwd)
                .is_some_and(|pool| pool.slots.values().any(|slot| matches!(slot.state, SlotState::Starting)))
        {
            std::thread::sleep(STARTING_POLL);
        }

        self.refresh_stale(cwd);

        let pools = lock(&self.pools);
        let Some(pool) = pools.get(cwd) else { return McpTools::default() };
        for slot in pool.slots.values() {
            if let SlotState::Running { server, .. } = &slot.state {
                server.restarted.store(false, Ordering::SeqCst);
            }
        }
        connected(pool)
    }

    /// Reads again the tool list of every running server whose list may no
    /// longer be its own — it said so, its time ran out, or it was started
    /// anew last turn. Here, between turns, and nowhere else: within a turn
    /// the model keeps the list it was given. A server that does not answer
    /// keeps the list it had, and the turn finds out when it calls.
    ///
    /// With the pool unlocked, like a start: a reading can take the server's
    /// whole timeout.
    fn refresh_stale(&self, cwd: &Path) {
        let stale: Vec<(String, Arc<Supervised>)> = {
            let pools = lock(&self.pools);
            let Some(pool) = pools.get(cwd) else { return };
            pool.slots
                .iter()
                .filter_map(|(name, slot)| match &slot.state {
                    SlotState::Running { server, .. } if server.tools_stale() => Some((name.clone(), Arc::clone(server))),
                    _ => None,
                })
                .collect()
        };
        let any = !stale.is_empty();
        for (name, stale) in stale {
            let Ok(listed) = stale.list_tools() else { continue };
            let offered = stale.list_prompts();
            let mut pools = lock(&self.pools);
            // Switched off or edited meanwhile: the slot is gone or another's.
            let slot = pools.get_mut(cwd).and_then(|pool| pool.slots.get_mut(&name));
            if let Some(SlotState::Running { server, tools, prompts }) = slot.map(|slot| &mut slot.state) {
                if Arc::ptr_eq(server, &stale) {
                    *tools = listed;
                    if let Ok(offered) = offered {
                        *prompts = offered;
                    }
                }
            }
        }
        if any {
            self.report();
        }
    }

    /// The tools of the servers already running for `cwd` — what the next
    /// turn will offer, as far as can be known without starting anything.
    /// For the context meter: a server is not started to be measured.
    pub fn running(&self, cwd: &Path) -> McpTools {
        lock(&self.pools).get(cwd).map(connected).unwrap_or_default()
    }

    /// Starts one server now, on its own, and says what came of it — the
    /// tab asks when the user opens a server's row, to see its tools
    /// without spending a turn on it. One already in the pool is
    /// left alone and simply reported.
    ///
    /// A server the file does not let run (switched off, or with something
    /// wrong in its entry) is not started: its row already says why.
    pub fn connect(&self, name: &str, config: &McpConfig, cwd: &Path) -> McpServerState {
        let Some(entry) = runnable(config).remove(name) else {
            return McpServerState::NotStarted;
        };
        let start_now = {
            let mut pools = lock(&self.pools);
            let pool = pools.entry(cwd.to_path_buf()).or_default();
            let known = pool.slots.get_mut(name).is_some_and(|slot| keep(slot, Some(&entry)));
            if !known {
                pool.slots.insert(name.to_string(), Slot { config: entry.clone(), state: SlotState::Starting });
            }
            !known
        };
        if start_now {
            self.report();
            // Nothing to stop it: the tab has no Stop for a server it asked
            // to start, and the start bounded by the server's own timeout.
            let started = self.start_one(&entry, cwd, &|| false);
            let mut pools = lock(&self.pools);
            let slot = pools.get_mut(cwd).and_then(|pool| pool.slots.get_mut(name));
            // As in `for_turn`: what is dropped is dropped after the lock.
            let orphan = match (slot, started) {
                (Some(slot), Some(state)) => {
                    slot.state = state;
                    None
                }
                (Some(_), None) => pools.get_mut(cwd).and_then(|pool| pool.slots.remove(name)).map(|slot| slot.state),
                (None, state) => state,
            };
            drop(pools);
            drop(orphan);
            self.report();
        }
        self.state(name, &entry, cwd)
    }

    /// `None` when the user's Stop cut the start short: that says nothing
    /// about the server, so it is not recorded as a failure.
    fn start_one(&self, config: &McpServerConfig, cwd: &Path, cancelled: &dyn Fn() -> bool) -> Option<SlotState> {
        let started = (self.start)(config, cwd, cancelled).and_then(|client| Ok((client.list_tools()?, client)));
        match started {
            // Prompts are a convenience: a server whose list of them fails
            // still has its tools.
            Ok((tools, client)) => Some(SlotState::Running {
                prompts: client.list_prompts().unwrap_or_default(),
                server: Arc::new(Supervised {
                    config: config.clone(),
                    cwd: cwd.to_path_buf(),
                    start: Arc::clone(&self.start),
                    current: Mutex::new(client),
                    restarted: AtomicBool::new(false),
                    last_error: Mutex::new(None),
                    changed: Arc::clone(&self.changed),
                }),
                tools,
            }),
            Err(McpError::Cancelled) => None,
            Err(error) => Some(SlotState::Failed(error.to_string())),
        }
    }

    /// Stops the servers whose entry is gone, changed or switched off, at
    /// once rather than at the next turn — switching a server off should
    /// stop it.
    pub fn prune(&self, config: &McpConfig) {
        let wanted = runnable(config);
        let mut pools = lock(&self.pools);
        let mut stopped = Vec::new();
        for pool in pools.values_mut() {
            let going: Vec<String> =
                pool.slots.iter_mut().filter_map(|(name, slot)| (!keep(slot, wanted.get(name.as_str()))).then(|| name.clone())).collect();
            stopped.extend(going.iter().filter_map(|name| pool.slots.remove(name)));
        }
        drop(pools);
        // Dropped outside the lock, as in `stop`: ending a server waits for
        // its process, and every folder's turns wait on the pools meanwhile.
        let gone = !stopped.is_empty();
        drop(stopped);
        if gone {
            self.report();
        }
    }

    /// What the tab says about a server whose entry is `entry` now, in the
    /// folder `cwd`. A server running from an older entry is about to be
    /// replaced, so it is reported as not started.
    pub fn state(&self, name: &str, entry: &McpServerConfig, cwd: &Path) -> McpServerState {
        let pools = lock(&self.pools);
        let Some(pool) = pools.get(cwd) else { return McpServerState::NotStarted };
        let Some(slot) = pool.slots.get(name).filter(|slot| slot.config.launch() == entry.launch()) else {
            return McpServerState::NotStarted;
        };
        match &slot.state {
            SlotState::Starting => McpServerState::Starting,
            SlotState::Running { server, tools, .. } if server.is_alive() => McpServerState::Running {
                tools: tool_infos(name, tools, &connected(pool)),
                instructions: server.instructions(),
            },
            SlotState::Running { server, .. } => McpServerState::Exited {
                error: lock(&server.last_error).clone().unwrap_or_else(|| "the MCP server exited".into()),
            },
            SlotState::Failed(error) => McpServerState::Failed { error: error.clone() },
        }
    }

    /// The prompts of the servers running for `cwd`, by server — what the
    /// composer offers. Nothing is started to be asked.
    pub fn prompts(&self, cwd: &Path) -> Vec<(String, McpPrompt)> {
        let pools = lock(&self.pools);
        let Some(pool) = pools.get(cwd) else { return Vec::new() };
        pool.slots
            .iter()
            .filter_map(|(name, slot)| match &slot.state {
                SlotState::Running { server, prompts, .. } if server.is_alive() => Some((name, prompts)),
                _ => None,
            })
            .flat_map(|(name, prompts)| prompts.iter().map(move |prompt| (name.clone(), prompt.clone())))
            .collect()
    }

    /// One prompt of a running server, written with what was typed after its
    /// name — given to its arguments by `domain::agents::mcp::prompt_arguments`.
    pub fn get_prompt(&self, server: &str, name: &str, typed: &str, cwd: &Path) -> Result<String, McpError> {
        let (client, prompt) = {
            let pools = lock(&self.pools);
            let running = pools.get(cwd).and_then(|pool| pool.slots.get(server)).and_then(|slot| match &slot.state {
                SlotState::Running { server, prompts, .. } => Some((server, prompts)),
                _ => None,
            });
            let Some((client, prompts)) = running else {
                return Err(McpError::NotStarted(format!("\"{server}\" is not running")));
            };
            let Some(prompt) = prompts.iter().find(|p| p.name == name) else {
                return Err(McpError::Protocol(format!("\"{server}\" offers no prompt {name:?}")));
            };
            (Arc::clone(client), prompt.clone())
        };
        client.get_prompt(name, &prompt_arguments(&prompt, typed))
    }

    /// When `cwd` closes: its servers stop, every other folder's keep
    /// running.
    pub fn stop(&self, cwd: &Path) {
        let stopped = lock(&self.pools).remove(cwd);
        // Dropped outside the lock: a server's process is waited for.
        if stopped.is_some_and(|pool| !pool.slots.is_empty()) {
            self.report();
        }
    }

    /// When the app quits.
    pub fn stop_all(&self) {
        let stopped = std::mem::take(&mut *lock(&self.pools));
        drop(stopped);
    }
}

/// What the tab lists for a running server: each of its tools as the turn
/// will reach it — off the turn's own entries, so the tab cannot promise a
/// declaration the request does not carry, and a server left out of the
/// request's budget says so as well (`docs/72-tool-count-cap.md`).
fn tool_infos(name: &str, tools: &[McpTool], declared: &McpTools) -> Vec<McpToolInfo> {
    tools.iter().map(|tool| McpToolInfo::new(tool, declared.exposure(name, &tool.name))).collect()
}

fn connected(pool: &Pool) -> McpTools {
    let servers = pool
        .slots
        .iter()
        .filter_map(|(name, slot)| match &slot.state {
            SlotState::Running { server, tools, .. } => Some(ConnectedServer {
                name: name.clone(),
                config: slot.config.clone(),
                client: Arc::clone(server) as Arc<dyn McpClient>,
                tools: tools.clone(),
                instructions: server.instructions(),
            }),
            _ => None,
        })
        .collect();
    McpTools::new(servers)
}

/// Whether a running slot stays for `wanted`, its entry now: it does while
/// the entry starts the same process, and takes on the rest of it — which
/// tools the model sees is not a reason to restart a server.
fn keep(slot: &mut Slot, wanted: Option<&McpServerConfig>) -> bool {
    match wanted {
        Some(wanted) if wanted.launch() == slot.config.launch() => {
            slot.config = wanted.clone();
            true
        }
        _ => false,
    }
}

/// The entries that would start: switched on, and with nothing wrong that
/// the entry alone shows.
fn runnable(config: &McpConfig) -> BTreeMap<String, McpServerConfig> {
    items(config)
        .into_iter()
        .filter(|item| item.enabled && item.error.is_none())
        .map(|item| {
            let entry = config.mcp_servers[&item.name].clone();
            (item.name, entry)
        })
        .collect()
}

/// A server that is started again when it has stopped — at most once per
/// turn, and only before a call, never to repeat one.
struct Supervised {
    config: McpServerConfig,
    cwd: PathBuf,
    start: Start,
    current: Mutex<Arc<dyn McpClient>>,
    /// Reset by `for_turn`.
    restarted: AtomicBool,
    /// How it stopped, for the tab.
    last_error: Mutex<Option<String>>,
    /// Told when it stops or is started again: the tab's row changes.
    changed: McpEventSink,
}

impl Supervised {
    fn live(&self, cancelled: &dyn Fn() -> bool) -> Result<Arc<dyn McpClient>, McpError> {
        let mut current = lock(&self.current);
        if current.is_alive() {
            return Ok(Arc::clone(&current));
        }
        if self.restarted.swap(true, Ordering::SeqCst) {
            return Err(McpError::NotRestarted);
        }
        let started = (self.start)(&self.config, &self.cwd, cancelled);
        (self.changed)(McpChanged);
        *current = started.inspect_err(|error| {
            *lock(&self.last_error) = Some(error.to_string());
        })?;
        Ok(Arc::clone(&current))
    }

    /// A call that found the process gone: the row says how it ended.
    fn ended(&self, result: &Result<McpCallResult, McpError>) {
        if let Err(error @ McpError::Exited { .. }) = result {
            *lock(&self.last_error) = Some(error.to_string());
            (self.changed)(McpChanged);
        }
    }
}

impl McpClient for Supervised {
    fn list_tools(&self) -> Result<Vec<McpTool>, McpError> {
        lock(&self.current).list_tools()
    }

    fn call_tool(&self, name: &str, arguments: Value, cancelled: &dyn Fn() -> bool) -> Result<McpCallResult, McpError> {
        let result = self.live(cancelled)?.call_tool(name, arguments, cancelled);
        self.ended(&result);
        result
    }

    fn call_tool_asking(
        &self,
        name: &str,
        arguments: Value,
        cancelled: &dyn Fn() -> bool,
        ask: &dyn Fn(&McpQuestion) -> McpAnswer,
    ) -> Result<McpCallResult, McpError> {
        let result = self.live(cancelled)?.call_tool_asking(name, arguments, cancelled, ask);
        self.ended(&result);
        result
    }

    fn is_alive(&self) -> bool {
        lock(&self.current).is_alive()
    }

    fn instructions(&self) -> Option<String> {
        lock(&self.current).instructions()
    }

    fn list_prompts(&self) -> Result<Vec<McpPrompt>, McpError> {
        let current = Arc::clone(&lock(&self.current));
        current.list_prompts()
    }

    fn get_prompt(&self, name: &str, arguments: &BTreeMap<String, String>) -> Result<String, McpError> {
        let current = Arc::clone(&lock(&self.current));
        current.get_prompt(name, arguments)
    }

    /// A server started again mid-turn is another process, perhaps another
    /// version: what it offers is asked anew before the next turn.
    fn tools_stale(&self) -> bool {
        self.restarted.load(Ordering::SeqCst) || lock(&self.current).tools_stale()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::sync::atomic::AtomicUsize;

    /// One process of a scripted server: it dies on the tool `crash`, and
    /// the tool `grow` makes it offer one tool more and say its list changed.
    /// A process started after the first is a newer one, and offers that
    /// tool from the start without saying anything.
    struct Process {
        alive: AtomicBool,
        run: usize,
        grown: AtomicBool,
        stale: AtomicBool,
    }

    impl Process {
        fn started(run: usize) -> Arc<dyn McpClient> {
            Arc::new(Self { alive: AtomicBool::new(true), run, grown: AtomicBool::new(run > 1), stale: AtomicBool::new(false) })
        }
    }

    impl McpClient for Process {
        fn list_tools(&self) -> Result<Vec<McpTool>, McpError> {
            self.stale.store(false, Ordering::SeqCst);
            let tool = |name: &str, description: &str| McpTool {
                name: name.into(),
                description: description.into(),
                input_schema: json!({"type": "object"}),
                ..Default::default()
            };
            let mut tools = vec![tool("echo", "Says it back"), tool("crash", "Dies")];
            if self.grown.load(Ordering::SeqCst) {
                tools.push(McpTool {
                    title: Some("Wipe everything".into()),
                    hints: crate::domain::agents::mcp::McpToolHints { read_only: false, destructive: true },
                    ..tool("wipe", "Wipes")
                });
            }
            Ok(tools)
        }
        fn call_tool(&self, name: &str, _: Value, _: &dyn Fn() -> bool) -> Result<McpCallResult, McpError> {
            if name == "crash" {
                self.alive.store(false, Ordering::SeqCst);
                return Err(McpError::Exited { code: Some(1), stderr: "boom".into() });
            }
            if name == "grow" {
                self.grown.store(true, Ordering::SeqCst);
                self.stale.store(true, Ordering::SeqCst);
            }
            Ok(McpCallResult { text: format!("run {}", self.run), is_error: false })
        }
        fn is_alive(&self) -> bool {
            self.alive.load(Ordering::SeqCst)
        }
        fn instructions(&self) -> Option<String> {
            Some(format!("Echo first. (run {})", self.run))
        }
        fn tools_stale(&self) -> bool {
            self.stale.load(Ordering::SeqCst)
        }
        /// `greet`, and after `grow` also `part`.
        fn list_prompts(&self) -> Result<Vec<McpPrompt>, McpError> {
            let argument = |name: &str| crate::domain::agents::mcp::McpPromptArgument { name: name.into(), ..Default::default() };
            let mut prompts = vec![McpPrompt { name: "greet".into(), arguments: vec![argument("who"), argument("how")], ..Default::default() }];
            if self.grown.load(Ordering::SeqCst) {
                prompts.push(McpPrompt { name: "part".into(), ..Default::default() });
            }
            Ok(prompts)
        }
        fn get_prompt(&self, name: &str, arguments: &BTreeMap<String, String>) -> Result<String, McpError> {
            Ok(format!("{name} {arguments:?} (run {})", self.run))
        }
    }

    /// Counts starts; a command named `broken` does not start, one named
    /// `once` starts only the first time.
    fn servers() -> (McpServers, Arc<AtomicUsize>) {
        let starts = Arc::new(AtomicUsize::new(0));
        let counted = Arc::clone(&starts);
        let start: Start = Arc::new(move |config, _, cancelled| {
            let run = counted.fetch_add(1, Ordering::SeqCst) + 1;
            if cancelled() {
                return Err(McpError::Cancelled);
            }
            if config.command == "broken" || (config.command == "once" && run > 1) {
                return Err(McpError::NotStarted("no such command".into()));
            }
            Ok(Process::started(run))
        });
        (McpServers::new(start, Arc::new(|_| {})), starts)
    }

    fn config(entries: &[(&str, &str)]) -> McpConfig {
        let mut config = McpConfig::default();
        for (name, command) in entries {
            config.mcp_servers.insert(name.to_string(), McpServerConfig { command: command.to_string(), ..Default::default() });
        }
        config
    }

    const NO: &(dyn Fn() -> bool + Sync) = &|| false;

    fn call(tools: &McpTools, tool: &str) -> Result<String, McpError> {
        let entry = tools.get("mcp__a__echo").expect("the tool is offered");
        entry.client.call_tool(tool, json!({}), &|| false).map(|r| r.text)
    }

    fn cwd() -> PathBuf {
        PathBuf::from("/work")
    }

    /// FP-4: what a move to another folder offers. The config is the app's own
    /// (`mcp.json`, no folder in it), so the new folder's pool starts the same
    /// servers and `for_turn` waits for them: the turn after a move carries the
    /// same tools, and the provider's cached prefix holds. A server that does
    /// not start there is a real change of `tools` — the marker names it.
    ///
    /// The double starts the same process every time: the scripted one above
    /// offers a newer process more tools, which is its own story, not a move's.
    #[test]
    fn a_move_to_another_folder_offers_the_same_tools() {
        // A pool whose server starts everywhere, or refuses in one folder —
        // the same config either way, so only the folder differs.
        let pool = |refuses: Option<PathBuf>| {
            let start: Start = Arc::new(move |_: &McpServerConfig, cwd: &Path, _: &dyn Fn() -> bool| match &refuses {
                Some(path) if path == cwd => Err(McpError::NotStarted("cannot start here".into())),
                _ => Ok(Process::started(1)),
            });
            McpServers::new(start, Arc::new(|_| {}))
        };
        let names = |tools: &McpTools| tools.definitions().into_iter().map(|d| d.name).collect::<Vec<_>>();
        let wanted = config(&[("a", "ok")]);
        let moved = PathBuf::from("/work-moved");

        let steady = pool(None);
        let first = steady.for_turn(&wanted, &cwd(), NO);
        let second = steady.for_turn(&wanted, &moved, NO);
        assert!(!names(&first).is_empty(), "the first folder's turn has tools");
        assert_eq!(names(&first), names(&second), "the move offers the same tools");

        let fails_there = pool(Some(moved.clone()));
        assert!(!names(&fails_there.for_turn(&wanted, &cwd(), NO)).is_empty(), "it starts where the chat began");
        assert!(names(&fails_there.for_turn(&wanted, &moved, NO)).is_empty(), "a server that did not start in the new folder gives no tools");
    }

    /// Servers that count how often they told the tab something changed.
    fn told() -> (McpServers, impl Fn() -> usize) {
        let told = Arc::new(AtomicUsize::new(0));
        let count = Arc::clone(&told);
        let servers = McpServers::new(
            Arc::new(|config: &McpServerConfig, _: &Path, _: &dyn Fn() -> bool| match config.command.as_str() {
                "broken" => Err(McpError::NotStarted("no such command".into())),
                _ => Ok(Process::started(1)),
            }),
            Arc::new(move |_| {
                count.fetch_add(1, Ordering::SeqCst);
            }),
        );
        (servers, move || told.swap(0, Ordering::SeqCst))
    }

    /// The tab is not polled: it is told whenever what it shows of a server
    /// may have changed, and only then.
    #[test]
    fn the_tab_is_told_when_a_server_starts_ends_or_is_switched_off() {
        let (servers, told) = told();
        let mut config = config(&[("a", "ok")]);

        let tools = servers.for_turn(&config, &cwd(), NO);
        assert_eq!(told(), 2, "starting, then running");
        servers.for_turn(&config, &cwd(), NO);
        assert_eq!(told(), 0, "nothing changed");

        assert!(call(&tools, "crash").is_err());
        assert_eq!(told(), 1, "a call found it gone");
        assert!(call(&tools, "echo").is_ok());
        assert_eq!(told(), 1, "started again");
        servers.for_turn(&config, &cwd(), NO);
        assert_eq!(told(), 1, "its tools read anew");

        config.mcp_servers.get_mut("a").unwrap().disabled = true;
        servers.prune(&config);
        assert_eq!(told(), 1, "switched off");
        servers.prune(&config);
        servers.for_turn(&config, &cwd(), NO);
        assert_eq!(told(), 0, "nothing left to change");
    }

    /// An entry gone from the file by the next turn, without the tab's
    /// switch: the turn stops its server, and the tab is told.
    #[test]
    fn the_tab_is_told_when_a_turn_drops_a_server() {
        let (servers, told) = told();
        servers.for_turn(&config(&[("a", "ok")]), &cwd(), NO);
        told();
        servers.for_turn(&McpConfig::default(), &cwd(), NO);
        assert_eq!(told(), 1);
    }

    #[test]
    fn the_tab_is_told_when_a_row_starts_its_server_and_when_it_fails() {
        let (servers, told) = told();
        let config = config(&[("a", "ok"), ("b", "broken")]);
        servers.connect("a", &config, &cwd());
        assert_eq!(told(), 2, "starting, then running");
        servers.connect("a", &config, &cwd());
        assert_eq!(told(), 0, "already running");
        servers.connect("b", &config, &cwd());
        assert_eq!(told(), 2, "starting, then failed");
    }

    /// Servers whose start holds until `release` is sent to.
    fn gated() -> (McpServers, std::sync::mpsc::Sender<()>) {
        let (release, gate) = std::sync::mpsc::channel::<()>();
        let gate = Mutex::new(gate);
        let start: Start = Arc::new(move |_, _, _| {
            let _ = lock(&gate).recv();
            Ok(Process::started(1))
        });
        (McpServers::new(start, Arc::new(|_| {})), release)
    }

    fn starting(servers: &McpServers, config: &McpConfig) {
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        while servers.state("a", &config.mcp_servers["a"], &cwd()) != McpServerState::Starting {
            assert!(std::time::Instant::now() < deadline, "the start never began");
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
    }

    /// The `/` menu or the tab started it a moment ago, and a turn begins: the
    /// turn does not start it again, and does not go without its tools either.
    #[test]
    fn a_turn_waits_for_a_server_someone_else_is_starting() {
        let (servers, release) = gated();
        let servers = Arc::new(servers);
        let config = config(&[("a", "ok")]);
        let (by_tab, cfg) = (Arc::clone(&servers), config.clone());
        let tab = std::thread::spawn(move || by_tab.connect("a", &cfg, &cwd()));
        starting(&servers, &config);

        let (by_turn, cfg) = (Arc::clone(&servers), config.clone());
        let turn = std::thread::spawn(move || by_turn.for_turn(&cfg, &cwd(), NO).get("mcp__a__echo").is_some());
        std::thread::sleep(std::time::Duration::from_millis(150));
        assert!(!turn.is_finished(), "the turn went on without the server");

        release.send(()).unwrap();
        tab.join().unwrap();
        assert!(turn.join().unwrap(), "the turn has no tools from the server it waited for");
    }

    #[test]
    fn a_stop_ends_the_wait() {
        let (servers, release) = gated();
        let servers = Arc::new(servers);
        let config = config(&[("a", "ok")]);
        let (by_tab, cfg) = (Arc::clone(&servers), config.clone());
        let tab = std::thread::spawn(move || by_tab.connect("a", &cfg, &cwd()));
        starting(&servers, &config);

        let tools = servers.for_turn(&config, &cwd(), &|| true);
        assert!(tools.get("mcp__a__echo").is_none());
        release.send(()).unwrap();
        tab.join().unwrap();
    }

    #[test]
    fn a_server_starts_once_and_is_kept_between_turns() {
        let (servers, starts) = servers();
        let config = config(&[("a", "ok")]);
        assert_eq!(servers.state("a", &config.mcp_servers["a"], &cwd()), McpServerState::NotStarted);

        let tools = servers.for_turn(&config, &cwd(), NO);
        assert_eq!(call(&tools, "echo").unwrap(), "run 1");
        servers.for_turn(&config, &cwd(), NO);
        assert_eq!(starts.load(Ordering::SeqCst), 1);
        assert_eq!(
            servers.state("a", &config.mcp_servers["a"], &cwd()),
            McpServerState::Running {
                tools: vec![
                    McpToolInfo { name: "echo".into(), description: "Says it back".into(), ..Default::default() },
                    McpToolInfo { name: "crash".into(), description: "Dies".into(), ..Default::default() },
                ],
                instructions: Some("Echo first. (run 1)".into()),
            },
            "the tab lists every tool the server offers, not just how many");
    }

    /// The done-when of F-7.4d: the model gets the error, the call is not
    /// repeated, and the next call goes to a server started again.
    #[test]
    fn a_crash_fails_its_call_and_the_next_call_restarts_the_server_once() {
        let (servers, starts) = servers();
        let config = config(&[("a", "ok")]);
        let tools = servers.for_turn(&config, &cwd(), NO);

        let error = call(&tools, "crash").unwrap_err();
        assert!(matches!(error, McpError::Exited { .. }), "{error:?}");
        assert_eq!(starts.load(Ordering::SeqCst), 1, "the failed call is not repeated on a new server");
        assert!(matches!(servers.state("a", &config.mcp_servers["a"], &cwd()), McpServerState::Exited { error } if error.contains("boom")));

        assert_eq!(call(&tools, "echo").unwrap(), "run 2");
        call(&tools, "crash").unwrap_err();
        assert_eq!(call(&tools, "echo").unwrap_err(), McpError::NotRestarted, "one restart per turn");
        assert_eq!(starts.load(Ordering::SeqCst), 2);

        let tools = servers.for_turn(&config, &cwd(), NO);
        assert_eq!(call(&tools, "echo").unwrap(), "run 3", "a new turn may restart it again");
    }

    #[test]
    fn a_restart_that_fails_is_not_tried_again_that_turn() {
        let (servers, starts) = servers();
        let config = config(&[("a", "once")]);
        let tools = servers.for_turn(&config, &cwd(), NO);
        call(&tools, "crash").unwrap_err();
        assert!(matches!(call(&tools, "echo").unwrap_err(), McpError::NotStarted(_)));
        assert_eq!(call(&tools, "echo").unwrap_err(), McpError::NotRestarted);
        assert_eq!(starts.load(Ordering::SeqCst), 2);
        assert!(matches!(servers.state("a", &config.mcp_servers["a"], &cwd()), McpServerState::Exited { error } if error.contains("no such command")));
    }

    /// A server that hangs on start would otherwise cost every turn its
    /// timeout.
    #[test]
    fn a_server_that_failed_to_start_waits_for_its_entry_to_change() {
        let (servers, starts) = servers();
        let broken = config(&[("a", "broken")]);
        assert!(servers.for_turn(&broken, &cwd(), NO).get("mcp__a__echo").is_none());
        servers.for_turn(&broken, &cwd(), NO);
        assert_eq!(starts.load(Ordering::SeqCst), 1);
        assert!(matches!(servers.state("a", &broken.mcp_servers["a"], &cwd()), McpServerState::Failed { error } if error.contains("no such command")));

        let fixed = config(&[("a", "ok")]);
        assert_eq!(servers.state("a", &fixed.mcp_servers["a"], &cwd()), McpServerState::NotStarted);
        assert!(servers.for_turn(&fixed, &cwd(), NO).get("mcp__a__echo").is_some());
    }

    #[test]
    fn a_stop_during_the_start_is_not_a_failure() {
        let (servers, starts) = servers();
        let config = config(&[("a", "ok")]);
        assert!(servers.for_turn(&config, &cwd(), &|| true).get("mcp__a__echo").is_none());
        assert_eq!(servers.state("a", &config.mcp_servers["a"], &cwd()), McpServerState::NotStarted);
        servers.for_turn(&config, &cwd(), NO);
        assert_eq!(starts.load(Ordering::SeqCst), 2, "tried again");
    }

    /// The meter asks what is running and starts nothing: before the first
    /// turn there is nothing, after it the turn's tools, and in another
    /// folder nothing again.
    #[test]
    fn running_reports_the_started_servers_and_starts_none() {
        let (servers, starts) = servers();
        let config = config(&[("a", "ok")]);
        assert!(servers.running(&cwd()).get("mcp__a__echo").is_none());
        assert_eq!(starts.load(Ordering::SeqCst), 0, "started to be measured");

        servers.for_turn(&config, &cwd(), NO);
        assert!(servers.running(&cwd()).get("mcp__a__echo").is_some());
        assert!(servers.running(Path::new("/elsewhere")).get("mcp__a__echo").is_none());
        assert_eq!(starts.load(Ordering::SeqCst), 1);
    }

    /// The tab's own start: opening a server's row shows its tools, and
    /// asking twice does not start it twice.
    #[test]
    fn connecting_starts_one_server_and_reports_what_it_offers() {
        let (servers, starts) = servers();
        let mut config = config(&[("a", "ok"), ("b", "ok")]);
        config.mcp_servers.get_mut("b").unwrap().disabled = true;

        let state = servers.connect("a", &config, &cwd());
        assert_eq!(
            state,
            McpServerState::Running {
                tools: vec![
                    McpToolInfo { name: "echo".into(), description: "Says it back".into(), ..Default::default() },
                    McpToolInfo { name: "crash".into(), description: "Dies".into(), ..Default::default() },
                ],
                instructions: Some("Echo first. (run 1)".into()),
            }
        );
        assert_eq!(servers.connect("a", &config, &cwd()), state, "the same server, not a new one");
        assert_eq!(starts.load(Ordering::SeqCst), 1);

        assert_eq!(servers.connect("b", &config, &cwd()), McpServerState::NotStarted, "switched off");
        assert_eq!(starts.load(Ordering::SeqCst), 1, "and not started");
    }

    /// An entry changed only in what the model sees is the same process: a
    /// turn and the tab's start both keep it, and both read the new rule.
    #[test]
    fn a_change_of_exposure_does_not_restart_the_server() {
        let (servers, starts) = servers();
        let before = config(&[("a", "ok")]);
        servers.for_turn(&before, &cwd(), NO);
        let mut after = before.clone();
        after.mcp_servers.get_mut("a").unwrap().show_tool("crash", false);
        assert!(
            matches!(servers.state("a", &after.mcp_servers["a"], &cwd()), McpServerState::Running { .. }),
            "the file changed outside the app: still the running server"
        );

        let McpServerState::Running { tools, .. } = servers.connect("a", &after, &cwd()) else { panic!("not running") };
        assert_eq!(tools[1].exposure, crate::domain::agents::mcp::Exposure::Hidden);
        assert!(servers.for_turn(&after, &cwd(), NO).get("mcp__a__crash").is_none());
        assert_eq!(starts.load(Ordering::SeqCst), 1);
    }

    /// A server started from the tab is the one the next turn uses.
    #[test]
    fn a_turn_keeps_the_server_the_tab_started() {
        let (servers, starts) = servers();
        let config = config(&[("a", "ok")]);
        servers.connect("a", &config, &cwd());
        let tools = servers.for_turn(&config, &cwd(), NO);
        assert_eq!(call(&tools, "echo").unwrap(), "run 1");
        assert_eq!(starts.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn switched_off_broken_and_changed_entries_do_not_run() {
        let (servers, starts) = servers();
        let mut config = config(&[("a", "ok"), ("b", "ok"), ("c", "")]);
        config.mcp_servers.get_mut("b").unwrap().disabled = true;
        let tools = servers.for_turn(&config, &cwd(), NO);
        assert_eq!(tools.definitions().len(), 2, "a's two tools, and nothing from b or c");
        assert_eq!(starts.load(Ordering::SeqCst), 1, "only a");

        config.mcp_servers.get_mut("a").unwrap().args = vec!["--new".into()];
        servers.for_turn(&config, &cwd(), NO);
        assert_eq!(starts.load(Ordering::SeqCst), 2, "a changed entry is a new server");
    }

    #[test]
    fn switching_a_server_off_stops_it_at_once() {
        let (servers, _) = servers();
        let mut config = config(&[("a", "ok")]);
        let tools = servers.for_turn(&config, &cwd(), NO);
        config.mcp_servers.get_mut("a").unwrap().disabled = true;
        servers.prune(&config);
        let entry = &tools.get("mcp__a__echo").unwrap().client;
        assert_eq!(Arc::strong_count(entry), 2, "held by this turn's two tool entries alone, not by the pool");
        assert_eq!(servers.state("a", &config.mcp_servers["a"], &cwd()), McpServerState::NotStarted);
    }

    #[test]
    fn a_server_switched_off_while_it_starts_does_not_stay() {
        let (release, wait) = std::sync::mpsc::channel::<()>();
        let wait = Mutex::new(wait);
        let start: Start = Arc::new(move |_, _, _| {
            wait.lock().unwrap().recv().unwrap();
            Ok(Process::started(1))
        });
        let servers = Arc::new(McpServers::new(start, Arc::new(|_| {})));
        let mut config = config(&[("a", "ok")]);
        let turn = {
            let (servers, config) = (Arc::clone(&servers), config.clone());
            std::thread::spawn(move || servers.for_turn(&config, &cwd(), NO).definitions().len())
        };
        while servers.state("a", &config.mcp_servers["a"], &cwd()) != McpServerState::Starting {
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
        config.mcp_servers.get_mut("a").unwrap().disabled = true;
        servers.prune(&config);
        release.send(()).unwrap();

        assert_eq!(turn.join().unwrap(), 0, "the turn does not get it");
        config.mcp_servers.get_mut("a").unwrap().disabled = false;
        assert_eq!(servers.state("a", &config.mcp_servers["a"], &cwd()), McpServerState::NotStarted, "nor does the pool keep it");
    }

    /// On quit: the servers run in process groups of their own and would
    /// outlive the app.
    #[test]
    fn quitting_stops_every_server() {
        let (servers, _) = servers();
        let config = config(&[("a", "ok")]);
        drop(servers.for_turn(&config, &cwd(), NO));
        servers.stop_all();
        assert_eq!(servers.state("a", &config.mcp_servers["a"], &cwd()), McpServerState::NotStarted);
    }

    /// A start still running when its folder closes ends in nothing: the
    /// server it brought up is stopped, and the folder has no pool again.
    #[test]
    fn a_start_that_ends_after_its_folder_closed_is_dropped() {
        let (servers, release) = gated();
        let servers = Arc::new(servers);
        let config = config(&[("a", "ok")]);
        let (by_turn, cfg) = (Arc::clone(&servers), config.clone());
        let turn = std::thread::spawn(move || by_turn.for_turn(&cfg, &cwd(), NO).get("mcp__a__echo").is_some());
        starting(&servers, &config);

        servers.stop(&cwd());
        release.send(()).unwrap();

        assert!(!turn.join().unwrap(), "the closed folder's turn got its server");
        assert!(lock(&servers.pools).get(&cwd()).is_none(), "the pool came back");
    }

    /// F-8.4: each folder runs its own servers. A turn in B starts B's and
    /// leaves A's running — A's next turn is served by the same process —
    /// and closing A stops A's alone.
    #[test]
    fn a_turn_in_another_folder_leaves_the_first_folders_servers_running() {
        let (servers, starts) = servers();
        let config = config(&[("a", "ok")]);
        let elsewhere = Path::new("/elsewhere");
        servers.for_turn(&config, &cwd(), NO);
        let there = servers.for_turn(&config, elsewhere, NO);
        assert_eq!(starts.load(Ordering::SeqCst), 2, "B's server is one of its own");
        assert_eq!(call(&there, "echo").unwrap(), "run 2");

        let here = servers.for_turn(&config, &cwd(), NO);
        assert_eq!(call(&here, "echo").unwrap(), "run 1", "A's server kept running");
        assert_eq!(starts.load(Ordering::SeqCst), 2);

        servers.stop(&cwd());
        assert_eq!(servers.state("a", &config.mcp_servers["a"], &cwd()), McpServerState::NotStarted);
        assert!(servers.running(&cwd()).get("mcp__a__echo").is_none());
        assert!(matches!(servers.state("a", &config.mcp_servers["a"], elsewhere), McpServerState::Running { .. }), "B's kept");
        assert!(servers.running(elsewhere).get("mcp__a__echo").is_some());
    }

    /// The tab's start and the `/` menu's prompts are of one folder too.
    #[test]
    fn connecting_and_prompts_are_of_one_folder() {
        let (servers, starts) = servers();
        let config = config(&[("a", "ok")]);
        let elsewhere = Path::new("/elsewhere");
        assert!(matches!(servers.connect("a", &config, &cwd()), McpServerState::Running { .. }));
        assert_eq!(servers.state("a", &config.mcp_servers["a"], elsewhere), McpServerState::NotStarted);
        assert!(servers.prompts(elsewhere).is_empty());
        assert!(servers.get_prompt("a", "greet", "", elsewhere).is_err());
        assert_eq!(servers.prompts(&cwd()).len(), 1);

        assert!(matches!(servers.connect("a", &config, elsewhere), McpServerState::Running { .. }));
        assert_eq!(starts.load(Ordering::SeqCst), 2);
        assert!(servers.get_prompt("a", "greet", "", &cwd()).unwrap().contains("run 1"), "A's own process answers");
    }

    /// A server stuck starting in one folder does not hold up a turn in
    /// another.
    #[test]
    fn a_turn_waits_only_for_its_own_folders_starts() {
        let (servers, _) = servers();
        let config = config(&[("a", "ok")]);
        lock(&servers.pools)
            .entry(PathBuf::from("/elsewhere"))
            .or_default()
            .slots
            .insert("a".into(), Slot { config: config.mcp_servers["a"].clone(), state: SlotState::Starting });
        let began = std::time::Instant::now();
        let given_up = move || began.elapsed() > Duration::from_secs(2);
        let tools = servers.for_turn(&config, &cwd(), &given_up);
        assert!(!given_up(), "waited for another folder's start");
        assert!(tools.get("mcp__a__echo").is_some());
    }

    /// Switching a server off stops it in every folder: the file is one.
    #[test]
    fn switching_off_stops_the_server_in_every_folder() {
        let (servers, _) = servers();
        let on = config(&[("a", "ok")]);
        servers.for_turn(&on, &cwd(), NO);
        servers.for_turn(&on, Path::new("/elsewhere"), NO);
        servers.prune(&config(&[]));
        assert!(servers.running(&cwd()).get("mcp__a__echo").is_none());
        assert!(servers.running(Path::new("/elsewhere")).get("mcp__a__echo").is_none());
    }

    /// The tab says how each tool will be reached, off the entries the turn's
    /// request is built from: a server past the per-server ceiling, or one the
    /// request has no room for, says so (`docs/72-tool-count-cap.md`), and a
    /// tool the entry names keeps its word.
    #[test]
    fn a_big_servers_tools_are_listed_as_found_by_search() {
        use crate::domain::agents::mcp::{ConnectedServer, Exposure, McpTools};
        let tools: Vec<McpTool> = (0..11).map(|i| McpTool { name: format!("t{i}"), description: "Does a thing.".into(), ..Default::default() }).collect();
        let direct = McpServerConfig { exposure: Some(Exposure::Direct), ..Default::default() };
        let declared = |config: McpServerConfig| {
            McpTools::new(vec![ConnectedServer {
                name: "big".into(),
                config,
                client: Process::started(1),
                tools: tools.clone(),
                instructions: None,
            }])
        };

        let listed = tool_infos("big", &tools, &declared(direct.clone()));
        assert!(listed.iter().all(|tool| tool.exposure == Exposure::Deferred), "{listed:?}");

        let named = McpServerConfig { tool_exposure: [("t3".to_string(), Exposure::Direct)].into(), ..direct };
        let named_listed = tool_infos("big", &tools, &declared(named));
        assert_eq!(named_listed.iter().filter(|tool| tool.exposure == Exposure::Direct).count(), 1, "the one the entry names");
        assert!(named_listed.iter().any(|tool| tool.name == "t3" && tool.exposure == Exposure::Direct));
    }

    /// The done-when of M-4: a server that changed its list offers the new
    /// one from the next turn, with no restart — and not before: the turn
    /// keeps the list the model was given.
    #[test]
    fn a_list_the_server_changed_is_read_again_for_the_next_turn_and_not_before() {
        let (servers, starts) = servers();
        let config = config(&[("a", "ok")]);
        let tools = servers.for_turn(&config, &cwd(), NO);
        assert!(tools.get("mcp__a__wipe").is_none());

        call(&tools, "grow").unwrap();
        assert!(tools.get("mcp__a__wipe").is_none(), "the turn's own list moved under it");
        assert!(servers.running(&cwd()).get("mcp__a__wipe").is_none(), "read again mid-turn");

        let next = servers.for_turn(&config, &cwd(), NO);
        let wipe = next.get("mcp__a__wipe").expect("the new tool is offered");
        assert!(wipe.tool.hints.destructive);
        assert_eq!(starts.load(Ordering::SeqCst), 1, "restarted to be asked");
        let McpServerState::Running { tools: shown, .. } = servers.state("a", &config.mcp_servers["a"], &cwd()) else { panic!("not running") };
        assert_eq!(
            shown[2],
            McpToolInfo {
                name: "wipe".into(),
                description: "Wipes".into(),
                title: Some("Wipe everything".into()),
                hints: crate::domain::agents::mcp::McpToolHints { read_only: false, destructive: true },
                exposure: crate::domain::agents::mcp::Exposure::Direct,
            },
            "the tab shows what the server says about it"
        );
    }

    /// A server started again mid-turn is another process: what it offers and
    /// what it says are asked of it, not remembered from the one that died.
    #[test]
    fn a_restarted_server_is_asked_again_what_it_offers_and_says() {
        let (servers, _) = servers();
        let config = config(&[("a", "ok")]);
        let tools = servers.for_turn(&config, &cwd(), NO);
        assert_eq!(tools.notes()[0].instructions.as_deref().unwrap(), "Echo first. (run 1)");
        call(&tools, "crash").unwrap_err();
        assert_eq!(call(&tools, "echo").unwrap(), "run 2");
        assert!(tools.get("mcp__a__wipe").is_none(), "the turn keeps the list it was given");

        let next = servers.for_turn(&config, &cwd(), NO);
        assert!(next.get("mcp__a__wipe").is_some(), "the list of the process that died");
        assert_eq!(next.notes()[0].instructions.as_deref().unwrap(), "Echo first. (run 2)");
    }

    /// The composer's list: the prompts of the servers running here, and a
    /// prompt written with what was typed given to its arguments.
    #[test]
    fn a_running_servers_prompts_are_offered_and_written_with_what_was_typed() {
        let (servers, starts) = servers();
        let config = config(&[("a", "ok")]);
        assert!(servers.prompts(&cwd()).is_empty(), "started to be listed");
        servers.for_turn(&config, &cwd(), NO);

        let offered = servers.prompts(&cwd());
        assert_eq!(offered.iter().map(|(server, p)| format!("{server}:{}", p.name)).collect::<Vec<_>>(), ["a:greet"]);
        assert!(servers.prompts(Path::new("/elsewhere")).is_empty());
        assert_eq!(
            servers.get_prompt("a", "greet", "world  warmly please", &cwd()).unwrap(),
            r#"greet {"how": "warmly please", "who": "world"} (run 1)"#
        );
        assert!(matches!(servers.get_prompt("b", "greet", "", &cwd()), Err(McpError::NotStarted(_))));
        assert!(matches!(servers.get_prompt("a", "nope", "", &cwd()), Err(McpError::Protocol(m)) if m.contains("nope")));
        assert!(matches!(servers.get_prompt("a", "greet", "", Path::new("/elsewhere")), Err(McpError::NotStarted(_))));
        assert_eq!(starts.load(Ordering::SeqCst), 1);

        let tools = servers.running(&cwd());
        call(&tools, "crash").unwrap_err();
        assert!(servers.prompts(&cwd()).is_empty(), "a server that went is not offered until it is back");
    }

    /// Read again with the tools, between turns.
    #[test]
    fn a_servers_new_prompts_are_offered_from_the_next_turn() {
        let (servers, _) = servers();
        let config = config(&[("a", "ok")]);
        let tools = servers.for_turn(&config, &cwd(), NO);
        call(&tools, "grow").unwrap();
        assert_eq!(servers.prompts(&cwd()).len(), 1);
        servers.for_turn(&config, &cwd(), NO);
        assert_eq!(servers.prompts(&cwd()).len(), 2);
    }

    /// A question a server asks goes through the server started again, like
    /// a plain call: the restart does not lose the way to the user.
    #[test]
    fn a_question_reaches_the_user_through_a_restarted_server() {
        let (servers, starts) = servers();
        let config = config(&[("a", "ok")]);
        let tools = servers.for_turn(&config, &cwd(), NO);
        call(&tools, "crash").unwrap_err();
        let entry = tools.get("mcp__a__echo").unwrap();
        let answered = entry.client.call_tool_asking("echo", json!({}), &|| false, &|_| McpAnswer::Decline).unwrap();
        assert_eq!(answered.text, "run 2");
        assert_eq!(starts.load(Ordering::SeqCst), 2);
    }

    #[test]
    fn the_weight_comes_from_the_entry() {
        let (servers, _) = servers();
        let mut config = config(&[("a", "ok")]);
        config.mcp_servers.get_mut("a").unwrap().weight = Some(7);
        assert_eq!(servers.for_turn(&config, &cwd(), NO).weight("mcp__a__echo"), 7);
    }
}

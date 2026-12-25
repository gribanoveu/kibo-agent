//! The Kubernetes page (`docs/82-kubernetes-page.md`): what it reads from the
//! cluster its own pin names, and what it changes there. One path to the
//! cluster as everywhere else — `KubeApi` over `infra::kube::kube_client`, the four
//! words `resolve_kind` uses, and the change path of the role's tools. Where
//! the pin does not resolve to a cluster, the answer is the state
//! `kubeconfigs::setup` found it in, said as `NotReady`.

use std::path::Path;
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use chrono::{DateTime, Utc};
use serde_json::Value;

use crate::domain::pages::kube::{resolve_kind, KubeApi, KubeChanges, KubeError, KubePin, ListQuery, LogQuery, PinnedCluster};
use crate::domain::pages::kube_page::{
    chosen_log, containers, deployment_row, fingerprint, manifest_yaml, page_setup, pod_detail, pod_row, save_target, unready, ChangeDone, ChangePreview, DeploymentRow, KubePageChanged,
    KubePageError, KubePageEventSink, Look, PageSetup, PodDetail, PodLogs, PodRow,
};
use crate::domain::chat::tools::{KubeApplyArgs, KubeRolloutRestartArgs, KubeScaleArgs, ToolCall, ToolError, ToolResult};
use crate::domain::ui::ui_text::UiText;
use crate::infra::kube::kube_changes::ChangeStore;
use crate::infra::kube::kube_client::{ClusterApi, Clusters};
use crate::services::agents::ai_tools::tools::cluster;
use crate::services::pages::kubeconfigs::{self, Resolution, Resolved};

/// Lines a log read asks for when the page asks for none: enough for a
/// crash's stack trace, not the whole day.
pub const LOG_TAIL: i64 = 500;
/// The most a page read asks for, whatever the window says.
pub const LOG_MOST: i64 = 5_000;

/// The cluster the page talks to: its client, and where the pin resolved to
/// — the namespace it lists, the context and the kubeconfig's name.
struct Place {
    api: ClusterApi,
    place: Resolved,
}

/// The pin resolved from the files and given a client. No probe: the page
/// read `setup` once for the chip, and every list would otherwise pay for a
/// version and a rules review nobody looks at. A state other than a place is
/// `unready`'s error — which part is missing.
fn place(pin: Option<&KubePin>, clusters: &Arc<Clusters>) -> Result<Place, KubePageError> {
    let place = match kubeconfigs::resolve(pin)? {
        Resolution::Ready(place) => place,
        Resolution::Unready(state) => return Err(unready(&state).unwrap_or(KubePageError::NotSet)),
    };
    let api = ClusterApi::new(clusters.clone(), Path::new(&place.config.path), &place.context);
    Ok(Place { api, place })
}

/// Where the page's pin resolves to and what the cluster said when asked:
/// the same probe a chat makes of its own pin.
pub fn setup(pin: Option<&KubePin>, clusters: &Clusters) -> Result<PageSetup, KubePageError> {
    Ok(page_setup(&kubeconfigs::setup(pin, clusters)?))
}

/// The pods of `namespace` as the page's list draws them.
pub fn pods_of(api: &dyn KubeApi, namespace: &str, now: DateTime<Utc>) -> Result<Vec<PodRow>, KubeError> {
    let kinds = api.kinds()?;
    let kind = resolve_kind(&kinds, "pods")?;
    let page = api.list(kind, &ListQuery { namespace: Some(namespace.to_string()), ..Default::default() })?;
    Ok(page.items.iter().map(|pod| pod_row(pod, now)).collect())
}

/// The deployments of `namespace` as the page's list draws them.
pub fn deployments_of(api: &dyn KubeApi, namespace: &str, now: DateTime<Utc>) -> Result<Vec<DeploymentRow>, KubeError> {
    let kinds = api.kinds()?;
    let kind = resolve_kind(&kinds, "deployments")?;
    let page = api.list(kind, &ListQuery { namespace: Some(namespace.to_string()), ..Default::default() })?;
    Ok(page.items.iter().map(|deployment| deployment_row(deployment, now)).collect())
}

fn pod_object(api: &dyn KubeApi, namespace: &str, name: &str) -> Result<Value, KubeError> {
    let kinds = api.kinds()?;
    let kind = resolve_kind(&kinds, "pods")?;
    api.get(kind, namespace, name)
}

/// One pod, as its sheet shows it.
pub fn pod_of(api: &dyn KubeApi, namespace: &str, name: &str, now: DateTime<Utc>) -> Result<PodDetail, KubePageError> {
    Ok(pod_detail(&pod_object(api, namespace, name)?, now))
}

/// One container's log. `container` is the default one when left out, and
/// the pod's get is the check that a named one is really its; `previous` is
/// what the pod suggests — the log before the last restart of a container
/// that has one — unless the window sent its own word.
pub fn logs_of(api: &dyn KubeApi, namespace: &str, pod: &str, container: Option<&str>, previous: Option<bool>, tail: Option<i64>) -> Result<PodLogs, KubePageError> {
    let object = pod_object(api, namespace, pod)?;
    let (container, previous) = chosen_log(&object, container, previous)?;
    let tail = tail.unwrap_or(LOG_TAIL).clamp(1, LOG_MOST);
    let query = LogQuery { limit_bytes: Some(live::MAX_BYTES as i64), container: Some(container.clone()), previous, tail: Some(tail), since_seconds: None };
    let text = api.logs(namespace, pod, &query)?;
    Ok(PodLogs { containers: containers(&object), container, previous, text })
}

/// A deployment as the manifest the page edits.
pub fn manifest_of(api: &dyn KubeApi, namespace: &str, name: &str) -> Result<String, KubePageError> {
    let kinds = api.kinds()?;
    let kind = resolve_kind(&kinds, "deployments")?;
    let object = api.get(kind, namespace, name)?;
    Ok(manifest_yaml(&object))
}

/// The page's pods in its own namespace.
pub fn pods(pin: Option<&KubePin>, clusters: &Arc<Clusters>) -> Result<Vec<PodRow>, KubePageError> {
    let place = place(pin, clusters)?;
    Ok(pods_of(&place.api, &place.place.namespace, Utc::now())?)
}

/// The page's deployments in its own namespace.
pub fn deployments(pin: Option<&KubePin>, clusters: &Arc<Clusters>) -> Result<Vec<DeploymentRow>, KubePageError> {
    let place = place(pin, clusters)?;
    Ok(deployments_of(&place.api, &place.place.namespace, Utc::now())?)
}

/// One pod of the page's namespace.
pub fn pod(pin: Option<&KubePin>, clusters: &Arc<Clusters>, name: &str) -> Result<PodDetail, KubePageError> {
    let place = place(pin, clusters)?;
    pod_of(&place.api, &place.place.namespace, name, Utc::now())
}

/// One container's log of a pod in the page's namespace.
pub fn logs(pin: Option<&KubePin>, clusters: &Arc<Clusters>, pod: &str, container: Option<&str>, previous: Option<bool>, tail: Option<i64>) -> Result<PodLogs, KubePageError> {
    let place = place(pin, clusters)?;
    logs_of(&place.api, &place.place.namespace, pod, container, previous, tail)
}

pub mod live;

/// A deployment of the page's namespace, as YAML to edit.
pub fn manifest(pin: Option<&KubePin>, clusters: &Arc<Clusters>, name: &str) -> Result<String, KubePageError> {
    let place = place(pin, clusters)?;
    manifest_of(&place.api, &place.place.namespace, name)
}

/// How often the page's watcher asks the cluster while the page is on screen.
pub const POLL: Duration = Duration::from_secs(5);

/// Where the page looks, resolved: the names the change event carries.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Target {
    pub kubeconfig: String,
    pub context: String,
    pub namespace: String,
}

/// What the page's watcher reads: the target it watches, and what a look
/// gave — the fingerprint of what its lists would show now, or why it could
/// not look. The real one is the pin resolved and its client; a test hands its own.
pub trait PageRead: Send + Sync {
    fn look(&self) -> (Target, Look);
}

/// The page's watcher: while the page is on screen it asks its target every
/// [`POLL`] and says so only when the lists would differ from what it last
/// saw — a signal to read again, never the rows. One watch at a time: the
/// page looks at one target.
///
/// ponytail: polled — the cluster has no way to push to a desktop app without
/// a `watch` stream per kind and a reconnect dance; the ceiling is one watch
/// per open window on a big namespace, past it a shared informer in the app.
pub struct Following {
    /// The reader of the watched pin: the page's target may be another next time.
    open: Arc<dyn Fn(&KubePin) -> Arc<dyn PageRead> + Send + Sync>,
    changed: KubePageEventSink,
    every: Duration,
    watching: Mutex<Option<Watching>>,
}

/// The one target being watched. Dropping it — another watch, an unfollow —
/// closes the channel its thread waits on, and the thread ends; the sender
/// is kept for nothing but that drop.
struct Watching {
    pin: KubePin,
    _stop: Sender<()>,
}

/// What the watcher last saw: the target, and the look itself.
type Last = (Target, Look);

impl Following {
    /// The page's watcher over the real clusters: each watch resolves its pin
    /// and reads through `Clusters`.
    pub fn new(clusters: Arc<Clusters>, changed: KubePageEventSink) -> Self {
        Self::with(
            Arc::new(move |pin: &KubePin| Arc::new(ClusterPages { pin: pin.clone(), clusters: Arc::clone(&clusters) }) as Arc<dyn PageRead>),
            changed,
            POLL,
        )
    }

    fn with(open: Arc<dyn Fn(&KubePin) -> Arc<dyn PageRead> + Send + Sync>, changed: KubePageEventSink, every: Duration) -> Self {
        Self { open, changed, every, watching: Mutex::default() }
    }

    /// Watches `pin`'s target while the page is on screen. Watching the same
    /// target again changes nothing. The first look stands for the read the
    /// page makes of its own lists after the follow, so nobody is told of it.
    pub fn watch(self: &Arc<Self>, pin: KubePin) {
        let mut watching = lock(&self.watching);
        if watching.as_ref().is_some_and(|watching| same_target(&watching.pin, &pin)) {
            return;
        }
        let (stop, stopped) = mpsc::channel();
        let reader = (self.open)(&pin);
        *watching = Some(Watching { pin, _stop: stop });
        drop(watching);
        let this = Arc::clone(self);
        std::thread::spawn(move || this.watched(reader, &stopped));
    }

    /// Stops watching `pin`'s target. Another target's watch is left alone:
    /// an unfollow from the page just moved may arrive after the next follow.
    pub fn unwatch(&self, pin: &KubePin) {
        let mut watching = lock(&self.watching);
        if watching.as_ref().is_some_and(|watching| same_target(&watching.pin, pin)) {
            *watching = None;
        }
    }

    /// Stops whatever is watched: the page's window is gone, so nobody is
    /// there to tell.
    pub fn stop(&self) {
        *lock(&self.watching) = None;
    }

    fn watched(&self, reader: Arc<dyn PageRead>, stopped: &Receiver<()>) {
        let mut last: Option<Last> = None;
        loop {
            if last.is_some() {
                match stopped.recv_timeout(self.every) {
                    Err(RecvTimeoutError::Timeout) => {}
                    // Never sent: only the drop of the sender ends the watch.
                    Ok(()) => continue,
                    Err(RecvTimeoutError::Disconnected) => return,
                }
            }
            let look = reader.look();
            let news = last.as_ref().is_some_and(|was| *was != look);
            last = Some(look.clone());
            if news {
                let (target, _) = look;
                (self.changed)(KubePageChanged { kubeconfig: target.kubeconfig, context: target.context, namespace: target.namespace });
            }
        }
    }
}

/// The same place of the page, whatever its `writes` says — the page's own
/// pin carries no such word.
fn same_target(a: &KubePin, b: &KubePin) -> bool {
    a.kubeconfig == b.kubeconfig && a.context == b.context && a.namespace == b.namespace
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The real reader: the pin resolved from the files and the client of its context.
struct ClusterPages {
    pin: KubePin,
    clusters: Arc<Clusters>,
}

impl PageRead for ClusterPages {
    fn look(&self) -> (Target, Look) {
        let missed = |error: KubePageError| Look::Missed { code: error.code().to_string(), reason: error.to_string() };
        let place = match place(Some(&self.pin), &self.clusters) {
            Ok(place) => place,
            Err(error) => {
                // A pin that does not resolve names what it said, so an event
                // about it carries the kubeconfig the window has.
                let named = Target {
                    kubeconfig: self.pin.kubeconfig.clone(),
                    context: self.pin.context.clone().unwrap_or_default(),
                    namespace: self.pin.namespace.clone().unwrap_or_default(),
                };
                return (named, missed(error));
            }
        };
        let target = Target { kubeconfig: place.place.config.name.clone(), context: place.place.context.clone(), namespace: place.place.namespace.clone() };
        let now = Utc::now();
        let read = pods_of(&place.api, &place.place.namespace, now)
            .and_then(|pods| Ok(fingerprint(&pods, &deployments_of(&place.api, &place.place.namespace, now)?)));
        let look = match read {
            Ok(fingerprint) => Look::Seen(fingerprint),
            Err(error) => missed(KubePageError::Kube(error)),
        };
        (target, look)
    }
}

/// What the page changes with: the cluster the pin resolved to, as the role's
/// tools see it. The page changes only once the dialog is confirmed, so
/// `writes` is on; every change is backed up and audited in the same store
/// the Settings list reads.
fn pinned<'a>(api: &'a dyn KubeApi, place: &'a Resolved, changes: &'a dyn KubeChanges) -> PinnedCluster<'a> {
    PinnedCluster {
        api,
        namespace: &place.namespace,
        kubeconfig: &place.config.name,
        context: &place.context,
        writes: true,
        production: place.config.production,
        changes: Some(changes),
    }
}

fn restart_call(name: &str) -> ToolCall {
    ToolCall::KubeRolloutRestart(KubeRolloutRestartArgs { kind: "Deployment".into(), name: name.to_string() })
}

fn scale_call(name: &str, replicas: u32) -> ToolCall {
    ToolCall::KubeScale(KubeScaleArgs { kind: "Deployment".into(), name: name.into(), replicas: Some(replicas), ..Default::default() })
}

fn apply_call(manifest: &str) -> ToolCall {
    ToolCall::KubeApply(KubeApplyArgs { manifest: manifest.to_string() })
}

/// A change the page asked for that the role's plan refused: kept as its own
/// error, with the code the window translates, never as the model's prose.
fn change_error(error: ToolError) -> KubePageError {
    match error {
        ToolError::Kube(error) => KubePageError::Kube(error),
        ToolError::KubeBackup(reason) => KubePageError::Backup { reason },
        ToolError::NothingToChange => KubePageError::NotAChange,
        ToolError::InvalidArguments { reason, .. } => KubePageError::Refused { reason },
        other => KubePageError::Refused { reason: other.to_string() },
    }
}

fn change_done(result: ToolResult) -> Result<ChangeDone, KubePageError> {
    match result {
        ToolResult::Kube { text, summary } => Ok(ChangeDone { text, summary }),
        _ => Err(KubePageError::NotAChange),
    }
}

/// Bind the confirmation to the resolved target, request, resource identity
/// and what the user saw. The restart timestamp is generated at execution.
fn reviewed(cluster: &PinnedCluster, place: &Resolved, call: &ToolCall) -> Result<(cluster::DeploymentPlan, String), KubePageError> {
    let plan = cluster::prepare_deployment(cluster, call).map_err(change_error)?;
    let scope = (&place.config, &place.context, &place.cluster, &place.namespace);
    let bytes = serde_json::to_vec(&(scope, call, &plan.uid, &plan.version, &plan.preview))
        .map_err(|error| KubePageError::Refused { reason: error.to_string() })?;
    Ok((plan, blake3::hash(&bytes).to_hex().to_string()))
}

fn preview_change(cluster: PinnedCluster, place: &Resolved, call: ToolCall) -> Result<ChangePreview, KubePageError> {
    let (plan, revision) = reviewed(&cluster, place, &call)?;
    ChangePreview::of(plan.preview, plan.uid, revision).ok_or(KubePageError::NotAChange)
}

fn commit_change(cluster: PinnedCluster, place: &Resolved, call: ToolCall, revision: &str) -> Result<ChangeDone, KubePageError> {
    let (plan, current) = reviewed(&cluster, place, &call)?;
    if current != revision {
        return Err(KubePageError::StalePreview);
    }
    change_done(plan.execute(&cluster).map_err(change_error)?)
}

/// What restarting a deployment would do: the role's own plan, dry run and
/// all — where it is, what happens to it, whether it can be undone.
pub fn restart_preview_of(api: &dyn KubeApi, place: &Resolved, name: &str, changes: &dyn KubeChanges) -> Result<ChangePreview, KubePageError> {
    preview_change(pinned(api, place, changes), place, restart_call(name))
}

/// Restarts a deployment: the backup, the pod template's `restartedAt`, the
/// audit line — the same path `kubeRolloutRestart` takes for the model.
pub fn restart_of(api: &dyn KubeApi, place: &Resolved, name: &str, changes: &dyn KubeChanges, revision: &str) -> Result<ChangeDone, KubePageError> {
    commit_change(pinned(api, place, changes), place, restart_call(name), revision)
}

/// The manifest of a save, checked before the cluster is asked for anything
/// else: the one Deployment in this namespace, at the API version the
/// cluster serves it as.
fn save_check(api: &dyn KubeApi, place: &Resolved, name: &str, manifest: &str) -> Result<(), KubePageError> {
    let asked = save_target(manifest, name, &place.namespace)?;
    let kinds = api.kinds()?;
    let kind = resolve_kind(&kinds, "deployments")?;
    let served = if kind.group.is_empty() { kind.version.clone() } else { format!("{}/{}", kind.group, kind.version) };
    if asked != served {
        return Err(KubePageError::OtherVersion { served, asked });
    }
    Ok(())
}

/// What saving a deployment's manifest would do: one object — that Deployment
/// in the page's namespace — against what the cluster has, as a dry run.
pub fn apply_preview_of(api: &dyn KubeApi, place: &Resolved, name: &str, manifest: &str, changes: &dyn KubeChanges) -> Result<ChangePreview, KubePageError> {
    save_check(api, place, name, manifest)?;
    preview_change(pinned(api, place, changes), place, apply_call(manifest))
}

/// Saves a deployment's manifest: the backup, the server-side apply, the audit line.
pub fn apply_of(api: &dyn KubeApi, place: &Resolved, name: &str, manifest: &str, changes: &dyn KubeChanges, revision: &str) -> Result<ChangeDone, KubePageError> {
    save_check(api, place, name, manifest)?;
    commit_change(pinned(api, place, changes), place, apply_call(manifest), revision)
}

fn scale_preview_of(api: &dyn KubeApi, place: &Resolved, name: &str, replicas: u32, changes: &dyn KubeChanges) -> Result<ChangePreview, KubePageError> {
    preview_change(pinned(api, place, changes), place, scale_call(name, replicas))
}

fn scale_of(api: &dyn KubeApi, place: &Resolved, name: &str, replicas: u32, changes: &dyn KubeChanges, revision: &str) -> Result<ChangeDone, KubePageError> {
    commit_change(pinned(api, place, changes), place, scale_call(name, replicas), revision)
}

pub fn scale_preview(pin: Option<&KubePin>, clusters: &Arc<Clusters>, name: &str, replicas: u32) -> Result<ChangePreview, KubePageError> {
    let found = place(pin, clusters)?;
    scale_preview_of(&found.api, &found.place, name, replicas, &ChangeStore)
}

pub fn scale(pin: Option<&KubePin>, clusters: &Arc<Clusters>, name: &str, replicas: u32, revision: &str) -> Result<ChangeDone, KubePageError> {
    let found = place(pin, clusters)?;
    scale_of(&found.api, &found.place, name, replicas, &ChangeStore, revision)
}

/// What restarting one of the page's deployments would do.
pub fn restart_preview(pin: Option<&KubePin>, clusters: &Arc<Clusters>, name: &str) -> Result<ChangePreview, KubePageError> {
    let found = place(pin, clusters)?;
    restart_preview_of(&found.api, &found.place, name, &ChangeStore)
}

/// Restarts one of the page's deployments.
pub fn restart(pin: Option<&KubePin>, clusters: &Arc<Clusters>, name: &str, revision: &str) -> Result<ChangeDone, KubePageError> {
    let found = place(pin, clusters)?;
    restart_of(&found.api, &found.place, name, &ChangeStore, revision)
}

/// What saving a deployment of the page's namespace would do.
pub fn apply_preview(pin: Option<&KubePin>, clusters: &Arc<Clusters>, name: &str, manifest: &str) -> Result<ChangePreview, KubePageError> {
    let found = place(pin, clusters)?;
    apply_preview_of(&found.api, &found.place, name, manifest, &ChangeStore)
}

/// Saves a deployment of the page's namespace.
pub fn apply(pin: Option<&KubePin>, clusters: &Arc<Clusters>, name: &str, manifest: &str, revision: &str) -> Result<ChangeDone, KubePageError> {
    let found = place(pin, clusters)?;
    apply_of(&found.api, &found.place, name, manifest, &ChangeStore, revision)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::pages::kube::{ListPage, KubeKind};
    use crate::domain::pages::kube_page::KubePageError;
    use crate::domain::ui::ui_text::UiText;
    use serde_json::json;
    use std::sync::Mutex;

    /// A cluster in memory: the kinds it serves, its objects by plural, its
    /// logs by pod — and what it was asked.
    #[derive(Default)]
    struct Fake {
        kinds: Vec<KubeKind>,
        objects: Mutex<Vec<(String, Value)>>,
        logs: Vec<(String, String)>,
        asked: Mutex<Vec<String>>,
    }

    /// RFC 7386, as the server applies a merge patch.
    fn merge(object: &mut Value, patch: &Value) {
        let Some(patch) = patch.as_object() else { return *object = patch.clone() };
        if !object.is_object() {
            *object = json!({});
        }
        for (key, value) in patch {
            if value.is_null() {
                object.as_object_mut().unwrap().shift_remove(key);
            } else {
                merge(&mut object[key], value);
            }
        }
    }

    impl Fake {
        fn with(kinds: &[(&str, &str, &str)]) -> Fake {
            let kinds = kinds
                .iter()
                .map(|(group, kind, plural)| KubeKind { group: group.to_string(), version: "v1".into(), kind: kind.to_string(), plural: plural.to_string(), namespaced: true })
                .collect();
            Fake { kinds, ..Default::default() }
        }

        fn object(mut self, plural: &str, object: Value) -> Fake {
            self.objects.get_mut().unwrap().push((plural.to_string(), object));
            self
        }

        fn log(mut self, pod: &str, text: &str) -> Fake {
            self.logs.push((pod.to_string(), text.to_string()));
            self
        }

        fn asked(&self) -> Vec<String> {
            self.asked.lock().unwrap().clone()
        }

        /// The object as the cluster holds it now.
        fn stored(&self, plural: &str, name: &str) -> Value {
            self.objects
                .lock()
                .unwrap()
                .iter()
                .find(|(one, object)| one == plural && object["metadata"]["name"] == name)
                .map(|(_, object)| object.clone())
                .expect("the object is in the cluster")
        }
    }

    impl KubeApi for Fake {
        fn kinds(&self) -> Result<Vec<KubeKind>, KubeError> {
            Ok(self.kinds.clone())
        }

        fn list(&self, kind: &KubeKind, query: &ListQuery) -> Result<ListPage, KubeError> {
            self.asked.lock().unwrap().push(format!("list {} {:?}", kind.plural, query.namespace));
            let items = self
                .objects
                .lock()
                .unwrap()
                .iter()
                .filter(|(plural, _)| plural == &kind.plural)
                .map(|(_, object)| object.clone())
                .filter(|object| query.namespace.as_ref().is_none_or(|ns| object.pointer("/metadata/namespace").and_then(Value::as_str) == Some(ns)))
                .collect();
            Ok(ListPage { items, ..Default::default() })
        }

        fn get(&self, kind: &KubeKind, namespace: &str, name: &str) -> Result<Value, KubeError> {
            self.asked.lock().unwrap().push(format!("get {} {namespace} {name}", kind.plural));
            self.objects
                .lock()
                .unwrap()
                .iter()
                .find(|(plural, object)| plural == &kind.plural && object["metadata"]["name"] == name && object["metadata"]["namespace"] == namespace)
                .map(|(_, object)| object.clone())
                .ok_or_else(|| KubeError::NotFound(format!("{} \"{name}\" not found", kind.plural)))
        }

        fn logs(&self, namespace: &str, pod: &str, query: &LogQuery) -> Result<String, KubeError> {
            assert_eq!(query.limit_bytes, Some(2 * 1024 * 1024));
            self.asked.lock().unwrap().push(format!("logs {namespace} {pod} {:?} previous={} tail={:?}", query.container, query.previous, query.tail));
            let (_, text) = self.logs.iter().find(|(name, _)| name == pod).expect("a log for the pod");
            Ok(text.clone())
        }

        fn patch(&self, kind: &KubeKind, namespace: &str, name: &str, patch: &Value, dry_run: bool) -> Result<Value, KubeError> {
            let how = if dry_run { " dry" } else { "" };
            self.asked.lock().unwrap().push(format!("patch {} {namespace} {name} {patch}{how}", kind.plural));
            let mut objects = self.objects.lock().unwrap();
            let at = objects
                .iter()
                .position(|(plural, object)| plural == &kind.plural && object["metadata"]["name"] == name && object["metadata"]["namespace"] == namespace)
                .ok_or_else(|| KubeError::NotFound(format!("{} \"{name}\" not found", kind.plural)))?;
            let mut after = objects[at].1.clone();
            merge(&mut after, patch);
            after["metadata"]["generation"] = json!(after["metadata"]["generation"].as_i64().unwrap_or(0) + 1);
            if !dry_run {
                objects[at].1 = after.clone();
            }
            Ok(after)
        }

        fn apply(&self, kind: &KubeKind, namespace: &str, name: &str, document: &Value, dry_run: bool) -> Result<Value, KubeError> {
            let how = if dry_run { " dry" } else { "" };
            self.asked.lock().unwrap().push(format!("apply {} {namespace} {name}{how}", kind.plural));
            let mut objects = self.objects.lock().unwrap();
            let at = objects.iter().position(|(plural, object)| plural == &kind.plural && object["metadata"]["name"] == name && object["metadata"]["namespace"] == namespace);
            let mut after = at.map_or(Value::Null, |at| objects[at].1.clone());
            merge(&mut after, document);
            after["metadata"]["generation"] = json!(after["metadata"]["generation"].as_i64().unwrap_or(0) + 1);
            match at {
                Some(at) if !dry_run => objects[at].1 = after.clone(),
                None if !dry_run => objects.push((kind.plural.clone(), after.clone())),
                _ => {}
            }
            Ok(after)
        }

        fn delete(&self, kind: &KubeKind, namespace: &str, name: &str, dry_run: bool) -> Result<(), KubeError> {
            let how = if dry_run { " dry" } else { "" };
            self.asked.lock().unwrap().push(format!("delete {} {namespace} {name}{how}", kind.plural));
            Ok(())
        }
    }

    fn now() -> DateTime<Utc> {
        "2026-12-16T12:00:00Z".parse().unwrap()
    }

    fn cluster() -> Fake {
        Fake::with(&[("", "Pod", "pods"), ("apps", "Deployment", "deployments")])
            .object(
                "pods",
                json!({
                    "metadata": {"name": "api-7c9", "namespace": "orders", "creationTimestamp": "2026-12-16T11:55:00Z"},
                    "spec": {"nodeName": "node-1", "containers": [{"name": "app"}, {"name": "proxy"}]},
                    "status": {"phase": "Running", "containerStatuses": [{"name": "app", "ready": true, "restartCount": 0}, {"name": "proxy", "ready": true, "restartCount": 0}]}
                }),
            )
            .object(
                "pods",
                json!({
                    "metadata": {"name": "api-0", "namespace": "orders", "creationTimestamp": "2026-12-16T11:59:00Z"},
                    "spec": {"containers": [{"name": "app"}]},
                    "status": {"phase": "Pending", "containerStatuses": []}
                }),
            )
            .object("pods", json!({"metadata": {"name": "other-1", "namespace": "billing"}, "spec": {"containers": [{"name": "app"}]}}))
            .object(
                "deployments",
                json!({
                    "apiVersion": "apps/v1",
                    "kind": "Deployment",
                    "metadata": {"name": "api", "namespace": "orders", "uid": "api-uid", "resourceVersion": "23", "generation": 2, "creationTimestamp": "2026-12-16T11:00:00Z"},
                    "spec": {"replicas": 2},
                    "status": {"observedGeneration": 2, "replicas": 2, "updatedReplicas": 2, "availableReplicas": 2, "readyReplicas": 2}
                }),
            )
            .log("api-7c9", "line one\nline two\n")
    }

    #[test]
    fn the_lists_are_the_pins_namespace_only() {
        let fake = cluster();
        let pods = pods_of(&fake, "orders", now()).unwrap();
        assert_eq!(pods.iter().map(|p| p.name.as_str()).collect::<Vec<_>>(), ["api-7c9", "api-0"], "another namespace's pod came along");
        assert_eq!((pods[0].ready.as_str(), pods[0].status.as_str()), ("2/2", "Running"));
        assert_eq!((pods[1].status.as_str(), pods[1].problem), ("Pending", false));

        let deployments = deployments_of(&fake, "orders", now()).unwrap();
        assert_eq!(deployments.len(), 1);
        assert_eq!((deployments[0].ready.as_str(), deployments[0].stuck), ("2/2", false));
        assert_eq!(fake.asked(), ["list pods Some(\"orders\")", "list deployments Some(\"orders\")"]);
    }

    #[test]
    fn a_pods_sheet_and_manifest_come_from_one_read() {
        let fake = cluster();
        let detail = pod_of(&fake, "orders", "api-7c9", now()).unwrap();
        assert_eq!((detail.name.as_str(), detail.container.as_deref()), ("api-7c9", Some("app")));
        assert!(detail.findings.is_empty(), "{:?}", detail.findings);

        let manifest = manifest_of(&fake, "orders", "api").unwrap();
        assert!(manifest.contains("kind: Deployment") && manifest.contains("replicas: 2"), "{manifest}");
        assert!(!manifest.contains("status") && !manifest.contains("generation"), "{manifest}");

        let missing = pod_of(&fake, "orders", "nope", now()).unwrap_err();
        assert!(matches!(missing, KubePageError::Kube(KubeError::NotFound(_))), "{missing}");
        assert!(matches!(manifest_of(&fake, "orders", "nope"), Err(KubePageError::Kube(KubeError::NotFound(_)))));
    }

    #[test]
    fn a_log_read_asks_for_the_container_tail_and_previous_it_means() {
        let fake = cluster();
        let logs = logs_of(&fake, "orders", "api-7c9", None, None, None).unwrap();
        assert_eq!((logs.container.as_str(), logs.text.as_str()), ("app", "line one\nline two\n"));
        assert_eq!(logs.containers, ["app", "proxy"]);
        assert!(!logs.previous, "a container that never restarted has no earlier log");
        assert_eq!(
            fake.asked().last().unwrap(),
            "logs orders api-7c9 Some(\"app\") previous=false tail=Some(500)",
            "the default tail is the page's own"
        );

        let previous = logs_of(&fake, "orders", "api-7c9", Some("proxy"), Some(true), Some(100_000)).unwrap();
        assert_eq!((previous.container.as_str(), previous.previous), ("proxy", true));
        assert_eq!(fake.asked().last().unwrap(), "logs orders api-7c9 Some(\"proxy\") previous=true tail=Some(5000)");

        let zero = logs_of(&fake, "orders", "api-7c9", None, Some(false), Some(0)).unwrap();
        assert_eq!(zero.container, "app");
        assert_eq!(fake.asked().last().unwrap(), "logs orders api-7c9 Some(\"app\") previous=false tail=Some(1)");

        let wrong = logs_of(&fake, "orders", "api-7c9", Some("sidecar"), None, None).unwrap_err();
        assert!(wrong.to_string().contains("has no container sidecar"), "{wrong}");
        assert_eq!(fake.asked().last().unwrap(), "get pods orders api-7c9", "a container the pod lacks never reaches the cluster");
    }

    /// A pod whose container restarted: the log the page opens on by itself is
    /// the one before the restart, as the pod says.
    #[test]
    fn a_restarted_container_opens_on_its_previous_log_unless_the_window_says_otherwise() {
        let fake = Fake::with(&[("", "Pod", "pods")])
            .object(
                "pods",
                json!({
                    "metadata": {"name": "api-7ca", "namespace": "orders"},
                    "spec": {"containers": [{"name": "app"}]},
                    "status": {"phase": "Running", "containerStatuses": [{
                        "name": "app", "ready": false, "restartCount": 4,
                        "state": {"waiting": {"reason": "CrashLoopBackOff"}},
                        "lastState": {"terminated": {"reason": "Error", "exitCode": 1}}
                    }]}
                }),
            )
            .log("api-7ca", "panic: boom\n");
        let opened = logs_of(&fake, "orders", "api-7ca", None, None, None).unwrap();
        assert!(opened.previous, "the pod's own word: its previous log explains it");
        assert_eq!(fake.asked().last().unwrap(), "logs orders api-7ca Some(\"app\") previous=true tail=Some(500)");
        let own = logs_of(&fake, "orders", "api-7ca", None, Some(false), None).unwrap();
        assert!(!own.previous, "the window's toggle wins");
        assert_eq!(fake.asked().last().unwrap(), "logs orders api-7ca Some(\"app\") previous=false tail=Some(500)");
    }

    #[test]
    fn a_page_with_no_cluster_says_which_part_is_missing() {
        let clusters = Arc::new(Clusters::default());
        let refused = pods(None, &clusters).unwrap_err();
        assert_eq!(refused.to_string(), "no kubeconfig is picked for the Kubernetes page");
        assert_eq!(refused.code(), "kube_page.not_set");
        let unknown = KubePin { kubeconfig: "gone".into(), ..Default::default() };
        crate::testing::with_app_dir("kube-page-no-cluster", || {
            assert_eq!(pods(Some(&unknown), &clusters).unwrap_err().to_string(), "no kubeconfig is picked for the Kubernetes page");
            assert!(matches!(setup(Some(&unknown), &clusters).unwrap(), PageSetup::NotSet));
        });
    }

    /// Where the page's pin resolved to, as a change sees it.
    fn resolved() -> Resolved {
        Resolved {
            config: crate::domain::ui::settings::Kubeconfig { name: "prod".into(), path: "/k/prod".into(), production: false },
            context: "eks".into(),
            cluster: "eks".into(),
            namespace: "orders".into(),
        }
    }

    /// A store whose disk is full: the backup fails, and nothing is changed.
    struct Full;

    impl KubeChanges for Full {
        fn backup(&self, _: &crate::domain::pages::kube::KubeChange, _: &Value) -> Result<(), String> {
            Err("no space left".into())
        }
        fn audit(&self, _: &crate::domain::pages::kube::KubeChange) -> Result<(), String> {
            Ok(())
        }
        fn load(&self, _: &str) -> Result<(crate::domain::pages::kube::KubeChange, Value), String> {
            Err("none".into())
        }
        fn history(&self) -> Result<Vec<crate::domain::pages::kube::KubeChange>, String> {
            Ok(Vec::new())
        }
    }

    #[test]
    fn a_confirmation_only_applies_to_the_reviewed_target_request_and_version() {
        let fake = cluster();
        let mut place = resolved();
        let reviewed = scale_preview_of(&fake, &place, "api", 0, &Full).unwrap();
        let rejected = |place: &Resolved, count| {
            assert!(matches!(scale_of(&fake, place, "api", count, &Full, &reviewed.revision), Err(KubePageError::StalePreview)));
        };
        rejected(&place, 1);
        place.cluster = "another".into();
        rejected(&place, 0);
        place = resolved();
        fake.objects.lock().unwrap().iter_mut().find(|(kind, _)| kind == "deployments").unwrap().1["metadata"]["resourceVersion"] = json!("24");
        rejected(&place, 0);
        assert!(fake.asked().iter().all(|one| !one.starts_with("patch") || one.ends_with("dry")));
    }

    #[test]
    fn a_deleted_deployment_cannot_be_recreated_by_the_editor() {
        let fake = cluster();
        let manifest = manifest_of(&fake, "orders", "api").unwrap();
        fake.objects.lock().unwrap().retain(|(kind, _)| kind != "deployments");
        assert!(matches!(apply_preview_of(&fake, &resolved(), "api", &manifest, &Full), Err(KubePageError::Kube(KubeError::NotFound(_)))));
        assert!(fake.asked().iter().all(|one| !one.starts_with("apply") || one.ends_with("dry")));
    }

    #[test]
    fn scaling_only_changes_replicas_after_preview_and_records_the_change() {
        crate::testing::with_app_dir("kube-page-scale", || {
            let fake = cluster();
            let place = resolved();
            let preview = scale_preview_of(&fake, &place, "api", 0, &ChangeStore).unwrap();
            assert_eq!(preview.summary, "Deployment/api: 2 → 0 replicas");
            assert_eq!(fake.stored("deployments", "api")["spec"]["replicas"], 2);
            assert!(crate::services::pages::kube_changes::list().unwrap().is_empty());

            scale_of(&fake, &place, "api", 0, &ChangeStore, &preview.revision).unwrap();
            assert_eq!(fake.stored("deployments", "api")["spec"]["replicas"], 0);
            let history = crate::services::pages::kube_changes::list().unwrap();
            assert_eq!(history.len(), 1);
            assert_eq!(history[0].tool, "kubeScale");
        });
    }

    #[test]
    fn a_restart_is_previewed_then_backed_up_and_audited() {
        crate::testing::with_app_dir("kube-page-restart", || {
            let fake = cluster();
            let place = resolved();
            let preview = restart_preview_of(&fake, &place, "api", &ChangeStore).unwrap();
            assert_eq!(preview.place, "context eks · namespace orders");
            assert_eq!(preview.summary, "Deployment/api: rollout restart — every pod is replaced");
            assert!(preview.notes.iter().any(|note| note.contains("Cannot be undone")), "{:?}", preview.notes);
            assert!(!preview.production);
            assert!(preview.diffs.is_empty(), "a restart has no diff");
            assert!(crate::services::pages::kube_changes::list().unwrap().is_empty(), "a preview changes nothing");
            assert!(fake.asked().iter().any(|one| one.starts_with("patch deployments orders api") && one.ends_with("dry")), "{:?}", fake.asked());
            assert!(!fake.asked().iter().any(|one| one.starts_with("patch") && !one.ends_with("dry")), "{:?}", fake.asked());

            let done = restart_of(&fake, &place, "api", &ChangeStore, &preview.revision).unwrap();
            assert_eq!(done.summary, "rollout restart — every pod is replaced");
            assert!(done.text.contains("Deployment/api in namespace orders"), "{}", done.text);
            let stamped = fake.stored("deployments", "api");
            assert!(stamped["spec"]["template"]["metadata"]["annotations"]["kubectl.kubernetes.io/restartedAt"].is_string(), "{stamped}");
            let history = crate::services::pages::kube_changes::list().unwrap();
            assert_eq!(history.len(), 1);
            assert_eq!(
                (history[0].tool.as_str(), history[0].name.as_str(), history[0].namespace.as_str(), history[0].kubeconfig.as_str()),
                ("kubeRolloutRestart", "api", "orders", "prod")
            );
            assert!(done.text.contains(&history[0].id), "the answer names the change: {}", done.text);
        });
    }

    #[test]
    fn a_literal_env_edit_is_visible_in_the_editor_but_hidden_in_chat() {
        let fake = cluster();
        let place = resolved();
        {
            let mut objects = fake.objects.lock().unwrap();
            let (_, deployment) = objects.iter_mut().find(|(kind, _)| kind == "deployments").unwrap();
            deployment["spec"]["template"] = json!({"spec": {"containers": [
                {"name": "api", "env": [{"name": "PASSWORD", "value": "old-example"}]}
            ]}});
        }
        let manifest = manifest_of(&fake, "orders", "api").unwrap().replace("old-example", "new-example");
        let preview = apply_preview_of(&fake, &place, "api", &manifest, &Full).unwrap();
        let diff = &preview.diffs[0].unified;
        assert!(diff.contains("old-example") && diff.contains("new-example"));
        let chat = cluster::preview_of(Some(pinned(&fake, &place, &Full)), &apply_call(&manifest)).unwrap();
        let card = serde_json::to_string(&chat).unwrap();
        assert!(!card.contains("old-example") && !card.contains("new-example"));
    }

    #[test]
    fn saving_a_deployment_shows_its_diff_then_applies_and_is_listed() {
        crate::testing::with_app_dir("kube-page-apply", || {
            let fake = cluster();
            let place = resolved();
            let manifest = manifest_of(&fake, "orders", "api").unwrap().replace("replicas: 2", "replicas: 3");
            assert!(manifest.contains("replicas: 3"), "{manifest}");
            let preview = apply_preview_of(&fake, &place, "api", &manifest, &ChangeStore).unwrap();
            assert!(preview.summary.starts_with("Deployment/api: update (+1 −1 lines"), "{}", preview.summary);
            assert!(preview.notes.iter().any(|note| note.contains("Can be undone")), "{:?}", preview.notes);
            assert_eq!(preview.diffs.len(), 1);
            let diff = &preview.diffs[0];
            assert_eq!((diff.title.as_str(), diff.lines_added, diff.lines_removed), ("Deployment/api", 1, 1));
            assert!(diff.unified.contains("-  replicas: 2") && diff.unified.contains("+  replicas: 3"), "{}", diff.unified);
            assert!(crate::services::pages::kube_changes::list().unwrap().is_empty(), "a preview changes nothing");

            let done = apply_of(&fake, &place, "api", &manifest, &ChangeStore, &preview.revision).unwrap();
            assert_eq!(done.summary, "update (+1 −1 lines)");
            assert_eq!(fake.stored("deployments", "api")["spec"]["replicas"], 3);
            let history = crate::services::pages::kube_changes::list().unwrap();
            assert_eq!((history.len(), history[0].tool.as_str()), (1, "kubeApply"));
            assert!(done.text.contains(&history[0].id), "{}", done.text);
        });
    }

    /// A manifest that is not this Deployment, in this namespace, with real
    /// values: refused before the cluster is asked and before a backup exists.
    #[test]
    fn a_manifest_that_is_not_this_deployment_never_reaches_the_cluster() {
        crate::testing::with_app_dir("kube-page-save-refused", || {
            let fake = cluster();
            let place = resolved();
            let manifest = |kind: &str, name: &str, namespace: &str, spec: &str| {
                format!("apiVersion: apps/v1\nkind: {kind}\nmetadata: {{name: {name}{namespace}}}\n{spec}")
            };
            let cases = [
                (manifest("ConfigMap", "api", "", ""), "kube_page.not_the_deployment"),
                (manifest("Namespace", "kube-system", "", ""), "kube_page.not_the_deployment"),
                (manifest("Deployment", "other", "", "spec: {replicas: 2}\n"), "kube_page.not_the_deployment"),
                (format!("{}---\n{}", manifest("Deployment", "api", "", ""), manifest("Deployment", "api", "", "")), "kube_page.not_the_deployment"),
                (manifest("Deployment", "api", ", namespace: billing", "spec: {replicas: 2}\n"), "kube_page.other_namespace"),
                (
                    manifest("Deployment", "api", "", "spec: {template: {spec: {containers: [{name: app, env: [{name: T, value: '<redacted>'}]}]}}}\n"),
                    "kube_page.placeholder",
                ),
                ("apiVersion: [unclosed\n".to_string(), "kube_page.bad_manifest"),
            ];
            for (text, wanted) in &cases {
                let preview = apply_preview_of(&fake, &place, "api", text, &ChangeStore).unwrap_err();
                assert_eq!(preview.code(), *wanted, "{preview}");
                let done = apply_of(&fake, &place, "api", text, &ChangeStore, "").unwrap_err();
                assert_eq!(done.code(), *wanted, "{done}");
            }
            let stale = "apiVersion: apps/v1beta1\nkind: Deployment\nmetadata: {name: api}\nspec: {replicas: 2}\n";
            let wrong_version = apply_preview_of(&fake, &place, "api", stale, &ChangeStore).unwrap_err();
            assert_eq!(wrong_version.code(), "kube_page.other_version");
            assert_eq!(wrong_version.to_string(), "the cluster serves Deployment as apiVersion apps/v1, and the manifest says apps/v1beta1");
            assert_eq!(apply_of(&fake, &place, "api", stale, &ChangeStore, "").unwrap_err().code(), "kube_page.other_version");
            assert!(crate::services::pages::kube_changes::list().unwrap().is_empty(), "no backup for a refused save");
            assert!(!fake.asked().iter().any(|one| one.starts_with("patch") || one.starts_with("apply")), "{:?}", fake.asked());
        });
    }

    #[test]
    fn saving_an_unchanged_manifest_changes_nothing_and_writes_no_backup() {
        crate::testing::with_app_dir("kube-page-save-unchanged", || {
            let fake = cluster();
            let place = resolved();
            let manifest = manifest_of(&fake, "orders", "api").unwrap();
            let refused = apply_preview_of(&fake, &place, "api", &manifest, &ChangeStore).unwrap_err();
            assert_eq!(refused.code(), "kube_page.not_a_change");
            assert_eq!(refused.to_string(), "nothing to change: the cluster already has this deployment as the manifest says");
            assert_eq!(apply_of(&fake, &place, "api", &manifest, &ChangeStore, "").unwrap_err().code(), "kube_page.not_a_change");
            assert!(crate::services::pages::kube_changes::list().unwrap().is_empty());
        });
    }

    #[test]
    fn the_production_mark_and_the_clusters_own_refusals_reach_the_page() {
        let fake = cluster();
        let mut place = resolved();
        assert!(!restart_preview_of(&fake, &place, "api", &Full).unwrap().production);
        place.config.production = true;
        assert!(restart_preview_of(&fake, &place, "api", &Full).unwrap().production, "the mark of the kubeconfig is on the dialog");

        let missing = restart_preview_of(&fake, &place, "nope", &Full).unwrap_err();
        assert_eq!(missing.code(), "kube.not_found");
        assert!(matches!(missing, KubePageError::Kube(KubeError::NotFound(_))), "{missing}");
    }

    #[test]
    fn a_backup_that_cannot_be_written_changes_nothing() {
        let fake = cluster();
        let preview = restart_preview_of(&fake, &resolved(), "api", &Full).unwrap();
        let refused = restart_of(&fake, &resolved(), "api", &Full, &preview.revision).unwrap_err();
        assert_eq!(refused.code(), "kube_page.backup");
        assert!(refused.to_string().contains("no space left"), "{refused}");
        assert!(!fake.asked().iter().any(|one| one.starts_with("patch") && !one.ends_with("dry")), "{:?}", fake.asked());
        assert!(fake.stored("deployments", "api")["spec"]["template"].is_null(), "the restart happened without a backup");
    }

    // ---------------------------------------------------------------- watching

    fn eventually(limit: Duration, done: impl Fn() -> bool) -> bool {
        let deadline = std::time::Instant::now() + limit;
        while std::time::Instant::now() < deadline {
            if done() {
                return true;
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        done()
    }

    /// The page's lists as the watcher reads them: whatever the test last put here.
    #[derive(Clone)]
    struct Reading {
        state: Arc<Mutex<(Target, Look)>>,
        asked: Arc<std::sync::atomic::AtomicUsize>,
    }

    impl PageRead for Reading {
        fn look(&self) -> (Target, Look) {
            self.asked.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            let (target, look) = &*self.state.lock().unwrap();
            (target.clone(), look.clone())
        }
    }

    impl Reading {
        fn asked(&self) -> usize {
            self.asked.load(std::sync::atomic::Ordering::SeqCst)
        }
        fn seen(&self, look: Look) {
            self.state.lock().unwrap().1 = look;
        }
    }

    fn seen(fingerprint: &str) -> Look {
        Look::Seen(fingerprint.to_string())
    }

    fn missed() -> Look {
        Look::Missed { code: "kube.unreachable".into(), reason: "the cluster did not answer".into() }
    }

    fn watched_pin() -> KubePin {
        KubePin { kubeconfig: "prod".into(), context: Some("eks".into()), namespace: Some("orders".into()), writes: false }
    }

    /// A watcher over a reader the test steers, and what it told the window.
    fn following() -> (Arc<Following>, Reading, Arc<Mutex<Vec<KubePageChanged>>>) {
        let target = Target { kubeconfig: "prod".into(), context: "eks".into(), namespace: "orders".into() };
        let reading = Reading { state: Arc::new(Mutex::new((target, seen("a")))), asked: Arc::new(std::sync::atomic::AtomicUsize::new(0)) };
        let heard = Arc::new(Mutex::new(Vec::new()));
        let events = Arc::clone(&heard);
        let sink: KubePageEventSink = Arc::new(move |event| heard.lock().unwrap().push(event));
        let reader = reading.clone();
        let following = Following::with(Arc::new(move |_| Arc::new(reader.clone()) as Arc<dyn PageRead>), sink, Duration::from_millis(10));
        (Arc::new(following), reading, events)
    }

    #[test]
    fn changing_context_is_news_even_when_both_lists_match() {
        let (following, reading, events) = following();
        following.watch(watched_pin());
        assert!(eventually(Duration::from_secs(5), || reading.asked() >= 2));
        reading.state.lock().unwrap().0.context = "other".into();
        assert!(eventually(Duration::from_secs(5), || events.lock().unwrap().iter().any(|e| e.context == "other")));
        following.stop();
    }

    #[test]
    fn the_watcher_speaks_only_of_a_change_and_stops_when_told() {
        let (following, reading, events) = following();
        following.watch(watched_pin());
        assert!(eventually(Duration::from_secs(5), || reading.asked() >= 3), "it looks");
        assert!(events.lock().unwrap().is_empty(), "an unchanged target says nothing: {:?}", events.lock().unwrap());
        reading.seen(seen("b"));
        assert!(eventually(Duration::from_secs(5), || events.lock().unwrap().len() == 1), "a change is said once");
        let said = events.lock().unwrap()[0].clone();
        assert_eq!((said.kubeconfig.as_str(), said.context.as_str(), said.namespace.as_str()), ("prod", "eks", "orders"));
        let ticks = reading.asked();
        assert!(eventually(Duration::from_secs(5), || reading.asked() >= ticks + 2), "it looks again");
        assert_eq!(events.lock().unwrap().len(), 1, "the same picture is said once, not every tick");

        following.unwatch(&watched_pin());
        std::thread::sleep(Duration::from_millis(40));
        let after = reading.asked();
        std::thread::sleep(Duration::from_millis(80));
        assert_eq!(reading.asked(), after, "an unfollowed watch asks nothing more");
    }

    #[test]
    fn watching_the_same_target_again_changes_nothing_and_another_replaces_the_watch() {
        let (following, reading, events) = following();
        following.watch(watched_pin());
        assert!(eventually(Duration::from_secs(5), || reading.asked() >= 2), "it looks");
        let ticks = reading.asked();
        following.watch(watched_pin());
        assert!(eventually(Duration::from_secs(5), || reading.asked() >= ticks + 2), "the same target keeps ticking");
        reading.seen(seen("b"));
        assert!(eventually(Duration::from_secs(5), || events.lock().unwrap().len() == 1), "said once");
        std::thread::sleep(Duration::from_millis(60));
        assert_eq!(events.lock().unwrap().len(), 1, "not twice for the same target");
        // Followed again while the page redraws: the running watch keeps its
        // last look, so a change right then is still news.
        reading.seen(seen("c"));
        following.watch(watched_pin());
        assert!(eventually(Duration::from_secs(5), || events.lock().unwrap().len() == 2), "a watched change is not lost to a repeated follow");

        let other = KubePin { namespace: Some("billing".into()), ..watched_pin() };
        *reading.state.lock().unwrap() = (Target { kubeconfig: "prod".into(), context: "eks".into(), namespace: "billing".into() }, seen("c"));
        following.watch(other.clone());
        let ticks = reading.asked();
        assert!(eventually(Duration::from_secs(5), || reading.asked() >= ticks + 3), "the other target is watched");
        assert_eq!(events.lock().unwrap().len(), 2, "the first look of another watch is the page's own read");
        reading.seen(seen("d"));
        assert!(eventually(Duration::from_secs(5), || events.lock().unwrap().len() == 3), "a change there is said");
        assert_eq!(events.lock().unwrap()[2].namespace, "billing");
        following.unwatch(&other);
    }

    #[test]
    fn an_unfollow_of_another_target_leaves_this_watch_alone() {
        let (following, reading, events) = following();
        following.watch(watched_pin());
        assert!(eventually(Duration::from_secs(5), || reading.asked() >= 2), "it looks");
        following.unwatch(&KubePin { namespace: Some("billing".into()), ..watched_pin() });
        reading.seen(seen("b"));
        assert!(eventually(Duration::from_secs(5), || events.lock().unwrap().len() == 1), "still watching");
        following.unwatch(&watched_pin());
    }

    #[test]
    fn a_look_that_cannot_be_read_is_news_once_and_then_silent() {
        let (following, reading, events) = following();
        following.watch(watched_pin());
        assert!(eventually(Duration::from_secs(5), || reading.asked() >= 2), "it looks");
        reading.seen(missed());
        assert!(eventually(Duration::from_secs(5), || events.lock().unwrap().len() == 1), "a failed look is said — the window may show it");
        let ticks = reading.asked();
        assert!(eventually(Duration::from_secs(5), || reading.asked() >= ticks + 3));
        assert_eq!(events.lock().unwrap().len(), 1, "the same failure every tick is no news");
        reading.seen(seen("a"));
        assert!(eventually(Duration::from_secs(5), || events.lock().unwrap().len() == 2), "the answer coming back is news too");
        following.unwatch(&watched_pin());
    }

    #[test]
    fn a_stop_ends_the_watch_whatever_it_is_of() {
        let (following, reading, _) = following();
        following.watch(watched_pin());
        assert!(eventually(Duration::from_secs(5), || reading.asked() >= 2), "it looks");
        following.stop();
        std::thread::sleep(Duration::from_millis(40));
        let after = reading.asked();
        std::thread::sleep(Duration::from_millis(80));
        assert_eq!(reading.asked(), after, "a stopped watch asks nothing more");
    }

    #[test]
    fn the_readers_first_look_is_the_page_s_own_and_a_pin_that_does_not_resolve_is_named() {
        crate::testing::with_app_dir("kube-page-watch-unresolved", || {
            let reader = ClusterPages {
                pin: KubePin { kubeconfig: "gone".into(), context: None, namespace: Some("orders".into()), writes: false },
                clusters: Arc::new(Clusters::default()),
            };
            let (target, look) = reader.look();
            assert_eq!(target, Target { kubeconfig: "gone".into(), context: String::new(), namespace: "orders".into() });
            assert!(matches!(look, Look::Missed { .. }), "a kubeconfig not on disk does not look: {look:?}");
        });
    }
}

//! The Kubernetes page's view of a cluster (`docs/82-kubernetes-page.md`):
//! rows of pods and deployments, one pod's containers and findings, and the
//! YAML a deployment is edited as. Pure: `services::pages::kube_page` fetches, this
//! shapes — with the words the role's tables already use (`kube_view`), so
//! the page and a chat call the same pod `CrashLoopBackOff`.

use std::sync::Arc;

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::domain::pages::kube::{declared, KubeError, KubeSetup, Reach};
use crate::domain::pages::kube_view::{self, Rollout};
use crate::domain::ui::settings::SettingsError;
use crate::domain::chat::tools::ToolPreview;
use crate::domain::ui::ui_text::UiText;

/// One row of the pod list: what `kubectl get pods` says, as data.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PodRow {
    pub name: String,
    /// `ready/total` containers.
    pub ready: String,
    pub status: String,
    pub restarts: i64,
    pub age: String,
    /// Something is wrong with it, as `pod_findings` sees it — the row is marked.
    pub problem: bool,
    /// The Deployment that runs it, when a ReplicaSet of one does: the page nests the
    /// pod under it. A pod of its own (a bare pod, a Job's, a StatefulSet's) has none.
    pub owner: Option<String>,
}

/// One row of the deployment list.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeploymentRow {
    pub uid: String,
    pub name: String,
    /// `ready/desired` replicas.
    pub ready: String,
    pub replicas: i64,
    pub up_to_date: i64,
    pub available: i64,
    pub age: String,
    /// Where its rollout stands, in `kube_view::rollout`'s words.
    pub rollout: String,
    /// The controller gave up (`Rollout::Stuck`): waiting longer changes nothing.
    pub stuck: bool,
}

/// What the page's lists would show, as one text: two reads with the same
/// text draw the same lists. Ages are left out — a minute passing is not
/// news, and the rows the window holds grow no younger from it. The order is
/// the server's, which is by name.
pub fn fingerprint(pods: &[PodRow], deployments: &[DeploymentRow]) -> String {
    let mut out = String::new();
    for pod in pods {
        out.push_str(&format!(
            "p:{}|{}|{}|{}|{}|{}\n",
            pod.name,
            pod.ready,
            pod.status,
            pod.restarts,
            pod.problem,
            pod.owner.as_deref().unwrap_or("")
        ));
    }
    for one in deployments {
        out.push_str(&format!(
            "d:{}|{}|{}|{}|{}|{}|{}\n",
            one.uid, one.name, one.ready, one.up_to_date, one.available, one.rollout, one.stuck
        ));
    }
    out
}

/// The page's lists would differ from what the window drew: read them again.
/// It names the target it is about — the kubeconfig by name, the context and
/// namespace as they resolved — since an event outlives the page that asked
/// for it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KubePageChanged {
    pub kubeconfig: String,
    pub context: String,
    pub namespace: String,
}

pub type KubePageEventSink = Arc<dyn Fn(KubePageChanged) + Send + Sync>;

/// What a look of the page's watcher gave: the fingerprint of what the lists
/// would show, or why it could not look. Two looks that differ either way
/// are news to the window.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Look {
    Seen(String),
    /// Not read: the page error's code and sentence.
    Missed { code: String, reason: String },
}

/// A pod as its sheet shows it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PodDetail {
    pub name: String,
    pub status: String,
    pub ready: String,
    pub restarts: i64,
    pub age: String,
    pub node: String,
    /// What is wrong with it, one line per fact — none for a healthy pod.
    pub findings: Vec<String>,
    pub containers: Vec<String>,
    /// The container whose log the panel opens on, when it has any — and
    /// whether the log before its last restart is the one to read.
    pub container: Option<String>,
    pub previous: bool,
}

/// One container's log, and the containers the panel offers beside it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PodLogs {
    pub containers: Vec<String>,
    pub container: String,
    pub previous: bool,
    pub text: String,
}

/// What a change from the page would do, for the dialog that asks first:
/// the role's own plan — dry run and all — as data.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangePreview {
    pub uid: String,
    pub revision: String,
    /// `context eks · namespace orders` — the first thing read before agreeing.
    pub place: String,
    /// `Deployment/api: rollout restart — every pod is replaced`.
    pub summary: String,
    /// What else to know first: whether it can be undone, what would put it back.
    pub notes: Vec<String>,
    /// The user marked this kubeconfig as production.
    pub production: bool,
    /// The line-by-line difference of each object, where the words do not say it all.
    pub diffs: Vec<PreviewDiff>,
}

/// One object's difference, as the dialog shows it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewDiff {
    /// `Deployment/api`.
    pub title: String,
    pub lines_added: u32,
    pub lines_removed: u32,
    /// The unified diff itself.
    pub unified: String,
    pub truncated: bool,
}

/// What a change from the page did, in the words the audit line was made of.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangeDone {
    pub text: String,
    pub summary: String,
}

impl ChangePreview {
    /// The role's preview as the dialog draws it; `None` for a call that is
    /// no change at all.
    pub fn of(preview: ToolPreview, uid: String, revision: String) -> Option<ChangePreview> {
        let ToolPreview::Change { place, summary, notes, production, diffs } = preview else { return None };
        Some(ChangePreview {
            uid,
            revision,
            place,
            summary,
            notes,
            production,
            diffs: diffs
                .into_iter()
                .map(|one| PreviewDiff {
                    title: one.title,
                    lines_added: one.diff.lines_added,
                    lines_removed: one.diff.lines_removed,
                    unified: one.diff.unified_diff,
                    truncated: one.diff.truncated,
                })
                .collect(),
        })
    }
}

/// What the page says about its target: the chat's `KubeSetup` as data for
/// the window.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum PageSetup {
    /// No kubeconfig is picked yet.
    NotSet,
    /// Picked, but its file is gone.
    Missing { kubeconfig: String },
    /// The file is not a kubeconfig this client can read.
    Unreadable { kubeconfig: String, reason: String },
    /// The context the page is pinned to is not in the file — `None` when it
    /// names none and the file has no current context either.
    NoContext { kubeconfig: String, context: Option<String> },
    /// A cluster: where, and what it answered when asked.
    Pinned {
        kubeconfig: String,
        /// The user marked this kubeconfig's clusters as production.
        production: bool,
        context: String,
        cluster: String,
        namespace: String,
        /// The API server's version, when it answered.
        version: Option<String>,
        /// Why it did not answer, when it did not.
        unreachable: Option<String>,
    },
}

/// Why the page's read or change did not happen.
#[derive(Debug, thiserror::Error)]
pub enum KubePageError {
    /// No kubeconfig is picked for the page yet.
    #[error("no kubeconfig is picked for the Kubernetes page")]
    NotSet,
    /// Picked, but its file is gone.
    #[error("the kubeconfig \"{name}\" is not on disk: {path}")]
    Missing { name: String, path: String },
    /// The file is not a kubeconfig this client can read.
    #[error("the kubeconfig \"{name}\" could not be read: {reason}")]
    Unreadable { name: String, reason: String },
    /// The context the page is pinned to is not in the file.
    #[error("the context {context} is not in the kubeconfig \"{name}\"")]
    NoContext { name: String, context: String },
    /// No context is named and the file has no current one.
    #[error("the kubeconfig \"{name}\" names no current context")]
    NoCurrentContext { name: String },
    /// A container this pod does not have — a menu left over from another pod.
    #[error("{pod} has no container {asked}: its containers are {has}")]
    NoContainer { pod: String, asked: String, has: String },
    /// A pod that has no container yet.
    #[error("{pod} has no container yet")]
    NoContainers { pod: String },
    /// The manifest a save sent is not YAML this client can read.
    #[error("the manifest is not YAML: {reason}")]
    BadManifest { reason: String },
    /// The manifest is not the one Deployment the page edits.
    #[error("the page saves only Deployment/{name}, and this manifest is {found}")]
    NotTheDeployment { name: String, found: String },
    /// The manifest lacks the fields every object of it needs.
    #[error("every object needs apiVersion, kind and metadata.name")]
    MissingFields,
    /// The manifest says the object is another API version than the cluster serves.
    #[error("the cluster serves Deployment as apiVersion {served}, and the manifest says {asked}")]
    OtherVersion { served: String, asked: String },
    /// The manifest puts its object into another namespace.
    #[error("this manifest names namespace {other}, and the page saves only into {namespace}")]
    OtherNamespace { other: String, namespace: String },
    /// The manifest carries the placeholder a hidden value is shown as.
    #[error("this manifest has `{placeholder}` in place of a value — that is what the model is shown, not a value: write the real one, or leave the field out")]
    Placeholder { placeholder: String },
    /// The change's own plan refused it, in the plan's words.
    #[error("{reason}")]
    Refused { reason: String },
    /// The backup that makes a change undoable could not be written.
    #[error("nothing was changed: the change could not be recorded — {reason}")]
    Backup { reason: String },
    /// A call that turned out to change nothing at all — the cluster already
    /// has the object the manifest describes.
    #[error("nothing to change: the cluster already has this deployment as the manifest says")]
    NotAChange,
    #[error("the deployment or target changed since preview")]
    StalePreview,
    #[error(transparent)]
    Kube(#[from] KubeError),
    #[error(transparent)]
    Settings(#[from] SettingsError),
}

impl UiText for KubePageError {
    fn code(&self) -> &'static str {
        match self {
            Self::NotSet => "kube_page.not_set",
            Self::Missing { .. } => "kube_page.missing",
            Self::Unreadable { .. } => "kube_page.unreadable",
            Self::NoContext { .. } => "kube_page.no_context",
            Self::NoCurrentContext { .. } => "kube_page.no_current_context",
            Self::NoContainer { .. } => "kube_page.no_container",
            Self::NoContainers { .. } => "kube_page.no_containers",
            Self::BadManifest { .. } => "kube_page.bad_manifest",
            Self::NotTheDeployment { .. } => "kube_page.not_the_deployment",
            Self::MissingFields => "kube_page.missing_fields",
            Self::OtherVersion { .. } => "kube_page.other_version",
            Self::OtherNamespace { .. } => "kube_page.other_namespace",
            Self::Placeholder { .. } => "kube_page.placeholder",
            Self::Refused { .. } => "kube_page.refused",
            Self::Backup { .. } => "kube_page.backup",
            Self::NotAChange => "kube_page.not_a_change",
            Self::StalePreview => "kube_page.stale_preview",
            Self::Kube(error) => error.code(),
            Self::Settings(error) => error.code(),
        }
    }

    fn params(&self) -> Vec<(&'static str, String)> {
        match self {
            Self::NotSet => Vec::new(),
            Self::Missing { name, path } => vec![("name", name.clone()), ("path", path.clone())],
            Self::Unreadable { name, reason } => vec![("name", name.clone()), ("reason", reason.clone())],
            Self::NoContext { name, context } => vec![("context", context.clone()), ("name", name.clone())],
            Self::NoCurrentContext { name } => vec![("name", name.clone())],
            Self::NoContainer { pod, asked, has } => vec![("pod", pod.clone()), ("asked", asked.clone()), ("has", has.clone())],
            Self::NoContainers { pod } => vec![("pod", pod.clone())],
            Self::BadManifest { reason } => vec![("reason", reason.clone())],
            Self::NotTheDeployment { name, found } => vec![("name", name.clone()), ("found", found.clone())],
            Self::MissingFields => Vec::new(),
            Self::OtherVersion { served, asked } => vec![("served", served.clone()), ("asked", asked.clone())],
            Self::OtherNamespace { other, namespace } => vec![("other", other.clone()), ("namespace", namespace.clone())],
            Self::Placeholder { placeholder } => vec![("placeholder", placeholder.clone())],
            Self::Refused { reason } => vec![("reason", reason.clone())],
            Self::Backup { reason } => vec![("reason", reason.clone())],
            Self::NotAChange | Self::StalePreview => Vec::new(),
            Self::Kube(error) => error.params(),
            Self::Settings(error) => error.params(),
        }
    }
}

fn text(object: &Value, pointer: &str) -> String {
    object.pointer(pointer).and_then(Value::as_str).unwrap_or(kube_view::ABSENT).to_string()
}

fn name_of(object: &Value) -> String {
    text(object, "/metadata/name")
}

fn created(object: &Value, now: DateTime<Utc>) -> String {
    kube_view::age(object.pointer("/metadata/creationTimestamp").and_then(Value::as_str), now)
}

/// The pod as a row of the list.
pub fn pod_row(pod: &Value, now: DateTime<Utc>) -> PodRow {
    PodRow {
        name: name_of(pod),
        ready: kube_view::pod_ready(pod),
        status: kube_view::pod_status(pod),
        restarts: kube_view::pod_restarts(pod),
        age: created(pod, now),
        problem: !kube_view::pod_findings(pod, now).is_empty(),
        owner: owner_of(pod),
    }
}

/// The Deployment whose ReplicaSet runs the pod, when one does: a Deployment's
/// ReplicaSet is named `<deployment>-<pod-template-hash>`, and the pod carries
/// that hash as a label. A pod of its own — a bare pod, or one of a Job, a
/// StatefulSet, a bare ReplicaSet — has no Deployment to nest it under.
fn owner_of(pod: &Value) -> Option<String> {
    let owner = pod
        .pointer("/metadata/ownerReferences")
        .and_then(Value::as_array)?
        .iter()
        .find(|one| one.pointer("/kind").and_then(Value::as_str) == Some("ReplicaSet"))?;
    let name = owner.pointer("/name").and_then(Value::as_str)?;
    let hash = pod.pointer("/metadata/labels/pod-template-hash").and_then(Value::as_str)?;
    let deployment = name.strip_suffix(&format!("-{hash}"))?;
    (!deployment.is_empty()).then(|| deployment.to_string())
}

/// The deployment as a row of the list.
pub fn deployment_row(object: &Value, now: DateTime<Utc>) -> DeploymentRow {
    let count = |pointer: &str| object.pointer(pointer).and_then(Value::as_i64).unwrap_or(0);
    let (rollout, stuck) = match kube_view::rollout("Deployment", object) {
        Rollout::Done(words) | Rollout::Going(words) => (words, false),
        Rollout::Stuck(words) => (words, true),
    };
    let replicas = object.pointer("/spec/replicas").and_then(Value::as_i64).unwrap_or(1);
    DeploymentRow {
        uid: text(object, "/metadata/uid"),
        name: name_of(object),
        ready: format!("{}/{replicas}", count("/status/readyReplicas")),
        replicas,
        up_to_date: count("/status/updatedReplicas"),
        available: count("/status/availableReplicas"),
        age: created(object, now),
        rollout,
        stuck,
    }
}

/// The pod as its sheet shows it.
pub fn pod_detail(pod: &Value, now: DateTime<Utc>) -> PodDetail {
    let (container, previous) = default_log(pod).map_or((None, false), |(name, previous)| (Some(name), previous));
    PodDetail {
        name: name_of(pod),
        status: kube_view::pod_status(pod),
        ready: kube_view::pod_ready(pod),
        restarts: kube_view::pod_restarts(pod),
        age: created(pod, now),
        node: text(pod, "/spec/nodeName"),
        findings: kube_view::pod_findings(pod, now),
        containers: containers(pod),
        container,
        previous,
    }
}

/// The pod's containers, init containers first: a pod stuck in `Init:` is
/// explained by one of them.
pub fn containers(pod: &Value) -> Vec<String> {
    let named = |pointer: &str| -> Vec<String> {
        pod.pointer(pointer)
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|c| c.get("name").and_then(Value::as_str).map(str::to_string))
            .collect()
    };
    let mut all = named("/spec/initContainers");
    all.extend(named("/spec/containers"));
    all
}

/// The container whose log opens first, and whether that is the log before
/// its last restart: the pair `kube_view::problem_container` names when the
/// pod has a problem — a container in CrashLoopBackOff is explained by its
/// previous run — else the pod's first container and its own log.
pub fn default_log(pod: &Value) -> Option<(String, bool)> {
    let all = containers(pod);
    let problem = kube_view::problem_container(pod).filter(|(name, _)| all.contains(name));
    let first = || {
        pod.pointer("/spec/containers")
            .and_then(Value::as_array)
            .and_then(|list| list.first())
            .and_then(|c| c.get("name"))
            .and_then(Value::as_str)
            .map(|name| (name.to_string(), false))
    };
    problem.or_else(first).or_else(|| all.into_iter().next().map(|name| (name, false)))
}

/// Whether the log before a container's last restart is the one that explains
/// it — what `problem_container` says of that container.
fn suggested_previous(pod: &Value, container: &str) -> bool {
    kube_view::problem_container(pod).is_some_and(|(name, previous)| name == container && previous)
}

/// The container and the `previous` a log request means: `asked` names a
/// container the pod has — its init containers included — and `previous`,
/// when given, is the caller's word over what the pod suggests.
pub fn chosen_log(pod: &Value, asked: Option<&str>, previous: Option<bool>) -> Result<(String, bool), KubePageError> {
    let name = name_of(pod);
    let has = containers(pod);
    if has.is_empty() {
        return Err(KubePageError::NoContainers { pod: name });
    }
    let container = match asked {
        Some(asked) if has.iter().any(|c| c == asked) => asked.to_string(),
        Some(asked) => return Err(KubePageError::NoContainer { pod: name, asked: asked.to_string(), has: has.join(", ") }),
        None => default_log(pod).unwrap_or_else(|| (has[0].clone(), false)).0,
    };
    let suggested = suggested_previous(pod, &container);
    Ok((container.clone(), previous.unwrap_or(suggested)))
}

/// A deployment as the manifest the page edits: what was declared, without
/// what the server writes itself and without the last applied copy kubectl
/// leaves in an annotation, `apiVersion` and `kind` kept. YAML — the parser
/// that reads it back on save is the one `kubeApply` uses.
pub fn manifest_yaml(object: &Value) -> String {
    let mut manifest = declared(object.clone());
    kube_view::tidy(&mut manifest);
    yaml_serde::to_string(&manifest).unwrap_or_else(|e| format!("(could not render: {e})"))
}

/// The page's target, from `kubeconfigs::setup`'s answer.
pub fn page_setup(setup: &KubeSetup) -> PageSetup {
    match setup {
        KubeSetup::NotSet => PageSetup::NotSet,
        KubeSetup::Missing(config) => PageSetup::Missing { kubeconfig: config.name.clone() },
        KubeSetup::Unreadable { config, reason } => PageSetup::Unreadable { kubeconfig: config.name.clone(), reason: reason.clone() },
        KubeSetup::NoContext { config, context } => PageSetup::NoContext { kubeconfig: config.name.clone(), context: context.clone() },
        KubeSetup::Pinned(target) => PageSetup::Pinned {
            kubeconfig: target.config.name.clone(),
            production: target.config.production,
            context: target.context.clone(),
            cluster: target.cluster.clone(),
            namespace: target.namespace.clone(),
            version: match &target.reach {
                Reach::Answered { version, .. } => Some(version.clone()),
                Reach::Unreachable(_) => None,
            },
            unreachable: match &target.reach {
                Reach::Unreachable(why) => Some(why.clone()),
                Reach::Answered { .. } => None,
            },
        },
    }
}

/// Why a setup state that is not `Pinned` stops a read: `None` for a cluster
/// that is there, and the error that says which part is missing otherwise.
pub fn unready(setup: &KubeSetup) -> Option<KubePageError> {
    Some(match setup {
        KubeSetup::NotSet => KubePageError::NotSet,
        KubeSetup::Missing(config) => KubePageError::Missing { name: config.name.clone(), path: config.path.clone() },
        KubeSetup::Unreadable { config, reason } => KubePageError::Unreadable { name: config.name.clone(), reason: reason.clone() },
        KubeSetup::NoContext { config, context: Some(context) } => KubePageError::NoContext { name: config.name.clone(), context: context.clone() },
        KubeSetup::NoContext { config, context: None } => KubePageError::NoCurrentContext { name: config.name.clone() },
        KubeSetup::Pinned(_) => return None,
    })
}

/// The manifest a save carries: one object, the Deployment the page opened,
/// in its namespace, with no placeholder. Anything else is refused before
/// the cluster is asked and before a backup is written; the `apiVersion` it
/// says is handed back for the caller to check against what the cluster serves.
pub fn save_target(manifest: &str, name: &str, namespace: &str) -> Result<String, KubePageError> {
    if manifest.contains(kube_view::REDACTED) {
        return Err(KubePageError::Placeholder { placeholder: kube_view::REDACTED.to_string() });
    }
    let mut objects = Vec::new();
    for document in yaml_serde::Deserializer::from_str(manifest) {
        let object = Value::deserialize(document).map_err(|e| KubePageError::BadManifest { reason: e.to_string() })?;
        if !object.is_null() {
            objects.push(object);
        }
    }
    let wrong = |found: String| KubePageError::NotTheDeployment { name: name.to_string(), found };
    let object = match objects.as_slice() {
        [] => return Err(wrong("empty".to_string())),
        [one] => one,
        many => return Err(wrong(format!("{} objects", many.len()))),
    };
    let kind = object.pointer("/kind").and_then(Value::as_str);
    let named = object.pointer("/metadata/name").and_then(Value::as_str);
    if kind != Some("Deployment") || named != Some(name) {
        let found = match (kind, named) {
            (Some(kind), Some(named)) => format!("{kind}/{named}"),
            (Some(kind), None) => format!("a {kind} with no metadata.name"),
            _ => "an object with no kind".to_string(),
        };
        return Err(wrong(found));
    }
    match object.pointer("/metadata/namespace").and_then(Value::as_str) {
        Some(other) if other != namespace => {
            return Err(KubePageError::OtherNamespace { other: other.to_string(), namespace: namespace.to_string() });
        }
        _ => {}
    }
    object
        .pointer("/apiVersion")
        .and_then(Value::as_str)
        .map(str::to_string)
        .ok_or(KubePageError::MissingFields)
}

#[cfg(test)]
impl KubePageError {
    /// One per variant — the catalog test checks each, `architecture.rs`
    /// holds the list complete.
    pub fn ui_samples() -> Vec<Self> {
        vec![
            Self::NotSet,
            Self::Missing { name: "prod".into(), path: "/home/me/.kube/prod".into() },
            Self::Unreadable { name: "prod".into(), reason: "not: [yaml".into() },
            Self::NoContext { name: "prod".into(), context: "old".into() },
            Self::NoCurrentContext { name: "prod".into() },
            Self::NoContainer { pod: "api-7c9".into(), asked: "sidecar".into(), has: "app, proxy".into() },
            Self::NoContainers { pod: "api-0".into() },
            Self::BadManifest { reason: "did not find expected key".into() },
            Self::NotTheDeployment { name: "api".into(), found: "ConfigMap/other".into() },
            Self::MissingFields,
            Self::OtherVersion { served: "apps/v1".into(), asked: "apps/v1beta1".into() },
            Self::OtherNamespace { other: "billing".into(), namespace: "orders".into() },
            Self::Placeholder { placeholder: kube_view::REDACTED.to_string() },
            Self::Refused { reason: "the cluster already has this object exactly as the manifest says".into() },
            Self::Backup { reason: "no space left".into() },
            Self::NotAChange,
            Self::StalePreview,
            Self::Kube(KubeError::Forbidden("pods is forbidden".into())),
            Self::Settings(SettingsError::KubeconfigNeedsName),
        ]
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::pages::kube::{Access, KubeTarget};
    use crate::domain::ui::settings::Kubeconfig;
    use serde_json::json;

    fn now() -> DateTime<Utc> {
        "2026-12-16T12:00:00Z".parse().unwrap()
    }

    fn pod(name: &str, phase: &str, containers: Value, statuses: Value) -> Value {
        json!({
            "metadata": {"name": name, "namespace": "orders", "creationTimestamp": "2026-12-16T11:55:00Z"},
            "spec": {"nodeName": "node-1", "containers": containers},
            "status": {"phase": phase, "containerStatuses": statuses}
        })
    }

    #[test]
    fn a_pod_row_is_what_kubectl_get_pods_says() {
        let running = pod("api-7c9", "Running", json!([{"name": "app"}, {"name": "proxy"}]), json!([
            {"name": "app", "ready": true, "restartCount": 2},
            {"name": "proxy", "ready": false, "restartCount": 1}
        ]));
        assert_eq!(
            pod_row(&running, now()),
            PodRow { name: "api-7c9".into(), ready: "1/2".into(), status: "Running".into(), restarts: 3, age: "5m".into(), problem: true, owner: None }
        );

        let crashing = pod("api-7ca", "Running", json!([{"name": "app"}]), json!([
            {"name": "app", "ready": false, "restartCount": 7, "state": {"waiting": {"reason": "CrashLoopBackOff"}}}
        ]));
        let row = pod_row(&crashing, now());
        assert_eq!((row.status.as_str(), row.restarts, row.problem), ("CrashLoopBackOff", 7, true));

        let pending = pod("api-0", "Pending", json!([{"name": "app"}]), json!([]));
        let row = pod_row(&pending, now());
        assert_eq!((row.ready.as_str(), row.status.as_str(), row.problem), ("0/1", "Pending", false));

        let done = pod("job-1", "Succeeded", json!([{"name": "app"}]), json!([
            {"name": "app", "ready": false, "restartCount": 0, "state": {"terminated": {"reason": "Completed", "exitCode": 0}}}
        ]));
        let row = pod_row(&done, now());
        assert_eq!((row.status.as_str(), row.problem), ("Succeeded", false), "a job that ended well is not a problem");
    }

    #[test]
    fn a_pod_of_a_deployment_knows_the_deployment_it_belongs_to() {
        let mut owned = pod("api-7c9", "Running", json!([{"name": "app"}]), json!([]));
        owned["metadata"]["labels"] = json!({"pod-template-hash": "7c9d5f"});
        owned["metadata"]["ownerReferences"] = json!([{"kind": "ReplicaSet", "name": "api-7c9d5f"}]);
        assert_eq!(pod_row(&owned, now()).owner.as_deref(), Some("api"), "the ReplicaSet's name less the pod's hash");

        let bare = pod("migrate-once", "Succeeded", json!([{"name": "app"}]), json!([]));
        assert_eq!(pod_row(&bare, now()).owner, None, "a pod of its own nests under no deployment");

        let mut job = pod("migrate-once-abc", "Succeeded", json!([{"name": "app"}]), json!([]));
        job["metadata"]["ownerReferences"] = json!([{"kind": "Job", "name": "migrate-once"}]);
        assert_eq!(pod_row(&job, now()).owner, None, "a Job's pod is no deployment's");

        let mut stateless = pod("web-0", "Running", json!([{"name": "app"}]), json!([]));
        stateless["metadata"]["ownerReferences"] = json!([{"kind": "StatefulSet", "name": "web"}]);
        assert_eq!(pod_row(&stateless, now()).owner, None, "a StatefulSet's pod is no deployment's");

        let mut hashed = pod("api-7c9", "Running", json!([{"name": "app"}]), json!([]));
        hashed["metadata"]["ownerReferences"] = json!([{"kind": "ReplicaSet", "name": "api-7c9d5f"}]);
        assert_eq!(pod_row(&hashed, now()).owner, None, "a ReplicaSet's name without the label's hash names no deployment");
    }

    #[test]
    fn a_deployment_row_says_where_its_rollout_stands() {
        let ready = json!({
            "metadata": {"name": "api", "creationTimestamp": "2026-12-16T11:00:00Z", "generation": 4},
            "spec": {"replicas": 3},
            "status": {"observedGeneration": 4, "replicas": 3, "updatedReplicas": 3, "availableReplicas": 3, "readyReplicas": 3}
        });
        let row = deployment_row(&ready, now());
        assert_eq!((row.ready.as_str(), row.up_to_date, row.available, row.stuck), ("3/3", 3, 3, false));
        assert_eq!((row.age.as_str(), row.rollout.as_str()), ("1h", "3 of 3 pods up to date and available"));

        let going = json!({
            "metadata": {"name": "api", "generation": 5},
            "spec": {"replicas": 3},
            "status": {"observedGeneration": 5, "readyReplicas": 2, "replicas": 4, "updatedReplicas": 2, "availableReplicas": 2}
        });
        let row = deployment_row(&going, now());
        assert_eq!((row.ready.as_str(), row.stuck, row.rollout.as_str()), ("2/3", false, "2 of 3 pods up to date"));

        let stuck = json!({
            "metadata": {"name": "api", "generation": 5},
            "spec": {"replicas": 1},
            "status": {"observedGeneration": 5, "readyReplicas": 0, "replicas": 1, "updatedReplicas": 1, "availableReplicas": 0,
                "conditions": [{"type": "Progressing", "status": "False", "reason": "ProgressDeadlineExceeded", "message": "ReplicaSet \"api-x\" has timed out progressing."}]}
        });
        let row = deployment_row(&stuck, now());
        assert!(row.stuck, "{row:?}");
        assert!(row.rollout.contains("ProgressDeadlineExceeded"), "{}", row.rollout);
    }

    #[test]
    fn the_pod_sheet_opens_on_the_container_that_explains_it() {
        let crashing = pod("api-7ca", "Running", json!([{"name": "app"}, {"name": "proxy"}]), json!([
            {"name": "app", "ready": true, "restartCount": 0},
            {"name": "proxy", "ready": false, "restartCount": 3, "state": {"running": {}}, "lastState": {"terminated": {"reason": "Error", "exitCode": 1}}}
        ]));
        let detail = pod_detail(&crashing, now());
        assert_eq!(detail.containers, ["app", "proxy"], "init containers first, when there are any");
        assert_eq!(detail.container.as_deref(), Some("proxy"), "the container that restarts is the one to read");
        assert!(detail.previous, "what explains a restarting container is the log before the restart");
        assert_eq!((detail.node.as_str(), detail.age.as_str()), ("node-1", "5m"));
        assert!(detail.findings.iter().any(|f| f.contains("3 restarts")), "{:?}", detail.findings);

        let healthy = pod("api-7c9", "Running", json!([{"name": "app"}, {"name": "proxy"}]), json!([
            {"name": "app", "ready": true, "restartCount": 0},
            {"name": "proxy", "ready": true, "restartCount": 0}
        ]));
        let detail = pod_detail(&healthy, now());
        assert_eq!(detail.container.as_deref(), Some("app"), "a healthy pod opens on its first container");
        assert!(!detail.previous, "a container that never restarted has no earlier log");
        assert!(detail.findings.is_empty(), "{:?}", detail.findings);
    }

    #[test]
    fn an_init_container_that_never_ends_is_the_one_to_read() {
        let mut stuck = pod("api-1", "Pending", json!([{"name": "app"}]), json!([]));
        stuck["spec"]["initContainers"] = json!([{"name": "migrate"}]);
        stuck["status"]["initContainerStatuses"] = json!([
            {"name": "migrate", "ready": false, "restartCount": 2, "state": {"waiting": {"reason": "CrashLoopBackOff"}},
             "lastState": {"terminated": {"reason": "Error", "exitCode": 1}}}
        ]);
        let detail = pod_detail(&stuck, now());
        assert_eq!(detail.containers, ["migrate", "app"]);
        assert_eq!(detail.container.as_deref(), Some("migrate"));
        assert!(detail.previous);
        assert_eq!(detail.status, "Init:CrashLoopBackOff");
    }

    #[test]
    fn a_log_request_names_a_container_the_pod_has_or_the_default_one() {
        let two = pod("api-7c9", "Running", json!([{"name": "app"}, {"name": "proxy"}]), json!([]));
        assert_eq!(chosen_log(&two, None, None).unwrap(), ("app".to_string(), false));
        assert_eq!(chosen_log(&two, Some("proxy"), None).unwrap(), ("proxy".to_string(), false));
        let unknown = chosen_log(&two, Some("sidecar"), None).unwrap_err();
        assert_eq!(unknown.to_string(), "api-7c9 has no container sidecar: its containers are app, proxy");
        assert_eq!(unknown.code(), "kube_page.no_container");
        let bare = pod("api-0", "Pending", json!([]), json!([]));
        assert_eq!(chosen_log(&bare, None, None).unwrap_err().to_string(), "api-0 has no container yet");
        assert_eq!(chosen_log(&bare, Some("app"), None).unwrap_err().to_string(), "api-0 has no container yet");
    }

    /// The pod says when its previous log is the one to read; the window's
    /// own toggle, when it sends one, wins.
    #[test]
    fn the_previous_log_is_asked_for_the_container_that_restarted() {
        let restarted = pod("api-7ca", "Running", json!([{"name": "app"}, {"name": "proxy"}]), json!([
            {"name": "app", "ready": true, "restartCount": 0},
            {"name": "proxy", "ready": false, "restartCount": 3, "state": {"running": {}}, "lastState": {"terminated": {"reason": "Error", "exitCode": 1}}}
        ]));
        assert_eq!(chosen_log(&restarted, None, None).unwrap(), ("proxy".to_string(), true));
        assert_eq!(chosen_log(&restarted, Some("proxy"), None).unwrap(), ("proxy".to_string(), true));
        assert_eq!(chosen_log(&restarted, Some("proxy"), Some(false)).unwrap(), ("proxy".to_string(), false), "the toggle won");
        assert_eq!(chosen_log(&restarted, Some("app"), None).unwrap(), ("app".to_string(), false), "another container's own log");
    }

    /// What the editor shows is a manifest: ids and counters the server wrote
    /// are gone, the last applied copy too, and the text parses back into the
    /// object it was rendered from.
    #[test]
    fn the_manifest_is_what_was_declared_and_reads_back_as_it() {
        let live = json!({
            "apiVersion": "apps/v1",
            "kind": "Deployment",
            "metadata": {
                "name": "api",
                "namespace": "orders",
                "uid": "6f1c",
                "resourceVersion": "81234",
                "generation": 4,
                "creationTimestamp": "2026-12-16T11:00:00Z",
                "managedFields": [{"manager": "kubectl"}],
                "annotations": {"kubectl.kubernetes.io/last-applied-configuration": "{}", "deploy/ref": "main"}
            },
            "spec": {"replicas": 3, "template": {"spec": {"containers": [{"name": "app", "image": "api:1.4"}]}}},
            "status": {"replicas": 3}
        });
        let yaml = manifest_yaml(&live);
        assert!(!yaml.contains("resourceVersion") && !yaml.contains("status:") && !yaml.contains("managedFields"), "{yaml}");
        assert!(!yaml.contains("last-applied-configuration"), "{yaml}");
        let read_back: Value = yaml_serde::from_str(&yaml).unwrap();
        assert_eq!(
            read_back,
            json!({
                "apiVersion": "apps/v1",
                "kind": "Deployment",
                "metadata": {"name": "api", "namespace": "orders", "annotations": {"deploy/ref": "main"}},
                "spec": {"replicas": 3, "template": {"spec": {"containers": [{"name": "app", "image": "api:1.4"}]}}}
            })
        );
    }

    fn target(reach: Reach, production: bool) -> KubeSetup {
        KubeSetup::Pinned(KubeTarget {
            config: Kubeconfig { name: "prod".into(), path: "/home/me/.kube/prod".into(), production },
            context: "eks".into(),
            cluster: "orders-cluster".into(),
            namespace: "orders".into(),
            reach,
            writes: false,
        })
    }

    #[test]
    fn the_pages_target_says_which_state_it_is_in() {
        let config = Kubeconfig { name: "prod".into(), path: "/home/me/.kube/prod".into(), production: false };
        assert_eq!(page_setup(&KubeSetup::NotSet), PageSetup::NotSet);
        assert_eq!(page_setup(&KubeSetup::Missing(config.clone())), PageSetup::Missing { kubeconfig: "prod".into() });
        assert_eq!(
            page_setup(&KubeSetup::Unreadable { config: config.clone(), reason: "not: [yaml".into() }),
            PageSetup::Unreadable { kubeconfig: "prod".into(), reason: "not: [yaml".into() }
        );
        assert_eq!(
            page_setup(&KubeSetup::NoContext { config: config.clone(), context: Some("old".into()) }),
            PageSetup::NoContext { kubeconfig: "prod".into(), context: Some("old".into()) }
        );
        assert_eq!(
            page_setup(&KubeSetup::NoContext { config: config.clone(), context: None }),
            PageSetup::NoContext { kubeconfig: "prod".into(), context: None }
        );

        let answered = page_setup(&target(Reach::Answered { version: "v1.35.0".into(), access: Access::Changes }, true));
        assert_eq!(
            answered,
            PageSetup::Pinned {
                kubeconfig: "prod".into(),
                production: true,
                context: "eks".into(),
                cluster: "orders-cluster".into(),
                namespace: "orders".into(),
                version: Some("v1.35.0".into()),
                unreachable: None
            }
        );
        let silent = page_setup(&target(Reach::Unreachable("no route to host".into()), false));
        let PageSetup::Pinned { version, unreachable, .. } = silent else { panic!("not pinned") };
        assert_eq!((version, unreachable.as_deref()), (None, Some("no route to host")));
    }

    #[test]
    fn a_cluster_that_is_not_set_up_says_which_part_is_missing() {
        let config = Kubeconfig { name: "prod".into(), path: "/home/me/.kube/prod".into(), production: false };
        assert_eq!(unready(&KubeSetup::NotSet).unwrap().to_string(), "no kubeconfig is picked for the Kubernetes page");
        assert_eq!(
            unready(&KubeSetup::Missing(config.clone())).unwrap().to_string(),
            "the kubeconfig \"prod\" is not on disk: /home/me/.kube/prod"
        );
        assert!(unready(&KubeSetup::Unreadable { config: config.clone(), reason: "not: [yaml".into() }).unwrap().to_string().contains("not: [yaml"));
        assert_eq!(
            unready(&KubeSetup::NoContext { config: config.clone(), context: Some("old".into()) }).unwrap().to_string(),
            "the context old is not in the kubeconfig \"prod\""
        );
        assert_eq!(
            unready(&KubeSetup::NoContext { config, context: None }).unwrap().to_string(),
            "the kubeconfig \"prod\" names no current context"
        );
        assert!(unready(&target(Reach::Unreachable("no route to host".into()), false)).is_none(), "a pinned cluster is not unready");
    }

    #[test]
    fn a_saved_manifest_is_the_one_deployment_in_its_namespace() {
        let ok = "apiVersion: apps/v1\nkind: Deployment\nmetadata: {name: api, namespace: orders}\nspec: {replicas: 3}\n";
        assert_eq!(save_target(ok, "api", "orders").unwrap(), "apps/v1");
        assert_eq!(
            save_target("apiVersion: apps/v1\nkind: Deployment\nmetadata: {name: api}\nspec: {replicas: 3}\n", "api", "orders").unwrap(),
            "apps/v1",
            "no namespace named: the pin's"
        );

        let other = save_target("apiVersion: v1\nkind: ConfigMap\nmetadata: {name: api}\n", "api", "orders").unwrap_err();
        assert_eq!(other.to_string(), "the page saves only Deployment/api, and this manifest is ConfigMap/api");
        assert_eq!(other.code(), "kube_page.not_the_deployment");
        let clusterwide = save_target("apiVersion: v1\nkind: Namespace\nmetadata: {name: kube-system}\n", "api", "orders").unwrap_err();
        assert!(clusterwide.to_string().ends_with("this manifest is Namespace/kube-system"), "{clusterwide}");
        let renamed = save_target(&ok.replace("name: api", "name: other"), "api", "orders").unwrap_err();
        assert!(renamed.to_string().ends_with("this manifest is Deployment/other"), "{renamed}");
        let nameless = save_target("apiVersion: apps/v1\nkind: Deployment\nspec: {}\n", "api", "orders").unwrap_err();
        assert!(nameless.to_string().ends_with("a Deployment with no metadata.name"), "{nameless}");
        let kindless = save_target("apiVersion: v1\nmetadata: {name: api}\n", "api", "orders").unwrap_err();
        assert!(kindless.to_string().ends_with("an object with no kind"), "{kindless}");
        let two = save_target(&format!("{ok}---\n{ok}"), "api", "orders").unwrap_err();
        assert!(two.to_string().ends_with("this manifest is 2 objects"), "{two}");
        let empty = save_target("", "api", "orders").unwrap_err();
        assert!(empty.to_string().ends_with("this manifest is empty"), "{empty}");
        let foreign = save_target(&ok.replace("namespace: orders", "namespace: billing"), "api", "orders").unwrap_err();
        assert_eq!(foreign.to_string(), "this manifest names namespace billing, and the page saves only into orders");
        assert_eq!(foreign.code(), "kube_page.other_namespace");
        let hidden = save_target(&ok.replace("replicas: 3", "replicas: <redacted>"), "api", "orders").unwrap_err();
        assert_eq!(hidden.code(), "kube_page.placeholder");
        assert!(hidden.to_string().contains("`<redacted>` in place of a value"), "{hidden}");
        let garbage = save_target("apiVersion: [unclosed", "api", "orders").unwrap_err();
        assert_eq!(garbage.code(), "kube_page.bad_manifest");
        assert!(garbage.to_string().starts_with("the manifest is not YAML: "), "{garbage}");
        let versionless = save_target("kind: Deployment\nmetadata: {name: api}\nspec: {}\n", "api", "orders").unwrap_err();
        assert_eq!(versionless.code(), "kube_page.missing_fields");
    }

    #[test]
    fn the_fingerprint_moves_with_the_lists_and_not_with_time() {
        let pods = [PodRow { name: "api-1".into(), ready: "1/1".into(), status: "Running".into(), restarts: 0, age: "5m".into(), problem: false, owner: Some("api".into()) }];
        let deployments = [DeploymentRow {
            uid: "uid-api".into(),
            name: "api".into(),
            ready: "1/1".into(),
            replicas: 1,
            up_to_date: 1,
            available: 1,
            age: "1h".into(),
            rollout: "done".into(),
            stuck: false,
        }];
        let base = fingerprint(&pods, &deployments);
        let older = [PodRow { age: "6m".into(), ..pods[0].clone() }];
        let older_deployment = [DeploymentRow { age: "2h".into(), ..deployments[0].clone() }];
        assert_eq!(fingerprint(&older, &older_deployment), base, "an age ticking is no news");
        assert_ne!(fingerprint(&[PodRow { restarts: 1, ..pods[0].clone() }], &deployments), base, "a restart is");
        assert_ne!(fingerprint(&[PodRow { status: "CrashLoopBackOff".into(), ..pods[0].clone() }], &deployments), base, "a status is");
        assert_ne!(fingerprint(&[PodRow { ready: "0/1".into(), ..pods[0].clone() }], &deployments), base, "a ready count is");
        assert_ne!(fingerprint(&[PodRow { problem: true, ..pods[0].clone() }], &deployments), base, "a finding is");
        assert_ne!(fingerprint(&[], &deployments), base, "a pod gone is");
        assert_ne!(fingerprint(&pods, &[]), base, "a deployment gone is");
        assert_ne!(
            fingerprint(&pods, &[DeploymentRow { ready: "0/1".into(), available: 0, stuck: true, ..deployments[0].clone() }]),
            base,
            "a rollout is"
        );
        assert_ne!(fingerprint(&pods, &[DeploymentRow { up_to_date: 2, ..deployments[0].clone() }]), base, "a revision is");
        assert_ne!(fingerprint(&pods, &[DeploymentRow { stuck: true, ..deployments[0].clone() }]), base, "a stuck rollout is");
        assert_ne!(
            fingerprint(&[PodRow { owner: None, ..pods[0].clone() }], &deployments),
            base,
            "a pod that left its deployment is another group on the page"
        );
    }
}

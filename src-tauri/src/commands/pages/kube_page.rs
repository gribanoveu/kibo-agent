//! The Kubernetes page (`docs/82-kubernetes-page.md`): the pods and
//! deployments of the cluster its own pin points at, a pod's logs, a
//! deployment's manifest as YAML. Every read is a live call of the cluster,
//! so each command is `async` through `commands::blocking`; the page's own
//! place lives in `settings.json` and is read and written on the spot.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use tokio::sync::mpsc;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Runtime, State};

use crate::domain::pages::kube::KubePin;
use crate::domain::pages::kube_page::{ChangeDone, ChangePreview, DeploymentRow, KubePageChanged, KubePageEventSink, PageSetup, PodDetail, PodLogs, PodRow};
use crate::domain::ui::ui_error::UiError;
use crate::infra::kube::kube_client::Clusters;
use crate::services::pages::kube_page::live::{self, Batch};
use crate::services::pages::kube_page::{self, Following};
use crate::services::pages::kubeconfigs;

use crate::commands::blocking;

/// The page's target changed in the cluster: the window reads both lists
/// again. Names the kubeconfig, context and namespace it is about — an event
/// outlives the page that asked for it. The name is the page's own: the
/// Kubernetes role's call cards plan a `kube:changed` of their own shape.
pub const KUBE_PAGE_EVENT: &str = "kube-page:changed";

#[derive(Clone, Serialize)]
struct Changed {
    kubeconfig: String,
    context: String,
    namespace: String,
}

pub fn kube_page_event_sink<R: Runtime>(app: &AppHandle<R>) -> KubePageEventSink {
    let app = app.clone();
    Arc::new(move |changed: KubePageChanged| {
        let _ = app.emit(
            KUBE_PAGE_EVENT,
            Changed {
                kubeconfig: changed.kubeconfig,
                context: changed.context,
                namespace: changed.namespace,
            },
        );
    })
}

/// Where the page looks, as it was left there: its own pin, `None` until it
/// is pointed at a cluster.
#[tauri::command]
pub fn kube_page_pin() -> Result<Option<KubePin>, UiError> {
    kubeconfigs::page_pin().map_err(UiError::from)
}

/// Keeps where the page looks. A `writes` on the pin means nothing here.
#[tauri::command]
pub fn kube_page_pin_set(pin: KubePin) -> Result<(), UiError> {
    kubeconfigs::pick_page(pin).map_err(UiError::from)
}

/// Where the page's pin resolves to and what the cluster said when asked —
/// a probe, as a chat makes of its own pin.
#[tauri::command]
pub async fn kube_page_setup(pin: Option<KubePin>, clusters: State<'_, Arc<Clusters>>) -> Result<PageSetup, UiError> {
    let clusters = clusters.inner().clone();
    blocking(move || kube_page::setup(pin.as_ref(), &clusters)).await
}

/// The pods of the page's namespace, as rows of its list.
#[tauri::command]
pub async fn kube_page_pods(pin: Option<KubePin>, clusters: State<'_, Arc<Clusters>>) -> Result<Vec<PodRow>, UiError> {
    let clusters = clusters.inner().clone();
    blocking(move || kube_page::pods(pin.as_ref(), &clusters)).await
}

/// The deployments of the page's namespace, as rows of its list.
#[tauri::command]
pub async fn kube_page_deployments(pin: Option<KubePin>, clusters: State<'_, Arc<Clusters>>) -> Result<Vec<DeploymentRow>, UiError> {
    let clusters = clusters.inner().clone();
    blocking(move || kube_page::deployments(pin.as_ref(), &clusters)).await
}

/// One pod, as its sheet shows it: status, findings, containers.
#[tauri::command]
pub async fn kube_page_pod(pin: Option<KubePin>, name: String, clusters: State<'_, Arc<Clusters>>) -> Result<PodDetail, UiError> {
    let clusters = clusters.inner().clone();
    blocking(move || kube_page::pod(pin.as_ref(), &clusters, &name)).await
}

/// One container's log of a pod. `previous` left out is what the pod
/// suggests: the log before the last restart of a container that has one.
#[tauri::command]
pub async fn kube_page_logs(
    pin: Option<KubePin>,
    pod: String,
    container: Option<String>,
    previous: Option<bool>,
    tail: Option<i64>,
    clusters: State<'_, Arc<Clusters>>,
) -> Result<PodLogs, UiError> {
    let clusters = clusters.inner().clone();
    blocking(move || kube_page::logs(pin.as_ref(), &clusters, &pod, container.as_deref(), previous, tail)).await
}

/// One outstanding channel message per viewer. Removing its sender wakes
/// the reader immediately, including when there are no logs.
#[derive(Default)]
pub struct LogStreams(Mutex<HashMap<u32, mpsc::Sender<()>>>);

impl LogStreams {
    pub fn stop(&self) {
        self.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner).clear();
    }
}

#[tauri::command]
pub fn kube_log_control(id: u32, stop: bool, streams: State<'_, LogStreams>) {
    let mut streams = streams.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    if stop {
        streams.remove(&id);
    } else if let Some(sender) = streams.get(&id) {
        let _ = sender.try_send(());
    }
}

#[tauri::command]
pub async fn kube_log_live(
    pin: Option<KubePin>,
    pod: String,
    container: String,
    channel: tauri::ipc::Channel<Option<Batch>>,
    streams: State<'_, LogStreams>,
    clusters: State<'_, Arc<Clusters>>,
) -> Result<(), UiError> {
    let id = channel.id();
    let (tx, mut rx) = mpsc::channel(1);
    streams.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner).insert(id, tx);
    let clusters = clusters.inner().clone();
    let result = async {
        // A tab closed before registration replies to this handshake with stop.
        if channel.send(None).is_err() || rx.recv().await.is_none() {
            return Ok(());
        }
        let input = tokio::select! {
            _ = rx.recv() => return Ok(()),
            opened = blocking(move || live::open(pin.as_ref(), &clusters, &pod, &container)) => opened?,
        };
        live::pump(input, rx, |batch| channel.send(Some(batch)).is_ok()).await.map_err(UiError::from)
    }
    .await;
    streams.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner).remove(&id);
    result
}

/// A deployment of the page's namespace as the manifest the editor edits.
#[tauri::command]
pub async fn kube_page_manifest(pin: Option<KubePin>, name: String, clusters: State<'_, Arc<Clusters>>) -> Result<String, UiError> {
    let clusters = clusters.inner().clone();
    blocking(move || kube_page::manifest(pin.as_ref(), &clusters, &name)).await
}

/// What restarting a deployment would do, for the dialog that asks first:
/// the role's own dry run — place, summary, warnings, production mark.
#[tauri::command]
pub async fn kube_page_restart_preview(pin: Option<KubePin>, name: String, clusters: State<'_, Arc<Clusters>>) -> Result<ChangePreview, UiError> {
    let clusters = clusters.inner().clone();
    blocking(move || kube_page::restart_preview(pin.as_ref(), &clusters, &name)).await
}

/// Restarts a deployment: backup, `restartedAt`, audit — then the lists are
/// read again by the window.
#[tauri::command]
pub async fn kube_page_restart(pin: Option<KubePin>, name: String, revision: String, clusters: State<'_, Arc<Clusters>>) -> Result<ChangeDone, UiError> {
    let clusters = clusters.inner().clone();
    blocking(move || kube_page::restart(pin.as_ref(), &clusters, &name, &revision)).await
}

#[tauri::command]
pub async fn kube_page_scale_preview(pin: Option<KubePin>, name: String, replicas: u32, clusters: State<'_, Arc<Clusters>>) -> Result<ChangePreview, UiError> {
    let clusters = clusters.inner().clone();
    blocking(move || kube_page::scale_preview(pin.as_ref(), &clusters, &name, replicas)).await
}

#[tauri::command]
pub async fn kube_page_scale(pin: Option<KubePin>, name: String, replicas: u32, revision: String, clusters: State<'_, Arc<Clusters>>) -> Result<ChangeDone, UiError> {
    let clusters = clusters.inner().clone();
    blocking(move || kube_page::scale(pin.as_ref(), &clusters, &name, replicas, &revision)).await
}

/// What saving a deployment's manifest would do, for the dialog that asks
/// first: place, summary, the diff of each object, production mark.
#[tauri::command]
pub async fn kube_page_apply_preview(pin: Option<KubePin>, name: String, manifest: String, clusters: State<'_, Arc<Clusters>>) -> Result<ChangePreview, UiError> {
    let clusters = clusters.inner().clone();
    blocking(move || kube_page::apply_preview(pin.as_ref(), &clusters, &name, &manifest)).await
}

/// Saves a deployment's manifest: backup, server-side apply, audit.
#[tauri::command]
pub async fn kube_page_apply(pin: Option<KubePin>, name: String, manifest: String, revision: String, clusters: State<'_, Arc<Clusters>>) -> Result<ChangeDone, UiError> {
    let clusters = clusters.inner().clone();
    blocking(move || kube_page::apply(pin.as_ref(), &clusters, &name, &manifest, &revision)).await
}

/// The page is on screen for `pin`'s target: its lists are polled until
/// `kube_page_unfollow`. Starts a thread and asks nothing yet, so it stays
/// on the main thread.
#[tauri::command]
pub fn kube_page_follow(pin: KubePin, following: State<'_, Arc<Following>>) {
    following.watch(pin);
}

/// The page stopped looking at `pin`'s target, which may no longer be the
/// one it looks at now.
#[tauri::command]
pub fn kube_page_unfollow(pin: KubePin, following: State<'_, Arc<Following>>) {
    following.unwatch(&pin);
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;
    use std::time::Duration;
    use tauri::Listener;

    #[test]
    fn the_channel_name_is_pinned() {
        assert_eq!(KUBE_PAGE_EVENT, "kube-page:changed");
    }

    /// The event names its target, in the fields the window's listener reads.
    #[test]
    fn the_event_carries_its_target() {
        let changed = Changed {
            kubeconfig: "prod".into(),
            context: "eks".into(),
            namespace: "orders".into(),
        };
        assert_eq!(serde_json::to_string(&changed).unwrap(), r#"{"kubeconfig":"prod","context":"eks","namespace":"orders"}"#);
    }

    #[test]
    fn a_change_reaches_the_window_as_the_event() {
        let app = tauri::test::mock_app();
        let (tx, rx) = mpsc::channel();
        app.handle().listen(KUBE_PAGE_EVENT, move |event| {
            let _ = tx.send(event.payload().to_string());
        });
        kube_page_event_sink(app.handle())(KubePageChanged {
            kubeconfig: "prod".into(),
            context: "eks".into(),
            namespace: "orders".into(),
        });
        assert_eq!(
            rx.recv_timeout(Duration::from_secs(5)).unwrap(),
            r#"{"kubeconfig":"prod","context":"eks","namespace":"orders"}"#
        );
    }
}

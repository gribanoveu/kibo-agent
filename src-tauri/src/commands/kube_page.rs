//! The Kubernetes page (`docs/82-kubernetes-page.md`): the pods and
//! deployments of the cluster its own pin points at, a pod's logs, a
//! deployment's manifest as YAML. Every read is a live call of the cluster,
//! so each command is `async` through `commands::blocking`; the page's own
//! place lives in `settings.json` and is read and written on the spot.

use std::sync::Arc;

use tauri::State;

use crate::domain::kube::KubePin;
use crate::domain::kube_page::{ChangeDone, ChangePreview, DeploymentRow, PageSetup, PodDetail, PodLogs, PodRow};
use crate::domain::ui_error::UiError;
use crate::infra::kube_client::Clusters;
use crate::services::{kube_page, kubeconfigs};

use super::blocking;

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
pub async fn kube_page_restart(pin: Option<KubePin>, name: String, clusters: State<'_, Arc<Clusters>>) -> Result<ChangeDone, UiError> {
    let clusters = clusters.inner().clone();
    blocking(move || kube_page::restart(pin.as_ref(), &clusters, &name)).await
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
pub async fn kube_page_apply(pin: Option<KubePin>, name: String, manifest: String, clusters: State<'_, Arc<Clusters>>) -> Result<ChangeDone, UiError> {
    let clusters = clusters.inner().clone();
    blocking(move || kube_page::apply(pin.as_ref(), &clusters, &name, &manifest)).await
}

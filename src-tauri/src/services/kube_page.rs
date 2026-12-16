//! The Kubernetes page (`docs/82-kubernetes-page.md`): what it reads from the
//! cluster its own pin names, and what it changes there. One path to the
//! cluster as everywhere else — `KubeApi` over `infra::kube_client`, the four
//! words `resolve_kind` uses, and the change path of the role's tools. Where
//! the pin does not resolve to a cluster, the answer is the state
//! `kubeconfigs::setup` found it in, said as `NotReady`.

use std::path::Path;
use std::sync::Arc;

use chrono::{DateTime, Utc};
use serde_json::Value;

use crate::domain::kube::{resolve_kind, KubeApi, KubeError, KubePin, ListQuery, LogQuery};
use crate::domain::kube_page::{
    chosen_log, containers, deployment_row, manifest_yaml, page_setup, pod_detail, pod_row, unready, DeploymentRow, KubePageError, PageSetup, PodDetail, PodLogs, PodRow,
};
use crate::infra::kube_client::{ClusterApi, Clusters};
use crate::services::kubeconfigs::{self, Resolution, Resolved};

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
    let query = LogQuery { container: Some(container.clone()), previous, tail: Some(tail), since_seconds: None };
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

/// A deployment of the page's namespace, as YAML to edit.
pub fn manifest(pin: Option<&KubePin>, clusters: &Arc<Clusters>, name: &str) -> Result<String, KubePageError> {
    let place = place(pin, clusters)?;
    manifest_of(&place.api, &place.place.namespace, name)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::kube::{ListPage, KubeKind};
    use crate::domain::kube_page::KubePageError;
    use crate::domain::ui_text::UiText;
    use serde_json::json;
    use std::sync::Mutex;

    /// A cluster in memory: the kinds it serves, its objects by plural, its
    /// logs by pod — and what it was asked.
    #[derive(Default)]
    struct Fake {
        kinds: Vec<KubeKind>,
        objects: Vec<(String, Value)>,
        logs: Vec<(String, String)>,
        asked: Mutex<Vec<String>>,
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
            self.objects.push((plural.to_string(), object));
            self
        }

        fn log(mut self, pod: &str, text: &str) -> Fake {
            self.logs.push((pod.to_string(), text.to_string()));
            self
        }

        fn asked(&self) -> Vec<String> {
            self.asked.lock().unwrap().clone()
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
                .iter()
                .find(|(plural, object)| plural == &kind.plural && object["metadata"]["name"] == name && object["metadata"]["namespace"] == namespace)
                .map(|(_, object)| object.clone())
                .ok_or_else(|| KubeError::NotFound(format!("{} \"{name}\" not found", kind.plural)))
        }

        fn logs(&self, namespace: &str, pod: &str, query: &LogQuery) -> Result<String, KubeError> {
            self.asked.lock().unwrap().push(format!("logs {namespace} {pod} {:?} previous={} tail={:?}", query.container, query.previous, query.tail));
            let (_, text) = self.logs.iter().find(|(name, _)| name == pod).expect("a log for the pod");
            Ok(text.clone())
        }

        fn patch(&self, _: &KubeKind, _: &str, _: &str, _: &Value, _: bool) -> Result<Value, KubeError> {
            Err(KubeError::Cluster("the page read did not patch".into()))
        }

        fn apply(&self, _: &KubeKind, _: &str, _: &str, _: &Value, _: bool) -> Result<Value, KubeError> {
            Err(KubeError::Cluster("the page read did not apply".into()))
        }

        fn delete(&self, _: &KubeKind, _: &str, _: &str, _: bool) -> Result<(), KubeError> {
            Err(KubeError::Cluster("the page read did not delete".into()))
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
                    "metadata": {"name": "api", "namespace": "orders", "generation": 2, "creationTimestamp": "2026-12-16T11:00:00Z"},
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
}

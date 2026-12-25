//! The kubeconfig files Chat mode's Kubernetes role is pointed at: kept in
//! `settings.json` by path, and read again — the file, then the cluster — as
//! each turn starts, for the chat's own pin (`docs/21-kubernetes-mode.md`, K-2).

use std::path::Path;

use serde::Serialize;

use crate::domain::pages::kube::{KubeContexts, KubePin, KubeSetup, KubeTarget};
use crate::domain::ui::settings::{KubeSettings, Kubeconfig, SettingsError};
use crate::infra::kube::kube_client::{self, Clusters};
use crate::infra::stores::settings_store;

pub fn list() -> Result<KubeSettings, SettingsError> {
    Ok(settings_store::load()?.kube)
}

/// Adds `config`, or replaces the one of its name.
pub fn save(config: Kubeconfig) -> Result<(), SettingsError> {
    update(|kube| kube.upsert(config))
}

pub fn remove(name: &str) -> Result<(), SettingsError> {
    update(|kube| kube.remove(name))
}

/// Where a new chat starts; `None` goes back to the first.
pub fn pick(name: Option<String>) -> Result<(), SettingsError> {
    update(|kube| kube.active = name)
}

/// Where the Kubernetes page looks, as it was left there: its own pin, not a
/// chat's (`docs/82-kubernetes-page.md`). Until anything is picked there, the
/// kubeconfig a new chat would start with; `None` when none is set up.
pub fn page_pin() -> Result<Option<KubePin>, SettingsError> {
    let settings = list()?;
    Ok(settings.page.clone().or_else(|| {
        settings.active().map(|config| KubePin { kubeconfig: config.name.clone(), context: None, namespace: None, writes: false })
    }))
}

/// Keeps where the page looks. A `writes` on it is dropped: the page's
/// changes are confirmed one by one, not allowed by a flag.
pub fn pick_page(pin: KubePin) -> Result<(), SettingsError> {
    update(|kube| kube.page = Some(KubePin { writes: false, ..pin }))
}

/// A namespace typed in a chat's panel, offered again for that kubeconfig.
/// Marks a kubeconfig as production, or takes the mark off.
pub fn set_production(name: &str, production: bool) -> Result<(), SettingsError> {
    update(|kube| kube.configs.iter_mut().filter(|config| config.name == name).for_each(|config| config.production = production))
}

pub fn remember_namespace(kubeconfig: &str, namespace: &str) -> Result<(), SettingsError> {
    update(|kube| kube.remember_namespace(kubeconfig, namespace))
}

/// What a kubeconfig's context menu lists, from the file alone.
pub fn contexts(kubeconfig: &str) -> Result<KubeContexts, String> {
    let config = configured(kubeconfig).map_err(|e| e.to_string())?.ok_or_else(|| format!("no kubeconfig named {kubeconfig}"))?;
    kube_client::contexts(Path::new(&config.path)).map_err(|e| e.to_string())
}

/// The namespaces a chat's menu offers, by where each came from.
#[derive(Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Namespaces {
    /// Named by the kubeconfig's contexts: there without asking anyone.
    pub kubeconfig: Vec<String>,
    /// Typed on the tab before, newest first.
    pub typed: Vec<String>,
    /// The cluster's own list, when this identity may list it.
    pub cluster: Vec<String>,
    /// Why the cluster's list is missing — often RBAC, which is no fault.
    pub cluster_error: Option<String>,
}

pub fn namespaces(pin: &KubePin, clusters: &Clusters) -> Result<Namespaces, String> {
    let settings = list().map_err(|e| e.to_string())?;
    let config = settings.configs.iter().find(|c| c.name == pin.kubeconfig).ok_or("no such kubeconfig")?;
    let path = Path::new(&config.path);
    let contexts = kube_client::contexts(path).map_err(|e| e.to_string())?;
    let mut kubeconfig: Vec<String> = contexts.contexts.iter().filter_map(|c| c.namespace.clone()).collect();
    kubeconfig.sort();
    kubeconfig.dedup();
    let typed = settings.typed_namespaces.get(&pin.kubeconfig).cloned().unwrap_or_default();
    let (cluster, cluster_error) = match contexts.chosen(pin) {
        Some(context) => match clusters.namespaces(path, &context.name) {
            Ok(listed) => (listed, None),
            Err(e) => (Vec::new(), Some(e.to_string())),
        },
        None => (Vec::new(), Some("the chat's context is not in the kubeconfig".to_string())),
    };
    Ok(Namespaces { kubeconfig, typed, cluster, cluster_error })
}

/// A pin resolved from the files alone — no cluster asked: the kubeconfig as
/// it is on disk, the context chosen and the namespace it works in.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Resolved {
    pub config: Kubeconfig,
    pub context: String,
    pub cluster: String,
    pub namespace: String,
}

/// What a pin resolves to without a probe: a place, or the state it stopped
/// in — one of `KubeSetup`'s, without `Pinned`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Resolution {
    Ready(Resolved),
    Unready(KubeSetup),
}

/// The pin resolved as far as the files go. `setup` adds the probe to this;
/// a read that has no use for the probe goes straight here.
pub fn resolve(pin: Option<&KubePin>) -> Result<Resolution, SettingsError> {
    let Some(pin) = pin else { return Ok(Resolution::Unready(KubeSetup::NotSet)) };
    // A kubeconfig removed from Settings since the page was pinned to it.
    let Some(config) = configured(&pin.kubeconfig)? else { return Ok(Resolution::Unready(KubeSetup::NotSet)) };
    let path = Path::new(&config.path);
    if !path.is_file() {
        return Ok(Resolution::Unready(KubeSetup::Missing(config)));
    }
    let contexts = match kube_client::contexts(path) {
        Ok(contexts) => contexts,
        Err(e) => return Ok(Resolution::Unready(KubeSetup::Unreadable { config, reason: e.to_string() })),
    };
    let Some(context) = contexts.chosen(pin) else {
        return Ok(Resolution::Unready(KubeSetup::NoContext { config, context: pin.context.clone() }));
    };
    Ok(Resolution::Ready(Resolved {
        context: context.name.clone(),
        cluster: context.cluster.clone(),
        namespace: context.namespace_for(pin),
        config,
    }))
}

/// What the role is told for `pin`: the file checked now rather than trusted
/// from when it was saved, and the cluster asked what it runs and what this
/// identity may do there.
pub fn setup(pin: Option<&KubePin>, clusters: &Clusters) -> Result<KubeSetup, SettingsError> {
    match resolve(pin)? {
        Resolution::Unready(state) => Ok(state),
        Resolution::Ready(place) => {
            let reach = clusters.probe(Path::new(&place.config.path), &place.context, &place.namespace);
            Ok(KubeSetup::Pinned(KubeTarget {
                config: place.config,
                context: place.context,
                cluster: place.cluster,
                namespace: place.namespace,
                reach,
                writes: pin.is_some_and(|pin| pin.writes),
            }))
        }
    }
}

fn configured(name: &str) -> Result<Option<Kubeconfig>, SettingsError> {
    Ok(list()?.configs.into_iter().find(|c| c.name == name))
}

fn update(change: impl FnOnce(&mut KubeSettings)) -> Result<(), SettingsError> {
    settings_store::update(|s| change(&mut s.kube))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::pages::kube::Reach;
    use crate::testing::with_app_dir;

    /// The page's place is its own: before anything is picked there it is what
    /// a new chat starts with, picking there moves no chat's default, a
    /// kubeconfig picked for chats moves nothing on the page, and `writes` is
    /// never kept from the window.
    #[test]
    fn the_pages_place_is_kept_apart_from_the_chats_pick() {
        with_app_dir("kubeconfigs-page", || {
            let pin = |name: &str| KubePin { kubeconfig: name.into(), context: None, namespace: None, writes: false };
            assert_eq!(page_pin().unwrap(), None, "no kubeconfig is set up yet");
            for name in ["prod", "staging"] {
                save(Kubeconfig { name: name.to_string(), path: format!("/k/{name}"), production: false }).unwrap();
            }
            assert_eq!(page_pin().unwrap(), Some(pin("prod")), "the page starts at a new chat's kubeconfig");
            let at_staging = KubePin { kubeconfig: "staging".into(), context: Some("eks".into()), namespace: Some("orders".into()), writes: true };
            pick_page(at_staging.clone()).unwrap();
            assert_eq!(page_pin().unwrap(), Some(KubePin { writes: false, ..at_staging.clone() }), "a writes the window sent was kept");
            pick(Some("prod".to_string())).unwrap();
            assert_eq!(page_pin().unwrap().unwrap().kubeconfig, "staging", "a chat's pick moved the page");
            pick_page(at_staging).unwrap();
            assert_eq!(list().unwrap().active().map(|c| c.name.as_str()), Some("prod"), "the page's pick moved the chats");
        });
    }

    /// Resolving a pin asks no cluster: the file, the context in it, its
    /// namespace — the same states `setup` stops in, without the probe.
    #[test]
    fn resolving_reads_the_files_alone() {
        with_app_dir("kubeconfigs-resolve", || {
            assert_eq!(resolve(None).unwrap(), Resolution::Unready(KubeSetup::NotSet));
            let (config, file) = added("resolve");
            let prod = pin(None, None);
            assert_eq!(resolve(Some(&prod)).unwrap(), Resolution::Unready(KubeSetup::Missing(config.clone())));
            std::fs::write(&file, CONFIG).unwrap();
            let Resolution::Ready(place) = resolve(Some(&prod)).unwrap() else { panic!("not resolved") };
            assert_eq!((place.context.as_str(), place.cluster.as_str(), place.namespace.as_str()), ("prod", "eks", "payments"));
            assert_eq!(place.config, config);
            let chosen = pin(Some("stg"), Some("orders"));
            let Resolution::Ready(place) = resolve(Some(&chosen)).unwrap() else { panic!("not resolved") };
            assert_eq!((place.context.as_str(), place.namespace.as_str()), ("stg", "orders"));
            assert_eq!(
                resolve(Some(&pin(Some("old"), None))).unwrap(),
                Resolution::Unready(KubeSetup::NoContext { config: config.clone(), context: Some("old".into()) })
            );
            // No context pinned and the file has no current one: there is none to talk to.
            std::fs::write(&file, CONFIG.replace("current-context: prod\n", "")).unwrap();
            assert_eq!(resolve(Some(&pin(None, None))).unwrap(), Resolution::Unready(KubeSetup::NoContext { config, context: None }));
        });
    }

    /// Nothing listens on port 1, so a probe says "unreachable" at once.
    const CONFIG: &str = r#"
apiVersion: v1
kind: Config
current-context: prod
clusters:
- name: eks
  cluster: { server: "https://127.0.0.1:1" }
contexts:
- name: prod
  context: { cluster: eks, user: me, namespace: payments }
- name: stg
  context: { cluster: eks, user: me }
users:
- name: me
  user: { token: "t" }
"#;

    fn added(label: &str) -> (Kubeconfig, std::path::PathBuf) {
        let file = crate::infra::app_dir::dir().unwrap().join(format!("{label}.yaml"));
        let config = Kubeconfig { name: "prod".to_string(), path: file.to_string_lossy().into_owned(), production: false };
        save(config.clone()).unwrap();
        (config, file)
    }

    fn pin(context: Option<&str>, namespace: Option<&str>) -> KubePin {
        KubePin { kubeconfig: "prod".into(), context: context.map(Into::into), namespace: namespace.map(Into::into), writes: false }
    }

    #[test]
    fn the_setup_follows_the_file_and_the_pin() {
        with_app_dir("kubeconfigs-setup", || {
            let clusters = Clusters::default();
            assert_eq!(setup(None, &clusters).unwrap(), KubeSetup::NotSet);
            assert_eq!(setup(Some(&pin(None, None)), &clusters).unwrap(), KubeSetup::NotSet, "no such kubeconfig");

            let (config, file) = added("setup");
            assert_eq!(setup(Some(&pin(None, None)), &clusters).unwrap(), KubeSetup::Missing(config.clone()));

            std::fs::write(&file, "not: [a kubeconfig").unwrap();
            assert!(matches!(setup(Some(&pin(None, None)), &clusters).unwrap(), KubeSetup::Unreadable { .. }));

            std::fs::write(&file, CONFIG).unwrap();
            let gone = setup(Some(&pin(Some("old"), None)), &clusters).unwrap();
            assert_eq!(gone, KubeSetup::NoContext { config: config.clone(), context: Some("old".into()) });

            let KubeSetup::Pinned(target) = setup(Some(&pin(None, None)), &clusters).unwrap() else { panic!("not pinned") };
            assert_eq!((target.context.as_str(), target.namespace.as_str(), target.cluster.as_str()), ("prod", "payments", "eks"));
            assert!(matches!(target.reach, Reach::Unreachable(_)), "{:?}", target.reach);

            let KubeSetup::Pinned(chosen) = setup(Some(&pin(Some("stg"), Some("orders"))), &clusters).unwrap() else {
                panic!("not pinned")
            };
            assert_eq!((chosen.context.as_str(), chosen.namespace.as_str()), ("stg", "orders"));
        });
    }

    /// The file's namespaces and the typed ones are there whatever the
    /// cluster says; an unreachable cluster costs its list, not the menu.
    #[test]
    fn namespaces_come_from_the_file_the_user_and_the_cluster_when_it_answers() {
        with_app_dir("kubeconfigs-namespaces", || {
            let (_, file) = added("namespaces");
            std::fs::write(&file, CONFIG).unwrap();
            remember_namespace("prod", "orders").unwrap();
            let listed = namespaces(&pin(None, None), &Clusters::default()).unwrap();
            assert_eq!(listed.kubeconfig, ["payments"]);
            assert_eq!(listed.typed, ["orders"]);
            assert!(listed.cluster.is_empty());
            assert!(listed.cluster_error.is_some());
        });
    }

    #[test]
    fn the_last_pick_is_kept_and_cleared() {
        with_app_dir("kubeconfigs-pick", || {
            for name in ["prod", "staging"] {
                save(Kubeconfig { name: name.to_string(), path: format!("/k/{name}"), production: false }).unwrap();
            }
            pick(Some("staging".to_string())).unwrap();
            assert_eq!(list().unwrap().active().map(|c| c.name.clone()).as_deref(), Some("staging"));
            pick(None).unwrap();
            assert_eq!(list().unwrap().active().map(|c| c.name.clone()).as_deref(), Some("prod"));
        });
    }
}

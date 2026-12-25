import { Channel, invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { inTauri } from "../../ui/backend";

/** A kubeconfig file Chat mode's Kubernetes role can be pointed at — by path, never contents. */
export type Kubeconfig = {
  name: string;
  path: string;
  /** The user's mark: every change to its clusters asks, and the card says where it lands. */
  production?: boolean;
};
export type KubeSettings = { configs: Kubeconfig[]; active: string | null };

export async function kubeSettings(): Promise<KubeSettings> {
  return invoke<KubeSettings>("kube_settings_get");
}

/** Adds it, or replaces the one of that name. Refused unless a file is at `path`; `~` is the home folder. */
export async function saveKubeconfig(name: string, path: string): Promise<void> {
  await invoke("kubeconfig_save", { name, path });
}

export async function setKubeconfigProduction(name: string, production: boolean): Promise<void> {
  await invoke("kubeconfig_production_set", { name, production });
}

export async function removeKubeconfig(name: string): Promise<void> {
  await invoke("kubeconfig_remove", { name });
}

/** The one the role works with; `null` goes back to the first. */
export async function pickKubeconfig(name: string | null): Promise<void> {
  await invoke("kubeconfig_pick", { name });
}

/** The one in use, as the backend reads it: the picked one, or the first when none is picked. */
export function activeKubeconfig(settings: KubeSettings | null): Kubeconfig | null {
  if (!settings) return null;
  if (settings.active === null) return settings.configs[0] ?? null;
  return settings.configs.find((c) => c.name === settings.active) ?? null;
}

/** Mirrors `domain::pages::kube::KubePin`: where a chat works. `null` picks what `kubectl` would. */
export type KubePin = {
  kubeconfig: string;
  context: string | null;
  namespace: string | null;
  /** "Allow changes" in the chat's settings: its tools may change the cluster. Absent is read-only. */
  writes?: boolean;
};
export type KubeContext = { name: string; cluster: string; namespace: string | null };
export type KubeContexts = { contexts: KubeContext[]; current: string | null };
/** The namespaces a chat's menu offers, by where each came from. */
export type KubeNamespaces = { kubeconfig: string[]; typed: string[]; cluster: string[]; clusterError: string | null };

/** A kubeconfig's contexts, from the file alone. */
export async function kubeContexts(kubeconfig: string): Promise<KubeContexts> {
  return invoke<KubeContexts>("kube_contexts", { kubeconfig });
}

/** The file's namespaces, the typed ones, and the cluster's when this identity may list them. */
export async function kubeNamespaces(pin: KubePin): Promise<KubeNamespaces> {
  return invoke<KubeNamespaces>("kube_namespaces", { pin });
}

/** A namespace typed in a chat's panel, offered again for that kubeconfig. */
export async function rememberNamespace(kubeconfig: string, namespace: string): Promise<void> {
  await invoke("kube_namespace_remember", { kubeconfig, namespace });
}

/** The context a pin names, or the file's current one — as the backend reads it. */
export function chosenContext(contexts: KubeContexts | null, pin: KubePin | null): KubeContext | null {
  if (!contexts || !pin) return null;
  const name = pin.context ?? contexts.current;
  return contexts.contexts.find((c) => c.name === name) ?? null;
}

/** The namespace a pin names, or its context's, or `default`. */
export function chosenNamespace(context: KubeContext | null, pin: KubePin | null): string {
  return pin?.namespace ?? context?.namespace ?? "default";
}

/** Mirrors `domain::pages::kube::KubeChange`. */
export type KubeChange = {
  id: string;
  at: string;
  kubeconfig: string;
  context: string;
  namespace: string;
  kind: string;
  name: string;
  tool: string;
  summary: string;
  error: string | null;
  /** The change this one put back, when it is an undo. */
  undoes: string | null;
};

/** Mirrors `domain::pages::runbooks::Runbook`. */
export type Runbook = {
  name: string;
  /** When the model reads it, in a line: a failure's sign or a brief. */
  when: string;
  /** The whole note, Markdown. */
  text: string;
  /** The user's file, not the app's. */
  own: boolean;
};

/** The runbooks a Kubernetes chat is told of, and the folder the user's own are read from. */
export async function kubeRunbooks(): Promise<{ dir: string; runbooks: Runbook[] }> {
  return invoke("kube_runbooks");
}

/** What the app changed in the user's clusters and can still put back, newest first. */
export async function kubeChanges(): Promise<KubeChange[]> {
  return invoke<KubeChange[]>("kube_changes");
}

/** Mirrors `domain::pages::kube_page::PageSetup`: where the Kubernetes page's pin resolves to, as data. */
export type KubePageSetup =
  | { state: "notSet" }
  | { state: "missing"; kubeconfig: string }
  | { state: "unreadable"; kubeconfig: string; reason: string }
  | { state: "noContext"; kubeconfig: string; context: string | null }
  | {
      state: "pinned";
      kubeconfig: string;
      production: boolean;
      context: string;
      cluster: string;
      namespace: string;
      /** The API server's version, when it answered. */
      version: string | null;
      /** Why it did not answer, when it did not. */
      unreachable: string | null;
    };

/** One row of the page's pod list — `domain::pages::kube_page::PodRow`. */
export type KubePodRow = {
  name: string;
  ready: string;
  status: string;
  restarts: number;
  age: string;
  /** Something is wrong with it, as `pod_findings` sees it. */
  problem: boolean;
  /** The Deployment that runs it, when a ReplicaSet of one does — its overview lists this pod. */
  owner?: string | null;
};

/** One row of the page's deployment list — `domain::pages::kube_page::DeploymentRow`. */
export type KubeDeploymentRow = {
  uid: string;
  name: string;
  ready: string;
  replicas: number;
  upToDate: number;
  available: number;
  age: string;
  /** Where its rollout stands, in words. */
  rollout: string;
  /** The controller gave up: waiting longer changes nothing. */
  stuck: boolean;
};

/** A pod as its sheet shows it — `domain::pages::kube_page::PodDetail`. */
export type KubePodDetail = {
  name: string;
  status: string;
  ready: string;
  restarts: number;
  age: string;
  node: string;
  findings: string[];
  containers: string[];
  /** The container whose log the panel opens on. */
  container: string | null;
  /** Whether the log before its last restart is the one to read. */
  previous: boolean;
};

/** One container's log — `domain::pages::kube_page::PodLogs`. */
export type KubePodLogs = { containers: string[]; container: string; previous: boolean; text: string };

/** One object's difference, as the confirmation dialog shows it — `domain::pages::kube_page::PreviewDiff`. */
export type KubePreviewDiff = { title: string; linesAdded: number; linesRemoved: number; unified: string; truncated: boolean };

/** What a change from the page would do — `domain::pages::kube_page::ChangePreview`. */
export type KubeChangePreview = {
  uid: string;
  revision: string;
  /** `context eks · namespace orders` — read before agreeing. */
  place: string;
  summary: string;
  /** Whether it can be undone, what would put it back. */
  notes: string[];
  production: boolean;
  diffs: KubePreviewDiff[];
};

/** What a change from the page did, in the words of its audit line — `domain::pages::kube_page::ChangeDone`. */
export type KubeChangeDone = { text: string; summary: string };

/** Where the page's watch looks, as the cluster resolves it: what a `kube-page:changed` event is about. */
export type KubePlace = { kubeconfig: string; context: string; namespace: string };

/**
 * The page's target changed in the cluster: read both lists again. Pinned on
 * the Rust side in `commands/pages/kube_page.rs`. The page's own channel: the
 * Kubernetes role's call cards plan a `kube:changed` of their own shape.
 */
export const KUBE_PAGE_EVENT = "kube-page:changed";

export async function onKubeChanged(handler: (place: KubePlace) => void): Promise<UnlistenFn> {
  if (!inTauri()) return () => {};
  return listen<KubePlace>(KUBE_PAGE_EVENT, ({ payload }) => handler(payload));
}

/** Where the Kubernetes page looks, as it was left there: its own pin, `null` until set. */
export async function kubePagePin(): Promise<KubePin | null> {
  return invoke<KubePin | null>("kube_page_pin");
}

/** Keeps where the page looks. A `writes` on it means nothing there. */
export async function setKubePagePin(pin: KubePin): Promise<void> {
  await invoke("kube_page_pin_set", { pin });
}

/** Where the page's pin resolves to and what the cluster said when asked. */
export async function kubePageSetup(pin: KubePin | null): Promise<KubePageSetup> {
  return invoke<KubePageSetup>("kube_page_setup", { pin });
}

/** The pods of the page's namespace. */
export async function kubePagePods(pin: KubePin | null): Promise<KubePodRow[]> {
  return invoke<KubePodRow[]>("kube_page_pods", { pin });
}

/** The deployments of the page's namespace. */
export async function kubePageDeployments(pin: KubePin | null): Promise<KubeDeploymentRow[]> {
  return invoke<KubeDeploymentRow[]>("kube_page_deployments", { pin });
}

/** One pod of the page's namespace. */
export async function kubePagePod(pin: KubePin | null, name: string): Promise<KubePodDetail> {
  return invoke<KubePodDetail>("kube_page_pod", { pin, name });
}

/** One container's log of a pod; the pod's default container when `container` is null, and its own word on `previous`. */
export async function kubePageLogs(pin: KubePin | null, pod: string, container: string | null, previous: boolean | null, tail: number | null = null): Promise<KubePodLogs> {
  return invoke<KubePodLogs>("kube_page_logs", { pin, pod, container, previous, tail });
}

/** A deployment of the page's namespace as YAML to edit. */
export async function kubePageManifest(pin: KubePin | null, name: string): Promise<string> {
  return invoke<string>("kube_page_manifest", { pin, name });
}

export async function kubePageScalePreview(pin: KubePin | null, name: string, replicas: number): Promise<KubeChangePreview> {
  return invoke<KubeChangePreview>("kube_page_scale_preview", { pin, name, replicas });
}

export async function kubePageScale(pin: KubePin | null, name: string, replicas: number, revision: string): Promise<KubeChangeDone> {
  return invoke<KubeChangeDone>("kube_page_scale", { pin, name, replicas, revision });
}

/** What restarting a deployment would do, for the dialog that asks first. */
export async function kubePageRestartPreview(pin: KubePin | null, name: string): Promise<KubeChangePreview> {
  return invoke<KubeChangePreview>("kube_page_restart_preview", { pin, name });
}

/** Restarts a deployment of the page's namespace. */
export async function kubePageRestart(pin: KubePin | null, name: string, revision: string): Promise<KubeChangeDone> {
  return invoke<KubeChangeDone>("kube_page_restart", { pin, name, revision });
}

/** What saving a deployment's manifest would do, for the dialog that asks first. */
export async function kubePageApplyPreview(pin: KubePin | null, name: string, manifest: string): Promise<KubeChangePreview> {
  return invoke<KubeChangePreview>("kube_page_apply_preview", { pin, name, manifest });
}

/** Saves a deployment's manifest of the page's namespace. */
export async function kubePageApply(pin: KubePin | null, name: string, manifest: string, revision: string): Promise<KubeChangeDone> {
  return invoke<KubeChangeDone>("kube_page_apply", { pin, name, manifest, revision });
}

/** The page is on screen for `pin`'s target: the backend polls its lists until `kubePageUnfollow`. */
export async function kubePageFollow(pin: KubePin): Promise<void> {
  if (!inTauri()) return;
  await invoke("kube_page_follow", { pin });
}

/** The page stopped looking at `pin`'s target — it may no longer be the one the page looks at now. */
export async function kubePageUnfollow(pin: KubePin): Promise<void> {
  if (!inTauri()) return;
  await invoke("kube_page_unfollow", { pin });
}

export type LogBatch = { lines: string[]; bytes: number; count: number };

/** Acknowledge one delivery at a time. Even a close before the initial null
 * handshake gets through once the backend has registered this channel. */
export function streamPodLog(pin: KubePin, pod: string, container: string, receive: (batch: LogBatch) => void, ended: (error?: unknown) => void) {
  const channel = new Channel<LogBatch | null>();
  let closed = false;
  const control = () => invoke<void>("kube_log_control", { id: channel.id, stop: closed }).catch(() => {});
  channel.onmessage = (batch) => {
    if (!closed && batch) receive(batch);
    void control();
  };
  void invoke<void>("kube_log_live", { pin, pod, container, channel }).then(
    () => { if (!closed) ended(); },
    (error) => { if (!closed) ended(error); },
  );
  return () => {
    closed = true;
    void control();
  };
}

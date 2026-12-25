import { useCallback, useEffect, useRef, useState } from "react";
import {
  kubePageDeployments,
  kubePageFollow,
  kubePageLogs,
  kubePageManifest,
  kubePagePin,
  kubePagePod,
  kubePagePods,
  kubePageSetup,
  kubePageUnfollow,
  onKubeChanged,
  setKubePagePin,
  type KubeDeploymentRow,
  type KubePageSetup,
  type KubePin,
  type KubePlace,
  type KubePodDetail,
  type KubePodLogs,
  type KubePodRow,
} from "../../../lib/pages/kube/kube";
import { errorText } from "../../../lib/ui/i18n";
import { useKubeconfigs } from "./useKubeconfigs";

function targetScope(setup: KubePageSetup | null) {
  return setup?.state === "pinned" ? JSON.stringify([setup.kubeconfig, setup.cluster, setup.context, setup.namespace]) : "";
}

function resolvedPin({ kubeconfig, context, namespace }: KubePlace): KubePin {
  return { kubeconfig, context, namespace, writes: false };
}

/** Which list the page shows. */
export type KubeKind = "pods" | "deployments";

/**
 * Whether an event is the page's own watch speaking: the kubeconfig it watches
 * is the page's. It is the only watch the page has. The context and namespace
 * in the event are as the watcher resolved them just now — the kubeconfig's
 * current context may have moved since the page resolved its own, and that
 * move is news as well: reading the lists again re-reads the setup too.
 */
export function isOurWatch(changed: KubePlace, place: KubePlace | null): boolean {
  return place !== null && changed.kubeconfig === place.kubeconfig;
}

/**
 * The Kubernetes page's state: its own pin — read once, saved on every pick —
 * what that pin resolves to, and the namespace's pods and deployments, read
 * when the pin is pinned to a cluster and again on Refresh.
 */
export function useKubePage(visible = true) {
  const kube = useKubeconfigs(visible);
  const [pin, setPin] = useState<KubePin | null>(null);
  const [pinRead, setPinRead] = useState(false);
  const [setup, setSetup] = useState<KubePageSetup | null>(null);
  const [pods, setPods] = useState<KubePodRow[]>([]);
  const [deployments, setDeployments] = useState<KubeDeploymentRow[]>([]);
  const [reading, setReading] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    if (!visible) {
      setPinRead(false);
      setSetup(null);
      setPods([]);
      setDeployments([]);
      return;
    }
    kubePagePin().then(
      (stored) => {
        if (!live) return;
        setPin(stored);
        setPinRead(true);
      },
      (e) => {
        if (!live) return;
        setError(errorText(e));
        setPinRead(true);
      },
    );
    return () => {
      live = false;
    };
  }, [visible]);

  // The lists stay while the same target is read again — a refresh must not
  // blank the page or close a sheet that is open on a row; another target
  // starts with nothing.
  const pinKey = `${pin?.kubeconfig ?? ""}|${pin?.context ?? ""}|${pin?.namespace ?? ""}`;
  const shownScope = useRef("");
  const shownPin = useRef<string | null>(null);
  useEffect(() => {
    if (!visible || !pinRead) return;
    let live = true;
    const anotherTarget = shownPin.current !== pinKey;
    shownPin.current = pinKey;
    setError(null);
    if (anotherTarget) {
      setSetup(null);
      setPods([]);
      setDeployments([]);
    }
    setReading(true);
    kubePageSetup(pin).then(
      (next) => {
        if (!live) return;
        const scope = targetScope(next);
        if (!scope || scope !== shownScope.current) {
          setPods([]);
          setDeployments([]);
        }
        shownScope.current = scope;
        setSetup(next);
        if (next.state !== "pinned") {
          setReading(false);
          return;
        }
        const resolved = resolvedPin(next);
        Promise.all([kubePagePods(resolved), kubePageDeployments(resolved)]).then(
          ([nextPods, nextDeployments]) => {
            if (!live) return;
            setPods(nextPods);
            setDeployments(nextDeployments);
            setReading(false);
          },
          (e) => {
            if (!live) return;
            setError(errorText(e));
            setReading(false);
          },
        );
      },
      (e) => {
        if (!live) return;
        setError(errorText(e));
        setReading(false);
      },
    );
    return () => {
      live = false;
    };
  }, [pin, pinRead, refresh, visible]);

  /** Where the page looks from now on: kept for the next visit, its lists read again. */
  const pick = useCallback(async (next: KubePin) => {
    setError(null);
    try {
      await setKubePagePin(next);
      setPin(next);
      return true;
    } catch (e) {
      setError(errorText(e));
      return false;
    }
  }, []);

  // While the page is on screen its target is watched in the backend: the
  // watch says only that the lists would differ, and the page reads them again.
  // It is the page's own target as the cluster resolved it — the pin may name
  // no context or namespace and still be pinned.
  const place: KubePlace | null = setup?.state === "pinned" ? { kubeconfig: setup.kubeconfig, context: setup.context, namespace: setup.namespace } : null;
  const placeKey = place ? `${place.kubeconfig}|${place.context}|${place.namespace}` : "";
  const followed = useRef<KubePin | null>(null);
  useEffect(() => {
    if (!visible || !place || !pin || !pin.kubeconfig) return;
    let live = true;
    let off: (() => void) | undefined;
    followed.current = pin;
    const stops = onKubeChanged((changed) => {
      // A refresh reads the setup too: a context or namespace the kubeconfig
      // now resolves to differently is put on the page with the lists.
      if (isOurWatch(changed, place)) setRefresh((n) => n + 1);
    });
    void stops.then((fn) => (live ? (off = fn) : fn()));
    void kubePageFollow(pin).catch(() => {});
    return () => {
      live = false;
      off?.();
      const was = followed.current;
      followed.current = null;
      if (was) void kubePageUnfollow(was).catch(() => {});
    };
  }, [placeKey, pinKey, visible]);

  return {
    scope: targetScope(setup),
    resolved: place ? resolvedPin(place) : null,
    configs: kube.configs,
    pin,
    setup,
    place,
    pods,
    deployments,
    reading,
    error,
    pick,
    refresh: useCallback(() => setRefresh((n) => n + 1), []),
  };
}

/**
 * One pod as its sheet shows it: its state, and one container's log. `null`
 * for the container or for `previous` is the pod's own word — the container
 * that explains it and whether the log before its last restart is the one.
 */
export function useKubePod(pin: KubePin | null, name: string | null, place: KubePlace | null) {
  const [detail, setDetail] = useState<KubePodDetail | null>(null);
  const [logs, setLogs] = useState<KubePodLogs | null>(null);
  const [container, setContainer] = useState<string | null>(null);
  const [previous, setPrevious] = useState<boolean | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [logRefresh, setLogRefresh] = useState(0);
  const [detailRefresh, setDetailRefresh] = useState(0);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [logError, setLogError] = useState<string | null>(null);
  const kubeconfig = pin?.kubeconfig ?? "";
  const context = pin?.context ?? null;
  const namespace = pin?.namespace ?? null;
  // What the sheet shows now, for the live read to compare a container's restarts against.
  const shown = useRef<KubePodDetail | null>(null);
  shown.current = detail;

  useEffect(() => {
    setDetail(null);
    setLogs(null);
    setContainer(null);
    setPrevious(null);
    setDetailError(null);
    setLogError(null);
  }, [kubeconfig, context, namespace, name]);

  useEffect(() => {
    if (!name || !kubeconfig) return;
    let live = true;
    kubePagePod(pin, name).then(
      (next) => {
        if (!live) return;
        const before = shown.current;
        setDetail(next);
        setDetailError(null);
        if (before && next.restarts !== before.restarts) setLogRefresh((n) => n + 1);
      },
      (e) => live && setDetailError(errorText(e)),
    );
    return () => {
      live = false;
    };
  }, [kubeconfig, context, namespace, name, refresh, detailRefresh]);

  useEffect(() => {
    if (!name || !kubeconfig) return;
    let live = true;
    kubePageLogs(pin, name, container, previous).then(
      (next) => {
        if (!live) return;
        setLogs(next);
        setLogError(null);
      },
      (e) => live && setLogError(errorText(e)),
    );
    return () => {
      live = false;
    };
  }, [kubeconfig, context, namespace, name, container, previous, refresh, logRefresh]);

  // While the sheet is open the watcher says when the pod's cluster changed:
  // the pod is read again, and its log when a container restarted — the log
  // before the restart is then what explains it. An answer landing after the
  // sheet moved on to another pod is not that pod's.
  useEffect(() => {
    if (!name || !kubeconfig || !place) return;
    let live = true;
    let off: (() => void) | undefined;
    const stops = onKubeChanged((changed) => {
      if (!isOurWatch(changed, place)) return;
      if (live) setDetailRefresh((n) => n + 1);
    });
    void stops.then((fn) => (live ? (off = fn) : fn()));
    return () => {
      live = false;
      off?.();
    };
  }, [kubeconfig, context, namespace, name, place?.kubeconfig]);

  return {
    detail,
    logs,
    container: container ?? logs?.container ?? detail?.container ?? null,
    previous: previous ?? logs?.previous ?? detail?.previous ?? false,
    /** A container another than the last asked for: the pod's word on `previous` applies afresh. */
    pickContainer: (next: string | null) => {
      if (next === container && previous === null) return;
      setLogs(null);
      setLogError(null);
      setContainer(next);
      setPrevious(null);
    },
    setPrevious: (next: boolean) => {
      setLogs(null);
      setLogError(null);
      setPrevious(next);
    },
    refresh: () => setRefresh((n) => n + 1),
    error: detailError ?? logError,
  };
}

/**
 * One deployment's manifest as the editor edits it: read when the sheet opens,
 * and again after a save — the editor then shows what the cluster has.
 */
export function useKubeManifest(pin: KubePin | null, name: string | null, available = true) {
  const [manifest, setManifest] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);
  const kubeconfig = pin?.kubeconfig ?? "";
  const context = pin?.context ?? null;
  const namespace = pin?.namespace ?? null;

  useEffect(() => {
    setManifest(null);
    setError(null);
  }, [kubeconfig, context, namespace, name]);

  useEffect(() => {
    if (!available || !name || !kubeconfig) return;
    let live = true;
    kubePageManifest(pin, name).then(
      (text) => {
        if (!live) return;
        setManifest(text);
        setError(null);
      },
      (e) => live && setError(errorText(e)),
    );
    return () => {
      live = false;
    };
  }, [kubeconfig, context, namespace, name, refresh, available]);

  // Show the accepted text until the server returns its normalized YAML.
  // The editor keeps any subsequent edits separately from this baseline.
  const reload = (submitted: string) => {
    setManifest(submitted);
    setRefresh((n) => n + 1);
  };
  return { manifest, error, reload };
}

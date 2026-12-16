import { useCallback, useEffect, useState } from "react";
import {
  kubePageDeployments,
  kubePageLogs,
  kubePagePin,
  kubePagePod,
  kubePagePods,
  kubePageSetup,
  setKubePagePin,
  type KubeDeploymentRow,
  type KubePageSetup,
  type KubePin,
  type KubePodDetail,
  type KubePodLogs,
  type KubePodRow,
} from "../lib/kube";
import { errorText } from "../lib/i18n";
import { useKubeconfigs } from "./useKubeconfigs";

/** Which list the page shows. */
export type KubeKind = "pods" | "deployments";

/**
 * The Kubernetes page's state: its own pin — read once, saved on every pick —
 * what that pin resolves to, and the namespace's pods and deployments, read
 * when the pin is pinned to a cluster and again on Refresh.
 */
export function useKubePage() {
  const kube = useKubeconfigs();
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
  }, []);

  useEffect(() => {
    if (!pinRead) return;
    let live = true;
    setError(null);
    setSetup(null);
    setPods([]);
    setDeployments([]);
    setReading(true);
    kubePageSetup(pin).then(
      (next) => {
        if (!live) return;
        setSetup(next);
        if (next.state !== "pinned") {
          setReading(false);
          return;
        }
        Promise.all([kubePagePods(pin), kubePageDeployments(pin)]).then(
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
  }, [pin, pinRead, refresh]);

  /** Where the page looks from now on: kept for the next visit, its lists read again. */
  const pick = useCallback(async (next: KubePin) => {
    setError(null);
    try {
      await setKubePagePin(next);
      setPin(next);
    } catch (e) {
      setError(errorText(e));
    }
  }, []);

  return {
    configs: kube.configs,
    pin,
    setup,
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
export function useKubePod(pin: KubePin | null, name: string | null) {
  const [detail, setDetail] = useState<KubePodDetail | null>(null);
  const [logs, setLogs] = useState<KubePodLogs | null>(null);
  const [container, setContainer] = useState<string | null>(null);
  const [previous, setPrevious] = useState<boolean | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const kubeconfig = pin?.kubeconfig ?? "";
  const context = pin?.context ?? null;
  const namespace = pin?.namespace ?? null;

  useEffect(() => {
    setDetail(null);
    setLogs(null);
    setContainer(null);
    setPrevious(null);
    setError(null);
  }, [kubeconfig, context, namespace, name]);

  useEffect(() => {
    if (!name || !kubeconfig) return;
    let live = true;
    kubePagePod(pin, name).then(
      (next) => live && setDetail(next),
      (e) => live && setError(errorText(e)),
    );
    return () => {
      live = false;
    };
  }, [kubeconfig, context, namespace, name, refresh]);

  useEffect(() => {
    if (!name || !kubeconfig) return;
    let live = true;
    kubePageLogs(pin, name, container, previous).then(
      (next) => {
        if (!live) return;
        setLogs(next);
        setError(null);
      },
      (e) => live && setError(errorText(e)),
    );
    return () => {
      live = false;
    };
  }, [kubeconfig, context, namespace, name, container, previous, refresh]);

  return {
    detail,
    logs,
    container: container ?? logs?.container ?? detail?.container ?? null,
    previous: logs?.previous ?? detail?.previous ?? false,
    /** A container another than the last asked for: the pod's word on `previous` applies afresh. */
    pickContainer: (next: string | null) => {
      setContainer(next);
      setPrevious(null);
    },
    setPrevious,
    refresh: () => setRefresh((n) => n + 1),
    error,
  };
}

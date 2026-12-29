import { useEffect, useRef, useState } from "react";
import { errorText } from "../../../lib/ui/i18n";
import { streamPodLog, type KubePin, type KubePodLogs, type LogBatch } from "../../../lib/pages/kube/kube";

const encoder = new TextEncoder();
const empty: LogBatch = { lines: [], bytes: 0, count: 0 };

/** The producer already capped each batch. Only older rows need measuring. */
export function appendLog(before: LogBatch, batch: LogBatch): LogBatch {
  // A burst that already evicted records cannot be joined to an older prefix.
  if (!before.count || batch.count >= 2000 || batch.count > batch.lines.length) {
    return { ...batch, count: before.count + batch.count };
  }
  const lines = before.lines.concat(batch.lines);
  let bytes = before.bytes + batch.bytes;
  let start = 0;
  while (lines.length - start > 2000 || bytes > 2 * 1024 * 1024) {
    bytes -= encoder.encode(lines[start++]).length + 1;
  }
  return { lines: start ? lines.slice(start) : lines, bytes, count: before.count + batch.count };
}

export function useLiveLog(active: boolean, pin: KubePin | null, name: string, logs: KubePodLogs | null, searching: boolean) {
  const [live, setLive] = useState(false);
  const [paused, setPaused] = useState(false);
  const [away, setAway] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [tail, setTail] = useState(empty);
  const shown = useRef(empty);
  const available = !!pin && !!logs && !logs.previous;

  useEffect(() => {
    setTail(empty);
    shown.current = empty;
    setStatus(null);
    setPaused(false);
    setAway(false);
    if (!available) setLive(false);
  }, [logs, available]);

  useEffect(() => {
    if (!live || !active || !pin || !logs || logs.previous) return;
    // The stream starts with its own tail. Replace the snapshot on the
    // first delivery, including on a reconnect, so there is no overlap.
    let latest = empty;
    setStatus(null);
    return streamPodLog(pin, name, logs.container, (batch) => {
      latest = appendLog(latest, batch);
      setTail(latest);
    }, (error) => {
      setLive(false);
      setStatus(error ? errorText(error) : "");
    });
  }, [live, active, pin?.kubeconfig, pin?.context, pin?.namespace, name, logs]);

  useEffect(() => {
    if (!active || !live) {
      setPaused(false);
      setAway(false);
    }
  }, [active, live]);

  const frozen = live && (paused || away || searching);
  const visible = frozen ? shown.current : tail;
  useEffect(() => { shown.current = visible; }, [visible]);

  return {
    available, live, setLive, paused, setPaused, away, setAway, status,
    lines: visible.count ? visible.lines : null,
    unread: Math.max(0, tail.count - visible.count),
    latest: () => { setPaused(false); setAway(false); },
  };
}

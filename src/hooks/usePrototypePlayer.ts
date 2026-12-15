import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { errorText, t } from "../lib/i18n";
import type { PrototypeCanvas } from "../lib/prototype";
import { matches } from "../lib/shortcuts";

/** The device stays full screen as its sandboxed page changes. */
export function usePrototypePlayer(canvas: PrototypeCanvas | undefined, redraw: string, onNotify: (message: string) => void) {
  const host = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const [history, setHistory] = useState<string[]>([]);
  const [warning, setWarning] = useState("");
  const playable = canvas?.kind === "web" || canvas?.kind === "mobile";
  const first = playable ? canvas.frames[0]?.id : undefined;
  const active = history.length > 0;
  const current = playable ? canvas.frames.find(item => item.id === history[history.length - 1]) : undefined;

  useLayoutEffect(() => setWarning(""), [redraw, current?.revision]);

  const start = async (id = first) => {
    const element = host.current;
    if (!element || !first || !id) return;
    try {
      await element.requestFullscreen();
      if (document.fullscreenElement === element) {
        setWarning("");
        setHistory([id]);
      }
    } catch (e) {
      onNotify(t("ui.proto.fullscreen.refused", { reason: errorText(e) }));
    }
  };

  const stop = useCallback(async () => {
    if (host.current && document.fullscreenElement === host.current) {
      try {
        await document.exitFullscreen();
      } catch (e) {
        setWarning(errorText(e));
        return;
      }
    }
    setHistory([]);
  }, []);

  useEffect(() => {
    if (!active) return;
    if (!current) {
      void stop();
      return;
    }
    const changed = () => {
      // A video inside the device can temporarily own the top fullscreen layer.
      if (!host.current?.contains(document.fullscreenElement)) setHistory([]);
    };
    const close = (e: KeyboardEvent) => {
      if (document.fullscreenElement !== host.current || !matches(e, "close")) return;
      e.preventDefault();
      e.stopPropagation();
      void stop();
    };
    const heard = (event: MessageEvent) => {
      if (!event.source || event.source !== frame.current?.contentWindow) return;
      const data = event.data;
      if (data?.kibo === "frame-escape" && document.fullscreenElement === host.current) void stop();
      if (data?.kibo === "page-error" && typeof data.message === "string") setWarning(data.message.slice(0, 500));
      if (data?.kibo !== "goto" || typeof data.id !== "string") return;
      if (!canvas?.frames.some(item => item.id === data.id)) {
        setWarning(t("ui.proto.play.missing", { id: data.id.slice(0, 251) }));
        return;
      }
      setWarning("");
      setHistory(old => old[old.length - 1] === data.id ? old : [...old, data.id]);
    };
    document.addEventListener("fullscreenchange", changed);
    window.addEventListener("keydown", close, true);
    window.addEventListener("message", heard);
    return () => {
      document.removeEventListener("fullscreenchange", changed);
      window.removeEventListener("keydown", close, true);
      window.removeEventListener("message", heard);
    };
  }, [active, current, canvas, stop]);

  const previous = history.slice(0, -1).filter(id => canvas?.frames.some(item => item.id === id));
  const back = () => {
    if (previous.length) {
      setHistory(previous);
      setWarning("");
    }
  };
  return { host, frame, first, active, current, start, stop, warning, back, canGoBack: previous.length > 0 };
}

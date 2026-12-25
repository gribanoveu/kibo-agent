import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { errorText, t } from "../../../lib/ui/i18n";
import { slideStep, type PrototypeCanvas } from "../../../lib/pages/artifacts/prototype";
import { matches } from "../../../lib/shortcuts";

/** The device stays full screen as its sandboxed page changes. */
export function usePrototypePlayer(canvas: PrototypeCanvas | undefined, redraw: string, onNotify: (message: string) => void) {
  const host = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const [history, setHistory] = useState<string[]>([]);
  const [warning, setWarning] = useState("");
  const first = canvas?.kind ? canvas.frames[0]?.id : undefined;
  const active = history.length > 0;
  const current = canvas?.kind ? canvas.frames.find(item => item.id === history[history.length - 1]) : undefined;

  useLayoutEffect(() => setWarning(""), [redraw, current?.id, current?.revision]);

  const step = useCallback((direction: number) => {
    if (canvas?.kind !== "deck" || !direction) return;
    setHistory(old => {
      const index = canvas.frames.findIndex(item => item.id === old[old.length - 1]);
      const target = index >= 0 && canvas.frames[index + direction];
      return target ? [target.id] : old;
    });
  }, [canvas]);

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
    const keydown = (e: KeyboardEvent) => {
      if (document.fullscreenElement !== host.current || e.defaultPrevented) return;
      if (!matches(e, "close")) {
        if (canvas?.kind !== "deck") return;
        if (e.target instanceof HTMLElement && (e.target.isContentEditable || e.target.closest("input,textarea,select,button"))) return;
        const direction = matches(e, "slidePrev") ? -1 : matches(e, "slideNext") ? 1 : 0;
        if (!direction) return;
        e.preventDefault();
        e.stopPropagation();
        step(direction);
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      void stop();
    };
    const heard = (event: MessageEvent) => {
      if (!event.source || event.source !== frame.current?.contentWindow) return;
      const data = event.data;
      if (data?.kibo === "frame-escape" && document.fullscreenElement === host.current) void stop();
      if (data?.kibo === "page-error" && typeof data.message === "string") setWarning(data.message.slice(0, 500));
      if (canvas?.kind === "deck") {
        if (data?.kibo === "slide-key" && document.fullscreenElement === host.current) step(slideStep(data.key));
        return;
      }
      if (data?.kibo !== "goto" || typeof data.id !== "string") return;
      if (!canvas?.frames.some(item => item.id === data.id)) {
        setWarning(t("ui.proto.play.missing", { id: data.id.slice(0, 251) }));
        return;
      }
      setWarning("");
      setHistory(old => old[old.length - 1] === data.id ? old : [...old, data.id]);
    };
    document.addEventListener("fullscreenchange", changed);
    window.addEventListener("keydown", keydown, true);
    window.addEventListener("message", heard);
    return () => {
      document.removeEventListener("fullscreenchange", changed);
      window.removeEventListener("keydown", keydown, true);
      window.removeEventListener("message", heard);
    };
  }, [active, current, canvas, stop, step]);

  const previous = history.slice(0, -1).filter(id => canvas?.frames.some(item => item.id === id));
  const back = () => {
    if (previous.length) {
      setHistory(previous);
      setWarning("");
    }
  };
  return { host, frame, first, active, current, start, stop, step, warning, back, canGoBack: previous.length > 0 };
}

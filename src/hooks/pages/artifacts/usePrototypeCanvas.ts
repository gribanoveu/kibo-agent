import { usePrototypePlayer } from "./usePrototypePlayer";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { errorText, t } from "../../../lib/ui/i18n";
import { canvasPoint, type Discussion, type Pointed, prototypeCanvas, savePrototypeLayout, slideStep, type CanvasLayout, type PrototypeCanvas } from "../../../lib/pages/artifacts/prototype";
import type { PrototypePreview } from "./usePrototypePreview";
import { matches } from "../../../lib/shortcuts";

// A fast second drag must reach the store after the first, even if the user
// switches versions in between. Reads wait for earlier drops as well.
let saved = Promise.resolve();

/** Mounted per chat and version. Keep the viewport while a new edit is inspected. */
export function usePrototypeCanvas(chatId: string, preview: PrototypePreview, onNotify: (message: string) => void) {
  const [canvas, setCanvas] = useState<PrototypeCanvas>();
  const [webHeights, setWebHeights] = useState(new Map<string, { revision: string; height: number }>());
  const [missing, setMissing] = useState<string>();
  const [navigation, setNavigation] = useState<{ id?: string }>();
  const [pan, setPan] = useState(false);
  const [failure, setFailure] = useState<string>();
  const [inside, enter] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [draft, setDraft] = useState<{ point: Pointed; left: number; top: number; revision: string }>();
  const [selected, select] = useState<string | null>(null);
  const [dragging, setDragging] = useState<{ id: string; position: CanvasLayout[string] } | null>(null);
  const [moved, setMoved] = useState<CanvasLayout>({});
  const confirmed = useRef(new Map<string, CanvasLayout[string]>());
  const { shown, key, page } = preview;
  const [hidePins, setHidePins] = useState(false);
  const [opened, openNote] = useState<{ id?: string; left: number; top: number }>();
  const notes = useMemo(() => {
    const drafts: Discussion[] = preview.pointed.flatMap((point, index) => point.frame && point.comment ? [{
      id: "draft/" + index, number: index + 1, status: "draft" as const, frame: point.frame,
      selector: point.anchor ?? point.selector, comment: point.comment, version: point.version,
    }] : []);
    return [...drafts, ...preview.discussions].filter(note => (note.version ?? null) === shown);
  }, [preview.pointed, preview.discussions, shown]);
  useEffect(() => {
    openNote(old => old?.id?.startsWith("draft/") ? undefined : old);
  }, [preview.pointed]);
  const path = page?.path;
  const title = page?.title;
  const frames = useRef(new Map<string, HTMLIFrameElement>());
  const [runtime, setRuntime] = useState<{ id: string; revision: string; message: string }[]>([]);
  const shared = shown === null ? preview.activity.shared : 0;
  const redraw = [canvas?.kind, preview.refreshed, shared].join("/");
  const player = usePrototypePlayer(canvas, redraw, onNotify);

  useEffect(() => {
    let current = true;
    saved.then(async () => {
      if (!current) return;
      try {
        const view = await prototypeCanvas(chatId, shown, path && title ? { path, title } : undefined);
        if (!current) return;
        setCanvas(view);
        setDraft(old => old && view.frames.some(frame =>
          frame.id === old.point.frame && frame.revision === old.revision) ? old : undefined);
        setMissing(undefined);
        setFailure(undefined);
        enter(id => view.frames.some(frame => frame.id === id) ? id : null);
      } catch (e) {
        if (current) setFailure(errorText(e));
      }
    });
    return () => { current = false; };
  }, [chatId, shown, key, path, title, page?.version]);

  // A new presentation refits the viewport. Keep selection and playback in sync with it.
  useEffect(() => {
    enter(null);
    select(page?.focus ?? null);
    setNavigation(undefined);
  }, [page?.focus, page?.version]);

  const revision = canvas?.frames.find(frame => frame.id === inside)?.revision;
  useEffect(() => {
    setPicking(false);
    setPan(false);
    openNote(undefined);
    setDraft(undefined);
  }, [inside, redraw, revision, player.active]);

  const overview = useCallback(() => {
    enter(null);
    setNavigation({});
  }, []);

  const navigate = useCallback((id: string) => {
    setMissing(undefined);
    select(id);
    setNavigation({ id });
    enter(id);
  }, []);

  useEffect(() => {
    const revisions = new Map(canvas?.frames.map(frame => [frame.id, frame.revision]));
    setRuntime(old => old.filter(error => revisions.get(error.id) === error.revision));
    const heard = (event: MessageEvent) => {
      const sender = [...frames.current].find(([, frame]) => event.source && event.source === frame.contentWindow);
      if (!sender) return;
      const [id] = sender;
      const data = event.data;
      if (data?.kibo === "web-height" && canvas?.kind === "web") {
        const version = revisions.get(id);
        if (version === undefined || !Number.isFinite(data.height) || data.height <= 900) return;
        const revision = [redraw, version].join("/");
        const height = Math.min(16384, Math.ceil(data.height));
        setWebHeights(old => old.get(id)?.revision === revision ? old : new Map(old).set(id, { revision, height }));
        return;
      }
      const live = id === inside && !player.active;
      if (picking && (inside === null || id === inside) && !player.active && canvas && data?.kibo !== "page-error") {
        if (data?.kibo === "pick-cancelled") setPicking(false);
        if (data?.kibo !== "picked") return;
        const point = canvasPoint(data, canvas, id);
        const frame = sender[1];
        const area = frame.closest(".prototype-canvas")?.getBoundingClientRect();
        const version = revisions.get(id);
        if (!point || version === undefined || !area || !Number.isFinite(data.x) || !Number.isFinite(data.y)) return;
        const rect = frame.getBoundingClientRect();
        const left = rect.left - area.left + data.x * rect.width / (frame.clientWidth || 1);
        const top = rect.top - area.top + data.y * rect.height / (frame.clientHeight || 1);
        setPicking(false);
        if (shown !== null) point.version = shown;
        setDraft({ point, left, top, revision: version });
        return;
      }
      if (live && canvas?.kind !== "deck" && data?.kibo === "canvas-pan") {
        setPan(data.active === true);
      }
      if (live && canvas?.kind === "deck" && data?.kibo === "slide-key") {
        const direction = slideStep(data.key);
        const index = canvas.frames.findIndex(frame => frame.id === id);
        const target = direction && canvas.frames[index + direction];
        if (target) navigate(target.id);
      }
      if (live && canvas?.kind !== "deck" && player.first && data?.kibo === "goto" && typeof data.id === "string") {
        if (!revisions.has(data.id)) {
          setMissing(t("ui.proto.play.missing", { id: data.id.slice(0, 251) }));
          return;
        }
        navigate(data.id);
      }
      if (live && data?.kibo === "frame-escape") overview();
      if (data?.kibo === "page-error" && typeof data.message === "string") {
        const message = id + " · " + data.message.slice(0, 500);
        const revision = revisions.get(id);
        if (revision !== undefined) {
          setRuntime(old => old.some(error => error.message === message) ? old : [...old, { id, revision, message }].slice(-3));
        }
      }
    };
    const close = (e: KeyboardEvent) => {
      if ((inside || picking || draft || opened) && matches(e, "close")) {
        e.preventDefault();
        e.stopPropagation();
        if (opened) openNote(undefined);
        else if (draft) setDraft(undefined);
        else if (picking) setPicking(false);
        else overview();
      }
    };
    const release = (e: KeyboardEvent) => {
      if (matches(e, "canvasPan")) setPan(false);
    };
    const blur = () => setPan(false);
    const outside = (e: PointerEvent) => {
      if (e.target instanceof Element && e.target.closest(".canvas-comment, .canvas-pointer, .canvas-pan, .canvas-pin, .canvas-notes")) return;
      setPicking(false);
      setDraft(undefined);
      openNote(undefined);
      // Keep the exit button mounted until its click can fit all frames.
      if (!(e.target instanceof Element && e.target.closest(".canvas-exit"))) enter(null);
    };
    window.addEventListener("keyup", release);
    window.addEventListener("blur", blur);
    window.addEventListener("message", heard);
    window.addEventListener("keydown", close, true);
    window.addEventListener("pointerdown", outside, true);
    return () => {
      window.removeEventListener("keyup", release);
      window.removeEventListener("blur", blur);
      window.removeEventListener("message", heard);
      window.removeEventListener("keydown", close, true);
      window.removeEventListener("pointerdown", outside, true);
    };
  }, [inside, canvas, player.active, player.first, navigate, overview, picking, draft, shown, opened, redraw]);

  useEffect(() => setRuntime([]), [redraw]);

  const move = (id: string, position: CanvasLayout[string]) => {
    setMoved(old => ({ ...old, [id]: position }));
    saved = saved.then(async () => {
      await savePrototypeLayout(chatId, { [id]: position });
      confirmed.current.set(id, position);
    }).catch(e => {
      setMoved(old => {
        if (old[id] !== position) return old;
        const last = confirmed.current.get(id);
        if (last) return { ...old, [id]: last };
        const next = { ...old };
        delete next[id];
        return next;
      });
      onNotify(errorText(e));
    });
  };

  const slideIndex = canvas?.kind === "deck"
    ? Math.max(0, canvas.frames.findIndex(frame => frame.id === (inside ?? selected ?? page?.focus))) : 0;
  return {
    slideIndex, overview, pan, picking, draft, setDraft, notes, opened, hidePins, setHidePins,
    showNotes: (location?: typeof opened) => {
      setPicking(false);
      setDraft(undefined);
      openNote(location);
    },
    togglePointer: () => { openNote(undefined); setDraft(undefined); setPicking(!picking); },
    canvas, webHeights, player, navigation, navigate, redraw, frames, inside, enter, selected, select, dragging, setDragging, moved, move,
    errors: [...(missing ? [missing] : []), ...(failure ? [failure] : []), ...(canvas?.errors ?? []), ...runtime.map(error => error.message)],
  };
}

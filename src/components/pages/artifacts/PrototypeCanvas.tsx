import { bindSlide } from "../../../../src-tauri/src/infra/prototype/prototype_export/player.js";
import { useEffect, useRef, useState, type PointerEvent, type Ref, type RefObject, type ReactNode } from "react";
import { Background, MarkerType, Position, type Edge, MiniMap, Panel, ReactFlow, useReactFlow, type Node, type NodeProps, type ReactFlowInstance } from "@xyflow/react";
import { ArrowLeft, Download, ChevronLeft, ChevronRight, Play, X, BatteryFull, GripHorizontal, MessagesSquare, Minus, Plus, Scan, Signal, Wifi, Wrench } from "lucide-react";
import type { usePrototypeCanvas } from "../../../hooks/pages/artifacts/usePrototypeCanvas";
import type { PrototypePreview } from "../../../hooks/pages/artifacts/usePrototypePreview";
import { pageUrl, type PrototypeCanvas as Canvas } from "../../../lib/pages/artifacts/prototype";
import { t } from "../../../lib/ui/i18n";
import { matches } from "../../../lib/shortcuts";
import { PrototypeFrame } from "./PrototypeFrame";
import "@xyflow/react/dist/base.css";
import "./PrototypeCanvas.css";

const sizes = { mobile: [390, 844], web: [1440, 900], deck: [1920, 1080] } as const;
type Board = ReturnType<typeof usePrototypeCanvas>;
type FrameNode = Node<{
  frame: Canvas["frames"][number];
  kind: keyof typeof sizes;
  index: number;
  url: string;
  redraw: string;
  working: boolean;
  board: Board;
  saveFrame: Props["saveFrame"];
}, "frame">;

// A thumbnail has its own sandbox, never registered as an interactive canvas frame.
// Keep the full set of buttons, but only run slides near the visible part of the strip.
function SlideThumbnail({ node, current }: { node: FrameNode; current: boolean }) {
  const item = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const { frame, index, url, redraw, board } = node.data;
  const label = t("ui.proto.slide.open", { number: index + 1, title: frame.title });
  useEffect(() => {
    const element = item.current;
    if (!element) return;
    const observer = new IntersectionObserver(entries => {
      setVisible(entries[entries.length - 1].isIntersecting);
    }, { root: element.parentElement, rootMargin: "0px 128px" });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (current) item.current?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [current, index]);
  return (
    <div ref={item} className="canvas-thumbnail">
      {(visible || current) && <div aria-hidden className="canvas-miniature">
        <PrototypeFrame key={redraw} title={label} src={url} thumbnail />
      </div>}
      <button type="button" aria-label={label} aria-current={current ? "true" : undefined}
        onClick={() => board.navigate(frame.id)}>
        <b>{index + 1}</b><span>{frame.title}</span>
      </button>
    </div>
  );
}

function SlideStrip({ nodes, index }: { nodes: FrameNode[]; index: number }) {
  const strip = useRef<HTMLElement>(null);
  useEffect(() => {
    const row = strip.current;
    if (!row) return;
    const wheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.shiftKey || event.deltaX || !event.deltaY || row.scrollWidth <= row.clientWidth) return;
      event.preventDefault();
      row.scrollLeft += event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? row.clientWidth : 1);
    };
    row.addEventListener("wheel", wheel, { passive: false });
    return () => row.removeEventListener("wheel", wheel);
  }, []);
  return (
    <nav ref={strip} className="canvas-strip" aria-label={t("ui.proto.slide.strip")}>
      {nodes.map((node, i) => <SlideThumbnail key={node.id} node={node} current={i === index} />)}
    </nav>
  );
}

function SlideControls({ index, count, step }: { index: number; count: number; step: (direction: number) => void }) {
  return (
    <div className="canvas-slides nopan">
      <button type="button" className="iconbtn" title={t("ui.proto.slide.prev")} disabled={index === 0} onClick={() => step(-1)}>
        <ChevronLeft size={20} />
      </button>
      <span>{index + 1} / {count}</span>
      <button type="button" className="iconbtn" title={t("ui.proto.slide.next")} disabled={index === count - 1} onClick={() => step(1)}>
        <ChevronRight size={20} />
      </button>
    </div>
  );
}

function Screen({ id, data, positionAbsoluteX, positionAbsoluteY }: NodeProps<FrameNode>) {
  const { frame, kind, index, url, redraw, working, board } = data;
  const live = board.inside === id;
  const flow = useReactFlow();
  useEffect(() => {
    const frame = board.frames.current.get(id);
    if (!live || !frame) return;
    frame.focus({ preventScroll: true });
    if (kind === "deck") return;
    // Only the canvas handles Space-drag. Keep native Space in the full-screen player.
    const enable = () => frame.contentWindow?.postMessage({ kibo: "canvas-space", enabled: true }, "*");
    enable();
    frame.addEventListener("load", enable);
    return () => {
      frame.removeEventListener("load", enable);
      frame.contentWindow?.postMessage({ kibo: "canvas-space", enabled: false }, "*");
    };
  }, [live, kind, id, redraw, board.frames]);
  useEffect(() => {
    const frame = board.frames.current.get(id);
    if (!frame || kind !== "web") return;
    const measure = () => frame.contentWindow?.postMessage({ kibo: "measure-web" }, "*");
    frame.addEventListener("load", measure);
    measure();
    return () => frame.removeEventListener("load", measure);
  }, [board.frames, id, redraw, kind]);
  const picking = board.picking && (board.inside === null || live);
  useEffect(() => {
    const frame = board.frames.current.get(id);
    if (!frame || !picking) return;
    const start = () => frame.contentWindow?.postMessage({ kibo: "pick" }, "*");
    start();
    frame.addEventListener("load", start);
    if (live) frame.focus({ preventScroll: true });
    return () => {
      frame.removeEventListener("load", start);
      frame.contentWindow?.postMessage({ kibo: "pick-stop" }, "*");
    };
  }, [board.frames, id, redraw, picking, live]);
  // Only geometry crosses back from the sandbox. Keep comments and replies in the host.
  const notes = board.hidePins ? [] : board.notes;
  const markers = JSON.stringify(notes.flatMap(({ frame, selector }, index) => frame === id ? [{ selector, number: index + 1 }] : []));
  const [positions, setPositions] = useState<{ number: number; x: number; y: number }[]>([]);
  useEffect(() => {
    const frame = board.frames.current.get(id);
    if (!frame) return;
    const items = JSON.parse(markers);
    const sync = () => {
      setPositions([]);
      frame.contentWindow?.postMessage({ kibo: "markers", items }, "*");
    };
    const locate = (event: MessageEvent) => {
      if (!event.source || event.source !== frame.contentWindow || event.data?.kibo !== "marker-positions") return;
      const coords = event.data.items;
      if (!Array.isArray(coords) || coords.length > items.length) return;
      setPositions(coords.filter(p => Number.isInteger(p?.number) && p.number > 0 && items.some((item: { number: number }) => item.number === p.number) &&
        Number.isFinite(p.x) && Number.isFinite(p.y)));
    };
    window.addEventListener("message", locate);
    sync();
    frame.addEventListener("load", sync);
    return () => {
      window.removeEventListener("message", locate);
      frame.removeEventListener("load", sync);
    };
  }, [board.frames, markers, id, redraw]);
  const drag = useRef<{ x: number; y: number; left: number; top: number; pointer: number } | null>(null);
  const start = (e: PointerEvent) => {
    if (e.button !== 0 || !e.isPrimary) return;
    board.select(id);
    e.currentTarget.setPointerCapture(e.pointerId);
    board.setDragging({ id, position: { x: positionAbsoluteX, y: positionAbsoluteY } });
    drag.current = { pointer: e.pointerId, x: e.clientX, y: e.clientY, left: positionAbsoluteX, top: positionAbsoluteY };
  };
  const cancel = (e: PointerEvent) => {
    const from = drag.current;
    if (!from || e.pointerId !== from.pointer) return;
    drag.current = null;
    board.setDragging(null);
  };
  const dragTo = (e: PointerEvent, drop = false) => {
    const from = drag.current;
    if (!from || e.pointerId !== from.pointer) return;
    const zoom = flow.getZoom();
    const x = from.left + (e.clientX - from.x) / zoom;
    const y = from.top + (e.clientY - from.y) / zoom;
    if (drop) {
      drag.current = null;
      board.setDragging(null);
      if (x !== from.left || y !== from.top) board.move(id, { x, y });
    } else {
      board.setDragging({ id, position: { x, y } });
    }
  };
  return (
    <div className={["canvas-device", kind, live && "live", (live || picking) && "nowheel", working && "working", board.selected === id && "chosen"].filter(Boolean).join(" ")}>
      <div className="canvas-grip nopan" title={t("ui.proto.canvas.move")}
        onPointerDown={start} onPointerMove={e => dragTo(e)} onPointerUp={e => dragTo(e, true)}
        onPointerCancel={cancel} onLostPointerCapture={cancel}>
        <GripHorizontal size={16} />
        {kind === "deck" && <b>{index + 1}</b>}
        <span>{frame.title}</span>
        <button type="button" className="iconbtn" title={t("ui.proto.save.frame", { title: frame.title })}
          onPointerDown={e => e.stopPropagation()} onClick={() => data.saveFrame(frame)}>
          <Download size={16} />
        </button>
        {board.player.first && (
          <button type="button" className="iconbtn" title={t("ui.proto.play.from", { title: frame.title })}
            onPointerDown={e => e.stopPropagation()}
            onClick={() => { board.enter(null); void board.player.start(id); }}>
            <Play size={16} />
          </button>
        )}
      </div>
      <Device kind={kind} frame={frame} url={url} redraw={redraw} live={live || picking}
        frameRef={el => { if (el) board.frames.current.set(id, el); else board.frames.current.delete(id); }}>
        {!live && !picking && <div className="canvas-cover" title={t("ui.proto.canvas.enter")}
          onClick={() => board.select(id)} onDoubleClick={() => board.navigate(id)} />}
        {live && board.pan && <div className="canvas-cover canvas-pan" onMouseDownCapture={e => e.preventDefault()} />}
        {!board.pan && positions.map(({ number, x, y }) => {
          const note = notes[number - 1];
          return note && <button className="canvas-pin nopan" key={note.id} title={note.comment}
            style={{ left: x, top: y }} onClick={e => {
              const area = e.currentTarget.closest(".prototype-canvas")!.getBoundingClientRect();
              const pin = e.currentTarget.getBoundingClientRect();
              board.showNotes({ id: note.id, left: pin.right - area.left + 6, top: pin.top - area.top });
            }}>{note.number}</button>;
        })}
      </Device>
    </div>
  );
}

function Device({ kind, frame, url, redraw, live, frameRef, children }: {
  kind: keyof typeof sizes;
  frame: Canvas["frames"][number];
  url: string;
  redraw: string;
  live: boolean;
  frameRef: Ref<HTMLIFrameElement>;
  children?: ReactNode;
}) {
  return (
    <>
      {kind === "web" && <div className="canvas-address"><i /><i /><i /><span>{frame.title}</span></div>}
      <div className="canvas-screen">
        <PrototypeFrame key={redraw} title={frame.title} src={url} inert={!live} ref={frameRef} />
        {kind === "mobile" && (
          <div className={"canvas-status " + (frame.statusBar ?? "dark")} aria-hidden>
            <b>9:41</b><Signal size={17} /><Wifi size={18} /><BatteryFull size={24} />
            <i />
          </div>
        )}
        {children}
      </div>
    </>
  );
}

function dimensions(kind: keyof typeof sizes, webHeight?: number) {
  const [width, height] = sizes[kind];
  return { width, height: kind === "web" ? (webHeight ?? height) + 36 : height };
}

// Retain the last painted iframe in place until the incoming sandbox has
// rendered. Moving an existing iframe between containers would reload it.
function PlayingSlide({ player, slide, controls }: {
  player: Board["player"];
  slide: { redraw: string; url: string; title: string };
  controls: RefObject<HTMLDivElement | null>;
}) {
  const [painted, setPainted] = useState<typeof slide>();
  const { redraw, url, title } = slide;
  useEffect(() => {
    const frame = player.frame.current;
    const bar = controls.current;
    if (!frame || !bar) return;
    return bindSlide(window, frame, bar, () => setPainted({ redraw, url, title }));
  }, [redraw, url, title, player.frame, controls]);
  return (
    <div className="canvas-screen" tabIndex={-1}>
      {[slide, painted?.redraw !== redraw && painted].map(item => item && (
        <PrototypeFrame key={item.redraw} title={item.title} src={item.url}
          ref={item === slide ? player.frame : undefined} inert={item !== slide}
          className={item === slide && painted?.redraw !== redraw ? "pending" : undefined} />
      ))}
    </div>
  );
}

function Player({ chatId, board, preview }: Omit<Props, "saveFrame" | "pointerButton">) {
  const { player, canvas } = board;
  const { current, warning } = player;
  const kind = canvas?.kind;
  const stage = useRef<HTMLDivElement>(null);
  const controls = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  useEffect(() => {
    const area = stage.current;
    if (!area || !kind || !current) return;
    const { width, height } = dimensions(kind);
    const fit = () => setScale(Math.min(area.clientWidth / width, area.clientHeight / height));
    const observer = new ResizeObserver(fit);
    observer.observe(area);
    fit();
    if (kind !== "deck") player.frame.current?.focus();
    return () => observer.disconnect();
  }, [kind, current, player.frame, board.redraw]);

  const exit = (
    <button type="button" className="iconbtn" title={t("ui.proto.play.exit")} onClick={player.stop}>
      <X size={16} />
    </button>
  );

  return (
    <div className={kind === "deck" ? "canvas-player slideshow" : "canvas-player"} ref={player.host}>
      {kind && current && (
        <>
          {kind !== "deck" && <div className="canvas-player-head">
            <button type="button" className="iconbtn" title={t("ui.proto.play.back")} disabled={!player.canGoBack} onClick={player.back}>
              <ArrowLeft size={16} />
            </button>
            <span>{current.title}</span>
            {exit}
          </div>}
          <div className="canvas-stage" ref={stage}>
            <div className={"canvas-device " + kind} style={{ ...dimensions(kind), transform: "scale(" + scale + ")" }}>
              {kind === "deck" ? (
                <PlayingSlide player={player} controls={controls} slide={{
                  redraw: [board.redraw, current.id, current.revision].join("/"),
                  url: pageUrl(chatId, preview.shown, current.path), title: current.title,
                }} />
              ) : (
                <Device kind={kind} frame={current} frameRef={player.frame} live
                  url={pageUrl(chatId, preview.shown, current.path)}
                  redraw={[board.redraw, current.id, current.revision].join("/")} />
              )}
            </div>
          </div>
          {kind === "deck" && <div ref={controls} className="canvas-playback-controls" data-loading={t("ui.proto.slide.loading")}>
            <SlideControls index={canvas.frames.indexOf(current)} count={canvas.frames.length} step={player.step} />
            {exit}
          </div>}
          {warning && <div role="alert" className="prototype-preview-error">{warning}</div>}
        </>
      )}
    </div>
  );
}

// Offset incoming and outgoing arrows so both directions remain visible.
function anchors(width: number, height: number): FrameNode["handles"] {
  return (["source", "target"] as const).flatMap(type => {
    const offset = type === "source" ? -18 : 18;
    return [
      { type, id: "left", position: Position.Left, x: 0, y: height / 2 - offset },
      { type, id: "right", position: Position.Right, x: width, y: height / 2 + offset },
      { type, id: "top", position: Position.Top, x: width / 2 - offset, y: 0 },
      { type, id: "bottom", position: Position.Bottom, x: width / 2 + offset, y: height },
    ];
  });
}

// Only push down pages which were below the original browser window.
// Never write these derived offsets to the saved layout.
function spaceWebPages(nodes: FrameNode[]) {
  const base = dimensions("web").height;
  const ordered = [...nodes].sort((a, b) => a.position.y - b.position.y);
  const placed: { x: number; y: number; bottom: number }[] = [];
  for (const node of ordered) {
    const { x, y } = node.position;
    let top = y;
    for (const above of placed) {
      if (y >= above.y + base && Math.abs(x - above.x) < sizes.web[0]) {
        top = Math.max(top, above.bottom + Math.min(40, y - above.y - base));
      }
    }
    if (top !== y && !node.dragging) node.position = { x, y: top };
    placed.push({ x, y, bottom: node.position.y + (node.height ?? base) });
  }
}

function transitions(nodes: FrameNode[], edges: Canvas["edges"]): Edge[] {
  const positions = new Map(nodes.map(node => [node.id, node.position]));
  return edges.flatMap(({ from, to }) => {
    const a = positions.get(from);
    const b = positions.get(to);
    if (!a || !b) return [];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const [sourceHandle, targetHandle] = from === to ? ["right", "right"]
      : Math.abs(dx) >= Math.abs(dy) ? (dx >= 0 ? ["right", "left"] : ["left", "right"])
      : dy > 0 ? ["bottom", "top"] : ["top", "bottom"];
    return [{
      id: from + ":" + to, source: from, target: to, sourceHandle, targetHandle,
      type: "smoothstep", markerEnd: { type: MarkerType.ArrowClosed, color: "var(--accent)" },
    }];
  });
}

const nodeTypes = { frame: Screen };
const fit = { padding: 0.18, maxZoom: 1 };

type Props = {
  chatId: string;
  preview: PrototypePreview;
  board: Board;
  pointerButton: ReactNode;
  saveFrame: (frame: Canvas["frames"][number]) => void;
};

function Comment({ board, preview }: Pick<Props, "board" | "preview">) {
  const draft = board.draft;
  if (!draft) return null;
  return (
    <div className="canvas-comment" style={{ left: `clamp(0px, ${draft.left}px, 100% - 300px)`, top: `clamp(0px, ${draft.top}px, 100% - 48px)` }}>
      <input autoFocus placeholder={t("ui.proto.comment")} maxLength={2000}
        onKeyDown={e => {
          if (!matches(e, "accept")) return;
          e.preventDefault();
          e.stopPropagation();
          const comment = e.currentTarget.value.trim();
          if (!comment) return;
          preview.point({ ...draft.point, comment });
          board.togglePointer();
        }} />
      <button className="iconbtn" title={t("ui.common.cancel")} onClick={() => board.setDraft(undefined)}>
        <X size={14} />
      </button>
    </div>
  );
}

export function PrototypeCanvas({ chatId, preview, board, saveFrame, pointerButton }: Props) {
  const { canvas, errors, inside } = board;
  const area = useRef<HTMLDivElement>(null);
  const [flow, setFlow] = useState<ReactFlowInstance<FrameNode>>();
  const { shown, activity, page } = preview;
  const kind = canvas?.kind;
  const focus = page?.focus;
  const nodes: FrameNode[] = kind && canvas ? canvas.frames.map((frame, index) => {
    const redraw = [board.redraw, frame.revision].join("/");
    const measured = board.webHeights.get(frame.id);
    const { width, height } = dimensions(kind, measured?.revision === redraw ? measured.height : undefined);
    const working = shown === null && frame.modules.some(path => activity.working.has(path));
    return {
      id: frame.id, type: "frame", width, height,
      // Known bounds let React Flow cull offscreen iframes without mounting them to measure.
      measured: { width, height }, handles: anchors(width, height),
      dragging: board.dragging?.id === frame.id,
      position: board.dragging?.id === frame.id ? board.dragging.position :
        Object.prototype.hasOwnProperty.call(board.moved, frame.id) ? board.moved[frame.id] : frame.position,
      data: {
        frame, index, kind, working, board, saveFrame,
        url: pageUrl(chatId, shown, frame.path),
        redraw,
      },
    };
  }) : [];
  if (kind === "web") spaceWebPages(nodes);
  const playerEdges = kind !== "deck" && board.player.first ? transitions(nodes, canvas?.edges ?? []) : [];
  const group = JSON.stringify(nodes.map(n => n.id));
  const heights = JSON.stringify(nodes.map(n => n.height));
  const manual = useRef(false);
  useEffect(() => {
    if (!flow || !kind) return;
    manual.current = false;
    const target = focus && flow.getNode(focus);
    void flow.fitView({ ...fit, nodes: target ? [target] : undefined });
  }, [flow, group, kind, focus, page?.version]);
  useEffect(() => {
    if (!flow || kind !== "web" || manual.current || board.dragging || board.picking || board.draft) return;
    const id = board.navigation ? board.navigation.id : focus;
    void flow.fitView({ ...fit, nodes: id ? [{ id }] : undefined });
  }, [heights]);
  useEffect(() => {
    if (!flow || !board.navigation) return;
    manual.current = false;
    const id = board.navigation.id;
    // D3 cannot interpolate zoom across an empty viewport (e.g. a hidden pane).
    const visible = area.current?.clientWidth && area.current.clientHeight;
    const duration = visible && !window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 200 : 0;
    void flow.fitView({ ...fit, duration, nodes: id ? [{ id }] : undefined });
  }, [flow, board.navigation]);

  return (
    <>
      <Player board={board} chatId={chatId} preview={preview} />
      <div ref={area} className="prototype-canvas">
        {!canvas && !errors.length && <p className="prototype-preview-empty">{t("ui.proto.canvas.loading")}</p>}
        {nodes.length > 0 && (
          <ReactFlow<FrameNode> nodes={nodes} edges={playerEdges} edgesFocusable={false} nodeTypes={nodeTypes} onInit={setFlow}
            fitView fitViewOptions={fit} minZoom={0.01} maxZoom={3} onlyRenderVisibleElements
            nodesDraggable={false} nodesConnectable={false} nodesFocusable={false} elementsSelectable={false}
            zoomOnDoubleClick={false} deleteKeyCode={null} panActivationKeyCode={null}
            onMoveStart={event => { if (event) manual.current = true; }}
            onPaneClick={() => board.select(null)}>
            <Background gap={24} size={1.5} color="var(--border)" />
            {nodes.length > 1 && <MiniMap position={kind === "deck" ? "top-right" : "bottom-right"} style={{ width: 124, height: 88 }} pannable zoomable nodeColor="var(--text-faint)" maskColor="color-mix(in srgb, var(--bg-window) 64%, transparent)" />}
            <Panel position={kind === "deck" ? "bottom-center" : "bottom-left"} className="canvas-toolbar">
              <button className="iconbtn" disabled={!flow} title={t("ui.diagram.zoom_out")} onClick={() => { manual.current = true; void flow?.zoomOut(); }}><Minus size={14} /></button>
              <button className="iconbtn" disabled={!flow} title={t("ui.diagram.zoom_in")} onClick={() => { manual.current = true; void flow?.zoomIn(); }}><Plus size={14} /></button>
              <button className="iconbtn" disabled={!flow} title={t("ui.proto.canvas.fit")} onClick={board.overview}><Scan size={14} /></button>
              {pointerButton}
              {!!board.notes.length && <button className="iconbtn canvas-notes" title={t("ui.proto.notes")}
                onClick={() => board.showNotes(board.opened ? undefined : { left: 12, top: 12 })}>
                <MessagesSquare size={14} />
              </button>}
              {kind === "deck" && canvas ? (
                <>
                  <SlideControls index={board.slideIndex} count={nodes.length} step={direction => {
                    const target = nodes[board.slideIndex + direction];
                    if (target) board.navigate(target.id);
                  }} />
                  <button type="button" className="canvas-show" onClick={() => { board.enter(null); void board.player.start(nodes[board.slideIndex].id); }}>
                    <Play size={14} />{t("ui.proto.slide.show")}
                  </button>
                </>
              ) : inside && <button className="canvas-exit" onClick={board.overview}>{t("ui.proto.canvas.leave")}</button>}
            </Panel>
          </ReactFlow>
        )}
        {board.opened && <div className="canvas-comment canvas-discussion"
          style={{ left: `clamp(0px, ${board.opened.left}px, 100% - 300px)`, top: `clamp(0px, ${board.opened.top}px, 100% - min(280px, 100%))` }}>
          <button className="iconbtn" title={t("ui.common.cancel")} onClick={() => board.showNotes()}><X size={14} /></button>
          <button className="canvas-pin-toggle" onClick={() => board.setHidePins(!board.hidePins)}>
            {board.hidePins ? t("ui.proto.notes.show") : t("ui.proto.notes.hide")}
          </button>
          {board.notes.filter(note => !board.opened?.id || note.id === board.opened.id).map(note => (
            <article key={note.id}>
              <b>#{note.number} {note.frame}</b>
              <p>{note.comment}</p>
              {note.reply ? <>
                <b>{note.shared ? t("ui.proto.notes.shared") : t("ui.proto.notes.reply")}</b>
                <p>{note.reply}</p>
              </> : <small>{note.status === "running" ? t("ui.proto.notes.running") :
                note.status === "draft" ? t("ui.proto.notes.draft") : t("ui.proto.notes.sent")}</small>}
            </article>
          ))}
        </div>}
        {board.draft && <Comment board={board} preview={preview} />}
      </div>
      {kind === "deck" && nodes.length > 1 && <SlideStrip nodes={nodes} index={board.slideIndex} />}
      {!!errors.length && <div className="prototype-preview-errors">
        {errors.map((message, index) => <div key={index} className="prototype-preview-error">
          <span className="prototype-preview-error-text">{message}</span>
          <button className="prototype-preview-fix" onClick={() => preview.askFix("Fix this canvas error: " + message)}>
            <Wrench size={12} />{t("ui.proto.fix")}
          </button>
        </div>)}
      </div>}
    </>
  );
}

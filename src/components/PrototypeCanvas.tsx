import { useEffect, useRef, useState, type PointerEvent } from "react";
import { Background, MiniMap, Panel, ReactFlow, useReactFlow, type Node, type NodeProps, type ReactFlowInstance } from "@xyflow/react";
import { BatteryFull, GripHorizontal, Minus, Plus, Scan, Signal, Wifi, Wrench } from "lucide-react";
import { usePrototypeCanvas } from "../hooks/usePrototypeCanvas";
import type { PrototypePreview } from "../hooks/usePrototypePreview";
import { pageUrl, type PrototypeCanvas as Canvas } from "../lib/prototype";
import { t } from "../lib/i18n";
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
}, "frame">;

function Screen({ id, data, positionAbsoluteX, positionAbsoluteY }: NodeProps<FrameNode>) {
  const { frame, kind, index, url, redraw, working, board } = data;
  const live = board.inside === id;
  const flow = useReactFlow();
  const drag = useRef<{ x: number; y: number; left: number; top: number; pointer: number } | null>(null);
  const start = (e: PointerEvent) => {
    if (e.button !== 0 || !e.isPrimary) return;
    board.select(id);
    e.currentTarget.setPointerCapture(e.pointerId);
    board.setDragging(id);
    drag.current = { pointer: e.pointerId, x: e.clientX, y: e.clientY, left: positionAbsoluteX, top: positionAbsoluteY };
  };
  const cancel = (e: PointerEvent) => {
    const from = drag.current;
    if (!from || e.pointerId !== from.pointer) return;
    drag.current = null;
    board.setDragging(null);
    board.move(id, { x: from.left, y: from.top }, false);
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
    }
    board.move(id, { x, y }, drop);
  };
  return (
    <div className={["canvas-device", kind, live && "live", working && "working", board.selected === id && "chosen"].filter(Boolean).join(" ")}>
      <div className="canvas-grip nopan" title={t("ui.proto.canvas.move")}
        onPointerDown={start} onPointerMove={e => dragTo(e)} onPointerUp={e => dragTo(e, true)}
        onPointerCancel={cancel} onLostPointerCapture={cancel}>
        <GripHorizontal size={16} />
        {kind === "deck" && <b>{index + 1}</b>}
        <span>{frame.title}</span>
      </div>
      {kind === "web" && <div className="canvas-address"><i /><i /><i /><span>{frame.title}</span></div>}
      <div className="canvas-screen">
        <PrototypeFrame key={redraw} title={frame.title} src={url} inert={!live}
          ref={el => { if (el) board.frames.current.set(id, el); else board.frames.current.delete(id); }} />
        {kind === "mobile" && (
          <div className={"canvas-status " + (frame.statusBar ?? "dark")} aria-hidden>
            <b>9:41</b><Signal size={17} /><Wifi size={18} /><BatteryFull size={24} />
            <i />
          </div>
        )}
        {!live && <div className="canvas-cover" title={t("ui.proto.canvas.enter")}
          onClick={() => board.select(id)}
          onDoubleClick={() => { board.select(id); board.enter(id); }} />}
      </div>
    </div>
  );
}

const nodeTypes = { frame: Screen };
const fit = { padding: 0.18, maxZoom: 1 };

type Props = { chatId: string; preview: PrototypePreview; onNotify: (message: string) => void };

export function PrototypeCanvas({ chatId, preview, onNotify }: Props) {
  const board = usePrototypeCanvas(chatId, preview, onNotify);
  const { canvas, errors, inside } = board;
  const [flow, setFlow] = useState<ReactFlowInstance<FrameNode>>();
  const { shown, activity, page } = preview;
  const kind = canvas?.kind;
  const focus = page?.focus;
  const nodes: FrameNode[] = kind && canvas ? canvas.frames.map((frame, index) => {
    const [width, viewportHeight] = sizes[kind];
    const height = viewportHeight + (kind === "web" ? 36 : 0);
    const working = shown === null && frame.modules.some(path => activity.working.has(path));
    return {
      id: frame.id, type: "frame", width, height,
      // Known bounds let React Flow cull offscreen iframes without mounting them to measure.
      measured: { width, height }, handles: [],
      dragging: board.dragging === frame.id,
      position: Object.prototype.hasOwnProperty.call(board.moved, frame.id) ? board.moved[frame.id] : frame.position,
      data: {
        frame, index, kind, working, board,
        url: pageUrl(chatId, shown, frame.path),
        redraw: [board.redraw, frame.revision].join("/"),
      },
    };
  }) : [];
  const group = JSON.stringify(nodes.map(n => n.id));
  useEffect(() => {
    if (!flow || !kind) return;
    const target = focus && flow.getNode(focus);
    void flow.fitView({ ...fit, nodes: target ? [target] : undefined });
  }, [flow, group, kind, focus, page?.version]);

  return (
    <>
      <div className="prototype-canvas">
        {!canvas && !errors.length && <p className="prototype-preview-empty">{t("ui.proto.canvas.loading")}</p>}
        {nodes.length > 0 && (
          <ReactFlow<FrameNode> nodes={nodes} nodeTypes={nodeTypes} onInit={setFlow}
            fitView fitViewOptions={fit} minZoom={0.01} maxZoom={3} onlyRenderVisibleElements
            nodesDraggable={false} nodesConnectable={false} nodesFocusable={false} elementsSelectable={false}
            zoomOnDoubleClick={false} deleteKeyCode={null} panActivationKeyCode={null}
            onPaneClick={() => board.select(null)}>
            <Background gap={24} size={1.5} color="var(--border)" />
            {nodes.length > 1 && <MiniMap style={{ width: 124, height: 88 }} pannable zoomable nodeColor="var(--text-faint)" maskColor="color-mix(in srgb, var(--bg-window) 64%, transparent)" />}
            <Panel position="bottom-left" className="canvas-toolbar">
              <button className="iconbtn" disabled={!flow} title={t("ui.diagram.zoom_out")} onClick={() => flow?.zoomOut()}><Minus size={14} /></button>
              <button className="iconbtn" disabled={!flow} title={t("ui.diagram.zoom_in")} onClick={() => flow?.zoomIn()}><Plus size={14} /></button>
              <button className="iconbtn" disabled={!flow} title={t("ui.proto.canvas.fit")} onClick={() => flow?.fitView(fit)}><Scan size={14} /></button>
              {inside && <button className="canvas-exit" onClick={() => board.enter(null)}>{t("ui.proto.canvas.leave")}</button>}
            </Panel>
          </ReactFlow>
        )}
      </div>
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

import React from "react";
import { createRoot } from "react-dom/client";
import { ReactFlow, Background } from "@xyflow/react";
import css from "./base.txt" with { type: "text" };
import { frameStats, recordPaint } from "./measure.js";

const host = document.createElement("div");
host.style.cssText = "position:fixed;inset:0;z-index:2147483647;background:#eee;color:#222";
document.body.append(host);
const shadow = host.attachShadow({ mode: "open" });
const style = document.createElement("style");
style.textContent = css;
const root = document.createElement("div");
root.style.cssText = "width:100%;height:100%";
shadow.append(style, root);

const report = (payload) => window.__TAURI_INTERNALS__
  .invoke("plugin:event|emit", { event: "prototype-probe", payload })
  .catch(console.error);
const nodes = Array.from({ length: 12 }, (_, i) => ({
  id: String(i + 1), type: "phone", data: {},
  position: { x: (i % 4) * 430, y: Math.floor(i / 4) * 884 },
}));
const painted = new Set();
const frames = new Map();
let flow;
let started;
function Phone({ id }) {
  return <iframe title={id} sandbox="allow-scripts allow-modals allow-forms" allow="fullscreen *"
    style={{ display: "block", width: 390, height: 844, border: 0, pointerEvents: "none" }}
    ref={frame => { if (frame) frames.set(id, frame); else frames.delete(id); }}
    src={"artifact://localhost/p0-probe/files/index.html#" + id} />;
}

window.addEventListener("message", ({ source, origin, data }) => {
  const entry = [...frames].find(([, frame]) => frame.contentWindow === source);
  if (!entry || !source) return;
  const [id, frame] = entry;
  if (data?.event === "paint" || data?.kibo === "page-error") {
    report({ id, origin, data, ms: performance.now() - started });
  }
  if (recordPaint(painted, id, data, origin, nodes.length)) {
    report({ event: "all-themed", ms: performance.now() - started });
  }
  if (data?.kibo === "picked" || data?.kibo === "pick-cancelled") {
    report({ id, zoom: flow.getZoom(), data });
    frame.style.pointerEvents = "none";
  }
});

let times, raf, moveStart;
function sample() {
  if (!times) return;
  times.push(performance.now());
  raf = requestAnimationFrame(sample);
}
started = performance.now();
createRoot(root).render(
  <ReactFlow defaultNodes={nodes} nodeTypes={{ phone: Phone }} fitView minZoom={0.05} maxZoom={2}
    onInit={instance => { flow = instance; }}
    nodesDraggable={false} zoomOnDoubleClick={false}
    onMoveStart={() => {
      if (times) return;
      moveStart = performance.now();
      times = [];
      raf = requestAnimationFrame(sample);
    }}
    onMoveEnd={(_, viewport) => {
      if (!times) return;
      report({ event: "move", viewport, stats: frameStats(times, moveStart, performance.now()) });
      cancelAnimationFrame(raf);
      times = undefined;
    }}
    onNodeDoubleClick={(_, node) => {
      const frame = frames.get(node.id);
      frame.style.pointerEvents = "auto";
      frame.contentWindow.postMessage({ kibo: "pick" }, "*");
    }}>
    <Background />
  </ReactFlow>,
);

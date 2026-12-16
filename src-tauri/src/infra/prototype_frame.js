// Included in the frame's module script. The panel checks the sending window
// and decides whether a target exists or the current slide can change.
export function connectFrame(frame, deck) {
  let watching = false;
  let canvasSpace = false;
  let panning = false;
  frame.addEventListener("message", event => {
    if (deck && !watching && event.source === frame.parent && event.data?.kibo === "watch-slide") {
      watching = true;
      watchSlide(frame, send);
    }
    if (event.source === frame.parent && event.data?.kibo === "canvas-space") {
      canvasSpace = event.data.enabled === true;
      if (!canvasSpace) panning = false;
    }
    if (event.source === frame.parent && event.data?.kibo === "markers") showMarkers(frame, event.data.items);
  });
  const send = data => frame.parent.postMessage(data, "*");
  frame.addEventListener("keydown", event => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      send({ kibo: "frame-escape" });
      return;
    }
    if (event.shiftKey || event.target.isContentEditable ||
        event.target.closest?.("input,textarea,select,button,[role=button],a[href]")) return;
    if (!deck) {
      if (canvasSpace && event.key === " ") {
        event.preventDefault();
        if (!event.repeat) {
          panning = true;
          send({ kibo: "canvas-pan", active: true });
        }
      }
      return;
    }
    if (["ArrowLeft", "ArrowRight", " "].includes(event.key)) {
      event.preventDefault();
      send({ kibo: "slide-key", key: event.key });
    }
  });
  if (!deck) {
    const release = () => {
      if (panning) send({ kibo: "canvas-pan", active: false });
      panning = false;
    };
    frame.addEventListener("keyup", event => {
      if (event.key === " ") release();
    });
    frame.addEventListener("blur", release);
    frame.addEventListener("click", event => {
      const id = event.target.closest?.("[data-goto]")?.getAttribute("data-goto");
      if (id && !event.defaultPrevented) {
        event.preventDefault();
        send({ kibo: "goto", id });
      }
    });
  }
  return error => send({ kibo: "page-error", message: String(error).slice(0, 500) });
}

// The iframe load event can precede both the JSX import and React's first commit.
// Only the player asks for these events. Canvas previews and thumbnails stay quiet.
function watchSlide(frame, send) {
  const root = frame.document.getElementById("root");
  const painted = () => frame.requestAnimationFrame(() =>
    frame.requestAnimationFrame(() => send({ kibo: "slide-ready" })));
  if (root.hasChildNodes()) painted();
  else {
    const observer = new frame.MutationObserver(() => {
      if (!root.hasChildNodes()) return;
      observer.disconnect();
      painted();
    });
    observer.observe(root, { childList: true });
  }
  let last = -Infinity;
  const wake = event => {
    if (event.type === "pointermove" && event.timeStamp - last < 150) return;
    last = event.timeStamp;
    send({ kibo: "slide-pointer" });
  };
  frame.addEventListener("pointermove", wake, true);
  frame.addEventListener("pointerdown", wake, true);
}

// Keep markers outside the React tree. A slide can scroll or move an element
// without resizing it. Only marked pages need a position update on paint.
let clearMarkers;
function showMarkers(frame, items) {
  clearMarkers?.();
  clearMarkers = undefined;
  if (!items.length) return;
  const doc = frame.document;
  const counts = new Map();
  for (const { selector } of items) counts.set(selector, (counts.get(selector) || 0) + 1);
  const marks = items.map(({ selector, number }) => {
    const badge = doc.createElement("span");
    badge.setAttribute("aria-hidden", "true");
    badge.textContent = String(number);
    badge.style.cssText = "all:initial;position:fixed;pointer-events:none;z-index:2147483647;border-radius:50%;background:#2563eb;color:white;font:bold 16px/28px system-ui;text-align:center;min-width:28px;box-shadow:0 0 0 2px white";
    doc.documentElement.appendChild(badge);
    badge.style.display = "none";
    return { badge, selector };
  });
  let animation;
  const update = () => {
    const stacked = new Map();
    for (const mark of marks) {
      const { badge, selector } = mark;
      if (!mark.target?.isConnected) {
        try {
          mark.target = doc.querySelector(selector);
        } catch {
          // A long selector can be truncated by the panel.
          continue;
        }
      }
      const rect = mark.target?.getBoundingClientRect();
      const visible = rect && rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.right > 0 && rect.top < frame.innerHeight && rect.left < frame.innerWidth;
      const display = visible ? "block" : "none";
      if (badge.style.display !== display) badge.style.display = display;
      if (!visible) continue;
      const offset = stacked.get(selector) || 0;
      stacked.set(selector, offset + 1);
      const columns = Math.max(1, Math.floor(frame.innerWidth / 32));
      const span = (Math.min(counts.get(selector), columns) - 1) * 32;
      const right = Math.min(Math.max(rect.right - 28, span + 2), frame.innerWidth - 30);
      const left = Math.max(2, right - (offset % columns) * 32) + "px";
      const row = Math.floor(offset / columns);
      const rows = Math.ceil(counts.get(selector) / columns);
      const top = Math.max(2, Math.min(rect.top - 12, frame.innerHeight - rows * 32 + 2)) + row * 32 + "px";
      if (badge.style.left !== left) badge.style.left = left;
      if (badge.style.top !== top) badge.style.top = top;
    }
    animation = frame.requestAnimationFrame(update);
  };
  update();
  clearMarkers = () => {
    frame.cancelAnimationFrame(animation);
    for (const { badge } of marks) badge.remove();
  };
}

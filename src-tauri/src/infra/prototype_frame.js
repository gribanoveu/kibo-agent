// Included in the frame's module script. The panel checks the sending window
// and decides whether a target exists or the current slide can change.
export function connectFrame(frame, deck) {
  let watching = false;
  let measuring = false;
  let canvasSpace = false;
  let panning = false;
  frame.addEventListener("message", event => {
    if (!deck && !measuring && event.source === frame.parent && event.data?.kibo === "measure-web") {
      measuring = true;
      measureWeb(frame, send);
    }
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

// Measure at the original browser size only. Repeating this after expansion
// would grow a 100vh hero plus a footer indefinitely.
function measureWeb(frame, send) {
  const doc = frame.document;
  const root = doc.getElementById("root");
  let pending = false;
  const measure = () => {
    if (pending || !root.hasChildNodes()) return;
    pending = true;
    frame.requestAnimationFrame(() => frame.requestAnimationFrame(async () => {
      // The module can mount after load. Let styles, fonts and initial images settle.
      const images = Array.from(root.querySelectorAll("img"));
      for (const image of images) if (image.loading === "lazy") image.loading = "eager";
      let timer;
      const settled = Promise.allSettled([doc.fonts?.ready, ...images.map(image => image.decode())]);
      await Promise.race([settled, new Promise(resolve => { timer = frame.setTimeout(resolve, 1500); })]);
      frame.clearTimeout(timer);
      pending = false;
      const height = Math.max(doc.documentElement.scrollHeight, doc.body.scrollHeight, root.scrollHeight);
      if (height <= frame.innerHeight) return;
      observer.disconnect();
      send({ kibo: "web-height", height });
    }));
  };
  const observer = new frame.MutationObserver(measure);
  observer.observe(root, { childList: true, subtree: true, characterData: true });
  measure();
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
  const marks = items.map(item => ({ ...item }));
  let previous;
  let animation;
  const update = () => {
    const locations = [];
    const stacked = new Map();
    for (const mark of marks) {
      const { number, selector } = mark;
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
      if (!visible) continue;
      const offset = stacked.get(selector) || 0;
      stacked.set(selector, offset + 1);
      const columns = Math.max(1, Math.floor(frame.innerWidth / 32));
      const span = (Math.min(counts.get(selector), columns) - 1) * 32;
      const right = Math.min(Math.max(rect.right - 28, span + 2), frame.innerWidth - 30);
      const left = Math.max(2, right - (offset % columns) * 32);
      const row = Math.floor(offset / columns);
      const rows = Math.ceil(counts.get(selector) / columns);
      const top = Math.max(2, Math.min(rect.top - 12, frame.innerHeight - rows * 32 + 2)) + row * 32;
      locations.push({ number, x: left, y: top });
    }
    const signature = JSON.stringify(locations);
    if (signature !== previous) {
      previous = signature;
      frame.parent.postMessage({ kibo: "marker-positions", items: locations }, "*");
    }
    animation = frame.requestAnimationFrame(update);
  };
  update();
  clearMarkers = () => {
    frame.cancelAnimationFrame(animation);
  };
}

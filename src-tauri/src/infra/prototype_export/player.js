// Shared by the desktop and standalone players. Listen only to the incoming
// slide, even while the previous slide remains visible behind it.
export function bindSlide(host, frame, controls, ready) {
  let idle;
  const wake = () => {
    controls.removeAttribute("data-idle");
    host.clearTimeout(idle);
    idle = host.setTimeout(() => controls.setAttribute("data-idle", ""), 2200);
  };
  const watch = () => frame.contentWindow?.postMessage({ kibo: "watch-slide" }, "*");
  // Until the slide can handle its own keys, keep them in the player.
  const stage = frame.parentElement;
  const waiting = frame.classList.contains("pending");
  if (waiting) stage.focus({ preventScroll: true });
  else frame.focus({ preventScroll: true });
  // An overdue slide may still be importing its module. Never expose a blank page on a timer.
  const delay = waiting ? host.setTimeout(() => controls.setAttribute("data-waiting", ""), 1500) : undefined;
  const heard = event => {
    if (!event.source || event.source !== frame.contentWindow) return;
    if (event.data?.kibo === "slide-pointer") wake();
    if (event.data?.kibo === "slide-ready") {
      host.clearTimeout(delay);
      controls.removeAttribute("data-waiting");
      ready();
      if (host.document.activeElement === stage) frame.focus({ preventScroll: true });
    }
  };
  host.addEventListener("message", heard);
  host.addEventListener("pointermove", wake);
  host.addEventListener("pointerdown", wake);
  frame.addEventListener("load", watch);
  wake();
  watch();
  return () => {
    host.clearTimeout(idle);
    host.clearTimeout(delay);
    controls.removeAttribute("data-waiting");
    frame.removeEventListener("load", watch);
    host.removeEventListener("message", heard);
    host.removeEventListener("pointermove", wake);
    host.removeEventListener("pointerdown", wake);
  };
}

// Runs from disk. Give every screen a fresh sandbox and its own viewport.
export function play(host, view) {
  const doc = host.document;
  const get = selector => doc.querySelector(selector);
  const { kind, frames, size: [width, height] } = view;
  const deck = kind === "deck";
  const stage = get("#stage");
  const area = get("main");
  const prev = get("#prev");
  const next = get("#next");
  const status = get("#status");
  const warning = get("aside");
  const full = get("#full");
  const history = [];
  let current = -1;
  let page;
  let painted;
  let unbind;
  if (deck) {
    doc.body.classList.add("slideshow");
    stage.tabIndex = -1;
  }
  stage.className = kind;
  stage.style.width = width + "px";
  stage.style.height = height + "px";
  status.hidden = kind !== "mobile";
  next.hidden = !deck;
  full.hidden = !doc.fullscreenEnabled;
  get("nav").hidden = frames.length === 1 && !deck;

  const fit = () => {
    const scale = Math.min(area.clientWidth / width, area.clientHeight / height, deck ? Infinity : 1);
    stage.style.transform = "translate(-50%, -50%) scale(" + scale + ")";
  };
  new host.ResizeObserver(fit).observe(area);
  const error = message => {
    warning.textContent = String(message).slice(0, 500);
    warning.hidden = false;
  };
  function show(index) {
    if (!frames[index] || current === index) return;
    current = index;
    const frame = frames[index];
    doc.title = frame.title;
    status.style.color = frame.statusBar === "light" ? "white" : "";
    warning.hidden = true;
    prev.disabled = deck ? index === 0 : !history.length;
    next.disabled = index === frames.length - 1;
    get("#count").textContent = deck ? (index + 1) + " / " + frames.length : frame.title;
    unbind?.();
    if (page !== painted) page?.remove();
    if (painted) painted.setAttribute("inert", "");
    page = doc.createElement("iframe");
    page.title = frame.title;
    page.setAttribute("sandbox", "allow-scripts allow-modals allow-forms");
    page.setAttribute("allow", "fullscreen *");
    page.srcdoc = '<!doctype html><html data-entry="kibo/frames/' + frame.id + '.jsx">' + view.document;
    if (deck) page.className = "pending";
    stage.prepend(page);
    if (deck) {
      unbind = bindSlide(host, page, get("nav"), () => {
        if (painted === page) return;
        painted?.remove();
        painted = page;
        page.className = "";
      });
    } else page.focus();
  }
  prev.onclick = () => show(deck ? current - 1 : history.pop());
  next.onclick = () => show(current + 1);
  full.onclick = async () => {
    try {
      if (doc.fullscreenElement) await doc.exitFullscreen();
      else await doc.documentElement.requestFullscreen();
      (page.classList.contains("pending") ? stage : page).focus();
    } catch (e) { error(e); }
  };
  function step(key) {
    if (key === "ArrowLeft") show(current - 1);
    else if (key === "ArrowRight" || key === " ") show(current + 1);
    else return false;
    return true;
  }
  host.addEventListener("keydown", event => {
    if (!deck || event.defaultPrevented || event.isComposing || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === " " && event.target.closest?.("button")) return;
    if (step(event.key)) event.preventDefault();
  });
  host.addEventListener("message", event => {
    if (!event.source || event.source !== page.contentWindow) return;
    const data = event.data;
    if (data?.kibo === "page-error" && typeof data.message === "string") error(data.message);
    if (data?.kibo === "frame-escape" && doc.fullscreenElement === doc.documentElement) full.click();
    if (deck && data?.kibo === "slide-key") step(data.key);
    if (!deck && data?.kibo === "goto") {
      const index = frames.findIndex(frame => frame.id === data.id);
      if (index >= 0 && current !== index) {
        history.push(current);
        show(index);
      }
    }
  });
  show(0);
  fit();
}

// Runs before page scripts, including on legacy HTML pages.
(() => {
  let box;
  const escape = value => window.CSS?.escape ? window.CSS.escape(value) : value;
  function path(element) {
    const parts = [];
    for (let el = element; el && el !== document.body && el !== document.documentElement; el = el.parentElement) {
      if (el.id) {
        parts.unshift("#" + escape(el.id));
        break;
      }
      let part = el.tagName.toLowerCase();
      const classes = [...el.classList].slice(0, 3).map(escape);
      if (classes.length) part += "." + classes.join(".");
      const same = el.parentElement ? [...el.parentElement.children].filter(other => other.tagName === el.tagName) : [];
      if (same.length > 1) part += ":nth-of-type(" + (same.indexOf(el) + 1) + ")";
      parts.unshift(part);
    }
    return parts.join(" > ") || "body";
  }
  function move(event) {
    if (!(event.target instanceof Element)) return;
    box.hidden = false;
    const rect = event.target.getBoundingClientRect();
    for (const key of ["left", "top", "width", "height"]) box.style[key] = rect[key] + "px";
  }
  function hide() {
    box.hidden = true;
  }
  function leave(event) {
    if (!event.relatedTarget) hide();
  }
  function block(event) {
    event.preventDefault();
    event.stopPropagation();
  }
  function click(event) {
    block(event);
    const el = event.target;
    if (!(el instanceof Element)) return;
    stop();
    parent.postMessage({
      kibo: "picked",
      source: el.closest("[data-kibo-src]")?.getAttribute("data-kibo-src"),
      x: event.clientX,
      y: event.clientY,
      selector: path(el),
      html: el.outerHTML.slice(0, 2000),
      text: (el.innerText || "").trim().slice(0, 300),
    }, "*");
  }
  function key(event) {
    if (event.key !== "Escape") return;
    block(event);
    stop();
    parent.postMessage({ kibo: "pick-cancelled" }, "*");
  }
  const events = { mousemove: move, mouseout: leave, scroll: hide, pointerdown: block, mousedown: block, pointerup: block, mouseup: block, click, keydown: key };
  function stop() {
    if (!box) return;
    box.remove();
    box = null;
    for (const [type, handler] of Object.entries(events)) removeEventListener(type, handler, true);
  }
  addEventListener("message", event => {
    if (event.source !== parent || !event.data) return;
    if (event.data.kibo === "pick-stop") stop();
    if (event.data.kibo !== "pick" || box) return;
    box = document.createElement("div");
    box.style.cssText = "position:fixed;pointer-events:none;z-index:2147483647;outline:2px solid #3b82f6;background:rgba(59,130,246,.12);border-radius:2px;left:0;top:0;width:0;height:0";
    document.documentElement.appendChild(box);
    for (const [type, handler] of Object.entries(events)) addEventListener(type, handler, true);
  });
})();

// Included in the frame's module script. The panel checks the sending window
// and decides whether a target exists or the current slide can change.
export function connectFrame(frame, deck) {
  const send = data => frame.parent.postMessage(data, "*");
  frame.addEventListener("keydown", event => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      send({ kibo: "frame-escape" });
      return;
    }
    if (!deck || event.shiftKey || event.target.isContentEditable ||
        event.target.closest?.("input,textarea,select,button")) return;
    if (["ArrowLeft", "ArrowRight", " "].includes(event.key)) {
      event.preventDefault();
      send({ kibo: "slide-key", key: event.key });
    }
  });
  if (!deck) {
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

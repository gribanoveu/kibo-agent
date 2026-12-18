import { createRoot } from "react-dom/client";
import { jsx } from "react/jsx-runtime";
import { Card } from "./card.js";

function ready(button) {
  if (!button) return;
  const start = performance.now();
  function sample() {
    const color = getComputedStyle(button).backgroundColor;
    const themed = color === "rgb(18, 102, 84)";
    if (!themed && performance.now() - start < 5000) return requestAnimationFrame(sample);
    requestAnimationFrame(() => parent.postMessage({ event: "paint", themed, color }, "*"));
  }
  requestAnimationFrame(sample);
}
createRoot(document.getElementById("root")).render(
  jsx(Card, { number: location.hash.slice(1), ready }),
);

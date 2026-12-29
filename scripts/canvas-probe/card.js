import { jsx, jsxs } from "react/jsx-runtime";

export function Card({ number, ready }) {
  return jsxs("main", {
    className: "p-6",
    children: [
      jsx("h1", { className: "text-3xl", children: "Frame " + number }),
      jsx("p", { className: "my-4 text-sm", children: "Fine type · 0123456789 · Aa" }),
      jsx("button", {
        ref: ready, id: "target", className: "bg-probe text-white rounded-lg p-4",
        children: "Pick this button",
      }),
    ],
  });
}

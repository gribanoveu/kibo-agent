import { describe, expect, test } from "bun:test";
import { render } from "@testing-library/react";
import { ChevronDown, Hand, Webhook } from "../components/icons";

describe("the icons adapter", () => {
  test("size becomes width and height, and a caller's class joins the icon's own", () => {
    const { container } = render(<ChevronDown size={13} className="extra" />);
    const svg = container.querySelector("svg")!;
    expect(svg.getAttribute("width")).toBe("13");
    expect(svg.getAttribute("height")).toBe("13");
    expect(svg.classList.contains("icon-chevron-down")).toBe(true);
    expect(svg.classList.contains("extra")).toBe(true);
  });

  test("without a size an icon is 24, and strokeWidth reaches the svg", () => {
    const { container } = render(<Hand strokeWidth={3} />);
    const svg = container.querySelector("svg")!;
    expect(svg.getAttribute("width")).toBe("24");
    expect(svg.getAttribute("stroke-width")).toBe("3");
  });

  test("an icon with no exact match stands in under its old name", () => {
    const { container } = render(<Webhook size={12} />);
    const svg = container.querySelector("svg")!;
    expect(svg.classList.contains("icon-webhook")).toBe(true);
    expect(svg.getAttribute("width")).toBe("12");
  });

  test("an unnamed icon is decoration; a named one keeps its name", () => {
    const plain = render(<ChevronDown />);
    expect(plain.container.querySelector("svg")!.getAttribute("aria-hidden")).toBe("true");
    plain.unmount();
    const named = render(<ChevronDown aria-label="Open the list" />);
    const svg = named.container.querySelector("svg")!;
    expect(svg.getAttribute("aria-hidden")).toBeNull();
    expect(svg.getAttribute("aria-label")).toBe("Open the list");
  });
});
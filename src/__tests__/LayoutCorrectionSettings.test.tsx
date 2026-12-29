import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { FeatureView } from "../lib/pages/catalog/features";

// Settings → Language: Keyboard layout correction's system switch. The feature
// is always on and has no card in the Catalog, so this is where it is changed.

let correction: FeatureView;
let saved: boolean[] = [];

const feature = (over: Partial<FeatureView> = {}): FeatureView => ({
  id: "layout-correction",
  name: "Keyboard layout correction",
  description: "The message boxes notice text typed in the wrong layout and offer the fix.",
  summary: "The message boxes notice text typed in the wrong layout and offer the fix.",
  on: true,
  defaultOn: true,
  alwaysOn: true,
  tools: [],
  toolsOn: true,
  layoutSwitchOn: false,
  layoutSwitchSupported: true,
  places: [],
  data: null,
  hasData: false,
  within: null,
  ...over,
});

mock.module("@tauri-apps/api/core", () => ({
  invoke: (command: string, args?: Record<string, unknown>) => {
    if (command === "features_list") return Promise.resolve([structuredClone(correction)]);
    if (command === "features_set_layout_switch") {
      saved.push(args!.on as boolean);
      correction = { ...correction, layoutSwitchOn: args!.on as boolean };
      return Promise.resolve([structuredClone(correction)]);
    }
    return Promise.resolve(null);
  },
  transformCallback: (callback: unknown) => callback,
}));

mock.module("@tauri-apps/api/event", () => ({
  listen: () => Promise.resolve(() => {}),
}));

(window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
afterAll(() => {
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});

const { LayoutCorrectionSettings } = await import("../components/settings/LayoutCorrectionSettings");
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));

beforeEach(() => {
  saved = [];
  correction = feature();
});

test("the layout switch is saved from Settings, where the hidden card's switch lives", async () => {
  render(<LayoutCorrectionSettings />);
  await settle();
  const toggle = () => screen.getByRole("switch", { name: "Switch keyboard layout after Fix" });
  expect(toggle().getAttribute("aria-checked")).toBe("false");
  expect(screen.getByText(/dominant installed keyboard layout is selected/)).toBeTruthy();

  fireEvent.click(toggle());
  await settle();
  expect(saved).toEqual([true]);
  expect(toggle().getAttribute("aria-checked")).toBe("true");
});

test("a platform without the system switch draws nothing", async () => {
  correction = feature({ layoutSwitchSupported: false });
  const { container } = render(<LayoutCorrectionSettings />);
  await settle();
  expect(container.innerHTML).toBe("");
});

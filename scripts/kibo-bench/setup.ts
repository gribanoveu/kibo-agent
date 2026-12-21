// These tests exercise pure state and arithmetic. A desktop call is a test error.
import { mock } from "bun:test";

function unavailable() {
  throw new Error("Desktop API unavailable in the source snapshot");
}
mock.module("react", () => ({ useSyncExternalStore: unavailable }));
mock.module("@tauri-apps/api/core", () => ({ invoke: unavailable }));
mock.module("@tauri-apps/api/event", () => ({ listen: unavailable }));
Object.defineProperty(navigator, "language", { value: "en-US", configurable: true });

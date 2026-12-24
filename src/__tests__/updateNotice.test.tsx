// The update as the window's notice bar (`docs/71-auto-update.md`, decision 6):
// the release in words, one icon for the step that moves it forward, and
// `Details` for About — the bar itself carries no primary button.
import { test, expect } from "bun:test";
import { fireEvent, render, screen } from "@testing-library/react";
import { UpdateNotice } from "../components/window/UpdateNotice";
import type { AvailableUpdate, UpdateState } from "../lib/window/updates";

const update = (size: number | null = 368628668): AvailableUpdate => ({
  version: "0.17.0",
  notes: "- Something new",
  notesRu: "- Что нового",
  size,
  link: "https://example.test/releases/v0.17.0",
});

function notice(state: UpdateState, { running = false } = {}) {
  const done: string[] = [];
  const { container } = render(
    <UpdateNotice
      state={state}
      running={running}
      onDownload={() => done.push("download")}
      onInstall={() => done.push("install")}
      onDismiss={() => done.push("dismiss")}
      onDetails={() => done.push("details")}
    />,
  );
  return { done, container };
}

test("an offer names the version, downloads from one icon, and leaves the rest to Details", () => {
  const { done, container } = notice({ state: "available", update: update() });
  expect(screen.getByText("Kibo Agent 0.17.0 is available")).toBeTruthy();
  // The mark says what it is about — a version going up — and nothing else.
  expect(container.querySelector(".notice-bar-icon")).toBeTruthy();

  // The icon's tooltip and its name are the same words: what it does, and the weight.
  const download = screen.getByRole("button", { name: "Download (369 MB)" });
  expect(done).toEqual([]);
  fireEvent.click(download);
  fireEvent.click(screen.getByRole("button", { name: "Details" }));
  fireEvent.click(screen.getByRole("button", { name: "Hide until the next release" }));
  expect(done).toEqual(["download", "details", "dismiss"]);
});

test("a manifest with no size names the icon without a number", () => {
  notice({ state: "available", update: update(null) });
  expect(screen.getByRole("button", { name: "Download" })).toBeTruthy();
});

test("a download says how far it is, and offers no second start", () => {
  notice({ state: "downloading", update: update(1_000_000_000), received: 500_000_000, total: 1_000_000_000 });
  expect(screen.getByText(/500 MB of 1.0 GB/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Download/ })).toBeNull();
  expect(screen.queryByRole("button", { name: "Hide until the next release" })).toBeNull();
});

test("a downloaded release restarts from one icon, and says a turn would stop", () => {
  const { done } = notice({ state: "ready", update: update() }, { running: true });
  expect(screen.getByText(/a turn is running — restarting stops it/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Restart and update" }));
  expect(done).toEqual(["install"]);
});

test("a failed download says why, retries from one icon, and can be closed", () => {
  const { done } = notice({
    state: "failed",
    update: update(),
    error: { code: "updates.download", params: { reason: "no route" }, message: "the update did not download: no route" },
  });
  expect(screen.getByText(/the update did not download/)).toBeTruthy();
  expect(screen.getByRole("status").className).toContain("danger");
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  fireEvent.click(screen.getByRole("button", { name: "Hide until the next release" }));
  expect(done).toEqual(["download", "dismiss"]);
});

test("a state this notice does not cover draws nothing", () => {
  render(
    <UpdateNotice state={{ state: "idle" }} onDownload={() => {}} onInstall={() => {}} onDismiss={() => {}} onDetails={() => {}} />,
  );
  expect(screen.queryByRole("status")).toBeNull();
});

test("an install says so, with no press left to make", () => {
  const { done, container } = notice({ state: "installing" });
  expect(screen.getByText("Installing the update…")).toBeTruthy();
  // The window is on its way out: nothing to download, to close or to read.
  expect(screen.queryAllByRole("button")).toEqual([]);
  expect(container.querySelector(".notice-bar-spin")).toBeTruthy();
  expect(done).toEqual([]);
});

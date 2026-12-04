// The strip under the chat head: one line, one button that moves the update
// forward, and a close that only exists before the download started
// (`docs/71-auto-update.md`, decision 6).
import { test, expect } from "bun:test";
import { fireEvent, render, screen } from "@testing-library/react";
import { UpdateStrip } from "../components/UpdateStrip";
import type { AvailableUpdate, UpdateState } from "../lib/updates";

const update = (size: number | null = 368628668): AvailableUpdate => ({
  version: "0.17.0",
  notes: "- Something new",
  notesRu: "- Что нового",
  size,
  link: "https://example.test/releases/v0.17.0",
});

function strip(state: UpdateState, { running = false } = {}) {
  const done: string[] = [];
  render(
    <UpdateStrip
      state={state}
      running={running}
      onDownload={() => done.push("download")}
      onInstall={() => done.push("install")}
      onDismiss={() => done.push("dismiss")}
      onWhatsNew={() => done.push("whats_new")}
    />,
  );
  return done;
}

test("an offer names the version and the weight, and downloads only when pressed", () => {
  const done = strip({ state: "available", update: update() });
  expect(screen.getByText("Kibo Agent 0.17.0 is out")).toBeTruthy();
  const button = screen.getByRole("button", { name: /Download \(369 MB\)/ });
  expect(done).toEqual([]);
  fireEvent.click(button);
  expect(done).toEqual(["download"]);
});

test("a manifest with no size offers Download without a number", () => {
  strip({ state: "available", update: update(null) });
  expect(screen.getByRole("button", { name: /^Download$/ })).toBeTruthy();
});

test("What's new asks for About, where the announcement is", () => {
  const done = strip({ state: "available", update: update() });
  fireEvent.click(screen.getByRole("button", { name: "What's new" }));
  expect(done).toEqual(["whats_new"]);
});

test("the close hides the release, and only while nothing was downloaded", () => {
  const offered = strip({ state: "available", update: update() });
  fireEvent.click(screen.getByRole("button", { name: "Hide until the next release" }));
  expect(offered).toEqual(["dismiss"]);

  document.body.innerHTML = "";
  const downloading = strip({ state: "downloading", update: update(), received: 10, total: 20 });
  expect(screen.queryByRole("button", { name: "Hide until the next release" })).toBeNull();
  expect(downloading).toEqual([]);

  document.body.innerHTML = "";
  const ready = strip({ state: "ready", update: update() });
  expect(screen.queryByRole("button", { name: "Hide until the next release" })).toBeNull();
  expect(ready).toEqual([]);
});

test("a download says how far it is, with the total the manifest knew", () => {
  strip({ state: "downloading", update: update(1000 * 1000 * 1000), received: 500 * 1000 * 1000, total: 1000 * 1000 * 1000 });
  expect(screen.getByText(/500 MB of 1.0 GB/)).toBeTruthy();
});

test("a downloaded release restarts on one press, and says a turn would stop", () => {
  const done = strip({ state: "ready", update: update() }, { running: true });
  expect(screen.getByText(/a turn is running — restarting stops it/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /Restart and update/ }));
  expect(done).toEqual(["install"]);
});

test("a failed download says why and offers the same release again", () => {
  const done = strip({
    state: "failed",
    update: update(),
    error: { code: "updates.download", params: { reason: "no route" }, message: "the update did not download: no route" },
  });
  expect(screen.getByText(/the update did not download/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(done).toEqual(["download"]);
});

test("a busy state draws nothing this strip does not cover", () => {
  render(
    <UpdateStrip
      state={{ state: "idle" }}
      onDownload={() => {}}
      onInstall={() => {}}
      onDismiss={() => {}}
      onWhatsNew={() => {}}
    />,
  );
  expect(screen.queryByRole("status")).toBeNull();
});

import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { render, screen } from "@testing-library/react";

// The pet's days are the Usage streak's days: a day with tokens spent, counted over all
// of them, and read from metrics.db through the command the Usage pane already reads.

let rows: { day: string; metric: string; key: string; value: number }[] = [];
let asked: unknown = null;
let failing = false;

mock.module("@tauri-apps/api/core", () => ({
  invoke: (_command: string, args: unknown) => {
    asked = args;
    return failing ? Promise.reject(new Error("no metrics")) : Promise.resolve(rows);
  },
}));

const { usePetDays } = await import("../hooks/usePetDays");

/** `offset` days ago, in the user's own date, as the metrics store writes a day. */
const day = (offset: number) => {
  const d = new Date();
  d.setDate(d.getDate() - offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

function Days() {
  const days = usePetDays();
  return <span>{days === null ? "reading" : String(days)}</span>;
}

beforeEach(() => {
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
  asked = null;
  failing = false;
  rows = [];
});
afterAll(() => {
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});

describe("the pet's days", () => {
  test("a day counts once something was spent on it, and a day with nothing does not", async () => {
    rows = [
      // Older than a week: the sum is over all days, not a range.
      { day: day(40), metric: "promptTokens", key: "", value: 1 },
      { day: day(5), metric: "promptTokens", key: "", value: 100 },
      { day: day(5), metric: "completionTokens", key: "", value: 5 },
      // A day with rows but nothing spent is not a day of the streak, and not a day here.
      { day: day(4), metric: "promptTokens", key: "", value: 0 },
      // A prompt alone still counts: both counters are asked for.
      { day: day(2), metric: "completionTokens", key: "", value: 7 },
    ];
    render(<Days />);
    expect(await screen.findByText("3")).toBeTruthy();
    expect(asked).toEqual({ metrics: ["promptTokens", "completionTokens"] });
  });

  test("no metrics at all is no days — the Original is all there is to wear", async () => {
    rows = [];
    render(<Days />);
    expect(await screen.findByText("0")).toBeTruthy();
  });

  test("a metrics file that cannot be read is no days rather than an error", async () => {
    failing = true;
    render(<Days />);
    expect(await screen.findByText("0")).toBeTruthy();
  });
});

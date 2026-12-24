import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { act, fireEvent, render, screen } from "@testing-library/react";
import {
  allowanceRows,
  balanceText,
  balanceTitle,
  resetAt,
  type Allowance,
  type ProviderMeter as Meter,
} from "../lib/providerMeter";
import type { ContextUsage } from "../lib/chat";

// The provider's meter in the context ring's panel (`docs/88-go-allowance.md`):
// DeepSeek's balance or OpenCode Go's three allowance windows, read when the
// ring appears, again when a turn ends and when a feature is switched — never
// while a turn runs.

let answer: Meter | null | Error;
let asked: unknown[] = [];

mock.module("@tauri-apps/api/core", () => ({
  invoke: (command: string, args?: Record<string, unknown>) => {
    if (command !== "provider_meter") return Promise.resolve(null);
    asked.push(args?.id);
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
  },
  transformCallback: (callback: unknown) => callback,
}));

const listeners = new Set<() => void>();
mock.module("@tauri-apps/api/event", () => ({
  listen: (channel: string, handler: () => void) => {
    if (channel === "features:changed") listeners.add(handler);
    return Promise.resolve(() => listeners.delete(handler));
  },
}));

(window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
afterAll(() => {
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});

const { ContextMeter } = await import("../components/ContextMeter");
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));

const context = (): ContextUsage => ({
  instructions: 1_000,
  skills: 0,
  tools: 0,
  mcp: 0,
  conversation: 1_000,
  total: 2_000,
  limit: 200_000,
  compactsAt: null,
});

const balance = (total: string, available = true): Meter => ({
  kind: "balance",
  available,
  amounts: [{ currency: "CNY", total, granted: "0.00", toppedUp: total }],
});

const allowance = (over: Partial<Record<keyof Allowance, Partial<Allowance[keyof Allowance]>>> = {}): Meter => ({
  kind: "allowance",
  rolling: { percent: 30, resetsAt: "2026-11-21T15:00:00.000Z", rateLimited: false, ...over.rolling },
  weekly: { percent: 100, resetsAt: "2026-11-23T00:00:00.000Z", rateLimited: true, ...over.weekly },
  monthly: { percent: 12, resetsAt: "2026-12-01T00:00:00.000Z", rateLimited: false, ...over.monthly },
});

const ring = (over: { providerId?: string | null; running?: boolean } = {}) =>
  render(
    <ContextMeter
      context={context()}
      usage={null}
      running={over.running ?? false}
      onCompact={() => {}}
      up
      providerId={over.providerId === undefined ? "go" : over.providerId}
    />,
  );

const openPanel = () => fireEvent.click(screen.getByRole("button", { name: /Context usage/ }));

beforeEach(() => {
  asked = [];
  answer = balance("110.00");
});

describe("ProviderMeterRows", () => {
  test("shows what is left, and is read again when the turn ends", async () => {
    const view = ring();
    await settle();
    openPanel();
    // A heading names the service, the row under it the account's balance.
    expect(screen.getByText("DeepSeek")).toBeTruthy();
    expect(screen.getByText("Balance on the account")).toBeTruthy();
    expect(screen.getByText("¥110.00")).toBeTruthy();
    expect(asked).toEqual(["go"]);

    answer = balance("109.50");
    view.rerender(
      <ContextMeter context={context()} usage={null} running={true} onCompact={() => {}} up providerId="go" />,
    );
    await settle();
    expect(asked).toHaveLength(1);
    expect(screen.getByText("¥110.00")).toBeTruthy();

    view.rerender(
      <ContextMeter context={context()} usage={null} running={false} onCompact={() => {}} up providerId="go" />,
    );
    await settle();
    expect(screen.getByText("¥109.50")).toBeTruthy();
  });

  test("nothing while the provider says nothing, and it appears once a feature is switched", async () => {
    answer = null;
    ring();
    await settle();
    openPanel();
    expect(screen.queryByText("Provider limit")).toBeNull();
    expect(screen.queryByText("DeepSeek")).toBeNull();
    expect(screen.queryByText("Balance on the account")).toBeNull();
    expect(screen.queryByText("OpenCode Go allowance")).toBeNull();

    answer = balance("5.00");
    act(() => listeners.forEach((changed) => changed()));
    await settle();
    expect(screen.getByText("¥5.00")).toBeTruthy();
  });

  test("an account that no longer covers a request is marked, and a currency with nothing on it is left out", async () => {
    answer = {
      kind: "balance",
      available: false,
      amounts: [
        { currency: "USD", total: "0.00", granted: "0.00", toppedUp: "0.00" },
        { currency: "CNY", total: "0.00", granted: "0.00", toppedUp: "0.00" },
      ],
    };
    ring();
    await settle();
    openPanel();
    const amount = screen.getByText("$0.00");
    expect(amount.className).toContain("spent");
    expect(amount.closest("div")!.getAttribute("title")).toContain("top up");
  });

  test("a spent account with no currency at all is a dash, not an empty row", async () => {
    answer = { kind: "balance", available: false, amounts: [] };
    ring();
    await settle();
    openPanel();
    const row = screen.getByText("Balance on the account").closest("div")!;
    expect(row.getAttribute("title")).toContain("top up");
    const value = row.querySelector("dd")!;
    expect(value.textContent).toBe("—");
    expect(value.className).toContain("spent");
  });

  test("Go's allowance is three fill lines, each with its own reset, and the limited one is marked", async () => {
    answer = allowance();
    ring();
    await settle();
    openPanel();
    // The meter stands on top of the panel, above the window's bar; the window's
    // sub-items are not here.
    const dialog = screen.getByRole("dialog", { name: "Context" });
    expect(dialog.firstElementChild?.className).toBe("ctx-meter");
    expect(screen.getByText("Context window")).toBeTruthy();
    expect(screen.queryByText("Conversation")).toBeNull();
    expect(screen.getByText("OpenCode Go allowance")).toBeTruthy();
    for (const label of ["5 hours", "Week", "Month"]) expect(screen.getByText(label)).toBeTruthy();
    for (const value of ["70%", "0%", "88%"]) expect(screen.getByText(value)).toBeTruthy();

    // Each window is a line filled to the share left — the server's used percent
    // turned around — so a fresh window is full and a spent one is empty.
    const bars = screen.getAllByRole("progressbar");
    expect(bars.map((b) => b.getAttribute("aria-label"))).toEqual(["5 hours", "Week", "Month"]);
    expect(bars.map((b) => b.getAttribute("aria-valuenow"))).toEqual(["70", "0", "88"]);
    const fills = bars.map((b) => b.firstElementChild as HTMLElement);
    expect(fills.map((f) => f.style.width)).toEqual(["70%", "0%", "88%"]);
    expect(fills[0]!.className).toBe("ctx-allowance-fill");
    expect(fills[1]!.className).toBe("ctx-allowance-fill spent");

    const limited = screen.getByText("0%");
    expect(limited.className).toContain("spent");
    expect(limited.closest(".ctx-allowance-window")!.getAttribute("title")).toContain("The limit is used up");
    const open = screen.getByText("70%");
    expect(open.className).toBe("ctx-allowance-percent");
    expect(open.closest(".ctx-allowance-window")!.getAttribute("title")).toContain("of the limit left");
    // The reset is written out by the reader's clock, not as the server's ISO.
    const when = new Date("2026-11-21T15:00:00.000Z").toLocaleString("en-US", {
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    });
    expect(open.closest(".ctx-allowance-window")!.getAttribute("title")).toContain(when);
    expect(open.closest(".ctx-allowance-window")!.getAttribute("title")).not.toContain("2026-11-21T15:00:00.000Z");

    // Every window writes its own facts out like the window itself does: the reset
    // under the bar, the spent one saying it is closed until then — no ⓘ to reach for.
    const monthWhen = new Date("2026-12-01T00:00:00.000Z").toLocaleString("en-US", {
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    });
    expect(screen.getByText(`Resets ${when}`)).toBeTruthy();
    expect(screen.getByText(`Resets ${monthWhen}`)).toBeTruthy();
    const closed = screen.getByText("The limit is used up — the window is closed until the reset");
    expect(closed.className).toBe("ctx-allowance-total spent");
    expect(screen.queryByRole("button", { name: "More info" })).toBeNull();
  });

  test("another provider's own question is asked when the chat's provider changes", async () => {
    const view = ring({ providerId: "ds" });
    await settle();
    expect(asked).toEqual(["ds"]);

    answer = allowance();
    view.rerender(
      <ContextMeter context={context()} usage={null} running={false} onCompact={() => {}} up providerId="go" />,
    );
    await settle();
    expect(asked).toEqual(["ds", "go"]);
    openPanel();
    expect(screen.getByText("70%")).toBeTruthy();
  });

  test("a failed read says so in the title, not as a number", async () => {
    answer = new Error("403 Forbidden");
    ring();
    await settle();
    openPanel();
    const row = screen.getByTitle("Provider limit: 403 Forbidden");
    expect(row.textContent).toContain("—");
    expect(row.textContent).toContain("Provider limit");
  });

  test("nothing is read without a provider", async () => {
    ring({ providerId: null });
    await settle();
    openPanel();
    expect(asked).toEqual([]);
  });
});

describe("the meter's words", () => {
  test("Go's three windows come in order, as the share left of the server's used percent", () => {
    const rows = allowanceRows(allowance() as Extract<Meter, { kind: "allowance" }>);
    expect(rows.map((r) => r.key)).toEqual(["rolling", "weekly", "monthly"]);
    expect(rows.map((r) => r.label)).toEqual(["5 hours", "Week", "Month"]);
    expect(rows.map((r) => r.left)).toEqual([70, 0, 88]);
    expect(rows.map((r) => r.value)).toEqual(["70%", "0%", "88%"]);
    expect(rows.map((r) => r.spent)).toEqual([false, true, false]);
    expect(rows[0]!.title).toContain("70% of the limit left");
    expect(rows[1]!.title).toContain("The limit is used up");
    expect(rows[2]!.title).not.toContain("The limit is used up");
    expect(rows[0]!.caption).toMatch(/^Resets /);
    expect(rows[1]!.caption).toBe("The limit is used up — the window is closed until the reset");
    expect(rows[2]!.caption).toMatch(/^Resets /);
    // A server that says more than 100% used does not draw a negative line.
    const over = allowanceRows({ ...allowance(), rolling: { percent: 120, resetsAt: "2026-11-21T15:00:00.000Z", rateLimited: true } } as Extract<Meter, { kind: "allowance" }>);
    expect(over[0]!.left).toBe(0);
  });

  test("a reset the server wrote as something that is not a date is shown as written", () => {
    expect(resetAt("soon")).toBe("soon");
    expect(resetAt("2026-11-21T15:00:00.000Z")).not.toBe("2026-11-21T15:00:00.000Z");
  });

  test("the balance row is the amount held, and its title is the amount in its own code", () => {
    const held = balance("37.70");
    expect(balanceText(held)).toBe("¥37.70");
    // The title keeps the amount and its code; how much of it was granted or topped
    // up is not what the row is read for.
    expect(balanceTitle(held)).toBe("37.70 CNY");
    expect(balanceTitle(held)).not.toContain("granted");
    expect(balanceTitle(balance("0.00", false))).toBe("0.00 CNY\nNot enough for a request — top up the account");
    expect(balanceText({ kind: "balance", available: true, amounts: [{ currency: "USD", total: "0.00", granted: "0.00", toppedUp: "0.00" }] })).toBe("$0.00");

    // A currency with nothing on it is left out of the row and kept in its title.
    const mixed: Meter = {
      kind: "balance",
      available: true,
      amounts: [
        { currency: "USD", total: "0.00", granted: "0.00", toppedUp: "0.00" },
        { currency: "CNY", total: "37.70", granted: "0.00", toppedUp: "37.70" },
      ],
    };
    expect(balanceText(mixed)).toBe("¥37.70");
    expect(balanceTitle(mixed)).toContain("0.00 USD");
  });
});

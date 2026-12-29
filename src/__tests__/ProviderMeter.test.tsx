import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import {
  allowanceRows,
  balanceText,
  balanceTitle,
  resetAt,
  resetInText,
  type Allowance,
  type ProviderMeter as Meter,
} from "../lib/settings/providerMeter";

// The provider's limit in the model panel (`docs/88-go-allowance.md`): DeepSeek's
// balance or OpenCode Go's three allowance windows, read for the chosen model's
// provider as the panel mounts — before the chat starts, too — again when a turn
// ends and when a feature is switched; never while a turn runs.

let answer: Meter | null | Error;
let asked: unknown[] = [];
let hold: ((id: string) => Promise<Meter | null>) | null = null;

mock.module("@tauri-apps/api/core", () => ({
  invoke: (command: string, args?: Record<string, unknown>) => {
    if (command !== "provider_meter") return Promise.resolve(null);
    asked.push(args?.id);
    if (hold) return hold(String(args?.id));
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

const { ComposerSettings } = await import("../components/chat/composer/ComposerSettings");
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));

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

const model = { providerId: "go", model: "m1", label: "go/m1" };

const panel = (over: { providerId?: string | null; running?: boolean; status?: boolean } = {}) => {
  const at = (running: boolean, providerId: string | null) => (
    <ComposerSettings
      models={{
        choices: [model],
        current: providerId === null ? null : { ...model, providerId },
        effort: null,
      }}
      onModel={() => {}}
      onEffort={() => {}}
      onLoadModels={() => {}}
      running={running}
      status={over.status === false ? undefined : <span>Indexed</span>}
    />
  );
  const view = render(at(over.running ?? false, over.providerId === undefined ? "go" : over.providerId));
  return {
    ...view,
    rerenderPanel: (running: boolean, providerId = "go") => view.rerender(at(running, providerId)),
  };
};

const openPanel = () => fireEvent.click(screen.getByTitle("Model and thinking"));

beforeEach(() => {
  asked = [];
  hold = null;
  answer = balance("110.00");
});

describe("ProviderMeterRows", () => {
  test("the balance stands as a row at the top of the panel, read before the chat has started", async () => {
    panel();
    // No turn, no ring, no context: the panel reads for the chosen model's provider
    // as it mounts — there is no first message to wait for.
    await settle();
    expect(asked).toEqual(["go"]);
    openPanel();
    const row = screen.getByTitle("110.00 CNY");
    expect(row.className).toBe("provider-meter-row");
    expect(row.parentElement?.className).toBe("composer-settings-panel");
    expect(row.firstElementChild?.tagName).toBe("svg");
    // The rows stand above the folder's index, as the panel's first items.
    expect(row.parentElement?.firstElementChild).toBe(row);
    const index = screen.getByText("Index").closest(".composer-settings-status")!;
    expect(row.compareDocumentPosition(index) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The divider stands after the last status (the index) and before the model's settings.
    const divider = row.parentElement!.querySelector(".composer-settings-line")!;
    expect(divider.previousElementSibling).toBe(index);
    expect(divider.nextElementSibling?.querySelector('button[title="Model"]')).toBeTruthy();
    expect(screen.getByText("Balance on the account")).toBeTruthy();
    const value = screen.getByText("¥110.00");
    expect(value.className).toBe("provider-meter-value");
    // No bars here: the panel is where a provider is picked, not a dashboard.
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  test("is read again when the turn ends, and not while it runs", async () => {
    const view = panel();
    await settle();
    openPanel();
    await settle();
    expect(screen.getByText("¥110.00")).toBeTruthy();
    const reads = asked.length; // mount and opening the panel have both read

    answer = balance("109.50");
    view.rerenderPanel(true);
    await settle();
    expect(asked).toHaveLength(reads);
    expect(screen.getByText("¥110.00")).toBeTruthy();

    view.rerenderPanel(false);
    await settle();
    expect(asked).toHaveLength(reads + 1);
    expect(screen.getByText("¥109.50")).toBeTruthy();
  });

  test("nothing while the provider says nothing, and it appears once a feature is switched", async () => {
    answer = null;
    panel();
    await settle();
    openPanel();
    expect(screen.queryByText("Balance on the account")).toBeNull();
    expect(screen.queryByText("Provider limit")).toBeNull();

    answer = balance("5.00");
    act(() => listeners.forEach((changed) => changed()));
    await settle();
    expect(screen.getByText("¥5.00")).toBeTruthy();
  });

  test("an account that no longer covers a request is red, and its title says why", async () => {
    answer = {
      kind: "balance",
      available: false,
      amounts: [
        { currency: "USD", total: "0.00", granted: "0.00", toppedUp: "0.00" },
        { currency: "CNY", total: "0.00", granted: "0.00", toppedUp: "0.00" },
      ],
    };
    panel();
    await settle();
    openPanel();
    const value = screen.getByText("$0.00");
    expect(value.className).toBe("provider-meter-value spent");
    const row = value.closest(".provider-meter-row")!;
    expect(row.getAttribute("title")).toContain("0.00 CNY");
    expect(row.getAttribute("title")).toContain("top up");
  });

  test("a spent account with no currency at all is a dash, not an empty row", async () => {
    answer = { kind: "balance", available: false, amounts: [] };
    panel();
    await settle();
    openPanel();
    const value = screen.getByText("—");
    expect(value.className).toBe("provider-meter-value spent");
    expect(value.closest(".provider-meter-row")!.getAttribute("title")).toContain("top up");
  });

  test("Go's allowance is a group of three windows under one heading saying what is left, the limited one marked", async () => {
    answer = allowance();
    panel();
    await settle();
    openPanel();
    const group = screen.getByRole("group", { name: "Quota remaining" });
    // The heading says the figures are what is left, once, with the group's one clock.
    const head = group.querySelector(".provider-meter-group-head")!;
    expect(head.textContent).toBe("Quota remaining");
    expect(screen.getAllByText("Quota remaining")).toHaveLength(1);
    expect(head.querySelector("svg")!.getAttribute("class")).toContain("icon-clock-fading");
    const windowRows = [...group.querySelectorAll(".provider-meter-row")];
    expect(windowRows.map((r) => r.querySelector(".provider-meter-name")?.firstChild?.textContent)).toEqual(["5 hours", "Week", "Month"]);
    // No clock or "Quota" repeated on each window row.
    for (const r of windowRows) expect(r.querySelector("svg")).toBeNull();
    expect(screen.queryByText(/Quota ·/)).toBeNull();
    // The group is part of the status block above the divider.
    const panelEl = group.closest(".composer-settings-panel")!;
    const divider = panelEl.querySelector(".composer-settings-line")!;
    expect(group.compareDocumentPosition(divider) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    for (const value of ["70%", "0%", "88%"]) expect(screen.getByText(value)).toBeTruthy();
    // Each window says beside its name how long until its reset; the figure at
    // the right stays the share left alone.
    const resets = [...group.querySelectorAll(".provider-meter-reset")].map((el) => el.textContent);
    expect(resets).toHaveLength(3);
    for (const text of resets) expect(text?.startsWith("resets in ")).toBe(true);
    expect(screen.getByText("70%").closest(".provider-meter-row")!.querySelector(".provider-meter-name .provider-meter-reset")).toBeTruthy();
    expect(screen.queryByRole("progressbar")).toBeNull();

    const open = screen.getByText("70%");
    expect(open.className).toBe("provider-meter-value");
    const openRow = open.closest(".provider-meter-row")!;
    expect(openRow.getAttribute("title")).toContain("70% of the limit left");
    // The reset is written out by the reader's clock, not as the server's ISO.
    const when = new Date("2026-11-21T15:00:00.000Z").toLocaleString("en-US", {
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    });
    expect(openRow.getAttribute("title")).toContain(when);
    expect(openRow.getAttribute("title")).not.toContain("2026-11-21T15:00:00.000Z");

    const limited = screen.getByText("0%");
    expect(limited.className).toBe("provider-meter-value spent");
    expect(limited.closest(".provider-meter-row")!.getAttribute("title")).toContain("The limit is used up");
    // A window has no ⓘ: its words are in the title, as the folder's index is read.
    expect(screen.queryByRole("button", { name: "More info" })).toBeNull();
  });

  test("another provider's own question is asked when the model's provider changes", async () => {
    const view = panel({ providerId: "ds" });
    await settle();
    expect(asked).toEqual(["ds"]);

    answer = allowance();
    view.rerenderPanel(false, "go");
    await settle();
    expect(asked).toEqual(["ds", "go"]);
    openPanel();
    expect(screen.getByText("70%")).toBeTruthy();
  });

  test("a failed read says so beside the name, not as a number", async () => {
    answer = new Error("403 Forbidden");
    panel();
    await settle();
    openPanel();
    const row = screen.getByTitle("Provider limit: 403 Forbidden");
    expect(row.textContent).toContain("—");
    expect(row.textContent).toContain("Provider limit");
    // The reason is reachable from the keyboard: an ⓘ beside the name carries it.
    expect(screen.getByRole("button", { name: "More info" })).toBeTruthy();
  });

  test("re-reads the meter every time the panel opens, even mid-turn, and not on close", async () => {
    const view = panel();
    await settle();
    expect(asked).toEqual(["go"]); // mount

    // Opening asks again although neither provider nor turn changed.
    openPanel();
    await settle();
    expect(asked).toEqual(["go", "go"]);

    // Closing the panel does not ask.
    fireEvent.click(screen.getByTitle("Model and thinking"));
    answer = balance("95.00");
    await settle();
    expect(asked).toEqual(["go", "go"]);
    expect(screen.queryByText("¥95.00")).toBeNull();

    // Reopening brings the window's new figures, and opening mid-turn asks too.
    openPanel();
    await waitFor(() => expect(screen.getByText("¥95.00")).toBeTruthy());
    fireEvent.click(screen.getByTitle("Model and thinking"));
    view.rerenderPanel(true);
    answer = balance("90.00");
    openPanel();
    await waitFor(() => expect(screen.getByText("¥90.00")).toBeTruthy());
    expect(asked).toEqual(["go", "go", "go", "go"]);
  });

  test("switching the provider mid-turn never leaves the old provider's quota or error on screen", async () => {
    answer = allowance();
    const view = panel();
    await settle();
    openPanel();
    await settle();
    expect(screen.getByRole("group", { name: "Quota remaining" })).toBeTruthy();
    const reads = asked.length;

    // Mid-turn nothing new is read — and Go's windows are gone for DeepSeek at once.
    view.rerenderPanel(true, "ds");
    expect(asked).toHaveLength(reads);
    expect(screen.queryByRole("group", { name: "Quota remaining" })).toBeNull();

    // An error read for one provider is hidden the moment another provider is chosen.
    answer = new Error("403 Forbidden");
    view.rerenderPanel(false, "ds");
    await waitFor(() => expect(screen.getByTitle("Provider limit: 403 Forbidden")).toBeTruthy());
    view.rerenderPanel(true, "go");
    expect(screen.queryByTitle("Provider limit: 403 Forbidden")).toBeNull();
    expect(asked).toHaveLength(reads + 1);
  });

  test("a read already under way still lands when a turn starts before it answers", async () => {
    const view = panel();
    await settle();
    openPanel();
    await settle();

    let release!: (m: Meter) => void;
    hold = () =>
      new Promise<Meter>((resolve) => {
        release = resolve;
      });
    view.rerenderPanel(false, "ds");
    const dsReads = () => asked.filter((id) => id === "ds").length;
    expect(dsReads()).toBe(1);

    // The turn starts before the provider's answer arrives; the read is not aborted.
    view.rerenderPanel(true, "ds");
    expect(dsReads()).toBe(1);
    act(() => release(balance("77.00")));
    await waitFor(() => expect(screen.getByText("¥77.00")).toBeTruthy());

    // The turn end still brings a fresh read of its own.
    hold = null;
    answer = balance("76.00");
    view.rerenderPanel(false, "ds");
    await waitFor(() => expect(screen.getByText("¥76.00")).toBeTruthy());
    expect(dsReads()).toBe(2);
  });

  test("nothing is read without a provider", async () => {
    panel({ providerId: null });
    await settle();
    openPanel();
    expect(asked).toEqual([]);
  });

  test("with no meter and no index row there is no stray divider above the model", async () => {
    answer = null;
    const { container } = panel({ status: false });
    await settle();
    openPanel();
    expect(container.querySelector(".composer-settings-line")).toBeNull();
  });
});

describe("the meter's words", () => {
  test("Go's three windows come in order, as the share left of the server's used percent", () => {
    const now = new Date("2026-11-21T12:00:00.000Z").getTime();
    const rows = allowanceRows(allowance() as Extract<Meter, { kind: "allowance" }>, now);
    expect(rows.map((r) => r.key)).toEqual(["rolling", "weekly", "monthly"]);
    expect(rows.map((r) => r.label)).toEqual(["5 hours", "Week", "Month"]);
    expect(rows.map((r) => r.value)).toEqual(["70%", "0%", "88%"]);
    expect(rows.map((r) => r.resetIn)).toEqual(["3h 0m", "1d 12h", "9d 12h"]);
    expect(rows.map((r) => r.spent)).toEqual([false, true, false]);
    expect(rows[0]!.title).toContain("70% of the limit left");
    expect(rows[1]!.title).toContain("The limit is used up");
    expect(rows[2]!.title).not.toContain("The limit is used up");
    // A server that says more than 100% used does not draw a negative share.
    const over = allowanceRows({ ...allowance(), rolling: { percent: 120, resetsAt: "2026-11-21T15:00:00.000Z", rateLimited: true } } as Extract<Meter, { kind: "allowance" }>);
    expect(over[0]!.value).toBe("0%");
  });

  test("the countdown to a reset picks minutes, hours or days, clamps the past and skips a non-date", () => {
    const now = new Date("2026-11-21T12:00:00.000Z").getTime();
    expect(resetInText("2026-11-21T12:45:00.000Z", now)).toBe("45 min");
    // A partial minute rounds up, so a reset in 1m12s does not read as 1m.
    expect(resetInText("2026-11-21T12:01:12.000Z", now)).toBe("2 min");
    expect(resetInText("2026-11-21T15:12:00.000Z", now)).toBe("3h 12m");
    expect(resetInText("2026-11-23T05:00:00.000Z", now)).toBe("1d 17h");
    expect(resetInText("2026-11-21T11:00:00.000Z", now)).toBe("0 min");
    expect(resetInText("soon", now)).toBe("");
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

    // A currency with nothing on it is left out of the row and kept in its title;
    // two currencies held are both written, in the answer's order.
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
    const both: Meter = {
      kind: "balance",
      available: true,
      amounts: [
        { currency: "USD", total: "2.50", granted: "0.00", toppedUp: "2.50" },
        { currency: "CNY", total: "37.70", granted: "0.00", toppedUp: "37.70" },
      ],
    };
    expect(balanceText(both)).toBe("$2.50 · ¥37.70");

    // No currency at all is nothing to write — the row draws its dash.
    expect(balanceText({ kind: "balance", available: false, amounts: [] })).toBe("");
  });
});

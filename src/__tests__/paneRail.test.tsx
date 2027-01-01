import { describe, expect, test } from "bun:test";
import { fireEvent, render, screen } from "@testing-library/react";
import type { ComponentProps } from "react";
import { PaneRail } from "../components/window/PaneRail";

/** The rail as the Agent window draws it: every button wired, none open. */
const rail = (over: Partial<ComponentProps<typeof PaneRail>> = {}) =>
  render(
    <PaneRail
      ideLayout={false}
      onToggleIde={() => {}}
      terminalOpen={false}
      onToggleTerminal={() => {}}
      overviewOpen={false}
      onToggleOverview={() => {}}
      onOpenPanel={() => {}}
      {...over}
    />,
  );

describe("the pane rail", () => {
  test("the … menu opens a side panel by name", () => {
    const opened: string[] = [];
    rail({ onOpenPanel: (tab) => opened.push(tab) });
    fireEvent.click(screen.getByTitle("More"));
    expect(screen.getByRole("menuitem", { name: "Changes" })).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitem", { name: "Overview" }));

    expect(opened).toEqual(["overview"]);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  /// One under another at the window's right edge: Overview, Terminal and the
  /// IDE layout, with the menu last.
  test("its buttons stand in this order: Overview, Terminal, IDE layout, the menu", () => {
    rail();
    const titles = [...document.querySelectorAll(".pane-rail > *")].map((el) => el.getAttribute("title") ?? el.querySelector("button")?.getAttribute("title"));
    expect(titles[0]).toMatch(/^Show overview/);
    expect(titles[1]).toMatch(/^Show terminal/);
    expect(titles[2]).toMatch(/^IDE layout/);
    expect(titles[3]).toBe("More");
  });

  test("Terminal has its own button, and leaves the … menu", () => {
    let toggled = 0;
    rail({ terminalOpen: true, onToggleTerminal: () => toggled++ });
    const button = screen.getByTitle(/^Hide terminal/);
    expect(button.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(button);
    expect(toggled).toBe(1);

    fireEvent.click(screen.getByTitle("More"));
    expect(screen.queryByRole("menuitem", { name: "Terminal" })).toBeNull();
  });

  test("Overview has its own button, and stays in the … menu", () => {
    let toggled = 0;
    rail({ overviewOpen: true, onToggleOverview: () => toggled++ });
    const button = screen.getByTitle(/^Hide overview/);
    expect(button.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(button);
    expect(toggled).toBe(1);

    fireEvent.click(screen.getByTitle("More"));
    expect(screen.getByRole("menuitem", { name: "Overview" })).toBeTruthy();
  });

  /// A chat before its first message: the button is dimmed, its hint says when
  /// the pane comes, and the row in the … menu says the same.
  test("Overview is dimmed on a new chat, with a hint of when it comes", () => {
    let toggled = 0;
    rail({ overviewDisabled: true, onToggleOverview: () => toggled++ });
    const button = screen.getByTitle(/first message/i) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    expect(toggled).toBe(0);

    fireEvent.click(screen.getByTitle("More"));
    const row = screen.getByRole("menuitem", { name: /Overview/ }) as HTMLButtonElement;
    expect(row.disabled).toBe(true);
    expect(row.textContent).toContain("first message");
  });

  test("the … menu offers the export, and closes once it is picked", () => {
    let exported = 0;
    rail({ onExport: () => exported++ });
    expect(screen.queryByRole("menu")).toBeNull();

    fireEvent.click(screen.getByTitle("More"));
    fireEvent.click(screen.getByRole("menuitem", { name: /Export as Markdown/ }));

    expect(exported).toBe(1);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  test("the … menu closes on Escape", () => {
    rail({ onExport: () => {} });
    fireEvent.click(screen.getByTitle("More"));
    fireEvent.keyDown(document, { code: "Escape", key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
  });
});

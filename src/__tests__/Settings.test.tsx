import { describe, expect, test } from "bun:test";
import { render, screen, fireEvent, within } from "@testing-library/react";
import { Settings } from "../components/settings/Settings";
import type { AgentPrompt } from "../lib/settings/settings";
import type { SkillsView } from "../lib/config/skills";
import { DEFAULT_ALERTS, type AlertPrefs } from "../lib/window/attention";

// The dialog's own rules: one section at a time, and the request log — which
// writes whole conversations to disk — stays off until someone turns it on.

const SOURCES: SkillsView["sources"] = [
  { id: "project", path: "/repo", enabled: true },
  { id: "app", path: "/Users/me/.kibo/skills", enabled: true },
  { id: "agents", path: "/Users/me/.agents/skills", enabled: false },
  { id: "claude", path: "/Users/me/.claude/skills", enabled: true },
];

const dialog = (debugLogging = false, skills: SkillsView["skills"] = [], agentPrompt: AgentPrompt = "variant-1", error: string | null = null) => {
  const logging: boolean[] = [];
  const languages: string[] = [];
  const prompts: string[] = [];
  const limits: { rounds: number; budget: number; parallel: number }[] = [];
  const sizes: string[] = [];
  const modes: string[] = [];
  const palettes: string[] = [];
  const wraps: boolean[] = [];
  const alerts: AlertPrefs[] = [];
  const updatesAuto: boolean[] = [];
  const sources: [string, boolean][] = [];
  let logOpened = 0;
  render(
    <Settings
      skills={{
        view: { dir: "/Users/me/.kibo/skills", skills, sources: SOURCES },
        error: null,
        onToggle: (id, on) => sources.push([id, on]),
      }}
      provider={{
        settings: { providers: [], activeProviderId: null, debugLogging, agentPrompt, replyLanguage: "auto" },
        busy: false,
        error,
        onSave: () => {},
        onRemove: () => {},
        onSelect: () => {},
      }}
      debugLogging={debugLogging}
      onDebugLogging={(enabled) => logging.push(enabled)}
      onAgentPrompt={(prompt) => prompts.push(prompt)}
      replyLanguage="auto"
      onReplyLanguage={(language) => languages.push(language)}
      turnLimits={{ rounds: 60, budget: 250, parallel: 3 }}
      onTurnLimits={(next) => limits.push(next)}
      theme={{ mode: "system", light: "linen", dark: "basalt" }}
      onThemeMode={(mode) => modes.push(mode)}
      onThemePalette={(theme) => palettes.push(theme)}
      fontSize="large"
      onFontSize={(size) => sizes.push(size)}
      wrapLines
      onWrapLines={(wrap) => wraps.push(wrap)}
      alerts={DEFAULT_ALERTS}
      onAlerts={(next) => alerts.push(next)}
      updates={{ auto: true, onAuto: (on) => updatesAuto.push(on) }}
      onOpenLog={() => logOpened++}
      policy={{ provider: null, debugLogging, mcpServers: [], hooks: [] }}
    />,
  );
  return { prompts, limits, logging, languages, sizes, wraps, alerts, sources, modes, palettes, updatesAuto, logOpened: () => logOpened };
};

describe("the settings dialog", () => {
  test("an error from saving is shown whichever section is open", () => {
    dialog(false, [], "variant-1", "the settings file is read-only");
    expect(screen.getByRole("alert").textContent).toBe("the settings file is read-only");
    fireEvent.click(screen.getByText("Agent"));
    expect(screen.getByRole("alert").textContent).toBe("the settings file is read-only");
  });

  test("Agent settings default to the first of two variants", () => {
    const { prompts } = dialog();
    fireEvent.click(screen.getByText("Agent"));
    const group = within(screen.getByRole("radiogroup", { name: "System prompt" }));
    expect(group.getAllByRole("radio").map((b) => b.textContent)).toEqual(["Variant 1", "Variant 2"]);
    const selected = group.getByRole("radio", { name: "Variant 1" });
    expect(selected.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(selected);
    fireEvent.click(group.getByRole("radio", { name: "Variant 2" }));
    expect(prompts).toEqual(["variant-2"]);
  });

  test("reopening Agent settings shows the saved prompt and allows returning to the first variant", () => {
    const { prompts } = dialog(false, [], "variant-2");
    fireEvent.click(screen.getByText("Agent"));
    const group = within(screen.getByRole("radiogroup", { name: "System prompt" }));
    expect(group.getByRole("radio", { checked: true }).textContent).toBe("Variant 2");
    fireEvent.click(group.getByRole("radio", { name: "Variant 1" }));
    expect(prompts).toEqual(["variant-1"]);
  });

  test("a turn limit is saved as its field is left, and a zero goes back to the saved value", () => {
    const { limits } = dialog();
    fireEvent.click(screen.getByText("Agent"));
    const rounds = screen.getByLabelText("Rounds per turn") as HTMLInputElement;

    fireEvent.change(rounds, { target: { value: "0" } });
    fireEvent.blur(rounds);
    expect(limits).toEqual([]);
    expect(rounds.value).toBe("60");

    fireEvent.change(rounds, { target: { value: "200" } });
    fireEvent.blur(rounds);
    expect(limits).toEqual([{ rounds: 200, budget: 250, parallel: 3 }]);
  });

  test("the parallel-turns limit is its own field and is saved the same way", () => {
    const { limits } = dialog();
    fireEvent.click(screen.getByText("Agent"));
    const parallel = screen.getByLabelText("Parallel turns") as HTMLInputElement;

    fireEvent.change(parallel, { target: { value: "5" } });
    fireEvent.blur(parallel);
    expect(limits).toEqual([{ rounds: 60, budget: 250, parallel: 5 }]);
  });

  test("opens on the model provider, one section at a time", () => {
    dialog();
    expect(screen.getByText("Model provider")).toBeDefined();
    expect(screen.queryByRole("radiogroup", { name: "Theme" })).toBeNull();

    fireEvent.click(screen.getByText("Appearance"));
    expect(screen.getByRole("radiogroup", { name: "Theme" })).toBeDefined();
    expect(screen.queryByText("Model provider")).toBeNull();
  });

  /// Auto leaves /review in English, and the hint says so: that is the case
  /// the setting exists for.
  test("the reply language has its own section, and Auto says it is the window's own", () => {
    const { languages } = dialog();
    fireEvent.click(screen.getByText("Language"));
    const group = screen.getByRole("radiogroup", { name: "Reply language" });
    expect(within(group).getByRole("radio", { name: "Auto" }).getAttribute("aria-checked")).toBe("true");
    // Auto is the interface's own language now, and it is always said: the
    // label's tip says so, because `auto` used to mean "say nothing".
    fireEvent.click(group.closest(".modal-field")?.querySelector(".info-tip-btn") as HTMLElement);
    expect(screen.getByText(/said to the model on every turn/)).toBeDefined();
    fireEvent.click(within(group).getByRole("radio", { name: "Русский" }));
    expect(languages).toEqual(["russian"]);
  });

  test("a theme is a mode, and a palette for each side, each card drawn in its own", () => {
    const { modes, palettes } = dialog();
    fireEvent.click(screen.getByText("Appearance"));

    // "Dark" is a mode and a palette too: each is asked for in its own group.
    fireEvent.click(within(screen.getByRole("radiogroup", { name: "Theme" })).getByRole("radio", { name: "Dark" }));
    expect(modes).toEqual(["dark"]);

    // One card per palette, drawn in it; the picked one on each side is checked.
    const chalk = screen.getByRole("radio", { name: "Chalk" });
    expect((chalk.querySelector(".theme-preview") as HTMLElement).dataset.theme).toBe("chalk");
    expect(screen.getByRole("radio", { name: "Basalt" }).getAttribute("aria-checked")).toBe("true");
    expect(chalk.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(chalk);
    expect(palettes).toEqual(["chalk"]);
    fireEvent.click(screen.getByRole("radio", { name: "Moss" }));
    expect(palettes).toEqual(["chalk", "moss"]);
  });

  test("Skills lists the folders skills come from, in the order a name is looked up, each with a switch", () => {
    const { sources } = dialog();
    fireEvent.click(screen.getByText("Skills"));
    const titles = ["The repository's", "Kibo's", "Codex and other agents'", "Claude Code's"].map((t) => screen.getByText(t));
    for (let i = 1; i < titles.length; i++) {
      expect(titles[i - 1].compareDocumentPosition(titles[i]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    expect(screen.getByText("/Users/me/.agents/skills")).toBeDefined();
    expect(screen.getByText("3 of 4 folders read")).toBeDefined();

    fireEvent.click(screen.getAllByRole("button", { pressed: false })[0]);
    fireEvent.click(screen.getAllByRole("button", { pressed: true })[0]);
    expect(sources).toEqual([["agents", true], ["project", false]]);

    // What the folders mean is a tip, not a paragraph under the list.
    expect(screen.queryByText(/A folder switched off is not read at all/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "More info" }));
    expect(screen.getByRole("tooltip").textContent).toContain("A folder switched off is not read at all");
  });

  test("a folder opens to the skills it gave; one switched off says it is not read", () => {
    const skill = { enabled: true, error: null, shadowedBy: null };
    dialog(false, [
      { ...skill, name: "deploy", description: "Ships it", source: "project", path: "/repo/.claude/skills/deploy" },
      { ...skill, name: "pdf", description: "Reads PDFs", source: "user", path: "/Users/me/.claude/skills/pdf" },
    ]);
    fireEvent.click(screen.getByText("Skills"));
    expect(screen.queryByText("pdf")).toBeNull();

    fireEvent.click(screen.getByText("Claude Code's"));
    expect(screen.getByText("pdf")).toBeDefined();
    expect(screen.getByText("Reads PDFs")).toBeDefined();
    expect(screen.queryByText("deploy")).toBeNull();

    fireEvent.click(screen.getByText("Kibo's"));
    expect(screen.getByText("No skills here.")).toBeDefined();
    fireEvent.click(screen.getByText("Codex and other agents'"));
    expect(screen.getByText("Switched off — not read.")).toBeDefined();
  });

  test("the font size is picked under Appearance", () => {
    const { sizes } = dialog();
    fireEvent.click(screen.getByText("Appearance"));

    expect(screen.getByRole("radio", { name: "Large" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("radio", { name: "Small" }));
    expect(sizes).toEqual(["small"]);
  });

  test("the file viewer's long lines are picked under Appearance", () => {
    const { wraps } = dialog();
    fireEvent.click(screen.getByText("Appearance"));
    const group = screen.getByRole("radiogroup", { name: "Long lines in the file viewer" });
    expect(group.querySelector('[aria-checked="true"]')?.textContent).toBe("Wrap");
    fireEvent.click(screen.getByRole("radio", { name: "Scroll sideways" }));
    expect(wraps).toEqual([false]);
  });

  test("under Notifications each moment's sound and notification have a switch of their own", () => {
    const { alerts } = dialog();
    fireEvent.click(screen.getByText("Notifications"));
    expect(screen.getAllByRole("switch").every((s) => s.getAttribute("aria-checked") === "true")).toBe(true);
    // A card has no sound to switch: in Ask one comes with every step that writes.
    expect(screen.queryByRole("switch", { name: "Waiting for approval: Sound" })).toBeNull();

    fireEvent.click(screen.getByRole("switch", { name: "Finished: Sound" }));
    fireEvent.click(screen.getByRole("switch", { name: "Failed: Sound" }));
    fireEvent.click(screen.getByRole("switch", { name: "Waiting for approval: Notification" }));
    expect(alerts).toEqual([
      { ...DEFAULT_ALERTS, sound: { done: false, failed: true } },
      { ...DEFAULT_ALERTS, sound: { done: true, failed: false } },
      { ...DEFAULT_ALERTS, notify: { done: true, failed: true, approval: false } },
    ]);
  });

  test("the notes of Notifications and Updates sit behind their info icons, not under the table", () => {
    dialog();
    fireEvent.click(screen.getByText("Notifications"));
    expect(screen.queryByText(/A card has no sound/)).toBeNull();
    expect(screen.queryByText(/GitHub is asked once every six hours/)).toBeNull();
    const tips = screen.getAllByRole("button", { name: "More info" });
    expect(tips.length).toBe(2);
    fireEvent.click(tips[0]);
    expect(screen.getByRole("tooltip").textContent).toContain("A card has no sound");
    fireEvent.click(tips[0]);
    fireEvent.click(tips[1]);
    expect(screen.getByRole("tooltip").textContent).toContain("GitHub is asked once every six hours");
  });

  test("under Notifications the update check has a heading of its own and its name beside the switch", () => {
    const { updatesAuto } = dialog();
    fireEvent.click(screen.getByText("Notifications"));
    expect(screen.getByRole("heading", { name: "Updates" })).toBeTruthy();
    const check = screen.getByRole("switch", { name: "Check for updates automatically" });
    expect(check.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(check);
    expect(updatesAuto).toEqual([false]);
  });

  test("Bitbucket servers have a section of their own, with the form to add one", () => {
    dialog();
    fireEvent.click(screen.getByRole("button", { name: "Bitbucket" }));
    const servers = within(screen.getByRole("region", { name: "Bitbucket servers" }));
    expect(servers.getByRole("heading", { name: "Bitbucket servers" })).toBeTruthy();
    fireEvent.click(servers.getByText("Add server"));
    expect(screen.getByRole("dialog", { name: "Connect Bitbucket" })).toBeTruthy();
  });

  test("the request log is off unless it was turned on", () => {
    const { logging } = dialog();
    fireEvent.click(screen.getByText("Privacy"));

    expect(screen.getByRole("radio", { name: "Off" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("radio", { name: "On" }));
    expect(logging).toEqual([true]);
  });

  test("privacy leads to the tool log", () => {
    const { logOpened } = dialog();
    fireEvent.click(screen.getByText("Privacy"));
    fireEvent.click(screen.getByText("Open the log"));
    expect(logOpened()).toBe(1);
  });
});

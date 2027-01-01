import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import type { RuleListItem, SkillListItem, SkillsView } from "../lib/config/skills";

// The skills folder and a repository's AGENTS.md are edited outside the app,
// so each tab re-reads them; a switch is shown at once and then settled by
// what the backend saved.

let disk: SkillsView = { dir: "/home/.kibo/skills", skills: [] };
let calls: string[] = [];
let failToggle = false;
// Holds a switch's save until the test lets it go, to see what is shown meanwhile.
let holdToggle: Promise<void> | null = null;
let ruleFiles: RuleListItem[] = [];

mock.module("@tauri-apps/api/core", () => ({
  invoke: (command: string, args?: { name: string; enabled: boolean }) => {
    calls.push(command);
    if (command === "skills_list") return Promise.resolve(structuredClone(disk));
    if (command === "rules_list") return Promise.resolve(structuredClone(ruleFiles));
    if (command === "skill_read") return Promise.resolve("Run the checks.\nShip on Friday.");
    if (command === "workspace_list") return Promise.resolve({ entries: [], more: 0 });
    if (command === "rules_set_enabled") {
      const { path, enabled } = args as unknown as { path: string; enabled: boolean };
      ruleFiles = ruleFiles.map((r) => (r.path === path ? { ...r, enabled } : r));
      return Promise.resolve();
    }
    if (command === "skills_set_source_enabled") {
      const { id, enabled } = args as unknown as { id: string; enabled: boolean };
      disk.sources = disk.sources.map((s) => (s.id === id ? { ...s, enabled } : s));
      return Promise.resolve();
    }
    if (command === "skills_set_enabled") {
      if (failToggle) return Promise.reject("settings.json is not valid");
      if (holdToggle) return holdToggle;
      disk.skills = disk.skills.map((s) => (s.name === args!.name ? { ...s, enabled: args!.enabled } : s));
      return Promise.resolve();
    }
    return Promise.resolve(null);
  },
  transformCallback: (callback: unknown) => callback,
}));

// The panes' hooks subscribe to the backend's signals (processes, agents);
// nothing emits here, and the subscription must not reach the real event
// plugin — its unlisten would fail on the mocked core at cleanup.
mock.module("@tauri-apps/api/event", () => ({
  listen: async () => () => {},
}));

(window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
afterAll(() => {
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});

const { useSkills } = await import("../hooks/config/useSkills");
const { useRules } = await import("../hooks/config/useRules");
const { RulesList, SkillsList, folderOf } = await import("../components/panes");
const { RuleSheet } = await import("../components/config/RuleSheet");
const { SkillSheet } = await import("../components/config/SkillSheet");
const { AsidePanel } = await import("../components/window/AsidePanel");
const { ContextDetails } = await import("../components/chat/ContextMeter");
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));

const skill = (name: string, enabled = true, extra: Partial<SkillListItem> = {}): SkillListItem => ({
  name,
  description: `${name} does a thing`,
  enabled,
  error: null,
  source: "user",
  path: `/home/.kibo/skills/${name}`,
  shadowedBy: null,
  ...extra,
});
const theirs = (name: string, extra: Partial<SkillListItem> = {}) =>
  skill(name, true, { source: "project", path: `/repo/.claude/skills/${name}`, ...extra });

beforeEach(() => {
  disk = { dir: "/home/.kibo/skills", skills: [skill("release"), skill("review")], sources: [] };
  calls = [];
  failToggle = false;
  holdToggle = null;
  ruleFiles = [rule("AGENTS.md")];
});

function rule(name: string, extra: Partial<RuleListItem> = {}): RuleListItem {
  return { name, path: `/repo/${name}`, enabled: true, content: "Run the tests.\nUse bun.", truncated: false, error: null, ...extra };
}

describe("useSkills", () => {
  test("reads again when another folder is opened", async () => {
    const { rerender } = renderHook(({ folder }) => useSkills(true, folder), { initialProps: { folder: "/one" } });
    await settle();
    rerender({ folder: "/two" });
    await settle();
    expect(calls).toEqual(["skills_list", "skills_list"]);
  });

  test("reads the folder each time the tab opens, and not while it is hidden", async () => {
    const { result, rerender } = renderHook(({ visible }) => useSkills(visible), {
      initialProps: { visible: false },
    });
    await settle();
    expect(calls).toEqual([]);

    rerender({ visible: true });
    await settle();
    expect(result.current.view?.skills.map((s) => s.name)).toEqual(["release", "review"]);

    disk.skills.push(skill("added"));
    rerender({ visible: false });
    rerender({ visible: true });
    await settle();
    expect(result.current.view?.skills).toHaveLength(3);
  });

  test("a switch is saved and the list re-read", async () => {
    const { result } = renderHook(() => useSkills(true));
    await settle();

    await act(() => result.current.setEnabled("release", false));

    expect(calls).toEqual(["skills_list", "skills_set_enabled", "skills_list"]);
    expect(result.current.view?.skills[0].enabled).toBe(false);
  });

  test("a switch flips every row of its name at once: it is by name", async () => {
    disk = { dir: "/d", skills: [theirs("release"), skill("release"), skill("review")], sources: [] };
    let release = () => {};
    holdToggle = new Promise((resolve) => (release = resolve));
    const { result } = renderHook(() => useSkills(true));
    await settle();

    let saving: Promise<void> = Promise.resolve();
    act(() => {
      saving = result.current.setEnabled("release", false);
    });
    expect(result.current.view?.skills.map((s) => s.enabled)).toEqual([false, false, true]);
    release();
    await act(() => saving);
  });

  test("a folder switched off is saved and the list read again", async () => {
    disk.sources = [{ id: "agents", path: "/home/.agents/skills", enabled: true }];
    const { result } = renderHook(() => useSkills(true));
    await settle();

    await act(() => result.current.setSourceEnabled("agents", false));

    expect(calls).toEqual(["skills_list", "skills_set_source_enabled", "skills_list"]);
    expect(result.current.view?.sources[0].enabled).toBe(false);
  });

  test("a switch that fails says why and shows what is really saved", async () => {
    failToggle = true;
    const { result } = renderHook(() => useSkills(true));
    await settle();

    await act(() => result.current.setEnabled("release", false));

    expect(result.current.error).toContain("settings.json is not valid");
    expect(result.current.view?.skills[0].enabled).toBe(true);
  });

  test("a refusal stays with the folder it was made in", async () => {
    let refuse = (_: string) => {};
    holdToggle = new Promise<void>((_, reject) => (refuse = reject));
    const { result, rerender } = renderHook(({ folder }) => useSkills(true, folder), { initialProps: { folder: "/one" } });
    await settle();

    // The switch is left in flight across the folder change, not inside one act.
    let switching: Promise<void> = Promise.resolve();
    act(() => void (switching = result.current.setEnabled("release", false)));
    rerender({ folder: "/two" });
    await settle();
    await act(async () => {
      refuse("settings.json is not valid");
      await switching;
    });
    expect(result.current.error).toBeNull();

    failToggle = true;
    await act(() => result.current.setEnabled("release", false));
    expect(result.current.error).toContain("settings.json is not valid");
    rerender({ folder: "/one" });
    await settle();
    expect(result.current.error).toBeNull();
  });
});

describe("the side panel", () => {
  const ctx = (active: boolean) => ({
    active,
    workspace: "/repo",
    onNotify: () => {},
    commitDraft: { message: "", onMessage: () => {} },
    processFocus: null,
    onFocusTaken: () => {},
    chatId: null,
    chatBlocks: [],
    mcp: {
      view: null,
      error: null,
      onToggle: () => {},
      onOpen: () => {},
      onAdd: () => {},
      onEditServer: () => {},
      onRemoveServer: () => {},
      onEditFile: () => {},
    },
    hooks: { view: null, error: null, onAdd: () => {}, onEditHook: () => {}, onRemoveHook: () => {}, onEditFile: () => {} },
    plan: { plan: null, checklist: [], onEdit: () => {}, locked: false },
    overview: {
      branch: null,
      changes: null,
      context: null,
      usage: null,
      running: false,
      onCompact: () => {},
      onOpenProcess: () => {},
      onOpenProcesses: () => {},
      onOpenAgent: () => {},
      onOpenPanel: () => {},
    },
  });

  test("a pane reads its own data, and only while the panel is on screen", async () => {
    const { rerender } = render(<AsidePanel tab="skills" dock="right" ctx={ctx(false)} onClose={() => {}} />);
    await settle();
    expect(calls).toEqual([]);

    rerender(<AsidePanel tab="skills" dock="right" ctx={ctx(true)} onClose={() => {}} />);
    await settle();
    expect(calls).toEqual(["skills_list"]);
    expect(screen.getByText("release")).toBeTruthy();
  });

  test("switching IDE sidebar panes keeps the heading hidden and updates the accessible name", () => {
    const panel = (tab: "files" | "rules" | "skills", ide = true) =>
      <AsidePanel tab={tab} dock="right" ctx={{ ...ctx(false), ide }} onClose={() => {}} />;
    const { container, rerender } = render(panel("files"));
    expect(screen.getByRole("tablist")).toBeTruthy();
    for (const [tab, name] of [["files", "Files"], ["rules", "Rules"], ["skills", "Skills"]] as const) {
      rerender(panel(tab));
      expect(container.querySelector(".aside-head")).toBeNull();
      expect(screen.getByRole("complementary", { name })).toBeTruthy();
    }
    rerender(panel("skills", false));
    expect(screen.getByTitle("Close panel")).toBeTruthy();
  });

  test("either dock closes from its own heading", () => {
    let closed = 0;
    const { rerender } = render(<AsidePanel tab="files" dock="right" ctx={ctx(true)} onClose={() => closed++} />);
    fireEvent.click(screen.getByTitle("Close panel"));
    rerender(<AsidePanel tab="files" dock="bottom" ctx={ctx(true)} onClose={() => closed++} />);
    fireEvent.click(screen.getByTitle("Close panel"));
    expect(closed).toBe(2);
  });

  // Overview and Terminal have their own buttons in the chat header, which name them and close them.
  test("a pane with its own header button has no heading of its own", () => {
    render(<AsidePanel tab="overview" dock="right" ctx={ctx(true)} onClose={() => {}} />);
    expect(screen.queryByTitle("Close panel")).toBeNull();
    expect(screen.getByText("Connectors")).toBeTruthy();
  });

  // The window moves the dock when asked, so each step here is a rerender on the tab it asked for.
  test("a pane Overview led to goes back to it instead of closing, and only then", async () => {
    const opened: string[] = [];
    let closed = 0;
    const base = ctx(true);
    const panes = {
      ...base,
      overview: {
        ...base.overview,
        context: { instructions: 10, skills: 1, tools: 8, mcp: 0, conversation: 0, total: 19, limit: 350 },
        onOpenPanel: (next: string) => opened.push(next),
      },
    } as unknown as ReturnType<typeof ctx>;
    const panel = (tab: "overview" | "rules" | "files") => <AsidePanel tab={tab} dock="right" ctx={panes} onClose={() => closed++} />;

    const { rerender } = render(panel("overview"));
    await settle();
    // The context card stands folded: its parts show once its heading is pressed.
    fireEvent.click(screen.getByRole("button", { name: /Context window/ }));
    fireEvent.click(screen.getByRole("button", { name: "Instructions and rules" }));
    expect(opened).toEqual(["rules"]);

    rerender(panel("rules"));
    await settle();
    expect(screen.queryByTitle("Close panel")).toBeNull();
    fireEvent.click(screen.getByTitle("Back to Overview"));
    expect(opened).toEqual(["rules", "overview"]);
    expect(closed).toBe(0);

    rerender(panel("overview"));
    await settle();
    rerender(panel("rules"));
    await settle();
    expect(screen.queryByTitle("Back to Overview")).toBeNull();
    expect(screen.getByTitle("Close panel")).toBeTruthy();
  });

  test("leaving a pane for another forgets that Overview led to it", async () => {
    const base = ctx(true);
    const panes = {
      ...base,
      overview: { ...base.overview, context: { instructions: 1, skills: 0, tools: 0, mcp: 0, conversation: 0, total: 1, limit: 10 } },
    } as unknown as ReturnType<typeof ctx>;
    const panel = (tab: "overview" | "rules" | "files") => <AsidePanel tab={tab} dock="right" ctx={panes} onClose={() => {}} />;

    const { rerender } = render(panel("overview"));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: /Context window/ }));
    fireEvent.click(screen.getByRole("button", { name: "Instructions and rules" }));
    rerender(panel("rules"));
    await settle();
    rerender(panel("files"));
    rerender(panel("rules"));
    await settle();
    expect(screen.getByTitle("Close panel")).toBeTruthy();
  });

  const usage = { instructions: 1, skills: 0, tools: 0, mcp: 0, conversation: 0, total: 1, limit: 10 };

  // The ring's panel shows the same rows, with nowhere to lead.
  test("a part's row is a link only where something opens it", () => {
    render(<ContextDetails context={usage} />);
    expect(screen.getByText("Instructions and rules")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Instructions and rules" })).toBeNull();
  });

  test("each part with a pane leads to its own, and the others lead nowhere", () => {
    const opened: string[] = [];
    render(<ContextDetails context={usage} onOpenPane={(pane) => opened.push(pane)} />);
    for (const name of ["Instructions and rules", "Skills", "MCP servers"]) fireEvent.click(screen.getByRole("button", { name }));
    expect(opened).toEqual(["rules", "skills", "mcp"]);
    expect(screen.queryByRole("button", { name: "Built-in tools" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Conversation" })).toBeNull();
  });
});

describe("the skills tab", () => {
  const panel = (view: SkillsView | null, onSkillToggle = (_: string, __: boolean) => {}) =>
    render(
      <SkillsList view={view} error={null} onToggle={onSkillToggle} />,
    );

  test("lists the skills with their switches and counts the ones on", () => {
    const toggled: [string, boolean][] = [];
    panel({ dir: "/d", skills: [skill("release"), skill("review", false)] }, (name, on) => toggled.push([name, on]));

    expect(screen.getByText("1/2")).toBeTruthy();
    const switches = screen.getAllByRole("button", { pressed: true });
    expect(switches).toHaveLength(1);
    fireEvent.click(switches[0]);
    expect(toggled).toEqual([["release", false]]);
  });

  test("the ones switched off come after the ones on, and are drawn grey", () => {
    const { container } = panel({ dir: "/d", skills: [skill("alpha", false), skill("beta"), skill("gamma", false), skill("delta")] });
    const rows = [...container.querySelectorAll(".item")];
    expect(rows.map((r) => r.querySelector(".item-title")?.textContent)).toEqual(["beta", "delta", "alpha", "gamma"]);
    expect(rows.map((r) => r.classList.contains("dim"))).toEqual([false, false, true, true]);
  });

  test("a broken skill shows its reason and has no switch", () => {
    panel({
      dir: "/d",
      skills: [skill("broken", false, { description: "", error: "SKILL.md is missing YAML frontmatter" })],
    });

    expect(screen.getByText("invalid")).toBeTruthy();
    expect(screen.getByText("SKILL.md is missing YAML frontmatter")).toBeTruthy();
    expect(screen.queryAllByRole("button", { pressed: false })).toHaveLength(0);
  });

  test("an empty folder says where skills go, the repository's folders too", () => {
    panel({ dir: "/home/.kibo/skills", skills: [] });
    expect(
      screen.getByText(/in \/home\/\.kibo\/skills, ~\/\.agents\/skills or ~\/\.claude\/skills for every repository, or in the repository's \.claude\/skills or \.agents\/skills/),
    ).toBeTruthy();
    expect(screen.queryByText("This repository")).toBeNull();
  });

  test("a copy hidden by another of the user's names that folder, not its whole path", () => {
    panel({
      dir: "/home/.kibo/skills",
      skills: [
        skill("rspack-debugging", true, { path: "/Users/me/.agents/skills/rspack-debugging" }),
        skill("rspack-debugging", true, {
          path: "/Users/me/.claude/skills/rspack-debugging",
          shadowedBy: "/Users/me/.agents/skills/rspack-debugging",
        }),
      ],
    });
    expect(screen.getByText("Used instead: ~/.agents/skills")).toBeTruthy();
  });

  test("a skill's folder is named the same on every platform", () => {
    expect(folderOf("/Users/me/.agents/skills/review")).toBe("~/.agents/skills");
    expect(folderOf("C:\\Users\\me\\.claude\\skills\\review")).toBe("~/.claude/skills");
    expect(folderOf("/opt/skills/review")).toBe("/opt/skills");
  });

  test("the repository's skills come first, and one it hides says so", () => {
    const toggled: [string, boolean][] = [];
    panel(
      {
        dir: "/home/.kibo/skills",
        skills: [
          theirs("release"),
          skill("release", true, { shadowedBy: "/repo/.claude/skills/release" }),
          skill("review", true, { path: "/Users/me/.agents/skills/review" }),
        ],
      },
      (name, on) => toggled.push([name, on]),
    );

    const [repo, mine] = screen.getAllByText(/^(This repository|Yours)$/);
    expect([repo.textContent, mine.textContent]).toEqual(["This repository", "Yours"]);
    expect(screen.getByText("1/1")).toBeTruthy();
    expect(screen.getByText("2/2")).toBeTruthy();
    expect(screen.getByText("hidden")).toBeTruthy();
    expect(screen.getByText("Used instead: this repository")).toBeTruthy();
    // Each of the user's says which folder it is from.
    expect(screen.getByText("~/.kibo/skills")).toBeTruthy();
    expect(screen.getByText("~/.agents/skills")).toBeTruthy();

    // The switch is by name, whichever row it is on.
    fireEvent.click(screen.getAllByRole("button", { pressed: true })[2]);
    expect(toggled).toEqual([["review", false]]);
  });
});

describe("useRules", () => {
  test("reads the files when the tab opens and again when the folder changes", async () => {
    const { result, rerender } = renderHook(({ visible, folder }) => useRules(visible, folder), {
      initialProps: { visible: false, folder: "/repo" as string | null },
    });
    await settle();
    expect(calls).toEqual([]);

    rerender({ visible: true, folder: "/repo" });
    await settle();
    expect(result.current.rules.map((r) => r.name)).toEqual(["AGENTS.md"]);

    ruleFiles = [rule("CLAUDE.md")];
    rerender({ visible: true, folder: "/other" });
    await settle();
    expect(result.current.rules.map((r) => r.name)).toEqual(["CLAUDE.md"]);
  });

  test("a switch is saved by path and the list re-read", async () => {
    const { result } = renderHook(() => useRules(true, "/repo"));
    await settle();

    await act(() => result.current.setEnabled("/repo/AGENTS.md", false));

    expect(calls).toEqual(["rules_list", "rules_set_enabled", "rules_list"]);
    expect(result.current.rules[0].enabled).toBe(false);
  });
});

describe("the rules tab", () => {
  const panel = (rules: RuleListItem[], onRuleToggle = (_: string, __: boolean) => {}) =>
    render(
      <RulesList rules={rules} error={null} onToggle={onRuleToggle} />,
    );

  test("a file shows its size, its text on expand, and a switch keyed by path", () => {
    const toggled: [string, boolean][] = [];
    panel([rule("AGENTS.md"), rule("CLAUDE.md", { enabled: false })], (path, on) => toggled.push([path, on]));

    expect(screen.getByText("1/2")).toBeTruthy();
    fireEvent.click(screen.getByText("AGENTS.md"));
    expect(screen.getByText(/Run the tests\./)).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { pressed: true })[0]);
    expect(toggled).toEqual([["/repo/AGENTS.md", false]]);
  });

  test("a cut file says so", () => {
    panel([rule("AGENTS.md", { truncated: true })]);
    expect(screen.getByText("cut")).toBeTruthy();
    expect(screen.getByText("2 lines sent, the rest cut")).toBeTruthy();
  });

  test("a file that cannot be sent says why and has no switch", () => {
    panel([rule("AGENTS.md", { enabled: false, content: "", error: "links outside the open folder" })]);
    expect(screen.getByText("not sent")).toBeTruthy();
    expect(screen.getByText("links outside the open folder")).toBeTruthy();
    expect(screen.queryAllByRole("button", { pressed: false })).toHaveLength(0);
  });

  test("a folder without them says which files count", () => {
    panel([]);
    expect(screen.getByText(/No AGENTS\.md or CLAUDE\.md/)).toBeTruthy();
  });

  test("with a sheet to open, a row opens it by path instead of expanding", () => {
    const opened: string[] = [];
    render(
      <RulesList rules={[rule("AGENTS.md")]} error={null} onToggle={() => {}} onOpen={(path) => opened.push(path)} />,
    );
    fireEvent.click(screen.getByText("AGENTS.md"));
    expect(opened).toEqual(["/repo/AGENTS.md"]);
    expect(screen.queryByText(/Run the tests\./)).toBeNull();
  });
});

describe("the skills tab's sheet", () => {
  test("with a sheet to open, a row opens it by path instead of expanding", () => {
    const opened: string[] = [];
    const { container } = render(
      <SkillsList
        view={{ dir: "/home/.kibo/skills", skills: [skill("release")], sources: [] }}
        error={null}
        onToggle={() => {}}
        onOpen={(path) => opened.push(path)}
      />,
    );
    fireEvent.click(screen.getByText("release"));
    expect(opened).toEqual(["/home/.kibo/skills/release"]);
    // The row's subtitle stays; the inline detail is what the sheet replaces.
    expect(container.querySelector(".item-detail")).toBeNull();
  });

  test("the sheet reads the skill's text, and a broken one says why", async () => {
    let closed = 0;
    const { unmount } = render(
      <SkillSheet skill={skill("release")} workspace="/repo" onClose={() => closed++} />,
    );
    expect(screen.getByText("Reading the skill…")).toBeTruthy();
    await settle();
    expect(screen.getByText(/Run the checks\./)).toBeTruthy();
    expect(screen.getByText("/home/.kibo/skills/release")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close panel" }));
    expect(closed).toBe(1);
    unmount();

    render(<SkillSheet skill={skill("broken", false, { error: "SKILL.md is missing YAML frontmatter" })} workspace="/repo" onClose={() => {}} />);
    expect(screen.getByText("SKILL.md is missing YAML frontmatter")).toBeTruthy();
    expect(screen.queryByText("Reading the skill…")).toBeNull();
  });
});

describe("the rule sheet", () => {
  test("reads the file, says the cut, and opens the whole file", () => {
    let closed = 0;
    const opened: string[] = [];
    render(
      <RuleSheet rule={rule("AGENTS.md", { truncated: true })} onClose={() => closed++} onOpenFile={(path) => opened.push(path)} />,
    );
    expect(screen.getByText(/Run the tests\./)).toBeTruthy();
    expect(screen.getByText(/Only the start of this file goes to the model/)).toBeTruthy();
    expect(screen.getByText("/repo/AGENTS.md")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Open file" }));
    expect(opened).toEqual(["/repo/AGENTS.md"]);
    fireEvent.click(screen.getByRole("button", { name: "Close panel" }));
    expect(closed).toBe(1);
  });

  test("a file that cannot be sent says why instead of its text", () => {
    render(<RuleSheet rule={rule("AGENTS.md", { error: "links outside the open folder", content: "" })} onClose={() => {}} />);
    expect(screen.getByText("links outside the open folder")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Open file" })).toBeNull();
  });
});

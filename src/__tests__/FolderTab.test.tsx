import { describe, expect, test } from "bun:test";
import { fireEvent, render, screen } from "@testing-library/react";
import { FolderTab, folderOptions } from "../components/workspace/folder/FolderTab";
import type { RecentFolder } from "../lib/chat/chat";

// Under the composer: which folder the next message is worked on, and its branch.

type Over = {
  path?: string | null;
  recent?: string[];
  branch?: string | null;
  onOpenFolder?: (path: string) => void;
  onPickFolder?: () => void;
  folderFixed?: boolean;
  folderless?: boolean;
  onPickFolderless?: () => void;
  onRevealFolder?: () => void;
};

const tab = (over: Over = {}) =>
  render(
    <FolderTab
      path={over.path === undefined ? "/work/kibo" : over.path}
      recent={(over.recent ?? []).map((path) => ({ path, worktreeOf: null }))}
      branch={over.branch}
      onOpenFolder={over.onOpenFolder ?? (() => {})}
      onPickFolder={over.onPickFolder ?? (() => {})}
      folderFixed={over.folderFixed}
      folderless={over.folderless}
      onPickFolderless={over.onPickFolderless}
      onRevealFolder={over.onRevealFolder}
    />,
  );

const trigger = () => screen.getByRole("button", { expanded: false });

describe("the folder", () => {
  test("asks for one while none is open, and shows nothing else", () => {
    let picks = 0;
    tab({ path: null, branch: "main", changes: { files: 1, add: 1, del: 0 }, onPickFolder: () => picks++ });
    expect(trigger().textContent).toContain("Select folder");
    expect(screen.queryByText("main")).toBeNull();
    expect(screen.queryByTitle(/changed since the last commit/)).toBeNull();

    fireEvent.click(trigger());
    fireEvent.click(screen.getByRole("option", { name: /Open folder/ }));
    expect(picks).toBe(1);
  });

  /// Picking the folder already open is not a switch: it would reload its chats for nothing.
  test("names the open one, the whole path on hover, and switches only to another", () => {
    const opened: string[] = [];
    tab({ recent: ["/work/kibo", "/work/atlas"], onOpenFolder: (p) => opened.push(p) });
    expect(trigger().textContent).toContain("kibo");
    expect(trigger().getAttribute("title")).toBe("/work/kibo");

    fireEvent.click(trigger());
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual([
      "kibo/work/kibo",
      "atlas/work/atlas",
      "Open folder…",
    ]);
    fireEvent.click(screen.getByRole("option", { name: /^kibo/ }));
    fireEvent.click(trigger());
    fireEvent.click(screen.getByRole("option", { name: /^atlas/ }));
    expect(opened).toEqual(["/work/atlas"]);
  });

  /// A started chat keeps its folder: it is named, and no menu opens.
  test("in a started chat it is only named, not chosen", () => {
    tab({ recent: ["/work/kibo", "/work/atlas"], folderFixed: true });
    const shown = screen.getByTitle(/This chat works in \/work\/kibo/);
    expect(shown.textContent).toContain("kibo");
    expect(shown.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(shown);
    expect(screen.queryAllByRole("option")).toEqual([]);
  });

  /// With no folder open there is nothing to keep: the picker stays.
  test("with no folder open, a started chat may still pick one", () => {
    tab({ path: null, folderFixed: true });
    fireEvent.click(trigger());
    expect(screen.getByRole("option", { name: /Open folder/ })).toBeTruthy();
  });

  test("before start, «No folder» is offered and calls onPickFolderless without opening or picking a folder", () => {
    let folderless = 0;
    let picked = 0;
    const opened: string[] = [];
    tab({ path: null, onPickFolderless: () => folderless++, onPickFolder: () => picked++, onOpenFolder: (p) => opened.push(p) });

    fireEvent.click(trigger());
    fireEvent.click(screen.getByRole("option", { name: "No folder" }));
    expect(folderless).toBe(1);
    expect(picked).toBe(0);
    expect(opened).toEqual([]);
  });

  test("a started folderless chat locks its dropdown on «No folder» and offers Open working folder", () => {
    let revealed = 0;
    tab({ path: null, folderless: true, folderFixed: true, onPickFolderless: () => {}, onRevealFolder: () => revealed++ });

    const dropdown = trigger();
    expect(dropdown.textContent).toContain("No folder");
    expect(dropdown.getAttribute("title")).toBe("No folder");
    expect(dropdown.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(dropdown);
    expect(screen.queryAllByRole("option")).toEqual([]);

    fireEvent.click(screen.getByRole("button", { name: "Open working folder" }));
    expect(revealed).toBe(1);
  });

  test("a non-folderless chat never shows the Open working folder button", () => {
    tab({ path: null, folderless: false, folderFixed: true, onRevealFolder: () => {} });
    expect(screen.queryByRole("button", { name: "Open working folder" })).toBeNull();
  });

  test("a started chat that lost its folder keeps its folder picker and is not offered «No folder»", () => {
    tab({ path: null, folderless: false, folderFixed: true, onPickFolderless: () => {} });
    const dropdown = trigger();
    expect(dropdown.getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(dropdown);
    expect(screen.queryByRole("option", { name: "No folder" })).toBeNull();
    expect(screen.getByRole("option", { name: /Open folder/ })).toBeTruthy();
  });
});

describe("the branch", () => {
  test("is shown where there is one", () => {
    tab({ branch: "feature/parser" });
    expect(screen.getByTitle("Checked-out branch").textContent).toBe("feature/parser");
  });

  test("outside a repository there is none", () => {
    tab({ branch: null });
    expect(screen.queryByTitle("Checked-out branch")).toBeNull();
  });
});

describe("the folder menu", () => {
  const folder = (path: string, worktreeOf: string | null = null): RecentFolder => ({ path, worktreeOf });

  test("puts a worktree under the folder it was made from, however recently each was opened", () => {
    const rows = folderOptions([
      folder("/home/.kibo/worktrees/kibo/main-0925-2214", "/work/kibo"),
      folder("/work/atlas"),
      folder("/work/kibo/"),
      folder("/home/.kibo/worktrees/kibo/fix-0924-1010", "/work/kibo"),
    ]);
    expect(rows.map((row) => [row.label, row.hint, Boolean(row.nested)])).toEqual([
      ["atlas", "/work/atlas", false],
      ["kibo", "/work/kibo/", false],
      ["main-0925-2214", "worktree of kibo", true],
      ["fix-0924-1010", "worktree of kibo", true],
    ]);
  });

  test("a worktree whose folder is not listed stays in place, named as one but not drawn under another", () => {
    const rows = folderOptions([folder("/work/atlas"), folder("/wt/kibo/main-0925-2214", "/work/kibo")]);
    expect(rows.map((row) => [row.label, row.hint, Boolean(row.nested)])).toEqual([
      ["atlas", "/work/atlas", false],
      ["main-0925-2214", "worktree of kibo", false],
    ]);
  });

  test("drops a folder from the list, without opening it", () => {
    const forgotten: string[] = [];
    const opened: string[] = [];
    render(
      <FolderTab
        path="/work/kibo"
        recent={[folder("/work/kibo"), folder("/work/atlas")]}
        onOpenFolder={(path) => opened.push(path)}
        onPickFolder={() => {}}
        onForgetFolder={(path) => forgotten.push(path)}
      />,
    );
    fireEvent.click(screen.getByRole("button", { expanded: false }));
    const buttons = screen.getAllByTitle("Remove from the list — the folder itself is left as it is");
    expect(buttons).toHaveLength(2);

    fireEvent.click(buttons[1]);
    expect(forgotten).toEqual(["/work/atlas"]);
    expect(opened).toEqual([]);
    expect(screen.queryByRole("option")).toBeNull();
  });

  test("draws the nested rows as such", () => {
    render(
      <FolderTab
        path="/work/kibo"
        recent={[folder("/work/kibo"), folder("/wt/kibo/main-0925-2214", "/work/kibo")]}
        onOpenFolder={() => {}}
        onPickFolder={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole("button", { expanded: false }));
    const [main, worktree] = screen.getAllByRole("option");
    expect(main.className).not.toContain("nested");
    expect(worktree.className).toContain("nested");
    expect(worktree.textContent).toBe("main-0925-2214worktree of kibo");
  });
});

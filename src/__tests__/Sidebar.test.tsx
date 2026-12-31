import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";

const opened: string[] = [];
mock.module("@tauri-apps/plugin-opener", () => ({ openUrl: async (url: string) => void opened.push(url) }));
mock.module("@tauri-apps/api/app", () => ({ getVersion: async () => "9.9.9-1" }));
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { Sidebar, type ChatSection, type UpdateAbout } from "../components/window/Sidebar";
import { PAGES, pagesShown, type PageId } from "../components/pages";
import type { ChatGroup, ChatSummary } from "../lib/chat/savedChats";
import { IS_MAC } from "../lib/shortcuts";
import type { ChatActivity } from "../types";

const chats: ChatSummary[] = [
  { id: "a", title: "kept in view", updatedAt: 2, archived: false },
  { id: "b", title: "filed away", updatedAt: 1, archived: true },
];

type Handlers = {
  archive?: (id: string, archived: boolean) => void;
  pin?: (id: string, pinned: boolean) => void;
  move?: (id: string, groupId: string | null) => void;
  createGroup?: (name: string) => Promise<{ id?: string; error?: string }>;
  renameGroup?: (id: string, name: string) => Promise<{ error?: string }>;
  deleteGroup?: (id: string) => void;
  remove?: (id: string) => void;
  select?: (id: string) => void;
  toggleTheme?: () => void;
};

const sidebar = (
  on: Handlers = {},
  themeSide: "light" | "dark" = "dark",
  chatActivity: Record<string, ChatActivity> = {},
  rows: ChatSummary[] = chats,
  groups: ChatGroup[] = [],
  update?: UpdateAbout,
  foot: { compact?: boolean; onToggleCompact?: () => void } = {},
) =>
  render(
    <Sidebar historyOpen onHistory={() => {}}
      mode="agent"
      onMode={() => {}}
      pages={PAGES}
      page={null}
      onPage={() => {}}
      sections={[{ path: null, chats: rows }]}
      groups={groups}
      activeChat={null}
      chatActivity={chatActivity}
      onSelectChat={(id) => on.select?.(id)}
      onArchiveChat={on.archive ?? (() => {})}
      onPinChat={on.pin ?? (() => {})}
      onMoveChat={on.move ?? (() => {})}
      onCreateGroup={(name) => on.createGroup?.(name) ?? Promise.resolve({})}
      onRenameGroup={(id, name) => on.renameGroup?.(id, name) ?? Promise.resolve({})}
      onDeleteGroup={(id) => on.deleteGroup?.(id)}
      onDeleteChat={on.remove ?? (() => {})}
      onOpenSettings={() => {}}
      themeSide={themeSide}
      onToggleTheme={on.toggleTheme ?? (() => {})}
      update={update}
      compact={foot.compact}
      onToggleCompact={foot.onToggleCompact}
    />,
  );

/** The rows under no heading — every chat neither pinned nor in a chat folder. */
const rest = () => document.querySelector(".chat-rest")?.textContent ?? "";

const pickFilter = (label: string) => {
  // The trigger is a glyph, so it is found by where it stands — the search
  // field's right end — not by a word; its tooltip names the filter in force.
  fireEvent.click(document.querySelector(".sidebar-search .chip") as HTMLElement);
  fireEvent.click(screen.getByRole("option", { name: label }));
};

describe("the chat list", () => {
  test("keeps archived chats out of sight until they are asked for", () => {
    sidebar();
    expect(screen.getByText("kept in view")).toBeTruthy();
    expect(screen.queryByText("filed away")).toBeNull();

    pickFilter("Archived");
    expect(screen.queryByText("kept in view")).toBeNull();
    expect(screen.getByText("filed away")).toBeTruthy();

    pickFilter("All");
    expect(screen.getByText("kept in view")).toBeTruthy();
    expect(screen.getByText("filed away")).toBeTruthy();
  });

  /// The trigger is a glyph, not a word: its tooltip is what names the filter
  /// in force, so the state is readable without opening the menu at all.
  test("the filter's trigger names the filter in force", () => {
    sidebar();
    const title = () => (document.querySelector(".sidebar-search .chip") as HTMLElement).getAttribute("title");
    expect(title()).toBe("Active");
    pickFilter("Archived");
    expect(title()).toBe("Archived");
  });

  /// Each filter says what its own emptiness means: an archive with nothing in it
  /// is not the same news as a working list whose every chat was put away.
  test("says why the list is empty, by the filter it is empty under", () => {
    const now = Date.now();
    sidebar({}, "dark", {}, [{ id: "kept", title: "kept in view", updatedAt: now, archived: false }]);
    pickFilter("Archived");
    expect(screen.getByText("No archived chats.")).toBeTruthy();
  });

  test("says every chat here is archived when the working list holds none", () => {
    const now = Date.now();
    sidebar({}, "dark", {}, [{ id: "old", title: "filed away", updatedAt: now, archived: true }]);
    pickFilter("Active");
    expect(screen.getByText("Every chat here is archived.")).toBeTruthy();
  });

  /// The rest is one list in the order the store gives, under no day heading.
  test("lists the rest in order, without day headings", () => {
    const now = Date.now();
    sidebar({}, "dark", {}, [
      { id: "t", title: "from today", updatedAt: now, archived: false },
      { id: "e", title: "from before", updatedAt: now - 3 * 86_400_000, archived: false },
    ]);
    expect(rest().indexOf("from today")).toBeGreaterThanOrEqual(0);
    expect(rest().indexOf("from today")).toBeLessThan(rest().indexOf("from before"));
    expect(screen.queryByText("Today")).toBeNull();
    expect(screen.queryByText("Earlier")).toBeNull();
  });

  /// Typed, the list narrows to what matches; Escape gives it all back.
  test("the search narrows the list by title, and Escape clears it", () => {
    sidebar();
    const box = screen.getByRole("textbox", { name: "Search chats" });
    fireEvent.change(box, { target: { value: "KEPT" } });
    expect(screen.getByText("kept in view")).toBeTruthy();

    fireEvent.change(box, { target: { value: "nothing like it" } });
    expect(screen.queryByText("kept in view")).toBeNull();
    expect(screen.getByText("No chats match.")).toBeTruthy();

    fireEvent.keyDown(box, { code: "Escape", key: "Escape" });
    expect(screen.getByText("kept in view")).toBeTruthy();
  });

  /// A streamed reply scrolls the chat log, not the sidebar: only a scroll
  /// of what holds the trigger closes its menu.
  test("a row's menu survives an unrelated scroll, and its own list's scroll closes it", () => {
    sidebar();
    fireEvent.click(screen.getByTitle("More"));
    expect(screen.getByRole("menu")).toBeTruthy();

    fireEvent.scroll(screen.getByRole("textbox", { name: "Search chats" }));
    expect(screen.getByRole("menu")).toBeTruthy();

    fireEvent.scroll(document.querySelector(".group") as Element);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  test("archives from a row's menu, and an archived row offers to bring it back", () => {
    const calls: [string, boolean][] = [];
    sidebar({ archive: (id, archived) => calls.push([id, archived]) });
    pickFilter("All");

    const [first, second] = screen.getAllByTitle("More");
    fireEvent.click(first);
    fireEvent.click(screen.getByRole("menuitem", { name: "Archive" }));
    fireEvent.click(second);
    fireEvent.click(screen.getByRole("menuitem", { name: "Unarchive" }));

    expect(calls).toEqual([
      ["a", true],
      ["b", false],
    ]);
  });

  test("deletes only once it is confirmed", () => {
    const removed: string[] = [];
    sidebar({ remove: (id) => removed.push(id) });

    fireEvent.click(screen.getByTitle("More"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(removed).toEqual([]);

    fireEvent.click(screen.getByTitle("More"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(removed).toEqual(["a"]);
  });

  test("distinguishes a running turn, an approval wait and a background finish", () => {
    const selected: string[] = [];
    const rows = [...chats, { id: "c", title: "done away", updatedAt: 3, archived: false }];
    sidebar({ select: (id) => selected.push(id) }, "dark", { a: "running", b: "awaitingApproval", c: "finished" }, rows);
    pickFilter("All");

    const running = screen.getByLabelText("Turn running");
    expect(running).toBeTruthy();
    expect(screen.getByLabelText("Approval needed")).toBeTruthy();
    expect(screen.getByLabelText("Finished in background")).toBeTruthy();
    const row = running.closest("button");
    expect(row?.firstElementChild).toBe(running);
    expect(row?.querySelectorAll("svg")).toHaveLength(1);
    fireEvent.click(screen.getByText("done away"));
    expect(selected).toEqual(["c"]);
  });

  describe("pinned chats", () => {
    const rows = (): ChatSummary[] => [
      { id: "a", title: "kept in view", updatedAt: 2, archived: false },
      { id: "p", title: "kept on top", updatedAt: 1, archived: false, pinned: true },
      { id: "b", title: "filed away", updatedAt: 3, archived: true },
    ];

    /// The pinned group holds the active filter's pinned rows ahead of the
    /// days, and the days never repeat one: a row shown twice reads as two chats.
    test("stands under Pinned, not under its day", () => {
      sidebar({}, "dark", {}, rows());
      const under = (heading: string) => screen.queryByText(heading)?.closest("section")?.textContent ?? "";
      expect(under("Pinned")).toContain("kept on top");
      expect(rest()).not.toContain("kept on top");
      expect(screen.getByLabelText("Pinned")).toBeTruthy();
    });

    test("a pinned row offers to sink back, an unpinned one to hold", () => {
      const calls: [string, boolean][] = [];
      sidebar({ pin: (id, pinned) => calls.push([id, pinned]) }, "dark", {}, rows());
      pickFilter("All");

      const [first, second] = screen.getAllByTitle("More");
      fireEvent.click(first);
      fireEvent.click(screen.getByRole("menuitem", { name: "Pin" }));
      fireEvent.click(second);
      fireEvent.click(screen.getByRole("menuitem", { name: "Unpin" }));

      expect(calls).toEqual([
        ["a", true],
        ["p", false],
      ]);
    });

    /// The pinned group is the working view; "All" is for finding, and
    /// there a pinned chat stays a row of the rest.
    test("has no group in All: rows stay in the rest", () => {
      sidebar({}, "dark", {}, rows());
      pickFilter("All");
      expect(screen.queryByText("Pinned")).toBeNull();
      expect(rest()).toContain("kept on top");
    });

    test("the search narrows the pinned group like the days", () => {
      sidebar({}, "dark", {}, rows());
      const box = screen.getByRole("textbox", { name: "Search chats" });
      fireEvent.change(box, { target: { value: "on top" } });
      expect(screen.getByText("kept on top")).toBeTruthy();
      expect(screen.queryByText("kept in view")).toBeNull();

      fireEvent.change(box, { target: { value: "nothing like it" } });
      expect(screen.queryByText("Pinned")).toBeNull();
    });
  });

  describe("chat folders", () => {
    const groupList: ChatGroup[] = [
      { id: "g1", name: "release", position: 1 },
      { id: "g2", name: "launch", position: 2 },
    ];
    const rows = (): ChatSummary[] => [
      { id: "a", title: "in release", updatedAt: 3, archived: false, group: "g1" },
      { id: "b", title: "loose", updatedAt: 2, archived: false },
      { id: "c", title: "filed away", updatedAt: 1, archived: true },
    ];

    /// A chat lives either in its folder or in the days — a row shown twice
    /// reads as two chats, the rule the pinned group set.
    test("a foldered chat stands under its folder, not in the days", () => {
      sidebar({}, "dark", {}, rows(), groupList);
      const under = (heading: string) => screen.queryByText(heading)?.closest("section")?.textContent ?? "";
      expect(under("release")).toContain("in release");
      expect(rest()).not.toContain("in release");
    });

    /// A folder made ahead of its first chat stays reachable: listed, with
    /// an Empty line where its rows will go.
    test("an empty folder is drawn with an Empty line", () => {
      sidebar({}, "dark", {}, rows(), groupList);
      const launch = screen.getByText("launch").closest("section");
      expect(launch?.textContent).toContain("Empty");
    });

    /// Alive folders below make a "No chats yet." above them a contradiction
    /// — their Empty lines are the state.
    test("no chats and live folders: no contradictory empty line", () => {
      sidebar({}, "dark", {}, [], groupList);
      expect(screen.queryByText("No chats yet.")).toBeNull();
      expect(screen.getByText("release")).toBeTruthy();
    });

    /// Folders are the working view: All and Archived stay plain lists.
    test("has no folders outside Active: a foldered chat is a row of the rest", () => {
      sidebar({}, "dark", {}, rows(), groupList);
      pickFilter("All");
      expect(screen.queryByText("launch")).toBeNull();
      expect(rest()).toContain("in release");
    });

    test("a collapsed folder keeps its heading and count but hides the rows", () => {
      localStorage.setItem("kibo-chat-groups-agent", JSON.stringify(["g1"]));
      try {
        sidebar({}, "dark", {}, rows(), groupList);
        const release = screen.getByText("release").closest("section");
        expect(release?.textContent).toContain("release");
        expect(release?.textContent).not.toContain("in release");

        fireEvent.click(screen.getByRole("button", { name: /release/ }));
        expect(screen.getByText("in release")).toBeTruthy();
      } finally {
        localStorage.removeItem("kibo-chat-groups-agent");
      }
    });

    test("moving from the row: No folder unmoves, a folder moves by id", () => {
      const moves: [string, string | null][] = [];
      sidebar({ move: (id, group) => moves.push([id, group]) }, "dark", {}, rows(), groupList);

      const rowOf = (title: string) => screen.getByText(title).closest(".chat-row") as HTMLElement;
      fireEvent.click(within(rowOf("in release")).getByTitle("More"));
      fireEvent.click(screen.getByRole("menuitem", { name: "To folder" }));
      fireEvent.click(screen.getByRole("menuitem", { name: "No folder" }));
      expect(moves).toEqual([["a", null]]);

      fireEvent.click(within(rowOf("in release")).getByTitle("More"));
      fireEvent.click(screen.getByRole("menuitem", { name: "To folder" }));
      fireEvent.click(screen.getByRole("menuitem", { name: "launch" }));
      expect(moves).toEqual([
        ["a", null],
        ["a", "g2"],
      ]);
    });

    /// A folder made from the move menu is made for the chat being moved:
    /// created, then the chat goes into it.
    test("a new folder made from the move menu takes the chat", async () => {
      const moves: [string, string | null][] = [];
      const created: string[] = [];
      sidebar(
        {
          move: (id, group) => moves.push([id, group]),
          createGroup: async (name) => {
            created.push(name);
            return { id: "g9" };
          },
        },
        "dark",
        {},
        rows(),
        groupList,
      );

      const rowOf = (title: string) => screen.getByText(title).closest(".chat-row") as HTMLElement;
      fireEvent.click(within(rowOf("in release")).getByTitle("More"));
      fireEvent.click(screen.getByRole("menuitem", { name: "To folder" }));
      fireEvent.click(screen.getByRole("menuitem", { name: "New folder…" }));
      fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: "hotfix" } });
      fireEvent.click(screen.getByRole("button", { name: "Create" }));

      await waitFor(() => expect(moves).toEqual([["a", "g9"]]));
      expect(created).toEqual(["hotfix"]);
      expect(screen.queryByRole("dialog", { name: "New folder" })).toBeNull();
    });

    /// The backend refuses a name another folder carries; the refusal is
    /// shown in the dialog, which stays open for another try.
    test("a refused name keeps the dialog open with the error", async () => {
      sidebar({ createGroup: async () => ({ error: 'a folder named "release" already exists' }) }, "dark", {}, rows(), groupList);
      const rowOf = (title: string) => screen.getByText(title).closest(".chat-row") as HTMLElement;
      fireEvent.click(within(rowOf("in release")).getByTitle("More"));
      fireEvent.click(screen.getByRole("menuitem", { name: "To folder" }));
      fireEvent.click(screen.getByRole("menuitem", { name: "New folder…" }));
      fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: "release" } });
      fireEvent.click(screen.getByRole("button", { name: "Create" }));

      expect(await screen.findByText('a folder named "release" already exists')).toBeTruthy();
      expect(screen.getByRole("dialog", { name: "New folder" })).toBeTruthy();
    });

    /// A chat pointing at a folder the window does not know — deleted
    /// mid-move, folders list staler than the chats — is never lost: it
    /// falls into the rest rather than vanish from the working view.
    test("a chat whose folder is unknown falls into the rest", () => {
      sidebar({}, "dark", {}, [{ id: "x", title: "orphan", updatedAt: 2, archived: false, group: "gone" }], groupList);
      const under = (heading: string) => screen.queryByText(heading)?.closest("section")?.textContent ?? "";
      expect(rest()).toContain("orphan");
      expect(under("release")).not.toContain("orphan");
    });

    /// Searching hides a folder with nothing matching, as it does a day —
    /// an "Empty" that means "didn't match" reads as a lost folder.
    test("searching hides a folder with no matches instead of calling it Empty", () => {
      sidebar({}, "dark", {}, rows(), groupList);
      fireEvent.change(screen.getByRole("textbox", { name: "Search chats" }), { target: { value: "loose" } });
      expect(screen.queryByText("launch")).toBeNull();
      expect(screen.getByText("loose")).toBeTruthy();
    });

    /// Pinning an archived chat changes a state no list shows until it is
    /// back from the archive — the row's menu keeps to what works there.
    test("an archived row offers no Pin", () => {
      sidebar({}, "dark", {}, rows(), groupList);
      pickFilter("Archived");
      const row = screen.getByText("filed away").closest(".chat-row") as HTMLElement;
      fireEvent.click(within(row).getByTitle("More"));
      expect(screen.queryByRole("menuitem", { name: "Pin" })).toBeNull();
      expect(screen.getByRole("menuitem", { name: "Unarchive" })).toBeTruthy();
    });

    test("a folder is renamed and deleted from its own menu", async () => {      const renamed: [string, string][] = [];
      const deleted: string[] = [];
      sidebar(
        {
          renameGroup: async (id, name) => {
            renamed.push([id, name]);
            return {};
          },
          deleteGroup: (id) => deleted.push(id),
        },
        "dark",
        {},
        rows(),
        groupList,
      );

      const headOf = (name: string) => screen.getByText(name).closest(".chat-folder-head") as HTMLElement;
      fireEvent.click(within(headOf("release")).getByTitle("More"));
      fireEvent.click(screen.getByRole("menuitem", { name: "Rename…" }));
      fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: "launch-13" } });
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      await waitFor(() => expect(renamed).toEqual([["g1", "launch-13"]]));

      fireEvent.click(within(headOf("launch")).getByTitle("More"));
      fireEvent.click(screen.getByRole("menuitem", { name: "Delete…" }));
      fireEvent.click(screen.getByRole("button", { name: "Delete" }));
      expect(deleted).toEqual(["g2"]);
    });
  });
});

describe("the account menu", () => {
  test("switches to the other theme, named by where it goes", () => {
    let toggled = 0;
    sidebar({ toggleTheme: () => toggled++ }, "dark");
    fireEvent.click(screen.getByRole("button", { name: "Kibo Agent" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Light theme" }));
    expect(toggled).toBe(1);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  test("on the light side it offers the dark one", () => {
    sidebar({}, "light");
    fireEvent.click(screen.getByRole("button", { name: "Kibo Agent" }));
    expect(screen.getByRole("menuitem", { name: "Dark theme" })).toBeTruthy();
  });

  test("opens the keyboard shortcuts, and Escape closes them", () => {
    sidebar();
    fireEvent.click(screen.getByRole("button", { name: "Kibo Agent" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Keyboard shortcuts" }));
    expect(screen.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeTruthy();
    expect(screen.getByText("Toggle chat history")).toBeTruthy();

    fireEvent.keyDown(document, { code: "Escape", key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Keyboard shortcuts" })).toBeNull();
  });

  test("the shortcut for the shortcuts opens and closes them from anywhere", () => {
    sidebar();
    const press = () => fireEvent.keyDown(window, { key: "/", code: "Slash", ...(IS_MAC ? { metaKey: true } : { ctrlKey: true }) });
    press();
    expect(screen.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeTruthy();
    press();
    expect(screen.queryByRole("dialog", { name: "Keyboard shortcuts" })).toBeNull();
  });
});

describe("about", () => {
  test("shows the running version and where to download a new one", async () => {
    sidebar();
    fireEvent.click(screen.getByRole("button", { name: /Kibo Agent/ }));
    fireEvent.click(screen.getByRole("menuitem", { name: /About Kibo Agent/ }));
    expect(await screen.findByText("Version 9.9.9-1")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Download page" }));
    expect(opened).toEqual(["https://github.com/gribanoveu/kibo-agent/releases"]);
  });

  test("About offers the release it knows, and goes to that release's page", async () => {
    opened.length = 0;
    const offered = {
      version: "0.17.0",
      notes: "- **Something new** — and more",
      notesRu: "- Что нового",
      size: 368628668,
      link: "https://example.test/releases/v0.17.0",
    };
    const downloaded: string[] = [];
    sidebar({}, "dark", {}, chats, [], {
      latest: offered,
      // What About is given is what it knows, not what the strip shows: this
      // release was closed with «×» and must still be downloadable here.
      state: { state: "available", update: offered },
      checking: false,
      onCheck: () => {},
      onDownload: () => downloaded.push("download"),
      onInstall: () => {},
    });
    fireEvent.click(screen.getByRole("button", { name: /Kibo Agent/ }));
    fireEvent.click(screen.getByRole("menuitem", { name: /About Kibo Agent/ }));

    expect(await screen.findByText("Kibo Agent 0.17.0 is available")).toBeTruthy();
    // The announcement is a list, and the release's `**opener**` is the bold it
    // asked for — the dashes and the asterisks are markdown, not the words shown.
    const notes = screen.getByRole("dialog", { name: "About Kibo Agent" }).querySelector(".sidebar-about-notes");
    expect(notes?.textContent).toBe("Something new — and more");
    expect(notes?.querySelector("strong")?.textContent).toBe("Something new");

    // One accent, in the footer: the step itself. Asking again is the icon by the
    // version, and the release's page is the title.
    const dialog = screen.getByRole("dialog", { name: "About Kibo Agent" });
    expect(dialog.querySelectorAll(".btn-primary")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: /Download \(369 MB\)/ }));
    expect(downloaded).toEqual(["download"]);
    fireEvent.click(screen.getByRole("button", { name: /Kibo Agent 0\.17\.0 is available/ }));
    expect(opened).toEqual(["https://example.test/releases/v0.17.0"]);
  });

  test("asking again is an icon beside the version, still while a check runs", () => {
    const idle: UpdateAbout = { latest: null, state: null, checking: false, onCheck: () => {}, onDownload: () => {}, onInstall: () => {} };
    let asked = 0;
    const quiet = sidebar({}, "dark", {}, chats, [], { ...idle, onCheck: () => asked++ });
    fireEvent.click(screen.getByRole("button", { name: /Kibo Agent/ }));
    fireEvent.click(screen.getByRole("menuitem", { name: /About Kibo Agent/ }));
    fireEvent.click(screen.getByRole("button", { name: "Check now" }));
    expect(asked).toBe(1);
    quiet.unmount();

    sidebar({}, "dark", {}, chats, [], { ...idle, checking: true });
    fireEvent.click(screen.getByRole("button", { name: /Kibo Agent/ }));
    fireEvent.click(screen.getByRole("menuitem", { name: /About Kibo Agent/ }));
    // A check in the air: the glyph says so and takes no second press.
    expect((screen.getByRole("button", { name: "Checking…" }) as HTMLButtonElement).disabled).toBe(true);
  });

  /// The strip lives under the Agent chat's head only: in Chat mode and on a
  /// page the dot on About's item is what says a release is waiting.
  test("About's menu item wears a dot for a release the user has not closed", () => {
    const idle: UpdateAbout = { latest: null, state: null, checking: false, onCheck: () => {}, onDownload: () => {}, onInstall: () => {} };
    const dot = () => screen.getByRole("menuitem", { name: /About Kibo Agent/ }).querySelector(".user-menu-dot");

    const quiet = sidebar({}, "dark", {}, chats, [], idle);
    fireEvent.click(screen.getByRole("button", { name: /Kibo Agent/ }));
    expect(dot()).toBeNull();
    quiet.unmount();

    sidebar({}, "dark", {}, chats, [], { ...idle, dot: true });
    fireEvent.click(screen.getByRole("button", { name: /Kibo Agent/ }));
    expect(dot()).toBeTruthy();
  });
});

describe("pages", () => {
  const views = (page: "catalog" | null, on: { mode?: (m: string) => void; page?: (p: string) => void } = {}, board = false) =>
    render(
      <Sidebar historyOpen onHistory={() => {}}
        mode="agent"
        onMode={on.mode ?? (() => {})}
        pages={pagesShown((feature) => board && feature === "board")}
        page={page}
        onPage={on.page ?? (() => {})}
        sections={[{ path: null, chats }]}
        groups={[]}
        activeChat={null}
        onSelectChat={() => {}}
        onArchiveChat={() => {}}
        onPinChat={() => {}}
        onMoveChat={() => {}}
        onCreateGroup={async () => ({})}
        onRenameGroup={async () => ({})}
        onDeleteGroup={() => {}}
        onDeleteChat={() => {}}
        onOpenSettings={() => {}}
        themeSide="dark"
        onToggleTheme={() => {}}
      />,
    );
  const selected = () => screen.getAllByRole("tab").filter((t) => t.getAttribute("aria-selected") === "true").map((t) => t.textContent);

  test("sit under the modes, and the open one is lit instead of the mode", () => {
    const { unmount } = views(null);
    // History lives in the title bar now, beside the traffic lights — not in the sidebar.
    expect(screen.queryByRole("button", { name: "Chat history" })).toBeNull();
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual(["Agent", "Chat", "Catalog", "Artifacts"]);
    expect(selected()).toEqual(["Agent"]);
    unmount();
    views("catalog");
    expect(selected()).toEqual(["Agent", "Catalog"]);
  });

  test("a feature's page is listed only while the feature is on", () => {
    views(null, {}, true);
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual(["Agent", "Chat", "Catalog", "Board", "Artifacts"]);
  });

  test("open by id, and a mode is still picked from one", () => {
    const calls: string[] = [];
    views("catalog", { mode: (m) => calls.push(m), page: (p) => calls.push(p) });
    fireEvent.click(screen.getByRole("tab", { name: "Catalog" }));
    fireEvent.click(screen.getByRole("tab", { name: "Agent" }));
    expect(calls).toEqual(["catalog", "agent"]);
  });

  /// A page changes what is right of the sidebar, not the sidebar.
  test("an open page keeps the search and the list, with no chat marked open", () => {
    views("catalog");
    expect(screen.getByRole("textbox", { name: "Search chats" })).toBeTruthy();
    // The filter shares the search field, at its right end, and the list is
    // drawn under them.
    expect(document.querySelector(".sidebar-search .chip")).toBeTruthy();
    expect(screen.getByText("kept in view")).toBeTruthy();
    expect(screen.queryByText("Chats")).toBeNull();
    expect(document.querySelector(".chat.active")).toBeNull();
  });
});

describe("tool pages", () => {
  const views = (pages: ReturnType<typeof pagesShown>, page: PageId | null = null, onPage: (p: PageId) => void = () => {}, mailUnread?: number) =>
    render(
      <Sidebar historyOpen onHistory={() => {}}
        mode="agent"
        onMode={() => {}}
        pages={pages}
        mailUnread={mailUnread}
        page={page}
        onPage={onPage}
        sections={[{ path: null, chats }]}
        groups={[]}
        activeChat={null}
        onSelectChat={() => {}}
        onArchiveChat={() => {}}
        onPinChat={() => {}}
        onMoveChat={() => {}}
        onCreateGroup={async () => ({})}
        onRenameGroup={async () => ({})}
        onDeleteGroup={() => {}}
        onDeleteChat={() => {}}
        onOpenSettings={() => {}}
        themeSide="dark"
        onToggleTheme={() => {}}
      />,
    );
  test("Mail abbreviates a large unread count and shows the exact count on hover", () => {
    views(pagesShown((feature) => feature === "mail"), null, undefined, 132);
    const tab = screen.getByRole("tab", { name: "Mail" });
    expect(tab.textContent).toContain("99+");
    expect(tab.title).toBe("Unread in the last 7 days — 132");
  });

  const tools = () => pagesShown((feature) => feature === "http-client" || feature === "mongodb");

  /// One tool page on screen is a plain row — there is nothing to choose
  /// between, and a head would only add a click.
  test("a lone tool page stays a plain row", () => {
    const calls: string[] = [];
    views(pagesShown((feature) => feature === "http-client"), null, (id) => calls.push(id));
    expect(screen.queryByRole("button", { name: "Tools" })).toBeNull();
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["Agent", "Chat", "Catalog", "API", "Artifacts"]);
    fireEvent.click(screen.getByRole("tab", { name: "API" }));
    expect(calls).toEqual(["http"]);
  });

  /// Several tool pages stand under one head that opens a menu of them: the
  /// list keeps the same length whatever the features that were turned on.
  test("several tool pages fold under one head that opens a menu of them", () => {
    const calls: string[] = [];
    views(tools(), null, (id) => calls.push(id));
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["Agent", "Chat", "Catalog", "Artifacts"]);
    expect(screen.getByRole("button", { name: "Tools" }).className).not.toContain("active");

    fireEvent.click(screen.getByRole("button", { name: "Tools" }));
    const menu = screen.getByRole("listbox");
    expect(within(menu).getAllByRole("option").map((one) => one.textContent)).toEqual(["API", "MongoDB"]);
    fireEvent.click(within(menu).getByRole("option", { name: "MongoDB" }));
    expect(calls).toEqual(["mongodb"]);
  });

  /// Shut over the open tool, the head is lit as the row of that page would
  /// be, and the menu says which page is the one on screen.
  test("the head is lit over the open tool, and the menu marks it", () => {
    views(tools(), "mongodb");
    const head = screen.getByRole("button", { name: "Tools" });
    expect(head.className).toContain("active");
    fireEvent.click(head);
    expect(screen.getByRole("option", { name: "MongoDB" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("option", { name: "API" }).getAttribute("aria-selected")).toBe("false");
  });

  /// On the rail the head is the one row: the same square icon opens the menu
  /// beside it, its tooltip naming the pages — the list gains no rows.
  test("on the rail the head is the one row, and it opens the same menu", () => {
    const calls: string[] = [];
    views(tools(), null, (id) => calls.push(id));
    expect(document.querySelector(".sidebar-pages-children")).toBeNull();
    const head = screen.getByRole("button", { name: "Tools" });
    expect(head.getAttribute("title")).toBe("Tools — API, MongoDB, Kafka and Kubernetes");
    fireEvent.click(head);
    fireEvent.click(screen.getByRole("option", { name: "API" }));
    expect(calls).toEqual(["http"]);
  });
});

// F-8.6: in Agent mode the list is a section per open folder, each with its
// own chats and chat folders, a "+" for a new chat there and a way to close it.
describe("open folders", () => {
  const folders = (
    on: { select?: (id: string, folder: string | null) => void; newChat?: (f: string) => void; close?: (f: string) => void } = {},
  ) =>
    render(
      <Sidebar historyOpen onHistory={() => {}}
        mode="agent"
        onMode={() => {}}
        pages={[]}
        page={null}
        onPage={() => {}}
        sections={[
          { path: "/work/api", chats: [{ id: "a1", title: "api chat", updatedAt: 2, archived: false, group: "g1" }, { id: "a2", title: "api loose", updatedAt: 1, archived: false }] },
          { path: "/work/web", chats: [{ id: "w1", title: "web chat", updatedAt: 3, archived: false }, { id: "w2", title: "web shipped", updatedAt: 1, archived: false, group: "g1" }] },
        ]}
        groups={[{ id: "g1", name: "Ops", position: 1 }]}
        activeFolder="/work/web"
        activeChat="w1"
        onSelectChat={on.select ?? (() => {})}
        onArchiveChat={() => {}}
        onPinChat={() => {}}
        onMoveChat={() => {}}
        onCreateGroup={async () => ({})}
        onRenameGroup={async () => ({})}
        onDeleteGroup={() => {}}
        onNewChatIn={on.newChat}
        onCloseFolder={on.close}
        onDeleteChat={() => {}}
        onOpenSettings={() => {}}
        themeSide="dark"
        onToggleTheme={() => {}}
      />,
    );
  const section = (name: string) => screen.getByText(name).closest(".chat-section") as HTMLElement;

  /// A folder's section folds under its head and stays folded; a search
  /// still finds what is in it.
  test("a folder's section folds under its head, remembered, and a search sees through it", () => {
    try {
      const { unmount } = folders();
      const toggle = section("api").querySelector(".chat-workspace-toggle") as HTMLElement;
      expect(toggle.getAttribute("aria-expanded")).toBe("true");
      fireEvent.click(toggle);
      expect(screen.queryByText("api loose")).toBeNull();
      expect(screen.getByText("Ops")).toBeTruthy();
      expect(screen.getByText("web chat")).toBeTruthy();
      expect(toggle.getAttribute("aria-expanded")).toBe("false");
      unmount();

      folders();
      expect(screen.queryByText("api loose")).toBeNull();
      fireEvent.change(screen.getByRole("textbox", { name: "Search chats" }), { target: { value: "api" } });
      expect(screen.getByText("api loose")).toBeTruthy();
    } finally {
      localStorage.removeItem("kibo-folder-folded-/work/api");
    }
  });

  test("a folder shows every chat before and after a search", () => {
    const many = Array.from({ length: 8 }, (_, i) => ({ id: `c${i}`, title: `chat ${i}`, updatedAt: 8 - i, archived: false }));
    render(
      <Sidebar historyOpen onHistory={() => {}}
        mode="agent"
        onMode={() => {}}
        pages={[]}
        page={null}
        onPage={() => {}}
        sections={[{ path: "/work/api", chats: many }]}
        groups={[]}
        activeFolder="/work/api"
        activeChat={null}
        onSelectChat={() => {}}
        onArchiveChat={() => {}}
        onPinChat={() => {}}
        onMoveChat={() => {}}
        onCreateGroup={async () => ({})}
        onRenameGroup={async () => ({})}
        onDeleteGroup={() => {}}
        onDeleteChat={() => {}}
        onOpenSettings={() => {}}
        themeSide="dark"
        onToggleTheme={() => {}}
      />,
    );
    const titles = () => Array.from(document.querySelectorAll(".chat-rest .chat"), (row) => row.textContent);
    expect(titles()).toEqual(many.map((chat) => chat.title));
    const box = screen.getByRole("textbox", { name: "Search chats" });
    fireEvent.change(box, { target: { value: "chat 7" } });
    expect(titles()).toEqual(["chat 7"]);
    fireEvent.change(box, { target: { value: "" } });
    expect(titles()).toEqual(many.map((chat) => chat.title));
  });

  /// FO-1: a section's menu moves it among its neighbours; the edge one is
  /// disabled, and the move is the view's (a callback, not a backend call).
  test("a section's menu moves it up or down, the edge one disabled", () => {
    const moves: [string, -1 | 1][] = [];
    render(
      <Sidebar historyOpen onHistory={() => {}}
        mode="agent"
        onMode={() => {}}
        pages={[]}
        page={null}
        onPage={() => {}}
        sections={[
          { path: "/a", chats: [] },
          { path: "/b", chats: [] },
          { path: "/c", chats: [] },
        ]}
        groups={[]}
        activeFolder="/a"
        activeChat={null}
        onSelectChat={() => {}}
        onArchiveChat={() => {}}
        onPinChat={() => {}}
        onMoveChat={() => {}}
        onCreateGroup={async () => ({})}
        onRenameGroup={async () => ({})}
        onDeleteGroup={() => {}}
        onCloseFolder={() => {}}
        onMoveFolder={(folder, dir) => moves.push([folder, dir])}
        onDeleteChat={() => {}}
        onOpenSettings={() => {}}
        themeSide="dark"
        onToggleTheme={() => {}}
      />,
    );
    const openMenu = (name: string) =>
      fireEvent.click(within(screen.getByText(name).closest(".chat-workspace-head") as HTMLElement).getByTitle("More"));
    const shut = () => fireEvent.keyDown(document, { key: "Escape", code: "Escape" });

    openMenu("b");
    fireEvent.click(screen.getByRole("menuitem", { name: /Move up/ }));
    expect(moves).toEqual([["/b", -1]]);
    openMenu("b");
    fireEvent.click(screen.getByRole("menuitem", { name: /Move down/ }));
    expect(moves).toEqual([["/b", -1], ["/b", 1]]);

    openMenu("a");
    expect(screen.getByRole("menuitem", { name: /Move up/ }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("menuitem", { name: /Move down/ }).hasAttribute("disabled")).toBe(false);
    shut();
    openMenu("c");
    expect(screen.getByRole("menuitem", { name: /Move down/ }).hasAttribute("disabled")).toBe(true);
  });

  /// A linked worktree is a folder of its own, and its head says whose it is.
  test("a worktree's section says whose worktree it is", () => {
    render(
      <Sidebar historyOpen onHistory={() => {}}
        mode="agent"
        onMode={() => {}}
        pages={[]}
        page={null}
        onPage={() => {}}
        sections={[
          { path: "/work/api", chats: [] },
          { path: "/wt/api/fix-login", worktreeOf: "/work/api", chats: [] },
        ]}
        groups={[]}
        activeFolder="/work/api"
        activeChat={null}
        onSelectChat={() => {}}
        onArchiveChat={() => {}}
        onPinChat={() => {}}
        onMoveChat={() => {}}
        onCreateGroup={async () => ({})}
        onRenameGroup={async () => ({})}
        onDeleteGroup={() => {}}
        onDeleteChat={() => {}}
        onOpenSettings={() => {}}
        themeSide="dark"
        onToggleTheme={() => {}}
      />,
    );
    const head = screen.getByText(/worktree of api/).closest(".chat-workspace-head") as HTMLElement;
    expect(head.textContent).toContain("fix-login");
    expect(head.title).toContain("A worktree of /work/api");
    expect(screen.getAllByText(/worktree of/)).toHaveLength(1);
  });

  /// A worktree's section menu removes it beside closing — offered for the
  /// worktree only, not for the folder it was made from.
  test("a worktree's section menu removes it, a folder's does not", () => {
    const calls: string[] = [];
    render(
      <Sidebar historyOpen onHistory={() => {}}
        mode="agent"
        onMode={() => {}}
        pages={[]}
        page={null}
        onPage={() => {}}
        sections={[
          { path: "/work/api", chats: [] },
          { path: "/wt/api/fix-login", worktreeOf: "/work/api", chats: [] },
        ]}
        groups={[]}
        activeFolder="/work/api"
        activeChat={null}
        onSelectChat={() => {}}
        onArchiveChat={() => {}}
        onPinChat={() => {}}
        onMoveChat={() => {}}
        onCreateGroup={async () => ({})}
        onRenameGroup={async () => ({})}
        onDeleteGroup={() => {}}
        onCloseFolder={(folder) => calls.push("close " + folder)}
        onRemoveWorktree={(folder) => calls.push("remove " + folder)}
        onDeleteChat={() => {}}
        onOpenSettings={() => {}}
        themeSide="dark"
        onToggleTheme={() => {}}
      />,
    );
    const menu = (head: Element) => fireEvent.click(within(head as HTMLElement).getByTitle("More"));
    const heads = Array.from(document.querySelectorAll(".chat-workspace-head"));
    menu(heads[0]);
    expect(screen.queryByRole("menuitem", { name: /Delete worktree/ })).toBeNull();
    fireEvent.keyDown(document, { key: "Escape", code: "Escape" });
    menu(heads[1]);
    fireEvent.click(screen.getByRole("menuitem", { name: /Delete worktree/ }));
    expect(calls).toEqual(["remove /wt/api/fix-login"]);
  });

  test("each folder heads its own chats, and the active one is lit", () => {
    folders();
    expect(within(section("api")).getByText("api loose")).toBeTruthy();
    expect(within(section("web")).getByText("web chat")).toBeTruthy();
    expect(section("web").querySelector(".chat-workspace-head.active")).toBeTruthy();
    expect(section("api").querySelector(".chat-workspace-head.active")).toBeNull();
    expect(section("api").querySelector(".chat-workspace-head")?.getAttribute("title")).toBe("/work/api");
  });

  test("a row opens its chat named with its folder", () => {
    const picked: [string, string | null][] = [];
    folders({ select: (id, folder) => picked.push([id, folder]) });
    fireEvent.click(screen.getByText("api loose"));
    expect(picked).toEqual([["a2", "/work/api"]]);
  });

  /// The chat folders stand above every open folder's section, as pinned
  /// chats stand above the rest of theirs, and one holds chats of several
  /// folders; each row still opens in its own folder.
  test("a chat folder above the sections holds chats of several folders", () => {
    const picked: [string, string | null][] = [];
    folders({ select: (id, folder) => picked.push([id, folder]) });
    const ops = screen.getByText("Ops").closest(".chat-folder") as HTMLElement;
    expect(ops.closest(".chat-section")).toBeNull();
    const first = document.querySelector(".chat-section") as HTMLElement;
    expect(ops.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(ops).getByText("api chat")).toBeTruthy();
    expect(within(ops).getByText("web shipped")).toBeTruthy();
    expect(within(section("api")).queryByText("api chat")).toBeNull();
    expect(within(section("api")).getByText("api loose")).toBeTruthy();

    fireEvent.click(within(ops).getByText("web shipped"));
    expect(picked).toEqual([["w2", "/work/web"]]);
  });

  /// Moving a chat offers every folder, whichever project made it.
  test("a chat of any folder moves into the shared folders", () => {
    const moves: [string, string | null][] = [];
    render(
      <Sidebar historyOpen onHistory={() => {}}
        mode="agent"
        onMode={() => {}}
        pages={[]}
        page={null}
        onPage={() => {}}
        sections={[{ path: "/work/web", chats: [{ id: "w1", title: "web chat", updatedAt: 1, archived: false }] }]}
        groups={[{ id: "g1", name: "Ops", position: 1 }]}
        activeChat={null}
        onSelectChat={() => {}}
        onArchiveChat={() => {}}
        onPinChat={() => {}}
        onMoveChat={(id, group) => moves.push([id, group])}
        onCreateGroup={async () => ({})}
        onRenameGroup={async () => ({})}
        onDeleteGroup={() => {}}
        onDeleteChat={() => {}}
        onOpenSettings={() => {}}
        themeSide="dark"
        onToggleTheme={() => {}}
      />,
    );
    const row = screen.getByText("web chat").closest(".chat-row") as HTMLElement;
    fireEvent.click(within(row).getByTitle("More"));
    fireEvent.click(screen.getByRole("menuitem", { name: "To folder" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Ops" }));
    expect(moves).toEqual([["w1", "g1"]]);
  });

  /// A folder is added from a new chat's folder picker, not from the list's head.
  test("+ starts a chat in its folder, the menu closes it, and the head adds none", () => {
    const asked: string[] = [];
    folders({ newChat: (f) => asked.push(`new ${f}`), close: (f) => asked.push(`close ${f}`) });
    fireEvent.click(screen.getByRole("button", { name: "New chat in api" }));
    fireEvent.click(within(section("web")).getAllByRole("button", { name: /menu|More/i }).at(0)!);
    fireEvent.click(screen.getByRole("menuitem", { name: "Close folder" }));
    expect(screen.queryByRole("button", { name: "Add folder" })).toBeNull();
    expect(asked).toEqual(["new /work/api", "close /work/web"]);
  });

  test("a search matching nothing anywhere says so", () => {
    folders();
    fireEvent.change(screen.getByRole("textbox", { name: "Search chats" }), { target: { value: "nowhere" } });
    expect(screen.getByText("No chats match.")).toBeTruthy();
  });

  test("searching leaves out a folder with nothing matching", () => {
    folders();
    fireEvent.change(screen.getByRole("textbox", { name: "Search chats" }), { target: { value: "web" } });
    expect(screen.queryByText("api")).toBeNull();
    expect(screen.getByText("web chat")).toBeTruthy();
  });
});

test("the navigation's width switch left the foot for the title bar", () => {
  sidebar({}, "dark", {}, chats, []);
  expect(screen.queryByTitle("Use compact navigation")).toBeNull();
  expect(screen.queryByTitle("Expand navigation")).toBeNull();
});

test("history search follows the keyboard and Enter opens a matching conversation", () => {
  const picked: string[] = [];
  sidebar({ select: (id) => picked.push(id) });
  const input = screen.getByRole("textbox", { name: "Search chats" });
  fireEvent.change(input, { target: { value: "kept" } });
  fireEvent.keyDown(input, { code: "ArrowDown" });
  expect(document.activeElement?.classList.contains("chat")).toBe(true);
  fireEvent.keyDown(document.activeElement!, { code: "ArrowUp" });
  expect(document.activeElement).toBe(input);
  fireEvent.keyDown(input, { code: "Enter" });
  expect(picked).toEqual(["a"]);
});

describe("Chat mode's history", () => {
  const chatSidebar = (historyOpen: boolean, on: Pick<Handlers, "select"> = {}) =>
    render(
      <Sidebar historyOpen={historyOpen} onHistory={() => {}}
        mode="chat"
        onMode={() => {}}
        pages={PAGES}
        page={null}
        onPage={() => {}}
        sections={[{ path: null, chats }]}
        groups={[]}
        activeChat={null}
        onSelectChat={(id) => on.select?.(id)}
        onArchiveChat={() => {}}
        onPinChat={() => {}}
        onMoveChat={() => {}}
        onCreateGroup={async () => ({})}
        onRenameGroup={async () => ({})}
        onDeleteGroup={() => {}}
        onDeleteChat={() => {}}
        onOpenSettings={() => {}}
        themeSide="dark"
        onToggleTheme={() => {}}
      />,
    );

  test("is the sidebar's own list, not a dialog", () => {
    chatSidebar(false);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.querySelector(".sidebar-history .sidebar-search")).toBeTruthy();
    expect(screen.getByText("kept in view")).toBeTruthy();
  });

  /// The search narrows the list it is in, and Enter opens what it leaves on top.
  test("searches and opens a chat without opening a dialog", () => {
    const picked: string[] = [];
    chatSidebar(false, { select: (id) => picked.push(id) });
    // All brings the archived row in, so the search has something to leave out.
    fireEvent.click(document.querySelector(".sidebar-history .sidebar-search .chip") as HTMLElement);
    fireEvent.click(screen.getByRole("option", { name: "All" }));
    expect(screen.getByText("filed away")).toBeTruthy();
    const input = screen.getByRole("textbox", { name: "Search chats" });
    fireEvent.change(input, { target: { value: "kept" } });
    expect(screen.queryByText("filed away")).toBeNull();
    fireEvent.keyDown(input, { code: "Enter" });
    expect(picked).toEqual(["a"]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  /// Agent mode keeps its projects in the sidebar and the list behind the title bar's button.
  test("leaves Agent mode's history in the modal", () => {
    render(
      <Sidebar historyOpen={false} onHistory={() => {}}
        mode="agent"
        onMode={() => {}}
        pages={PAGES}
        page={null}
        onPage={() => {}}
        sections={[{ path: null, chats }]}
        groups={[]}
        activeChat={null}
        onSelectChat={() => {}}
        onArchiveChat={() => {}}
        onPinChat={() => {}}
        onMoveChat={() => {}}
        onCreateGroup={async () => ({})}
        onRenameGroup={async () => ({})}
        onDeleteGroup={() => {}}
        onDeleteChat={() => {}}
        onOpenSettings={() => {}}
        themeSide="dark"
        onToggleTheme={() => {}}
      />,
    );
    expect(document.querySelector(".sidebar-history")).toBeNull();
    expect(screen.queryByRole("textbox", { name: "Search chats" })).toBeNull();
  });

  /// The modal is the one list on screen while it is open in Chat mode — the
  /// sidebar's list steps aside, so the two never share a search field.
  test("draws no list in the sidebar while the history dialog is open", () => {
    chatSidebar(true);
    expect(document.querySelector(".sidebar-history")).toBeNull();
    expect(screen.getByRole("textbox", { name: "Search chats" })).toBeTruthy();
    expect(screen.getAllByRole("textbox", { name: "Search chats" })).toHaveLength(1);
  });

  /// A search or a filter typed for Chat mode's list does not narrow Agent mode's.
  test("gives Agent mode's list a clean search after Chat mode's", () => {
    const view = chatSidebar(false);
    fireEvent.change(screen.getByRole("textbox", { name: "Search chats" }), { target: { value: "kept" } });
    view.rerender(
      <Sidebar historyOpen onHistory={() => {}}
        mode="agent"
        onMode={() => {}}
        pages={PAGES}
        page={null}
        onPage={() => {}}
        sections={[{ path: null, chats }]}
        groups={[]}
        activeChat={null}
        onSelectChat={() => {}}
        onArchiveChat={() => {}}
        onPinChat={() => {}}
        onMoveChat={() => {}}
        onCreateGroup={async () => ({})}
        onRenameGroup={async () => ({})}
        onDeleteGroup={() => {}}
        onDeleteChat={() => {}}
        onOpenSettings={() => {}}
        themeSide="dark"
        onToggleTheme={() => {}}
      />,
    );
    expect((screen.getByRole("textbox", { name: "Search chats" }) as HTMLInputElement).value).toBe("");
    expect(screen.getByText("kept in view")).toBeTruthy();
  });
});

describe("the folderless section", () => {
  const clearFoldKeys = () => {
    localStorage.removeItem("kibo-folder-folded-folderless");
    localStorage.removeItem("kibo-folder-folded-");
    localStorage.removeItem("kibo-folder-folded-/a");
    localStorage.removeItem("kibo-folder-folded-/b");
  };
  beforeEach(clearFoldKeys);
  afterEach(clearFoldKeys);

  const row = (id: string, title = id): ChatSummary => ({ id, title, updatedAt: 1, archived: false });

  const renderSections = (sections: ChatSection[], props: Partial<Parameters<typeof Sidebar>[0]> = {}) =>
    render(
      <Sidebar historyOpen onHistory={() => {}}
        mode="agent"
        onMode={() => {}}
        pages={PAGES}
        page={null}
        onPage={() => {}}
        sections={sections}
        groups={[]}
        activeFolder={null}
        activeChat={null}
        onSelectChat={() => {}}
        onArchiveChat={() => {}}
        onPinChat={() => {}}
        onMoveChat={() => {}}
        onCreateGroup={async () => ({})}
        onRenameGroup={async () => ({})}
        onDeleteGroup={() => {}}
        onDeleteChat={() => {}}
        onOpenSettings={() => {}}
        themeSide="dark"
        onToggleTheme={() => {}}
        {...props}
      />,
    );

  const headOf = (label: string) =>
    [...document.querySelectorAll(".chat-workspace-head")].find((el) => el.querySelector(".chat-workspace-name")?.textContent?.startsWith(label)) as HTMLElement;

  test("sits last below projects with «+» working, no ⋮/close button, no path title and its own fold storage key", () => {
    let newFl = 0;
    const newIn: string[] = [];
    renderSections(
      [
        { path: "/a", chats: [row("a1")] },
        { path: "/b", chats: [row("b1")] },
        { path: null, folderless: true, chats: [row("f1")] },
      ],
      {
        onNewFolderlessChat: () => newFl++,
        onNewChatIn: (p) => newIn.push(p),
        onCloseFolder: () => {},
        onMoveFolder: () => {},
      },
    );

    const heads = [...document.querySelectorAll(".chat-workspace-head")];
    expect(heads).toHaveLength(3);
    const flHead = heads[2] as HTMLElement;
    expect(flHead.querySelector(".chat-workspace-name")?.textContent).toBe("No folder");
    expect(flHead.getAttribute("title")).toBeNull();
    // Two buttons only: fold toggle and «+» — no ⋮ menu, no close/move.
    expect(flHead.querySelectorAll("button")).toHaveLength(2);
    expect(flHead.querySelector(".chat-menu-button")).toBeNull();
    // Open project heads keep their full controls.
    expect(heads[0]!.querySelectorAll("button")).toHaveLength(3);

    fireEvent.click(within(flHead).getByRole("button", { name: "New chat" }));
    expect(newFl).toBe(1);
    expect(newIn).toEqual([]);

    const toggle = flHead.querySelector(".chat-workspace-toggle") as HTMLElement;
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("f1")).toBeNull();
    expect(localStorage.getItem("kibo-folder-folded-folderless")).toBe("true");
    expect(localStorage.getItem("kibo-folder-folded-")).toBeNull();
    fireEvent.click(toggle);
    expect(screen.getByText("f1")).toBeTruthy();
  });

  test("its React key is separate from a path: null section's key, so folding survives a reorder beside one", () => {
    const plain = { path: null, chats: [row("plain1")] };
    const folderless = { path: null, folderless: true, chats: [row("f1")] };
    const view = renderSections([plain, folderless]);

    const flToggle = headOf("No folder").querySelector(".chat-workspace-toggle") as HTMLElement;
    fireEvent.click(flToggle);
    expect(flToggle.getAttribute("aria-expanded")).toBe("false");

    // Put the folderless section first and the path: null section second.
    view.rerender(
      <Sidebar historyOpen onHistory={() => {}} mode="agent" onMode={() => {}} pages={PAGES} page={null} onPage={() => {}}
        sections={[folderless, plain]} groups={[]} activeFolder={null} activeChat={null} onSelectChat={() => {}}
        onArchiveChat={() => {}} onPinChat={() => {}} onMoveChat={() => {}} onCreateGroup={async () => ({})}
        onRenameGroup={async () => ({})} onDeleteGroup={() => {}} onDeleteChat={() => {}} onOpenSettings={() => {}}
        themeSide="dark" onToggleTheme={() => {}} />,
    );
    expect(headOf("No folder").querySelector(".chat-workspace-toggle")?.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("f1")).toBeNull();
    expect(screen.getByText("plain1")).toBeTruthy();
  });

  test("lights its head only when activeChat is among its chats — never just because activeFolder is null", () => {
    const sections = [
      { path: "/a", chats: [row("a1")] },
      { path: null, folderless: true, chats: [row("f1")] },
    ];
    const view = renderSections(sections, { activeFolder: null, activeChat: null, onAddProject: () => {}, onNewChatIn: () => {} });
    expect(headOf("No folder").className).not.toContain("active");
    expect(headOf("a").className).not.toContain("active");

    view.rerender(
      <Sidebar historyOpen onHistory={() => {}} mode="agent" onMode={() => {}} pages={PAGES} page={null} onPage={() => {}}
        sections={sections} groups={[]} activeFolder={null} activeChat="f1" onSelectChat={() => {}}
        onArchiveChat={() => {}} onPinChat={() => {}} onMoveChat={() => {}} onCreateGroup={async () => ({})}
        onRenameGroup={async () => ({})} onDeleteGroup={() => {}} onDeleteChat={() => {}} onOpenSettings={() => {}}
        themeSide="dark" onToggleTheme={() => {}} />,
    );
    expect(headOf("No folder").className).toContain("active");

    // Even if a caller still passed a folder path for a project chat, folderless stays off.
    view.rerender(
      <Sidebar historyOpen onHistory={() => {}} mode="agent" onMode={() => {}} pages={PAGES} page={null} onPage={() => {}}
        sections={sections} groups={[]} activeFolder="/a" activeChat="a1" onSelectChat={() => {}}
        onArchiveChat={() => {}} onPinChat={() => {}} onMoveChat={() => {}} onCreateGroup={async () => ({})}
        onRenameGroup={async () => ({})} onDeleteGroup={() => {}} onDeleteChat={() => {}} onOpenSettings={() => {}}
        themeSide="dark" onToggleTheme={() => {}} onAddProject={() => {}} onNewChatIn={() => {}} />,
    );
    expect(headOf("No folder").className).not.toContain("active");
    expect(headOf("a").className).toContain("active");
    expect(screen.getByRole("button", { name: "/a" }).getAttribute("aria-pressed")).toBe("true");
  });

  test("with a folderless chat on screen, the project tile stays unpressed with its signal and the rail's folderless tile is lit", () => {
    renderSections(
      [
        { path: "/a", chats: [row("a1")] },
        { path: null, folderless: true, chats: [row("f1")] },
      ],
      {
        activeFolder: null,
        folderlessActive: true,
        activeChat: "f1",
        chatActivity: { a1: "running" },
        onAddProject: () => {},
        onNewChatIn: () => {},
        onNewFolderlessChat: () => {},
        onCloseFolder: () => {},
        onMoveFolder: () => {},
      },
    );
    expect(headOf("No folder").className).toContain("active");
    expect(headOf("a").className).not.toContain("active");

    // ProjectRail tiles carry their folder path as accessible name; the
    // folderless tile follows the projects, named «No folder».
    const tiles = document.querySelectorAll(".project-tile:not(.add)");
    expect(tiles).toHaveLength(2);
    const tile = screen.getByRole("button", { name: "/a" });
    expect(tile.getAttribute("aria-pressed")).toBe("false");
    expect(tile.querySelector(".project-signal.running")).toBeTruthy();
    expect(tiles[1].getAttribute("aria-label")).toBe("No folder");
    expect(tiles[1].getAttribute("aria-pressed")).toBe("true");
  });

  test("the folderless rail tile opens history scoped to the folderless chats, like a project's", () => {
    renderSections(
      [
        { path: "/a", chats: [row("a1")] },
        { path: null, folderless: true, chats: [row("f1"), row("f2")] },
      ],
      {
        activeFolder: null,
        folderlessActive: true,
        activeChat: "f1",
        onAddProject: () => {},
        onNewChatIn: () => {},
        onNewFolderlessChat: () => {},
      },
    );
    expect(headOf("a")).toBeTruthy();
    const tile = document.querySelector(".project-rail .project-tile[aria-label='No folder']") as HTMLElement;
    fireEvent.click(tile);
    // Only the folderless section remains, and the scope chip names it.
    expect(headOf("a")).toBeUndefined();
    expect(headOf("No folder")).toBeTruthy();
    expect(document.querySelector(".history-scope")?.textContent).toContain("No folder");
  });

  test("folder move arrows follow folder neighbours, never indices shifted by the folderless section", () => {
    const a = { path: "/a", chats: [] };
    const b = { path: "/b", chats: [] };
    const fl = { path: null, folderless: true, chats: [] };
    const layouts: ChatSection[][] = [
      [a, b, fl], // App's real layout: folderless last.
      [a, fl, b], // Between two folders.
      [fl, a, b], // Before a folder.
    ];

    for (const sections of layouts) {
      const moves: string[] = [];
      const view = renderSections(sections, {
        onMoveFolder: (folder, dir) => moves.push(`${folder}:${dir}`),
        onCloseFolder: () => {},
        onNewChatIn: () => {},
      });

      const openMenuOn = (label: string) => {
        fireEvent.click(headOf(label).querySelector(".chat-menu-button") as HTMLElement);
      };
      const item = (name: RegExp) => screen.getByRole("menuitem", { name }) as HTMLButtonElement;

      openMenuOn("a");
      expect(item(/^Move up/).disabled).toBe(true);
      expect(item(/^Move down/).disabled).toBe(false);
      fireEvent.click(item(/^Move down/));

      openMenuOn("b");
      expect(item(/^Move up/).disabled).toBe(false);
      expect(item(/^Move down/).disabled).toBe(true);
      fireEvent.click(item(/^Move up/));

      expect(moves).toEqual(["/a:1", "/b:-1"]);
      view.unmount();
    }
  });

  test("search hides a non-matching folderless section and «No chats match.» accounts for its matches; Chat mode's own section is unchanged", () => {
    const sections = [
      { path: "/a", chats: [row("a1", "alpha plan")] },
      { path: null, folderless: true, chats: [row("f1", "beta sketch")] },
    ];
    const view = renderSections(sections);
    const input = screen.getByRole("textbox", { name: "Search chats" });

    fireEvent.change(input, { target: { value: "beta" } });
    expect(screen.getByText("beta sketch")).toBeTruthy();
    expect(screen.queryByText("alpha plan")).toBeNull();
    expect(screen.queryAllByText("No chats match.")).toHaveLength(0);

    fireEvent.change(input, { target: { value: "zzz-no-match" } });
    expect(screen.queryByText("No folder")).toBeNull();
    expect(screen.queryByText("alpha plan")).toBeNull();
    expect(screen.getAllByText("No chats match.")).toHaveLength(1);

    // Chat mode's plain path: null section still draws its one message itself.
    view.rerender(
      <Sidebar historyOpen onHistory={() => {}} mode="chat" onMode={() => {}} pages={PAGES} page={null} onPage={() => {}}
        sections={[{ path: null, chats: [row("c1", "plain chat")] }]} groups={[]} activeFolder={null} activeChat={null} onSelectChat={() => {}}
        onArchiveChat={() => {}} onPinChat={() => {}} onMoveChat={() => {}} onCreateGroup={async () => ({})}
        onRenameGroup={async () => ({})} onDeleteGroup={() => {}} onDeleteChat={() => {}} onOpenSettings={() => {}}
        themeSide="dark" onToggleTheme={() => {}} />,
    );
    expect(document.querySelector(".chat-workspace-head")).toBeNull();
    fireEvent.change(screen.getByRole("textbox", { name: "Search chats" }), { target: { value: "zzz-no-match" } });
    expect(screen.getAllByText("No chats match.")).toHaveLength(1);
  });
});

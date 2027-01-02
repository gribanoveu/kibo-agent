import { expect, test } from "bun:test";
import type { ChatActivity } from "../types";
import { fireEvent, render, screen } from "@testing-library/react";
import { ProjectRail } from "../components/window/ProjectRail";

const chat = (id: string, archived = false) => ({ id, title: id, archived, updatedAt: 0 });
const projects = [
  { path: "/app/kibo-agent", chats: [chat("a"), chat("b")] },
  { path: "/app/server", chats: [chat("c", true), chat("d")] },
  { path: "/app/new", chats: [] },
];

test("switches to a project's last viewed chat, skipping archived chats; the current project opens history", () => {
  const calls: string[] = [];
  const view = (activeFolder: string, activeChat: string) => (
    <ProjectRail projects={projects} activeFolder={activeFolder} activeChat={activeChat} activity={{}}
      onSelect={(id, path) => calls.push(path + "/" + id)} onNew={(path) => calls.push("new " + path)}
      onHistory={(path) => calls.push("history " + path)} onAdd={() => calls.push("add")} />
  );
  const { rerender } = render(view("/app/kibo-agent", "b"));
  const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  click("/app/kibo-agent");
  click("/app/server");
  rerender(view("/app/server", "d"));
  click("/app/kibo-agent");
  click("/app/new");
  click("Open folder");
  expect(calls).toEqual(["history /app/kibo-agent", "/app/server/d", "/app/kibo-agent/b", "new /app/new", "add"]);
});

test("no tile is drawn for a null path, and projects stay unpressed with activeFolder null while keeping signals", () => {
  render(
    <ProjectRail
      projects={[...projects, { path: null, chats: [chat("fl")] }]}
      activeFolder={null}
      activeChat="fl"
      activity={{ a: "running" }}
      onSelect={() => {}}
      onNew={() => {}}
      onHistory={() => {}}
      onAdd={() => {}}
    />,
  );
  // `.project-tile` is also the «Open folder» button's class (`project-tile add`).
  expect(document.querySelectorAll(".project-tile:not(.add)")).toHaveLength(3);
  const tile = screen.getByRole("button", { name: "/app/kibo-agent" });
  expect(tile.getAttribute("aria-pressed")).toBe("false");
  expect(tile.querySelector(".project-signal.running")).toBeTruthy();
});

test("approval takes priority over a running chat in the same project", () => {
  render(<ProjectRail projects={projects} activeFolder={null} activeChat={null}
    activity={{ a: "running", b: "awaitingApproval" }}
    onSelect={() => {}} onNew={() => {}} onHistory={() => {}} onAdd={() => {}} />);
  const button = screen.getByRole("button", { name: "/app/kibo-agent" });
  expect(button.querySelector(".project-initials")?.textContent).toBe("KA");
  expect(button.querySelector(".project-name")?.textContent).toBe("kibo-agent");
  expect(button.querySelector(".project-signal.awaitingApproval")).toBeTruthy();
});

test("every project's + starts a new chat in its own folder, active or not", () => {
  const calls: string[] = [];
  render(<ProjectRail projects={projects} activeFolder="/app/kibo-agent" activeChat="a" activity={{}}
    onSelect={() => calls.push("select")} onNew={(path) => calls.push("new " + path)}
    onHistory={() => calls.push("history")} onAdd={() => {}} onClose={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "New chat in kibo-agent" }));
  fireEvent.click(screen.getByRole("button", { name: "New chat in server" }));
  fireEvent.click(screen.getByRole("button", { name: "New chat in new" }));
  expect(calls).toEqual(["new /app/kibo-agent", "new /app/server", "new /app/new"]);
});

test("the project menu moves and closes the requested project without selecting it", () => {
  const calls: string[] = [];
  render(<ProjectRail projects={projects} activeFolder="/app/kibo-agent" activeChat="a" activity={{}}
    onSelect={() => calls.push("select")} onNew={() => calls.push("new")}
    onHistory={() => calls.push("history")} onAdd={() => {}}
    onMove={(path, direction) => calls.push(path + " " + direction)}
    onClose={(path) => calls.push("close " + path)} />);
  const menu = (name: string) => fireEvent.click(screen.getByTitle("Actions for project " + name));
  const item = (name: RegExp) => screen.getByRole("menuitem", { name }) as HTMLButtonElement;
  menu("kibo-agent");
  expect(item(/Move up/).disabled).toBe(true);
  fireEvent.click(item(/Move down/));
  menu("new");
  expect(item(/Move down/).disabled).toBe(true);
  fireEvent.click(item(/Move up/));
  menu("server");
  fireEvent.click(item(/Close project/));
  expect(calls).toEqual(["/app/kibo-agent 1", "/app/new -1", "close /app/server"]);
  expect(screen.queryByRole("menu")).toBeNull();
});

test("the folderless tile lights when active and opens history; inactive it selects a chat; its + starts one", () => {
  const calls: string[] = [];
  const view = (active: boolean) => (
    <ProjectRail projects={projects} activeFolder={null} activeChat={active ? "fl" : null} activity={{ fl: "running" }}
      onSelect={() => {}} onNew={() => {}} onHistory={() => {}} onAdd={() => {}}
      folderless={{ chats: [chat("fl")], active }}
      onNewFolderless={() => calls.push("new folderless")}
      onSelectFolderless={(id) => calls.push("select " + id)}
      onHistoryFolderless={() => calls.push("history folderless")} />
  );
  const { rerender } = render(view(true));
  const tile = screen.getByRole("button", { name: "No folder" });
  expect(tile.getAttribute("aria-pressed")).toBe("true");
  expect(tile.querySelector(".project-signal.running")).toBeTruthy();
  fireEvent.click(tile);
  fireEvent.click(screen.getByRole("button", { name: "New chat without a folder" }));
  expect(calls).toEqual(["history folderless", "new folderless"]);
  rerender(view(false));
  expect(screen.getByRole("button", { name: "No folder" }).getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(screen.getByRole("button", { name: "No folder" }));
  expect(calls).toEqual(["history folderless", "new folderless", "select fl"]);
});

test("an active folderless draft shows the tile with no saved chats; clicking opens history", () => {
  const calls: string[] = [];
  render(<ProjectRail projects={projects} activeFolder={null} activeChat={null} activity={{}}
    onSelect={() => {}} onNew={() => {}} onHistory={() => {}} onAdd={() => {}}
    folderless={{ chats: [], active: true }}
    onNewFolderless={() => calls.push("new")} onSelectFolderless={() => calls.push("select")}
    onHistoryFolderless={() => calls.push("history")} />);
  fireEvent.click(screen.getByRole("button", { name: "No folder" }));
  expect(calls).toEqual(["history"]);
});

test("no folderless tile when there are no folderless chats and none is active", () => {
  render(<ProjectRail projects={projects} activeFolder={null} activeChat={null} activity={{}}
    onSelect={() => {}} onNew={() => {}} onHistory={() => {}} onAdd={() => {}}
    folderless={{ chats: [], active: false }} onNewFolderless={() => {}} />);
  expect(screen.queryByRole("button", { name: "No folder" })).toBeNull();
});

/// A worktree is a folder of its own in the rail: marked as one, and removable
/// from its menu beside closing.
test("a worktree carries the worktree icon and is removable from its menu", () => {
  const calls: string[] = [];
  const worktree = { path: "/app/kibo-agent/.worktrees/fix-login", worktreeOf: "/app/kibo-agent", chats: [] };
  render(<ProjectRail projects={[...projects, worktree]} activeFolder="/app/kibo-agent" activeChat="a" activity={{}}
    onSelect={() => calls.push("select")} onNew={() => calls.push("new")}
    onHistory={() => calls.push("history")} onAdd={() => {}}
    onClose={(path) => calls.push("close " + path)}
    onRemoveWorktree={(path) => calls.push("remove " + path)} />);
  const tile = screen.getByRole("button", { name: worktree.path });
  expect(tile.querySelector(".project-initials svg")).toBeTruthy();
  expect(tile.getAttribute("title")).toContain("A worktree of /app/kibo-agent");
  fireEvent.click(screen.getByTitle("Actions for project kibo-agent"));
  expect(screen.queryByRole("menuitem", { name: /Delete worktree/ })).toBeNull();
  fireEvent.keyDown(document, { key: "Escape", code: "Escape" });
  fireEvent.click(screen.getByTitle("Actions for project fix-login"));
  fireEvent.click(screen.getByRole("menuitem", { name: /Delete worktree/ }));
  expect(calls).toEqual(["remove " + worktree.path]);
});

test("the signal opens its chat even in the current project, then falls back to history", () => {
  const calls: string[] = [];
  const view = (activeChat: string, activity: Record<string, ChatActivity>) => (
    <ProjectRail projects={projects} activeFolder="/app/kibo-agent" activeChat={activeChat} activity={activity}
      onSelect={(id) => calls.push(id)} onNew={() => {}} onHistory={() => calls.push("history")} onAdd={() => {}} />
  );
  const { rerender } = render(view("a", { a: "running", b: "awaitingApproval" }));
  const tile = screen.getByRole("button", { name: "/app/kibo-agent" });
  fireEvent.click(tile);
  rerender(view("b", { a: "failed", b: "awaitingApproval" }));
  fireEvent.click(tile);
  rerender(view("b", { a: "failed", b: "running" }));
  expect(tile.getAttribute("aria-description")).toBe("Failed in background");
  fireEvent.click(tile);
  rerender(view("a", { b: "running" }));
  expect(tile.querySelector(".project-signal.running")).toBeTruthy();
  fireEvent.click(tile);
  expect(calls).toEqual(["b", "history", "a", "b"]);
});

test("folderless signals prefer running work to finished replies and skip archived chats", () => {
  const selected: string[] = [];
  render(<ProjectRail projects={[]} activeFolder={null} activeChat={null}
    activity={{ a: "finished", b: "running", c: "failed" }}
    folderless={{ chats: [chat("a"), chat("b"), chat("c", true)], active: false }}
    onSelectFolderless={(id) => selected.push(id)}
    onSelect={() => {}} onNew={() => {}} onHistory={() => {}} onAdd={() => {}} />);
  fireEvent.click(screen.getByLabelText("Turn running"));
  expect(selected).toEqual(["b"]);
});

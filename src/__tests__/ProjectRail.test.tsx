import { expect, test } from "bun:test";
import { fireEvent, render, screen } from "@testing-library/react";
import { ProjectRail } from "../components/ProjectRail";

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

test("approval takes priority over a running chat in the same project", () => {
  render(<ProjectRail projects={projects} activeFolder={null} activeChat={null}
    activity={{ a: "running", b: "awaitingApproval" }}
    onSelect={() => {}} onNew={() => {}} onHistory={() => {}} onAdd={() => {}} />);
  const button = screen.getByRole("button", { name: "/app/kibo-agent" });
  expect(button.querySelector(".project-initials")?.textContent).toBe("KA");
  expect(button.querySelector(".project-name")?.textContent).toBe("kibo-agent");
  expect(button.querySelector(".project-signal.awaitingApproval")).toBeTruthy();
});

test("the open project's + starts a new chat in it; the other projects have none", () => {
  const calls: string[] = [];
  const view = (activeFolder: string) => (
    <ProjectRail projects={projects} activeFolder={activeFolder} activeChat="a" activity={{}}
      onSelect={() => calls.push("select")} onNew={(path) => calls.push("new " + path)}
      onHistory={() => calls.push("history")} onAdd={() => {}} onClose={() => {}} />
  );
  const { rerender } = render(view("/app/kibo-agent"));
  expect(screen.queryByRole("button", { name: "New chat in server" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "New chat in kibo-agent" }));
  expect(calls).toEqual(["new /app/kibo-agent"]);
  rerender(view("/app/server"));
  expect(screen.queryByRole("button", { name: "New chat in kibo-agent" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "New chat in server" }));
  expect(calls).toEqual(["new /app/kibo-agent", "new /app/server"]);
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

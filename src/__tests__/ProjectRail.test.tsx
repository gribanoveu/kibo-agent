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
  expect(button.textContent).toBe("KA");
  expect(button.querySelector(".project-signal.awaitingApproval")).toBeTruthy();
});

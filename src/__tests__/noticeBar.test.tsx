// The window's one notice bar (`NoticeBar`): a line of news, the kind in an
// icon's colour, an icon action, `Details` and a close — the update today, any
// other notice later.
import { test, expect } from "bun:test";
import { fireEvent, render, screen } from "@testing-library/react";
import { NoticeBar } from "../components/ui/NoticeBar";

test("the line, its action and Details are what the reader gets", () => {
  const done: string[] = [];
  render(
    <NoticeBar
      text="Something the window has to say"
      tone="info"
      action={
        <button type="button" onClick={() => done.push("action")}>
          do it
        </button>
      }
      onDetails={() => done.push("details")}
      onDismiss={() => done.push("dismiss")}
    />,
  );
  expect(screen.getByRole("status")).toBeTruthy();
  expect(screen.getByText("Something the window has to say")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "do it" }));
  fireEvent.click(screen.getByRole("button", { name: "Details" }));
  fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
  expect(done).toEqual(["action", "details", "dismiss"]);
});

test("nothing a caller did not ask for is drawn: no details, no close, no action", () => {
  render(<NoticeBar text="Only the line" />);
  expect(screen.queryByRole("button")).toBeNull();
  expect(screen.getByRole("status").className).toContain("info");
});

test("the kind is the tone's, and a close may carry its own word", () => {
  render(<NoticeBar text="An offer" tone="offer" onDismiss={() => {}} dismissLabel="Hide until the next release" />);
  expect(screen.getByRole("status").className).toContain("offer");
  expect(screen.getByRole("button", { name: "Hide until the next release" })).toBeTruthy();
});

test("a task under way shows how far it is, and no total is no number", () => {
  const { container, rerender } = render(<NoticeBar text="Downloading" progress={0.5} />);
  const fill = container.querySelector(".notice-bar-progress-fill") as HTMLElement;
  expect(fill.style.width).toBe("50%");

  rerender(<NoticeBar text="Downloading" progress={null} />);
  expect(container.querySelector(".notice-bar-progress")?.className).toContain("unknown");
  expect((container.querySelector(".notice-bar-progress-fill") as HTMLElement).style.width).toBe("");
});

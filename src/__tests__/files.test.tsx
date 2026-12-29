import { describe, expect, test } from "bun:test";
import { fireEvent, render, screen } from "@testing-library/react";
import type { Block } from "../lib/chatTurnReducer";
import { touchedFiles } from "../lib/workspace/touchedFiles";
import { FilesPanel } from "../components/workspace/files/FilesPanel";

// The Files tab's "In this chat": the files the agent's calls touched, read
// from the transcript — each once, the latest first, with what was done.

let n = 0;
const call = (name: string, args: unknown, result: unknown = {}, status: "done" | "failed" = "done"): Block => ({
  kind: "tool",
  id: `t${n++}`,
  round: 1,
  name,
  arguments: JSON.stringify(args),
  status,
  result,
  output: "",
});
const diff = (linesAdded: number, linesRemoved: number) => ({ diff: { linesAdded, linesRemoved, unifiedDiff: "", truncated: false } });

describe("touchedFiles", () => {
  test("each file once, the latest touched first, with what was done in order and the lines summed", () => {
    const files = touchedFiles(
      [
        call("readFile", { path: "src/a.ts" }, { content: "", startLine: 1, endLine: 3, totalLines: 3 }),
        call("readFile", { path: "README.md" }),
        call("editFile", { path: "src/a.ts" }, { path: "src/a.ts", ...diff(3, 1) }),
        call("editFile", { path: "src/a.ts" }, { path: "src/a.ts", ...diff(2, 2) }),
        call("readFile", { path: "src/a.ts" }),
      ],
      "/repo",
    );
    expect(files).toEqual([
      { path: "src/a.ts", touches: ["read", "edited"], add: 5, del: 3 },
      { path: "README.md", touches: ["read"], add: 0, del: 0 },
    ]);
  });

  test("a read of several files touches each one that was read", () => {
    const files = touchedFiles(
      [
        call("readFile", { paths: ["a.ts", "gone.ts", "b.ts"] }, {
          result: "files",
          files: [
            { path: "a.ts", content: "" },
            { path: "gone.ts", content: "", error: "not found: gone.ts" },
            { path: "./b.ts", content: "" },
          ],
        }),
      ],
      "/repo",
    );
    expect(files.map((f) => f.path)).toEqual(["b.ts", "a.ts"]);
  });

  test("a failed call did nothing, and a call that touches no file is not a file", () => {
    const files = touchedFiles(
      [
        call("editFile", { path: "src/a.ts" }, {}, "failed"),
        call("grep", { pattern: "x", path: "src" }),
        call("listFiles", { path: "src" }),
        call("runCommand", { command: "ls" }),
      ],
      "/repo",
    );
    expect(files).toEqual([]);
  });

  test("one file however its path was written: ./, the folder's absolute path", () => {
    const files = touchedFiles(
      [
        call("readFile", { path: "./src/a.ts" }),
        call("readFile", { path: "/repo/src/a.ts" }),
        call("writeFile", { path: "src/a.ts" }, { path: "src/a.ts", ...diff(1, 0) }),
      ],
      "/repo/",
    );
    expect(files).toEqual([{ path: "src/a.ts", touches: ["read", "written"], add: 1, del: 0 }]);
  });

  test("a move carries the history to the new path; a folder's move is not a file", () => {
    const files = touchedFiles(
      [
        call("editFile", { path: "old.ts" }, { path: "old.ts", ...diff(1, 1) }),
        call("move", { path: "old.ts", newPath: "lib/new.ts" }, { from: "old.ts", to: "lib/new.ts" }),
        call("move", { path: "src", newPath: "lib" }, { from: "src", to: "lib", files: 4 }),
      ],
      null,
    );
    expect(files).toEqual([{ path: "lib/new.ts", touches: ["edited", "moved"], add: 1, del: 1 }]);
  });

  test("a deletion counts the lines it removed", () => {
    const files = touchedFiles([call("deleteFile", { path: "gone.ts" }, { path: "gone.ts", ...diff(0, 12) })], null);
    expect(files).toEqual([{ path: "gone.ts", touches: ["deleted"], add: 0, del: 12 }]);
  });

  test("a file deleted is listed, a folder deleted is not", () => {
    const files = touchedFiles(
      [
        call("delete", { path: "gone.ts" }, { path: "gone.ts", ...diff(0, 3) }),
        call("delete", { path: "build", recursive: true }, { path: "build", files: 4, listed: [] }),
      ],
      null,
    );
    expect(files).toEqual([{ path: "gone.ts", touches: ["deleted"], add: 0, del: 3 }]);
  });
});

describe("FilesPanel", () => {
  // The pane opens on the folder's tree; these tests are the chat's own view.
  const chatView = () => fireEvent.click(screen.getByRole("tab", { name: /In this chat/ }));

  test("with no open project folder touched files are listed but do not open in a project viewer", () => {
    const opened: unknown[] = [];
    const { container } = render(
      <FilesPanel
        active={false}
        workspace={null}
        blocks={[call("editFile", { path: "report.md" }, { path: "report.md", ...diff(2, 0) })]}
        onOpenFile={(target) => opened.push(target)}
      />,
    );
    // No folder open: the chat view is already selected.
    const row = screen.getByTitle("report.md");
    expect(row.textContent).toContain("report.md");
    expect(row.tagName).toBe("DIV");
    fireEvent.click(row);
    fireEvent.doubleClick(row);
    expect(opened).toEqual([]);
    expect(container.querySelector("button.files-row")).toBeNull();
  });

  test("a row per file: name, folder, what was done, lines", () => {
    render(
      <FilesPanel
        active={false}
        workspace="/repo"
        blocks={[
          call("readFile", { path: "src/main/Tax.java" }),
          call("editFile", { path: "src/main/Tax.java" }, { path: "src/main/Tax.java", ...diff(4, 1) }),
          call("deleteFile", { path: "old.txt" }, { path: "old.txt", ...diff(0, 2) }),
        ]}
        onOpenFile={() => {}}
      />,
    );
    chatView();
    const row = screen.getByTitle("src/main/Tax.java");
    expect(row.textContent).toBe("Tax.javasrc/main" + "readedited" + "+4−1");
    expect(screen.getByText("2")).toBeTruthy();
    // Deleted last: the name says so too.
    expect(screen.getByTitle("old.txt").className).toContain("gone");
  });

  test("before the agent touches anything it says what will be here", () => {
    render(<FilesPanel active={false} workspace="/repo" blocks={[]} onOpenFile={() => {}} />);
    chatView();
    expect(screen.getByText(/Files the agent reads or changes/)).toBeTruthy();
  });

  test("a row opens its file in the viewer, against HEAD", () => {
    const opened: unknown[] = [];
    render(
      <FilesPanel
        active={false}
        workspace="/repo"
        blocks={[call("readFile", { path: "src/main/Tax.java" })]}
        onOpenFile={(target, pin) => opened.push({ ...target, pin })}
      />,
    );
    chatView();
    fireEvent.click(screen.getByTitle("src/main/Tax.java"));
    fireEvent.doubleClick(screen.getByTitle("src/main/Tax.java"));
    expect(opened).toEqual([
      { path: "src/main/Tax.java", side: "worktree", pin: false },
      { path: "src/main/Tax.java", side: "worktree", pin: true },
    ]);
  });

  test("the file the viewer shows is marked", () => {
    render(
      <FilesPanel
        active={false}
        workspace="/repo"
        blocks={[call("readFile", { path: "a.ts" }), call("readFile", { path: "b.ts" })]}
        openFile={{ path: "b.ts", side: "worktree" }}
        onOpenFile={() => {}}
      />,
    );
    chatView();
    expect(screen.getByTitle("b.ts").getAttribute("aria-current")).toBe("true");
    expect(screen.getByTitle("a.ts").getAttribute("aria-current")).toBeNull();
  });
});

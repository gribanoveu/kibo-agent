import { describe, expect, test } from "bun:test";
import { isFolderlessView } from "../lib/chat/folderless";

describe("isFolderlessView", () => {
  test("a folderless session stays folderless regardless of folder, draft flag or chat progress", () => {
    expect(isFolderlessView(true, false, false, "/open-project")).toBe(true);
    expect(isFolderlessView(true, false, false, null)).toBe(true);
  });

  test("a folderless draft flag counts only before the chat has started", () => {
    expect(isFolderlessView(false, true, true, "/open-project")).toBe(true);
    expect(isFolderlessView(false, true, false, "/open-project")).toBe(false);
  });

  test("an unstarted draft with no folder open in the window is folderless; one with a folder is not", () => {
    expect(isFolderlessView(false, false, true, null)).toBe(true);
    expect(isFolderlessView(false, false, true, "/open-project")).toBe(false);
    expect(isFolderlessView(false, false, false, null)).toBe(false);
  });
});

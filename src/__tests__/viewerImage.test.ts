import { describe, expect, test } from "bun:test";
import { resolveViewerImage } from "../lib/window/viewerImage";

const BASE = "/repo/project";

describe("resolveViewerImage", () => {
  test("a relative picture joins the document's folder, subfolders included", () => {
    expect(resolveViewerImage(BASE, "docs/logo.svg")).toBe("/repo/project/docs/logo.svg");
    expect(resolveViewerImage(BASE, "logo.svg")).toBe("/repo/project/logo.svg");
  });

  test("a query or fragment is not part of the path", () => {
    expect(resolveViewerImage(BASE, "docs/logo.svg?v=2#x")).toBe("/repo/project/docs/logo.svg");
  });

  test("percent escapes decode before the join", () => {
    expect(resolveViewerImage(BASE, "docs/my%20logo.svg")).toBe("/repo/project/docs/my logo.svg");
  });

  test("a broken percent escape is refused, not thrown", () => {
    expect(resolveViewerImage(BASE, "docs/%zz.svg")).toBeNull();
  });

  test("dot segments and empty segments normalize away", () => {
    expect(resolveViewerImage(BASE, "./docs//./logo.svg")).toBe("/repo/project/docs/logo.svg");
  });

  test("a parent step inside the folder is allowed", () => {
    expect(resolveViewerImage(BASE, "docs/../logo.svg")).toBe("/repo/project/logo.svg");
  });

  test("an escape above the folder is refused", () => {
    expect(resolveViewerImage(BASE, "../secret.png")).toBeNull();
    expect(resolveViewerImage(BASE, "docs/../../secret.png")).toBeNull();
  });

  test("a backslash escape is the same escape on Windows", () => {
    expect(resolveViewerImage(BASE, "..\\secret.png")).toBeNull();
    expect(resolveViewerImage(BASE, "docs\\..\\..\\secret.png")).toBeNull();
  });

  test("a root-relative path has no base here and is refused", () => {
    expect(resolveViewerImage(BASE, "/etc/passwd")).toBeNull();
  });

  test("an empty path draws nothing", () => {
    expect(resolveViewerImage(BASE, "")).toBeNull();
    expect(resolveViewerImage(BASE, "?v=2")).toBeNull();
  });
});

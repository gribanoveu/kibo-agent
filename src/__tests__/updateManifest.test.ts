// The release step that writes `latest.json` (`docs/71-auto-update.md`, AU-4):
// what the app reads to decide there is a newer version, and where its artifact
// and signature are. A manifest the plugin cannot parse, or one naming a version
// the tag does not, is a release nobody is offered.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { artifactsIn, releaseName, updateManifest, type Artifact } from "../../scripts/update-manifest";

const mac: Artifact = { name: "Kibo Agent.app.tar.gz", size: 368628668, signature: "mac-sig" };
const win: Artifact = { name: "Kibo Agent_0.17.0_x64-setup.exe", size: 95_000_000, signature: "win-sig" };

const manifest = (artifacts: Artifact[], declared = "0.17.0", tag = "v0.17.0", notesRu: string | null = null) =>
  updateManifest({
    tag,
    repo: "gribanoveu/kibo-agent",
    declared,
    artifacts,
    notes: "- Something new",
    notesRu,
    now: new Date("2026-12-04T10:00:00Z"),
  });

test("each platform gets its artifact's URL, signature and size", () => {
  const written = manifest([mac, win]);
  expect(written.version).toBe("0.17.0");
  expect(written.notes).toBe("- Something new");
  expect(written.link).toBe("https://github.com/gribanoveu/kibo-agent/releases/tag/v0.17.0");
  expect(written.pub_date).toBe("2026-12-04T10:00:00Z");
  expect(written.platforms["darwin-aarch64"]).toEqual({
    // The built name has a space, and GitHub keeps no space in an asset's name:
    // it serves this file as `Kibo.Agent.app.tar.gz`, which is what must be asked
    // for. As `%20` it is a 404 — that was v0.17.0's Download button.
    url: "https://github.com/gribanoveu/kibo-agent/releases/download/v0.17.0/Kibo.Agent.app.tar.gz",
    signature: "mac-sig",
    size: 368628668,
  });
  expect(written.platforms["windows-x86_64"]?.signature).toBe("win-sig");
});

test("an asset's URL spells the name GitHub keeps for it", () => {
  // Every character outside `[A-Za-z0-9._-]` becomes `.` when GitHub takes the
  // upload; a name it would keep anyway is left alone.
  expect(releaseName("Kibo Agent.app.tar.gz")).toBe("Kibo.Agent.app.tar.gz");
  expect(releaseName("(v2) Kibo Agent.dmg")).toBe(".v2..Kibo.Agent.dmg");
  expect(releaseName("Kibo.Agent_0.17.0_x64_en-US.msi")).toBe("Kibo.Agent_0.17.0_x64_en-US.msi");
});

test("the installer is the .exe; the .msi only stands in when there is none", () => {
  const msi: Artifact = { name: "Kibo Agent_0.17.0_x64_en-US.msi", size: 1000, signature: "msi-sig" };
  expect(manifest([mac, win, msi]).platforms["windows-x86_64"]?.signature).toBe("win-sig");
  expect(manifest([mac, msi]).platforms["windows-x86_64"]?.url).toEndWith(".msi");
});

/// The plugin asks for `{os}-{arch}-{installer}` before the plain key: an app
/// installed by MSI must be updated by MSI, or a second install lands beside
/// the first.
test("each Windows installer gets the block the plugin asks for by name", () => {
  const msi: Artifact = { name: "Kibo Agent_0.17.0_x64_en-US.msi", size: 1000, signature: "msi-sig" };
  const { platforms } = manifest([mac, win, msi]);
  expect(platforms["windows-x86_64-nsis"]).toEqual({
    url: "https://github.com/gribanoveu/kibo-agent/releases/download/v0.17.0/Kibo.Agent_0.17.0_x64-setup.exe",
    signature: "win-sig",
    size: 95_000_000,
  });
  expect(platforms["windows-x86_64-msi"]).toEqual({
    url: "https://github.com/gribanoveu/kibo-agent/releases/download/v0.17.0/Kibo.Agent_0.17.0_x64_en-US.msi",
    signature: "msi-sig",
    size: 1000,
  });
  // Only one installer built: it is still found by its own name.
  expect(manifest([mac, msi]).platforms["windows-x86_64-msi"]?.signature).toBe("msi-sig");
  expect(manifest([mac, msi]).platforms["windows-x86_64-nsis"]).toBeUndefined();
});

test("a tag that disagrees with the config stops the release", () => {
  expect(() => manifest([mac], "0.16.0")).toThrow("the tag says 0.17.0 and tauri.conf.json 0.16.0");
});

test("no signed artifact is no manifest — the build did not sign", () => {
  expect(() => manifest([])).toThrow("did not sign");
  // An artifact without its .sig is not signed either.
  const dir = mkdtempSync(join(tmpdir(), "manifest-"));
  writeFileSync(join(dir, "Kibo Agent.app.tar.gz"), "bytes");
  expect(artifactsIn(dir)).toEqual([]);
});

test("an artifact is found under the bundle's own folders, as the job downloads them", () => {
  // `upload-artifact` keeps the path from the common parent of its patterns, so
  // the release job's `dist` is `macos/…`, `nsis/…`, `msi/…` — not flat.
  const dir = mkdtempSync(join(tmpdir(), "manifest-"));
  for (const [relative, size] of [
    ["macos/Kibo Agent.app.tar.gz", 12345],
    ["nsis/Kibo Agent_0.17.0_x64-setup.exe", 999],
    ["msi/Kibo Agent_0.17.0_x64_en-US.msi", 777],
    ["dmg/Kibo Agent_0.17.0_aarch64.dmg", 555],
  ] as const) {
    mkdirSync(join(dir, relative.split("/")[0]!), { recursive: true });
    writeFileSync(join(dir, relative), "x".repeat(Number(size.toString().length)) + "x");
    writeFileSync(join(dir, `${relative}.sig`), `sig-${relative.split("/")[0]}`);
  }
  const found = artifactsIn(dir);
  expect(found.map((artifact) => artifact.name).sort()).toEqual(
    ["Kibo Agent.app.tar.gz", "Kibo Agent_0.17.0_x64-setup.exe", "Kibo Agent_0.17.0_x64_en-US.msi"].sort(),
  );
  expect(found.find((artifact) => artifact.name.endsWith(".app.tar.gz"))?.signature).toBe("sig-macos");
  // The .dmg is no updater artifact: the app is installed from it, not updated by it.
  expect(found.some((artifact) => artifact.name.endsWith(".dmg"))).toBe(false);
});

test("the sig beside an artifact is its signature, trimmed", () => {
  const dir = mkdtempSync(join(tmpdir(), "manifest-"));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "Kibo Agent.app.tar.gz"), "12345");
  writeFileSync(join(dir, "Kibo Agent.app.tar.gz.sig"), "tap-key\n\n");
  expect(artifactsIn(dir)).toEqual([{ name: "Kibo Agent.app.tar.gz", size: 5, signature: "tap-key" }]);
});

test("a release that wrote a Russian announcement carries both", () => {
  const written = manifest([mac], "0.17.0", "v0.17.0", "- Что нового");
  expect(written.notes).toBe("- Something new");
  expect(written.notesRu).toBe("- Что нового");
  // One announcement only: the field is absent, not empty.
  expect(manifest([mac])).not.toHaveProperty("notesRu");
  expect(manifest([mac], "0.17.0", "v0.17.0", "")).not.toHaveProperty("notesRu");
});

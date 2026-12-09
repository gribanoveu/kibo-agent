// The update manifest the app asks GitHub for (`docs/71-auto-update.md`, AU-4):
// the release's `latest/download/latest.json` names the tag's version and, per
// platform, the artifact's URL, signature and size. Written by the `release`
// job of `build-release.yml`; the rules live in `updateManifest`, so the test
// beside this file covers the step itself rather than a copy of it.

import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** One updater artifact, as the build left it in `bundle/`. */
export type Artifact = {
  name: string;
  size: number;
  /** The `.sig` beside it, as Tauri wrote it. */
  signature: string;
};

export type ManifestInput = {
  /** The tag, `v0.17.0`. */
  tag: string;
  /** `owner/repo`. */
  repo: string;
  /** The version `tauri.conf.json` carries: it must agree with the tag, or the
      app is told about a version it did not get. */
  declared: string;
  artifacts: Artifact[];
  /** The announcement, `.github/releases/<tag>.md`; empty when there is none. */
  notes: string;
  /** The same announcement in Russian, `.github/releases/<tag>.ru.md`: the
      window shows it when its language is Russian. */
  notesRu?: string | null;
  now?: Date;
};

const QUIET = new Error("no updater artifact: the build did not sign (or the tag was built without createUpdaterArtifacts)");

/**
 * The name GitHub keeps for an uploaded release asset: every character outside
 * `[A-Za-z0-9._-]` becomes `.`, spaces included — the bundle's
 * `Kibo Agent.app.tar.gz` is served as `Kibo.Agent.app.tar.gz`. The manifest
 * names the file the download will ask for, so it has to spell it that way:
 * v0.17.0 named the built name, and the Download button answered 404.
 */
export function releaseName(name: string): string {
  return name.replace(/[^A-Za-z0-9._-]/g, ".");
}

/** The manifest GitHub serves, or the reason the release cannot be one. */
export function updateManifest({ tag, repo, declared, artifacts, notes, notesRu = null, now = new Date() }: ManifestInput) {
  const version = tag.replace(/^v/, "");
  if (version !== declared) {
    throw new Error(`the tag says ${version} and tauri.conf.json ${declared}`);
  }
  const base = `https://github.com/${repo}/releases/download/${tag}`;
  const named = (pattern: RegExp) => artifacts.filter((artifact) => pattern.test(artifact.name)).sort((a, b) => a.name.localeCompare(b.name))[0];

  const platforms: Record<string, { url: string; signature: string; size: number }> = {};
  const mac = named(/\.app\.tar\.gz$/);
  if (mac) platforms["darwin-aarch64"] = block(mac);
  // Windows publishes both installers, and the plugin looks for
  // `{os}-{arch}-{installer}` — the one the app was installed with — before the
  // plain key. An app installed by MSI updated by the NSIS installer would get
  // a second install beside the first; the plain key stays for a build whose
  // bundle type the plugin cannot tell.
  const nsis = named(/\.exe$/);
  const msi = named(/\.msi$/);
  if (nsis) platforms["windows-x86_64-nsis"] = block(nsis);
  if (msi) platforms["windows-x86_64-msi"] = block(msi);
  const win = nsis ?? msi;
  if (win) platforms["windows-x86_64"] = block(win);
  if (Object.keys(platforms).length === 0) throw QUIET;

  function block(artifact: Artifact) {
    return { url: `${base}/${encodeURIComponent(releaseName(artifact.name))}`, signature: artifact.signature, size: artifact.size };
  }

  return {
    version,
    notes,
    // Absent rather than empty: a release that never wrote one must not look
    // like one that wrote nothing.
    ...(notesRu ? { notesRu } : {}),
    link: `https://github.com/${repo}/releases/tag/${tag}`,
    pub_date: now.toISOString().replace(/\.\d{3}Z$/, "Z"),
    platforms,
  };
}

/**
 * Every signed artifact under `dir`, the `.sig` read beside its file.
 *
 * Under, not only in: `upload-artifact` keeps a file's path from the common
 * parent of the patterns a job uploaded, so `download-artifact` lays the
 * bundle out as `macos/…`, `nsis/…`, `msi/…`, `dmg/…`. A flat read finds
 * nothing there, and the manifest step then fails a tag for having no
 * artifact to name.
 */
export function artifactsIn(dir: string): Artifact[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true })
    .map(String)
    .filter((relative) => /\.(app\.tar\.gz|exe|msi)$/.test(relative) && existsSync(join(dir, `${relative}.sig`)))
    .map((relative) => ({
      name: relative.split(/[\\/]/).pop() ?? relative,
      size: statSync(join(dir, relative)).size,
      signature: readFileSync(join(dir, `${relative}.sig`), "utf8").trim(),
    }));
}

if (import.meta.main) {
  const tag = process.env.GITHUB_REF_NAME ?? "";
  const repo = process.env.GITHUB_REPOSITORY ?? "";
  const declared = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8")).version as string;
  const read = (file: string) => (existsSync(file) ? readFileSync(file, "utf8").trim() : "");
  const manifest = updateManifest({
    tag,
    repo,
    declared,
    artifacts: artifactsIn("dist"),
    notes: read(`.github/releases/${tag}.md`),
    notesRu: read(`.github/releases/${tag}.ru.md`),
  });
  writeFileSync(join("dist", "latest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(JSON.stringify(manifest, null, 2));
}

// Manual only: bun scripts/sync-rtk-filters.ts (docs/86-command-output-compression.md).
// For a new tag, review its license, fields and fixtures before changing the pins.
// Hash the sorted path -> SHA-256 map, independent of GitHub's tar/gzip encoding.
import { join } from "node:path";
import { readdirSync, existsSync } from "node:fs";

const tag = "v1.4.0";
const commit = "53db0fe8254ac6589b4c7f8ff8e4d00b880a3a56";
const pin = "75c99dda238d0087dc59f629138a7938a3ed1dc9991e0d805b800c05070a63ee";
const out = join(import.meta.dir, "../src-tauri/vendor/rtk-filters");
const sha256 = (data: string | Uint8Array) => new Bun.CryptoHasher("sha256").update(data).digest("hex");

// Only accept fields whose semantics have been reviewed for the interpreter.
function checkFields(path: string, data: Uint8Array) {
  function check(obj: object, allowed: string[]) {
    for (const key of Object.keys(obj)) {
      if (!allowed.includes(key)) throw new Error(`${path}: unsupported field ${key}`);
    }
  }
  const id = path.slice("filters/".length, -".toml".length);
  const doc = Bun.TOML.parse(new TextDecoder("utf-8", { fatal: true }).decode(data));
  check(doc, ["filters", "tests"]);
  check(doc.filters, [id]);
  check(doc.tests, [id]);
  const filter = doc.filters[id];
  check(filter, [
    "description", "match_command", "exclude_command", "filter_stderr", "strip_ansi",
    "replace", "match_output", "strip_lines_matching", "keep_lines_matching",
    "truncate_lines_at", "tail_lines", "max_lines", "on_empty",
  ]);
  for (const rule of filter.replace ?? []) check(rule, ["pattern", "replacement"]);
  for (const rule of filter.match_output ?? []) check(rule, ["pattern", "message", "unless"]);
  for (const test of doc.tests[id]) check(test, ["name", "input", "expected"]);
}

const response = await fetch(`https://codeload.github.com/rtk-ai/rtk/tar.gz/${commit}`);
if (!response.ok) throw new Error(`rtk download failed: ${response.status}`);
const archive = new Bun.Archive(await response.arrayBuffer());
const root = `rtk-${commit}/`;
const entries = await archive.files([root + "LICENSE", root + "src/filters/*.toml"]);
const files = new Map<string, Uint8Array>();
for (const path of [...entries.keys()].sort()) {
  const name = path.slice(root.length).replace(/^src\//, "");
  if (!/^(LICENSE|filters\/[\w.-]+\.toml)$/.test(name)) throw new Error(path);
  const data = await entries.get(path)!.bytes();
  if (name !== "LICENSE") checkFields(name, data);
  files.set(name, data);
}

const hashes = Object.fromEntries([...files].map(([name, data]) => [name, sha256(data)]));
const digest = sha256(JSON.stringify(hashes));
if (digest !== pin) throw new Error(`Unexpected rtk contents (${digest}). No files written.`);
// Never silently delete local files or leave obsolete filters active on upgrade.
const dir = join(out, "filters");
if (existsSync(dir)) {
  for (const name of readdirSync(dir)) {
    if (!files.has("filters/" + name)) throw new Error(`Review obsolete filter: ${name}`);
  }
}
for (const [name, data] of files) await Bun.write(join(out, name), data);
await Bun.write(join(out, "manifest.json"), JSON.stringify({ tag, commit, hashes }, null, 2) + "\n");
await Bun.write(join(out, "NOTICE"), `RTK command filters ${tag} by the RTK contributors
https://github.com/rtk-ai/rtk/tree/${commit}/src/filters
The TOML files are distributed unchanged under the Apache License 2.0 (see LICENSE).
`);
console.log(`Verified and synced ${files.size - 1} filters and LICENSE from rtk ${tag}.`);
